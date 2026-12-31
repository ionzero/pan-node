// LimitCommands.js
//
// The commands of the purpose pan-node:limits:v1, with which SuperActors change
// limits and timeouts while the node runs (see NodeCommands.md).

import { LimitError } from '../LiveConfig.js';
import { isPlainObject } from '../defaults.js';
import { log } from '../utils/log.js';
import { invalidContent } from './CommandError.js';

export class LimitCommands {
    purpose = 'pan-node:limits:v1';

    /** @param {LiveConfig} liveConfig */
    constructor(liveConfig) {
        this.liveConfig = liveConfig;
    }

    handle({ content }, client) {
        try {
            return this.#carryOut(content, client);
        } catch (error) {
            throw error instanceof LimitError ? invalidContent(error.message) : error;
        }
    }

    #carryOut({ command, limits, names }, { urn }) {
        switch (command) {
            case 'list':
                break;
            case 'set':
                if (!isPlainObject(limits)) {
                    throw invalidContent('`limits` must hold values by name');
                }
                this.liveConfig.setLimits(limits);
                log.warn(`[superactor] ${urn} has changed limits: ${JSON.stringify(limits)}`);
                break;
            case 'reset':
                if (names !== undefined && !Array.isArray(names)) {
                    throw invalidContent('`names` must be a list');
                }
                this.liveConfig.resetLimits(names);
                log.warn(`[superactor] ${urn} has reset ${names?.join(', ') ?? 'all limits'}`);
                break;
            default:
                throw invalidContent('There is no such command');
        }
        return { limits: this.liveConfig.describeLimits() };
    }

    /** Changes stay when the SuperActor leaves. */
    forget() {}
}
