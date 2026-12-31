/**
 * Claude Code and Codex: installed once on the Termi server (apps/runner), or
 * by the user on their own computer (the desktop app, apps/electron/cli-agent.js),
 * working on the user's servers through Termi's own tools (/api/mcp).
 *
 * The rules this follows:
 * - Anthropic allows hosting Claude Code when it is unmodified, no sign-in
 *   method is taken away, and each user signs in and pays for themselves.
 *   https://code.claude.com/docs/en/legal-and-compliance
 * - OpenAI wants ChatGPT plan tokens kept only where the user alone controls
 *   them, so Codex here takes an API key (apps/runner/etc/codex-requirements.toml).
 *   https://openai.com/policies/sign-in-with-chatgpt-terms/
 *   On the user's own computer either sign-in is between them and Codex.
 * Termi itself never asks for, reads or passes on a sign-in, and never drives
 * the programs. Names in plain text only, no logos.
 */

export const CLI_TOOL_IDS = ['claude', 'codex'] as const;
export type CliToolId = (typeof CLI_TOOL_IDS)[number];

export const CLI_TOOLS: Record<
    CliToolId,
    { name: string; signIn: string; localSignIn: string; install: string }
> = {
    claude: {
        name: 'Claude Code',
        signIn: 'The first time, it shows a link: open it, sign in with your own Claude subscription or Anthropic Console account, and paste the code it gives you.',
        localSignIn: 'If you already use it here, you are signed in.',
        install: 'https://code.claude.com/docs/en/setup',
    },
    codex: {
        name: 'Codex',
        signIn: 'The first time, paste your own OpenAI API key. A ChatGPT plan can’t be used here: OpenAI doesn’t want its sign-in kept on a shared server.',
        localSignIn:
            'The first time, sign in with your ChatGPT plan or an OpenAI API key. It keeps this sign-in and its settings apart from the Codex you use elsewhere.',
        install: 'https://developers.openai.com/codex/cli',
    },
};
