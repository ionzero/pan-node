/**
 * wsPeerLink.js
 *
 * A connection to a peer over a WebSocket.
 */

import { log } from '../../../utils/log.js';
import PeerLink from '../peerLink.js';

// How much may wait for a peer that is slower than we send. Without a limit,
// one slow peer could use up the memory of the node.
const MAX_WAITING_BYTES = 16 * 1024 * 1024;

export default class WsPeerLink extends PeerLink {
    /**
     * @param {object} options
     * @param {WebSocket} options.ws
     * @param {'inbound'|'outbound'} options.role
     * @param {string} options.remoteUrn
     * @param {string} options.remoteNodeId
     * @param {object} options.protocols - See PeerLink.
     */
    constructor(options) {
        super(options);
        this.ws = options.ws;
    }

    isOpen() {
        return this.ws.readyState === this.ws.OPEN;
    }

    /**
     * Sends the bytes of one packet. Closes the connection if too much is
     * waiting. Only leaving out this packet would be worse: it can be a routing
     * message, and the two nodes would then disagree without knowing it. After
     * connecting again, they tell each other everything anew.
     */
    send(packet) {
        if (!this.isOpen()) {
            return;
        }
        if (this.ws.bufferedAmount > MAX_WAITING_BYTES) {
            log.warn(`[node] Closing the connection with ${this.remoteUrn}: it is too slow`);
            this.ws.terminate();
            return;
        }
        this.ws.send(packet);
    }

    close() {
        this.ws.close();
    }
}
