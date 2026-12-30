// PeerCommands.js
//
// The commands of the purpose pan-node:peers:v1, with which SuperActors manage
// the connections to other nodes (see NodeCommands.md).

import panCore from '../panCore.js';
import { PeerListError } from '../node/PeerList.js';
import { isVouchsafeUrn, isWebSocketUrl } from '../utils/checks.js';
import { CommandError, invalidContent } from './CommandError.js';

// Node.js cannot wait or count much longer, and nobody needs to.
const MAX_SECONDS = 10 * 365 * 24 * 3600;
const MAX_TOKENS = 50;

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

    #accept({ urn, seconds = null }) {
        checkPeerUrn(urn);
        const isValidTime = seconds === null || (Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_SECONDS);
        if (!isValidTime) {
            throw invalidContent('`seconds` must be a number above 0');
        }
        changePeerList((peerList) => peerList.accept(urn, seconds));
    }

    #connect({ urn, url, credential, tokens }) {
        checkPeerUrn(urn);
        if (!isWebSocketUrl(url)) {
            throw invalidContent('`url` must start with ws:// or wss://');
        }
        if (credential !== undefined && typeof credential !== 'string') {
            throw invalidContent('`credential` must be a token');
        }
        const isTokenList = Array.isArray(tokens) && tokens.length <= MAX_TOKENS
            && tokens.every((token) => typeof token === 'string');
        if (tokens !== undefined && !isTokenList) {
            throw invalidContent(`\`tokens\` must be a list of at most ${MAX_TOKENS} tokens`);
        }
        changePeerList((peerList) => peerList.connect({ urn, url, credential, tokens }));
    }

    #remove({ urn }) {
        checkPeerUrn(urn);
        changePeerList((peerList) => peerList.remove(urn));
        // Also if it was here only because someone approved its login.
        findLink(urn)?.close();
    }

    /** Every node that we know of, connected or not. */
    #describePeers() {
        const descriptions = new Map();
        for (const description of panCore.use('nodeServer').peerList.describe()) {
            descriptions.set(description.urn, { ...description, connected: false });
        }
        for (const link of panCore.use('peerRegistry').getAllPeers()) {
            const known = descriptions.get(link.remoteUrn) ?? { accept: false, in_config: false };
            descriptions.set(link.remoteUrn, { ...known, ...describeLink(link), connected: true });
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
    return { urn: remoteUrn, node_id: remoteNodeId, direction: role };
}

function findLink(urn) {
    const links = panCore.use('peerRegistry').getAllPeers();
    return links.find((link) => link.remoteUrn === urn);
}

function checkPeerUrn(urn) {
    if (!isVouchsafeUrn(urn)) {
        throw invalidContent('`urn` must be the Vouchsafe URN of a node');
    }
    if (urn === panCore.use('identity').urn) {
        throw invalidContent('`urn` is this node itself');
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
