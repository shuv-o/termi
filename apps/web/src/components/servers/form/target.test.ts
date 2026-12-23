import { describe, expect, it } from 'vitest';
import { parseTarget } from './target';

describe('parseTarget', () => {
    it.each([
        ['root@1.2.3.4', { host: '1.2.3.4', username: 'root' }],
        ['root@1.2.3.4:2222', { host: '1.2.3.4', port: 2222, username: 'root' }],
        ['web.example.com:2222', { host: 'web.example.com', port: 2222 }],
        [
            'ssh://deploy@web.example.com:22/',
            { host: 'web.example.com', port: 22, username: 'deploy' },
        ],
        ['[2001:db8::1]:2222', { host: '2001:db8::1', port: 2222 }],
        ['root@2001:db8::1', { host: '2001:db8::1', username: 'root' }],
        ['  web.example.com ', { host: 'web.example.com' }],
        ['ssh root@1.2.3.4', { host: '1.2.3.4', username: 'root' }],
        [
            'ssh -i ~/.ssh/id -p 2222 root@1.2.3.4',
            { host: '1.2.3.4', port: 2222, username: 'root' },
        ],
        ['ssh web -p2222 -l deploy', { host: 'web', port: 2222, username: 'deploy' }],
        ['ssh -A web uptime -p 9', { host: 'web' }],
    ])('splits %s', (input, expected) => {
        expect(parseTarget(input)).toEqual(expected);
    });

    it.each(['1.2.3.4', 'web.example.com', '2001:db8::1', '', 'web:99999', 'two words'])(
        'leaves %j alone',
        (input) => expect(parseTarget(input)).toBeNull(),
    );
});
