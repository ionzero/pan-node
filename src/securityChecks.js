// securityChecks.js
//
// Checks the parts of the configuration that decide who this node is, how its
// connections are protected, and who may connect.

import fs from 'fs';
import JSON5 from 'json5';
import { isVouchsafeUrn, isWebSocketUrl } from './utils/checks.js';

const CREATE_IDENTITY_HINT = 'Create an identity with: npx create_vouchsafe_id '
    + '--label my-node --create-unencrypted-identity-file --output node_identity.json';

// 'local' is a list of the operator. 'superactor' asks a SuperActor.
const AUTH_METHOD_TYPES = ['local', 'superactor'];

export function checkSecurity(config, problems) {
    checkIdentity(config, problems);
    checkTls(config.tls, problems);
    checkPeering(config.peer_server?.peering, problems);
    checkAuthManager(config.actor_auth_manager, problems);
}

function checkIdentity(config, problems) {
    // Each server had its own identity before 1.0.
    for (const sectionName of ['actor_server', 'peer_server']) {
        if (config[sectionName]?.identity !== undefined) {
            problems.push(`${sectionName}.identity has moved to a section of its own, identity, which both servers use`);
        }
    }

    const file = config.identity?.identity_file;
    if (typeof file !== 'string') {
        problems.push(`identity.identity_file is missing. ${CREATE_IDENTITY_HINT}`);
        return;
    }

    let identity;
    try {
        const text = fs.readFileSync(file, 'utf-8');
        identity = JSON5.parse(text);
    } catch (error) {
        // Only the reason is shown. A parser's message can quote the file,
        // and this file holds a private key.
        const reason = error.code ?? 'it is not valid JSON';
        problems.push(`identity.identity_file: cannot read ${file} (${reason})`);
        return;
    }

    if (identity?.keypair?.encryptedPrivateKey) {
        problems.push(`identity.identity_file: ${file} is encrypted, which the node does not support yet. ${CREATE_IDENTITY_HINT}`);
        return;
    }
    if (!identity?.urn || !identity?.keypair?.privateKey) {
        problems.push(`identity.identity_file: ${file} is not a Vouchsafe identity`);
    }
}

function checkTls(tls, problems) {
    if (tls === undefined) {
        return;
    }

    if (tls.enabled !== undefined && typeof tls.enabled !== 'boolean') {
        problems.push('tls.enabled must be true or false');
    }
    if (Boolean(tls.cert_file) !== Boolean(tls.key_file)) {
        problems.push('tls.cert_file and tls.key_file must be given together');
    }
    for (const name of ['hostnames', 'proxy_cert_files']) {
        const list = tls[name] ?? [];
        if (!Array.isArray(list) || !list.every((item) => typeof item === 'string')) {
            problems.push(`tls.${name} must be a list of text`);
        }
    }
}

// Settings of earlier versions, and what replaces them.
const OLD_PEER_LISTS = {
    trusted_identities: 'is now called accept_from',
    outbound_peers: 'is now called connect_to, with urn instead of expect_urn. '
        + 'If those nodes may also connect to this one, list them in accept_from too'
};

function checkPeering(peering, problems) {
    const section = 'peer_server.peering';
    for (const [name, advice] of Object.entries(OLD_PEER_LISTS)) {
        if (peering?.[name] !== undefined) {
            problems.push(`${section}.${name} ${advice}`);
        }
    }

    for (const listName of ['accept_from', 'connect_to']) {
        const list = peering?.[listName] ?? [];
        if (!Array.isArray(list)) {
            problems.push(`${section}.${listName} must be a list`);
            continue;
        }
        list.forEach((peer, index) => {
            const name = `${section}.${listName}[${index}]`;
            // For connect_to, the node would otherwise trust whoever answers at
            // that address.
            if (!isVouchsafeUrn(peer?.urn)) {
                problems.push(`${name}.urn must be the Vouchsafe URN of that node`);
            }
            if (listName === 'connect_to' && !isWebSocketUrl(peer?.url)) {
                problems.push(`${name}.url must start with ws:// or wss://`);
            }
            if (listName === 'connect_to' && !['undefined', 'string'].includes(typeof peer?.credential)) {
                problems.push(`${name}.credential must be a Vouchsafe token`);
            }
        });
    }
}

function checkAuthManager(authManager, problems) {
    const methods = authManager?.methods;
    if (methods === undefined) {
        return;
    }

    const order = authManager.order ?? ['local'];
    if (!Array.isArray(order)) {
        problems.push('actor_auth_manager.order must be a list');
        return;
    }

    for (const methodName of order) {
        const method = methods[methodName];
        const name = `actor_auth_manager.methods.${methodName}`;

        if (!AUTH_METHOD_TYPES.includes(method?.type)) {
            problems.push(`${name}.type must be one of: ${AUTH_METHOD_TYPES.join(', ')}`);
            continue;
        }

        // The list of trusted actors matters only when others are turned away.
        // Without it, the node would run but admit nobody.
        if (method.type === 'local' && method.allow_untrusted_actors !== true) {
            const trustFile = method.trusted_actors_config_file;
            if (typeof trustFile !== 'string' || !fs.existsSync(trustFile)) {
                problems.push(`${name}.trusted_actors_config_file must name an existing file, unless allow_untrusted_actors is true`);
            }
        }
    }
}
