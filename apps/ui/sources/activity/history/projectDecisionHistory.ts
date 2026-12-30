import { buildAgentRequestSemanticSummary, describeAgentRequestSubject, isStructuredAgentQuestion, resolveAgentRequestKind } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { StoredSessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { SessionPermissionDecisionActorV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';
import { pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';
import type { AgentState } from '@happier-dev/session-core/state';
import { describeRecordedAnswers, isRecord, normalizeAskUserQuestionInput, readAskUserQuestionResult } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionPresentationCompletedRequests } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { hasSessionAgentInputAccess, isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { indexDeliveredQuestionCorrections, readLatestDeliveredQuestionCorrection } from '@/sync/ops/questionCorrection/questionCorrection';
import { readSessionDisplayTitleField } from '@/sync/state/selectors';
import type { DecisionHistoryRow, DecisionHistorySession, DecisionHistoryWorkflowReview, WorkflowDecisionHistoryRow } from './decisionHistoryTypes';

type Completion = NonNullable<AgentState['completedRequests']>[string];

/** What was answered to a completed question, in the choices' own words; nothing that was typed as a secret. */
export function readCompletedQuestionAnswer(completion: Completion, isQuestion = true) {
    const legacyResult = readAskUserQuestionResult(completion.result);
    const questionInput = isQuestion ? normalizeAskUserQuestionInput(completion.arguments) : null;
    const secretKeys = new Set(questionInput?.questions.filter(question => question.isSecret).map(question => question.answerKey));
    // Older records can still hold what was typed as a secret; it goes no further than here.
    const withoutSecrets = <T,>(record: T): T => (secretKeys.size === 0 || !isRecord(record) ? record
        : Object.fromEntries(Object.entries(record).filter(([key]) => !secretKeys.has(key))) as T);
    const values = withoutSecrets(readAskUserQuestionResult(completion.structuredAnswersV1 ?? completion.answers ?? legacyResult?.answers));
    const details = withoutSecrets(completion.answerDetails ?? legacyResult?.answerDetails);
    const recordedQuestions = questionInput?.questions.filter(question =>
        (values && Object.hasOwn(values, question.answerKey)) || (isRecord(details) && Object.hasOwn(details, question.answerKey)));
    const described = recordedQuestions?.length ? describeRecordedAnswers(recordedQuestions, { answers: values ?? {}, answerDetails: details }) : null;
    return { questionInput, values, details, described };
}

function projectWorkflowReview(work: DecisionHistoryWorkflowReview): WorkflowDecisionHistoryRow {
    const { review, lifetime, workflowName, projectId, projectName } = work;
    const { scope } = lifetime;
    const occurrence: PendingRequestOccurrence = { ...scope, runId: review.runId, requestId: review.invocationId };
    const options = (review.choices ?? []).map(choice => ({
        answerValue: choice.id, label: choice.label, description: choice.description ?? '',
        ...(choice.picture ? { picture: choice.picture } : {}),
    }));
    const answerKey = review.invocationId;
    const choice = options.find(option => option.answerValue === review.answer);
    const answerText = choice?.label ?? (typeof review.answer === 'string' ? review.answer : JSON.stringify(review.answer));
    return {
        key: pendingRequestOccurrenceKey(occurrence), occurrence, kind: 'question', status: 'approved',
        source: { scope }, workflowReview: work, tool: 'wait', askingSession: {},
        completedAt: Date.parse(review.completedAt), sessionTitle: workflowName, projectId, projectName,
        questions: [{
            canonical: true, answerKey, question: review.question, options, multiSelect: false,
            required: true, selection: options.length > 0 ? 'single' : 'text',
        }],
        answer: { values: { [answerKey]: review.answer }, described: { [answerKey]: answerText } },
        memorySeed: { kind: 'absent', reason: 'transcript_required' },
    };
}

export function projectDecisionHistory(
    sessions: readonly DecisionHistorySession[],
    workflowReviews: readonly DecisionHistoryWorkflowReview[] = [],
): readonly DecisionHistoryRow[] {
    const rows: DecisionHistoryRow[] = workflowReviews.map(projectWorkflowReview);
    for (const { scope, sessionId, session, projectId, projectName, corrections } of sessions) {
        const completions = readSessionPresentationCompletedRequests(session);
        if (!completions) continue;
        const correctionsByOccurrence = indexDeliveredQuestionCorrections(corrections);
        const owner = isSessionAccessOwner(session.access, session.accessLevel);
        const metadata = owner ? readSessionOwnerMetadataView(session) : null;
        const machineId = resolveSessionMachineId(metadata);
        const stopped = readSessionExplicitStopV1FromMetadata(metadata);
        const shared = owner ? undefined : StoredSessionSharedMetadataV1Schema.safeParse(session.metadata).data;
        const sessionTitle = readSessionDisplayTitleField(owner ? session : { ...session, metadata: shared }).value ?? metadata?.name;
        const agentId = readSessionPresentationAgentId(session);
        const askingSession = {
            ...(session.archivedAt != null ? { archivedAt: session.archivedAt } : {}),
            ...(session.lifecycleStateReason || (stopped && 'requestedAtMs' in stopped) ? { workEnded: true } : {}),
            ...(session.access || session.historicalContentReadOnly ? { canWrite: hasSessionAgentInputAccess(session) } : {}),
            ...(machineId ? { machineId } : {}),
        };
        for (const [requestId, value] of Object.entries(completions)) {
            if (!isRecord(value) || typeof value.tool !== 'string'
                || (value.status !== 'approved' && value.status !== 'denied' && value.status !== 'canceled')) continue;
            const completion = value as Completion;
            const identity = { toolName: completion.tool, requestKind: completion.kind, questionV1: completion.questionV1 };
            const kind = resolveAgentRequestKind(identity);
            if (kind === 'user_action' && !isStructuredAgentQuestion(identity)) continue;
            const isQuestion = kind === 'user_action';
            const { questionInput, values, details, described } = readCompletedQuestionAnswer(completion, isQuestion);
            if (completion.status === 'canceled' && !completion.answeredBy && !values && details == null) continue;
            const actor = completion.answeredBy?.kind === 'automation'
                ? SessionPermissionDecisionActorV1Schema.safeParse(completion.permissionDecisionActorV1).data : undefined;
            const run = readRunScopedExecutionPermissionRequestIdentity(requestId);
            const occurrence: PendingRequestOccurrence = { ...scope, ...(run ? { runId: run.runId } : { sessionId }), requestId,
                ...pendingRequestOccurrenceFacts(completion) };
            const currentCorrection = questionInput && !questionInput.questions.some(question => question.isSecret)
                ? readLatestDeliveredQuestionCorrection(occurrence, correctionsByOccurrence) : undefined;
            const approvalSubject = !isQuestion
                ? describeAgentRequestSubject(buildAgentRequestSemanticSummary({ kind, toolName: completion.tool, toolInput: completion.arguments }))
                : null;
            const approvalChanges = !isQuestion ? {
                ...(completion.updatedPermissions != null ? { updatedPermissions: completion.updatedPermissions } : {}),
                ...(completion.allowedTools != null ? { allowedTools: completion.allowedTools } : {}),
                ...(completion.allowTools != null ? { allowTools: completion.allowTools } : {}),
                ...(completion.mode != null ? { mode: completion.mode } : {}),
            } : {};
            const recordedChange = Object.keys(approvalChanges).length > 0;
            rows.push({
                key: pendingRequestOccurrenceKey(occurrence), occurrence, kind: isQuestion ? 'question' : 'approval',
                source: { scope, sessionId }, tool: completion.tool, status: completion.status, askingSession,
                memorySeed: { kind: 'absent', reason: 'transcript_required' },
                ...(completion.source ? { requestSource: completion.source } : {}),
                ...(completion.arguments != null ? { prompt: completion.arguments } : {}),
                ...(isQuestion && completion.questionV1 != null ? { questionV1: completion.questionV1 } : {}),
                ...(isQuestion && completion.questionKind != null ? { questionKind: completion.questionKind } : {}),
                ...(questionInput ? { questions: questionInput.questions } : {}),
                ...(isQuestion && (values || details != null) ? { answer: { ...(values ? { values } : {}),
                    ...(details != null ? { details } : {}), ...(described ? { described } : {}) } } : {}),
                ...(currentCorrection ? { currentCorrection } : {}),
                ...(typeof completion.completedAt === 'number' ? { completedAt: completion.completedAt } : {}),
                ...(completion.answeredBy ? { answeredBy: completion.answeredBy } : {}),
                ...(actor?.kind === 'automation' && actor.triggerId ? { answeredThrough: { triggerId: actor.triggerId,
                    ...(actor.workflowDefinitionId ? { workflowDefinitionId: actor.workflowDefinitionId } : {}) } } : {}),
                ...(completion.currentHandler ? { currentHandler: completion.currentHandler } : {}),
                ...(completion.answeringClientCategory ? { answeringClientCategory: completion.answeringClientCategory } : {}),
                ...(completion.reason != null ? { reason: completion.reason } : {}),
                ...(sessionTitle ? { sessionTitle } : {}),
                ...(projectId ? { projectId } : {}),
                ...(projectName ? { projectName } : {}),
                ...(agentId ? { agentId } : {}),
                ...(approvalSubject ? { approvalSubject } : {}),
                ...(!isQuestion ? { approvalChange: recordedChange ? 'recorded' : 'unrecorded' } : {}),
                ...(recordedChange ? { approvalChanges } : {}),
                ...(!isQuestion && completion.decision != null ? { approvalDecision: completion.decision } : {}),
            });
        }
    }
    return rows.sort((a, b) => (b.completedAt ?? -Infinity) - (a.completedAt ?? -Infinity) || a.key.localeCompare(b.key));
}
