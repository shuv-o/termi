/**
 * What people's programs may reach: the public web, and Termi through the
 * relay. Nothing private: not the gateway, not the database, not the host's
 * network, not a cloud provider's metadata service. Without these rules a
 * shell in here would be a way into the network Termi runs in.
 */

import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { isIPv4, isIPv6 } from 'net';
import { FIRST_UID, LAST_UID } from './accounts.js';

const PRIVATE_V4 = [
    '0.0.0.0/8',
    '10.0.0.0/8',
    '100.64.0.0/10',
    '127.0.0.0/8',
    '168.63.129.16/32', // Azure metadata
    '169.254.0.0/16',
    '172.16.0.0/12',
    '192.0.0.0/24',
    '192.168.0.0/16',
    '198.18.0.0/15',
    '224.0.0.0/3',
];
/** Local ranges, and the ones that wrap an IPv4 address. */
const PRIVATE_V6 = [
    '::/96',
    '::ffff:0:0/96',
    '64:ff9b::/96',
    '64:ff9b:1::/48',
    '2002::/16',
    'fc00::/7',
    'fe80::/10',
    'ff00::/8',
];

export function nameservers(resolvConf: string): string[] {
    return [...resolvConf.matchAll(/^\s*nameserver\s+(\S+)/gm)].map((m) => m[1]);
}

export function rules(relayPort: number, dns: string[]): string {
    const v4 = dns.filter(isIPv4);
    const v6 = dns.filter(isIPv6);
    const allowDns = [
        ...(v4.length
            ? [`ip daddr { ${v4.join(', ')} } meta l4proto { tcp, udp } th dport 53 accept`]
            : []),
        ...(v6.length
            ? [`ip6 daddr { ${v6.join(', ')} } meta l4proto { tcp, udp } th dport 53 accept`]
            : []),
        // Docker's own resolver: by now its port has been rewritten.
        ...(v4.includes('127.0.0.11') ? ['ip daddr 127.0.0.11 accept'] : []),
    ];
    return `table inet termi_runner
delete table inet termi_runner
table inet termi_runner {
    chain people {
        ip daddr 127.0.0.1 tcp dport ${relayPort} accept
        ${allowDns.join('\n        ')}
        ip daddr { ${PRIVATE_V4.join(', ')} } reject
        ip6 daddr { ${PRIVATE_V6.join(', ')} } reject
        tcp dport { 80, 443 } accept
        reject
    }
    chain output {
        type filter hook output priority 0; policy accept;
        meta skuid ${FIRST_UID}-${LAST_UID} jump people
    }
}
`;
}

/** Throws when the rules can't be set: the service must not start open. */
export function closeNetwork(relayPort: number): void {
    const text = rules(relayPort, nameservers(readFileSync('/etc/resolv.conf', 'utf8')));
    const r = spawnSync('nft', ['-f', '-'], { input: text, encoding: 'utf8' });
    if (r.status !== 0)
        throw new Error(
            `Could not set the network rules (the container needs the NET_ADMIN capability): ${
                r.error?.message ?? r.stderr.trim()
            }`,
        );
}
