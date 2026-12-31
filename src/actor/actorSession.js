// actorSession.js
//
// One connection from an actor, from the moment it opens until it closes. A
// SuperActor's is in SuperActorSession.js, which replaces some of the methods.
//
// It checks the speed and size of every message, lets the actor log in, and
// then hands its messages to the actor router.

import {
    KeepAlive,
    MAX_PACKET_SIZE,
    PAN_ENCODING_BINARY,
    PAN_ENCODING_JSON,
    PURPOSES,
    decodeJsonPayload,
    decodePacket,
    isValidActorPacket
} from '@ionzero/pan-util';
import panCore from '../panCore.js';
import { IncomingHandshake } from '../handshake/incomingHandshake.js';
import { MessageLimits } from '../utils/messageLimits.js';
import { log } from '../utils/log.js';
import ActorConnection from './ActorConnection.js';
import { createControlMessage, createErrorMessage, encodeForStranger } from './actorMessages.js';
import { findViolation } from './violations.js';

// The first byte of a packet tells its format.
const ENCODINGS = new Map([
    [PAN_ENCODING_JSON.major, PAN_ENCODING_JSON],
    [PAN_ENCODING_BINARY.major, PAN_ENCODING_BINARY]
]);

export class ActorSession {
    /**
     * @param {WebSocket} ws
     * @param {object} config - The settings of the actor server.
     * @param {(session: ActorSession) => void} onClose
     */
    constructor(ws, config, onClose) {
        this.ws = ws;
        this.config = config;
        this.limits = new MessageLimits(config.spam_protection);
        // The actor, once it has logged in.
        this.conn = null;
        // The format of the actor's first packet, which it then has to keep.
        this.encoding = null;

        this.keepAlive = new KeepAlive({
            get pingInterval() { return config.ping_interval * 1000; },
            get timeout() { return config.silence_timeout * 1000; },
            sendPing: () => this.sendControl(createControlMessage('ping_request')),
            onSilent: () => {
                log.info(`[actor] ${this.name} does not answer any more`);
                // Not close(), which waits for the other side to agree.
                ws.terminate();
            }
        });

        this.handshake = new IncomingHandshake({
            node: panCore.use('identity'),
            identity: this.ownIdentity,
            certificate: panCore.use('certificate'),
            loginPurpose: this.loginPurpose,
            heloTimeout: config.connect_timeout,
            loginTimeout: config.auth_timeout,
            send: (msgType, content) => this.sendControl(createControlMessage(msgType, content)),
            close: () => ws.close(),
            isAdmitted: (urn, login) => this.isAdmitted(urn, login),
            onLogin: (urn, login) => this.startActor(urn, login),
            // Only now, because auth.ok has to come before anything that was kept
            // for this actor.
            onDone: () => this.conn.attachSocket(ws, this.encoding)
        });

        ws.on('message', (data) => this.handleData(data));

        // A socket reports broken frames and network failures as 'error'
        // events. Node.js ends the whole process when nobody listens for one,
        // so without this, any stranger could stop the node with a few bytes.
        // There is nothing to clean up: a 'close' event always follows.
        ws.on('error', (error) => {
            log.warn(`[actor] Connection error from ${this.name}: ${error.message}`);
        });

        ws.on('close', () => {
            this.handshake.stop();
            this.keepAlive.stop();
            onClose(this);
        });
    }

    get isSuperActor() {
        return false;
    }

    /** What the node proves itself with on this side. */
    get ownIdentity() {
        return panCore.use('identity').actorSide;
    }

    get loginPurpose() {
        return PURPOSES.ACTOR_LOGIN;
    }

    /** Decides whether this identity may log in. `login` is its message. */
    async isAdmitted(urn, login) {
        return panCore.use('actorAuthManager').isAdmitted(urn, login);
    }

    /** Returns what is wrong with a packet that no actor sends by accident, or null. */
    findViolation(packet) {
        return findViolation(packet);
    }

    /** What to call this actor in the log. */
    get name() {
        const kind = this.isSuperActor ? 'SuperActor' : 'actor';
        return this.conn ? `${kind} ${this.conn.id}` : `${kind} that has not logged in`;
    }

