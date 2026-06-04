/**
 * wsPeerLink.js
 *
 * WebSocket-backed peer link implementation.
 */

import PeerLink from '../peerLink.js';
import { createPacketQueue } from '../../queues/packetQueue.js';

/**
 * Peer link implementation that uses a WebSocket transport.
 */
export default class WsPeerLink extends PeerLink {
    /**
     * Creates a WebSocket peer link.
     *
     * @param {object} options
     * @param {WebSocket} options.ws - underlying socket.
     * @param {'inbound'|'outbound'} options.role - link direction role.
     * @param {string} [options.expectedUrn] - expected remote URN.
     * @param {string} [options.expectedNodeId] - expected remote node ID.
     */
    constructor(options = {}) {
        super(options);

        this.ws = options.ws;
        this.queue = createPacketQueue({
            sendFn: (packet) => {
                if (this.isOpen()) {
                    this.ws.send(packet);
                }
            }
        });
    }

    /**
     * Returns true when the websocket is currently open.
     */
    isOpen() {
        return Boolean(this.ws && this.ws.readyState === this.ws.OPEN);
    }

    /**
     * Sends a packet through the queue.
     *
     * @param {Uint8Array|Buffer} packet
     * @returns {boolean}
     */
    send(packet) {
        return this.queue.enqueue(packet);
    }

    /**
     * Closes the websocket transport and drains queue state.
     */
    close() {
        this.queue.shutdown();
        if (this.ws) {
            this.ws.close();
        }
    }
}
