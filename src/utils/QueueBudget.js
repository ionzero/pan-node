// QueueBudget.js
//
// How much may wait in all queues of the node together. Each queue has a limit of
// its own too, but thousands of full queues would still be too much.

export class QueueBudget {
    #usedBytes = 0;

    /**
     * @param {object} limits - The section `queues`. Looked up each time.
     */
    constructor(limits) {
        this.limits = limits;
    }

    get usedBytes() {
        return this.#usedBytes;
    }

    hasRoom(size) {
        return this.#usedBytes + size <= this.limits.max_total_bytes;
    }

    take(size) {
        this.#usedBytes += size;
    }

    giveBack(size) {
        this.#usedBytes -= size;
    }
}
