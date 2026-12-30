/**
 * actorServer.js
 *
 * Listens for actors. What happens on each connection is in actorSession.js.
 */

import panCore from '../panCore.js';
import { log } from '../utils/log.js';
import { DEFAULT_ACTOR_LIMITS } from '../utils/messageLimits.js';
import { createWebServer } from '../utils/webSocketServer.js';
import { ActorListener } from './ActorListener.js';
import { ActorSession } from './actorSession.js';

const DEFAULT_CONFIG = {
    port: 5295,
    connect_timeout: 3,             // Seconds to send the helo
    auth_timeout: 120,              // Seconds to log in. An app may be asking its user
    allow_reconnect: true,
    reconnect_timeout: 120,         // Seconds to come back with the same address
    ping_interval: 30,              // Seconds of silence before asking whether an actor is there
    silence_timeout: 90,            // Seconds of silence before giving up on it
    max_connections: 5000,
    max_pending_connections: 500    // Connected, but not logged in yet
};

export async function initialize(userConfig = {}) {
    const config = {
        ...DEFAULT_CONFIG,
        ...userConfig,
        spam_protection: { ...DEFAULT_ACTOR_LIMITS, ...userConfig.spam_protection }
    };
    const listener = new ActorListener({
        name: 'actor',
        config,
        webServer: createWebServer(panCore.use('certificate')),
        createSession: (ws, onClose) => new ActorSession(ws, config, onClose)
    });

    await listener.listen({ port: config.port });
    log.info(`[actor] Listening for actors on port ${config.port}`);

    return {
        shutdown: () => listener.shutdown(),
        getStatus: () => ({
            port: config.port,
            connectedActors: panCore.use('actorRegistry').getActorCount()
        })
    };
}

export default {
    initialize
};
