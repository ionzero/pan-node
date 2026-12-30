// TaggedInterest.js
//
// Finds out which peers lead to someone who wants a group (see GroupRouting.md),
// so that group messages go only where they are wanted.
//
//   GroupInterest.js   who wants one group. Start here to see how it works
//   Announcements.js   what to tell each peer about it
//   messages.js        the bytes that go to other nodes

import { log } from '../../../utils/log.js';
import { RecentKeys } from '../../../utils/RecentKeys.js';
import { GroupRoutingPlugin } from '../../RoutingPlugin.js';
import { GroupInterest } from './GroupInterest.js';
import {
    KIND_ENDED,
    KIND_INTEREST,
    PROTOCOL_ID,
    decodeEnded,
    decodeInterest,
    encodeNews
} from './messages.js';

// Times are in milliseconds.
const DEFAULT_SETTINGS = {
    leaveDelayMin: 10 * 1000,
    leaveDelayMax: 60 * 1000,
    updateDelayMin: 5 * 1000,
    updateDelayMax: 30 * 1000,
    lostDelay: 60 * 60 * 1000,
    maxGroups: 200000   // On the whole network, as far as this node knows
};

// Longer than any node could still be repeating an old tag.
const ENDED_TAGS = { keepSeconds: 24 * 3600, maxCount: 200000 };

const NEW_TAGS = { keepSeconds: 60, maxCount: 200000 };

export class TaggedInterest extends GroupRoutingPlugin {
    #groups = new Map();  // group ID → GroupInterest
    #peers = new Set();

    // What to tell each peer at the end of this turn of the event loop. That
    // puts many groups into one message.
    #news = new Map();    // peer → list of news

    /**
     * @param {object} host - See RoutingPlugin.js.
     * @param {object} [options]
     * @param {object} [options.settings]
     * @param {object} [options.timers] - For tests that cannot wait an hour.
     * @param {() => number} [options.now] - The same.
     */
    constructor(host, { settings, timers = globalThis, now = () => performance.now() } = {}) {
        super(host);
        const allSettings = { ...DEFAULT_SETTINGS, ...settings };
        const { leaveDelayMin, leaveDelayMax, updateDelayMin, updateDelayMax } = allSettings;

        this.shared = {
            peers: this.#peers,
            endedTags: new RecentKeys(ENDED_TAGS),
            newTags: new RecentKeys(NEW_TAGS),
            now,
            settings: allSettings,
            getLeaveDelay: () => randomBetween(leaveDelayMin, leaveDelayMax),
            getUpdateDelay: () => randomBetween(updateDelayMin, updateDelayMax),
            timers,
            tell: (peer, news) => this.#tell(peer, news),
            onTimer: (group) => this.#forgetIfUseless(group)
        };
    }

    get protocolId() {
        return PROTOCOL_ID;
    }

    /** How many groups this node remembers. */
    get groupCount() {
        return this.#groups.size;
    }

    connectionsForGroup(groupId) {
        return this.#groups.get(groupId)?.getInterestedPeers() ?? [];
    }

    onLocalInterest(groupId) {
        // These groups have a limit of their own, max_groups in group_manager.
        this.#change(groupId, (group) => group.startLocalInterest());
    }

    onLocalInterestEnded(groupId) {
        this.#change(groupId, (group) => group.endLocalInterest());
    }

    onPeerConnect(link) {
        this.#peers.add(link);
        for (const group of this.#groups.values()) {
            group.updatePeer(link);
        }
    }

    onPeerDisconnect(link) {
        this.#peers.delete(link);
        this.#news.delete(link);
        for (const groupId of this.#groups.keys()) {
            this.#change(groupId, (group) => group.handleLostPeer(link));
        }
    }

    onRoutingMessage(link, bytes) {
        const [kind] = bytes;
        const content = bytes.subarray(1);

        if (kind === KIND_INTEREST) {
            for (const { groupId, tag } of decodeInterest(content)) {
                if (this.#hasRoomFor(groupId)) {
                    this.#change(groupId, (group) => group.handleInterest(link, tag));
                }
            }
        } else if (kind === KIND_ENDED) {
            for (const { groupId, tags } of decodeEnded(content)) {
                if (this.#hasRoomFor(groupId)) {
                    this.#change(groupId, (group) => group.handleEnded(link, tags));
                }
            }
        }
        // Another kind comes from a newer version, and is ignored.
    }

    #hasRoomFor(groupId) {
        const hasRoom = this.#groups.has(groupId) || this.#groups.size < this.shared.settings.maxGroups;
        if (!hasRoom) {
            log.warn('[routing] Ignoring interest in a group: there are too many groups');
        }
        return hasRoom;
    }

    /** Calls `action` with a group, which exists only while it is of any use. */
    #change(groupId, action) {
        const group = this.#groups.get(groupId) ?? new GroupInterest(groupId, this.shared);
        this.#groups.set(groupId, group);
        action(group);
        this.#forgetIfUseless(group);
    }

    #forgetIfUseless(group) {
        if (group.isForgettable) {
            group.stop();
            this.#groups.delete(group.groupId);
        }
    }

    #tell(peer, news) {
        if (this.#news.size === 0) {
            queueMicrotask(() => this.#sendNews());
        }
        if (!this.#news.has(peer)) {
            this.#news.set(peer, []);
        }
        this.#news.get(peer).push(news);
    }

    #sendNews() {
        for (const [peer, news] of this.#news) {
            for (const message of encodeNews(news)) {
                this.host.sendRoutingMessage(peer, message);
            }
        }
        this.#news.clear();
    }

    shutdown() {
        for (const group of this.#groups.values()) {
            group.stop();
        }
    }
}

function randomBetween(min, max) {
    return min + Math.random() * (max - min);
}
