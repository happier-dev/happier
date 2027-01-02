import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { VOICE_REALTIME_AWAITING_SESSION_REPLY, VoiceRealtimeToolCallV1Schema, VoiceRealtimeToolResultV1Schema, type VoiceRealtimeToolCallV1, type VoiceRealtimeToolDelivery, type VoiceRealtimeToolResultV1 } from '@happier-dev/protocol/voice/realtime/events';
import type { VoiceMediaImagePart } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';
import { type decodeVoiceToolInput, validateVoiceToolCalls, resolveVoiceExecutionSpec } from './voiceActionExecution';
import { executeVoiceToolSequence, fingerprintVoiceToolCall, matchRetainedVoiceToolCall } from './executeVoiceToolSequence';
import { isVoiceActionApprovalPending } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { resolveVoiceToolExecutionFailure } from './voiceToolExecutionFailure';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SpokenActionTurnOrigin } from './executeSpokenAction';
import { isUnconfirmedVoiceSendResult } from '@/voice/context/spokenActionOutcome';

export class RealtimeToolBarrierError extends Error {
  readonly code: 'duplicate_call_id' | 'response_conflict' | 'disposed';

  constructor(code: RealtimeToolBarrierError['code']) {
    super(code);
    this.name = 'RealtimeToolBarrierError';
    this.code = code;
  }
}

export class RealtimeToolExecutionError extends Error {
  readonly resultStatus: 'denied' | 'error';
  readonly safeCode: string;

  constructor(resultStatus: RealtimeToolExecutionError['resultStatus'], safeCode: string) {
    super(safeCode);
    this.name = 'RealtimeToolExecutionError';
    this.resultStatus = resultStatus;
    this.safeCode = safeCode;
  }
}

export type RealtimeToolValidation =
  | Readonly<{ status: 'allowed'; call?: VoiceRealtimeToolCallV1 }>
  | Readonly<{ status: 'rejected'; code?: string; failure?: Extract<ReturnType<typeof decodeVoiceToolInput>, { ok: false }> }>;

export type RealtimeToolEffectClass = 'read_only' | 'mutation' | 'external';
export type AttachImage = (image: VoiceMediaImagePart, sourceSignal: AbortSignal, isCurrent?: () => boolean) => void;
type ToolImage = Readonly<{ image: VoiceMediaImagePart; sourceSignal: AbortSignal; isCurrent?: () => boolean }>;

export type RealtimeToolBarrierResult = Readonly<{
  status: 'submitted' | 'cancelled' | 'failed';
  results: readonly VoiceRealtimeToolResultV1[];
}>;

// The wire failure envelope excludes output. Keep its already-redacted owner
// value with the retained result so later delivery can refresh privacy and
// derive the same human outcome without reconstructing or retaining raw data.
type RetainedToolResult = Readonly<{
  result: VoiceRealtimeToolResultV1;
  permitsNextEffect?: false;
  awaitingApproval?: true;
  redactedFailure?: unknown;
  redactionContext?: unknown;
  fresh?: boolean;
  onApprovalLookupDelivered?: (result: unknown) => void;
  speech?: 'delegated_reply';
}>;

type RetainedBarrierResult = Readonly<{
  status: RealtimeToolBarrierResult['status'];
  results: readonly RetainedToolResult[];
}>;

function publicBarrierResult(value: RetainedBarrierResult): RealtimeToolBarrierResult {
  return Object.freeze({ status: value.status, results: Object.freeze(value.results.map(({ result }) => result)) });
}

export type RealtimeToolContinuation = (
  responseId: string, signal: AbortSignal, turnOrigin: SpokenActionTurnOrigin, personTurnSeq?: number,
  hostText?: string, continueAfterReadout?: true, awaitingSessionReply?: boolean,
) => Promise<void>;

export type BeginSessionReply = (target: SessionAddress) => ((deferredResult?: VoiceRealtimeToolResultV1) => void) | undefined;
export type QueueSessionReply = (readResult: () => VoiceRealtimeToolResultV1 | null) => void;

