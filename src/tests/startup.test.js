import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { TestNode, makeConfig, findFreePort } from './helpers/testNode.js';
import { TestActor } from './helpers/testActor.js';

describe('Starting and stopping', function() {
    this.timeout(15000);

    let node;
    let actor;

    afterEach(async () => {
        actor?.close();
        actor = null;
        await node.cleanUp();
    });

    it('starts with a valid configuration', async () => {
        node = await new TestNode(await makeConfig()).start();
        assert.equal(node.isRunning, true, node.output);
    });

    it('starts through a symbolic link, as the installed command does', async () => {
        node = new TestNode(await makeConfig());
        const link = path.join(node.directory, 'pan-node');
        fs.symlinkSync(node.mainFile, link);
        node.mainFile = link;

        await node.start();
        assert.equal(node.isRunning, true, node.output);
    });

    it('stops with exit code 1 and explains a configuration problem', async () => {
        const config = await makeConfig();
        config.client_server = config.actor_server;
        node = await new TestNode(config).start();

        assert.equal(node.exitCode, 1);
        assert.match(node.output, /client_server is now called actor_server/);
    });

    for (const section of ['actor_server', 'peer_server']) {
        it(`stops with exit code 1 when the port of ${section} is in use`, async () => {
            const port = await findFreePort();
            const otherProgram = net.createServer();
            await new Promise((resolve) => otherProgram.listen(port, resolve));

            try {
                const config = await makeConfig();
                config[section].port = port;
                node = await new TestNode(config).start();

                assert.equal(node.exitCode, 1);
                assert.match(node.output, /EADDRINUSE/);
            } finally {
                otherProgram.close();
            }
        });
    }

    for (const signal of ['SIGTERM', 'SIGINT']) {
        it(`stops cleanly on ${signal} while an actor is connected`, async () => {
            node = await new TestNode(await makeConfig()).start();
            actor = await new TestActor().login(node.actorUrl);

            assert.equal(await node.stop(signal), 0);
            await actor.waitForControl('disconnect');
            await actor.waitForClose();
            assert.doesNotMatch(node.output, /Error/);
        });
    }

    it('stops while a client ignores the request to close', async () => {
        node = await new TestNode(await makeConfig()).start();
        actor = await new TestActor().login(node.actorUrl);
        // Without reading, the client never answers the close request.
        actor.socket.pause();

        assert.equal(await node.stop(), 0);
    });

    it('stops soon after an actor has left, without waiting for it to return', async () => {
        node = await new TestNode(await makeConfig()).start();
        actor = await new TestActor().login(node.actorUrl);
        actor.close();
        await actor.waitForClose();

        assert.equal(await node.stop(), 0);
    });
});
