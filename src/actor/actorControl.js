// node/actorControl.js
import panCore from '../panCore.js';
import { validate as isUuid } from 'uuid';
import nodeMessages from '../utils/nodeMessages.js';
import { createControlMessage, createErrorMessage } from './actorMessages.js';
import { log } from '../utils/log.js';

// --- Message Handlers ---
function handleJoinGroup(conn, msg) {
    const groupManager = panCore.use('groupManager');
    const connId = conn.id;
    const {
        group,
        message_types
    } = msg.payload;

    if (!isUuid(group)) {
        conn.ws.sendToActor(createControlMessage('join_group_reply', {
            status: 'failed',
            error: 'invalid_group_id',
            message: 'Invalid group ID provided',
            in_reply_to: msg.msg_id
        }));
        return;
    }

    groupManager.joinGroup(connId, group, message_types);

    conn.ws.sendToActor(createControlMessage('join_group_reply', {
        status: 'ok',
        group,
        in_reply_to: msg.msg_id
    }));

    log.info(`Actor ${connId} joined group ${group}`);
}

function handleLeaveGroup(conn, msg) {
    const groupManager = panCore.use('groupManager');
    const connId = conn.id;
    const { group } = msg.payload;


    if (!isUuid(group)) {
        conn.ws.sendToActor(createControlMessage('leave_group_reply', {
            status: 'failed',
            error: 'invalid_group_id',
            message: 'Invalid group ID provided'
        }));
        return;
    }

    groupManager.leaveGroup(connId, group);

    conn.ws.sendToActor(createControlMessage('leave_group_reply', {
        status: 'ok',
        group
    }));

    log.info(`Actor ${connId} left group ${group}`);
}



function handlePing(conn, msg) {
    const { payload = {} } = msg;
    const {
        dest_node_id,
        msg: pingMessage
    } = payload;

    // Validate that only dest_node_id and msg are present (and optionally ttl)
    const allowedKeys = ['dest_node_id', 'msg'];
    for (const key of Object.keys(payload)) {
        if (!allowedKeys.includes(key)) {
            return conn.ws.sendToActor(createControlMessage('ping_response', {
                error: `invalid field in payload: ${key}`
            }));
        }
    }

    if (!isUuid(dest_node_id)) {
        return conn.ws.sendToActor(createControlMessage('ping_response', {
            error: 'dest_node_id must be a valid UUID'
        }));
    }

    if (typeof msg.ttl != 'number' || msg.ttl < 0 || msg.ttl > 255) {
        return conn.ws.sendToActor(createControlMessage('ping_response', {
            error: 'missing or invalid ttl provided'
        }));
    }

    if (typeof pingMessage !== 'string' || pingMessage.length > 64) {
        return conn.ws.sendToActor(createControlMessage('ping_response', {
            error: 'msg must be a string of 64 characters or fewer'
        }));
    }

    // Valid ping — relay to peer router (via nodeMessages for async decoupling)
    nodeMessages.emit('outbound:actor_ping', msg);
}

function handleDisconnect(conn, msg) {
    log.info(`Actor ${conn.id} requested disconnect`);

    // Immediate cleanup
    cleanActor(conn);

    // Close the socket
    conn.ws.close(); // triggers `ws.on('close')` but it's now a no-op
}

export function cleanupActor(conn) {
    const groupManager = panCore.use('groupManager');
    const actorRegistry = panCore.use('actorRegistry');
    log.info(`Cleaning up after actor ${conn.id}`);

    groupManager.removeActorFromAllGroups(conn.id);
    actorRegistry.unregisterActor(conn.id);
}

export function processControl(conn, msg) {
    switch(msg.payload.msg_type) {
        case 'join_group':
            handleJoinGroup(conn, msg);
            break;
        case 'leave_group':
            handleLeaveGroup(conn, msg);
            break;
        case 'ping_request':
            handlePing(conn, msg);
            break;
        case 'disconnect':
            handleDisconnect(conn, msg);
            break;
        default:
            conn.ws.sendToActor(createErrorMessage(`unknown actor message type: ${msg.payload.msg_type}`, msg));
            break;
    } 
}

// --- Entry Point ---

export default {
    processControl,
    cleanupActor
}
