// A real node whose files change while it runs, and the two identities of a node.

import assert from 'node:assert/strict';
import { randomUUID, X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { createAttestation, createVouchsafeIdentity } from 'vouchsafe';
import { FLAGS } from '@ionzero/pan-util';
import { TestActor } from './helpers/testActor.js';
import { approve, dial, getEntry, makePeerNode, removePeer } from './helpers/testPeers.js';
import { LIMITS, PEERS, TestSuperActor, allowSuperActor } from './helpers/testSuperActor.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('A running node', function() {
    this.timeout(30000);

    let nodes;
    let actors;

    beforeEach(() => {
        nodes = [];
        actors = [];
    });

    afterEach(async () => {
        actors.forEach((actor) => actor.close());
        await Promise.all(nodes.map((node) => node.cleanUp()));
    });

    async function makeNode(options) {
        const node = await makePeerNode(options);
        nodes.push(node);
        return node;
    }

    async function logIn(node, identity) {
        const actor = new TestActor();
        actor.identity = identity;
        actors.push(actor);
        return actor.login(node.actorUrl);
    }

    const isStillHere = async (actor) => {
        actor.sendControl({ msg_type: 'ping_request' });
        await actor.waitForControl('ping_response');
    };

    describe('that reads its files again', () => {
        it('uses new limits at once, and nobody loses a connection', async () => {
            const node = await (await makeNode()).start();
            const actor = await logIn(node);
            node.config.group_manager = { max_groups_per_actor: 1 };
            node.config.logging = { log_level: 'debug' };
            await node.reload();
            assert.match(node.output, /Changed: .*group_manager.max_groups_per_actor/);

            await actor.join(randomUUID(), []);
            const { content } = await actor.join(randomUUID(), []);
            assert.equal(content.error, 'too_many_groups');
            actor.send({ type: 'direct', ttl: 8, to: { node_id: randomUUID(), conn_id: randomUUID() }, payload: 'x' });
            await node.waitForOutput(/debug.*No route to node/);
        });

        it('changes who may log in, but leaves those alone who have', async () => {
            const [alice, bob] = [await createVouchsafeIdentity('alice'), await createVouchsafeIdentity('bob')];
            const node = await makeNode();
            node.actors = { allowed: [alice.urn] };
            await node.start();
            const aliceActor = await logIn(node, alice);
            await assert.rejects(logIn(node, bob));

            node.actors = { allowed: [bob.urn] };
            await node.reload();
            await logIn(node, bob);
            await isStillHere(aliceActor);
            await assert.rejects(logIn(node, alice));
        });

        it('keeps everything as it is when there is a mistake in any file', async () => {
            const node = await (await makeNode()).start();
            const actor = await logIn(node);
            node.actors = { allow_anybody: true };
            node.config.group_manager = { max_groups_per_actor: 1 };
            await node.reload();
            assert.match(node.output, /Keeping the current settings.*\n.*allow_anybody is not a known setting/);
            await actor.join(randomUUID(), []);
            const { content } = await actor.join(randomUUID(), []);
            assert.equal(content.status, 'ok');
            await logIn(node);
        });

        it('says what has to wait for a restart, and does the rest', async () => {
            const node = await (await makeNode()).start();
            const oldUrl = node.actorUrl;
            node.config.actor_server.port = 1;
            node.config.identity.node_id = randomUUID();
            node.actors = { allowed: [] };
            await node.reload();
            await node.waitForOutput(/need a restart: identity, actor_server.port/);
            const actor = new TestActor();
            actors.push(actor);
            await actor.helo(oldUrl);
            await actor.sendAuth();
            await actor.waitForControl('auth.failed');
        });

        it('connects to new peers, and disconnects removed ones', async () => {
            const [a, b] = [await makeNode(), await makeNode()];
            await a.start();
            await b.start();
            approve(b, a);
            await b.reload();
            dial(a, b);
            await a.reload();
            await a.waitForOutput(/connected \(outbound\)/);
            await b.waitForOutput(/connected \(inbound\)/);

            // Something else changes. The connection stays.
            b.config.peer_server.max_queue_bytes = 5;
            await b.reload();
            await wait(200);
            assert.doesNotMatch(a.output + b.output, / disconnected/);

            removePeer(b, a);
            await b.reload();
            await b.waitForOutput(/ disconnected/);
            await a.waitForOutput(/refused our login: not_admitted/);
        });

        it('works with one list of nodes for the whole network', async () => {
            const all = [await makeNode(), await makeNode(), await makeNode()];
            const known = all.map((node) => ({ node_id: node.nodeId, urns: [node.urn], connect_address: node.peerUrl }));
            const [hub, ...others] = all;
            all.forEach((node) => { node.peers = { known }; });
            hub.config.peer_server.accept_from = 'known';
            others.forEach((node) => { node.config.peer_server.connect_to = [hub.nodeId]; });

            await Promise.all(all.map((node) => node.start()));
            for (const node of others) {
                await node.waitForOutput(new RegExp(`${hub.nodeId} connected \\(outbound\\)`));
                await hub.waitForOutput(new RegExp(`${node.nodeId} connected \\(inbound\\)`));
            }
            // The others have each other's address, and still leave each other alone.
            assert.doesNotMatch(others[0].output, new RegExp(`${others[1].nodeId} connected`));
            assert.doesNotMatch(all.map(({ output }) => output).join(''), /Cannot connect to peer|Refused a login/);
        });

        it('stops dialing a peer without ending the connection, if the peer may stay', async () => {
            const [a, b] = [await makeNode(), await makeNode()];
            approve(b, a);
            dial(a, b);
            await b.start();
            await a.start();
            await a.waitForOutput(/connected \(outbound\)/);

            removePeer(a, b);
            approve(a, b);
            await a.reload();
            await wait(200);
            assert.doesNotMatch(a.output + b.output, / disconnected/);

            // But when it breaks, A waits for B to come.
            await b.stop();
            await a.waitForOutput(/ disconnected/);
            const earlierLength = a.output.length;
            await wait(1500);
            assert.doesNotMatch(a.output.slice(earlierLength), /Connection error/);
        });

        it('lets a peer change its key without anyone losing the way', async () => {
            const [a, b] = [await makeNode(), await makeNode()];
            approve(b, a);
            dial(a, b);
            await b.start();
            await a.start();
            await a.waitForOutput(/connected \(outbound\)/);

            // B adds the new URN first. Then A starts to use it.
            const next = await createVouchsafeIdentity('next');
            getEntry(b, a).urns.push(next.urn);
            await b.reload();
            const nextFile = path.join(a.directory, 'next.json');
            fs.writeFileSync(nextFile, JSON.stringify({ urn: next.urn, keypair: next.keypair }));
            a.config.identity.peer_identity_file = nextFile;
            const { nodeId } = a;
            await a.stop();
            await a.start();
            await b.waitForOutput(new RegExp(`Peer ${nodeId} connected \\(inbound\\), as ${next.urn}`));

            // Then B removes the old one, which nobody uses any more.
            const earlierLength = b.output.length;
            getEntry(b, a).urns.shift();
            await b.reload();
            await wait(200);
            assert.doesNotMatch(b.output.slice(earlierLength), / disconnected/);
        });

        it('disconnects a SuperActor that may do less now, and nobody else', async () => {
            const [manager, helper] = [await createVouchsafeIdentity('manager'), await createVouchsafeIdentity('helper')];
            const node = await makeNode();
            allowSuperActor(node, manager, [PEERS, LIMITS]);
            allowSuperActor(node, helper, [PEERS]);
            await node.start();
            const connect = async (identity) => {
                const superActor = new TestSuperActor(identity);
                actors.push(superActor);
                return superActor.loginTo(node);
            };
            const [first, second] = [await connect(manager), await connect(helper)];

            node.config.superactors.allowed = [
                { urn: manager.urn, purposes: [PEERS] },
                { urn: helper.urn, purposes: [PEERS, LIMITS] }
            ];
            await node.reload();
            await first.waitForClose();
            assert.equal((await second.command(LIMITS, { command: 'list' })).status, 'ok');
            assert.deepEqual((await connect(manager)).welcome.purposes, [PEERS]);
        });
    });

    it('lets a SuperActor lower a limit while messages pile up', async () => {
        const identity = await createVouchsafeIdentity('manager');
        const node = await makeNode();
        allowSuperActor(node, identity, [LIMITS]);
        await node.start();
        const manager = new TestSuperActor(identity);
        actors.push(manager);
        await manager.loginTo(node);

        const [sender, receiver] = [await logIn(node), await logIn(node)];
        receiver.close();
        await node.waitForOutput(/may come back/);
        const send = (text) => sender.send({
            type: 'direct', ttl: 8, flags: FLAGS.NOTIFY_ON_FAIL,
            to: { node_id: receiver.nodeId, conn_id: receiver.connId }, payload: text
        });
        for (let i = 0; i < 5; i++) {
            send('waiting');
        }
        await isStillHere(sender);
        assert.deepEqual(sender.received, []);

        const name = 'actor_server.max_queue_bytes';
        const { result } = await manager.command(LIMITS, { command: 'set', limits: { [name]: 0 } });
        assert.equal(result.limits.find((limit) => limit.name === name).value, 0);
        // With the next message, all of them go.
        send('last');
        for (let i = 0; i < 6; i++) {
            assert.equal((await sender.waitForControl('undeliverable')).content.reason, 'queue_full');
        }

        await manager.command(LIMITS, { command: 'reset' });
        send('waiting again');
        await isStillHere(sender);
        assert.deepEqual(sender.received, []);
    });

    describe('with an identity for actors and another one for peers', () => {
        let a;
        let b;
        let actorIdentity;

        beforeEach(async () => {
            [a, b] = [await makeNode({ tls: true }), await makeNode({ tls: true })];
            actorIdentity = await createVouchsafeIdentity('for-actors');
            const file = path.join(a.directory, 'actors-side.json');
            const { urn, keypair } = actorIdentity;
            fs.writeFileSync(file, JSON.stringify({ urn, keypair }));
            a.config.identity.actor_identity_file = file;
        });

        /** Collects every byte that the node sends to an actor. */
        async function listen(actor) {
            const heard = [];
            await actor.connect(a.actorUrl);
            actor.socket.on('message', (data) => heard.push(Buffer.from(data).toString('latin1')));
            return heard;
        }

        it('shows each side only its own', async () => {
            approve(b, a);
            dial(a, b);
            await b.start();
            await a.start();
            await b.waitForOutput(new RegExp(`Peer ${a.nodeId} connected \\(inbound\\), as ${a.urn}`));
            assert.equal(b.output.includes(actorIdentity.urn), false);

            const actor = new TestActor();
            actors.push(actor);
            const heard = await listen(actor);
            const nonce = randomUUID();
            actor.sendControl({ msg_type: 'helo', nonce });
            const { content } = await actor.waitForControl('helo');
            const claims = JSON.parse(Buffer.from(content.helo_token.split('.')[1], 'base64url'));
            assert.equal(claims.iss, actorIdentity.urn);
            assert.equal(claims.node_id, a.nodeId);

            // The peer URN is nowhere, also not inside the token.
            const everything = heard.join('') + JSON.stringify(claims);
            assert.equal(everything.includes(a.urn), false);
        });

        it('shows the one for peers to SuperActors', async () => {
            const identity = await createVouchsafeIdentity('manager');
            allowSuperActor(a, identity, [PEERS]);
            await a.start();
            const manager = new TestSuperActor(identity);
            actors.push(manager);
            await manager.loginTo(a);
            assert.equal(manager.node.urn, a.urn);
            assert.equal((await manager.command(PEERS, { command: 'list' })).status, 'ok');
        });

        it('has the identity for actors in its certificate, on both ports', async () => {
            await a.start();
            for (const { port } of [a.config.actor_server, a.config.peer_server]) {
                const socket = tls.connect({ port, host: 'localhost', rejectUnauthorized: false });
                await new Promise((resolve) => socket.once('secureConnect', resolve));
                const { subjectAltName } = new X509Certificate(socket.getPeerCertificate().raw);
                socket.destroy();
                assert.ok(subjectAltName.includes(actorIdentity.urn));
                assert.equal(subjectAltName.includes(a.urn), false);
            }
        });

        it('lets actors log in, and messages arrive', async () => {
            await a.start();
            const [first, second] = [await logIn(a), await logIn(a)];
            assert.equal(first.node.urn, actorIdentity.urn);
            assert.equal(first.nodeId, a.nodeId);
            first.send({ type: 'direct', ttl: 1, to: { node_id: a.nodeId, conn_id: second.connId }, payload: 'x' });
            await second.waitForMessage('a message', ({ packet }) => packet.type === 'direct');
        });

        it('passes on what others say about it', async () => {
            const credential = await createAttestation(actorIdentity.urn, actorIdentity.keypair, { purpose: 'our-nodes' });
            Object.assign(a.config.identity, { credential, tokens: ['a vouch'] });
            await a.start();
            const actor = new TestActor();
            actors.push(actor);
            await actor.connect(a.actorUrl);
            actor.sendControl({ msg_type: 'helo', nonce: randomUUID() });
            const { content } = await actor.waitForControl('helo');
            assert.equal(content.credential, credential);
            assert.deepEqual(content.tokens, ['a vouch']);
        });
    });

    describe('in a network with nodes that it only hears of', () => {
        // A - B - C. A knows only what B says about C.
        let a;
        let b;
        let c;

        beforeEach(async () => {
            [a, b, c] = [await makeNode(), await makeNode(), await makeNode()];
            for (const outer of [a, c]) {
                approve(b, outer);
                dial(outer, b);
            }
        });

        /** Sends from A to C until it works. Returns the last reason if it never does. */
        async function sendFromAToC(sender, receiver, tries = 40) {
            let reason = null;
            for (let i = 0; i < tries; i++) {
                sender.send({
                    type: 'direct', ttl: 8, flags: FLAGS.NOTIFY_ON_FAIL,
                    to: { node_id: receiver.nodeId, conn_id: receiver.connId }, payload: 'hello'
                });
                await wait(50);
                if (receiver.received.some(({ packet }) => packet.type === 'direct')) {
                    receiver.received = [];
                    sender.received = [];
                    return 'arrived';
                }
                reason = sender.received.at(-1)?.content.reason ?? reason;
            }
            return reason;
        }

        async function start() {
            await b.start();
            await a.start();
            await c.start();
            await b.waitForOutput(/connected[^]* connected/);
            return [await logIn(a), await logIn(c)];
        }

        it('takes them at face value by default', async () => {
            assert.equal(await sendFromAToC(...await start()), 'arrived');
        });

        it('says so when one of them has another URN than before', async () => {
            const [sender, receiver] = await start();
            assert.equal(await sendFromAToC(sender, receiver), 'arrived');
            assert.doesNotMatch(a.output, /now has the URN/);

            const next = await createVouchsafeIdentity('next');
            const nextFile = path.join(c.directory, 'next.json');
            fs.writeFileSync(nextFile, JSON.stringify({ urn: next.urn, keypair: next.keypair }));
            getEntry(b, c).urns.push(next.urn);
            await b.reload();
            c.config.identity.peer_identity_file = nextFile;
            await c.stop();
            await c.start();
            await a.waitForOutput(new RegExp(`Node ${c.nodeId} now has the URN ${next.urn}`));
        });

        it('does not send to one with another URN than in its list', async () => {
            getEntry(a, { nodeId: c.nodeId, urn: 'urn:vouchsafe:real-c.abc' });
            const [sender, receiver] = await start();
            assert.equal(await sendFromAToC(sender, receiver, 10), 'no_route');

            // The operator corrects the list, and that is enough.
            a.peers.known.find(({ node_id: nodeId }) => nodeId === c.nodeId).urns = [c.urn];
            await a.reload();
            assert.equal(await sendFromAToC(sender, receiver), 'arrived');
        });

        it('can refuse all that are not in its list', async () => {
            a.config.peer_server.only_known_nodes = true;
            const [sender, receiver] = await start();
            assert.equal(await sendFromAToC(sender, receiver, 10), 'no_route');

            getEntry(a, c);
            await a.reload();
            assert.equal(await sendFromAToC(sender, receiver), 'arrived');

            // And the other way round.
            removePeer(a, c);
            await a.reload();
            assert.notEqual(await sendFromAToC(sender, receiver, 3), 'arrived');
        });
    });
});
