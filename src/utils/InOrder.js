// InOrder.js
//
// Runs tasks that take a while one after the other, so that the results come in
// the order in which the tasks did. Tasks with different keys do not wait for
// each other.

export class InOrder {
    #lastTasks = new Map();  // key → a promise for the end of its last task

    /**
     * @param {*} key
     * @param {() => Promise<void>} task - Must handle its own errors.
     */
    run(key, task) {
        const lastTask = this.#lastTasks.get(key) ?? Promise.resolve();
        const thisTask = lastTask.then(task).finally(() => {
            // Without this, the map would keep every key forever.
            if (this.#lastTasks.get(key) === thisTask) {
                this.#lastTasks.delete(key);
            }
        });
        this.#lastTasks.set(key, thisTask);
    }
}
