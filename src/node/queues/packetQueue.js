/**
 * packetQueue.js
 *
 * A small sequential queue used to serialize outbound packets on a link.
 * This prevents overlapping writes and gives us one place for basic
 * backpressure behavior.
 */

/**
 * Creates a packet queue for a specific send function.
 *
 * @param {object} options
 * @param {(packet: Uint8Array|Buffer) => void|Promise<void>} options.sendFn - low-level send handler.
 * @param {number} [options.maxSize=1000] - maximum number of queued packets.
 */
export function createPacketQueue(options = {}) {
    const sendFn = options.sendFn;
    const maxSize = typeof options.maxSize === 'number' ? options.maxSize : 1000;

    if (typeof sendFn !== 'function') {
        throw new Error('packetQueue requires a sendFn function');
    }

    const queue = [];
    let draining = false;
    let stopped = false;

    /**
     * Drains queued packets in FIFO order until empty.
     */
    async function drain() {
        if (draining || stopped) {
            return;
        }

        draining = true;
        try {
            while (!stopped && queue.length > 0) {
                const packet = queue.shift();
                await sendFn(packet);
            }
        } finally {
            draining = false;
        }
    }

    /**
     * Adds a packet to the queue and schedules a drain.
     *
     * @param {Uint8Array|Buffer} packet
     * @returns {boolean} true when accepted, false when dropped.
     */
    function enqueue(packet) {
        if (stopped) {
            return false;
        }

        if (queue.length >= maxSize) {
            return false;
        }

        queue.push(packet);
        drain().catch(() => {});
        return true;
    }

    /**
     * Stops the queue and clears pending packets.
     */
    function shutdown() {
        stopped = true;
        queue.length = 0;
    }

    return {
        enqueue,
        shutdown,
        getSize: () => queue.length,
        isDraining: () => draining
    };
}

export default {
    createPacketQueue
};
