// messages.js
//
// The bytes that neighbor tables send to each other (see WireFormats.md). The
// first byte is the kind, and the rest depends on it.

import { MAX_PACKET_SIZE, ROUTING_ENVELOPE_SIZE, bytesToUuid, uuidToBytes } from '@ionzero/pan-util';

export const PROTOCOL_ID = '9fc98705-97a5-58da-a8b2-f719de5d8f32';

export const KIND_ROUTES = 1;
export const KIND_ADVERTISEMENT = 2;

const ID_SIZE = 16;
const MARK_SIZE = 8;

// What is left of a packet after its header, the protocol ID and the kind.
const MAX_CONTENT_SIZE = MAX_PACKET_SIZE - ROUTING_ENVELOPE_SIZE - ID_SIZE - 1;

/**
 * Turns routes into as many messages as they need.
 *
 * @param {Array<{nodeId: string, marks: string[]}>} routes - No marks means that
 *   the node cannot be reached. A mark is 16 hexadecimal digits.
 * @returns {Uint8Array[]}
 */
export function encodeRoutes(routes) {
    const messages = [];
    let entries = [];
    let size = 0;

    const finishMessage = () => {
        messages.push(Buffer.concat([Buffer.from([KIND_ROUTES]), ...entries]));
        entries = [];
        size = 0;
    };

    for (const { nodeId, marks } of routes) {
        const entry = Buffer.concat([
            uuidToBytes(nodeId),
            Buffer.from([marks.length]),
            Buffer.from(marks.join(''), 'hex')
        ]);

        // An entry is never split.
        if (size + entry.length > MAX_CONTENT_SIZE) {
            finishMessage();
        }
        entries.push(entry);
        size += entry.length;
    }
    if (entries.length > 0) {
        finishMessage();
    }
    return messages;
}

export function encodeAdvertisement(token) {
    return Buffer.concat([Buffer.from([KIND_ADVERTISEMENT]), Buffer.from(token)]);
}

/** Reads what follows the kind. Throws if it ends in the middle of a route. */
export function decodeRoutes(content) {
    const bytes = Buffer.from(content);
    const routes = [];
    let position = 0;

    while (position < bytes.length) {
        const marksStart = position + ID_SIZE + 1;
        if (marksStart > bytes.length) {
            throw new Error('A route is incomplete');
        }

        const markCount = bytes[marksStart - 1];
        const end = marksStart + markCount * MARK_SIZE;
        if (end > bytes.length) {
            throw new Error('The marks of a route are incomplete');
        }

        const marks = [];
        for (let start = marksStart; start < end; start += MARK_SIZE) {
            marks.push(bytes.toString('hex', start, start + MARK_SIZE));
        }
        routes.push({ nodeId: bytesToUuid(bytes.subarray(position, position + ID_SIZE)), marks });
        position = end;
    }
    return routes;
}

export function decodeAdvertisement(content) {
    return Buffer.from(content).toString('utf-8');
}
