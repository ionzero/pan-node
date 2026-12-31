// configChecks.js
//
// The rules for a usable configuration. Each check adds a message to
// `problems`, so that someone with several mistakes sees them all at once.

import { isPlainObject } from './defaults.js';
import { checkLimits } from './limitChecks.js';
import { checkSecurity } from './securityChecks.js';
import { checkActors, checkPeering, checkPeers } from './accessChecks.js';
import { checkSuperActors } from './superactor/superActorChecks.js';

const SECTIONS = [
    'identity',
    'tls',
    'node_keys',
    'actor_server',
    'peer_server',
    'group_manager',
    'logging',
    'superactors',
    'routing',
    'queues'
];

const FILES = ['actors_file', 'peers_file'];

// Sections of earlier versions, and what to do about them.
const OLD_SECTIONS = {
    client_server: 'client_server is now called actor_server',
    client_registry: 'client_registry had no settings and can be removed',
    actor_registry: 'actor_registry had no settings and can be removed',
    peer_registry: 'peer_registry had no settings and can be removed',
    special_actor_registry: 'special_actor_registry had no settings and can be removed. See superactors',
    actor_auth_manager: 'actor_auth_manager is now a file of its own, which actors_file names. '
        + 'See src/actors.json5.example',
    actor_router: 'actor_router had no settings and can be removed',
    switch_plane: 'switch_plane is no longer used and can be removed. See routing for the new settings',
    peer_router: 'peer_router is no longer used and can be removed. The node ID is now identity.node_id'
};

const LOG_LEVELS = ['error', 'warn', 'info', 'debug', 'verbose', 'silly'];

/**
 * Adds to the list of problems. The configuration is usable if it stays empty.
 *
 * @param {object} config - With the defaults filled in.
 * @param {string[]} problems
 */
export function checkConfig(config, problems) {
    checkOldSettings(config, problems);
    checkPorts(config, problems);
    checkSecurity(config, problems);
    checkLimits(config, problems);
    checkActors(config.actors, problems);
    checkPeers(config.peers, problems);
    checkPeering(config, problems);
    checkSuperActors(config, problems);

    const level = config.logging?.log_level;
    if (level !== undefined && !LOG_LEVELS.includes(level)) {
        problems.push(`logging.log_level must be one of: ${LOG_LEVELS.join(', ')}`);
    }
}

/** This one is for the configuration as it was given, without defaults. */
export function checkSectionNames(config, problems) {
    for (const name of Object.keys(config)) {
        if (OLD_SECTIONS[name]) {
            problems.push(OLD_SECTIONS[name]);
        } else if (FILES.includes(name)) {
            if (typeof config[name] !== 'string') {
                problems.push(`${name} must be a file name`);
            }
        } else if (!SECTIONS.includes(name)) {
            problems.push(`${name} is not a known section`);
        } else if (!isPlainObject(config[name])) {
            problems.push(`${name} must be an object`);
        }
    }
}

function checkOldSettings(config, problems) {
    if (config.peer_server?.peering !== undefined) {
        problems.push('peer_server.peering is gone. The nodes are now in a file of their own, which peers_file names, '
            + 'and peer_server.connect_to and accept_from hold node IDs. See src/peers.json5.example');
    }
}

function checkPorts(config, problems) {
    for (const sectionName of ['actor_server', 'peer_server']) {
        const port = config[sectionName]?.port;
        const isValidPort = Number.isInteger(port) && port >= 1 && port <= 65535;
        if (port !== undefined && !isValidPort) {
            problems.push(`${sectionName}.port must be a number from 1 to 65535`);
        }
    }

    const actorPort = config.actor_server?.port;
    const peerPort = config.peer_server?.port;
    if (actorPort !== undefined && actorPort === peerPort) {
        problems.push('actor_server.port and peer_server.port must be different');
    }
    const superActorPort = config.superactors?.listen?.port;
    if (superActorPort !== undefined && [actorPort, peerPort].includes(superActorPort)) {
        problems.push('superactors.listen.port must be different from the other ports');
    }
}
