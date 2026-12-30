// directPeers.js
//
// The simplest node routing: it reaches only nodes that are directly connected.
// For tests of everything but routing.

import { NodeRoutingPlugin } from '../../routing/RoutingPlugin.js';

export class DirectPeers extends NodeRoutingPlugin {
    links = new Map();  // node ID → PeerLink

    onPeerConnect(link) {
        this.links.set(link.remoteNodeId, link);
    }

    onPeerDisconnect(link) {
        this.links.delete(link.remoteNodeId);
    }

    connectionForNode(nodeId, except) {
        const link = this.links.get(nodeId);
        return link && link !== except ? link : null;
    }
}
