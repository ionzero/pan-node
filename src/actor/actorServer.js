/**
 * actorServer.js
 *
 * This module starts a WebSocket server to handle incoming actor connections.
 * It validates and authenticates actors, protects against spam,
 * supports reconnection (with a grace period), and routes messages
 * to the appropriate actorRouter or node handler.
 */

import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import fs from 'fs';
import JSON5 from 'json5';
import { v4 as uuidv4 } from 'uuid';
import { log, log_scrub } from '../utils/log.js';
import { cleanupActor } from './actorControl.js';
import { createControlMessage, createErrorMessage } from './actorMessages.js';
import ActorConnection  from './ActorConnection.js';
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
    validateMessageFromActor, 
    validateMessageToActor,
    encodePacket, 
    decodePacket,
} from '@ionzero/pan-util';

const DEFAULT_ACTOR_PORT = 5295;

// 60KB payload limit + JSON header
const MAX_MESSAGE_BYTES = MAX_JSON_ENVELOPE_SIZE + MAX_PAYLOAD_SIZE; 
const DEFAULT_CONNECT_TIMEOUT = 3;
const DEFAULT_AUTH_TIMEOUT = 10;

const ActorServer = {
    ACTOR_SERVER_IDENTITY: {},
    ACTIVE_SOCKETS: {},
    PENDING_SOCKETS: {},
    config: {
        port: DEFAULT_ACTOR_PORT, // Default actor connection port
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
    ActorServer.ACTOR_SERVER_IDENTITY = identity;
    
    get_server_identity = () => {
        return ActorServer.ACTOR_SERVER_IDENTITY;
    };
    set_server_identity = () => {
      log.error("[actor_server] attempting to redefine server_identity, somebody is doing something they shouldn't.");
      throw new Error('Resetting actor_server identity blocked');
    }
}

/**
 * Handles an individual WebSocket connection from an actor.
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
    ActorServer.PENDING_SOCKETS[ws.socket_id] = ws;

    ws.lastErrorTimestamp = now;
    ws.connectTimestamp = now;
    ws.heloDeadline = now + ((config.connect_timeout || DEFAULT_AUTH_TIMEOUT) * 1000);
    ws.msg_errors = 0;
    ws.conn_id = 'unknown';
    ws.node_id = nodeId;

    ws.encoding = PAN_ENCODING_JSON; // we expect JSON encoding on the actor side.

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

            sendToActor(ws, createErrorMessage('speed_limit_exceeded', {
                limit: spamResult.limit,
                window: spamResult.window
            }));

            if (ws.spamViolations >= spamResult.disconnect_threshold) {
                log.warn(`[actor] Disconnecting actor for repeated spam: ${ws.conn?.id || 'unauthenticated'}`);
                return ws.close();
            }

            return; // drop the message
        }

        // --- Message size check ---
        if (msgBuffer.length > MAX_MESSAGE_BYTES) {
            log.warn(`[actor] Message too large: ${msgBuffer.length} bytes. Limit is ${MAX_MESSAGE_BYTES}.`);
            return sendToActor(ws, createErrorMessage('bad_packet', {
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
                log.warn(`Actor ${ws.conn_id} sent a bad packet: `, msgBuffer);
                log.warn(e);
                ws.msg_errors++;
                ws.lastErrorTimestamp = now;

                sendToActor(ws, createErrorMessage('invalid_message', {
                    message: 'invalid message received'
                }));

                if (ws.msg_errors > MAX_ERRORS_BEFORE_DISCONNECT) {
                    log.error(`Actor ${ws.conn_id} disconnected: too many errors`);

                    sendToActor(ws, createErrorMessage('too_many_bad_messages', {
                        error: 'Too many bad messages received'
                    }));

                    return ws.close();
                }

                return;
            }

            // --- Reset error count if window has passed ---
            if (ws.msg_errors > 0 && (now - ws.lastErrorTimestamp) > SPAM_ERROR_RESET_WINDOW) {
                ws.msg_errors = 0;
                log.verbose(`Actor ${ws.conn_id} error count reset`);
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
                    // are. This protects actors from attempting to connect to 
                    // malicious or unknown servers.
                    if (msg.type === 'control' && msg.payload.msg_type === 'helo') {
                        // send helo message with actor-server identity
                        //log.warn(`Got helo`);
                        let server_identity = get_server_identity();
                        let helo_token = await createAttestation(server_identity.identity.urn, server_identity.identity.keypair, {
                            ...server_identity.helo_claims,
                            purpose: 'actor-helo',
                            server_name: server_identity.server_name,
                            welcome_message: server_identity.welcome_message,
                            i_am: server_identity.identity.urn,
                            exp: Math.floor(Date.now() / 1000) + 60,
                        });
                        sendToActor(ws, createControlMessage('helo', {
                            i_am: server_identity.identity.urn,
                            helo_token: helo_token
                        }));
                        ws.helo = true;
                        ws.authDeadline = now + ((config.auth_timeout || DEFAULT_AUTH_TIMEOUT) * 1000);
                        return;
                    } else {
                        // no messages allowed until after helo is sent. Close connection.
                        log.warn(`Actor message received prior to helo. ${log_scrub(msg.type)}.${log_scrub(msg.payload.msg_type)}`);
                        return ws.close();
                    }
                }

                // if we are here, we're past helo, but we don't have a connection, so we can accept an auth call.
                if (msg.type === 'control' && msg.payload.msg_type === 'auth') {
                    // decode the payload for this control message
                    const actorRegistry = panCore.use('actorRegistry');
                    const actorAuthManager = panCore.use('actorAuthManager');
                    //log.info('received auth request', msg.payload);

                    // if the node id in the message isn't ours and isn't NULL_ID
                    // then the connection request is invalid and we close the connection.
                    if (msg.from.node_id != nodeId && msg.from.node_id != NULL_ID) {
                        sendToActor(ws, createControlMessage('auth.failed', {
                            message: "invalid node id provided"
                        }));
                        return ws.close();
                    }

                    actorAuthManager.submitAuthRequest(msg.payload, (auth_result) => {
                        //console.log("AUTH RESULT", auth_result);
                        if (!auth_result.success) {
                            sendToActor(ws, createControlMessage('auth.failed', {
                                message: auth_result.error || "authorization failed"
                            }));

                            return ws.close();
                        }

                        let final_auth_key;
                        let new_actor;


                        /* reconnect is entirely a node handled thing. 
                         *          
                         * If an authorization message arrives at a node with the correct node_id and 
                         * an existing conn_id, and the existing conn is a) unoccupied and b) the token identity
                         * matches the identity for the previous conn, then we can give them back their previous
                         * connection id.  This is entirely a node-level decision.
                         */

                        if (msg.from.node_id == nodeId && msg.from.conn_id != NULL_ID) {
                            // this is a reconnect request.
                            let possible_actor = actorRegistry.getActor(msg.from.conn_id);
                            console.log("RECONNECT: Possible actor: ", possible_actor);
                            if (possible_actor && possible_actor.get_status() == 'disconnected' && auth_result.info.identifier == possible_actor.identifier) {
                                new_actor = possible_actor;
                                new_actor.ws = ws;
                                // clean up the disconnect timeout.
                                let timeout = ActorServer.cleanupTimeouts.get(new_actor.id);
                                clearTimeout(timeout);
                                ActorServer.cleanupTimeouts.delete(new_actor.id);
                            }
                        }

                        if (!new_actor) {
                            // if we don't have an actor already, we need to create one.
                            // --- New session flow ---
                            const actorName = auth_result.info?.actor_name || msg.payload.actor_name.substring(0, 36) || 'unknown';
                            const identifier = auth_result.info.identifier;
                            new_actor = new ActorConnection({
                                ws: ws,
                                name: actorName,
                                node_id: nodeId,
                                identifier: identifier
                            });
                            actorRegistry.registerActor(new_actor);
                        }

                        new_actor.set_status('connected');
                        ws.conn = new_actor;
                        ws.conn_id = new_actor.id;
                        ws.sendToActor = function(data) {
                            return sendToActor(ws, data);
                        }

                        // remove this socket from the pending sockets because we have authenticated.
                        // move it to active sockets;
                        delete ActorServer.PENDING_SOCKETS[ws.socket_id];
                        ActorServer.ACTIVE_SOCKETS[ws.socket_id] = ws;

                        log.info(`[actorServer] Actor connected: conn_id=${new_actor.id} auth_type=${msg.payload.auth_type || 'standard'}`);

                        return sendToActor(ws, createControlMessage('auth.ok', {
                            node_id: nodeId,
                            conn_id: new_actor.id,
                            auth_key: final_auth_key,
                            auth_type: msg.payload.auth_type || 'standard'
                        }));
                    });

                    return;
                }

                // Reject if not authenticated
                return sendToActor(ws, createControlMessage('auth.failed', {
                    message: 'Authorization required'
                }));
            }

            // --- At this point, the actor is authenticated ---
