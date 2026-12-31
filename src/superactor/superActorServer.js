// superActorServer.js
//
// Listens for SuperActors, on a unix socket unless the operator chose a port.
// Without any SuperActor in the configuration, it does not listen at all.

import http from 'http';
import panCore from '../panCore.js';
import { ActorListener } from '../actor/ActorListener.js';
import { log } from '../utils/log.js';
import { createWebServer } from '../utils/webSocketServer.js';
import { SuperActorSession } from './SuperActorSession.js';

const LOCALHOST = '127.0.0.1';

/**
 * @param {object} config - The section `superactors`.
 * @param {object} options
 * @param {string} options.defaultSocketFile
 * @param {SuperActorAccess} options.access
 * @param {ControlPlane} options.controlPlane
 */
export async function initialize(config, { defaultSocketFile, access, controlPlane }) {
    if (config.allowed.length === 0) {
        return { updateAccess: () => {}, shutdown: async () => {} };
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

    return {
        /** Must be called when `allowed` has changed. */
        updateAccess: () => {
            const restricted = access.update(config.allowed);
            // Anything that it asked for with a purpose that it has lost ends too.
            // It can come back at once with what it still has.
            listener.disconnect(({ conn }) => restricted.includes(conn?.urn));
        },
        shutdown: () => listener.shutdown()
    };
}

export default {
    initialize
};
