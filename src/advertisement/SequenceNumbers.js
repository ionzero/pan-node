// SequenceNumbers.js
//
// Numbers the advertisements of this node. Other nodes keep only the one with
// the highest number, so a number must never be used again, not even after a
// restart. If it were, nobody would notice the new keys of this node.

import fs from 'fs';
import { log } from '../utils/log.js';

// Numbers are set aside in the file this many at a time, so that the file does
// not have to be written for each one. After a restart, the rest are skipped.
const RESERVE = 100;

export class SequenceNumbers {
    /** @param {string} file - Where to remember them. */
    constructor(file) {
        this.file = file;
        // If the file is lost, the clock is a good second choice, because it
        // counts faster than advertisements are made. It cannot be the first
        // choice, because a node may have no correct clock.
        const seconds = Math.floor(Date.now() / 1000);
        this.last = Math.max(this.#read(), seconds);
        this.reservedUntil = this.last;
    }

    next() {
        this.last += 1;
        if (this.last > this.reservedUntil) {
            this.reservedUntil = this.last + RESERVE;
            this.#write();
        }
        return this.last;
    }

    #read() {
        let text;
        try {
            text = fs.readFileSync(this.file, 'utf-8');
        } catch {
            // The first start of this node.
            return 0;
        }

        const number = Number(text);
        if (!Number.isSafeInteger(number) || number < 0) {
            log.warn(`[advertisement] Ignoring ${this.file}: it does not hold a number`);
            return 0;
        }
        return number;
    }

    #write() {
        // Writing a new file and renaming it never leaves half a number behind,
        // even if the node is stopped in the middle.
        const newFile = `${this.file}.new`;
        try {
            fs.writeFileSync(newFile, String(this.reservedUntil));
            fs.renameSync(newFile, this.file);
        } catch (error) {
            log.warn(`[advertisement] Cannot write ${this.file}: ${error.message}. `
                + 'Other nodes may ignore this node for a while after a restart, if its clock is wrong');
        }
    }
}
