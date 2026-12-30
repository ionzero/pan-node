/**
 * actorRouter.js
 *
 * Decides what to do with a packet from an actor. Control messages are for this
 * node. Everything else is for other actors, here or on other nodes.
 */

import panCore from '../panCore.js';
import actorControl from './actorControl.js';

export async function initialize() {
    /**
     * @param {ActorConnection} actor - The sender. It has logged in, and the
     *   packet has its address.
     * @param {object} packet
     */
    function handleMessage(actor, packet) {
        const forwarder = panCore.use('forwarder');

        switch (packet.type) {
            case 'control':
                actorControl.processControl(actor, packet);
                break;
            case 'broadcast':
                forwarder.handleGroupPacket(packet, { actor });
                break;
            case 'direct':
                forwarder.handleDirectPacket(packet, { actor });
                break;
        }
        // ActorSession has already refused packets of any other type.
    }

    return {
        handleMessage,
        shutdown: async () => {}
    };
}

export default {
    initialize
};
