/**
 * POST /api/internal/cli-ended — gateway only. A Claude Code or Codex session
 * closed, so what it was given ends too.
 */

import { z } from 'zod';
import { verifyServiceToken } from '@/lib/auth';
import { errorResponse, successResponse, validateBody } from '@/lib/api';
import { endCliSession } from '@/lib/services/ai-cli.service';

const id = z.string().min(1).max(200);
const schema = z.object({ runId: id, userId: id });

export async function POST(request: Request) {
    const auth = request.headers.get('authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token || !(await verifyServiceToken(token, 'cli-ended')))
        return errorResponse('Unauthorized', 401);
    const validation = await validateBody(request, schema);
    if ('error' in validation) return validation.error;
    const { runId, userId } = validation.data;
    return successResponse({ ended: await endCliSession(userId, runId) });
}
