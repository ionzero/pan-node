// limitChecks.js
//
// Checks the limits in the configuration. They are all numbers, and one that
// is not would quietly turn its limit off.

const LIMITS = {
    actor_server: ['max_connections', 'max_pending_connections', 'connect_timeout', 'auth_timeout', 'reconnect_timeout',
        'ping_interval', 'silence_timeout'],
    peer_server: ['max_connections', 'connect_timeout', 'auth_timeout', 'ping_interval', 'silence_timeout',
        'redial_delay_min', 'redial_delay_max', 'max_added_peers'],
    superactors: ['max_connections', 'max_pending_connections', 'connect_timeout', 'auth_timeout', 'reconnect_timeout',
        'ping_interval', 'silence_timeout', 'answer_timeout'],
    node_keys: ['key_lifetime', 'key_grace', 'max_known_nodes'],
    group_manager: ['max_groups', 'max_groups_per_actor', 'max_message_types'],
    routing: ['max_ttl', 'seen_message_seconds', 'max_seen_messages',
        'update_delay_min', 'update_delay_max', 'leave_delay_min', 'leave_delay_max',
        'lost_delay', 'max_network_groups', 'notice_wait', 'max_pending_notices']
};

const SERVERS = ['actor_server', 'peer_server', 'superactors'];

const SPEED_LIMITS = ['message_limit', 'window_seconds', 'disconnect_threshold', 'error_reset_window'];

// Must be the same as in actorServer.js, superActorServer.js and nodeServer.js.
const DEFAULT_PING_INTERVAL = 30;
const DEFAULT_SILENCE_TIMEOUT = 90;

// Node.js cannot wait longer than about 24 days. For a longer time, a timer runs
// at once, and a node would then replace its key without end.
const MAX_SECONDS = 2000000;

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
        const pingInterval = config[sectionName]?.ping_interval ?? DEFAULT_PING_INTERVAL;
        const silenceTimeout = config[sectionName]?.silence_timeout ?? DEFAULT_SILENCE_TIMEOUT;
        if (silenceTimeout <= pingInterval) {
            problems.push(`${sectionName}.silence_timeout must be longer than ping_interval`);
        }
    }
}

function checkNumbers(name, section, settingNames, problems) {
    for (const settingName of settingNames) {
        const value = section?.[settingName];
        const isUsable = Number.isFinite(value) && value > 0;

        if (value !== undefined && !isUsable) {
            problems.push(`${name}.${settingName} must be a number above 0`);
        }

        const isCount = settingName.startsWith('max_') || settingName === 'message_limit';
        if (!isCount && value > MAX_SECONDS) {
            problems.push(`${name}.${settingName} must be at most ${MAX_SECONDS} seconds`);
        }
    }
}
