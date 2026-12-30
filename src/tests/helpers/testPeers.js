// testPeers.js
//
// For tests with several nodes.

import fs from 'node:fs';
import path from 'node:path';
import { createVouchsafeIdentity } from 'vouchsafe';
import { TestNode, makeConfig } from './testNode.js';

/** Prepares a node with an identity of its own, without starting it. */
export async function makePeerNode({ tls = false } = {}) {
    const node = new TestNode(await makeConfig());
    const { urn, keypair } = await createVouchsafeIdentity('test-node');
    const identityFile = path.join(node.directory, 'identity.json');
    fs.writeFileSync(identityFile, JSON.stringify({ urn, keypair }));

    node.config.identity.identity_file = identityFile;
    node.config.tls = { enabled: tls };
    node.config.peer_server.peering = { accept_from: [], connect_to: [] };
    return node;
}

/** Lets a peer with this URN connect to the node. */
export function approve(node, urn) {
    node.config.peer_server.peering.accept_from.push({ urn });
}

/** Makes one node connect to another when it starts. */
export function dial(from, to) {
    from.config.peer_server.peering.connect_to.push({ url: to.peerUrl, urn: to.urn });
}
