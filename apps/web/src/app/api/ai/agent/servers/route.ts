/** GET /api/ai/agent/servers — the user's servers the agent could work on. */

import { getCurrentUser } from '@/lib/auth';
import { successResponse, unauthorizedResponse } from '@/lib/api';
import { listAgentServers } from '@/lib/services/ai-agent.service';

export async function GET() {
    const user = await getCurrentUser();
    if (!user) return unauthorizedResponse();
    return successResponse({ servers: await listAgentServers(user.id) });
}
