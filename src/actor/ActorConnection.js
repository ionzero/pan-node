// ActorConnection.js
//
// An actor that has logged in, and its address. It outlives its socket: an
// actor that loses its connection can come back and be the same actor.

import { randomUUID } from 'crypto';
import { encodePacket } from '@ionzero/pan-util';
import { encodeForActor } from './actorMessages.js';

export default class ActorConnection {
    /**
     * @param {object} options
     * @param {string} options.nodeId - This node.
     * @param {string} options.urn - The identity that the actor logged in with.
     * @param {boolean} [options.isSuperActor]
     */
    constructor({ nodeId, urn, isSuperActor = false }) {
        this.id = randomUUID();
        this.nodeId = nodeId;
        this.urn = urn;
        this.isSuperActor = isSuperActor;
        // Null while the actor is disconnected and may still come back.
        this.ws = null;
        this.encoding = null;
    }

    /**
     * @param {WebSocket} ws
     * @param {object} encoding - The packet format on this socket. It can be
     *   another one than before.
     */
    attachSocket(ws, encoding) {
        this.ws = ws;
        this.encoding = encoding;
    }

    detachSocket() {
        this.ws = null;
    }

    /**
     * Sends a complete packet, for example one from another actor. The sender
     * may use another format, so `version` is always replaced. Returns false
     * if the actor has no connection at the moment.
     */
    send(packet) {
        if (this.ws === null) {
            return false;
        }
        this.ws.send(encodePacket({ ...packet, version: this.encoding }));
        return true;
    }

    /** Sends a message from the node itself (see actorMessages.js). */
    sendControl(message) {
        const { nodeId, id: connId, encoding } = this;
        this.ws?.send(encodeForActor(message, { nodeId, connId, encoding }));
    }
}
