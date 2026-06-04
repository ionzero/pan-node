/**
 * peerRegistry.js
 *
 * Tracks peer node connections and metadata.
 */

export function initialize(config = {}) {
    const peers = new Map();

    /**
     * Registers a peer link under the remote node ID.
     *
     * @param {string} nodeId
     * @param {object} peerConnection
     * @param {object} details
     */
    function registerPeer(nodeId, peerConnection, details = {}) {
        peers.set(nodeId, {
            connection: peerConnection,
            details
        });
    }

    /**
     * Removes a peer from the registry.
     *
     * @param {string} nodeId
     */
    function unregisterPeer(nodeId) {
        peers.delete(nodeId);
    }

    /**
     * Looks up a peer entry by node ID.
     *
     * @param {string} nodeId
     */
    function getPeer(nodeId) {
        return peers.get(nodeId);
    }

    /**
     * Returns the number of registered peers.
     */
    function getPeerCount() {
        return peers.size;
    }

    /**
     * Returns all peer entries with their node IDs.
     */
    function getAllPeers() {
        return Array.from(peers.entries()).map(([nodeId, value]) => ({
            nodeId,
            ...value
        }));
    }

    /**
     * Clears all peer state during shutdown.
     */
    async function shutdown() {
        peers.clear();
    }

    return {
        registerPeer,
        unregisterPeer,
        getPeer,
        getPeerCount,
        getAllPeers,
        shutdown
    };
}

export default {
    initialize
};
