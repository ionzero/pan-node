/**
 * nodeServer.js
 *
 * WebSocket server/client for node-to-node links.
 * Implements node-only control handshake:
 *  - incoming: empty helo -> iam -> auth
 *  - outgoing: helo -> iam -> auth -> auth.ok
 */

import fs from 'fs';
import JSON5 from 'json5';
import { WebSocketServer } from 'ws';
import { v4 as uuidv4 } from 'uuid';
import panCore from '../panCore.js';
import { log } from '../utils/log.js';
import { createAttestation, validateVouchToken } from 'vouchsafe';
import {
    PAN_ENCODING_BINARY,
    NULL_ID,
    decodePacket,
    encodePacket
} from '@ionzero/pan-util';
import nodeMessages from '../utils/nodeMessages.js';
import { createWsLinkManager } from './network/linkManagers/wsLinkManager.js';

const DEFAULT_NODE_PORT = 5874;
const NODE_CONTROL_PACKET_TYPE = 0x80;
const NODE_AUTH_PURPOSE = 'node-auth';

const NodeServer = {
    config: {
        port: DEFAULT_NODE_PORT,
        max_connections: 1000,
        peering: {
            trusted_identities: [],
            outbound_peers: []
        },
        identity: {
            identity_file: null
        }
    },
    wss: null,
    identity: null,
    wsLinkManager: null
};

function getPacketTypeByte(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    return bytes[6];
}

function decodePayload(payload) {
    if (!payload || payload.length === 0) {
        return null;
    }

    const text = new TextDecoder().decode(payload);
    return JSON.parse(text);
}

function encodePayload(obj) {
    if (!obj) {
        return new Uint8Array(0);
    }

    return new TextEncoder().encode(JSON.stringify(obj));
}

function sendNodeControl(ws, msgType, data = {}) {
    const nodeId = panCore.getNodeId();
    const payload = msgType ? { msg_type: msgType, ...data } : null;

    const packet = {
        version: PAN_ENCODING_BINARY,
        spread: 0,
        ttl: 1,
        type: NODE_CONTROL_PACKET_TYPE,
        flags: 0,
        from: {
            node_id: nodeId,
            conn_id: NULL_ID
        },
        to: {
            id: ws.nodeLink?.remoteNodeId || NULL_ID,
            sub_id: NULL_ID
        },
        payload: encodePayload(payload)
    };

    const encoded = encodePacket(packet);
    if (ws.nodeLink && typeof ws.nodeLink.send === 'function') {
        ws.nodeLink.send(encoded);
    } else {
        ws.send(encoded);
    }
}

function getTokenNonce(decoded) {
    if (decoded?.nonce) return decoded.nonce;
    if (decoded?.session_nonce) return decoded.session_nonce;
    return null;
}

function isTrustedIdentity(urn, decoded, trusted) {
    const entry = trusted.find((item) => item.urn === urn);
    if (!entry) {
        return { ok: false, reason: 'untrusted_identity' };
    }

    if (Array.isArray(entry.purposes) && entry.purposes.length > 0) {
        if (!entry.purposes.includes(decoded?.purpose)) {
            return { ok: false, reason: 'invalid_purpose' };
        }
    }

    if (Array.isArray(entry.allow_node_ids) && entry.allow_node_ids.length > 0) {
        if (!entry.allow_node_ids.includes(decoded?.node_id)) {
            return { ok: false, reason: 'node_id_not_allowed' };
        }
    }

    return { ok: true, entry };
}

async function createNodeAuthToken(identity, nodeId, nonce) {
    if (!identity?.identity?.urn || !identity?.identity?.keypair) {
        throw new Error('node identity missing urn or keypair');
    }

    return createAttestation(identity.identity.urn, identity.identity.keypair, {
        purpose: NODE_AUTH_PURPOSE,
        node_id: nodeId,
        nonce,
        i_am: identity.identity.urn,
        exp: Math.floor(Date.now() / 1000) + 60,
    });
}

