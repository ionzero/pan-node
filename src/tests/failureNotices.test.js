// Telling the sender that a message could not be delivered (see Routing.md).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { FLAGS, NULL_ID, PAN_ENCODING_BINARY, decodePacket, encodePacket, uuidToBytes } from '@ionzero/pan-util';
import { PendingReplies } from '../routing/PendingReplies.js';
import { TableMesh } from './helpers/tableMesh.js';

/** Makes the notice of some other node, valid unless told otherwise. */
function encodeNotice({ to, messageId = randomUUID(), about = randomUUID(), reason = 1, size = 33, flags = 0 }) {
    const payload = Buffer.concat([uuidToBytes(messageId), uuidToBytes(about), Buffer.from([reason])]);
    return encodePacket({
        version: PAN_ENCODING_BINARY,
        type: 'failure_notice',
        ttl: 8,
        flags,
        from: { node_id: randomUUID(), conn_id: NULL_ID },
        to: { node_id: to, conn_id: NULL_ID },
        payload: payload.subarray(0, size)
    });
}

describe('Failure notices', () => {
    const { NOTIFY_ON_FAIL } = FLAGS;
    let mesh;
    let nodes;
    let actors;

    // Four nodes in a row that know the way to each other, with an actor on each.
    beforeEach(async () => {
        mesh = new TableMesh();
        ({ nodes } = await mesh.build(4, [[0, 1], [1, 2], [2, 3]]));
        actors = nodes.map(({ actor }) => actor);
        mesh.packetCount = 0;
    });

    const toActor = ({ node, id }) => ({
        type: 'direct',
        flags: NOTIFY_ON_FAIL,
        to: { node_id: node.nodeId, conn_id: id }
    });

    /** Checks that one actor got one notice, with this reason, and nobody else. */
    function assertNoticed(actor, expected) {
        assert.deepEqual(actor.notices.map(({ reason }) => reason), [expected]);
        const others = actors.filter((other) => other !== actor);
        assert.deepEqual(others.flatMap(({ notices }) => notices), []);
    }

    it('say which message failed, and why', async () => {
        const [alice, , , dave] = actors;
        const msg_id = randomUUID();
        await mesh.send(alice, { ...toActor({ ...dave, id: randomUUID() }), msg_id });
        assert.deepEqual(alice.notices, [{
            msg_type: 'undeliverable',
            message_id: msg_id,
            node_id: dave.node.nodeId,
            reason: 'no_actor'
        }]);
    });

    it('are not sent when the message arrives', async () => {
        const [alice, , , dave] = actors;
        await mesh.send(alice, toActor(dave));
        assert.equal(dave.received.length, 1);
        assert.deepEqual(alice.notices, []);
        assert.equal(mesh.packetCount, 3);
    });

    describe('have the reason', () => {
        it('no_actor for an actor that is away, on any node', async () => {
            const [alice, , , dave] = actors;
            dave.isConnected = false;
            await mesh.send(alice, toActor(dave));
            assertNoticed(alice, 'no_actor');
        });

        it('no_actor for an actor on the same node', async () => {
            const [alice] = actors;
            await mesh.send(alice, toActor({ node: alice.node, id: randomUUID() }));
            assertNoticed(alice, 'no_actor');
            assert.equal(mesh.packetCount, 0);
        });

        it('no_route when the own node knows no way', async () => {
            const [alice] = actors;
            await mesh.send(alice, toActor({ node: { nodeId: randomUUID() }, id: randomUUID() }));
            assertNoticed(alice, 'no_route');
        });

        it('no_route when a node on the way knows none', async () => {
            const [alice, , , dave] = actors;
            const { routing } = nodes[2];
            const findLink = routing.connectionForNode.bind(routing);
            routing.connectionForNode = (nodeId, except) => (
                nodeId === dave.node.nodeId ? null : findLink(nodeId, except)
            );
            await mesh.send(alice, toActor(dave));
            assertNoticed(alice, 'no_route');
        });

        it('ttl_expired when it runs out of hops', async () => {
            const [alice, , , dave] = actors;
            for (const ttl of [0, 1, 2]) {
                alice.notices = [];
                await mesh.send(alice, { ...toActor(dave), ttl });
                assertNoticed(alice, 'ttl_expired');
            }
            assert.equal(dave.received.length, 0);

            alice.notices = [];
            await mesh.send(alice, { ...toActor(dave), ttl: 3 });
            assert.equal(dave.received.length, 1);
            assert.deepEqual(alice.notices, []);
        });

        it('no_key when it cannot be sealed, or not be opened', async () => {
            const [alice, , , dave] = actors;
            const { sealer } = nodes[0].forwarder;
            nodes[0].forwarder.sealer = { seal: async () => null };
            await mesh.send(alice, toActor(dave));
            assertNoticed(alice, 'no_key');

            alice.notices = [];
            nodes[0].forwarder.sealer = sealer;
            nodes[3].forwarder.sealer = { open: async () => null };
            await mesh.send(alice, toActor(dave));
            assertNoticed(alice, 'no_key');
        });
    });

    describe('are never sent', () => {
        it('without the flag, whatever goes wrong', async () => {
            const [alice, , , dave] = actors;
            const gone = { ...dave, id: randomUUID() };
            for (const packet of [toActor(gone), { ...toActor(dave), ttl: 1 }]) {
                mesh.packetCount = 0;
                await mesh.send(alice, { ...packet, flags: 0 });
                assert.deepEqual(alice.notices, []);
                // At most the way there. Nothing comes back.
                assert.ok(mesh.packetCount <= 3);
            }
            assert.equal(nodes[0].forwarder.notices.pendingReplies.size, 0);
        });

        it('for a group message', async () => {
            const [alice] = actors;
            const groupId = randomUUID();
            alice.node.groups.joinGroup(alice.id, groupId, []);
            mesh.join(nodes[3], groupId);
            await mesh.deliverAll();
            await mesh.send(alice, {
                type: 'broadcast',
                flags: NOTIFY_ON_FAIL,
                ttl: 1,
                to: { group_id: groupId, message_type: randomUUID() }
            });
            assert.deepEqual(alice.notices, []);
        });

        it('for a message that someone changed', async () => {
            const [alice, , , dave] = actors;
            nodes[3].forwarder.sealer = { open: async () => { throw new Error('changed'); } };
            await mesh.send(alice, toActor(dave));
            assert.deepEqual(alice.notices, []);
        });

        it('about another notice, even if a node sets the flag on it', async () => {
            const linkTo1 = mesh.connect(await mesh.addTableNode(), nodes[1]);
            await mesh.deliverAll();
            const sentBack = [];
            const { otherEnd } = linkTo1;
            otherEnd.send = (bytes) => sentBack.push(decodePacket(bytes).type);

            // There is no way to that node, so the notice ends at node 1.
            linkTo1.send(encodeNotice({ to: randomUUID(), flags: NOTIFY_ON_FAIL }));
            await mesh.deliverAll();
            assert.equal(sentBack.includes('failure_notice'), false);
        });
    });

    describe('name the node that reports', () => {
        const stopAtNode1 = (dave) => ({ ...toActor(dave), ttl: 1 });

        it('only to an actor that may ping other nodes', async () => {
            const [alice, , , dave] = actors;
            await mesh.send(alice, stopAtNode1(dave));
            assert.equal('reported_by' in alice.notices[0], false);

            nodes[0].forwarder.notices.mayPingRemotely = () => true;
            await mesh.send(alice, stopAtNode1(dave));
            assert.equal(alice.notices[1].reported_by, nodes[1].nodeId);
        });
    });

    describe('from another node that nobody asked for', () => {
        it('are ignored', async () => {
            const [alice, , , dave] = actors;
            const link = mesh.connect(await mesh.addTableNode(), nodes[0]);
            const msg_id = randomUUID();
            await mesh.send(alice, { ...toActor(dave), msg_id });

            // An unknown message, the right one but about another node, and one
            // that is too short.
            link.send(encodeNotice({ to: nodes[0].nodeId }));
            link.send(encodeNotice({ to: nodes[0].nodeId, messageId: msg_id }));
            link.send(encodeNotice({ to: nodes[0].nodeId, size: 32 }));
            await mesh.deliverAll();
            assert.deepEqual(alice.notices, []);
        });

        it('are passed on to the actor once', async () => {
            const [alice, , , dave] = actors;
            const link = mesh.connect(await mesh.addTableNode(), nodes[0]);
            const msg_id = randomUUID();
            await mesh.send(alice, { ...toActor(dave), msg_id });
            const notice = { to: nodes[0].nodeId, messageId: msg_id, about: dave.node.nodeId, reason: 99 };
            link.send(encodeNotice(notice));
            link.send(encodeNotice(notice));
            await mesh.deliverAll();
            // A reason from a newer version is reported as no_route.
            assertNoticed(alice, 'no_route');
        });
    });

    describe('of a message', () => {
        const actor = { id: 'alice' };
        const packet = (msg_id) => ({ msg_id, to: { node_id: 'there' } });

        it('are for the actor that used the ID first', () => {
            const pending = new PendingReplies({ keepSeconds: 60, maxCount: 10 });
            pending.add(packet('m'), actor);
            pending.add(packet('m'), { id: 'mallory' });
            assert.equal(pending.take('m', 'there').actorId, 'alice');
            assert.equal(pending.take('m', 'there'), null);
        });

        it('are forgotten after a while', () => {
            const pending = new PendingReplies({ keepSeconds: 60, maxCount: 10 });
            pending.add(packet('m'), actor, 0);
            assert.equal(pending.take('m', 'there', 60001), null);
            assert.equal(pending.size, 0);
        });

        it('never take more room than allowed, and lose the oldest first', () => {
            const pending = new PendingReplies({ keepSeconds: 60, maxCount: 3 });
            ['a', 'b', 'c', 'd'].forEach((id) => pending.add(packet(id), actor, 0));
            assert.equal(pending.size, 3);
            assert.equal(pending.take('a', 'there', 0), null);
            assert.equal(pending.take('d', 'there', 0).actorId, 'alice');
        });
    });
});