    handleData(data) {
        // More messages can arrive after the node has decided to close.
        if (this.ws.readyState !== this.ws.OPEN) {
            return;
        }
        this.keepAlive.heard();

        if (!this.limits.allowMessage()) {
            const { message_limit: limit, window_seconds: window } = this.limits.settings;
            return this.rejectMessage('speed_limit_exceeded', { limit, window });
        }
        if (data.length > MAX_PACKET_SIZE) {
            return this.rejectMessage('message_too_large', {
                message: `The limit is ${MAX_PACKET_SIZE} bytes, including the header`
            });
        }

        const encoding = ENCODINGS.get(data[0]);
        this.encoding ??= encoding;
        if (encoding && encoding !== this.encoding) {
            log.warn(`[actor] Closing the connection of ${this.name}: it changed its packet format`);
            this.ws.close();
            return;
        }

        let packet;
        try {
            packet = decodePacket(data);
            if (!isValidActorPacket(packet)) {
                throw new Error('actors cannot send this type of packet');
            }
            // Control messages are for this node, so they are the only ones
            // whose content it reads.
            if (packet.type === 'control') {
                packet.payload = decodeJsonPayload(packet);
            }
        } catch (error) {
            log.warn(`[actor] Invalid message from ${this.name}: ${error.message}`);
            if (error.code === 'too_large') {
                return this.rejectMessage('message_too_large', { message: error.message });
            }
            return this.rejectMessage('invalid_message', { message: 'The message could not be read' });
        }

        if (this.conn) {
            this.handlePacket(packet);
        } else {
            // Before the login there is nothing but control messages. The
            // handshake closes the connection for anything it does not expect.
            const message = packet.type === 'control' ? packet.payload : null;
            this.handshake.handleMessage(message);
        }
    }

    /** Handles a packet from an actor that has logged in. */
    handlePacket(packet) {
        const { node_id: nodeId, conn_id: connId } = packet.from;

        if (nodeId !== this.conn.nodeId || connId !== this.conn.id) {
            log.warn(`[actor] Closing the connection of ${this.name}: it used another address`);
            this.sendControl(createErrorMessage('wrong_address', { in_reply_to: packet.msg_id }));
            this.ws.close();
            return;
        }

        const violation = this.findViolation(packet);
        if (violation !== null) {
            this.closeForViolation(violation, packet.msg_id);
            return;
        }

        try {
            this.routePacket(packet);
        } catch (error) {
            // This is a bug in the node, and not the fault of the actor.
            log.error(`[actor] Could not handle a message from ${this.name}: ${error.stack}`);
        }
    }

    routePacket(packet) {
        panCore.use('actorRouter').handleMessage(this.conn, packet);
    }

    closeForViolation(message, packetId) {
        log.warn(`[actor] Closing the connection of ${this.name}, ${this.conn.urn}: ${message}`);
        this.sendControl(createErrorMessage('violation', { in_reply_to: packetId, message }));
        this.ws.close();
    }

    /** Called by the handshake. Returns the content of auth.ok. */
    startActor(urn, login) {
        const actorRegistry = panCore.use('actorRegistry');
        let conn = actorRegistry.resumeActor(login.resume, urn, this.isSuperActor);
        const resumed = conn !== null;

        if (!resumed) {
            conn = new ActorConnection({
                nodeId: panCore.getNodeId(),
                urn,
                isSuperActor: this.isSuperActor,
                limits: this.config,
                budget: panCore.use('queueBudget')
            });
            actorRegistry.registerActor(conn);
        }

        this.conn = conn;
        this.keepAlive.start();
        log.info(`[actor] ${this.name} ${resumed ? 'is back' : 'logged in'}`);
        return { reply: { node_id: conn.nodeId, conn_id: conn.id, resumed } };
    }

    // Tells the actor what was wrong with a message, and closes the connection
    // if this keeps happening.
    rejectMessage(errorType, details) {
        this.sendControl(createErrorMessage(errorType, details));

        if (this.limits.recordError()) {
            log.warn(`[actor] Closing the connection of ${this.name}: too many errors, the last was ${errorType}`);
            this.ws.close();
        }
    }

    sendControl(message) {
        if (this.conn?.ws === this.ws) {
            this.conn.sendControl(message);
            return;
        }
        // JSON for someone whose first message made no sense.
        const encoding = this.encoding ?? PAN_ENCODING_JSON;
        this.ws.send(encodeForStranger(message, panCore.getNodeId(), encoding));
    }
}
