/**
 * nodeServer.js
 *
 * Connections between nodes: listens for peers, and dials others. Which ones is
 * in PeerList.js, what happens on each connection in peerSession.js, and when to
 * dial again in PeerDialer.js.
 */

import { createHash } from 'crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { MAX_PACKET_SIZE } from '@ionzero/pan-util';
import panCore from '../panCore.js';
import { isUsableNodeId } from '../utils/checks.js';
import { log } from '../utils/log.js';
import { createWebServer, refuseConnection, startListening, stopListening } from '../utils/webSocketServer.js';
import { PeerDialer } from './PeerDialer.js';
import { PeerList } from './PeerList.js';
import { PeerSession } from './peerSession.js';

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

/**
 * @param {object} config - The section `peer_server`.
 * @param {object} options
 * @param {object} options.peers - The settings in peers.json5.
 * @param {object} options.routingConfig - The section `routing`.
 */
export async function initialize(config, { peers, routingConfig }) {
    const peerRegistry = panCore.use('peerRegistry');
    const peerList = new PeerList({
        ownNodeId: panCore.getNodeId(),
        peers,
        config,
        createDialer,
        getLinks: () => peerRegistry.getAllPeers(),
        getLink: (nodeId) => peerRegistry.getPeer(nodeId),
        disconnect: (link) => {
            log.info(`[node] Disconnecting ${link.remoteUrn}: it is not in the list of peers any more`);
            peerRegistry.removePeer(link);
            link.close();
        },
        onPairingsChanged: () => panCore.use('routing').knownNodesChanged()
    });

    /**
     * Decides whether a node may connect to us.
     *
     * @param {string} nodeId - What it says.
     * @param {string} urn - Who it is. That is proven already.
     * @param {object} login - Its message.
     */
    async function isAdmitted(nodeId, urn, login) {
        if (nodeId === panCore.getNodeId()) {
            log.error(`[node] ${urn} uses the ID of this node. Was a configuration copied?`);
            return false;
        }
        if (peerList.isAccepted(nodeId, urn)) {
            return true;
        }
        if (!config.ask_superactor || !isUsableNodeId(nodeId) || !peerList.isUndecided(nodeId, urn)) {
            return false;
        }
        return panCore.use('admitCommands').ask('peer', urn, login, { node_id: nodeId });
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

    /** Connects to a node once. `entry` is from PeerList.js. */
    function dial(entry) {
        const { url } = entry;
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
        ws.on('open', () => session.logIn(entry, link));
        return ws;
    }

    function createDialer(entry) {
        return new PeerDialer({
            dial: () => dial(entry),
            isConnected: () => Boolean(peerRegistry.getPeer(entry.nodeId)?.isOpen()),
            get minDelay() { return config.redial_delay_min * 1000; },
            get maxDelay() { return config.redial_delay_max * 1000; },
            get restartWindow() { return routingConfig.restart_window * 1000; }
        });
    }

    await startListening(webServer, { port: config.port });
    log.info(`[node] Listening for peers on port ${config.port}`);

    peerList.start();

    return {
        peerList,
        shutdown: async () => {
            peerList.stop();
            // Those that we dialed. stopListening() closes the others.
            peerRegistry.getAllPeers().forEach((link) => link.close());
            await stopListening(webServer, wss);
        },
        getStatus: () => ({
            port: config.port,
            connectedPeers: peerRegistry.getPeerCount()
        })
    };
}

export default {
    initialize
};
