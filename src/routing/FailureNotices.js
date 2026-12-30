// FailureNotices.js
//
// Tells the sender of a message that it could not be delivered, if the message
// has the flag NOTIFY_ON_FAIL (see Routing.md).
//
// The node where the message stopped sends a notice to the sender's node. That
// node then tells the actor, in a message of its own. An actor never hears from
// another node directly.

import {
    FAILURE_REASONS,
    FLAGS,
    NULL_ID,
    PAN_ENCODING_BINARY,
    bytesToUuid,
    encodePacket,
    uuidToBytes
} from '@ionzero/pan-util';
import { createControlMessage } from '../actor/actorMessages.js';

const ID_SIZE = 16;
const NOTICE_SIZE = 2 * ID_SIZE + 1;

// Everything else is never reported. That includes group messages, and notices
// themselves, which could otherwise cause more notices without end.
const REPORTED_TYPES = ['direct', 'sealed', 'ping_request'];

export class FailureNotices {
    /**
     * @param {object} options
     * @param {string} options.nodeId - This node.
     * @param {object} options.actorRegistry
     * @param {PendingReplies} options.pendingReplies
     * @param {(urn: string) => boolean} options.mayPingRemotely
     * @param {number} options.maxTtl
     */
    constructor({ nodeId, actorRegistry, pendingReplies, mayPingRemotely, maxTtl }) {
        this.nodeId = nodeId;
        this.actorRegistry = actorRegistry;
        this.pendingReplies = pendingReplies;
        this.mayPingRemotely = mayPingRemotely;
        this.maxTtl = maxTtl;
    }

    #isWanted(packet) {
        return Boolean(packet.flags & FLAGS.NOTIFY_ON_FAIL) && REPORTED_TYPES.includes(packet.type);
    }

    /** Call this before a packet of an actor here leaves for another node. */
    expect(packet, actor) {
        if (this.#isWanted(packet)) {
            this.pendingReplies.add(packet, actor);
        }
    }

    /**
     * Call this when a packet stops here. Does nothing unless the sender asked.
     *
     * @param {object} packet
     * @param {object} source - Where it came from, as in Forwarder.js.
     * @param {string} reason - One of FAILURE_REASONS.
     */
    report(packet, source, reason) {
        if (!this.#isWanted(packet)) {
            return;
        }
        if (source.actor) {
            this.#tellActor(source.actor, {
                messageId: packet.msg_id,
                nodeId: packet.to.node_id,
                reason,
                reportedBy: this.nodeId
            });
        } else {
            this.#sendNotice(packet, source.link, reason);
        }
    }

    #sendNotice(packet, link, reason) {
        const payload = new Uint8Array(NOTICE_SIZE);
        payload.set(uuidToBytes(packet.msg_id), 0);
        payload.set(uuidToBytes(packet.to.node_id), ID_SIZE);
        payload[2 * ID_SIZE] = FAILURE_REASONS[reason];

        // Back to where the packet came from, because that way just worked.
        link.send(encodePacket({
            version: PAN_ENCODING_BINARY,
            type: 'failure_notice',
            ttl: this.maxTtl,
            from: { node_id: this.nodeId, conn_id: NULL_ID },
            to: { node_id: packet.from.node_id, conn_id: NULL_ID },
            payload
        }));
    }

    /** Handles a notice from another node about a message of an actor here. */
    handleNotice(notice) {
        const { payload } = notice;
        if (payload.length < NOTICE_SIZE) {
            return;
        }

        const messageId = bytesToUuid(payload.subarray(0, ID_SIZE));
        const nodeId = bytesToUuid(payload.subarray(ID_SIZE, 2 * ID_SIZE));
        const pending = this.pendingReplies.take(messageId, nodeId);
        const actor = pending && this.actorRegistry.getActor(pending.actorId);
        if (actor) {
            const reason = getReasonName(payload[2 * ID_SIZE]);
            this.#tellActor(actor, { messageId, nodeId, reason, reportedBy: notice.from.node_id });
        }
    }

    #tellActor(actor, { messageId, nodeId, reason, reportedBy }) {
        const content = { message_id: messageId, node_id: nodeId, reason };

        // An actor chooses the TTL of its messages. If everyone could see where
        // a message stopped, anyone could find the nodes on the way with that,
        // even where the operator does not allow pings to other nodes.
        if (this.mayPingRemotely(actor.urn)) {
            content.reported_by = reportedBy;
        }
        actor.sendControl(createControlMessage('undeliverable', content));
    }
}

/** A newer node may have reasons that we do not know. */
function getReasonName(number) {
    const names = Object.keys(FAILURE_REASONS);
    return names.find((name) => FAILURE_REASONS[name] === number) ?? 'no_route';
}
