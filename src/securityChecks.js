// securityChecks.js
//
// Checks the parts of the configuration that decide who this node is and how its
// connections are protected.

import fs from 'fs';
import { randomUUID } from 'crypto';
import JSON5 from 'json5';
import { isTokenList, isUsableNodeId } from './utils/checks.js';

const getIdentityHint = (settingName) => 'Create an identity with: npx create_vouchsafe_id '
    + `--label my-node --create-unencrypted-identity-file --output ${settingName.replace('_file', '.json')}`;

export function checkSecurity(config, problems) {
    checkIdentity(config, problems);
    checkTls(config.tls, problems);
}

function checkIdentity(config, problems) {
    // Each server had its own identity before 1.0.
    for (const sectionName of ['actor_server', 'peer_server']) {
        if (config[sectionName]?.identity !== undefined) {
            problems.push(`${sectionName}.identity has moved to a section of its own, identity`);
        }
    }

    const identity = config.identity ?? {};
    if (identity.identity_file !== undefined) {
        problems.push('identity.identity_file is now two settings, peer_identity_file and actor_identity_file. '
            + 'Both can name the same file');
    }
    if (!isUsableNodeId(identity.node_id)) {
        problems.push(`identity.node_id must be a UUID. Here is a new one that you can use: ${randomUUID()}`);
    }
    checkIdentityFile(identity, 'peer_identity_file', problems);
    checkIdentityFile(identity, 'actor_identity_file', problems);

    if (!['undefined', 'string'].includes(typeof identity.credential)) {
        problems.push('identity.credential must be a Vouchsafe token');
    }
    if (identity.tokens !== undefined && !isTokenList(identity.tokens)) {
        problems.push('identity.tokens must be a list of Vouchsafe tokens');
    }
}

function checkIdentityFile(identity, settingName, problems) {
    const name = `identity.${settingName}`;
    const file = identity[settingName];
    if (typeof file !== 'string') {
        problems.push(`${name} is missing. ${getIdentityHint(settingName)}`);
        return;
    }

    let content;
    try {
        const text = fs.readFileSync(file, 'utf-8');
        content = JSON5.parse(text);
    } catch (error) {
        // Only the reason is shown. A parser's message can quote the file,
        // and this file holds a private key.
        const reason = error.code ?? 'it is not valid JSON';
        problems.push(`${name}: cannot read ${file} (${reason})`);
        return;
    }

    if (content?.keypair?.encryptedPrivateKey) {
        problems.push(`${name}: ${file} is encrypted, which the node does not support yet. ${getIdentityHint(settingName)}`);
        return;
    }
    if (!content?.urn || !content?.keypair?.privateKey) {
        problems.push(`${name}: ${file} is not a Vouchsafe identity`);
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
