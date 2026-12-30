// testActor.js
//
// A minimal actor. It speaks the protocol directly instead of using pan-actor,
// so that a mistake in pan-actor cannot hide the same mistake in the node.

import { createHash, randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { createVouchsafeIdentity } from 'vouchsafe';
import {
    NULL_ID,
    PAN_ENCODING_JSON,
    PURPOSES,
    createLoginToken,
    decodeJsonPayload,
    decodePacket,
    encodePacket,
    verifyHeloToken
} from '@ionzero/pan-util';

const REPLY_TIMEOUT_MS = 2000;

export class TestActor {
    constructor() {
        this.nodeId = NULL_ID;
        this.connId = NULL_ID;
        this.encoding = PAN_ENCODING_JSON;
        this.received = [];
        this.isClosed = false;
        // Called whenever something happens, to let waitFor() look again.
        this.onChange = () => {};
    }

    get loginPurpose() {
        return PURPOSES.ACTOR_LOGIN;
    }

    /** Opens a connection without logging in. */
    async connect(url) {
        this.socket = new WebSocket(url, { rejectUnauthorized: false });
        this.socket.on('upgrade', (response) => {
            const certificate = response.socket.getPeerCertificate?.();
            if (certificate) {
                this.certificateFingerprint = createHash('sha256').update(certificate.raw).digest('hex');
            }
        });

        this.socket.on('message', (data) => {
            const packet = decodePacket(data);
            const content = packet.type === 'control' ? decodeJsonPayload(packet) : packet.payload;
            this.received.push({ packet, content });
            this.onChange();
        });
        this.socket.on('close', () => {
            this.isClosed = true;
            this.onChange();
        });

        await new Promise((resolve, reject) => {
            this.socket.once('open', resolve);
            this.socket.once('error', reject);
        });
        return this;
    }

    /** Does the first half of the handshake. Returns what the node said. */
    async helo(url) {
        await this.connect(url);

        const nonce = randomUUID();
        this.sendControl({ msg_type: 'helo', nonce });
        const helo = await this.waitForControl('helo');

        this.nodeId = helo.packet.from.node_id;
        this.node = await verifyHeloToken(helo.content.helo_token, nonce);
        return this.node;
    }

    /** Sends the second half. `extra` can add to or replace parts of it. */
    async sendAuth(extra = {}) {
        this.identity ??= await createVouchsafeIdentity('test-actor');
        const token = await createLoginToken(this.identity, this.loginPurpose, this.node);
        this.sendControl({ msg_type: 'auth', token, ...extra });
    }

    /** Connects and logs in, with a new identity unless one was set. */
    async login(url, extra) {
        await this.helo(url);
        await this.sendAuth(extra);

        const reply = await this.waitForControl('auth.ok');
        this.connId = reply.content.conn_id;
        this.resumed = reply.content.resumed;
        this.welcome = reply.content;
        return this;
    }

    async join(groupId, messageTypes) {
        this.sendControl({ msg_type: 'join_group', group: groupId, message_types: messageTypes });
        return this.waitForControl('join_group_reply');
    }

    sendControl(content) {
        this.send({ type: 'control', ttl: 1, to: { node_id: this.nodeId, conn_id: NULL_ID }, payload: content });
    }

    sendToGroup(groupId, messageType, payload) {
        this.send({ type: 'broadcast', ttl: 8, to: { group_id: groupId, message_type: messageType }, payload });
    }

    send(packet) {
        this.socket.send(encodePacket({
            version: this.encoding,
            from: { node_id: this.nodeId, conn_id: this.connId },
            ...packet
        }));
    }

    waitForControl(messageType) {
        return this.waitForMessage(messageType, (message) => message.content.msg_type === messageType);
    }

    waitForBroadcast() {
        return this.waitForMessage('a broadcast', (message) => message.packet.type === 'broadcast');
    }

    /** Removes and returns the first message that matches, waiting if needed. */
    waitForMessage(description, matches) {
        return this.waitFor(description, () => {
            const index = this.received.findIndex(matches);
            if (index === -1) {
                return undefined;
            }
            const [message] = this.received.splice(index, 1);
            return message;
        });
    }

    waitForClose() {
        return this.waitFor('the connection to close', () => this.isClosed || undefined);
    }

    /** Resolves with the first result of `check` that is not undefined. */
    waitFor(description, check) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.onChange = () => {};
                reject(new Error(`Timed out waiting for ${description}`));
            }, REPLY_TIMEOUT_MS);

            this.onChange = () => {
                const result = check();
                if (result !== undefined) {
                    clearTimeout(timer);
                    this.onChange = () => {};
                    resolve(result);
                }
            };
            // It may have arrived already.
            this.onChange();
        });
    }

    close() {
        this.socket?.terminate();
    }
}
