// RoutingPlugin.js
//
// What the core asks and tells its two routing plugins (see Routing.md). One
// knows the way to nodes, the other knows who wants which group.
//
// The core moves packets, and plugins only say where to. How they find that out
// is up to them. They learn nothing about payloads or individual actors.
//
// A `link` is a PeerLink: the connection to a node that is directly connected.
// Every method here does nothing, so a plugin defines only what it needs.

class RoutingPlugin {
    /**
     * @param {object} host
     * @param {string} host.nodeId - This node.
     * @param {(link: PeerLink, bytes: Uint8Array) => void} host.sendRoutingMessage
     *   Sends something to the same plugin of a directly connected node.
     * @param {(nodeIds: Iterable<string>) => void} host.routesLost - A node routing
     *   plugin calls this when a peer that had a route to these nodes no longer
     *   has it, or is gone. Messages to them may then wait a moment for a new one.
     *   Whether there is another route already does not matter.
     */
    constructor(host) {
        this.host = host;
    }

    /**
     * The UUID of the protocol that this plugin speaks with the same plugin on
     * other nodes. It then hears only of peers that speak it too. Null if it
     * does not send anything, and it then hears of every peer.
     */
    get protocolId() {
        return null;
    }

    onPeerConnect(link) {}

    onPeerDisconnect(link) {}

    /**
     * May throw if the bytes make no sense. The core then drops the peer. This
     * may return a promise. The next message from the same peer then waits.
     */
    onRoutingMessage(link, bytes) {}

    shutdown() {}
}

export class NodeRoutingPlugin extends RoutingPlugin {
    /**
     * Returns the link that leads to a node, or null. It must never return
     * `except`, which is where the packet came from. The core looks here again
     * whenever a peer has connected, or has sent a routing message.
     */
    connectionForNode(nodeId, except) {
        return null;
    }

    /** A peer sent us a packet for a node that we cannot reach. */
    onNoRoute(link, nodeId) {}

    /** This node has a new advertisement (see Advertisements.js). */
    onOwnAdvertisement() {}

    /** We may believe the advertisements of other nodes now than before. */
    onKnownNodesChanged() {}
}

export class GroupRoutingPlugin extends RoutingPlugin {
    /** Returns the links that lead to someone who wants this group. */
    connectionsForGroup(groupId) {
        return [];
    }

    /** The first actor on this node wants to receive from this group. */
    onLocalInterest(groupId) {}

    /** Nobody on this node wants to receive from this group any more. */
    onLocalInterestEnded(groupId) {}
}
