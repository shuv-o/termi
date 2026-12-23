export interface Target {
    host: string;
    port?: number;
    username?: string;
}

/** ssh/sftp flags followed by a value, so it isn't mistaken for the host. */
const SSH_VALUE_FLAGS = 'bBcDEeFIiJLlmOopPQRSWw';

const toPort = (s: string | undefined) => {
    const n = s && /^\d{1,5}$/.test(s) ? Number(s) : NaN;
    return n >= 1 && n <= 65535 ? n : undefined;
};

/** `user@host:port`, `ssh://user@host:port`, `[v6]:port`; a bare IPv6 address is left alone. */
function parseAddress(text: string): Target | null {
    const address = text.replace(/^(ssh|sftp|rdp|vnc|telnet):\/\//i, '').replace(/\/$/, '');
    const at = address.lastIndexOf('@');
    const username = at > 0 ? address.slice(0, at) : undefined;
    const rest = address.slice(at + 1);
    // One colon is a port; more are an IPv6 address, which needs brackets for one.
    const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(rest) ?? /^([^:]+):(\d+)$/.exec(rest);
    const host = m ? m[1] : rest;
    const port = toPort(m?.[2]);
    if (!host || /[\s/]/.test(host) || (m?.[2] && !port)) return null;
    return { host, port, username };
}

/**
 * What someone typed or pasted into the host field, split into its parts: an
 * address as above, or a whole `ssh -p 2222 user@host` command. Null when
 * there is nothing to split, so the field is left as it is.
 */
export function parseTarget(input: string): Target | null {
    const text = input.trim();
    let target: Target | null;
    if (/^(ssh|sftp)\s/i.test(text)) {
        const words = text.split(/\s+/).slice(1);
        let port: number | undefined;
        let username: string | undefined;
        let address = '';
        // ssh takes options on either side of the host; after both, a command.
        for (let i = 0; i < words.length; i++) {
            const flag = /^-([A-Za-z0-9])(.*)$/.exec(words[i]);
            if (!flag) {
                if (address) break;
                address = words[i];
                continue;
            }
            const [, name, attached] = flag;
            if (!SSH_VALUE_FLAGS.includes(name)) continue;
            const value = attached || words[++i];
            if (name === 'l') username = value;
            if (name === 'p' || name === 'P') port = toPort(value);
        }
        const parsed = parseAddress(address);
        target = parsed && {
            host: parsed.host,
            port: parsed.port ?? port,
            username: parsed.username ?? username,
        };
    } else {
        target = parseAddress(text);
    }
    return target && target.host !== input ? target : null;
}
