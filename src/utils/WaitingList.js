// WaitingList.js
//
// Messages that cannot go out at the moment, oldest first. It takes up a limited
// amount of memory. When there is no more room, the oldest go, because messages
// are for people and programs that are there now, and old ones are worth less.
//
// An item is an object with:
//
//   size                its size in bytes, without the overhead
//   onDropped(reason)   called if it is dropped. Optional

// What a message needs in memory besides its own bytes, as measured. Most messages
// are small, so with their bytes alone, a limit of 1 MB could mean 12 MB.
export const MESSAGE_OVERHEAD = 1000;

export class WaitingList {
    // A Set keeps the order, and removes the first one quickly however many there
    // are. An array would have to move all the others.
    #items = new Set();
    #bytes = 0;

    /**
     * @param {object} options
     * @param {() => number} options.getMaxBytes - Asked each time, so the limit
     *   can change. With 0, nothing ever waits.
     * @param {QueueBudget} options.budget
     */
    constructor({ getMaxBytes, budget }) {
        this.getMaxBytes = getMaxBytes;
        this.budget = budget;
    }

    get length() {
        return this.#items.size;
    }

    get bytes() {
        return this.#bytes;
    }

    /** The items, oldest first. They may be removed while going through them. */
    [Symbol.iterator]() {
        return this.#items.values();
    }

    /**
     * Adds an item, and drops as many old ones as necessary. If there is no room
     * even then, it drops the new one. Returns how many it dropped.
     */
    add(item) {
        const size = item.size + MESSAGE_OVERHEAD;
        let droppedCount = 0;
        while (!this.#hasRoom(size) && this.#items.size > 0) {
            const [oldest] = this.#items;
            this.remove(oldest);
            oldest.onDropped?.('queue_full');
            droppedCount++;
        }

        if (!this.#hasRoom(size)) {
            item.onDropped?.('queue_full');
            return droppedCount + 1;
        }
        this.#items.add(item);
        this.#bytes += size;
        this.budget.take(size);
        return droppedCount;
    }

    #hasRoom(size) {
        return this.#bytes + size <= this.getMaxBytes() && this.budget.hasRoom(size);
    }

    remove(item) {
        if (this.#items.delete(item)) {
            const size = item.size + MESSAGE_OVERHEAD;
            this.#bytes -= size;
            this.budget.giveBack(size);
        }
    }

    /** Removes the oldest item, and returns it. Undefined if there is none. */
    takeFirst() {
        const [first] = this.#items;
        if (first !== undefined) {
            this.remove(first);
        }
        return first;
    }

    /** Drops everything. Returns how many items that were. */
    dropAll(reason) {
        // An item can lead to new ones when it is dropped. Those may stay.
        const items = [...this.#items];
        for (const item of items) {
            this.remove(item);
            item.onDropped?.(reason);
        }
        return items.length;
    }
}
