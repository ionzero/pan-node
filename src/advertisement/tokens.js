// tokens.js
//
// Creating and checking node advertisements (see NodeAdvertisement.md): "this is
// who I am, and this is how to send me something that only I can read".

import { createAttestation, validateVouchToken } from 'vouchsafe';
import { nodeIdForUrn } from '@ionzero/pan-util';
import { SUITE } from './NodeKeys.js';

const PURPOSE = 'pan-node-advertisement';
const VERSION = 1;

/**
 * @param {object} identity - This node (see nodeIdentity.js).
 * @param {number} sequence
 * @param {object} key - From NodeKeys.
 * @returns {Promise<string>} The signed token.
 */
export function createAdvertisementToken(identity, sequence, key) {
    return createAttestation(identity.urn, identity.keypair, {
        // Without this, Vouchsafe adds the current time, and a node with a slow
        // clock would refuse the token.
        nbf: null,
        purpose: PURPOSE,
        adv_version: VERSION,
        node_id: identity.nodeId,
        sequence,
        keys: [{ suite: SUITE, key_id: key.id, public: key.public }]
    });
}

/**
 * Checks a token from another node, and returns what it says. Throws if it is
 * not a valid advertisement.
 *
 * This shows that the node is who it says, and not that it can be trusted.
 */
export async function readAdvertisementToken(token) {
    const claims = await validateVouchToken(token);

    if (claims.kind !== 'vch:attest' || claims.purpose !== PURPOSE) {
        throw new Error('The token is not a node advertisement');
    }
    if (claims.node_id !== nodeIdForUrn(claims.iss)) {
        throw new Error('The node ID does not belong to the identity that signed the advertisement');
    }
    if (!Number.isSafeInteger(claims.sequence) || claims.sequence < 0) {
        throw new Error('The advertisement has no valid sequence number');
    }

    return {
        token,
        nodeId: claims.node_id,
        urn: claims.iss,
        sequence: claims.sequence,
        // A later version may describe keys in another way. The rest means the
        // same in every version, so the node can still be reached.
        keys: claims.adv_version === VERSION ? findKnownKeys(claims.keys) : []
    };
}

/** Returns the keys that this node can use, the preferred one first. */
function findKnownKeys(keys) {
    const list = Array.isArray(keys) ? keys : [];
    return list.filter((key) => key?.suite === SUITE
        && typeof key.key_id === 'string'
        && typeof key.public === 'string');
}
