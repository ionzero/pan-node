/**
 * actorAuthManager.js
 *
 * Decides which actors may connect. The handshake has already proved who the
 * actor is, so the only question left is whether that identity is welcome.
 *
 * The operator says so in actors.json5. If that does not admit the actor, the
 * operator can let SuperActors decide.
 */

import { validateTrustChain, validateVouchToken } from 'vouchsafe';
import { PURPOSES } from '@ionzero/pan-util';
import panCore from '../panCore.js';
import { MAX_TOKENS } from '../utils/checks.js';
import { log } from '../utils/log.js';

/** @param {object} actors - The settings in actors.json5. Looked up each time. */
export async function initialize(actors) {
    /**
     * @param {string} urn - The identity of the actor.
     * @param {object} login - Its `auth` message, with an optional `credential`
     *   and supporting `tokens`.
     */
    async function isAdmitted(urn, login) {
        if (actors.allow_anyone || actors.allowed.includes(urn)) {
            return true;
        }
        try {
            if (await hasTrustedCredential(urn, login, actors.allowed)) {
                return true;
            }
        } catch (error) {
            // A check that fails must never let anyone in.
            log.warn(`[auth] Could not check ${urn}: ${error.message}`);
        }
        return actors.ask_superactor && panCore.use('admitCommands').ask('actor', urn, login);
    }

    return {
        isAdmitted,
        shutdown: async () => {}
    };
}

/**
 * Checks whether someone on the operator's list has vouched for this actor.
 *
 * A vouch covers one token, and the login token is new every time. So the
 * vouch is for another token, the credential, which the actor can use again.
 */
async function hasTrustedCredential(urn, login, allowedUrns) {
    const { credential, tokens = [] } = login;

    if (typeof credential !== 'string') {
        return false;
    }
    if (!Array.isArray(tokens) || tokens.length > MAX_TOKENS) {
        return false;
    }

    // A credential is not secret. Someone else's proves nothing about the
    // actor that is logging in.
    const claims = await validateVouchToken(credential);
    if (claims.iss !== urn || claims.kind !== 'vch:attest' || claims.purpose !== PURPOSES.ACTOR_CONNECT) {
        return false;
    }

    // Everyone on the list may log in, and vouch for others who want to.
    const issuers = Object.fromEntries(allowedUrns.map((trusted) => [trusted, [PURPOSES.ACTOR_CONNECT]]));
    const result = await validateTrustChain(tokens, credential, issuers, [PURPOSES.ACTOR_CONNECT]);
    return result.valid;
}

export default {
    initialize
};
