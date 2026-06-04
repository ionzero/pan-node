/**
 * wsLinkManager.js
 *
 * Manages WebSocket peer links used for node-to-node traffic.
 * Keeps outbound links keyed by URL and provides helpers for
 * lifecycle operations.
 */

import WebSocket from 'ws';
import WsPeerLink from '../links/wsPeerLink.js';

/**
 * Creates a manager for websocket peer links.
 *
 * @param {object} options
 * @param {(ws: WebSocket, link: WsPeerLink) => void} [options.onConnection] - callback used to attach handlers.
 */
export function createWsLinkManager(options = {}) {
    const outboundLinks = new Map();
    const onConnection = options.onConnection;

    /**
     * Creates a wrapped link for an inbound websocket.
     *
     * @param {WebSocket} ws
     * @returns {WsPeerLink}
     */
    function createInboundLink(ws) {
        const link = new WsPeerLink({
            ws,
            role: 'inbound',
            state: 'new'
        });

        if (typeof onConnection === 'function') {
            onConnection(ws, link);
        }

        return link;
    }

    /**
     * Connects to an outbound peer URL and returns its wrapped link.
     *
     * @param {object} peerConfig
     * @param {string} peerConfig.url
     * @param {string} [peerConfig.expect_urn]
     * @param {string} [peerConfig.expect_node_id]
     * @returns {WsPeerLink|null}
     */
    function connectOutboundPeer(peerConfig) {
        if (!peerConfig?.url) {
            return null;
        }

        const ws = new WebSocket(peerConfig.url);
        const link = new WsPeerLink({
            ws,
            role: 'outbound',
            state: 'await_iam',
            expectedUrn: peerConfig.expect_urn,
            expectedNodeId: peerConfig.expect_node_id
        });

        outboundLinks.set(peerConfig.url, link);

        if (typeof onConnection === 'function') {
            onConnection(ws, link);
        }

        return link;
    }

    /**
     * Closes all outbound links managed by this instance.
     */
    function shutdown() {
        outboundLinks.forEach((link) => {
            link.close();
        });
        outboundLinks.clear();
    }

    return {
        createInboundLink,
        connectOutboundPeer,
        shutdown,
        getOutboundLinks: () => outboundLinks,
        getOutboundCount: () => outboundLinks.size
    };
}

export default {
    createWsLinkManager
};
