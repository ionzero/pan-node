// actorMessages.js
//
// Creates the control messages that a node sends to its actors.

import { randomUUID } from 'crypto';
import { NULL_ID, encodePacket } from '@ionzero/pan-util';

export function createControlMessage(msg_type, content) {
    return {
        type: 'control',
        msg_id: randomUUID(),
        payload: { ...content, msg_type }
    };
}

/** `details` can hold a `message` for people, and `in_reply_to`. */
export function createErrorMessage(error_type, details) {
    return createControlMessage('error', { ...details, error_type });
}

/**
 * Addresses a control message and returns the bytes to send.
 *
 * @param {object} message - From one of the functions above.
 * @param {object} actor
 * @param {string} actor.nodeId - This node.
 * @param {string} [actor.connId] - It has no address until it logs in.
 * @param {object} actor.encoding - The packet format that it uses.
 */
export function encodeForActor(message, { nodeId, connId = NULL_ID, encoding }) {
    return encodePacket({
        ...message,
        version: encoding,
        ttl: 1,
        from: { node_id: nodeId, conn_id: NULL_ID },
        to: { node_id: nodeId, conn_id: connId }
    });
}
