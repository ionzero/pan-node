// SendQueue.js
//
// Sends to one actor or peer, no faster than it can receive. A WebSocket accepts
// any amount of data, and keeps in memory what the other side does not take. This
// gives it only a little at a time, and decides about the rest itself.
//
// There are two kinds of messages:
//
//   sendMessage()   what actors send to each other. There is a limit to how many
//                   can wait, and the oldest are dropped
//   sendUrgent()    what the node itself has to say, such as answers and routing
//                   messages. These go first and are never dropped, because the
//                   two sides would then disagree without knowing it
//
// It can also wait without a socket, until the other side is back.
//
// How much a socket gets at a time is a compromise. It has to be enough to keep a
// fast connection busy. But whatever is in the socket can no longer be dropped or
// sent another way, and is lost if the connection breaks.

import { WaitingList } from './WaitingList.js';

export class SendQueue {
    #socket = null;
    #urgent = [];
    #urgentBytes = 0;
    #messages;
    #droppedCount = 0;
    #isEnded = false;

    /**
     * @param {object} options
     * @param {() => number} options.getMaxBytes - For messages. With 0, whatever
     *   cannot go out at once is dropped.
     * @param {QueueBudget} options.budget
     * @param {(message: *) => Uint8Array} [options.encode] - Makes the bytes of a
     *   message, just before it goes out. By default, messages are bytes already.
     * @param {() => void} options.onStuck - Too many urgent messages are waiting.
     *   The other side does not seem to read anything, so the caller should end
     *   the connection.
     * @param {() => void} [options.onFallingBehind] - The first message was
     *   dropped, or the first one since onCaughtUp.
     * @param {(droppedCount: number) => void} [options.onCaughtUp] - No message is
     *   waiting any more, but some had to be dropped since the last time.
     */
    constructor({ getMaxBytes, budget, encode = (bytes) => bytes, onStuck, onFallingBehind = () => {}, onCaughtUp = () => {} }) {
        this.budget = budget;
        this.encode = encode;
        this.onStuck = onStuck;
        this.onFallingBehind = onFallingBehind;
        this.onCaughtUp = onCaughtUp;
        this.#messages = new WaitingList({ getMaxBytes, budget });
    }

    /** Starts to send over this socket, beginning with what is waiting. */
    attach(socket) {
        this.#socket = socket;
        this.#flush();
    }

    /** Keeps everything from now on, until there is another socket. */
    detach() {
        this.#socket = null;
    }

    /** @param {*} message - See `encode`. */
    sendUrgent(message, size = message.length) {
        if (this.#isEnded) {
            return;
        }
        this.#urgent.push({ message, size });
        this.#urgentBytes += size;
        this.#flush();

        if (this.#urgentBytes > this.budget.limits.max_urgent_bytes) {
            this.#forgetUrgent();
            this.onStuck();
        }
    }

    /**
     * @param {*} message - See `encode`.
     * @param {object} [options]
     * @param {number} [options.size] - In bytes.
     * @param {(reason: string) => void} [options.onDropped] - Called if the
     *   message is not sent. The reason is 'queue_full', or the one that was given
     *   to dropAll() or end().
     */
    sendMessage(message, { size = message.length, onDropped } = {}) {
        if (this.#isEnded) {
            return;
        }
        if (this.#messages.length === 0 && this.#canSend()) {
            this.#sendNow(message);
            return;
        }
        this.countDropped(this.#messages.add({ message, size, onDropped }));
    }

    /** Counts messages for onCaughtUp(). Also for those the caller dropped itself. */
    countDropped(count) {
        const isFirst = this.#droppedCount === 0 && count > 0;
        this.#droppedCount += count;
        if (isFirst) {
            this.onFallingBehind();
        }
    }

    /** Drops everything that is waiting. */
    dropAll(reason) {
        this.#forgetUrgent();
        this.countDropped(this.#messages.dropAll(reason));
    }

    /** The other side is gone for good. Drops everything, and accepts no more. */
    end(reason) {
        this.#isEnded = true;
        this.#socket = null;
        this.#forgetUrgent();
        this.#messages.dropAll(reason);
    }

    #forgetUrgent() {
        this.#urgent = [];
        this.#urgentBytes = 0;
    }

    #canSend() {
        const socket = this.#socket;
        const isOpen = socket !== null && socket.readyState === socket.OPEN;
        return isOpen && socket.bufferedAmount < this.budget.limits.max_in_socket_bytes;
    }

    #sendNow(message) {
        // The callback comes when the operating system has taken these bytes. As
        // long as anything is waiting, there are bytes in the socket, so there is
        // always one more callback to go on with.
        this.#socket.send(this.encode(message), () => this.#flush());
    }

    #flush() {
        while (this.#canSend() && this.#urgent.length > 0) {
            const { message, size } = this.#urgent.shift();
            this.#urgentBytes -= size;
            this.#sendNow(message);
        }
        while (this.#canSend() && this.#messages.length > 0) {
            this.#sendNow(this.#messages.takeFirst().message);
        }

        const isCaughtUp = this.#canSend() && this.#messages.length === 0;
        if (isCaughtUp && this.#droppedCount > 0) {
            const droppedCount = this.#droppedCount;
            this.#droppedCount = 0;
            this.onCaughtUp(droppedCount);
        }
    }
}
