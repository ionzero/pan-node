// config.js
//
// Finds, reads and checks the configuration of the node. It consists of three
// files:
//
//   config.json5   the node itself
//   actors.json5   who may log in as an actor. It ends up in config.actors
//   peers.json5    which nodes there are, and which of them we connect with. It
//                  ends up in config.peers
//
// A mistake in the configuration should stop the node at startup, with a
// message that says what to fix. Without these checks, a misspelled section
// is simply ignored, and the node runs with settings nobody chose.

import fs from 'fs';
import path from 'path';
import JSON5 from 'json5';
import { checkConfig, checkSectionNames } from './configChecks.js';
import { DEFAULTS, isPlainObject, withDefaults } from './defaults.js';

const DEFAULT_CONFIG_FILE = 'config.json5';

/**
 * Settings that hold a file name or a list of them, given as a list of keys to
 * follow from the top of the configuration.
 */
const FILE_SETTINGS = [
    ['actors_file'],
    ['peers_file'],
    ['identity', 'peer_identity_file'],
    ['identity', 'actor_identity_file'],
    ['identity', 'sequence_file'],
    ['tls', 'cert_file'],
    ['tls', 'key_file'],
    ['tls', 'proxy_cert_files'],
    ['superactors', 'listen', 'socket_file']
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
 * Checks a configuration. Returns a copy with the contents of the other two files,
 * with the defaults, and with every file name as an absolute path.
 *
 * File names in a configuration are relative to `baseDirectory`, which is the
 * directory of the configuration file. The node therefore finds the same files
 * whatever directory it is started from.
 */
export function prepareConfig(config, baseDirectory, source = 'the given settings') {
    if (!isPlainObject(config)) {
        throw new ConfigError(['It must be an object'], source);
    }

    const given = structuredClone(config);
    for (const keys of FILE_SETTINGS) {
        resolveFileSetting(given, keys, baseDirectory);
    }

    const problems = [];
    checkSectionNames(given, problems);
    // An operator who forgets this one has to hear about it, because the node
    // would turn every actor away.
    if (given.actors_file === undefined) {
        problems.push('actors_file is missing. It says who may log in. src/actors.json5.example is a starting point');
    }
    given.actors = readOtherFile(given, 'actors_file', problems);
    given.peers = readOtherFile(given, 'peers_file', problems);

    const prepared = withDefaults(DEFAULTS, given);
    checkConfig(prepared, problems);
    if (problems.length > 0) {
        throw new ConfigError(problems, source);
    }
    return prepared;
}

/** Returns the content of the file that a setting names, if there is one. */
function readOtherFile(config, settingName, problems) {
    const file = config[settingName];
    // Reading a number would wait for an open file with that number. The check of
    // the section names reports everything that is not text.
    if (typeof file !== 'string') {
        return undefined;
    }
    try {
        const content = JSON5.parse(fs.readFileSync(file, 'utf-8'));
        if (isPlainObject(content)) {
            return content;
        }
        problems.push(`${settingName}: ${file} must hold an object`);
    } catch (error) {
        problems.push(`${settingName}: cannot read ${file} (${error.message})`);
    }
    return undefined;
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
