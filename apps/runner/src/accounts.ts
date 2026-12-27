/**
 * One Linux user and one private home per Termi user.
 *
 * Whoever uses a program here can run shell commands (Claude Code's `!` can't
 * be turned off), so people are kept apart by the kernel, not by the program:
 * a home only its owner can open, and a user id that is never given to anyone
 * else, even after the account is gone.
 */

import {
    chmodSync,
    chownSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    renameSync,
    writeFileSync,
} from 'fs';
import { join } from 'path';

export const FIRST_UID = 20_000;
export const LAST_UID = 59_999;

const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface Account {
    uid: number;
    home: string;
}

interface Table {
    next: number;
    /** A pair list, not an object: a user id may be any word, "constructor" too. */
    users: [userId: string, uid: number][];
}

export class Accounts {
    private readonly file: string;
    private readonly homes: string;
    private next = FIRST_UID;
    private readonly users: Map<string, number>;

    /** `chown` is off only in development, where nothing runs as root. */
    constructor(
        dataDir: string,
        private readonly chown = true,
    ) {
        this.file = join(dataDir, 'users.json');
        this.homes = join(dataDir, 'homes');
        // Names in it are user ids: others may pass through, not list it.
        mkdirSync(this.homes, { recursive: true });
        chmodSync(this.homes, 0o711);
        this.users = new Map();
        if (existsSync(this.file)) {
            // Unreadable must stop the service: starting over would give one
            // person's user id, and so their files, to someone else.
            const table = JSON.parse(readFileSync(this.file, 'utf8')) as Table;
            this.next = table.next;
            for (const [id, uid] of table.users) this.users.set(id, uid);
            if (!Number.isInteger(this.next) || this.next < FIRST_UID)
                throw new Error('users.json is damaged');
        }
    }

    for(userId: string): Account {
        if (!USER_ID.test(userId)) throw new Error('Invalid user id');
        let uid = this.users.get(userId);
        if (uid === undefined) {
            if (this.next > LAST_UID) throw new Error('No user ids left');
            uid = this.next++;
            this.users.set(userId, uid);
            this.save(); // before anything is made with it
        }
        const home = join(this.homes, String(uid));
        if (!existsSync(home)) mkdirSync(home, { mode: 0o700 });
        // The parent belongs to root, so this can't be a link someone planted.
        if (this.chown && lstatSync(home).uid !== uid) {
            chmodSync(home, 0o700);
            chownSync(home, uid, uid);
        }
        return { uid, home };
    }

    private save() {
        const table: Table = { next: this.next, users: [...this.users] };
        writeFileSync(`${this.file}.new`, JSON.stringify(table), { mode: 0o600, flush: true });
        renameSync(`${this.file}.new`, this.file);
    }
}
