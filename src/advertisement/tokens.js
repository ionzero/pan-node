// tokens.js
//
// Creating and checking node advertisements (see NodeAdvertisement.md): "this is
// who I am, and this is how to send me something that only I can read".

import { createAttestation, validateVouchToken } from 'vouchsafe';
import { isUsableNodeId } from '../utils/checks.js';
import { SUITE } from './NodeKeys.js';

const PURPOSE = 'pan-node-advertisement';
const VERSION = 1;

/**
 * @param {string} nodeId - This node.
 * @param {object} identity - What it proves itself with towards other nodes.
 * @param {number} sequence
 * @param {object} key - From NodeKeys.
 * @returns {Promise<string>} The signed token.
 */
export function createAdvertisementToken(nodeId, identity, sequence, key) {
    return createAttestation(identity.urn, identity.keypair, {
        // Without this, Vouchsafe adds the current time, and a node with a slow
        // clock would refuse the token.
        nbf: null,
        purpose: PURPOSE,
        adv_version: VERSION,
        node_id: nodeId,
        sequence,
        keys: [{ suite: SUITE, key_id: key.id, public: key.public }]
    });
}

/**
 * Checks a token from another node, and returns what it says. Throws if it is
 * not a valid advertisement.
 *
 * This shows who signed it. Whether that is really the node with this ID is up to
 * the caller.
 */
export async function readAdvertisementToken(token) {
    const claims = await validateVouchToken(token);

    if (claims.kind !== 'vch:attest' || claims.purpose !== PURPOSE) {
        throw new Error('The token is not a node advertisement');
    }
    if (!isUsableNodeId(claims.node_id)) {
        throw new Error('The advertisement has no valid node ID');
    }
    if (!Number.isSafeInteger(claims.sequence) || claims.sequence < 0) {
        throw new Error('The advertisement has no valid sequence number');
    }

    return {
        token,
        nodeId: claims.node_id.toLowerCase(),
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
