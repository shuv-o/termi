import { describe, it, expect, vi } from 'vitest';

// The service's connection helpers reach the database; this test needs none of them.
vi.mock('../ssh-jump', () => ({ connectSSH: () => {} }));

const { fail2banIgnoreList } = await import('./harden.service');

describe('fail2banIgnoreList', () => {
    it("keeps the web app's own address and adds the gateway's", () => {
        expect(fail2banIgnoreList('203.0.113.7', '198.51.100.4, 198.51.100.0/24  2001:db8::1')).toEqual([
            '203.0.113.7',
            '198.51.100.4',
            '198.51.100.0/24',
            '2001:db8::1',
        ]);
    });

    it('works with either part missing', () => {
        expect(fail2banIgnoreList('', '198.51.100.4')).toEqual(['198.51.100.4']);
        expect(fail2banIgnoreList('203.0.113.7', '')).toEqual(['203.0.113.7']);
        expect(fail2banIgnoreList('', ' , ')).toEqual([]);
    });
});
