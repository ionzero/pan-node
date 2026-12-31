/**
 * actorRegistry.js
 *
 * The actors of this node, by connection ID. An actor that lost its connection
 * stays here for a while, so that it can come back with the same address.
 */

export async function initialize() {
    const actors = new Map();         // connId → ActorConnection
    const removalTimers = new Map();  // connId → timer, while disconnected

    function registerActor(conn) {
        actors.set(conn.id, conn);
    }

    function unregisterActor(connId) {
        clearTimeout(removalTimers.get(connId));
        removalTimers.delete(connId);
        actors.get(connId)?.end();
        actors.delete(connId);
    }

    function getActor(connId) {
        return actors.get(connId);
    }

    function getActorCount() {
        return actors.size;
    }

    /**
     * Keeps a disconnected actor's place. Calls `onExpired` if it does not come
     * back in time. That should remove the actor.
     */
    function holdPlace(conn, seconds, onExpired) {
        conn.detachSocket();
        removalTimers.set(conn.id, setTimeout(onExpired, seconds * 1000));
    }

    /**
     * Finds the place of a returning actor. Returns null if there is no such
     * place, or if it belongs to another identity. An actor cannot take the place
     * of a SuperActor, or the other way round, even with the same identity.
     *
     * The place may still have a socket. An actor usually notices a broken
     * connection before the node does, and should not lose its address because
     * of that. It has proved that it is the same identity, so the old socket is
     * closed.
     */
    function resumeActor(connId, urn, isSuperActor) {
        const conn = actors.get(connId);
        if (!conn || conn.urn !== urn || conn.isSuperActor !== isSuperActor) {
            return null;
        }

        clearTimeout(removalTimers.get(connId));
        removalTimers.delete(connId);

        const oldSocket = conn.ws;
        conn.detachSocket();
        oldSocket?.close();
        return conn;
    }

    async function shutdown() {
        for (const timer of removalTimers.values()) {
            clearTimeout(timer);
        }
        removalTimers.clear();
        for (const conn of actors.values()) {
            conn.end();
        }
        actors.clear();
    }

    return {
        registerActor,
        unregisterActor,
        getActor,
        getActorCount,
        holdPlace,
        resumeActor,
        shutdown
    };
}

export default {
    initialize
};
