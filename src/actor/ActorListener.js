// ActorListener.js
//
// Accepts connections from actors, or from SuperActors. Each kind has a listener
// of its own, and what happens on a connection is up to its session.

import { WebSocketServer } from 'ws';
import { MAX_PACKET_SIZE } from '@ionzero/pan-util';
import panCore from '../panCore.js';
import { log } from '../utils/log.js';
import { refuseConnection, startListening, stopListening } from '../utils/webSocketServer.js';
import { cleanupActor } from './actorControl.js';
import { createControlMessage } from './actorMessages.js';

// A message a little over the limit is read, and answered with an error. One
// over this size closes the connection before it is read into memory.
const MAX_READ_BYTES = 2 * MAX_PACKET_SIZE;

export class ActorListener {
    #sessions = new Set();
    #isShuttingDown = false;

    /**
     * @param {object} options
     * @param {string} options.name - For the log.
     * @param {object} options.config - The settings of an actor server.
     * @param {http.Server} options.webServer
     * @param {(ws: WebSocket, onClose: function) => ActorSession} options.createSession
     */
    constructor({ name, config, webServer, createSession }) {
        this.name = name;
        this.config = config;
        this.webServer = webServer;
        this.wss = new WebSocketServer({ server: webServer, maxPayload: MAX_READ_BYTES });

        this.wss.on('connection', (ws) => {
            if (this.#isFull()) {
                log.warn(`[${name}] Refused a connection: too many are open`);
                refuseConnection(ws);
                return;
            }
            this.#sessions.add(createSession(ws, (session) => this.#handleClosedSession(session)));
        });

        // The WebSocket server repeats the errors of its web server. listen()
        // reports the ones that matter at startup, so this only keeps a later
        // one from ending the process.
        this.wss.on('error', (error) => {
            log.error(`[${name}] Server error: ${error.message}`);
        });
    }

    #isFull() {
        let pendingCount = 0;
        for (const session of this.#sessions) {
            if (!session.conn) {
                pendingCount++;
            }
        }
        const { max_connections: maxCount, max_pending_connections: maxPending } = this.config;
        return this.#sessions.size >= maxCount || pendingCount >= maxPending;
    }

    #handleClosedSession(session) {
        this.#sessions.delete(session);

        // Nobody can come back to a node that is stopping, and a timer would
        // keep the process alive.
        const { conn } = session;
        if (!conn || this.#isShuttingDown) {
            return;
        }

        // An actor that said goodbye with `disconnect` has been removed already,
        // and one that is back uses another socket by now.
        const actorRegistry = panCore.use('actorRegistry');
        if (actorRegistry.getActor(conn.id) !== conn || conn.ws !== session.ws) {
            return;
        }

        if (this.config.allow_reconnect) {
            log.info(`[${this.name}] ${session.name} lost its connection and may come back`);
            actorRegistry.holdPlace(conn, this.config.reconnect_timeout, () => cleanupActor(conn));
        } else {
            cleanupActor(conn);
        }
    }

    /** @param {object} address - See startListening(). */
    async listen(address) {
        await startListening(this.webServer, address);
    }

    /** Closes the connections for which `isWanted(session)` is true. */
    disconnect(isWanted) {
        for (const session of [...this.#sessions].filter(isWanted)) {
            log.info(`[${this.name}] Disconnecting ${session.name}: the configuration has changed`);
            session.ws.close();
        }
    }

    async shutdown() {
        this.#isShuttingDown = true;
        for (const session of this.#sessions) {
            session.sendControl(createControlMessage('disconnect', { reason: 'The node is shutting down' }));
        }
        await stopListening(this.webServer, this.wss);
        log.info(`[${this.name}] Server stopped`);
    }
}
