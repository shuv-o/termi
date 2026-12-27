/**
 * A Claude Code or Codex session of the user's own.
 * GET: the steps waiting for their answer (answered at /api/ai/agent/steps/[id]).
 * DELETE: end it.
 */

import { getCurrentUser } from '@/lib/auth';
import { errorResponse, successResponse, unauthorizedResponse } from '@/lib/api';
import { endCliSession, waitingSteps } from '@/lib/services/ai-cli.service';

type Params = { params: Promise<{ id: string }> };

export async function GET(_r: Request, { params }: Params) {
    const user = await getCurrentUser();
    if (!user) return unauthorizedResponse();
    const steps = await waitingSteps(user.id, (await params).id);
    return steps ? successResponse({ steps }) : errorResponse('This session has ended.', 404);
}

export async function DELETE(_r: Request, { params }: Params) {
    const user = await getCurrentUser();
    if (!user) return unauthorizedResponse();
    return (await endCliSession(user.id, (await params).id))
        ? successResponse({ ended: true })
        : errorResponse('This session has ended.', 404);
}
