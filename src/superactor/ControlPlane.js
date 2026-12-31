// ControlPlane.js
//
// Takes the commands of SuperActors, checks them, and hands them to whatever
// carries them out (see SuperActors.md).
//
// A purpose stands for a set of commands. For each one that this node has, there
// is a handler:
//
//   purpose                      its name, such as 'pan-node:peers:v1'
//   handle(message, client)      carries out one command. Returns the result, or
//                                throws a CommandError
//   forget(session)              the connection of a SuperActor has closed
//
// `message` has the fields of the envelope. `client` can send news later:
// client.send(content) goes to the SuperActor as another answer to this command.

import { createEnvelope, isRecent, openEnvelope } from '@ionzero/pan-util';
import { createControlMessage } from '../actor/actorMessages.js';
import { InOrder } from '../utils/InOrder.js';
import { RecentKeys } from '../utils/RecentKeys.js';
import { log, log_scrub } from '../utils/log.js';
import { getUnixTime } from '../utils/time.js';
import { CommandError } from './CommandError.js';

// A command is accepted for a minute before and after its time. After that, its
// ID no longer matters, because the time alone is reason enough to refuse it.
const SEEN_COMMANDS = { keepSeconds: 150, maxCount: 100000 };

export class ControlPlane {
    #handlers = new Map();  // purpose → handler
    #seenCommands = new RecentKeys(SEEN_COMMANDS);
    // Checking a signature takes a moment. A short command must not overtake a
    // long one because of that.
    #inOrder = new InOrder();

    /**
     * @param {object} options
     * @param {object} options.identity - What this node signs its messages with.
     * @param {SuperActorAccess} options.access
     */
    constructor({ identity, access }) {
        this.identity = identity;
        this.access = access;
    }

    addHandler(handler) {
        this.#handlers.set(handler.purpose, handler);
    }

    hasPurpose(purpose) {
        return this.#handlers.has(purpose);
    }

    /** Handles a `control_plane` message. The answer comes later. */
    handleMessage(session, packet) {
        this.#inOrder.run(session, async () => {
            try {
                await this.#handleEnvelope(session, packet);
            } catch (error) {
                // This is a bug in the node, and not the fault of the SuperActor.
                log.error(`[superactor] Could not handle a command from ${session.name}: ${error.stack}`);
            }
        });
    }

    async #handleEnvelope(session, packet) {
        // Whatever else it sent before the node closed the connection.
        if (session.isExpelled) {
            return;
        }
        const { urn } = session.conn;

        let message;
        try {
            message = await openEnvelope(packet.payload);
        } catch (error) {
            session.closeForViolation(error.message, packet.msg_id);
            return;
        }

        const violation = this.#findViolation(message, urn);
        if (violation !== null) {
            session.closeForViolation(violation, packet.msg_id);
            return;
        }

        const client = {
            session,
            urn,
            send: (content) => this.send(session, { purpose: message.purpose, reply_to: message.jti, content })
        };
        try {
            const result = await this.#carryOut(message, client);
            log.info(`[superactor] ${urn}: ${message.purpose} ${log_scrub(message.content.command)}`);
            await client.send({ status: 'ok', result });
        } catch (error) {
            if (!(error instanceof CommandError)) {
                throw error;
            }
            const { status, reason, details } = error;
            log.info(`[superactor] ${urn}: ${status}, ${reason} (${message.purpose})`);
            await client.send({ status, reason, ...details });
        }
    }

    /** Returns what no SuperActor does by accident, or null. */
    #findViolation({ iss, aud, purpose }, urn) {
        if (iss !== urn) {
            return 'The command was made by someone else';
        }
        if (aud !== this.identity.urn) {
            return 'The command is for another node';
        }
        // One that the node does not know is probably from a newer version, and
        // gets an answer that says so.
        if (this.hasPurpose(purpose) && !this.access.isGranted(urn, purpose)) {
            return `The purpose ${purpose} is not granted`;
        }
        return null;
    }

    async #carryOut(message, client) {
        const handler = this.#handlers.get(message.purpose);
        const now = getUnixTime();

        // Vouchsafe does not look at the time. A signature is valid for ever, and
        // whether that is recent enough is up to us. Clocks can be wrong, so this
        // is only an error, and says what time it is here.
        if (!isRecent(message, now)) {
            throw new CommandError('error', 'wrong_time', { node_time: now });
        }
        if (!handler) {
            throw new CommandError('error', 'unknown_purpose');
        }
        if (!this.#seenCommands.add(message.jti)) {
            throw new CommandError('error', 'repeated');
        }
        return handler.handle(message, client);
    }

    /**
     * Sends a message to a SuperActor. Returns its ID, or null if it could not
     * be sent.
     *
     * @param {SuperActorSession} session
     * @param {object} message - With `purpose` and `content`, and `reply_to` if it
     *   answers something.
     */
    async send(session, message) {
        const { envelope, jti } = await createEnvelope(this.identity, {
            ...message,
            aud: session.conn.urn,
            iat: getUnixTime()
        });

        try {
            session.sendControl(createControlMessage('control_plane', envelope));
        } catch (error) {
            // For example, because it is too large for one packet.
            log.warn(`[superactor] Could not send to ${session.name}: ${error.message}`);
            return null;
        }
        return jti;
    }

    /** Must be called when the connection of a SuperActor has closed. */
    forget(session) {
        for (const handler of this.#handlers.values()) {
            handler.forget(session);
        }
    }
}
