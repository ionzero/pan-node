import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSON5 from 'json5';
import { prepareConfig, ConfigError } from '../config.js';
import { makeConfig } from './helpers/testNode.js';

const SUPER_ACTOR = 'urn:vouchsafe:super.abc';

describe('Configuration', () => {
    let directory;
    let config;

    beforeEach(async () => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-config-test-'));
        config = await makeConfig();
    });

    afterEach(() => fs.rmSync(directory, { recursive: true }));

    function writeFile(name, content) {
        fs.writeFileSync(path.join(directory, name), content);
        return name;
    }

    function assertProblem(pattern) {
        assert.throws(() => prepareConfig(config, directory), (error) => {
            assert.ok(error instanceof ConfigError, error.stack);
            assert.match(error.message, pattern);
            return true;
        });
    }

    it('accepts a valid configuration and does not change the original', () => {
        const copy = structuredClone(config);
        prepareConfig(config, directory);
        assert.deepEqual(config, copy);
    });

    it('finds files relative to the given directory', () => {
        fs.copyFileSync(config.identity.identity_file, path.join(directory, 'me.json'));
        config.identity = { identity_file: 'me.json' };

        const prepared = prepareConfig(config, directory);
        assert.equal(prepared.identity.identity_file, path.join(directory, 'me.json'));
    });

    it('accepts the example configuration once its identity file exists', () => {
        fs.copyFileSync(config.identity.identity_file, path.join(directory, 'node_identity.json'));
        const example = fs.readFileSync(new URL('../config.json5.example', import.meta.url), 'utf8');
        assert.doesNotThrow(() => prepareConfig(JSON5.parse(example), directory));
    });

    it('reports every problem at once', () => {
        config.actor_server.port = 'x';
        config.peer_server.port = 0;
        assert.throws(() => prepareConfig(config, directory), (error) => error.problems.length === 2);
    });

    it('rejects something that is not an object', () => {
        assert.throws(() => prepareConfig(null, directory), ConfigError);
    });

    const brokenConfigs = [
        ['a missing identity', /identity.identity_file is missing/, () => { delete config.identity; }],
        ['an identity in its old place', /actor_server.identity has moved/, () => { config.actor_server.identity = {}; }],
        ['another section that is gone', /switch_plane is no longer used/, () => { config.switch_plane = {}; }],
        ['a section that is gone', /peer_router is no longer used/, () => { config.peer_router = {}; }],
        ['a certificate without its key', /must be given together/, () => { config.tls = { cert_file: 'x.pem' }; }],
        ['hostnames that are not a list', /tls.hostnames must be a list/, () => { config.tls = { hostnames: 'a.example' }; }],
        ['the old name of accept_from', /trusted_identities is now called accept_from/, () => {
            config.peer_server.peering = { trusted_identities: [] };
        }],
        ['the old name of connect_to', /outbound_peers is now called connect_to/, () => {
            config.peer_server.peering = { outbound_peers: [] };
        }],
        ['an outbound peer without its URN', /connect_to\[0\].urn/, () => {
            config.peer_server.peering = { connect_to: [{ url: 'wss://example.org' }] };
        }],
        ['an unknown section', /actor_sever is not a known section/, () => { config.actor_sever = {}; }],
        ['a section that is not an object', /logging must be an object/, () => { config.logging = 'debug'; }],
        ['an unknown log level', /log_level must be one of/, () => { config.logging = { log_level: 'loud' }; }],
        ['a port that is too high', /port must be a number/, () => { config.peer_server.port = 65536; }],
        ['one port for both servers', /must be different/, () => { config.peer_server.port = config.actor_server.port; }],
        ['an outbound peer that is not a WebSocket URL', /connect_to\[0\].url/, () => {
            config.peer_server.peering = { connect_to: [{ url: 'http://example.org' }] };
        }],
        ['a trusted peer without a URN', /accept_from\[0\].urn/, () => {
            config.peer_server.peering = { accept_from: [{ urn: 'someone' }] };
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
            config.actor_server.allow_remote_ping = 'yes';
        }],
        ['a permission to ping for someone without a URN', /allow_remote_ping must be/, () => {
            config.actor_server.allow_remote_ping = ['alice'];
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
            config.peer_server.peering = { ask_superactor: true };
        }],
        ['questions about actors that nobody can answer', /none in superactors.allowed has the purpose/, () => {
            config.actor_auth_manager = { order: ['ask'], methods: { ask: { type: 'superactor' } } };
        }],
        ['a limit of zero', /max_groups must be a number above 0/, () => { config.group_manager = { max_groups: 0 }; }],
        ['an unknown auth method type', /methods.local.type must be one of/, () => {
            config.actor_auth_manager.methods.local.type = 'magic';
        }],
        ['trusted actors only, without a list of them', /trusted_actors_config_file must name an existing file/, () => {
            config.actor_auth_manager.methods.local = { type: 'local', trusted_actors_config_file: 'missing.json' };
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
            config.identity = { identity_file: writeFile('identity.json', content) };
        }

        it('rejects one that does not exist', () => {
            config.identity = { identity_file: 'missing.json' };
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
            assert.throws(() => prepareConfig(config, directory), (error) => !error.message.includes('secret'));
        });
    });
});
