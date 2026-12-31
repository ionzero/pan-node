// ActorConnection.js
//
// An actor that has logged in, and its address. It outlives its socket: an
// actor that loses its connection can come back and be the same actor. Messages
// for it wait here, while it is too slow to take them, and for a short time while
// it is away.

import { randomUUID } from 'crypto';
import { encodePacket } from '@ionzero/pan-util';
import { SendQueue } from '../utils/SendQueue.js';
import { log } from '../utils/log.js';
import { addressToActor, createControlMessage } from './actorMessages.js';

// A little more than the largest header.
const HEADER_SIZE = 100;

export default class ActorConnection {
    #queue;
    #keepTimer = null;
    // Whether to keep messages now. Always true while the actor is connected.
    #isKeeping = true;

    /**
     * @param {object} options
     * @param {string} options.nodeId - This node.
     * @param {string} options.urn - The identity that the actor logged in with.
     * @param {boolean} [options.isSuperActor]
     * @param {object} options.limits - The settings of the actor server. Looked
     *   up each time, so they can change.
     * @param {number} options.limits.max_queue_bytes
     * @param {number} options.limits.keep_for_reconnect - In seconds. With 0,
     *   nothing is kept for an actor that is away.
     * @param {QueueBudget} options.budget
     */
    constructor({ nodeId, urn, isSuperActor = false, limits, budget }) {
        this.id = randomUUID();
        this.nodeId = nodeId;
        this.urn = urn;
        this.isSuperActor = isSuperActor;
        // Null while the actor is disconnected and may still come back.
        this.ws = null;
        this.encoding = null;
        this.limits = limits;

        this.#queue = new SendQueue({
            getMaxBytes: () => limits.max_queue_bytes,
            budget,
            // The actor may come back in another format than it had when the
            // message arrived. So the format is chosen when it goes out.
            encode: (packet) => encodePacket({ ...packet, version: this.encoding }),
            onStuck: () => {
                log.warn(`[actor] ${this.id} does not read what the node tells it`);
                this.ws?.terminate();
            },
            onCaughtUp: (count) => {
                log.info(`[actor] ${this.id} missed ${count} messages, because it was away or too slow`);
                this.sendControl(createControlMessage('messages_dropped', { count }));
            }
        });
    }

    /**
     * Starts to send over this socket, beginning with what has been kept.
     *
     * @param {WebSocket} ws
     * @param {object} encoding - The packet format on this socket. It can be
     *   another one than before.
     */
    attachSocket(ws, encoding) {
        clearTimeout(this.#keepTimer);
        this.#isKeeping = true;
        this.ws = ws;
        this.encoding = encoding;
        this.#queue.attach(ws);
    }

    /** The actor is away. Keeps its messages for a short time. */
    detachSocket() {
        this.ws = null;
        this.#queue.detach();

        clearTimeout(this.#keepTimer);
        const { keep_for_reconnect: seconds } = this.limits;
        if (seconds > 0) {
            this.#keepTimer = setTimeout(() => this.#stopKeeping(), seconds * 1000);
        } else {
            this.#stopKeeping();
        }
    }

    // The actor may still come back and have its address, but not its messages.
    #stopKeeping() {
        this.#isKeeping = false;
        this.#queue.dropAll('no_actor');
    }

    /** The actor will not come back. */
    end() {
        clearTimeout(this.#keepTimer);
        this.#isKeeping = false;
        this.ws = null;
        this.#queue.end('no_actor');
    }

    /**
     * Sends a complete packet, for example one from another actor. It may have to
     * wait. The sender may use another format, so `version` is always replaced.
     *
     * @param {object} packet
     * @param {(reason: string) => void} [onDropped] - Called if the actor does not
     *   get it, with one of FAILURE_REASONS.
     */
    send(packet, onDropped) {
        if (this.#isKeeping) {
            this.#queue.sendMessage(packet, { size: HEADER_SIZE + packet.payload.length, onDropped });
        } else {
            this.#queue.countDropped(1);
            onDropped?.('no_actor');
        }
    }

    /** Sends a message from the node itself (see actorMessages.js). */
    sendControl(message) {
        if (this.#isKeeping) {
            const packet = addressToActor(message, { nodeId: this.nodeId, connId: this.id });
            this.#queue.sendUrgent(packet, HEADER_SIZE + JSON.stringify(message.payload).length);
        }
    }
}
