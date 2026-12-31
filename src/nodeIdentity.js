// nodeIdentity.js
//
// Who this node is.
//
// The node ID comes from the configuration. Other nodes use it to find the way
// here, and it is part of the address of every actor, so it should never change.
//
// The node proves itself with Vouchsafe identities, and those can change. It has
// one for each side, which may be the same:
//
//   peerSide    for other nodes and SuperActors. Its peers have it in their lists
//   actorSide   for actors, who then do not learn the one for peers

import fs from 'fs';
import JSON5 from 'json5';

/** `config` is the `identity` section, which has been checked at startup. */
export async function initialize(config) {
    const credentials = { credential: config.credential, tokens: config.tokens };

    return {
        nodeId: config.node_id.toLowerCase(),
        serverName: config.server_name,
        welcomeMessage: config.welcome_message,
        peerSide: readIdentity(config.peer_identity_file),
        // What someone says about this node is for actors to decide whether they
        // trust it. Peers have a list instead.
        actorSide: { ...readIdentity(config.actor_identity_file), ...credentials },
        shutdown: async () => {}
    };
}

function readIdentity(file) {
    const { urn, keypair } = JSON5.parse(fs.readFileSync(file, 'utf-8'));
    return { urn, keypair };
}

export default {
    initialize
};
