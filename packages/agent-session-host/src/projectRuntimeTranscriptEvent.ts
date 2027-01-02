import type { OrderedFileEdit } from './diff/turnChangeSetCollector.js';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { createHash } from 'node:crypto';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import {
  readHappierActionExecuteActionId,
  readHappierActionToolFailure,
  readHappierActionToolPayload,
} from '@happier-dev/protocol/actions/happierActionToolResult';
import { parseMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import {
  SessionNeedsYouRaiseInputV1Schema,
  type SessionNeedsYouRaiseInputV1,
  type SessionNeedsYouRaiseOutputV1,
} from '@happier-dev/protocol/sessions/permissions/v1';

import type { RuntimeTranscriptProjectionResult } from './runtimeTranscriptProjectionResult.js';
import {
  assertRequiredTranscriptAdmission,
  commitRequiredRuntimeTranscriptMessage,
  commitRequiredRuntimeTranscriptUserText,
  type RuntimeTranscriptProjectionSession,
  type TranscriptMessageCommitResult,
} from './runtimeTranscriptCommit.js';
import { RuntimeTranscriptRequiredAdmissionError } from './runtimeTranscriptAdmissionError.js';
import { isForegroundTurnRuntimeTranscriptEvent, isSessionScopedRuntimeTranscriptEvent } from './runtimeTranscriptScope.js';
import { projectRuntimeCompactionEvent } from './projectRuntimeCompactionEvent.js';
import type { AgentSessionRuntimeEvent } from '@happier-dev/protocol/runtime';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { resolveToolMutationClassification } from '@happier-dev/protocol/tools/toolMutationClassification';
import { UNANSWERED_TOOL_RESULT_ERROR } from '@happier-dev/protocol/tools/v2/meta';
import { canonicalizeGenericSubAgentToolName, isAsyncSubAgentLaunchToolResult, NATIVE_HELPER_STOP_UNCONFIRMED_CODE } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { UsageMcpBindingUsageSchema, type UsageMcpBindingIdentity } from '@happier-dev/protocol/usage/coach/usageMcpBindingUsage';
import { buildSessionTranscriptMessageProvenanceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionTranscriptObservationProvenanceV1, ToolNormalizationSourceV3, TurnChangeSet } from '@happier-dev/protocol';

import { createAcpToolIdentity, createReplayedAcpToolIdentity } from './acpToolIdentity.js';
import { ACP_USAGE_UPDATE_SOURCE, isNativeContextOnlyUsageObservation } from './runtimeUsageObservation.js';
import { getAgentRuntimeInputCapability, resolveBundledAgentIdFromContributionIdentity, type AgentId } from '@happier-dev/agents';
import { emitCanonicalTurnDiffTool } from './diff/emitCanonicalTurnDiffTool.js';
import type { NormalizedToolTurnChangeTracker } from './diff/normalizedToolTurnChangeTracker.js';
import type { NormalizedToolChangeResult } from './diff/normalizedToolChangeTypes.js';
import { hasAcceptedEphemeralSendOutcome } from './ephemeralSendOutcome.js';
import type { ACPMessageData, ACPProvider } from './sessionMessageTypes.js';
import type { StreamedTranscriptFlushSummary, StreamedTranscriptWriter } from './streamedTranscriptWriter/index.js';
import { hasVisibleTranscriptText } from './streamedTranscriptWriter/buildStreamedTranscriptSegmentSnapshot.js';
import { carryHolderReplayRange, getHolderReplayCommit, type HolderReplayCommit } from './sessionHolderReplayPosition.js';
import { getCommittedLaunchCreationTimes, getSessionCommittedTranscriptLocalIds } from './committedTranscriptLocalIdBaseline.js';
import type { CommittedTranscriptAdmission } from './transcriptPort.js';
import {
  carriesLiveToolOutput,
  createLiveToolOutputJoiner,
  DEFAULT_LIVE_TOOL_OUTPUT_POLICY,
  projectLiveToolSnapshot,
  type LiveToolOutputPolicy,
} from './liveToolOutput.js';

type RuntimeMessageStreamArgs = Readonly<{
  streamKey: string;
  sidechainId: string | null;
  messageId?: string;
  foregroundTurnId?: string;
  phase?: 'commentary';
}>;

type RuntimeMessageDeltaBridge = Readonly<{
  appendAssistantDelta: (args: RuntimeMessageStreamArgs & Readonly<{ deltaText: string; holderReplay?: HolderReplayCommit; streamMessageId?: string }>) => void | Promise<void>;
  appendThinkingDelta: (args: RuntimeMessageStreamArgs & Readonly<{ deltaText: string; holderReplay?: HolderReplayCommit }>) => void | Promise<void>;
  finalizeSegment: (args: RuntimeMessageStreamArgs & Readonly<{
    channel: 'assistant' | 'reasoning';
    text: string | undefined;
    sourceMessageId: string;
    holderReplay?: HolderReplayCommit;
    unnamedStreamKey?: string;
    withdrawn?: true;
    admission?: CommittedTranscriptAdmission;
  }>) => Promise<StreamedTranscriptFlushSummary | null>;
  flushAll: (args: Readonly<{
    reason: 'tool-call-boundary' | 'turn-end' | 'abort';
    interruptedReason?: string;
    selectStream?: (stream: Pick<RuntimeMessageStreamArgs, 'streamKey' | 'foregroundTurnId' | 'messageId' | 'sidechainId'>) => boolean;
  }>) => Promise<readonly StreamedTranscriptFlushSummary[]>;
  hasStream: (streamKey: string) => boolean;
}>;

export { RuntimeTranscriptRequiredAdmissionError };
export type { RuntimeTranscriptRequiredAdmissionFailureReason } from './runtimeTranscriptAdmissionError.js';

export class RuntimeTranscriptForegroundAnswerSaveError extends RuntimeTranscriptRequiredAdmissionError {}

export { commitRequiredRuntimeTranscriptMessage, type RuntimeTranscriptProjectionSession } from './runtimeTranscriptCommit.js';

export type { RuntimeTranscriptProjectionResult } from './runtimeTranscriptProjectionResult.js';

type TerminalSourceMessageReceipt = NonNullable<Extract<RuntimeTranscriptProjectionResult, { projected: true }>['terminalSourceMessage']>;

// Foreground streaming and native file follow share the Session's ordered
// projection and its active stream writer. Retain exact live receipts beside
// the committed-ID baseline so a joining delivery admission can recheck them.
export type RuntimeTranscriptProjectionParams = Parameters<typeof projectRuntimeTranscriptEvent>[0];
export type AdmittedRuntimeTranscriptProjectionParams = Omit<RuntimeTranscriptProjectionParams, 'event'> & Readonly<{
  event: AgentSessionRuntimeEvent;
}>;
type NativeTranscriptCommitReceipt = TranscriptMessageCommitResult & Readonly<{
  directObservation?: ReturnType<typeof resolveCommittedTranscriptObservation>;
}>;
type CommittedNativeTranscript = Readonly<{
  role: 'assistant' | 'reasoning' | 'user';
  sidechainId: string | null;
  hasText: boolean;
  result: Promise<NativeTranscriptCommitReceipt>;
}>;
type SessionTranscriptProjection = {
  commits: Map<string, CommittedNativeTranscript>;
  tail: Promise<void>;
  stream?: Readonly<{ provider: ACPProvider; bridge: RuntimeMessageDeltaBridge }>;
  sessionScopedToolIds?: true;
  liveToolOutput: ReturnType<typeof createLiveToolOutputJoiner>;
  acpContextUsage?: Readonly<{ usedTokens?: number; windowTokens?: number }>;
  /** The reply a Stop cut off, awaiting its committed source. */
  stoppedAnswer?: NonNullable<StreamedTranscriptFlushSummary['segments'][number]['interrupted']> & { sidechainId: string | null };
  /** Settles once everything the Agent streamed so far, and a Stop, reached the writer. */
  streamedSoFar?: () => Promise<unknown>;
  /** The host writes the main answer itself once the work is done, so the Agent's record adds none of it. */
  hostWritesAnswer?: true;
};
const transcriptProjections = new WeakMap<RuntimeTranscriptProjectionSession, SessionTranscriptProjection>();

function getSessionTranscriptProjection(session: RuntimeTranscriptProjectionSession) {
  let state = transcriptProjections.get(session);
  if (!state) {
    state = { commits: new Map(), tail: Promise.resolve(), liveToolOutput: createLiveToolOutputJoiner() };
    transcriptProjections.set(session, state);
  }
  return state;
}

/** Cloud history knows vendor tool IDs but has no authority to name a foreground host Turn. */
export function useSessionScopedRuntimeToolIds(session: RuntimeTranscriptProjectionSession): void {
  getSessionTranscriptProjection(session).sessionScopedToolIds = true;
}

function bindSessionTranscriptProjection<T extends RuntimeTranscriptProjectionParams>(params: T) {
  const state = getSessionTranscriptProjection(params.session);
  if (params.provider && params.runtimeMessageDeltaBridge) {
    state.stream = { provider: params.provider, bridge: params.runtimeMessageDeltaBridge };
  }
  return { state, params: !params.runtimeMessageDeltaBridge && state.stream && state.stream.provider === params.provider
    ? { ...params, runtimeMessageDeltaBridge: state.stream.bridge } : params };
}

function enqueueSessionTranscriptProjection(
  state: SessionTranscriptProjection,
  project: () => Promise<RuntimeTranscriptProjectionResult>,
): Promise<RuntimeTranscriptProjectionResult> {
  const result = state.tail.then(project);
  state.tail = result.then(() => undefined, () => undefined);
  return result;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function resolveCommittedTranscriptObservation(event: Readonly<{
  emittedAtMs: number;
}>, historicalSource?: true): Readonly<{
  createdAt: number;
  updatedAt: number;
  provenance: SessionTranscriptObservationProvenanceV1;
}> {
  return {
    createdAt: event.emittedAtMs,
    updatedAt: event.emittedAtMs,
    provenance: { kind: 'non_dependent', source: historicalSource ? 'history' : 'external' },
  };
}

export function buildForegroundStreamKey(turnId: string, channel: 'assistant' | 'reasoning'): string {
  return JSON.stringify([turnId, channel, null]);
}

function buildRuntimeMessageStreamArgs(
  event: Extract<AgentSessionRuntimeEvent, { kind: 'message-delta' | 'transcript-message-committed' | 'transcript-message-retracted' }>,
  channel: 'assistant' | 'reasoning',
  messageId: string | null = 'messageId' in event ? event.messageId ?? null : null,
): RuntimeMessageStreamArgs {
  const foreground = event.kind !== 'transcript-message-retracted' && isForegroundTurnRuntimeTranscriptEvent(event);
  const sidechainId = 'sidechainId' in event ? event.sidechainId ?? null : null;
  return {
    // A native message has one transcript identity even when its authoritative
    // source observation is Session scoped. Only unnamed output needs turn scope.
    streamKey: messageId
      ? JSON.stringify([event.sessionId, sidechainId, channel, messageId])
      : foreground
        ? buildForegroundStreamKey(event.turnId, channel)
        : JSON.stringify([event.sessionId, sidechainId, event.turnId ?? null, channel, null]),
    sidechainId,
    ...('phase' in event && event.phase === 'commentary' ? { phase: event.phase } : {}),
    ...(messageId ? { messageId } : {}),
    ...(foreground ? { foregroundTurnId: event.turnId } : {}),
  };
}

type TurnRowReceipt = (turnId: string, sequence: number, isAssistantAnswer?: boolean) => void;

function readTurnRowSequence(delivered: boolean, sequence: number | undefined): number | undefined {
  return delivered && sequence !== undefined && Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : undefined;
}

function isAssistantAnswerTranscript(
  event: Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-committed' | 'message-delta' }>,
  hasText: boolean,
): boolean {
  return (!('phase' in event) || event.phase !== 'commentary')
    && (event.kind === 'message-delta' ? event.channel === 'assistant' : event.role === 'assistant') && hasText;
}

export function isForegroundAssistantAnswer(
  event: Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-committed' | 'message-delta' }>,
): event is typeof event & Readonly<{ turnId: string }> {
  return isForegroundTurnRuntimeTranscriptEvent(event) && isAssistantAnswerTranscript(event, hasVisibleTranscriptText(event.text));
}

function projectCommittedAssistantReceipt(
  event: Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-committed' | 'message-delta' }>,
  result: TranscriptMessageCommitResult,
  onTurnRowCommitted?: TurnRowReceipt,
  hasText = hasVisibleTranscriptText(event.text),
): Readonly<{ finalAssistantMessageSeq?: number }> {
  if (!isForegroundTurnRuntimeTranscriptEvent(event)) return {};
  const sequence = readTurnRowSequence(result.delivered, result.committedSequence);
  if (sequence === undefined) return {};
  const isAssistantAnswer = isAssistantAnswerTranscript(event, hasText);
  onTurnRowCommitted?.(event.turnId, sequence, isAssistantAnswer);
  return isAssistantAnswer ? { finalAssistantMessageSeq: sequence } : {};
}

function buildRuntimeToolLocalId(event: Readonly<{
  sessionId: string;
  turnId?: string;
  sidechainId?: string;
  toolCallId: string;
}>, kind: 'tool-call' | 'tool-result', session?: RuntimeTranscriptProjectionSession): string {
  const identity = createAcpToolIdentity({
    sessionId: event.sessionId,
    turnId: session && transcriptProjections.get(session)?.sessionScopedToolIds ? null : event.turnId ?? null,
    sidechainId: event.sidechainId ?? null,
    toolCallId: event.toolCallId,
  });
  return kind === 'tool-call' ? identity.callLocalId : identity.resultLocalId;
}

function commitRuntimeTurnCancellation(
  params: Parameters<typeof projectRuntimeTranscriptEvent>[0],
  event: Extract<AgentSessionRuntimeEvent, { kind: 'turn-cancelled' }>,
): Promise<TerminalSourceMessageReceipt> | undefined {
  if (!params.provider || params.replayCloudTranscript || params.questionWaitTurnId === event.turnId) return undefined;
  return commitRuntimeTurnCancellationMarker({ session: params.session, provider: params.provider, event,
    ...(params.admission === undefined ? {} : { admission: params.admission }) });
}

/** The one stopped-turn marker writer, for a Session's turn and a background Run's. */
export function commitRuntimeTurnCancellationMarker(params: Readonly<{
  session: RuntimeTranscriptProjectionSession;
  provider: ACPProvider;
  event: Pick<Extract<AgentSessionRuntimeEvent, { kind: 'turn-cancelled' }>, 'kind' | 'turnId' | 'agentTurnId' | 'cause' | 'emittedAtMs'>;
  admission?: CommittedTranscriptAdmission;
}>): Promise<TerminalSourceMessageReceipt> {
  const { event } = params;
  const markerId = event.agentTurnId ?? event.turnId;
  const localId = `${markerId}:turn_cancelled`;
  return commitRequiredRuntimeTranscriptMessage({
    session: params.session,
    provider: params.provider,
    body: { type: 'turn_cancelled', id: markerId, cause: event.cause },
    localId,
    meta: { source: 'runtime', runtimeEventKind: event.kind, runtimeTurnId: event.turnId },
    createdAt: event.emittedAtMs,
    updatedAt: event.emittedAtMs,
    provenance: { kind: 'non_dependent', source: 'external' },
    eventKind: event.kind,
    ...(params.admission === undefined ? {} : { admission: params.admission }),
  }).then(result => ({ localId,
    ...(result.committedSequence === undefined ? {} : { committedSequence: result.committedSequence }),
    ...(result.personalFollow ? { personalFollow: result.personalFollow } : {}),
    ...(result.whenCommitted ? { whenCommitted: result.whenCommitted } : {}),
  }));
}

export function buildRuntimeTurnFailureMarkerLocalId(turn: Readonly<{ turnId: string; agentTurnId?: string }>): string {
  return `${turn.agentTurnId ?? turn.turnId}:turn_failed`;
}

/** The one typed failed-turn marker writer for native output and host failures. */
export async function commitRuntimeTurnFailureMarker(params: Readonly<{
  session: RuntimeTranscriptProjectionSession;
  provider: ACPProvider;
  event: Pick<Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>, 'turnId' | 'agentTurnId' | 'emittedAtMs'>;
  meta?: Record<string, unknown>;
  /** The person the turn worked for; absent when nobody but the Session's own Account did. */
  actionRequestAttributionV1?: ActionRequestAttributionV1;
  provenance?: SessionTranscriptObservationProvenanceV1;
  admission?: CommittedTranscriptAdmission;
}>) {
  const markerId = params.event.agentTurnId ?? params.event.turnId;
  const localId = buildRuntimeTurnFailureMarkerLocalId(params.event);
  const result = await commitRequiredRuntimeTranscriptMessage({
    session: params.session, provider: params.provider,
    body: { type: 'turn_failed', id: markerId }, localId,
    meta: { ...params.meta, source: 'runtime', runtimeEventKind: 'turn-failed', runtimeTurnId: params.event.turnId,
      ...(params.actionRequestAttributionV1 ? { actionRequestAttributionV1: params.actionRequestAttributionV1 } : {}) },
    createdAt: params.event.emittedAtMs, updatedAt: params.event.emittedAtMs,
    provenance: params.provenance ?? { kind: 'non_dependent', source: 'external' },
    eventKind: 'turn-failed',
    ...(params.admission === undefined ? {} : { admission: params.admission }),
  });
  const committed = result.committedSequence === undefined ? await result.whenCommitted : null;
  const committedSequence = committed?.committedSequence ?? result.committedSequence;
  const personalFollow = committed?.personalFollow ?? result.personalFollow;
  return { localId,
    ...(committedSequence === undefined ? {} : { committedSequence }),
    ...(personalFollow ? { personalFollow } : {}),
    ...(result.whenCommitted ? { whenCommitted: result.whenCommitted } : {}),
  };
}

/** What a call's row says when its turn ended without a result. The external effect stays open. */
export function buildUnansweredToolResultOutput(status: 'cancelled' | 'failed') {
  return { status, error: UNANSWERED_TOOL_RESULT_ERROR };
}

/** The Session has committed the question and is yielding for its answer. */
export type HeldSessionQuestion = Readonly<{
  requestId: string;
  input: SessionNeedsYouRaiseInputV1;
}>;

function readWaitingQuestionInput(toolName: string, input: unknown): SessionNeedsYouRaiseInputV1 | undefined {
  const identity = parseMcpToolWireNameV1(toolName);
  if (identity?.server !== 'happier') return undefined;
  const actionId = SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1;
  const usesActionExecute = identity.tool === 'action_execute';
  if (usesActionExecute
    ? !readHappierActionExecuteActionId(toolName, input, (id): id is typeof actionId => id === actionId)
    : identity.tool !== findActionSpec(actionId)?.bindings?.mcpToolName) return undefined;
  const payload = readHappierActionToolPayload(input);
  const operands = usesActionExecute && isRecord(payload) ? readHappierActionToolPayload(payload.input) : payload;
  const parsed = SessionNeedsYouRaiseInputV1Schema.safeParse(operands);
  return parsed.success && 'mode' in parsed.data && parsed.data.mode === 'wait' ? parsed.data : undefined;
}

function matchesHeldQuestionInput(
  sessionId: string,
  nativeInput: SessionNeedsYouRaiseInputV1,
  admittedInput: SessionNeedsYouRaiseInputV1,
): boolean {
  // Action admission binds the current Session when the native call omits its target.
  return sameStrictJsonValue(
    { ...nativeInput, sessionId: nativeInput.sessionId ?? sessionId },
    { ...admittedInput, sessionId: admittedInput.sessionId ?? sessionId },
  );
}

function heldQuestionOutput(question: HeldSessionQuestion): SessionNeedsYouRaiseOutputV1 {
  return { ok: true, requestId: question.requestId, mode: 'wait' };
}

/** Calls retain correction custody until their native result arrives: a revised row keeps its first creation time. */
export function createRuntimeTranscriptProjector() {
  const pendingCalls = new Map<string, {
    sessionId: string;
    turnId?: string;
    sidechainId?: string;
    isHelper: boolean;
    toolCallId: string;
    createdAtMs: number;
    awaitsProcessExit: boolean;
    question?: Readonly<{ toolName: string; input: SessionNeedsYouRaiseInputV1 }>;
    questionYieldResult?: Extract<AgentSessionRuntimeEvent, { kind: 'tool-result' }>;
    provisionalResult?: { createdAtMs: number; kind: 'launch' | 'settlement' };
  }>();
  const project = (input: AdmittedRuntimeTranscriptProjectionParams & Readonly<{ priorProjection?: Promise<void> }>) => {
    const bound = bindSessionTranscriptProjection(input);
    const { state } = bound;
    const params = bound.params;
    const event = params.event;
    if (event.sessionId !== params.session.sessionId) {
      return enqueueSessionTranscriptProjection(state, () => projectRuntimeTranscriptEventNow(params));
    }
    // Native cancellation is already authoritative. Publish its marker before
    // joining earlier transcript writes, while retaining their ordered drain.
    const cancellationMarker = event.kind === 'turn-cancelled'
      ? commitRuntimeTurnCancellation(params, event) : undefined;
    void cancellationMarker?.catch(() => undefined);
    return enqueueSessionTranscriptProjection(state, async () => {
      await params.priorProjection;
      const terminal = event.kind === 'turn-cancelled' || event.kind === 'turn-failed' || event.kind === 'turn-complete';
      const pendingCall = event.kind === 'tool-call' || event.kind === 'tool-result'
        ? pendingCalls.get(buildRuntimeToolLocalId(event, 'tool-call'))
        : undefined;
      const wait = !params.historicalSource && !params.replayCloudTranscript && 'turnId' in event
        && params.questionWaitTurnId === event.turnId ? params.questionWait : undefined;
      if (wait && event.kind === 'tool-result' && event.isError && pendingCall?.question
        && matchesHeldQuestionInput(event.sessionId, pendingCall.question.input, wait.input)
        && !readHappierActionToolFailure(pendingCall.question.toolName, pendingCall.question.input, event.output)
        && !(isRecord(event.output)
          && readHappierActionToolFailure(pendingCall.question.toolName, pendingCall.question.input, event.output.error))) {
        // Decide when the ordered turn ends, in case another matching native call is still arriving.
        pendingCall.questionYieldResult = event;
        return { projected: true, kind: event.kind };
      }
      if (terminal) {
        // Some native MCP requests carry no call ID. Use the actual ID of the
        // unique outstanding call with the same Action and validated operands.
        const waitingCalls = wait ? [...pendingCalls.values()].filter(call => call.sessionId === event.sessionId
          && call.turnId === event.turnId && call.question
          && matchesHeldQuestionInput(event.sessionId, call.question.input, wait.input)) : [];
        const waitingCall = waitingCalls.length === 1 ? waitingCalls[0] : undefined;
        for (const call of pendingCalls.values()) {
          if (call.sessionId !== event.sessionId || call.turnId !== event.turnId) continue;
          const helperStopUnconfirmed = call.isHelper && event.kind === 'turn-cancelled' && event.cause === 'user';
          if (call.sidechainId !== undefined && !helperStopUnconfirmed) continue;
          if (call.provisionalResult && (call.provisionalResult.kind === 'settlement' || !helperStopUnconfirmed)) continue;
          if (event.kind === 'turn-complete' && call.awaitsProcessExit) continue;
          // A terminal turn settles the transcript wait, not the external effect.
          // Later native results keep the same projection identity; the existing
          // transcript transport owns revision arbitration.
          const nativeResult = call.questionYieldResult;
          const heldQuestion = call === waitingCall ? wait : undefined;
          const createdAtMs = call.provisionalResult?.createdAtMs ?? nativeResult?.emittedAtMs ?? event.emittedAtMs;
          const settlementEvent = nativeResult
            ? heldQuestion ? { ...nativeResult, output: heldQuestionOutput(heldQuestion), isError: false } : nativeResult
            : {
              kind: 'tool-result' as const, sessionId: call.sessionId, turnId: call.turnId,
              ...(call.sidechainId ? { sidechainId: call.sidechainId } : {}),
              toolCallId: call.toolCallId, sequence: event.sequence, emittedAtMs: event.emittedAtMs,
              isError: heldQuestion === undefined && !helperStopUnconfirmed,
              output: heldQuestion ? heldQuestionOutput(heldQuestion)
                : helperStopUnconfirmed
                  ? { status: 'unknown', code: NATIVE_HELPER_STOP_UNCONFIRMED_CODE }
                  : buildUnansweredToolResultOutput(event.kind === 'turn-cancelled' ? 'cancelled' : 'failed'),
            };
          const settlement = await projectRuntimeTranscriptEventNow({ ...params, toolRowCreatedAtMs: createdAtMs, event: settlementEvent });
          if (settlement.projected) {
            if (nativeResult) {
              pendingCalls.delete(buildRuntimeToolLocalId(nativeResult, 'tool-call'));
              continue;
            }
            call.provisionalResult = { createdAtMs, kind: 'settlement' };
            const id = buildRuntimeToolLocalId(settlementEvent, 'tool-result', params.session);
            getCommittedLaunchCreationTimes(getSessionCommittedTranscriptLocalIds(params.session)).set(id, {
              createdAt: createdAtMs, toolCallId: call.toolCallId,
              ...(call.sidechainId ? { sidechainId: call.sidechainId } : {}),
            });
          }
        }
      }
      let toolRowCreatedAtMs = event.kind === 'tool-call' ? pendingCall?.createdAtMs : pendingCall?.provisionalResult?.createdAtMs;
      let restoredToolResultLocalId: string | undefined;
      if (event.kind === 'tool-result' && !pendingCall && event.turnId === undefined) {
        // A Session-scoped launch can arrive without a matching runtime call, or be restored from Home.
        const committedLocalIds = getSessionCommittedTranscriptLocalIds(params.session);
        const resultLocalId = buildRuntimeToolLocalId(event, 'tool-result');
        const launches = getCommittedLaunchCreationTimes(committedLocalIds);
        toolRowCreatedAtMs = launches.get(resultLocalId)?.createdAt;
        if (toolRowCreatedAtMs === undefined) {
          for (const [localId, launch] of launches) {
            if (launch.toolCallId !== event.toolCallId || launch.sidechainId !== event.sidechainId) continue;
            restoredToolResultLocalId = localId;
            toolRowCreatedAtMs = launch.createdAt;
            break;
          }
        }
        // The stored row already holds its final result.
        if (toolRowCreatedAtMs === undefined && committedLocalIds.has(resultLocalId)) return { projected: true, kind: event.kind };
      }
      const result = await projectRuntimeTranscriptEventNow({ ...params,
        ...(toolRowCreatedAtMs === undefined ? {} : { toolRowCreatedAtMs }),
      }, cancellationMarker, restoredToolResultLocalId);
      if (result.projected && event.kind === 'tool-call' && !pendingCall) {
        const isHelper = canonicalizeGenericSubAgentToolName(event.toolName) === 'SubAgent';
        const questionInput = !params.historicalSource && !params.replayCloudTranscript && isForegroundTurnRuntimeTranscriptEvent(event)
          ? readWaitingQuestionInput(event.toolName, event.input) : undefined;
        pendingCalls.set(buildRuntimeToolLocalId(event, 'tool-call'), {
          sessionId: event.sessionId, toolCallId: event.toolCallId, createdAtMs: event.emittedAtMs,
          // A native Codex shell with a process ID can keep running after the answer.
          awaitsProcessExit: event.toolName === 'Bash' && isRecord(event.input)
            && typeof event.input.processId === 'string' && event.input.processId.length > 0
            && params.toolNormalizationSource?.protocol === 'native'
            && resolveBundledAgentIdFromContributionIdentity(params.toolNormalizationSource.agent) === 'codex',
          isHelper,
          ...(questionInput ? { question: { toolName: event.toolName, input: questionInput } } : {}),
          ...(isHelper || isForegroundTurnRuntimeTranscriptEvent(event) ? { turnId: event.turnId } : {}),
          ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
        });
      } else if (result.projected && event.kind === 'tool-result') {
        const isLaunch = isAsyncSubAgentLaunchToolResult(event.output);
        if (pendingCall && isLaunch) pendingCall.provisionalResult ??= { createdAtMs: event.emittedAtMs, kind: 'launch' };
        else {
          pendingCalls.delete(buildRuntimeToolLocalId(event, 'tool-call'));
          if (!pendingCall && event.turnId === undefined) {
            const committedLocalIds = getSessionCommittedTranscriptLocalIds(params.session);
            const eventLocalId = buildRuntimeToolLocalId(event, 'tool-result');
            const resultLocalId = restoredToolResultLocalId ?? eventLocalId;
            const launches = getCommittedLaunchCreationTimes(committedLocalIds);
            // After a restart, a shell's restart notice still gives way to its real output.
            const isProvisional = isLaunch || isRecord(event.output) && event.output.errorCode === 'opencode_background_shell_restarted';
            if (isProvisional) {
              launches.set(resultLocalId, { ...launches.get(resultLocalId), createdAt: toolRowCreatedAtMs ?? event.emittedAtMs });
            } else {
              committedLocalIds.add(resultLocalId);
              committedLocalIds.add(eventLocalId);
              launches.delete(resultLocalId);
            }
          }
        }
      }
      return result;
    });
  };
  return Object.assign(project, {
    /** Resume settlement for a foreground call that is already committed. */
    restoreForegroundToolCall(session: RuntimeTranscriptProjectionSession, call: Readonly<{
      turnId: string; toolCallId: string; toolName: string; createdAtMs: number;
    }>) {
      const identity = { sessionId: session.sessionId, turnId: call.turnId, toolCallId: call.toolCallId };
      pendingCalls.set(buildRuntimeToolLocalId(identity, 'tool-call'), {
        ...identity, createdAtMs: call.createdAtMs, awaitsProcessExit: false,
        isHelper: canonicalizeGenericSubAgentToolName(call.toolName) === 'SubAgent',
      });
    },
  });
}

function buildRuntimeFileEditLocalId(event: Readonly<{
  sessionId: string;
  turnId?: string;
  sidechainId?: string;
  editId: string;
}>): string {
  return createAcpToolIdentity({
    sessionId: event.sessionId,
    turnId: event.turnId ?? null,
    sidechainId: event.sidechainId ?? null,
    toolCallId: `file-edit:${event.editId}`,
  }).callLocalId;
}

function buildRuntimeToolMeta(event: Readonly<{
  turnId?: string;
}>, kind: 'tool-call' | 'tool-result'): Record<string, unknown> {
  return {
    source: 'runtime',
    runtimeEventKind: kind,
    ...(event.turnId ? { runtimeTurnId: event.turnId } : {}),
  };
}

function readNormalizedToolChangeResult(value: unknown): NormalizedToolChangeResult | undefined {
  if (!isRecord(value) || !isRecord(value.fileMutation)) return undefined;
  const mutation = value.fileMutation;
  return {
    fileMutation: {
      ...(mutation.kind === 'create' || mutation.kind === 'update' || mutation.kind === 'delete' || mutation.kind === 'unknown'
        ? { kind: mutation.kind }
        : {}),
      ...(typeof mutation.filePath === 'string' ? { filePath: mutation.filePath } : {}),
      ...(typeof mutation.oldText === 'string' || mutation.oldText === null ? { oldText: mutation.oldText } : {}),
      ...(typeof mutation.newText === 'string' || mutation.newText === null ? { newText: mutation.newText } : {}),
    },
  };
}

export type RuntimeTurnChangeSetPublication = Readonly<{
  turnChangeSet: TurnChangeSet;
  fileEdits?: readonly OrderedFileEdit[];
  eventKind: string;
  /** Host-private evidence: opaque tools count even when they report no file paths. */
  hasToolActivity?: boolean;
  onTurnRowCommitted?: TurnRowReceipt;
  onTurnChangeFacts?: (facts: Readonly<{ turnId: string; changedFiles: boolean | null; committed?: true }>) => void;
  admission?: CommittedTranscriptAdmission;
}>;

export async function publishRuntimeTurnChangeSet(params: RuntimeTurnChangeSetPublication & Readonly<{
  session: RuntimeTranscriptProjectionSession;
  provider: ACPProvider;
  source: ToolNormalizationSourceV3;
  publishTurnChangeSet?: (publication: RuntimeTurnChangeSetPublication) => Promise<void>;
  readTurnDiffBudget?: Parameters<typeof emitCanonicalTurnDiffTool>[0]['readTurnDiffBudget'];
}>): Promise<void> {
  if (params.publishTurnChangeSet) {
    await params.publishTurnChangeSet({
      turnChangeSet: params.turnChangeSet,
      fileEdits: params.fileEdits,
      eventKind: params.eventKind,
      ...(params.hasToolActivity === undefined ? {} : { hasToolActivity: params.hasToolActivity }),
      ...(params.onTurnChangeFacts === undefined ? {} : { onTurnChangeFacts: params.onTurnChangeFacts }),
      ...(params.onTurnRowCommitted === undefined ? {} : { onTurnRowCommitted: params.onTurnRowCommitted }),
      ...(params.admission === undefined ? {} : { admission: params.admission }),
    });
    return;
  }
  // The checkpoint owner forwards its final merged evidence here. An opaque
  // tool with unavailable SCM is unknown, never evidence of a clean turn.
  params.onTurnChangeFacts?.({
    turnId: params.turnChangeSet.turnId,
    ...(params.turnChangeSet.repositoryCheckpoint?.turnCommitSha ? { committed: true } : {}),
    changedFiles: params.turnChangeSet.files.length > 0 ? true
      : params.turnChangeSet.repositoryCheckpoint?.contentConfidence === 'exact' || params.hasToolActivity === false
        ? false : null,
  });
  const messages: Array<Readonly<{ body: ACPMessageData; localId: string }>> = [];
  emitCanonicalTurnDiffTool({
    turnChangeSet: params.turnChangeSet,
    source: params.source,
    rawToolName: 'NormalizedRuntimeToolDiff',
    readTurnDiffBudget: params.readTurnDiffBudget,
    sendToolCall: ({ toolName, input, callId }) => {
      const resolvedCallId = callId ?? `normalized-tool-diff-${params.turnChangeSet.turnId}`;
      messages.push({
        body: { type: 'tool-call', id: resolvedCallId, callId: resolvedCallId, name: toolName, input },
        localId: `${resolvedCallId}:tool-call`,
      });
      return resolvedCallId;
    },
    sendToolResult: ({ callId, output }) => {
      messages.push({
        body: { type: 'tool-result', id: callId, callId, output },
        localId: `${callId}:tool-result`,
      });
    },
  });
  for (const message of messages) {
    const receipt = await commitRequiredRuntimeTranscriptMessage({
      session: params.session,
      provider: params.provider,
      body: message.body,
      localId: message.localId,
      provenance: { kind: 'non_dependent', source: 'external' },
      eventKind: params.eventKind,
      toolNormalizationSource: params.source,
      ...(params.admission === undefined ? {} : { admission: params.admission }),
    });
    const sequence = readTurnRowSequence(receipt.delivered, receipt.committedSequence);
    if (sequence !== undefined) params.onTurnRowCommitted?.(params.turnChangeSet.turnId, sequence);
  }
}

function isForegroundStreamedAnswer(segment: StreamedTranscriptFlushSummary['segments'][number]): boolean {
  return segment.kind === 'assistant' && segment.sidechainId === null
    && !segment.withdrawn && segment.meta?.phase !== 'commentary';
}

function assertStreamedTranscriptFlushDurability(
  summaries: readonly StreamedTranscriptFlushSummary[],
  eventKind: 'tool-call' | 'tool-result' | 'turn-complete' | 'turn-failed' | 'turn-cancelled'
    | 'transcript-message-committed' | 'transcript-message-retracted',
): void {
  const failedRequiredSegments = summaries
    .flatMap((summary) => summary.segments)
    .filter((segment) => (segment.sawText || segment.withdrawn) && !segment.didDurablyFlush);
  if (failedRequiredSegments.length === 0) return;
  // A checkpoint refusal at a tool boundary can still be resolved when the answer closes.
  const finalizingAnswer = (eventKind === 'transcript-message-committed' || eventKind === 'turn-complete')
    && failedRequiredSegments.some(isForegroundStreamedAnswer);
  const SaveError = finalizingAnswer ? RuntimeTranscriptForegroundAnswerSaveError : RuntimeTranscriptRequiredAdmissionError;
  throw new SaveError('streamed_final_not_durable', eventKind);
}

/**
 * Unnamed output carries no message identity, so its rows end only where the projection closes
 * them. Named messages keep their own identity across these boundaries.
 */
async function closeUnnamedForegroundStreams(bridge: RuntimeMessageDeltaBridge, turnId: string,
  onTurnRowCommitted?: TurnRowReceipt): Promise<Readonly<{ finalAssistantMessageSeq?: number }>> {
  const summaries = await bridge.flushAll({
    reason: 'tool-call-boundary',
    selectStream: (stream) => stream.foregroundTurnId === turnId && stream.messageId === undefined,
  });
  return readFlushedAssistantReceipt(summaries, turnId, onTurnRowCommitted);
}

function streamedTranscriptFinalizationFailure(
  error: unknown, eventKind: string, foregroundAnswer = false,
): RuntimeTranscriptRequiredAdmissionError {
  if (error instanceof RuntimeTranscriptRequiredAdmissionError) return error;
  const SaveError = foregroundAnswer ? RuntimeTranscriptForegroundAnswerSaveError : RuntimeTranscriptRequiredAdmissionError;
  return new SaveError('streamed_finalization_failed', eventKind, { cause: error });
}

async function flushRequiredRuntimeTranscriptSegments(params: Readonly<{
  bridge: RuntimeMessageDeltaBridge;
  reason: 'tool-call-boundary' | 'turn-end' | 'abort';
  event: Extract<AgentSessionRuntimeEvent, { kind: 'tool-call' | 'turn-complete' | 'turn-failed' | 'turn-cancelled' }>;
  interruptedReason?: string;
  /** The Session whose main answer a person's Stop cuts off here. */
  stoppedSession?: RuntimeTranscriptProjectionSession;
  onTurnRowCommitted?: TurnRowReceipt;
}>): Promise<Readonly<{ finalAssistantMessageSeq?: number }>> {
  let summaries: readonly StreamedTranscriptFlushSummary[];
  const { event } = params;
  let turnId = event.turnId;
  try {
    const interruptedIds = event.kind === 'turn-complete' ? event.interruptedAnswerMessageIds : undefined;
    const interruptedAnswers = interruptedIds?.length
      ? await params.bridge.flushAll({
        reason: 'abort',
        interruptedReason: 'added-message',
        selectStream: stream => stream.foregroundTurnId === event.turnId && stream.sidechainId === null
          && stream.messageId !== undefined && interruptedIds.includes(stream.messageId),
      })
      : [];
    summaries = [...interruptedAnswers, ...await params.bridge.flushAll({
      reason: params.reason,
      selectStream: (stream) => {
        if (stream.foregroundTurnId === undefined) return false;
        turnId ??= stream.foregroundTurnId;
        return stream.foregroundTurnId === turnId;
      },
      ...(params.interruptedReason ? { interruptedReason: params.interruptedReason } : {}),
    })];
  } catch (error) {
    throw streamedTranscriptFinalizationFailure(error, event.kind, event.kind === 'turn-complete');
  }
  assertStreamedTranscriptFlushDurability(summaries, event.kind);
  if (params.stoppedSession) keepStoppedAnswer(params.stoppedSession, summaries, null);
  return turnId === undefined ? {} : readFlushedAssistantReceipt(summaries, turnId, params.onTurnRowCommitted);
}

function keepStoppedAnswer(session: RuntimeTranscriptProjectionSession, summaries: readonly StreamedTranscriptFlushSummary[],
  sidechainId: string | null): void {
  const interrupted = summaries.flatMap((summary) => summary.segments)
    .filter((segment) => segment.kind === 'assistant' && segment.meta?.phase !== 'commentary'
      && segment.sidechainId === sidechainId && segment.interrupted).at(-1)?.interrupted;
  getSessionTranscriptProjection(session).stoppedAnswer = interrupted && { ...interrupted, sidechainId };
}

function readFinishedMessageReceipt(summary: StreamedTranscriptFlushSummary,
  eventKind: 'transcript-message-committed' | 'transcript-message-retracted', sidechainId: string | null): TranscriptMessageCommitResult {
  assertStreamedTranscriptFlushDurability([summary], eventKind);
  const sequence = summary.segments.find(segment => segment.kind === 'assistant' && segment.sidechainId === sidechainId)?.committedSequence;
  return { persisted: true, delivered: summary.segments.every(segment => !(segment.sawText || segment.withdrawn) || segment.didDeliver),
    ...(sequence === undefined ? {} : { committedSequence: sequence }) };
}

/** A one-off Run whose caller only waits for the reply stores its answer as one row at the end. */
export function writeTranscriptAnswerByHost(session: RuntimeTranscriptProjectionSession): void {
  getSessionTranscriptProjection(session).hostWritesAnswer = true;
}

/**
 * A Run's answer grows through the Run's own writer, while the Agent's record of the conversation is projected onto
 * the Run's transcript target. Both name a message by the same native id: what this writer finished, or a Stop cut
 * off, is known to the target's projection, so the record adds no second row.
 */
export function joinStreamedAnswersToTranscript({ writer, session, sidechainId, streamedSoFar }: Readonly<{
  writer: StreamedTranscriptWriter; session: RuntimeTranscriptProjectionSession; sidechainId: string;
  streamedSoFar: () => Promise<unknown>;
}>): StreamedTranscriptWriter {
  getSessionTranscriptProjection(session).streamedSoFar = streamedSoFar;
  return {
    ...writer,
    finalizeSegment: (opts) => {
      const finished = writer.finalizeSegment(opts);
      const { commits } = getSessionTranscriptProjection(session);
      if (opts.kind !== 'assistant' || opts.sidechainId !== sidechainId || commits.has(opts.sourceMessageId)) return finished;
      const result = finished.then((summary) => {
        if (!summary) throw new RuntimeTranscriptRequiredAdmissionError('durable_custody_rejected', 'transcript-message-committed');
        const receipt = readFinishedMessageReceipt(summary, 'transcript-message-committed', sidechainId);
        getSessionCommittedTranscriptLocalIds(session).add(opts.sourceMessageId);
        return receipt;
      });
      // The target puts the sidechain on what it writes; events for it carry none.
      commits.set(opts.sourceMessageId, { role: 'assistant', sidechainId: null, hasText: !!opts.text?.trim(), result });
      result.catch(() => commits.delete(opts.sourceMessageId));
      return finished;
    },
    flushAll: async (opts) => {
      const summary = await writer.flushAll(opts);
      if (opts.reason === 'abort' && summary.assistant.sawText) keepStoppedAnswer(session, [summary], sidechainId);
      return summary;
    },
  };
}

function readFlushedAssistantReceipt(
  summaries: readonly StreamedTranscriptFlushSummary[],
  turnId: string,
  onTurnRowCommitted?: TurnRowReceipt,
): Readonly<{ finalAssistantMessageSeq?: number }> {
  let finalAssistantMessageSeq: number | undefined;
  for (const summary of summaries) for (const segment of summary.segments) {
    const sequence = readTurnRowSequence(segment.didDeliver, segment.committedSequence);
    if (segment.sidechainId !== null || sequence === undefined) continue;
    const isAssistantAnswer = isForegroundStreamedAnswer(segment);
    onTurnRowCommitted?.(turnId, sequence, isAssistantAnswer);
    if (isAssistantAnswer) {
      finalAssistantMessageSeq = Math.max(finalAssistantMessageSeq ?? 0, sequence);
    }
  }
  return finalAssistantMessageSeq === undefined ? {} : { finalAssistantMessageSeq };
}

export function projectRuntimeTranscriptEvent(params: Readonly<{
  session: RuntimeTranscriptProjectionSession;
  provider?: ACPProvider;
  runtimeMessageDeltaBridge?: RuntimeMessageDeltaBridge;
  admission?: CommittedTranscriptAdmission;
  /** Native replay identity, carried by the host follow adapter without filtering source evidence. */
  sourceReplayLocalId?: string;
  historicalSource?: true;
  replayCloudTranscript?: true | Readonly<{ recoveredTurnId: string }>;
  normalizedToolTurnChangeTracker?: NormalizedToolTurnChangeTracker;
  /** Foreground checkpoint finalization joins native evidence before publishing the single card. */
  publishTurnChangeSet?: (publication: RuntimeTurnChangeSetPublication) => Promise<void>;
  readTurnDiffBudget?: Parameters<typeof emitCanonicalTurnDiffTool>[0]['readTurnDiffBudget'];
  onTurnRowCommitted?: TurnRowReceipt;
  onTurnChangeFacts?: RuntimeTurnChangeSetPublication['onTurnChangeFacts'];
  /** The person the event's turn works for, for the row that closes a failed turn. */
  actionRequestAttributionV1?: ActionRequestAttributionV1;
  toolNormalizationSource?: ToolNormalizationSourceV3;
  /** Host-owned yield witness captured before asynchronous transcript projection. */
  questionWaitTurnId?: string | null;
  questionWait?: HeldSessionQuestion;
  /** The first snapshot's source timestamp of this tool row, retained for a later native correction. */
  toolRowCreatedAtMs?: number;
  event: unknown;
  mcpServerIdentities?: Readonly<Record<string, Readonly<{ usage?: UsageMcpBindingIdentity }>>>;
  /** How often running tools show new output, and the masking of what they show. */
  liveToolOutput?: LiveToolOutputPolicy;
  recordSkillUsage?: (skills: Extract<AgentSessionRuntimeEvent, { kind: 'skill-usage' }>['skills']) => Promise<boolean>;
}>): Promise<RuntimeTranscriptProjectionResult> {
  const bound = bindSessionTranscriptProjection(params);
  const parsed = AgentSessionRuntimeEventSchema.safeParse(params.event);
  if (!parsed.success) {
    return enqueueSessionTranscriptProjection(bound.state, async () => ({ projected: false, reason: 'unsupported_event' }));
  }
  const admitted = { ...bound.params, event: carryHolderReplayRange(params.event as object, parsed.data) };
  const cancellationMarker = parsed.data.sessionId === params.session.sessionId
    && parsed.data.kind === 'turn-cancelled'
    ? commitRuntimeTurnCancellation(bound.params, parsed.data) : undefined;
  void cancellationMarker?.catch(() => undefined);
  return enqueueSessionTranscriptProjection(bound.state,
    () => projectRuntimeTranscriptEventNow(admitted, cancellationMarker));
}

async function projectRuntimeTranscriptEventNow(
  params: AdmittedRuntimeTranscriptProjectionParams,
  cancellationMarker?: Promise<TerminalSourceMessageReceipt>,
  restoredToolResultLocalId?: string,
): Promise<RuntimeTranscriptProjectionResult> {
  const event = params.event;
  if (event.sessionId !== params.session.sessionId) {
    return { projected: false, reason: 'session_mismatch' };
  }
  const replayLocalId = params.sourceReplayLocalId;
  if ((!replayLocalId && !params.historicalSource && !params.replayCloudTranscript)
    || event.kind !== 'tool-call' && event.kind !== 'tool-result') {
    const result = await projectRuntimeTranscriptEventContent(params, cancellationMarker, restoredToolResultLocalId);
    if (result.projected && (event.kind === 'tool-call' || event.kind === 'tool-result')) {
      // The source log will replay this row without its host turn.
      const replayed = createReplayedAcpToolIdentity({ ...event, sidechainId: event.sidechainId ?? null });
      getSessionCommittedTranscriptLocalIds(params.session)
        .add(event.kind === 'tool-call' ? replayed.callLocalId : replayed.resultLocalId);
    }
    return result;
  }
  const committedLocalIds = getSessionCommittedTranscriptLocalIds(params.session);
  assertRequiredTranscriptAdmission(params.admission, event.kind);
  // Text/user facts use their native message ID and the receipt owner below.
  // Tools also accept the native identity retained by historical import.
  const localId = buildRuntimeToolLocalId(event, event.kind, params.session);
  if ((replayLocalId && committedLocalIds.has(replayLocalId)) || committedLocalIds.has(localId)) {
    return { projected: true, kind: event.kind };
  }
  const result = await projectRuntimeTranscriptEventContent(params, cancellationMarker);
  if (result.projected) committedLocalIds.add(replayLocalId ?? localId);
  return result;
}

type SteerReplyBoundaryState = {
  turnId: string;
  replyStreamingSinceUsageReport: boolean;
  /** Reply text has streamed in this turn; before that, the reply in progress has not started yet. */
  replyStarted: boolean;
  cutPending: boolean;
};
const steerReplyBoundaries = new WeakMap<object, SteerReplyBoundaryState>();

/** This Agent's final message closes the row of the reply in progress, so a steer must not cut that row. */
function endsRepliesWithFinalMessage(provider: ACPProvider | undefined): boolean {
  return provider !== undefined
    && getAgentRuntimeInputCapability(provider as AgentId)?.inFlightSteerReplyBoundary === 'final_message';
}

/**
 * An Agent whose steer reply starts after its usage report (`inFlightSteerReplyBoundary: usage_report`)
 * acknowledges the steered prompt at once but keeps streaming the reply in progress: that reply's
 * tail stays in its row, and the steer's reply starts a new row after the reply's usage report.
 */
function readSteerReplyBoundary(provider: ACPProvider | undefined, session: object, turnId: string): SteerReplyBoundaryState | null {
  if (!provider || getAgentRuntimeInputCapability(provider as AgentId)?.inFlightSteerReplyBoundary !== 'usage_report') return null;
  let state = steerReplyBoundaries.get(session);
  if (!state || state.turnId !== turnId) {
    state = { turnId, replyStreamingSinceUsageReport: false, replyStarted: false, cutPending: false };
    steerReplyBoundaries.set(session, state);
  }
  return state;
}

/** The Home reads local ids in the clear, and an accounting observation is named after the Agent's own ids. */
function contextReadingLocalId(observationId: string, context: Readonly<{ usedTokens?: number; windowTokens?: number | null }>): string {
  const digest = createHash('sha256').update(JSON.stringify([observationId, context.usedTokens, context.windowTokens])).digest('hex');
  return `context-usage:${digest}`;
}

async function projectRuntimeTranscriptEventContent(
  params: AdmittedRuntimeTranscriptProjectionParams,
  cancellationMarker?: Promise<TerminalSourceMessageReceipt>,
  restoredToolResultLocalId?: string,
): Promise<RuntimeTranscriptProjectionResult> {
  const event = params.event;
  const holderReplay = getHolderReplayCommit(event);
  const onTurnRowCommitted = params.onTurnRowCommitted;
  const reportCommit = (turnId: string | undefined, receipt: TranscriptMessageCommitResult) => {
    const sequence = readTurnRowSequence(receipt.delivered, receipt.committedSequence);
    if (turnId !== undefined && sequence !== undefined) onTurnRowCommitted?.(turnId, sequence);
  };
  if (event.kind === 'context-compaction') return projectRuntimeCompactionEvent({ ...params, event });
  let closedReply: Readonly<{ finalAssistantMessageSeq?: number }> | undefined;
  if (event.kind === 'usage-observed' && event.source === ACP_USAGE_UPDATE_SOURCE && event.turnId) {
    const boundary = readSteerReplyBoundary(params.provider, params.session, event.turnId);
    if (boundary) {
      const reportEndsReply = boundary.replyStreamingSinceUsageReport;
      boundary.replyStreamingSinceUsageReport = false;
      // A report with no reply text since the last one (turn start, between tool rounds) ends no
      // reply, so a pending steer cut waits for the report that does.
      if (boundary.cutPending && reportEndsReply && params.runtimeMessageDeltaBridge) {
        boundary.cutPending = false;
        closedReply = await closeUnnamedForegroundStreams(params.runtimeMessageDeltaBridge, event.turnId, onTurnRowCommitted);
      }
    }
  }
  if (event.kind === 'usage-observed') {
    // ACP usage_update projects occupancy and capacity independently as they change.
    const context = event.context?.source === 'provider_live'
      || (event.context?.source === 'provider_turn' && event.source !== ACP_USAGE_UPDATE_SOURCE)
      ? event.context : undefined;
    const projection = event.source === ACP_USAGE_UPDATE_SOURCE && !context
      ? getSessionTranscriptProjection(params.session) : undefined;
    const previous = projection?.acpContextUsage;
    const reportedUsed = projection ? event.context?.usedTokens : undefined;
    const reportedWindow = projection ? event.context?.windowTokens ?? event.contextWindowTokens : undefined;
    const changed = (reportedUsed !== undefined && reportedUsed !== previous?.usedTokens)
      || (reportedWindow !== undefined && reportedWindow !== previous?.windowTokens);
    const acpContext = changed ? { usedTokens: reportedUsed, windowTokens: reportedWindow } : undefined;
    const turnId = event.scope === 'turn_delta' && event.turnId && (event.tokens || event.cost)
      && params.session.isWorkflowTurn?.(event.turnId) ? event.turnId : undefined;
    if (context || acpContext || turnId) {
      if (!params.provider || !params.session.enqueueAgentMessageCommitted) {
        return { projected: false, reason: 'unsupported_event' };
      }
      // Paid tokens stay out of the body: it feeds the context gauge, and the usage publisher accounts for them.
      const key = turnId && createHash('sha256').update(JSON.stringify([turnId, event.observationId])).digest('hex');
      const result = await params.session.enqueueAgentMessageCommitted(params.provider, {
        type: 'token_count',
        ...(context ? { contextSnapshot: context } : {}),
        ...(acpContext?.usedTokens !== undefined ? { context_used_tokens: acpContext.usedTokens } : {}),
        ...(acpContext?.windowTokens !== undefined ? { context_window_tokens: acpContext.windowTokens } : {}),
      }, {
        localId: key ? `turn-usage:${key}:${event.sequence}`
          : context && !isNativeContextOnlyUsageObservation(event) ? contextReadingLocalId(event.observationId, context)
          : acpContext ? contextReadingLocalId(event.observationId, acpContext)
          : event.observationId,
        createdAt: context?.observedAtMs ?? event.emittedAtMs,
        provenance: { kind: 'non_dependent', source: 'external' },
        ...(key ? { meta: {
          runtimeTurnId: turnId,
          nativeTurnUsageV1: {
            key, source: event.source,
            tokens: event.tokens && { input: event.tokens.input, output: event.tokens.output },
            cost: event.cost && { reportedUsd: event.cost.reportedUsd, currency: event.cost.currency, costSource: event.cost.costSource },
          },
        } } : {}),
      });
      if (!result.persisted) throw new Error('Usage could not be published');
      reportCommit(turnId, result);
      if (projection && acpContext) {
        projection.acpContextUsage = {
          usedTokens: acpContext.usedTokens ?? previous?.usedTokens,
          windowTokens: acpContext.windowTokens ?? previous?.windowTokens,
        };
      }
      return { projected: true, kind: event.kind, ...closedReply };
    }
    if (closedReply?.finalAssistantMessageSeq !== undefined) return { projected: true, kind: event.kind, ...closedReply };
  }
  if (event.kind === 'skill-usage') {
    if (!await params.recordSkillUsage?.(event.skills)) return { projected: false, reason: 'unsupported_event' };
    return { projected: true, kind: event.kind };
  }
  if (event.kind === 'mcp-tool-usage') {
    if (!params.provider) return { projected: false, reason: 'unsupported_event' };
    const bindings = event.servers.flatMap(server => {
      const identity = params.mcpServerIdentities?.[server.serverName]?.usage;
      return identity ? [{ ...identity, toolCallCount: server.toolCallCount, schemaBytes: server.schemaBytes }] : [];
    });
    if (!bindings.length) return { projected: false, reason: 'unsupported_event' };
    const evidenceId = JSON.stringify([event.sessionId, event.turnId, event.sequence]);
    const usage = UsageMcpBindingUsageSchema.safeParse({ v: 2, evidenceId, sessionId: event.sessionId,
      turnId: event.turnId, observedAtMs: event.window.endMs, window: event.window,
      ...(event.queuedTurnCount === undefined ? {} : { queuedTurnCount: event.queuedTurnCount }),
      coverage: bindings.length === event.servers.length ? event.coverage : 'partial', bindings });
    if (!usage.success) return { projected: false, reason: 'unsupported_event' };
    const receipt = await commitRequiredRuntimeTranscriptMessage({ session: params.session, provider: params.provider,
      body: { type: 'event', id: evidenceId, data: { type: 'mcp-binding-usage', usage: usage.data } }, localId: evidenceId,
      createdAt: event.window.endMs, provenance: { kind: 'non_dependent', source: 'external' },
      eventKind: event.kind, ...(params.admission ? { admission: params.admission } : {}) });
    reportCommit(event.turnId, receipt);
    return { projected: true, kind: event.kind };
  }
  const sessionScopedTranscript = isSessionScopedRuntimeTranscriptEvent(event);
  if (event.kind === 'turn-start') {
    params.normalizedToolTurnChangeTracker?.beginTurn({
      turnId: event.turnId,
      agentTurnId: event.agentTurnId ?? null,
      sequence: event.sequence,
    });
  } else if (!sessionScopedTranscript && 'agentTurnId' in event && event.agentTurnId) {
    params.normalizedToolTurnChangeTracker?.observeAgentTurnId(event.agentTurnId);
  }
  if (event.kind === 'input-accepted' && event.delivery.kind === 'steer' && params.runtimeMessageDeltaBridge) {
    // The reply to a steered input is a new reply, not a continuation of the row streamed before it.
    const boundary = readSteerReplyBoundary(params.provider, params.session, event.delivery.turnId);
    // A reply that has not started yet also comes before the steer's reply.
    if (boundary && (boundary.replyStreamingSinceUsageReport || !boundary.replyStarted)) boundary.cutPending = true;
    else if (!endsRepliesWithFinalMessage(params.provider)) {
      const receipt = await closeUnnamedForegroundStreams(params.runtimeMessageDeltaBridge, event.delivery.turnId, onTurnRowCommitted);
      if (receipt.finalAssistantMessageSeq !== undefined) return { projected: true, kind: event.kind, ...receipt };
    }
    return { projected: false, reason: 'unsupported_event' };
  }
  if (event.kind === 'message-delta') {
    const committed = event.messageId && transcriptProjections.get(params.session)?.commits.get(event.messageId);
    if (committed && committed.sidechainId === (event.sidechainId ?? null)
      && committed.role === (event.channel === 'assistant' ? 'assistant' : 'reasoning')) {
      // File follow can observe the authoritative final before a delayed native
      // delta. Reuse its exact receipt rather than resurrecting a partial writer.
      return { projected: true, kind: event.kind,
        ...projectCommittedAssistantReceipt(event, await committed.result, onTurnRowCommitted, committed.hasText) };
    }
    const deltaText = event.text;
    if (!params.runtimeMessageDeltaBridge) {
      return { projected: false, reason: 'unsupported_event' };
    }
    if (event.channel === 'assistant' && event.phase !== 'commentary' && !event.messageId && !event.sidechainId && event.turnId && deltaText) {
      const boundary = readSteerReplyBoundary(params.provider, params.session, event.turnId);
      if (boundary) {
        boundary.replyStreamingSinceUsageReport = true;
        boundary.replyStarted = true;
      }
    }
    if (event.channel === 'reasoning' && !event.messageId && isForegroundTurnRuntimeTranscriptEvent(event)
      && params.runtimeMessageDeltaBridge.hasStream(buildRuntimeMessageStreamArgs(event, 'assistant').streamKey)) {
      // Reasoning streamed after visible reply text starts a new model step, so it and the reply
      // that follows are new rows rather than continuations of the rows streamed before them.
      closedReply = await closeUnnamedForegroundStreams(params.runtimeMessageDeltaBridge, event.turnId, onTurnRowCommitted);
    }
    const appendDelta = event.channel === 'reasoning'
      ? params.runtimeMessageDeltaBridge.appendThinkingDelta
      : params.runtimeMessageDeltaBridge.appendAssistantDelta;
    let reusedSequence: number | undefined;
    await appendDelta({
      ...buildRuntimeMessageStreamArgs(event, event.channel),
      deltaText,
      ...(event.streamMessageId ? { streamMessageId: event.streamMessageId } : {}),
      ...(holderReplay ? { holderReplay: {
        ...holderReplay,
        onCommitted(sequence) {
          reusedSequence = sequence;
          holderReplay.onCommitted(sequence);
        },
      } } : {}),
    });
    if (reusedSequence !== undefined && isForegroundTurnRuntimeTranscriptEvent(event)) {
      const isAssistantAnswer = event.channel === 'assistant' && event.phase !== 'commentary';
      onTurnRowCommitted?.(event.turnId, reusedSequence, isAssistantAnswer);
      if (isAssistantAnswer) return { projected: true, kind: event.kind, finalAssistantMessageSeq: reusedSequence };
    }
    return { projected: true, kind: event.kind, ...closedReply };
  }
  if (event.kind === 'tool-progress') {
    const { provider } = params;
    const sendEphemeral = params.session.sendAgentMessageEphemeral?.bind(params.session);
    if (!provider || !sendEphemeral) {
      return { projected: false, reason: 'unsupported_event' };
    }
    const policy = params.liveToolOutput ?? DEFAULT_LIVE_TOOL_OUTPUT_POLICY;
    const localId = buildRuntimeToolLocalId(event, 'tool-call', params.session);
    const send = async (): Promise<RuntimeTranscriptProjectionResult> => {
      const snapshot = projectLiveToolSnapshot(event.progress, event.turnId, policy.redact);
      if (!snapshot) return { projected: false, reason: 'unsupported_event' };
      const rawOutcome = await sendEphemeral(
        provider,
        {
          type: 'tool-call',
          callId: event.toolCallId,
          name: snapshot.toolName,
          input: snapshot.input,
          id: localId,
          ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
        },
        {
          localId,
          createdAt: event.emittedAtMs,
          updatedAt: event.emittedAtMs,
          meta: snapshot.meta,
          ...(params.toolNormalizationSource ? { toolNormalizationSource: params.toolNormalizationSource } : {}),
        },
      );
      return hasAcceptedEphemeralSendOutcome(rawOutcome)
        ? { projected: true, kind: event.kind }
        : { projected: false, reason: 'ephemeral_not_accepted' };
    };
    if (!carriesLiveToolOutput(event.progress)) return await send();
    const state = getSessionTranscriptProjection(params.session);
    const { liveToolOutput } = state;
    const sendsNow = liveToolOutput.offer(localId, policy.intervalMs, () => {
      // Best effort: the next update or the result replaces a lost one.
      void enqueueSessionTranscriptProjection(state, async () => liveToolOutput.isRunning(localId)
        ? await send() : { projected: true, kind: event.kind }).catch(() => undefined);
    });
    return sendsNow ? await send() : { projected: true, kind: event.kind };
  }
  if (event.kind === 'tool-call') {
    let assistantReceipt: Readonly<{ finalAssistantMessageSeq?: number }> = {};
    // A session-scoped container can report back after the turn. Its card
    // still follows the foreground text already received by the writer.
    const isSessionContainer = event.turnId === undefined && event.sidechainId === undefined
      && resolveToolMutationClassification(event.toolName, event.input) === 'container';
    if (!params.historicalSource && params.runtimeMessageDeltaBridge
      && (isForegroundTurnRuntimeTranscriptEvent(event) || (!params.replayCloudTranscript && isSessionContainer))) {
      assistantReceipt = await flushRequiredRuntimeTranscriptSegments({
        bridge: params.runtimeMessageDeltaBridge,
        reason: 'tool-call-boundary',
        event,
        onTurnRowCommitted,
      });
    }
    if (!params.provider) {
      return { projected: false, reason: 'unsupported_event' };
    }
    const localId = buildRuntimeToolLocalId(event, 'tool-call', params.session);
    const createdAt = params.toolRowCreatedAtMs ?? event.emittedAtMs;
    const receipt = await commitRequiredRuntimeTranscriptMessage({
      session: params.session,
      provider: params.provider,
      localId,
      body: {
        type: 'tool-call',
        callId: event.toolCallId,
        name: event.toolName,
        input: event.input,
        id: localId,
        ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
      },
      meta: buildRuntimeToolMeta(event, 'tool-call'),
      ...(params.toolNormalizationSource ? { toolNormalizationSource: params.toolNormalizationSource } : {}),
      ...(params.historicalSource
        ? resolveCommittedTranscriptObservation(event, params.historicalSource)
        : {
          createdAt,
          updatedAt: Math.max(createdAt, event.emittedAtMs),
          provenance: { kind: 'non_dependent', source: event.sidechainId ? 'sidechain' : 'external' },
        }),
      eventKind: event.kind,
      ...(holderReplay ? { holderReplay } : {}),
      ...(params.admission === undefined ? {} : { admission: params.admission }),
    });
    if (isForegroundTurnRuntimeTranscriptEvent(event)) reportCommit(event.turnId, receipt);
    if (receipt.delivered && transcriptProjections.get(params.session)?.sessionScopedToolIds) {
      getSessionCommittedTranscriptLocalIds(params.session).add(localId);
    }
    if (!params.historicalSource && !sessionScopedTranscript && isRecord(event.input)) {
      params.normalizedToolTurnChangeTracker?.observeToolCall({
        callId: event.toolCallId,
        toolName: event.toolName,
        args: event.input,
        parentToolUseId: event.sidechainId ?? null,
      });
    }
    return { projected: true, kind: event.kind, ...assistantReceipt };
  }
  if (event.kind === 'tool-result') {
    getSessionTranscriptProjection(params.session).liveToolOutput.settle(buildRuntimeToolLocalId(event, 'tool-call', params.session));
    if (!params.provider) {
      return { projected: false, reason: 'unsupported_event' };
    }
    const launchSidechainId = !event.sidechainId && isRecord(event.output)
      ? event.output.sidechainId
      : undefined;
    if (!params.historicalSource && typeof launchSidechainId === 'string' && params.runtimeMessageDeltaBridge) {
      const summaries = await params.runtimeMessageDeltaBridge.flushAll({
        reason: 'turn-end',
        selectStream: stream => stream.sidechainId === launchSidechainId && stream.messageId === undefined,
      });
      assertStreamedTranscriptFlushDurability(summaries, event.kind);
    }
    const localId = restoredToolResultLocalId ?? buildRuntimeToolLocalId(event, 'tool-result', params.session);
    const createdAt = params.toolRowCreatedAtMs ?? event.emittedAtMs;
    const receipt = await commitRequiredRuntimeTranscriptMessage({
      session: params.session,
      provider: params.provider,
      localId,
      body: {
        type: 'tool-result',
        callId: event.toolCallId,
        output: event.output,
        id: localId,
        ...(event.isError === undefined ? {} : { isError: event.isError }),
        ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
      },
      meta: buildRuntimeToolMeta(event, 'tool-result'),
      ...(params.toolNormalizationSource ? { toolNormalizationSource: params.toolNormalizationSource } : {}),
      createdAt,
      updatedAt: Math.max(createdAt, event.emittedAtMs),
      provenance: { kind: 'non_dependent', source: params.historicalSource ? 'history' : event.sidechainId ? 'sidechain' : 'external' },
      eventKind: event.kind,
      ...(holderReplay ? { holderReplay } : {}),
      ...(params.admission === undefined ? {} : { admission: params.admission }),
    });
    if (isForegroundTurnRuntimeTranscriptEvent(event)) reportCommit(event.turnId, receipt);
    if (receipt.delivered && transcriptProjections.get(params.session)?.sessionScopedToolIds) {
      getSessionCommittedTranscriptLocalIds(params.session).add(localId);
    }
    if (!params.historicalSource && !sessionScopedTranscript) params.normalizedToolTurnChangeTracker?.observeToolResult({
      callId: event.toolCallId,
      isError: event.isError === true,
      result: readNormalizedToolChangeResult(event.output),
    });
    return { projected: true, kind: event.kind };
  }
  if (event.kind === 'file-edit') {
    if (!params.provider) {
      return { projected: false, reason: 'unsupported_event' };
    }
    const localId = buildRuntimeFileEditLocalId(event);
    const receipt = await commitRequiredRuntimeTranscriptMessage({
      session: params.session,
      provider: params.provider,
      localId,
      body: {
        type: 'file-edit',
        description: event.description ?? '',
        filePath: event.path,
        ...(event.diff === undefined ? {} : { diff: event.diff }),
        ...(event.oldContent === undefined ? {} : { oldContent: event.oldContent }),
        ...(event.newContent === undefined ? {} : { newContent: event.newContent }),
        id: localId,
        ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
      },
      meta: {
        source: 'runtime',
        runtimeEventKind: event.kind,
        ...(event.turnId ? { runtimeTurnId: event.turnId } : {}),
      },
      ...(params.toolNormalizationSource ? { toolNormalizationSource: params.toolNormalizationSource } : {}),
      provenance: { kind: 'non_dependent', source: event.sidechainId ? 'sidechain' : 'external' },
      eventKind: event.kind,
      ...(holderReplay ? { holderReplay } : {}),
      ...(params.admission === undefined ? {} : { admission: params.admission }),
    });
    if (isForegroundTurnRuntimeTranscriptEvent(event)) reportCommit(event.turnId, receipt);
    if (!sessionScopedTranscript) params.normalizedToolTurnChangeTracker?.observeFileEdit({
      editId: event.editId,
      filePath: event.path,
      ...(event.diff === undefined ? {} : { diff: event.diff }),
      ...(event.oldContent === undefined ? {} : { oldContent: event.oldContent }),
      ...(event.newContent === undefined ? {} : { newContent: event.newContent }),
      ...(event.description === undefined ? {} : { description: event.description }),
      parentToolUseId: event.sidechainId ?? null,
    });
    return { projected: true, kind: event.kind };
  }
  if (event.kind === 'turn-complete') {
    if (!params.runtimeMessageDeltaBridge) {
      return { projected: false, reason: 'unsupported_event' };
    }
    const assistantReceipt = await flushRequiredRuntimeTranscriptSegments({
      bridge: params.runtimeMessageDeltaBridge,
      reason: 'turn-end',
      event,
      onTurnRowCommitted,
    });
    let fileEdits: readonly OrderedFileEdit[] | undefined;
    const normalizedTurnChangeSet = params.normalizedToolTurnChangeTracker?.completeTurn({
      onFileEdits: edits => { fileEdits = edits; },
      sessionId: params.session.sessionId,
      turnId: event.turnId,
      agentTurnId: event.agentTurnId ?? null,
      sequence: event.sequence,
      status: 'completed',
    });
    if (normalizedTurnChangeSet && params.provider && params.toolNormalizationSource) {
      await publishRuntimeTurnChangeSet({
        publishTurnChangeSet: params.publishTurnChangeSet,
        readTurnDiffBudget: params.readTurnDiffBudget,
        onTurnChangeFacts: params.onTurnChangeFacts,
        onTurnRowCommitted: params.onTurnRowCommitted,
        session: params.session,
        provider: params.provider,
        source: params.toolNormalizationSource,
        turnChangeSet: normalizedTurnChangeSet,
        fileEdits,
        hasToolActivity: params.normalizedToolTurnChangeTracker!.hasToolActivity,
        eventKind: event.kind,
        ...(params.admission === undefined ? {} : { admission: params.admission }),
      });
    }
    // A turn with no streamed text still needs one durable typed terminal
    // observation. Session-owned Runs pass through the existing run-scoped
    // transcript target, which adds their exact sidechain and rechecks current
    // controller custody before this write can reach the parent Session.
    if (params.provider && params.session.requiresDurableTurnCompletionMarker === true
      && params.questionWaitTurnId !== event.turnId) {
      const hostPublication = params.session.readHostTurnCompletionPublication?.(event.turnId);
      if (hostPublication) {
        await hostPublication;
        return { projected: true, kind: event.kind, ...assistantReceipt };
      }
      const completion = await commitRequiredRuntimeTranscriptMessage({
        session: params.session,
        provider: params.provider,
        body: { type: 'task_complete', id: event.turnId },
        localId: `${event.turnId}:task_complete`,
        meta: {
          source: 'runtime',
          runtimeEventKind: event.kind,
          runtimeTurnId: event.turnId,
        },
        createdAt: event.emittedAtMs,
        updatedAt: event.emittedAtMs,
        provenance: { kind: 'non_dependent', source: 'external' },
        eventKind: event.kind,
        ...(params.admission === undefined ? {} : { admission: params.admission }),
      });
      return { projected: true, kind: event.kind, ...assistantReceipt, terminalSourceMessage: {
        localId: `${event.turnId}:task_complete`,
        ...(completion.committedSequence === undefined ? {} : { committedSequence: completion.committedSequence }),
        ...(completion.personalFollow ? { personalFollow: completion.personalFollow } : {}),
        ...(completion.whenCommitted ? { whenCommitted: completion.whenCommitted } : {}),
      } };
    }
    return { projected: true, kind: event.kind, ...assistantReceipt };
  }
  if (event.kind === 'turn-failed') {
    if (!params.runtimeMessageDeltaBridge) {
      return { projected: false, reason: 'unsupported_event' };
    }
    await flushRequiredRuntimeTranscriptSegments({
      bridge: params.runtimeMessageDeltaBridge,
      reason: 'abort',
      event,
      interruptedReason: 'turn-failed',
    });
    let fileEdits: readonly OrderedFileEdit[] | undefined;
    const normalizedTurnChangeSet = params.normalizedToolTurnChangeTracker?.completeTurn({
      onFileEdits: edits => { fileEdits = edits; },
      sessionId: params.session.sessionId,
      turnId: event.turnId,
      agentTurnId: event.agentTurnId ?? null,
      sequence: event.sequence,
      status: 'interrupted',
    });
    if (normalizedTurnChangeSet && params.provider && params.toolNormalizationSource) {
      await publishRuntimeTurnChangeSet({
        publishTurnChangeSet: params.publishTurnChangeSet,
        readTurnDiffBudget: params.readTurnDiffBudget,
        onTurnChangeFacts: params.onTurnChangeFacts,
        onTurnRowCommitted: params.onTurnRowCommitted,
        session: params.session,
        provider: params.provider,
        source: params.toolNormalizationSource,
        turnChangeSet: normalizedTurnChangeSet,
        fileEdits,
        hasToolActivity: params.normalizedToolTurnChangeTracker!.hasToolActivity,
        eventKind: event.kind,
        ...(params.admission === undefined ? {} : { admission: params.admission }),
      });
    }
    if (params.provider && params.session.requiresDurableTurnCompletionMarker === true) {
      const marker = await commitRuntimeTurnFailureMarker({
        session: params.session, provider: params.provider, event,
        ...(params.actionRequestAttributionV1 ? { actionRequestAttributionV1: params.actionRequestAttributionV1 } : {}),
        ...(params.admission === undefined ? {} : { admission: params.admission }),
      });
      return { projected: true, kind: event.kind, terminalSourceMessage: marker };
    }
    return { projected: true, kind: event.kind };
  }
  if (event.kind === 'turn-cancelled') {
    if (!params.provider || params.replayCloudTranscript) return { projected: false, reason: 'unsupported_event' };
    const marker = cancellationMarker ?? commitRuntimeTurnCancellation(params, event);
    void marker?.catch(() => undefined);
    const assistantReceipt = params.runtimeMessageDeltaBridge ? await flushRequiredRuntimeTranscriptSegments({
      bridge: params.runtimeMessageDeltaBridge,
      reason: params.questionWaitTurnId === event.turnId ? 'turn-end' : 'abort',
      event,
      ...(params.questionWaitTurnId === event.turnId ? {} : { interruptedReason: 'turn-cancelled' }),
      stoppedSession: params.session,
      onTurnRowCommitted,
    }) : {};
    let fileEdits: readonly OrderedFileEdit[] | undefined;
    const normalizedTurnChangeSet = params.normalizedToolTurnChangeTracker?.completeTurn({
      onFileEdits: edits => { fileEdits = edits; },
      sessionId: params.session.sessionId,
      turnId: event.turnId,
      agentTurnId: event.agentTurnId ?? null,
      sequence: event.sequence,
      status: 'aborted',
    });
    if (normalizedTurnChangeSet && params.provider && params.toolNormalizationSource) {
      await publishRuntimeTurnChangeSet({
        publishTurnChangeSet: params.publishTurnChangeSet,
        readTurnDiffBudget: params.readTurnDiffBudget,
        onTurnChangeFacts: params.onTurnChangeFacts,
        onTurnRowCommitted: params.onTurnRowCommitted,
        session: params.session,
        provider: params.provider,
        source: params.toolNormalizationSource,
        turnChangeSet: normalizedTurnChangeSet,
        fileEdits,
        hasToolActivity: params.normalizedToolTurnChangeTracker!.hasToolActivity,
        eventKind: event.kind,
        ...(params.admission === undefined ? {} : { admission: params.admission }),
      });
    }
    if (params.questionWaitTurnId === event.turnId) {
      return { projected: true, kind: event.kind, ...assistantReceipt };
    }
    const terminalSourceMessage = await marker;
    return { projected: true, kind: event.kind, ...assistantReceipt,
      ...(terminalSourceMessage ? { terminalSourceMessage } : {}) };
  }
  if (event.kind === 'transcript-message-retracted') {
    const { commits } = getSessionTranscriptProjection(params.session);
    const withdrawnAssistantMessageSeqs = new Set<number>();
    for (const messageId of event.messageIds) {
      const incumbent = commits.get(messageId);
      if (incumbent && (incumbent.role !== 'assistant' || incumbent.sidechainId !== null || !incumbent.hasText)) continue;
      assertRequiredTranscriptAdmission(params.admission, event.kind);
      const summary = await params.runtimeMessageDeltaBridge?.finalizeSegment({
        ...buildRuntimeMessageStreamArgs(event, 'assistant', messageId),
        channel: 'assistant',
        text: '',
        sourceMessageId: messageId,
        withdrawn: true,
        ...(params.admission ? { admission: params.admission } : {}),
      });
      const previous = await incumbent?.result;
      const directObservation = previous?.directObservation;
      let result: NativeTranscriptCommitReceipt;
      if (summary) {
        result = readFinishedMessageReceipt(summary, event.kind, null);
        for (const sequence of summary.withdrawnMessageSeqs ?? []) withdrawnAssistantMessageSeqs.add(sequence);
        for (const segment of summary.segments) {
          if (segment.committedSequence !== undefined) withdrawnAssistantMessageSeqs.add(segment.committedSequence);
        }
      } else if (directObservation && params.provider) {
        // Reconcile the original observation under its existing durable row key.
        result = await commitRequiredRuntimeTranscriptMessage({
          ...directObservation,
          session: params.session,
          provider: params.provider,
          body: { type: 'message', message: '' },
          localId: messageId,
          meta: { source: 'runtime', runtimeEventKind: event.kind,
            ...(event.turnId ? { runtimeTurnId: event.turnId } : {}) },
          updatedAt: Math.max(directObservation.updatedAt, event.emittedAtMs),
          eventKind: event.kind,
          ...(params.admission ? { admission: params.admission } : {}),
        });
      } else {
        continue;
      }
      getSessionCommittedTranscriptLocalIds(params.session).add(messageId);
      if (previous?.committedSequence !== undefined) withdrawnAssistantMessageSeqs.add(previous.committedSequence);
      if (result.committedSequence !== undefined) withdrawnAssistantMessageSeqs.add(result.committedSequence);
      commits.set(messageId, { role: 'assistant', sidechainId: null, hasText: false, result: Promise.resolve(result) });
    }
    return { projected: true, kind: event.kind, withdrawnAssistantMessageSeqs: [...withdrawnAssistantMessageSeqs] };
  }
  if (event.kind !== 'transcript-message-committed' || event.role !== 'user' && !params.provider) {
    return { projected: false, reason: 'unsupported_event' };
  }

  const observation = resolveCommittedTranscriptObservation(event, params.historicalSource);
  assertRequiredTranscriptAdmission(params.admission, event.kind);
  const committedLocalIds = getSessionCommittedTranscriptLocalIds(params.session);
  const projection = getSessionTranscriptProjection(params.session);
  // The Run writer may still be attaching the native ID to its existing row.
  if (event.role === 'assistant' && projection.streamedSoFar) await projection.streamedSoFar().catch(() => undefined);
  const pending = projection.commits;
  const incumbent = pending?.get(event.messageId);
  if (incumbent) {
    // A native ID collision is not delivery evidence for another channel or
    // sidechain. Preserve the exact receipt rather than acknowledging that write.
    if (incumbent.role !== event.role || incumbent.sidechainId !== (event.sidechainId ?? null)) {
      throw new RuntimeTranscriptRequiredAdmissionError('durable_custody_rejected', event.kind);
    }
    const result = await incumbent.result;
    assertRequiredTranscriptAdmission(params.admission, event.kind);
    if (params.admission?.requireDelivery && !result.delivered) {
      throw new RuntimeTranscriptRequiredAdmissionError('delivery_not_confirmed', event.kind);
    }
    holderReplay?.onCommitted(result.committedSequence);
    return { projected: true, kind: event.kind, ...projectCommittedAssistantReceipt(event, result, onTurnRowCommitted, incumbent.hasText) };
  }
  if (committedLocalIds.has(event.messageId) && !holderReplay?.finishFromStream) {
    if (params.replayCloudTranscript && params.session.readCommittedCloudReplySequence
      && event.role === 'assistant' && event.phase !== 'commentary' && !event.peer
      && isForegroundTurnRuntimeTranscriptEvent(event) && event.text.trim()) {
      const committedSequence = await params.session.readCommittedCloudReplySequence(event.messageId, params.admission?.signal);
      assertRequiredTranscriptAdmission(params.admission, event.kind);
      return { projected: true, kind: event.kind, ...projectCommittedAssistantReceipt(
        event, { persisted: true, delivered: true, committedSequence }, onTurnRowCommitted,
      ) };
    }
    return { projected: true, kind: event.kind };
  }
  if (projection.hostWritesAnswer && event.role === 'assistant' && event.phase !== 'commentary' && !event.sidechainId && !event.peer) {
    return { projected: true, kind: event.kind };
  }
  const stopped = projection.stoppedAnswer;
  // Older providers can publish a turnless final row after Stop with no identity on the stream.
  if (!holderReplay?.finishFromStream && event.role === 'assistant' && event.phase !== 'commentary' && !event.peer
    && stopped && stopped.sidechainId === (event.sidechainId ?? null)
    && (stopped.sourceMessageId === event.messageId
      || (event.streamMessageId !== undefined && stopped.streamMessageId === event.streamMessageId)
      || (!event.turnId && !event.sidechainId && stopped.sourceMessageId === undefined
        && stopped.streamMessageId === undefined && event.streamMessageId === undefined
        && stopped.text.trim() !== '' && event.text.trim() === stopped.text.trim()))) {
    // Keep what was visible at Stop. Saving the native source ID also joins its later history replay to this row.
    assertStreamedTranscriptFlushDurability([await stopped.nameSource(event.messageId, params.admission)], event.kind);
    projection.stoppedAnswer = undefined;
    committedLocalIds.add(event.messageId);
    return { projected: true, kind: event.kind };
  }
  const provider = params.provider;
  const channel = event.role;
  const hasText = hasVisibleTranscriptText(event.text);
  const omitBlankAssistant = channel === 'assistant' && !hasText && !event.sidechainAssistantModelId;
  const commit = async (): Promise<NativeTranscriptCommitReceipt> => {
    if (event.role === 'user') {
      const result = await commitRequiredRuntimeTranscriptUserText({
        session: params.session,
        text: event.text,
        localId: event.messageId,
        meta: { happierProvenanceV1: buildSessionTranscriptMessageProvenanceV1('runtimeTranscript'),
          ...(event.nativeContent ? { nativeContent: event.nativeContent } : {}) },
        ...observation,
        eventKind: event.kind,
        ...(params.admission === undefined ? {} : { admission: params.admission }),
      });
      committedLocalIds.add(event.messageId);
      return result;
    }
    if (!provider) throw new RuntimeTranscriptRequiredAdmissionError('durable_enqueue_unavailable', event.kind);
    if (event.role === 'assistant' && !params.historicalSource && !event.peer && params.runtimeMessageDeltaBridge
      && isForegroundTurnRuntimeTranscriptEvent(event)) {
      // Unnamed reasoning streamed before this reply may not be stored yet. Close its row first, as a
      // tool call does, so the transcript keeps the order in which the Agent produced them.
      const reasoningStreamKey = buildRuntimeMessageStreamArgs(event, 'reasoning', null).streamKey;
      if (params.runtimeMessageDeltaBridge.hasStream(reasoningStreamKey)) {
        const summaries = await params.runtimeMessageDeltaBridge.flushAll({
          reason: 'tool-call-boundary',
          selectStream: (stream) => stream.streamKey === reasoningStreamKey,
        });
        readFlushedAssistantReceipt(summaries, event.turnId, onTurnRowCommitted);
      }
    }
    // Peer-delivered text is a whole message from another agent, never a stream segment of this Agent's reply.
    if (!params.historicalSource && params.runtimeMessageDeltaBridge && !event.peer
      && !event.sidechainAssistantModelId) {
      assertRequiredTranscriptAdmission(params.admission, event.kind);
      const summary = await params.runtimeMessageDeltaBridge.finalizeSegment({
        ...buildRuntimeMessageStreamArgs(event, event.role),
        channel: event.role,
        text: holderReplay?.finishFromStream ? undefined : event.text,
        sourceMessageId: event.messageId,
        ...(holderReplay ? { holderReplay } : {}),
        ...(isForegroundTurnRuntimeTranscriptEvent(event)
          ? { unnamedStreamKey: buildRuntimeMessageStreamArgs(event, event.role, null).streamKey }
          : {}),
        ...(params.admission ? { admission: params.admission } : {}),
      }).catch((error: unknown) => {
        if (isForegroundAssistantAnswer(event)) throw streamedTranscriptFinalizationFailure(error, event.kind, true);
        throw error;
      });
      assertRequiredTranscriptAdmission(params.admission, event.kind);
      if (summary) {
        if (summary.segments.length === 0) return { persisted: false, delivered: true };
        const receipt = readFinishedMessageReceipt(summary, event.kind, null);
        committedLocalIds.add(event.messageId);
        return receipt;
      }
    }
    // Let the stream writer replace an existing draft before omitting a standalone blank reply.
    if (omitBlankAssistant || (holderReplay?.finishFromStream && (committedLocalIds.has(event.messageId) || !event.text))) {
      holderReplay?.onCommitted();
      return { persisted: false, delivered: omitBlankAssistant };
    }
    // Cloud can announce the same link on a later Turn. After a reopen,
    // its exact stored identity may be absent from the live baseline.
    if (projection.sessionScopedToolIds && !params.replayCloudTranscript && !params.historicalSource && !holderReplay
      && event.role === 'assistant' && event.sidechainId === undefined
      && event.streamMessageId === undefined && event.phase !== 'commentary' && !event.peer) {
      const committedSequence = await params.session.readCommittedCloudReplySequence?.(event.messageId, params.admission?.signal);
      assertRequiredTranscriptAdmission(params.admission, event.kind);
      if (committedSequence !== undefined) {
        committedLocalIds.add(event.messageId);
        return { persisted: true, delivered: true, committedSequence };
      }
    }
    const runtimeTurnId = event.turnId
      ?? (typeof params.replayCloudTranscript === 'object' ? params.replayCloudTranscript.recoveredTurnId : undefined);
    const result = await commitRequiredRuntimeTranscriptMessage({
      session: params.session,
      provider,
      body: event.role === 'reasoning'
        ? { type: 'thinking', text: event.text, ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}) }
        : { type: 'message', message: event.text, ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
          ...(event.peer ? { peer: event.peer } : {}) },
      localId: event.messageId,
      meta: {
        source: 'runtime',
        runtimeEventKind: event.kind,
        ...(runtimeTurnId ? { runtimeTurnId } : {}),
        ...(event.phase === 'commentary' ? { phase: event.phase } : {}),
        ...(event.sidechainAssistantModelId ? { sidechainAssistantModelId: event.sidechainAssistantModelId } : {}),
      },
      ...observation,
      eventKind: event.kind,
      ...(params.admission === undefined ? {} : { admission: params.admission }),
      ...(holderReplay ? { holderReplay } : {}),
    }).catch((error: unknown) => {
      if (error instanceof RuntimeTranscriptRequiredAdmissionError && error.reason === 'durable_enqueue_failed'
        && isForegroundAssistantAnswer(event)) {
        throw new RuntimeTranscriptForegroundAnswerSaveError(error.reason, error.eventKind, { cause: error.cause });
      }
      throw error;
    });
    committedLocalIds.add(event.messageId);
    return { ...result, directObservation: observation };
  };
  const publication = commit();
  pending.set(event.messageId, { role: channel, sidechainId: event.sidechainId ?? null,
    hasText, result: publication });
  try {
    const result = await publication;
    if (holderReplay?.finishFromStream && !result.persisted && !result.delivered) pending.delete(event.messageId);
    return { projected: true, kind: event.kind, ...projectCommittedAssistantReceipt(event, result, onTurnRowCommitted) };
  } catch (error) {
    pending.delete(event.messageId);
    throw error;
  }
}
