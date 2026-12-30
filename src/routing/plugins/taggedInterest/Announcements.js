// Announcements.js
//
// What to tell each peer about one group: a single tag, which means "someone in
// this direction wants the group". GroupInterest.js explains tags.

import { NULL_ID } from '@ionzero/pan-util';
import { KIND_INTEREST } from './messages.js';

export class Announcements {
    #told = new Map();           // peer → the tag that we told it
    #withdrawTimers = new Map(); // peer → timer for telling it that nobody is left
    #echoTimers = new Map();     // peer → timer for telling it another tag

    /**
     * @param {object} options
     * @param {string} options.groupId
     * @param {object} options.shared - See GroupInterest.js.
     * @param {Map<PeerLink, string>} options.heard - The tag that each peer told
     *   us. GroupInterest changes it, and this class only reads it.
     * @param {() => string | null} options.getOwnTag
     * @param {(delay: number, callback: () => void) => any} options.startTimer
     */
    constructor({ groupId, shared, heard, getOwnTag, startTimer }) {
        this.groupId = groupId;
        this.shared = shared;
        this.heard = heard;
        this.getOwnTag = getOwnTag;
        this.startTimer = startTimer;
    }

    /** True when no peer believes that we want the group. */
    get isEmpty() {
        return this.#told.size === 0;
    }

    /** Must be called after every change. Tells each peer what is new to it. */
    update() {
        for (const peer of this.shared.peers) {
            this.updatePeer(peer);
        }
    }

    updatePeer(peer) {
        const tag = this.#chooseFor(peer);

        if (tag === null) {
            this.#withdrawLater(peer);
            return;
        }
        this.#stopPeerTimer(this.#withdrawTimers, peer);

        if (tag !== this.#told.get(peer)) {
            this.#tellTag(peer, tag);
        }
        if (this.#findOtherThanEcho(peer) !== null) {
            this.#replaceEchoLater(peer);
        }
    }

    /**
     * Returns the one tag to tell a peer, or null if we know nobody who wants
     * the group in any direction but the peer's own.
     */
    #chooseFor(peer) {
        // The peer cannot tell whether a tag is ours or someone else's.
        if (this.getOwnTag() !== null) {
            return this.getOwnTag();
        }

        const candidates = this.#findCandidates(peer);
        const told = this.#told.get(peer);
        if (candidates.length === 0 || candidates.includes(told)) {
            return candidates.length === 0 ? null : told;
        }
        // Better one that is new to the peer than one that it told us itself.
        return candidates.find((tag) => tag !== this.heard.get(peer)) ?? candidates[0];
    }

    /** Returns the tags of others that we heard from anyone but this peer. */
    #findCandidates(peer) {
        const candidates = [];
        for (const [otherPeer, tag] of this.heard) {
            if (otherPeer !== peer && tag !== this.getOwnTag()) {
                candidates.push(tag);
            }
        }
        return candidates;
    }

    #withdrawLater(peer) {
        if (!this.#told.has(peer) || this.#withdrawTimers.has(peer)) {
            return;
        }
        this.#withdrawTimers.set(peer, this.startTimer(this.shared.getLeaveDelay(), () => {
            this.#withdrawTimers.delete(peer);
            // The tag may have ended in the meantime, and then the peer knows.
            if (this.#told.has(peer) && this.#chooseFor(peer) === null) {
                this.#told.delete(peer);
                this.shared.tell(peer, { kind: KIND_INTEREST, groupId: this.groupId, tag: NULL_ID });
            }
        }));
    }

    /**
     * If a peer and we tell each other the same tag, neither learns anything.
     * That can hide someone else who wants the group. Returns a tag to tell the
     * peer instead, or null if there is no echo or no other tag.
     */
    #findOtherThanEcho(peer) {
        const told = this.#told.get(peer);
        const isEcho = told !== undefined && told === this.heard.get(peer);
        if (this.getOwnTag() !== null || !isEcho) {
            return null;
        }
        return this.#findCandidates(peer).find((tag) => tag !== told) ?? null;
    }

    /**
     * A new tag is probably someone who just joined. Where we only tell a peer
     * an echo, this tag replaces it at once, or the peer would miss them until
     * replaceEchoLater() is done.
     *
     * This cannot go on forever, because a tag counts as new only once a minute.
     */
    showNewTag(tag) {
        const isNew = this.shared.newTags.add(tag, this.shared.now());
        if (!isNew) {
            return;
        }
        for (const peer of this.shared.peers) {
            const isUseful = this.#findOtherThanEcho(peer) !== null;
            if (isUseful && this.#findCandidates(peer).includes(tag)) {
                this.#tellTag(peer, tag);
            }
        }
    }

    #replaceEchoLater(peer) {
        if (this.#echoTimers.has(peer)) {
            return;
        }
        // The peer may be about to do the same. If both changed at once, they
        // could go on swapping tags forever. So each waits for a random time, and
        // looks again.
        this.#echoTimers.set(peer, this.startTimer(this.shared.getUpdateDelay(), () => {
            this.#echoTimers.delete(peer);
            const otherTag = this.#findOtherThanEcho(peer);
            if (otherTag !== null) {
                this.#tellTag(peer, otherTag);
            }
        }));
    }

    #tellTag(peer, tag) {
        this.#told.set(peer, tag);
        this.shared.tell(peer, { kind: KIND_INTEREST, groupId: this.groupId, tag });
    }

    #stopPeerTimer(timers, peer) {
        this.shared.timers.clearTimeout(timers.get(peer));
        timers.delete(peer);
    }

    forgetPeer(peer) {
        this.#told.delete(peer);
        this.#stopPeerTimer(this.#withdrawTimers, peer);
        this.#stopPeerTimer(this.#echoTimers, peer);
    }

    /** After every peer has heard that a tag has ended. */
    forgetTag(tag) {
        for (const [peer, toldTag] of this.#told) {
            if (toldTag === tag) {
                this.#told.delete(peer);
            }
        }
    }

    stop() {
        for (const timers of [this.#withdrawTimers, this.#echoTimers]) {
            for (const timer of timers.values()) {
                this.shared.timers.clearTimeout(timer);
            }
        }
    }
}
