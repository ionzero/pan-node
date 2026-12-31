// Messages that wait for a route when a connection to a peer is lost. The nodes
// are real here except for their connections, and time is a TestClock.

import assert from 'node:assert/strict';
import { DEFAULTS } from '../defaults.js';
import { randomUUID } from 'node:crypto';
import { FLAGS } from '@ionzero/pan-util';
import { QueueBudget } from '../utils/QueueBudget.js';
import { RouteQueue } from '../routing/RouteQueue.js';
import { TestClock } from './helpers/testClock.js';
import { TableMesh } from './helpers/tableMesh.js';

const SECOND = 1000;

describe('When a peer is lost', () => {
    let mesh;
    let nodes;
    let links;

    // Each number stands for a node. Later changes to links go by position.
    const build = async (nodeCount, pairs) => {
        mesh = new TableMesh();
        ({ nodes, links } = await mesh.build(nodeCount, pairs));
    };

    const sendDirect = (from, to, extra = {}) => mesh.send(nodes[from].actor, {
        type: 'direct',
        ttl: 32,
        flags: FLAGS.NOTIFY_ON_FAIL,
        to: { node_id: nodes[to].nodeId, conn_id: nodes[to].actor.id },
        ...extra
    });
    const sendNumber = (from, to, number) => sendDirect(from, to, { payload: new Uint8Array([number]) });

    const receivedBy = (number) => nodes[number].actor.received.map(({ payload }) => payload[0]);
    const reasonsFor = (number) => nodes[number].actor.notices.map(({ reason }) => reason);
    const setLimit = (name, value) => {
        nodes.forEach(({ forwarder }) => { forwarder.routeQueue.limits[name] = value; });
    };
    const reconnect = async (a, b) => {
        const link = mesh.connect(nodes[a], nodes[b]);
        await mesh.deliverAll();
        return link;
    };

    describe('in a line', () => {
        beforeEach(() => build(3, [[0, 1], [1, 2]]));

        it('messages wait, and arrive in order when it is back', async () => {
            mesh.disconnect(links[0]);
            await sendNumber(0, 2, 1);
            await sendNumber(0, 2, 2);
            await mesh.pass(5 * SECOND);
            assert.deepEqual(receivedBy(2), []);

            await reconnect(0, 1);
            await sendNumber(0, 2, 3);
            assert.deepEqual(receivedBy(2), [1, 2, 3]);
            assert.deepEqual(reasonsFor(0), []);
        });

        it('messages wait at a node on the way too', async () => {
            mesh.disconnect(links[1]);
            // The second one stops at the first node, which has heard about it.
            await sendNumber(0, 2, 1);
            await sendNumber(0, 2, 2);
            assert.equal(nodes[1].forwarder.routeQueue.length, 1);
            assert.equal(nodes[0].forwarder.routeQueue.length, 1);

            await mesh.pass(5 * SECOND);
            await reconnect(1, 2);
            assert.deepEqual(receivedBy(2), [1, 2]);
        });

        it('the sender hears about it when the time is over', async () => {
            mesh.disconnect(links[0]);
            await sendDirect(0, 2);
            await mesh.pass(9 * SECOND);
            assert.deepEqual(reasonsFor(0), []);
            await mesh.pass(1.1 * SECOND);
            assert.deepEqual(reasonsFor(0), ['no_route']);
        });

        it('the time counts from the loss, not from the message', async () => {
            mesh.disconnect(links[0]);
            await mesh.pass(8 * SECOND);
            await sendDirect(0, 2);
            await mesh.pass(2.1 * SECOND);
            assert.deepEqual(reasonsFor(0), ['no_route']);

            // From now on, nothing waits any more.
            await sendDirect(0, 2);
            assert.deepEqual(reasonsFor(0), ['no_route', 'no_route']);
        });

        it('nothing waits for a node that never had a route', async () => {
            mesh.disconnect(links[0]);
            await sendDirect(0, 2, { to: { node_id: randomUUID(), conn_id: randomUUID() } });
            assert.deepEqual(reasonsFor(0), ['no_route']);
        });

        it('nothing waits with a window of 0', async () => {
            setLimit('restart_window', 0);
            mesh.disconnect(links[0]);
            await sendDirect(0, 2);
            assert.deepEqual(reasonsFor(0), ['no_route']);
        });

        it('nothing waits with a size limit of 0', async () => {
            setLimit('max_waiting_bytes', 0);
            mesh.disconnect(links[0]);
            await sendDirect(0, 2);
            assert.deepEqual(reasonsFor(0), ['queue_full']);
        });

        it('the oldest messages go when there are too many', async () => {
            // Enough for two, sealed and with their overhead
            setLimit('max_waiting_bytes', 3500);
            mesh.disconnect(links[0]);
            for (const number of [1, 2, 3]) {
                await sendNumber(0, 2, number);
            }
            assert.deepEqual(reasonsFor(0), ['queue_full']);
            await reconnect(0, 1);
            assert.deepEqual(receivedBy(2), [2, 3]);
        });

        it('a ping does not wait', async () => {
            mesh.disconnect(links[0]);
            nodes[0].forwarder.pingNode(nodes[0].actor, { msg_id: randomUUID(), nodeId: nodes[2].nodeId, ttl: 8 });
            assert.deepEqual(reasonsFor(0), ['no_route']);
        });
    });

    describe('in a circle', () => {
        beforeEach(() => build(4, [[0, 1], [1, 2], [2, 3], [3, 0]]));

        it('messages take the other way without waiting', async () => {
            mesh.disconnect(links[0]);
            await sendNumber(0, 1, 1);
            assert.deepEqual(receivedBy(1), [1]);
        });

        it('waiting ones take whichever way comes first', async () => {
            mesh.disconnect(links[0]);
            mesh.disconnect(links[3]);
            await sendNumber(0, 2, 1);
            await reconnect(3, 0);
            assert.deepEqual(receivedBy(2), [1]);
        });

        it('one that could only go back waits until it can go on', async () => {
            // Node 0 sends to node 2 over one neighbor. That one loses its own
            // connection, and knows only the way back over node 0.
            const best = nodes[0].routing.connectionForNode(nodes[2].nodeId);
            const neighbor = nodes.findIndex(({ nodeId }) => nodeId === best.remoteNodeId);
            mesh.disconnect(neighbor === 1 ? links[1] : links[2]);

            await sendNumber(0, 2, 1);
            assert.equal(nodes[neighbor].forwarder.routeQueue.length, 1);
            // The next one goes the other way, because node 0 has heard of it.
            await sendNumber(0, 2, 2);
            assert.deepEqual(receivedBy(2), [2]);

            await reconnect(neighbor, 2);
            assert.deepEqual(receivedBy(2), [2, 1]);
        });
    });

    it('messages that were waiting for a slow peer take another way', async () => {
        await build(4, [[0, 1], [1, 2], [2, 3], [3, 0]]);
        const link = nodes[0].routing.connectionForNode(nodes[1].nodeId);
        const waiting = [];
        link.send = (bytes, onDropped) => waiting.push(onDropped);

        await sendNumber(0, 1, 1);
        await sendNumber(0, 1, 2);
        assert.deepEqual(receivedBy(1), []);

        mesh.disconnect(link);
        waiting.forEach((onDropped) => onDropped('link_lost'));
        await mesh.deliverAll();
        assert.deepEqual(receivedBy(1), [1, 2]);
    });

    it('a second loss of one node does not delay the news about others', async () => {
        const clock = new TestClock();
        const queue = new RouteQueue({
            limits: { restart_window: 10, max_waiting_bytes: 100000 },
            budget: new QueueBudget(DEFAULTS.queues),
            timers: clock,
            now: () => clock.now
        });
        const dropped = [];
        const add = (nodeId) => queue.add({
            nodeId,
            size: 1,
            hasRoute: () => false,
            onDropped: () => dropped.push(`${nodeId} after ${clock.now / SECOND}`)
        });

        queue.nodesLost(['a']);
        await clock.advance(SECOND);
        queue.nodesLost(['b']);
        await clock.advance(4 * SECOND);
        queue.nodesLost(['a']);
        add('a');
        add('b');
        await clock.advance(20 * SECOND);
        assert.deepEqual(dropped, ['b after 11', 'a after 15']);
    });

    it('the sender hears that a slow peer was too slow', async () => {
        await build(2, [[0, 1]]);
        const link = nodes[0].routing.connectionForNode(nodes[1].nodeId);
        link.send = (bytes, onDropped) => onDropped('queue_full');
        await sendDirect(0, 1);
        assert.deepEqual(reasonsFor(0), ['queue_full']);
    });
});
