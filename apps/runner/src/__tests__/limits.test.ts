import { describe, expect, it } from 'vitest';
import { Limiter, parseProcess, type Process } from '../limits.js';

const MB = 1024 * 1024;
const A = 20_000;
const B = 20_001;

function setup(list: Process[]) {
    const sent: string[] = [];
    const limiter = new Limiter(
        { memory: 1000 * MB, cpus: 1 },
        (pid, signal) => {
            sent.push(`${signal} ${pid}`);
            const p = list.find((x) => x.pid === pid)!;
            if (signal === 'SIGKILL') list.splice(list.indexOf(p), 1);
            else p.stopped = signal === 'SIGSTOP';
        },
        () => list.map((p) => ({ ...p })),
    );
    return { limiter, sent };
}
const proc = (pid: number, uid: number, memoryMb = 10): Process => ({
    pid,
    uid,
    stopped: false,
    memory: memoryMb * MB,
    cpu: 0,
});

describe('limits', () => {
    it('reads a process, whatever its name', () => {
        const stat = '7 (a) R 1 (b) S 1 7 7 0 -1 0 0 0 0 0 150 50 100 0 20 0 1 0 5';
        const status = (uid: number) =>
            `Name:\ta\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nRssAnon:\t    2048 kB\nRssFile:\t 9999 kB\n`;
        expect(parseProcess(7, status(A), stat)).toEqual({
            pid: 7,
            uid: A,
            stopped: false,
            memory: 2 * MB,
            cpu: 3,
        });
        expect(parseProcess(7, status(0), stat)).toBeNull();
    });

    it('ends the biggest program of whoever uses too much memory, nobody else’s', () => {
        const list = [proc(1, A, 300), proc(2, A, 800), proc(3, B, 900)];
        const { limiter, sent } = setup(list);
        limiter.check(0.25);
        limiter.check(0.25);
        expect(sent).toEqual(['SIGKILL 2']);
        expect(limiter.tookTooMuch(2)).toBe(true);
        expect(limiter.tookTooMuch(1)).toBe(false);
    });

    it('ends everything when many small programs keep someone over', () => {
        const list = Array.from({ length: 50 }, (_, i) => proc(i + 1, A, 100));
        const { limiter } = setup(list);
        for (let i = 0; i < 5; i++) limiter.check(0.25);
        expect(list).toEqual([]);
    });

    it('allows a burst, then holds the average at the limit', () => {
        const list = [proc(1, A), proc(2, A), proc(3, A), proc(4, B)];
        const { limiter, sent } = setup(list);
        const step = () => {
            for (const p of list) if (p.uid === A && !p.stopped) p.cpu += 0.25;
            limiter.check(0.25);
        };
        for (let i = 0; i < 8; i++) step();
        expect(sent).toEqual([]);
        for (let i = 8; i < 240; i++) step();
        const used = list.reduce((sum, p) => sum + p.cpu, 0);
        expect(used).toBeGreaterThan(55);
        expect(used).toBeLessThan(67); // 60 s at one core, and the burst
        expect(sent.some((s) => s.endsWith(' 4'))).toBe(false);
    });
});
