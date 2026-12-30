/**
 * How Claude Code and Codex are started: as published, by their own names,
 * with their own options. Their tools for this machine are off; what they get
 * instead is Termi's (`termi` over MCP), which works on the user's servers and
 * asks the user first. The files in etc/ say the same where a user can't
 * change it.
 *
 * Signing in happens inside the program. Nothing here reads, stores or passes
 * on a login, and no sign-in method of Claude Code is taken away:
 * https://code.claude.com/docs/en/legal-and-compliance
 */

import type { Account } from './accounts.js';

export type Tool = 'claude' | 'codex';

export const isTool = (v: unknown): v is Tool => v === 'claude' || v === 'codex';

export function programArgs(tool: Tool, relayPort: number): string[] {
    const url = `http://127.0.0.1:${relayPort}/mcp`;
    if (tool === 'claude') {
        const mcp = {
            mcpServers: {
                // Claude Code fills the variable in itself, so the token isn't in `ps`.
                termi: {
                    type: 'http',
                    url,
                    headers: { Authorization: 'Bearer ${TERMI_MCP_TOKEN}' },
                },
            },
        };
        return [
            '--strict-mcp-config',
            '--mcp-config',
            JSON.stringify(mcp),
            '--tools',
            'WebSearch,WebFetch,AskUserQuestion',
        ];
    }
    return ['-c', `mcp_servers.termi.url="${url}"`];
}

/** Everything the program sees. Never process.env: that holds Termi's secret. */
export function programEnv(account: Account, mcpToken: string, path: string): NodeJS.ProcessEnv {
    const { home } = account;
    return {
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        LANG: 'C.UTF-8',
        PATH: path,
        HOME: home,
        USER: 'termi',
        SHELL: '/bin/sh',
        TMPDIR: `${home}/.tmp`,
        CLAUDE_CODE_TMPDIR: `${home}/.tmp`,
        TERMI_MCP_TOKEN: mcpToken,
        // The image decides the version.
        DISABLE_AUTOUPDATER: '1',
        // A step may wait a long time for the user's answer.
        CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: '3600000',
        CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0',
    };
}

/** If memory runs out all the same, the kernel ends these before the service. */
const START =
    'echo 500 2>/dev/null > /proc/self/oom_score_adj; umask 077; ulimit -c 0; ulimit -u 512 2>/dev/null; ulimit -f 1048576; ' +
    'mkdir -p "$HOME/.tmp" "$HOME/.codex" && exec nice -n 5 "$@"';

/** The command line that becomes `account` for good, then the program. */
export function commandLine(
    tool: Tool,
    account: Account,
    relayPort: number,
    isolate: boolean,
): string[] {
    const run = ['sh', '-c', START, 'sh', tool, ...programArgs(tool, relayPort)];
    if (!isolate) return ['env', ...run];
    return [
        'setpriv',
        `--reuid=${account.uid}`,
        `--regid=${account.uid}`,
        '--clear-groups',
        '--bounding-set=-all',
        '--inh-caps=-all',
        '--ambient-caps=-all',
        '--no-new-privs',
        // Only now may it enter the home: root has no right to.
        'env',
        '-C',
        account.home,
        ...run,
    ];
}
