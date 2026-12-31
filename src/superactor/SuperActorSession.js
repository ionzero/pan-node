// SuperActorSession.js
//
// One connection from a SuperActor (see SuperActors.md). It works like that of an
// actor, except for who may log in and what they may do. The two kinds never see
// each other's messages.

import { CONTROL_GROUP_ID, FLAGS, PURPOSES } from '@ionzero/pan-util';
import { ActorSession } from '../actor/actorSession.js';
import panCore from '../panCore.js';

export class SuperActorSession extends ActorSession {
    /**
     * @param {WebSocket} ws
     * @param {object} config - The settings of the SuperActor server.
     * @param {(session: SuperActorSession) => void} onClose
     * @param {object} shared
     * @param {SuperActorAccess} shared.access
     * @param {ControlPlane} shared.controlPlane
     */
    constructor(ws, config, onClose, { access, controlPlane }) {
        super(ws, config, onClose);
        this.access = access;
        this.controlPlane = controlPlane;
        this.isExpelled = false;

        // News that this SuperActor asked for ends with this connection, even if
        // it comes back with the same address.
        ws.on('close', () => controlPlane.forget(this));
    }

    get isSuperActor() {
        return true;
    }

    // They manage peers, so they know this one anyway. It changes less often too.
    get ownIdentity() {
        return panCore.use('identity').peerSide;
    }

    get loginPurpose() {
        return PURPOSES.SUPERACTOR_LOGIN;
    }

    async isAdmitted(urn) {
        return this.access.isListed(urn);
    }

    startActor(urn, login) {
        const secondsLeft = this.access.getLockoutSeconds(urn);
        if (secondsLeft > 0) {
            return {
                refusal: {
                    reason: 'locked_out',
                    message: 'This SuperActor was disconnected because of a violation',
                    retry_after: secondsLeft
                }
            };
        }

        const { reply } = super.startActor(urn, login);
        return {
            reply: {
                ...reply,
                purposes: this.access.getPurposes(urn),
                control_group_max_ttl: this.config.control_group_max_ttl
            }
        };
    }

    findViolation(packet) {
        const isGroupRequest = ['join_group', 'leave_group'].includes(packet.payload?.msg_type);
        const groupId = isGroupRequest ? packet.payload.group : packet.to.group_id;
        const isOtherGroup = groupId !== undefined && groupId !== CONTROL_GROUP_ID;
        return isOtherGroup ? 'SuperActors can only use the control group' : null;
    }

    closeForViolation(message, packetId) {
        this.isExpelled = true;
        this.access.lockOut(this.conn.urn);
        super.closeForViolation(message, packetId);
    }

    routePacket(packet) {
        if (packet.type === 'control' && packet.payload?.msg_type === 'control_plane') {
            this.controlPlane.handleMessage(this, packet);
            return;
        }

        // The node marks these, so that a SuperActor cannot forget it.
        packet.flags |= FLAGS.PRIVILEGED;
        if (packet.type === 'broadcast') {
            packet.ttl = Math.min(packet.ttl, this.config.control_group_max_ttl);
        }
        super.routePacket(packet);
    }
}
