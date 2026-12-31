// Which nodes we accept, dial and believe (see PeerList.js).

import assert from 'node:assert/strict';
import { PeerList, PeerListError } from '../node/PeerList.js';

const OWN_ID = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const URN = 'urn:vouchsafe:b.abc';
const NEXT_URN = 'urn:vouchsafe:b-next.abc';
const STRANGER = 'urn:vouchsafe:stranger.abc';

describe('The list of peers', () => {
    let peers;
    let config;
    let links;
    let events;
    let list;

    // For short, a test gives the list of nodes with `accept` and `connect` in it.
    // Really, those are in config.json5.
    const describeNodes = (nodes) => {
        peers.known = nodes.map(({ accept, connect, ...peer }) => ({ ...peer, connect_address: connect ?? 'ws://unused' }));
        config.accept_from = nodes.filter(({ accept }) => accept).map(({ node_id: nodeId }) => nodeId);
        config.connect_to = nodes.filter(({ connect }) => connect).map(({ node_id: nodeId }) => nodeId);
    };

    const create = (nodes, settings = {}) => {
        describeNodes(nodes);
        Object.assign(config, settings);
        list = new PeerList({
            ownNodeId: OWN_ID,
            peers,
            config,
            createDialer: (entry) => ({
                start: () => events.push(`dial ${entry.url}`),
                stop: () => events.push(`stop ${entry.nodeId === B ? 'b' : 'c'}`)
            }),
            getLinks: () => links,
            getLink: (nodeId) => links.find(({ remoteNodeId }) => remoteNodeId === nodeId),
            disconnect: ({ remoteUrn }) => events.push(`disconnect ${remoteUrn}`),
            onPairingsChanged: () => events.push('changed')
        });
        list.start();
    };
    const change = (nodes) => {
        events.length = 0;
        describeNodes(nodes);
        list.update();
    };
    const connect = (nodeId, urn) => links.push({ remoteNodeId: nodeId, remoteUrn: urn });

    beforeEach(() => {
        peers = {};
        config = { max_added_peers: 10, only_known_nodes: false };
        links = [];
        events = [];
    });

    describe('accepts', () => {
        it('only the right URN for a node', () => {
            create([{ node_id: B.toUpperCase(), urns: [URN, NEXT_URN], accept: true }]);
            assert.equal(list.isAccepted(B, URN), true);
            assert.equal(list.isAccepted(B, NEXT_URN), true);
            assert.equal(list.isAccepted(B, STRANGER), false);
            assert.equal(list.isAccepted(C, URN), false);
        });

        it('nobody who is only known', () => {
            create([{ node_id: B, urns: [URN] }]);
            assert.equal(list.isAccepted(B, URN), false);
        });

        it('every known node, if the operator says so', () => {
            create([{ node_id: B, urns: [URN] }], { accept_from: 'known' });
            assert.equal(list.isAccepted(B, URN), true);
            assert.equal(list.isAccepted(B, STRANGER), false);
            assert.equal(list.isAccepted(C, URN), false);
        });

        it('nobody because of its own entry, which it does not dial either', () => {
            create([{ node_id: OWN_ID, urns: [URN], accept: true, connect: 'ws://me' }]);
            assert.equal(list.isAccepted(OWN_ID, URN), false);
            assert.deepEqual(events, []);
        });
    });

    describe('leaves open', () => {
        it('whether a node may connect that nobody knows, or that is known with this URN', () => {
            create([{ node_id: B, urns: [URN] }]);
            assert.equal(list.isUndecided(C, STRANGER), true);
            assert.equal(list.isUndecided(B, URN), true);
        });

        it('but not if it claims to be a node that has another URN', () => {
            create([{ node_id: B, urns: [URN] }]);
            assert.equal(list.isUndecided(B, STRANGER), false);
            // This one was let in by a SuperActor, and is here now.
            connect(C, URN);
            assert.equal(list.isUndecided(C, STRANGER), false);
        });
    });

    describe('believes what others say about', () => {
        it('a known node only with the right URN', () => {
            create([{ node_id: B, urns: [URN] }]);
            assert.equal(list.mayBelieve(B, URN), true);
            assert.equal(list.mayBelieve(B, STRANGER), false);
        });

        it('a connected node only with the URN that it has proved', () => {
            create([]);
            connect(B, URN);
            assert.equal(list.mayBelieve(B, URN), true);
            assert.equal(list.mayBelieve(B, STRANGER), false);
        });

        it('other nodes, unless the operator wants only known ones', () => {
            create([{ node_id: B, urns: [URN] }]);
            assert.equal(list.mayBelieve(C, STRANGER), true);
            config.only_known_nodes = true;
            assert.equal(list.mayBelieve(C, STRANGER), false);
            assert.equal(list.mayBelieve(B, URN), true);
        });
    });

    describe('when the file changes', () => {
        const entry = { node_id: B, urns: [URN], accept: true };

        it('keeps a connection as long as anything allows it', () => {
            create([entry]);
            connect(B, URN);
            change([{ ...entry, urns: [NEXT_URN, URN], accept: false, connect: 'ws://b' }]);
            assert.deepEqual(events, ['dial ws://b', 'changed']);
            // Dialing ends, but the connection may stay, whoever made it.
            change([entry]);
            assert.deepEqual(events, ['stop b', 'changed']);
        });

        it('shows a node what the operator has for it, and nothing to others', () => {
            const shown = [];
            create([{ node_id: B, urns: [URN], connect: 'ws://b' }, { node_id: C, urns: [URN], connect: 'ws://c' }]);
            list.options.createDialer = (entry) => ({
                start: () => shown.push([entry.url, entry.credential, entry.tokens]), stop: () => {}
            });
            config.connect_to = [];
            list.update();
            config.connect_to = [{ node_id: B.toUpperCase(), credential: 'ticket', tokens: ['vouch'] }, C];
            list.update();
            assert.deepEqual(shown, [['ws://b', 'ticket', ['vouch']], ['ws://c', undefined, undefined]]);
        });

        it('keeps dialing when only the address or the URNs change', () => {
            create([{ ...entry, connect: 'ws://b' }]);
            change([{ ...entry, urns: [NEXT_URN], connect: 'ws://new' }]);
            assert.deepEqual(events, ['changed']);
            assert.equal(list.describe()[0].url, 'ws://new');
        });

        const reasons = {
            'that was removed': [],
            'whose URN is no longer in the list': [{ ...entry, urns: [NEXT_URN] }],
            'that we are only supposed to know': [{ node_id: B, urns: [URN] }]
        };
        for (const [description, known] of Object.entries(reasons)) {
            it(`disconnects a node ${description}`, () => {
                create([entry]);
                connect(B, URN);
                change(known);
                assert.deepEqual(events, [`disconnect ${URN}`, 'changed']);
            });
        }

        it('keeps nodes that SuperActors have added or let in', () => {
            create([entry]);
            list.accept(C, [STRANGER], null);
            connect(C, STRANGER);
            connect('00000000-0000-4000-8000-00000000000d', STRANGER);
            change([entry]);
            assert.deepEqual(events, ['changed']);
        });

        it('disconnects one with another URN than the file says now, whoever let it in', () => {
            create([]);
            connect(B, STRANGER);
            change([entry]);
            assert.deepEqual(events, [`disconnect ${STRANGER}`, 'changed']);
        });
    });

    describe('for SuperActors', () => {
        const declined = (reason) => (error) => error instanceof PeerListError && error.reason === reason;

        it('does not add a URN to a node in the file', () => {
            create([{ node_id: B, urns: [URN] }]);
            assert.throws(() => list.accept(B, [URN, STRANGER], null), declined('set_by_config'));
            assert.throws(() => list.connect(B, [STRANGER], 'ws://b'), declined('set_by_config'));
            assert.equal(list.mayBelieve(B, STRANGER), false);
            // But it can let the right one in.
            list.accept(B, [URN], null);
            assert.equal(list.isAccepted(B, URN), true);
        });

        it('forgets the pairing with the time limit', () => {
            create([], { only_known_nodes: true });
            list.accept(B, [URN], 10, 0);
            assert.equal(list.isAccepted(B, URN, 9000), true);
            assert.equal(list.isAccepted(B, URN, 10001), false);
            assert.equal(list.mayBelieve(B, URN), false);
        });

        it('follows a limit that changes', () => {
            create([]);
            config.max_added_peers = 1;
            list.accept(B, [URN], null);
            assert.throws(() => list.accept(C, [URN], null), declined('limit_reached'));
        });
    });
});
