// accessChecks.js
//
// Checks everything that says who may connect: actors.json5, peers.json5, and the
// lists of peers in config.json5.
//
// A misspelled setting is a problem here, and not ignored. Otherwise someone
// could be let in, or kept out, without the operator knowing.

import { isPlainObject } from './defaults.js';
import { isTokenList, isUrnList, isUsableNodeId, isVouchsafeUrn, isWebSocketUrl } from './utils/checks.js';

const ACTOR_SETTINGS = ['allow_anyone', 'allowed', 'ask_superactor', 'allow_remote_ping'];
const PEERS_SETTINGS = ['known'];
const PEER_SETTINGS = ['node_id', 'urns', 'name', 'connect_address'];
const CONNECT_SETTINGS = ['node_id', 'credential', 'tokens'];

export function checkActors(actors, problems) {
    checkNames('actors', actors, ACTOR_SETTINGS, problems);
    checkBooleans('actors', actors, ['allow_anyone', 'ask_superactor'], problems);

    if (!Array.isArray(actors.allowed) || !actors.allowed.every(isVouchsafeUrn)) {
        problems.push('actors.allowed must be a list of Vouchsafe URNs');
    }
    const permission = actors.allow_remote_ping;
    const isActorList = Array.isArray(permission) && permission.every(isVouchsafeUrn);
    if (typeof permission !== 'boolean' && !isActorList) {
        problems.push('actors.allow_remote_ping must be true, false or a list of URNs');
    }
}

/** Checks the list of nodes itself, which can be the same for many nodes. */
export function checkPeers(peers, problems) {
    checkNames('peers', peers, PEERS_SETTINGS, problems);

    if (!Array.isArray(peers.known)) {
        problems.push('peers.known must be a list');
        return;
    }
    const nodeIds = new Set();
    peers.known.forEach((peer, index) => {
        const name = `peers.known[${index}]`;
        if (!isPlainObject(peer)) {
            problems.push(`${name} must be an object`);
            return;
        }
        checkPeer(name, peer, problems);

        const nodeId = toKey(peer.node_id);
        if (nodeIds.has(nodeId)) {
            problems.push(`${name}.node_id is in the list twice. One entry can have several urns`);
        }
        nodeIds.add(nodeId);
    });
}

function checkPeer(name, peer, problems) {
    checkNames(name, peer, PEER_SETTINGS, problems);

    if (!isUsableNodeId(peer.node_id)) {
        problems.push(`${name}.node_id must be the UUID of that node`);
    }
    // Without one, we would have to believe whoever says to be that node.
    if (!isUrnList(peer.urns)) {
        problems.push(`${name}.urns must be a list with at least one Vouchsafe URN of that node`);
    }
    if (peer.connect_address !== undefined && !isWebSocketUrl(peer.connect_address)) {
        problems.push(`${name}.connect_address must start with ws:// or wss://`);
    }
}

/** Checks what this node does with the nodes in the list. */
export function checkPeering({ peer_server: section, identity, peers }, problems) {
    if (!isPlainObject(section)) {
        return;
    }
    checkBooleans('peer_server', section, ['only_known_nodes', 'ask_superactor'], problems);

    const known = Array.isArray(peers.known) ? peers.known : [];
    const findPeer = (nodeId) => known.find((peer) => toKey(peer?.node_id) === toKey(nodeId));
    const checkNodeId = (name, nodeId) => {
        if (toKey(nodeId) === toKey(identity?.node_id)) {
            problems.push(`${name} is this node itself`);
        } else if (!findPeer(nodeId)) {
            problems.push(`${name} is not in the list of known nodes, peers_file: ${nodeId}`);
        }
    };

    const { connect_to: connectTo, accept_from: acceptFrom } = section;
    if (Array.isArray(acceptFrom)) {
        acceptFrom.forEach((nodeId, index) => checkNodeId(`peer_server.accept_from[${index}]`, nodeId));
    } else if (acceptFrom !== 'known') {
        problems.push("peer_server.accept_from must be a list of node IDs, or 'known' for every known node");
    }

    if (!Array.isArray(connectTo)) {
        problems.push('peer_server.connect_to must be a list');
        return;
    }
    connectTo.forEach((entry, index) => {
        const name = `peer_server.connect_to[${index}]`;
        const nodeId = isPlainObject(entry) ? entry.node_id : entry;
        checkNodeId(name, nodeId);
        const peer = findPeer(nodeId);
        if (peer && peer.connect_address === undefined) {
            problems.push(`${name} has no connect_address in the list of known nodes: ${nodeId}`);
        }
        if (isPlainObject(entry)) {
            checkLogin(name, entry, problems);
        }
    });
}

function checkLogin(name, entry, problems) {
    checkNames(name, entry, CONNECT_SETTINGS, problems);
    if (!['undefined', 'string'].includes(typeof entry.credential)) {
        problems.push(`${name}.credential must be a Vouchsafe token`);
    }
    if (entry.tokens !== undefined && !isTokenList(entry.tokens)) {
        problems.push(`${name}.tokens must be a list of Vouchsafe tokens`);
    }
}

/** For comparing IDs, whatever someone wrote there. */
function toKey(nodeId) {
    return String(nodeId).toLowerCase();
}

function checkNames(name, settings, knownNames, problems) {
    for (const settingName of Object.keys(settings)) {
        if (!knownNames.includes(settingName)) {
            problems.push(`${name}.${settingName} is not a known setting`);
        }
    }
}

function checkBooleans(name, settings, settingNames, problems) {
    for (const settingName of settingNames) {
        if (!['undefined', 'boolean'].includes(typeof settings[settingName])) {
            problems.push(`${name}.${settingName} must be true or false`);
        }
    }
}
