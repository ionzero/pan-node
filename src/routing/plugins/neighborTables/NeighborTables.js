// NeighborTables.js
//
// Finds the way to other nodes (see NodeRouting.md). Each node tells its direct
// peers which nodes it can reach, and keeps what they tell it. They exchange
// everything when they connect, and after that only changes.
//
//   RouteTable.js    what the peers told us, and which way is best
//   PeerUpdates.js   what we told each peer, and when to tell it something new
//   messages.js      the bytes in between

import { log } from '../../../utils/log.js';
import { NodeRoutingPlugin } from '../../RoutingPlugin.js';
import { PeerUpdates } from './PeerUpdates.js';
import { RouteTable } from './RouteTable.js';
import {
    KIND_ADVERTISEMENT,
    KIND_ROUTES,
    PROTOCOL_ID,
    decodeAdvertisement,
    decodeRoutes
} from './messages.js';

// Times are in milliseconds.
const DEFAULT_SETTINGS = {
    updateDelayMin: 5 * 1000,
    updateDelayMax: 30 * 1000,
    lostDelay: 60 * 60 * 1000,
    maxRouteLength: 32
};

export class NeighborTables extends NodeRoutingPlugin {
    #peers = new Map();  // link → PeerUpdates

    /**
     * @param {object} host - See RoutingPlugin.js.
     * @param {object} options
     * @param {object} options.advertisements - See Advertisements.js.
     * @param {object} [options.settings] - Looked up each time, so they can change.
     * @param {object} [options.timers] - For tests that cannot wait an hour.
     */
    constructor(host, { advertisements, settings, timers = globalThis }) {
        super(host);
        this.advertisements = advertisements;
        this.settings = settings ?? DEFAULT_SETTINGS;
        this.timers = timers;
        this.table = new RouteTable(host.nodeId, this.settings.maxRouteLength);
    }

    get protocolId() {
        return PROTOCOL_ID;
    }

    connectionForNode(nodeId, except) {
        // A node that we do not believe does not exist for us.
        return this.advertisements.get(nodeId) === null ? null : this.table.findBest(nodeId, except);
    }

    onPeerConnect(link) {
        const updates = new PeerUpdates({
            link,
            table: this.table,
            advertisements: this.advertisements,
            settings: this.settings,
            timers: this.timers,
            send: this.host.sendRoutingMessage
        });
        this.table.addPeer(link);
        this.#peers.set(link, updates);

        // Everything is new to this peer, so all of it is sent at once.
        updates.review(this.host.nodeId);
        for (const nodeId of this.table.getNodeIds()) {
            updates.review(nodeId);
        }
    }

    onPeerDisconnect(link) {
        this.#peers.get(link)?.stop();
        this.#peers.delete(link);

        // From here on, packets take another way if there is one.
        const nodeIds = this.table.removePeer(link);
        this.host.routesLost(nodeIds);
        for (const nodeId of nodeIds) {
            this.#reviewAll(nodeId, { lostConnection: true });
        }
    }

    async onRoutingMessage(link, bytes) {
        // Checking an advertisement takes a moment. The peer can be gone by the
        // time that the messages after it get their turn.
        if (!this.#peers.has(link)) {
            return;
        }

        const [kind] = bytes;
        const content = bytes.subarray(1);

        if (kind === KIND_ADVERTISEMENT) {
            await this.#receiveAdvertisement(link, decodeAdvertisement(content));
        } else if (kind === KIND_ROUTES) {
            this.#receiveRoutes(link, decodeRoutes(content));
        }
        // Another kind comes from a newer version, and is ignored.
    }

    async #receiveAdvertisement(link, token) {
        const advertisement = await this.advertisements.add(token);
        if (advertisement === null) {
            return;
        }
        const { nodeId, sequence } = advertisement;

        this.#peers.get(link)?.noteAdvertisement(nodeId, sequence);
        this.#passOnAdvertisement(nodeId);
    }

    #receiveRoutes(link, routes) {
        for (const { nodeId, marks } of routes) {
            if (nodeId === this.host.nodeId) {
                continue;
            }
            // Without the advertisement, we do not know that this node exists.
            // Routes to one that we do not believe are kept, in case that changes.
            if (marks.length > 0 && !this.advertisements.has(nodeId)) {
                log.debug(`[routing] Ignoring a route to the unknown node ${nodeId}`);
                continue;
            }
            this.table.setRoute(link, nodeId, marks);
            if (marks.length === 0) {
                this.host.routesLost([nodeId]);
            }
            this.#reviewAll(nodeId);
        }
    }

    /** This node has a new key, so everyone needs its new advertisement. */
    onOwnAdvertisement() {
        this.#passOnAdvertisement(this.host.nodeId);
    }

    onKnownNodesChanged() {
        for (const nodeId of this.table.getNodeIds()) {
            this.#reviewAll(nodeId);
        }
    }

    /** Sends an advertisement to every peer that may send packets to the node. */
    #passOnAdvertisement(nodeId) {
        for (const updates of this.#peers.values()) {
            if (updates.hasToldRoute(nodeId)) {
                updates.sendAdvertisement(nodeId);
            }
        }
    }

    /**
     * A peer sent us a packet for a node that we cannot reach, so what we told
     * it is out of date. It hears that at once, and can then use another way.
     */
    onNoRoute(link, nodeId) {
        const updates = this.#peers.get(link);
        if (updates?.hasToldRoute(nodeId)) {
            updates.sendNow(nodeId);
        }
    }

    #reviewAll(nodeId, cause) {
        for (const updates of this.#peers.values()) {
            updates.review(nodeId, cause);
        }
    }

    shutdown() {
        for (const updates of this.#peers.values()) {
            updates.stop();
        }
    }
}
