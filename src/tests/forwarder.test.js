// The rules of the core, on several nodes in one process. The last part uses
// plugins that give wrong answers, because the core must hold even then.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CONTROL_GROUP_ID, FLAGS, PAN_ENCODING_BINARY, encodePacket, uuidToBytes } from '@ionzero/pan-util';
import { GroupRoutingPlugin, NodeRoutingPlugin } from '../routing/RoutingPlugin.js';
import { FloodGroups } from './helpers/floodGroups.js';
import { log } from '../utils/log.js';
import { TestMesh } from './helpers/testMesh.js';

describe('Forwarding between nodes', () => {
    const group = randomUUID();
    const chat = randomUUID();
    const toGroup = { type: 'broadcast', to: { group_id: group, message_type: chat } };
    let mesh;

    beforeEach(() => {
        mesh = new TestMesh();
    });

    /** Nodes in a row, each with one actor that is in the group. */
    async function makeRow(length, options) {
        const nodes = [];
        const actors = [];
        for (let i = 0; i < length; i++) {
            const node = await mesh.addNode(options);
            if (i > 0) {
                mesh.connect(nodes[i - 1], node);
            }
            nodes.push(node);
            actors.push(mesh.addActor(node, group, [chat]));
        }
        return { nodes, actors };
    }

    const countReceived = (actors) => actors.map((actor) => actor.received.length);
    const directTo = (actor) => ({ type: 'direct', to: { node_id: actor.node.nodeId, conn_id: actor.id } });

    describe('group messages', () => {
        it('reach everyone else, across several nodes', async () => {
            const { actors } = await makeRow(5);
            await mesh.send(actors[0], toGroup);
            assert.deepEqual(countReceived(actors), [0, 1, 1, 1, 1]);
        });

        it('arrive once where nodes are connected in circles', async () => {
            const nodes = [];
            const actors = [];
            for (let i = 0; i < 5; i++) {
                const node = await mesh.addNode();
                nodes.forEach((other) => mesh.connect(node, other));
                nodes.push(node);
                actors.push(mesh.addActor(node, group, [chat]));
            }
            await mesh.send(actors[0], toGroup);
            assert.deepEqual(countReceived(actors), [0, 1, 1, 1, 1]);
        });

        it('keep their contents, their sender and their ID', async () => {
            const { actors } = await makeRow(3);
            const msg_id = randomUUID();
            await mesh.send(actors[0], { ...toGroup, msg_id });
            const [packet] = actors[2].received;
            assert.deepEqual([...packet.payload], [1, 2, 3]);
            assert.deepEqual(packet.from, { node_id: actors[0].node.nodeId, conn_id: actors[0].id });
            assert.equal(packet.msg_id, msg_id);
        });

        it('cross as many connections as their TTL says', async () => {
            const { actors } = await makeRow(5);
            await mesh.send(actors[0], { ...toGroup, ttl: 2 });
            assert.deepEqual(countReceived(actors), [0, 1, 1, 0, 0]);
        });

        it('stay on this node with a TTL of 0, or with DO_NOT_ROUTE', async () => {
            const { nodes, actors } = await makeRow(2);
            const neighbor = mesh.addActor(nodes[0], group, [chat]);
            await mesh.send(actors[0], { ...toGroup, ttl: 0 });
            await mesh.send(actors[0], { ...toGroup, flags: FLAGS.DO_NOT_ROUTE });
            assert.equal(neighbor.received.length, 2);
            assert.equal(actors[1].received.length, 0);
        });

        it('are held to the highest TTL that the node allows', async () => {
            const { actors } = await makeRow(5, { maxTtl: 1 });
            await mesh.send(actors[0], { ...toGroup, ttl: 255 });
            // Each node lowers it again, but never raises it.
            assert.deepEqual(countReceived(actors), [0, 1, 0, 0, 0]);
        });

        it('are refused from an actor that is not in the group, and go nowhere', async () => {
            const { nodes, actors } = await makeRow(2);
            const stranger = mesh.addActor(nodes[0]);
            await mesh.send(stranger, toGroup);
            assert.deepEqual(stranger.errors, ['not_in_group']);
            assert.deepEqual(countReceived(actors), [0, 0]);
        });

        it('are delivered once when an actor sends the same one twice', async () => {
            const { actors } = await makeRow(2);
            const packet = { ...toGroup, msg_id: randomUUID() };
            await mesh.send(actors[0], packet);
            await mesh.send(actors[0], packet);
            assert.equal(actors[1].received.length, 1);
        });
    });

    describe('privileged messages', () => {
        const { PRIVILEGED } = FLAGS;
        const toControlGroup = {
            type: 'broadcast',
            flags: PRIVILEGED,
            to: { group_id: CONTROL_GROUP_ID, message_type: chat }
        };

        // Three nodes in a row, each with an actor and a SuperActor.
        async function makeMixedRow() {
            const { nodes, actors } = await makeRow(3);
            const superActors = nodes.map((node) => {
                const superActor = mesh.addActor(node, CONTROL_GROUP_ID, [chat]);
                superActor.isSuperActor = true;
                return superActor;
            });
            return { nodes, actors, superActors };
        }

        it('go to the SuperActors in the control group, and to nobody else', async () => {
            const { actors, superActors } = await makeMixedRow();
            await mesh.send(superActors[0], toControlGroup);
            assert.deepEqual(countReceived(superActors), [0, 1, 1]);
            assert.deepEqual(countReceived(actors), [0, 0, 0]);
        });

        it('go to direct peers with a TTL of 1, and stay here with 0', async () => {
            const { nodes, superActors } = await makeMixedRow();
            const neighbor = mesh.addActor(nodes[0], CONTROL_GROUP_ID, [chat]);
            neighbor.isSuperActor = true;

            await mesh.send(superActors[0], { ...toControlGroup, ttl: 0 });
            assert.deepEqual(countReceived([neighbor, ...superActors]), [1, 0, 0, 0]);
            await mesh.send(superActors[0], { ...toControlGroup, ttl: 1 });
            assert.deepEqual(countReceived([neighbor, ...superActors]), [2, 0, 1, 0]);
        });

        it('cross nodes that have no SuperActor', async () => {
            const { nodes } = await makeRow(3);
            const [first, last] = [nodes[0], nodes[2]].map((node) => mesh.addActor(node, CONTROL_GROUP_ID, [chat]));
            first.isSuperActor = true;
            last.isSuperActor = true;
            await mesh.send(first, toControlGroup);
            assert.equal(last.received.length, 1);
        });

        it('never reach an actor that got into the control group somehow', async () => {
            const { nodes, superActors } = await makeMixedRow();
            const intruder = mesh.addActor(nodes[1], CONTROL_GROUP_ID, [chat]);
            await mesh.send(superActors[0], toControlGroup);
            assert.equal(intruder.received.length, 0);
        });

        it('are dropped if the flag does not fit the group', async () => {
            const { nodes, actors, superActors } = await makeMixedRow();
            const link = mesh.connect(await mesh.addNode(), nodes[0]);
            const sendAsPeer = (packet) => link.send(encodePacket({
                version: PAN_ENCODING_BINARY,
                ttl: 8,
                from: { node_id: randomUUID(), conn_id: randomUUID() },
                payload: new Uint8Array(1),
                ...packet
            }));
            sendAsPeer({ ...toControlGroup, flags: 0 });
            sendAsPeer({ ...toGroup, flags: PRIVILEGED });
            await mesh.deliverAll();
            assert.deepEqual(countReceived([...actors, ...superActors]), [0, 0, 0, 0, 0, 0]);
            // Only the two from that peer. Node 0 did not pass them on.
            assert.equal(mesh.packetCount, 2);
        });

        describe('from other nodes', () => {
            // Three nodes in a circle, so that everything arrives twice. The one
            // that receives has this setting.
            async function sendInCircle(acceptFromOutside, send) {
                const nodes = [await mesh.addNode(), await mesh.addNode(), await mesh.addNode({ acceptFromOutside })];
                const [sender, , receiver] = nodes.map((node) => {
                    const superActor = mesh.addActor(node, CONTROL_GROUP_ID, [chat]);
                    superActor.isSuperActor = true;
                    return superActor;
                });
                await send({ nodes, sender, receiver });
                return receiver.received.length;
            }

            const sendOnce = (order) => async ({ nodes, sender }) => {
                order.forEach(([from, to]) => mesh.connect(nodes[from], nodes[to]));
                await mesh.send(sender, toControlGroup);
            };
            const DIRECT_WAY_FIRST = [[0, 2], [0, 1], [1, 2]];
            const OTHER_WAY_FIRST = [[0, 1], [1, 2], [0, 2]];

            it('are heard once with the settings peers and network, whichever way is faster', async () => {
                for (const setting of ['peers', 'network']) {
                    for (const order of [DIRECT_WAY_FIRST, OTHER_WAY_FIRST]) {
                        assert.equal(await sendInCircle(setting, sendOnce(order)), 1, setting);
                    }
                }
            });

            it('are not heard with the setting none', async () => {
                assert.equal(await sendInCircle('none', sendOnce(DIRECT_WAY_FIRST)), 0);
            });

            it('are not heard from further away with the setting peers', async () => {
                assert.equal(await sendInCircle('peers', sendOnce([[0, 1], [1, 2]])), 0);
            });

            it('are heard with peers although a copy came another way first', async () => {
                const count = await sendInCircle('peers', async ({ nodes, sender, receiver }) => {
                    const direct = mesh.connect(nodes[0], nodes[2]);
                    const other = mesh.connect(nodes[1], nodes[2]);
                    const bytes = encodePacket({
                        ...toControlGroup,
                        version: PAN_ENCODING_BINARY,
                        msg_id: randomUUID(),
                        ttl: 5,
                        from: { node_id: nodes[0].nodeId, conn_id: sender.id },
                        payload: new Uint8Array(1)
                    });
                    other.send(bytes);
                    await mesh.deliverAll();
                    assert.equal(receiver.received.length, 0);
                    direct.send(bytes);
                    direct.send(bytes);
                    await mesh.deliverAll();
                });
                assert.equal(count, 1);
            });

            it('are passed on even by a node that does not listen itself', async () => {
                const [a, b, c] = [
                    await mesh.addNode(), await mesh.addNode({ acceptFromOutside: 'none' }), await mesh.addNode()
                ];
                mesh.connect(a, b);
                mesh.connect(b, c);
                const [sender, middle, receiver] = [a, b, c].map((node) => mesh.addActor(node, CONTROL_GROUP_ID, [chat]));
                [sender, middle, receiver].forEach((superActor) => { superActor.isSuperActor = true; });
                await mesh.send(sender, toControlGroup);
                assert.deepEqual(countReceived([middle, receiver]), [0, 1]);
            });
        });

        it('go directly only from SuperActor to SuperActor', async () => {
            const { nodes, actors, superActors } = await makeMixedRow();
            const NOTIFY = FLAGS.NOTIFY_ON_FAIL;
            // Here, and on another node.
            for (const node of [nodes[0], nodes[1]]) {
                const [actor] = actors.filter((candidate) => candidate.node === node);
                const extra = mesh.addActor(node);
                extra.isSuperActor = true;

                await mesh.send(superActors[0], { ...directTo(extra), flags: PRIVILEGED | NOTIFY });
                assert.equal(extra.received.length, 1);
                await mesh.send(superActors[0], { ...directTo(actor), flags: PRIVILEGED | NOTIFY });
                await mesh.send(actors[0], { ...directTo(extra), flags: NOTIFY });
                assert.equal(actor.received.length, 0);
                assert.equal(extra.received.length, 1);
            }
            // As if nobody had that address.
            const reasons = [...superActors[0].notices, ...actors[0].notices].map(({ reason }) => reason);
            assert.deepEqual(reasons, ['no_actor', 'no_actor', 'no_actor', 'no_actor']);
        });
    });

    describe('direct messages', () => {
        it('reach an actor on a connected node, and nobody else', async () => {
            const { actors } = await makeRow(3);
            await mesh.send(actors[0], directTo(actors[1]));
            assert.deepEqual(countReceived(actors), [0, 1, 0]);
        });

        it('are lost silently without a route, or when the actor is gone', async () => {
            const { nodes, actors } = await makeRow(3);
            await mesh.send(actors[0], directTo(actors[2]));
            await mesh.send(actors[0], directTo({ node: nodes[1], id: randomUUID() }));
            assert.deepEqual(countReceived(actors), [0, 0, 0]);
            assert.deepEqual(actors[0].errors, []);
        });

        it('arrive in order, even if some take longer to seal and open', async () => {
            const waitRandomly = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 5));
            const { nodes, actors } = await makeRow(2);
            for (const { forwarder } of nodes) {
                const { seal, open } = forwarder.sealer;
                forwarder.sealer = {
                    seal: async (packet) => { await waitRandomly(); return seal(packet); },
                    open: async (packet) => { await waitRandomly(); return open(packet); }
                };
            }
            const numbers = Array.from({ length: 20 }, (_, i) => i);
            await Promise.all(numbers.map((i) => mesh.send(actors[0], { ...directTo(actors[1]), payload: Uint8Array.of(i) })));
            while (actors[1].received.length < numbers.length) {
                await waitRandomly();
                await mesh.deliverAll();
            }
            assert.deepEqual(actors[1].received.map(({ payload }) => payload[0]), numbers);
        });

        it('are lost when they cannot be sealed, and never sent unsealed', async () => {
            const { nodes, actors } = await makeRow(2);
            for (const seal of [async () => null, async () => { throw new Error('bad key'); }]) {
                nodes[0].forwarder.sealer.seal = seal;
                await mesh.send(actors[0], directTo(actors[1]));
            }
            assert.equal(mesh.packetCount, 0);
        });

        it('are delivered once when someone on the way repeats them', async () => {
            const { nodes, actors } = await makeRow(3);
            const { handleSealedPacket } = nodes[1].forwarder;
            nodes[1].forwarder.handleSealedPacket = function(...args) {
                handleSealedPacket.apply(this, args);
                handleSealedPacket.apply(this, args);
            };
            nodes[0].routing.nodePlugin.connectionForNode = () => [...nodes[0].routing.nodePlugin.links.values()][0];
            await mesh.send(actors[0], directTo(actors[2]));
            assert.equal(actors[2].received.length, 1);
        });

        it('do not leave the node with DO_NOT_ROUTE', async () => {
            const { actors } = await makeRow(2);
            await mesh.send(actors[0], { ...directTo(actors[1]), flags: FLAGS.DO_NOT_ROUTE });
            assert.equal(actors[1].received.length, 0);
        });
    });

    it('drops a packet from a peer that claims to come from this node', async () => {
        const { nodes, actors } = await makeRow(2);
        const link = { remoteNodeId: nodes[1].nodeId, isOpen: () => true, send() {} };
        const from = { node_id: nodes[0].nodeId, conn_id: randomUUID() };
        const rest = { ttl: 5, flags: 0, msg_id: randomUUID(), from, payload: new Uint8Array(0) };
        const sealed = await nodes[1].forwarder.sealer.seal({ ...directTo(actors[0]), ...rest });

        for (const packet of [{ ...toGroup, ...rest }, sealed]) {
            await mesh.handle(nodes[0], packet, { link });
        }
        await mesh.deliverAll();
        assert.equal(actors[0].received.length, 0);
    });

    describe('with a plugin that is wrong', () => {
        it('never sends a packet back where it came from', async () => {
            // This one ignores `except`, so it sends everything to its only peer.
            const asked = [];
            class Backwards extends NodeRoutingPlugin {
                onPeerConnect(link) { this.link = link; }
                connectionForNode() { return this.link; }
                onNoRoute(link, nodeId) { asked.push(nodeId); }
            }
            const { actors } = await makeRow(2, { NodePlugin: Backwards });
            const nowhere = randomUUID();
            await mesh.send(actors[0], { type: 'direct', to: { node_id: nowhere, conn_id: randomUUID() } });
            assert.equal(mesh.packetCount, 1);
            // The plugin hears that its neighbor sent us something we cannot route.
            assert.deepEqual(asked, [nowhere]);
        });

        it('stops a direct packet that goes round in a circle', async () => {
            // A - B, and B - C - D in a circle. Taking the newest link first keeps
            // the packet in the circle, and away from A.
            class NextInCircle extends NodeRoutingPlugin {
                links = [];
                onPeerConnect(link) { this.links.unshift(link); }
                connectionForNode(nodeId, except) { return this.links.find((link) => link !== except); }
            }
            const { nodes, actors } = await makeRow(4, { NodePlugin: NextInCircle });
            mesh.connect(nodes[3], nodes[1]);
            await mesh.send(actors[0], { type: 'direct', ttl: 20, to: { node_id: randomUUID(), conn_id: randomUUID() } });
            assert.equal(mesh.packetCount, 20);
        });

        it('stops a group packet even if every node forgets what it has seen', async () => {
            const nodes = [];
            for (let i = 0; i < 3; i++) {
                const node = await mesh.addNode({ maxSeen: 1 });
                nodes.forEach((other) => mesh.connect(node, other));
                nodes.push(node);
            }
            const [first] = nodes;
            const sender = mesh.addActor(first, group, []);
            // Forgets everything at once.
            nodes.forEach((node) => { node.forwarder.seenMessages.add = () => true; });
            await mesh.send(sender, { ...toGroup, ttl: 6 });
            assert.ok(mesh.packetCount < 100, `${mesh.packetCount} packets`);
        });

        it('keeps working when the plugin throws', async () => {
            // The node logs each failure, which would look like a failing test.
            const logError = log.error;
            let loggedErrors = 0;
            log.error = () => { loggedErrors++; };

            class Broken extends GroupRoutingPlugin {
                onPeerConnect() { throw new Error('broken'); }
                connectionsForGroup() { throw new Error('broken'); }
                onLocalInterest() { throw new Error('broken'); }
            }
            const { nodes, actors } = await makeRow(2, { GroupPlugin: Broken });
            const neighbor = mesh.addActor(nodes[0], group, [chat]);
            await mesh.send(actors[0], toGroup);
            log.error = logError;
            assert.equal(neighbor.received.length, 1);
            assert.ok(loggedErrors > 0);
        });

        it('does not use a link that is closed', async () => {
            const { nodes, actors } = await makeRow(1);
            const other = await mesh.addNode();
            mesh.connect(nodes[0], other).isConnected = false;
            await mesh.send(actors[0], toGroup);
            assert.equal(mesh.packetCount, 0);
        });
    });

    describe('messages between plugins', () => {
        class Talking extends FloodGroups {
            static heard = [];
            get protocolId() { return '11111111-1111-4111-8111-111111111111'; }
            onPeerConnect(link) {
                super.onPeerConnect(link);
                this.host.sendRoutingMessage(link, new Uint8Array([7, 8]));
            }
            onRoutingMessage(link, bytes) {
                Talking.heard.push([link.remoteNodeId, ...bytes]);
            }
        }

        beforeEach(() => {
            Talking.heard = [];
        });

        it('arrive at the same plugin, with the peer that sent them', async () => {
            const { nodes } = await makeRow(2, { GroupPlugin: Talking });
            await mesh.deliverAll();
            assert.deepEqual(Talking.heard.sort(), [[nodes[0].nodeId, 7, 8], [nodes[1].nodeId, 7, 8]].sort());
        });

        it('are ignored when the other node has no such plugin', async () => {
            const talking = await mesh.addNode({ GroupPlugin: Talking });
            const plain = await mesh.addNode();
            mesh.connect(talking, plain);
            await mesh.deliverAll();
            assert.deepEqual(Talking.heard, []);
        });

        it('are refused without a protocol ID', async () => {
            const node = await mesh.addNode();
            await assert.rejects(node.routing.handleRoutingMessage({}, new Uint8Array(15)), /no protocol ID/);
        });

        it('are handled one after the other, even if the first takes longer', async () => {
            const order = [];
            class Slow extends Talking {
                async onRoutingMessage(link, [number]) {
                    await new Promise((resolve) => setTimeout(resolve, number === 1 ? 20 : 0));
                    order.push(number);
                }
            }
            const node = await mesh.addNode({ GroupPlugin: Slow });
            const { protocolId } = node.routing.groupPlugin;
            const link = { protocols: { node: null, group: protocolId } };
            const message = (number) => Buffer.concat([uuidToBytes(protocolId), Buffer.from([number])]);
            await Promise.all([1, 2].map((number) => node.routing.handleRoutingMessage(link, message(number))));
            assert.deepEqual(order, [1, 2]);
        });
    });
});
