// Finding the way to other nodes (see NodeRouting.md).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { HOUR, MINUTE, TableMesh } from './helpers/tableMesh.js';
import {
    KIND_ROUTES,
    PROTOCOL_ID,
    decodeRoutes,
    encodeRoutes
} from '../routing/plugins/neighborTables/messages.js';

describe('Neighbor tables', () => {
    let mesh;

    beforeEach(() => {
        mesh = new TableMesh();
    });

    const ROW_OF_5 = [[0, 1], [1, 2], [2, 3], [3, 4]];
    // Two ways from 0 to 3: the short one over 1, and the long one over 2 and 4.
    const TWO_WAYS = [[0, 1], [1, 3], [0, 2], [2, 4], [4, 3]];

    it('find the way across several nodes, at once', async () => {
        const { nodes } = await mesh.build(5, ROW_OF_5);
        assert.equal(await mesh.canReach(nodes[0], nodes[4]), true);
        assert.equal(await mesh.canReach(nodes[4], nodes[0]), true);
    });

    it('include a node that connects later', async () => {
        const { nodes } = await mesh.build(3, [[0, 1], [1, 2]]);
        const late = await mesh.addTableNode();
        mesh.connect(late, nodes[2]);
        await mesh.deliverAll();
        assert.equal(await mesh.canReach(nodes[0], late), true);
        assert.equal(await mesh.canReach(late, nodes[0]), true);
    });

    it('take the shortest way', async () => {
        const { nodes } = await mesh.build(5, TWO_WAYS);
        mesh.packetCount = 0;
        await mesh.canReach(nodes[0], nodes[3]);
        assert.equal(mesh.packetCount, 2);
    });

    it('send nothing more when nothing changes', async () => {
        await mesh.build(5, TWO_WAYS);
        await mesh.pass(HOUR);
        mesh.packetCount = 0;
        await mesh.pass(24 * HOUR);
        assert.equal(mesh.packetCount, 0);
    });

    describe('when a connection breaks', () => {
        it('use another way at once, next to the break', async () => {
            const { nodes, links } = await mesh.build(5, TWO_WAYS);
            await mesh.pass(5 * MINUTE);
            mesh.disconnect(links[0]);
            await mesh.deliverAll();
            assert.equal(await mesh.canReach(nodes[0], nodes[3]), true);
        });

        it('know the way that leads back over a neighbor, for when they need it', async () => {
            // Node 0 uses the way over 1, but told 1 about the one over 2 and 4.
            // So 1 can use it as soon as its own connection to 3 breaks.
            const { nodes, links } = await mesh.build(5, TWO_WAYS);
            await mesh.pass(5 * MINUTE);
            mesh.disconnect(links[1]);
            assert.equal(await mesh.canReach(nodes[1], nodes[3]), true);
        });

        it('correct a neighbor with the first packet that cannot go on', async () => {
            const { nodes, links } = await mesh.build(5, TWO_WAYS);
            await mesh.pass(5 * MINUTE);
            // Now node 0 still thinks that the way over 1 works.
            mesh.disconnect(links[1]);
            mesh.packetCount = 0;
            // Node 1 can still reach 3 over 0, but may not send it back there.
            assert.equal(await mesh.canReach(nodes[0], nodes[3]), false);
            assert.equal(await mesh.canReach(nodes[0], nodes[3]), true);
        });

        it('announce nothing for an hour when there is no other way', async () => {
            const { nodes, links } = await mesh.build(3, [[0, 1], [1, 2]]);
            await mesh.pass(5 * MINUTE);
            mesh.packetCount = 0;
            mesh.disconnect(links[1]);
            await mesh.pass(59 * MINUTE);
            assert.equal(mesh.packetCount, 0);
            assert.notEqual(nodes[0].routing.connectionForNode(nodes[2].nodeId), null);

            await mesh.pass(2 * MINUTE);
            assert.equal(nodes[0].routing.connectionForNode(nodes[2].nodeId), null);
        });

        it('wait that hour only once, however far away the others are', async () => {
            const { nodes, links } = await mesh.build(5, ROW_OF_5);
            mesh.disconnect(links[3]);
            await mesh.pass(HOUR + 3 * MINUTE);
            assert.equal(nodes[0].routing.connectionForNode(nodes[4].nodeId), null);
        });

        it('stay quiet about a peer that comes back in time', async () => {
            const { nodes, links } = await mesh.build(3, [[0, 1], [1, 2]]);
            await mesh.pass(5 * MINUTE);
            mesh.disconnect(links[1]);
            await mesh.pass(10 * MINUTE);
            mesh.connect(nodes[1], nodes[2]);
            await mesh.pass(MINUTE);
            assert.equal(await mesh.canReach(nodes[0], nodes[2]), true);
            await mesh.pass(2 * HOUR);
            assert.equal(await mesh.canReach(nodes[0], nodes[2]), true);
        });

        it('do not announce the loss early because of an older change', async () => {
            // Node 1 has two ways to 3. First the short one goes, which it wants
            // to announce soon. Before that, the other one goes too.
            const { nodes, links } = await mesh.build(5, [[0, 1], [1, 3], [1, 2], [2, 4], [4, 3]]);
            await mesh.pass(5 * MINUTE);
            mesh.disconnect(links[1]);
            mesh.disconnect(links[2]);
            await mesh.pass(30 * MINUTE);
            assert.notEqual(nodes[0].routing.connectionForNode(nodes[3].nodeId), null);
        });
    });

    it('join two networks, and repair themselves after a split', async () => {
        const { nodes, links } = await mesh.build(6, [[0, 1], [1, 2], [3, 4], [4, 5], [2, 3]]);
        assert.equal(await mesh.canReach(nodes[0], nodes[5]), true);
        mesh.disconnect(links[4]);
        await mesh.pass(3 * HOUR);
        assert.equal(await mesh.canReach(nodes[0], nodes[5]), false);
        assert.equal(await mesh.canReach(nodes[0], nodes[2]), true);

        mesh.connect(nodes[2], nodes[3]);
        await mesh.deliverAll();
        assert.equal(await mesh.canReach(nodes[0], nodes[5]), true);
    });

    describe('advertisements', () => {
        it('reach every node at once when there is a new one, and only once each', async () => {
            const { nodes } = await mesh.build(5, ROW_OF_5);
            await mesh.pass(5 * MINUTE);
            mesh.packetCount = 0;
            nodes[0].advertisements.announce(2);
            nodes[0].routing.ownAdvertisementChanged();
            await mesh.deliverAll();
            assert.equal(nodes[4].advertisements.get(nodes[0].nodeId).sequence, 2);
            assert.equal(mesh.packetCount, 4);
        });

        it('are needed before a route is accepted', async () => {
            const { nodes, links } = await mesh.build(2, [[0, 1]]);
            const unknown = randomUUID();
            const [message] = encodeRoutes([{ nodeId: unknown, marks: ['00'.repeat(8)] }]);
            await nodes[0].routing.nodePlugin.onRoutingMessage(links[0], message);
            assert.equal(nodes[0].routing.connectionForNode(unknown), null);
        });
    });

    it('ignore a route that leads back through this node', async () => {
        const { nodes, links } = await mesh.build(2, [[0, 1]]);
        const [node, other] = nodes;
        const third = randomUUID();
        await node.advertisements.add(`${third}/1`);
        // What this node tells others contains its own mark.
        const { table } = node.routing.nodePlugin;
        table.setRoute(links[0], third, ['11'.repeat(8)]);
        const toldToOthers = table.routeForPeer(third, null);
        assert.equal(toldToOthers.length, 2);
        table.setRoute(links[0], third, [...toldToOthers, '22'.repeat(8)]);
        assert.equal(table.findBest(third), null);
        assert.ok(table.findBest(other.nodeId));
    });

    it('do not see nodes beyond the horizon', async () => {
        const pairs = Array.from({ length: 34 }, (_, i) => [i, i + 1]);
        const { nodes } = await mesh.build(35, pairs);
        assert.notEqual(nodes[0].routing.connectionForNode(nodes[32].nodeId), null);
        assert.equal(nodes[0].routing.connectionForNode(nodes[33].nodeId), null);
    });

    it('do not reveal which node a mark stands for', async () => {
        const { nodes } = await mesh.build(4, [[0, 1], [1, 2], [2, 3]]);
        const { table } = nodes[3].routing.nodePlugin;
        const marks = nodes.slice(0, 3).flatMap(({ nodeId }) => table.routeForPeer(nodeId, null));
        // Node 2 is in all three routes, and node 3 added itself to each.
        assert.equal(new Set(marks).size, marks.length);
    });

    describe('messages', () => {
        const route = (markCount) => ({ nodeId: randomUUID(), marks: Array(markCount).fill('ab'.repeat(8)) });

        it('keep routes as they are', () => {
            const routes = [route(3), route(0), route(1)];
            const [message] = encodeRoutes(routes);
            assert.equal(message[0], KIND_ROUTES);
            assert.deepEqual(decodeRoutes(message.subarray(1)), routes);
        });

        it('split a large table without splitting a route', () => {
            const routes = Array.from({ length: 1000 }, () => route(5));
            const messages = encodeRoutes(routes);
            assert.ok(messages.length > 1);
            const largest = Math.max(...messages.map((message) => message.length));
            assert.ok(88 + 16 + largest <= 24 * 1024);
            assert.deepEqual(messages.flatMap((message) => decodeRoutes(message.subarray(1))), routes);
        });

        it('are refused when they end too early', () => {
            const [message] = encodeRoutes([route(2)]);
            for (let length = 2; length < message.length; length++) {
                assert.throws(() => decodeRoutes(message.subarray(1, length)), /incomplete/);
            }
        });

        it('use the ID from WireFormats.md', () => {
            assert.equal(PROTOCOL_ID, '9fc98705-97a5-58da-a8b2-f719de5d8f32');
        });
    });

    describe('and a node that is not believed', () => {
        it('gets no messages, and nobody hears of it, until that changes', async () => {
            const mesh = new TableMesh();
            const { nodes } = await mesh.build(4, [[0, 1], [1, 2]]);
            const [first, middle, , last] = nodes;

            // As if the list of known nodes did not have it.
            const { advertisements } = middle;
            const getAny = advertisements.get.bind(advertisements);
            let isBelieved = false;
            advertisements.get = (nodeId) => (nodeId === last.nodeId && !isBelieved ? null : getAny(nodeId));
            advertisements.has = (nodeId) => getAny(nodeId) !== null;

            mesh.connect(nodes[2], last);
            await mesh.pass(MINUTE);
            assert.equal(first.routing.connectionForNode(last.nodeId), null);
            assert.equal(await mesh.canReach(middle, last), false);
            assert.equal(await mesh.canReach(nodes[2], last), true);

            isBelieved = true;
            middle.routing.knownNodesChanged();
            await mesh.pass(MINUTE);
            assert.equal(await mesh.canReach(first, last), true);

            isBelieved = false;
            middle.routing.knownNodesChanged();
            await mesh.pass(MINUTE);
            assert.equal(first.routing.connectionForNode(last.nodeId), null);
        });
    });
});
