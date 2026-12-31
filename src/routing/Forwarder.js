// Forwarder.js
//
// The core of the node: takes a packet from an actor or a peer, delivers it to
// the actors here that should have it, and passes it on to other nodes.
//
// Routing plugins say which way to go (see RoutingHost.js). The rules in this
// file hold whatever they say, so that a plugin that is wrong can lose packets
// but never keep one going round:
//
//   - A packet never goes back out the connection it came in on.
//   - The TTL goes down by one at each node, and at 0 the packet stops.
//   - A group packet is handled only once.
//   - A message for one actor crosses the network only sealed.
//   - A packet with the flag PRIVILEGED is only for SuperActors, and one
//     without it is only for ordinary actors (see SuperActors.md).
//
// A message for one actor can wait for a moment if its route has just been lost
// (see RouteQueue.js). Otherwise, one that cannot be delivered is dropped.
// FailureNotices.js tells its sender, if the sender asked for that.
//
// `source` says where a packet came from. It has either an `actor`, an
// ActorConnection, or a `link`, a PeerLink.

import { CONTROL_GROUP_ID, FLAGS, PAN_ENCODING_BINARY, encodePacket } from '@ionzero/pan-util';
import { createErrorMessage } from '../actor/actorMessages.js';
import { FailureNotices } from './FailureNotices.js';
import { InOrder } from '../utils/InOrder.js';
import { SeenMessages } from './SeenMessages.js';
import { RemotePings } from './RemotePings.js';
import { log } from '../utils/log.js';

// As for other messages, but there are far fewer of these.
const SEEN_PRIVILEGED = { keepSeconds: 300, maxCount: 10000 };

export class Forwarder {
    /**
     * @param {object} options
     * @param {string} options.nodeId - This node.
     * @param {RoutingHost} options.routing
     * @param {object} options.actorRegistry
     * @param {object} options.groupManager
     * @param {SeenMessages} options.seenMessages
     * @param {RouteQueue} options.routeQueue
     * @param {Sealer} options.sealer
     * @param {PendingReplies} options.pendingReplies
     * @param {(urn: string) => boolean} options.mayPingRemotely - See
     *   remotePings.js.
     * @param {number} options.maxTtl - A higher TTL is lowered to this.
     * @param {'none'|'peers'|'network'} [options.acceptFromOutside] - Which
     *   SuperActors on other nodes can reach those here.
     */
    constructor(options) {
        const { nodeId, routing, actorRegistry, groupManager, seenMessages, sealer, maxTtl } = options;
        this.nodeId = nodeId;
        this.routing = routing;
        this.actorRegistry = actorRegistry;
        this.groupManager = groupManager;
        this.seenMessages = seenMessages;
        this.sealer = sealer;
        this.routeQueue = options.routeQueue;
        routing.onRoutesLost = (nodeIds) => this.routeQueue.nodesLost(nodeIds);
        routing.onRoutesChanged = () => this.routeQueue.routesChanged();
        // Sealing and opening take a moment. A short message must not overtake a
        // long one because of that.
        this.inOrder = new InOrder();
        this.maxTtl = maxTtl;
        this.acceptFromOutside = options.acceptFromOutside ?? 'none';
        this.seenPrivileged = new SeenMessages(SEEN_PRIVILEGED);
        this.mayPingRemotely = options.mayPingRemotely;
        this.notices = new FailureNotices(options);
        this.pings = new RemotePings(options);
    }

    handleGroupPacket(packet, source) {
        const { group_id: groupId } = packet.to;

        if (this.#isImpossible(packet, source)) {
            return;
        }
        // The control group is only for SuperActors, and they have no other.
        if (isPrivileged(packet) !== (groupId === CONTROL_GROUP_ID)) {
            log.debug(`[routing] Dropping a packet with the wrong flags for group ${groupId}`);
            return;
        }
        if (source.actor && !this.groupManager.isInGroup(source.actor.id, groupId)) {
            source.actor.sendControl(createErrorMessage('not_in_group', {
                in_reply_to: packet.msg_id,
                message: 'Join the group before sending to it'
            }));
            return;
        }
        const isNew = this.seenMessages.add(packet);
        if (isPrivileged(packet) ? this.#isNewFromOutside(packet, source) : isNew) {
            this.#deliverToGroup(packet, source);
        }
        if (!isNew) {
            return;
        }

        const ttl = this.#ttlForNextNode(packet, source);
        if (ttl === 0) {
            return;
        }
        const links = this.routing.connectionsForGroup(groupId).filter((link) => link !== source.link);
        this.#passOn(packet, ttl, links);
    }

