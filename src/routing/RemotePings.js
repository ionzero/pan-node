// RemotePings.js
//
// Pings between nodes that are not neighbors (see ControlMessages.md). An actor
// asks its own node to ping another one, and gets the answer from its own node.
//
// A ping works like the one of the Internet. It loses one TTL at each node, and
// always asks to be told when it cannot be delivered. So a ping with a small TTL
// makes the node where it stops report back, and that shows the way to a node
// step by step:
//
//   TTL 1   ttl_expired, reported by the first node on the way
//   TTL 2   ttl_expired, reported by the second one
//   TTL 3   an answer, so this node is three connections away

import {
    FLAGS,
    NULL_ID,
    PAN_ENCODING_BINARY,
    bytesToUuid,
    encodePacket,
    uuidToBytes
} from '@ionzero/pan-util';
import { createControlMessage } from '../actor/actorMessages.js';
import { getUnixTime } from '../utils/time.js';

const ID_SIZE = 16;
const TIME_SIZE = 8;

// The largest text that a ping can carry, in bytes. Whoever answers sends it
// back, and must not be made to send much.
const MAX_DATA_SIZE = 256;

export class RemotePings {
    /**
     * @param {object} options
     * @param {string} options.nodeId - This node.
     * @param {object} options.actorRegistry
     * @param {PendingReplies} options.pendingReplies
     * @param {number} options.maxTtl
     */
    constructor({ nodeId, actorRegistry, pendingReplies, maxTtl }) {
        this.nodeId = nodeId;
        this.actorRegistry = actorRegistry;
        this.pendingReplies = pendingReplies;
        this.maxTtl = maxTtl;
    }

    /**
     * Creates the ping that an actor asked for. The Forwarder sends it, and
     * remembers which actor the answer is for.
     */
    createRequest({ messageId, nodeId, ttl = this.maxTtl, data = '' }) {
        return {
            type: 'ping_request',
            msg_id: messageId,
            ttl,
            flags: FLAGS.NOTIFY_ON_FAIL,
            from: { node_id: this.nodeId, conn_id: NULL_ID },
            to: { node_id: nodeId, conn_id: NULL_ID },
            payload: new TextEncoder().encode(data)
        };
    }

    /** Answers a ping for this node. */
    handleRequest(request, link) {
        if (request.payload.length > MAX_DATA_SIZE) {
            return;
        }
        // The clock of this node, for an actor that has none.
        const time = Buffer.alloc(TIME_SIZE);
        time.writeBigUInt64BE(BigInt(getUnixTime()));

        // Back to where the ping came from, because that way just worked.
        link.send(encodePacket({
            version: PAN_ENCODING_BINARY,
            type: 'ping_response',
            ttl: this.maxTtl,
            from: { node_id: this.nodeId, conn_id: NULL_ID },
            to: { node_id: request.from.node_id, conn_id: NULL_ID },
            payload: Buffer.concat([uuidToBytes(request.msg_id), time, request.payload])
        }));
    }

    /** Passes the answer of another node on to the actor that asked. */
    handleResponse({ payload, from }) {
        const dataSize = payload.length - ID_SIZE - TIME_SIZE;
        if (dataSize < 0 || dataSize > MAX_DATA_SIZE) {
            return;
        }

        const messageId = bytesToUuid(payload.subarray(0, ID_SIZE));
        const pending = this.pendingReplies.take(messageId, from.node_id);
        const actor = pending && this.actorRegistry.getActor(pending.actorId);
        const time = Buffer.from(payload.subarray(ID_SIZE, ID_SIZE + TIME_SIZE)).readBigUInt64BE();
        const data = new TextDecoder().decode(payload.subarray(ID_SIZE + TIME_SIZE));

        actor?.sendControl(createControlMessage('ping_response', {
            in_reply_to: messageId,
            node_id: from.node_id,
            time: Number(time),
            data: data || undefined
        }));
    }
}
