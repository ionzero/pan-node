/**
 * peerLink.js
 *
 * A connection to a peer that has logged in, whatever carries it. Subclasses
 * add the transport.
 */
export default class PeerLink {
    /**
     * @param {object} options
     * @param {'inbound'|'outbound'} options.role - Outbound if we dialed it.
     * @param {string} options.remoteNodeId
     * @param {string} options.remoteUrn
     * @param {{node: string|null, group: string|null}} options.protocols - The
     *   routing protocols that both nodes agreed on.
     */
    constructor({ role, remoteNodeId, remoteUrn, protocols }) {
        this.role = role;
        this.remoteNodeId = remoteNodeId;
        this.remoteUrn = remoteUrn;
        this.protocols = protocols;
    }

    /** Returns whether the link can carry packets now. */
    isOpen() {
        throw new Error('isOpen() must be implemented by the transport');
    }

    /** Sends the bytes of one packet. */
    send(packet) {
        throw new Error('send() must be implemented by the transport');
    }

    close() {
        throw new Error('close() must be implemented by the transport');
    }
}
