// incomingHandshake.js
//
// The node's side of the handshake, for a caller that is an actor or another
// node (see Handshake.md). It knows nothing about sockets or packets.
//
//   waiting_for_helo → sending_helo → waiting_for_auth → checking_login → done
//
// Any message that does not fit the current state ends the connection.

import { randomUUID } from 'crypto';
import { createHeloToken, verifyLoginToken } from '@ionzero/pan-util';
import { log, log_scrub } from '../utils/log.js';

export class IncomingHandshake {
    /**
     * @param {object} options
     * @param {object} options.node - This node: its `nodeId`, `serverName` and
     *   `welcomeMessage`.
     * @param {object} options.identity - What this node proves itself with, on this
     *   side. Its `credential` and `tokens` go to the caller, if there are any.
     * @param {object} options.certificate - See certificate.js.
     * @param {string} options.loginPurpose - One of PURPOSES in pan-util.
     * @param {number} options.heloTimeout - Seconds to send the helo.
     * @param {number} options.loginTimeout - Seconds to log in after that.
     * @param {(msgType: string, content: object) => void} options.send
     * @param {() => void} options.close - Closes the connection.
     * @param {(urn: string, login: object) => Promise<boolean>} options.isAdmitted
     *   Decides whether this identity may connect. `login` is the message.
     * @param {(urn: string, login: object) => object} options.onLogin
     *   Called once the caller is admitted. Returns `{ reply }`, the content of
     *   auth.ok, or `{ refusal }`, the content of auth.failed with a `reason` and
     *   a `message`.
     * @param {() => void} [options.onDone] - Called after auth.ok was sent. Only
     *   then does the caller expect other messages.
     */
    constructor(options) {
        this.options = options;
        this.state = 'waiting_for_helo';
        this.nodeNonce = randomUUID();
        this.startTimer(options.heloTimeout);
    }

    get isDone() {
        return this.state === 'done';
    }

    /** Handles the content of one control message. Never throws. */
    async handleMessage(message) {
        try {
            if (this.state === 'waiting_for_helo' && message?.msg_type === 'helo') {
                await this.answerHelo(message);
            } else if (this.state === 'waiting_for_auth' && message?.msg_type === 'auth') {
                await this.checkLogin(message);
            } else {
                this.abort(`unexpected message ${log_scrub(message?.msg_type)} while ${this.state}`);
            }
        } catch (error) {
            this.abort(error.message);
        }
    }

    /**
     * Must be called when the connection closes. A login that is still being
     * checked is then dropped, instead of leaving behind an actor or a peer
     * without a connection.
     */
    stop() {
        clearTimeout(this.timer);
        this.state = 'closed';
    }

    async answerHelo(message) {
        // The state changes before the first `await`, here and in checkLogin.
        // Another message can arrive while this one is waiting, and must not
        // be handled in the same state again.
        this.state = 'sending_helo';
        const { node, identity, certificate, send, loginTimeout } = this.options;

        if (typeof message.nonce !== 'string') {
            return this.abort('the helo has no nonce');
        }

        const heloToken = await createHeloToken(identity, {
            nodeId: node.nodeId,
            nonce: message.nonce,
            nodeNonce: this.nodeNonce,
            certificateFingerprints: certificate.getFingerprints(),
            hostnames: certificate.hostnames,
            serverName: node.serverName,
            welcomeMessage: node.welcomeMessage
        });
        if (this.state === 'closed') {
            return;
        }

        const { credential, tokens } = identity;
        send('helo', { helo_token: heloToken, credential, tokens });
        this.state = 'waiting_for_auth';
        this.startTimer(loginTimeout);
    }

    async checkLogin(message) {
        this.state = 'checking_login';
        const { identity, loginPurpose, isAdmitted, onLogin, send } = this.options;

        let urn;
        try {
            urn = await verifyLoginToken(message.token, {
                purpose: loginPurpose,
                nodeNonce: this.nodeNonce,
                nodeUrn: identity.urn
            });
        } catch (error) {
            return this.refuse('invalid_token', 'The login token is not valid for this login', error.message);
        }

        const admitted = await isAdmitted(urn, message);
        if (this.state === 'closed') {
            return;
        }
        if (admitted !== true) {
            return this.refuse('not_admitted', 'This identity may not connect here', urn);
        }

        const { reply, refusal } = onLogin(urn, message);
        if (refusal) {
            const { reason, message: text, ...more } = refusal;
            return this.refuse(reason, text, urn, more);
        }

        clearTimeout(this.timer);
        this.state = 'done';
        send('auth.ok', reply);
        this.options.onDone?.();
    }

    // `details` is only for the log. A caller that is guessing should not learn
    // how close it was. `more` is for the caller too.
    refuse(reason, message, details, more = {}) {
        if (this.state === 'closed') {
            return;
        }
        log.warn(`[handshake] Refused a login: ${reason} (${details})`);
        this.options.send('auth.failed', { ...more, reason, message });
        this.end();
    }

    abort(problem) {
        if (this.state === 'closed') {
            return;
        }
        log.warn(`[handshake] Closing a connection: ${problem}`);
        this.end();
    }

    end() {
        this.stop();
        this.options.close();
    }

    startTimer(seconds) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.abort(`took too long while ${this.state}`), seconds * 1000);
    }
}
