// What a node says about itself, signed (see NodeAdvertisement.md).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAttestation, createVouchsafeIdentity } from 'vouchsafe';
import { NULL_ID } from '@ionzero/pan-util';
import { DEFAULTS } from '../defaults.js';
import { Advertisements } from '../advertisement/Advertisements.js';
import { NodeKeys, SUITE } from '../advertisement/NodeKeys.js';
import { SequenceNumbers } from '../advertisement/SequenceNumbers.js';
import { createAdvertisementToken, readAdvertisementToken } from '../advertisement/tokens.js';

describe('Advertisements', () => {
    let directory;
    let identity;
    let other;
    let created;

    async function makeIdentity(label) {
        const { urn, keypair } = await createVouchsafeIdentity(label);
        return { nodeId: randomUUID(), peerSide: { urn, keypair } };
    }

    before(async () => {
        identity = await makeIdentity('this-node');
        other = await makeIdentity('other-node');
    });

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-advertisements-'));
        created = [];
    });

    afterEach(async () => {
        // Their timers would keep the test process alive.
        await Promise.all(created.map((advertisements) => advertisements.shutdown()));
        fs.rmSync(directory, { recursive: true });
    });

    async function create(who, config) {
        const file = path.join(directory, `${who.nodeId}.sequence`);
        const advertisements = await Advertisements.create(who, file, { ...DEFAULTS.node_keys, ...config });
        created.push(advertisements);
        return advertisements;
    }

    describe('tokens', () => {
        const key = { id: randomUUID(), public: 'abc' };

        it('say who the node is and which key it has', async () => {
            const token = await createAdvertisementToken(identity.nodeId, identity.peerSide, 7, key);
            assert.deepEqual(await readAdvertisementToken(token), {
                token,
                nodeId: identity.nodeId,
                urn: identity.peerSide.urn,
                sequence: 7,
                keys: [{ suite: SUITE, key_id: key.id, public: 'abc' }]
            });
        });

        it('do not depend on the clock', async () => {
            const token = await createAdvertisementToken(identity.nodeId, identity.peerSide, 7, key);
            const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
            assert.equal(typeof claims.nbf === 'number', false);
            assert.equal('exp' in claims, false);
        });

        // Signed correctly, by someone who claims something wrong.
        async function sign(changes) {
            return createAttestation(identity.peerSide.urn, identity.peerSide.keypair, {
                purpose: 'pan-node-advertisement',
                adv_version: 1,
                node_id: identity.nodeId,
                sequence: 1,
                keys: [],
                ...changes
            });
        }

        const badClaims = {
            'no valid node ID': [() => ({ node_id: 'node-1' }), /no valid node ID/],
            'the ID that stands for nobody': [() => ({ node_id: NULL_ID }), /no valid node ID/],
            'another purpose': [() => ({ purpose: 'pan-helo' }), /not a node advertisement/],
            'no sequence': [() => ({ sequence: undefined }), /sequence/],
            'a sequence that is not a whole number': [() => ({ sequence: 1.5 }), /sequence/],
            'a negative sequence': [() => ({ sequence: -1 }), /sequence/]
        };
        for (const [description, [makeChanges, pattern]] of Object.entries(badClaims)) {
            it(`are refused with ${description}`, async () => {
                await assert.rejects(readAdvertisementToken(await sign(makeChanges())), pattern);
            });
        }

        it('from a later version are accepted, but without their keys', async () => {
            const keys = [{ suite: SUITE, key_id: 'a', public: 'b' }];
            const { nodeId, keys: usable } = await readAdvertisementToken(await sign({ adv_version: 2, keys }));
            assert.equal(nodeId, identity.nodeId);
            assert.deepEqual(usable, []);
        });

        it('may offer keys that this node does not know', async () => {
            const known = { suite: SUITE, key_id: 'a', public: 'b' };
            const keys = [{ suite: 'from-the-future' }, null, known];
            assert.deepEqual((await readAdvertisementToken(await sign({ keys }))).keys, [known]);
        });
    });

    describe('of other nodes', () => {
        it('are replaced only by newer ones', async () => {
            const mine = await create(identity);
            const theirs = await create(other);
            const first = theirs.own;
            await theirs.replaceKey();
            const second = theirs.own;

            assert.equal((await mine.add(second.token)).sequence, second.sequence);
            assert.equal(await mine.add(first.token), null);
            assert.equal(await mine.add(second.token), null);
            assert.equal(mine.get(other.nodeId).sequence, second.sequence);
        });

        it('cannot replace the own one', async () => {
            const mine = await create(identity);
            const forged = await createAdvertisementToken(identity.nodeId, identity.peerSide, Number.MAX_SAFE_INTEGER, mine.keys.current);
            assert.equal(await mine.add(forged), null);
            assert.equal(mine.get(identity.nodeId), mine.own);
        });

        it('are ignored above the limit, but known nodes can still renew theirs', async () => {
            const mine = await create(identity, { max_known_nodes: 1 });
            const theirs = await create(other);
            await mine.add(theirs.own.token);
            const third = await create(await makeIdentity('third-node'));
            assert.equal(await mine.add(third.own.token), null);
            await theirs.replaceKey();
            assert.notEqual(await mine.add(theirs.own.token), null);
        });
    });

    describe('of other nodes that we may not believe', () => {
        let mine;
        let impostor;

        beforeEach(async () => {
            mine = await create(identity, { max_known_nodes: 2 });
            // Has the ID of the other node, but not its URN.
            impostor = { nodeId: other.nodeId, peerSide: (await makeIdentity('impostor')).peerSide };
            mine.mayBelieve = (nodeId, urn) => nodeId !== other.nodeId || urn === other.peerSide.urn;
        });

        const sign = (who, sequence) => (
            createAdvertisementToken(who.nodeId, who.peerSide, sequence, { id: randomUUID(), public: 'abc' })
        );

        it('are kept, but do not count', async () => {
            assert.equal(await mine.add(await sign(impostor, 5)), null);
            assert.equal(mine.get(other.nodeId), null);
            assert.equal(mine.has(other.nodeId), true);
            // The operator changes the list.
            mine.mayBelieve = () => true;
            assert.equal(mine.get(other.nodeId).urn, impostor.peerSide.urn);
        });

        it('never replace one that we believe, and are replaced by it, whatever their number', async () => {
            await mine.add(await sign(impostor, 900));
            assert.equal((await mine.add(await sign(other, 5))).sequence, 5);
            assert.equal(await mine.add(await sign(impostor, 999)), null);
            assert.equal(mine.get(other.nodeId).urn, other.peerSide.urn);
        });

        it('make room for those that we believe', async () => {
            mine.mayBelieve = (nodeId) => nodeId !== other.nodeId;
            const [third, fourth] = [await makeIdentity('third'), await makeIdentity('fourth')];
            await mine.add(await sign(other, 1));
            await mine.add(await sign(third, 1));
            assert.notEqual(await mine.add(await sign(fourth, 1)), null);
            assert.equal(mine.has(other.nodeId), false);
            assert.notEqual(mine.get(third.nodeId), null);
        });

        it('are otherwise taken at face value, and the newest one counts', async () => {
            mine.mayBelieve = () => true;
            await mine.add(await sign(other, 5));
            await mine.add(await sign(impostor, 6));
            assert.equal(mine.get(other.nodeId).urn, impostor.peerSide.urn);
            // Two nodes with one ID must not replace each other without end.
            assert.equal(await mine.add(await sign(other, 5)), null);
        });
    });

    describe('sequence numbers', () => {
        const FAR_FUTURE = 9999999999;
        let file;

        beforeEach(() => {
            file = path.join(directory, 'sequence');
        });

        it('go up, also after a restart, even if the clock was set back', () => {
            fs.writeFileSync(file, String(FAR_FUTURE));
            const before = new SequenceNumbers(file);
            const used = [before.next(), before.next()];
            assert.deepEqual(used, [FAR_FUTURE + 1, FAR_FUTURE + 2]);
            assert.ok(new SequenceNumbers(file).next() > used[1]);
        });

        it('are never used twice, however many there were before the restart', () => {
            const before = new SequenceNumbers(file);
            let last;
            for (let i = 0; i < 250; i++) {
                last = before.next();
            }
            assert.ok(new SequenceNumbers(file).next() > last);
        });

        it('go on from the clock when the file is lost or damaged', () => {
            const seconds = Math.floor(Date.now() / 1000);
            assert.ok(new SequenceNumbers(file).next() > seconds);
            fs.writeFileSync(file, 'oops');
            assert.ok(new SequenceNumbers(file).next() > seconds);
        });

        it('still work when the file cannot be written', () => {
            const numbers = new SequenceNumbers(path.join(directory, 'missing', 'sequence'));
            assert.ok(numbers.next() < numbers.next());
        });
    });

    describe('keys', () => {
        it('are kept for a while after they were replaced', async () => {
            const keys = new NodeKeys({ key_grace: 0.03 });
            const old = keys.current;
            keys.replace();
            assert.notEqual(keys.current.id, old.id);
            assert.equal(keys.find(old.id), old);
            assert.equal(keys.find(keys.current.id), keys.current);
            await new Promise((resolve) => setTimeout(resolve, 60));
            assert.equal(keys.find(old.id), null);
        });

        it('are 32 bytes, as base64url', () => {
            const keys = new NodeKeys({ key_grace: 0 });
            assert.equal(Buffer.from(keys.current.public, 'base64url').length, 32);
        });

        it('are replaced regularly, and that is announced', async () => {
            const mine = await create(identity, { key_lifetime: 0.03 });
            const first = mine.own;
            const next = await new Promise((resolve) => { mine.onOwnChange = resolve; });
            assert.ok(next.sequence > first.sequence);
            assert.notEqual(next.keys[0].key_id, first.keys[0].key_id);
        });
    });
});
