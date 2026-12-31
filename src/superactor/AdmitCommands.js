// AdmitCommands.js
//
// The commands of the purpose pan-node:admit:v1, with which SuperActors decide
// who may log in (see NodeCommands.md).
//
// The node asks only about identities that its configuration does not admit, and
// only if the operator turned that on. No answer means no.

import { log } from '../utils/log.js';
import { invalidContent } from './CommandError.js';

const KINDS = ['actor', 'peer'];

// Anyone can cause a question by trying to log in. This limits how many the
// SuperActors have to deal with at once.
const MAX_QUESTIONS = 200;

export class AdmitCommands {
    purpose = 'pan-node:admit:v1';

    #ready = new Map();       // session → the kinds of login that it decides about
    #questions = new Map();   // ID of a message that we sent → its LoginQuestion

    /**
     * @param {object} options
     * @param {ControlPlane} options.controlPlane
     * @param {object} options.config - The section `superactors`, with
     *   `answer_timeout`: how many seconds SuperActors have to answer.
     */
    constructor({ controlPlane, config }) {
        this.controlPlane = controlPlane;
        this.config = config;
    }

    handle({ content, reply_to: messageId }, client) {
        switch (content.command) {
            case 'ready':
                return this.#setReady(client.session, content.logins);
            case 'allow':
                return this.#answer(client.session, messageId, true);
            case 'refuse':
                return this.#answer(client.session, messageId, false);
            default:
                throw invalidContent('There is no such command');
        }
    }

    /** `kinds` can be empty, for a SuperActor that wants no more questions. */
    #setReady(session, kinds) {
        if (!Array.isArray(kinds) || !kinds.every((kind) => KINDS.includes(kind))) {
            throw invalidContent(`\`logins\` must be a list of: ${KINDS.join(', ')}`);
        }
        this.#ready.set(session, new Set(kinds));
    }

    #answer(session, messageId, isYes) {
        const question = this.#questions.get(messageId);
        // Not a mistake of the SuperActor. Someone else may have been faster.
        if (!question?.isWaitingFor(messageId, session)) {
            return { counted: false };
        }
        question.handleAnswer(messageId, isYes);
        return { counted: true };
    }

    /**
     * Asks every SuperActor that is ready for this kind of login. Resolves with
     * true as soon as one says yes, and with false once nobody is left who could.
     *
     * @param {'actor'|'peer'} kind
     * @param {string} urn - Who wants to log in. That is proven already.
     * @param {object} login - Its message, with an optional `credential` and
     *   `tokens`. Nobody has checked these.
     * @param {object} [details] - More for the question: the `node_id` of a peer.
     */
    async ask(kind, urn, { credential, tokens }, details = {}) {
        const readySessions = [...this.#ready.keys()];
        const sessions = readySessions.filter((session) => this.#ready.get(session).has(kind));
        if (sessions.length === 0) {
            log.info(`[superactor] Nobody is there to decide about the login of ${urn}`);
            return false;
        }
        if (this.#questions.size + sessions.length > MAX_QUESTIONS) {
            log.warn(`[superactor] Not asking about the login of ${urn}: too many questions are open`);
            return false;
        }

        const question = new LoginQuestion(this.config.answer_timeout * 1000);
        const content = { question: 'login', kind, ...details, urn, credential, tokens };
        const messageIds = [];
        const sendTo = async (session) => {
            const messageId = await this.controlPlane.send(session, { purpose: this.purpose, content });
            // It may have left while the message was being signed.
            if (messageId !== null && this.#ready.has(session)) {
                messageIds.push(messageId);
                this.#questions.set(messageId, question);
                question.waitFor(messageId, session);
            }
        };
        await Promise.all(sessions.map(sendTo));
        question.endOfList();

        const isAllowed = await question.result;
        for (const messageId of messageIds) {
            this.#questions.delete(messageId);
        }
        log.info(`[superactor] The login of ${urn} was ${isAllowed ? 'allowed' : 'not allowed'}`);
        return isAllowed;
    }

    /** Someone who is gone cannot say yes any more. */
    forget(session) {
        this.#ready.delete(session);
        for (const [messageId, question] of this.#questions) {
            if (question.isWaitingFor(messageId, session)) {
                question.handleAnswer(messageId, false);
            }
        }
    }
}

/** One login that SuperActors are deciding about. Each got a message of its own. */
class LoginQuestion {
    #sessions = new Map();  // ID of a message without an answer → who got it
    #isListComplete = false;
    #resolve;

    /** A promise for true or false. */
    result = new Promise((resolve) => {
        this.#resolve = resolve;
    });

    constructor(answerMs) {
        this.timer = setTimeout(() => this.#finish(false), answerMs);
    }

    waitFor(messageId, session) {
        this.#sessions.set(messageId, session);
    }

    isWaitingFor(messageId, session) {
        return this.#sessions.get(messageId) === session;
    }

    /** Must be called when everyone has been asked. */
    endOfList() {
        this.#isListComplete = true;
        this.#finishIfNobodyIsLeft();
    }

    handleAnswer(messageId, isYes) {
        this.#sessions.delete(messageId);
        if (isYes) {
            this.#finish(true);
        } else {
            this.#finishIfNobodyIsLeft();
        }
    }

    #finishIfNobodyIsLeft() {
        if (this.#isListComplete && this.#sessions.size === 0) {
            this.#finish(false);
        }
    }

    // Only the first result counts. A promise ignores any later one.
    #finish(isAllowed) {
        clearTimeout(this.timer);
        this.#resolve(isAllowed);
    }
}
