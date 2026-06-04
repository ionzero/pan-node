/**
 * fabricManager.js
 *
 * Responsible for routing packets between local actors and peer links.
 * This mirrors the role of actorRouter, but for node-to-node forwarding.
 */

import panCore from '../../panCore.js';
import {
    PAN_ENCODING_BINARY,
    PAN_ENCODING_JSON,
    NULL_ID,
    encodePacket
} from '@ionzero/pan-util';

const PACKET_TYPE_DIRECTED = 0x01;
const PACKET_TYPE_BROADCAST = 0x02;

/**
 * Creates a manager that handles packet fanout and local delivery.
 */
export function createFabricManager() {
    /**
     * Returns active peer link entries from the peer registry.
     */
    function getPeerEntries() {
        const peerRegistry = panCore.use('peerRegistry');
        if (!peerRegistry || typeof peerRegistry.getAllPeers !== 'function') {
            return [];
        }

        return peerRegistry.getAllPeers();
    }

    /**
     * Encodes an outbound binary packet for node transport.
     *
     * @param {object} params
     */
    function buildBinaryPacket(params) {
        const {
            packetType,
            from,
            to,
            ttl,
            spread,
            msgId,
            payload
        } = params;

        return encodePacket({
            version: PAN_ENCODING_BINARY,
            spread: typeof spread === 'number' ? spread : 0,
            ttl: typeof ttl === 'number' ? ttl : 8,
            type: packetType,
            flags: 0,
            from: {
                node_id: from.node_id,
                conn_id: from.conn_id || NULL_ID
            },
            to: {
                id: to.id,
                sub_id: to.sub_id
            },
            msg_id: msgId,
            payload: payload || new Uint8Array(0)
        });
    }

    /**
     * Sends a binary packet to all open peer links.
     *
     * @param {Uint8Array|Buffer} packetBuffer
     */
    function fanoutToPeers(packetBuffer) {
        const peers = getPeerEntries();
        peers.forEach((peer) => {
            const link = peer?.connection || peer;
            const canSend = typeof link?.isOpen === 'function' ? link.isOpen() : Boolean(link?.ws && link.ws.readyState === link.ws.OPEN);
            if (canSend && typeof link.send === 'function') {
                link.send(packetBuffer);
            }
        });
    }

    /**
     * Forwards an actor broadcast onto the peer fabric.
     *
     * @param {object} data
     */
    function forwardActorBroadcast(data) {
        const nodeId = panCore.getNodeId();
        const msg = data?.message;
        if (!msg?.to?.group_id || !msg?.to?.message_type) {
            return;
        }

        const packetBuffer = buildBinaryPacket({
            packetType: PACKET_TYPE_BROADCAST,
            from: {
                node_id: nodeId,
                conn_id: data?.from?.conn_id || msg.from?.conn_id || NULL_ID
            },
            to: {
                id: msg.to.group_id,
                sub_id: msg.to.message_type
            },
            ttl: msg.ttl,
            spread: msg.spread,
            msgId: msg.msg_id,
            payload: msg.payload
        });

        fanoutToPeers(packetBuffer);
    }

    /**
     * Forwards an actor direct message onto the peer fabric.
     *
     * @param {object} data
     */
    function forwardActorDirect(data) {
        const nodeId = panCore.getNodeId();
        const msg = data?.message;
        if (!msg?.to?.node_id || !msg?.to?.conn_id) {
            return;
        }

        const packetBuffer = buildBinaryPacket({
            packetType: PACKET_TYPE_DIRECTED,
            from: {
                node_id: nodeId,
                conn_id: data?.from?.id || msg.from?.conn_id || NULL_ID
            },
            to: {
                id: msg.to.node_id,
                sub_id: msg.to.conn_id
            },
            ttl: msg.ttl,
            spread: msg.spread,
            msgId: msg.msg_id,
            payload: msg.payload
        });

        fanoutToPeers(packetBuffer);
    }

    /**
     * Delivers an inbound broadcast packet to local recipients.
     *
     * @param {object} packet
     */
    function deliverInboundBroadcast(packet) {
        const groupManager = panCore.use('groupManager');
        const actorRegistry = panCore.use('actorRegistry');
        if (!groupManager || !actorRegistry) {
            return;
        }

        const recipients = groupManager.getGroupRecipients(packet.to.group_id, packet.to.message_type);
        if (!recipients || recipients.size === 0) {
            return;
        }

        const outboundMsg = {
            version: PAN_ENCODING_JSON,
            type: 'broadcast',
            ttl: packet.ttl,
            spread: packet.spread,
            msg_id: packet.msg_id,
            from: packet.from,
            to: {
                group_id: packet.to.group_id,
                message_type: packet.to.message_type
            },
            payload: packet.payload
        };

        for (const connId of recipients) {
            const target = actorRegistry.getActor(connId);
            if (target) {
                target.send(outboundMsg);
            }
        }
    }

    /**
     * Delivers an inbound direct packet to a local actor when addressed here.
     *
     * @param {object} packet
     */
    function deliverInboundDirect(packet) {
        const actorRegistry = panCore.use('actorRegistry');
        if (!actorRegistry) {
            return;
        }

        if (packet.to.node_id !== panCore.getNodeId()) {
            return;
        }

        const target = actorRegistry.getActor(packet.to.conn_id);
        if (!target) {
            return;
        }

        target.send({
            version: PAN_ENCODING_JSON,
            type: 'direct',
            ttl: packet.ttl,
            spread: packet.spread,
            msg_id: packet.msg_id,
            from: packet.from,
            to: {
                node_id: packet.to.node_id,
                conn_id: packet.to.conn_id
            },
            payload: packet.payload
        });
    }

    /**
     * Routes an inbound node packet by type.
     *
     * @param {object} data
     */
    function handleInboundNodePacket(data) {
        const packet = data?.packet;
        if (!packet || !packet.type) {
            return;
        }

        if (packet.type === 'broadcast') {
            deliverInboundBroadcast(packet);
            return;
        }

        if (packet.type === 'directed') {
            deliverInboundDirect(packet);
        }
    }

    return {
        forwardActorBroadcast,
        forwardActorDirect,
        handleInboundNodePacket
    };
}

export default {
    createFabricManager
};
