// nodeIdentity.js
//
// Who this node is. One Vouchsafe identity is used towards actors and towards
// other nodes. The node ID is derived from its URN, so nobody else can use it.

import fs from 'fs';
import JSON5 from 'json5';
import { nodeIdForUrn } from '@ionzero/pan-util';

/** `config` is the `identity` section, which has been checked at startup. */
export async function initialize(config) {
    const text = fs.readFileSync(config.identity_file, 'utf-8');
    const { urn, keypair } = JSON5.parse(text);

    return {
        urn,
        keypair,
        nodeId: nodeIdForUrn(urn),
        serverName: config.server_name,
        welcomeMessage: config.welcome_message,
        shutdown: async () => {}
    };
}

export default {
    initialize
};
