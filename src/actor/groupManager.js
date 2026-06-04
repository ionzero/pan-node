/**
 * groupManager.js
 *
 * Manages group membership and message subscriptions for actor connections.
 *
 * Each actor can join one or more groups and subscribe to specific message types within those groups.
 * Groups are keyed by groupId, and each group maps message types to sets of connection IDs.
 * Also tracks reverse mapping from actor connection IDs to their subscriptions for efficient cleanup.
 */

const MAX_MSG_TYPES = 100;

/**
 * Initializes the group manager and returns the group management API.
 *
 * @param {object} config - Optional config (unused currently).
 * @returns {object} Group manager interface
 */
export async function initialize(config = {}) {
    const groups = new Map(); // groupId → msgType → Set(connIds)

    const actorSubscriptions = new Map(); // connId → groupId → Set(msgTypes)

    /**
     * Registers a connection as a subscriber to specific msgTypes within a group.
     *
     * @param {string} connId - Connection ID of the actor.
     * @param {string} groupId - Group to join.
     * @param {string[]} msgTypes - Message types to subscribe to.
     */
    const joinGroup = (connId, groupId, msgTypes) => {

        // JAYK TODO: join group should modify the msg types for the actor to match what was given.
        // in other words, join reflects EXACTLY the types the actor is interested in, so 
        // existing message_types that aren't in this join request should be removed.

        if (!Array.isArray(msgTypes) || msgTypes.length === 0) {
            throw new Error('msgTypes must be a non-empty array');
        }

        if (!groups.has(groupId)) {
            groups.set(groupId, new Map());
        }

        if (!actorSubscriptions.has(connId)) {
            actorSubscriptions.set(connId, new Map());
        }

        const groupMap = groups.get(groupId);

        const actorGroupSubs = actorSubscriptions.get(connId);

        if (!actorGroupSubs.has(groupId)) {
            actorGroupSubs.set(groupId, new Set());
        }

        const existingTypes = actorGroupSubs.get(groupId);

        msgTypes.forEach((msgType) => {
            if (!groupMap.has(msgType)) {
                groupMap.set(msgType, new Set());
            }

            groupMap.get(msgType).add(connId);

            existingTypes.add(msgType);
        });

        if (existingTypes.size > MAX_MSG_TYPES) {
            throw new Error('Exceeded max ' + MAX_MSG_TYPES + ' msg_types for this actor in this group');
        }
    };

    /**
     * Removes a connection from a specific group and unsubscribes it from all msgTypes in that group.
     *
     * @param {string} connId
     * @param {string} groupId
     */
    const leaveGroup = (connId, groupId) => {
        const actorGroupSubs = actorSubscriptions.get(connId);

        const groupMap = groups.get(groupId);

        if (!actorGroupSubs || !groupMap) {
            return;
        }

        const msgTypes = actorGroupSubs.get(groupId);

        if (msgTypes) {
            for (const msgType of msgTypes) {
                const set = groupMap.get(msgType);

                if (set) {
                    set.delete(connId);

                    if (set.size === 0) {
                        groupMap.delete(msgType);
                    }
                }
            }

            actorGroupSubs.delete(groupId);
        }

        if (groupMap.size === 0) {
            groups.delete(groupId);
        }

        if (actorGroupSubs.size === 0) {
            actorSubscriptions.delete(connId);
        }
    };

    /**
     * Returns the set of connection IDs subscribed to a given group and message type.
     *
     * @param {string} groupId
     * @param {string} msgType
     * @returns {Set<string>} connection IDs
     */
    const getGroupRecipients = (groupId, msgType) => {
        const groupMap = groups.get(groupId);

        return groupMap?.get(msgType) || new Set();
    };

    /**
     * Returns a list of group IDs the given connection is subscribed to.
     *
     * @param {string} connId
     * @returns {string[]} groupIds
     */
    const getActorGroups = (connId) => {
        const subs = actorSubscriptions.get(connId);

        return subs ? Array.from(subs.keys()) : [];
    };

    /**
     * Removes a connection from all groups it has joined.
     *
     * @param {string} connId
     */
    const removeActorFromAllGroups = (connId) => {
        const groupIds = getActorGroups(connId);

        for (const groupId of groupIds) {
            leaveGroup(connId, groupId);
        }
    };

    return {
        joinGroup,
        leaveGroup,
        getGroupRecipients,
        getActorGroups,
        removeActorFromAllGroups,
        shutdown: async () => {
            groups.clear();
            actorSubscriptions.clear();
        }
    };
}

export default {
    initialize
};