type RealtimeToolBarrierDeps = Readonly<{
  validateCalls?: (calls: readonly VoiceRealtimeToolCallV1[], personTurnSeq?: number) => readonly RealtimeToolValidation[];
  classifyCall?: (call: VoiceRealtimeToolCallV1) => RealtimeToolEffectClass;
  canSubmitImage?: () => boolean;
  executeCall: (call: VoiceRealtimeToolCallV1, signal: AbortSignal, turnOrigin: SpokenActionTurnOrigin, responseSignal: AbortSignal,
    personTurnSeq?: number, attachImage?: AttachImage, stopSignal?: AbortSignal, stopFurtherEffects?: () => void, endInReply?: boolean, onSessionReplyAwaited?: (target: SessionAddress) => void, deferredReplyStopSignal?: AbortSignal,
    onApprovalLookupDelivery?: (observe: (result: unknown) => void) => void, delegateOutcomeSpeech?: () => void) => Promise<unknown>;
  /** Immutable privacy preferences, compared by value; absent readers retain conservative re-redaction. */
  readRedactionContext?: () => unknown;
  redactResult: (value: unknown, call: VoiceRealtimeToolCallV1) => unknown;
  projectOutputForProvider?: (output: VoiceRealtimeToolResultV1['output'], call: VoiceRealtimeToolCallV1) => VoiceRealtimeToolResultV1['output'];
  summarizeResult?: (redactedValue: unknown, call: VoiceRealtimeToolCallV1) => string | null;
  readActionReadoutDisposition?: (output: unknown) => 'told' | 'end' | undefined;
  doesToolSpeakItsOwnAnswer?: (output: unknown, call: VoiceRealtimeToolCallV1) => boolean;
  submitResults: (
    responseId: string,
    results: readonly VoiceRealtimeToolDelivery[],
    signal: AbortSignal,
  ) => Promise<void>;
  continueResponse: RealtimeToolContinuation;
  queueSessionReply?: QueueSessionReply;
  beginSessionReply?: BeginSessionReply;
}>;

type ResponseRecord = {
  responseId: string;
  calls: readonly VoiceRealtimeToolCallV1[];
  turnOrigin: SpokenActionTurnOrigin;
  personTurnSeq?: number;
  controller: AbortController;
  /** The person stopped this reply. Its running call keeps its result; nothing further starts or is said. */
  stopSignal?: AbortSignal;
  deferredSessionReply?: Promise<RetainedToolResult>;
};

type EffectOutcomeRecord = {
  fingerprint: string;
  promise: Promise<RetainedToolResult>;
  result: RetainedToolResult | null;
};

const PERSON_NEEDED_CODES: ReadonlySet<string | undefined> = new Set(['spoken_decision_required', 'present_user_required', 'human_interrupted']);
const SAFE_ERROR_CODE_PATTERN = /^[a-z][a-z0-9_]{0,127}$/;

function sortCalls(calls: readonly VoiceRealtimeToolCallV1[]): VoiceRealtimeToolCallV1[] {
  return [...calls].sort((left, right) => left.order - right.order || left.callId.localeCompare(right.callId));
}

/**
 * A result that needs the person's input or reports a refusal or uncertainty ends the turn.
 * A finished or queued result can be read out before the model takes up any remaining work.
 */
function readHostText(
  results: readonly RetainedToolResult[],
  readActionReadoutDisposition: RealtimeToolBarrierDeps['readActionReadoutDisposition'],
  speaksOwnAnswer: readonly boolean[],
): [text?: string, continueAfterReadout?: true] {
  const toldTexts: string[] = [];
  const dispositions = results.map(({ result, redactedFailure }) => readActionReadoutDisposition?.(
    result.status === 'success' ? result.output : redactedFailure));
  for (const [index, { result, awaitingApproval, speech }] of results.entries()) {
    if (!result.summary || speech === 'delegated_reply') continue;
    if (awaitingApproval || (result.status !== 'success' && PERSON_NEEDED_CODES.has(result.errorCode))) {
      return [[...toldTexts, result.summary].join('\n')];
    }
    const disposition = dispositions[index];
    if (disposition === 'end') {
      const text = [...toldTexts, result.summary].join('\n');
      if (result.status !== 'success' || !isUnconfirmedVoiceSendResult(result.output)) return [text];
      const hasOtherTerminalResult = results.some((sibling, siblingIndex) => siblingIndex !== index
        && sibling.speech !== 'delegated_reply' && sibling.result.summary
        && (sibling.awaitingApproval
          || (sibling.result.status !== 'success' && PERSON_NEEDED_CODES.has(sibling.result.errorCode))
          || dispositions[siblingIndex] === 'end'));
      const hasModelReply = !hasOtherTerminalResult
        && results.some((sibling, siblingIndex) => siblingIndex !== index
          && !sibling.awaitingApproval && sibling.result.status === 'success' && dispositions[siblingIndex] === undefined
          && speaksOwnAnswer[siblingIndex] !== true);
      return hasModelReply ? [text, true] : [text];
    }
    if (disposition === 'told') toldTexts.push(result.summary);
  }
  return toldTexts.length > 0 ? [toldTexts.join('\n'), true] : [undefined];
}

