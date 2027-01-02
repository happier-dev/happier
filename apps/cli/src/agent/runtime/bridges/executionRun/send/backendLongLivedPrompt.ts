import type { NotifyExecutionRunPublicStateUpdate } from '../publicState';
import { randomUUID } from 'node:crypto';
import { stopExecutionRunTurnForReplacement, waitForPublishedExecutionRunTurn } from '../pending/retainedExecutionRunInputDelivery';

import type {
  ExecutionRunResultContractV1,
  SessionInputCausalPermissionAuthorityV1,
} from '@happier-dev/protocol';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';

import type { ACPProvider } from '@/api/session/sessionMessageTypes';
import type { ExecutionRunState } from '../executionRunTypes';
import type { ExecutionRunBackendController, ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import {
  appendExecutionRunControllerHostBarrier,
  readExecutionRunControllerHostBarrier,
  raceExecutionRunControllerFailure,
  throwIfExecutionRunControllerFailed,
} from '@/agent/executionRuns/controllers/failureSignal';
import type { FinishExecutionRun } from '../executionRunFinishRun';
import { dispatchExecutionRunInput } from '../takeExecutionRunInput';
import type { ExecutionRunEnsureFailureDetails, ExecutionRunEnsureResult } from '../ensureExecutionRun';
import { createRunSteerUnavailable, isAbortLikeError, normalizeExecutionRunSendDelivery, readExactInFlightRunInputRefusal, resolveInFlightDeliveryAction } from '../turnDelivery';
import {
  bindExecutionRunInputPermissionStore,
  createStandaloneExecutionRunPermissionStore,
  type ExecutionRunPermissionRequestStore,
} from '../executionRunPermissionResponseTarget';
import type { AgentStateResponseTargetHandler } from '@/agent/permissions/agentStateRequestStore';
import { resolveExecutionRunIntentProfile, resolveExecutionRunIntentProfileFromCatalog, type ExecutionRunProfileContributionCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import type { ExecutionRunTranscriptPublisher } from '../executionRunTranscriptPublisher';
import { detachedExecutionRunAnswerId, isExecutionRunTranscriptCustodyError } from '../executionRunTranscriptPublisher';
import { isExecutionRunControllerCurrent, settleExecutionRunController } from '../settleExecutionRunController';
import { createExecutionRunDiagnosticError, createExecutionRunRefusedToolDiagnostic, ExecutionRunTurnCancelledError, projectExecutionRunError, readExecutionRunRefusedTool } from '../errors';
import { buildExecutionRunResultContractPrompt } from '@happier-dev/protocol/execution/runs/resultContract';
import { projectExecutionRunWorkflowInputAcceptance, projectExecutionRunWorkflowTurnStart, type ExecutionRunWorkflowObservationSink } from '../executionRunWorkflowObservation';
import { createExactTurnUsageAccumulator } from '@/usage/exactTurnUsage';
import { publishExecutionRunTurn } from '../publishExecutionRunTurn';
import type { ReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { readRuntimeTurnFailureAlreadySurfacedEvent } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { resolveExecutionRunInputAuthority } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { projectExecutionRunInputTurn, readExecutionRunInputOccurrenceId } from '../runOccurrenceWitness';
import { readExecutionRunTurnResult, readUnfinishedExecutionRunTurnResult } from '../turnResult';
import { logger } from '@/ui/logger';
import type { createDirectCredentialWithdrawalError } from '@/session/services/sessionTeamCredentialLaunchError';

type ExecutionRunSendRefusal = { ok: false; errorCode: string; error: string }
  & { details?: ExecutionRunEnsureFailureDetails }
  & Pick<NonNullable<ExecutionRunState['error']>, 'failureCause' | 'runtimeIssueV1'>;
type ExecutionRunSendResult = { ok: true } | ExecutionRunSendRefusal;
export type ExecutionRunSendAdmission = { ok: true } | (ExecutionRunSendRefusal & {
  reopen?: () => Promise<{ ok: true; controller: ExecutionRunBackendController } | ExecutionRunSendRefusal>;
});

type SendBackendLongLivedRunArgs = Readonly<{
  runId: string;
  reviewComments?: ReviewRunCommentService;
  params: Readonly<{
    message: string;
    signal?: AbortSignal;
    resume?: boolean;
    delivery?: unknown;
    localInputId?: string;
    resultContract?: ExecutionRunResultContractV1;
    structuredInput?: import('@happier-dev/protocol').HappierStructuredInputV1;
    causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
    actionRequestId?: string;
    actionRequestAttributionV1?: import('@happier-dev/protocol/actions/actionRequestAttributionV1').ActionRequestAttributionV1;
    effectiveCallerPermissionMode?: string;
    senderLimits?: import('../executionRunHostRuntime').ExecutionRunNativeInputContext['senderLimits'];
    workflowObservationSink?: ExecutionRunWorkflowObservationSink;
  }>;
  publishInput?: (fallbackId?: string) => Promise<void>;
  interruptedInputIds?: readonly string[];
  runs: Map<string, ExecutionRunState>;
  controllers: Map<string, ExecutionRunController>;
  ensureForInput?: () => Promise<ExecutionRunEnsureResult>;
  readRetainedInputRefusal?: (inputId: string | undefined) => Extract<ExecutionRunSendResult, { ok: false }> | undefined;
  settleInputRefusal?: (
    controller: ExecutionRunBackendController,
    error: ReturnType<typeof projectExecutionRunError>,
    retryable: boolean,
  ) => Promise<void>;
  maxTurns: number | null;
  getNowMs: () => number;
  finishRun: FinishExecutionRun;
  sendAcp: ExecutionRunTranscriptPublisher;
  parentProvider: ACPProvider;
  permissionRequestStore?: ExecutionRunPermissionRequestStore;
  handlePermissionResponseTarget?: AgentStateResponseTargetHandler;
  writeActivityMarker: (runId: string, nowMs: number, opts?: Readonly<{ force?: boolean; resumed?: boolean }>) => Promise<void>;
  retainAnswer?: (answerBarrier: Promise<void>) => Promise<void>;
  onPublicStateUpdated?: NotifyExecutionRunPublicStateUpdate;
  profileCatalog?: ExecutionRunProfileContributionCatalog;
  authorizeProviderEffect?: () => Promise<ExecutionRunSendAdmission>;
  /** Only for a Run on a directly shared model: the refusal of its next turn once that sharing was withdrawn. */
  readAccessWithdrawal?: () => Promise<ReturnType<typeof createDirectCredentialWithdrawalError> | null>;
}>;

export async function sendBackendLongLivedRun(args: SendBackendLongLivedRunArgs): Promise<ExecutionRunSendResult> {
  let settleAdmission: (() => void) | undefined;
  try {
    return await sendBackendLongLivedRunInput(args, settle => { settleAdmission = settle; });
  } finally {
    settleAdmission?.();
  }
}

async function sendBackendLongLivedRunInput(
  args: SendBackendLongLivedRunArgs,
  registerAdmissionCleanup: (settle: () => void) => void,
): Promise<ExecutionRunSendResult> {
  const failureContext = { runId: args.runId,
    requestId: args.params.actionRequestId ?? args.params.actionRequestAttributionV1?.requestRef };
  const admittedController = args.controllers.get(args.runId) ?? null;
  if (
    !args.ensureForInput
    && admittedController?.kind === 'backend'
    && !admittedController.runtimeId
    && admittedController.provisioningPromise
  ) {
    await admittedController.provisioningPromise;
  }
  let admittedRun = args.runs.get(args.runId);
  if (!admittedRun) return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
  if (admittedRun.sessionId === null) {
    const authority = resolveExecutionRunInputAuthority({ permissionMode: admittedRun.permissionMode,
      ...(Object.hasOwn(args.params, 'causalPermissionAuthority') ? { causalPermissionAuthority: args.params.causalPermissionAuthority } : {}),
      ...(args.params.effectiveCallerPermissionMode !== undefined ? { effectiveCallerPermissionMode: args.params.effectiveCallerPermissionMode } : {}),
    });
    if (!authority.ok) return authority;
    args = { ...args, params: { ...args.params, causalPermissionAuthority: authority.causalPermissionAuthority,
      effectiveCallerPermissionMode: authority.effectiveCallerPermissionMode } };
  }
  let delivery = normalizeExecutionRunSendDelivery(args.params.delivery);
  if (admittedRun.runClass !== 'long_lived' || admittedRun.intent === 'voice_agent') {
    return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not supported' };
  }

  const reopeningForInput = admittedRun.status !== 'running';
  let liveController = args.controllers.get(args.runId);
  if (reopeningForInput || liveController?.kind !== 'backend' || !liveController.runtimeId) {
    if (!args.ensureForInput) return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
    const ensured = await args.ensureForInput();
    if (!ensured.ok) return ensured;
    admittedRun = args.runs.get(args.runId);
    liveController = args.controllers.get(args.runId);
    if (!admittedRun || admittedRun.status !== 'running' || liveController?.kind !== 'backend' || !liveController.runtimeId) {
      return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
    }
  }
  let ctrl2 = liveController;
  if (ctrl2.cancelled) return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
  if (ctrl2.delegatedTurn) return { ok: false, errorCode: 'execution_run_busy', error: 'Run is busy' };
  if (ctrl2.initialPendingInputAdmission) {
    const admissionBarrier = ctrl2.initialPendingInputAdmission;
    // Unconfirmed is a note on the first message, not a reason to hold this one back.
    await admissionBarrier;
    if (
      ctrl2.cancelled
      || args.controllers.get(args.runId) !== ctrl2
      || args.runs.get(args.runId)?.status !== 'running'
    ) {
      return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
    }
    if (ctrl2.initialPendingInputAdmission === admissionBarrier) {
      ctrl2.initialPendingInputAdmission = undefined;
    }
  }

  const publishInputTurns = (error?: ExecutionRunState['error']): void => {
    if (!ctrl2.inputTurnOccurrenceId) return;
    const currentRun = args.runs.get(args.runId);
    if (!currentRun) return;
    const activeTurn = ctrl2.detachedReport?.turn ?? ctrl2.currentInputTurn;
    args.runs.set(args.runId, {
      ...currentRun,
      ...(error ? { error } : {}),
      inputTurns: {
        occurrenceId: ctrl2.inputTurnOccurrenceId,
        ...(activeTurn ? { current: projectExecutionRunInputTurn(activeTurn) } : {}),
        ...(ctrl2.lastInputTurn ? { last: projectExecutionRunInputTurn(ctrl2.lastInputTurn) } : {}),
      },
    });
    args.onPublicStateUpdated?.(args.runId);
  };

  const readRetiredRefusal = (): Extract<ExecutionRunSendResult, { ok: false }> | null => {
    const currentRun = args.runs.get(args.runId);
    if (!ctrl2.cancelled && args.controllers.get(args.runId) === ctrl2 && currentRun?.status === 'running') return null;
    const error = currentRun?.error;
    return error ? { ok: false, errorCode: error.code, error: error.message ?? error.code,
      ...(error.failureCause ? { failureCause: error.failureCause } : {}) }
      : { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
  };

  const { causalPermissionAuthority, actionRequestAttributionV1, effectiveCallerPermissionMode, senderLimits } = args.params;
  const inputContext = causalPermissionAuthority || actionRequestAttributionV1 || senderLimits || effectiveCallerPermissionMode !== undefined
    ? { ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}),
        ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
        ...(senderLimits ? { senderLimits } : {}),
        ...(effectiveCallerPermissionMode !== undefined ? { effectiveCallerPermissionMode } : {}) }
    : undefined;
  const dispatchTarget = { runs: args.runs, runId: args.runId };
  const arrivedDuringTurn = ctrl2.turnInFlight || ctrl2.detachedReport !== undefined;
  let releaseWaitingInput: (() => void) | undefined;
  const submittedInputId = args.params.localInputId?.trim();
  if (args.params.delivery === 'prompt' && submittedInputId && args.readRetainedInputRefusal) {
    const retained = args.readRetainedInputRefusal(submittedInputId);
    if (retained) return retained;
    const interventions = ctrl2.admittedLiveInterventions;
    // The calling send waits for the turn; keep its exact ID in the same queue
    // the bounded loop uses until this send hands it to the active turn.
    releaseWaitingInput = () => {
      const index = interventions.indexOf(waitingInput);
      if (index >= 0) interventions.splice(index, 1);
    };
    const waitingInput = {
      message: args.params.message,
      delivery,
      localInputId: submittedInputId,
      resolve: releaseWaitingInput,
      reject: releaseWaitingInput,
    };
    interventions.push(waitingInput);
  }
  let inputAdmission = Promise.withResolvers<void>();
  const settleInputAdmission = () => {
    if (ctrl2.directTurnAdmission?.settled === inputAdmission.promise) ctrl2.directTurnAdmission = undefined;
    inputAdmission.resolve();
  };
  registerAdmissionCleanup(() => {
    releaseWaitingInput?.();
    settleInputAdmission();
  });
  let transportSignal = args.params.signal;
  const waitUntilReady = (settled: Promise<void>) =>
    raceWithAbort(Promise.race([settled, ctrl2.terminalPromise]), transportSignal);
  const busy = { ok: false as const, errorCode: 'execution_run_busy', error: 'Run is busy' };
  const cancelled = { ok: false as const, errorCode: 'cancelled', error: 'Execution run send cancelled' };
  let readAccessWithdrawal = args.readAccessWithdrawal;
  let providerAdmission: ExecutionRunSendAdmission | undefined;
  while (true) {
    const active = ctrl2.turnInFlight || ctrl2.detachedReport !== undefined;
    const admission = ctrl2.directTurnAdmission;
    const action = resolveInFlightDeliveryAction({ delivery, hasSteer: typeof ctrl2.backend.steerInput === 'function' });
    // Right before this message gets its own turn, and before it stops the one that runs. A steer joins that one.
    if (readAccessWithdrawal && !admission && (!active || action === 'cancel_and_send')) {
      const withdrawn = await readAccessWithdrawal();
      readAccessWithdrawal = undefined;
      if (withdrawn) return { ok: false, errorCode: withdrawn.code, error: withdrawn.message, failureCause: withdrawn.failureCause.actionCause };
      const retired = readRetiredRefusal();
      if (retired) return retired;
      continue;
    }
    const waitingOnAdmission = admission?.settled === inputAdmission.promise ? undefined : admission;
    if (!waitingOnAdmission && (!active || action !== 'wait') && !providerAdmission && args.authorizeProviderEffect) {
      // Only ask when this input can act. After an await, the turn may have changed.
      providerAdmission = await args.authorizeProviderEffect();
      if (providerAdmission.ok === false && !providerAdmission.reopen) return providerAdmission;
      const retired = readRetiredRefusal();
      if (retired || ctrl2.delegatedTurn) return retired ?? busy;
      continue;
    }
    if (!active && !waitingOnAdmission) break;
    if (args.params.delivery !== 'prompt') {
      const exactRefusal = readExactInFlightRunInputRefusal(args.params);
      if (exactRefusal) return exactRefusal;
    }
    if (ctrl2.turnCancelReason === 'outcome_unknown') return busy;
    const activeEpoch = ctrl2.turnEpoch;
    if (waitingOnAdmission) {
      try {
        await waitUntilReady(waitingOnAdmission.settled);
      } catch {
        return cancelled;
      }
      const retired = readRetiredRefusal();
      if (retired) return retired;
      providerAdmission = undefined;
      continue;
    }
    const directCompletion = ctrl2.directTurnCompletion;
    const report = ctrl2.detachedReport;
    const activeTurn = report?.turn ?? ctrl2.currentInputTurn;
    const completion = report?.publication ?? (directCompletion?.epoch === activeEpoch ? directCompletion.settled : undefined);
    const publishInput = args.publishInput;
    if (transportSignal?.aborted) return cancelled;
    if (providerAdmission?.ok === false && action !== 'wait') {
      return { ok: false, errorCode: providerAdmission.errorCode, error: providerAdmission.error };
    }
    if (action === 'steer_unavailable') {
      const { code, message } = projectExecutionRunError(createRunSteerUnavailable(), failureContext);
      return { ok: false, errorCode: code, error: message };
    }
    if (action === 'steer') {
      try {
        const result = await dispatchExecutionRunInput({
          ...dispatchTarget,
          backend: ctrl2.backend,
          operation: 'steerInput',
          ...(publishInput ? { publishInput: () => publishInput() } : {}),
          runtimeId: ctrl2.runtimeId!,
          input: {
            text: args.params.message,
            ...(args.params.structuredInput ? { structuredInput: normalizeStrictJsonValue(args.params.structuredInput) } : {}),
          },
          context: inputContext,
        });
        if (result.status === 'admitted') {
          await args.writeActivityMarker(args.runId, args.getNowMs(), { force: true }).catch(() => {});
          return { ok: true };
        }
        // The Agent can refuse a steer for this turn. Host preparation would refuse the same input again.
        if (delivery === 'steer' || result.inputResolutionFailed || !completion) {
          const error = projectExecutionRunError(createExecutionRunDiagnosticError(
            result.diagnostic, args.getNowMs(), admittedRun.backendId,
          ), { ...failureContext, inputRejected: true });
          return { ok: false, errorCode: error.code, error: error.message,
            ...(error.failureCause ? { failureCause: error.failureCause } : {}) };
        }
        delivery = 'prompt';
      } catch (e) {
        await args.writeActivityMarker(args.runId, args.getNowMs(), { force: true }).catch(() => {});
        // Once the provider steer has been invoked, a thrown error cannot prove
        // whether the provider applied it. Keep the existing turn exclusive so a
        // second steer cannot overlap or duplicate the first one.
        ctrl2.turnCancelReason = 'outcome_unknown';
        ctrl2.turnCancelEpoch = ctrl2.turnEpoch;
        const { failureCause } = projectExecutionRunError(e, failureContext);
        return {
          ok: false,
          ...(failureCause ? { failureCause } : {}),
          errorCode: 'execution_run_send_outcome_unknown',
          error: 'The steer may have been accepted before the provider response failed',
        };
      }
    }

    if (!completion) return busy;
    const interrupt = action === 'cancel_and_send';
    try {
      if (interrupt) {
        transportSignal = undefined;
        ctrl2.turnCancelReason = 'steer';
        ctrl2.turnCancelEpoch = activeEpoch;
        ctrl2.directTurnAdmission = { epoch: activeEpoch, settled: inputAdmission.promise };
        await stopExecutionRunTurnForReplacement(ctrl2, ctrl2.runtimeId!,
          activeTurn?.turnId ?? ctrl2.lastInputTurn?.turnId, report?.publication, report !== undefined);
      }
      await waitUntilReady(completion);
    } catch (cause) {
      if (transportSignal?.aborted) return cancelled;
      const error = projectExecutionRunError(cause, failureContext);
      return { ok: false, errorCode: error.code, error: error.message,
        ...(error.failureCause ? { failureCause: error.failureCause } : {}) };
    } finally {
      if (interrupt && ctrl2.turnCancelEpoch === activeEpoch && ctrl2.turnCancelReason === 'steer') {
        ctrl2.turnCancelEpoch = null;
        ctrl2.turnCancelReason = null;
      }
    }
    const retired = readRetiredRefusal();
    if (retired || (!report && ctrl2.turnInFlight && ctrl2.turnEpoch === activeEpoch) || (interrupt && ctrl2.turnEpoch !== activeEpoch)) {
      return retired ?? busy;
    }
    providerAdmission = undefined;
  }

  if (transportSignal?.aborted || (typeof args.maxTurns === 'number' && ctrl2.turnCount >= args.maxTurns)) {
    if (transportSignal?.aborted) return cancelled;
    return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Turn limit exceeded' };
  }

  const retiredBeforeDispatch = readRetiredRefusal();
  if (retiredBeforeDispatch) return retiredBeforeDispatch;
  if (providerAdmission?.ok === false && providerAdmission.reopen) {
    settleInputAdmission();
    const reopened = await providerAdmission.reopen();
    if (!reopened.ok) return reopened;
    ctrl2 = reopened.controller;
    inputAdmission = Promise.withResolvers<void>();
    const retired = readRetiredRefusal();
    if (retired) return retired;
    if (transportSignal?.aborted) return cancelled;
    if (!ctrl2.runtimeId || ctrl2.turnInFlight || ctrl2.detachedReport || ctrl2.directTurnAdmission || ctrl2.delegatedTurn) return busy;
    const resumedRun = args.runs.get(args.runId);
    if (!resumedRun) return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
    admittedRun = resumedRun;
  }

  if (args.params.delivery === 'prompt') {
    releaseWaitingInput?.();
    const retained = args.readRetainedInputRefusal?.(submittedInputId);
    if (retained) return retained;
  }

  const run = admittedRun;
  const profileCatalog = ctrl2.profileCatalog ?? args.profileCatalog;
  const thisEpoch = ctrl2.turnEpoch + 1;
  const turnId = `${args.runId}-turn-${thisEpoch}`;
  const permissionRequestStore = args.permissionRequestStore ?? (run.sessionId === null
    && !ctrl2.workflowRunId && args.handlePermissionResponseTarget
    ? ctrl2.standalonePermissionRequestStore ??= createStandaloneExecutionRunPermissionStore(args.runId)
    : undefined);
  // Saved Task settlement needs the turn witness even when Start supplied no input ID.
  const trackInput = arrivedDuringTurn || run.settleSavedTask !== undefined;
  const publishInput = args.publishInput;
  const nativeInputId = submittedInputId || (ctrl2.backend.subscribeRuntimeEvents || permissionRequestStore || run.settleSavedTask
    ? randomUUID() : null);
  const localInputId = submittedInputId || (trackInput ? nativeInputId : null);
  const previousTurnId = ctrl2.lastInputTurn?.turnId;
  const previousInputTurns = args.runs.get(args.runId)?.inputTurns;
  const releaseTurnInteraction = (): void => {
    const binding = ctrl2.currentInputPermissionRequestStore;
    if (binding?.turnId !== turnId) return;
    // The standalone Run owns native child approvals across foreground inputs.
    if (binding.store === ctrl2.standalonePermissionRequestStore) return;
    ctrl2.currentInputPermissionRequestStore = undefined;
    binding.releaseResponseTarget();
  };
  const clearWorkflowObservation = (): void => {
    if (localInputId && ctrl2.workflowObservation?.localInputId === localInputId) {
      ctrl2.workflowObservation = undefined;
    }
  };
  ctrl2.turnEpoch = thisEpoch;
  ctrl2.turnInFlight = true;
  ctrl2.directTurnAdmission = { epoch: thisEpoch, settled: inputAdmission.promise };
  ctrl2.buffer = '';
  ctrl2.turnResultContract = args.params.resultContract;
  ctrl2.sidechainStreamBuffer = '';
  ctrl2.sidechainStreamKey = '';
  if (localInputId) {
    ctrl2.inputTurnOccurrenceId ??= ctrl2.controllerOccurrenceId;
    ctrl2.currentInputTurn = {
      turnId,
      inputIds: [...new Set([...(args.interruptedInputIds ?? []), localInputId])],
      state: 'active',
    };
    if (args.params.workflowObservationSink) {
      ctrl2.workflowObservation = {
        workflowRunId: args.params.workflowObservationSink.workflowRunId,
        localInputId,
        sink: args.params.workflowObservationSink,
        usage: createExactTurnUsageAccumulator(),
      };
    }
  }
  if (nativeInputId && permissionRequestStore && args.handlePermissionResponseTarget) {
    const pending = ctrl2.currentInputPermissionRequestStore;
    const isProvisionedInput = pending?.turnId === undefined && pending?.localInputId === nativeInputId
      && pending.store === permissionRequestStore;
    const isStandaloneRegistration = pending?.store === permissionRequestStore
      && permissionRequestStore === ctrl2.standalonePermissionRequestStore;
    if (pending && (isProvisionedInput || isStandaloneRegistration)) {
      ctrl2.currentInputPermissionRequestStore = { ...pending, localInputId: nativeInputId, turnId };
    } else {
      pending?.releaseResponseTarget();
      bindExecutionRunInputPermissionStore(ctrl2, { localInputId: nativeInputId, turnId, store: permissionRequestStore },
        args.handlePermissionResponseTarget);
    }
  }
  if (localInputId) publishInputTurns();

  ctrl2.turnCount += 1;
  // Persist the cumulative turn count so resuming cannot reset enforcement (for example maxTurns).
  const runAfterTurn = args.runs.get(args.runId);
  if (runAfterTurn) {
    args.runs.set(args.runId, { ...runAfterTurn, turnCount: ctrl2.turnCount });
  }
  if (!localInputId) args.onPublicStateUpdated?.(args.runId);
  // One effectful provider send only. A thrown error after invocation does not prove the
  // provider rejected the prompt, so replaying it here could execute the same input twice.
  const observedInputFailure: { current?: Readonly<{ kind: 'input-rejected'; cause: Error; retryable: boolean } | { kind: 'input-custody-unknown'; cause: Error }> } = {};
  const unsubscribeInputObservation = nativeInputId
    ? ctrl2.backend.subscribeRuntimeEvents?.((event) => {
      if (event.kind === 'input-accepted') {
        if (localInputId && event.inputIds.includes(localInputId)) {
          projectExecutionRunWorkflowInputAcceptance(ctrl2, args.runId, event,
            args.runs.get(args.runId)?.launch?.connectedServicesRegistration?.connectedServiceSelectionsEnv);
        }
      } else if (event.kind === 'turn-start') {
        projectExecutionRunWorkflowTurnStart(ctrl2, args.runId, event);
      } else if ((event.kind === 'input-rejected' || event.kind === 'input-custody-unknown')
        && event.inputIds.includes(nativeInputId)) {
        const cause = createExecutionRunDiagnosticError(
          event.kind === 'input-rejected' ? event.diagnostic : event.issue, event.emittedAtMs, run.backendId,
        );
        observedInputFailure.current = event.kind === 'input-rejected'
          ? { kind: event.kind, cause, retryable: event.retryable }
          : { kind: event.kind, cause };
      }
    }) : undefined;
  const runtimeLifetime = ctrl2.backend.getRuntimeLifetimeSignal();
  const releaseInputObservation = () => {
    unsubscribeInputObservation?.();
    runtimeLifetime.removeEventListener('abort', releaseInputObservation);
  };
  if (unsubscribeInputObservation) {
    if (runtimeLifetime.aborted) releaseInputObservation();
    else runtimeLifetime.addEventListener('abort', releaseInputObservation, { once: true });
  }
  let providerSendInvoked = false;
  const sendPromise = Promise.resolve().then(async () => {
    const resultPrompt = buildExecutionRunResultContractPrompt(args.params.resultContract);
    const profile = profileCatalog ? resolveExecutionRunIntentProfileFromCatalog(profileCatalog,
      run.intent, run.profileId, run.profileSourceCustody) : resolveExecutionRunIntentProfile(run.intent);
    if (submittedInputId) await profile.onBeforeRetainedInput?.({ start: run, localId: submittedInputId });
    const initialContext = ctrl2.turnCount === 1 ? profile.buildInitialInputContext?.({ start: run, structuredMeta: run.structuredMeta }) : '';
    const text = [initialContext, args.params.message, resultPrompt].filter(Boolean).join('\n\n');
    const outputSchema = profile.buildNativeOutputSchema?.(run);
    providerSendInvoked = true;
    return await dispatchExecutionRunInput({
      ...dispatchTarget,
      backend: ctrl2.backend,
      operation: 'deliverInput',
      ...(publishInput ? {
        publishInput: () => publishInput(nativeInputId ?? `${ctrl2.controllerOccurrenceId}:${turnId}`),
      } : {}),
      runtimeId: ctrl2.runtimeId!,
      input: {
        text,
        ...(outputSchema ? { outputSchema } : {}),
        ...(args.params.structuredInput ? { structuredInput: normalizeStrictJsonValue(args.params.structuredInput) } : {}),
      },
      context: nativeInputId || args.params.resultContract
        ? { ...inputContext, ...(nativeInputId ? { localId: nativeInputId, turnId } : {}),
            ...(args.params.resultContract ? { resultContract: args.params.resultContract } : {}) }
        : inputContext,
    });
  });

  const answerStored = Promise.withResolvers<void>();
  const finishFailedRun = async (error: ReturnType<typeof projectExecutionRunError>) => {
    const message = error.message;
    const finishedAtMs = args.getNowMs();
    await args.finishRun(
      args.runId,
      { status: 'failed', summary: message, finishedAtMs, error },
      {
        output: {
          status: 'failed',
          summary: message,
          runId: run.runId,
          callId: run.callId,
          sidechainId: run.sidechainId,
          finishedAtMs,
          startedAtMs: run.startedAtMs,
          error,
        },
        isError: true,
      },
    );
  };

  const retireController = async () => {
    await settleExecutionRunController({ runId: args.runId, controller: ctrl2, controllers: args.controllers });
    args.onPublicStateUpdated?.(args.runId);
  };

  const runCompletionLoop = async (): Promise<void> => {
    let answerBarrier: Promise<void> | undefined;
    /** The Run stays working until the ended turn's answer is stored. */
    const endTurnOnceAnswerIsStored = () => {
      ctrl2.turnInFlight = false;
      ctrl2.initialInputPending = false;
      answerBarrier = appendExecutionRunControllerHostBarrier(ctrl2, answerStored.promise, () => {
        if (isExecutionRunControllerCurrent({ runId: args.runId, controller: ctrl2, controllers: args.controllers })) {
          args.onPublicStateUpdated?.(args.runId);
        }
      });
      ctrl2.pendingHostBarrier = answerBarrier;
    };
    const admitNextInput = async ({ instructions, localId }: Readonly<{ instructions: string; localId: string }>) => {
      // The next turn starts behind this answer.
      answerBarrier = undefined;
      answerStored.resolve();
      const { actionRequestAttributionV1, workPermissionAuthority } = args.runs.get(args.runId)?.launch ?? {};
      const causalPermissionAuthority = workPermissionAuthority ?? args.params.causalPermissionAuthority;
      const result = await sendBackendLongLivedRun({ ...args,
        params: { message: instructions, localInputId: localId, ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
          ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}),
          ...(args.params.effectiveCallerPermissionMode !== undefined ? { effectiveCallerPermissionMode: args.params.effectiveCallerPermissionMode } : {}) },
      });
      return result.ok ? { status: 'accepted' as const } : {
        status: result.errorCode === 'execution_run_send_outcome_unknown' ? 'outcomeUnknown' as const : 'rejected' as const,
        code: result.errorCode, message: result.error,
      };
    };
    try {
      const notice = await waitForPublishedExecutionRunTurn(ctrl2);

      if (ctrl2.turnEpoch === thisEpoch) {
        endTurnOnceAnswerIsStored();
        if (
          ctrl2.turnCancelReason === 'outcome_unknown'
          && ctrl2.turnCancelEpoch === thisEpoch
        ) {
          ctrl2.turnCancelReason = null;
          ctrl2.turnCancelEpoch = null;
        }
      }
      await ctrl2.streamWriter?.flushAll({ reason: 'turn-end' });
      // Stop owns the terminal result once it cancels this controller. Runtime
      // disposal may release its completion waiter without an error.
      if (ctrl2.cancelled) return;

      const rawText = ctrl2.buffer.trim();
      const answered = readExecutionRunTurnResult(rawText, args.params.resultContract);
      // A retained Session already observed this exact input under its native
      // turn id. Keep that identity and its committed answer when adding the
      // direct caller's result, rather than creating a second host turn.
      const observedTurn = ctrl2.lastInputTurn?.turnId !== previousTurnId
        && (!localInputId || ctrl2.lastInputTurn?.inputIds.includes(localInputId))
        ? ctrl2.lastInputTurn : undefined;
      const openTurn = ctrl2.currentInputTurn;
      const acceptedTurn = localInputId && openTurn?.inputIds.includes(localInputId) ? openTurn : undefined;
      const completedTurnId = observedTurn?.turnId ?? acceptedTurn?.turnId ?? turnId;
      const consumedWorkflowImageCount = acceptedTurn?.consumedWorkflowImageCount;
      releaseTurnInteraction();
      if (localInputId) {
        const error = (observedTurn?.state === 'failed' ? observedTurn.error : undefined) ?? answered.error;
        ctrl2.lastInputTurn = {
          ...observedTurn,
          turnId: completedTurnId,
          inputIds: acceptedTurn?.inputIds ?? observedTurn?.inputIds ?? [localInputId],
          state: error ? 'failed' : 'completed',
          ...(!error && consumedWorkflowImageCount !== undefined ? { consumedWorkflowImageCount } : {}),
          ...(error ? { error } : {
            ...(notice ? { error: notice } : {}),
            ...(answered.result ? { result: answered.result } : {}),
          }),
        };
        ctrl2.currentInputTurn = undefined;
        clearWorkflowObservation();
        publishInputTurns();
      }
      const structuredPublished = await publishExecutionRunTurn({
        runId: args.runId, turnId: completedTurnId, rawText, resultContract: args.params.resultContract,
        finishedAtMs: args.getNowMs(), controller: ctrl2,
        controllers: args.controllers, runs: args.runs, profileCatalog: args.profileCatalog,
        sendAcp: args.sendAcp, parentProvider: args.parentProvider,
        reviewComments: args.reviewComments,
        onPublicStateUpdated: args.onPublicStateUpdated, admitNextInput,
      });
      const streamed =
        Boolean(ctrl2.streamWriter) && ctrl2.sidechainStreamBuffer.trim().length > 0;
      // The retained Session may have written this turn's answer already.
      if (!structuredPublished && !streamed && !observedTurn?.committedResultLocalId && rawText.length > 0) {
        const localId = run.sessionId === null
          ? detachedExecutionRunAnswerId(nativeInputId ?? undefined, readExecutionRunInputOccurrenceId(ctrl2), completedTurnId)
          : randomUUID();
        // The retained Session may finish this turn later. It finds the answer noted here and doesn't write it again.
        const completedTurn = ctrl2.lastInputTurn;
        const openTurn = ctrl2.currentInputTurn;
        if (localInputId && completedTurn?.turnId === completedTurnId && completedTurn.inputIds.includes(localInputId)) {
          ctrl2.lastInputTurn = { ...completedTurn, committedResultLocalId: localId };
        } else if (nativeInputId && openTurn?.inputIds.includes(nativeInputId)) {
          ctrl2.currentInputTurn = { ...openTurn, committedResultLocalId: localId };
        }
        await args.sendAcp(args.parentProvider, { type: 'message', message: rawText, sidechainId: run.sidechainId }, { localId });
      }
    } catch (e) {
      if (ctrl2.cancelled) return;
      const refusedTool = readExecutionRunRefusedTool(e);
      const failedTurn = readRuntimeTurnFailureAlreadySurfacedEvent(e);
      const replacing = ctrl2.turnCancelEpoch === thisEpoch && ctrl2.turnCancelReason === 'steer';
      // These end the turn, not the conversation.
      const replacedTurnFailed = replacing && failedTurn?.turnId === turnId;
      const turnDiagnostic = refusedTool ? createExecutionRunRefusedToolDiagnostic(refusedTool)
        : replacedTurnFailed || failedTurn?.diagnostic.code === 'agent_context_window_exceeded' ? failedTurn?.diagnostic : undefined;
      if (turnDiagnostic && ctrl2.turnEpoch === thisEpoch) {
        endTurnOnceAnswerIsStored();
        releaseTurnInteraction();
        if (localInputId && ctrl2.currentInputTurn) {
          ctrl2.lastInputTurn = { ...ctrl2.currentInputTurn, state: 'failed', error: projectExecutionRunError(e, failureContext),
            ...readUnfinishedExecutionRunTurnResult(ctrl2.buffer) };
          ctrl2.currentInputTurn = undefined;
          clearWorkflowObservation();
          publishInputTurns();
        }
        if (await publishExecutionRunTurn({ runId: args.runId, turnId: failedTurn?.turnId ?? turnId, rawText: ctrl2.buffer,
          diagnostic: turnDiagnostic, resultContract: args.params.resultContract, finishedAtMs: args.getNowMs(), controller: ctrl2,
          controllers: args.controllers, runs: args.runs, profileCatalog: args.profileCatalog,
          sendAcp: args.sendAcp, parentProvider: args.parentProvider,
          reviewComments: args.reviewComments,
          onPublicStateUpdated: args.onPublicStateUpdated, admitNextInput,
        }) || refusedTool || replacedTurnFailed) return;
        answerBarrier = undefined;
        answerStored.resolve();
      }
      if (e instanceof ExecutionRunTurnCancelledError ? e.outcome !== 'failed' || replacing : isAbortLikeError(e)) {
        if (
          ctrl2.turnCancelReason === 'outcome_unknown'
          && ctrl2.turnCancelEpoch === thisEpoch
        ) {
          // The effectful send and its completion observer both ended ambiguously.
          // Keep this exact turn's custody for the existing terminal, liveness, or
          // explicit stop owner; accepting another input could duplicate the effect.
          await ctrl2.streamWriter?.flushAll({ reason: 'abort', interruptedReason: 'abort' });
          return;
        }
        // Long-lived runs are interactive: if a turn is cancelled/aborted, keep the run alive so
        // callers can retry or continue steering without losing the entire execution run.
        await ctrl2.streamWriter?.flushAll({ reason: 'abort', interruptedReason: replacing ? 'steer' : 'abort' });
        if (ctrl2.turnEpoch === thisEpoch) {
          ctrl2.turnInFlight = false;
          releaseTurnInteraction();
          if (localInputId && ctrl2.currentInputTurn?.turnId === turnId) {
            ctrl2.lastInputTurn = { ...ctrl2.currentInputTurn, state: 'cancelled',
              ...(ctrl2.personStopTurnId === turnId ? { stoppedByPerson: true as const } : {}),
              ...readUnfinishedExecutionRunTurnResult(ctrl2.buffer) };
            ctrl2.currentInputTurn = undefined;
            clearWorkflowObservation();
            publishInputTurns();
          }
        }
        // Best-effort: clear steer markers if they were associated with this epoch.
        if (ctrl2.turnCancelReason === 'steer' && ctrl2.turnCancelEpoch === thisEpoch) {
          ctrl2.turnCancelReason = null;
          ctrl2.turnCancelEpoch = null;
        }
        return;
      }

      const observedFailure = observedInputFailure.current;
      const custodyUnknown = observedFailure?.kind === 'input-custody-unknown';
      const projected = projectExecutionRunError(custodyUnknown ? observedFailure.cause : e, failureContext);
      const error = custodyUnknown ? { ...projected, code: 'execution_run_send_outcome_unknown' } : projected;
      const message = error.message;
      if (ctrl2.turnEpoch === thisEpoch) ctrl2.turnInFlight = false;
      releaseTurnInteraction();
      if (localInputId && ctrl2.currentInputTurn) {
        ctrl2.lastInputTurn = { ...ctrl2.currentInputTurn, state: 'failed', error, ...readUnfinishedExecutionRunTurnResult(ctrl2.buffer) };
        ctrl2.currentInputTurn = undefined;
        clearWorkflowObservation();
        // Exact-input waiters settle on this publication, before finishRun's
        // asynchronous terminal work. Publish the classified cause with it.
        publishInputTurns(error);
      }
      await ctrl2.streamWriter?.flushAll({ reason: 'abort', interruptedReason: message });
      let shouldSettleController = true;
      try {
        await finishFailedRun(error);
      } catch (finishError) {
        // Completion is detached after the send ACK. finishRun has already made this typed
        // failure observable in run state, so there is no waiting caller to reject. An error
        // before that canonical transition remains exceptional and preserves the controller.
        const terminalRun = args.runs.get(args.runId);
        if (!isExecutionRunTranscriptCustodyError(finishError) && terminalRun?.status === 'running') {
          shouldSettleController = false;
          throw finishError;
        }
      } finally {
        if (shouldSettleController) {
          await retireController();
        }
      }
    } finally {
      const current = isExecutionRunControllerCurrent({ runId: args.runId, controller: ctrl2, controllers: args.controllers })
        && ctrl2.turnEpoch === thisEpoch;
      const barrier = current && args.retainAnswer ? answerBarrier : undefined;
      if (barrier) await args.retainAnswer?.(barrier);
      answerStored.resolve();
      releaseInputObservation();
      if (!barrier) {
        if (current && !ctrl2.turnInFlight) args.onPublicStateUpdated?.(args.runId);
        await args.writeActivityMarker(args.runId, args.getNowMs(), { force: true }).catch(() => {});
      }
    }
  };

  const rejectInput = async (cause: Error, retryable: boolean) => {
    releaseInputObservation();
    const error = projectExecutionRunError(cause, { ...failureContext, inputRejected: true });
    if (ctrl2.turnEpoch === thisEpoch
      && isExecutionRunControllerCurrent({ runId: args.runId, controller: ctrl2, controllers: args.controllers })) {
      ctrl2.turnInFlight = false;
      ctrl2.turnCount -= 1;
      releaseTurnInteraction();
      if (localInputId) {
        ctrl2.currentInputTurn = undefined;
        clearWorkflowObservation();
      }
      const currentRun = args.runs.get(args.runId);
      const restorePreviousTurns = localInputId && ctrl2.lastInputTurn?.turnId === previousTurnId && !ctrl2.detachedReport;
      if (currentRun) args.runs.set(args.runId, { ...currentRun, turnCount: ctrl2.turnCount,
        ...(restorePreviousTurns ? { inputTurns: previousInputTurns } : {}) });
      if (localInputId && !restorePreviousTurns) publishInputTurns();
      else args.onPublicStateUpdated?.(args.runId);
      try {
        await args.settleInputRefusal?.(ctrl2, error, retryable);
      } catch (finishError) {
        logger.warn('[Execution RUN] Could not publish input refusal', {
          runId: args.runId, errorCode: projectExecutionRunError(finishError, failureContext).code,
        });
      }
    }
    return { ok: false as const, errorCode: error.code, error: error.message,
      ...(error.failureCause ? { failureCause: error.failureCause } : {}),
      ...(error.runtimeIssueV1 ? { runtimeIssueV1: error.runtimeIssueV1 } : {}) };
  };

  const observeTurnCompletion = () => {
    const settled = runCompletionLoop();
    const completion = { epoch: thisEpoch, settled: answerStored.promise };
    if (ctrl2.backend.waitForTurnCompletion) ctrl2.directTurnCompletion = completion;
    // Send acknowledges admission. A later replacement can join the same completion.
    void settled.catch((cause) => {
      logger.warn('[Execution RUN] Direct turn completion failed', {
        runId: args.runId, errorCode: projectExecutionRunError(cause, failureContext).code,
      });
    }).finally(() => {
      if (ctrl2.directTurnCompletion === completion) ctrl2.directTurnCompletion = undefined;
    });
  };

  const reportUnknownSend = async (cause: unknown) => {
    await args.writeActivityMarker(args.runId, args.getNowMs(), { force: true }).catch(() => {});
    if (ctrl2.turnEpoch === thisEpoch) {
      ctrl2.turnCancelReason = 'outcome_unknown';
      ctrl2.turnCancelEpoch = thisEpoch;
    }
    // Only an actual completion observer may release ambiguous provider custody. A
    // backend without one stays busy until its existing terminal/liveness/stop path settles it.
    if (ctrl2.backend.waitForTurnCompletion) observeTurnCompletion();
    const { failureCause } = projectExecutionRunError(cause, failureContext);
    return {
      ok: false as const,
      ...(failureCause ? { failureCause } : {}),
      errorCode: 'execution_run_send_outcome_unknown',
      error: isAbortLikeError(cause)
        ? 'The prompt may have been accepted before the provider cancelled the request'
        : 'The prompt may have been accepted before the provider response failed',
    };
  };

  // Long-lived send should ACK quickly so UIs can steer/interrupt without timing out.
  // Completion is handled asynchronously; output is streamed via onMessage and flushed
  // to the sidechain once the backend signals the turn has completed.
  try {
    const admission = await raceExecutionRunControllerFailure(ctrl2, sendPromise);
    const observedFailure = observedInputFailure.current;
    if (observedFailure?.kind === 'input-rejected') return await rejectInput(observedFailure.cause, observedFailure.retryable);
    if (observedFailure?.kind === 'input-custody-unknown') return await reportUnknownSend(observedFailure.cause);
    if (admission.status !== 'admitted') {
      return await rejectInput(createExecutionRunDiagnosticError(admission.diagnostic, args.getNowMs(), run.backendId), admission.retryable);
    }
    // Direct detached delivery owns native admission instead of the Session Pending subscriber.
    if (localInputId && ctrl2.pendingHostInput === localInputId) ctrl2.pendingHostInput = undefined;
    const initialHostBarrier = readExecutionRunControllerHostBarrier(ctrl2);
    if (initialHostBarrier) {
      await initialHostBarrier;
    }
    throwIfExecutionRunControllerFailed(ctrl2);
    // Attach completion handlers before any other awaited work to avoid unhandled rejections when
    // backends signal cancellation/completion on a near-zero timer.
    observeTurnCompletion();
    settleInputAdmission();
    // Best-effort: record explicit user activity immediately so machine-level dashboards can
    // surface active long-lived runs even if model output streams are throttled.
    await args.writeActivityMarker(args.runId, args.getNowMs(), { force: true }).catch(() => {});
  } catch (e) {
    const observedFailure = observedInputFailure.current;
    if (observedFailure?.kind === 'input-rejected') return await rejectInput(observedFailure.cause, observedFailure.retryable);
    if (providerSendInvoked || observedFailure || isAbortLikeError(e)) {
      return await reportUnknownSend(observedFailure?.cause ?? e);
    }

    await args.writeActivityMarker(args.runId, args.getNowMs(), { force: true }).catch(() => {});
    const error = projectExecutionRunError(e, failureContext);
    try {
      await finishFailedRun(error);
    } finally {
      await retireController();
    }
    return { ok: false, errorCode: error.code, error: error.message,
      ...(error.failureCause ? { failureCause: error.failureCause } : {}) };
  }

  return { ok: true };
}
