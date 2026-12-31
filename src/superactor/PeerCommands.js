// PeerCommands.js
//
// The commands of the purpose pan-node:peers:v1, with which SuperActors manage
// the connections to other nodes (see NodeCommands.md).

import panCore from '../panCore.js';
import { PeerListError } from '../node/PeerList.js';
import { MAX_TOKENS, isTokenList, isUrnList, isUsableNodeId, isWebSocketUrl } from '../utils/checks.js';
import { CommandError, invalidContent } from './CommandError.js';

// Node.js cannot wait or count much longer, and nobody needs to.
const MAX_SECONDS = 10 * 365 * 24 * 3600;

export class PeerCommands {
    purpose = 'pan-node:peers:v1';

    #watchers = new Map();  // session → the client of its `watch` command

    constructor() {
        panCore.use('peerRegistry').onChange((event, link) => this.#tellWatchers(event, link));
    }

    handle({ content }, client) {
        switch (content.command) {
            case 'accept':
                return this.#accept(content);
            case 'connect':
                return this.#connect(content);
            case 'remove':
                return this.#remove(content);
            case 'list':
                return { peers: this.#describePeers() };
            case 'watch':
                this.#watchers.set(client.session, client);
                return { peers: this.#describePeers() };
            default:
                throw invalidContent('There is no such command');
        }
    }

    #accept({ node_id: nodeId, urns, seconds = null }) {
        checkPeer(nodeId, urns);
        const isValidTime = seconds === null || (Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_SECONDS);
        if (!isValidTime) {
            throw invalidContent('`seconds` must be a number above 0');
        }
        changePeerList((peerList) => peerList.accept(nodeId.toLowerCase(), urns, seconds));
    }

    #connect({ node_id: nodeId, urns, url, credential, tokens }) {
        checkPeer(nodeId, urns);
        if (!isWebSocketUrl(url)) {
            throw invalidContent('`url` must start with ws:// or wss://');
        }
        if (credential !== undefined && typeof credential !== 'string') {
            throw invalidContent('`credential` must be a token');
        }
        if (tokens !== undefined && !isTokenList(tokens)) {
            throw invalidContent(`\`tokens\` must be a list of at most ${MAX_TOKENS} tokens`);
        }
        changePeerList((peerList) => peerList.connect(nodeId.toLowerCase(), urns, url, { credential, tokens }));
    }

    #remove({ node_id: givenId }) {
        checkNodeId(givenId);
        const nodeId = givenId.toLowerCase();
        changePeerList((peerList) => peerList.remove(nodeId));
        // Also if it was here only because someone approved its login.
        panCore.use('peerRegistry').getPeer(nodeId)?.close();
    }

    /** Every node that we know of, connected or not. */
    #describePeers() {
        const descriptions = new Map();
        for (const description of panCore.use('nodeServer').peerList.describe()) {
            descriptions.set(description.node_id, { ...description, connected: false });
        }
        for (const link of panCore.use('peerRegistry').getAllPeers()) {
            const { remoteNodeId: nodeId } = link;
            const known = descriptions.get(nodeId) ?? { urns: [link.remoteUrn], accept: false, in_config: false };
            descriptions.set(nodeId, { ...known, ...describeLink(link), connected: true });
        }
        return [...descriptions.values()];
    }

    #tellWatchers(event, link) {
        for (const client of this.#watchers.values()) {
            client.send({ status: 'ok', event, peer: describeLink(link) });
        }
    }

    forget(session) {
        this.#watchers.delete(session);
    }
}

function describeLink({ remoteUrn, remoteNodeId, role }) {
    return { node_id: remoteNodeId, urn: remoteUrn, direction: role };
}

function checkPeer(nodeId, urns) {
    checkNodeId(nodeId);
    if (!isUrnList(urns)) {
        throw invalidContent('`urns` must be a list with at least one Vouchsafe URN');
    }
}

function checkNodeId(nodeId) {
    if (!isUsableNodeId(nodeId)) {
        throw invalidContent('`node_id` must be the UUID of a node');
    }
    if (nodeId.toLowerCase() === panCore.getNodeId()) {
        throw invalidContent('`node_id` is this node itself');
    }
}

function changePeerList(change) {
    try {
        change(panCore.use('nodeServer').peerList);
    } catch (error) {
        if (error instanceof PeerListError) {
            throw new CommandError('declined', error.reason);
        }
        throw error;
    }
}
