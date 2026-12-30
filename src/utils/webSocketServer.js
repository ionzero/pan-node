// webSocketServer.js
//
// Starting and stopping, for the servers of actors, SuperActors and peers alike.

import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';

// How long connected clients get to close politely before they are cut off.
const CLOSE_GRACE_MS = 1000;

// WebSocket close code for "try again later".
export const CLOSE_TRY_AGAIN_LATER = 1013;

/** Creates the server that WebSockets connect to, with TLS unless it is off. */
export function createWebServer(certificate) {
    if (!certificate.isEnabled) {
        return http.createServer();
    }

    const server = https.createServer(certificate.getServerOptions());
    certificate.addServer(server);
    return server;
}

/** Refuses a connection because there are too many. */
export function refuseConnection(socket) {
    // It can still fail while it is closing, and an 'error' event that nobody
    // listens for ends the process.
    socket.on('error', () => {});
    socket.close(CLOSE_TRY_AGAIN_LATER, 'node is full');
}

/**
 * Starts listening. Resolves once that works, and rejects if it does not, for
 * example because another program is using the port.
 *
 * @param {http.Server} httpServer
 * @param {object} address - Either a `port`, with an optional `host`, or a
 *   `socketFile` for a unix socket that only our own user can open.
 */
export async function startListening(httpServer, { port, host, socketFile }) {
    if (socketFile === undefined) {
        await listen(httpServer, { port, host });
        return;
    }

    await removeLeftoverSocket(socketFile);

    // The file gets its permissions when it is created, from the umask. Changing
    // them afterwards would leave a moment in which others could connect.
    // listen() creates the file at once, so nothing else sees this umask.
    const oldMask = process.umask(0o177);
    let isListening;
    try {
        isListening = listen(httpServer, { path: socketFile });
    } finally {
        process.umask(oldMask);
    }
    await isListening;
}

function listen(httpServer, options) {
    return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(options, () => {
            httpServer.off('error', reject);
            resolve();
        });
    });
}

/**
 * Removes the socket file of a node that crashed. The file stays behind, and
 * nobody could listen there again. Leaves it alone if anyone still answers, and
 * if it is another kind of file. Listening then fails with a clear error.
 */
async function removeLeftoverSocket(socketFile) {
    const isSocket = fs.lstatSync(socketFile, { throwIfNoEntry: false })?.isSocket() ?? false;
    if (isSocket && !await isAnyoneListening(socketFile)) {
        fs.unlinkSync(socketFile);
    }
}

function isAnyoneListening(socketFile) {
    return new Promise((resolve) => {
        const socket = net.connect(socketFile);
        socket.once('connect', () => {
            socket.destroy();
            resolve(true);
        });
        // Anything else, such as a missing permission, is no reason to delete it.
        socket.once('error', (error) => resolve(error.code !== 'ECONNREFUSED'));
    });
}

/**
 * Closes every connection and stops listening.
 *
 * An HTTP server finishes closing only when its last connection has ended, and
 * a WebSocket can stay open forever. So clients are first asked to close, and
 * the ones that have not done so in time are disconnected.
 */
export function stopListening(httpServer, webSocketServer) {
    for (const socket of webSocketServer.clients) {
        socket.close(1001, 'node is shutting down');
    }

    const cutOffTimer = setTimeout(() => {
        for (const socket of webSocketServer.clients) {
            socket.terminate();
        }
    }, CLOSE_GRACE_MS);

    return new Promise((resolve) => {
        webSocketServer.close();
        httpServer.close(() => {
            clearTimeout(cutOffTimer);
            resolve();
        });
    });
}
