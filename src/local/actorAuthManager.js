/**
 * actorAuthManager.js
 *
 * Decides which actors may connect. The handshake has already proved who the
 * actor is, so the only question left is whether that identity is welcome.
 *
 * The configuration names one or more methods, and the order to try them in.
 * One that says yes is enough. The type 'local' uses a list of the operator, and
 * 'superactor' asks the SuperActors that are connected.
 */

import { validateTrustChain, validateVouchToken } from 'vouchsafe';
import { PURPOSES } from '@ionzero/pan-util';
import panCore from '../panCore.js';
import { log } from '../utils/log.js';
import { createTrustedIssuers } from './trustedIssuers.js';

const DEFAULT_CONFIG = {
    order: ['local'],
    methods: {
        local: { type: 'local', allow_untrusted_actors: true }
    }
};

// Checking a token is slow, and these come from someone we do not trust yet.
const MAX_SUPPORTING_TOKENS = 50;

export async function initialize(userConfig = {}) {
    const config = { ...DEFAULT_CONFIG, ...userConfig };

    // The configuration has been checked, so every method exists.
    const methods = config.order.map((name) => createMethod(config.methods[name]));

    /**
     * @param {string} urn - The identity of the actor.
     * @param {object} login - Its `auth` message, with an optional `credential`
     *   and supporting `tokens`.
     */
    async function isAdmitted(urn, login) {
        for (const isWelcome of methods) {
            try {
                if (await isWelcome(urn, login) === true) {
                    return true;
                }
            } catch (error) {
                // A check that fails must never let anyone in.
                log.warn(`[auth] Could not check ${urn}: ${error.message}`);
            }
        }
        return false;
    }

    return {
        isAdmitted,
        shutdown: async () => {}
    };
}

function createMethod(method) {
    if (method.type === 'superactor') {
        return (urn, login) => panCore.use('admitCommands').ask('actor', urn, login);
    }
    return createLocalMethod(method);
}

function createLocalMethod(method) {
    if (method.allow_untrusted_actors === true) {
        return async () => true;
    }

    const getTrustedIssuers = createTrustedIssuers(method.trusted_actors_config_file);

    return async (urn, login) => {
        const issuers = getTrustedIssuers();
        const isListed = Object.hasOwn(issuers, urn) && issuers[urn].includes(PURPOSES.ACTOR_CONNECT);

        return isListed || hasTrustedCredential(urn, login, issuers);
    };
}

/**
 * Checks whether someone on the operator's list has vouched for this actor.
 *
 * A vouch covers one token, and the login token is new every time. So the
 * vouch is for another token, the credential, which the actor can use again.
 */
async function hasTrustedCredential(urn, login, issuers) {
    const { credential, tokens = [] } = login;

    if (typeof credential !== 'string') {
        return false;
    }
    if (!Array.isArray(tokens) || tokens.length > MAX_SUPPORTING_TOKENS) {
        return false;
    }

    // A credential is not secret. Someone else's proves nothing about the
    // actor that is logging in.
    const claims = await validateVouchToken(credential);
    if (claims.iss !== urn || claims.kind !== 'vch:attest' || claims.purpose !== PURPOSES.ACTOR_CONNECT) {
        return false;
    }

    const result = await validateTrustChain(tokens, credential, issuers, [PURPOSES.ACTOR_CONNECT]);
    return result.valid;
}

export default {
    initialize
};
