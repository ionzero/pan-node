// Connecting again to a peer after the connection is lost.

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PeerDialer } from '../node/PeerDialer.js';
import { approve, dial, makePeerNode } from './helpers/testPeers.js';

describe('Redialing a peer', function() {
    this.timeout(20000);

    describe('on real nodes', () => {
        let a;
        let b;

        beforeEach(async () => {
            a = await makePeerNode();
            b = await makePeerNode();
            a.config.peer_server.redial_delay_min = 0.2;
            b.config.peer_server.redial_delay_min = 0.2;
            approve(b, a);
            dial(a, b);
        });

        afterEach(() => Promise.all([a.cleanUp(), b.cleanUp()]));

        const countLogins = (node) => node.output.split(/connected \(outbound\)/).length - 1;

        it('connects to a peer that starts later', async () => {
            await a.start();
            await a.waitForOutput(/Connection error/);
            await b.start();
            await a.waitForOutput(/connected \(outbound\)/);
        });

        it('connects again when the peer comes back after a crash', async () => {
            await b.start();
            await a.start();
            await a.waitForOutput(/connected \(outbound\)/);

            await b.stop('SIGKILL');
            await a.waitForOutput(/disconnected/);
            await b.start();
            await a.waitForOutput(/connected \(outbound\)[^]*connected \(outbound\)/);
        });

        it('keeps one connection when both dial', async () => {
            approve(a, b);
            dial(b, a);
            await b.start();
            await a.start();
            await a.waitForOutput(/connected \((in|out)bound\)/);
            // Enough time for several tries, if there were any.
            await new Promise((resolve) => setTimeout(resolve, 500));
            const [before, disconnectsBefore] = [countLogins(a) + countLogins(b), a.output.split('disconnected').length];
            await new Promise((resolve) => setTimeout(resolve, 1500));
            assert.equal(countLogins(a) + countLogins(b), before);
            assert.equal(a.output.split('disconnected').length, disconnectsBefore);
        });

        it('does not keep the node from stopping', async () => {
            await a.start();
            await a.waitForOutput(/Connection error/);
            assert.equal(await a.stop(), 0);
        });
    });

    describe('waits', () => {
        const realSetTimeout = globalThis.setTimeout;
        const realRandom = Math.random;
        let delays;
        let sockets;
        let isConnected;
        let dialer;
        let runTimer;

        beforeEach(() => {
            delays = [];
            sockets = [];
            isConnected = false;
            Math.random = () => 1;
            globalThis.setTimeout = (callback, delay) => {
                delays.push(delay);
                runTimer = callback;
            };
            dialer = new PeerDialer({
                dial: () => {
                    const socket = new EventEmitter();
                    socket.terminate = () => socket.emit('close');
                    sockets.push(socket);
                    return socket;
                },
                isConnected: () => isConnected,
                minDelay: 1000,
                maxDelay: 5000,
                restartWindow: 0
            });
            dialer.start();
        });

        afterEach(() => {
            globalThis.setTimeout = realSetTimeout;
            Math.random = realRandom;
        });

        const fail = () => sockets.at(-1).emit('close');

        it('twice as long each time, up to the limit', () => {
            for (let i = 0; i < 5; i++) {
                fail();
                runTimer();
            }
            assert.deepEqual(delays, [1000, 2000, 4000, 5000, 5000]);
        });

        it('no longer each time while the peer may only be restarting', () => {
            dialer.options.restartWindow = 10000;
            const realNow = performance.now;
            const now = realNow.call(performance);
            for (const seconds of [1, 4, 9, 11, 13, 17]) {
                performance.now = () => now + seconds * 1000;
                fail();
                runTimer();
            }
            performance.now = realNow;
            assert.deepEqual(delays, [1000, 1000, 1000, 1000, 2000, 4000]);
        });

        it('briefly again after the peer was connected to us', () => {
            dialer.options.restartWindow = 10000;
            const realNow = performance.now;
            const now = realNow.call(performance);
            fail();
            performance.now = () => now + 100 * 1000;
            isConnected = true;
            runTimer();
            isConnected = false;
            performance.now = () => now + 105 * 1000;
            runTimer();
            fail();
            runTimer();
            fail();
            performance.now = realNow;
            assert.deepEqual(delays, [1000, 1000, 1000, 1000]);
        });

        it('a random part less, but at least half', () => {
            Math.random = () => 0;
            fail();
            assert.deepEqual(delays, [500]);
        });

        it('briefly again after a connection that lasted', () => {
            fail();
            runTimer();
            fail();
            runTimer();
            const realNow = performance.now;
            const now = realNow.call(performance);
            performance.now = () => now + 61 * 1000;
            fail();
            performance.now = realNow;
            assert.deepEqual(delays, [1000, 2000, 1000]);
        });

        it('without dialing while the peer is connected to us', () => {
            fail();
            isConnected = true;
            runTimer();
            assert.equal(sockets.length, 1);
            isConnected = false;
            runTimer();
            assert.equal(sockets.length, 2);
        });

        it('no longer after stop()', () => {
            dialer.stop();
            assert.deepEqual(delays, []);
        });
    });
});
