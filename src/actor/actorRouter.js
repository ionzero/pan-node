/**
 * actorRouter.js
 *
 * Routes incoming actor messages based on type: control, broadcast, or direct.
 *
 * - Control messages are handled by `actorControl`.
 * - Broadcast messages are sent to other local actors and relayed to peers.
 * - Direct messages are sent to a specific connection, locally or to another node.
 *
 * This module acts as the core message router for special actors.
 */

import panCore from '../panCore.js';
import { log } from '../utils/log.js';
import nodeMessages from '../utils/nodeMessages.js';
import actorControl from './actorControl.js';
import { createControlMessage, createErrorMessage } from './actorMessages.js';

console.log('NODEMESSAGES:', nodeMessages);

/**
 * Initializes the actor router and returns the message handling interface.
 *
 * @param {object} config - (Unused) Future config support placeholder.
 * @returns {object} router API
 */
export async function initialize(config = {}) {
    const router = {
        /**
         * Main entry point for handling a message from an actor.
         *
         * Routes based on message `type`: control, broadcast, direct.
         *
         * @param {object} conn - The sending connection.
         * @param {object} msg - The message received.
         */
        async handleMessage(conn, msg) {
            if (!msg || typeof msg !== 'object') {
                return;
            }

            switch (msg.type) {
                case 'control':
                    // control messages are the only ones we decode the payload for.
                    let payload = JSON.parse(new TextDecoder().decode(msg.payload));
                    msg.payload = payload;
                    return actorControl.processControl(conn, msg);

                case 'broadcast':
                    return router.deliverBroadcast(conn, msg);

                case 'direct':
                    return router.deliverDirect(conn, msg);

                default:
                    return conn.send(createErrorMessage(`Unknown message type: ${msg.type}`, { in_reply_to: msg.msg_id }));
            }
        },

        /**
         * Broadcasts a message to all other actors in the specified group,
         * and emits the message on the bus for cross-node relay.
         *
         * @param {object} fromConn - Connection that sent the broadcast.
         * @param {object} msg - Broadcast message.
         */
        deliverBroadcast(fromConn, msg) {
            const {
                group_id: groupId,
                msg_type: msgType
            } = msg;

            const nodeId = panCore.getNodeId();
            const groupManager = panCore.use('groupManager');
            const actorRegistry = panCore.use('actorRegistry');

            const recipients = groupManager.getGroupRecipients(msg.to.group_id, msg.to.message_type);

            if (!recipients || recipients.size === 0) {
                log.debug(`broadcast: no local recipients for ${msg.to.message_type} in ${msg.to.group_id}`);
            } else {
                for (const connId of recipients) {
                    if (connId === fromConn.id) {
                        continue;
                    }
                    const target = actorRegistry.getActor(connId);

                    if (target) {
                        target.send(msg);
                    }
                }
            }

            // Relay to other nodes via async message bus
            nodeMessages.emit('outbound:actor_broadcast', {
                from: {
                    node_id: nodeId,
                    conn_id: fromConn.id
                },
                message: msg
            });
        },

        /**
         * Sends a direct message to a specific actor, either locally or relayed.
         *
         * @param {object} fromConn - Sender connection.
         * @param {object} msg - Direct message object (must include `to` field).
         */
        deliverDirect(fromConn, msg) {
            const to = msg.to;
            const nodeId = panCore.getNodeId();
            const actorRegistry = panCore.use('actorRegistry');

            if (!to || typeof to !== 'object' || !to.node_id || !to.conn_id) {
                return fromConn.send(createErrorMessage('invalid "to" field in direct message', { in_reply_to: msg.msg_id }));
            }

            if (to.node_id === nodeId) {
                // Local delivery
                const targetActor = actorRegistry.getActor(to.conn_id);

                targetActor.send({
                    type: 'direct',
                    msg_type: msg.msg_type,
                    from: {
                        node_id: nodeId,
                        conn_id: fromConn.id
                    },
                    payload: msg.payload
                });
            } else {
                // Relay to other node via async bus
                nodeMessages.emit('outbound:actor_direct', {
                    from: fromConn,
                    message: msg
                });
            }
        },

        /**
         * Placeholder shutdown function. Currently just logs.
         */
        shutdown: async () => {
            log.info('[actorRouter] Shutdown complete');
        }
    };

    return router;
}

export default {
    initialize
};
