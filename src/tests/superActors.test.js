// SuperActors: who gets in, what they can reach, and what happens when they do
// something wrong (see SuperActors.md). Their commands are tested in
// nodeCommands.test.js.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createVouchsafeIdentity } from 'vouchsafe';
import { CONTROL_GROUP_ID, FLAGS, PURPOSES, createEnvelope } from '@ionzero/pan-util';
import { TestActor } from './helpers/testActor.js';
import { findFreePort } from './helpers/testNode.js';
import { approve, dial, makePeerNode } from './helpers/testPeers.js';
import { ADMIT, PEERS, TestSuperActor, allowSuperActor, getSocketFile } from './helpers/testSuperActor.js';

describe('SuperActors', function() {
    this.timeout(20000);

    const topic = randomUUID();
    let identity;
    let nodes;
    let actors;

    before(async () => {
        identity = await createVouchsafeIdentity('super-actor');
    });

    beforeEach(() => {
        nodes = [];
        actors = [];
    });

    afterEach(async () => {
        actors.forEach((actor) => actor.close());
        await Promise.all(nodes.map((node) => node.cleanUp()));
    });

    /** Prepares a node that lets our SuperActor in, with these settings. */
    async function makeNode(settings = {}) {
        const node = await makePeerNode();
        nodes.push(node);
        allowSuperActor(node, identity, [PEERS]);
        Object.assign(node.config.superactors, settings);
        return node;
    }

    function track(actor) {
        actors.push(actor);
        return actor;
    }

    const makeSuperActor = () => track(new TestSuperActor(identity));
    const logIn = (node, extra) => makeSuperActor().loginTo(node, extra);
    const logInActor = (node) => track(new TestActor()).login(node.actorUrl);

    describe('are let in', () => {
        it('through a socket that only the user of the node can open', async () => {
            const node = await (await makeNode()).start();
            const mode = fs.statSync(getSocketFile(node)).mode & 0o777;
            assert.equal(mode.toString(8), '600');

            const superActor = await logIn(node);
            assert.deepEqual(superActor.welcome.purposes, [PEERS]);
            assert.equal(superActor.welcome.control_group_max_ttl, 0);
        });

        it('nowhere, if there are none in the configuration', async () => {
            const node = await makePeerNode();
            nodes.push(node);
            node.config.superactors = { allowed: [] };
            await node.start();
            assert.equal(fs.existsSync(getSocketFile(node)), false);
            assert.doesNotMatch(node.output, /Listening for SuperActors/);
        });

        it('on a port, on this machine only, if that is configured', async () => {
            const port = await findFreePort();
            const node = await (await makeNode({ listen: { port } })).start();
            assert.match(node.output, new RegExp(`Listening for SuperActors on 127\\.0\\.0\\.1:${port}`));
            assert.equal(fs.existsSync(getSocketFile(node)), false);
            await makeSuperActor().login(`ws://127.0.0.1:${port}`);
        });

        it('with TLS on a port, like everyone else', async () => {
            const port = await findFreePort();
            const node = await makeNode({ listen: { port } });
            node.config.tls = { enabled: true };
            await node.start();
            const superActor = await makeSuperActor().login(`wss://127.0.0.1:${port}`);
            assert.ok(superActor.node.certificateFingerprints.includes(superActor.certificateFingerprint));
        });

        it('through a socket file that the operator chose', async () => {
            const node = await makeNode();
            const socketFile = path.join(node.directory, 'mine.sock');
            node.config.superactors.listen = { socket_file: 'mine.sock' };
            await node.start();
            await makeSuperActor().login(`ws+unix:${socketFile}:/`);
        });

        it('again after the node crashed and left its socket file behind', async () => {
            const node = await (await makeNode()).start();
            await node.stop('SIGKILL');
            assert.equal(fs.existsSync(getSocketFile(node)), true);
            await node.start();
            await logIn(node);
        });
    });

    describe('are not let in', () => {
        async function assertRefused(caller, url, reason) {
            await caller.helo(url);
            await caller.sendAuth();
            assert.equal((await caller.waitForControl('auth.failed')).content.reason, reason);
            await caller.waitForClose();
        }
        const socketUrl = (node) => `ws+unix:${getSocketFile(node)}:/`;

        it('without being in the configuration', async () => {
            const node = await (await makeNode()).start();
            const stranger = track(new TestSuperActor(await createVouchsafeIdentity('stranger')));
            await assertRefused(stranger, socketUrl(node), 'not_admitted');
        });

        it('with the login of an actor, and not on the port of actors or peers', async () => {
            const node = await (await makeNode()).start();
            const actor = track(new TestActor());
            actor.identity = identity;
            await assertRefused(actor, socketUrl(node), 'invalid_token');
            await assertRefused(makeSuperActor(), node.actorUrl, 'invalid_token');
        });

        it('by a second node with the same socket file, which does not start', async () => {
            const first = await (await makeNode()).start();
            const second = await makeNode({ listen: { socket_file: getSocketFile(first) } });
            await second.start();
            assert.equal(second.isRunning, false);
            assert.match(second.output, /EADDRINUSE/);
            // The first one still works.
            await logIn(first);
        });

        it('by a node that would have to delete something else for its socket', async () => {
            const node = await makeNode();
            fs.writeFileSync(getSocketFile(node), 'important');
            await node.start();
            assert.equal(node.isRunning, false);
            assert.equal(fs.readFileSync(getSocketFile(node), 'utf-8'), 'important');
        });
    });

    describe('and actors', () => {
        it('do not hear each other', async () => {
            const node = await (await makeNode()).start();
            const [first, second] = [await logIn(node), await logIn(node)];
            const actor = await logInActor(node);
            await first.join(CONTROL_GROUP_ID, [topic]);
            await second.join(CONTROL_GROUP_ID, [topic]);

            first.sendToControlGroup(topic, 'hello');
            const { packet } = await second.waitForBroadcast();
            assert.equal(packet.flags & FLAGS.PRIVILEGED, FLAGS.PRIVILEGED);

            // Neither can send to the other directly.
            const sendDirectly = (from, to) => from.send({
                type: 'direct', ttl: 8, flags: FLAGS.NOTIFY_ON_FAIL, to: { node_id: to.nodeId, conn_id: to.connId }
            });
            for (const [from, to] of [[first, actor], [actor, first]]) {
                sendDirectly(from, to);
                assert.equal((await from.waitForControl('undeliverable')).content.reason, 'no_actor');
            }
            sendDirectly(first, second);
            await second.waitForMessage('a direct message', ({ packet: { type } }) => type === 'direct');
            assert.deepEqual(actor.received, []);
        });

        it('cannot take over the address of each other, even with the same identity', async () => {
            const node = await (await makeNode()).start();
            const superActor = await logIn(node);
            const actor = track(new TestActor());
            actor.identity = identity;
            await actor.login(node.actorUrl, { resume: superActor.connId });
            assert.equal(actor.resumed, false);
            assert.equal((await logIn(node, { resume: actor.connId })).resumed, false);
            assert.equal((await logIn(node, { resume: superActor.connId })).resumed, true);
        });
    });

    describe('are disconnected and locked out when they', () => {
        const violations = {
            'join an ordinary group': (superActor) => {
                superActor.sendControl({ msg_type: 'join_group', group: randomUUID(), message_types: [] });
            },
            'send to an ordinary group': (superActor) => superActor.sendToGroup(randomUUID(), topic, 'x'),
            'use a purpose that they do not have': (superActor) => (
                superActor.sendCommand(ADMIT, { command: 'ready', logins: ['actor'] })
            ),
            'send a command for another node': (superActor) => (
                superActor.sendCommand(PEERS, { command: 'list' }, { aud: identity.urn })
            ),
            'send a command that someone else made': async (superActor) => (
                superActor.sendCommand(PEERS, { command: 'list' }, { signer: await createVouchsafeIdentity('other') })
            ),
            'send a command without a valid signature': (superActor) => {
                superActor.sendControl({ msg_type: 'control_plane', format: 'vouchsafe', body: 'nonsense' });
            }
        };

        for (const [description, violate] of Object.entries(violations)) {
            it(description, async () => {
                const node = await (await makeNode()).start();
                const superActor = await logIn(node);
                await violate(superActor);
                assert.equal((await superActor.waitForControl('error')).content.error_type, 'violation');
                await superActor.waitForClose();
                const again = makeSuperActor();
                await again.helo(`ws+unix:${getSocketFile(node)}:/`);
                await again.sendAuth();
                const { content } = await again.waitForControl('auth.failed');
                assert.equal(content.reason, 'locked_out');
                assert.ok(content.retry_after > 20 && content.retry_after <= 30);
            });
        }
    });

    it('get nothing done with commands that arrive together with a violation', async () => {
        const node = await (await makeNode()).start();
        const superActor = await logIn(node);
        const seal = async (aud) => {
            const content = { command: 'accept', node_id: randomUUID(), urns: ['urn:vouchsafe:late.abc'] };
            const iat = Math.floor(Date.now() / 1000);
            const { envelope } = await createEnvelope(identity, { aud, purpose: PEERS, iat, content });
            return { msg_type: 'control_plane', ...envelope };
        };
        const [violation, late] = [await seal(identity.urn), await seal(node.urn)];
        superActor.sendControl(violation);
        superActor.sendControl(late);
        await superActor.waitForClose();
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.doesNotMatch(node.output, /peers:v1 accept/);
    });

    describe('on different nodes', () => {
        async function connectTwoNodes(settingsOfA, settingsOfB) {
            const [nodeA, nodeB] = [await makeNode(settingsOfA), await makeNode(settingsOfB)];
            approve(nodeB, nodeA);
            dial(nodeA, nodeB);
            await nodeB.start();
            await nodeA.start();
            await nodeA.waitForOutput(/connected \(/);

            const [superA, superB] = [await logIn(nodeA), await logIn(nodeB)];
            await superB.join(CONTROL_GROUP_ID, [topic]);
            await superA.join(CONTROL_GROUP_ID, []);
            await waitBriefly();
            return { superA, superB };
        }
        const waitBriefly = () => new Promise((resolve) => setTimeout(resolve, 150));

        it('hear each other if both operators allow it, and can then talk directly', async () => {
            const open = { accept_from_outside: 'peers', control_group_max_ttl: 1 };
            const { superA, superB } = await connectTwoNodes(open, open);
            superA.sendToControlGroup(topic, 'who is there?', 1);
            const { packet: question } = await superB.waitForBroadcast();
            assert.equal(question.from.node_id, superA.nodeId);

            superB.send({ type: 'direct', ttl: 8, to: question.from, payload: 'me' });
            const { packet: answer } = await superA.waitForMessage('an answer', ({ packet }) => packet.type === 'direct');
            assert.equal(answer.from.conn_id, superB.connId);
            assert.equal(answer.flags & FLAGS.PRIVILEGED, FLAGS.PRIVILEGED);
        });

        it('do not hear each other if the receiving side is closed', async () => {
            const { superA, superB } = await connectTwoNodes({ control_group_max_ttl: 1 }, {});
            superA.sendToControlGroup(topic, 'who is there?', 1);
            superA.send({
                type: 'direct',
                ttl: 8,
                flags: FLAGS.NOTIFY_ON_FAIL,
                to: { node_id: superB.nodeId, conn_id: superB.connId },
                payload: 'psst'
            });
            // As if nobody were there.
            assert.equal((await superA.waitForControl('undeliverable')).content.reason, 'no_actor');
            await waitBriefly();
            assert.deepEqual(superB.received, []);
        });

        it('do not hear what the sending node keeps to itself', async () => {
            const { superA, superB } = await connectTwoNodes({}, { accept_from_outside: 'network' });
            superA.sendToControlGroup(topic, 'who is there?', 200);
            await waitBriefly();
            assert.deepEqual(superB.received, []);
        });
    });

    it('have a login purpose of their own', () => {
        assert.equal(PURPOSES.SUPERACTOR_LOGIN, 'pan-superactor-login');
    });
});