async function handleNodeMessage(ws, buffer) {
    let packet;
    let packetTypeByte;

    try {
        packet = decodePacket(buffer);
        packetTypeByte = getPacketTypeByte(buffer);
    } catch (err) {
        log.warn(`[node] bad packet from peer: ${err.message}`);
        ws.close();
        return;
    }

    const link = ws.nodeLink;

    if (!link) {
        ws.close();
        return;
    }

    if (packetTypeByte !== NODE_CONTROL_PACKET_TYPE && link.state !== 'authed') {
        ws.close();
        return;
    }

    if (packetTypeByte !== NODE_CONTROL_PACKET_TYPE) {
        if (link.state === 'authed') {
            nodeMessages.emit('inbound:node_packet', {
                packet,
                packet_type: packetTypeByte,
                link
            });
        }
        return;
    }

    let payload;
    try {
        payload = decodePayload(packet.payload);
    } catch (err) {
        log.warn(`[node] invalid JSON payload: ${err.message}`);
        ws.close();
        return;
    }

    const msgType = payload?.msg_type;

    if (link.state === 'new') {
        if (payload && payload.msg_type !== 'helo') {
            ws.close();
            return;
        }

        const allowedKeys = payload ? ['msg_type'] : [];
        if (payload && Object.keys(payload).some((key) => !allowedKeys.includes(key))) {
            ws.close();
            return;
        }

        link.remoteNodeId = packet.from.node_id;
        link.state = 'sent_iam';
        link.nonce = uuidv4();

        sendNodeControl(ws, 'iam', {
            urn: NodeServer.identity?.identity?.urn,
            session_nonce: link.nonce
        });
        return;
    }

    if (link.state === 'await_iam') {
        if (msgType !== 'iam') {
            ws.close();
            return;
        }

        if (!payload?.urn || !payload?.session_nonce) {
            ws.close();
            return;
        }

        if (link.expectedUrn && link.expectedUrn !== payload.urn) {
            ws.close();
            return;
        }

        if (link.expectedNodeId && link.expectedNodeId !== packet.from.node_id) {
            ws.close();
            return;
        }

        link.remoteNodeId = packet.from.node_id;
        link.remoteUrn = payload.urn;
        link.nonce = payload.session_nonce;
        link.state = 'auth_sent';

        try {
            const token = await createNodeAuthToken(NodeServer.identity, panCore.getNodeId(), link.nonce);
            sendNodeControl(ws, 'auth', {
                token,
                nonce: link.nonce
            });
        } catch (err) {
            log.error(`[node] failed to create auth token: ${err.message}`);
            ws.close();
        }

        return;
    }

    if (link.state === 'sent_iam') {
        if (msgType !== 'auth') {
            ws.close();
            return;
        }

        if (!payload?.token || !payload?.nonce) {
            ws.close();
            return;
        }

        if (payload.nonce !== link.nonce) {
            ws.close();
            return;
        }

        let decoded;
        try {
            decoded = await validateVouchToken(payload.token);
        } catch (err) {
            sendNodeControl(ws, 'auth.failed', { reason: 'invalid_token' });
            ws.close();
            return;
        }

        const tokenNonce = getTokenNonce(decoded);
        if (!tokenNonce || tokenNonce !== link.nonce) {
            sendNodeControl(ws, 'auth.failed', { reason: 'nonce_mismatch' });
            ws.close();
            return;
        }

        if (decoded?.node_id && decoded.node_id !== packet.from.node_id) {
            sendNodeControl(ws, 'auth.failed', { reason: 'node_id_mismatch' });
            ws.close();
            return;
        }

        const trusted = isTrustedIdentity(decoded?.iss, decoded, NodeServer.config.peering.trusted_identities || []);
        if (!trusted.ok) {
            sendNodeControl(ws, 'auth.failed', { reason: trusted.reason });
            ws.close();
            return;
        }

        link.remoteUrn = decoded?.iss;
        link.state = 'authed';

        const peerRegistry = panCore.use('peerRegistry');
        peerRegistry.registerPeer(link.remoteNodeId, ws, {
            urn: link.remoteUrn,
            role: link.role
        });

        sendNodeControl(ws, 'auth.ok', { node_id: panCore.getNodeId() });
        return;
    }

    if (link.state === 'auth_sent') {
        if (msgType === 'auth.ok') {
            link.state = 'authed';
            const peerRegistry = panCore.use('peerRegistry');
            peerRegistry.registerPeer(link.remoteNodeId, ws, {
                urn: link.remoteUrn,
                role: link.role
            });
            return;
        }

        if (msgType === 'auth.failed') {
            ws.close();
            return;
        }

        ws.close();
        return;
    }
}

