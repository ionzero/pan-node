// Random networks in which connections, nodes and members keep coming and going.
// Whatever happened before, everything must be right again once it is quiet.

import assert from 'node:assert/strict';
import { ChangingNetwork, randomInteger } from './helpers/changingNetwork.js';
import { HOUR, MINUTE } from './helpers/tableMesh.js';

const ROUNDS = 15;

describe('Routing while the network changes', function() {
    this.timeout(60000);

    async function makeChangedNetwork() {
        const network = await ChangingNetwork.create(4 + randomInteger(10));
        for (let i = 0; i < 40; i++) {
            network.changeSomething();
            network.changeMembership();
            await network.mesh.pass(Math.random() * 6 * MINUTE);
        }
        await network.mesh.pass(3 * HOUR);
        return network;
    }

    it('reaches every node again, with no route left over', async () => {
        for (let round = 0; round < ROUNDS; round++) {
            const network = await makeChangedNetwork();

            for (const [start, from] of network.nodes.entries()) {
                const reachable = network.findReachable(start);
                for (const [number, to] of network.nodes.entries()) {
                    if (number === start) {
                        continue;
                    }
                    const isExpected = reachable.has(number);
                    assert.equal(await network.mesh.canReach(from, to), isExpected);
                    const route = from.routing.connectionForNode(to.nodeId);
                    assert.equal(route !== null, isExpected, 'a route is left over or missing');
                }
            }
        }
    });

    it('reaches every member again, and no interest is left over', async () => {
        for (let round = 0; round < ROUNDS; round++) {
            const network = await makeChangedNetwork();
            const { mesh, nodes, groupId, members } = network;

            for (const [start, from] of nodes.entries()) {
                const reachable = network.findReachable(start);
                const expected = nodes.filter((node, number) => reachable.has(number) && members.has(number));
                assert.deepEqual(await mesh.sendToGroup(from, groupId, nodes), expected);
            }

            for (const number of members) {
                mesh.leave(nodes[number], groupId);
            }
            await mesh.pass(3 * HOUR);
            for (const { routing } of nodes) {
                assert.equal(routing.groupPlugin.groupCount, 0);
            }
        }
    });
});
