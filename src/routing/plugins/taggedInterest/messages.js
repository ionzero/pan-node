// messages.js
//
// The bytes that tagged interest sends to other nodes (see WireFormats.md). The
// first byte is the kind, and the rest depends on it.

import { MAX_PACKET_SIZE, ROUTING_ENVELOPE_SIZE, bytesToUuid, uuidToBytes } from '@ionzero/pan-util';

export const PROTOCOL_ID = 'fe67ba67-0750-5b3a-a60c-dea3275ee258';

export const KIND_INTEREST = 1;
export const KIND_ENDED = 2;

const ID_SIZE = 16;

// What is left of a packet after its header, the protocol ID and the kind.
const MAX_CONTENT_SIZE = MAX_PACKET_SIZE - ROUTING_ENVELOPE_SIZE - ID_SIZE - 1;

/**
 * Turns news for a peer into as many messages as it needs, in the same order.
 *
 * @param {Array<{kind: number, groupId: string, tag: string}>} news
 *   KIND_INTEREST means that this tag wants the group, or nobody does if it is
 *   NULL_ID. KIND_ENDED means that the tag is finished.
 * @returns {Uint8Array[]}
 */
export function encodeNews(news) {
    const messages = [];
    let kind = null;
    let entries = [];
    let size = 0;

    const finishMessage = () => {
        if (entries.length > 0) {
            messages.push(Buffer.concat([Buffer.from([kind]), ...entries]));
        }
        entries = [];
        size = 0;
    };

    for (const { kind: nextKind, groupId, tag } of news) {
        const entry = nextKind === KIND_INTEREST
            ? Buffer.concat([uuidToBytes(groupId), uuidToBytes(tag)])
            // The byte is the number of tags that follow.
            : Buffer.concat([uuidToBytes(groupId), Buffer.from([1]), uuidToBytes(tag)]);

        // A message holds only one kind, and an entry is never split.
        if (nextKind !== kind || size + entry.length > MAX_CONTENT_SIZE) {
            finishMessage();
            kind = nextKind;
        }
        entries.push(entry);
        size += entry.length;
    }
    finishMessage();
    return messages;
}

/** Reads what follows KIND_INTEREST. */
export function decodeInterest(content) {
    const reader = new Reader(content);
    const entries = [];
    while (!reader.isAtEnd) {
        entries.push({ groupId: reader.readId(), tag: reader.readId() });
    }
    return entries;
}

/** Reads what follows KIND_ENDED. */
export function decodeEnded(content) {
    const reader = new Reader(content);
    const entries = [];
    while (!reader.isAtEnd) {
        const groupId = reader.readId();
        const tags = [];
        for (let left = reader.readByte(); left > 0; left--) {
            tags.push(reader.readId());
        }
        entries.push({ groupId, tags });
    }
    return entries;
}

/** Reads one thing after the other. Throws if the bytes end too early. */
class Reader {
    constructor(bytes) {
        this.bytes = bytes;
        this.position = 0;
    }

    get isAtEnd() {
        return this.position === this.bytes.length;
    }

    readByte() {
        return this.#take(1)[0];
    }

    readId() {
        return bytesToUuid(this.#take(ID_SIZE));
    }

    #take(size) {
        const start = this.position;
        this.position += size;
        if (this.position > this.bytes.length) {
            throw new Error('The message is incomplete');
        }
        return this.bytes.subarray(start, this.position);
    }
}
