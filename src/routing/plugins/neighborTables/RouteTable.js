// RouteTable.js
//
// What every peer has told us about the way to other nodes, and which way is
// best. It only answers questions. Telling peers is up to PeerUpdates.js.
//
// A route is a list of marks, one for each node on the way, starting with the
// destination. So the number of marks is the distance. A mark is a random
// number that only the node that made it can recognize:
//
//   - If our own mark is in a route, that route leads back through us. Using it
//     would send packets round in a circle.
//   - Nobody can tell which node a mark stands for. We use another one for each
//     destination, so that nobody can put routes together into a map of the
//     network either.

import { randomBytes } from 'crypto';

const MARK_SIZE = 8;

export class RouteTable {
    #routes = new Map();   // link → Map(node ID → marks)
    #ownMarks = new Map(); // node ID → our mark in routes to that node
    #choices = new Map();  // node ID → the link that we use now

    /**
     * @param {string} ownNodeId
     * @param {number} maxLength - Nodes that are farther away do not exist for us.
     */
    constructor(ownNodeId, maxLength) {
        this.ownNodeId = ownNodeId;
        this.maxLength = maxLength;
    }

    addPeer(link) {
        this.#routes.set(link, new Map());
    }

    /** Returns the IDs of the nodes that this peer had a route to. */
    removePeer(link) {
        const nodeIds = [...(this.#routes.get(link)?.keys() ?? [])];
        this.#routes.delete(link);
        nodeIds.forEach((nodeId) => this.#choose(nodeId));
        return nodeIds;
    }

    /** Replaces what a peer said about a node. No marks means no route. */
    setRoute(link, nodeId, marks) {
        const routesOfPeer = this.#routes.get(link);
        if (marks.length === 0) {
            routesOfPeer.delete(nodeId);
        } else {
            routesOfPeer.set(nodeId, marks);
        }
        this.#choose(nodeId);
    }

    /** Returns every node that some peer has a route to, usable or not. */
    getNodeIds() {
        const nodeIds = new Set();
        for (const routesOfPeer of this.#routes.values()) {
            for (const nodeId of routesOfPeer.keys()) {
                nodeIds.add(nodeId);
            }
        }
        return nodeIds;
    }

    /**
     * Returns the peer with the shortest route to a node, or null.
     *
     * @param {string} nodeId
     * @param {PeerLink} [except] - Leave out this peer.
     */
    findBest(nodeId, except) {
        let best = null;
        let bestLength = Infinity;

        for (const [link, routesOfPeer] of this.#routes) {
            const marks = routesOfPeer.get(nodeId);
            if (link === except || !marks || !this.#isUsable(nodeId, marks)) {
                continue;
            }

            // Between two that are equally short, stay with the one in use.
            // Changing it would only cause needless messages.
            const isShorter = marks.length < bestLength;
            const isInUse = marks.length === bestLength && this.#choices.get(nodeId) === link;
            if (isShorter || isInUse) {
                best = link;
                bestLength = marks.length;
            }
        }
        return best;
    }

    /**
     * Returns the marks to tell a peer for a node: our best route that does not
     * go through that peer. An empty list means that we have none.
     *
     * If our best route goes through the peer, it hears about our second best.
     * It may need that one when its own route fails.
     */
    routeForPeer(nodeId, link) {
        if (nodeId === this.ownNodeId) {
            return [this.#ownMark(nodeId)];
        }

        const best = this.findBest(nodeId, link);
        if (best === null) {
            return [];
        }
        const marks = [...this.#routes.get(best).get(nodeId), this.#ownMark(nodeId)];
        return marks.length <= this.maxLength ? marks : [];
    }

    #choose(nodeId) {
        const best = this.findBest(nodeId);
        if (best === null) {
            this.#choices.delete(nodeId);
        } else {
            this.#choices.set(nodeId, best);
        }
    }

    #isUsable(nodeId, marks) {
        return marks.length <= this.maxLength && !marks.includes(this.#ownMarks.get(nodeId));
    }

    #ownMark(nodeId) {
        if (!this.#ownMarks.has(nodeId)) {
            this.#ownMarks.set(nodeId, randomBytes(MARK_SIZE).toString('hex'));
        }
        return this.#ownMarks.get(nodeId);
    }
}
