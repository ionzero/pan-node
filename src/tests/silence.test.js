// Actors that stop answering without closing their connection.

import assert from 'node:assert/strict';
import { TestNode, makeConfig } from './helpers/testNode.js';
import { TestActor } from './helpers/testActor.js';

describe('Silent actors', function() {
    this.timeout(15000);

    let node;
    let actor;

    beforeEach(async () => {
        const config = await makeConfig();
        config.actor_server.ping_interval = 0.1;
        config.actor_server.silence_timeout = 0.4;
        node = await new TestNode(config).start();
        actor = await new TestActor().login(node.actorUrl);
    });

    afterEach(async () => {
        actor.close();
        await node.cleanUp();
    });

    it('are asked, and then dropped, but may come back', async () => {
        await actor.waitForControl('ping_request');
        await actor.waitForClose();
        await node.waitForOutput(/does not answer any more/);
        await node.waitForOutput(/may come back/);

        const again = new TestActor();
        again.identity = actor.identity;
        await again.login(node.actorUrl, { resume: actor.connId });
        assert.equal(again.resumed, true);
        again.close();
    });

    it('stay connected as long as they answer', async () => {
        for (let i = 0; i < 6; i++) {
            const { packet } = await actor.waitForControl('ping_request');
            actor.sendControl({ msg_type: 'ping_response', in_reply_to: packet.msg_id });
        }
        assert.equal(actor.isClosed, false);
        // An answer is not something to complain about.
        assert.equal(actor.received.filter(({ content }) => content.msg_type === 'error').length, 0);
    });
});
