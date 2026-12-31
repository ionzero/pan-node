// tableMesh.js
//
// A TestMesh whose nodes use the real routing plugins. Time is a
// TestClock, and advertisements are not signed, so that a test can go through
// days of changes in a moment. Signatures have tests of their own.

import { randomUUID } from 'node:crypto';
import { NeighborTables } from '../../routing/plugins/neighborTables/NeighborTables.js';
import { TaggedInterest } from '../../routing/plugins/taggedInterest/TaggedInterest.js';
import { TestClock } from './testClock.js';
import { TestMesh } from './testMesh.js';

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;

const MESSAGE_TYPE = randomUUID();

class UnsignedAdvertisements {
    #known = new Map();

    constructor(nodeId) {
        this.nodeId = nodeId;
        this.announce(1);
    }

    announce(sequence) {
        this.own = { nodeId: this.nodeId, sequence, token: `${this.nodeId}/${sequence}` };
    }

    get(nodeId) {
        return nodeId === this.nodeId ? this.own : this.#known.get(nodeId) ?? null;
    }

    has(nodeId) {
        return this.get(nodeId) !== null;
    }

    async add(token) {
        const [nodeId, sequenceText] = token.split('/');
        const sequence = Number(sequenceText);
        const known = this.#known.get(nodeId);
        if (nodeId === this.nodeId || (known && sequence <= known.sequence)) {
            return null;
        }
        const advertisement = { nodeId, sequence, token };
        this.#known.set(nodeId, advertisement);
        return advertisement;
    }
}

export class TableMesh extends TestMesh {
    clock = new TestClock();

    async addTableNode() {
        const nodeId = randomUUID();
        const advertisements = new UnsignedAdvertisements(nodeId);
        const node = await this.addNode({
            nodeId,
            routeQueueClock: { timers: this.clock, now: () => this.clock.now },
            createNodePlugin: (host) => new NeighborTables(host, { advertisements, timers: this.clock }),
            createGroupPlugin: (host) => new TaggedInterest(host, { timers: this.clock, now: () => this.clock.now })
        });
        node.advertisements = advertisements;
        node.actor = this.addActor(node);
        return node;
    }

    /** Creates nodes, and connects those whose numbers are given in pairs. */
    async build(nodeCount, pairs) {
        const nodes = [];
        for (let i = 0; i < nodeCount; i++) {
            nodes.push(await this.addTableNode());
        }
        const links = pairs.map(([a, b]) => this.connect(nodes[a], nodes[b]));
        await this.deliverAll();
        return { nodes, links };
    }

    async pass(milliseconds) {
        await this.deliverAll();
        await this.clock.advance(milliseconds, () => this.deliverAll());
    }

    /** Sends a direct message. Returns whether it arrived. */
    async canReach(from, to) {
        const before = to.actor.received.length;
        await this.send(from.actor, {
            type: 'direct',
            ttl: 32,
            to: { node_id: to.nodeId, conn_id: to.actor.id }
        });
        return to.actor.received.length === before + 1;
    }

    /** Lets the actor of a node receive from a group. */
    join(node, groupId) {
        node.groups.joinGroup(node.actor.id, groupId, [MESSAGE_TYPE]);
    }

    leave(node, groupId) {
        node.groups.leaveGroup(node.actor.id, groupId);
    }

    /**
     * Sends to a group from an actor that only sends, on any node. Returns the
     * nodes whose actor received the message.
     */
    async sendToGroup(node, groupId, nodes) {
        node.sender ??= this.addActor(node);
        node.groups.joinGroup(node.sender.id, groupId, []);

        const before = nodes.map(({ actor }) => actor.received.length);
        await this.send(node.sender, {
            type: 'broadcast',
            ttl: 32,
            to: { group_id: groupId, message_type: MESSAGE_TYPE }
        });
        return nodes.filter(({ actor }, index) => actor.received.length > before[index]);
    }
}
