// Sending group messages only where they are wanted (see GroupRouting.md).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NULL_ID } from '@ionzero/pan-util';
import { TestClock } from './helpers/testClock.js';
import { HOUR, MINUTE, TableMesh } from './helpers/tableMesh.js';
import { TaggedInterest } from '../routing/plugins/taggedInterest/TaggedInterest.js';
import {
    KIND_ENDED,
    KIND_INTEREST,
    PROTOCOL_ID,
    decodeEnded,
    decodeInterest,
    encodeNews
} from '../routing/plugins/taggedInterest/messages.js';

describe('Tagged interest', () => {
    const group = randomUUID();
    const ROW_OF_4 = [[0, 1], [1, 2], [2, 3]];
    const CIRCLE_OF_4 = [[0, 1], [1, 2], [2, 3], [3, 0]];
    let mesh;

    beforeEach(() => {
        mesh = new TableMesh();
    });

    /** Returns how many packets went between nodes for one group message. */
    async function countPackets(node, nodes) {
        const before = mesh.packetCount;
        await mesh.sendToGroup(node, group, nodes);
        return mesh.packetCount - before;
    }

    const wantsGroup = (node) => node.routing.connectionsForGroup(group).length > 0;

    for (const [shape, pairs] of [['a row', ROW_OF_4], ['a circle', CIRCLE_OF_4]]) {
        describe(`in ${shape}`, () => {
            it('sends nothing when nobody wants the group', async () => {
                const { nodes } = await mesh.build(4, pairs);
                assert.equal(await countPackets(nodes[0], nodes), 0);
            });

            it('reaches a member at once after it joined, however far away', async () => {
                const { nodes } = await mesh.build(4, pairs);
                mesh.join(nodes[2], group);
                await mesh.deliverAll();
                assert.deepEqual(await mesh.sendToGroup(nodes[0], group, nodes), [nodes[2]]);
            });

            it('reaches every member, wherever the sender is', async () => {
                const { nodes } = await mesh.build(4, pairs);
                const members = [nodes[0], nodes[1], nodes[3]];
                members.forEach((node) => mesh.join(node, group));
                await mesh.deliverAll();
                for (const sender of nodes) {
                    assert.deepEqual(await mesh.sendToGroup(sender, group, nodes), members);
                }
            });

            it('stops about a minute after the last member left, with nothing left over', async () => {
                const { nodes } = await mesh.build(4, pairs);
                mesh.join(nodes[1], group);
                mesh.join(nodes[3], group);
                await mesh.pass(5 * MINUTE);
                mesh.leave(nodes[1], group);
                mesh.leave(nodes[3], group);
                await mesh.pass(5 * MINUTE);
                assert.equal(nodes.some(wantsGroup), false);
                assert.equal(await countPackets(nodes[0], nodes), 0);
            });
        });
    }

    it('does not go to parts of the network that do not want it', async () => {
        const { nodes } = await mesh.build(4, ROW_OF_4);
        mesh.join(nodes[1], group);
        await mesh.deliverAll();
        // From 0 to 1. Not on to 2 and 3.
        assert.equal(await countPackets(nodes[0], nodes), 1);
    });

    describe('in a circle with a node beside it', () => {
        // 0, 1 and 2 are a circle, and 3 is connected to 0 only.
        const CIRCLE_AND_ONE = [[0, 1], [1, 2], [2, 0], [0, 3]];

        it('reaches a new member at once from one who was there before', async () => {
            // Node 1 hears its own tag from both sides, which hides node 3
            // unless its tag replaces the echo.
            const { nodes } = await mesh.build(4, CIRCLE_AND_ONE);
            mesh.join(nodes[1], group);
            await mesh.pass(5 * MINUTE);
            mesh.join(nodes[3], group);
            await mesh.deliverAll();
            for (const sender of nodes) {
                assert.deepEqual(await mesh.sendToGroup(sender, group, nodes), [nodes[1], nodes[3]]);
            }
        });

        it('forgets a node that crashed, although the others repeat its tag', async () => {
            const { nodes, links } = await mesh.build(4, CIRCLE_AND_ONE);
            mesh.join(nodes[3], group);
            await mesh.pass(5 * MINUTE);
            mesh.disconnect(links[3]);

            // It would probably be back within the hour.
            await mesh.pass(50 * MINUTE);
            assert.equal(nodes.slice(0, 3).some(wantsGroup), true);
            await mesh.pass(15 * MINUTE);
            assert.equal(nodes.slice(0, 3).some(wantsGroup), false);
        });
    });

    it('does not send a message because of an echo of the own tag', async () => {
        const { nodes } = await mesh.build(4, CIRCLE_OF_4);
        mesh.join(nodes[0], group);
        await mesh.pass(5 * MINUTE);
        assert.equal(await countPackets(nodes[0], nodes), 0);
    });

    it('sends nothing more when nothing changes', async () => {
        const { nodes } = await mesh.build(4, CIRCLE_OF_4);
        mesh.join(nodes[0], group);
        mesh.join(nodes[2], group);
        await mesh.pass(HOUR);
        mesh.packetCount = 0;
        await mesh.pass(24 * HOUR);
        assert.equal(mesh.packetCount, 0);
    });

    it('tells nobody about a member that leaves and comes right back', async () => {
        const { nodes } = await mesh.build(3, [[0, 1], [1, 2]]);
        mesh.join(nodes[0], group);
        await mesh.pass(5 * MINUTE);
        mesh.packetCount = 0;
        mesh.leave(nodes[0], group);
        await mesh.pass(9 * 1000);
        mesh.join(nodes[0], group);
        await mesh.pass(5 * MINUTE);
        assert.equal(mesh.packetCount, 0);
    });

    it('tells a node that connects later', async () => {
        const { nodes } = await mesh.build(2, [[0, 1]]);
        mesh.join(nodes[0], group);
        await mesh.deliverAll();
        const late = await mesh.addTableNode();
        mesh.connect(late, nodes[1]);
        await mesh.deliverAll();
        assert.deepEqual(await mesh.sendToGroup(late, group, nodes), [nodes[0]]);
    });

    describe('when a connection breaks', () => {
        it('uses the other way round at once', async () => {
            const { nodes, links } = await mesh.build(4, CIRCLE_OF_4);
            mesh.join(nodes[2], group);
            await mesh.pass(5 * MINUTE);
            mesh.disconnect(links[1]);
            assert.deepEqual(await mesh.sendToGroup(nodes[1], group, nodes), [nodes[2]]);
        });

        it('forgets a node that crashed, after an hour', async () => {
            const { nodes, links } = await mesh.build(4, ROW_OF_4);
            mesh.join(nodes[3], group);
            await mesh.pass(5 * MINUTE);
            mesh.disconnect(links[2]);
            await mesh.pass(HOUR + 5 * MINUTE);
            assert.equal(nodes.slice(0, 3).some(wantsGroup), false);
        });

        it('keeps a member whose tag was ended although it is still there', async () => {
            // Node 2 stays connected over 3. An hour after its connection to 1
            // broke, node 1 ends its tag, and it has to make a new one.
            const { nodes, links } = await mesh.build(4, CIRCLE_OF_4);
            mesh.join(nodes[2], group);
            await mesh.pass(5 * MINUTE);
            mesh.disconnect(links[1]);
            for (let i = 0; i < 30; i++) {
                await mesh.pass(5 * MINUTE);
                assert.deepEqual(await mesh.sendToGroup(nodes[1], group, nodes), [nodes[2]]);
            }
        });
    });

    describe('what a peer can learn', () => {
        // Collects what one node tells another about the group.
        function listenTo(link) {
            const news = [];
            const { send } = link;
            link.send = (bytes) => {
                const content = bytes.subarray(88 + 16);
                if (bytes[6] === 0x81 && content[0] === KIND_INTEREST) {
                    news.push(...decodeInterest(content.subarray(1)));
                }
                send(bytes);
            };
            return news;
        }

        it('is the same whether the member is here or further away', async () => {
            const { nodes, links } = await mesh.build(3, [[1, 0], [1, 2]]);
            const heardBy0 = listenTo(links[0]);
            mesh.join(nodes[2], group);
            await mesh.deliverAll();
            assert.equal(heardBy0.length, 1);

            // Node 1 joins too. Its peer sees one tag instead of another.
            mesh.join(nodes[1], group);
            await mesh.deliverAll();
            assert.equal(heardBy0.length, 2);
            assert.notEqual(heardBy0[0].tag, heardBy0[1].tag);
            assert.deepEqual(Object.keys(heardBy0[1]).sort(), ['groupId', 'tag']);
        });

        it('is never how many members there are', async () => {
            const { nodes, links } = await mesh.build(4, [[1, 0], [1, 2], [1, 3]]);
            const heardBy0 = listenTo(links[0]);
            mesh.join(nodes[2], group);
            await mesh.pass(5 * MINUTE);
            mesh.join(nodes[3], group);
            await mesh.pass(5 * MINUTE);
            assert.equal(heardBy0.length, 1);
        });
    });

    it('replaces an echo that hides someone, after a random time', async () => {
        // A node with three peers. What it tells them ends up in `told`.
        const clock = new TestClock();
        const told = new Map();
        const host = { sendRoutingMessage: (peer, bytes) => told.set(peer, decodeInterest(bytes.subarray(1))[0].tag) };
        const plugin = new TaggedInterest(host, { timers: clock, now: () => clock.now });
        const [a, b, c] = ['a', 'b', 'c'].map((remoteNodeId) => ({ remoteNodeId }));
        const hear = async (peer, tag) => {
            const [message] = encodeNews([{ kind: KIND_INTEREST, groupId: group, tag }]);
            plugin.onRoutingMessage(peer, message);
            await Promise.resolve();
        };
        [a, b, c].forEach((peer) => plugin.onPeerConnect(peer));
        const [first, second] = [randomUUID(), randomUUID()];

        await hear(b, first);
        await hear(c, second);
        await hear(a, first);
        assert.equal(told.get(a), first);
        await clock.advance(4 * 1000);
        assert.equal(told.get(a), first);
        await clock.advance(MINUTE);
        assert.equal(told.get(a), second);
    });

    it('forgets everything about a group that nobody uses any more', async () => {
        const { nodes, links } = await mesh.build(4, CIRCLE_OF_4);
        for (let i = 0; i < 50; i++) {
            const unused = randomUUID();
            const node = nodes[i % 4];
            mesh.join(node, unused);
            await mesh.pass(MINUTE);
            mesh.leave(node, unused);
        }
        mesh.disconnect(links[0]);
        await mesh.pass(3 * HOUR);
        for (const { routing } of nodes) {
            assert.equal(routing.groupPlugin.groupCount, 0);
        }
    });

    it('limits how many groups a peer can make it remember', async () => {
        const { nodes, links } = await mesh.build(2, [[0, 1]]);
        const { groupPlugin } = nodes[0].routing;
        groupPlugin.shared.settings.maxGroups = 5;
        const news = Array.from({ length: 20 }, () => ({ kind: KIND_INTEREST, groupId: randomUUID(), tag: randomUUID() }));
        const [message] = encodeNews(news);
        groupPlugin.onRoutingMessage(links[0], message);
        assert.equal(groupPlugin.groupCount, 5);
    });

    describe('messages', () => {
        const interest = () => ({ kind: KIND_INTEREST, groupId: randomUUID(), tag: randomUUID() });
        const ended = () => ({ kind: KIND_ENDED, groupId: randomUUID(), tag: randomUUID() });

        it('keep the order of different kinds', () => {
            const news = [interest(), ended(), ended(), { ...interest(), tag: NULL_ID }];
            const messages = encodeNews(news);
            assert.deepEqual(messages.map(([kind]) => kind), [KIND_INTEREST, KIND_ENDED, KIND_INTEREST]);
            assert.deepEqual(decodeEnded(messages[1].subarray(1)), [
                { groupId: news[1].groupId, tags: [news[1].tag] },
                { groupId: news[2].groupId, tags: [news[2].tag] }
            ]);
            assert.deepEqual(decodeInterest(messages[2].subarray(1)), [{ groupId: news[3].groupId, tag: NULL_ID }]);
        });

        it('fit in a packet, however many there are', () => {
            const messages = encodeNews(Array.from({ length: 2000 }, interest));
            const largest = Math.max(...messages.map((message) => message.length));
            assert.ok(88 + 16 + largest <= 24 * 1024);
            const count = messages.reduce((sum, message) => sum + decodeInterest(message.subarray(1)).length, 0);
            assert.equal(count, 2000);
        });

        it('are refused when they end too early', () => {
            const [first] = encodeNews([interest()]);
            const [second] = encodeNews([ended()]);
            for (let length = 2; length < first.length; length++) {
                assert.throws(() => decodeInterest(first.subarray(1, length)), /incomplete/);
            }
            for (let length = 2; length < second.length; length++) {
                assert.throws(() => decodeEnded(second.subarray(1, length)), /incomplete/);
            }
        });

        it('use the ID from WireFormats.md', () => {
            assert.equal(PROTOCOL_ID, 'fe67ba67-0750-5b3a-a60c-dea3275ee258');
        });
    });
});
