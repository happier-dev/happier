import { z } from 'zod/mini';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import type { SessionInputReturnedAnswerV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionQuestionContextV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';
import { WorkerDirectionOccurrenceV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { deriveQuestionReplyLocalId } from '@/session/services/questionReplyLocalId';

const QuestionReplyHeader = z.object({
        requestId: z.string(),
        context: z.optional(SessionQuestionContextV1Schema),
        reportsOccurrence: z.optional(WorkerDirectionOccurrenceV1Schema),
        turnId: z.optional(z.string()),
        requestCreatedAt: z.optional(z.number()),
        disposition: z.optional(z.literal('later')),
});

export function readWaitingTurnFromQuestionReply(input: Readonly<{
    sessionId: string;
    localId: string;
    text: string;
    returnedAnswer?: SessionInputReturnedAnswerV1;
    readOutstanding: (requestId: string) => Readonly<{ turnId?: string; createdAt?: number; questionV1?: { mode: string } }> | undefined;
}>): string | undefined {
    let payload: unknown;
    try {
        payload = JSON.parse(input.text);
    } catch {
        return undefined;
    }
    const header = QuestionReplyHeader.safeParse(payload);
    if (!header.success) return undefined;
    const { requestId, context, reportsOccurrence, turnId, requestCreatedAt, disposition } = header.data;
    const address = { requestSessionId: input.sessionId, requestLocalId: requestId, sessionId: input.sessionId };
    if (input.returnedAnswer) {
        const answer = input.returnedAnswer;
        if (answer.requestSessionId !== input.sessionId || answer.requestLocalId !== requestId
            || answer.outcome !== 'answer' || answer.delivery !== 'wake' || context?.mode !== 'wait'
            || reportsOccurrence?.kind !== 'question_answer' || reportsOccurrence.requestId !== requestId
            || !reportsOccurrence.turnId) return undefined;
        const questionOccurrenceKey = pendingRequestOccurrenceKey({
            sessionId: input.sessionId, requestId, turnId: reportsOccurrence.turnId, requestCreatedAt: reportsOccurrence.createdAt,
        });
        return input.localId === deriveQuestionReplyLocalId(address)
            || input.localId === deriveQuestionReplyLocalId({ ...address, questionOccurrenceKey })
            ? reportsOccurrence.turnId : undefined;
    }
    if (disposition !== 'later' || !turnId || requestCreatedAt === undefined) return undefined;
    const request = input.readOutstanding(requestId);
    if (request?.questionV1?.mode !== 'wait' || request.turnId !== turnId || request.createdAt !== requestCreatedAt) return undefined;
    const questionOccurrenceKey = pendingRequestOccurrenceKey({ sessionId: input.sessionId, requestId, turnId, requestCreatedAt });
    return input.localId === deriveQuestionReplyLocalId({ ...address, requestKind: 'question_deferred', questionOccurrenceKey })
        ? turnId : undefined;
}