    /**
     * Returns whether a privileged group message may be delivered here now.
     *
     * This is separate from seenMessages. With the setting 'peers', a message
     * counts only if it comes directly from the peer that it names. In a circle,
     * the same message can arrive over another peer first. That one is not
     * delivered, and must not make the right one look like a repetition.
     */
    #isNewFromOutside(packet, source) {
        return this.#mayEnter(packet, source) && this.seenPrivileged.add(packet);
    }

    /** Returns whether a packet may reach the actors here (see SuperActors.md). */
    #mayEnter(packet, source) {
        if (!isPrivileged(packet) || source.actor || this.acceptFromOutside === 'network') {
            return true;
        }
        // We know for certain who is at the other end of a connection.
        const isFromPeer = packet.from.node_id === source.link.remoteNodeId;
        return this.acceptFromOutside === 'peers' && isFromPeer;
    }

    #deliverToGroup(packet, source) {
        const { group_id: groupId, message_type: messageType } = packet.to;
        for (const connId of this.groupManager.getGroupRecipients(groupId, messageType)) {
            if (connId !== source.actor?.id) {
                this.#findReceiver(packet, connId)?.send(packet);
            }
        }
    }

    /** Handles a packet from an actor here to one other actor. */
    handleDirectPacket(packet, source) {
        const { node_id: nodeId } = packet.to;

        if (nodeId === this.nodeId) {
            this.#deliver(packet, source);
            return;
        }
        // Sealing is for nothing if the message cannot leave.
        const mayLeave = this.#hasRoute(packet, source) || this.routeQueue.isReturnExpected(nodeId);
        if (!mayLeave) {
            log.debug(`[routing] No route to node ${nodeId}`);
            this.notices.report(packet, source, 'no_route');
            return;
        }
        this.inOrder.run(nodeId, () => this.#sealAndSend(packet, source));
    }

    async #sealAndSend(packet, source) {
        let sealed = null;
        try {
            sealed = await this.sealer.seal(packet);
        } catch (error) {
            log.warn(`[routing] Cannot seal a message for node ${packet.to.node_id}: ${error.message}`);
        }
        if (sealed === null) {
            this.notices.report(packet, source, 'no_key');
        } else {
            this.#sendTowardNode(sealed, source);
        }
    }

    /** Handles a packet from a peer to one actor, here or on another node. */
    handleSealedPacket(packet, source) {
        if (this.#isImpossible(packet, source)) {
            return;
        }
        if (packet.to.node_id === this.nodeId) {
            this.inOrder.run(source.link, () => this.#openAndDeliver(packet, source));
        } else {
            this.#sendTowardNode(packet, source);
        }
    }

    async #openAndDeliver(sealed, source) {
        if (this.seenMessages.has(sealed)) {
            return;
        }

        let packet = null;
        try {
            packet = await this.sealer.open(sealed);
        } catch (error) {
            // Not reported, because the sender may not even have sent this.
            log.warn(`[routing] Dropping a sealed message from node ${sealed.from.node_id}: ${error.message}`);
            return;
        }
        if (packet === null) {
            this.notices.report(sealed, source, 'no_key');
            return;
        }

        // Only a message that is genuine is remembered. Otherwise a forged one
        // could block it. It may have arrived over another peer in the meantime.
        if (this.seenMessages.add(sealed)) {
            this.#deliver(packet, source);
        }
    }

    /** Returns the actor with this address, if it may receive the packet. */
    #findReceiver(packet, connId) {
        const actor = this.actorRegistry.getActor(connId);
        const isAllowed = Boolean(actor?.isSuperActor) === isPrivileged(packet);
        return isAllowed ? actor : undefined;
    }

    /** Gives a direct packet to the actor here that it is for. */
    #deliver(packet, source) {
        const actor = this.#findReceiver(packet, packet.to.conn_id);
        const report = (reason) => this.notices.report(packet, source, reason);
        if (actor && this.#mayEnter(packet, source)) {
            actor.send(packet, report);
        } else {
            report('no_actor');
        }
    }

    /** Handles a packet from a peer that nodes use among themselves. */
    handleNodePacket(packet, source) {
        if (this.#isImpossible(packet, source)) {
            return;
        }
        if (packet.to.node_id !== this.nodeId) {
            this.#sendTowardNode(packet, source);
        } else if (packet.type === 'failure_notice') {
            this.notices.handleNotice(packet);
        } else if (packet.type === 'ping_request') {
            this.pings.handleRequest(packet, source.link);
        } else if (packet.type === 'ping_response') {
            this.pings.handleResponse(packet);
        }
    }

    /**
     * Pings another node for an actor here (see RemotePings.js). The actor hears
     * from us when there is an answer, or when the ping did not get there.
     */
    pingNode(actor, ping) {
        this.#sendTowardNode(this.pings.createRequest(ping), { actor });
    }

    #hasRoute(packet, source) {
        return this.routing.connectionForNode(packet.to.node_id, source.link) !== null;
    }

    /** Sends a packet for one other node on its way, or lets it wait for a route. */
    #sendTowardNode(packet, source) {
        const { node_id: nodeId } = packet.to;
        const link = this.routing.connectionForNode(nodeId, source.link);

        if (link === null) {
            // The peer may know another way for the next packet.
            if (source.link) {
                this.routing.noRoute(source.link, nodeId);
            }
            this.#waitForRoute(packet, source);
            return;
        }

        const ttl = this.#ttlForNextNode(packet, source);
        if (ttl === 0) {
            this.notices.report(packet, source, 'ttl_expired');
            return;
        }
        if (source.actor) {
            this.notices.expect(packet, source.actor);
        }
        this.#passOn(packet, ttl, [link], (reason) => {
            if (reason === 'link_lost') {
                // It was still waiting for the peer, so it can take another way.
                this.#sendTowardNode(packet, source);
            } else {
                this.notices.report(packet, source, reason);
            }
        });
    }

    #waitForRoute(packet, source) {
        const { node_id: nodeId } = packet.to;
        // A ping asks whether there is a way now, and not in a few seconds.
        const isPing = packet.type === 'ping_request' || packet.type === 'ping_response';

        if (isPing || !this.routeQueue.isReturnExpected(nodeId)) {
            log.debug(`[routing] No route to node ${nodeId}`);
            this.notices.report(packet, source, 'no_route');
            return;
        }
        this.routeQueue.add({
            nodeId,
            size: packet.payload.length,
            hasRoute: () => this.#hasRoute(packet, source),
            onRoute: () => this.#sendTowardNode(packet, source),
            onDropped: (reason) => this.notices.report(packet, source, reason)
        });
    }

    /**
     * Returns whether a peer sent us a packet that says it comes from this node.
     * Either it went round in a circle and we have forgotten it, or someone is
     * pretending to be one of our actors.
     */
    #isImpossible(packet, source) {
        return Boolean(source.link) && packet.from.node_id === this.nodeId;
    }

    /** Returns the TTL to pass a packet on with. 0 means that it stops here. */
    #ttlForNextNode(packet, source) {
        if (packet.flags & FLAGS.DO_NOT_ROUTE) {
            return 0;
        }
        // Only the way between nodes counts, not the one from an actor.
        const ttl = source.link ? packet.ttl - 1 : packet.ttl;
        return Math.min(Math.max(ttl, 0), this.maxTtl);
    }

    /** `onDropped` is described in peerLink.js. */
    #passOn(packet, ttl, links, onDropped) {
        if (links.length === 0) {
            return;
        }
        const bytes = encodePacket({ ...packet, version: PAN_ENCODING_BINARY, ttl });
        for (const link of links) {
            link.send(bytes, onDropped);
        }
    }
}

function isPrivileged(packet) {
    return Boolean(packet.flags & FLAGS.PRIVILEGED);
}
