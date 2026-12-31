// testNode.js
//
// Runs a real node in its own process, the way an operator would. Tests can
// then check what matters most here: whether the process is still running, and
// how it ends. It also lets each test have a node of its own.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const MAIN_FILE = fileURLToPath(new URL('../../main.js', import.meta.url));
const IDENTITY_FILE = fileURLToPath(new URL('../data/pan_server.json', import.meta.url));

const START_TIMEOUT_MS = 10000;
const OUTPUT_TIMEOUT_MS = 5000;
const READY_MESSAGE = 'PAN Node fully online';

/** Asks the operating system for a port that nobody is using. */
export function findFreePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

/**
 * Returns a configuration that works, for a test to change as it needs. TLS is
 * off, except in the tests that are about it. The content of the other two files,
 * actors.json5 and peers.json5, belongs to the TestNode.
 */
export async function makeConfig() {
    return {
        identity: {
            node_id: randomUUID(),
            peer_identity_file: IDENTITY_FILE,
            actor_identity_file: IDENTITY_FILE
        },
        tls: { enabled: false },
        actor_server: { port: await findFreePort() },
        peer_server: { port: await findFreePort() }
    };
}

export class TestNode {
    constructor(config, { mainFile = MAIN_FILE } = {}) {
        this.config = config;
        this.actors = { allow_anyone: true };
        this.peers = { known: [] };
        this.mainFile = mainFile;
        this.output = '';
        this.exitCode = null;
        this.directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-node-test-'));
    }

    get nodeId() {
        return this.config.identity.node_id;
    }

    /** The URN that other nodes know. By default, actors know the same one. */
    get urn() {
        const text = fs.readFileSync(this.config.identity.peer_identity_file, 'utf-8');
        return JSON.parse(text).urn;
    }

    get scheme() {
        return this.config.tls.enabled ? 'wss' : 'ws';
    }

    get actorUrl() {
        return `${this.scheme}://localhost:${this.config.actor_server.port}`;
    }

    get peerUrl() {
        return `${this.scheme}://localhost:${this.config.peer_server.port}`;
    }

    get isRunning() {
        return this.exitCode === null;
    }

    /**
     * Starts the process. Resolves when the node is ready or has ended,
     * whichever comes first, so that a test can also look at a failed start.
     */
    async start() {
        // By default, this file is next to the identity, which many tests share.
        if (this.config.identity) {
            this.config.identity.sequence_file ??= path.join(this.directory, 'sequence');
        }
        const configFile = this.writeFiles();

        // It may have been stopped before.
        this.exitCode = null;
        const earlierLength = this.output.length;
        this.process = spawn(process.execPath, [this.mainFile], {
            cwd: this.directory,
            env: { ...process.env, PAN_CONFIG: configFile }
        });

        this.ended = new Promise((resolve) => {
            this.process.once('exit', (code, signal) => {
                this.exitCode = code ?? signal;
                resolve(this.exitCode);
            });
        });

        const ready = new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                reject(new Error(`The node did not start in time:\n${this.output}`));
            }, START_TIMEOUT_MS);

            const collectOutput = (data) => {
                this.output += data;
                if (this.output.includes(READY_MESSAGE, earlierLength)) {
                    clearTimeout(timer);
                    resolve();
                }
            };
            this.process.stdout.on('data', collectOutput);
            this.process.stderr.on('data', collectOutput);
            this.ended.then(() => {
                clearTimeout(timer);
                resolve();
            });
        });

        await ready;
        return this;
    }

    /** Writes all three configuration files. Returns the name of the main one. */
    writeFiles() {
        const write = (name, content) => {
            const file = path.join(this.directory, name);
            fs.writeFileSync(file, JSON.stringify(content));
            return file;
        };
        write('actors.json5', this.actors);
        write('peers.json5', this.peers);
        return write('config.json5', { actors_file: 'actors.json5', peers_file: 'peers.json5', ...this.config });
    }

    /** Lets the node read its files again, with whatever the test has changed. */
    async reload() {
        this.writeFiles();
        const earlierLength = this.output.length;
        this.process.kill('SIGHUP');
        await this.waitForOutput(/Read the configuration again|Keeping the current settings/, earlierLength);
    }

    /** Resolves when the node has written something that matches to its log. */
    async waitForOutput(pattern, from = 0) {
        const deadline = Date.now() + OUTPUT_TIMEOUT_MS;
        while (!pattern.test(this.output.slice(from))) {
            if (Date.now() > deadline) {
                throw new Error(`Timed out waiting for ${pattern} in:\n${this.output}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
    }

    /** Sends a signal and waits for the process to end. Returns its exit code. */
    async stop(signal = 'SIGTERM') {
        this.process.kill(signal);
        return this.ended;
    }

    /** Ends the process if it is still running, and removes its files. */
    async cleanUp() {
        if (this.process && this.isRunning) {
            await this.stop('SIGKILL');
        }
        fs.rmSync(this.directory, { recursive: true });
    }
}
