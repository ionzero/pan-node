// remotePings.js
//
// Which actors may ping other nodes. That shows how the network is built, so
// nobody may unless the operator allows it. Any actor can ping its own node.

/**
 * Turns the setting `allow_remote_ping` into a function that says whether an
 * actor with a certain identity may do it.
 *
 * @param {boolean|string[]} setting - For everyone or nobody, or a list of URNs.
 * @returns {(urn: string) => boolean}
 */
export function createPingPermission(setting = false) {
    return Array.isArray(setting)
        ? (urn) => setting.includes(urn)
        : () => setting === true;
}

export function checkPingPermission(config, problems) {
    const setting = config.actor_server?.allow_remote_ping ?? false;
    const isUrnList = Array.isArray(setting)
        && setting.every((urn) => typeof urn === 'string' && urn.startsWith('urn:vouchsafe:'));

    if (typeof setting !== 'boolean' && !isUrnList) {
        problems.push('actor_server.allow_remote_ping must be true, false or a list of URNs');
    }
}
