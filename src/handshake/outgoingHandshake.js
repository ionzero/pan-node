// outgoingHandshake.js
//
// The caller's side of the handshake, when this node connects to a peer (see
// Handshake.md). Like the other side, it knows nothing about sockets.
//
//   waiting_for_helo → sending_login → waiting_for_result → done

import { randomUUID } from 'crypto';
import { PURPOSES, createLoginToken, isLinkVerified, verifyHeloToken } from '@ionzero/pan-util';
import { log, log_scrub } from '../utils/log.js';

export class OutgoingHandshake {
    /**
     * @param {object} options
     * @param {object} options.identity - What this node logs in with.
     * @param {object} options.expected - The peer that the operator approved: its
     *   `nodeId`, and the `urns` that it may have.
     * @param {object|null} options.link - What is known about the connection:
     *   the argument for isLinkVerified(). Null without TLS.
     * @param {object} options.routing - The routing protocols of this node.
     * @param {string} [options.credential] - A reusable token that says why the
     *   peer should admit us (see Handshake.md).
     * @param {string[]} [options.tokens] - The vouches that belong to it.
     * @param {number} options.timeout - Seconds for the whole handshake.
     * @param {(msgType: string, content: object) => void} options.send
     * @param {() => void} options.close
     * @param {(urn: string, reply: object) => void} options.onLogin - Called when
     *   logged in, with the content of auth.ok.
     */
    constructor(options) {
        this.options = options;
        this.state = 'waiting_for_helo';
        this.nonce = randomUUID();
        this.timer = setTimeout(() => this.abort('it took too long'), options.timeout * 1000);

        // Nothing here says who we are. That waits until the peer has proved
        // who it is.
        options.send('helo', { nonce: this.nonce });
    }

    get isDone() {
        return this.state === 'done';
    }

    /** Handles the content of one control message. Never throws. */
    async handleMessage(message) {
        try {
            const type = message?.msg_type;

            if (this.state === 'waiting_for_helo' && type === 'helo') {
                await this.logIn(message);
            } else if (this.state === 'waiting_for_result' && type === 'auth.ok') {
                clearTimeout(this.timer);
                this.state = 'done';
                this.options.onLogin(this.peerUrn, message);
            } else if (this.state === 'waiting_for_result' && type === 'auth.failed') {
                this.abort(`it refused our login: ${log_scrub(message.reason)}`);
            } else {
                this.abort(`it sent ${log_scrub(type)} while we were ${this.state}`);
            }
        } catch (error) {
            this.abort(error.message);
        }
    }

    /** Must be called when the connection closes. */
    stop() {
        clearTimeout(this.timer);
        this.state = 'closed';
    }

    async logIn(message) {
        // Changed before the first `await`, so that a second helo is refused.
        this.state = 'sending_login';
        const { identity, expected, link, routing, credential, tokens, send } = this.options;

        const peer = await verifyHeloToken(message.helo_token, this.nonce);
        if (peer.nodeId !== expected.nodeId) {
            return this.abort(`it is node ${peer.nodeId}`);
        }
        if (!expected.urns.includes(peer.urn)) {
            return this.abort(`it has the URN ${peer.urn}, which is not one of those in the list of peers`);
        }
        this.peerUrn = peer.urn;

        // Without TLS there is nothing to check, and the operator chose that by
        // writing ws:// in the configuration. With TLS, a certificate that the
        // peer does not know means that someone may be in between.
        if (link && !isLinkVerified(peer, link)) {
            return this.abort('its certificate is not one that the peer names. Someone may be in between, '
                + 'or a proxy has a certificate that is missing from proxy_cert_files');
        }

        const token = await createLoginToken(identity, PURPOSES.PEER_LOGIN, peer);
        if (this.state === 'closed') {
            return;
        }
        this.state = 'waiting_for_result';
        send('auth', { token, routing, credential, tokens });
    }

    abort(problem) {
        if (this.state === 'closed') {
            return;
        }
        log.warn(`[handshake] Cannot connect to peer ${this.options.expected.nodeId}: ${problem}`);
        this.stop();
        this.options.close();
    }
}
