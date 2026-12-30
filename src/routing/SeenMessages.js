// SeenMessages.js
//
// Remembers which messages this node has handled. Where nodes are connected in a
// circle, the same group message arrives more than once, and must be delivered
// and passed on only the first time. A sealed message can arrive again if
// someone on the way repeats it.

import { RecentKeys } from '../utils/RecentKeys.js';

export class SeenMessages {
    /**
     * @param {object} options
     * @param {number} options.keepSeconds - How long to remember a message.
     * @param {number} options.maxCount - Then the oldest are forgotten early.
     *   That is safe, because the TTL also ends circles.
     */
    constructor(options) {
        this.keys = new RecentKeys(options);
    }

    /** Returns whether a message was here before, without remembering it. */
    has(packet) {
        return this.keys.has(makeKey(packet));
    }

    /** Remembers a message. Returns false if it was here before. */
    add(packet, now) {
        return this.keys.add(makeKey(packet), now);
    }
}

// The sender chooses the message ID, so it is only unique together with the
// sender. Otherwise one actor could block messages of another.
function makeKey(packet) {
    const { node_id: nodeId, conn_id: connId } = packet.from;
    return `${nodeId}/${connId}/${packet.msg_id}`;
}
