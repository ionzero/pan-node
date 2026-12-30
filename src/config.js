// config.js
//
// Finds, reads and checks the node's configuration file.
//
// A mistake in the configuration should stop the node at startup, with a
// message that says what to fix. Without these checks, a misspelled section
// is simply ignored, and the node runs with settings nobody chose.

import fs from 'fs';
import path from 'path';
import JSON5 from 'json5';
import { checkConfig } from './configChecks.js';

const DEFAULT_CONFIG_FILE = 'config.json5';

/**
 * Settings that hold a file name or a list of them, given as a list of keys to follow from the top of
 * the configuration.
 */
const FILE_SETTINGS = [
    ['identity', 'identity_file'],
    ['identity', 'sequence_file'],
    ['tls', 'cert_file'],
    ['tls', 'key_file'],
    ['tls', 'proxy_cert_files'],
    ['superactors', 'listen', 'socket_file'],
    ['actor_auth_manager', 'methods', 'local', 'trusted_actors_config_file']
];

/** Thrown when the node cannot start with the configuration it was given. */
export class ConfigError extends Error {
    constructor(problems, source) {
        const list = problems.map((problem) => `  - ${problem}`);
        super(`Cannot use the configuration in ${source}:\n${list.join('\n')}`);
        this.name = 'ConfigError';
        this.problems = problems;
    }
}

/**
 * Reads the configuration from PAN_CONFIG, or from config.json5 in the current
 * directory. Throws a ConfigError if it is missing or not usable.
 */
export function loadConfig() {
    const configPath = path.resolve(process.env.PAN_CONFIG || DEFAULT_CONFIG_FILE);

    let config;
    try {
        const text = fs.readFileSync(configPath, 'utf-8');
        config = JSON5.parse(text);
    } catch (error) {
        const hint = 'Set PAN_CONFIG to use another file. src/config.json5.example is a starting point.';
        throw new ConfigError([error.message, hint], configPath);
    }

    return prepareConfig(config, path.dirname(configPath), configPath);
}

/**
 * Checks a configuration, and returns a copy in which every file name is an
 * absolute path.
 *
 * File names in a configuration are relative to `baseDirectory`, which is the
 * directory of the configuration file. The node therefore finds the same files
 * whatever directory it is started from.
 */
export function prepareConfig(config, baseDirectory, source = 'the given settings') {
    if (typeof config !== 'object' || config === null) {
        throw new ConfigError(['It must be an object'], source);
    }

    const prepared = structuredClone(config);
    for (const keys of FILE_SETTINGS) {
        resolveFileSetting(prepared, keys, baseDirectory);
    }

    const problems = checkConfig(prepared);
    if (problems.length > 0) {
        throw new ConfigError(problems, source);
    }
    return prepared;
}

function resolveFileSetting(config, keys, baseDirectory) {
    const settingName = keys.at(-1);
    const parentKeys = keys.slice(0, -1);

    let parent = config;
    for (const key of parentKeys) {
        parent = parent?.[key];
    }

    // Settings of the wrong type are left alone here. checkConfig reports them.
    const resolve = (file) => (typeof file === 'string' ? path.resolve(baseDirectory, file) : file);
    const value = parent?.[settingName];
    if (Array.isArray(value)) {
        parent[settingName] = value.map(resolve);
    } else if (value !== undefined) {
        parent[settingName] = resolve(value);
    }
}
