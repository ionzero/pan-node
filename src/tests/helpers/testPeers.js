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

    node.config.identity.peer_identity_file = identityFile;
    node.config.identity.actor_identity_file = identityFile;
    node.config.tls = { enabled: tls };
    return node;
}

/** Returns what one node knows about another one, to add to it. */
export function getEntry(node, { nodeId, urn }) {
    let entry = node.peers.known.find(({ node_id: known }) => known === nodeId);
    if (!entry) {
        entry = { node_id: nodeId, urns: [urn] };
        node.peers.known.push(entry);
    }
    return entry;
}

function addTo(node, listName, item) {
    const section = node.config.peer_server;
    section[listName] = [...section[listName] ?? [], item];
}

/** Lets a node forget another one. */
export function removePeer(node, { nodeId }) {
    const section = node.config.peer_server;
    const isOther = (id) => id !== nodeId;
    node.peers.known = node.peers.known.filter(({ node_id: id }) => isOther(id));
    section.accept_from = section.accept_from?.filter(isOther);
    section.connect_to = section.connect_to?.filter(isOther);
}

/** Lets a peer connect to the node. `peer` is a TestNode, or has the same names. */
export function approve(node, peer) {
    getEntry(node, peer);
    addTo(node, 'accept_from', peer.nodeId);
}

/** Makes one node connect to another when it starts. */
export function dial(from, to, url = to.peerUrl) {
    getEntry(from, to).connect_address = url;
    addTo(from, 'connect_to', to.nodeId);
}