function attachConnectionHandlers(ws) {
    /**
     * Handles packets received on this websocket and routes them to the
     * node handshake/data path.
     */
    ws.on('message', (buffer) => {
        handleNodeMessage(ws, buffer).catch((err) => {
            log.error(`[node] message handling error: ${err.message}`);
            ws.close();
        });
    });

    /**
     * Unregisters peer state when the transport closes.
     */
    ws.on('close', () => {
        const peerRegistry = panCore.use('peerRegistry');
        const remoteNodeId = ws.nodeLink?.remoteNodeId;
        if (remoteNodeId) {
            peerRegistry.unregisterPeer(remoteNodeId);
        }
    });
}

function handleIncomingConnection(ws) {
    ws.nodeLink = NodeServer.wsLinkManager.createInboundLink(ws);

    attachConnectionHandlers(ws);
}

function connectOutboundPeer(peerConfig) {
    if (!peerConfig?.url) {
        return;
    }

    const link = NodeServer.wsLinkManager.connectOutboundPeer(peerConfig);
    const ws = link?.ws;
    if (!ws) {
        return;
    }
    ws.nodeLink = link;

    ws.on('open', () => {
        sendNodeControl(ws, 'helo');
    });

    attachConnectionHandlers(ws);
}

function loadNodeIdentity(config) {
    if (!config?.identity?.identity_file) {
        throw new Error('node identity_file required for node peering');
    }

    const raw = fs.readFileSync(config.identity.identity_file, 'utf-8');
    const parsed = JSON5.parse(raw);

    const identity = {
        ...config.identity,
        identity: {
            ...parsed
        }
    };

    delete identity.identity_file;

    return identity;
}

export async function initialize(config = {}) {
    const configOptions = ['port', 'max_connections', 'peering', 'identity'];

    configOptions.forEach((key) => {
        if (typeof config[key] !== 'undefined') {
            if (key === 'peering' || key === 'identity') {
                NodeServer.config[key] = {
                    ...NodeServer.config[key],
                    ...config[key]
                };
            } else {
                NodeServer.config[key] = config[key];
            }
        }
    });

    NodeServer.identity = loadNodeIdentity(NodeServer.config);
    NodeServer.wsLinkManager = createWsLinkManager();

    NodeServer.wss = new WebSocketServer({
        port: NodeServer.config.port
    });

    NodeServer.wss.on('connection', handleIncomingConnection);

    NodeServer.wss.on('listening', () => {
        log.info(`[node] Node WebSocket server listening on port ${NodeServer.config.port}`);
    });

    NodeServer.wss.on('error', (err) => {
        log.error('[node] Node WebSocket server error:', err);
    });

    const outboundPeers = NodeServer.config.peering?.outbound_peers || [];
    outboundPeers.forEach((peer) => connectOutboundPeer(peer));

    return {
        shutdown: async () => {
            const closePromises = [];
            NodeServer.wsLinkManager.shutdown();

            if (NodeServer.wss) {
                closePromises.push(new Promise((resolve, reject) => {
                    NodeServer.wss.close((err) => {
                        if (err) return reject(err);
                        resolve();
                    });
                }));
            }

            await Promise.all(closePromises);
        },
        getStatus: () => {
            const peerRegistry = panCore.use('peerRegistry');
            return {
                port: NodeServer.config.port,
                connectedPeers: peerRegistry.getPeerCount?.() || 0
            };
        }
    };
}

export default {
    initialize
};
