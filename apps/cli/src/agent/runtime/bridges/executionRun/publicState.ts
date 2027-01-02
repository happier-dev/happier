import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewRoundAddressV1';
import { EXECUTION_RUN_TOOL_REFUSED, ExecutionRunPublicStateSchema, ExecutionRunSessionUpdateStateSchema, type ExecutionRunSessionUpdateState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { projectExecutionRunRequestedConfiguration, projectExecutionRunResolvedSelection } from '@happier-dev/protocol/execution/runs/requestedConfiguration';
import { projectSharedActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ExecutionRunInputTurnV1, ExecutionRunLaunchOrigin, ExecutionRunPublicState } from '@happier-dev/protocol';
import type { ExecutionRunBackendController, ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import type { ExecutionRunState } from './executionRunTypes';
import { resolveExecutionRunLifecycle } from './resolveExecutionRunLifecycle';
import { readChosenTeamCredentialModel } from './resolveExecutionRunResumeBackendOptions';
import { readRetryableSavedReviewWorkCwd } from './reviewSavedWork';

export type ExecutionRunPublicStateUpdateOptions =
  | Readonly<{ alreadyRetained: true }>
  | Readonly<{ transcriptSettled: ExecutionRunBackendController }>;

export type NotifyExecutionRunPublicStateUpdate = (runId: string, options?: ExecutionRunPublicStateUpdateOptions) => void;

export function readBackendExecutionRunTurnInFlight(controller: ExecutionRunBackendController): boolean | undefined {
  return controller.runtimeId ? controller.turnInFlight || controller.detachedReport !== undefined || controller.initialInputPending === true
    || controller.hostWorkPending === true || Boolean(controller.pendingHostInput) : undefined;
}

export function hasRestingExecutionRunInputTurn(inputTurns: ExecutionRunState['inputTurns']): boolean {
  const last = inputTurns?.last;
  if (inputTurns?.current || !last) return false;
  if (last.state === 'failed') {
    // These failures settle the answer while leaving the conversation open.
    return last.error?.code === EXECUTION_RUN_TOOL_REFUSED || last.error?.code === 'agent_context_window_exceeded';
  }
  return last.state === 'completed' || last.state === 'cancelled';
}

export function readExecutionRunTurnInFlight(
  run: ExecutionRunState,
  controller: ExecutionRunController | null,
  voiceTurnInFlight?: boolean,
): boolean | undefined {
  if (controller?.kind === 'backend') {
    // A child Run owns a borrowed turn. The parent holds the native conversation
    // and its input lock; it is not also doing the child's work.
    if (controller.delegatedTurn) return false;
    return readBackendExecutionRunTurnInFlight(controller);
  }
  if (controller?.kind === 'voice_agent') return voiceTurnInFlight;
  if (run.status === 'running' && run.runClass === 'long_lived' && hasRestingExecutionRunInputTurn(run.inputTurns)) return false;
  return undefined;
}

export function readExecutionRunUsageLimitWait(
  run: Pick<ExecutionRunState, 'status' | 'usageLimitRecovery'>,
  controller?: ExecutionRunController | null,
): ExecutionRunPublicState['usageLimitRecovery'] {
  if (run.status !== 'running') return undefined;
  if (controller?.kind === 'backend') return controller.recoveryWait?.visible?.display;
  return run.usageLimitRecovery;
}

export function isExecutionRunWaitingForUsageLimit(
  run: Pick<ExecutionRunState, 'status' | 'usageLimitRecovery'>,
  controller?: ExecutionRunController | null,
): boolean {
  return run.status === 'running' && (controller?.kind === 'backend'
    ? controller.recoveryWait !== undefined
    : run.usageLimitRecovery !== undefined);
}

export function projectExecutionRunPublicLaunchOrigin(run: ExecutionRunState): ExecutionRunLaunchOrigin | undefined {
  const origin = run.launch?.launchOrigin;
  if (!origin || !('startedBy' in origin)) return origin;
  const { startedBy: _privateStarter, ...publicOrigin } = origin;
  return publicOrigin;
}

/** The option under which an Agent offers its speed. */
const SPEED_OPTION_ID = 'service_tier';

function readRequestedSpeed(overrides: NonNullable<ExecutionRunState['launch']>['sessionConfigOptionOverrides']): string {
  const speed = overrides?.overrides[SPEED_OPTION_ID]?.value;
  return typeof speed === 'string' && speed.trim() ? speed.trim() : 'not_set';
}

/** The same owner projection serves retained readers and live controller reads. */
export function projectExecutionRunPublicState(
  run: ExecutionRunState,
  controller: ExecutionRunController | null = null,
  voiceTurnInFlight?: boolean,
): ExecutionRunPublicState {
  const turnInFlight = readExecutionRunTurnInFlight(run, controller, voiceTurnInFlight);
  const usageLimitRecovery = readExecutionRunUsageLimitWait(run, controller);
  const requestedConfiguration = projectExecutionRunRequestedConfiguration({
    modelId: run.launch?.modelSelection?.modelId ?? run.launch?.modelId,
    sessionConfigOptionOverrides: run.launch?.sessionConfigOptionOverrides,
    effortOptionId: run.effortOptionId,
  });
  const resolvedSelection = projectExecutionRunResolvedSelection({
    source: run.launch?.selectionSource,
    modelId: run.launch?.modelId,
    modelSelection: run.launch?.modelSelection,
    ...readChosenTeamCredentialModel(run.launch),
    connectedServices: run.launch?.connectedServicesSelection,
  });
  const sideQuestionMeta = run.intent === 'side_question' && run.structuredMeta?.kind === 'side_question.v1'
    ? readRecord(run.structuredMeta.payload)
    : undefined;
  const contextMode = ExecutionRunPublicStateSchema.shape.sideQuestionContextMode.safeParse(sideQuestionMeta?.contextMode);
  const effectiveModel = ExecutionRunPublicStateSchema.shape.sideQuestionEffectiveModelId.safeParse(
    run.intent === 'side_question' ? run.effectiveEngine?.modelId ?? sideQuestionMeta?.modelId : undefined,
  );
  const startedByAccountId = run.sessionId ? run.personStarterAccountId : undefined;
  const launchOrigin = projectExecutionRunPublicLaunchOrigin(run);
  const reviewRound = run.intent === 'review'
    ? ReviewRoundBindingV1Schema.safeParse(readRecord(run.intentInput)?.reviewRound).data : undefined;
  return ExecutionRunPublicStateSchema.parse({
    runId: run.runId, callId: run.callId, sidechainId: run.sidechainId, intent: run.intent,
    ...(reviewRound ? { reviewRound } : {}),
    ...(run.originWorkflowRunId ? { originWorkflowRunId: run.originWorkflowRunId } : {}),
    ...(run.workflowOwnsRunFailure ? { workflowOwnsRunFailure: run.workflowOwnsRunFailure } : {}),
    ...(startedByAccountId ? { startedByAccountId } : {}),
    backendTarget: run.backendTarget, ...(run.display ? { display: run.display } : {}),
    ...(launchOrigin ? { launchOrigin } : {}),
    ...(run.launch?.workspace ? { workspace: run.launch.workspace } : {}),
    ...(run.profileId ? { profileId: run.profileId } : {}),
    ...(run.profileSourceCustody ? { profileSourceCustody: run.profileSourceCustody } : {}),
    ...(requestedConfiguration ? { requestedConfiguration } : {}),
    ...(run.launch ? { requestedSpeed: readRequestedSpeed(run.launch.sessionConfigOptionOverrides) } : {}),
    ...(run.effectiveSpeed ? { effectiveSpeed: run.effectiveSpeed } : {}),
    ...(resolvedSelection ? { resolvedSelection } : {}),
    ...(run.startContentOmissions ? { startContentOmissions: run.startContentOmissions } : {}),
    ...(run.signIn ? { signIn: run.signIn.map(({ label }) => ({ label })) } : {}),
    ...(run.connectedServicesDefaultWarning ? { connectedServicesDefaultWarning: run.connectedServicesDefaultWarning } : {}),
    ...(run.promoted === undefined ? {} : { promoted: run.promoted }),
    ...(contextMode.success && contextMode.data !== undefined ? { sideQuestionContextMode: contextMode.data } : {}),
    ...(effectiveModel.success && effectiveModel.data !== undefined ? { sideQuestionEffectiveModelId: effectiveModel.data } : {}),
    permissionMode: run.permissionMode, retentionPolicy: run.retentionPolicy, runClass: run.runClass, ioMode: run.ioMode,
    approvalProfileId: run.approvalProfileId ?? null,
    status: run.status, lifecycle: resolveExecutionRunLifecycle(run, controller).projection,
    ...(run.intent === 'review' && run.launch?.reviewChoicesReceipt
      ? { reviewChoicesReceipt: run.launch.reviewChoicesReceipt } : {}),
    ...(readRetryableSavedReviewWorkCwd(run) ? { reviewSavedWorkAvailable: true } : {}),
    ...(run.status === 'running' && controller?.kind === 'backend' && controller.reviewProgress
      ? { reviewProgress: controller.reviewProgress } : {}),
    ...(run.inputTurns ? { inputTurns: run.inputTurns } : {}),
    ...(usageLimitRecovery ? { usageLimitRecovery } : {}),
    ...(typeof turnInFlight === 'boolean' ? { turnInFlight } : {}),
    // A one-shot Run that keeps its one answer offers no message box, however capable its Agent is.
    ...(controller?.kind === 'backend' && controller.backend.interaction && (run.runClass !== 'bounded' || run.status !== 'running' || controller.boundedInput)
      ? { interaction: controller.backend.interaction } : {}),
    ...(run.voiceAgentConfig?.transcript ? { transcript: run.voiceAgentConfig.transcript } : {}),
    ...(run.voiceAgentConfig?.voicePolicy ? { voicePolicy: run.voiceAgentConfig.voicePolicy } : {}),
    startedAtMs: run.startedAtMs, ...(run.resumeHandle ? { resumeHandle: run.resumeHandle } : {}),
    ...(run.finishedAtMs !== undefined ? { finishedAtMs: run.finishedAtMs } : {}), ...(run.error ? { error: run.error } : {}),
  });
}

type RunError = NonNullable<ExecutionRunPublicState['error']>;

function projectSharedRunProviderError(
  { connectedAccountTarget: _privateTarget, failureCause, ...shared }: NonNullable<RunError['providerError']>,
): NonNullable<RunError['providerError']> {
  const cause = projectSharedActionFailureCauseV1(failureCause);
  return { ...shared, ...(cause ? { failureCause: cause } : {}) };
}

export function projectSharedRunError(error: RunError): RunError {
  const { providerError, failureCause, runtimeIssueV1, ...shared } = error;
  const failure = projectSharedActionFailureCauseV1(failureCause);
  const issue = runtimeIssueV1?.source === 'auth_error'
    ? projectSessionRuntimeIssueForRecipientV1(runtimeIssueV1, false) : runtimeIssueV1;
  const issueCause = projectSharedActionFailureCauseV1(issue?.failureCause?.actionCause);
  return {
    ...shared,
    ...(providerError && { providerError: projectSharedRunProviderError(providerError) }),
    ...(failure && { failureCause: failure }),
    ...(issue && { runtimeIssueV1: issue.failureCause
      ? { ...issue, failureCause: { ...issue.failureCause, actionCause: issueCause } } : issue }),
  };
}

/** A shared Session may show why a Run stopped; its starter can also see which account was refused. */
export function projectExecutionRunStateForRequester(
  run: ExecutionRunState,
  state: ExecutionRunPublicState,
  requesterAccountId: string | undefined,
): ExecutionRunPublicState {
  const starter = run.personStarterAccountId ?? run.requesterWorkAttributionV1?.accountId ?? run.admittedAccountId;
  if (requesterAccountId && requesterAccountId === starter) return state;
  const { inputTurns, error } = state;
  const current = inputTurns?.current;
  const last = inputTurns?.last;
  return { ...state,
    ...(state.reviewRound && { reviewRound: undefined }),
    ...(error && { error: projectSharedRunError(error) }),
    ...(inputTurns && { inputTurns: { ...inputTurns,
      ...(current?.error && { current: { ...current, error: projectSharedRunError(current.error) } }),
      ...(last?.error && { last: { ...last, error: projectSharedRunError(last.error) } }),
    } }),
  };
}

/**
 * What Get and Wait answer for a Run, whether its Session still runs or only its retained record is left.
 * Run output leaves its computer only through this read; its writers already redacted registered secrets
 * (publishExecutionRunTurn, finishExecutionRun, exact-input turns).
 */
export async function projectExecutionRunGetResponse(
  run: ExecutionRunState,
  request: Readonly<{
    includeStructured?: boolean;
    includeLatestToolResult?: boolean;
    includeStartEnvironmentReceipt?: boolean;
    requesterAccountId?: string;
    observedInputTurn?: Readonly<{ occurrenceId: string; turn: ExecutionRunInputTurnV1 }> | null;
  }>,
  owner: Readonly<{
    projectPublicState: (run: ExecutionRunState) => ExecutionRunPublicState;
    projectReviewFindings: (run: ExecutionRunState) => Promise<ReviewFindingsV2 | null>;
  }>,
) {
  const includeStructured = request.includeStructured === true;
  const reviewFindings = includeStructured ? await owner.projectReviewFindings(run) : null;
  const structuredMeta = includeStructured ? run.structuredMeta ?? null : null;
  const usage = run.workflowUsage?.current();
  const state = owner.projectPublicState(run);
  const observed = request.observedInputTurn;
  const current = state.inputTurns?.occurrenceId === observed?.occurrenceId ? state.inputTurns?.current : undefined;
  const projected = projectExecutionRunStateForRequester(run, observed
    ? { ...state, inputTurns: { occurrenceId: observed.occurrenceId, ...(current ? { current } : {}), last: observed.turn } }
    : state, request.requesterAccountId);
  const receipt = run.launch?.startEnvironment?.receipt;
  return {
    run: projected,
    ...(run.terminalOccurrenceId ? { terminalOccurrenceId: run.terminalOccurrenceId } : {}),
    ...(request.includeStartEnvironmentReceipt && receipt
      && (projected.lifecycle?.state === 'recoverable' || projected.lifecycle?.state === 'recoverable_with_input')
      ? { startEnvironmentReceipt: receipt } : {}),
    ...(Object.hasOwn(run, 'latestToolResult') && request.includeLatestToolResult !== false
      ? { latestToolResult: run.latestToolResult ?? null } : {}),
    ...(structuredMeta !== null ? { structuredMeta } : {}),
    ...(reviewFindings !== null ? { reviewFindings } : {}),
    ...(usage ? { usage } : {}),
  };
}

function projectInputTurnWitness({ result: _result, error: _error, stoppedByPerson: _stopped, ...witness }: ExecutionRunInputTurnV1) {
  return witness;
}

/** Clear Session socket frames use the Protocol owner's non-content error projection. */
export function projectExecutionRunSessionUpdateState(run: ExecutionRunPublicState): ExecutionRunSessionUpdateState {
  const { inputTurns, error, attention, workspace: _workspace, profileId: _profileId, profileSourceCustody: _profileSourceCustody, display: _display, voicePolicy: _voicePolicy,
    resultRecipientSessionId: _resultRecipientSessionId, resultOutstanding: _resultOutstanding, resultReturnedAt: _resultReturnedAt,
    resultHostMachineId: _resultHostMachineId, reviewRound: _reviewRound, ...state } = run;
  return { ...state,
    ...(error ? { error: ExecutionRunSessionUpdateStateSchema.shape.error.parse(error) } : {}),
    ...(attention ? { attention: ExecutionRunSessionUpdateStateSchema.shape.attention.parse(attention) } : {}),
    ...(inputTurns ? { inputTurns: {
      occurrenceId: inputTurns.occurrenceId,
      ...(inputTurns.current ? { current: projectInputTurnWitness(inputTurns.current) } : {}),
      ...(inputTurns.last ? { last: projectInputTurnWitness(inputTurns.last) } : {}),
    } } : {}) };
}
