/**
 * nodeServer.js
 *
 * Connections between nodes: listens for peers, and dials others. Which ones is
 * in PeerList.js, what happens on each connection in peerSession.js, and when to
 * dial again in PeerDialer.js.
 */

import { createHash } from 'crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { MAX_PACKET_SIZE, nodeIdForUrn } from '@ionzero/pan-util';
import panCore from '../panCore.js';
import { log } from '../utils/log.js';
import { DEFAULT_PEER_LIMITS } from '../utils/messageLimits.js';
import { createWebServer, refuseConnection, startListening, stopListening } from '../utils/webSocketServer.js';
import { PeerDialer } from './PeerDialer.js';
import { PeerList } from './PeerList.js';
import { PeerSession } from './peerSession.js';

const DEFAULT_CONFIG = {
    port: 5874,
    connect_timeout: 3,     // Seconds to send the helo
    auth_timeout: 10,       // Seconds to log in after that
    max_connections: 1000,
    ping_interval: 30,      // Seconds of silence before asking whether a peer is there
    silence_timeout: 90,    // Seconds of silence before giving up on it
    redial_delay_min: 1,    // Seconds before connecting again to a lost peer
    redial_delay_max: 60,   // The delay doubles with each try, up to this
    max_added_peers: 1000   // How many nodes SuperActors can add
};

/**
 * Returns what this TLS connection shows about the other side, for
 * isLinkVerified(). Returns null for a connection without TLS.
 */
function describeLink(socket, url) {
    if (!socket.encrypted) {
        return null;
    }

    const certificate = socket.getPeerCertificate();
    const fingerprint = createHash('sha256').update(certificate.raw).digest('hex');
    return {
        certificateFingerprint: fingerprint,
        // True only if a certificate authority issued it for this hostname.
        confirmedHostname: socket.authorized ? new URL(url).hostname : undefined
    };
}

export async function initialize(userConfig = {}) {
    const config = {
        ...DEFAULT_CONFIG,
        ...userConfig,
        spam_protection: { ...DEFAULT_PEER_LIMITS, ...userConfig.spam_protection }
    };
    const peering = config.peering ?? {};
    const peerList = new PeerList({ peering, maxAdded: config.max_added_peers, createDialer });

    /** Decides whether a node may connect to us. `login` is its message. */
    async function isAdmitted(urn, login) {
        if (peerList.isAccepted(urn)) {
            return true;
        }
        return peering.ask_superactor === true && panCore.use('admitCommands').ask('peer', urn, login);
    }

    const webServer = createWebServer(panCore.use('certificate'));
    const wss = new WebSocketServer({ server: webServer, maxPayload: MAX_PACKET_SIZE });

    wss.on('connection', (ws) => {
        if (wss.clients.size > config.max_connections) {
            log.warn('[node] Refused a peer connection: too many are open');
            refuseConnection(ws);
            return;
        }
        new PeerSession(ws, config).acceptLogin(isAdmitted);
    });

    // The WebSocket server repeats the errors of its web server. startListening
    // reports the ones that matter at startup, so this only keeps a later one
    // from ending the process.
    wss.on('error', (error) => {
        log.error(`[node] Server error: ${error.message}`);
    });

    function dial(peer) {
        const { url } = peer;
        const ws = new WebSocket(url, {
            maxPayload: MAX_PACKET_SIZE,
            // A host that is gone may not even refuse the connection.
            handshakeTimeout: config.connect_timeout * 1000,
            // This accepts any certificate, because a peer may have made its
            // own. The handshake then checks that it belongs to the peer.
            rejectUnauthorized: false
        });
        const session = new PeerSession(ws, config);

        let link = null;
        ws.on('upgrade', (response) => {
            link = describeLink(response.socket, url);
        });
        ws.on('open', () => session.logIn(peer, link));
        return ws;
    }

    function createDialer(peer) {
        const nodeId = nodeIdForUrn(peer.urn);
        return new PeerDialer({
            dial: () => dial(peer),
            isConnected: () => Boolean(panCore.use('peerRegistry').getPeer(nodeId)?.isOpen()),
            minDelay: config.redial_delay_min * 1000,
            maxDelay: config.redial_delay_max * 1000
        });
    }

    await startListening(webServer, { port: config.port });
    log.info(`[node] Listening for peers on port ${config.port}`);

    peerList.start();

    return {
        peerList,
        shutdown: async () => {
            peerList.stop();
            await stopListening(webServer, wss);
        },
        getStatus: () => ({
            port: config.port,
            connectedPeers: panCore.use('peerRegistry').getPeerCount()
        })
    };
}

export default {
    initialize
};
