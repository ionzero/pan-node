/**
 * agentServer.js
 *
 * This module starts a WebSocket server to handle incoming agent connections.
 * It validates and authenticates agents, protects against spam,
 * supports reconnection (with a grace period), and routes messages
 * to the appropriate agentRouter or node handler.
 */

import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import fs from 'fs';
import JSON5 from 'json5';
import { v4 as uuidv4 } from 'uuid';
import { log, log_scrub } from '../utils/log.js';
import { cleanupAgent } from './agentControl.js';
import { createControlMessage, createErrorMessage } from './agentMessages.js';
import AgentConnection  from './AgentConnection.js';
import panCore from '../panCore.js';
import { createAttestation, validateVouchToken } from 'vouchsafe';
import spamProtector from '../utils/spamProtector.js';
import { 
    MAX_PAYLOAD_SIZE, 
    MAX_JSON_ENVELOPE_SIZE, 
    ROUTING_ENVELOPE_SIZE, 
    PAN_ENCODING_JSON,
    PAN_ENCODING_BINARY,
    NULL_ID,
    validateMessageFromAgent, 
    validateMessageToAgent,
    encodePacket, 
    decodePacket,
} from '@ionzero/pan-util';

const DEFAULT_AGENT_PORT = 5295;

// 60KB payload limit + JSON header
const MAX_MESSAGE_BYTES = MAX_JSON_ENVELOPE_SIZE + MAX_PAYLOAD_SIZE; 
const DEFAULT_CONNECT_TIMEOUT = 3;
const DEFAULT_AUTH_TIMEOUT = 10;

const AgentServer = {
    AGENT_SERVER_IDENTITY: {},
    ACTIVE_SOCKETS: {},
    PENDING_SOCKETS: {},
    config: {
        port: DEFAULT_AGENT_PORT, // Default agent connection port
        maintenance_interval: 5,
        connect_timeout: DEFAULT_CONNECT_TIMEOUT,
        auth_timeout: DEFAULT_AUTH_TIMEOUT,
        allow_reconnect: true,
        reconnect_timeout: 120,
    },
    cleanupTimeouts: new Map(),
};



let get_server_identity;

let set_server_identity = function (identity) {
    AgentServer.AGENT_SERVER_IDENTITY = identity;
    
    get_server_identity = () => {
        return AgentServer.AGENT_SERVER_IDENTITY;
    };
    set_server_identity = () => {
      log.error("[agent_server] attempting to redefine server_identity, somebody is doing something they shouldn't.");
      throw new Error('Resetting agent_server identity blocked');
    }
}

/**
 * Handles an individual WebSocket connection from an agent.
 * Applies spam protection, authentication, reconnection, and message routing.
 */
