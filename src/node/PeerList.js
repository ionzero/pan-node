// PeerList.js
//
// The other nodes that this node knows: which URNs each of them may have, whether
// it may connect to us, and whether we connect to it. The nodes are in peers.json5,
// and what we do with them is in config.json5. SuperActors can add others while the
// node runs. Those are forgotten when it stops.
//
// A node ID and a URN that belong together are a pairing. For a node with a
// pairing, nothing else is ever believed.
//
// The operator's files always win. Whatever they say about a node cannot be
// changed by a SuperActor.

/** Thrown when a change is not possible. `reason` is one of NodeCommands.md. */
export class PeerListError extends Error {
    constructor(reason) {
        super(reason);
        this.name = 'PeerListError';
        this.reason = reason;
    }
}

export class PeerList {
    #configured = new Map();  // node ID → entry
    #added = new Map();       // The same, for those from SuperActors
    #isStarted = false;

    // An entry has:
    //   nodeId
    //   urns         the URNs that this node may have
    //   isAccepted   whether it may connect to us
    //   expiresAt    when that ends, on the clock of performance.now(), or null
    //   url          where we dial it, or null
    //   credential, tokens   what we show it when we do. Optional
    //   dialer       a PeerDialer, while there is a url
    //
    // The dialer looks at the entry each time it dials, so an entry is changed and
    // not replaced.

    /**
     * @param {object} options
     * @param {string} options.ownNodeId
     * @param {object} options.peers - The settings in peers.json5.
     * @param {object} options.config - The section `peer_server`. Call update()
     *   when either of these has changed.
     * @param {(entry: object) => PeerDialer} options.createDialer
     * @param {() => PeerLink[]} options.getLinks - The nodes that are connected.
     * @param {(nodeId: string) => PeerLink|undefined} options.getLink - One of them.
     * @param {(link: PeerLink) => void} options.disconnect
     * @param {() => void} options.onPairingsChanged - Other nodes may be believed
     *   now than before.
     */
    constructor(options) {
        this.options = options;
        this.#readConfigured();
    }

    #readConfigured() {
        const { peers, config, ownNodeId } = this.options;
        const logins = readConnectTo(config.connect_to);
        const acceptsAll = config.accept_from === 'known';
        const accepted = new Set(acceptsAll ? [] : config.accept_from.map((nodeId) => nodeId.toLowerCase()));

        const before = this.#configured;
        this.#configured = new Map();

        for (const peer of peers.known) {
            const nodeId = peer.node_id.toLowerCase();
            // All nodes can have the same list, so this node can be in it too.
            if (nodeId === ownNodeId) {
                continue;
            }
            const entry = before.get(nodeId) ?? createEntry(nodeId);
            entry.urns = peer.urns;
            entry.isAccepted = acceptsAll || accepted.has(nodeId);
            const login = logins.get(nodeId);
            entry.url = login ? peer.connect_address : null;
            entry.credential = login?.credential;
            entry.tokens = login?.tokens;
            this.#configured.set(nodeId, entry);
            this.#updateDialer(entry);
        }

