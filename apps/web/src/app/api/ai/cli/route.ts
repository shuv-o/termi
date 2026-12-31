/**
 * POST /api/ai/cli — the desktop app is about to start Claude Code or Codex on
 * the user's own computer. Returns the session and the token the program
 * proves it with at /api/mcp. On the Termi server: /api/connection/token.
 */

import { z } from 'zod';
import { getCurrentSessionId, getCurrentUser } from '@/lib/auth';
import { errorResponse, successResponse, unauthorizedResponse, validateBody } from '@/lib/api';
import { CLI_TOOL_IDS } from '@/lib/ai/cli-tools';
import { connectionTokenRateLimit } from '@/lib/security/rate-limit';
import { openLocalCliSession } from '@/lib/services/ai-cli.service';

const schema = z.object({
    tool: z.enum(CLI_TOOL_IDS),
    /** The server that is open beside it. */
    serverId: z.string().max(200).optional(),
});

export async function POST(request: Request) {
    const user = await getCurrentUser();
    const sid = await getCurrentSessionId();
    if (!user || !sid) return unauthorizedResponse();
    if (!(await connectionTokenRateLimit(user.id)).allowed)
        return errorResponse('Too many connection requests. Please wait before trying again.', 429);
    const validation = await validateBody(request, schema);
    if ('error' in validation) return validation.error;
    return successResponse(await openLocalCliSession(user.id, sid, validation.data));
}
