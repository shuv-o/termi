-- Claude Code and Codex on the Termi server: a session works on several servers.
ALTER TABLE "AiAgentRun"
    ALTER COLUMN "serverId" DROP NOT NULL,
    ALTER COLUMN "conversationId" DROP NOT NULL,
    ADD COLUMN "tool" TEXT,
    ADD COLUMN "tokenHash" TEXT,
    ADD COLUMN "allowedServerIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    DROP COLUMN "allowChanges";
CREATE UNIQUE INDEX "AiAgentRun_tokenHash_key" ON "AiAgentRun"("tokenHash");

ALTER TABLE "AiAgentStep"
    ADD COLUMN "serverId" TEXT,
    ADD COLUMN "original" TEXT;

-- Sessions have no conversation to go with, so they go with their user.
DELETE FROM "AiAgentRun" WHERE "userId" NOT IN (SELECT "id" FROM "User");
ALTER TABLE "AiAgentRun" ADD CONSTRAINT "AiAgentRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
