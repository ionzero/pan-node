// floodGroups.js
//
// The simplest group routing: every group message goes to every node. That
// always works, but costs far more traffic than needed. For tests of everything
// but routing.

import { GroupRoutingPlugin } from '../../routing/RoutingPlugin.js';

export class FloodGroups extends GroupRoutingPlugin {
    links = new Set();

    onPeerConnect(link) {
        this.links.add(link);
    }

    onPeerDisconnect(link) {
        this.links.delete(link);
    }

    connectionsForGroup(groupId) {
        return this.links;
    }
}
