// configChecks.js
//
// The rules for a usable configuration. Each check adds a message to
// `problems`, so that someone with several mistakes sees them all at once.

import { checkPingPermission } from './actor/remotePings.js';
import { checkLimits } from './limitChecks.js';
import { checkSecurity } from './securityChecks.js';
import { checkSuperActors } from './superactor/superActorChecks.js';

const SECTIONS = [
    'identity',
    'tls',
    'node_keys',
    'actor_server',
    'peer_server',
    'actor_auth_manager',
    'group_manager',
    'logging',
    'actor_registry',
    'peer_registry',
    'superactors',
    'routing'
];

// Sections of earlier versions, and what to do about them.
const OLD_SECTIONS = {
    client_server: 'client_server is now called actor_server',
    client_registry: 'client_registry is now called actor_registry',
    special_actor_registry: 'special_actor_registry had no settings and can be removed. See superactors',
    actor_router: 'actor_router had no settings and can be removed',
    switch_plane: 'switch_plane is no longer used and can be removed. See routing for the new settings',
    peer_router: 'peer_router is no longer used and can be removed. The node ID now comes from the identity'
};

const LOG_LEVELS = ['error', 'warn', 'info', 'debug', 'verbose', 'silly'];

/** Returns a list of problems. The configuration is usable if it is empty. */
export function checkConfig(config) {
    const problems = [];

    checkSectionNames(config, problems);
    checkPorts(config, problems);
    checkSecurity(config, problems);
    checkLimits(config, problems);
    checkPingPermission(config, problems);
    checkSuperActors(config, problems);

    const level = config.logging?.log_level;
    if (level !== undefined && !LOG_LEVELS.includes(level)) {
        problems.push(`logging.log_level must be one of: ${LOG_LEVELS.join(', ')}`);
    }

    return problems;
}

function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkSectionNames(config, problems) {
    for (const name of Object.keys(config)) {
        if (OLD_SECTIONS[name]) {
            problems.push(OLD_SECTIONS[name]);
        } else if (!SECTIONS.includes(name)) {
            problems.push(`${name} is not a known section`);
        } else if (!isObject(config[name])) {
            problems.push(`${name} must be an object`);
        }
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
