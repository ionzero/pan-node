/**
 * groupManager.js
 *
 * Remembers which local actors are in which groups, and which message types
 * each of them wants. Actors on other nodes are not known here.
 */

const DEFAULT_CONFIG = {
    max_groups: 10000,              // Different groups on this node
    max_groups_per_actor: 100,
    max_message_types: 100          // Per actor, in one group
};

/**
 * Thrown when an actor may not join. `code` is one of the errors for
 * join_group_reply in ControlMessages.md.
 */
export class JoinError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'JoinError';
        this.code = code;
    }
}

/**
 * @param {object} [userConfig]
 * @param {object} [listeners] - Told when this node as a whole starts or stops
 *   wanting messages from a group. Actors that only send do not count.
 * @param {(groupId: string) => void} [listeners.onInterestStarted]
 * @param {(groupId: string) => void} [listeners.onInterestEnded]
 */
export async function initialize(userConfig = {}, listeners = {}) {
    const config = { ...DEFAULT_CONFIG, ...userConfig };

    // The same memberships, stored twice, so that both questions are quick:
    // "who gets this message?" for every message, and "what was this actor in?"
    // when it leaves.
    const groups = new Map();       // groupId → Map(connId → Set(message types))
    const actorGroups = new Map();  // connId → Set(groupId)

    // Groups from which at least one actor here wants to receive something.
    const wantedGroups = new Set();

    /** Throws a JoinError if this join is over a limit. Changes nothing. */
    function checkLimits(connId, groupId, messageTypeCount) {
        if (messageTypeCount > config.max_message_types) {
            throw new JoinError('too_many_types', `At most ${config.max_message_types} message types per group`);
        }

        const joined = actorGroups.get(connId);
        const isNewForActor = !joined?.has(groupId);
        if (isNewForActor && joined?.size >= config.max_groups_per_actor) {
            throw new JoinError('too_many_groups', `At most ${config.max_groups_per_actor} groups per actor`);
        }

        const isNewForNode = !groups.has(groupId);
        if (isNewForNode && groups.size >= config.max_groups) {
            throw new JoinError('too_many_groups', 'This node cannot take any more groups');
        }
    }

    /** Must be called after every change to a group. */
    function updateInterest(groupId) {
        const members = groups.get(groupId) ?? new Map();
        const memberTypes = [...members.values()];
        const isWanted = memberTypes.some((messageTypes) => messageTypes.size > 0);

        if (isWanted && !wantedGroups.has(groupId)) {
            wantedGroups.add(groupId);
            listeners.onInterestStarted?.(groupId);
        } else if (!isWanted && wantedGroups.has(groupId)) {
            wantedGroups.delete(groupId);
            listeners.onInterestEnded?.(groupId);
        }
    }

    /**
     * Adds an actor to a group. `messageTypes` replaces any earlier list. It
     * may be empty, for an actor that only sends.
     *
     * Every check comes before the first change, so a join that fails leaves
     * the earlier membership as it was.
     */
    function joinGroup(connId, groupId, messageTypes) {
        const uniqueTypes = new Set(messageTypes);
        checkLimits(connId, groupId, uniqueTypes.size);

        if (!groups.has(groupId)) {
            groups.set(groupId, new Map());
        }
        groups.get(groupId).set(connId, uniqueTypes);

        if (!actorGroups.has(connId)) {
            actorGroups.set(connId, new Set());
        }
        actorGroups.get(connId).add(groupId);
        updateInterest(groupId);
    }

    /** Does nothing if the actor is not in the group. */
    function leaveGroup(connId, groupId) {
        const members = groups.get(groupId);
        members?.delete(connId);
        if (members?.size === 0) {
            groups.delete(groupId);
        }

        const joined = actorGroups.get(connId);
        joined?.delete(groupId);
        if (joined?.size === 0) {
            actorGroups.delete(connId);
        }
        updateInterest(groupId);
    }

    function isInGroup(connId, groupId) {
        return actorGroups.get(connId)?.has(groupId) ?? false;
    }

    /** Returns the connection IDs of the members that want this message type. */
    function getGroupRecipients(groupId, messageType) {
        const recipients = new Set();
        const members = groups.get(groupId) ?? new Map();

        for (const [connId, messageTypes] of members) {
            if (messageTypes.has(messageType)) {
                recipients.add(connId);
            }
        }
        return recipients;
    }

    function getActorGroups(connId) {
        return [...(actorGroups.get(connId) ?? [])];
    }

    function removeActorFromAllGroups(connId) {
        // getActorGroups returns a copy, so leaving a group here is safe.
        for (const groupId of getActorGroups(connId)) {
            leaveGroup(connId, groupId);
        }
    }

    return {
        joinGroup,
        leaveGroup,
        isInGroup,
        getGroupRecipients,
        getActorGroups,
        removeActorFromAllGroups,
        shutdown: async () => {
            groups.clear();
            actorGroups.clear();
        }
    };
}

export default {
    initialize
};
