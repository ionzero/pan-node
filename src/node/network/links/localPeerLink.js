/**
 * localPeerLink.js
 *
 * Local/in-process peer link implementation used when packets should be
 * delivered without a network transport.
 */

import PeerLink from '../peerLink.js';

/**
 * Local link that forwards packets to an in-process handler.
 */
export default class LocalPeerLink extends PeerLink {
    /**
     * Creates a local link.
     *
     * @param {object} options
     * @param {(packet: Uint8Array|Buffer) => void|Promise<void>} options.deliverFn - local delivery function.
     */
    constructor(options = {}) {
        super(options);
        this.deliverFn = options.deliverFn;
    }

    /**
     * Delivers packet to the local receiver.
     *
     * @param {Uint8Array|Buffer} packet
     */
    send(packet) {
        if (typeof this.deliverFn === 'function') {
            this.deliverFn(packet);
            return true;
        }
        return false;
    }

    /**
     * Marks this local link as closed.
     */
    close() {
        this.setState('closed');
    }

    /**
     * Returns true if local link is active.
     */
    isOpen() {
        return this.state !== 'closed';
    }
}
