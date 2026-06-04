/**
 * switchPlane.js
 *
 * Bridges actor routing to node-to-node links.
 *
 * This module now delegates packet routing logic to the node routing
 * plane, mirroring how `actorServer` delegates routing to `actorRouter`.
 */

import nodeMessages from '../../utils/nodeMessages.js';
import routingNodeRouter from '../routing/nodeRouter.js';

export async function initialize(config = {}) {
    const nodeRoutingPlane = await routingNodeRouter.initialize(config);

    nodeMessages.on('outbound:actor_broadcast', nodeRoutingPlane.handleOutboundBroadcast);
    nodeMessages.on('outbound:actor_direct', nodeRoutingPlane.handleOutboundDirect);
    nodeMessages.on('inbound:node_packet', nodeRoutingPlane.handleInboundPeerPacket);

    return {
        shutdown: async () => {
            nodeMessages.off('outbound:actor_broadcast', nodeRoutingPlane.handleOutboundBroadcast);
            nodeMessages.off('outbound:actor_direct', nodeRoutingPlane.handleOutboundDirect);
            nodeMessages.off('inbound:node_packet', nodeRoutingPlane.handleInboundPeerPacket);
            await nodeRoutingPlane.shutdown();
        }
    };
}

export default {
    initialize
};
