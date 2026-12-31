// defaults.js
//
// Every setting that has a default, in the same sections as config.json5. What
// each one means is explained in config.json5.example.
//
// config.js fills these in when it reads the configuration, so the rest of the
// node finds every setting where it expects it.
//
// Settings can change while the node runs (see LiveConfig.js). So a part of the
// node keeps the section that it was given, and looks a setting up each time it
// needs it. It must not copy one. Where a setting needs another unit, it uses a
// getter:
//
//     { get minDelay() { return config.redial_delay_min * 1000; } }

const MEGABYTE = 1024 * 1024;

const ACTOR_SPEED_LIMITS = {
    message_limit: 500,
    window_seconds: 10,
    disconnect_threshold: 5,
    error_reset_window: 120
};

export const DEFAULTS = {
    actor_server: {
        port: 5295,
        connect_timeout: 3,
        auth_timeout: 120,
        allow_reconnect: true,
        reconnect_timeout: 120,
        max_queue_bytes: MEGABYTE,
        keep_for_reconnect: 30,
        ping_interval: 30,
        silence_timeout: 90,
        max_connections: 5000,
        max_pending_connections: 500,
        spam_protection: ACTOR_SPEED_LIMITS
    },
    peer_server: {
        port: 5874,
        connect_timeout: 3,
        auth_timeout: 10,
        ping_interval: 10,
        silence_timeout: 25,
        max_queue_bytes: 16 * MEGABYTE,
        redial_delay_min: 1,
        redial_delay_max: 60,
        max_connections: 1000,
        max_added_peers: 1000,
        connect_to: [],
        accept_from: [],
        only_known_nodes: false,
        ask_superactor: false,
        // A peer carries the messages of all its actors, so it needs more room.
        spam_protection: { ...ACTOR_SPEED_LIMITS, message_limit: 20000 }
    },
    superactors: {
        allowed: [],
        accept_from_outside: 'none',
        control_group_max_ttl: 0,
        connect_timeout: 3,
        auth_timeout: 10,
        allow_reconnect: true,
        reconnect_timeout: 120,
        max_queue_bytes: MEGABYTE,
        keep_for_reconnect: 30,
        ping_interval: 30,
        silence_timeout: 90,
        max_connections: 100,
        max_pending_connections: 20,
        answer_timeout: 5,
        spam_protection: ACTOR_SPEED_LIMITS
    },
    node_keys: {
        key_lifetime: 3600,
        key_grace: 300,
        max_known_nodes: 10000
    },
    group_manager: {
        max_groups: 10000,
        max_groups_per_actor: 100,
        max_message_types: 100
    },
    routing: {
        max_ttl: 32,
        restart_window: 10,
        max_waiting_bytes: 16 * MEGABYTE,
        update_delay_min: 5,
        update_delay_max: 30,
        leave_delay_min: 10,
        leave_delay_max: 60,
        lost_delay: 3600,
        max_network_groups: 200000,
        seen_message_seconds: 300,
        max_seen_messages: 100000,
        notice_wait: 60,
        max_pending_notices: 100000
    },
    queues: {
        max_total_bytes: 256 * MEGABYTE,
        max_in_socket_bytes: 64 * 1024,
        max_urgent_bytes: 16 * MEGABYTE
    },
    logging: {
        log_level: 'info'
    },

    // These two are files of their own.
    actors: {
        allow_anyone: false,
        allowed: [],
        ask_superactor: false,
        allow_remote_ping: false
    },
    peers: {
        known: []
    }
};

export function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns the given settings together with the defaults for those that are
 * missing. A list is one setting, so it is never mixed with its default.
 */
export function withDefaults(defaults, given = {}) {
    // Leave something wrong as it is. The checks then complain about it.
    if (!isPlainObject(given)) {
        return given;
    }
    const complete = { ...structuredClone(defaults), ...given };
    for (const [name, value] of Object.entries(defaults)) {
        if (given[name] === undefined) {
            complete[name] = structuredClone(value);
        } else if (isPlainObject(value)) {
            complete[name] = withDefaults(value, given[name]);
        }
    }
    return complete;
}
