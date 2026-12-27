/** POST /api/ai/agent/steps/[id] — answer a step the agent is waiting on. */

import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth';
import { errorResponse, successResponse, unauthorizedResponse, validateBody } from '@/lib/api';
import { answerStep } from '@/lib/services/ai-agent.service';

const schema = z.object({
    answer: z.enum(['allow', 'allow-all', 'deny']),
    note: z.string().trim().max(1000).optional(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
    const user = await getCurrentUser();
    if (!user) return unauthorizedResponse();
    const validation = await validateBody(request, schema);
    if ('error' in validation) return validation.error;
    const { answer, note } = validation.data;
    switch (await answerStep(user.id, (await params).id, answer, note)) {
        case 'ok':
            return successResponse({ answer });
        case 'refused':
            return errorResponse('This step has to be allowed on its own.', 400);
        case 'gone':
            return errorResponse('This step is no longer waiting for an answer.', 409);
    }
}
