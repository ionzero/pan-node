// NodeKeys.js
//
// The keys with which others encrypt messages for this node.
//
// A node replaces its key regularly. It keeps the old one a little longer, for
// messages that are still on their way, and then forgets it. From then on,
// nobody can read a message that was recorded earlier, not even someone who
// breaks into the node.

import { generateKeyPairSync, randomUUID } from 'crypto';

// The one encryption scheme of PAN 1.0 (see SealedMessages.md).
export const SUITE = 'hpke-x25519-sha256-chacha20poly1305';

export class NodeKeys {
    /**
     * @param {object} config - The section `node_keys`, with `key_grace`: how many
     *   seconds to keep a key after its replacement.
     */
    constructor(config) {
        this.config = config;
        this.current = createKey();
        this.old = new Map();  // key ID → { key, timer }
    }

    /** Starts using a new key. */
    replace() {
        const key = this.current;
        const timer = setTimeout(() => this.old.delete(key.id), this.config.key_grace * 1000);
        this.old.set(key.id, { key, timer });
        this.current = createKey();
    }

    /** Returns the key with this ID, or null if it is unknown or forgotten. */
    find(keyId) {
        if (keyId === this.current.id) {
            return this.current;
        }
        return this.old.get(keyId)?.key ?? null;
    }

    forgetAll() {
        for (const { timer } of this.old.values()) {
            clearTimeout(timer);
        }
        this.old.clear();
    }
}

function createKey() {
    const { privateKey } = generateKeyPairSync('x25519');
    // In a JWK, `x` is the 32 bytes of the public key as base64url, which is
    // how an advertisement holds it. `d` is the private key in the same form.
    const { x, d } = privateKey.export({ format: 'jwk' });
    return { id: randomUUID(), public: x, private: d };
}
