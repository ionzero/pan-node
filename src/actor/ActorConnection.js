/**
 * actorConnection.js
 *
 * Defines the structure and behavior of a PAN actor
 *
 * Each connection wraps a WebSocket and includes helper methods to:
 * - Send control and error messages
 * - Reply to messages
 * - Swap out the underlying socket on reconnect
 * - Track and limit malformed message errors
 */

import { v4 as uuidv4 } from 'uuid';
import { 
    MAX_PAYLOAD_SIZE, 
    MAX_JSON_ENVELOPE_SIZE, 
    ROUTING_ENVELOPE_SIZE, 
    NULL_ID,
    validateMessageFromActor, 
    validateMessageToActor,
    encodePacket, 
    decodePacket,
} from '@ionzero/pan-util';

// ActorConnection stores state for a connected actor.
// I was trying to avoid a lot of objecty stuff, but we really do
// need to pass things around a bit... and this gives us a good
// entrypoint to behavior without scattering imports all over... so
// I think for now it will do.  
// JAYK: TODO: Figure out what calls need to be on here. Just send? 
//             Some other relay routines? 
//
export default class ActorConnection { 
    constructor(options = {}) {
        const conn_id = uuidv4();

        this.id = conn_id;
        this.node_id = options.node_id;
        this.name= options.name || "actor " + conn_id;
        this.ws = options.ws;
        this.groups= new Map();
        this.identifier = options.identifier || uuidv4();

        return this;
    }

    set_status(status) {
        this.status = status;
    }

    get_status() {
        return this.status;
    }

    record_group_join(group_id, msg_types) {
        this.groups.set(group_id, msg_types);
    }

    record_group_leave(group_id) {
        this.groups.delete(group_id);
    }

    send(msg) {
        // we might be told to send data when our
        // connection has been disconnected. In this case
        // we discard the packet;
        if (this.ws) { 
            this.ws.send(encodePacket(msg));
        }
    }
}


