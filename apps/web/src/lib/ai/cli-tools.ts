/**
 * Claude Code and Codex: run by the user on their own server, signed in with
 * their own account inside the program itself.
 *
 * Keep it that way. Anthropic doesn't allow other products to offer Claude
 * login, handle its tokens or send requests through a subscription; OpenAI
 * wants plan tokens kept only where the user alone controls them. So Termi
 * opens a terminal, starts the unmodified program, and never reads, stores or
 * drives its sign-in. Names in plain text only, no logos.
 * https://code.claude.com/docs/en/legal-and-compliance
 * https://openai.com/policies/sign-in-with-chatgpt-terms/
 */

export type CliToolId = 'claude' | 'codex';

export const CLI_TOOLS: Record<
    CliToolId,
    { name: string; account: string; install: string; docs: string; signIn: string }
> = {
    claude: {
        name: 'Claude Code',
        account: 'your Claude subscription or Anthropic Console account',
        install: 'curl -fsSL https://claude.ai/install.sh | bash',
        docs: 'https://code.claude.com/docs/en/setup',
        signIn: 'The first time, it shows a link: open it, sign in, and paste the code it gives you.',
    },
    codex: {
        name: 'Codex',
        account: 'your ChatGPT plan or OpenAI API key',
        install: 'npm install -g @openai/codex',
        docs: 'https://learn.chatgpt.com/docs/auth',
        signIn: 'The first time, choose “Sign in with Device Code”: open the link and enter the code. Device code sign-in has to be on in your ChatGPT security settings.',
    },
};

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Many Termi users can reach one server through the same Linux login, where
 * `~/.claude` and `~/.codex` would be shared: the second person would use the
 * first one's subscription. So each Termi user gets their own folder there,
 * through each program's own setting for that. A key exported in the shared
 * shell profile would win over the person's sign-in, so it is left out.
 */
const SEPARATE: Record<CliToolId, { dirs: string[]; unset: string[] }> = {
    claude: {
        // The second holds Console sign-ins, which Claude Code keeps elsewhere.
        dirs: ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_CONFIG_DIR'],
        unset: [
            'ANTHROPIC_API_KEY',
            'ANTHROPIC_AUTH_TOKEN',
            'ANTHROPIC_PROFILE',
            'CLAUDE_CODE_OAUTH_TOKEN',
        ],
    },
    codex: { dirs: ['CODEX_HOME'], unset: ['OPENAI_API_KEY', 'CODEX_API_KEY'] },
};

/**
 * The line that starts a tool in a folder with this Termi user's own sign-in,
 * or null if the folder isn't one line.
 */
export function startCommand(tool: CliToolId, folder: string, userId: string): string | null {
    const dir = folder.trim();

    if (/[\u0000-\u001f\u007f]/.test(dir) || !/^[\w-]+$/.test(userId)) return null;

    const { dirs, unset } = SEPARATE[tool];
    const own = (name: string) => `.termi/${userId}/${name.toLowerCase()}`;
    // Each level is named, so each one is made private (-m skips parents).
    const make = ['.termi', `.termi/${userId}`, ...dirs.map(own)].map((d) => `~/${d}`).join(' ');
    const run = [
        'env',
        ...unset.map((v) => `-u ${v}`),
        ...dirs.map((v) => `${v}="$HOME/${own(v)}"`),
        // Its installer uses ~/.local/bin, which many servers don't have on PATH.
        'PATH="$HOME/.local/bin:$PATH"',
        tool,
    ].join(' ');
    const start = `mkdir -p -m 700 ${make} && ${run}`;
    if (!dir || dir === '~') return start;
    const target = dir.startsWith('~/') ? `~/${quote(dir.slice(2))}` : quote(dir);
    return `cd -- ${target} && ${start}`;
}
