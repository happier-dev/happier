import { isSessionSidechainTranscriptRow, isWorkflowSessionTurnForInput } from '@happier-dev/session-core/transcript';
import { isTranscriptAssistantReply, projectTranscriptBodySemanticContent } from '@happier-dev/protocol/sessions/messages/transcriptBodySemanticProjection';
import { AppFeatureDiscoveryV1Schema, type AppFeatureDiscoveryV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { fetchEncryptedTranscriptMessagesPage, MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { openSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { readReviewTryItChosenFeaturesV1, ReviewTryItPlanV1Schema, type ReviewTryItAddedExpectationV1, type ReviewTryItReportV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { readRestrictedWorkflowReviewStartBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import type { ReviewCommentActionExecutor } from '@/agent/reviews/comments/executor';
import { ReviewStartTerminalValueV1Schema } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import type { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import { readWorkflowSessionReviewStep, type ReviewPreparedRoundV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { ScmComparisonCaptureOutputSchema, ScmDiffFileResponseSchema, type ScmComparisonCaptureActionInput, type ScmDiffFileActionRequest } from '@happier-dev/protocol/scm';
import { projectReviewQuestionSummaryV1 } from '@happier-dev/protocol/reviews/reviewPublicationEvidence';
import type { ReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { AGENT_TURN_OUTPUT_LIMIT_PREVIEW } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { ReviewCommentWorkspaceV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { createWorkflowActionRequestIdV1 } from '@happier-dev/protocol/workflows/workflowSessionScopeV1';
import { REVIEW_WORKFLOW_TRANSCRIPT_INPUT, type ReviewWorkflowDocumentV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { isWorkflowJsonObject } from './workflowValues';

import { createSessionReviewAnswerRunRef } from '@/agent/reviews/normalize/sessionReviewAnswer';
import { completeInterruptedReviewOutput, normalizeParsedReviewContent, readReviewOutputRecord } from '@/agent/reviews/normalize/normalizeStrictJsonReviewOutput';
import { parseTrailingJsonObject } from '@/agent/executionRuns/profiles/shared/parseTrailingJsonObject';
import { bindAdmittedReviewRunPorts, createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { projectRequesterReviewArtifactKey } from '@/api/artifacts/accountArtifactStore';
import type { StoredCredentials } from '@/persistence';
import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter';
import type { CliReviewServices } from '@/session/actions/createCliActionExecutor';
import type { WorkflowCoordinatorInvocation, WorkflowStepExecutionResult, WorkflowStepExecutor } from './coordinator';
import { resolveWorkflowAuthorizedSession, type WorkflowAuthorizedSession } from './authorizedSession';
import { readWorkflowSessionReplyFailureCode } from './stepExecution';
import { readAddedTryItExpectations } from './addedTryItExpectations';
import { collectReviewTryItViews, joinReviewTryItReport, type ReadReviewTryItViewFacts, type ReviewTryItViewFacts } from './reviewTryItReport';

import { WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1, WorkflowLocatorRepairStepV1Schema } from '@happier-dev/protocol/workflows/workflowLocatorRepairV1';
import { materializeWorkflowLocatorRepair } from '@/session/actions/workflowLocatorRepair';

type StepParams = Parameters<WorkflowStepExecutor>[0];
type ReviewStepInput = Pick<StepParams['input'], 'values'>;

/** Actual Session input correspondence supplied by the Session execution owner. */
export type WorkflowSessionReviewInput = Readonly<{
  params: StepParams;
  sessionId: string;
  localInputId: string;
  rawText: string;
  firstAssistantText?: string;
  interruption?: Pick<Extract<WorkflowStepExecutionResult, { kind: 'failed' }>, 'code' | 'runtimeIssueV1' | 'failureCause'>;
}>;

type RetainedWorkflowSessionReviewInput = Omit<WorkflowSessionReviewInput, 'params'> & Readonly<{
  params: Pick<StepParams, 'runId' | 'originSessionId' | 'invocation' | 'invocationRecordId' | 'workspace'> & Readonly<{
    step: Pick<StepParams['step'], 'id'>;
    input: ReviewStepInput;
  }>;
}>;

export { readWorkflowSessionReviewStep };

export function isSplitWorkflowSessionReviewStep(input: ReviewStepInput): boolean {
  const review = readWorkflowSessionReviewStep(input);
  return Boolean(review?.planTryIt || review?.targetId);
}

function materializeTryItPlan(input: RetainedWorkflowSessionReviewInput): WorkflowStepExecutionResult {
  const { rawText, interruption } = input;
  if (interruption) return projectWorkflowSessionReviewResult(input.params, { kind: 'failed', ...interruption });
  const plan = ReviewTryItPlanV1Schema.safeParse(redactTranscriptSecrets(parseTrailingJsonObject(rawText)));
  return plan.success
    ? { kind: 'completed', resultEncoding: 'typed', result: projectNativeJsonValueForTransport(plan.data) }
    : projectWorkflowSessionReviewResult(input.params, {
      kind: 'failed', code: readWorkflowSessionReplyFailureCode(rawText, 'invalid_output'),
    });
}

export function readWorkflowLocatorRepairSessionStep(stepId: string, input: ReviewStepInput) {
  if (stepId !== WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1) return null;
  const marker = input.values.map(value => WorkflowLocatorRepairStepV1Schema.safeParse(value)).find(value => value.success);
  return marker?.data ?? null;
}

export function needsWorkflowSessionResultMaterialization(stepId: string, input: ReviewStepInput): boolean {
  return Boolean(readWorkflowLocatorRepairSessionStep(stepId, input) || readWorkflowSessionReviewStep(input));
}

export function canRetainTextlessWorkflowReviewEvidence(input: ReviewStepInput): boolean {
  return readWorkflowSessionReviewStep(input)?.tryIt?.exploreApp === true;
}

/** The habit writes this as a standalone first answer, then includes it before the final report. */
function readChosenFeatures(step: NonNullable<ReturnType<typeof readWorkflowSessionReviewStep>>, rawText: string | undefined) {
  if (step.tryItRetry) return undefined;
  if (!step.chooseFeatures || !rawText) return step.tryIt?.chosenFeatures;
  return readReviewTryItChosenFeaturesV1(rawText);
}

/** A terminal reviewer outcome is a Review receipt so sibling reviewers can finish. */
export function projectWorkflowSessionReviewResult(
  params: Readonly<{ input: ReviewStepInput; signal?: AbortSignal }>,
  result: WorkflowStepExecutionResult,
  rawText?: string,
  retainedTryIt?: ReviewTryItReportV1,
): WorkflowStepExecutionResult {
  if (result.kind !== 'failed' && result.kind !== 'cancelled') return result;
  if (result.kind === 'cancelled' && params.signal?.aborted) return result;
  const step = readWorkflowSessionReviewStep(params.input);
  if (!step) return result;
  const chosenFeatures = readChosenFeatures(step, rawText);
  const tryIt = retainedTryIt ?? (step.tryIt && (step.targetId || step.tryItRetry || chosenFeatures?.length) && joinReviewTryItReport({
    round: step.prepared.reviewRound, reviewerId: step.reviewerId, tryIt: { ...step.tryIt, chosenFeatures },
    retry: step.tryItRetry, expectations: step.expectations, answer: null, views: new Map(),
  }).tryIt);
  return { kind: 'completed', resultEncoding: 'typed',
    ...(result.usage ? { usage: result.usage } : {}),
    ...(result.replyOutcome ? { replyOutcome: result.replyOutcome } : {}),
    result: projectNativeJsonValueForTransport({ reviewRound: step.prepared.reviewRound,
      reviewedFingerprint: null, commentIds: [], perEngineOutcome: [{ key: step.reviewerId,
        outcome: result.kind,
        ...(step.targetId ? { targetId: step.targetId } : {}),
        ...(tryIt ? { tryIt } : {}),
        ...(result.kind === 'failed' ? { errorCode: result.code } : {}),
        ...(result.kind === 'failed' && result.failureCause ? { failureCause: result.failureCause } : {}),
        ...(result.kind === 'failed' && result.runtimeIssueV1 ? { runtimeIssueV1: result.runtimeIssueV1 } : {}),
        finishedAt: Date.now() }],
    } satisfies z.infer<typeof ReviewStartTerminalValueV1Schema>),
  };
}

/** A failed reviewer still returns a receipt for round settlement. */
export function readWorkflowSessionReviewFailure(input: ReviewStepInput, result: unknown) {
  const reviewer = readWorkflowSessionReviewStep(input);
  if (!reviewer) return null;
  const receipt = ReviewStartTerminalValueV1Schema.safeParse(result);
  if (!receipt.success
    || receipt.data.reviewRound?.reviewId !== reviewer.prepared.reviewRound.reviewId
    || receipt.data.reviewRound.roundOrdinal !== reviewer.prepared.reviewRound.roundOrdinal) return null;
  const outcome = receipt.data.perEngineOutcome.find(item => item.key === reviewer.reviewerId && item.targetId === reviewer.targetId);
  if (outcome?.outcome !== 'failed' || !outcome.errorCode) return null;
  const message = outcome.runtimeIssueV1?.sanitizedPreview ?? outcome.error;
  return { kind: 'failed' as const, code: outcome.errorCode,
    ...(message !== undefined ? { message } : {}),
    ...(outcome.runtimeIssueV1 ? { runtimeIssueV1: outcome.runtimeIssueV1 } : {}),
    ...(outcome.failureCause ? { failureCause: outcome.failureCause } : {}),
  };
}

export function isRetainedWorkflowSessionReviewFailure(row: WorkflowCoordinatorInvocation): boolean {
  if (row.lifecycle !== 'failed' || !row.input || row.result === undefined) return false;
  const input = { values: row.input.input };
  if (row.execution?.kind !== 'session' && !isSplitWorkflowSessionReviewStep(input)) return false;
  const failure = readWorkflowSessionReviewFailure(input, row.result);
  return failure !== null && failure.code === row.reason;
}

function readTurnWindow(turn: SessionTurnV1) {
  const anchors = turn.transcriptAnchors;
  const start = anchors?.startSeqInclusive ?? anchors?.startUserMessageSeq;
  const end = anchors?.endSeqInclusive;
  return start !== undefined && end != null && end >= start ? { start, end } : null;
}

/** Read the main transcript inside the host-owned windows of this reviewer input. */
async function* readReviewTurnTranscript(input: Readonly<{
  token: string;
  session: WorkflowAuthorizedSession['target'];
  turns: readonly SessionTurnV1[];
  signal?: AbortSignal;
}>) {
  const { token, session, turns, signal } = input;
  const windows = turns.flatMap(turn => {
    const window = readTurnWindow(turn);
    return window ? [{ ...window, turnId: turn.turnId }] : [];
  }).sort((left, right) => left.start - right.start);
  for (const { start, end, turnId } of windows) {
    let afterSeq = Math.max(start - 1, 0);
    while (afterSeq < end) {
      const page = await fetchEncryptedTranscriptMessagesPage({ token, sessionId: session.sessionId,
        scope: 'main', roles: ['agent', 'event'], afterSeq, limit: MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE, signal });
      signal?.throwIfAborted();
      for (const row of page.messages) {
        if (row.seq < start || row.seq > end || isSessionSidechainTranscriptRow(null, row.sidechainId)) continue;
        const body = openSessionStoredContent({ ...session, content: row.content });
        if (isSessionSidechainTranscriptRow(body, row.sidechainId)) continue;
        const runtimeTurnId = readRecord(readRecord(body).meta).runtimeTurnId;
        if (typeof runtimeTurnId === 'string' && runtimeTurnId !== turnId) continue;
        yield { seq: row.seq, body };
      }
      const next = page.nextAfterSeq;
      if (!page.hasMore || next === null || next <= afterSeq) break;
      afterSeq = next;
    }
  }
}

async function readReviewInputTurns(input: Readonly<{
  token: string; sessionId: string; localInputId: string; signal?: AbortSignal;
}>): Promise<readonly SessionTurnV1[] | null> {
  const projection = await fetchSessionTurnsProjection({ token: input.token, sessionId: input.sessionId, signal: input.signal });
  return projection?.turns.filter(turn => isWorkflowSessionTurnForInput(turn, input.localInputId)
    && turn.status !== 'in_progress' && turn.status !== 'waiting') ?? null;
}

function readReviewTryItSourceTurn(
  turns: readonly SessionTurnV1[], sessionId: string, invocationRecordId: string,
): ReviewTryItReportV1['sourceTurn'] {
  const windows = turns.flatMap(turn => readTurnWindow(turn) ?? []);
  if (!windows.length) return undefined;
  return { sessionId, invocationRecordId, startSeqInclusive: Math.min(...windows.map(window => window.start)),
    endSeqInclusive: Math.max(...windows.map(window => window.end)) };
}

function retainPostedAppFeature(latest: Map<string, { seq: number; discovery: AppFeatureDiscoveryV1 }>, seq: number, body: unknown) {
  const row = readRecord(body);
  const event = readRecord(row.content);
  const data = readRecord(event.data);
  if (row.role !== 'agent' || event.type !== 'event' || data.type !== 'worker-report') return;
  const parsed = AppFeatureDiscoveryV1Schema.safeParse(data.appFeature);
  if (!parsed.success) return;
  const name = parsed.data.page.name;
  if ((latest.get(name)?.seq ?? -1) < seq) latest.set(name, { seq, discovery: parsed.data });
}

/** Join the posts already committed by a stopped explorer to that input's Browser evidence. */
export async function readStoppedWorkflowExplorationEvidence(input: Readonly<{
  step: NonNullable<ReturnType<typeof readWorkflowSessionReviewStep>>;
  credentials: StoredCredentials;
  invocationRecordId: string;
  sessionId: string;
  localInputId: string;
  machineId?: string;
  readTryItView?: ReadReviewTryItViewFacts;
  signal?: AbortSignal;
}>): Promise<ReviewTryItReportV1 | undefined> {
  const { step, credentials, invocationRecordId, sessionId, localInputId, machineId, signal } = input;
  if (!step.tryIt?.exploreApp) return;
  const owner = await resolveWorkflowAuthorizedSession({ credentials, sessionId, machineId, signal, exact: true });
  if (!owner) throw new Error('workflow_review_exploration_session_unavailable');
  const turns = await readReviewInputTurns({ token: credentials.token, sessionId, localInputId, signal });
  if (!turns) throw new Error('workflow_review_exploration_turns_unavailable');
  const sourceTurn = readReviewTryItSourceTurn(turns, sessionId, invocationRecordId);
  if (!sourceTurn) return;
  const latest = new Map<string, { seq: number; discovery: AppFeatureDiscoveryV1 }>();
  for await (const { seq, body } of readReviewTurnTranscript({ token: credentials.token, session: owner.target, turns, signal })) {
    retainPostedAppFeature(latest, seq, body);
  }
  if (!latest.size) return;
  const round = step.prepared.reviewRound;
  const reviewerId = step.reviewerId;
  const views = await collectReviewTryItViews({ round, reviewerId, invocationRecordId, sessionId, tryIt: step.tryIt, read: input.readTryItView })
    .catch(() => {
      signal?.throwIfAborted();
      return new Map<string, ReviewTryItViewFacts>();
    });
  signal?.throwIfAborted();
  const { tryIt, usedFeaturePosts } = joinReviewTryItReport({ round, reviewerId, machineId: owner.machineId, tryIt: step.tryIt,
    answer: null, views, expectations: step.expectations, retry: step.tryItRetry, postedFeatures: [...latest.values()].map(({ discovery }) => discovery) });
  return usedFeaturePosts ? { ...tryIt, sourceTurn } : undefined;
}

/** Open the Review services and Session metadata for the retained reviewer input. */
export async function materializeAuthorizedWorkflowSessionReview(
  input: RetainedWorkflowSessionReviewInput,
  context: ActionExecutorContext,
  deps: Readonly<{
    credentials: StoredCredentials;
    serverId: string;
    actionExecutor: Pick<RpcActionExecutor, 'execute'>;
    resolveReviewServices?: (context?: ActionExecutorContext) => Promise<CliReviewServices>;
    reviewAuthorization?: ActionExecutorContext['externalActionExecutionAuthorization'];
    reviewDocument?: ReviewWorkflowDocumentV1;
    readTryItView?: ReadReviewTryItViewFacts;
  }>,
): Promise<WorkflowStepExecutionResult> {
  const repair = readWorkflowLocatorRepairSessionStep(input.params.step.id, input.params.input);
  if (repair) {
    const result = await materializeWorkflowLocatorRepair({ sessionId: input.sessionId, marker: repair,
      answer: input.interruption ? null : parseTrailingJsonObject(input.rawText), read: deps.readTryItView });
    return { kind: 'completed', resultEncoding: 'typed', result: projectNativeJsonValueForTransport(result) };
  }
  if (readWorkflowSessionReviewStep(input.params.input)?.planTryIt) return materializeTryItPlan(input);
  const authorization = deps.reviewAuthorization;
  const binding = readRestrictedWorkflowReviewStartBindingV1(authorization?.binding);
  const reviewId = binding?.workflowStartRuns?.reviewId;
  const heldRun = deps.credentials.heldWorkflowRun;
  const reviewKey = heldRun && heldRun.requesterAccountId === binding?.accountId
    ? projectRequesterReviewArtifactKey(heldRun.birth.reviewKey) : undefined;
  const admittedReview = authorization?.requesterHttpProjection && binding && reviewId
    && binding.workflowStartRuns?.runId === input.params.runId
    && (binding.accountEncryptionMode === 'plain' || reviewKey?.artifactId === reviewId)
    ? bindAdmittedReviewRunPorts(authorization, reviewKey) : undefined;
  const services: Readonly<{ comments?: CliReviewServices['comments'];
    records?: ReturnType<typeof bindAdmittedReviewRunPorts>['reviewRecords'] }> | undefined = admittedReview ? {
    comments: Object.assign(
      (request: Parameters<NonNullable<ActionExecutorDeps['reviewCommentAction']>>[0]) =>
        admittedReview.execute(request.actionId, request.input, {
          ...(request.reviewCommentPrincipal ? { principal: request.reviewCommentPrincipal } : {}),
          ...(request.signal ? { signal: request.signal } : {}),
        }),
      { createBatch: admittedReview.execute.createBatch },
    ),
    records: admittedReview.reviewRecords,
  } : authorization ? undefined : await deps.resolveReviewServices?.(context);
  if (!services?.comments) return { kind: 'failed', code: 'review_comment_persistence_unavailable' };
  const owner = await resolveWorkflowAuthorizedSession({ credentials: deps.credentials,
    sessionId: input.sessionId, machineId: input.params.workspace.machineId,
    ...(context.signal ? { signal: context.signal } : {}) });
  if (!owner) return { kind: 'failed', code: 'review_comment_session_unavailable' };
  const agentId = resolveAgentIdFromSessionMetadata(owner.metadata);
  if (!agentId) return { kind: 'failed', code: 'review_engine_unavailable' };
  const invocation = input.params.invocation;
  const originalLocalInputId = invocation.execution?.kind === 'session' ? invocation.execution.localInputId : input.localInputId;
  let turns: Promise<readonly SessionTurnV1[]> | undefined;
  const readTurns = () => turns ??= readReviewInputTurns({
    token: deps.credentials.token, sessionId: input.sessionId, localInputId: originalLocalInputId, signal: context.signal,
  }).then(value => value ?? []).catch(() => {
    context.signal?.throwIfAborted();
    return [];
  });
  return await materializeWorkflowSessionReview({ ...input, context, comments: services.comments, reviewDocument: deps.reviewDocument,
    readEarlierTranscript: async function* () {
      yield* readReviewTurnTranscript({ token: deps.credentials.token, session: owner.target, turns: await readTurns(),
        signal: context.signal });
    },
    readTryItView: deps.readTryItView,
    readAddedExpectations: round => readAddedTryItExpectations({ credentials: deps.credentials, sessionId: input.sessionId,
      ctx: owner.target.ctx, round, ...(context.signal ? { signal: context.signal } : {}) }),
    readTryItTurn: async () => readReviewTryItSourceTurn(await readTurns(), input.sessionId,
      input.params.invocationRecordId ?? input.params.invocation.logicalInvocationRecordId),
    workspace: { machineId: owner.machineId, path: input.params.workspace.directory }, agentId,
    executeCapturedFile: async request => {
      const result = await deps.actionExecutor.execute('scm.diff.file', request, context);
      return result.ok ? result.result : null;
    },
    ...(services.records ? { reviewRecords: services.records } : {}),
    executeCapturedComparison: async request => {
      const result = await deps.actionExecutor.execute('scm.diffSummary.capture', request, context);
      return result.ok ? result.result : null;
    },
    serverId: deps.serverId });
}

/** Publish Session-authored content through the same signed ReviewComment owner as native reviews. */
export async function materializeWorkflowSessionReview(input: RetainedWorkflowSessionReviewInput & Readonly<{
  context: ActionExecutorContext;
  comments: NonNullable<ActionExecutorDeps['reviewCommentAction']>;
  reviewDocument?: ReviewWorkflowDocumentV1;
  reviewRecords?: Pick<ReviewRecordPortV1, 'read' | 'start' | 'settle' | 'linkExecutionRun'>;
  readTryItView?: ReadReviewTryItViewFacts;
  readTryItTurn?: () => Promise<ReviewTryItReportV1['sourceTurn']>;
  readEarlierTranscript?: () => AsyncIterable<Readonly<{ seq: number; body: unknown }>>;
  /** What a person added while the tester worked; null when that can't be read. */
  readAddedExpectations?: (round: z.infer<typeof ReviewPreparedRoundV1Schema>['reviewRound']) => Promise<readonly ReviewTryItAddedExpectationV1[] | null>;
  executeCapturedFile?: (request: ScmDiffFileActionRequest) => Promise<unknown>;
  executeCapturedComparison?: (request: ScmComparisonCaptureActionInput) => Promise<unknown>;
  workspace: ReviewCommentWorkspaceV1;
  agentId: string;
  serverId: string;
}>): Promise<WorkflowStepExecutionResult> {
  const step = readWorkflowSessionReviewStep(input.params.input);
  if (!step) return { kind: 'failed', code: 'invalid_parameters' };
  if (step.planTryIt) return materializeTryItPlan(input);
  const { reviewRound, comparisonId, comparison, inlineThreshold } = step.prepared;
  const { executeCapturedFile, executeCapturedComparison } = input;
  const originSessionId = input.params.originSessionId;
  const readCapturedFile = executeCapturedFile && comparison && comparison.id === comparisonId
    && comparison.source.kind === 'pullRequest' ? async (path: string) => {
      const result = ScmDiffFileResponseSchema.safeParse(await executeCapturedFile({
        cwd: input.workspace.path, captured: { comparisonId, source: comparison.source, path,
          ...(originSessionId ? { sessionId: originSessionId } : {}) },
      }));
      return result.success && result.data.success && result.data.capturedFile?.path === path
        ? result.data.capturedFile : null;
    } : undefined;
  const intentInput = { reviewRound, inlineThreshold, ...(comparisonId ? { comparisonId } : {}), ...(comparison ? { comparison } : {}),
    ...(input.reviewDocument ? { subject: input.reviewDocument.subject, reviewDocumentEdition: input.reviewDocument.edition } : {}) };
  const { interruption } = input;
  const rawText = interruption
    ? completeInterruptedReviewOutput(input.rawText, AGENT_TURN_OUTPUT_LIMIT_PREVIEW) : input.rawText;
  const readAnswer = (text: string) => {
    const value = parseTrailingJsonObject(text);
    const content = normalizeParsedReviewContent({ value, intentInput, generatedAtMs: Date.now() });
    return content ? { answer: readReviewOutputRecord(value), content } : null;
  };
  const finalReport = readAnswer(rawText);
  const failedInterruption = interruption && (!finalReport?.content.findings.length || finalReport.content.reviewOutcome === 'failed')
    ? interruption : undefined;
  let report = finalReport;
  const postedFeatures = new Map<string, { seq: number; discovery: AppFeatureDiscoveryV1 }>();
  if ((!finalReport || (failedInterruption && step.tryIt?.exploreApp)) && input.readEarlierTranscript) {
    try {
      let lastReportSeq = -1;
      for await (const { seq, body } of input.readEarlierTranscript()) {
        const decoded = projectTranscriptBodySemanticContent(body);
        if (!finalReport && isTranscriptAssistantReply(decoded) && seq > lastReportSeq) {
          const earlier = readAnswer(decoded.text);
          if (earlier) {
            report = earlier;
            lastReportSeq = seq;
          }
        }
        if (step.tryIt?.exploreApp) retainPostedAppFeature(postedFeatures, seq, body);
      }
    } catch {
      input.context.signal?.throwIfAborted();
      // An incomplete read cannot establish the latest report or the latest post for each feature.
      report = finalReport;
      postedFeatures.clear();
    }
  }
  const added = step.tryIt ? await input.readAddedExpectations?.(reviewRound) : undefined;
  const featureText = failedInterruption ? input.firstAssistantText ?? input.rawText : input.rawText;
  const tryIt = step.tryIt && joinReviewTryItReport({
    added,
    round: reviewRound, reviewerId: step.reviewerId, machineId: input.workspace.machineId,
    tryIt: { ...step.tryIt, chosenFeatures: readChosenFeatures(step, featureText) },
    answer: report?.answer ?? null, retry: step.tryItRetry, expectations: step.expectations,
    postedFeatures: !report || failedInterruption ? [...postedFeatures.values()].map(({ discovery }) => discovery) : undefined,
    views: await collectReviewTryItViews({ round: reviewRound, reviewerId: step.reviewerId,
      invocationRecordId: input.params.invocationRecordId ?? input.params.invocation.logicalInvocationRecordId,
      sessionId: input.sessionId, tryIt: step.tryIt, read: input.readTryItView }),
  });
  const sourceTurn = tryIt && (step.targetId || tryIt.usedFeaturePosts
    || tryIt.tryIt.steps.some(step => step.actions.some(action => action.withheldOperand?.protection === 'unobserved')))
    ? await input.readTryItTurn?.() : undefined;
  const tryItReport = tryIt && { ...tryIt.tryIt, ...(sourceTurn ? { sourceTurn } : {}) };
  if (failedInterruption) return projectWorkflowSessionReviewResult({ ...input.params, signal: input.context.signal },
    { kind: 'failed', ...failedInterruption }, featureText, tryItReport);
  if (!report) {
    if (tryIt?.usedFeaturePosts) return { kind: 'completed', resultEncoding: 'typed', result: projectNativeJsonValueForTransport({
      reviewRound, reviewedFingerprint: null, commentIds: [],
      perEngineOutcome: [{ key: step.reviewerId, outcome: 'completed', reviewOutcome: 'partial',
        ...(step.targetId ? { targetId: step.targetId } : {}),
        tryIt: tryItReport, finishedAt: Date.now() }],
    } satisfies z.infer<typeof ReviewStartTerminalValueV1Schema>) };
    return projectWorkflowSessionReviewResult({ ...input.params, signal: input.context.signal },
      { kind: 'failed', code: readWorkflowSessionReplyFailureCode(input.rawText, 'invalid_output') }, input.rawText, tryItReport);
  }
  const { content } = report;
  const service = createReviewRunCommentService({ cwd: input.workspace.path, scope: { workspace: input.workspace },
    ...(input.reviewRecords ? { reviewRecords: input.reviewRecords } : {}),
    execute: Object.assign((...[actionId, value, options]: Parameters<ReviewCommentActionExecutor>) => input.comments({ actionId, input: value,
      ...(options?.principal ? { reviewCommentPrincipal: options.principal } : {}),
      ...(input.context.signal ? { signal: input.context.signal } : {}) }), {
      createBatch: input.comments.createBatch && ((...[items, options]: Parameters<NonNullable<ReviewCommentActionExecutor['createBatch']>>) => input.comments.createBatch!(items, {
        ...options, serverId: input.serverId, ...(input.context.signal ? { signal: input.context.signal } : {}),
      })),
    }),
  });
  const materialized = await service.materialize({ session: {
    sessionId: input.sessionId, localInputId: input.localInputId, workflowRunId: input.params.runId,
    stepId: input.params.step.id, invocationId: input.params.invocationRecordId ?? input.params.invocation.logicalInvocationRecordId,
    reviewerId: step.reviewerId, agentId: input.agentId, cwd: input.workspace.path, intentInput,
  }, findings: content.findings, reviewedFingerprint: null, review: reviewRound,
    ...(tryIt ? { tryItEvidence: tryIt.evidence } : {}),
    ...(comparison ? { comparison } : {}),
    ...(readCapturedFile ? { readCapturedFile } : {}),
    ...(executeCapturedComparison ? { readCapturedComparisonPage: async request =>
      ScmComparisonCaptureOutputSchema.safeParse(await executeCapturedComparison(request)).data ?? null } : {}),
    workflowScope: {
      actionRequestId: createWorkflowActionRequestIdV1({ runId: input.params.runId,
        logicalInvocationId: input.params.invocation.logicalInvocationRecordId, attempt: input.params.invocation.attempt }),
      invocationId: input.params.invocationRecordId ?? input.params.invocation.logicalInvocationRecordId,
      sessions: [{ serverId: input.serverId, sessionId: input.sessionId }],
    },
  });
  const outputLimit = interruption ? {
    reviewOutcome: 'partial' as const, errorCode: interruption.runtimeIssueV1?.code ?? interruption.code,
    ...(interruption.runtimeIssueV1 ? { runtimeIssueV1: interruption.runtimeIssueV1 } : {}),
  } : undefined;
  const questionSummary = projectReviewQuestionSummaryV1({
    ...content,
    runRef: createSessionReviewAnswerRunRef({
      runId: input.params.runId,
      localInputId: input.localInputId,
      agentId: input.agentId,
    }),
  });
  // The prompt materializer records incomplete input in the retained invocation values.
  const transcriptIncomplete = input.params.input.values.some(value => isWorkflowJsonObject(value) && value.incomplete === true
    && isWorkflowJsonObject(value.reference) && value.reference.kind === 'input'
    && value.reference.name === REVIEW_WORKFLOW_TRANSCRIPT_INPUT);
  const reviewOutcome = transcriptIncomplete && content.reviewOutcome === 'complete' ? 'partial' : content.reviewOutcome;
  const materialization = materialized.status === 'materialized' ? { kind: 'complete' as const }
    : { kind: materialized.status, errorCode: materialized.failures[0]?.errorCode ?? 'review_comment_request_failed' };
  return { kind: 'completed', resultEncoding: 'typed', result: projectNativeJsonValueForTransport({
    reviewRound, reviewedFingerprint: null, commentIds: [...materialized.commentIds],
    perEngineOutcome: [{ key: step.reviewerId, outcome: reviewOutcome === 'failed' ? 'failed' : 'completed',
      reviewOutcome, quality: content.quality, materialization,
      ...(step.targetId ? { targetId: step.targetId } : {}),
      ...(tryItReport ? { tryIt: tryItReport } : {}),
      ...outputLimit, ...(questionSummary ? { questionSummary } : {}), finishedAt: Date.now() }],
  } satisfies z.infer<typeof ReviewStartTerminalValueV1Schema>) };
}