//            const conn = ws.conn;

            const actorRouter = panCore.use('actorRouter');

            // Verify sender identity
            if (msg.from.conn_id != ws.conn.id) {
                log.error(`Actor ${ws.conn.id} tried to send with a different conn_id, closing connection`);
                ws.close();
                return;
            }

            if (msg.from.node_id != nodeId) {
                log.error(`Actor ${ws.conn.id} tried to send with a different node_id, closing connection`);
                ws.close();
                return;
            }

            // Rewrite msg.from to be authoritative
            msg.from = {
                node_id: nodeId,
                conn_id: ws.conn.id
            };

            await actorRouter.handleMessage(ws.conn, msg);

        } catch (err) {
            log.error(err);

            sendToActor(ws, createErrorMessage('message_failure', {
                message: "Message could not be processed"
            }));


            ws.close();
        }
    });

    /**
     * Handles socket close: gives actor a 2 minute window to reconnect.
     */
    ws.on('close', () => {
        const actorRegistry = panCore.use('actorRegistry');

        if (ws.conn) { 
            let actor = actorRegistry.getActor(ws.conn?.id);
            if (!actor) return;

            delete actor.ws;

            actor.set_status('disconnected');
            log.warn(`Actor ${ws.conn.id} disconnected without cleanup - starting resume timer`);

            const countdown_timeout = setTimeout(() => {
                ActorServer.cleanupTimeouts.delete(ws.conn.id);
                cleanupActor(ws.conn);
            }, 2 * 60 * 1000);

            ActorServer.cleanupTimeouts.set(ws.conn.id, countdown_timeout);
        }
        delete ActorServer.PENDING_SOCKETS[ws.socket_id];
        delete ActorServer.ACTIVE_SOCKETS[ws.socket_id];
    });
}

