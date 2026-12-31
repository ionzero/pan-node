// Nothing that a stranger sends may stop the node.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import WebSocket from 'ws';
import { TestNode, makeConfig, findFreePort } from './helpers/testNode.js';
import { TestActor } from './helpers/testActor.js';
import { dial } from './helpers/testPeers.js';

// Opens a WebSocket by hand, sends raw bytes over it, and waits until the node
// closes the connection. The `ws` library cannot send a broken frame.
function sendRawBytes(port, bytes) {
    return new Promise((resolve, reject) => {
        const socket = net.connect(port, 'localhost');
        socket.once('error', reject);
        socket.once('close', resolve);

        socket.write([
            'GET / HTTP/1.1',
            'Host: localhost',
            'Upgrade: websocket',
            'Connection: Upgrade',
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
            'Sec-WebSocket-Version: 13',
            '',
            ''
        ].join('\r\n'));

        // The first data is the reply that accepts the WebSocket.
        socket.once('data', () => socket.write(bytes));
    });
}

// Sends a normal WebSocket message with content that makes no sense.
async function sendMessage(url, data) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', reject);
    });
    socket.send(data);
    socket.close();
    await new Promise((resolve) => socket.once('close', resolve));
}

describe('Hostile and broken clients', function() {
    this.timeout(15000);

    let node;

    before(async () => {
        node = await new TestNode(await makeConfig()).start();
    });

    after(() => node.cleanUp());

    // A node that has crashed is noticed only when its process has ended, so
    // this proves more than that: it can still serve an actor.
    async function assertNodeStillWorks() {
        const actor = await new TestActor().login(node.actorUrl);
        actor.close();
        assert.equal(node.isRunning, true, node.output);
    }

    // A client must mask its frames. This one does not.
    const unmaskedFrame = Buffer.from([0x81, 0x01, 0x41]);

    it('survives a broken frame on the actor port', async () => {
        await sendRawBytes(node.config.actor_server.port, unmaskedFrame);
        await assertNodeStillWorks();
    });

    it('survives a broken frame on the peer port', async () => {
        await sendRawBytes(node.config.peer_server.port, unmaskedFrame);
        await assertNodeStillWorks();
    });

    const messages = {
        'an empty message': Buffer.alloc(0),
        'random bytes': randomBytes(500),
        'text': 'hello',
        'only the start of a binary packet': Buffer.from([0x01, 0x00, 0x00, 0x58]),
        'only the start of a JSON packet': Buffer.from([0x7B, 0x00, 0x00, 0x06, 0x00, 0x00])
    };

    for (const [description, message] of Object.entries(messages)) {
        it(`survives ${description} on both ports`, async () => {
            await sendMessage(node.actorUrl, message);
            await sendMessage(node.peerUrl, message);
            await assertNodeStillWorks();
        });
    }

    it('survives a login message without a payload object', async () => {
        const actor = await new TestActor().connect(node.actorUrl);
        actor.send({ type: 'control', ttl: 1, to: { node_id: actor.nodeId, conn_id: actor.connId }, payload: 'x' });
        await actor.waitForClose();
        await assertNodeStillWorks();
    });
});

describe('Unreachable peers', function() {
    this.timeout(15000);

    it('starts and keeps running when an outbound peer cannot be reached', async () => {
        const config = await makeConfig();
        const unusedPort = await findFreePort();
        const node = new TestNode(config);
        dial(node, { nodeId: randomUUID(), urn: 'urn:vouchsafe:nobody' }, `ws://localhost:${unusedPort}`);
        await node.start();
        try {
            const actor = await new TestActor().login(node.actorUrl);
            actor.close();
            assert.equal(node.isRunning, true, node.output);
            assert.match(node.output, /Connection error/);
        } finally {
            await node.cleanUp();
        }
    });
});
