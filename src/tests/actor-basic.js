import assert from 'assert';
import WebSocket from 'ws';
import uuid from 'uuid';
import { startNode, stopNode } from '../main.js.js';
import {
    createVouchsafeIdentity,
    createAttestation,
} from 'vouchsafe.js';

const NULL_ID = '00000000-0000-0000-0000-000000000000';

const TEST_PEER_PORT = 5874;
const TEST_ACTOR_PORT = 5295;

describe('Actor Actor Behavior (Direct Messaging)', function() {
    let wsActor;
    let connId;
    let nodeId;
    let actorIdentity;
    let loginToken;

    before(async function() {
        await startNode({
            peer_server: { 
                port: TEST_PEER_PORT, 
                trusted_peers_config_file: "data/trusted_peers.json"
            },
            actor_server: { 
                port: TEST_ACTOR_PORT,
                enable_compression: true, // Enable WebSocket compression
                connect_timeout: 3,
                identity: {
                    identity_file: "data/pan_server.json",
                    server_name: "Jay's Server",
                    welcome_message: "Welcome! Don't be a jerk.",
                    helo_claims: {}
                }
            },
            peer_router: {},
            actor_router: {},
            group_manager: {},
            actor_registry: {},
            actor_auth_manager: {
                order: ['local'],
                max_tries: 2,
                timeout_ms: 3000,
                methods: {
                    local: {
                        type: "local",
                        allow_untrusted_actors: true,
                        trusted_actors_config_file: "data/trusted_actors.json"                                                                                       
                    }   
                }
            },
            logging: { level: 'warn' }
        });
        actorIdentity = await createVouchsafeIdentity('actor-alice');
        loginToken = await createAttestation(actorIdentity.urn, actorIdentity.keypair, {
            purpose: 'actor-connect',
            identifier: 'actor alice'
        });

    });

    after(async function() {
        if (wsActor && wsActor.readyState === WebSocket.OPEN) {
            wsActor.close();
        }
        await stopNode();
    });

    it('should connect and authenticate actor WebSocket', function(done) {
        wsActor = new WebSocket(`ws://localhost:${TEST_ACTOR_PORT}`);

        wsActor.on('open', () => {
            console.log('Got connection');
            const authMsg = {
                type: 'control',
                msg_type: 'helo',
                msg_id: uuid.v4(),
                from: { node_id: NULL_ID, conn_id: NULL_ID },
                ttl: 1,
                payload: {}
            };
            wsActor.send(JSON.stringify(authMsg));
        });

        wsActor.on('message', (data) => {
            const msg = JSON.parse(data.toString());
            console.log('actor message', msg);
            if (msg.type === 'control' && msg.msg_type === 'helo') {
                const authMsg = {
                    type: 'control',
                    msg_type: 'auth',
                    msg_id: uuid.v4(),
                    from: { node_id: NULL_ID, conn_id: NULL_ID },
                    ttl: 1,
                    payload: {
                        // whatever minimal fields are needed
                        token: loginToken
                    }
                };
                wsActor.send(JSON.stringify(authMsg));
            } else if (msg.type === 'control' && msg.msg_type === 'auth.ok') {
                assert.ok(msg.payload.node_id);
                assert.ok(msg.payload.conn_id);

                nodeId = msg.payload.node_id;
                connId = msg.payload.conn_id;

                done();
            }
        });

        wsActor.on('error', (err) => {
            done(err);
        });
    });

    it('should send a direct message to itself and receive it', function(done) {
        this.timeout(3000);

        const directMsg = {
            type: 'direct',
            msg_id: uuid.v4(),
            from: { node_id: nodeId, conn_id: connId },
            msg_type: 'test.direct',
            payload: { hello: 'self-test' },
            ttl: 5,
            to: { node_id: nodeId, conn_id: connId }
        };

        wsActor.send(JSON.stringify(directMsg));

        wsActor.once('message', (data) => {
            const msg = JSON.parse(data.toString());

            assert.strictEqual(msg.type, 'direct');
            assert.strictEqual(msg.msg_type, 'test.direct');
            assert.deepStrictEqual(msg.payload, { hello: 'self-test' });

            done();
        });
    });
});