// performServerMaintenance runs once per second, to do actor server maintenance.
async function performServerMaintenance(config) {

    let now = Date.now();
    log.debug('Performing Server Maintenance at ' + Math.floor(now / 1000));
    Object.keys(ActorServer.PENDING_SOCKETS).forEach((socket_id) => {
        let ws = ActorServer.PENDING_SOCKETS[socket_id];

        if (!ws.helo) {
            if (now > ws.heloDeadline) {
                log.error('Closing socket ' + socket_id + ': helo timeout.');
                ws.close();
                delete ActorServer.PENDING_SOCKETS[socket_id];
            }
            return;
        }

        if (!ws.conn && ws.authDeadline && now > ws.authDeadline) {
            log.error('Closing socket ' + socket_id + ': auth timeout.');
            ws.close();
            delete ActorServer.PENDING_SOCKETS[socket_id];
        }
    });
}

// sends a message from this node to the connected actor.
export function sendToActor(ws, data) {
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

    // if no ttl is set, since we are sending to an actor we set it to 1.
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
 * Starts the actor WebSocket + HTTP server.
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
            ActorServer.config[key] = config[key];
        }
    });
    //console.warn(JSON.stringify(config));
    //log.info(`actor server config is: `+ JSON.stringify(config));
    try {
        const raw = fs.readFileSync(config.identity.identity_file, 'utf-8'); // Read file as UTF-8 text
        let actorServerIdentity = JSON5.parse(raw); // Parse JSON5 into JS object
        let identity = {
            ...config.identity,
            identity: {
                ...actorServerIdentity
            }
        };
        delete identity.identity_file;
        set_server_identity(identity);
        actorServerIdentity = {};
    } catch (e) {
        log.warn(`Actor server failed to load server identity: ${e}`);
        throw new Error(e);
    }

    ActorServer.httpServer = createServer();
    const wss = new WebSocketServer({
        server: ActorServer.httpServer
    });
    ActorServer.wss = wss;
    let maintenanceInterval;

    wss.on('connection', (ws, req) => {
        log.info('Incoming WebSocket connection');
        handleWebSocket(ws, req, ActorServer.config);
    });

    ActorServer.httpServer.listen(ActorServer.config.port, () => {
        log.info(`[actor] PAN node listening for actors on ws://localhost:${ActorServer.config.port}`);
    });

    ActorServer.maintenanceInterval = setInterval(() => {
        performServerMaintenance(ActorServer.config);
    }, ActorServer.config.maintenance_interval * 1000);


    ActorServer.shutdown = async () => {
        log.info('[actor] Shutting down actor WebSocket server...');
        clearInterval(ActorServer.maintenanceInterval);
        return new Promise((resolve, reject) => {
            wss.close((err) => {
                if (err) {
                    log.error('[actor] Error closing WebSocket server:', err);
                    reject(err);
                } else {
                    ActorServer.httpServer.close((err2) => {
                        if (err2) {
                            log.error('[actor] Error closing HTTP server:', err2);
                            reject(err2);
                        } else {
                            log.info('[actor] Actor server fully shut down');
                            resolve();
                        }
                    });
                }
            });
        });
    };
    ActorServer.getStatus = () => {
        const actorRegistry = panCore.use('actorRegistry');
        return {
            port: ActorServer.config.port,
            connectedActors: actorRegistry.getActorCount(),
        };
    };

    return ActorServer;
}

export default {
    initialize
};
