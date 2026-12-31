// remotePings.js
//
// Which actors may ping other nodes. That shows how the network is built, so
// nobody may unless the operator allows it. Any actor can ping its own node.

/**
 * Returns a function that says whether the actor with a certain URN may do it.
 *
 * @param {object} actors - The settings in actors.json5. `allow_remote_ping` is
 *   true or false for everyone, or a list of URNs. It is looked up each time.
 * @returns {(urn: string) => boolean}
 */
export function createPingPermission(actors) {
    return (urn) => {
        const { allow_remote_ping: permission } = actors;
        return Array.isArray(permission) ? permission.includes(urn) : permission === true;
    };
}
