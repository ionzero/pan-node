// messageLimits.js
//
// Limits how fast one connection may send, and how many mistakes it may make.

/**
 * Keeps the counts for one connection.
 *
 * The speed limit is a "token bucket". Each message uses up one token, and
 * tokens come back at a steady rate, up to `message_limit`. A client that has
 * been quiet can therefore send a burst, but nobody can send faster than the
 * limit for long.
 */
export class MessageLimits {
    /** @param {object} settings - `spam_protection`. Looked up each time. */
    constructor(settings) {
        this.settings = settings;
        this.tokens = settings.message_limit;
        this.lastRefillAt = Date.now();
        this.errorCount = 0;
        this.lastErrorAt = 0;
    }

    /** Counts one message. Returns false if it is over the speed limit. */
    allowMessage(now = Date.now()) {
        this.refill(now);

        if (this.tokens < 1) {
            return false;
        }
        this.tokens -= 1;
        return true;
    }

    refill(now) {
        const { message_limit, window_seconds } = this.settings;
        const tokensPerSecond = message_limit / window_seconds;
        // The clock can be set back while the node runs. That must not take
        // tokens away.
        const elapsedSeconds = Math.max(0, now - this.lastRefillAt) / 1000;

        this.tokens = Math.min(message_limit, this.tokens + elapsedSeconds * tokensPerSecond);
        this.lastRefillAt = now;
    }

    /**
     * Counts one error, of any kind. Returns true if the connection has now
     * made too many and should be closed.
     */
    recordError(now = Date.now()) {
        const { disconnect_threshold, error_reset_window } = this.settings;

        if (now - this.lastErrorAt > error_reset_window * 1000) {
            this.errorCount = 0;
        }
        this.errorCount += 1;
        this.lastErrorAt = now;

        return this.errorCount >= disconnect_threshold;
    }
}