        for (const [nodeId, entry] of before) {
            if (!this.#configured.has(nodeId)) {
                entry.dialer?.stop();
            }
        }
    }

    /** Starts to dial a node, or stops, as its entry says. */
    #updateDialer(entry) {
        if (entry.url === null) {
            entry.dialer?.stop();
            entry.dialer = null;
        } else if (entry.dialer === null) {
            entry.dialer = this.options.createDialer(entry);
            if (this.#isStarted) {
                entry.dialer.start();
            }
        }
    }

    /**
     * Must be called when the settings have changed. Connections stay, except to
     * nodes that the operator has removed, or that have another URN than the list
     * allows now.
     */
    update() {
        const wasConfigured = new Set(this.#configured.keys());
        this.#readConfigured();

        for (const link of this.options.getLinks()) {
            // Someone who was let in by a SuperActor was never in the file.
            const wasLetIn = !this.#findPairing(link.remoteNodeId) && !wasConfigured.has(link.remoteNodeId);
            if (!wasLetIn && !this.#mayBeConnected(link)) {
                this.options.disconnect(link);
            }
        }
        this.options.onPairingsChanged();
    }

    #mayBeConnected({ remoteNodeId, remoteUrn }) {
        const isWanted = [this.#configured, this.#added].some((entries) => {
            const entry = entries.get(remoteNodeId);
            return entry !== undefined && (entry.isAccepted || entry.url !== null);
        });
        return isWanted && this.#findPairing(remoteNodeId).includes(remoteUrn);
    }

    /** Starts to dial. */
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

    /* ---- Questions ---- */

    /** Returns the URNs that a node may have, or null if we do not know it. */
    #findPairing(nodeId) {
        const entry = this.#configured.get(nodeId) ?? this.#added.get(nodeId);
        return entry?.urns ?? null;
    }

    /** Returns whether a node with this ID and URN may connect to us. */
    isAccepted(nodeId, urn, now = performance.now()) {
        this.#forgetExpired(now);
        const isInList = [this.#configured, this.#added].some((entries) => entries.get(nodeId)?.isAccepted);
        return isInList && this.#findPairing(nodeId).includes(urn);
    }

    /**
     * Returns whether a node that is not accepted could still be let in by a
     * SuperActor. That is not possible against what we know about a node.
     */
    isUndecided(nodeId, urn) {
        const pairing = this.#findPairing(nodeId) ?? this.#findConnectedPairing(nodeId);
        return pairing === null || pairing.includes(urn);
    }

    /** A connected node has proved its URN, and someone has let it in. */
    #findConnectedPairing(nodeId) {
        const link = this.options.getLink(nodeId);
        return link ? [link.remoteUrn] : null;
    }

    /**
     * Returns whether to believe that a node, anywhere in the network, has this
     * URN. Others tell us about it (see Advertisements.js).
     */
    mayBelieve(nodeId, urn) {
        const pairing = this.#findPairing(nodeId) ?? this.#findConnectedPairing(nodeId);
        return pairing === null ? !this.options.config.only_known_nodes : pairing.includes(urn);
    }

    /* ---- Commands of SuperActors ---- */

    #forgetExpired(now) {
        let hasChanged = false;
        for (const [nodeId, entry] of this.#added) {
            if (entry.expiresAt === null || entry.expiresAt > now) {
                continue;
            }
            entry.isAccepted = false;
            entry.expiresAt = null;
            if (entry.url === null) {
                this.#added.delete(nodeId);
                hasChanged = true;
            }
        }
        if (hasChanged) {
            this.options.onPairingsChanged();
        }
    }

    /**
     * Lets a node connect to us.
     *
     * @param {string} nodeId
     * @param {string[]} urns
     * @param {number|null} seconds - For how long. Null for as long as this node
     *   runs. A connection that exists by then stays open.
     */
    accept(nodeId, urns, seconds, now = performance.now()) {
        this.#checkPairing(nodeId, urns);
        // The file allows it anyway, and for longer.
        if (this.#configured.get(nodeId)?.isAccepted) {
            return;
        }
        this.#forgetExpired(now);
        const entry = this.#getAddedEntry(nodeId, urns);
        entry.isAccepted = true;
        entry.expiresAt = seconds === null ? null : now + seconds * 1000;
        this.options.onPairingsChanged();
    }

    /**
     * Dials a node, and keeps trying.
     *
     * @param {string} nodeId
     * @param {string[]} urns
     * @param {string} url
     * @param {object} [login] - Its `credential` and `tokens` (see above).
     */
    connect(nodeId, urns, url, { credential, tokens } = {}) {
        this.#checkPairing(nodeId, urns);
        const configuredUrl = this.#configured.get(nodeId)?.url ?? null;
        if (configuredUrl === url) {
            return;
        }
        if (configuredUrl !== null) {
            throw new PeerListError('set_by_config');
        }

        const entry = this.#getAddedEntry(nodeId, urns);
        Object.assign(entry, { url, credential, tokens });
        this.#updateDialer(entry);
        this.options.onPairingsChanged();
    }

    #checkPairing(nodeId, urns) {
        const configured = this.#configured.get(nodeId);
        if (configured && !urns.every((urn) => configured.urns.includes(urn))) {
            throw new PeerListError('set_by_config');
        }
    }

    #getAddedEntry(nodeId, urns) {
        const { config } = this.options;
        if (!this.#added.has(nodeId)) {
            if (this.#added.size >= config.max_added_peers) {
                throw new PeerListError('limit_reached');
            }
            this.#added.set(nodeId, createEntry(nodeId));
        }
        const entry = this.#added.get(nodeId);
        entry.urns = urns;
        return entry;
    }

    /** Undoes accept() and connect(). */
    remove(nodeId) {
        if (this.#configured.has(nodeId)) {
            throw new PeerListError('set_by_config');
        }
        this.#added.get(nodeId)?.dialer?.stop();
        this.#added.delete(nodeId);
        this.options.onPairingsChanged();
    }

    /** Returns a description of each node, for SuperActors. */
    describe(now = performance.now()) {
        this.#forgetExpired(now);

        const descriptions = [];
        for (const nodeId of new Set([...this.#configured.keys(), ...this.#added.keys()])) {
            const configured = this.#configured.get(nodeId);
            const added = this.#added.get(nodeId);
            const isAcceptedAnyway = configured?.isAccepted ?? false;
            const expiresAt = isAcceptedAnyway ? null : added?.expiresAt ?? null;

            descriptions.push({
                node_id: nodeId,
                urns: this.#findPairing(nodeId),
                accept: isAcceptedAnyway || (added?.isAccepted ?? false),
                expires_in: expiresAt === null ? undefined : Math.ceil((expiresAt - now) / 1000),
                url: configured?.url ?? added?.url ?? undefined,
                in_config: configured !== undefined
            });
        }
        return descriptions;
    }
}

/**
 * Returns what to show to each node that we connect to, by node ID. In the list,
 * most are only an ID.
 */
function readConnectTo(list) {
    const logins = new Map();
    for (const item of list) {
        const { node_id: nodeId, credential, tokens } = typeof item === 'string' ? { node_id: item } : item;
        logins.set(nodeId.toLowerCase(), { credential, tokens });
    }
    return logins;
}

function createEntry(nodeId) {
    return { nodeId, urns: [], isAccepted: false, expiresAt: null, url: null, dialer: null };
}
