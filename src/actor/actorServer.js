/**
 * actorServer.js
 *
 * Listens for actors. What happens on each connection is in actorSession.js.
 */

import panCore from '../panCore.js';
import { log } from '../utils/log.js';
import { createWebServer } from '../utils/webSocketServer.js';
import { ActorListener } from './ActorListener.js';
import { ActorSession } from './actorSession.js';

/** @param {object} config - The section `actor_server`. */
export async function initialize(config) {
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
