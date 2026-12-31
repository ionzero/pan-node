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
 * Turns a control message into a packet for one actor. It still needs a `version`,
 * the packet format.
 *
 * @param {object} message - From one of the functions above.
 * @param {object} actor
 * @param {string} actor.nodeId - This node.
 * @param {string} actor.connId
 */
export function addressToActor(message, { nodeId, connId }) {
    return {
        ...message,
        ttl: 1,
        from: { node_id: nodeId, conn_id: NULL_ID },
        to: { node_id: nodeId, conn_id: connId }
    };
}

/** Returns the bytes of a control message for an actor that has not logged in. */
export function encodeForStranger(message, nodeId, encoding) {
    const packet = addressToActor(message, { nodeId, connId: NULL_ID });
    return encodePacket({ ...packet, version: encoding });
}
