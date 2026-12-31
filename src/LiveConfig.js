// LiveConfig.js
//
// The settings that the node uses now. They change in two ways: the operator
// changes the files and sends SIGHUP, or a SuperActor changes a limit.
//
// Every part of the node holds on to its own section of `current`. So changes are
// always made inside these objects, and none of them is ever replaced.

import { isPlainObject } from './defaults.js';
import { LIMIT_NAMES, checkLimits } from './limitChecks.js';

// What the node sets up once, when it starts. A new value has to wait until the
// next start.
const NEEDS_RESTART = [
    'identity',
    'tls',
    'actor_server.port',
    'peer_server.port',
    'superactors.listen',
    'superactors.accept_from_outside',
    'routing.max_ttl'
];

/** Thrown when a SuperActor asks for something that is not possible. */
export class LimitError extends Error {
    constructor(message) {
        super(message);
        this.name = 'LimitError';
    }
}

export class LiveConfig {
    // The settings as they are in the files, without the changes of SuperActors
    #fromFiles;

    /** @param {object} config - From config.js. */
    constructor(config) {
        this.current = config;
        this.#fromFiles = structuredClone(config);
    }

    /**
     * Takes over the settings of files that have been read again. That undoes the
     * changes of SuperActors.
     *
     * @param {object} next - From config.js, which has checked them.
     * @returns {{changed: string[], waiting: string[]}} The names of settings that
     *   are different now, and of those that need a restart.
     */
    reload(next) {
        const accepted = structuredClone(next);
        const waiting = [];
        const keepCurrent = (name) => {
            if (!isEqual(getSetting(this.current, name), getSetting(next, name))) {
                waiting.push(name);
                setSetting(accepted, name, structuredClone(getSetting(this.current, name)));
            }
        };

        NEEDS_RESTART.forEach(keepCurrent);
        // Without any SuperActor, the node started without listening for them.
        if (this.current.superactors.allowed.length === 0) {
            keepCurrent('superactors.allowed');
        }

        const changed = findDifferences(this.current, accepted);
        replaceContent(this.current, accepted);
        this.#fromFiles = structuredClone(accepted);
        return { changed, waiting };
    }

    /** Returns every limit: its name, its value, and its value in the files. */
    describeLimits() {
        return getChangeableLimits().map((name) => ({
            name,
            value: getSetting(this.current, name),
            in_config: getSetting(this.#fromFiles, name)
        }));
    }

    /**
     * Changes limits, until the files are read again or the node restarts. Throws
     * a LimitError, and changes nothing, if one of them is not possible.
     *
     * @param {object} limits - Values by name, such as
     *   { 'actor_server.max_queue_bytes': 100000 }
     */
    setLimits(limits) {
        const names = Object.keys(limits);
        checkNames(names);

        const wanted = structuredClone(this.current);
        for (const name of names) {
            setSetting(wanted, name, limits[name]);
        }
        const problems = [];
        checkLimits(wanted, problems);
        // `undefined` does not survive JSON, but null does.
        const isMissing = names.some((name) => limits[name] === null);
        if (problems.length > 0 || isMissing) {
            throw new LimitError(problems.join('. ') || 'Every limit needs a value');
        }

        for (const name of names) {
            setSetting(this.current, name, limits[name]);
        }
    }

    /** Goes back to the values in the files, for these limits or for all. */
    resetLimits(names = getChangeableLimits()) {
        checkNames(names);
        const limits = names.map((name) => [name, getSetting(this.#fromFiles, name)]);
        this.setLimits(Object.fromEntries(limits));
    }
}

function getChangeableLimits() {
    return LIMIT_NAMES.filter((name) => !NEEDS_RESTART.includes(name));
}

function checkNames(names) {
    const changeable = getChangeableLimits();
    const unknown = names.filter((name) => !changeable.includes(name));
    if (unknown.length > 0) {
        throw new LimitError(`There is no such limit: ${unknown.join(', ')}`);
    }
}

/* ---- Settings by name, such as 'actor_server.spam_protection.message_limit' ---- */

function getSetting(config, name) {
    let value = config;
    for (const key of name.split('.')) {
        value = value?.[key];
    }
    return value;
}

function setSetting(config, name, value) {
    const keys = name.split('.');
    const lastKey = keys.pop();
    let parent = config;
    for (const key of keys) {
        parent = parent[key];
    }
    if (value === undefined) {
        delete parent[lastKey];
    } else {
        parent[lastKey] = value;
    }
}

/** Settings come from JSON5 files, so they can be compared as JSON. */
function isEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** Returns the names of all settings that differ. A list counts as one setting. */
function findDifferences(before, after, prefix = '') {
    const differences = [];
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const name = `${prefix}${key}`;
        if (isPlainObject(before[key]) && isPlainObject(after[key])) {
            differences.push(...findDifferences(before[key], after[key], `${name}.`));
        } else if (!isEqual(before[key], after[key])) {
            differences.push(name);
        }
    }
    return differences;
}

/** Makes `target` the same as `source`, without replacing any object in it. */
function replaceContent(target, source) {
    for (const key of Object.keys(target)) {
        if (!(key in source)) {
            delete target[key];
        }
    }
    for (const [key, value] of Object.entries(source)) {
        if (isPlainObject(target[key]) && isPlainObject(value)) {
            replaceContent(target[key], value);
        } else {
            target[key] = value;
        }
    }
}
