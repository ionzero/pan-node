// testSuperActor.js
//
// A minimal SuperActor, and nodes that let it in. Like TestActor, it speaks the
// protocol directly.

import path from 'node:path';
import { CONTROL_GROUP_ID, PURPOSES, createEnvelope, openEnvelope } from '@ionzero/pan-util';
import { TestActor } from './testActor.js';

export const PEERS = 'pan-node:peers:v1';
export const ADMIT = 'pan-node:admit:v1';
export const LIMITS = 'pan-node:limits:v1';

const getTime = () => Math.floor(Date.now() / 1000);

/** Lets a SuperActor log in to a node that has not started yet. */
export function allowSuperActor(node, identity, purposes) {
    node.config.superactors ??= { allowed: [] };
    node.config.superactors.allowed.push({ urn: identity.urn, purposes });
}

/** Where SuperActors reach a node that uses the default socket. */
export function getSocketFile(node) {
    return path.join(path.dirname(node.config.identity.peer_identity_file), 'superactor.sock');
}

export class TestSuperActor extends TestActor {
    constructor(identity) {
        super();
        this.identity = identity;
    }

    get loginPurpose() {
        return PURPOSES.SUPERACTOR_LOGIN;
    }

    loginTo(node, extra) {
        return this.login(`ws+unix:${getSocketFile(node)}:/`, extra);
    }

    /** Sends a command. `changes` can make it wrong. Returns its ID. */
    async sendCommand(purpose, content, { signer = this.identity, ...changes } = {}) {
        const { envelope, jti } = await createEnvelope(signer, {
            aud: this.node.urn,
            purpose,
            iat: getTime(),
            content,
            ...changes
        });
        this.lastEnvelope = envelope;
        this.sendControl({ msg_type: 'control_plane', ...envelope });
        return jti;
    }

    /** Sends a command and returns the content of the answer. */
    async command(purpose, content, changes) {
        const jti = await this.sendCommand(purpose, content, changes);
        return this.waitForAnswer(jti);
    }

    async waitForAnswer(jti) {
        const message = await this.waitForNews((candidate) => candidate.reply_to === jti);
        return message.content;
    }

    /** Waits for a message from the node, and returns its fields. */
    async waitForNews(matches = () => true) {
        this.news ??= [];
        for (;;) {
            const index = this.news.findIndex(matches);
            if (index !== -1) {
                return this.news.splice(index, 1)[0];
            }
            const { content } = await this.waitForControl('control_plane');
            this.news.push(await openEnvelope(content));
        }
    }

    sendToControlGroup(messageType, payload, ttl = 0) {
        this.send({
            type: 'broadcast', ttl, to: { group_id: CONTROL_GROUP_ID, message_type: messageType }, payload
        });
    }
}
