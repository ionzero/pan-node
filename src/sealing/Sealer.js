// Sealer.js
//
// Seals direct messages for the node that they go to, and opens those for this
// node (see SealedMessages.md). The nodes in between see which two nodes are
// talking, but not which actors, nor what they say.
//
// This does not show who sent a message. An app that needs to know uses a
// Vouchsafe token as its payload.

import { bytesToUuid, NULL_ID, uuidToBytes } from '@ionzero/pan-util';
import { decrypt, encrypt } from './hpke.js';

const ID_SIZE = 16;

export class Sealer {
    /** @param {Advertisements} advertisements - See Advertisements.js. */
    constructor(advertisements) {
        this.advertisements = advertisements;
    }

    /**
     * Turns a direct packet into a sealed one. Returns null if the node that it
     * goes to has no key that we can use. It is never sent unsealed instead.
     */
    async seal(packet) {
        const [key] = this.advertisements.get(packet.to.node_id)?.keys ?? [];
        if (!key) {
            return null;
        }

        const sealed = {
            ...packet,
            type: 'sealed',
            from: { node_id: packet.from.node_id, conn_id: NULL_ID },
            to: { node_id: packet.to.node_id, key_id: key.key_id }
        };
        const content = Buffer.concat([
            uuidToBytes(packet.from.conn_id),
            uuidToBytes(packet.to.conn_id),
            packet.payload
        ]);
        sealed.payload = await encrypt(key.public, content, describeEnvelope(sealed));
        return sealed;
    }

    /**
     * Turns a sealed packet for this node back into the direct one. Returns null
     * if we do not have the key any more. Throws if the packet was changed.
     */
    async open(sealed) {
        const key = this.advertisements.keys.find(sealed.to.key_id);
        if (key === null) {
            return null;
        }

        const content = await decrypt(key.private, sealed.payload, describeEnvelope(sealed));
        if (content.length < 2 * ID_SIZE) {
            throw new Error('The sealed content is too short');
        }
        return {
            ...sealed,
            type: 'direct',
            from: {
                node_id: sealed.from.node_id,
                conn_id: bytesToUuid(content.subarray(0, ID_SIZE))
            },
            to: {
                node_id: sealed.to.node_id,
                conn_id: bytesToUuid(content.subarray(ID_SIZE, 2 * ID_SIZE))
            },
            payload: content.subarray(2 * ID_SIZE)
        };
    }
}

/**
 * Returns the parts of the envelope that no node on the way may change. The TTL
 * is not one of them, because it changes at every node.
 */
function describeEnvelope(sealed) {
    return new Uint8Array(Buffer.concat([
        uuidToBytes(sealed.from.node_id),
        uuidToBytes(sealed.to.node_id),
        uuidToBytes(sealed.to.key_id),
        uuidToBytes(sealed.msg_id),
        new Uint8Array([sealed.flags])
    ]));
}
