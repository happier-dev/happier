import type { Message } from '@happier-dev/session-core/messages';
import type { SessionPendingRequest, SessionPendingRequestLists } from '@happier-dev/session-core/pending';
import { isAskUserQuestionToolName, isStructuredAgentQuestion } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';

import { isComposerTrayQuestion } from '@/components/tools/renderers/workflow/askUserQuestionCardState';
import { shouldShowSessionRuntimeQuestion, type TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';

export type RunPendingPromptProjection = Readonly<{
    permissions: readonly SessionPendingRequest[];
    userActions: readonly SessionPendingRequest[];
    composerQuestions: readonly SessionPendingRequest[];
    /** Native tool calls already represented by scoped questions on the respective surfaces. */
    composerQuestionCallIds: ReadonlySet<string>;
    cardQuestionCallIds: ReadonlySet<string>;
}>;

export function resolveRunPendingPromptProjection(
    pending: SessionPendingRequestLists,
    runId: string,
    interaction: Pick<TranscriptInteraction, 'permissionDisabledReason' | 'processLost'>,
): RunPendingPromptProjection {
    const permissions = pending.permissionRequests.filter(request =>
        readRunScopedExecutionPermissionRequestIdentity(request.id)?.runId === runId);
    const userActions: SessionPendingRequest[] = [];
    const composerQuestions: SessionPendingRequest[] = [];
    const composerQuestionCallIds = new Set<string>();
    const cardQuestionCallIds = new Set<string>();
    for (const request of pending.userActionRequests) {
        const identity = readRunScopedExecutionPermissionRequestIdentity(request.id);
        if (identity?.runId !== runId) continue;
        userActions.push(request);
        const inComposer = isComposerTrayQuestion(request) && shouldShowSessionRuntimeQuestion(interaction, request);
        if (inComposer) composerQuestions.push(request);
        // The native question presenter uses the call id as its provider request id when one was supplied.
        if (!request.inSidechain) continue;
        if (inComposer) composerQuestionCallIds.add(identity.providerRequestId);
        if (inComposer || isStructuredAgentQuestion({
            toolName: request.tool, requestKind: request.kind, questionV1: request.questionV1,
        })) {
            cardQuestionCallIds.add(identity.providerRequestId);
        }
    }
    return { permissions, userActions, composerQuestions, composerQuestionCallIds, cardQuestionCallIds };
}

export function withoutPresentedRunQuestionCalls(
    messages: Message[],
    presentedCallIds: ReadonlySet<string> | undefined,
): Message[] {
    if (!presentedCallIds?.size) return messages;
    return messages.filter(message => message.kind !== 'tool-call' || !message.tool.id
        || !presentedCallIds.has(message.tool.id) || !isAskUserQuestionToolName(message.tool.name));
}
