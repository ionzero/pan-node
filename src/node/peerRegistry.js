/**
 * peerRegistry.js
 *
 * The peers of this node, with one link to each. Only peers that have logged in
 * are here.
 */

import panCore from '../panCore.js';
import { log } from '../utils/log.js';

export function initialize() {
    const links = new Map();  // node ID → PeerLink
    const listeners = [];

    /** `listener(event, link)` is told of each peer that is 'connected' or 'disconnected'. */
    function onChange(listener) {
        listeners.push(listener);
    }

    function tellListeners(event, link) {
        for (const listener of listeners) {
            listener(event, link);
        }
    }

    /**
     * Adds the link of a peer that has just logged in. Returns false if there
     * is a better link to that peer already. The caller must then close this
     * one.
     */
    function addPeer(link) {
        const existing = links.get(link.remoteNodeId);
        if (existing?.isOpen() && !shouldReplace(existing, link)) {
            return false;
        }

        if (existing) {
            removePeer(existing);
            existing.close();
        }
        links.set(link.remoteNodeId, link);
        log.info(`[node] Peer ${link.remoteNodeId} connected (${link.role}), as ${link.remoteUrn}`);
        tellListeners('connected', link);
        return true;
    }

    /**
     * Chooses between two links to the same peer.
     *
     * Two nodes may dial each other at the same moment. Both must then keep the
     * same connection, without asking each other, or they would close both. So
     * the one dialed by the node with the lower ID wins.
     *
     * If one node dialed twice, it has probably lost the first connection and
     * we have not noticed yet. So the newer one wins.
     */
    function shouldReplace(existing, link) {
        if (existing.role === link.role) {
            return true;
        }
        const weHaveLowerId = panCore.getNodeId() < link.remoteNodeId;
        const winningRole = weHaveLowerId ? 'outbound' : 'inbound';
        return link.role === winningRole;
    }

    /**
     * Forgets a link, and tells the routing plugins. Does nothing if the peer
     * has another link by now.
     */
    function removePeer(link) {
        if (links.get(link.remoteNodeId) === link) {
            links.delete(link.remoteNodeId);
            panCore.use('routing').peerDisconnected(link);
            // Routing knows by now that this way is gone, so what was waiting for
            // this peer finds another one.
            link.end();
            log.info(`[node] Peer ${link.remoteNodeId} disconnected`);
            tellListeners('disconnected', link);
        }
    }

    return {
        addPeer,
        removePeer,
        onChange,
        getPeer: (nodeId) => links.get(nodeId),
        getPeerCount: () => links.size,
        getAllPeers: () => [...links.values()],
        shutdown: async () => links.clear()
    };
}

export default {
    initialize
};
