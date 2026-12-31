// Two nodes that connect to each other, and nodes that pretend.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { createVouchsafeIdentity, createAttestation } from 'vouchsafe';
import {
    NULL_ID,
    PAN_ENCODING_BINARY,
    PAN_ENCODING_JSON,
    PURPOSES,
    createHeloToken,
    createLoginToken,
    decodeJsonPayload,
    decodePacket,
    encodePacket,
    uuidToBytes,
    verifyHeloToken
} from '@ionzero/pan-util';
import { createAdvertisementToken } from '../advertisement/tokens.js';
import { findFreePort } from './helpers/testNode.js';
import { approve, dial, makePeerNode } from './helpers/testPeers.js';
import { TestActor } from './helpers/testActor.js';

// From WireFormats.md.
const NEIGHBOR_TABLES = '9fc98705-97a5-58da-a8b2-f719de5d8f32';

describe('Peers', function() {
    this.timeout(20000);

    let nodes;
    let actors;
    let otherServers;

    beforeEach(() => {
        nodes = [];
        actors = [];
        otherServers = [];
    });

    afterEach(async () => {
        actors.forEach((actor) => actor.close());
        otherServers.forEach((server) => server.close());
        await Promise.all(nodes.map((node) => node.cleanUp()));
    });

    async function makeNode(options) {
        const node = await makePeerNode(options);
        nodes.push(node);
        return node;
    }

    async function assertMessagesPass(nodeA, nodeB) {
        const group = randomUUID();
        const chat = randomUUID();
        const alice = await new TestActor().login(nodeA.actorUrl);
        const bob = await new TestActor().login(nodeB.actorUrl);
        actors.push(alice, bob);
        await alice.join(group, [chat]);
        await bob.join(group, [chat]);

        // Node A has to hear that someone on node B wants the group.
        await new Promise((resolve) => setTimeout(resolve, 100));

        alice.sendToGroup(group, chat, 'from alice');
        const toBob = await bob.waitForBroadcast();
        assert.equal(decodeJsonPayload(toBob.packet), 'from alice');

        bob.send({ type: 'direct', ttl: 8, to: toBob.packet.from, payload: 'from bob' });
        const toAlice = await alice.waitForMessage('a direct message', ({ packet }) => packet.type === 'direct');
        assert.equal(decodeJsonPayload(toAlice.packet), 'from bob');
    }

    for (const tls of [false, true]) {
        it(`connect and pass messages ${tls ? 'with' : 'without'} TLS`, async () => {
            const nodeA = await makeNode({ tls });
            const nodeB = await makeNode({ tls });
            approve(nodeB, nodeA);
            dial(nodeA, nodeB);
            await nodeB.start();
            await nodeA.start();

            await nodeA.waitForOutput(/connected \(outbound\)/);
            await nodeB.waitForOutput(/connected \(inbound\)/);
            await assertMessagesPass(nodeA, nodeB);
        });
    }

    it('keep one connection when both dial', async () => {
        const nodeA = await makeNode();
        const nodeB = await makeNode();
        approve(nodeA, nodeB);
        approve(nodeB, nodeA);
        dial(nodeA, nodeB);
        dial(nodeB, nodeA);
        await Promise.all([nodeA.start(), nodeB.start()]);

        await nodeA.waitForOutput(/connected \(/);
        await nodeB.waitForOutput(/connected \(/);
        await assertMessagesPass(nodeA, nodeB);
        await assertMessagesPass(nodeB, nodeA);
    });

    it('does not connect to a peer that has not approved it', async () => {
        const nodeA = await makeNode();
        const nodeB = await makeNode();
        dial(nodeA, nodeB);
        await nodeB.start();
        await nodeA.start();

        await nodeA.waitForOutput(/refused our login: not_admitted/);
        assert.doesNotMatch(nodeB.output, /Peer .* connected/);
    });

    it('refuses a node that it only connects to itself', async () => {
        const nodeA = await makeNode();
        const nodeB = await makeNode();
        // A wants to connect to B, which does not mean that B may connect to A.
        dial(nodeA, nodeB);
        dial(nodeB, nodeA);
        await nodeA.start();
        await nodeB.start();
        await nodeB.waitForOutput(/refused our login: not_admitted/);
        assert.doesNotMatch(nodeA.output, /Peer .* connected/);
    });

    it('does not log in to another node than the operator named', async () => {
        const nodeA = await makeNode();
        const nodeB = await makeNode();
        const nodeC = await makeNode();
        approve(nodeB, nodeA);
        // The address of B, with the URN of C.
        dial(nodeA, { nodeId: nodeB.nodeId, urn: nodeC.urn }, nodeB.peerUrl);
        await nodeB.start();
        await nodeA.start();

        await nodeA.waitForOutput(/has the URN urn:vouchsafe:\S+, which is not one of those/);
        assert.doesNotMatch(nodeB.output, /connected/);
    });

    it('does not log in to a node with another ID, even if it has the right URN', async () => {
        const nodeA = await makeNode();
        const nodeB = await makeNode();
        dial(nodeA, { nodeId: randomUUID(), urn: nodeB.urn }, nodeB.peerUrl);
        await nodeB.start();
        await nodeA.start();
        await nodeA.waitForOutput(/Cannot connect to peer \S+: it is node/);
    });

    it('accepts any of the URNs that a node may have', async () => {
        const nodeA = await makeNode();
        const nodeB = await makeNode();
        const otherUrn = 'urn:vouchsafe:next.abc';
        approve(nodeB, nodeA);
        dial(nodeA, nodeB);
        nodeB.peers.known[0].urns.unshift(otherUrn);
        nodeA.peers.known[0].urns.unshift(otherUrn);
        await nodeB.start();
        await nodeA.start();
        await nodeA.waitForOutput(/connected \(outbound\)/);
    });

    describe('with someone in between', () => {
        // Accepts connections from node A, and passes everything on to node B,
        // with a certificate of its own.
        async function startRelay(target) {
            const { default: selfsigned } = await import('selfsigned');
            const { default: https } = await import('node:https');
            const pems = await selfsigned.generate(null, { keyType: 'ec' });
            const server = https.createServer({ cert: pems.cert, key: pems.private });
            const wss = new WebSocketServer({ server });
            wss.on('connection', (near) => {
                const far = new WebSocket(target.peerUrl, { rejectUnauthorized: false });
                const waiting = [];
                near.on('message', (data) => (far.readyState === far.OPEN ? far.send(data) : waiting.push(data)));
                far.on('open', () => waiting.forEach((data) => far.send(data)));
                far.on('message', (data) => near.send(data));
                near.on('close', () => far.close());
                far.on('close', () => near.close());
            });
            const port = await findFreePort();
            await new Promise((resolve) => server.listen(port, resolve));
            otherServers.push(server);
            return { url: `wss://localhost:${port}`, cert: pems.cert };
        }

        it('refuses, because the certificate is not the one that the peer names', async () => {
            const nodeA = await makeNode({ tls: true });
            const nodeB = await makeNode({ tls: true });
            approve(nodeB, nodeA);
            const relay = await startRelay(nodeB);
            dial(nodeA, nodeB, relay.url);
            await nodeB.start();
            await nodeA.start();

            await nodeA.waitForOutput(/Someone may be in between/);
            assert.doesNotMatch(nodeB.output, /connected/);
        });

        it('accepts a proxy whose certificate the operator listed', async () => {
            const nodeA = await makeNode({ tls: true });
            const nodeB = await makeNode({ tls: true });
            approve(nodeB, nodeA);
            const proxy = await startRelay(nodeB);
            const proxyCertFile = path.join(nodeB.directory, 'proxy.pem');
            fs.writeFileSync(proxyCertFile, proxy.cert);
            nodeB.config.tls.proxy_cert_files = [proxyCertFile];
            dial(nodeA, nodeB, proxy.url);
            await nodeB.start();
            await nodeA.start();

            await nodeA.waitForOutput(/connected \(outbound\)/);
        });
    });

    describe('that are not real', () => {
        // A socket that speaks the protocol by hand, so that it can break it.
        async function openSocket(url) {
            const socket = new WebSocket(url);
            socket.on('error', () => {});
            const packets = [];
            const waiters = [];
            socket.on('message', (data) => {
                const packet = decodePacket(data);
                if (packet.type !== 'node_control') {
                    return;
                }
                packet.payload = decodeJsonPayload(packet);
                const waiter = waiters.shift();
                waiter ? waiter(packet) : packets.push(packet);
            });
            socket.closed = new Promise((resolve) => socket.once('close', resolve));
            await new Promise((resolve) => socket.once('open', resolve));

            socket.receive = () => (packets.length > 0
                ? Promise.resolve(packets.shift())
                : new Promise((resolve) => waiters.push(resolve)));
            socket.sendControl = (payload, { nodeId = NULL_ID, version = PAN_ENCODING_BINARY } = {}) => {
                socket.send(encodePacket({
                    version,
                    type: 'node_control',
                    ttl: 1,
                    from: { node_id: nodeId, conn_id: NULL_ID },
                    to: { node_id: NULL_ID, conn_id: NULL_ID },
                    payload
                }));
            };
            return socket;
        }

        async function getHelo(socket) {
            const nonce = randomUUID();
            socket.sendControl({ msg_type: 'helo', nonce });
            const packet = await socket.receive();
            return verifyHeloToken(packet.payload.helo_token, nonce);
        }

        let node;
        let peer;
        let socket;

        beforeEach(async () => {
            node = await makeNode();
            peer = { ...await createVouchsafeIdentity('approved-peer'), nodeId: randomUUID() };
            approve(node, peer);
            await node.start();
            socket = await openSocket(node.peerUrl);
        });

        afterEach(() => socket.terminate());

        it('admits an approved peer, to show that the tests below are fair', async () => {
            const helo = await getHelo(socket);
            const token = await createLoginToken(peer, PURPOSES.PEER_LOGIN, helo);
            socket.sendControl({ msg_type: 'auth', token }, { nodeId: peer.nodeId });
            const reply = await socket.receive();
            assert.equal(reply.payload.msg_type, 'auth.ok');
        });

        it('refuses an approved peer that uses the node ID of another', async () => {
            const helo = await getHelo(socket);
            const token = await createLoginToken(peer, PURPOSES.PEER_LOGIN, helo);
            socket.sendControl({ msg_type: 'auth', token }, { nodeId: randomUUID() });
            const reply = await socket.receive();
            assert.equal(reply.payload.reason, 'not_admitted');
            await socket.closed;
        });

        it('refuses a node that uses our own node ID, and tells the operator', async () => {
            const helo = await getHelo(socket);
            const token = await createLoginToken(peer, PURPOSES.PEER_LOGIN, helo);
            socket.sendControl({ msg_type: 'auth', token }, { nodeId: node.nodeId });
            const reply = await socket.receive();
            assert.equal(reply.payload.reason, 'not_admitted');
            await node.waitForOutput(/uses the ID of this node. Was a configuration copied/);
        });

        it('tells the operator when others hear of another node with our ID', async () => {
            await logIn({ node: [NEIGHBOR_TABLES] });
            const token = await createAdvertisementToken(node.nodeId, peer, 9e9, { id: randomUUID(), public: 'x' });
            sendRouting(peer.nodeId, Buffer.concat([Buffer.from([2]), Buffer.from(token)]));
            await node.waitForOutput(/\[advertisement\].*uses the ID of this node/);
            assert.equal(socket.readyState, socket.OPEN);
        });

        it('does not get what is meant for actors', async () => {
            await node.stop();
            Object.assign(node.config.identity, { credential: 'for actors', tokens: ['x'] });
            await node.start();
            socket = await openSocket(node.peerUrl);
            socket.sendControl({ msg_type: 'helo', nonce: randomUUID() });
            const { payload } = await socket.receive();
            assert.deepEqual(Object.keys(payload).sort(), ['helo_token', 'msg_type']);
        });

        it('refuses the login of an actor', async () => {
            const helo = await getHelo(socket);
            const token = await createLoginToken(peer, PURPOSES.ACTOR_LOGIN, helo);
            socket.sendControl({ msg_type: 'auth', token }, { nodeId: peer.nodeId });
            const reply = await socket.receive();
            assert.equal(reply.payload.reason, 'invalid_token');
        });

        it('refuses the old token format', async () => {
            await getHelo(socket);
            const token = await createAttestation(peer.urn, peer.keypair, { purpose: 'node-auth' });
            socket.sendControl({ msg_type: 'auth', token }, { nodeId: peer.nodeId });
            const reply = await socket.receive();
            assert.equal(reply.payload.reason, 'invalid_token');
        });

        // Logs in as the approved peer, and offers these routing protocols.
        async function logIn(routing) {
            const helo = await getHelo(socket);
            const token = await createLoginToken(peer, PURPOSES.PEER_LOGIN, helo);
            const { nodeId } = peer;
            socket.sendControl({ msg_type: 'auth', token, routing }, { nodeId });
            const { payload } = await socket.receive();
            assert.equal(payload.msg_type, 'auth.ok');
            return { nodeId, routing: payload.routing };
        }

        function sendRouting(nodeId, bytes) {
            socket.send(encodePacket({
                version: PAN_ENCODING_BINARY,
                type: 'routing',
                ttl: 1,
                from: { node_id: nodeId, conn_id: NULL_ID },
                to: { node_id: node.nodeId, conn_id: NULL_ID },
                payload: Buffer.concat([uuidToBytes(NEIGHBOR_TABLES), bytes])
            }));
        }

        it('agrees on the routing protocols that both have', async () => {
            const other = randomUUID();
            const { routing } = await logIn({ node: [other, NEIGHBOR_TABLES], group: [other] });
            assert.deepEqual(routing, { node: NEIGHBOR_TABLES, group: null });
        });

        it('connects without a common protocol, and tells the operator', async () => {
            const { routing } = await logIn(undefined);
            assert.deepEqual(routing, { node: null, group: null });
            await node.waitForOutput(/does not support NeighborTables/);
            assert.equal(socket.readyState, socket.OPEN);
        });

        it('cannot pass on a direct message that is not sealed', async () => {
            const { nodeId } = await logIn(undefined);
            const actor = await new TestActor().login(node.actorUrl);
            actors.push(actor);
            socket.send(encodePacket({
                version: PAN_ENCODING_BINARY,
                type: 'direct',
                ttl: 5,
                from: { node_id: nodeId, conn_id: randomUUID() },
                to: { node_id: actor.nodeId, conn_id: actor.connId },
                payload: 'trust me'
            }));
            await node.waitForOutput(/that is not sealed/);
            await actor.join(randomUUID(), []);
            assert.equal(actor.received.length, 0);
            assert.equal(socket.readyState, socket.OPEN);
        });

        it('closes the connection for a routing message that is incomplete', async () => {
            const { nodeId } = await logIn({ node: [NEIGHBOR_TABLES] });
            sendRouting(nodeId, Buffer.from([1, 2, 3]));
            await socket.closed;
            assert.match(node.output, /invalid routing message/);
        });

        it('closes the connection for a forged advertisement', async () => {
            const { nodeId } = await logIn({ node: [NEIGHBOR_TABLES] });
            sendRouting(nodeId, Buffer.concat([Buffer.from([2]), Buffer.from('a.b.c')]));
            await socket.closed;
            assert.match(node.output, /invalid routing message/);
        });

        it('is asked whether it is still there, and dropped if it is silent', async () => {
            socket.terminate();
            await node.stop();
            node.exitCode = null;
            node.output = '';
            node.config.peer_server.ping_interval = 0.1;
            node.config.peer_server.silence_timeout = 0.3;
            await node.start();
            socket = await openSocket(node.peerUrl);
            await logIn(undefined);
            const { payload } = await socket.receive();
            assert.equal(payload.msg_type, 'ping_request');
            await socket.closed;
            assert.match(node.output, /does not answer any more/);
        });

        it('leaves the real peer connected when a stranger uses its node ID', async () => {
            const helo = await getHelo(socket);
            const { nodeId } = peer;
            const token = await createLoginToken(peer, PURPOSES.PEER_LOGIN, helo);
            socket.sendControl({ msg_type: 'auth', token }, { nodeId });
            await socket.receive();

            const stranger = await openSocket(node.peerUrl);
            stranger.sendControl({ msg_type: 'helo', nonce: randomUUID() }, { nodeId });
            await stranger.receive();
            stranger.terminate();
            await stranger.closed;

            await new Promise((resolve) => setTimeout(resolve, 100));
            assert.equal(socket.readyState, socket.OPEN);
            assert.doesNotMatch(node.output, /disconnected/);
        });

        it('closes the connection for a JSON packet', async () => {
            // Same content, other format. Built by hand, because pan-util does
            // not write node packets as JSON.
            const header = Buffer.from('{}');
            const prefix = Buffer.alloc(6);
            prefix[0] = PAN_ENCODING_JSON.major;
            prefix.writeUInt16BE(6 + header.length, 2);
            prefix.writeUInt16BE(header.length, 4);
            socket.send(Buffer.concat([prefix, header]));
            await socket.closed;
            assert.match(node.output, /does not use the binary packet format/);
        });

        it('closes a connection that says nothing', async () => {
            await socket.closed;
            assert.match(node.output, /took too long/);
        });
    });

    // The most that an impostor can have is the URN of the real node, and helo
    // tokens that it sent to others.
    const fakeTokens = {
        'repeats an old helo token': (token) => token,
        'changes the nonce in an old helo token': (token, nonce) => {
            const [header, body, signature] = token.split('.');
            const claims = JSON.parse(Buffer.from(body, 'base64url'));
            const changedBody = Buffer.from(JSON.stringify({ ...claims, nonce })).toString('base64url');
            return `${header}.${changedBody}.${signature}`;
        }
    };

    for (const [description, makeFakeToken] of Object.entries(fakeTokens)) {
        it(`does not log in to an impostor that ${description}`, async () => {
            const nodeA = await makeNode();
            const real = { ...await createVouchsafeIdentity('real-node'), nodeId: randomUUID() };
            const oldToken = await createHeloToken(real, { nodeId: real.nodeId, nonce: randomUUID(), nodeNonce: randomUUID() });
            const port = await findFreePort();
            const impostor = new WebSocketServer({ port });
            otherServers.push(impostor);
            const received = [];

            impostor.on('connection', (socket) => {
                socket.on('message', (data) => {
                    const packet = decodePacket(data);
                    const message = decodeJsonPayload(packet);
                    received.push({ from: packet.from.node_id, message });

                    socket.send(encodePacket({
                        version: PAN_ENCODING_BINARY,
                        type: 'node_control',
                        ttl: 1,
                        from: { node_id: real.nodeId, conn_id: NULL_ID },
                        to: { node_id: NULL_ID, conn_id: NULL_ID },
                        payload: { msg_type: 'helo', helo_token: makeFakeToken(oldToken, message.nonce) }
                    }));
                });
            });

            dial(nodeA, real, `ws://localhost:${port}`);
            await nodeA.start();
            await nodeA.waitForOutput(/Cannot connect to peer/);

            // Node A has said nothing about itself.
            assert.equal(received.length, 1);
            assert.equal(received[0].from, NULL_ID);
            assert.deepEqual(Object.keys(received[0].message).sort(), ['msg_type', 'nonce']);
        });
    }
});
