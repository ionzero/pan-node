// superActorServer.js
//
// Listens for SuperActors, on a unix socket unless the operator chose a port.
// Without any SuperActor in the configuration, it does not listen at all.

import http from 'http';
import { DEFAULT_ACTOR_LIMITS } from '../utils/messageLimits.js';
import panCore from '../panCore.js';
import { ActorListener } from '../actor/ActorListener.js';
import { log } from '../utils/log.js';
import { createWebServer } from '../utils/webSocketServer.js';
import { SuperActorSession } from './SuperActorSession.js';

const LOCALHOST = '127.0.0.1';

const DEFAULT_CONFIG = {
    allowed: [],
    accept_from_outside: 'none',
    control_group_max_ttl: 0,
    connect_timeout: 3,         // Seconds, as for actors
    auth_timeout: 10,
    allow_reconnect: true,
    reconnect_timeout: 120,
    ping_interval: 30,
    silence_timeout: 90,
    max_connections: 100,
    max_pending_connections: 20
};

/**
 * @param {object} userConfig - The section `superactors`.
 * @param {object} options
 * @param {string} options.defaultSocketFile
 * @param {SuperActorAccess} options.access
 * @param {ControlPlane} options.controlPlane
 */
export async function initialize(userConfig = {}, { defaultSocketFile, access, controlPlane }) {
    const config = {
        ...DEFAULT_CONFIG,
        ...userConfig,
        spam_protection: { ...DEFAULT_ACTOR_LIMITS, ...userConfig.spam_protection }
    };
    if (config.allowed.length === 0) {
        return { shutdown: async () => {} };
    }

    const { port, host = LOCALHOST, socket_file: socketFile = defaultSocketFile } = config.listen ?? {};
    const usesPort = port !== undefined;

    const listener = new ActorListener({
        name: 'superactor',
        config,
        // Only programs on this machine can reach the socket, and nobody can
        // listen in on it. So it needs no TLS.
        webServer: usesPort ? createWebServer(panCore.use('certificate')) : http.createServer(),
        createSession: (ws, onClose) => new SuperActorSession(ws, config, onClose, { access, controlPlane })
    });

    await listener.listen(usesPort ? { port, host } : { socketFile });
    log.info(`[superactor] Listening for SuperActors on ${usesPort ? `${host}:${port}` : socketFile}`);

    return { shutdown: () => listener.shutdown() };
}

export default {
    initialize
};
