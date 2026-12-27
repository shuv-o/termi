/** PUT /api/ai/agent/servers/[id] — let the agent work on a server, or stop letting it. */

import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth';
import { notFoundResponse, successResponse, unauthorizedResponse, validateBody } from '@/lib/api';
import { setAgentAccess } from '@/lib/services/ai-agent.service';

const schema = z.object({ enabled: z.boolean() });

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
    const user = await getCurrentUser();
    if (!user) return unauthorizedResponse();
    const validation = await validateBody(request, schema);
    if ('error' in validation) return validation.error;
    const { enabled } = validation.data;
    return (await setAgentAccess(user.id, (await params).id, enabled))
        ? successResponse({ enabled })
        : notFoundResponse('Server not found');
}
