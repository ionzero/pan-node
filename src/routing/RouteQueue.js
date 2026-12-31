// RouteQueue.js
//
// Direct messages that have no way to their node at the moment, because we have
// just lost the connection to a peer (see Routing.md).
//
// PAN does not store messages for later. This is only here because nodes restart,
// and connections break for a second. A peer gets a short time to come back,
// counted from when we lost it. Until then, messages for the nodes behind it wait
// here. As soon as there is a route again, the same or another one, they go on in
// the order in which they came. When the time is over, they are dropped, and from
// then on nothing waits for these nodes any more.

import { WaitingList } from '../utils/WaitingList.js';

export class RouteQueue {
    #lostAt = new Map();   // ID of a node that we lost the way to → when
    #waiting;
    #timer = null;

    /**
     * @param {object} options
     * @param {object} options.limits - Looked up each time, so they can change.
     * @param {number} options.limits.restart_window - In seconds. With 0, nothing
     *   ever waits.
     * @param {number} options.limits.max_waiting_bytes
     * @param {QueueBudget} options.budget
     * @param {object} [options.timers] - For tests that cannot wait.
     * @param {() => number} [options.now] - The same.
     */
    constructor({ limits, budget, timers = globalThis, now = () => performance.now() }) {
        this.limits = limits;
        this.timers = timers;
        this.now = now;
        this.#waiting = new WaitingList({ getMaxBytes: () => limits.max_waiting_bytes, budget });
    }

    get length() {
        return this.#waiting.length;
    }

    /** Must be called when a peer no longer has a route to these nodes, or is gone. */
    nodesLost(nodeIds) {
        this.#forgetOld();
        for (const nodeId of nodeIds) {
            // Setting it again would not move it to the end of the order.
            this.#lostAt.delete(nodeId);
            this.#lostAt.set(nodeId, this.now());
        }
    }

    /** Returns whether a route to this node may come back in a moment. */
    isReturnExpected(nodeId) {
        const lostAt = this.#lostAt.get(nodeId);
        return lostAt !== undefined && this.#msLeft(lostAt) > 0;
    }

    #msLeft(lostAt) {
        return lostAt + this.limits.restart_window * 1000 - this.now();
    }

    /**
     * Lets a message wait. Use this only if isReturnExpected() says so.
     *
     * @param {object} message
     * @param {string} message.nodeId - Where it has to go.
     * @param {number} message.size - In bytes.
     * @param {() => boolean} message.hasRoute - Whether it could go on now. Two
     *   messages to the same node can differ in this, because none may go back to
     *   the peer that it came from.
     * @param {() => void} message.onRoute - Has to send it on.
     * @param {(reason: string) => void} message.onDropped
     */
    add(message) {
        this.#waiting.add(message);
        this.#startTimer();
    }

    /** Must be called when there may be new routes. */
    routesChanged() {
        const messages = this.#takeAll((message) => message.hasRoute());
        for (const message of messages) {
            message.onRoute();
        }
    }

    #takeAll(isWanted) {
        const messages = [...this.#waiting].filter(isWanted);
        for (const message of messages) {
            this.#waiting.remove(message);
        }
        return messages;
    }

    /** One timer is enough. It is for the node whose time is over first. */
    #startTimer() {
        if (this.#timer !== null || this.#waiting.length === 0) {
            return;
        }
        const [longestAgo = this.now()] = this.#lostAt.values();
        this.#timer = this.timers.setTimeout(() => {
            this.#timer = null;
            this.#dropLate();
            this.#startTimer();
        }, Math.max(this.#msLeft(longestAgo), 0));
        // A node that is stopping does not have to wait for this.
        this.#timer.unref?.();
    }

    #dropLate() {
        this.#forgetOld();
        const late = this.#takeAll(({ nodeId }) => !this.isReturnExpected(nodeId));
        for (const { onDropped } of late) {
            onDropped('no_route');
        }
    }

    // Nodes are in the order in which we lost them, the longest ago first.
    #forgetOld() {
        for (const [nodeId, lostAt] of this.#lostAt) {
            if (this.#msLeft(lostAt) > 0) {
                return;
            }
            this.#lostAt.delete(nodeId);
        }
    }
}
