// The limits in the configuration, on a running node.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { PAN_ENCODING_BINARY, encodePacket } from '@ionzero/pan-util';
import { TestNode, makeConfig } from './helpers/testNode.js';
import { TestActor } from './helpers/testActor.js';

describe('Limits', function() {
    this.timeout(15000);

    const chat = randomUUID();
    let node;
    let actors;

    beforeEach(() => {
        actors = [];
    });

    afterEach(async () => {
        actors.forEach((actor) => actor.close());
        await node.cleanUp();
    });

    async function startNode(change) {
        const config = await makeConfig();
        change(config);
        node = await new TestNode(config).start();
        assert.equal(node.isRunning, true, node.output);
    }

    async function login() {
        const actor = await new TestActor().login(node.actorUrl);
        actors.push(actor);
        return actor;
    }

    async function connect() {
        const actor = await new TestActor().connect(node.actorUrl);
        actors.push(actor);
        return actor;
    }

    describe('messages', () => {
        it('allows as many as the configuration says', async () => {
            await startNode((config) => {
                config.actor_server.spam_protection = { message_limit: 5000 };
            });
            const alice = await login();
            const bob = await login();
            const group = randomUUID();
            await alice.join(group, [chat]);
            await bob.join(group, [chat]);

            for (let i = 0; i < 2000; i++) {
                alice.sendToGroup(group, chat, i);
            }
            const received = () => bob.received.filter((message) => message.packet.type === 'broadcast');
            await bob.waitFor('2000 messages', () => received().length === 2000 || undefined);
        });

        it('reports one over the limit, and closes the connection if it goes on', async () => {
            await startNode((config) => {
                config.actor_server.spam_protection = { message_limit: 10, disconnect_threshold: 3 };
            });
            const alice = await login();
            const group = randomUUID();
            await alice.join(group, [chat]);

            for (let i = 0; i < 50; i++) {
                alice.sendToGroup(group, chat, i);
            }
            const error = await alice.waitForControl('error');
            assert.equal(error.content.error_type, 'speed_limit_exceeded');
            assert.equal(error.content.limit, 10);
            await alice.waitForClose();
        });

        it('refuses one that is slightly too large, and stays connected', async () => {
            await startNode(() => {});
            const alice = await login();
            alice.socket.send(Buffer.alloc(30 * 1024));

            const error = await alice.waitForControl('error');
            assert.equal(error.content.error_type, 'message_too_large');
            const reply = await alice.join(randomUUID(), [chat]);
            assert.equal(reply.content.status, 'ok');
        });

        it('accepts 16 KiB of data, and refuses one byte more', async () => {
            await startNode(() => {});
            const alice = await login();
            const bob = await login();
            const carol = new TestActor();
            carol.encoding = PAN_ENCODING_BINARY;
            actors.push(carol);
            await carol.login(node.actorUrl);
            const group = randomUUID();
            await alice.join(group, []);
            await bob.join(group, [chat]);

            alice.sendToGroup(group, chat, Buffer.alloc(16 * 1024));
            const { packet } = await bob.waitForBroadcast();
            assert.equal(packet.payload.length, 16 * 1024);

            // pan-util refuses to make a larger one. So this changes the length
            // of a correct one by hand, in the binary format.
            const bytes = encodePacket({
                version: PAN_ENCODING_BINARY,
                type: 'broadcast',
                ttl: 1,
                from: { node_id: carol.nodeId, conn_id: carol.connId },
                to: { group_id: group, message_type: chat },
                payload: Buffer.alloc(16 * 1024)
            });
            const tooLarge = Buffer.concat([bytes, Buffer.alloc(1)]);
            tooLarge.writeUInt16BE(tooLarge.length, 2);
            carol.socket.send(tooLarge);
            const error = await carol.waitForControl('error');
            assert.equal(error.content.error_type, 'message_too_large');
            assert.equal(carol.isClosed, false);
        });

        it('closes the connection at once for a huge one', async () => {
            await startNode(() => {});
            const alice = await login();
            alice.socket.send(Buffer.alloc(10 * 1024 * 1024));
            await alice.waitForClose();
        });
    });

    describe('groups', () => {
        it('limits the groups of one actor, without disconnecting it', async () => {
            await startNode((config) => {
                config.group_manager = { max_groups_per_actor: 2 };
            });
            const alice = await login();
            const first = randomUUID();
            await alice.join(first, [chat]);
            await alice.join(randomUUID(), [chat]);

            const refused = await alice.join(randomUUID(), [chat]);
            assert.equal(refused.content.error, 'too_many_groups');

            // Joining a group again is not a new group.
            const again = await alice.join(first, [chat]);
            assert.equal(again.content.status, 'ok');
        });

        it('limits the groups on the node, but lets others join those that exist', async () => {
            await startNode((config) => {
                config.group_manager = { max_groups: 1 };
            });
            const alice = await login();
            const bob = await login();
            const group = randomUUID();
            await alice.join(group, [chat]);

            const refused = await bob.join(randomUUID(), [chat]);
            assert.equal(refused.content.error, 'too_many_groups');
            const joined = await bob.join(group, [chat]);
            assert.equal(joined.content.status, 'ok');
        });

        it('keeps the earlier membership when a join asks for too many types', async () => {
            await startNode((config) => {
                config.group_manager = { max_message_types: 2 };
            });
            const alice = await login();
            const bob = await login();
            const group = randomUUID();
            await alice.join(group, []);
            await bob.join(group, [chat]);

            const refused = await bob.join(group, [randomUUID(), randomUUID(), randomUUID()]);
            assert.equal(refused.content.error, 'too_many_types');
            alice.sendToGroup(group, chat, 'still here?');
            await bob.waitForBroadcast();
        });
    });

    describe('connections', () => {
        it('refuses more than max_connections, and accepts again when one leaves', async () => {
            await startNode((config) => {
                config.actor_server.max_connections = 1;
            });
            const alice = await login();
            const refused = await connect();
            await refused.waitForClose();

            alice.close();
            await alice.waitForClose();
            await login();
        });

        it('refuses more than max_pending_connections', async () => {
            await startNode((config) => {
                config.actor_server.max_pending_connections = 1;
            });
            await connect();
            const refused = await connect();
            await refused.waitForClose();
        });

        it('refuses more peers than max_connections', async () => {
            await startNode((config) => {
                config.peer_server.max_connections = 1;
            });
            const first = new WebSocket(node.peerUrl);
            await new Promise((resolve) => first.once('open', resolve));
            const second = new WebSocket(node.peerUrl);
            const closeCode = await new Promise((resolve) => second.once('close', resolve));

            assert.equal(closeCode, 1013);
            first.terminate();
        });
    });
});
