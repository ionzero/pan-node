import assert from 'node:assert/strict';
import { SeenMessages } from '../routing/SeenMessages.js';

describe('SeenMessages', () => {
    const message = (msg_id, conn_id = 'actor') => ({ msg_id, from: { node_id: 'node', conn_id } });
    let seen;

    beforeEach(() => {
        seen = new SeenMessages({ keepSeconds: 10, maxCount: 3 });
    });

    it('recognizes a message that it has seen', () => {
        assert.equal(seen.add(message('a'), 0), true);
        assert.equal(seen.add(message('a'), 1000), false);
    });

    it('keeps messages of different senders apart', () => {
        seen.add(message('a', 'alice'), 0);
        assert.equal(seen.add(message('a', 'bob'), 0), true);
    });

    it('forgets a message after a while', () => {
        seen.add(message('a'), 0);
        assert.equal(seen.add(message('a'), 10001), true);
    });

    it('never holds more than its limit, and forgets the oldest first', () => {
        for (const id of ['a', 'b', 'c', 'd']) {
            seen.add(message(id), 0);
        }
        assert.equal(seen.keys.size, 3);
        assert.equal(seen.add(message('d'), 0), false);
        assert.equal(seen.add(message('a'), 0), true);
    });
});
