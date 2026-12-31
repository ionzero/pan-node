// PeerDialer.js
//
// Keeps this node connected to one peer from the configuration. When there is no
// connection, it tries again and again, and never gives up: the operator wants
// this connection, and the other node may be back at any time.
//
// At first it tries often, because the peer may only be restarting, and messages
// wait for it during that time (see RouteQueue.js). After that, the time between
// tries doubles each time, up to a limit. It is also partly random, so that the
// peers of a node that restarts do not all come back at the same moment.

// A connection that lasted this long was a good one. The next try then comes
// soon again. Without this, a peer that accepts us and closes the connection
// each time would be dialed every second.
const STABLE_MS = 60 * 1000;

export class PeerDialer {
    #failures = 0;                      // Not counting those in the restart window
    #lostAt = performance.now();        // When we last had a good connection
    #timer = null;
    #socket = null;
    #isStopped = false;

    /**
     * @param {object} options
     * @param {() => WebSocket} options.dial - Starts one connection.
     * @param {() => boolean} options.isConnected - Whether there is a connection
     *   to this peer already. The peer may have dialed us.
     *
     *   The rest are looked up each time, so they can change:
     * @param {number} options.minDelay - In milliseconds.
     * @param {number} options.maxDelay
     * @param {number} options.restartWindow - How long to try often. Also in
     *   milliseconds.
     */
    constructor(options) {
        this.options = options;
    }

    start() {
        this.#try();
    }

    /** Stops trying. A connection that exists by now stays open. */
    stop() {
        this.#isStopped = true;
        clearTimeout(this.#timer);
        if (!this.options.isConnected()) {
            // This also ends a connection that is still being made.
            this.#socket?.terminate();
        }
    }

    #try() {
        // Both nodes may have each other in their configuration. Only one
        // connection can stay, so there is no point in making a second one.
        if (this.options.isConnected()) {
            this.#failures = 0;
            this.#lostAt = performance.now();
            this.#tryLater();
            return;
        }

        const startedAt = performance.now();
        this.#socket = this.options.dial();

        // This always comes in the end, also if the connection was never made.
        this.#socket.on('close', () => {
            const now = performance.now();
            if (now - startedAt >= STABLE_MS) {
                this.#failures = 0;
                this.#lostAt = now;
            } else if (now - this.#lostAt >= this.options.restartWindow) {
                this.#failures++;
            }
            this.#tryLater();
        });
    }

    #tryLater() {
        if (this.#isStopped) {
            return;
        }
        const { minDelay, maxDelay } = this.options;
        // The first failure waits minDelay, the second one twice that, and so on.
        const doublings = Math.max(this.#failures - 1, 0);
        const delay = Math.min(minDelay * 2 ** doublings, maxDelay);
        const randomPart = 0.5 + Math.random() / 2;  // From 50% to 100%
        this.#timer = setTimeout(() => this.#try(), delay * randomPart);
    }
}
