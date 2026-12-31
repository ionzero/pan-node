// PendingReplies.js
//
// Remembers which actor sent a message that the network may report on: one with
// NOTIFY_ON_FAIL, or a ping. A reply from another node does not say which actor
// it is for, because other nodes should not know who asked.

export class PendingReplies {
    // Message ID → { actorId, nodeId, addedAt }. A Map keeps the order in which
    // they were added, so the oldest are always first.
    #pending = new Map();

    /**
     * @param {object} limits - Looked up each time, so they can change.
     * @param {number} limits.keepSeconds - A later reply is ignored.
     * @param {number} limits.maxCount - Above this, the oldest are forgotten
     *   early.
     */
    constructor(limits) {
        this.limits = limits;
    }

    get size() {
        return this.#pending.size;
    }

    add(packet, actor, now = performance.now()) {
        this.#forgetOld(now);
        // Actors choose their message IDs. One that repeats the ID of someone
        // else must not get their reply.
        if (!this.#pending.has(packet.msg_id)) {
            this.#pending.set(packet.msg_id, {
                actorId: actor.id,
                nodeId: packet.to.node_id,
                addedAt: now
            });
        }
    }

    /**
     * Returns { actorId, nodeId } for a message, and forgets it. Returns null if
     * no such message was sent to that node, or if it is too long ago.
     */
    take(messageId, nodeId, now = performance.now()) {
        this.#forgetOld(now);
        const entry = this.#pending.get(messageId);
        if (!entry || entry.nodeId !== nodeId) {
            return null;
        }
        this.#pending.delete(messageId);
        return entry;
    }

    #forgetOld(now) {
        const { keepSeconds, maxCount } = this.limits;
        for (const [messageId, { addedAt }] of this.#pending) {
            const isExpired = now - addedAt > keepSeconds * 1000;
            const isFull = this.#pending.size >= maxCount;
            if (!isExpired && !isFull) {
                return;
            }
            this.#pending.delete(messageId);
        }
    }
}
