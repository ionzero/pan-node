// index.js
//
// Puts the parts of routing together, with the settings of the node.

import panCore from '../panCore.js';
import { NeighborTables } from './plugins/neighborTables/NeighborTables.js';
import { TaggedInterest } from './plugins/taggedInterest/TaggedInterest.js';
import { Forwarder } from './Forwarder.js';
import { PendingReplies } from './PendingReplies.js';
import { RoutingHost } from './RoutingHost.js';
import { SeenMessages } from './SeenMessages.js';
import { Sealer } from '../sealing/Sealer.js';

const DEFAULT_CONFIG = {
    max_ttl: 32,                // The most nodes that a message may cross
    update_delay_min: 5,        // Seconds. See NodeRouting.md and GroupRouting.md
    update_delay_max: 30,
    leave_delay_min: 10,
    leave_delay_max: 60,
    lost_delay: 3600,
    max_network_groups: 200000, // Groups on the whole network to remember
    seen_message_seconds: 300,  // How long to recognize a repeated message
    max_seen_messages: 100000,
    notice_wait: 60,            // How long another node may take to report back
    max_pending_notices: 100000
};

export function createRoutingHost(userConfig = {}) {
    const config = { ...DEFAULT_CONFIG, ...userConfig };
    // Each plugin uses those that it knows.
    const settings = {
        updateDelayMin: config.update_delay_min * 1000,
        updateDelayMax: config.update_delay_max * 1000,
        leaveDelayMin: config.leave_delay_min * 1000,
        leaveDelayMax: config.leave_delay_max * 1000,
        lostDelay: config.lost_delay * 1000,
        maxGroups: config.max_network_groups,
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
 * @param {object} userConfig - The section `routing`.
 * @param {object} permissions
 * @param {(urn: string) => boolean} permissions.mayPingRemotely - See
 *   remotePings.js.
 * @param {string} [permissions.acceptFromOutside] - See Forwarder.js.
 */
export function createForwarder(userConfig = {}, { mayPingRemotely, acceptFromOutside }) {
    const config = { ...DEFAULT_CONFIG, ...userConfig };

    return new Forwarder({
        nodeId: panCore.getNodeId(),
        routing: panCore.use('routing'),
        actorRegistry: panCore.use('actorRegistry'),
        groupManager: panCore.use('groupManager'),
        seenMessages: new SeenMessages({
            keepSeconds: config.seen_message_seconds,
            maxCount: config.max_seen_messages
        }),
        sealer: new Sealer(panCore.use('advertisements')),
        pendingReplies: new PendingReplies({
            keepSeconds: config.notice_wait,
            maxCount: config.max_pending_notices
        }),
        mayPingRemotely,
        acceptFromOutside,
        maxTtl: config.max_ttl
    });
}
