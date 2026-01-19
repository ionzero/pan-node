// agentMessages

import { v4 as uuidv4 } from 'uuid';
//
// Routines to create messages for delivery to agents.
export function createControlMessage(msg_type, payload, msg_id) {
    
    let new_msg = {
        payload: { 
            ...payload,
            msg_type: msg_type
        },
        type: "control",
        msg_id: msg_id || uuidv4()
    };

    //console.log(new_msg);
    return new_msg;
}

/**
 * Sends an error response over a raw WebSocket connection.
 *
 * @param {WebSocket} ws - Target socket
 * @param {object} error - Error object with type and message
 * @param {object} original - Original message for context (optional)
 */
export function createErrorMessage(error_type, error) {
    let errorPayload = { 
        ...error,
        error_type: error_type || 'unknown',
    };

    return createControlMessage('error', errorPayload);
}
