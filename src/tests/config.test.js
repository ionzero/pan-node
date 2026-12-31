import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSON5 from 'json5';
import { prepareConfig, ConfigError } from '../config.js';
import { makeConfig } from './helpers/testNode.js';
import { DEFAULTS } from '../defaults.js';

const SUPER_ACTOR = 'urn:vouchsafe:super.abc';
const NODE_ID = '3d0f3c1e-5e0b-4b43-9a55-0d6a4f1c2b7e';

describe('Configuration', () => {
    let directory;
    let config;
    let actors;
    let peers;

    beforeEach(async () => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-config-test-'));
        config = { ...await makeConfig(), actors_file: 'actors.json5', peers_file: 'peers.json5' };
        actors = { allow_anyone: true };
        peers = { known: [{ node_id: NODE_ID, urns: ['urn:vouchsafe:b.abc'] }] };
    });

    function prepare() {
        writeFile('actors.json5', JSON.stringify(actors));
        writeFile('peers.json5', JSON.stringify(peers));
        return prepareConfig(config, directory);
    }

    afterEach(() => fs.rmSync(directory, { recursive: true }));

    function writeFile(name, content) {
        fs.writeFileSync(path.join(directory, name), content);
        return name;
    }

    function assertProblem(pattern) {
        assert.throws(prepare, (error) => {
            assert.ok(error instanceof ConfigError, error.stack);
            assert.match(error.message, pattern);
            return true;
        });
    }

    it('accepts a valid configuration and does not change the original', () => {
        const copy = structuredClone(config);
        prepare();
        assert.deepEqual(config, copy);
    });

    it('finds files relative to the given directory', () => {
        fs.copyFileSync(config.identity.peer_identity_file, path.join(directory, 'me.json'));
        config.identity.peer_identity_file = 'me.json';

        const prepared = prepare();
        assert.equal(prepared.identity.peer_identity_file, path.join(directory, 'me.json'));
    });

    it('accepts the example files once there are identities and a node ID', () => {
        const readExample = (name) => fs.readFileSync(new URL(`../${name}.example`, import.meta.url), 'utf8');
        for (const name of ['peer_identity.json', 'actor_identity.json']) {
            fs.copyFileSync(config.identity.peer_identity_file, path.join(directory, name));
        }
        writeFile('actors.json5', readExample('actors.json5'));
        writeFile('peers.json5', readExample('peers.json5'));
        const example = JSON5.parse(readExample('config.json5'));
        example.identity.node_id = NODE_ID;

        // The example shows every default, so there must be no difference.
        const { identity, tls, actors_file: a, peers_file: b, ...settings } = prepareConfig(example, directory);
        assert.deepEqual(settings, { ...DEFAULTS });
    });

    it('needs no list of peers', () => {
        delete config.peers_file;
        assert.deepEqual(prepare().peers, DEFAULTS.peers);
    });

    it('fills in the defaults, also inside a section that was given', () => {
        config.actor_server.spam_protection = { message_limit: 7 };
        const { actor_server: section } = prepare();
        assert.equal(section.ping_interval, DEFAULTS.actor_server.ping_interval);
        assert.deepEqual(section.spam_protection, { ...DEFAULTS.actor_server.spam_protection, message_limit: 7 });
        assert.equal(section.port, config.actor_server.port);
    });

    it('reports every problem at once', () => {
        config.actor_server.port = 'x';
        config.peer_server.port = 0;
        assert.throws(prepare, (error) => error.problems.length === 2);
    });

    it('rejects something that is not an object', () => {
        assert.throws(() => prepareConfig(null, directory), ConfigError);
    });

    const brokenConfigs = [
        ['a missing identity', /output peer_identity.json[^]*output actor_identity.json/, () => {
            delete config.identity;
        }],
        ['the one identity file of earlier versions', /identity_file is now two settings/, () => {
            config.identity.identity_file = 'x.json';
        }],
        ['a missing node ID, and offers one', /node_id must be a UUID. Here is a new one that you can use: [0-9a-f-]{36}/, () => {
            delete config.identity.node_id;
        }],
        ['a node ID that is no UUID', /node_id must be a UUID/, () => { config.identity.node_id = 'node-1'; }],
        ['a node without a list of actors', /actors_file is missing/, () => { delete config.actors_file; }],
        ['a file that does not exist', /peers_file: cannot read .*ENOENT/, () => { config.peers_file = 'nobody.json5'; }],
        ['a file name that is none', /actors_file must be a file name/, () => { config.actors_file = 5; }],
        ['actors that are not a list', /actors.allowed must be a list/, () => { actors.allowed = 'alice'; }],
        ['a misspelled setting for actors', /actors.allow_anybody is not a known setting/, () => {
            actors = { allow_anybody: true };
        }],
        ['allow_anyone as text', /actors.allow_anyone must be true or false/, () => { actors.allow_anyone = 'false'; }],
        ['an identity in its old place', /actor_server.identity has moved/, () => { config.actor_server.identity = {}; }],
        ['another section that is gone', /switch_plane is no longer used/, () => { config.switch_plane = {}; }],
        ['a section that is gone', /peer_router is no longer used/, () => { config.peer_router = {}; }],
        ['a certificate without its key', /must be given together/, () => { config.tls = { cert_file: 'x.pem' }; }],
        ['hostnames that are not a list', /tls.hostnames must be a list/, () => { config.tls = { hostnames: 'a.example' }; }],
        ['a peer without a URN', /peers.known\[0\].urns must be a list with at least one/, () => {
            peers.known[0].urns = [];
        }],
        ['a peer without a node ID', /peers.known\[0\].node_id must be/, () => { delete peers.known[0].node_id; }],
        ['a peer that is listed twice', /peers.known\[1\].node_id is in the list twice/, () => {
            peers.known.push({ node_id: NODE_ID.toUpperCase(), urns: ['urn:vouchsafe:c.abc'] });
        }],
        ['a peer that is no object', /peers.known\[1\] must be an object/, () => { peers.known.push(null); }],
        ['a misspelled setting of a peer', /peers.known\[0\].conect_address is not a known setting/, () => {
            peers.known[0].conect_address = 'ws://localhost';
        }],
        ['the lists of peers in their old place', /peer_server.peering is gone/, () => {
            config.peer_server.peering = {};
        }],
        ['an unknown section', /actor_sever is not a known section/, () => { config.actor_sever = {}; }],
        ['a section that is not an object', /logging must be an object/, () => { config.logging = 'debug'; }],
        ['an unknown log level', /log_level must be one of/, () => { config.logging = { log_level: 'loud' }; }],
        ['a port that is too high', /port must be a number/, () => { config.peer_server.port = 65536; }],
        ['one port for both servers', /must be different/, () => { config.peer_server.port = config.actor_server.port; }],
        ['an address that is not a WebSocket URL', /peers.known\[0\].connect_address must start with/, () => {
            peers.known[0].connect_address = 'http://example.org';
        }],
        ['a node to connect to that is not in the list', /connect_to\[0\] is not in the list of known nodes/, () => {
            config.peer_server.connect_to = [SUPER_ACTOR];
        }],
        ['a node to connect to without an address', /connect_to\[0\] has no connect_address/, () => {
            config.peer_server.connect_to = [NODE_ID.toUpperCase()];
        }],
        ['a list of nodes to connect to that is none', /connect_to must be a list/, () => {
            config.peer_server.connect_to = NODE_ID;
        }],
        ['a credential that is no token', /connect_to\[0\].credential must be/, () => {
            config.peer_server.connect_to = [{ node_id: NODE_ID, credential: 5 }];
        }],
        ['a misspelled setting for a connection', /connect_to\[0\].adress is not a known setting/, () => {
            config.peer_server.connect_to = [{ node_id: NODE_ID, adress: 'ws://localhost' }];
        }],
        ['a node to accept that is not in the list', /accept_from\[1\] is not in the list of known nodes/, () => {
            config.peer_server.accept_from = [NODE_ID, 'bob'];
        }],
        ['the node itself as its own peer', /accept_from\[0\] is this node itself/, () => {
            config.peer_server.accept_from = [config.identity.node_id];
        }],
        ['a word that means nothing', /accept_from must be a list of node IDs, or 'known'/, () => {
            config.peer_server.accept_from = 'everyone';
        }],
        ['a limit that is not a number', /spam_protection.message_limit must be a number/, () => {
            config.actor_server.spam_protection = { message_limit: 'lots' };
        }],
        ['a silence_timeout that leaves no time to answer', /silence_timeout must be longer than/, () => {
            config.actor_server.silence_timeout = 20;
        }],
        ['a time that is too long for a timer', /key_lifetime must be at most/, () => {
            config.node_keys = { key_lifetime: 30 * 24 * 3600 };
        }],
        ['a permission to ping that is neither yes, no nor a list', /allow_remote_ping must be/, () => {
            actors.allow_remote_ping = 'yes';
        }],
        ['a permission to ping for someone without a URN', /allow_remote_ping must be/, () => {
            actors.allow_remote_ping = ['alice'];
        }],
        ['a section of an earlier version for special actors', /special_actor_registry had no settings/, () => {
            config.special_actor_registry = {};
        }],
        ['a SuperActor without a URN', /superactors.allowed\[0\].urn must be/, () => {
            config.superactors = { allowed: [{ purposes: [] }] };
        }],
        ['a SuperActor that is listed twice', /superactors.allowed\[1\].urn is in the list twice/, () => {
            const entry = { urn: SUPER_ACTOR, purposes: [] };
            config.superactors = { allowed: [entry, entry] };
        }],
        ['a purpose that Vouchsafe does not allow', /superactors.allowed\[0\].purposes must be/, () => {
            config.superactors = { allowed: [{ urn: SUPER_ACTOR, purposes: ['pan-node/peers'] }] };
        }],
        ['an unknown setting for messages from outside', /accept_from_outside must be one of/, () => {
            config.superactors = { accept_from_outside: 'everyone' };
        }],
        ['a TTL for the control group that is no number', /control_group_max_ttl must be/, () => {
            config.superactors = { control_group_max_ttl: '1' };
        }],
        ['SuperActors on a port and a socket at once', /either a port or a socket_file/, () => {
            config.superactors = { listen: { port: 5296, socket_file: 'x.sock' } };
        }],
        ['a host for SuperActors without a port', /superactors.listen.host/, () => {
            config.superactors = { listen: { host: '0.0.0.0', socket_file: 'x.sock' } };
        }],
        ['the port of actors for SuperActors', /superactors.listen.port must be different/, () => {
            config.superactors = { listen: { port: config.actor_server.port } };
        }],
        ['questions about peers that nobody can answer', /none in superactors.allowed has the purpose/, () => {
            config.peer_server.ask_superactor = true;
        }],
        ['questions about actors that nobody can answer', /none in superactors.allowed has the purpose/, () => {
            actors.ask_superactor = true;
        }],
        ['a queue below zero', /max_queue_bytes must be 0 or a number above 0/, () => {
            config.actor_server.max_queue_bytes = -1;
        }],
        ['a restart window that is no number', /restart_window must be 0 or/, () => {
            config.routing = { restart_window: '10' };
        }],
        ['a socket that gets nothing', /max_in_socket_bytes must be a number above 0/, () => {
            config.queues = { max_in_socket_bytes: 0 };
        }],
        ['a silence that is shorter than the default for peers', /peer_server.silence_timeout must be longer/, () => {
            config.peer_server.silence_timeout = 10;
        }],
        ['a limit of zero', /max_groups must be a number above 0/, () => { config.group_manager = { max_groups: 0 }; }],
        ['the rules for actors in their old place', /actor_auth_manager is now a file of its own/, () => {
            config.actor_auth_manager = {};
        }]
    ];

    for (const [description, message, breakConfig] of brokenConfigs) {
        it(`rejects ${description}`, () => {
            breakConfig();
            assertProblem(message);
        });
    }

    describe('identity files', () => {
        function useIdentityFile(content) {
            config.identity.peer_identity_file = writeFile('identity.json', content);
        }

        it('rejects one that does not exist', () => {
            config.identity.actor_identity_file = 'missing.json';
            assertProblem(/ENOENT/);
        });

        it('rejects one that is not an identity', () => {
            useIdentityFile('{}');
            assertProblem(/is not a Vouchsafe identity/);
        });

        it('explains that encrypted ones are not supported yet', () => {
            useIdentityFile('{ "urn": "urn:vouchsafe:x", "keypair": { "encryptedPrivateKey": "x" } }');
            assertProblem(/is encrypted/);
        });

        it('never shows the contents of a file it cannot parse', () => {
            useIdentityFile('{ "privateKey": "MC4C-secret" oops');
            assert.throws(prepare, (error) => !error.message.includes('secret'));
        });
    });
});
