// Sealed messages (see SealedMessages.md).

import assert from 'node:assert/strict';
import crypto, { randomUUID } from 'node:crypto';
import { FLAGS, NULL_ID, uuidToBytes } from '@ionzero/pan-util';
import { NodeKeys } from '../advertisement/NodeKeys.js';
import { Sealer } from '../sealing/Sealer.js';

/**
 * Opens a sealed message with nothing but the primitives of Node.js, following
 * RFC 9180 and SealedMessages.md step by step. If this can read what the node
 * writes, then so can another implementation of PAN.
 */
function openByTheBook(sealed, key) {
    const text = (value) => Buffer.from(value);
    const twoBytes = (number) => Buffer.from([number >> 8, number & 0xff]);
    const hmac = (hmacKey, data) => crypto.createHmac('sha256', hmacKey).update(data).digest();
    const extract = (suiteId, salt, label, input) => hmac(
        salt.length > 0 ? salt : Buffer.alloc(32),
        Buffer.concat([text('HPKE-v1'), suiteId, text(label), input])
    );
    // Never more than 32 bytes here, so one round of HKDF-Expand is enough.
    const expand = (suiteId, secret, label, info, length) => {
        const labeledInfo = Buffer.concat([twoBytes(length), text('HPKE-v1'), suiteId, text(label), info]);
        return hmac(secret, Buffer.concat([labeledInfo, Buffer.from([1])])).subarray(0, length);
    };

    const enc = Buffer.from(sealed.payload.subarray(0, 32));
    const ciphertext = Buffer.from(sealed.payload.subarray(32, -16));
    const tag = Buffer.from(sealed.payload.subarray(-16));
    const none = Buffer.alloc(0);

    // The key exchange. 0x0020 is X25519 with HKDF-SHA256.
    const privateKey = crypto.createPrivateKey({
        format: 'jwk', key: { kty: 'OKP', crv: 'X25519', x: key.public, d: key.private }
    });
    const publicKey = crypto.createPublicKey({
        format: 'jwk', key: { kty: 'OKP', crv: 'X25519', x: enc.toString('base64url') }
    });
    const kemId = Buffer.concat([text('KEM'), twoBytes(0x0020)]);
    const agreed = crypto.diffieHellman({ privateKey, publicKey });
    const agreedSecret = extract(kemId, none, 'eae_prk', agreed);
    const bothPublicKeys = Buffer.concat([enc, Buffer.from(key.public, 'base64url')]);
    const sharedSecret = expand(kemId, agreedSecret, 'shared_secret', bothPublicKeys, 32);

    // The key schedule, in base mode. 0x0001 is HKDF-SHA256, and 0x0003 is
    // ChaCha20-Poly1305.
    const suiteId = Buffer.concat([text('HPKE'), twoBytes(0x0020), twoBytes(0x0001), twoBytes(0x0003)]);
    const context = Buffer.concat([
        Buffer.from([0]),
        extract(suiteId, none, 'psk_id_hash', none),
        extract(suiteId, none, 'info_hash', text('pan-sealed-v1'))
    ]);
    const secret = extract(suiteId, sharedSecret, 'secret', none);
    const contentKey = expand(suiteId, secret, 'key', context, 32);
    const nonce = expand(suiteId, secret, 'base_nonce', context, 12);

    const decipher = crypto.createDecipheriv('chacha20-poly1305', contentKey, nonce, { authTagLength: 16 });
    decipher.setAAD(Buffer.concat([
        uuidToBytes(sealed.from.node_id),
        uuidToBytes(sealed.to.node_id),
        uuidToBytes(sealed.to.key_id),
        uuidToBytes(sealed.msg_id),
        Buffer.from([sealed.flags])
    ]), { plaintextLength: ciphertext.length });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

describe('Sealed messages', () => {
    const text = 'only for the receiver';
    let keys;
    let sender;
    let receiver;
    let packet;

    beforeEach(() => {
        const nodeId = randomUUID();
        keys = new NodeKeys({ key_grace: 1 });
        const { id, public: publicKey } = keys.current;
        const advertisement = { keys: [{ key_id: id, public: publicKey }] };
        sender = new Sealer({ get: (id) => (id === nodeId ? advertisement : null) });
        receiver = new Sealer({ keys });
        packet = {
            type: 'direct',
            ttl: 8,
            flags: 0,
            spread: 0,
            msg_id: randomUUID(),
            from: { node_id: randomUUID(), conn_id: randomUUID() },
            to: { node_id: nodeId, conn_id: randomUUID() },
            payload: Buffer.from(text)
        };
    });

    afterEach(() => keys.forgetAll());

    it('are the same after opening', async () => {
        const opened = await receiver.open(await sender.seal(packet));
        assert.deepEqual({ ...opened, payload: Buffer.from(opened.payload) }, packet);
    });

    it('show neither the actors nor the contents', async () => {
        const sealed = await sender.seal(packet);
        assert.equal(sealed.from.conn_id, NULL_ID);
        assert.deepEqual(Object.keys(sealed.to).sort(), ['key_id', 'node_id']);
        for (const secret of [uuidToBytes(packet.from.conn_id), uuidToBytes(packet.to.conn_id), Buffer.from(text)]) {
            assert.equal(sealed.payload.includes(Buffer.from(secret)), false);
        }
    });

    it('are 80 bytes longer', async () => {
        for (const size of [0, 1, 16 * 1024]) {
            const sealed = await sender.seal({ ...packet, payload: Buffer.alloc(size) });
            assert.equal(sealed.payload.length, size + 80);
        }
    });

    it('can be read by anything that follows the standard', async () => {
        const content = openByTheBook(await sender.seal(packet), keys.current);
        assert.deepEqual(content, Buffer.concat([
            uuidToBytes(packet.from.conn_id),
            uuidToBytes(packet.to.conn_id),
            Buffer.from(text)
        ]));
    });

    it('use a new key each time', async () => {
        const first = await sender.seal(packet);
        const second = await sender.seal(packet);
        assert.notDeepEqual(first.payload.subarray(0, 32), second.payload.subarray(0, 32));
    });

    const changes = {
        'the source node': (sealed) => { sealed.from.node_id = randomUUID(); },
        'the destination node': (sealed) => { sealed.to.node_id = randomUUID(); },
        'the message ID': (sealed) => { sealed.msg_id = randomUUID(); },
        'the flags': (sealed) => { sealed.flags ^= FLAGS.PRIVILEGED; },
        'the public key': (sealed) => { sealed.payload[0] ^= 1; },
        'the contents': (sealed) => { sealed.payload[40] ^= 1; },
        'the end': (sealed) => { sealed.payload = sealed.payload.subarray(0, -1); },
        'everything': (sealed) => { sealed.payload = Buffer.alloc(0); }
    };
    for (const [description, change] of Object.entries(changes)) {
        it(`cannot be opened when someone changed ${description}`, async () => {
            const sealed = await sender.seal(packet);
            change(sealed);
            await assert.rejects(receiver.open(sealed));
        });
    }

    it('can be opened after a node on the way lowered the TTL', async () => {
        const sealed = await sender.seal(packet);
        const opened = await receiver.open({ ...sealed, ttl: 3 });
        assert.equal(opened.ttl, 3);
    });

    it('can still be opened just after the key was replaced, but not much later', async () => {
        const sealed = await sender.seal(packet);
        keys.replace();
        assert.notEqual(await receiver.open(sealed), null);
        keys.forgetAll();
        assert.equal(await receiver.open(sealed), null);
    });

    it('are not made for a node without a key', async () => {
        assert.equal(await sender.seal({ ...packet, to: { ...packet.to, node_id: randomUUID() } }), null);
    });
});
