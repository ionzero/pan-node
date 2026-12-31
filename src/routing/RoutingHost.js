// RoutingHost.js
//
// Stands between the core and its routing plugins. It passes questions and news
// on to them, and carries the messages that they send to other nodes.
//
// A plugin that fails must not take the node with it, so every call goes
// through #ask(), which catches errors.

import {
    FLAGS,
    NULL_ID,
    PAN_ENCODING_BINARY,
    bytesToUuid,
    encodePacket,
    uuidToBytes
} from '@ionzero/pan-util';
import { log } from '../utils/log.js';

const PROTOCOL_ID_SIZE = 16;

export class RoutingHost {
    // link → a promise for the end of the last message from that peer
    #lastMessages = new WeakMap();

    /**
     * @param {object} options
     * @param {string} options.nodeId - This node.
     * @param {(host: object) => NodeRoutingPlugin} options.createNodePlugin
     *   Gets the `host` that RoutingPlugin.js describes.
     * @param {(host: object) => GroupRoutingPlugin} options.createGroupPlugin
     */
    constructor({ nodeId, createNodePlugin, createGroupPlugin }) {
        this.nodeId = nodeId;
        // The forwarder sets these. See routesLost() in RoutingPlugin.js.
        this.onRoutesLost = () => {};
        this.onRoutesChanged = () => {};
        this.nodePlugin = this.#createPlugin(createNodePlugin);
        this.groupPlugin = this.#createPlugin(createGroupPlugin);
        this.plugins = [this.nodePlugin, this.groupPlugin];
    }

    #createPlugin(create) {
        const plugin = create({
            nodeId: this.nodeId,
            sendRoutingMessage: (link, bytes) => this.#send(link, plugin.protocolId, bytes),
            routesLost: (nodeIds) => this.onRoutesLost(nodeIds)
        });
        return plugin;
    }

    /* ---- Agreeing with a peer, during the handshake ---- */

    /** Returns the protocols of this node, to offer to a peer. */
    getOffer() {
        const toList = (protocolId) => (protocolId === null ? [] : [protocolId]);
        return {
            node: toList(this.nodePlugin.protocolId),
            group: toList(this.groupPlugin.protocolId)
        };
    }

    /**
     * Chooses from the offer of a peer that connects to us. Null for a kind means
     * that there is no protocol that both have.
     */
    chooseFrom(offer) {
        const choose = (offered, protocolId) => {
            const isOffered = Array.isArray(offered) && offered.includes(protocolId);
            return isOffered ? protocolId : null;
        };
        return {
            node: choose(offer?.node, this.nodePlugin.protocolId),
            group: choose(offer?.group, this.groupPlugin.protocolId)
        };
    }

    #isAgreed(link, plugin) {
        const { node, group } = link.protocols;
        return plugin.protocolId === null || [node, group].includes(plugin.protocolId);
    }

    /* ---- Questions from the core ---- */

    /** Returns a link that leads to the node, but not `except`, or null. */
    connectionForNode(nodeId, except) {
        const link = this.#ask(this.nodePlugin, 'connectionForNode', nodeId, except) ?? null;

        // A packet that goes back where it came from would go round in circles.
        // So the core does not rely on the plugin for that.
        // One that is closing is still good. Packets wait there until it is gone,
        // and then take another way.
        const isUsable = link !== null && link !== except && !link.isEnded;
        return isUsable ? link : null;
    }

    /** Returns the open links that lead to someone who wants the group. */
    connectionsForGroup(groupId) {
        const links = this.#ask(this.groupPlugin, 'connectionsForGroup', groupId) ?? [];
        return [...links].filter((link) => link.isOpen());
    }

    /* ---- News from the core ---- */

    peerConnected(link) {
        for (const plugin of this.plugins) {
            if (this.#isAgreed(link, plugin)) {
                this.#ask(plugin, 'onPeerConnect', link);
            } else {
                log.warn(`[routing] ${link.remoteUrn} does not support ${plugin.constructor.name}, `
                    + 'so some messages cannot take that way');
            }
        }
        this.onRoutesChanged();
    }

    peerDisconnected(link) {
        for (const plugin of this.plugins) {
            if (this.#isAgreed(link, plugin)) {
                this.#ask(plugin, 'onPeerDisconnect', link);
            }
        }
    }

    noRoute(link, nodeId) {
        this.#ask(this.nodePlugin, 'onNoRoute', link, nodeId);
    }

    ownAdvertisementChanged() {
        this.#ask(this.nodePlugin, 'onOwnAdvertisement');
    }

    /** Must be called when the list of known nodes has changed. */
    knownNodesChanged() {
        this.#ask(this.nodePlugin, 'onKnownNodesChanged');
        this.onRoutesChanged();
    }

    localInterestStarted(groupId) {
        this.#ask(this.groupPlugin, 'onLocalInterest', groupId);
    }

    localInterestEnded(groupId) {
        this.#ask(this.groupPlugin, 'onLocalInterestEnded', groupId);
    }

    async shutdown() {
        for (const plugin of this.plugins) {
            this.#ask(plugin, 'shutdown');
        }
    }

    /* ---- Messages between plugins on different nodes ---- */

    /**
     * Hands a routing message to the plugin that it is for. Throws if the
     * message makes no sense. The caller should then close the connection,
     * because the two nodes no longer agree on what they told each other.
     *
     * The messages of one peer are handled one after the other, even if a plugin
     * takes a while. Each can depend on the one before it.
     */
    async handleRoutingMessage(link, payload) {
        if (payload.length < PROTOCOL_ID_SIZE) {
            throw new Error('The routing message has no protocol ID');
        }

        const protocolId = bytesToUuid(payload.subarray(0, PROTOCOL_ID_SIZE));
        const plugin = this.plugins.find((candidate) => candidate.protocolId === protocolId);

        // The other node may support a protocol that we do not have.
        if (!plugin || !this.#isAgreed(link, plugin)) {
            return;
        }

        const lastMessage = this.#lastMessages.get(link) ?? Promise.resolve();
        const content = payload.subarray(PROTOCOL_ID_SIZE);
        const thisMessage = lastMessage.then(() => plugin.onRoutingMessage(link, content));
        this.#lastMessages.set(link, thisMessage);
        await thisMessage;
        this.onRoutesChanged();
    }

    #send(link, protocolId, bytes) {
        const payload = new Uint8Array(PROTOCOL_ID_SIZE + bytes.length);
        payload.set(uuidToBytes(protocolId), 0);
        payload.set(bytes, PROTOCOL_ID_SIZE);

        link.sendUrgent(encodePacket({
            version: PAN_ENCODING_BINARY,
            type: 'routing',
            ttl: 1,
            flags: FLAGS.DO_NOT_ROUTE,
            from: { node_id: this.nodeId, conn_id: NULL_ID },
            to: { node_id: link.remoteNodeId, conn_id: NULL_ID },
            payload
        }));
    }

    /** Calls a method of a plugin. Returns undefined if it fails. */
    #ask(plugin, method, ...args) {
        try {
            return plugin[method](...args);
        } catch (error) {
            log.error(`[routing] ${plugin.constructor.name}.${method} failed: ${error.stack}`);
            return undefined;
        }
    }
}
