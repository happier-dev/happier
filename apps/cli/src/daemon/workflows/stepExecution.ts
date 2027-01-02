import { projectUsageLimitRecoveryAdmissionV1, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID } from '@happier-dev/protocol/teams/managedDefaults';
import type { SessionInputAttention } from '@/session/services/sessionInputAttention';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { openSessionInputWaitDeadline } from '@/session/services/sessionInputWaitDeadline';
import { logger } from '@/ui/logger';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import type { StoredCredentials } from '@/persistence';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { isActionOutcomeUnknownErrorCodeV1, projectActionFailureCauseV1, type ActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { sanitizeSessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SessionTeamCredentialBindingMutationRejectionV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import type { ReviewVerificationScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
export { readProjectSetupConsentHoldV1 as readWorkflowProjectSetupConsentHold } from '@happier-dev/protocol/actions/projectActionFamily';
import { parsePermissionIntentAlias } from '@happier-dev/agents';
import {
  sendSessionMessage,
  waitForSessionInputResult,
  type ResolvedSessionTransportTarget,
  type SessionInputResultObservationV1,
  type SessionInputUsageV1,
  type WaitForSessionInputReplyResult,
} from '@/session/services/sendSessionMessage';
import type { SessionMessageModelSelectionInput } from '@/session/services/resolveSessionMessageModel';
import { containsTranscriptSecretMask } from '@/api/session/client/transport/transcriptSecretRedaction';
import { WORKFLOW_SESSION_REPLY_SECRET_MASKED_CODE } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { createWorkflowRunUsageAccumulatorV1, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { SessionMessageReplyOutcomeV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import type { DiscussionAddressingV1 } from '@happier-dev/protocol/discussions/references';
import { resolveSessionMessageAdmissionTimeoutMs } from '@/session/transport/shared/sessionTimeouts';
import {
  buildWorkflowSessionInputAdmissionV2,
} from '@/session/services/sessionInputAdmissionIdentity';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunGetResponseSchema, type ExecutionRunError } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { decodeExecutionRunResultObservation } from '@happier-dev/protocol/execution/runs/resultContract';
import { resolveWorkflowStepResultContractV1, type WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import { isWorkflowJsonObject } from './workflowValues';
import { openEnrolledStepSession } from './enrolledStepSession';
import { withWorkflowActionFailureRequestId } from './actionApproval';
import { WORKFLOW_SESSION_QUOTA_WAIT_REASON, WORKFLOW_STEP_STOPPED_BY_PERSON } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_SESSION_RECOVERY_UNAVAILABLE } from './sessionInputRecoveryTransport';
import type { ReadSessionInputRecoveryContinuation } from '@/daemon/connectedServices/usageLimitRecovery/sessionInputUsageLimitRecovery';
import { SESSION_REVIEW_INPUT_META_KEY, type SessionReviewInput } from '@/agent/reviews/normalize/sessionReviewAnswer';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import type { MentionRefV1, PortableComposerAttachmentV1, ExecutionRunResultContractV1, SessionInputAdmissionResultV1, SessionInputSourceAuthorityV1, SessionInputWorkflowV2 } from '@happier-dev/protocol';

/** The computer stopped before it sent this step's input: Home knows nothing of its id. */
export const WORKFLOW_INPUT_NOT_SENT = 'workflow_input_not_sent';
export { WORKFLOW_STEP_STOPPED_WITH_DAEMON } from '@happier-dev/protocol/workflows/workflowProgressV1';

export function workflowPersonStoppedStepOutcome(step: WorkflowStep | undefined, workflowStopping: boolean) {
  if (workflowStopping) return { kind: 'cancelled', code: 'session_input_cancelled' } as const;
  if (step?.onFailure?.then === 'continue') return { kind: 'failed', code: WORKFLOW_STEP_STOPPED_BY_PERSON } as const;
  return { kind: 'needs_attention', code: WORKFLOW_STEP_STOPPED_BY_PERSON } as const;
}

export type WorkflowSessionInputObservation = (
  | Readonly<{ kind: 'pending'; usage?: undefined }>
  | Readonly<{ kind: 'completed'; result: string; usage?: SessionInputUsageV1 }>
  | Readonly<{ kind: 'failed'; code: string; message: string; partialText?: string; firstAssistantText?: string; runtimeIssueV1?: SessionRuntimeIssueV1; usage?: SessionInputUsageV1 }>
  | Readonly<{ kind: 'cancelled'; code?: typeof WORKFLOW_STEP_STOPPED_BY_PERSON; usage?: SessionInputUsageV1 }>
  | Readonly<{ kind: 'needs_attention'; code: string; message?: string; runtimeIssueV1?: SessionRuntimeIssueV1; usage?: SessionInputUsageV1 }>
) & Readonly<{ replyOutcome?: SessionMessageReplyOutcomeV1 }>;

/**
 * A Session step's result is read from the stored reply, which the transcript writer masked. When that
 * text no longer decodes and carries the masker's marker, the cause is the masking, not the authored contract.
 */
export function readWorkflowSessionReplyFailureCode(storedReply: unknown, fallback: string): string {
  return typeof storedReply === 'string' && containsTranscriptSecretMask(storedReply)
    ? WORKFLOW_SESSION_REPLY_SECRET_MASKED_CODE : fallback;
}

export function decodeWorkflowStepResultObservation(
  step: WorkflowStep,
  observation: Parameters<typeof decodeExecutionRunResultObservation>[0],
): ReturnType<typeof decodeExecutionRunResultObservation> {
  const decoded = decodeExecutionRunResultObservation(observation, resolveWorkflowStepResultContractV1(step));
  if (decoded.ok && step.decisionMode && !isWorkflowJsonObject(decoded.value)) {
    return { ok: true, value: { value: decoded.value } };
  }
  return decoded;
}

export function workflowRuntimeFailureKind(issue: SessionRuntimeIssueV1 | undefined): 'failed' | 'needs_attention' {
  return issue?.source === 'usage_limit' ? 'needs_attention' : 'failed';
}

export function isWorkflowAgentFailureTerminal(code: string | undefined): boolean {
  return code !== 'project_requester_home_unavailable';
}

type DetachedRunError = ReturnType<typeof ExecutionRunGetResponseSchema.parse>['run']['error'];

export function classifyWorkflowDetachedRunFailure(
  turnError: DetachedRunError,
  runError: DetachedRunError,
): 'failed' | 'needs_attention' | 'outcome_uncertain' {
  return isActionOutcomeUnknownErrorCodeV1(turnError?.code)
    ? 'outcome_uncertain'
    : workflowRuntimeFailureKind((turnError ?? runError)?.runtimeIssueV1);
}

function classifyWorkflowSessionInputFailure(
  runtimeIssueV1: SessionRuntimeIssueV1 | undefined,
  message: string,
): Extract<WorkflowSessionInputObservation, { kind: 'failed' | 'needs_attention' }> {
  return {
    kind: workflowRuntimeFailureKind(runtimeIssueV1),
    code: runtimeIssueV1?.code ?? 'session_input_failed',
    message: runtimeIssueV1?.sanitizedPreview ?? message,
    ...(runtimeIssueV1 ? { runtimeIssueV1 } : {}),
  };
}

/** Classifies the exact Session outcome; cancellation custody stays with its caller. */
export function classifyWorkflowSessionInputResult(
  result: Extract<WaitForSessionInputReplyResult, { ok: true }>['result'],
  replyOutcome = result.kind === 'fulfilled' ? result.outcome : undefined,
): WorkflowSessionInputObservation {
  const reply = replyOutcome ? { replyOutcome } : {};
  if (replyOutcome?.kind === 'cancelled' && replyOutcome.stoppedByPerson) {
    return { kind: 'cancelled', code: WORKFLOW_STEP_STOPPED_BY_PERSON, ...reply,
      ...('usage' in result && result.usage ? { usage: result.usage } : {}) };
  }
  switch (result.kind) {
    case 'fulfilled': {
      const outcome = result.outcome;
      switch (outcome.kind) {
        case 'pass':
          return { kind: 'completed', result: '', ...reply };
        case 'terminal_no_result': return { kind: 'needs_attention', code: 'session_input_result_unavailable', ...reply };
        case 'cancelled': return { kind: 'cancelled', ...reply };
        case 'failed': {
          const runtimeIssueV1 = 'runtimeIssueV1' in outcome ? sanitizeSessionRuntimeIssueV1(outcome.runtimeIssueV1) : null;
          return { ...classifyWorkflowSessionInputFailure(runtimeIssueV1 ?? undefined, 'The requested session failed.'), ...reply };
        }
        case 'declined': return { kind: 'failed', code: 'session_input_declined', message: 'The requested session declined.', ...reply };
        case 'answer': return { kind: 'needs_attention', code: 'session_input_result_unavailable', ...reply };
      }
    }
    case 'pending': return { kind: 'pending' };
    case 'final_text': return {
      kind: 'completed', result: result.text,
      ...reply,
      ...(result.usage ? { usage: result.usage } : {}),
    };
    case 'terminal_no_result': return {
      kind: 'needs_attention', code: 'session_input_result_unavailable',
      ...reply,
      ...(result.usage ? { usage: result.usage } : {}),
    };
    case 'failed': return {
      ...classifyWorkflowSessionInputFailure(result.runtimeIssueV1, result.message),
      ...(result.partialText ? { partialText: result.partialText } : {}),
      ...(result.firstAssistantText ? { firstAssistantText: result.firstAssistantText } : {}),
      ...reply,
      ...(result.usage ? { usage: result.usage } : {}),
    };
    case 'cancelled': return {
      kind: 'cancelled',
      ...reply,
      ...(result.usage ? { usage: result.usage } : {}),
    };
  }
}

export type { ReadAddressedSessionRecovery as ReadWorkflowSessionInputContinuation } from './sessionInputRecoveryTransport';

export function isWorkflowSessionInputUsageLimit(observation: WorkflowSessionInputObservation): observation is
  Extract<WorkflowSessionInputObservation, { kind: 'needs_attention' }> & { runtimeIssueV1: SessionRuntimeIssueV1 & { source: 'usage_limit' } } {
  return observation.kind === 'needs_attention' && observation.runtimeIssueV1?.source === 'usage_limit';
}

export function workflowSessionQuotaWaitFact(issue: SessionRuntimeIssueV1) {
  const reasonMessage = 'The Session reached its usage limit and is waiting for an account to become available.';
  return { reason: WORKFLOW_SESSION_QUOTA_WAIT_REASON, reasonMessage,
    runtimeIssueV1: { ...issue, sanitizedPreview: reasonMessage },
  };
}

export function resolveWorkflowObservationDeadline(
  current: WorkflowProgressEnvelopeV1['observationDeadline'],
  timeoutMs: number | undefined,
  acceptedAtMs: number | undefined,
): WorkflowProgressEnvelopeV1['observationDeadline'] {
  return current ?? (timeoutMs !== undefined && acceptedAtMs !== undefined
    ? { kind: 'at', expiresAt: new Date(acceptedAtMs + timeoutMs).toISOString() }
    : undefined);
}

type WorkflowSessionInputStopFailure = ActionFailureCauseV1 & Readonly<{ errorCode: string }>;

export function projectWorkflowSessionInputStopFailure(error: unknown): WorkflowSessionInputStopFailure {
  const cause = projectActionFailureCauseV1(error, 'workflow.session_input_stop', { allowUnknownErrorCode: true });
  return { ...cause, errorCode: cause.errorCode ?? 'session_input_cancel_unavailable' };
}

/** Rejoin inputs already admitted by the local recovery owner. The Workflow's input correspondence stays fixed. */
export async function followWorkflowSessionInputContinuation<Result extends { kind: string; usage?: SessionInputUsageV1 }>(params: Readonly<{
  sessionId: string;
  localId: string;
  initial: WorkflowSessionInputObservation;
  signal?: AbortSignal;
  readDeadlineMs: () => number | undefined;
  readContinuation: ReadSessionInputRecoveryContinuation;
  observe: (localId: string) => Promise<WaitForSessionInputReplyResult>;
  onWaiting?: (issue: SessionRuntimeIssueV1) => Promise<void>;
  stopping?: boolean;
  settle: (localId: string, observation: WorkflowSessionInputObservation) => Promise<Result>;
  abort: (runningLocalId?: string, stopFailure?: WorkflowSessionInputStopFailure) => Promise<Result>;
  stopInput: (localId: string, failureIssue?: SessionRuntimeIssueV1) => Promise<WorkflowSessionInputStopFailure | void>;
  shouldStopOnAbort: () => boolean;
  ended: (reason: string, message?: string) => Result;
  unavailable: (code: string) => Result;
}>): Promise<Result> {
  let { localId, initial: observed } = params;
  let earlierUsage: ReturnType<typeof createWorkflowRunUsageAccumulatorV1> | undefined;
  const finish = (result: Result, usage = result.usage): Result => {
    if (!earlierUsage) return usage ? { ...result, usage } : result;
    earlierUsage.addReport(usage);
    const total = earlierUsage.read();
    return total ? { ...result, usage: total } : result;
  };
  const readDeadline = () => params.stopping ? undefined : params.readDeadlineMs();
  const expired = () => {
    const deadlineMs = readDeadline();
    return deadlineMs !== undefined && Date.now() >= deadlineMs;
  };
  const stop = async (failureIssue?: SessionRuntimeIssueV1) => {
    try {
      return await params.stopInput(localId, failureIssue);
    } catch (error) {
      return projectWorkflowSessionInputStopFailure(error);
    }
  };
  const timeOut = async (failureIssue?: SessionRuntimeIssueV1) => {
    const failureCause = await stop(failureIssue);
    const result = params.ended('workflow_step_timeout');
    return finish(failureCause ? { ...result, failureCause } : result, failureIssue ? observed.usage : undefined);
  };
  while (isWorkflowSessionInputUsageLimit(observed)) {
    const issue = observed.runtimeIssueV1;
    const abortWaiting = async () => {
      const failureCause = params.stopping || params.shouldStopOnAbort() ? await stop(issue) : undefined;
      return finish(await params.abort(undefined, failureCause || undefined), observed.usage);
    };
    if (params.signal?.aborted) return await abortWaiting();
    if (expired()) return await timeOut(issue);
    const deadlineMs = readDeadline();
    const deadline = deadlineMs === undefined ? undefined : openSessionInputWaitDeadline(deadlineMs, params.signal);
    let continuation: Awaited<ReturnType<ReadSessionInputRecoveryContinuation>>;
    try {
      const query = {
        sessionId: params.sessionId, inputLocalId: localId,
        signal: deadline?.signal ?? params.signal ?? new AbortController().signal,
        failureOccurredAt: issue.occurredAt, issue,
      };
      continuation = await params.readContinuation(query);
      if (continuation.kind === 'waiting') {
        if (params.stopping || params.signal?.aborted) return await abortWaiting();
        await params.onWaiting?.(observed.runtimeIssueV1);
        if (!params.signal?.aborted && expired()) return await timeOut(issue);
        continuation = await params.readContinuation({ ...query, waitingKnown: true });
      }
    } catch (error) {
      if (params.signal?.aborted) return await abortWaiting();
      if (deadline?.expired()) return await timeOut(issue);
      if (error instanceof Error && error.message === WORKFLOW_SESSION_RECOVERY_UNAVAILABLE) {
        return finish(params.unavailable(WORKFLOW_SESSION_RECOVERY_UNAVAILABLE), observed.usage);
      }
      throw error;
    } finally {
      deadline?.dispose();
    }
    if (continuation.kind !== 'continued') {
      if (params.signal?.aborted) return await abortWaiting();
      if (expired()) return await timeOut(issue);
    }
    if (continuation.kind === 'ended') {
      return finish(params.ended(continuation.reason), observed.usage);
    }
    if (continuation.kind !== 'continued') break;
    if (continuation.localId !== localId) {
      earlierUsage ??= createWorkflowRunUsageAccumulatorV1();
      earlierUsage.addReport(observed.usage);
    }
    localId = continuation.localId;
    if (params.signal?.aborted) return finish(await params.abort(localId));
    if (expired()) return await timeOut();
    let next: WaitForSessionInputReplyResult;
    try {
      next = await params.observe(localId);
    } catch (error) {
      if (!params.signal?.aborted) throw error;
      return finish(await params.abort(localId));
    }
    if (!next.ok) {
      if (next.code === 'cancelled') return finish(await params.abort(localId));
      if (next.code === 'credential_scope_denied') {
        return finish(params.ended(next.code, 'This Workflow step does not have access to the reply after the Session switched accounts.'));
      }
      if (next.code === 'session_reply_timeout') return await timeOut();
      return finish(params.unavailable(next.code));
    }
    observed = classifyWorkflowSessionInputResult(next.result, next.replyOutcome);
    if (observed.kind === 'pending' && expired()) return await timeOut();
  }
  return finish(await params.settle(localId, observed));
}

export type WorkflowDetachedExecutionRunObservation =
  | Readonly<{ kind: 'pending' }>
  | Readonly<{ kind: 'completed'; result: string | import('@happier-dev/protocol').JsonValue; consumedWorkflowImageCount?: number; refusalNotice?: ExecutionRunError }>
  | Readonly<{ kind: 'failed'; code: string; message?: string; failureCause?: ActionFailureCauseV1; runtimeIssueV1?: SessionRuntimeIssueV1 }>
  | Readonly<{ kind: 'needs_attention'; code: string; message?: string; failureCause?: ActionFailureCauseV1; runtimeIssueV1?: SessionRuntimeIssueV1 }>
  | Readonly<{ kind: 'cancelled'; code?: string }>
  | Readonly<{ kind: 'outcome_uncertain'; code: string; failureCause?: ActionFailureCauseV1;
      uncertainPriorEffects?: WorkflowProgressEnvelopeV1['uncertainPriorEffects'] }>;

export function projectWorkflowRefusedToolNotice(notice: Pick<ExecutionRunError, 'code' | 'message'> | undefined) {
  return notice ? { reason: notice.code, reasonMessage: notice.message } : {};
}

export type WorkflowPendingExecutionRunStopObservation = Readonly<{
  kind: 'unresolved';
  code: string;
  failureCause?: ActionFailureCauseV1;
}>;

type WorkflowRunSettlementRefusal = Pick<ActionExecuteFailure, 'ok' | 'errorCode' | 'requestId' | 'failureCause'>;

/**
 * A successful host stop retires host custody, but does not prove that the
 * provider/process reached a terminal state. Both live execution and recovery
 * consume this same classification and project it into their own result union.
 */
function classifyWorkflowPendingExecutionRunStop(
  refusal: WorkflowRunSettlementRefusal | undefined,
): WorkflowPendingExecutionRunStopObservation {
  const failureCause = refusal?.requestId
    ? withWorkflowActionFailureRequestId(refusal.failureCause, refusal.requestId)
    : refusal?.failureCause;
  return { kind: 'unresolved', code: refusal?.errorCode ?? 'workflow_outcome_unresolved',
    ...(failureCause ? { failureCause } : {}) };
}

export type WorkflowPendingExecutionRunStopSettlement =
  | Exclude<WorkflowDetachedExecutionRunObservation, Readonly<{ kind: 'pending' }>>
  | WorkflowPendingExecutionRunStopObservation;

/**
 * Stops one owned pending input through the canonical `execution.run.stop`
 * owner, then reads the exact input once more through the canonical Run
 * projection. The exact input receipt, including a failed Send with unknown
 * delivery, determines the outcome. A still-active or unobservable input
 * keeps Stop custody unresolved, with the original Action refusal when present.
 */
export async function stopWorkflowPendingExecutionRunInput(params: Readonly<{
  runId: string;
  localInputId: string;
  stop: () => Promise<Readonly<{ ok: true }> | WorkflowRunSettlementRefusal>;
  get: (request: Readonly<{ runId: string; includeStructured: false }>)
    => Promise<Readonly<{ ok: true; result: unknown }> | WorkflowRunSettlementRefusal>;
  observe?: typeof observeWorkflowDetachedExecutionRunInput;
}>): Promise<WorkflowPendingExecutionRunStopSettlement> {
  const stopped = await params.stop();
  let refusal = stopped.ok ? undefined : stopped;
  let observed: WorkflowDetachedExecutionRunObservation;
  try {
    observed = await (params.observe ?? observeWorkflowDetachedExecutionRunInput)({
      runId: params.runId,
      localInputId: params.localInputId,
      get: async request => {
        const response = await params.get(request);
        if (response.ok) return response.result;
        refusal ??= response;
        return null;
      },
    });
  } catch {
    return classifyWorkflowPendingExecutionRunStop(refusal);
  }
  if (observed.kind === 'pending' || (observed.kind === 'outcome_uncertain'
      && !isActionOutcomeUnknownErrorCodeV1(observed.code))) {
    return classifyWorkflowPendingExecutionRunStop(refusal);
  }
  return observed;
}

/** Current/last turn correspondence belongs to the native observation owner. */
export function resolveWorkflowDetachedExecutionRunInputTurn(
  run: ReturnType<typeof ExecutionRunGetResponseSchema.parse>['run'],
  runId: string,
  localInputId: string,
) {
  if (run.runId !== runId) return null;
  const turns = run.inputTurns;
  return turns?.current?.inputIds.includes(localInputId)
    ? turns.current
    : turns?.last?.inputIds.includes(localInputId) ? turns.last : null;
}

export function readWorkflowDetachedRunKeyRefusal(
  error: ExecutionRunError | undefined,
): Exclude<ActionFailureCauseV1, { kind: 'unknown' }> | undefined {
  const providerError = error?.providerError;
  if (providerError?.code !== 'provider_endpoint_unauthorized') return undefined;
  const target = providerError.connectedAccountTarget;
  const cause = error?.failureCause ?? providerError.failureCause;
  return {
    ...(cause && !('kind' in cause) ? cause : {
      phase: 'execution.run.start', errorClass: 'Error', errorCode: null, httpStatus: null,
    }),
    nativeErrorCode: providerError.code,
    ...(target?.kind === 'account' ? { connectedAccountTarget: target } : {}),
  };
}

/** One-shot exact-turn observation for restart/rejoin; scheduling and polling stay outside. */
export async function observeWorkflowDetachedExecutionRunInput(params: Readonly<{
  runId: string;
  localInputId: string;
  get: (request: Readonly<{ runId: string; includeStructured: false }>) => Promise<unknown>;
  /** Only exact-input evidence may reach the current Workflow claim's writer. */
  onRunObserved?: (run: ReturnType<typeof ExecutionRunGetResponseSchema.parse>['run']) => Promise<void>;
}>): Promise<WorkflowDetachedExecutionRunObservation> {
  const response = ExecutionRunGetResponseAnswerSchema.parse(await params.get({
    runId: params.runId,
    includeStructured: false,
  }));
  if (response.run.runId !== params.runId) {
    return { kind: 'outcome_uncertain', code: 'execution_run_correspondence_mismatch' };
  }
  const turn = resolveWorkflowDetachedExecutionRunInputTurn(response.run, params.runId, params.localInputId);
  if (!turn) {
    // A different retained turn says nothing about this input's outcome.
    // Pre-native refusal is correlated by startExecutionRun at the initial-input producer.
    if (response.run.inputTurns?.current || response.run.inputTurns?.last) {
      return { kind: 'outcome_uncertain', code: 'execution_run_input_not_observed' };
    }
    // An attached Workflow input is first durably admitted by Session Pending.
    // Until that owner delivers it into the retained Run, absence from the
    // Run's current/last projection is not proof of lost custody.
    if (response.run.status === 'running') return { kind: 'pending' };
    return { kind: 'outcome_uncertain', code: 'execution_run_input_not_observed' };
  }
  await params.onRunObserved?.(response.run);
  if (turn.state === 'active') return { kind: 'pending' };
  // Host-owned terminal truth for the exact input: the run owner retired its
  // custody. This is not a claim that the provider process has exited.
  if (turn.state === 'cancelled') {
    return { kind: 'cancelled', code: turn.stoppedByPerson ? WORKFLOW_STEP_STOPPED_BY_PERSON : 'execution_run_input_cancelled' };
  }
  if (turn.state === 'failed') {
    const error = turn.error ?? response.run.error;
    const failureCause = readWorkflowDetachedRunKeyRefusal(turn.error ?? undefined)
      ?? error?.failureCause ?? error?.providerError?.failureCause;
    const kind = classifyWorkflowDetachedRunFailure(turn.error, response.run.error);
    if (kind === 'outcome_uncertain' && turn.error) {
      return { kind: 'outcome_uncertain', code: turn.error.code, ...(failureCause ? { failureCause } : {}),
        // The exact input's history may be unknown even though its process has ended.
        ...(turn.error.runtimeIssueV1?.source === 'agent_process_exit'
          ? { uncertainPriorEffects: { activity: 'stopped' } } : {}) };
    }
    const teamRefusal = error?.details && SessionTeamCredentialBindingMutationRejectionV1Schema.safeParse({
      code: error.code, reason: error.details.reason,
    });
    return {
      kind: kind === 'needs_attention' ? 'needs_attention' : 'failed',
      code: error?.code ?? 'execution_run_input_failed',
      ...(error?.message ? { message: error.message } : {}),
      ...(error?.runtimeIssueV1 ? { runtimeIssueV1: error.runtimeIssueV1 } : {}),
      ...(failureCause ? { failureCause } : teamRefusal?.success ? { failureCause: {
        phase: 'execution.run.start', errorClass: 'Error', errorCode: teamRefusal.data.code,
        nativeErrorReason: teamRefusal.data.reason, httpStatus: null,
      } satisfies ActionFailureCauseV1 } : {}),
    };
  }
  if (!turn.result) {
    return { kind: 'outcome_uncertain', code: 'execution_run_result_not_observed' };
  }
  return { kind: 'completed', result: turn.result.value,
    ...(turn.error?.refusedTool ? { refusalNotice: turn.error } : {}),
    ...(turn.consumedWorkflowImageCount !== undefined ? { consumedWorkflowImageCount: turn.consumedWorkflowImageCount } : {}) };
}

export type WorkflowSessionInputAdmissionOutcomeV2 = SessionInputAdmissionResultV1;

export function readWorkflowStepUsageLimitRecoveryPreference(
  selection: Pick<import('@happier-dev/protocol/workflows/workflowV1').WorkflowAcceptedStepExecutionSelectionV1, 'startSettingsApplied'>,
) {
  const started = selection.startSettingsApplied;
  return started ? projectUsageLimitRecoveryAdmissionV1(
    started[USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID]?.usageLimitRecoveryDecision,
  ) ?? 'inherit' : undefined;
}

/**
 * Session arm for a workflow child invocation. Pending admission and permission
 * settlement remain owned by the incumbent Session sender/materializer.
 */
export async function enqueueWorkflowSessionInput(params: Readonly<{
  credentials: StoredCredentials;
  reviewVerification?: ReviewVerificationScopeV1;
  sessionId: string;
  workflow: SessionInputWorkflowV2;
  /** Accepted Workflow depth supplied by the host, not portable authored input. */
  workDepth?: number;
  workStartPreferencesV1?: import('@happier-dev/protocol/sessions/workStartPreferencesV1').WorkStartPreferencesV1;
  usageLimitRecoveryPreference?: import('@happier-dev/protocol/teams/managedDefaults').UsageLimitRecoveryAdmissionV1;
  executionRunTarget?: Readonly<{
    runId: string;
    resultContract: ExecutionRunResultContractV1;
  }>;
  text: string;
  displayText?: string;
  /** Set when the Session reviews: its answer is this Review's findings. */
  review?: SessionReviewInput;
  mentions?: readonly MentionRefV1[];
  attachments?: readonly PortableComposerAttachmentV1[];
  prepareAttachments?: (input: Readonly<{
    attachments: readonly PortableComposerAttachmentV1[];
    sessionId: string;
    localId: string;
    targetMachineId?: string;
    signal?: AbortSignal;
  }>) => Promise<readonly PortableComposerAttachmentV1[]>;
  /** Coordinator-resolved authoring selection; Session owns validation/application. */
  permissionMode?: string | null;
  /** Immutable mediated source retained by the accepted Workflow Run. */
  sourceAuthority?: SessionInputSourceAuthorityV1;
  /** Original accepted request cause, independent of the executing Session's owner. */
  actionRequestAttributionV1?: ActionRequestAttributionV1;
  /** Admitted ApprovalProfileV1 choice from the Workflow/source admission boundary. */
  approvalProfileId?: string | null;
  discussionAddressing?: DiscussionAddressingV1;
  /** Coordinator-resolved authoring selection; Session owns model normalization. */
  modelSelectionInput?: SessionMessageModelSelectionInput;
  modelSelectionUpdatedAt?: number;
  incomingResumeOptions?: Parameters<typeof sendSessionMessage>[0]['incomingResumeOptions'];
  /** Frozen Session placement; input admission rechecks it against current owner metadata. */
  targetMachineId?: string;
  /** Frozen identity from the accepted Run. When supplied it must equal the canonical derivation. */
  localInputId?: string;
  signal?: AbortSignal;
  machineAdmissionTransport: NonNullable<Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']>;
}>): Promise<WorkflowSessionInputAdmissionOutcomeV2> {
  if (!params.text.trim()) return { status: 'rejected', code: 'session_input_invalid' };
  const derivedLocalId = deriveWorkflowSessionInputLocalIdV2(params.workflow);
  if (params.localInputId !== undefined && params.localInputId !== derivedLocalId) {
    return { status: 'rejected', code: 'session_input_invalid' };
  }
  const localId = params.localInputId ?? derivedLocalId;
  const requestedPermissionCeiling = params.permissionMode
    ? parsePermissionIntentAlias(params.permissionMode)
    : null;
  if (params.permissionMode && !requestedPermissionCeiling) {
    return { status: 'rejected', code: 'session_input_invalid' };
  }
  const inputAdmission = buildWorkflowSessionInputAdmissionV2(
    params.workDepth !== undefined
      ? { ...params.workflow, workDepth: params.workDepth }
      : params.workflow,
    {
      replyIntent: { mode: 'wait' },
      ...(params.discussionAddressing ? { discussionAddressing: params.discussionAddressing } : {}),
      ...(params.reviewVerification ? { reviewVerification: params.reviewVerification } : {}),
      ...(requestedPermissionCeiling ? { requestedPermissionCeiling } : {}),
      ...(params.sourceAuthority ? { sourceAuthority: params.sourceAuthority } : {}),
      ...(params.actionRequestAttributionV1 ? { actionRequestAttributionV1: params.actionRequestAttributionV1 } : {}),
      ...(params.approvalProfileId !== undefined ? { approvalProfileId: params.approvalProfileId } : {}),
      usageLimitRecoveryPreference: params.usageLimitRecoveryPreference,
    },
  );
  const displayText = typeof params.displayText === 'string' && params.displayText.trim().length > 0
    ? params.displayText
    : undefined;
  const mentions = params.mentions ?? [];
  let attachments = params.attachments ?? [];
  if (attachments.length > 0 && params.prepareAttachments) {
    try {
      attachments = await params.prepareAttachments({
        attachments, sessionId: params.sessionId, localId,
        ...(params.targetMachineId ? { targetMachineId: params.targetMachineId } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
      });
    } catch (error) {
      if (params.signal?.aborted || classifyServerEndpointError(error, { allowMessageHeuristics: false }).retryable) throw error;
      return {
        status: 'rejected',
        code: isPluginError(error) ? 'attachment_unavailable' : 'session_input_target_unavailable',
        failureCause: projectActionFailureCauseV1(error, 'session.message.send', { allowUnknownErrorCode: true }),
      };
    }
  }
  const messageMeta = {
    ...(params.workStartPreferencesV1 ? { workStartPreferencesV1: params.workStartPreferencesV1 } : {}),
    ...(displayText ? { displayText } : {}),
    ...(params.review ? { [SESSION_REVIEW_INPUT_META_KEY]: params.review } : {}),
    ...(mentions.length > 0 || attachments.length > 0
      ? {
          [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: {
            v: 1,
            ...(mentions.length > 0 ? { mentions: [...mentions] } : {}),
            ...(attachments.length > 0 ? { composerAttachments: [...attachments] } : {}),
          },
        }
      : {}),
  };
  const enrolled = await openEnrolledStepSession(params);
  if (enrolled && !enrolled.ok) return { status: 'rejected', code: 'session_input_target_unavailable' };
  let offered = false;
  const machineAdmissionTransport: typeof params.machineAdmissionTransport = (...args) => {
    offered = true;
    return params.machineAdmissionTransport(...args);
  };
  let result: Awaited<ReturnType<typeof sendSessionMessage>>;
  try {
    result = await sendSessionMessage({
      explicitMessageSend: true,
      credentials: params.credentials,
      idOrPrefix: params.sessionId,
      message: params.text,
      wait: false,
      timeoutMs: resolveSessionMessageAdmissionTimeoutMs(),
      localId,
      requestedAction: { v: 1, kind: 'enqueue' },
      ...(params.executionRunTarget
        ? {
            recipient: { kind: 'execution_run' as const, runId: params.executionRunTarget.runId },
            resultContract: params.executionRunTarget.resultContract,
          }
        : {}),
      ...(Object.keys(messageMeta).length > 0 ? { messageMeta } : {}),
      ...(params.modelSelectionInput === undefined ? {} : { modelSelectionInput: params.modelSelectionInput }),
      ...(params.modelSelectionUpdatedAt === undefined ? {} : { modelSelectionUpdatedAt: params.modelSelectionUpdatedAt }),
      ...(params.incomingResumeOptions ? { incomingResumeOptions: params.incomingResumeOptions } : {}),
      inputAdmission,
      ...(params.targetMachineId ? { targetMachineId: params.targetMachineId } : {}),
      machineAdmissionTransport,
      // The signed start of this step Session admits its task. The Home wakes the Session when it isn't running.
      ...(enrolled ? { signedStartSession: enrolled.session, callerInputAuthorization: enrolled.authorization, resumeInactiveSession: false } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    });
  } catch (error) {
    // Nothing was offered to the Session yet, so this refusal is certain and the same input would be refused again.
    if (offered || params.signal?.aborted || classifyServerEndpointError(error, { allowMessageHeuristics: false }).retryable) throw error;
    return { status: 'rejected', code: 'session_input_target_unavailable',
      failureCause: projectActionFailureCauseV1(error, 'session.message.send', { allowUnknownErrorCode: true }) };
  }
  return (!result.ok && result.settlementResult?.status === 'held' ? result.settlementResult : result.admissionResult)
    ?? { status: 'outcomeUnknown', localId, code: 'session_input_admission_result_missing' };
}

/** Observe an already-authored Workflow Session input without resetting time. */
export async function observeWorkflowSessionInputResult(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  localId: string;
  originalInputLocalId?: string;
  /** Read current state for recovery without expiring the reply obligation. */
  snapshotAtMs?: number;
  /** Opt a snapshot into the same Home publisher-loss observation as a live wait. */
  observePublisherLoss?: true;
  followSuccessor?: true;
  deadlineMs?: number;
  timeoutAfterInputMs?: number;
  workingDeadline?: import('./workflowDeadline').WorkflowObservationClock;
  /** Server-hosted Sessions offer their own reply wake instead of a Machine subscription. */
  observeThroughHomeReplyWait?: boolean;
  workflowDeliveryMachineId?: string;
  /** Physical cancellation custody is independent of original reply publication. */
  observeReply?: boolean;
  /** Same-invocation Session target already authorized by the caller. */
  resolvedSessionTarget?: ResolvedSessionTransportTarget;
  onResolvedSessionTarget?: (target: ResolvedSessionTransportTarget) => void;
  beforeInputObservation?: () => Promise<void>;
  onInputMaterialized?: (acceptedAtMs: number) => Promise<number | void>;
  onObservedWorkflowTurn?: (turnId: string) => void;
  onAttentionRequired?: (attention: SessionInputAttention) => Promise<void>;
  signal?: AbortSignal;
}>): Promise<WaitForSessionInputReplyResult> {
  const { workingDeadline } = params;
  const signal = workingDeadline
    ? params.signal ? AbortSignal.any([params.signal, workingDeadline.signal]) : workingDeadline.signal
    : params.signal;
  const timedOut = () => !params.signal?.aborted && workingDeadline?.expired();
  const timeout = { ok: false, code: 'session_reply_timeout' } as const;
  const signedStart = params.resolvedSessionTarget?.accountEncryptionCurrentness === null;
  if (signedStart && workingDeadline && params.timeoutAfterInputMs !== undefined) {
    // The held Home wait can precede the signed input's materialization observation.
    workingDeadline.arm(Date.now() + params.timeoutAfterInputMs);
  }
  const observation: SessionInputResultObservationV1 = params.snapshotAtMs !== undefined
    ? { kind: 'snapshot', atMs: params.snapshotAtMs }
    : workingDeadline ? { kind: 'no_deadline' }
    : params.deadlineMs === undefined
    ? params.timeoutAfterInputMs === undefined ? { kind: 'no_deadline' }
      : { kind: 'after_input', timeoutMs: params.timeoutAfterInputMs }
    : { kind: 'absolute_deadline', deadlineMs: params.deadlineMs };
  const enrolled = signedStart || params.workflowDeliveryMachineId ? undefined : await openEnrolledStepSession(params).catch((error: unknown) => {
    if (timedOut()) return undefined;
    throw error;
  });
  if (timedOut()) return timeout;
  if (enrolled && !enrolled.ok) return { ok: false, code: 'session_not_found' };
  const resolvedSessionTarget = enrolled?.target ?? params.resolvedSessionTarget;
  const onInputMaterialized = params.onInputMaterialized;
  const observed = await waitForSessionInputResult({
    credentials: params.credentials,
    idOrPrefix: params.sessionId,
    localId: params.localId,
    ...(params.workflowDeliveryMachineId ? { workflowDeliveryMachineId: params.workflowDeliveryMachineId, scope: 'user' as const } : {}),
    observeReply: params.observeReply !== false && !params.workflowDeliveryMachineId,
    followSuccessor: params.followSuccessor === true,
    observePublisherLoss: params.observeReply !== false
      && (params.snapshotAtMs === undefined || params.observePublisherLoss === true),
    includeFirstAssistantText: true,
    includeStartupFailureMessage: true,
    ...(params.observeThroughHomeReplyWait ? { observeThroughHomeReplyWait: true,
      ...(resolvedSessionTarget?.accountEncryptionCurrentness !== null ? { reconnectAfterHeldReply: true } : {}) } : {}),
    observation,
    ...(resolvedSessionTarget ? { resolvedSessionTarget } : {}),
    ...(resolvedSessionTarget?.accountEncryptionCurrentness === null ? { throughSignedStart: true as const,
      ...(params.originalInputLocalId !== undefined ? { originalInputLocalId: params.originalInputLocalId } : {}) } : {}),
    ...(params.onResolvedSessionTarget ? { onResolvedSessionTarget: params.onResolvedSessionTarget } : {}),
    ...(params.beforeInputObservation ? { beforeInputObservation: params.beforeInputObservation } : {}),
    ...(onInputMaterialized ? { onInputMaterialized: async (acceptedAtMs: number) => {
      const expiresAt = await onInputMaterialized(acceptedAtMs);
      // The Workflow's abort signal tracks the live budget across attention changes.
      return workingDeadline ? undefined : expiresAt;
    } } : {}),
    ...(params.onObservedWorkflowTurn ? { onObservedWorkflowTurn: params.onObservedWorkflowTurn } : {}),
    ...(params.onAttentionRequired ? { onAttentionRequired: params.onAttentionRequired } : {}),
    ...(signal ? { signal } : {}),
  }).catch((error: unknown) => {
    if (timedOut()) return timeout;
    throw error;
  });
  if (timedOut() && (!observed.ok || observed.result.kind === 'pending')) return timeout;
  if (!observed.ok || !observed.startupFailureMessage) return observed;
  const { result, startupFailureMessage } = observed;
  const carryStartupReason = (issue: SessionRuntimeIssueV1 | undefined): SessionRuntimeIssueV1 | undefined =>
    issue?.failureCause?.failureReason === 'unclassified_provider_error'
      ? { ...issue, failureCause: { ...issue.failureCause, providerErrorMessage: startupFailureMessage } } : issue;
  if (result.kind === 'failed') {
    return { ...observed, result: { ...result, runtimeIssueV1: carryStartupReason(result.runtimeIssueV1) } };
  }
  if (result.kind === 'fulfilled' && result.outcome.kind === 'failed') {
    return { ...observed, replyOutcome: observed.replyOutcome ?? result.outcome, result: { ...result, outcome: {
      ...result.outcome, runtimeIssueV1: carryStartupReason(result.outcome.runtimeIssueV1),
    } } };
  }
  return observed;
}
