// The commands that SuperActors give this node (see NodeCommands.md).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createVouchsafeIdentity } from 'vouchsafe';
import { MAX_TIME_DIFFERENCE } from '@ionzero/pan-util';
import { TestActor } from './helpers/testActor.js';
import { approve, dial, makePeerNode } from './helpers/testPeers.js';
import { ADMIT, LIMITS, PEERS, TestSuperActor, allowSuperActor } from './helpers/testSuperActor.js';

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

describe('Node commands', function() {
    this.timeout(20000);

    let identities;
    let nodes;
    let actors;

    before(async () => {
        identities = [await createVouchsafeIdentity('manager'), await createVouchsafeIdentity('assistant')];
    });

    beforeEach(() => {
        nodes = [];
        actors = [];
    });

    afterEach(async () => {
        actors.forEach((actor) => actor.close());
        await Promise.all(nodes.map((node) => node.cleanUp()));
    });

    /** Prepares a node that both of our SuperActors may configure. */
    async function makeNode() {
        const node = await makePeerNode();
        nodes.push(node);
        node.config.peer_server.redial_delay_min = 0.2;
        identities.forEach((identity) => allowSuperActor(node, identity, [PEERS, ADMIT, LIMITS, 'acme:other:v1']));
        return node;
    }

    async function logIn(node, identity = identities[0]) {
        const superActor = new TestSuperActor(identity);
        actors.push(superActor);
        return superActor.loginTo(node);
    }

    describe('in general', () => {
        let node;
        let manager;

        beforeEach(async () => {
            node = await (await makeNode()).start();
            manager = await logIn(node);
        });

        it('are answered by the node, signed, for whoever asked', async () => {
            const jti = await manager.sendCommand(PEERS, { command: 'list' });
            const answer = await manager.waitForNews();
            assert.equal(answer.iss, node.urn);
            assert.equal(answer.aud, manager.identity.urn);
            assert.equal(answer.purpose, PEERS);
            assert.equal(answer.reply_to, jti);
            assert.deepEqual(answer.content, { status: 'ok', result: { peers: [] } });
        });

        it('get an error with the time of the node if their time is wrong', async () => {
            const now = Math.floor(Date.now() / 1000);
            for (const iat of [now - MAX_TIME_DIFFERENCE - 5, now + MAX_TIME_DIFFERENCE + 5]) {
                const answer = await manager.command(PEERS, { command: 'list' }, { iat });
                assert.equal(answer.status, 'error');
                assert.equal(answer.reason, 'wrong_time');
                assert.ok(Math.abs(answer.node_time - now) < 5);
            }
            // That is no violation.
            assert.equal((await manager.command(PEERS, { command: 'list' })).status, 'ok');
        });

        it('are carried out only once', async () => {
            const jti = await manager.sendCommand(PEERS, { command: 'list' });
            assert.equal((await manager.waitForAnswer(jti)).status, 'ok');
            // Exactly the same envelope again.
            manager.sendControl({ msg_type: 'control_plane', ...manager.lastEnvelope });
            assert.equal((await manager.waitForAnswer(jti)).reason, 'repeated');
        });

        it('get an error for a purpose that the node does not have', async () => {
            const answer = await manager.command('acme:other:v1', { command: 'list' });
            assert.deepEqual(answer, { status: 'error', reason: 'unknown_purpose' });
            assert.match(node.output, /does not know these purposes .*: acme:other:v1/);
        });

        it('are carried out in the order in which they were sent', async () => {
            const nodeIds = Array.from({ length: 20 }, () => randomUUID());
            for (const nodeId of nodeIds) {
                await manager.sendCommand(PEERS, { command: 'accept', node_id: nodeId, urns: ['urn:vouchsafe:a.b'] });
            }
            const { result } = await manager.command(PEERS, { command: 'list' });
            assert.deepEqual(result.peers.map(({ node_id: nodeId }) => nodeId), nodeIds);
        });

        const friend = { node_id: randomUUID(), urns: ['urn:vouchsafe:a.b'] };
        const invalid = [
            [PEERS, {}],
            [PEERS, { command: 'dance' }],
            [PEERS, { command: 'accept' }],
            [PEERS, { command: 'accept', node_id: 'bob', urns: friend.urns }],
            [PEERS, { command: 'accept', node_id: '00000000-0000-0000-0000-000000000000', urns: friend.urns }],
            [PEERS, { command: 'accept', node_id: friend.node_id }],
            [PEERS, { command: 'accept', node_id: friend.node_id, urns: [] }],
            [PEERS, { command: 'accept', node_id: friend.node_id, urns: ['bob'] }],
            [PEERS, { command: 'accept', ...friend, seconds: 0 }],
            [PEERS, { command: 'accept', ...friend, seconds: 'long' }],
            [PEERS, { command: 'connect', ...friend }],
            [PEERS, { command: 'connect', ...friend, url: 'http://example.org' }],
            [PEERS, { command: 'connect', ...friend, url: 'ws://localhost', tokens: 'x' }],
            [PEERS, { command: 'remove' }],
            [ADMIT, { command: 'ready' }],
            [ADMIT, { command: 'ready', logins: ['everyone'] }],
            [ADMIT, { command: 'dance' }],
            [LIMITS, { command: 'dance' }],
            [LIMITS, { command: 'set' }],
            [LIMITS, { command: 'set', limits: { 'actor_server.max_queue_byte': 5 } }],
            [LIMITS, { command: 'set', limits: { 'actor_server.port': 5 } }],
            [LIMITS, { command: 'set', limits: { 'routing.max_ttl': 5 } }],
            [LIMITS, { command: 'set', limits: { 'actor_server.max_queue_bytes': -1 } }],
            [LIMITS, { command: 'set', limits: { 'actor_server.max_queue_bytes': null } }],
            [LIMITS, { command: 'set', limits: { 'actor_server.ping_interval': 90 } }],
            [LIMITS, { command: 'reset', names: ['everything'] }],
            [LIMITS, { command: 'reset', names: 'all' }]
        ];
        it('get an error when they make no sense, and change nothing', async () => {
            for (const [purpose, content] of invalid) {
                const { status, reason } = await manager.command(purpose, content);
                assert.deepEqual([status, reason], ['error', 'invalid_content'], JSON.stringify(content));
            }
            const own = await manager.command(PEERS, { command: 'accept', node_id: node.nodeId.toUpperCase(), urns: [node.urn] });
            assert.equal(own.reason, 'invalid_content');
            assert.deepEqual((await manager.command(PEERS, { command: 'list' })).result.peers, []);
        });
    });

    describe('for peers', () => {
        let nodeA;
        let nodeB;

        beforeEach(async () => {
            nodeA = await makeNode();
            nodeB = await makeNode();
        });

        // How a command names a node.
        const describe = (node) => ({ node_id: node.nodeId, urns: [node.urn] });

        async function startBoth() {
            await nodeB.start();
            await nodeA.start();
            return [await logIn(nodeA), await logIn(nodeB)];
        }

        const isConnected = (peers, node) => peers.find(({ node_id: nodeId }) => nodeId === node.nodeId)?.connected ?? false;
        const listPeers = async (manager) => (await manager.command(PEERS, { command: 'list' })).result.peers;

        it('connect two nodes that do not know each other, and part them again', async () => {
            const [managerA, managerB] = await startBoth();
            const watched = await managerB.command(PEERS, { command: 'watch' });
            assert.deepEqual(watched.result.peers, []);

            await managerB.command(PEERS, { command: 'accept', ...describe(nodeA) });
            const answer = await managerA.command(PEERS, { command: 'connect', ...describe(nodeB), url: nodeB.peerUrl });
            assert.equal(answer.status, 'ok');

            const { content: connected } = await managerB.waitForNews(({ content }) => content.event === 'connected');
            assert.deepEqual(connected.peer, {
                node_id: nodeA.nodeId, urn: nodeA.urn, direction: 'inbound'
            });
            assert.deepEqual(await listPeers(managerA), [{
                node_id: nodeB.nodeId,
                urns: [nodeB.urn],
                urn: nodeB.urn,
                accept: false,
                url: nodeB.peerUrl,
                in_config: false,
                direction: 'outbound',
                connected: true
            }]);

            // B throws A out. A keeps trying, and is refused.
            assert.equal((await managerB.command(PEERS, { command: 'remove', node_id: nodeA.nodeId })).status, 'ok');
            await managerB.waitForNews(({ content }) => content.event === 'disconnected');
            await nodeA.waitForOutput(/refused our login: not_admitted/);
            assert.equal(isConnected(await listPeers(managerA), nodeB), false);

            // A gives up.
            await managerA.command(PEERS, { command: 'remove', node_id: nodeB.nodeId });
            assert.deepEqual(await listPeers(managerA), []);
            const tries = () => nodeA.output.split('Cannot connect to peer').length;
            await wait(100);
            const before = tries();
            await wait(1500);
            assert.equal(tries(), before);
        });

        it('cannot change what the configuration says', async () => {
            approve(nodeB, nodeA);
            dial(nodeA, nodeB);
            const [managerA, managerB] = await startBoth();
            await nodeA.waitForOutput(/connected \(outbound\)/);

            const declined = { status: 'declined', reason: 'set_by_config' };
            assert.deepEqual(await managerB.command(PEERS, { command: 'remove', node_id: nodeA.nodeId }), declined);
            const elsewhere = { command: 'connect', ...describe(nodeB), url: 'ws://localhost:1' };
            assert.deepEqual(await managerA.command(PEERS, elsewhere), declined);

            // These ask for what is true anyway. The time limit does not count.
            const accept = { command: 'accept', ...describe(nodeA), seconds: 1 };
            assert.equal((await managerB.command(PEERS, accept)).status, 'ok');
            const [description] = await listPeers(managerB);
            assert.equal(description.in_config, true);
            assert.equal('expires_in' in description, false);
            assert.equal(isConnected(await listPeers(managerB), nodeA), true);
        });

        it('can accept a node for a limited time', async () => {
            const [managerA, managerB] = await startBoth();
            await managerB.command(PEERS, { command: 'accept', ...describe(nodeA), seconds: 1 });
            assert.equal((await listPeers(managerB))[0].expires_in, 1);
            await wait(1100);
            assert.deepEqual(await listPeers(managerB), []);
            await managerA.command(PEERS, { command: 'connect', ...describe(nodeB), url: nodeB.peerUrl });
            await nodeA.waitForOutput(/refused our login: not_admitted/);
        });

        it('stay in effect when the SuperActor leaves, but not when the node restarts', async () => {
            const [, managerB] = await startBoth();
            await managerB.command(PEERS, { command: 'accept', ...describe(nodeA) });
            managerB.close();
            const successor = await logIn(nodeB, identities[1]);
            assert.equal((await listPeers(successor)).length, 1);

            await nodeB.stop();
            await nodeB.start();
            assert.deepEqual(await listPeers(await logIn(nodeB)), []);
        });

        it('are limited in number', async () => {
            nodeB.config.peer_server.max_added_peers = 2;
            const [, managerB] = await startBoth();
            const nodeIds = { one: randomUUID(), two: randomUUID(), three: randomUUID() };
            const accept = (name) => managerB.command(PEERS, {
                command: 'accept', node_id: nodeIds[name], urns: [`urn:vouchsafe:${name}.abc`]
            });
            await accept('one');
            await accept('two');
            assert.deepEqual(await accept('three'), { status: 'declined', reason: 'limit_reached' });
            // One that is there already needs no more room.
            assert.equal((await accept('two')).status, 'ok');
            await managerB.command(PEERS, { command: 'remove', node_id: nodeIds.one });
            assert.equal((await accept('three')).status, 'ok');
        });
    });

    describe('for logins', () => {
        let node;

        beforeEach(async () => {
            node = await makeNode();
            node.config.superactors.answer_timeout = 1;
            node.actors = { ask_superactor: true };
            node.config.peer_server.ask_superactor = true;
        });

        const isQuestion = ({ content }) => content.question === 'login';

        async function becomeReady(identity) {
            const manager = await logIn(node, identity);
            await manager.command(ADMIT, { command: 'ready', logins: ['actor', 'peer'] });
            return manager;
        }

        /** Tries to log in as an actor. Returns 'auth.ok' or 'auth.failed'. */
        async function tryActor(extra) {
            const actor = new TestActor();
            actors.push(actor);
            await actor.helo(node.actorUrl);
            await actor.sendAuth(extra);
            const { content } = await actor.waitForMessage('a result', ({ content: { msg_type: type } }) => (
                ['auth.ok', 'auth.failed'].includes(type)
            ));
            return content.msg_type;
        }

        it('let an actor in, or not, as the SuperActor decides', async () => {
            await node.start();
            const manager = await becomeReady();
            for (const [command, expected] of [['allow', 'auth.ok'], ['refuse', 'auth.failed']]) {
                const result = tryActor({ credential: 'my ticket', tokens: ['a', 'b'] });
                const question = await manager.waitForNews(isQuestion);
                assert.equal(question.content.kind, 'actor');
                assert.match(question.content.urn, /^urn:vouchsafe:test-actor\./);
                assert.equal(question.content.credential, 'my ticket');
                assert.deepEqual(question.content.tokens, ['a', 'b']);

                const answer = await manager.command(ADMIT, { command }, { reply_to: question.jti });
                assert.deepEqual(answer, { status: 'ok', result: { counted: true } });
                assert.equal(await result, expected);
            }
        });

        it('refuse everyone when nobody is there, and at once', async () => {
            await node.start();
            const startedAt = performance.now();
            assert.equal(await tryActor(), 'auth.failed');
            assert.ok(performance.now() - startedAt < 900);
        });

        it('refuse whoever nobody decides about in time', async () => {
            await node.start();
            const manager = await becomeReady();
            assert.equal(await tryActor(), 'auth.failed');
            // Too late.
            const question = await manager.waitForNews(isQuestion);
            const answer = await manager.command(ADMIT, { command: 'allow' }, { reply_to: question.jti });
            assert.deepEqual(answer.result, { counted: false });
        });

        it('need only one yes', async () => {
            await node.start();
            const managers = [await becomeReady(identities[0]), await becomeReady(identities[1])];
            const result = tryActor();
            for (const [manager, command] of [[managers[0], 'refuse'], [managers[1], 'allow']]) {
                const question = await manager.waitForNews(isQuestion);
                await manager.command(ADMIT, { command }, { reply_to: question.jti });
            }
            assert.equal(await result, 'auth.ok');
        });

        it('do not wait for a SuperActor that leaves', async () => {
            node.config.superactors.answer_timeout = 10;
            await node.start();
            const manager = await becomeReady();
            const result = tryActor();
            await manager.waitForNews(isQuestion);
            manager.close();
            assert.equal(await result, 'auth.failed');
        });

        it('cannot be answered for another SuperActor', async () => {
            await node.start();
            const first = await becomeReady(identities[0]);
            const second = await logIn(node, identities[1]);
            const result = tryActor();
            const question = await first.waitForNews(isQuestion);
            const answer = await second.command(ADMIT, { command: 'allow' }, { reply_to: question.jti });
            assert.deepEqual(answer.result, { counted: false });
            assert.equal(await result, 'auth.failed');
        });

        it('are not asked about whoever the configuration admits', async () => {
            node.actors.allow_anyone = true;
            await node.start();
            const manager = await becomeReady();
            assert.equal(await tryActor(), 'auth.ok');
            await manager.command(PEERS, { command: 'list' });
            assert.equal(manager.news.some(isQuestion), false);
        });

        it('let a peer in that shows its credential', async () => {
            const newcomer = await makeNode();
            dial(newcomer, node);
            newcomer.config.peer_server.connect_to = [{ node_id: node.nodeId, credential: 'ticket for this network' }];
            await node.start();
            const manager = await becomeReady();
            await newcomer.start();

            const question = await manager.waitForNews(isQuestion);
            assert.equal(question.content.kind, 'peer');
            assert.equal(question.content.urn, newcomer.urn);
            assert.equal(question.content.node_id, newcomer.nodeId);
            assert.equal(question.content.credential, 'ticket for this network');
            await manager.command(ADMIT, { command: 'allow' }, { reply_to: question.jti });
            await newcomer.waitForOutput(/connected \(outbound\)/);

            // It is not on any list, but can be thrown out like the others.
            const { result } = await manager.command(PEERS, { command: 'list' });
            assert.equal(result.peers[0].accept, false);
            assert.equal(result.peers[0].connected, true);
            await manager.command(PEERS, { command: 'remove', node_id: newcomer.nodeId });
            await newcomer.waitForOutput(/disconnected/);
        });
    });
});
