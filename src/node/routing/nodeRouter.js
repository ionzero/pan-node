/**
 * routing/nodeRouter.js
 *
 * Thin router wrapper for node-side packet handling.
 * This file intentionally mirrors the shape of `actorRouter` so
 * node routing concerns have a parallel entry point.
 */

import { createFabricManager } from './fabricManager.js';

/**
 * Initializes the node routing plane.
 *
 * @param {object} config
 * @returns {object}
 */
export async function initialize(config = {}) {
    const fabric = createFabricManager(config);

    /**
     * Handles relay of outbound broadcast messages.
     *
     * @param {object} data
     */
    function handleOutboundBroadcast(data) {
        fabric.forwardActorBroadcast(data);
    }

    /**
     * Handles relay of outbound direct messages.
     *
     * @param {object} data
     */
    function handleOutboundDirect(data) {
        fabric.forwardActorDirect(data);
    }

    /**
     * Handles packets received from peer links.
     *
     * @param {object} data
     */
    function handleInboundPeerPacket(data) {
        fabric.handleInboundNodePacket(data);
    }

    return {
        handleOutboundBroadcast,
        handleOutboundDirect,
        handleInboundPeerPacket,
        shutdown: async () => {}
    };
}

export default {
    initialize
};
