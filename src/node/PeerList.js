// PeerList.js
//
// The nodes that this node may be connected to: whom it accepts, and whom it
// dials. They come from the configuration, and SuperActors can add others while
// the node runs. Those are forgotten when it stops.
//
// The configuration always wins. Whatever it says about a peer cannot be changed
// here.

import { nodeIdForUrn } from '@ionzero/pan-util';

/** Thrown when a change is not possible. `reason` is one of SuperActors.md. */
export class PeerListError extends Error {
    constructor(reason) {
        super(reason);
        this.name = 'PeerListError';
        this.reason = reason;
    }
}

export class PeerList {
    #configured = new Map();  // URN → entry
    #added = new Map();       // The same, for those from SuperActors
    #isStarted = false;

    // An entry has:
    //   isAccepted   whether that node may connect to us
    //   expiresAt    when that ends, on the clock of performance.now(), or null
    //   url          where we dial it, or null
    //   dialer       a PeerDialer, once we do

    /**
     * @param {object} options
     * @param {object} options.peering - From the configuration, with `connect_to`
     *   and `accept_from`.
     * @param {number} options.maxAdded - How many nodes SuperActors can add.
     * @param {(peer: object) => PeerDialer} options.createDialer - Gets an entry
     *   of `connect_to`.
     */
    constructor({ peering, maxAdded, createDialer }) {
        this.maxAdded = maxAdded;
        this.createDialer = createDialer;

        for (const { urn } of peering.accept_from ?? []) {
            this.#change(this.#configured, urn, { isAccepted: true });
        }
        for (const peer of peering.connect_to ?? []) {
            this.#change(this.#configured, peer.urn, { url: peer.url, dialer: createDialer(peer) });
        }
    }

    #change(entries, urn, changes) {
        const entry = entries.get(urn) ?? { isAccepted: false, expiresAt: null, url: null, dialer: null };
        entries.set(urn, { ...entry, ...changes });
    }

    /** Starts to dial the nodes from the configuration. */
    start() {
        this.#isStarted = true;
        for (const { dialer } of this.#configured.values()) {
            dialer?.start();
        }
    }

    stop() {
        for (const { dialer } of [...this.#configured.values(), ...this.#added.values()]) {
            dialer?.stop();
        }
    }

    /** Returns whether a node may connect to us. */
    isAccepted(urn, now = performance.now()) {
        this.#forgetExpired(now);
        return [this.#configured, this.#added].some((entries) => entries.get(urn)?.isAccepted);
    }

    #forgetExpired(now) {
        for (const [urn, { expiresAt, dialer }] of this.#added) {
            if (expiresAt === null || expiresAt > now) {
                continue;
            }
            if (dialer) {
                this.#change(this.#added, urn, { isAccepted: false, expiresAt: null });
            } else {
                this.#added.delete(urn);
            }
        }
    }

    /**
     * Lets a node connect to us.
     *
     * @param {string} urn
     * @param {number|null} seconds - For how long. Null for as long as this node
     *   runs. A connection that exists by then stays open.
     */
    accept(urn, seconds, now = performance.now()) {
        // The configuration allows it anyway, and for longer.
        if (this.#configured.get(urn)?.isAccepted) {
            return;
        }
        this.#forgetExpired(now);
        this.#checkRoom(urn);
        const expiresAt = seconds === null ? null : now + seconds * 1000;
        this.#change(this.#added, urn, { isAccepted: true, expiresAt });
    }

    /** Dials a node, and keeps trying. `peer` is like an entry of `connect_to`. */
    connect(peer) {
        const { urn, url } = peer;
        const configuredUrl = this.#configured.get(urn)?.url ?? null;
        if (configuredUrl !== null) {
            if (configuredUrl === url) {
                return;
            }
            throw new PeerListError('set_by_config');
        }

        this.#checkRoom(urn);
        this.#added.get(urn)?.dialer?.stop();
        const dialer = this.createDialer(peer);
        this.#change(this.#added, urn, { url, dialer });
        if (this.#isStarted) {
            dialer.start();
        }
    }

    #checkRoom(urn) {
        if (!this.#added.has(urn) && this.#added.size >= this.maxAdded) {
            throw new PeerListError('limit_reached');
        }
    }

    /** Undoes accept() and connect(). */
    remove(urn) {
        if (this.#configured.has(urn)) {
            throw new PeerListError('set_by_config');
        }
        this.#added.get(urn)?.dialer?.stop();
        this.#added.delete(urn);
    }

    /** Returns a description of each node, for SuperActors. */
    describe(now = performance.now()) {
        this.#forgetExpired(now);

        const descriptions = [];
        for (const urn of new Set([...this.#configured.keys(), ...this.#added.keys()])) {
            const configured = this.#configured.get(urn);
            const added = this.#added.get(urn);
            const isAcceptedAnyway = configured?.isAccepted ?? false;
            const expiresAt = isAcceptedAnyway ? null : added?.expiresAt ?? null;

            descriptions.push({
                urn,
                node_id: nodeIdForUrn(urn),
                accept: isAcceptedAnyway || (added?.isAccepted ?? false),
                expires_in: expiresAt === null ? undefined : Math.ceil((expiresAt - now) / 1000),
                url: configured?.url ?? added?.url ?? undefined,
                in_config: configured !== undefined
            });
        }
        return descriptions;
    }
}
