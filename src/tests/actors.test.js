// What an actor can do on a single node.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PAN_ENCODING_BINARY, PAN_ENCODING_JSON, decodeJsonPayload, isValidId } from '@ionzero/pan-util';
import { TestNode, makeConfig } from './helpers/testNode.js';
import { TestActor } from './helpers/testActor.js';

describe('Actors on one node', function() {
    this.timeout(15000);

    const chat = randomUUID();
    const status = randomUUID();

    let node;
    let group;
    let alice;
    let bob;

    before(async () => {
        node = await new TestNode(await makeConfig()).start();
    });

    after(() => node.cleanUp());

    beforeEach(async () => {
        group = randomUUID();
        alice = await new TestActor().login(node.actorUrl);
        bob = await new TestActor().login(node.actorUrl);
    });

    afterEach(() => {
        alice.close();
        bob.close();
    });

    it('gives each actor its own address on the same node', () => {
        assert.equal(isValidId(alice.connId), true);
        assert.notEqual(alice.connId, bob.connId);
        assert.equal(alice.nodeId, bob.nodeId);
    });

    it('closes a connection that sends something before its helo', async () => {
        const stranger = await new TestActor().connect(node.actorUrl);
        stranger.sendControl({ msg_type: 'join_group', group, message_types: [chat] });
        await stranger.waitForClose();
    });

    it('confirms a join', async () => {
        const reply = await alice.join(group, [chat]);
        assert.equal(reply.content.status, 'ok');
        assert.equal(reply.content.group, group);
    });

    it('delivers a group message with its real sender', async () => {
        await alice.join(group, [chat]);
        await bob.join(group, [chat]);
        alice.sendToGroup(group, chat, { text: 'hello' });

        const { packet } = await bob.waitForBroadcast();
        assert.deepEqual(decodeJsonPayload(packet), { text: 'hello' });
        assert.deepEqual(packet.from, { node_id: alice.nodeId, conn_id: alice.connId });
    });

    it('delivers only the message types that an actor asked for', async () => {
        await alice.join(group, [chat, status]);
        await bob.join(group, [status]);
        alice.sendToGroup(group, chat, 'not for bob');
        alice.sendToGroup(group, status, 'for bob');

        // Messages arrive in order, so if the first one were delivered, it
        // would be here.
        const { packet } = await bob.waitForBroadcast();
        assert.equal(decodeJsonPayload(packet), 'for bob');
    });

    it('does not send a group message back to its sender', async () => {
        await alice.join(group, [chat]);
        await bob.join(group, [chat]);
        alice.sendToGroup(group, chat, 'from alice');
        await bob.waitForBroadcast();
        bob.sendToGroup(group, chat, 'from bob');

        const { packet } = await alice.waitForBroadcast();
        assert.equal(decodeJsonPayload(packet), 'from bob');
    });

    it('delivers a direct message with its real sender', async () => {
        alice.send({ type: 'direct', ttl: 8, to: { node_id: bob.nodeId, conn_id: bob.connId }, payload: 'psst' });

        const { packet } = await bob.waitForMessage('a direct message', (message) => message.packet.type === 'direct');
        assert.equal(decodeJsonPayload(packet), 'psst');
        assert.deepEqual(packet.from, { node_id: alice.nodeId, conn_id: alice.connId });
    });

    it('drops a direct message to an actor that does not exist', async () => {
        alice.send({ type: 'direct', ttl: 8, to: { node_id: alice.nodeId, conn_id: randomUUID() }, payload: 'x' });
        const reply = await alice.join(group, [chat]);
        assert.equal(reply.content.status, 'ok');
    });

    it('answers an unknown control message with an error, and stays connected', async () => {
        alice.sendControl({ msg_type: 'make_coffee' });
        const error = await alice.waitForControl('error');
        assert.equal(error.content.error_type, 'unknown_message');
        const reply = await alice.join(group, [chat]);
        assert.equal(reply.content.status, 'ok');
    });

    it('closes a connection that uses the address of another actor', async () => {
        await alice.join(group, [chat]);
        alice.connId = bob.connId;
        alice.sendToGroup(group, chat, 'pretending to be bob');
        await alice.waitForClose();
    });

    describe('is disconnected when an actor', () => {
        const CONTROL_GROUP = '00000000-0000-0000-0000-000000000000';
        const PRIVILEGED = 4;
        const attempts = {
            'joins the control group': () => {
                alice.sendControl({ msg_type: 'join_group', group: CONTROL_GROUP, message_types: [chat] });
            },
            'sends to the control group': () => alice.sendToGroup(CONTROL_GROUP, chat, 'x'),
            'sends a control plane message': () => alice.sendControl({ msg_type: 'control_plane' }),
            'marks a group message as privileged': () => alice.send({
                type: 'broadcast', ttl: 8, flags: PRIVILEGED, to: { group_id: group, message_type: chat }, payload: 'x'
            }),
            'marks a direct message as privileged': () => alice.send({
                type: 'direct', ttl: 8, flags: PRIVILEGED, to: { node_id: bob.nodeId, conn_id: bob.connId }, payload: 'x'
            })
        };

        for (const [description, attempt] of Object.entries(attempts)) {
            it(description, async () => {
                await alice.join(group, [chat]);
                await bob.join(group, [chat]);
                attempt();
                const { content } = await alice.waitForControl('error');
                assert.equal(content.error_type, 'violation');
                await alice.waitForClose();
                assert.deepEqual(bob.received, []);
            });
        }
    });

    it('replaces the message types when an actor joins again', async () => {
        await alice.join(group, []);
        await bob.join(group, [chat]);
        await bob.join(group, [status]);
        alice.sendToGroup(group, chat, 'no longer wanted');
        alice.sendToGroup(group, status, 'wanted');

        const { packet } = await bob.waitForBroadcast();
        assert.equal(decodeJsonPayload(packet), 'wanted');
    });

    it('lets an actor that only sends join without message types', async () => {
        const reply = await alice.join(group, []);
        assert.equal(reply.content.status, 'ok');
        await bob.join(group, [chat]);
        alice.sendToGroup(group, chat, 'from a sensor');
        await bob.waitForBroadcast();
    });

    it('refuses a message to a group that the actor has not joined', async () => {
        await bob.join(group, [chat]);
        alice.sendToGroup(group, chat, 'let me in');

        const error = await alice.waitForControl('error');
        assert.equal(error.content.error_type, 'not_in_group');
        // Only the message is refused. The actor stays connected.
        const reply = await alice.join(group, []);
        assert.equal(reply.content.status, 'ok');
        assert.equal(bob.received.length, 0);
    });

    for (const messageTypes of [undefined, 'chat', ['chat'], [null]]) {
        it(`refuses a join with ${JSON.stringify(messageTypes)} as message types`, async () => {
            const reply = await alice.join(group, messageTypes);
            assert.equal(reply.content.error, 'invalid_message_types');
        });
    }

    describe('ping', () => {
        it('is answered for this node, with the same data', async () => {
            alice.sendControl({ msg_type: 'ping_request', node_id: alice.nodeId, data: 'abc' });
            const { content } = await alice.waitForControl('ping_response');
            assert.equal(content.data, 'abc');
            assert.equal(content.node_id, alice.nodeId);
            assert.equal(isValidId(content.in_reply_to), true);
        });

        it('needs no contents', async () => {
            alice.sendControl({ msg_type: 'ping_request' });
            const { content } = await alice.waitForControl('ping_response');
            assert.equal(content.node_id, alice.nodeId);
        });

        for (const contents of [{ node_id: 'x' }, { data: 5 }, { data: 'x'.repeat(65) }]) {
            it(`is refused with ${JSON.stringify(contents).slice(0, 20)}, without disconnecting`, async () => {
                alice.sendControl({ msg_type: 'ping_request', ...contents });
                const { content } = await alice.waitForControl('error');
                assert.equal(content.error_type, 'invalid_message');
                assert.equal(alice.isClosed, false);
            });
        }
    });

    describe('packet formats', () => {
        let binaryActor;

        beforeEach(async () => {
            binaryActor = new TestActor();
            binaryActor.encoding = PAN_ENCODING_BINARY;
            await binaryActor.login(node.actorUrl);
        });

        afterEach(() => binaryActor.close());

        it('answers in the format of the actor', async () => {
            const reply = await binaryActor.join(group, [chat]);
            assert.equal(reply.packet.version.major, PAN_ENCODING_BINARY.major);
            const jsonReply = await alice.join(group, [chat]);
            assert.equal(jsonReply.packet.version.major, PAN_ENCODING_JSON.major);
        });

        it('translates messages between actors with different formats', async () => {
            await binaryActor.join(group, [chat]);
            await alice.join(group, [chat]);
            const bytes = Uint8Array.from([0, 1, 254, 255]);

            alice.sendToGroup(group, chat, bytes);
            const toBinary = await binaryActor.waitForBroadcast();
            assert.equal(toBinary.packet.version.major, PAN_ENCODING_BINARY.major);
            assert.deepEqual(new Uint8Array(toBinary.packet.payload), bytes);

            binaryActor.sendToGroup(group, chat, bytes);
            const toJson = await alice.waitForBroadcast();
            assert.equal(toJson.packet.version.major, PAN_ENCODING_JSON.major);
            assert.deepEqual(new Uint8Array(toJson.packet.payload), bytes);
        });

        it('closes a connection that changes its format', async () => {
            alice.encoding = PAN_ENCODING_BINARY;
            alice.sendControl({ msg_type: 'ping_request' });
            await alice.waitForClose();
        });
    });
});