function handleWebSocket(ws, req, config) {
    const spamConfig = config.spam_protection || {};
    const SPAM_WINDOW_SECONDS = spamConfig.window_seconds ?? 10;
    const SPAM_MESSAGE_LIMIT = spamConfig.message_limit ?? 50;
    const SPAM_DISCONNECT_THRESHOLD = spamConfig.disconnect_threshold ?? 5;
    const SPAM_ERROR_RESET_WINDOW = spamConfig.error_reset_window * 1000 ?? 300000;
    const MAX_ERRORS_BEFORE_DISCONNECT = spamConfig.disconnect_threshold ?? 5;

    const nodeId = panCore.getNodeId();
    let now = Date.now();
    ws.socket_id = uuidv4();

    // add this socket to our active socket list
    AgentServer.PENDING_SOCKETS[ws.socket_id] = ws;

    ws.lastErrorTimestamp = now;
    ws.connectTimestamp = now;
    ws.heloDeadline = now + ((config.connect_timeout || DEFAULT_AUTH_TIMEOUT) * 1000);
    ws.msg_errors = 0;
    ws.conn_id = 'unknown';
    ws.node_id = nodeId;

    ws.encoding = PAN_ENCODING_JSON; // we expect JSON encoding on the agent side.

    /**
     * Handles all incoming messages from the socket.
     */
    ws.on('message', async (msgBuffer) => {
        const now = Date.now();
        const spamResult = spamProtector.track(ws, spamConfig);
        //console.log('packet-length: ', msgBuffer.length);

        // --- Spam check ---
        if (spamResult.violation) {
            ws.spamViolations = (ws.spamViolations || 0) + 1;

            sendToAgent(ws, createErrorMessage('speed_limit_exceeded', {
                limit: spamResult.limit,
                window: spamResult.window
            }));

            if (ws.spamViolations >= spamResult.disconnect_threshold) {
                log.warn(`[agent] Disconnecting agent for repeated spam: ${ws.conn?.id || 'unauthenticated'}`);
                return ws.close();
            }

            return; // drop the message
        }

        // --- Message size check ---
        if (msgBuffer.length > MAX_MESSAGE_BYTES) {
            log.warn(`[agent] Message too large: ${msgBuffer.length} bytes. Limit is ${MAX_MESSAGE_BYTES}.`);
            return sendToAgent(ws, createErrorMessage('bad_packet', {
                msg_type: 'bad_packet',
                error: `message too large: max allowed is ${MAX_MESSAGE_BYTES} bytes`
            }));
        }

        try {
            const now = Date.now();
            let msg;
            try {
                msg = decodePacket(msgBuffer);
                //log.warn('inbound-msg: ', msg);
            } catch (e) {
                log.warn(`Agent ${ws.conn_id} sent a bad packet: `, msgBuffer);
                log.warn(e);
                ws.msg_errors++;
                ws.lastErrorTimestamp = now;

                sendToAgent(ws, createErrorMessage('invalid_message', {
                    message: 'invalid message received'
                }));

                if (ws.msg_errors > MAX_ERRORS_BEFORE_DISCONNECT) {
                    log.error(`Agent ${ws.conn_id} disconnected: too many errors`);

                    sendToAgent(ws, createErrorMessage('too_many_bad_messages', {
                        error: 'Too many bad messages received'
                    }));

                    return ws.close();
                }

                return;
            }

            // --- Reset error count if window has passed ---
            if (ws.msg_errors > 0 && (now - ws.lastErrorTimestamp) > SPAM_ERROR_RESET_WINDOW) {
                ws.msg_errors = 0;
                log.verbose(`Agent ${ws.conn_id} error count reset`);
            }

            // --- Handle authentication if not already authed ---
            if (!ws.conn) {
                if (msg.from.node_id != nodeId && msg.from.node_id != NULL_ID) {
                    log.error(`non-connected client tried to send with an invalid node_id, closing connection`);
                    ws.close();
                    return;
                }
                // I'd really like to NOT decode the payload unless we know there is 
                // a reason / legit. Not sure if that's possible.
                if (msg.type == 'control') {
                    // decode the payload for this control message
                    let payload = JSON.parse(new TextDecoder().decode(msg.payload));
                    msg.payload = payload;
                }
                if (!ws.helo) {
                    // The first message we have to receive is a helo.
                    // We ignore the body of a helo and just respond with who we
                    // are. This protects agents from attempting to connect to 
                    // malicious or unknown servers.
                    if (msg.type === 'control' && msg.payload.msg_type === 'helo') {
                        // send helo message with agent-server identity
                        //log.warn(`Got helo`);
                        let server_identity = get_server_identity();
                        let helo_token = await createAttestation(server_identity.identity.urn, server_identity.identity.keypair, {
                            ...server_identity.helo_claims,
                            purpose: 'agent-helo',
                            server_name: server_identity.server_name,
                            welcome_message: server_identity.welcome_message,
                            i_am: server_identity.identity.urn,
                            exp: Math.floor(Date.now() / 1000) + 60,
                        });
                        sendToAgent(ws, createControlMessage('helo', {
                            i_am: server_identity.identity.urn,
                            helo_token: helo_token
                        }));
                        ws.helo = true;
                        ws.authDeadline = now + ((config.auth_timeout || DEFAULT_AUTH_TIMEOUT) * 1000);
                        return;
                    } else {
                        // no messages allowed until after helo is sent. Close connection.
                        log.warn(`Agent message received prior to helo. ${log_scrub(msg.type)}.${log_scrub(msg.payload.msg_type)}`);
                        return ws.close();
                    }
                }

                // if we are here, we're past helo, but we don't have a connection, so we can accept an auth call.
                if (msg.type === 'control' && msg.payload.msg_type === 'auth') {
                    // decode the payload for this control message
                    const agentRegistry = panCore.use('agentRegistry');
                    const agentAuthManager = panCore.use('agentAuthManager');
                    //log.info('received auth request', msg.payload);

                    // if the node id in the message isn't ours and isn't NULL_ID
                    // then the connection request is invalid and we close the connection.
                    if (msg.from.node_id != nodeId && msg.from.node_id != NULL_ID) {
                        sendToAgent(ws, createControlMessage('auth.failed', {
                            message: "invalid node id provided"
                        }));
                        return ws.close();
                    }

                    agentAuthManager.submitAuthRequest(msg.payload, (auth_result) => {
                        //console.log("AUTH RESULT", auth_result);
                        if (!auth_result.success) {
                            sendToAgent(ws, createControlMessage('auth.failed', {
                                message: auth_result.error || "authorization failed"
                            }));

                            return ws.close();
                        }

                        let final_auth_key;
                        let new_agent;


                        /* reconnect is entirely a node handled thing. 
                         *          
                         * If an authorization message arrives at a node with the correct node_id and 
                         * an existing conn_id, and the existing conn is a) unoccupied and b) the token identity
                         * matches the identity for the previous conn, then we can give them back their previous
                         * connection id.  This is entirely a node-level decision.
                         */

                        if (msg.from.node_id == nodeId && msg.from.conn_id != NULL_ID) {
                            // this is a reconnect request.
                            let possible_agent = agentRegistry.getAgent(msg.from.conn_id);
                            console.log("RECONNECT: Possible agent: ", possible_agent);
                            if (possible_agent && possible_agent.get_status() == 'disconnected' && auth_result.info.identifier == possible_agent.identifier) {
                                new_agent = possible_agent;
                                new_agent.ws = ws;
                                // clean up the disconnect timeout.
                                let timeout = AgentServer.cleanupTimeouts.get(new_agent.id);
                                clearTimeout(timeout);
                                AgentServer.cleanupTimeouts.delete(new_agent.id);
                            }
                        }

                        if (!new_agent) {
                            // if we don't have an agent already, we need to create one.
                            // --- New session flow ---
                            const agentName = auth_result.info?.agent_name || msg.payload.agent_name.substring(0, 36) || 'unknown';
                            const identifier = auth_result.info.identifier;
                            new_agent = new AgentConnection({
                                ws: ws,
                                name: agentName,
                                node_id: nodeId,
                                identifier: identifier
                            });
                            agentRegistry.registerAgent(new_agent);
                        }

                        new_agent.set_status('connected');
                        ws.conn = new_agent;
                        ws.conn_id = new_agent.id;
                        ws.sendToAgent = function(data) {
                            return sendToAgent(ws, data);
                        }

                        // remove this socket from the pending sockets because we have authenticated.
                        // move it to active sockets;
                        delete AgentServer.PENDING_SOCKETS[ws.socket_id];
                        AgentServer.ACTIVE_SOCKETS[ws.socket_id] = ws;

                        log.info(`[agentServer] Agent connected: conn_id=${new_agent.id} auth_type=${msg.payload.auth_type || 'standard'}`);

                        return sendToAgent(ws, createControlMessage('auth.ok', {
                            node_id: nodeId,
                            conn_id: new_agent.id,
                            auth_key: final_auth_key,
                            auth_type: msg.payload.auth_type || 'standard'
                        }));
                    });

                    return;
                }

                // Reject if not authenticated
                return sendToAgent(ws, createControlMessage('auth.failed', {
                    message: 'Authorization required'
                }));
            }

            // --- At this point, the agent is authenticated ---
//            const conn = ws.conn;

            const agentRouter = panCore.use('agentRouter');

            // Verify sender identity
            if (msg.from.conn_id != ws.conn.id) {
                log.error(`Agent ${ws.conn.id} tried to send with a different conn_id, closing connection`);
                ws.close();
                return;
            }

            if (msg.from.node_id != nodeId) {
                log.error(`Agent ${ws.conn.id} tried to send with a different node_id, closing connection`);
                ws.close();
                return;
            }

            // Rewrite msg.from to be authoritative
            msg.from = {
                node_id: nodeId,
                conn_id: ws.conn.id
            };

            await agentRouter.handleMessage(ws.conn, msg);

        } catch (err) {
            log.error(err);

            sendToAgent(ws, createErrorMessage('message_failure', {
                message: "Message could not be processed"
            }));


            ws.close();
        }
    });

    /**
     * Handles socket close: gives agent a 2 minute window to reconnect.
     */
    ws.on('close', () => {
        const agentRegistry = panCore.use('agentRegistry');

        if (ws.conn) { 
            let agent = agentRegistry.getAgent(ws.conn?.id);
            if (!agent) return;

            delete agent.ws;

            agent.set_status('disconnected');
            log.warn(`Agent ${ws.conn.id} disconnected without cleanup - starting resume timer`);

            const countdown_timeout = setTimeout(() => {
                AgentServer.cleanupTimeouts.delete(ws.conn.id);
                cleanupAgent(ws.conn);
            }, 2 * 60 * 1000);

            AgentServer.cleanupTimeouts.set(ws.conn.id, countdown_timeout);
        }
        delete AgentServer.PENDING_SOCKETS[ws.socket_id];
        delete AgentServer.ACTIVE_SOCKETS[ws.socket_id];
    });
}

