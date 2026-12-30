// Advertisements.js
//
// The advertisement of this node, and the newest one of every other node that
// it has heard of. A routing plugin passes them between nodes.

import { log } from '../utils/log.js';
import { NodeKeys } from './NodeKeys.js';
import { SequenceNumbers } from './SequenceNumbers.js';
import { createAdvertisementToken, readAdvertisementToken } from './tokens.js';

const DEFAULT_CONFIG = {
    key_lifetime: 3600,     // Seconds between new keys
    key_grace: 300,         // Seconds to keep a key after that
    max_known_nodes: 10000
};

export class Advertisements {
    #known = new Map();  // node ID → advertisement
    #timer = null;

    /**
     * Creates the first advertisement of this node too.
     *
     * @param {object} identity - This node.
     * @param {string} sequenceFile
     * @param {object} [userConfig]
     */
    static async create(identity, sequenceFile, userConfig = {}) {
        const advertisements = new Advertisements(identity, sequenceFile, { ...DEFAULT_CONFIG, ...userConfig });
        await advertisements.#advertise();
        return advertisements;
    }

    constructor(identity, sequenceFile, config) {
        this.identity = identity;
        this.config = config;
        this.keys = new NodeKeys(config.key_grace * 1000);
        this.sequenceNumbers = new SequenceNumbers(sequenceFile);
        this.own = null;
        /** Called with each new advertisement of this node, after the first. */
        this.onOwnChange = () => {};
    }

    /** Returns the newest advertisement of a node, or null. */
    get(nodeId) {
        return nodeId === this.identity.nodeId ? this.own : this.#known.get(nodeId) ?? null;
    }

    /**
     * Checks and stores an advertisement of another node. Returns it if it is
     * newer than the one we had, and null otherwise. Throws if it is not valid.
     */
    async add(token) {
        const advertisement = await readAdvertisementToken(token);
        const { nodeId, sequence, urn } = advertisement;

        if (nodeId === this.identity.nodeId) {
            return null;
        }
        const known = this.#known.get(nodeId);
        if (known && sequence <= known.sequence) {
            return null;
        }
        if (!known && this.#known.size >= this.config.max_known_nodes) {
            log.warn(`[advertisement] Ignoring node ${urn}: too many nodes`);
            return null;
        }

        this.#known.set(nodeId, advertisement);
        return advertisement;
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
        const token = await createAdvertisementToken(this.identity, sequence, this.keys.current);
        this.own = await readAdvertisementToken(token);

        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.replaceKey(), this.config.key_lifetime * 1000);
    }

    async shutdown() {
        clearTimeout(this.#timer);
        this.keys.forgetAll();
    }
}
