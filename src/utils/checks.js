// checks.js
//
// Whether a value that someone else gave us is what it should be.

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
