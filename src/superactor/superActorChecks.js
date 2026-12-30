// superActorChecks.js
//
// Checks the parts of the configuration that are about SuperActors.

import { isVouchsafeUrn } from '../utils/checks.js';

export const ACCEPT_FROM_OUTSIDE = ['none', 'peers', 'network'];

const ADMIT_PURPOSE = 'pan-node:admit:v1';

// The characters that Vouchsafe allows.
const PURPOSE_PATTERN = /^[a-z0-9_:-]+$/;

export function checkSuperActors(config, problems) {
    const section = config.superactors ?? {};
    const allowed = section.allowed ?? [];

    if (!Array.isArray(allowed)) {
        problems.push('superactors.allowed must be a list');
        return;
    }
    checkAllowed(allowed, problems);
    checkListen(section.listen, problems);

    const { accept_from_outside: outside, control_group_max_ttl: maxTtl } = section;
    if (outside !== undefined && !ACCEPT_FROM_OUTSIDE.includes(outside)) {
        problems.push(`superactors.accept_from_outside must be one of: ${ACCEPT_FROM_OUTSIDE.join(', ')}`);
    }
    // 0 is a good value here, so this is not one of the limits in limitChecks.js.
    const isValidTtl = Number.isInteger(maxTtl) && maxTtl >= 0 && maxTtl <= 255;
    if (maxTtl !== undefined && !isValidTtl) {
        problems.push('superactors.control_group_max_ttl must be a number from 0 to 255');
    }

    checkQuestions(config, allowed, problems);
}

function checkAllowed(allowed, problems) {
    const urns = new Set();
    allowed.forEach((entry, index) => {
        const name = `superactors.allowed[${index}]`;
        if (!isVouchsafeUrn(entry?.urn)) {
            problems.push(`${name}.urn must be a Vouchsafe URN`);
        } else if (urns.has(entry.urn)) {
            problems.push(`${name}.urn is in the list twice`);
        }
        urns.add(entry?.urn);

        const purposes = entry?.purposes;
        const isPurpose = (value) => typeof value === 'string' && PURPOSE_PATTERN.test(value);
        if (!Array.isArray(purposes) || !purposes.every(isPurpose)) {
            problems.push(`${name}.purposes must be a list of purposes, such as 'pan-node:peers:v1'`);
        }
    });
}

function checkListen(listen, problems) {
    if (listen === undefined) {
        return;
    }
    const { port, host, socket_file: socketFile } = listen ?? {};

    if ((port === undefined) === (socketFile === undefined)) {
        problems.push('superactors.listen must have either a port or a socket_file');
        return;
    }
    const isValidPort = Number.isInteger(port) && port >= 1 && port <= 65535;
    if (port !== undefined && !isValidPort) {
        problems.push('superactors.listen.port must be a number from 1 to 65535');
    }
    if (socketFile !== undefined && typeof socketFile !== 'string') {
        problems.push('superactors.listen.socket_file must be a file name');
    }
    if (host !== undefined && (typeof host !== 'string' || port === undefined)) {
        problems.push('superactors.listen.host must be an address, and needs a port');
    }
}

/** A node that asks someone who cannot answer would refuse everyone. */
function checkQuestions(config, allowed, problems) {
    const { order = ['local'], methods = {} } = config.actor_auth_manager ?? {};
    const asksAboutActors = Array.isArray(order) && order.some((name) => methods[name]?.type === 'superactor');
    const askAboutPeers = config.peer_server?.peering?.ask_superactor;

    if (askAboutPeers !== undefined && typeof askAboutPeers !== 'boolean') {
        problems.push('peer_server.peering.ask_superactor must be true or false');
    }

    const canAnyoneAnswer = allowed.some((entry) => entry?.purposes?.includes?.(ADMIT_PURPOSE));
    if ((asksAboutActors || askAboutPeers === true) && !canAnyoneAnswer) {
        problems.push(`The node should ask a SuperActor about logins, but none in superactors.allowed has the purpose ${ADMIT_PURPOSE}`);
    }
}