function effectFingerprint(call: VoiceRealtimeToolCallV1): string {
  return fingerprintVoiceToolCall(call.toolName, call.arguments);
}

function projectResultToCall(
  retained: RetainedToolResult,
  call: VoiceRealtimeToolCallV1,
): RetainedToolResult {
  if (retained.result.responseId === call.responseId && retained.result.callId === call.callId
    && retained.result.toolName === call.toolName && retained.result.order === call.order) return retained;
  return { ...retained, result: VoiceRealtimeToolResultV1Schema.parse({
    ...retained.result,
    responseId: call.responseId,
    callId: call.callId,
    toolName: call.toolName,
    order: call.order,
  }) };
}

function terminalResult(
  call: VoiceRealtimeToolCallV1,
  status: 'denied' | 'cancelled' | 'error',
  errorCode: string,
): RetainedToolResult {
  const fallbackCode = status === 'denied'
    ? 'permission_denied'
    : status === 'cancelled'
      ? 'tool_cancelled'
      : 'tool_failed';
  const safeErrorCode = SAFE_ERROR_CODE_PATTERN.test(errorCode) ? errorCode : fallbackCode;
  return { result: VoiceRealtimeToolResultV1Schema.parse({
    v: 1,
    responseId: call.responseId,
    callId: call.callId,
    toolName: call.toolName,
    order: call.order,
    status,
    errorCode: safeErrorCode,
  }) };
}

