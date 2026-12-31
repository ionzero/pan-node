// PeerUpdates.js
//
// Keeps one peer up to date about our routes. It remembers what we told the
// peer, and decides when to tell it something else:
//
//   A new route                            at once
//   A route that has changed               after a short, random time
//   No route any more, says another peer   after a short, random time
//   No route any more, because our own
//   connection to a peer is gone           after a long time
//
// The short time collects several changes into one message, and keeps nodes
// from all reacting to each other at the same moment. The long time is there
// because a peer that is gone usually comes back. Only the node next to the
// break waits that long. The others pass the news on after the short time, so
// the delays do not add up along the way.
//
// Whatever the reason, the route is looked up again just before it is sent. If
// it is back to what the peer knows, nothing is sent.

import { encodeAdvertisement, encodeRoutes } from './messages.js';

export class PeerUpdates {
    #told = new Map();            // node ID → the marks that we told the peer
    #toldSequences = new Map();   // node ID → sequence of the advertisement it has
    #changed = new Set();         // node IDs to look at when the short time is over
    #changeTimer = null;
    #lossTimers = new Map();      // node ID → timer of the long time

    // Node IDs to send at the end of this turn of the event loop. That puts a
    // whole table into a few messages.
    #toSend = new Set();

    /**
     * @param {object} options
     * @param {PeerLink} options.link - The peer.
     * @param {RouteTable} options.table
     * @param {object} options.advertisements - See Advertisements.js.
     * @param {object} options.settings - See NeighborTables.js.
     * @param {object} options.timers - setTimeout and clearTimeout.
     * @param {(link: PeerLink, bytes: Uint8Array) => void} options.send
     */
    constructor(options) {
        this.options = options;
        this.isStopped = false;
    }

    /**
     * Must be called when our routes to a node may have changed.
     *
     * @param {string} nodeId
     * @param {object} [cause]
     * @param {boolean} [cause.lostConnection] - It changed because our own
     *   connection to a peer is gone.
     */
    review(nodeId, { lostConnection = false } = {}) {
        const { settings, timers } = this.options;
        const route = this.#currentRoute(nodeId);
        const told = this.#told.get(nodeId) ?? [];

        if (route.length > 0 || isSameRoute(route, told)) {
            this.#cancelLoss(nodeId);
        }
        if (isSameRoute(route, told)) {
            return;
        }

        if (told.length === 0) {
            this.sendNow(nodeId);
        } else if (route.length === 0 && lostConnection) {
            // A change that was about to be sent must not announce the loss early.
            this.#changed.delete(nodeId);
            if (!this.#lossTimers.has(nodeId)) {
                const timer = timers.setTimeout(() => this.sendNow(nodeId), settings.lostDelay);
                this.#lossTimers.set(nodeId, timer);
            }
        } else if (!this.#lossTimers.has(nodeId)) {
            this.#reviewLater(nodeId);
        }
    }

    #reviewLater(nodeId) {
        const { settings, timers } = this.options;
        this.#changed.add(nodeId);

        if (this.#changeTimer === null) {
            const range = settings.updateDelayMax - settings.updateDelayMin;
            const delay = settings.updateDelayMin + Math.random() * range;
            this.#changeTimer = timers.setTimeout(() => this.#sendChanges(), delay);
        }
    }

    #sendChanges() {
        this.#changeTimer = null;
        for (const nodeId of this.#changed) {
            this.sendNow(nodeId);
        }
        this.#changed.clear();
    }

    /** Tells the peer our route to a node now, if it does not know it already. */
    sendNow(nodeId) {
        this.#cancelLoss(nodeId);

        if (this.#toSend.size === 0) {
            queueMicrotask(() => this.#flush());
        }
        this.#toSend.add(nodeId);
    }

    #flush() {
        if (this.isStopped) {
            return;
        }
        const { link, send } = this.options;
        const routes = [];

        for (const nodeId of this.#toSend) {
            const marks = this.#currentRoute(nodeId);
            if (isSameRoute(marks, this.#told.get(nodeId) ?? [])) {
                continue;
            }
            // A node accepts no route to someone it cannot identify.
            if (marks.length > 0) {
                this.sendAdvertisement(nodeId);
            }
            this.#told.set(nodeId, marks);
            routes.push({ nodeId, marks });
        }
        this.#toSend.clear();

        for (const message of encodeRoutes(routes)) {
            send(link, message);
        }
    }

    /** Sends a node's advertisement, unless the peer has it already. */
    sendAdvertisement(nodeId) {
        const { link, advertisements, send } = this.options;
        const { sequence, token } = advertisements.get(nodeId);

        if (sequence > (this.#toldSequences.get(nodeId) ?? -1)) {
            this.#toldSequences.set(nodeId, sequence);
            send(link, encodeAdvertisement(token));
        }
    }

    /** The peer sent us this advertisement itself. */
    noteAdvertisement(nodeId, sequence) {
        this.#toldSequences.set(nodeId, sequence);
    }

    /** Returns whether the peer thinks that it can reach a node through us. */
    hasToldRoute(nodeId) {
        const told = this.#told.get(nodeId) ?? [];
        return told.length > 0;
    }

    stop() {
        this.isStopped = true;
        this.options.timers.clearTimeout(this.#changeTimer);
        for (const timer of this.#lossTimers.values()) {
            this.options.timers.clearTimeout(timer);
        }
    }

    #cancelLoss(nodeId) {
        this.options.timers.clearTimeout(this.#lossTimers.get(nodeId));
        this.#lossTimers.delete(nodeId);
    }

    #currentRoute(nodeId) {
        const { table, link, advertisements } = this.options;
        return advertisements.get(nodeId) === null ? [] : table.routeForPeer(nodeId, link);
    }
}

function isSameRoute(marksA, marksB) {
    return marksA.join() === marksB.join();
}
