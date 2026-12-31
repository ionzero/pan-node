// Advertisements.js
//
// The advertisement of this node, and the newest one of every other node that
// it has heard of. A routing plugin passes them between nodes.

import { log } from '../utils/log.js';
import { NodeKeys } from './NodeKeys.js';
import { SequenceNumbers } from './SequenceNumbers.js';
import { createAdvertisementToken, readAdvertisementToken } from './tokens.js';

export class Advertisements {
    #known = new Map();  // node ID → advertisement
    #timer = null;

    /**
     * Creates the first advertisement of this node too.
     *
     * @param {object} identity - This node (see nodeIdentity.js).
     * @param {string} sequenceFile
     * @param {object} config - The section `node_keys`.
     */
    static async create(identity, sequenceFile, config) {
        const advertisements = new Advertisements(identity, sequenceFile, config);
        await advertisements.#advertise();
        return advertisements;
    }

    constructor(identity, sequenceFile, config) {
        this.identity = identity;
        this.config = config;
        this.keys = new NodeKeys(config);
        this.sequenceNumbers = new SequenceNumbers(sequenceFile);
        this.own = null;
        /** Called with each new advertisement of this node, after the first. */
        this.onOwnChange = () => {};
        /**
         * Whether a node with this ID can have this URN (see PeerList.js). The
         * answer can change at any time.
         */
        this.mayBelieve = (nodeId, urn) => true;
    }

    /** Returns the newest advertisement of a node that we believe, or null. */
    get(nodeId) {
        if (nodeId === this.identity.nodeId) {
            return this.own;
        }
        const known = this.#known.get(nodeId);
        return known && this.mayBelieve(nodeId, known.urn) ? known : null;
    }

    /**
     * Returns whether we have an advertisement of this node, even if we do not
     * believe it now. That can change with the list of peers.
     */
    has(nodeId) {
        return nodeId === this.identity.nodeId || this.#known.has(nodeId);
    }

    /**
     * Checks and stores an advertisement of another node. Returns it if it is
     * news that others should hear, and null otherwise. Throws if it is not valid.
     */
    async add(token) {
        const advertisement = await readAdvertisementToken(token);
        const { nodeId, urn } = advertisement;

        if (nodeId === this.identity.nodeId) {
            if (urn !== this.identity.peerSide.urn) {
                log.error(`[advertisement] ${urn} uses the ID of this node. Was a configuration copied?`);
            }
            return null;
        }
        const known = this.#known.get(nodeId);
        const isBelieved = this.mayBelieve(nodeId, urn);
        if (known && !this.#isBetter(advertisement, known)) {
            return null;
        }
        if (!known && !this.#makeRoom(isBelieved)) {
            log.warn(`[advertisement] Ignoring node ${nodeId}: too many nodes`);
            return null;
        }

        // This can be right, when the operator there has replaced a key. But it
        // can also be someone who wants to read what is meant for that node.
        if (isBelieved && known && known.urn !== urn && this.mayBelieve(nodeId, known.urn)) {
            log.warn(`[advertisement] Node ${nodeId} now has the URN ${urn}, and had ${known.urn} before`);
        }
        this.#known.set(nodeId, advertisement);
        return isBelieved ? advertisement : null;
    }

    /** One that we believe is always better than one that we do not. */
    #isBetter(advertisement, known) {
        const isBelieved = this.mayBelieve(advertisement.nodeId, advertisement.urn);
        const isKnownBelieved = this.mayBelieve(known.nodeId, known.urn);
        return isBelieved === isKnownBelieved ? advertisement.sequence > known.sequence : isBelieved;
    }

    /** Those that we do not believe must not take the room of the others. */
    #makeRoom(isBelieved) {
        if (this.#known.size < this.config.max_known_nodes) {
            return true;
        }
        if (!isBelieved) {
            return false;
        }
        for (const [nodeId, { urn }] of this.#known) {
            if (!this.mayBelieve(nodeId, urn)) {
                this.#known.delete(nodeId);
                return true;
            }
        }
        return false;
    }

    /** Replaces the key of this node, and tells everyone. */
    async replaceKey() {
        this.keys.replace();
        await this.#advertise();
        log.info('[advertisement] This node has a new encryption key');
        this.onOwnChange(this.own);
    }

    async #advertise() {
        const sequence = this.sequenceNumbers.next();
        const token = await createAdvertisementToken(
            this.identity.nodeId,
            this.identity.peerSide,
            sequence,
            this.keys.current
        );
        this.own = await readAdvertisementToken(token);

        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.replaceKey(), this.config.key_lifetime * 1000);
    }

    async shutdown() {
        clearTimeout(this.#timer);
        this.keys.forgetAll();
    }
}
