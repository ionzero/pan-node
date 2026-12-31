// Settings that change while the node runs (see LiveConfig.js).

import assert from 'node:assert/strict';
import { DEFAULTS, withDefaults } from '../defaults.js';
import { LimitError, LiveConfig } from '../LiveConfig.js';

describe('Live settings', () => {
    let live;

    // As config.js returns them.
    const makeConfig = (given = {}) => withDefaults(DEFAULTS, {
        identity: { node_id: 'x' },
        superactors: { allowed: [{ urn: 'urn:vouchsafe:s.abc', purposes: ['a'] }] },
        ...given
    });

    beforeEach(() => {
        live = new LiveConfig(makeConfig({ logging: { extra: 1 } }));
    });

    describe('from the files', () => {
        it('change inside the objects that the parts of the node hold', () => {
            const { actor_server: section, peers } = live.current;
            const { spam_protection: speedLimits } = section;
            const known = [{ node_id: 'b' }];
            const { changed, waiting } = live.reload(makeConfig({
                actor_server: { max_queue_bytes: 5, spam_protection: { message_limit: 7 } },
                peers: { known }
            }));

            assert.equal(section.max_queue_bytes, 5);
            assert.equal(speedLimits.message_limit, 7);
            assert.deepEqual(peers.known, known);
            assert.equal('extra' in live.current.logging, false);
            assert.deepEqual(changed.sort(), [
                'actor_server.max_queue_bytes',
                'actor_server.spam_protection.message_limit',
                'logging.extra',
                'peers.known'
            ]);
            assert.deepEqual(waiting, []);
        });

        it('change nothing if they are the same', () => {
            assert.deepEqual(live.reload(makeConfig({ logging: { extra: 1 } })), { changed: [], waiting: [] });
        });

        it('wait for a restart if the node uses them only when it starts', () => {
            const { changed, waiting } = live.reload(makeConfig({
                identity: { node_id: 'y' },
                tls: { enabled: false },
                actor_server: { port: 1, ping_interval: 7 },
                peer_server: { port: 2 },
                routing: { max_ttl: 3 },
                superactors: { ...live.current.superactors, listen: { port: 3 }, accept_from_outside: 'peers' },
                logging: { extra: 1 }
            }));
            assert.deepEqual(waiting, [
                'identity', 'tls', 'actor_server.port', 'peer_server.port',
                'superactors.listen', 'superactors.accept_from_outside', 'routing.max_ttl'
            ]);
            assert.deepEqual(changed, ['actor_server.ping_interval']);
            assert.equal(live.current.identity.node_id, 'x');
            assert.equal('tls' in live.current, false);
            assert.equal(live.current.actor_server.port, DEFAULTS.actor_server.port);
            assert.equal(live.current.actor_server.ping_interval, 7);
        });

        it('cannot add the first SuperActor, because nobody is listening for it', () => {
            live = new LiveConfig(makeConfig({ superactors: {} }));
            const { waiting } = live.reload(makeConfig());
            assert.deepEqual(waiting, ['superactors.allowed']);
            assert.deepEqual(live.current.superactors.allowed, []);
        });

        it('are not connected with the ones that are used', () => {
            const next = makeConfig({ peers: { known: [{ node_id: 'b' }] } });
            live.reload(next);
            next.peers.known.push('c');
            assert.equal(live.current.peers.known.length, 1);
        });
    });

    describe('from SuperActors', () => {
        const NAME = 'actor_server.max_queue_bytes';
        const find = (name) => live.describeLimits().find((limit) => limit.name === name);

        it('change limits, and show what the files say', () => {
            live.setLimits({ [NAME]: 5, 'peer_server.spam_protection.message_limit': 9 });
            assert.equal(live.current.actor_server.max_queue_bytes, 5);
            assert.equal(live.current.peer_server.spam_protection.message_limit, 9);
            assert.deepEqual(find(NAME), { name: NAME, value: 5, in_config: DEFAULTS.actor_server.max_queue_bytes });
        });

        it('go back to the files, some or all of them', () => {
            live.setLimits({ [NAME]: 5, 'queues.max_total_bytes': 6 });
            live.resetLimits([NAME]);
            assert.equal(find(NAME).value, DEFAULTS.actor_server.max_queue_bytes);
            assert.equal(find('queues.max_total_bytes').value, 6);
            live.resetLimits();
            assert.ok(live.describeLimits().every(({ value, in_config: inConfig }) => value === inConfig));
        });

        it('end when the files are read again', () => {
            live.setLimits({ [NAME]: 5 });
            const { changed } = live.reload(makeConfig({ logging: { extra: 1 } }));
            assert.deepEqual(changed, [NAME]);
            assert.equal(find(NAME).value, DEFAULTS.actor_server.max_queue_bytes);
        });

        const impossible = {
            'an unknown name': { 'actor_server.max_queue': 5 },
            'something that is no limit': { 'actor_server.allow_reconnect': 0 },
            'who may do what': { 'superactors.allowed': [] },
            'a setting that needs a restart': { 'routing.max_ttl': 5 },
            'a port': { 'actor_server.port': 5 },
            'text': { [NAME]: '5' },
            'nothing': { [NAME]: null },
            'a value that does not fit with another one': { 'actor_server.ping_interval': 90 },
            'a trick with names': { '__proto__.max': 5, 'constructor.max': 5 }
        };
        for (const [description, limits] of Object.entries(impossible)) {
            it(`do not change ${description}, nor anything that came with it`, () => {
                const before = structuredClone(live.current);
                assert.throws(() => live.setLimits({ 'queues.max_total_bytes': 6, ...limits }), LimitError);
                assert.deepEqual(live.current, before);
            });
        }

        it('can change every limit that they are shown', () => {
            const limits = live.describeLimits().map(({ name, value }) => [name, value]);
            live.setLimits(Object.fromEntries(limits));
            assert.ok(limits.length > 50);
            assert.ok(limits.every(([, value]) => typeof value === 'number'));
        });
    });
});
