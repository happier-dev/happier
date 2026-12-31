import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';

import type { SessionTranscriptActions } from '@/components/sessions/transcript/source/types';
import {
    describeAnswerAwaitingApproval,
    markPermissionAnswerUnconfirmed,
    permissionAnswerRequestKey,
    readPermissionActionDisposition,
} from '@/components/tools/shell/permissions/permissionActionFailure';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveQuestionAnswerFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { buildQuestionFormAnswers } from './questionAnswers';
import type { GroupedQuestionResult } from './QuestionSendGroup';
import type { QuestionFormRequest } from './useQuestionForm';
import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';

function readQuestionResponseFailure(error: unknown) {
    return readPermissionActionDisposition(error) === 'awaitingApproval'
        ? { failure: describeAnswerAwaitingApproval() }
        : resolveQuestionAnswerFailure(error, t('errors.failedToSendMessage'));
}

export function describeQuestionResponseFailure(error: unknown): string {
    return readQuestionResponseFailure(error).failure;
}

export function readQuestionSendFailure(
    error: unknown,
    requestKey: string,
    reportFailure?: (error: unknown) => void,
): GroupedQuestionResult {
    if (readPermissionActionDisposition(error) === 'outcomeUnknown') {
        markPermissionAnswerUnconfirmed(requestKey, error);
        return 'unconfirmed';
    }
    reportFailure?.(error);
    if (readActionErrorCodeV1(error) === 'permission_request_not_found') return 'replaced';
    return readQuestionResponseFailure(error);
}

export function sessionQuestionAnswerKey(address: SessionAddress, accountId: string, request: QuestionFormRequest): string {
    const occurrence = pendingRequestOccurrenceFacts(request);
    return permissionAnswerRequestKey({
        originId: `session:${address.sessionId}`,
        serverId: address.serverId,
        accountId,
        permissionId: request.id,
        turnId: request.turnId,
        requestCreatedAt: occurrence.requestCreatedAt,
    });
}

export function questionHandoverClaim(request: QuestionFormRequest): Readonly<{ handoverLocalId?: string }> {
    return request.handoverLocalId ? { handoverLocalId: request.handoverLocalId } : {};
}

export async function sendQuestionAnswer(input: Readonly<{
    answer: SessionTranscriptActions['answerUserAction'];
    request: QuestionFormRequest;
    payload: ReturnType<typeof buildQuestionFormAnswers>;
    requestKey: string;
    liveQuestionAnswer?: true;
    onAccepted: () => void;
    /** One explicit retention intent. Settlement is independent of the admitted answer. */
    remember?: Readonly<{
        save: () => Promise<ActionExecuteResult>;
        onSettled: (result: ActionExecuteResult) => void;
    }>;
    reportFailure?: (error: unknown) => void;
}>): Promise<GroupedQuestionResult> {
    const { request, payload } = input;
    const occurrence = pendingRequestOccurrenceFacts(request);
    let outcome: Awaited<ReturnType<SessionTranscriptActions['answerUserAction']>>;
    try {
        outcome = await input.answer({
            id: request.id,
            answers: payload.answers,
            ...questionHandoverClaim(request),
            ...(input.liveQuestionAnswer ? { liveQuestionAnswer: true as const } : {}),
            ...(request.turnId ? { turnId: request.turnId } : {}),
            ...(occurrence.requestCreatedAt === undefined ? {} : { requestCreatedAt: occurrence.requestCreatedAt }),
            ...(Object.keys(payload.answerDetails).length > 0 ? { answerDetails: payload.answerDetails } : {}),
        });
    } catch (error) {
        return readQuestionSendFailure(error, input.requestKey, input.reportFailure);
    }
    input.onAccepted();
    // Secret questions only go through the live answer transport.
    if (input.remember && !input.liveQuestionAnswer) {
        let result: ActionExecuteResult;
        try {
            result = await input.remember.save();
        } catch (error) {
            result = { ok: false, ...normalizeActionExecutorThrownError(error) };
        }
        try {
            input.remember.onSettled(result);
        } catch {
            // A presentation error cannot turn an already accepted answer into a failed send.
        }
    }
    return outcome === 'waiting' ? 'waiting' : 'sent';
}
