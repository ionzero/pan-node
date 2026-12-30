// node/actorControl.js
import panCore from '../panCore.js';
import { validate as isUuid } from 'uuid';
import { createControlMessage, createErrorMessage } from './actorMessages.js';
import { JoinError } from './groupManager.js';
import { log } from '../utils/log.js';
import { getUnixTime } from '../utils/time.js';

// The most characters that a ping can carry, to be returned unchanged.
const MAX_PING_TEXT = 64;

// --- Message Handlers ---

function handleJoinGroup(conn, msg) {
    const groupManager = panCore.use('groupManager');
    const { group, message_types: messageTypes } = msg.payload;

    // The actor stays connected after a failed join, whatever the reason.
    const refuse = (error, message) => {
        conn.sendControl(createControlMessage('join_group_reply', {
            status: 'failed',
            in_reply_to: msg.msg_id,
            group,
            error,
            message
        }));
    };

    if (!isUuid(group)) {
        return refuse('invalid_group_id', 'The group ID must be a UUID');
    }
    if (!Array.isArray(messageTypes) || !messageTypes.every((type) => isUuid(type))) {
        return refuse('invalid_message_types', 'message_types must be a list of UUIDs');
    }

    try {
        groupManager.joinGroup(conn.id, group, messageTypes);
    } catch (error) {
        if (error instanceof JoinError) {
            return refuse(error.code, error.message);
        }
        throw error;
    }

    conn.sendControl(createControlMessage('join_group_reply', {
        status: 'ok',
        in_reply_to: msg.msg_id,
        group
    }));
    log.info(`Actor ${conn.id} joined group ${group}`);
}

function handleLeaveGroup(conn, msg) {
    const groupManager = panCore.use('groupManager');
    const { group } = msg.payload;

    if (!isUuid(group)) {
        conn.sendControl(createControlMessage('leave_group_reply', {
            status: 'failed',
            in_reply_to: msg.msg_id,
            error: 'invalid_group_id',
            message: 'The group ID must be a UUID'
        }));
        return;
    }

    groupManager.leaveGroup(conn.id, group);

    conn.sendControl(createControlMessage('leave_group_reply', {
        status: 'ok',
        in_reply_to: msg.msg_id,
        group
    }));
    log.info(`Actor ${conn.id} left group ${group}`);
}

// "Are you there?" The question can be about this node or about another one.
function handlePing(conn, msg) {
    const { ttl, data } = msg.payload;
    const givenId = msg.payload.node_id ?? conn.nodeId;
    const forwarder = panCore.use('forwarder');

    const isValidText = data === undefined || (typeof data === 'string' && data.length <= MAX_PING_TEXT);
    const isValidTtl = ttl === undefined || (Number.isInteger(ttl) && ttl >= 0 && ttl <= 255);
    if (!isUuid(givenId) || !isValidText || !isValidTtl) {
        conn.sendControl(createErrorMessage('invalid_message', {
            in_reply_to: msg.msg_id,
            message: `A ping needs a UUID as node_id, a ttl from 0 to 255 and at most ${MAX_PING_TEXT} characters of data`
        }));
        return;
    }

    // The answer is compared with this, and node IDs are always lower case there.
    const nodeId = givenId.toLowerCase();

    if (nodeId === conn.nodeId) {
        conn.sendControl(createControlMessage('ping_response', {
            in_reply_to: msg.msg_id,
            node_id: nodeId,
            time: getUnixTime(),
            data
        }));
    } else if (forwarder.mayPingRemotely(conn.urn)) {
        forwarder.pingNode(conn, { messageId: msg.msg_id, nodeId, ttl, data });
    } else {
        conn.sendControl(createErrorMessage('not_allowed', {
            in_reply_to: msg.msg_id,
            message: 'This node does not let you ping other nodes'
        }));
    }
}

function handleDisconnect(conn, msg) {
    log.info(`Actor ${conn.id} requested disconnect`);

    // It is leaving on purpose, so nothing is kept for it to come back to.
    const { ws } = conn;
    cleanupActor(conn);
    ws.close();
}

export function cleanupActor(conn) {
    const groupManager = panCore.use('groupManager');
    const actorRegistry = panCore.use('actorRegistry');
    log.info(`Cleaning up after actor ${conn.id}`);

    groupManager.removeActorFromAllGroups(conn.id);
    actorRegistry.unregisterActor(conn.id);
}

export function processControl(conn, msg) {
    switch (msg.payload?.msg_type) {
        case 'join_group':
            handleJoinGroup(conn, msg);
            break;
        case 'leave_group':
            handleLeaveGroup(conn, msg);
            break;
        case 'ping_request':
            handlePing(conn, msg);
            break;
        case 'ping_response':
            // It has done its work by arriving (see KeepAlive in actorSession.js).
            break;
        case 'disconnect':
            handleDisconnect(conn, msg);
            break;
        default:
            conn.sendControl(createErrorMessage('unknown_message', {
                in_reply_to: msg.msg_id,
                message: 'The node does not know this msg_type'
            }));
            break;
    } 
}

// --- Entry Point ---

export default {
    processControl,
    cleanupActor
}
