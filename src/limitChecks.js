// limitChecks.js
//
// Checks the limits in the configuration. They are all numbers, and one that
// is not would quietly turn its limit off.

// With 0, these keep nothing.
const MAY_BE_ZERO = ['max_total_bytes', 'max_queue_bytes', 'keep_for_reconnect', 'restart_window', 'max_waiting_bytes'];

const LIMITS = {
    queues: ['max_total_bytes', 'max_in_socket_bytes', 'max_urgent_bytes'],
    actor_server: ['max_connections', 'max_pending_connections', 'connect_timeout', 'auth_timeout', 'reconnect_timeout',
        'ping_interval', 'silence_timeout', 'max_queue_bytes', 'keep_for_reconnect'],
    peer_server: ['max_connections', 'connect_timeout', 'auth_timeout', 'ping_interval', 'silence_timeout',
        'redial_delay_min', 'redial_delay_max', 'max_added_peers', 'max_queue_bytes'],
    superactors: ['max_connections', 'max_pending_connections', 'connect_timeout', 'auth_timeout', 'reconnect_timeout',
        'ping_interval', 'silence_timeout', 'answer_timeout', 'max_queue_bytes', 'keep_for_reconnect'],
    node_keys: ['key_lifetime', 'key_grace', 'max_known_nodes'],
    group_manager: ['max_groups', 'max_groups_per_actor', 'max_message_types'],
    routing: ['max_ttl', 'seen_message_seconds', 'max_seen_messages',
        'update_delay_min', 'update_delay_max', 'leave_delay_min', 'leave_delay_max',
        'lost_delay', 'max_network_groups', 'notice_wait', 'max_pending_notices',
        'restart_window', 'max_waiting_bytes']
};

const SERVERS = ['actor_server', 'peer_server', 'superactors'];

const SPEED_LIMITS = ['message_limit', 'window_seconds', 'disconnect_threshold', 'error_reset_window'];

// Node.js cannot wait longer than about 24 days. For a longer time, a timer runs
// at once, and a node would then replace its key without end.
const MAX_SECONDS = 2000000;

/** The names of all limits, such as 'actor_server.max_connections'. */
export const LIMIT_NAMES = [
    ...Object.entries(LIMITS).flatMap(([section, names]) => names.map((name) => `${section}.${name}`)),
    ...SERVERS.flatMap((server) => SPEED_LIMITS.map((name) => `${server}.spam_protection.${name}`))
];

/** @param {object} config - With the defaults filled in. */
export function checkLimits(config, problems) {
    for (const [sectionName, settingNames] of Object.entries(LIMITS)) {
        checkNumbers(sectionName, config[sectionName], settingNames, problems);
    }

    for (const sectionName of SERVERS) {
        const speedLimits = config[sectionName]?.spam_protection;
        checkNumbers(`${sectionName}.spam_protection`, speedLimits, SPEED_LIMITS, problems);
    }

    // Otherwise everyone who is quiet is dropped without being asked.
    for (const sectionName of SERVERS) {
        const { silence_timeout: timeout, ping_interval: interval } = config[sectionName] ?? {};
        if (timeout <= interval) {
            problems.push(`${sectionName}.silence_timeout must be longer than ping_interval`);
        }
    }
}

function checkNumbers(name, section, settingNames, problems) {
    for (const settingName of settingNames) {
        const value = section?.[settingName];
        const mayBeZero = MAY_BE_ZERO.includes(settingName);
        const isUsable = Number.isFinite(value) && (value > 0 || (mayBeZero && value === 0));

        // A section can be something else entirely. Another check reports that.
        if (value !== undefined && !isUsable) {
            const rule = mayBeZero ? '0 or a number above 0' : 'a number above 0';
            problems.push(`${name}.${settingName} must be ${rule}`);
        }

        const isCount = settingName.startsWith('max_') || settingName === 'message_limit';
        if (!isCount && value > MAX_SECONDS) {
            problems.push(`${name}.${settingName} must be at most ${MAX_SECONDS} seconds`);
        }
    }
}
