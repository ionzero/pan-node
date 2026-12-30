// testClock.js
//
// A clock that a test moves forward itself, so that an hour takes no time.

export class TestClock {
    now = 0;
    #timers = new Map();  // timer → { time, callback }
    #nextId = 1;

    setTimeout = (callback, delay) => {
        const id = this.#nextId++;
        this.#timers.set(id, { time: this.now + delay, callback });
        return id;
    };

    clearTimeout = (id) => {
        this.#timers.delete(id);
    };

    /** Runs every timer that is due in this time, and `afterEach` after each. */
    async advance(milliseconds, afterEach = async () => {}) {
        const end = this.now + milliseconds;

        for (let next = this.#findNext(end); next !== null; next = this.#findNext(end)) {
            const { time, callback } = this.#timers.get(next);
            this.#timers.delete(next);
            this.now = time;
            callback();
            await afterEach();
        }
        this.now = end;
    }

    #findNext(end) {
        let next = null;
        let earliest = Infinity;
        for (const [id, { time }] of this.#timers) {
            if (time <= end && time < earliest) {
                next = id;
                earliest = time;
            }
        }
        return next;
    }
}
