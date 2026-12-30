// Who can log in to a node, and who cannot.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createAttestation, createVouchToken, createVouchsafeIdentity, revokeVouchToken } from 'vouchsafe';
import { PAN_ENCODING_BINARY, PURPOSES, createLoginToken, nodeIdForUrn } from '@ionzero/pan-util';
import { TestNode, makeConfig } from './helpers/testNode.js';
import { TestActor } from './helpers/testActor.js';

describe('Logging in', function() {
    this.timeout(15000);

    let node;
    let actor;

    async function startNode(change = () => {}) {
        const config = await makeConfig();
        change(config);
        node = await new TestNode(config).start();
        assert.equal(node.isRunning, true, node.output);
    }

    beforeEach(() => {
        actor = new TestActor();
    });

    afterEach(async () => {
        actor.close();
        await node.cleanUp();
    });

    async function assertRefused(reason) {
        const reply = await actor.waitForControl('auth.failed');
        assert.equal(reply.content.reason, reason);
        await actor.waitForClose();
    }

    describe('to a node that admits anyone', () => {
        beforeEach(() => startNode((config) => {
            config.identity.server_name = 'Test node';
            config.tls.hostnames = ['node.example.org'];
        }));

        it('learns who the node is before it says who it is', async () => {
            const { urn, nodeId, serverName, hostnames } = await actor.helo(node.actorUrl);
            assert.equal(urn, node.urn);
            assert.equal(nodeId, nodeIdForUrn(node.urn));
            assert.equal(serverName, 'Test node');
            assert.deepEqual(hostnames, ['node.example.org']);
        });

        it('gets the same node ID after the node restarts', async () => {
            const first = await actor.helo(node.actorUrl);
            actor.close();
            await node.stop();
            node.exitCode = null;
            node.output = '';
            await node.start();
            actor = new TestActor();
            const second = await actor.helo(node.actorUrl);
            assert.equal(first.nodeId, second.nodeId);
            assert.notEqual(first.nodeNonce, second.nodeNonce);
        });

        it('needs a nonce in the helo', async () => {
            await actor.connect(node.actorUrl);
            actor.sendControl({ msg_type: 'helo' });
            await actor.waitForClose();
        });

        it('is refused without a token', async () => {
            await actor.helo(node.actorUrl);
            await actor.sendAuth({ token: undefined });
            await assertRefused('invalid_token');
        });

        it("is refused with the node's own helo token", async () => {
            await actor.connect(node.actorUrl);
            actor.sendControl({ msg_type: 'helo', nonce: randomUUID() });
            const helo = await actor.waitForControl('helo');
            actor.sendControl({ msg_type: 'auth', token: helo.content.helo_token });
            await assertRefused('invalid_token');
        });

        it('is refused with a token from another login', async () => {
            const earlier = await new TestActor().login(node.actorUrl);
            const token = await createLoginToken(earlier.identity, PURPOSES.ACTOR_LOGIN, earlier.node);
            earlier.close();

            await actor.helo(node.actorUrl);
            await actor.sendAuth({ token });
            await assertRefused('invalid_token');
        });

        it('logs in only once, even when several logins arrive together', async () => {
            await actor.helo(node.actorUrl);
            await actor.sendAuth();
            await actor.sendAuth();
            await actor.waitForClose();
        });

        it('leaves nothing behind when the actor goes away during the login', async () => {
            await actor.helo(node.actorUrl);
            await actor.sendAuth();
            actor.close();

            actor = await new TestActor().login(node.actorUrl);
            // The new actor is logged in later, so the first would be here too.
            assert.equal(node.output.match(/logged in\b/g).length, 1);
        });

        it('cannot do anything before logging in', async () => {
            await actor.helo(node.actorUrl);
            actor.sendToGroup(randomUUID(), randomUUID(), 'x');
            await actor.waitForClose();
        });

        it('cannot use a packet type that is only for nodes', async () => {
            // Only the binary format has these types at all.
            actor.encoding = PAN_ENCODING_BINARY;
            await actor.login(node.actorUrl);
            actor.send({
                type: 'node_control',
                ttl: 1,
                to: { node_id: actor.nodeId, conn_id: actor.connId },
                payload: { msg_type: 'helo' }
            });
            const error = await actor.waitForControl('error');
            assert.equal(error.content.error_type, 'invalid_message');
        });
    });

    describe('coming back', () => {
        const chat = randomUUID();

        it('gets its address and its groups back', async () => {
            await startNode();
            const group = randomUUID();
            await actor.login(node.actorUrl);
            await actor.join(group, [chat]);
            const { identity, connId } = actor;
            actor.close();
            await node.waitForOutput(/may come back/);

            actor = new TestActor();
            actor.identity = identity;
            await actor.login(node.actorUrl, { resume: connId });
            assert.equal(actor.connId, connId);
            assert.equal(actor.resumed, true);

            const other = await new TestActor().login(node.actorUrl);
            await other.join(group, []);
            other.sendToGroup(group, chat, 'welcome back');
            await actor.waitForBroadcast();
            other.close();
        });

        it('cannot take the place of someone else', async () => {
            await startNode();
            await actor.login(node.actorUrl);
            const { connId } = actor;
            actor.close();
            await node.waitForOutput(/may come back/);

            actor = await new TestActor().login(node.actorUrl, { resume: connId });
            assert.notEqual(actor.connId, connId);
            assert.equal(actor.resumed, false);
        });

        it('gets its place back before the node has noticed that it was gone', async () => {
            await startNode();
            const group = randomUUID();
            await actor.login(node.actorUrl);
            await actor.join(group, [chat]);
            const second = new TestActor();
            second.identity = actor.identity;
            await second.login(node.actorUrl, { resume: actor.connId });
            assert.equal(second.connId, actor.connId);

            // The end of the old connection must not end the new one.
            await actor.waitForClose();
            const other = await new TestActor().login(node.actorUrl);
            await other.join(group, []);
            other.sendToGroup(group, chat, 'still here?');
            await second.waitForBroadcast();
            assert.doesNotMatch(node.output, /may come back/);
            second.close();
            other.close();
        });

        it('cannot take a place that someone else is using', async () => {
            await startNode();
            await actor.login(node.actorUrl);
            const thief = await new TestActor().login(node.actorUrl, { resume: actor.connId });
            assert.notEqual(thief.connId, actor.connId);
            assert.equal(actor.isClosed, false);
            thief.close();
        });

        it('gets a new address after reconnect_timeout, or after a disconnect', async () => {
            await startNode((config) => {
                config.actor_server.reconnect_timeout = 0.1;
            });
            await actor.login(node.actorUrl);
            const { identity, connId } = actor;
            actor.close();
            await node.waitForOutput(/Cleaning up/);

            actor = new TestActor();
            actor.identity = identity;
            await actor.login(node.actorUrl, { resume: connId });
            assert.equal(actor.resumed, false);

            actor.sendControl({ msg_type: 'disconnect' });
            await actor.waitForClose();
            assert.equal(node.output.match(/may come back/g).length, 1);
        });
    });

    describe('to a node that admits only some', () => {
        const ACTOR_CONNECT = PURPOSES.ACTOR_CONNECT;
        let operator;
        let trustFile;

        beforeEach(async () => {
            operator = await createVouchsafeIdentity('operator');
            actor.identity = await createVouchsafeIdentity('member');
        });

        // The list goes in the node's own directory, which is removed later.
        async function startStrictNode(trustedIssuers) {
            const config = await makeConfig();
            node = new TestNode(config);
            trustFile = path.join(node.directory, 'trusted.json');
            fs.writeFileSync(trustFile, JSON.stringify({ trusted_issuers: trustedIssuers }));
            config.actor_auth_manager.methods.local = { type: 'local', trusted_actors_config_file: trustFile };
            await node.start();
        }

        function makeCredential(identity = actor.identity, purpose = ACTOR_CONNECT) {
            return createAttestation(identity.urn, identity.keypair, { purpose });
        }

        function vouchFor(token, identity = operator) {
            return createVouchToken(token, identity.urn, identity.keypair, { purpose: ACTOR_CONNECT });
        }

        it('admits an identity on the list', async () => {
            await startStrictNode({ [actor.identity.urn]: [ACTOR_CONNECT] });
            await actor.login(node.actorUrl);
        });

        it('refuses one that is on the list for something else', async () => {
            await startStrictNode({ [actor.identity.urn]: ['msg-signing'] });
            await actor.helo(node.actorUrl);
            await actor.sendAuth();
            await assertRefused('not_admitted');
        });

        it('refuses one that is not on the list', async () => {
            await startStrictNode({ [operator.urn]: [ACTOR_CONNECT] });
            await actor.helo(node.actorUrl);
            await actor.sendAuth();
            await assertRefused('not_admitted');
        });

        it('admits one that the operator vouched for', async () => {
            await startStrictNode({ [operator.urn]: [ACTOR_CONNECT] });
            const credential = await makeCredential();
            await actor.login(node.actorUrl, { credential, tokens: [await vouchFor(credential)] });
        });

        const badCredentials = {
            'without a vouch': async () => ({ credential: await makeCredential() }),
            'with a vouch from a stranger': async () => {
                const stranger = await createVouchsafeIdentity('stranger');
                const credential = await makeCredential();
                return { credential, tokens: [await vouchFor(credential, stranger)] };
            },
            'that belongs to someone else': async () => {
                const member = await createVouchsafeIdentity('real-member');
                const credential = await makeCredential(member);
                return { credential, tokens: [await vouchFor(credential)] };
            },
            'for another purpose': async () => {
                const credential = await makeCredential(actor.identity, 'msg-signing');
                return { credential, tokens: [await vouchFor(credential)] };
            },
            'whose vouch was revoked': async () => {
                const credential = await makeCredential();
                const vouch = await vouchFor(credential);
                return { credential, tokens: [vouch, await revokeVouchToken(vouch, operator.keypair)] };
            },
            'of the wrong type': async () => ({ credential: { a: 1 }, tokens: 'x' }),
            'with a broken token next to it': async () => ({ credential: await makeCredential(), tokens: ['x', null, 5] }),
            'with too many tokens': async () => {
                const credential = await makeCredential();
                return { credential, tokens: [await vouchFor(credential), ...Array(50).fill('x')] };
            }
        };

        for (const [description, makeLogin] of Object.entries(badCredentials)) {
            it(`refuses a credential ${description}`, async () => {
                await startStrictNode({ [operator.urn]: [ACTOR_CONNECT] });
                await actor.helo(node.actorUrl);
                await actor.sendAuth(await makeLogin());
                await assertRefused('not_admitted');
            });
        }

        it('admits nobody when the list cannot be read', async () => {
            await startStrictNode({ [actor.identity.urn]: [ACTOR_CONNECT] });
            fs.writeFileSync(trustFile, '{ oops');
            await actor.helo(node.actorUrl);
            await actor.sendAuth();
            await assertRefused('not_admitted');
        });
    });

    describe('in time', () => {
        it('closes a connection that never sends a helo', async () => {
            await startNode((config) => { config.actor_server.connect_timeout = 0.2; });
            await actor.connect(node.actorUrl);
            await actor.waitForClose();
        });

        it('closes a connection that never logs in', async () => {
            await startNode((config) => { config.actor_server.auth_timeout = 0.2; });
            await actor.helo(node.actorUrl);
            await actor.waitForClose();
        });

        it('leaves an actor alone once it has logged in', async () => {
            await startNode((config) => { config.actor_server.auth_timeout = 0.2; });
            await actor.login(node.actorUrl);
            await new Promise((resolve) => setTimeout(resolve, 400));
            assert.equal(actor.isClosed, false);
        });
    });
});
