// testMesh.js
//
// Several nodes in one process, with only the parts that route messages. Links
// between them are queues, so a test can count every packet, and a message that
// goes round forever is noticed instead of hanging the test.

import { randomUUID } from 'node:crypto';
import { NULL_ID, PAN_ENCODING_BINARY, decodePacket } from '@ionzero/pan-util';
import groupManager from '../../actor/groupManager.js';
import { DEFAULTS } from '../../defaults.js';
import { DirectPeers } from './directPeers.js';
import { FloodGroups } from './floodGroups.js';
import { Forwarder } from '../../routing/Forwarder.js';
import { PendingReplies } from '../../routing/PendingReplies.js';
import { RouteQueue } from '../../routing/RouteQueue.js';
import { RoutingHost } from '../../routing/RoutingHost.js';
import { SeenMessages } from '../../routing/SeenMessages.js';
import { QueueBudget } from '../../utils/QueueBudget.js';
import { initializeLogger } from '../../utils/log.js';

// Lost packets are normal in these tests, and the node logs each one.
initializeLogger({ log_level: 'error' });

// Has the same form as Sealer, but does not encrypt anything. So these tests
// need no keys. Sealing itself has tests of its own.
class OpenSealer {
    async seal(packet) {
        return {
            ...packet,
            type: 'sealed',
            from: { node_id: packet.from.node_id, conn_id: NULL_ID },
            to: { node_id: packet.to.node_id, key_id: NULL_ID },
            payload: Buffer.from(JSON.stringify({ ...packet, payload: [...packet.payload] }))
        };
    }

    async open(sealed) {
        const packet = JSON.parse(Buffer.from(sealed.payload).toString());
        return { ...packet, payload: Uint8Array.from(packet.payload) };
    }
}

export class TestMesh {
    packetCount = 0;
    maxPackets = 10000;
    #queue = [];

    /**
     * `options` can hold NodePlugin, GroupPlugin, maxTtl and maxSeen. For a
     * plugin that needs more than `host`, use createNodePlugin(host) or
     * createGroupPlugin(host).
     */
    async addNode(options = {}) {
        const { NodePlugin = DirectPeers, GroupPlugin = FloodGroups, nodeId = randomUUID() } = options;
        const actors = new Map();
        const routing = new RoutingHost({
            nodeId,
            createNodePlugin: options.createNodePlugin ?? ((host) => new NodePlugin(host)),
            createGroupPlugin: options.createGroupPlugin ?? ((host) => new GroupPlugin(host))
        });
        const groups = await groupManager.initialize(DEFAULTS.group_manager, {
            onInterestStarted: (groupId) => routing.localInterestStarted(groupId),
            onInterestEnded: (groupId) => routing.localInterestEnded(groupId)
        });
        const forwarder = new Forwarder({
            nodeId,
            routing,
            actorRegistry: { getActor: (connId) => actors.get(connId) },
            groupManager: groups,
            routeQueue: new RouteQueue({
                limits: { restart_window: 10, max_waiting_bytes: 1000000, ...options.limits },
                budget: new QueueBudget(DEFAULTS.queues),
                ...options.routeQueueClock
            }),
            sealer: options.sealer ?? new OpenSealer(),
            seenMessages: new SeenMessages({ keepSeconds: 300, maxCount: options.maxSeen ?? 1000 }),
            maxTtl: options.maxTtl ?? 32,
            pendingReplies: new PendingReplies({ keepSeconds: 60, maxCount: 1000 }),
            mayPingRemotely: options.mayPingRemotely ?? (() => false),
            acceptFromOutside: options.acceptFromOutside ?? 'network'
        });
        return { nodeId, actors, routing, groups, forwarder };
    }

    /** Connects two nodes. Returns the link that the first one has. */
    connect(nodeA, nodeB) {
        const linkAtA = this.#makeLink(nodeB);
        const linkAtB = this.#makeLink(nodeA);
        // What is sent into one end comes out at the other.
        linkAtA.otherEnd = linkAtB;
        linkAtB.otherEnd = linkAtA;

        // As in the handshake, one node offers and the other one chooses.
        const protocols = nodeB.routing.chooseFrom(nodeA.routing.getOffer());
        linkAtA.protocols = protocols;
        linkAtB.protocols = protocols;

        nodeA.routing.peerConnected(linkAtA);
        nodeB.routing.peerConnected(linkAtB);
        return linkAtA;
    }

    /** Breaks a connection. Packets that are on their way are lost. */
    disconnect(link) {
        for (const end of [link, link.otherEnd]) {
            end.isConnected = false;
            end.isEnded = true;
            // The other end of a link belongs to the node that this end leads to.
            end.otherEnd.remoteNode.routing.peerDisconnected(end);
        }
    }

    #makeLink(remoteNode) {
        const link = {
            remoteNode,
            remoteNodeId: remoteNode.nodeId,
            isConnected: true,
            isOpen: () => link.isConnected,
            send: (bytes) => this.#queue.push({ link, bytes }),
            sendUrgent: (bytes) => link.send(bytes)
        };
        return link;
    }

    /** Adds an actor that keeps what it receives. It can join one group. */
    addActor(node, groupId, messageTypes) {
        const actor = {
            id: randomUUID(),
            node,
            received: [],
            errors: [],
            notices: [],
            isConnected: true,
            send: (packet, onDropped) => {
                if (actor.isConnected) {
                    actor.received.push(packet);
                } else {
                    onDropped?.('no_actor');
                }
            },
            sendControl: ({ payload }) => {
                if (payload.msg_type === 'error') {
                    actor.errors.push(payload.error_type);
                } else {
                    actor.notices.push(payload);
                }
            }
        };
        node.actors.set(actor.id, actor);
        if (groupId) {
            node.groups.joinGroup(actor.id, groupId, messageTypes);
        }
        return actor;
    }

    /** Sends a packet as an actor, and lets it go all the way. */
    async send(actor, packet) {
        const complete = {
            version: PAN_ENCODING_BINARY,
            ttl: 8,
            flags: 0,
            spread: 0,
            msg_id: randomUUID(),
            payload: new Uint8Array([1, 2, 3]),
            ...packet,
            from: { node_id: actor.node.nodeId, conn_id: actor.id }
        };
        await this.handle(actor.node, complete, { actor });
        await this.deliverAll();
    }

    async handle(node, packet, source) {
        if (packet.type === 'broadcast') {
            node.forwarder.handleGroupPacket(packet, source);
        } else if (packet.type === 'direct') {
            node.forwarder.handleDirectPacket(packet, source);
        } else if (packet.type === 'sealed') {
            node.forwarder.handleSealedPacket(packet, source);
        } else if (packet.type === 'routing') {
            await node.routing.handleRoutingMessage(source.link, packet.payload);
        } else {
            node.forwarder.handleNodePacket(packet, source);
        }
    }

    /** Delivers packets between nodes until there are none left. */
    async deliverAll() {
        await letPromisesFinish();

        while (this.#queue.length > 0) {
            this.packetCount++;
            if (this.packetCount > this.maxPackets) {
                throw new Error('A packet seems to go round forever');
            }

            const { link, bytes } = this.#queue.shift();
            if (link.isConnected) {
                await this.handle(link.remoteNode, decodePacket(bytes), { link: link.otherEnd });
            }
            if (this.#queue.length === 0) {
                await letPromisesFinish();
            }
        }
    }
}

// Plugins send some things a moment later. This waits until they have.
const letPromisesFinish = () => new Promise((resolve) => setImmediate(resolve));
