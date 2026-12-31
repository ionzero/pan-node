// What waits for one actor or peer that is slow or away.

import assert from 'node:assert/strict';
import { DEFAULTS } from '../defaults.js';
import { MESSAGE_OVERHEAD } from '../utils/WaitingList.js';
import { QueueBudget } from '../utils/QueueBudget.js';
import { SendQueue } from '../utils/SendQueue.js';

const MESSAGE_SIZE = 100;
const SIZE_IN_QUEUE = MESSAGE_SIZE + MESSAGE_OVERHEAD;

/** A socket whose other side takes messages only when a test says so. */
class SlowSocket {
    OPEN = 1;
    readyState = 1;
    sent = [];
    #untaken = [];

    get bufferedAmount() {
        return this.#untaken.reduce((sum, { size }) => sum + size, 0);
    }

    send(bytes, callback) {
        this.sent.push(bytes[0]);
        this.#untaken.push({ size: bytes.length, callback });
    }

    /** Takes everything, but the callbacks come only with the next takeAll(). */
    takeQuietly() {
        this.#untaken.forEach((message) => { message.size = 0; });
    }

    takeAll() {
        while (this.#untaken.length > 0) {
            this.#untaken.shift().callback();
        }
    }
}

describe('SendQueue', () => {
    let limits;
    let budget;
    let socket;
    let queue;
    let events;

    // Every message is 100 bytes, and starts with its number.
    const makeMessage = (number) => new Uint8Array(MESSAGE_SIZE).fill(number);
    const send = (number) => queue.sendMessage(makeMessage(number), {
        onDropped: (reason) => events.push(`${number} ${reason}`)
    });
    const sendAll = (...numbers) => numbers.forEach(send);

    const createQueue = () => new SendQueue({
        getMaxBytes: () => limits.max_queue_bytes,
        budget,
        onStuck: () => events.push('stuck'),
        onFallingBehind: () => events.push('behind'),
        onCaughtUp: (count) => events.push(`caught up, ${count} dropped`)
    });

    beforeEach(() => {
        limits = { max_queue_bytes: 3 * SIZE_IN_QUEUE };
        // The socket takes one message at a time.
        budget = new QueueBudget({ ...DEFAULTS.queues, max_in_socket_bytes: 1, max_urgent_bytes: 1000 });
        events = [];
        socket = new SlowSocket();
        queue = createQueue();
        queue.attach(socket);
    });

    it('sends at once to someone who is fast enough', () => {
        send(1);
        assert.deepEqual(socket.sent, [1]);
        assert.equal(budget.usedBytes, 0);
    });

    it('gives a slow socket only a little, and goes on in order when it can', () => {
        sendAll(1, 2, 3);
        assert.deepEqual(socket.sent, [1]);
        assert.equal(budget.usedBytes, 2 * SIZE_IN_QUEUE);

        socket.takeAll();
        assert.deepEqual(socket.sent, [1, 2, 3]);
        assert.equal(budget.usedBytes, 0);
        assert.deepEqual(events, []);
    });

    it('lets nobody overtake those who wait, even if the socket is free again', () => {
        sendAll(1, 2);
        socket.takeQuietly();
        send(3);
        assert.deepEqual(socket.sent, [1]);
        socket.takeAll();
        assert.deepEqual(socket.sent, [1, 2, 3]);
    });

    it('drops the oldest when it is full, and says how many when it has caught up', () => {
        sendAll(1, 2, 3, 4, 5, 6);
        assert.deepEqual(events, ['2 queue_full', 'behind', '3 queue_full']);

        events.length = 0;
        socket.takeAll();
        assert.deepEqual(socket.sent, [1, 4, 5, 6]);
        assert.deepEqual(events, ['caught up, 2 dropped']);
    });

    it('starts to count again after that', () => {
        sendAll(1, 2, 3, 4, 5);
        socket.takeAll();
        events.length = 0;
        sendAll(1, 2, 3, 4, 5);
        socket.takeAll();
        assert.deepEqual(events, ['2 queue_full', 'behind', 'caught up, 1 dropped']);
    });

    it('drops everything that cannot go out at once with a limit of 0', () => {
        limits.max_queue_bytes = 0;
        sendAll(1, 2);
        assert.deepEqual(socket.sent, [1]);
        assert.deepEqual(events, ['2 queue_full', 'behind']);
    });

    it('follows a limit that is lowered while messages wait', () => {
        sendAll(1, 2, 3, 4);
        limits.max_queue_bytes = SIZE_IN_QUEUE;
        send(5);
        socket.takeAll();
        assert.deepEqual(socket.sent, [1, 5]);
    });

    it('sends urgent messages first, and never drops them', () => {
        sendAll(1, 2, 3, 4);
        for (let number = 11; number <= 15; number++) {
            queue.sendUrgent(makeMessage(number));
        }
        socket.takeAll();
        assert.deepEqual(socket.sent, [1, 11, 12, 13, 14, 15, 2, 3, 4]);
    });

    it('reports someone who does not even take the urgent ones', () => {
        for (let number = 0; number <= 11; number++) {
            queue.sendUrgent(makeMessage(number));
        }
        assert.deepEqual(events, ['stuck']);
    });

    it('waits while there is no socket, and goes on with the next one', () => {
        queue.detach();
        sendAll(1, 2);
        queue.sendUrgent(makeMessage(9));
        assert.deepEqual(socket.sent, []);

        const nextSocket = new SlowSocket();
        queue.attach(nextSocket);
        nextSocket.takeAll();
        assert.deepEqual(nextSocket.sent, [9, 1, 2]);
    });

    it('waits while a socket is closing', () => {
        socket.readyState = 2;
        send(1);
        assert.deepEqual(socket.sent, []);
        queue.end('link_lost');
        assert.deepEqual(events, ['1 link_lost']);
    });

    it('gives its room back when it ends, and accepts nothing more', () => {
        sendAll(1, 2, 3);
        queue.end('no_actor');
        assert.deepEqual(events, ['2 no_actor', '3 no_actor']);
        assert.equal(budget.usedBytes, 0);
        send(4);
        assert.equal(budget.usedBytes, 0);
    });

    it('shares one limit with all others', () => {
        budget.limits.max_total_bytes = 2 * SIZE_IN_QUEUE;
        sendAll(1, 2, 3);

        const other = createQueue();
        other.sendMessage(makeMessage(7), { onDropped: (reason) => events.push(`other ${reason}`) });
        // It must not take the room of those who came first.
        assert.deepEqual(events, ['other queue_full', 'behind']);
        socket.takeAll();
        assert.deepEqual(socket.sent, [1, 2, 3]);
    });
});
