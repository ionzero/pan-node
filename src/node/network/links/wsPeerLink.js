/**
 * wsPeerLink.js
 *
 * A connection to a peer over a WebSocket.
 */

import { SendQueue } from '../../../utils/SendQueue.js';
import { log } from '../../../utils/log.js';
import PeerLink from '../peerLink.js';

// A peer that is only just fast enough could fill the log otherwise.
const WARNING_INTERVAL_MS = 60 * 1000;

export default class WsPeerLink extends PeerLink {
    #queue;
    #warnedAt = -Infinity;

    /**
     * @param {object} options
     * @param {WebSocket} options.ws
     * @param {'inbound'|'outbound'} options.role
     * @param {string} options.remoteUrn
     * @param {string} options.remoteNodeId
     * @param {object} options.protocols - See PeerLink.
     * @param {object} options.limits - The settings of the peer server. Looked up
     *   each time, so they can change.
     * @param {number} options.limits.max_queue_bytes
     * @param {QueueBudget} options.budget
     */
    constructor(options) {
        super(options);
        const { ws, limits, budget } = options;
        this.ws = ws;
        this.#queue = new SendQueue({
            getMaxBytes: () => limits.max_queue_bytes,
            budget,
            // Leaving out a routing message would be worse than closing: the two
            // nodes would then disagree without knowing it. After connecting
            // again, they tell each other everything anew.
            onStuck: () => {
                log.warn(`[node] Closing the connection with ${this.remoteUrn}: it does not read anything`);
                ws.terminate();
            },
            onFallingBehind: () => this.#warnAboutSpeed()
        });
        this.#queue.attach(ws);
    }

    #warnAboutSpeed() {
        const now = performance.now();
        if (now - this.#warnedAt > WARNING_INTERVAL_MS) {
            log.warn(`[node] Dropping messages for ${this.remoteUrn}: it is too slow`);
            this.#warnedAt = now;
        }
    }

    isOpen() {
        return this.ws.readyState === this.ws.OPEN;
    }

    send(bytes, onDropped) {
        this.#queue.sendMessage(bytes, { onDropped });
    }

    sendUrgent(bytes) {
        this.#queue.sendUrgent(bytes);
    }

    end() {
        this.isEnded = true;
        this.#queue.end('link_lost');
    }

    close() {
        this.ws.close();
    }
}
