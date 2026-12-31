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
        // True as soon as the node has given up this link. Until then it can be
        // closing already, and what is sent to it takes another way in the end.
        this.isEnded = false;
    }

    /** Returns whether the link can carry packets now. */
    isOpen() {
        throw new Error('isOpen() must be implemented by the transport');
    }

    /**
     * Sends a packet between actors. It may have to wait.
     *
     * @param {Uint8Array} bytes
     * @param {(reason: string) => void} [onDropped] - Called if it is not sent:
     *   'queue_full' if too much is waiting, or 'link_lost'.
     */
    send(bytes, onDropped) {
        throw new Error('send() must be implemented by the transport');
    }

    /** Sends a packet for the other node itself. These go first, and none is dropped. */
    sendUrgent(bytes) {
        throw new Error('sendUrgent() must be implemented by the transport');
    }

    /** The link is lost. Gives back every packet that is still waiting. */
    end() {
        throw new Error('end() must be implemented by the transport');
    }

    close() {
        throw new Error('close() must be implemented by the transport');
    }
}
