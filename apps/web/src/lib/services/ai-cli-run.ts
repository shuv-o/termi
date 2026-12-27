/** A session's longest life; its access to servers ends with it. */
export const MAX_CLI_SESSION_MS = 24 * 60 * 60_000;

/** The Claude Code and Codex sessions that may still go on. */
export const liveCliRun = (now = new Date()) => ({
    tool: { not: null },
    status: 'running',
    createdAt: { gt: new Date(now.getTime() - MAX_CLI_SESSION_MS) },
});