async function raceWithAbort<T>(startOperation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
  let rejectAbort: ((reason: unknown) => void) | null = null;
  const onAbort = () => rejectAbort?.(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([startOperation(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
    rejectAbort = null;
  }
}

export function createRealtimeToolBarrier(deps: RealtimeToolBarrierDeps) {
  const activeResponses = new Set<ResponseRecord>();
  const effectOutcomes = new Map<string, EffectOutcomeRecord>();
  let disposed = false;
  const readRedactionContext = () => deps.readRedactionContext
    ? JSON.stringify(deps.readRedactionContext()) : undefined;

  const redactFailure = (
    call: VoiceRealtimeToolCallV1,
    status: VoiceRealtimeToolResultV1['status'],
    value: unknown,
  ): RetainedToolResult => {
    try {
      const redactionContext = readRedactionContext();
      const projected = deps.redactResult(value, call);
      const failure = projected !== null && typeof projected === 'object' && !Array.isArray(projected)
        ? projected : null;
      const projectedErrorCode = failure === null ? undefined : Reflect.get(failure, 'errorCode');
      const errorDetails = failure === null ? undefined : Reflect.get(failure, 'details');
      const summary = deps.summarizeResult?.(projected, call);
      return { redactionContext, fresh: true, redactedFailure: projected, result: VoiceRealtimeToolResultV1Schema.parse({
        v: 1, responseId: call.responseId, callId: call.callId, toolName: call.toolName,
        order: call.order, status, errorCode: projectedErrorCode,
        ...(errorDetails === undefined ? {} : { errorDetails }),
        ...(summary ? { summary } : {}),
      }) };
    } catch {
      return terminalResult(call, 'error', 'redaction_failed');
    }
  };

  const projectSuccess = (call: VoiceRealtimeToolCallV1, value: unknown): RetainedToolResult => {
    const redactionContext = readRedactionContext();
    const output = deps.redactResult(value, call);
    const summary = deps.summarizeResult?.(output, call);
    return { redactionContext, fresh: true, result: VoiceRealtimeToolResultV1Schema.parse({ v: 1, responseId: call.responseId, callId: call.callId,
      toolName: call.toolName, order: call.order, status: 'success', output, ...(summary ? { summary } : {}),
    }) };
  };

  const redactCompletedResults = (
    results: readonly RetainedToolResult[],
    calls: readonly VoiceRealtimeToolCallV1[],
  ): readonly RetainedToolResult[] => Object.freeze(results.map((retained, index) => {
    const call = calls[index]!;
    if (deps.readRedactionContext && retained.fresh
      && retained.redactionContext === readRedactionContext()) return retained;
    const result = retained.result;
    if (result.status !== 'success') {
      return { ...redactFailure(call, result.status, retained.redactedFailure ?? {
        ok: false, errorCode: result.errorCode,
        ...(result.errorDetails === undefined ? {} : { details: result.errorDetails }),
      }), speech: retained.speech };
    }
    try {
      return { ...projectSuccess(call, result.output), awaitingApproval: retained.awaitingApproval,
        onApprovalLookupDelivered: retained.onApprovalLookupDelivered, speech: retained.speech };
    } catch {
      return terminalResult(call, 'error', 'redaction_failed');
    }
  }));

  const submitCompletedResults = async (
    responseId: string,
    results: readonly RetainedToolResult[],
    record: ResponseRecord,
    images: ReadonlyMap<string, ToolImage> | undefined,
  ): Promise<RetainedBarrierResult> => {
    const redactedResults = redactCompletedResults(results, record.calls);
    const signal = record.controller.signal;
    if (signal.aborted) return Object.freeze({ status: 'cancelled', results: redactedResults });
    try {
      await raceWithAbort(
        () => deps.submitResults(responseId, redactedResults.map(({ result }, index) => {
          const output = result.status === 'success' && deps.projectOutputForProvider
            ? deps.projectOutputForProvider(result.output, record.calls[index]!) : result.output;
          const delivery = output === result.output ? result : { ...result, output };
          const picture = result.status === 'success' ? images?.get(result.callId) : undefined;
          return picture && !record.stopSignal?.aborted && !picture.sourceSignal.aborted && picture.isCurrent?.() !== false
            ? { ...delivery, image: picture.image } : delivery;
        }), signal),
        signal,
      );
      if (signal.aborted) return Object.freeze({ status: 'cancelled', results: redactedResults });
      for (const { result, onApprovalLookupDelivered } of redactedResults) {
        if (result.status === 'success') onApprovalLookupDelivered?.(result.output);
      }
      const speaksOwnAnswer = redactedResults.map(({ result, speech }, index) => speech === 'delegated_reply'
        || (result.status === 'success' && deps.doesToolSpeakItsOwnAnswer?.(result.output, record.calls[index]!) === true));
      const answered = speaksOwnAnswer.length > 0 && speaksOwnAnswer.every(Boolean);
      if (!record.stopSignal?.aborted && !answered) {
        const [hostText, continueAfterReadout] = readHostText(
          redactedResults, deps.readActionReadoutDisposition, speaksOwnAnswer);
        await raceWithAbort(
          () => deps.continueResponse(responseId, signal, record.turnOrigin, record.personTurnSeq,
            hostText, continueAfterReadout, record.deferredSessionReply !== undefined),
          signal,
        );
      }
      if (signal.aborted) return Object.freeze({ status: 'cancelled', results: redactedResults });
      return Object.freeze({ status: 'submitted', results: redactedResults });
    } catch {
      if (signal.aborted) return Object.freeze({ status: 'cancelled', results: redactedResults });
      return Object.freeze({ status: 'failed', results: redactedResults });
    }
  };

  const cancelUnstarted = (call: VoiceRealtimeToolCallV1) => terminalResult(call, 'cancelled', 'tool_cancelled');

  const prepareCall = (call: VoiceRealtimeToolCallV1, validation: RealtimeToolValidation):
    | { admittedCall: VoiceRealtimeToolCallV1; effectClass: RealtimeToolEffectClass }
    | { refusal: RetainedToolResult } => {
    if (validation.status === 'rejected') {
      const errorCode = validation.code ?? 'invalid_tool_call';
      return { refusal: validation.failure ? redactFailure(call, 'error', { ...validation.failure, errorCode })
        : terminalResult(call, 'error', errorCode) };
    }
    try {
      const admittedCall = validation.call ?? call;
      return { admittedCall, effectClass: deps.classifyCall?.(admittedCall) ?? 'read_only' };
    } catch (error) {
      return { refusal: error instanceof RealtimeToolExecutionError
        ? terminalResult(call, error.resultStatus, error.safeCode)
        : terminalResult(call, 'error', 'tool_failed') };
    }
  };

  const executeOne = async (
    call: VoiceRealtimeToolCallV1,
    admittedCall: VoiceRealtimeToolCallV1,
    effectClass: RealtimeToolEffectClass,
    fingerprint: string,
    priorOutcome: EffectOutcomeRecord | undefined,
    responseSignal: AbortSignal,
    turnOrigin: SpokenActionTurnOrigin,
    personTurnSeq?: number,
    attachImage?: AttachImage,
    stopSignal?: AbortSignal,
    endInReply?: boolean,
    onSessionReplyAwaited?: (target: SessionAddress) => void,
    deferredReplyStopSignal?: AbortSignal,
  ): Promise<RetainedToolResult> => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    responseSignal.addEventListener('abort', abort, { once: true });
    try {
      const executeAndRedact = async (): Promise<RetainedToolResult> => {
        let speech: RetainedToolResult['speech'];
        try {
          let allowsEffects = true;
          let onApprovalLookupDelivered: RetainedToolResult['onApprovalLookupDelivered'];
          const rawResult = await deps.executeCall(admittedCall, controller.signal, turnOrigin, responseSignal,
            personTurnSeq, attachImage, stopSignal, () => { allowsEffects = false; }, endInReply, onSessionReplyAwaited,
            deferredReplyStopSignal, observe => { onApprovalLookupDelivered = observe; }, () => { speech = 'delegated_reply'; });
          try {
            if (rawResult !== null && typeof rawResult === 'object' && Reflect.get(rawResult, 'ok') === false) {
              const errorCode: unknown = Reflect.get(rawResult, 'errorCode');
              return { ...redactFailure(admittedCall, 'error', { ...rawResult,
                errorCode: typeof errorCode === 'string' && errorCode ? errorCode : 'tool_failed' }), speech };
            }
            const projected = { ...projectSuccess(admittedCall, rawResult), speech };
            const result = onApprovalLookupDelivered ? { ...projected, onApprovalLookupDelivered } : projected;
            const settled = isVoiceActionApprovalPending(rawResult) ? { ...result, awaitingApproval: true as const } : result;
            return allowsEffects ? settled : { ...settled, permitsNextEffect: false };
          } catch {
            return terminalResult(call, 'error', 'redaction_failed');
          }
        } catch (error) {
          if (error instanceof RealtimeToolExecutionError) {
            return terminalResult(call, error.resultStatus, error.safeCode);
          }
          const failure = resolveVoiceToolExecutionFailure(error, effectClass !== 'read_only');
          return { ...redactFailure(admittedCall, 'error', failure), speech };
        }
      };

      let execution: Promise<RetainedToolResult>;
      let effectOutcome: EffectOutcomeRecord | null = null;
      // Another response may have retained this ID while this one waited for an earlier step.
      const existingOutcome = priorOutcome ?? matchRetainedVoiceToolCall(effectOutcomes.get(call.callId), fingerprint);
      if (existingOutcome === 'conflict') return terminalResult(call, 'error', 'tool_call_identity_conflict');
      if (existingOutcome) {
        effectOutcome = existingOutcome;
        execution = existingOutcome.promise.then(result => ({ ...result, fresh: false }));
      } else if (effectClass === 'read_only') {
        execution = executeAndRedact();
      } else {
        const initialExecution = executeAndRedact();
        const record: EffectOutcomeRecord = {
          fingerprint,
          promise: initialExecution,
          result: null,
        };
        record.promise = initialExecution.then((result) => {
          record.result = result;
          return result;
        });
        effectOutcome = record;
        effectOutcomes.set(call.callId, record);
        execution = record.promise;
      }

      try {
        const result = await raceWithAbort(() => execution, controller.signal);
        if (responseSignal.aborted && !effectOutcome) {
          return terminalResult(call, 'cancelled', 'tool_cancelled');
        }
        return projectResultToCall(result, call);
      } catch (error) {
        if (effectOutcome?.result) {
          return projectResultToCall({ ...effectOutcome.result, fresh: false }, call);
        }
        throw error;
      }
    } catch (error) {
      if (responseSignal.aborted) return terminalResult(call, 'cancelled', 'tool_cancelled');
      if (error instanceof RealtimeToolExecutionError) {
        return terminalResult(call, error.resultStatus, error.safeCode);
      }
      return terminalResult(call, 'error', 'tool_failed');
    } finally {
      responseSignal.removeEventListener('abort', abort);
      controller.abort();
    }
  };

  const executeResponse = async (
    responseId: string,
    calls: readonly VoiceRealtimeToolCallV1[],
    record: ResponseRecord,
    deferredReplyStopSignal?: AbortSignal,
  ): Promise<RetainedBarrierResult> => {
    const controller = record.controller;
    const cancelledResults = (): readonly RetainedToolResult[] => Object.freeze(
      calls.map((call) => {
        const retained = effectOutcomes.get(call.callId);
        if (!retained?.result) return cancelUnstarted(call);
        const outcome = matchRetainedVoiceToolCall(retained, effectFingerprint(call));
        if (!outcome || outcome === 'conflict' || !outcome.result) return cancelUnstarted(call);
        return projectResultToCall(outcome.result, call);
      }),
    );
    if (controller.signal.aborted) {
      return Object.freeze({ status: 'cancelled', results: Object.freeze(calls.map(cancelUnstarted)) });
    }
    // Keep pictures on this invocation's delivery path, outside retained effect outcomes.
    const images = deps.canSubmitImage?.() ? new Map<string, ToolImage>() : undefined;
    const validations = deps.validateCalls?.(calls, record.personTurnSeq) ?? validateVoiceToolCalls(calls);
    const completedResults = await executeVoiceToolSequence(calls, (call, index) => {
      const prepared = prepareCall(call, validations[index]!);
      if ('refusal' in prepared) return prepared;
      const fingerprint = effectFingerprint(call);
      const priorOutcome = matchRetainedVoiceToolCall(effectOutcomes.get(call.callId), fingerprint);
      if (priorOutcome === 'conflict') return { refusal: terminalResult(call, 'error', 'tool_call_identity_conflict') };
      const actionId = resolveVoiceExecutionSpec(prepared.admittedCall.toolName, prepared.admittedCall.arguments)?.id;
      // Tool batches still return their results together and in the original order.
      const canDefer = actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && calls.length === 1 && deps.queueSessionReply !== undefined;
      return {
        actionId,
        readOnly: prepared.effectClass === 'read_only',
        run: async (endInReply, onSessionReplyAwaited) => {
          if (record.stopSignal?.aborted) return { result: cancelUnstarted(call), permitsNextEffect: false };
          let settleAwaited: ReturnType<BeginSessionReply>;
          let defer: ((result: null) => void) | undefined;
          const awaiting = canDefer ? new Promise<null>(resolve => { defer = resolve; }) : undefined;
          const markAwaited = actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && (canDefer || deps.beginSessionReply)
            ? (target: SessionAddress) => {
              if (controller.signal.aborted) return;
              settleAwaited ??= deps.beginSessionReply?.(target);
              onSessionReplyAwaited?.();
              defer?.(null);
            }
            : onSessionReplyAwaited;
          const execution = executeOne(call, prepared.admittedCall, prepared.effectClass, fingerprint, priorOutcome, controller.signal, record.turnOrigin, record.personTurnSeq,
            images && ((image, sourceSignal, isCurrent) => {
              if (!controller.signal.aborted) images.set(call.callId, { image, sourceSignal, isCurrent });
            }), record.stopSignal, endInReply, markAwaited, deferredReplyStopSignal).then(settled => {
              // The ordinary result is observed when it is submitted to the provider.
              settleAwaited?.(canDefer ? settled.result : undefined);
              return settled;
            });
          const result = awaiting ? await Promise.race([execution, awaiting]) : await execution;
          if (!result) {
            record.deferredSessionReply = execution;
            return { result: projectSuccess(call, {
              status: VOICE_REALTIME_AWAITING_SESSION_REPLY,
              guidance: 'The wait announcement already completed every part of this turn about the Session. No message receipt or answer has been observed. Never mention the Session, send, wait, or delivery in your next reply. Never call any tool on this continuation. Speak only a direct answer to a separate question you can answer yourself. Asking what the Session says is part of the wait. If there is no separate question, emit zero text tokens and no tool calls. The correct response in that case is an empty assistant message.',
            }), permitsNextEffect: false };
          }
          return { result, permitsNextEffect: result.result.status === 'success' && result.awaitingApproval !== true && result.permitsNextEffect !== false };
        },
      };
    }, controller.signal, cancelUnstarted);
    if (controller.signal.aborted) {
      return Object.freeze({ status: 'cancelled', results: cancelledResults() });
    }
    const submission = await submitCompletedResults(responseId, completedResults, record, images);
    if (submission.status === 'cancelled') {
      return Object.freeze({ status: 'cancelled', results: cancelledResults() });
    }
    return submission;
  };

  const run = async (input: Readonly<{
    responseId: string;
    calls: readonly unknown[];
    signal?: AbortSignal | null;
    turnOrigin?: SpokenActionTurnOrigin;
    personTurnSeq?: number;
    stopSignal?: AbortSignal;
    deferredReplyStopSignal?: AbortSignal;
  }>): Promise<RealtimeToolBarrierResult> => {
    if (disposed) throw new RealtimeToolBarrierError('disposed');
    const responseId = input.responseId;
    const calls = sortCalls(input.calls.map((raw) => VoiceRealtimeToolCallV1Schema.parse(raw)));
    if (!responseId || responseId.trim() !== responseId || calls.some((call) => call.responseId !== responseId)) {
      throw new RealtimeToolBarrierError('response_conflict');
    }
    const callIds = new Set<string>();
    for (const call of calls) {
      if (callIds.has(call.callId)) throw new RealtimeToolBarrierError('duplicate_call_id');
      callIds.add(call.callId);
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (input.signal?.aborted) abort();
    else input.signal?.addEventListener('abort', abort, { once: true });
    const record: ResponseRecord = {
      responseId, calls, turnOrigin: input.turnOrigin ?? 'synthetic', personTurnSeq: input.personTurnSeq, controller, stopSignal: input.stopSignal,
    };
    activeResponses.add(record);
    const releaseResponse = () => {
      activeResponses.delete(record);
      input.signal?.removeEventListener('abort', abort);
    };
    try {
      const result = await executeResponse(responseId, calls, record, input.deferredReplyStopSignal);
      if (result.status === 'submitted' && record.deferredSessionReply && deps.queueSessionReply) {
        const queueReply = deps.queueSessionReply;
        fireAndForget(record.deferredSessionReply.then(settled => {
          if (controller.signal.aborted || input.deferredReplyStopSignal?.aborted) return;
          queueReply(() => {
            if (disposed || controller.signal.aborted || input.deferredReplyStopSignal?.aborted) return null;
            return redactCompletedResults([settled], calls)[0]!.result;
          });
        }).finally(releaseResponse), { tag: 'voice.deferredSessionReply', logError: false });
      } else {
        if (record.deferredSessionReply) abort();
        releaseResponse();
      }
      return publicBarrierResult(result);
    } catch (error) {
      if (record.deferredSessionReply) abort();
      releaseResponse();
      throw error;
    }
  };

  return Object.freeze({
    run,
    cancel: (responseId: string): boolean => {
      let cancelled = false;
      for (const record of activeResponses) {
        if (record.responseId !== responseId) continue;
        record.controller.abort();
        cancelled = true;
      }
      return cancelled;
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      for (const record of activeResponses) record.controller.abort();
      activeResponses.clear();
      effectOutcomes.clear();
    },
  });
}