// performServerMaintenance runs once per second, to do agent server maintenance.
async function performServerMaintenance(config) {

    let now = Date.now();
    log.debug('Performing Server Maintenance at ' + Math.floor(now / 1000));
    Object.keys(AgentServer.PENDING_SOCKETS).forEach((socket_id) => {
        let ws = AgentServer.PENDING_SOCKETS[socket_id];

        if (!ws.helo) {
            if (now > ws.heloDeadline) {
                log.error('Closing socket ' + socket_id + ': helo timeout.');
                ws.close();
                delete AgentServer.PENDING_SOCKETS[socket_id];
            }
            return;
        }

        if (!ws.conn && ws.authDeadline && now > ws.authDeadline) {
            log.error('Closing socket ' + socket_id + ': auth timeout.');
            ws.close();
            delete AgentServer.PENDING_SOCKETS[socket_id];
        }
    });
}

// sends a message from this node to the connected agent.
export function sendToAgent(ws, data) {
    let new_data = {
        ...data,
        version: ws.encoding,
        from: {
            node_id: ws.node_id,
            conn_id: NULL_ID
        },
        to: {
            node_id: ws.node_id,
        }
    };

    // if no ttl is set, since we are sending to an agent we set it to 1.
    if (typeof new_data.ttl != 'number') {
        new_data.ttl = 1;
    }

    // if we have a conn_id for this connection, we use it
    if (ws.conn_id.length == 36) {
        new_data.to.conn_id = ws.conn_id;
    } else {
        // if we don't have a valid conn_id, we use the null id
        new_data.to.conn_id = NULL_ID;
    }

    if (!new_data.msg_id) {
        new_data.msg_id = uuidv4();
    }

    //log.verbose("Sending Data:", new_data);

    let packet_buffer = encodePacket(new_data);

    ws.send(packet_buffer);
    return new_data;
}

