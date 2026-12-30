// Messages across several real nodes.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { decodeJsonPayload, uuidToBytes } from '@ionzero/pan-util';
import { TestActor } from './helpers/testActor.js';
import { approve, dial, makePeerNode } from './helpers/testPeers.js';

describe('A network of nodes', function() {
    this.timeout(20000);

    const group = randomUUID();
    const chat = randomUUID();
    let nodes;
    let actors;
    let relay;
    let breakConnection;
    let relayed;  // Everything that went through the relay

    // Connects A - B - C in a row, or in a circle. A node dials when it starts,
    // so C, which only waits for the others, has to be first. The relay is used
    // between A and C in a circle, and between B and C if `overRelay` is set.
    async function startNodes({ inCircle, overRelay = false }) {
        const a = await makePeerNode();
        const b = await makePeerNode();
        const c = await makePeerNode();
        nodes = [a, b, c];

        if (overRelay) {
            await connectOverRelay(b, c);
        } else {
            connect(b, c);
        }
        connect(a, b);
        if (inCircle) {
            await connectOverRelay(a, c);
        }

        for (const node of [c, b, a]) {
            await node.start();
            const dialedPeers = node.config.peer_server.peering.connect_to;
            for (const { urn } of dialedPeers) {
                await node.waitForOutput(new RegExp(`${urn} connected`));
            }
        }

        actors = [];
        for (const node of nodes) {
            const actor = await new TestActor().login(node.actorUrl);
            await actor.join(group, [chat]);
            actors.push(actor);
        }
        await letInterestSpread();
    }

    // Other nodes hear of a new member within milliseconds, but not at once.
    const letInterestSpread = () => new Promise((resolve) => setTimeout(resolve, 100));

    afterEach(async () => {
        actors.forEach((actor) => actor.close());
        await Promise.all(nodes.map((node) => node.cleanUp()));
        relay?.close();
        relay = null;
    });

    // Like connect(), but the test can break the connection.
    async function connectOverRelay(from, to) {
        const sockets = [];
        relayed = [];
        relay = net.createServer((near) => {
            const far = net.connect(to.config.peer_server.port, 'localhost');
            near.pipe(far);
            far.pipe(near);
            far.on('data', (data) => relayed.push(data));
            near.on('data', (data) => relayed.push(data));
            for (const socket of [near, far]) {
                socket.on('error', () => {});
                sockets.push(socket);
            }
        });
        await new Promise((resolve) => relay.listen(0, resolve));
        breakConnection = () => sockets.forEach((socket) => socket.destroy());

        approve(to, from.urn);
        from.config.peer_server.peering.connect_to.push({
            url: `ws://localhost:${relay.address().port}`,
            urn: to.urn
        });
    }

    function connect(from, to) {
        approve(to, from.urn);
        dial(from, to);
    }

    const isDirect = ({ packet }) => packet.type === 'direct';
    const countBroadcasts = (actor) => actor.received.filter(({ packet }) => packet.type === 'broadcast').length;

    it('passes group messages through a node in the middle', async () => {
        await startNodes({ inCircle: false });
        const [alice, , carol] = actors;
        alice.sendToGroup(group, chat, 'to the far end');
        const { packet } = await carol.waitForBroadcast();
        assert.equal(decodeJsonPayload(packet), 'to the far end');
        assert.equal(packet.from.conn_id, alice.connId);
    });

    it('does not send them to a node where nobody wants them', async () => {
        await startNodes({ inCircle: false, overRelay: true });
        const [alice, bob, carol] = actors;
        const smallGroup = randomUUID();
        await alice.join(smallGroup, [chat]);
        await bob.join(smallGroup, [chat]);
        await carol.join(smallGroup, []);  // Only sends
        await letInterestSpread();

        relayed.length = 0;
        bob.sendToGroup(smallGroup, chat, 'to A only');
        await alice.waitForBroadcast();
        alice.sendToGroup(smallGroup, chat, 'to B only');
        await bob.waitForBroadcast();
        await letInterestSpread();
        // Nothing went over the connection between B and C.
        assert.equal(relayed.length, 0);

        carol.sendToGroup(smallGroup, chat, 'from C');
        await bob.waitForBroadcast();
        assert.notEqual(relayed.length, 0);
    });

    it('delivers them once in a circle', async () => {
        await startNodes({ inCircle: true });
        const [alice, bob, carol] = actors;
        for (let i = 0; i < 20; i++) {
            alice.sendToGroup(group, chat, i);
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.deepEqual([alice, bob, carol].map(countBroadcasts), [0, 20, 20]);
    });

    it('carries direct messages across nodes, and their answers back', async () => {
        await startNodes({ inCircle: false });
        const [alice, , carol] = actors;
        alice.send({ type: 'direct', ttl: 8, to: { node_id: carol.nodeId, conn_id: carol.connId }, payload: 'hello' });
        const { packet } = await carol.waitForMessage('a direct message', isDirect);
        assert.equal(decodeJsonPayload(packet), 'hello');

        carol.send({ type: 'direct', ttl: 8, to: packet.from, payload: 'hello back' });
        const answer = await alice.waitForMessage('an answer', isDirect);
        assert.equal(decodeJsonPayload(answer.packet), 'hello back');
    });

    it('hides direct messages from the connections between nodes', async () => {
        await startNodes({ inCircle: true });
        const [alice, , carol] = actors;
        const secret = 'nobody else can read this';

        // From C to A, because A dialed. What the dialing side of a WebSocket
        // sends is masked, so the relay could not read it in any case.
        carol.send({ type: 'direct', ttl: 8, to: { node_id: alice.nodeId, conn_id: alice.connId }, payload: secret });
        await alice.waitForMessage('a direct message', isDirect);

        // To show that the relay would have seen it.
        carol.sendToGroup(group, chat, 'everyone can read this');
        await alice.waitForBroadcast();
        await new Promise((resolve) => setTimeout(resolve, 100));
        const seen = Buffer.concat(relayed);
        assert.equal(seen.includes('everyone can read this'), true);
        assert.equal(seen.includes(secret), false);
        assert.equal(seen.includes(Buffer.from(uuidToBytes(alice.connId))), false);
    });

    it('takes another way when a connection is gone', async () => {
        await startNodes({ inCircle: true });
        const [a, b, c] = nodes;
        const [alice, , carol] = actors;

        // A and C are connected, and both know the way over B too. Now the
        // direct connection breaks without either node stopping.
        await a.waitForOutput(new RegExp(`${c.urn} connected`));
        await b.waitForOutput(new RegExp(`${c.urn} connected`));
        breakConnection();
        await a.waitForOutput(new RegExp(`${c.urn} disconnected`));

        alice.send({ type: 'direct', ttl: 8, to: { node_id: carol.nodeId, conn_id: carol.connId }, payload: 'over B' });
        const { packet } = await carol.waitForMessage('a direct message', isDirect);
        assert.equal(packet.ttl, 7);
    });

    it('still works after a node replaces its key', async () => {
        await startNodes({ inCircle: false });
        const [a, , c] = nodes;
        const [alice, , carol] = actors;
        c.process.kill('SIGHUP');
        await c.waitForOutput(/has a new encryption key/);
        alice.send({ type: 'direct', ttl: 8, to: { node_id: carol.nodeId, conn_id: carol.connId }, payload: 'x' });
        await carol.waitForMessage('a direct message', isDirect);
        assert.doesNotMatch(a.output, /invalid routing message/);
    });
});
