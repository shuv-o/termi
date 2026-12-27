/** POST /api/ai/agent/runs/[id]/stop — end a task and the command it is running. */

import { getCurrentUser } from '@/lib/auth';
import { errorResponse, successResponse, unauthorizedResponse } from '@/lib/api';
import { stopRun } from '@/lib/services/ai-agent.service';

export async function POST(_r: Request, { params }: { params: Promise<{ id: string }> }) {
    const user = await getCurrentUser();
    if (!user) return unauthorizedResponse();
    return (await stopRun(user.id, (await params).id))
        ? successResponse({ stopped: true })
        : errorResponse('This task has already ended.', 409);
}