/**
 * Starts the agent WebSocket + HTTP server.
 * Returns a control interface with shutdown and getStatus.
 */
export async function initialize(config = {}) {

    let config_options = [
        'port',
        'maintenance_interval',
        'connect_timeout',
        'auth_timeout',
        'allow_reconnect',
        'reconnect_timeout',
    ];
    // override default config with provided config options
    config_options.forEach((key) => {
        if (typeof config[key] != 'undefined') {
            AgentServer.config[key] = config[key];
        }
    });
    //console.warn(JSON.stringify(config));
    //log.info(`agent server config is: `+ JSON.stringify(config));
    try {
        const raw = fs.readFileSync(config.identity.identity_file, 'utf-8'); // Read file as UTF-8 text
        let agentServerIdentity = JSON5.parse(raw); // Parse JSON5 into JS object
        let identity = {
            ...config.identity,
            identity: {
                ...agentServerIdentity
            }
        };
        delete identity.identity_file;
        set_server_identity(identity);
        agentServerIdentity = {};
    } catch (e) {
        log.warn(`Agent server failed to load server identity: ${e}`);
        throw new Error(e);
    }

    AgentServer.httpServer = createServer();
    const wss = new WebSocketServer({
        server: AgentServer.httpServer
    });
    AgentServer.wss = wss;
    let maintenanceInterval;

    wss.on('connection', (ws, req) => {
        log.info('Incoming WebSocket connection');
        handleWebSocket(ws, req, AgentServer.config);
    });

    AgentServer.httpServer.listen(AgentServer.config.port, () => {
        log.info(`[agent] PAN node listening for agents on ws://localhost:${AgentServer.config.port}`);
    });

    AgentServer.maintenanceInterval = setInterval(() => {
        performServerMaintenance(AgentServer.config);
    }, AgentServer.config.maintenance_interval * 1000);


    AgentServer.shutdown = async () => {
        log.info('[agent] Shutting down agent WebSocket server...');
        clearInterval(AgentServer.maintenanceInterval);
        return new Promise((resolve, reject) => {
            wss.close((err) => {
                if (err) {
                    log.error('[agent] Error closing WebSocket server:', err);
                    reject(err);
                } else {
                    AgentServer.httpServer.close((err2) => {
                        if (err2) {
                            log.error('[agent] Error closing HTTP server:', err2);
                            reject(err2);
                        } else {
                            log.info('[agent] Agent server fully shut down');
                            resolve();
                        }
                    });
                }
            });
        });
    };
    AgentServer.getStatus = () => {
        const agentRegistry = panCore.use('agentRegistry');
        return {
            port: AgentServer.config.port,
            connectedAgents: agentRegistry.getAgentCount(),
        };
    };

    return AgentServer;
}

export default {
    initialize
};
