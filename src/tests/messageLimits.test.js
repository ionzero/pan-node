import assert from 'node:assert/strict';
import { MessageLimits } from '../utils/messageLimits.js';

describe('MessageLimits', () => {
    const settings = { message_limit: 10, window_seconds: 5, disconnect_threshold: 3, error_reset_window: 60 };
    let limits;
    let start;

    beforeEach(() => {
        limits = new MessageLimits(settings);
        start = limits.lastRefillAt;
    });

    function countAllowed(attempts, now) {
        let allowed = 0;
        for (let i = 0; i < attempts; i++) {
            if (limits.allowMessage(now)) {
                allowed++;
            }
        }
        return allowed;
    }

    it('allows a burst up to the limit, and no more', () => {
        assert.equal(countAllowed(100, start), 10);
    });

    it('allows messages again at the configured rate', () => {
        countAllowed(100, start);
        // 10 messages in 5 seconds is 2 per second.
        assert.equal(countAllowed(100, start + 1000), 2);
    });

    it('never saves up more than one full burst', () => {
        assert.equal(countAllowed(100, start + 3600 * 1000), 10);
    });

    it('takes nothing away when the clock is set back', () => {
        assert.equal(countAllowed(100, start - 3600 * 1000), 10);
    });

    it('reports too many errors at the threshold', () => {
        assert.equal(limits.recordError(start), false);
        assert.equal(limits.recordError(start), false);
        assert.equal(limits.recordError(start), true);
    });

    it('forgets errors after a quiet period', () => {
        limits.recordError(start);
        limits.recordError(start);
        assert.equal(limits.recordError(start + 61 * 1000), false);
    });
});
