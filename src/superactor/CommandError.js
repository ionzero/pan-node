// CommandError.js

/** Why a command was not carried out. The SuperActor gets this as the answer. */
export class CommandError extends Error {
    /**
     * @param {'declined'|'error'} status - `declined` means that the node could
     *   do it, but will not.
     * @param {string} reason - One of those in SuperActors.md.
     * @param {object} [details] - More fields for the answer. A `message` is for
     *   people.
     */
    constructor(status, reason, details = {}) {
        super(reason);
        this.name = 'CommandError';
        this.status = status;
        this.reason = reason;
        this.details = details;
    }
}

/** For commands that make no sense. */
export function invalidContent(message) {
    return new CommandError('error', 'invalid_content', { message });
}
