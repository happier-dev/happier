import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { useLeadAnswers } from './useLeadAnswers';

export type WaitingLeadQuestion = Readonly<{
    request: Pick<SessionPendingRequest, 'createdAt' | 'kind' | 'questionKind' | 'questionV1' | 'tool' | 'arguments'>;
    projectId?: string;
}>;

export type WaitingLeadAnswer = Readonly<{ because: 'money' | 'customer_message'; name: string | null }>;

function isRelevantReason(value: string | undefined): value is WaitingLeadAnswer['because'] {
    return value === 'money' || value === 'customer_message';
}

/** Mount once for a Home's waiting questions. Results follow the input order. */
export function useWaitingLeadAnswers(scope: ServerAccountScope | null, questions: readonly WaitingLeadQuestion[]):
    readonly (WaitingLeadAnswer | null)[] {
    // Recorded kinds limit read demand. The saved policy below decides each reason.
    const { activePreview, handler } = useLeadAnswers(questions.some(({ request }) => isRelevantReason(request.questionKind))
        ? scope : null);
    return questions.map(({ request, projectId }) => {
        if (!activePreview || !isRelevantReason(request.questionKind) || request.createdAt === null
            || request.createdAt < activePreview.since) return null;
        const { questions } = buildAgentRequestSemanticSummary({
            kind: request.kind, toolName: request.tool, toolInput: request.arguments, questionV1: request.questionV1,
        });
        const decision = activePreview.decide({
            kind: request.kind === 'permission' ? 'approval' : 'question',
            questionKind: request.questionKind, questionV1: request.questionV1, projectId, questions,
        });
        return decision.goesTo === 'person' && isRelevantReason(decision.because)
            ? { because: decision.because, name: handler?.name ?? null }
            : null;
    });
}
