// checks.js
//
// Whether a value that someone else gave us is what it should be.

import { isNullId, isValidId } from '@ionzero/pan-util';

// Checking a token is slow, and these can come from someone we do not know.
export const MAX_TOKENS = 50;

export function isUsableNodeId(value) {
    return isValidId(value) && !isNullId(value);
}

/** Whether this is a list with at least one URN, and nothing else. */
export function isUrnList(value) {
    return Array.isArray(value) && value.length > 0 && value.every(isVouchsafeUrn);
}

export function isTokenList(value) {
    return Array.isArray(value) && value.length <= MAX_TOKENS && value.every((token) => typeof token === 'string');
}

export function isVouchsafeUrn(value) {
    return typeof value === 'string' && value.startsWith('urn:vouchsafe:');
}

export function isWebSocketUrl(value) {
    try {
        const url = new URL(value);
        return url.protocol === 'ws:' || url.protocol === 'wss:';
    } catch {
        return false;
    }
}
