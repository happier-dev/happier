import { randomUUID } from 'node:crypto';

import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { EXECUTION_RUN_COMPLETION_SUMMARY_MAX_LENGTH } from '@happier-dev/protocol/execution/runs/completionInputV1';
import { readExecutionRunStartedByV1 } from '@happier-dev/protocol/execution/runs/startRequest';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';

import { withRunShellGuidance } from '../profileStart';
import {
  resolveExecutionRunIntentProfile,
  resolveExecutionRunIntentProfileFromCatalog,
  type ExecutionRunProfileContributionCatalog,
} from '@/agent/executionRuns/profiles/intentRegistry';
import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import type { ExecutionRunManagerStartParams } from '../executionRunTypes';
import type { ExecutionRunState } from '../executionRunTypes';
import type { ExecutionRunController, ExecutionRunBackendController, ExecutionRunLiveIntervention } from '@/agent/executionRuns/controllers/types';
import { beginExecutionRunTurn } from '@/agent/executionRuns/controllers/beginTurn';
import {
  readExecutionRunControllerHostBarrier,
  readExecutionRunControllerHeldChildTerminal,
  raceExecutionRunControllerFailure,
  throwIfExecutionRunControllerFailed,
} from '@/agent/executionRuns/controllers/failureSignal';
import type { FinishExecutionRun } from '../executionRunFinishRun';
import { createRunSteerUnavailable, resolveInFlightDeliveryAction } from '../turnDelivery';
import { resolveExecutionRunRuntimeBackendId } from '../backendTargets';
import {
  createExecutionRunCodedError,
  createExecutionRunDiagnosticError,
  createExecutionRunTimeoutError,
  ExecutionRunTurnCancelledError,
  isExecutionRunTimeoutError,
  projectExecutionRunError,
  type ExecutionRunTimeoutError,
} from '../errors';
import { logger } from '@/ui/logger';
import { isCommittedTranscriptAdmissionSatisfied } from '@happier-dev/agent-session-host/transcriptPort';
import { createExecutionRunTranscriptCustodyError, awaitHomeUntilExecutionRunEnds, endExecutionRunHomeDeliveryWait, readExecutionRunAnswerAdmission, projectSideQuestionTranscriptMeta, type ExecutionRunTranscriptPublisher } from '../executionRunTranscriptPublisher';
import { cancelExecutionRunController, isExecutionRunControllerCurrent, settleExecutionRunController } from '../settleExecutionRunController';
import type { ExecutionRunError, ExecutionRunTurnResultV1, JsonValue } from '@happier-dev/protocol';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { AgentSessionInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { isRecordOutput, redactTerminalProse } from '../finishExecutionRun';
import { readExecutionRunWorkflowReviewContext, writesOwnReviewResult } from '../materializeReviewFindings';
import { dispatchExecutionRunInput } from '../takeExecutionRunInput';
import type { ExecutionRunHostInputResult, ExecutionRunNativeInputContext } from '../executionRunHostRuntime';
import { projectExecutionRunInputTurn } from '../runOccurrenceWitness';
import { readExecutionRunTurnResult, readUnfinishedExecutionRunTurnResult, buildExecutionRunTurnResult } from '../turnResult';
import { buildExecutionRunResultContractPrompt } from '@happier-dev/protocol/execution/runs/resultContract';
import { readRuntimeTurnFailureAlreadySurfacedEvent } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { createExecutionRunSidechainStreamText } from '../sidechainStreamText';
import { stopExecutionRunTurnForReplacement, waitForPublishedExecutionRunTurn } from '../pending/retainedExecutionRunInputDelivery';

/** A settled format failure can carry the Agent's own short prose instead of a generic retry hint. */
function readUnreadableRunReply(text: string): string | undefined {
  const maxLength = EXECUTION_RUN_COMPLETION_SUMMARY_MAX_LENGTH;
  if (!text || /^(?:\{|\[|```(?:json\b|\s*(?:\{|\[)))/i.test(text)) return undefined;
  return redactBugReportSensitiveText(redactTranscriptSecrets(text)).slice(0, maxLength).trim() || undefined;
}

export async function executeBoundedBackendRun(args: Readonly<{
  runId: string;
  callId: string;
  sidechainId: string;
  startedAtMs: number;
  interruptedInputIds?: readonly string[];
  params: ExecutionRunManagerStartParams;
  profileCatalog?: ExecutionRunProfileContributionCatalog;
  controllers: Map<string, ExecutionRunController>;
  runs?: Map<string, ExecutionRunState>;
  /** The Account this computer is signed in with. */
  installedAccountId?: string;
  sendAcp: ExecutionRunTranscriptPublisher;
  parentProvider: ACPProvider;
  getNowMs: () => number;
  boundedTimeoutMs: number | null;
  finishRun: FinishExecutionRun;
  onPublicStateUpdated?: (runId: string) => void;
  waitForStateChange?: (signal: AbortSignal) => Promise<void>;
  /** This Run takes further messages: connects it to its Session's queue before the first turn. */
  attachFollowUpInput?: () => void;
  publishPersonStop?: (turnId: string, finishedAtMs: number) => Promise<void>;
  /** Answers the sender whose input this turn took, once the host knows the turn's own answer. */
  publishInputReply?: (reply: Readonly<{
    turnId: string;
    finishedAtMs: number;
    result: { kind: 'failed' } | { kind: 'cancelled' } | { kind: 'terminal_no_result' } | { kind: 'streamed'; localId: string; awaitsHome?: true }
      | { kind: 'message'; text: string; meta?: Readonly<Record<string, unknown>> };
  }>) => Promise<void>;
  /** What Home's receipt lets the sender of the first input choose. */
  initialSenderLimits?: ExecutionRunNativeInputContext['senderLimits'];
  /** Admission result for a caller that recovered this bounded Run together with its next input. */
  initialInputAdmission?: Readonly<{
    resolve: () => void;
    reject: (error: Error) => void;
    checkpointInputWork: () => Promise<void>;
    requestLocalId?: string;
  }>;
}>): Promise<void> {
  const { runId, callId, sidechainId, startedAtMs, params } = args;
  const requestLocalId = args.initialInputAdmission
    ? args.initialInputAdmission.requestLocalId
    : readExecutionRunStartedByV1(params)?.requestLocalId;
  const profile = args.profileCatalog
    ? resolveExecutionRunIntentProfileFromCatalog(
        args.profileCatalog,
        params.intent,
        params.profileId,
        params.profileSourceCustody,
      )
    : resolveExecutionRunIntentProfile(params.intent);
  const shouldMaterializeInTranscript = params.sessionId !== null
    && profile.transcriptMaterialization !== 'none';
  const ctrl = args.controllers.get(runId);
  if (!ctrl) return;
  if (ctrl.kind !== 'backend') return;
  const backendCtrl = ctrl as ExecutionRunBackendController;
  let terminalFailure: Error | undefined;
  let initialInputAdmissionSettled = false;
  const resolveInitialInputAdmission = (): void => {
    if (initialInputAdmissionSettled) return;
    initialInputAdmissionSettled = true;
    args.initialInputAdmission?.resolve();
  };
  const rejectInitialInputAdmission = (error: Error): void => {
    if (initialInputAdmissionSettled) return;
    initialInputAdmissionSettled = true;
    args.initialInputAdmission?.reject(error);
  };

  function publishExactInputTurns(): void {
    const run = args.runs?.get(runId);
    const { inputTurnOccurrenceId, currentInputTurn, lastInputTurn } = backendCtrl;
    if (run && inputTurnOccurrenceId) {
      args.runs!.set(runId, {
        ...run,
        inputTurns: {
          occurrenceId: inputTurnOccurrenceId,
          ...(currentInputTurn ? { current: projectExecutionRunInputTurn(currentInputTurn) } : {}),
          ...(lastInputTurn ? { last: projectExecutionRunInputTurn(lastInputTurn) } : {}),
        },
      });
    }
    args.onPublicStateUpdated?.(runId);
  }

  try {
    if (!backendCtrl.runtimeId) {
      throw new Error('Execution-run session not ready');
    }

    const start = {
      sessionId: params.sessionId,
      runId,
      callId,
      sidechainId,
      intent: params.intent,
      backendId: resolveExecutionRunRuntimeBackendId(params.backendTarget),
      backendTarget: params.backendTarget,
      instructions: params.instructions ?? '',
      sideQuestionReplaySeed: params.sideQuestionReplaySeed,
      intentInput: params.intentInput,
      ...(params.resultContract ? { resultContract: params.resultContract } : {}),
      permissionMode: params.permissionMode,
      retentionPolicy: params.retentionPolicy,
      runClass: params.runClass,
      ioMode: params.ioMode,
      startedAtMs,
      ...(params.structuredOutputRecovery ? { structuredOutputRecovery: params.structuredOutputRecovery } : {}),
    } as const;
    let effectiveInput: Readonly<{
      instructions: typeof start.instructions;
      structuredInput: AgentSessionInput['structuredInput'];
    }> = { instructions: start.instructions, structuredInput: params.structuredInput && normalizeStrictJsonValue(params.structuredInput) };
    const prompt = withRunShellGuidance(profile.buildPrompt(start), start.permissionMode);
    const outputSchema = profile.buildNativeOutputSchema?.(start);

    function waitForLiveIntervention(waiting: ReadonlySet<ExecutionRunLiveIntervention>): Promise<void> {
      if (backendCtrl.admittedLiveInterventions.some(candidate => !waiting.has(candidate))) return Promise.resolve();
      if (!backendCtrl.admittedLiveInterventionsSignal) {
        let resolve!: () => void;
        const promise = new Promise<void>((r) => {
          resolve = r;
        });
        backendCtrl.admittedLiveInterventionsSignal = { promise, resolve };
      }
      return backendCtrl.admittedLiveInterventionsSignal.promise;
    }

    const dispatchTarget = { runs: args.runs, runId, backend: backendCtrl.backend };

    function beginExactInputTurn(localInputId: string, turnId: string, interruptedInputIds: readonly string[] = []): void {
      backendCtrl.currentInputTurn = {
        turnId,
        inputIds: [...new Set([...interruptedInputIds, localInputId])],
        state: 'active',
      };
      publishExactInputTurns();
    }

    async function sendTurnPrompt(
      input: AgentSessionInput,
      context?: ExecutionRunNativeInputContext,
      checkpointInputWork?: () => Promise<void>,
      publishInput?: () => Promise<void>,
    ) {
      beginExecutionRunTurn(backendCtrl, context?.resultContract ?? params.resultContract);
      const result = await dispatchExecutionRunInput({
        ...dispatchTarget,
        operation: 'deliverInput',
        runtimeId: backendCtrl.runtimeId!,
        input: { ...input, ...(outputSchema ? { outputSchema } : {}) },
        context,
        ...(publishInput ? { publishInput } : {}),
        ...(checkpointInputWork ? { checkpointInputWork: async () => {
          await checkpointInputWork();
          throwIfExecutionRunControllerFailed(backendCtrl);
          if (!isExecutionRunControllerCurrent({ runId, controller: backendCtrl, controllers: args.controllers })) {
            throw createExecutionRunCodedError('execution_run_not_allowed', 'Execution run is no longer running');
          }
        } } : {}),
      });
      if (result.status === 'admitted') resolveInitialInputAdmission();
      return result;
    }

    async function waitForTurnAdmission<T>(send: Promise<T>, replacement?: ExecutionRunLiveIntervention): Promise<T> {
      const admission = raceExecutionRunControllerFailure(backendCtrl, send);
      return replacement
        ? Promise.race([admission, backendCtrl.terminalPromise.then(() => {
            throw terminalFailure ?? createExecutionRunCodedError('execution_run_not_allowed', 'Execution run is no longer running');
          })])
        : admission;
    }

    async function waitForTurnComplete(
      send?: ReturnType<typeof sendTurnPrompt>,
      replacement?: ExecutionRunLiveIntervention,
    ): Promise<ExecutionRunError | void> {
      let sendError: unknown;
      try {
        const outcome = await waitForTurnAdmission<ExecutionRunHostInputResult | undefined>(send ?? Promise.resolve(undefined), replacement);
        if (outcome && outcome.status !== 'admitted') {
          throw createExecutionRunDiagnosticError(outcome.diagnostic, args.getNowMs());
        }
      } catch (error) {
        sendError = error;
      }
      try {
        const initialHostBarrier = readExecutionRunControllerHostBarrier(backendCtrl);
        if (initialHostBarrier) await initialHostBarrier;
        if (sendError !== undefined) throw sendError;
        throwIfExecutionRunControllerFailed(backendCtrl);
        replacement?.resolve();
      } catch (error) {
        replacement?.reject(error instanceof Error ? error : new Error('Execution run replacement failed'));
        throw error;
      }
      const notice = await waitForPublishedExecutionRunTurn(backendCtrl, 'bounded');
      if (replacement?.localInputId) {
        // The attached observer records that the turn ended; this loop owns its exact result.
        const turn = backendCtrl.currentInputTurn ?? backendCtrl.lastInputTurn;
        if (!backendCtrl.cancelled && turn?.inputIds.includes(replacement.localInputId)
          && (turn.state === 'active' || turn.state === 'completed')) {
          const answer = readExecutionRunTurnResult(backendCtrl.buffer.trim(), backendCtrl.turnResultContract);
          backendCtrl.lastInputTurn = { ...turn, state: answer.error || notice ? 'failed' : 'completed',
            ...(notice ? { error: notice } : {}), ...answer };
          backendCtrl.currentInputTurn = undefined;
          publishExactInputTurns();
        }
      }
      return notice;
    }

    const allowsFollowUp = profile.permitsBoundedFollowUp?.(start) === true;

    let continuing = false;
    let completionNotice: ExecutionRunError | void = undefined;
    let streamedAnswer: Readonly<{ turnId: string; localId: string | null; awaitsHome?: true }> | undefined;
    // A recovery input belongs to the Session's queue too, so its sender is owed this Run's answer.
    let recoveredTurnOpen = backendCtrl.pendingInputAcceptance !== undefined;
    let repliedTurnId: string | null = null;
    /** The turn whose answer row was written before a further message, which the Agent may still refuse. */
    let storedAnswerEpoch: number | undefined;

    /** The ended turn whose sender is still owed an answer. */
    function readUnansweredTurnId(): string | null {
      if (!args.publishInputReply) return null;
      if (recoveredTurnOpen) return exactTurnId;
      const last = backendCtrl.lastInputTurn;
      return last?.state === 'completed' && last.turnId !== repliedTurnId && last.turnId !== exactTurnId ? last.turnId : null;
    }

    /** The recovery input's turn is this loop's own; the Session queue's delivery closes every later one. */
    function closeRecoveredInputTurn(state: 'completed' | 'cancelled'): void {
      if (recoveredTurnOpen && backendCtrl.currentInputTurn) {
        backendCtrl.lastInputTurn = { ...backendCtrl.currentInputTurn, state };
        backendCtrl.currentInputTurn = undefined;
      }
    }

    /** Another message takes the Run into its next turn, so the ended turn's sender gets that turn's own answer. */
    async function replyToEndedTurn(): Promise<void> {
      const turnId = readUnansweredTurnId();
      if (!turnId) {
        const rawText = backendCtrl.buffer.trim();
        if (!rawText || !shouldMaterializeInTranscript || hasStreamedAnswer() || storedAnswerEpoch === backendCtrl.turnEpoch) return;
        await storeAnswerRow(describeAnswer(rawText, completeAnswer(rawText, args.getNowMs())));
        storedAnswerEpoch = backendCtrl.turnEpoch;
        return;
      }
      closeRecoveredInputTurn('completed');
      keepFinishedAnswer();
      const rawText = backendCtrl.buffer.trim();
      const finishedAtMs = args.getNowMs();
      const streamed = streamedAnswer?.turnId === turnId ? streamedAnswer : null;
      const text = shouldMaterializeInTranscript && !streamed?.localId
        ? describeAnswer(rawText, completeAnswer(rawText, finishedAtMs)) : '';
      const meta = text ? projectSideQuestionTranscriptMeta(args.runs?.get(runId)) : undefined;
      await args.publishInputReply?.({ turnId, finishedAtMs, result: streamed?.localId
        ? { kind: 'streamed', localId: streamed.localId, ...(streamed.awaitsHome ? { awaitsHome: true } : {}) }
        : text ? { kind: 'message', text, ...(meta ? { meta } : {}) } : { kind: 'terminal_no_result' } });
      if (backendCtrl.homeDeliveryWait?.signal.aborted) {
        throw createExecutionRunCodedError('execution_run_not_allowed', 'Execution run is no longer running');
      }
      repliedTurnId = turnId;
      recoveredTurnOpen = false;
      // Publication owns the answer now. Until then, finishing the Run still needs this text.
      backendCtrl.buffer = '';
    }

    function completeAnswer(rawText: string, finishedAtMs: number) {
      return profile.onBoundedComplete({ start, rawText, finishedAtMs,
        ...(params.structuredOutputRecovery ? { structuredOutputRecovery: params.structuredOutputRecovery } : {}) });
    }

    function describeAnswer(rawText: string, completion: ReturnType<typeof profile.onBoundedComplete>): string {
      const prose = profile.computeSidechainStreamText?.({ fullText: rawText })?.trim() ?? '';
      if (prose) return prose;
      if (completion.status === 'succeeded' && completion.toolResultOutput === '') return '';
      const summary = String(completion.summary ?? '').trim();
      return summary || (completion.status === 'succeeded' ? 'Completed.' : 'Failed.');
    }

    function hasStreamedAnswer(): boolean {
      return Boolean(backendCtrl.streamWriter) && backendCtrl.sidechainStreamBuffer.trim().length > 0;
    }

    /** An answer no page saw growing gets its row here. */
    async function storeAnswerRow(message: string): Promise<void> {
      if (!message) return;
      const meta = projectSideQuestionTranscriptMeta(args.runs?.get(runId));
      await args.sendAcp(args.parentProvider, { type: 'message', message, sidechainId }, meta ? { meta } : undefined);
    }

    /** Ends the visible stream of a finished turn and remembers the answer it delivered. */
    async function flushEndedTurn(): Promise<void> {
      const turnId = readUnansweredTurnId();
      const admission = turnId ? readExecutionRunAnswerAdmission(backendCtrl) : undefined;
      const flushed = await backendCtrl.streamWriter?.flushAll({ reason: 'turn-end',
        ...(admission ? { admission } : {}),
      });
      if (!turnId) return;
      const answer = flushed?.segments.findLast(segment => segment.kind === 'assistant' && segment.sidechainId === sidechainId
        && segment.sawText && segment.meta?.runtimeTurnId === turnId);
      // A second look at the same turn finds nothing new to end; it keeps the answer it already delivered.
      if (!answer && streamedAnswer?.turnId === turnId) return;
      const stored = answer !== undefined && isCommittedTranscriptAdmissionSatisfied(admission,
        { persisted: answer.didDurablyFlush, delivered: answer.didDeliver });
      streamedAnswer = answer ? { turnId, localId: stored ? answer.localId : null,
        ...(stored && !answer.didDeliver ? { awaitsHome: true } : {}) } : undefined;
    }

    function hasOutstandingTurnWait(): boolean {
      return args.waitForStateChange !== undefined && (backendCtrl.recoveryWait !== undefined
        || backendCtrl.backend.readPendingPermissionRequests?.().some(request => request.holdsBoundedRun === true) === true);
    }

    /** Puts a finished answer into the Run's record before Home is asked for more, so no end of this host loses it. */
    function keepFinishedAnswer(): void {
      if (backendCtrl.finishedAnswer) return;
      const run = args.runs?.get(runId);
      if (params.intent === 'review' && (!run || !writesOwnReviewResult(run, args.installedAccountId) || readExecutionRunWorkflowReviewContext(backendCtrl).workflowRunId)) return;
      if (backendCtrl.cancelled || backendCtrl.heldChildJobs?.hasUnfinished() || hasOutstandingTurnWait()) return;
      const finishedAtMs = args.getNowMs();
      const completion = completeAnswer(backendCtrl.buffer.trim(), finishedAtMs);
      if (completion.status !== 'succeeded') return;
      const { summary, structuredMeta, toolResultOutput } = completion;
      backendCtrl.finishedAnswer = { settled: Promise.withResolvers<void>(),
        state: redactTerminalProse({ summary, structuredMeta, finishedAtMs,
          ...(completionNotice ? { error: completionNotice } : {}),
          latestToolResult: isRecordOutput(toolResultOutput) ? redactTerminalProse(toolResultOutput) : toolResultOutput }) };
      args.onPublicStateUpdated?.(runId);
    }

    /** The Run goes on, so its last answer is no longer the one it ends with. */
    function dropFinishedAnswer(): void {
      completionNotice = undefined;
      if (!backendCtrl.finishedAnswer) return;
      backendCtrl.finishedAnswer.settled.resolve();
      backendCtrl.finishedAnswer = undefined;
      args.onPublicStateUpdated?.(runId);
    }

    async function prepareNextTurn(
      input: AgentSessionInput,
      interrupted: boolean,
      keepAnswerUntilAdmission = false,
    ): Promise<AgentSessionInput> {
      if (!interrupted) {
        await flushEndedTurn();
        await replyToEndedTurn();
        if (!keepAnswerUntilAdmission) dropFinishedAnswer();
        return { ...input, text: profile.buildFollowUpPrompt?.(input.text, start) ?? input.text, ...(outputSchema ? { outputSchema } : {}) };
      }

      dropFinishedAnswer();
      await backendCtrl.streamWriter?.flushAll({ reason: 'abort', interruptedReason: 'steer' });
      if (shouldMaterializeInTranscript && !backendCtrl.streamWriter) {
        await storeAnswerRow(createExecutionRunSidechainStreamText(profile)(backendCtrl.buffer, undefined, backendCtrl.turnResultContract)?.trim() ?? '');
      }
      if (recoveredTurnOpen && exactTurnId) {
        closeRecoveredInputTurn('cancelled');
        repliedTurnId = exactTurnId;
        recoveredTurnOpen = false;
      } else if (!backendCtrl.boundedInput?.attachment && backendCtrl.currentInputTurn) {
        backendCtrl.lastInputTurn = { ...backendCtrl.currentInputTurn, state: 'cancelled',
          ...readUnfinishedExecutionRunTurnResult(backendCtrl.buffer) };
        backendCtrl.currentInputTurn = undefined;
      }
      const last = backendCtrl.lastInputTurn;
      if (last?.state === 'cancelled') {
        await args.publishInputReply?.({ turnId: last.turnId, finishedAtMs: args.getNowMs(), result: { kind: 'cancelled' } });
      }
      const update = input.text.trim();
      const instructions = update
        ? [effectiveInput.instructions, `User update:\n${update}`].filter(Boolean).join('\n\n')
        : effectiveInput.instructions;
      const structuredInput = input.structuredInput ?? effectiveInput.structuredInput;
      effectiveInput = { instructions, structuredInput };
      return {
        ...input,
        text: withRunShellGuidance(profile.buildPrompt({ ...start, instructions }), start.permissionMode),
        ...(structuredInput ? { structuredInput } : {}),
        ...(outputSchema ? { outputSchema } : {}),
      };
    }

    function startTurn(input: AgentSessionInput, managedChildJobWake?: true) {
      dropFinishedAnswer();
      backendCtrl.turnCancelReason = null;
      backendCtrl.turnCancelEpoch = null;
      const localInputId = managedChildJobWake ? `managed-job-wake:${randomUUID()}` : params.localInputId;
      // The host's own later turns go on for the person the Run belongs to by then.
      const latestWork = continuing ? args.runs?.get(runId)?.launch : undefined;
      const actionRequestAttributionV1 = latestWork?.actionRequestAttributionV1 ?? params.actionRequestAttributionV1;
      const causalPermissionAuthority = latestWork?.workPermissionAuthority ?? params.causalPermissionAuthority;
      const senderLimits = continuing ? undefined : args.initialSenderLimits;
      return sendTurnPrompt(input,
        causalPermissionAuthority || localInputId || requestLocalId || managedChildJobWake || actionRequestAttributionV1 || senderLimits
          ? { ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}),
              ...(localInputId ? { localId: localInputId } : {}),
              ...(requestLocalId ? { requestLocalId } : {}),
              ...(localInputId && !continuing && exactTurnId ? { turnId: exactTurnId } : {}),
              ...(localInputId && params.resultContract ? { resultContract: params.resultContract } : {}),
              ...(managedChildJobWake ? { managedChildJobWake } : {}),
              ...(senderLimits ? { senderLimits } : {}),
              ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}) }
          : undefined,
        continuing ? undefined : args.initialInputAdmission?.checkpointInputWork);
    }

    async function drainAttachedInput(drain: () => Promise<void>): Promise<void> {
      // A Run being ended takes no further messages.
      await raceExecutionRunControllerFailure(backendCtrl, Promise.race([
        awaitHomeUntilExecutionRunEnds(backendCtrl, drain()), backendCtrl.terminalPromise,
      ]));
    }

    async function runTurnWithLiveInterventions(input?: AgentSessionInput, managedChildJobWake?: true) {
      const sendPromptPromise = input ? startTurn(input, managedChildJobWake) : undefined;
      continuing = true;
      let turnEpoch = backendCtrl.turnEpoch;
      let completionPromise = waitForTurnComplete(sendPromptPromise);
      const waitingFollowUps = new Set<ExecutionRunLiveIntervention>();
      const interventions = backendCtrl.admittedLiveInterventions;

      while (true) {
        if (backendCtrl.cancelled) return { turnEpoch, held: false };
        const raced = await Promise.race([
          completionPromise.then((notice) => ({ t: 'complete' as const, notice })).catch((e) => ({ t: 'error' as const, e })),
          waitForLiveIntervention(waitingFollowUps).then(() => ({ t: 'external' as const })),
        ]);

        if (backendCtrl.cancelled) return { turnEpoch, held: false };
        if (raced.t === 'error' && raced.e instanceof ExecutionRunTurnCancelledError && raced.e.outcome !== 'failed') {
          const canContinue = raced.e.outcome === 'stopped_by_person' && args.runs?.get(runId)?.terminalOccurrenceId !== undefined;
          if (!canContinue) endExecutionRunHomeDeliveryWait(backendCtrl);
          backendCtrl.turnInFlight = false;
          const inputTurn = backendCtrl.currentInputTurn;
          if (inputTurn) {
            backendCtrl.lastInputTurn = { ...inputTurn, state: 'cancelled',
              ...(backendCtrl.personStopTurnId === inputTurn.turnId ? { stoppedByPerson: true as const } : {}),
              ...readUnfinishedExecutionRunTurnResult(backendCtrl.buffer) };
            backendCtrl.currentInputTurn = undefined;
          }
          const finishedAtMs = args.getNowMs();
          const last = backendCtrl.lastInputTurn;
          if (last?.state === 'cancelled' && last.turnId !== repliedTurnId) {
            repliedTurnId = last.turnId;
            recoveredTurnOpen = false;
            const reply = args.publishInputReply?.({ turnId: last.turnId, finishedAtMs, result: { kind: 'cancelled' } }).catch(error => {
              logger.debug('[ExecutionRuns] cancelled input reply is unavailable', error);
            });
            if (!canContinue) await reply;
          }
          try {
            await backendCtrl.streamWriter?.flushAll({ reason: 'abort', interruptedReason: 'cancel' });
          } catch (error) {
            logger.debug('[ExecutionRuns] cancelled Run stream could not be flushed', error);
          }
          if (canContinue && last && last.turnId === backendCtrl.personStopTurnId && args.publishPersonStop) {
            await awaitHomeUntilExecutionRunEnds(backendCtrl, args.publishPersonStop(last.turnId, finishedAtMs)).catch(error => {
              logger.debug('[ExecutionRuns] person Stop could not be recorded', error);
            });
          }
          if (canContinue && backendCtrl.pendingInputAcceptance) {
            await awaitHomeUntilExecutionRunEnds(backendCtrl, backendCtrl.pendingInputAcceptance);
            if (backendCtrl.cancelled) return { turnEpoch, held: false };
          }
          const drainSessionInput = canContinue ? backendCtrl.boundedInput?.attachment?.drain : undefined;
          if (drainSessionInput) {
            await drainAttachedInput(drainSessionInput);
            if (backendCtrl.cancelled) return { turnEpoch, held: false };
            if (backendCtrl.turnEpoch !== turnEpoch) {
              turnEpoch = backendCtrl.turnEpoch;
              completionPromise = waitForTurnComplete();
              continue;
            }
          }
          cancelExecutionRunController(backendCtrl);
          endExecutionRunHomeDeliveryWait(backendCtrl);
          backendCtrl.boundedInput = undefined;
          const summary = 'Cancelled';
          await args.finishRun(runId, { status: 'cancelled', summary, finishedAtMs }, {
            output: { status: 'cancelled', summary, runId, callId, sidechainId, backendTarget: params.backendTarget,
              intent: params.intent, startedAtMs, finishedAtMs },
          });
          return { turnEpoch, held: false };
        }
        if (raced.t === 'complete' && recoveredTurnOpen && backendCtrl.pendingInputAcceptance) {
          await awaitHomeUntilExecutionRunEnds(backendCtrl, backendCtrl.pendingInputAcceptance);
          if (backendCtrl.cancelled) return { turnEpoch, held: false };
        }
        const drainSessionInput = backendCtrl.boundedInput?.attachment?.drain;
        const replacingFailedTurn = raced.t === 'error' && !drainSessionInput
          && readRuntimeTurnFailureAlreadySurfacedEvent(raced.e)
          && interventions.find(message => message.delivery === 'interrupt');
        if (raced.t === 'error' && !replacingFailedTurn
          && !(drainSessionInput && raced.e instanceof ExecutionRunTurnCancelledError)) throw raced.e;
        const completed = raced.t !== 'external' && !replacingFailedTurn;
        if (raced.t === 'complete') {
          if (backendCtrl.turnEpoch === turnEpoch) backendCtrl.turnInFlight = false;
          completionNotice = raced.notice;
          keepFinishedAnswer();
          // Finish the visible answer before looking for the next message or parking the Run.
          if (drainSessionInput || hasOutstandingTurnWait()) {
            await raceExecutionRunControllerFailure(backendCtrl, Promise.race([flushEndedTurn(), backendCtrl.terminalPromise]));
          }
        }
        if (completed && drainSessionInput) {
          await drainAttachedInput(drainSessionInput);
          if (backendCtrl.cancelled) return { turnEpoch, held: false };
          if (backendCtrl.turnEpoch !== turnEpoch) {
            turnEpoch = backendCtrl.turnEpoch;
            completionPromise = waitForTurnComplete();
            continue;
          }
        }
        if (raced.t === 'complete' && hasOutstandingTurnWait()) {
          if (backendCtrl.turnEpoch === turnEpoch) backendCtrl.turnInFlight = false;
          return { turnEpoch, held: true };
        }
        if (raced.t === 'error' && !replacingFailedTurn) throw raced.e;
        const candidate = replacingFailedTurn || (completed
          ? (allowsFollowUp ? interventions[0] : undefined)
          : interventions.find(message => !waitingFollowUps.has(message)));
        if (backendCtrl.cancelled) return { turnEpoch, held: false };
        if (!candidate) {
          if (completed) break;
          continue;
        }
        const next = candidate;
        interventions.splice(interventions.indexOf(next), 1);
        waitingFollowUps.delete(next);
        backendCtrl.activeLiveIntervention = next;
        const { causalPermissionAuthority, actionRequestAttributionV1, effectiveCallerPermissionMode,
          localInputId, resultContract } = next;
        const inputContext: ExecutionRunNativeInputContext | undefined = causalPermissionAuthority
          || actionRequestAttributionV1 || effectiveCallerPermissionMode !== undefined || localInputId || resultContract
          ? { ...(localInputId ? { localId: localInputId } : {}),
              ...(resultContract ? { resultContract } : {}),
              ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}),
              ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
              ...(effectiveCallerPermissionMode !== undefined ? { effectiveCallerPermissionMode } : {}) }
          : undefined;
        const retireLiveIntervention = (): void => {
          if (backendCtrl.activeLiveIntervention === next) {
            backendCtrl.activeLiveIntervention = undefined;
          }
        };

        const hasSteer = typeof backendCtrl.backend.steerInput === 'function';
        const delivery = next.delivery;
        const action = resolveInFlightDeliveryAction({ delivery, hasSteer });
        const waitForNextTurn = () => {
          if (!allowsFollowUp) {
            next.reject(createExecutionRunCodedError('execution_run_busy', 'This Run cannot take another waiting message'));
            return;
          }
          // Behind the ones that already wait (at the front), before anything not looked at yet.
          interventions.splice(interventions.filter(message => waitingFollowUps.has(message)).length, 0, next);
          waitingFollowUps.add(next);
        };

        if (!completed && (action === 'wait' || action === 'steer_unavailable')) {
          if (action === 'wait') waitForNextTurn();
          else next.reject(createRunSteerUnavailable());
          retireLiveIntervention();
          continue;
        }

        try {
          await next.authorizeProviderEffect?.();
        } catch (e) {
          next.reject(e instanceof Error ? e : new Error('Connected-service generation check failed'));
          retireLiveIntervention();
          continue;
        }

        if (!completed && action === 'steer') {
          try {
            const result = await dispatchExecutionRunInput({
              ...dispatchTarget,
              operation: 'steerInput',
              ...(next.publishInput ? { publishInput: next.publishInput } : {}),
              runtimeId: backendCtrl.runtimeId!,
              input: {
                text: next.message,
                ...(next.structuredInput ? { structuredInput: normalizeStrictJsonValue(next.structuredInput) } : {}),
              },
              context: inputContext,
            });
            // The Agent can refuse a steer for this turn. Host preparation would refuse the same input again.
            if (delivery !== 'steer' && result.status !== 'admitted' && !result.inputResolutionFailed) {
              waitForNextTurn();
            } else if (result.status !== 'admitted') {
              const error = projectExecutionRunError(createExecutionRunDiagnosticError(
                result.diagnostic, args.getNowMs(), args.runs?.get(runId)?.backendId,
              ), { runId, ...(result.inputResolutionFailed && delivery !== 'steer' ? { inputRejected: true } : {}) });
              next.reject(Object.assign(createExecutionRunCodedError(error.code, error.message), error));
            } else {
              next.resolve();
            }
          } catch {
            // Invocation began, so an untyped throw cannot prove the provider
            // rejected the steer before effect. Keep this turn exclusive until
            // its existing completion/terminal owner settles it.
            backendCtrl.turnCancelReason = 'outcome_unknown';
            backendCtrl.turnCancelEpoch = backendCtrl.turnEpoch;
            next.reject(createExecutionRunCodedError(
              'execution_run_send_outcome_unknown',
              'The steer may have been accepted before its response failed',
            ));
          } finally {
            retireLiveIntervention();
          }
          continue;
        }

        try {
          if (!completed) {
            try {
              await stopExecutionRunTurnForReplacement(backendCtrl, backendCtrl.runtimeId!,
                backendCtrl.currentInputTurn?.turnId, completionPromise);
            } catch (error) {
              next.reject(error instanceof Error ? error : new Error('Execution run cancel failed'));
              continue;
            }
          }
          const keepAnswerUntilAdmission = completed && !drainSessionInput && delivery !== 'steer' && backendCtrl.finishedAnswer !== undefined;
          const resultPrompt = buildExecutionRunResultContractPrompt(resultContract);
          const prepared = await prepareNextTurn({
            text: resultPrompt ? [next.message, resultPrompt].join('\n\n') : next.message,
            ...(next.structuredInput ? { structuredInput: normalizeStrictJsonValue(next.structuredInput) } : {}),
          }, !completed, keepAnswerUntilAdmission);
          if (!isExecutionRunControllerCurrent({ runId, controller: backendCtrl, controllers: args.controllers })) {
            next.reject(createExecutionRunCodedError('execution_run_not_allowed', 'Execution run is no longer running'));
            return { turnEpoch, held: false };
          }

          const sendFollowUpPrompt = async () => {
            if (!localInputId) return await sendTurnPrompt(prepared, inputContext, undefined, next.publishInput);
            const occurrenceId = backendCtrl.inputTurnOccurrenceId ??= backendCtrl.controllerOccurrenceId;
            const turnId = `${occurrenceId}-turn-${backendCtrl.turnEpoch + 1}`;
            const previousInputTurn = backendCtrl.currentInputTurn;
            beginExactInputTurn(localInputId, turnId);
            const result = await sendTurnPrompt(prepared, { ...inputContext, turnId }, undefined, next.publishInput);
            if (result.status !== 'admitted' && backendCtrl.currentInputTurn?.turnId === turnId) {
              backendCtrl.currentInputTurn = previousInputTurn;
              publishExactInputTurns();
            }
            return result;
          };
          if (keepAnswerUntilAdmission) {
            // The Agent can start emitting before admission returns. Stage the new turn and keep the
            // completed one until there is a definite outcome for this input.
            const {
              buffer, sidechainStreamBuffer, sidechainStreamKey, turnCount,
              turnEpoch: finishedEpoch, turnInFlight, turnResultContract,
            } = backendCtrl;
            const result = await waitForTurnAdmission(sendFollowUpPrompt(), next);
            if (result.status !== 'admitted') {
              Object.assign(backendCtrl, {
                buffer, sidechainStreamBuffer, sidechainStreamKey, turnCount,
                turnEpoch: finishedEpoch, turnInFlight, turnResultContract,
              });
              const error = projectExecutionRunError(createExecutionRunDiagnosticError(
                result.diagnostic, args.getNowMs(), args.runs?.get(runId)?.backendId,
              ), { runId, inputRejected: true });
              next.reject(Object.assign(createExecutionRunCodedError(error.code, error.message), error));
              continue;
            }
            dropFinishedAnswer();
            completionPromise = waitForTurnComplete(undefined, next);
          } else {
            completionPromise = waitForTurnComplete(sendFollowUpPrompt(), next);
          }
          turnEpoch = backendCtrl.turnEpoch;
        } catch (error) {
          next.reject(error instanceof Error ? error : new Error('Execution run replacement failed'));
          throw error;
        } finally {
          retireLiveIntervention();
        }
      }

      backendCtrl.turnInFlight = false;
      await flushEndedTurn();
      return { turnEpoch, held: false };
    }

    const occurrenceId = params.localInputId ? (backendCtrl.inputTurnOccurrenceId ??= backendCtrl.controllerOccurrenceId) : null;
    const exactTurnId = occurrenceId ? `${occurrenceId}-turn-${backendCtrl.turnEpoch + 1}` : null;
    if (params.localInputId && occurrenceId && exactTurnId) {
      const permissionBinding = backendCtrl.currentInputPermissionRequestStore;
      if (permissionBinding) {
        backendCtrl.currentInputPermissionRequestStore = { ...permissionBinding, turnId: exactTurnId };
      }
      beginExactInputTurn(params.localInputId, exactTurnId, args.interruptedInputIds);
    }
    if (allowsFollowUp) {
      backendCtrl.boundedInput = { prepareNextTurn, keepFinishedAnswer };
      backendCtrl.turnInFlight = true;
      args.attachFollowUpInput?.();
      // The start was told before the Run took messages; a page opened meanwhile gets its message box from this.
      args.onPublicStateUpdated?.(runId);
    }
    const initialPrompt = {
      text: prompt,
      ...(params.structuredInput ? { structuredInput: normalizeStrictJsonValue(params.structuredInput) } : {}),
    };

    async function probeTurnLiveness(): Promise<unknown> {
      if (!backendCtrl.runtimeId || typeof backendCtrl.backend.probeTurnLiveness !== 'function') {
        return null;
      }
      try {
        return await backendCtrl.backend.probeTurnLiveness(backendCtrl.runtimeId);
      } catch (error) {
        logger.debug('[ExecutionRuns] backend turn liveness probe failed; continuing bounded wait', error);
        return null;
      }
    }

    async function waitForRunPromise<T>(runPromise: Promise<T>): Promise<T> {
      const timeoutMs = args.boundedTimeoutMs;
      if (typeof timeoutMs !== 'number') {
        return await runPromise;
      }
      const boundedTimeoutMs = timeoutMs;

      async function readRunPromiseOutcomeIfSettled(): Promise<
        | { type: 'complete' }
        | { type: 'error'; error: unknown }
        | { type: 'pending' }
      > {
        return Promise.race([
          runPromise.then(() => ({ type: 'complete' as const })).catch((error) => ({ type: 'error' as const, error })),
          new Promise<{ type: 'pending' }>((resolve) => {
            const timer = setTimeout(() => resolve({ type: 'pending' }), 0);
            timer.unref?.();
          }),
        ]);
      }

      while (true) {
        let timeout: ReturnType<typeof setTimeout> | null = null;
        const outcome = await Promise.race([
          runPromise.then(() => ({ type: 'complete' as const })).catch((error) => ({ type: 'error' as const, error })),
          new Promise<{ type: 'timeout' }>((resolve) => {
            timeout = setTimeout(() => resolve({ type: 'timeout' }), boundedTimeoutMs);
            timeout.unref?.();
          }),
        ]);
        if (timeout) clearTimeout(timeout);

        if (outcome.type === 'complete') return await runPromise;
        if (outcome.type === 'error') throw outcome.error;

        const livenessProbe = await probeTurnLiveness();
        if (
          livenessProbe
          && typeof livenessProbe === 'object'
          && (livenessProbe as { active?: unknown }).active === true
        ) {
          logger.debug('[ExecutionRuns] bounded timeout elapsed while backend turn is still active', {
            runId,
            callId,
            sidechainId,
            timeoutMs: boundedTimeoutMs,
            livenessProbe,
          });
          continue;
        }

        const finalOutcome = await readRunPromiseOutcomeIfSettled();
        if (finalOutcome.type === 'complete') return await runPromise;
        if (finalOutcome.type === 'error') throw finalOutcome.error;

        void runPromise.catch(() => {});
        throw createExecutionRunTimeoutError({
          timeoutMs: boundedTimeoutMs,
          errorCode: 'provider_inactivity_timeout',
          livenessProbe,
          occurredAt: args.getNowMs(),
        });
      }
    }

    async function waitForQuestionOrRecovery(endedEpoch: number, held: boolean): Promise<number> {
      const waitForStateChange = args.waitForStateChange;
      if (!waitForStateChange || backendCtrl.cancelled) return endedEpoch;
      if (!held && !hasOutstandingTurnWait() && backendCtrl.turnEpoch === endedEpoch) return endedEpoch;

      const observation = new AbortController();
      async function waitUntilReady(wait: NonNullable<typeof waitForStateChange>): Promise<void> {
        // Pending owns the next turn. Observe its existing admission and never send the same input here.
        while (!backendCtrl.cancelled && backendCtrl.turnEpoch === endedEpoch && hasOutstandingTurnWait()) {
          await wait(observation.signal);
        }
      }
      try {
        await raceExecutionRunControllerFailure(backendCtrl, Promise.race([
          waitUntilReady(waitForStateChange), backendCtrl.terminalPromise,
        ]));
      } finally {
        observation.abort();
      }
      if (!backendCtrl.cancelled && backendCtrl.turnEpoch === endedEpoch) {
        const drain = backendCtrl.boundedInput?.attachment?.drain;
        // An acknowledged answer is already queued. Let Pending admit it before choosing the final result.
        if (drain) await drainAttachedInput(drain);
      }
      return backendCtrl.turnEpoch;
    }

    async function settleTurnAndHeldWork(turn: Awaited<ReturnType<typeof runTurnWithLiveInterventions>>): Promise<void> {
      // Provider inactivity applies only while a provider turn is being awaited.
      while (!backendCtrl.cancelled) {
        const nextEpoch = await waitForQuestionOrRecovery(turn.turnEpoch, turn.held);
        if (backendCtrl.cancelled) return;
        if (nextEpoch !== turn.turnEpoch) {
          turn = await waitForRunPromise(runTurnWithLiveInterventions());
          continue;
        }
        if (hasOutstandingTurnWait()) continue;
        if (!backendCtrl.heldChildJobs) return;
        const job = await readExecutionRunControllerHeldChildTerminal(backendCtrl);
        if (!job || !isExecutionRunControllerCurrent({ runId, controller: backendCtrl, controllers: args.controllers })) return;
        turn = await waitForRunPromise(runTurnWithLiveInterventions({
          text: `Managed child job ${job.id} finished with status ${job.status}. Log: ${job.log}`,
        }, true));
      }
    }

    await settleTurnAndHeldWork(await waitForRunPromise(runTurnWithLiveInterventions(initialPrompt)));

    if (backendCtrl.cancelled) {
      return;
    }

    // The profile decodes this exact text and masks the prose of its decoded result while the
    // registered secrets are live; the sidechain line below goes through the message writer.
    let resultText = backendCtrl.buffer.trim();
    let finishedAtMs = args.getNowMs();
    let completion = completeAnswer(resultText, finishedAtMs);

    const initialOutput = isRecordOutput(completion.toolResultOutput) ? completion.toolResultOutput : undefined;
    const shouldRepair =
      completion.status === 'failed'
      && isRecordOutput(initialOutput?.error)
      && initialOutput.error.code === 'invalid_output'
      && typeof profile.buildInvalidOutputRepairPrompt === 'function';

    if (shouldRepair) {
      const repairPrompt = profile.buildInvalidOutputRepairPrompt?.({ start, rawText: resultText }) ?? [
        'Your previous response did not include the required final JSON object.',
        'Do not wrap it in markdown code fences. Do not include any extra text before or after the JSON.',
        '',
        'Content to convert:',
        resultText,
      ].join('\n');

      // Reset buffers so the second pass is parsed deterministically.
      backendCtrl.buffer = '';
      backendCtrl.sidechainStreamBuffer = '';
      backendCtrl.sidechainStreamKey = '';
      backendCtrl.turnInFlight = false;

      await settleTurnAndHeldWork(await runTurnWithLiveInterventions({ text: repairPrompt }));
      if (backendCtrl.cancelled) return;

      resultText = backendCtrl.buffer.trim();
      finishedAtMs = args.getNowMs();
      completion = completeAnswer(resultText, finishedAtMs);
    }

    // The Run is over from here on: a message that comes now goes back to its sender instead of to the Agent.
    backendCtrl.boundedInput = undefined;

    const completionOutput = isRecordOutput(completion.toolResultOutput) ? completion.toolResultOutput : undefined;
    const outputError = isRecordOutput(completionOutput?.error) ? completionOutput.error : undefined;
    const { code, message, ...errorDetails } = outputError ?? {};
    const errorCode = typeof code === 'string' && code.trim() ? code : 'execution_run_failed';
    const unreadable = completion.status === 'failed' && errorCode === 'invalid_output';
    const reply = unreadable ? readUnreadableRunReply(resultText) : undefined;
    const summary = reply ?? completion.summary;
    const errorMessage = unreadable ? reply : (typeof message === 'string' && message.trim() ? message : summary);
    const completionError = completion.status === 'failed'
      ? { code: errorCode, ...(errorMessage ? { message: errorMessage } : {}) } : undefined;
    const settledOutput = unreadable
      ? { ...completionOutput, summary, error: { ...errorDetails, ...completionError } }
      : completion.toolResultOutput;

    const sidechainMessage = describeAnswer(resultText, completion);
    // Its last line is written from here, so an end of the Run has no text left to keep.
    backendCtrl.buffer = '';

    const streamed = hasStreamedAnswer();
    const shouldEmitFinalSidechainMessageWhenStreamed = profile.emitFinalSidechainMessageWhenStreamed === true;
    const answeredTurnId = readUnansweredTurnId();
    const publishReply = answeredTurnId ? args.publishInputReply : undefined;
    const publishFinalLine = (!streamed || shouldEmitFinalSidechainMessageWhenStreamed) && storedAnswerEpoch !== backendCtrl.turnEpoch;
    let storingError: ExecutionRunError | undefined;
    /** The work is done: a row this computer can't store is reported beside the result, not instead of it. */
    const storeAnswer = async (store: () => Promise<void>): Promise<void> => {
      try {
        await store();
      } catch (error) {
        if (backendCtrl.cancelled) throw error;
        const { code, message } = createExecutionRunTranscriptCustodyError();
        storingError = { code, message };
        logger.warn('[ExecutionRuns] A finished answer could not be stored in the transcript', {
          runId, code: projectExecutionRunError(error, { runId }).code,
        });
      }
    };
    if (sidechainMessage && shouldMaterializeInTranscript && (!publishReply || completion.status === 'failed') && publishFinalLine) {
      await storeAnswer(() => storeAnswerRow(sidechainMessage));
    }

    await backendCtrl.streamWriter?.flushAll({ reason: 'turn-end' });

    const latestInputTurn = backendCtrl.currentInputTurn ?? backendCtrl.lastInputTurn;
    if (params.localInputId && exactTurnId && repliedTurnId !== exactTurnId
      && (!latestInputTurn || latestInputTurn.turnId === exactTurnId)) {
      const output = completion.toolResultOutput;
      const result: ExecutionRunTurnResultV1 | null = completion.status !== 'succeeded'
        ? null
        : buildExecutionRunTurnResult(params.resultContract, output === undefined ? '' : output as JsonValue);
      backendCtrl.lastInputTurn = {
        turnId: exactTurnId,
        // A message steered into this same turn shares its result.
        inputIds: latestInputTurn?.inputIds ?? [params.localInputId],
        state: completion.status === 'succeeded' ? 'completed' : 'failed',
        ...(completionError ? { error: completionError } : {}),
        ...(result ? { result } : readUnfinishedExecutionRunTurnResult(resultText)),
      };
      backendCtrl.currentInputTurn = undefined;
      publishExactInputTurns();
    }

    if (answeredTurnId && publishReply) {
      await storeAnswer(async () => {
        let result: Parameters<typeof publishReply>[0]['result'];
        if (completion.status === 'failed') {
          result = { kind: 'failed' };
        } else if (!shouldMaterializeInTranscript || (!sidechainMessage && !streamed)) {
          result = { kind: 'terminal_no_result' };
        } else if (streamed && (recoveredTurnOpen || streamedAnswer) && (!publishFinalLine || backendCtrl.sidechainStreamBuffer.trim() === sidechainMessage)) {
          if (!streamedAnswer?.localId) throw createExecutionRunTranscriptCustodyError();
          result = { kind: 'streamed', localId: streamedAnswer.localId, ...(streamedAnswer.awaitsHome ? { awaitsHome: true } : {}) };
        } else {
          const meta = projectSideQuestionTranscriptMeta(args.runs?.get(runId));
          result = { kind: 'message', text: sidechainMessage, ...(meta ? { meta } : {}) };
        }
        await publishReply({ turnId: answeredTurnId, finishedAtMs, result });
      });
    }

    const terminalError = completionError ?? storingError ?? completionNotice;
    await args.finishRun(
      runId,
      {
        status: completion.status,
        summary,
        finishedAtMs,
        ...(terminalError ? { error: terminalError } : {}),
      },
      {
        output: settledOutput,
        ...(completion.status === 'failed' ? { isError: true } : {}),
        meta: completion.toolResultMeta,
      },
      completion.structuredMeta,
    );
  } catch (e) {
    if (backendCtrl.cancelled && (!args.initialInputAdmission || initialInputAdmissionSettled)) return;
    const error = projectExecutionRunError(e, { runId: args.runId });
    terminalFailure = Object.assign(createExecutionRunCodedError(error.code, error.message), error);
    rejectInitialInputAdmission(terminalFailure);
    if (backendCtrl.cancelled) return;
    if (backendCtrl.currentInputTurn && (params.localInputId || !backendCtrl.boundedInput?.attachment)) {
      backendCtrl.lastInputTurn = {
        ...backendCtrl.currentInputTurn,
        state: 'failed',
        error,
        ...readUnfinishedExecutionRunTurnResult(backendCtrl.buffer),
      };
      backendCtrl.currentInputTurn = undefined;
      publishExactInputTurns();
    }
    const failedInputTurn = backendCtrl.lastInputTurn;
    if (failedInputTurn?.state === 'failed') {
      try {
        await args.publishInputReply?.({ turnId: failedInputTurn.turnId, finishedAtMs: args.getNowMs(), result: { kind: 'failed' } });
      } catch (replyError) {
        logger.debug('[ExecutionRuns] failed input reply is unavailable', replyError);
      }
    }
    const message = error.message;
    if (isExecutionRunTimeoutError(e)) {
      cancelExecutionRunController(backendCtrl);
      // As with explicit Stop, provider cancellation cannot gate host terminal
      // truth or budget retirement after the timeout has already been decided.
      const runtimeId = backendCtrl.runtimeId;
      if (runtimeId) {
        void Promise.resolve()
          .then(() => backendCtrl.backend.cancel(runtimeId))
          .catch(() => undefined);
      }
      await backendCtrl.streamWriter?.flushAll({ reason: 'abort', interruptedReason: message });
      const finishedAtMs = args.getNowMs();
      const livenessProbe = e && typeof e === 'object' ? (e as ExecutionRunTimeoutError).livenessProbe : null;
      await args.finishRun(
        runId,
        { status: 'timeout', summary: message, finishedAtMs, error },
        {
          output: {
            status: 'timeout',
            summary: message,
            runId,
            callId,
            sidechainId,
            finishedAtMs,
            startedAtMs,
            error,
            ...(livenessProbe === undefined ? {} : { livenessProbe }),
          },
          isError: true,
        },
      );
      return;
    }
    await backendCtrl.streamWriter?.flushAll({ reason: 'abort', interruptedReason: message });
    const finishedAtMs = args.getNowMs();
    await args.finishRun(
      runId,
      { status: 'failed', summary: message, finishedAtMs, error },
      {
        output: {
          status: 'failed',
          summary: message,
          runId,
          callId,
          sidechainId,
          finishedAtMs,
          startedAtMs,
          error,
        },
        isError: true,
      },
    );
  } finally {
    backendCtrl.finishedAnswer?.settled.resolve();
    rejectInitialInputAdmission(new Error('Execution run stopped before input admission'));
    await settleExecutionRunController({
      runId,
      controller: backendCtrl,
      controllers: args.controllers,
      failure: terminalFailure,
    });
    // `finishRun` publishes while the terminal controller still owns cleanup,
    // so publish once more after retirement to expose the canonical
    // controller-less recovery lifecycle instead of leaving clients on
    // `recovering` until their next manual fetch.
    args.onPublicStateUpdated?.(runId);
  }
}
