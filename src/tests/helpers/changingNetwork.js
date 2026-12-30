// changingNetwork.js
//
// A random network in which connections and nodes keep failing and coming back,
// and actors keep joining and leaving a group.

import { randomUUID } from 'node:crypto';
import { TableMesh } from './tableMesh.js';

export const randomInteger = (limit) => Math.floor(Math.random() * limit);

/** Returns random pairs of node numbers that connect all nodes, with circles. */
function makeRandomPairs(nodeCount) {
    const pairs = new Map();
    const add = (a, b) => {
        if (a !== b) {
            pairs.set(`${Math.min(a, b)}-${Math.max(a, b)}`, [a, b]);
        }
    };
    for (let i = 1; i < nodeCount; i++) {
        add(i, randomInteger(i));
    }
    for (let i = 0; i < nodeCount / 2; i++) {
        add(randomInteger(nodeCount), randomInteger(nodeCount));
    }
    return [...pairs.values()];
}

/** A network whose connections can be broken and restored. */
export class ChangingNetwork {
    static async create(nodeCount) {
        const network = new ChangingNetwork();
        network.mesh = new TableMesh();
        network.mesh.maxPackets = Infinity;
        network.pairs = makeRandomPairs(nodeCount);
        const { nodes, links } = await network.mesh.build(nodeCount, network.pairs);
        network.nodes = nodes;
        network.links = links;  // Null where a connection is broken
        network.groupId = randomUUID();
        network.members = new Set();  // Node numbers
        return network;
    }

    breakConnection(index) {
        if (this.links[index]) {
            this.mesh.disconnect(this.links[index]);
            this.links[index] = null;
        }
    }

    restoreConnection(index) {
        const [a, b] = this.pairs[index];
        this.links[index] ??= this.mesh.connect(this.nodes[a], this.nodes[b]);
    }

    /** Breaks or restores one connection, or all those of one node. */
    changeSomething() {
        const node = randomInteger(this.nodes.length);
        const one = randomInteger(this.pairs.length);
        const isWholeNode = Math.random() < 0.3;
        const isBreaking = Math.random() < 0.5;

        this.pairs.forEach((pair, index) => {
            const isAffected = isWholeNode ? pair.includes(node) : index === one;
            if (isAffected && isBreaking) {
                this.breakConnection(index);
            } else if (isAffected) {
                this.restoreConnection(index);
            }
        });
    }

    /** Lets the actor of one node join the group, or leave it. */
    changeMembership() {
        const number = randomInteger(this.nodes.length);
        if (this.members.delete(number)) {
            this.mesh.leave(this.nodes[number], this.groupId);
        } else {
            this.members.add(number);
            this.mesh.join(this.nodes[number], this.groupId);
        }
    }

    /** Returns the numbers of all nodes that this one is really connected to. */
    findReachable(start) {
        const reachable = new Set([start]);
        for (const node of reachable) {
            this.pairs.forEach(([a, b], index) => {
                if (this.links[index] && (a === node || b === node)) {
                    reachable.add(a === node ? b : a);
                }
            });
        }
        return reachable;
    }
}
