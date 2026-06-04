/**
 * actorRegistry.js
 *
 * Tracks connected actor connections and their session auth keys.
 *
 * Each actor is identified by a connection ID and has an associated random
 * auth key to allow short-term resumption of a session. This is useful for
 * handling temporary disconnects or interruptions in actor connectivity.
 *
 * Exposes functions to register, unregister, resume, and look up actors,
 * as well as a shutdown method to clear the registry.
 */

import panCore from '../panCore.js';
import crypto from 'crypto';

/**
 * Initializes the actor registry.
 *
 * @param {object} config - Optional configuration (unused here).
 * @returns {object} API for interacting with the registry.
 */
export async function initialize(config = {}) {
    const actors = new Map();

    /**
     * Registers a new actor connection.
     *
     * Assigns a random auth key and stores both the connection and key.
     *
     * @param {object} conn - The actor connection object (must include `id`).
     */
    const registerActor = (conn) => {

        actors.set(conn.id, conn);
    };

    /**
     * Unregisters an actor connection by connection ID.
     *
     * @param {string} connId
     */
    const unregisterActor = (connId) => {
        actors.delete(connId);
    };

    /**
     * Retrieves the registered actor connection by connection ID.
     *
     * @param {string} connId
     * @returns {object|undefined}
     */
    const getActor = (connId) => {
        return actors.get(connId);
    };

    /**
     * Returns the current number of connected actors.
     *
     * @returns {number}
     */
    const getActorCount = () => actors.size;

    /**
     * Shuts down the registry and clears all state.
     */
    const shutdown = async () => {
        actors.clear();
        sessions.clear();
    };

    return {
        registerActor,
        unregisterActor,
        getActor,
        getActorCount,
        shutdown
    };
}

export default {
    initialize
};
