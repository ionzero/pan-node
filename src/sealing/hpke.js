// hpke.js
//
// Encrypts something so that only the owner of a key can read it. This is the
// scheme of PAN 1.0: HPKE (RFC 9180) in base mode, from the @hpke libraries.
//
// Every call of encrypt() makes a new key of its own, and sends its public half
// along. That is what the receiver needs, together with its private key.

import { Chacha20Poly1305 } from '@hpke/chacha20poly1305';
import { CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from '@hpke/core';

const suite = new CipherSuite({
    kem: new DhkemX25519HkdfSha256(),
    kdf: new HkdfSha256(),
    aead: new Chacha20Poly1305()
});

// Keeps these messages apart from anything else that might use the same key.
const INFO = new TextEncoder().encode('pan-sealed-v1');

const EPHEMERAL_KEY_SIZE = 32;

/**
 * @param {string} publicKey - From an advertisement: 32 bytes as base64url.
 * @param {Uint8Array} content
 * @param {Uint8Array} envelope - Not encrypted and not in the result, but
 *   decrypt() fails unless it gets the same one.
 * @returns {Promise<Uint8Array>} 48 bytes more than the content.
 */
export async function encrypt(publicKey, content, envelope) {
    const recipientPublicKey = await importKey(publicKey, true);
    const sender = await suite.createSenderContext({ recipientPublicKey, info: INFO });
    const ciphertext = await sender.seal(content, envelope);
    return Buffer.concat([Buffer.from(sender.enc), Buffer.from(ciphertext)]);
}

/** Throws if this was not encrypted for this key, or was changed. */
export async function decrypt(privateKey, encrypted, envelope) {
    const recipientKey = await importKey(privateKey, false);
    const enc = encrypted.subarray(0, EPHEMERAL_KEY_SIZE);
    const ciphertext = encrypted.subarray(EPHEMERAL_KEY_SIZE);
    const recipient = await suite.createRecipientContext({ recipientKey, enc: copy(enc), info: INFO });
    return new Uint8Array(await recipient.open(copy(ciphertext), envelope));
}

function importKey(key, isPublic) {
    return suite.kem.importKey('raw', copy(Buffer.from(key, 'base64url')), isPublic);
}

// Bytes are often a window into a larger buffer. The library would see all of
// that buffer, so it gets a copy that holds nothing else.
function copy(bytes) {
    return new Uint8Array(bytes).buffer;
}
