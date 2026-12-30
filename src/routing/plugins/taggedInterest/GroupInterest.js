// GroupInterest.js
//
// Who wants the messages of one group. Announcements.js decides what to tell
// each peer about it.
//
// A node that has members makes a random tag, and tells its peers "this tag
// wants the group". They tell their peers, and so on. Everyone then knows in
// which direction somebody wants the group, but not who, how many or how far.
//
// The tag is there for circles. When a node hears its own tag, it is hearing an
// echo of itself, and nobody else. Only the node that made a tag can recognize
// it.
//
// When the last member leaves, the node says that the tag has ended, by name.
// Just saying "I no longer want this" would not be enough in a circle: the
// others would keep hearing the tag from each other, and it would never go away.
//
// New interest is passed on at once, so that nobody misses messages. Its end is
// passed on after a random time, which hides when someone left. Until then, a
// few messages travel for nothing.

import { randomUUID } from 'crypto';
import { NULL_ID } from '@ionzero/pan-util';
import { Announcements } from './Announcements.js';
import { KIND_ENDED } from './messages.js';

export class GroupInterest {
    #ownTag = null;        // Not null while this node wants the group
    #heard = new Map();    // peer → the tag that it told us, unless it has ended
    #leaveTimer = null;
    #lostTimers = new Set();
    #announcements;

    /**
     * @param {string} groupId
     * @param {object} shared - The same for all groups of this node.
     * @param {Set<PeerLink>} shared.peers - Those that are connected now.
     * @param {RecentKeys} shared.endedTags - Of all groups.
     * @param {RecentKeys} shared.newTags - Those first heard in the last minute.
     * @param {() => number} shared.now - The time in milliseconds.
     * @param {object} shared.settings - See TaggedInterest.js.
     * @param {() => number} shared.getLeaveDelay - A random one.
     * @param {() => number} shared.getUpdateDelay - The same.
     * @param {object} shared.timers - setTimeout and clearTimeout.
     * @param {(peer: PeerLink, news: object) => void} shared.tell - See
     *   encodeNews() in messages.js.
     * @param {(group: GroupInterest) => void} shared.onTimer - Called after
     *   something changed because of a timer.
     */
    constructor(groupId, shared) {
        this.groupId = groupId;
        this.shared = shared;
        this.#announcements = new Announcements({
            groupId,
            shared,
            heard: this.#heard,
            getOwnTag: () => this.#ownTag,
            startTimer: (delay, callback) => this.#startTimer(delay, callback)
        });
    }

    /** True when there is nothing left to remember. */
    get isForgettable() {
        return this.#ownTag === null
            && this.#heard.size === 0
            && this.#lostTimers.size === 0
            && this.#announcements.isEmpty;
    }

    /** Returns the peers that lead to someone who wants the group. */
    getInterestedPeers() {
        const peers = [...this.#heard.keys()];
        // Our own tag is only an echo of ourselves.
        return peers.filter((peer) => this.#heard.get(peer) !== this.#ownTag);
    }

    updatePeer(peer) {
        this.#announcements.updatePeer(peer);
    }

    /* ---- What happens on this node ---- */

    startLocalInterest() {
        this.shared.timers.clearTimeout(this.#leaveTimer);
        this.#leaveTimer = null;
        this.#ownTag ??= randomUUID();
        this.#announcements.update();
    }

    endLocalInterest() {
        // startLocalInterest() stops this timer if someone joins in time.
        this.#leaveTimer = this.#startTimer(this.shared.getLeaveDelay(), () => {
            this.#leaveTimer = null;
            const tag = this.#ownTag;
            this.#ownTag = null;
            this.#endTags([tag]);
        });
    }

    /* ---- What peers tell us ---- */

    handleInterest(peer, tag) {
        const isEnded = this.shared.endedTags.has(tag);
        if (tag === NULL_ID || isEnded) {
            this.#heard.delete(peer);
        } else {
            this.#heard.set(peer, tag);
            this.#announcements.showNewTag(tag);
        }
        if (isEnded) {
            // The peer has missed that. It will tell us another tag if it can.
            this.shared.tell(peer, { kind: KIND_ENDED, groupId: this.groupId, tag });
        }
        this.#announcements.update();
    }

    handleEnded(peer, tags) {
        const newTags = tags.filter((tag) => !this.shared.endedTags.has(tag));

        // Someone thought that we were gone, because a connection was. But we
        // still want the group, and say so under another name.
        if (newTags.includes(this.#ownTag)) {
            this.#ownTag = randomUUID();
        }
        if (newTags.length > 0) {
            this.#endTags(newTags, peer);
        }
    }

    /* ---- Peers that come and go ---- */

    handleLostPeer(peer) {
        const tag = this.#heard.get(peer);
        this.#heard.delete(peer);
        this.#announcements.forgetPeer(peer);
        this.#announcements.update();

        if (tag === undefined || tag === this.#ownTag) {
            return;
        }
        // A node that crashed cannot end its own tag, so its peers do that for
        // it. They wait a long time first, because it will probably be back.
        const timer = this.#startTimer(this.shared.settings.lostDelay, () => {
            this.#lostTimers.delete(timer);
            const isEnded = this.shared.endedTags.has(tag);
            if (!isEnded && !this.#isToldAgain(peer, tag)) {
                this.#endTags([tag]);
            }
        });
        this.#lostTimers.add(timer);
    }

    #isToldAgain(lostPeer, tag) {
        for (const [peer, heardTag] of this.#heard) {
            if (peer.remoteNodeId === lostPeer.remoteNodeId && heardTag === tag) {
                return true;
            }
        }
        return false;
    }

    /** Remembers that tags are finished, and tells everyone but `except`. */
    #endTags(tags, except) {
        for (const tag of tags) {
            this.shared.endedTags.add(tag);

            for (const [peer, heardTag] of this.#heard) {
                if (heardTag === tag) {
                    this.#heard.delete(peer);
                }
            }
            for (const peer of this.shared.peers) {
                if (peer !== except) {
                    this.shared.tell(peer, { kind: KIND_ENDED, groupId: this.groupId, tag });
                }
            }
            this.#announcements.forgetTag(tag);
        }
        this.#announcements.update();
    }

    /* ---- Timers ---- */

    #startTimer(delay, callback) {
        return this.shared.timers.setTimeout(() => {
            callback();
            this.shared.onTimer(this);
        }, delay);
    }

    stop() {
        this.shared.timers.clearTimeout(this.#leaveTimer);
        for (const timer of this.#lostTimers) {
            this.shared.timers.clearTimeout(timer);
        }
        this.#announcements.stop();
    }
}
