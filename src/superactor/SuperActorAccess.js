// SuperActorAccess.js
//
// Which SuperActors there are, what each may do, and who is locked out. This
// comes only from the operator's configuration, and no SuperActor can change it.

// How long a SuperActor has to wait after a violation.
const LOCKOUT_MS = 30 * 1000;

export class SuperActorAccess {
    #purposes = new Map();     // URN → its purposes
    #lockedUntil = new Map();  // URN → a time. It cannot grow beyond the URNs above

    /** @param {object[]} allowed - Entries with `urn` and `purposes`. */
    constructor(allowed) {
        this.update(allowed);
    }

    /** Takes over a new list. Returns the URNs that may do less than before. */
    update(allowed) {
        const before = this.#purposes;
        this.#purposes = new Map(allowed.map(({ urn, purposes }) => [urn, purposes]));

        const mayDoLess = ([urn, purposes]) => !this.isListed(urn)
            || purposes.some((purpose) => !this.isGranted(urn, purpose));
        return [...before].filter(mayDoLess).map(([urn]) => urn);
    }

    isListed(urn) {
        return this.#purposes.has(urn);
    }

    getPurposes(urn) {
        return this.#purposes.get(urn) ?? [];
    }

    isGranted(urn, purpose) {
        return this.getPurposes(urn).includes(purpose);
    }

    lockOut(urn, now = performance.now()) {
        this.#lockedUntil.set(urn, now + LOCKOUT_MS);
    }

    /** Returns how many seconds are left, or 0. */
    getLockoutSeconds(urn, now = performance.now()) {
        const until = this.#lockedUntil.get(urn) ?? 0;
        return Math.max(0, Math.ceil((until - now) / 1000));
    }
}
