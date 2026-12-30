// Pings across the network, on real nodes (see ControlMessages.md).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createVouchsafeIdentity } from 'vouchsafe';
import { FLAGS, NULL_ID, PAN_ENCODING_BINARY, encodePacket, uuidToBytes } from '@ionzero/pan-util';
import { TableMesh } from './helpers/tableMesh.js';
import { TestActor } from './helpers/testActor.js';
import { approve, dial, makePeerNode } from './helpers/testPeers.js';

describe('Pings', function() {
    this.timeout(20000);

    describe('between real nodes', () => {
        // A - B - C - D in a row. On A, one actor may ping other nodes.
        let nodes;
        let nodeIds;
        let admin;
        let stranger;

        before(async () => {
            nodes = [];
            for (let i = 0; i < 4; i++) {
                nodes.push(await makePeerNode());
            }
            const [a, b, c, d] = nodes;
            for (const [from, to] of [[a, b], [b, c], [c, d]]) {
                approve(to, from.urn);
                dial(from, to);
            }
            const identity = await createVouchsafeIdentity('admin');
            a.config.actor_server.allow_remote_ping = [identity.urn];

            for (const node of [d, c, b, a]) {
                await node.start();
            }
            nodeIds = nodes.map(({ output }) => output.match(/with node ID (\S+)/)[1]);

            admin = new TestActor();
            admin.identity = identity;
            await admin.login(a.actorUrl);
            stranger = await new TestActor().login(a.actorUrl);
            await waitUntilReachable(nodeIds[3]);
        });

        after(async () => {
            admin?.close();
            stranger?.close();
            await Promise.all(nodes.map((node) => node.cleanUp()));
        });

        /** Sends a ping and returns everything that the node says to it. */
        async function ping(actor, content) {
            actor.sendControl({ msg_type: 'ping_request', ...content });
            const { packet, content: reply } = await actor.waitForMessage('a reply to a ping', (message) => (
                ['ping_response', 'undeliverable', 'error'].includes(message.content.msg_type)
            ));
            // Whatever it is about, it comes from the actor's own node.
            assert.equal(packet.type, 'control');
            assert.deepEqual(packet.from, { node_id: nodeIds[0], conn_id: NULL_ID });
            return reply;
        }

        async function waitUntilReachable(nodeId) {
            let reply = {};
            while (reply.msg_type !== 'ping_response') {
                await new Promise((resolve) => setTimeout(resolve, 50));
                reply = await ping(admin, { node_id: nodeId });
            }
        }

        it('are answered by a node that is far away', async () => {
            const reply = await ping(admin, { node_id: nodeIds[3], data: 'héllo' });
            assert.equal(reply.msg_type, 'ping_response');
            assert.equal(reply.node_id, nodeIds[3]);
            assert.equal(reply.data, 'héllo');
            assert.ok(Math.abs(reply.time - Date.now() / 1000) < 3);
        });

        it('accept a node ID in capital letters', async () => {
            const reply = await ping(admin, { node_id: nodeIds[3].toUpperCase() });
            assert.equal(reply.msg_type, 'ping_response');
        });

        it('show the way to a node, one TTL at a time', async () => {
            const way = [];
            for (let ttl = 0; ttl <= 3; ttl++) {
                const reply = await ping(admin, { node_id: nodeIds[3], ttl });
                const isThere = reply.msg_type === 'ping_response';
                assert.equal(reply.reason, isThere ? undefined : 'ttl_expired');
                way.push(isThere ? reply.node_id : reply.reported_by);
            }
            assert.deepEqual(way, nodeIds);
        });

        it('say when there is no way to a node', async () => {
            const reply = await ping(admin, { node_id: randomUUID() });
            assert.equal(reply.msg_type, 'undeliverable');
            assert.equal(reply.reason, 'no_route');
            assert.equal(reply.reported_by, nodeIds[0]);
        });

        it('are refused for an actor that may not ping other nodes', async () => {
            const reply = await ping(stranger, { node_id: nodeIds[3] });
            assert.equal(reply.error_type, 'not_allowed');
        });

        it('are answered for any actor by its own node', async () => {
            const reply = await ping(stranger, { node_id: nodeIds[0] });
            assert.equal(reply.msg_type, 'ping_response');
            assert.ok(Math.abs(reply.time - Date.now() / 1000) < 3);
        });

        it('are refused with a TTL that makes no sense', async () => {
            for (const ttl of [-1, 1.5, 256, '3', null]) {
                const reply = await ping(admin, { node_id: nodeIds[3], ttl });
                assert.equal(reply.error_type, 'invalid_message', `ttl ${ttl}`);
            }
        });

        it('cannot be replaced by a direct message that stops on the way', async () => {
            const send = (actor) => actor.send({
                type: 'direct',
                ttl: 1,
                flags: FLAGS.NOTIFY_ON_FAIL,
                to: { node_id: nodeIds[3], conn_id: randomUUID() },
                payload: 'x'
            });
            send(stranger);
            const { packet, content } = await stranger.waitForControl('undeliverable');
            assert.equal(content.reason, 'ttl_expired');
            assert.equal('reported_by' in content, false);
            assert.equal(JSON.stringify([packet.from, content]).includes(nodeIds[1]), false);

            send(admin);
            assert.equal((await admin.waitForControl('undeliverable')).content.reported_by, nodeIds[1]);
        });
    });

    describe('from a peer that breaks the rules', () => {
        let mesh;
        let node;
        let link;

        beforeEach(async () => {
            mesh = new TableMesh();
            node = await mesh.addTableNode();
            const peer = await mesh.addTableNode();
            link = mesh.connect(peer, node);
            await mesh.deliverAll();
            mesh.packetCount = 0;
        });

        function send({ type, payload, from = randomUUID() }) {
            link.send(encodePacket({
                version: PAN_ENCODING_BINARY,
                type,
                ttl: 8,
                from: { node_id: from, conn_id: NULL_ID },
                to: { node_id: node.nodeId, conn_id: NULL_ID },
                payload
            }));
            return mesh.deliverAll();
        }

        it('get no answer when they are too large', async () => {
            await send({ type: 'ping_request', payload: Buffer.alloc(257) });
            assert.equal(mesh.packetCount, 1);
        });

        it('do not reach an actor that did not ask', async () => {
            const actor = mesh.addActor(node);
            await send({ type: 'ping_response', payload: Buffer.from(uuidToBytes(randomUUID())) });
            await send({ type: 'ping_response', payload: Buffer.alloc(3) });
            await send({ type: 'ping_response', payload: Buffer.alloc(23) });
            assert.deepEqual(actor.notices, []);
        });

        it('cannot answer for another node', async () => {
            const actor = mesh.addActor(node);
            const messageId = randomUUID();
            const target = randomUUID();
            node.routing.connectionForNode = () => link.otherEnd;
            node.forwarder.pingNode(actor, { messageId, nodeId: target });

            const payload = Buffer.concat([uuidToBytes(messageId), Buffer.alloc(8)]);
            await send({ type: 'ping_response', payload });
            assert.equal(actor.notices.some(({ msg_type: type }) => type === 'ping_response'), false);
        });
    });
});
