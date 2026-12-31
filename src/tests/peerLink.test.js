// The connection to one peer, when it is slow and when it is lost.

import assert from 'node:assert/strict';
import { DEFAULTS } from '../defaults.js';
import { randomUUID } from 'node:crypto';
import panCore from '../panCore.js';
import peerRegistry from '../node/peerRegistry.js';
import WsPeerLink from '../node/network/links/wsPeerLink.js';
import { RoutingHost } from '../routing/RoutingHost.js';
import { GroupRoutingPlugin } from '../routing/RoutingPlugin.js';
import { QueueBudget } from '../utils/QueueBudget.js';
import { DirectPeers } from './helpers/directPeers.js';

describe('The link to a peer', () => {
    const originalUse = panCore.use;
    let events;
    let socket;
    let link;
    let registry;

    beforeEach(async () => {
        events = [];
        // It takes one message, and then nothing more.
        socket = {
            OPEN: 1,
            readyState: 1,
            bufferedAmount: 0,
            sent: [],
            send: (bytes) => {
                socket.sent.push(bytes);
                socket.bufferedAmount += bytes.length;
            },
            close: () => {},
            terminate: () => events.push('terminated')
        };
        link = new WsPeerLink({
            ws: socket,
            role: 'outbound',
            remoteUrn: 'urn:vouchsafe:peer.x',
            remoteNodeId: randomUUID(),
            protocols: { node: null, group: null },
            limits: { max_queue_bytes: 100000 },
            budget: new QueueBudget({ ...DEFAULTS.queues, max_in_socket_bytes: 1, max_urgent_bytes: 50 })
        });

        panCore.use = () => ({ peerDisconnected: () => events.push('routing knows') });
        registry = await peerRegistry.initialize({});
        registry.addPeer(link);
    });

    afterEach(() => {
        panCore.use = originalUse;
    });

    it('gives back what is waiting when it is lost, once routing knows', () => {
        link.send(new Uint8Array(10));
        link.send(new Uint8Array(10), (reason) => events.push(reason));
        registry.removePeer(link);
        assert.deepEqual(events, ['routing knows', 'link_lost']);
        assert.equal(link.isEnded, true);
    });

    it('keeps messages while the socket is closing', () => {
        socket.readyState = 2;
        link.send(new Uint8Array(10), (reason) => events.push(reason));
        assert.deepEqual(events, []);
        registry.removePeer(link);
        assert.deepEqual(events, ['routing knows', 'link_lost']);
    });

    it('is closed when the peer does not even take routing messages', () => {
        for (let i = 0; i < 8; i++) {
            link.sendUrgent(new Uint8Array(10));
        }
        assert.deepEqual(events, ['terminated']);
    });

    it('is not used any more once it is lost, even if a plugin says so', () => {
        const host = new RoutingHost({
            nodeId: randomUUID(),
            createNodePlugin: (options) => new DirectPeers(options),
            createGroupPlugin: (options) => new GroupRoutingPlugin(options)
        });
        host.peerConnected(link);
        assert.equal(host.connectionForNode(link.remoteNodeId), link);
        socket.readyState = 2;
        assert.equal(host.connectionForNode(link.remoteNodeId), link);
        link.end();
        assert.equal(host.connectionForNode(link.remoteNodeId), null);
    });
});
