// violations.js
//
// Things that an ordinary actor never does by accident, because they belong to
// SuperActors (see SuperActors.md). The node closes the connection at once.

import { CONTROL_GROUP_ID, FLAGS } from '@ionzero/pan-util';

/** Returns what is wrong with a packet from an ordinary actor, or null. */
export function findViolation(packet) {
    if (packet.flags & FLAGS.PRIVILEGED) {
        return 'Only SuperActors can send privileged messages';
    }

    // Leaving is harmless, but nobody who is not in the group has a reason to.
    const isGroupRequest = ['join_group', 'leave_group'].includes(packet.payload?.msg_type);
    const groupId = isGroupRequest ? packet.payload.group : packet.to.group_id;
    if (groupId === CONTROL_GROUP_ID) {
        return 'The group ID with all zeros is reserved for SuperActors';
    }

    if (packet.type === 'control' && packet.payload?.msg_type === 'control_plane') {
        return 'Only SuperActors can configure the node';
    }
    return null;
}
