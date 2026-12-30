// trustedIssuers.js
//
// The operator's list of identities to trust, and what to trust them for:
//
//   { "trusted_issuers": { "urn:vouchsafe:...": ["actor-connect"] } }

import fs from 'fs';
import JSON5 from 'json5';
import { log } from '../utils/log.js';

// How long to use the list before reading the file again.
const CACHE_MS = 30 * 1000;

/**
 * Returns a function that gives the current list, as an object with a URN for
 * each key. Changes in the file are noticed without a restart.
 */
export function createTrustedIssuers(file) {
    let issuers = {};
    let readAt = -Infinity;

    return function getTrustedIssuers() {
        // This clock only goes forward, unlike the time of day.
        const now = performance.now();
        if (now - readAt < CACHE_MS) {
            return issuers;
        }
        readAt = now;

        try {
            const text = fs.readFileSync(file, 'utf-8');
            issuers = JSON5.parse(text).trusted_issuers ?? {};
        } catch (error) {
            // Someone who was removed from the list must not get in because of
            // a mistake in the file, so the old list is not used either.
            log.error(`[trust] Nobody is trusted until ${file} can be read: ${error.message}`);
            issuers = {};
        }
        return issuers;
    };
}
