/**
 * How much memory and processor time one person's programs may use, all their
 * sessions together, so that nobody can take the service away from the others.
 *
 * The kernel's own way (a cgroup per person) needs rights this container
 * deliberately doesn't have, so the runner measures and steps in: over the
 * memory limit, their biggest program ends; over the processor limit, their
 * programs pause until the average fits again. It looks a few times a second,
 * so the container's own limits (docker-compose.runner.yml) stay the backstop.
 */

import { readdirSync, readFileSync } from 'fs';
import { FIRST_UID, LAST_UID } from './accounts.js';

const TICK_MS = 250;
/** Processor seconds, per allowed core, one may use at once after being idle. */
const BURST_S = 5;
/** Still over after ending this many in a row: end everything of theirs. */
const ONE_BY_ONE = 4;
const CLOCK_TICKS = 100; // USER_HZ, the same on every Linux Node runs on

export interface Process {
    pid: number;
    uid: number;
    stopped: boolean;
    /** Memory only it uses, in bytes. */
    memory: number;
    /** Processor seconds, including children that ended. */
    cpu: number;
}

export interface Limits {
    memory: number;
    cpus: number;
}

type Send = (pid: number, signal: 'SIGSTOP' | 'SIGCONT' | 'SIGKILL') => void;

/** One process from /proc/<pid>/status and /proc/<pid>/stat; null if it isn't a person's. */
export function parseProcess(pid: number, status: string, stat: string): Process | null {
    const uid = Number(/^Uid:\t(\d+)/m.exec(status)?.[1]);
    if (!(uid >= FIRST_UID && uid <= LAST_UID)) return null;
    const kb = (name: string) =>
        Number(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(status)?.[1] ?? 0);
    // The name is in brackets and may hold anything, brackets included.
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (f[0] === 'Z' || f[0] === 'X') return null;
    return {
        pid,
        uid,
        stopped: f[0] === 'T',
        memory: (kb('RssAnon') + kb('RssShmem') + kb('VmSwap')) * 1024,
        cpu: f.slice(11, 15).reduce((sum, n) => sum + Number(n), 0) / CLOCK_TICKS,
    };
}

function processes(): Process[] {
    return readdirSync('/proc').flatMap((name) => {
        if (!/^\d+$/.test(name)) return [];
        try {
            const read = (file: string) => readFileSync(`/proc/${name}/${file}`, 'utf8');
            return parseProcess(Number(name), read('status'), read('stat')) ?? [];
        } catch {
            return []; // it ended meanwhile
        }
    });
}

interface Person {
    cpu: number;
    /** Processor seconds left to use. */
    credit: number;
    paused: boolean;
    kills: number;
}

export class Limiter {
    private people = new Map<number, Person>();
    private ended = new Set<number>();

    constructor(
        private limits: Limits,
        private send: Send,
        private list: () => Process[] = processes,
    ) {}

    /** Whether this program was ended for using too much memory. Asked once, when it ends. */
    tookTooMuch(pid: number): boolean {
        return this.ended.delete(pid);
    }

    /** Look once. `seconds`: since the last time. */
    check(seconds: number): void {
        const byUid = new Map<number, Process[]>();
        for (const p of this.list()) byUid.set(p.uid, [...(byUid.get(p.uid) ?? []), p]);
        for (const uid of this.people.keys()) if (!byUid.has(uid)) this.people.delete(uid);
        if (!byUid.size) this.ended.clear();
        for (const [uid, theirs] of byUid) {
            let person = this.people.get(uid);
            if (!person) {
                const credit = BURST_S * this.limits.cpus;
                person = { cpu: 0, credit, paused: false, kills: 0 };
                this.people.set(uid, person);
            }
            this.memory(person, theirs);
            this.cpu(uid, person, theirs, seconds);
        }
    }

    private memory(person: Person, theirs: Process[]) {
        const used = theirs.reduce((sum, p) => sum + p.memory, 0);
        if (used <= this.limits.memory) return void (person.kills = 0);
        const biggest = theirs.reduce((a, b) => (b.memory > a.memory ? b : a));
        for (const p of ++person.kills > ONE_BY_ONE ? theirs : [biggest]) {
            this.ended.add(p.pid);
            this.send(p.pid, 'SIGKILL');
        }
    }

    private cpu(uid: number, person: Person, theirs: Process[], seconds: number) {
        const { cpus } = this.limits;
        const total = theirs.reduce((sum, p) => sum + p.cpu, 0);
        // Less than before: a program ended and took its count along.
        const used = Math.max(0, total - person.cpu);
        person.cpu = total;
        person.credit = Math.min(BURST_S * cpus, person.credit + cpus * seconds - used);
        if (person.credit < 0) {
            person.paused = true;
            this.pause(uid, theirs);
        } else if (person.paused) {
            person.paused = false;
            for (const p of theirs) this.send(p.pid, 'SIGCONT');
        }
    }

    /** Until none runs: one may have started another, or woken it, meanwhile. */
    private pause(uid: number, theirs: Process[]) {
        for (let round = 0; round < 5; round++) {
            const awake = theirs.filter((p) => !p.stopped);
            if (!awake.length) return;
            for (const p of awake) this.send(p.pid, 'SIGSTOP');
            theirs = this.list().filter((p) => p.uid === uid);
        }
    }

    start(): void {
        let last = performance.now();
        setInterval(() => {
            const now = performance.now();
            try {
                this.check((now - last) / 1000);
            } catch (err) {
                console.error('[runner] Could not check the limits:', err);
            }
            last = now;
        }, TICK_MS);
    }
}
