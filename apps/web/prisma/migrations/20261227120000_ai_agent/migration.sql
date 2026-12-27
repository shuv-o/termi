-- The AI agent: opt-in per server, its tasks and every step it proposed.
ALTER TYPE "AuditAction" ADD VALUE 'AI_AGENT_ACCESS_CHANGED';
ALTER TYPE "AuditAction" ADD VALUE 'AI_AGENT_COMMAND_RUN';

ALTER TABLE "Server" ADD COLUMN "aiAgent" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "AiAgentRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "allowChanges" BOOLEAN NOT NULL DEFAULT false,
    "heartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    CONSTRAINT "AiAgentRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AiAgentRun_userId_status_idx" ON "AiAgentRun"("userId", "status");
CREATE INDEX "AiAgentRun_serverId_status_idx" ON "AiAgentRun"("serverId", "status");
CREATE INDEX "AiAgentRun_conversationId_idx" ON "AiAgentRun"("conversationId");
ALTER TABLE "AiAgentRun" ADD CONSTRAINT "AiAgentRun_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiAgentRun" ADD CONSTRAINT "AiAgentRun_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AiConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "AiAgentStep" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "output" TEXT,
    "note" TEXT,
    "exitCode" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "AiAgentStep_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AiAgentStep_runId_createdAt_idx" ON "AiAgentStep"("runId", "createdAt");
ALTER TABLE "AiAgentStep" ADD CONSTRAINT "AiAgentStep_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AiAgentRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
