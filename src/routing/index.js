// index.js
//
// Puts the parts of routing together, with the settings of the node.

import panCore from '../panCore.js';
import { NeighborTables } from './plugins/neighborTables/NeighborTables.js';
import { TaggedInterest } from './plugins/taggedInterest/TaggedInterest.js';
import { Forwarder } from './Forwarder.js';
import { PendingReplies } from './PendingReplies.js';
import { RouteQueue } from './RouteQueue.js';
import { RoutingHost } from './RoutingHost.js';
import { SeenMessages } from './SeenMessages.js';
import { Sealer } from '../sealing/Sealer.js';

/** @param {object} config - The section `routing`. */
export function createRoutingHost(config) {
    // In milliseconds. Each plugin uses those that it knows.
    const settings = {
        get updateDelayMin() { return config.update_delay_min * 1000; },
        get updateDelayMax() { return config.update_delay_max * 1000; },
        get leaveDelayMin() { return config.leave_delay_min * 1000; },
        get leaveDelayMax() { return config.leave_delay_max * 1000; },
        get lostDelay() { return config.lost_delay * 1000; },
        get maxGroups() { return config.max_network_groups; },
        // Whoever can send us a message must be close enough to be answered.
        maxRouteLength: config.max_ttl
    };
    const advertisements = panCore.use('advertisements');

    return new RoutingHost({
        nodeId: panCore.getNodeId(),
        createNodePlugin: (host) => new NeighborTables(host, { advertisements, settings }),
        createGroupPlugin: (host) => new TaggedInterest(host, { settings })
    });
}

/**
 * @param {object} config - The section `routing`.
 * @param {object} permissions
 * @param {(urn: string) => boolean} permissions.mayPingRemotely - See
 *   remotePings.js.
 * @param {string} permissions.acceptFromOutside - See Forwarder.js.
 */
export function createForwarder(config, { mayPingRemotely, acceptFromOutside }) {
    return new Forwarder({
        nodeId: panCore.getNodeId(),
        routing: panCore.use('routing'),
        actorRegistry: panCore.use('actorRegistry'),
        groupManager: panCore.use('groupManager'),
        seenMessages: new SeenMessages({
            get keepSeconds() { return config.seen_message_seconds; },
            get maxCount() { return config.max_seen_messages; }
        }),
        routeQueue: new RouteQueue({ limits: config, budget: panCore.use('queueBudget') }),
        sealer: new Sealer(panCore.use('advertisements')),
        pendingReplies: new PendingReplies({
            get keepSeconds() { return config.notice_wait; },
            get maxCount() { return config.max_pending_notices; }
        }),
        mayPingRemotely,
        acceptFromOutside,
        maxTtl: config.max_ttl
    });
}
