-- Claude Code and Codex started by the desktop app, on the user's own computer.
ALTER TABLE "AiAgentRun" ADD COLUMN "local" BOOLEAN NOT NULL DEFAULT false;
