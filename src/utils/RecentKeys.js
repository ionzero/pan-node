// RecentKeys.js
//
// Remembers a limited number of keys for a limited time.

export class RecentKeys {
    // Key → when it was added. A Map keeps the order in which keys were added,
    // so the oldest are always first.
    #addedAt = new Map();

    /**
     * @param {object} options
     * @param {number} options.keepSeconds
     * @param {number} options.maxCount - Above this, the oldest are forgotten
     *   early.
     */
    constructor({ keepSeconds, maxCount }) {
        this.keepMs = keepSeconds * 1000;
        this.maxCount = maxCount;
    }

    get size() {
        return this.#addedAt.size;
    }

    has(key) {
        return this.#addedAt.has(key);
    }

    /** Remembers a key. Returns false if it was here already. */
    add(key, now = performance.now()) {
        this.#forgetOld(now);
        if (this.#addedAt.has(key)) {
            return false;
        }
        this.#addedAt.set(key, now);
        return true;
    }

    #forgetOld(now) {
        for (const [key, addedAt] of this.#addedAt) {
            const isExpired = now - addedAt > this.keepMs;
            const isFull = this.#addedAt.size >= this.maxCount;
            if (!isExpired && !isFull) {
                return;
            }
            this.#addedAt.delete(key);
        }
    }
}
