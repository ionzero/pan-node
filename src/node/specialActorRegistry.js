/**
 * specialActorRegistry.js
 *
 * Tracks connected special actors and their declared capabilities.
 */

export function initialize(config = {}) {
    const actors = new Map();

    function registerActor(actorId, actorInfo) {
        if (!actorInfo.actorType || !Array.isArray(actorInfo.capabilities)) {
            throw new Error('Invalid actorInfo object');
        }

        actors.set(actorId, {
            actorType: actorInfo.actorType,
            capabilities: actorInfo.capabilities,
        });
    }

    function unregisterActor(actorId) {
        actors.delete(actorId);
    }

    function getActorInfo(actorId) {
        return actors.get(actorId) || null;
    }

    function getActorIds() {
        return Array.from(actors.keys());
    }

    function findActorsByCapability(capability) {
        const matches = [];

        for (const [actorId, info] of actors.entries()) {
            if (info.capabilities.includes(capability)) {
                matches.push(actorId);
            }
        }

        return matches;
    }

    function listActors() {
        const result = [];

        for (const [actorId, info] of actors.entries()) {
            result.push({
                actorId,
                actorType: info.actorType,
                capabilities: info.capabilities
            });
        }

        return result;
    }

    async function shutdown() {
        actors.clear();
    }

    return {
        registerActor,
        unregisterActor,
        getActorInfo,
        findActorsByCapability,
        listActors,
        shutdown,
    };
}

export default {
    initialize
};
