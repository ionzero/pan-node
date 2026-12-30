// time.js

/**
 * The time of day in whole seconds since 1970, UTC. The node reports it to
 * others, but its clock may be wrong. To measure how long something takes, use
 * performance.now().
 */
export function getUnixTime() {
    return Math.floor(Date.now() / 1000);
}
