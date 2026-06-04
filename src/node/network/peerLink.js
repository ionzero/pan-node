/**
 * peerLink.js
 *
 * Base abstraction for a peer link, regardless of transport.
 * Concrete implementations (WebSocket, local, etc.) should provide
 * transport behavior while sharing link metadata/state handling here.
 */

/**
 * Generic peer link model.
 */
export default class PeerLink {
    /**
     * Creates a new peer link.
     *
     * @param {object} options
     * @param {'inbound'|'outbound'} options.role - link direction role.
     * @param {string} [options.expectedUrn] - expected remote URN for outbound links.
     * @param {string} [options.expectedNodeId] - expected remote node ID for outbound links.
     */
    constructor(options = {}) {
        this.role = options.role || 'inbound';
        this.state = options.state || 'new';
        this.expectedUrn = options.expectedUrn;
        this.expectedNodeId = options.expectedNodeId;

        this.remoteNodeId = options.remoteNodeId || null;
        this.remoteUrn = options.remoteUrn || null;
        this.nonce = null;
    }

    /**
     * Sets the remote node ID once known.
     *
     * @param {string} nodeId
     */
    setRemoteNodeId(nodeId) {
        this.remoteNodeId = nodeId;
    }

    /**
     * Sets the remote URN once known.
     *
     * @param {string} urn
     */
    setRemoteUrn(urn) {
        this.remoteUrn = urn;
    }

    /**
     * Sets the active state for handshake/lifecycle transitions.
     *
     * @param {string} state
     */
    setState(state) {
        this.state = state;
    }

    /**
     * Sets the current handshake nonce.
     *
     * @param {string} nonce
     */
    setNonce(nonce) {
        this.nonce = nonce;
    }

    /**
     * Returns true when the link has completed auth.
     */
    isAuthed() {
        return this.state === 'authed';
    }

    /**
     * Sends a packet over the link transport.
     * Must be implemented by concrete classes.
     *
     * @param {Uint8Array|Buffer} packet
     */
    send(packet) {
        throw new Error('PeerLink.send() must be implemented by transport link');
    }

    /**
     * Closes the link transport.
     * Must be implemented by concrete classes.
     */
    close() {
        throw new Error('PeerLink.close() must be implemented by transport link');
    }
}
