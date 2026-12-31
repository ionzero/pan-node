// Real actors that do not read, or are away for a moment, and a real peer that
// restarts.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { FLAGS, decodeJsonPayload } from '@ionzero/pan-util';
import { TestActor } from './helpers/testActor.js';
import { TestNode, makeConfig } from './helpers/testNode.js';
import { approve, dial, makePeerNode } from './helpers/testPeers.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sendDirect(from, to, content) {
    const id = randomUUID();
    from.send({
        type: 'direct',
        ttl: 8,
        msg_id: id,
        flags: FLAGS.NOTIFY_ON_FAIL,
        to: { node_id: to.nodeId, conn_id: to.connId },
        payload: { content }
    });
    return id;
}

const getDirectContents = (actor) => actor.received
    .filter(({ packet }) => packet.type === 'direct')
    .map(({ packet }) => decodeJsonPayload(packet).content);

describe('Actors that are slow or away', function() {
    this.timeout(30000);

    let node;
    let sender;
    let receiver;

    const start = async (settings) => {
        const config = await makeConfig();
        Object.assign(config.actor_server, { spam_protection: { message_limit: 100000 } }, settings);
        node = await new TestNode(config).start();
        sender = await new TestActor().login(node.actorUrl);
        receiver = await new TestActor().login(node.actorUrl);
    };

    /** Lets the receiver come back, and waits until the node noticed its loss. */
    const loseReceiver = async () => {
        receiver.close();
        await node.waitForOutput(/may come back/);
    };
    const returnReceiver = async () => {
        const again = new TestActor();
        again.identity = receiver.identity;
        await again.login(node.actorUrl, { resume: receiver.connId });
        assert.equal(again.resumed, true);
        receiver = again;
    };

    afterEach(async () => {
        sender.close();
        receiver.close();
        await node.cleanUp();
    });

    it('lose the oldest messages, and hear how many', async () => {
        await start({ max_queue_bytes: 200000 });
        const text = 'x'.repeat(15000);
        receiver.socket.pause();

        // Much more than all buffers of the operating system can hold.
        const messageCount = 1500;
        for (let number = 0; number < messageCount; number++) {
            sendDirect(sender, receiver, `${number} ${text}`);
        }
        const notice = await sender.waitForControl('undeliverable');
        assert.equal(notice.content.reason, 'queue_full');
        // Everything has arrived at the node when this comes back.
        sender.sendControl({ msg_type: 'ping_request' });
        await sender.waitForControl('ping_response');

        receiver.socket.resume();
        const { content } = await receiver.waitForControl('messages_dropped');
        await wait(100);
        const numbers = getDirectContents(receiver).map((message) => parseInt(message, 10));
        assert.equal(numbers.length + content.count, messageCount);
        assert.equal(numbers.at(-1), messageCount - 1);
        assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
    });

    it('get what was sent while they were away, after auth.ok', async () => {
        await start({});
        await loseReceiver();
        sendDirect(sender, receiver, 'first');
        sendDirect(sender, receiver, 'second');
        await wait(100);

        const connId = receiver.connId;
        const again = new TestActor();
        again.identity = receiver.identity;
        await again.helo(node.actorUrl);
        await again.sendAuth({ resume: connId });
        await again.waitFor('both messages', () => (getDirectContents(again).length === 2 ? true : undefined));
        receiver = again;

        const kinds = again.received.map(({ packet, content }) => content.msg_type ?? packet.type);
        assert.deepEqual(kinds, ['auth.ok', 'direct', 'direct']);
        assert.deepEqual(getDirectContents(again), ['first', 'second']);
        assert.equal(sender.received.length, 0);
    });

    it('lose them after a while, but keep their address', async () => {
        await start({ keep_for_reconnect: 0.3 });
        await loseReceiver();
        const messageId = sendDirect(sender, receiver, 'too late');
        await wait(100);
        assert.equal(sender.received.length, 0);

        const notice = await sender.waitForControl('undeliverable');
        assert.equal(notice.content.reason, 'no_actor');
        assert.equal(notice.content.message_id, messageId);
        // From now on, senders hear at once.
        sendDirect(sender, receiver, 'much too late');
        await sender.waitForControl('undeliverable');

        await returnReceiver();
        const { content } = await receiver.waitForControl('messages_dropped');
        assert.equal(content.count, 2);
        sendDirect(sender, receiver, 'in time');
        await receiver.waitFor('the message', () => getDirectContents(receiver)[0]);
        assert.deepEqual(getDirectContents(receiver), ['in time']);
    });

    it('get nothing with keep_for_reconnect 0', async () => {
        await start({ keep_for_reconnect: 0 });
        await loseReceiver();
        sendDirect(sender, receiver, 'lost');
        const notice = await sender.waitForControl('undeliverable');
        assert.equal(notice.content.reason, 'no_actor');
    });

    it('release their messages when their place is gone', async () => {
        await start({ reconnect_timeout: 0.3 });
        await loseReceiver();
        sendDirect(sender, receiver, 'never');
        const notice = await sender.waitForControl('undeliverable');
        assert.equal(notice.content.reason, 'no_actor');
    });
});

describe('A node on the way that restarts', function() {
    this.timeout(30000);

    let nodes;
    let sender;
    let receiver;

    const start = async (settings) => {
        nodes = [await makePeerNode(), await makePeerNode(), await makePeerNode()];
        const [first, middle, last] = nodes;
        for (const outer of [first, last]) {
            outer.config.routing = settings;
            approve(middle, outer);
            dial(outer, middle);
        }
        await Promise.all(nodes.map((node) => node.start()));
        sender = await new TestActor().login(first.actorUrl);
        receiver = await new TestActor().login(last.actorUrl);
        await waitForWay();
    };

    /** Nodes tell each other about new ones a moment after they connect. */
    const waitForWay = async () => {
        for (let i = 0; i < 100 && getDirectContents(receiver).length === 0; i++) {
            sendDirect(sender, receiver, 'hello');
            await wait(100);
        }
        receiver.received = [];
        sender.received = [];
    };

    afterEach(async () => {
        sender.close();
        receiver.close();
        await Promise.all(nodes.map((node) => node.cleanUp()));
    });

    for (const signal of ['SIGTERM', 'SIGKILL']) {
        it(`loses nothing that is sent in the meantime (${signal})`, async () => {
            await start({});
            const middle = nodes[1];
            await middle.stop(signal);
            await nodes[0].waitForOutput(/ disconnected/);
            for (const number of [1, 2, 3]) {
                sendDirect(sender, receiver, number);
            }
            await wait(500);
            await middle.start();

            for (let i = 0; i < 80 && getDirectContents(receiver).length < 3; i++) {
                await wait(100);
            }
            assert.deepEqual(getDirectContents(receiver), [1, 2, 3]);
            assert.equal(sender.received.length, 0);
        });
    }

    it('is reported at once with restart_window 0', async () => {
        await start({ restart_window: 0 });
        await nodes[1].stop('SIGKILL');
        await nodes[0].waitForOutput(/ disconnected/);
        sendDirect(sender, receiver, 1);
        const notice = await sender.waitForControl('undeliverable');
        assert.equal(notice.content.reason, 'no_route');
    });
});
