import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { createTtsPlaybackController, type TtsSpeakHandle } from '@/voice/output/TtsController';
import { prepareAssistantSpeech, speakAssistantText } from '@/voice/output/speakAssistantText';
import { resolveVoiceNetworkTimeoutMs } from '@/voice/runtime/fetchWithTimeout';
import { captureAssistantTextMessageBaseline, waitForNextAssistantTextMessageEntry } from '@/voice/runtime/waitForNextAssistantTextMessage';
import {
  persistVoiceConversationSpokenAssistantText,
  appendVoiceConversationNoteText,
  appendVoiceConversationUserText,
} from '@/voice/transcript/voiceConversationTranscript';
import { voiceConversationRuntimeMachine } from '@/voice/runtime/machine/VoiceConversationRuntimeMachine';
import { transitionVoiceRuntimeToIdle } from '@/voice/runtime/machine/voiceConversationRuntimeHelpers';
import { classifyVoiceMachineError } from '@/voice/runtime/machine/voiceMachineError';
import { VoiceMachineFailure } from '@/voice/runtime/machine/VoiceMachineFailure';
import { voiceOutputStatusStore } from '@/voice/runtime/outputStatus/voiceOutputStatusStore';
import type { VoicePlaybackStopperRegistrar } from '@/voice/runtime/playback/VoicePlaybackController';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { resolveVoiceBindingBySessionId } from '@/voice/binding/resolveVoiceBindingBySessionId';
import { readLocalVoiceSpokenDecisionLedger, type VoiceReadoutSnapshot } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';
import {
  createDurableVoiceTextTurnError,
  submitDurableVoiceTextTurn,
  type VoiceTextTurnPendingPort,
} from '@/voice/binding/sendVoiceSessionComposerText';
import { parseLocalVoiceTtsSettings, resolveLocalVoiceAdapterSettings } from './localVoiceSettings';
import { runVoiceAgentTurnWithTools, type LocalVoiceAgentToolResultEntry } from './runVoiceAgentTurnWithTools';
import type {
  VoiceAgentAcceptedOutputV1,
  VoiceAgentSendTurnOptions,
} from '@/voice/agent/types';
import type { VoiceCurrentUiToolPort } from '@/voice/tools/currentUiContextToolPort';
import { resolveSessionAddressFromLocalState } from '@/sync/domains/session/resolveSessionAddressFromLocalState';
import { readSafeVoiceRuntimeFailureCode } from '@/voice/runtime/voiceRuntimeFailureCode';
import { MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { registerSessionRealtimeTranscriptConsumer } from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import { publishVoiceConversationFirstHumanTitle } from '@/voice/persistence/voiceConversationTitle';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { prepareLocalVoiceSessionPicture } from './localVoiceSessionPicture';
import { getLocalVoiceVisualSessionAddress } from '@/voice/session/voiceSessionStore';
import type { SubmitSessionUserMessageResult } from '@/sync/domains/session/input/types';
import { projectHomeSessionInputReceipt } from '@/sync/domains/session/input/submitSessionUserMessage';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { observeSentMessageAtHome, selectCanonicalOutboundHandoffForLocalId } from '@/components/sessions/composer/sentMessageCustody';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

type VoicePlaybackControllerLike = Readonly<{
  registerStopper: VoicePlaybackStopperRegistrar;
  interrupt: () => void;
  captureEpoch: () => number;
  isEpochCurrent: (epoch: number) => boolean;
}>;

type VoiceAgentSessionsLike = Readonly<{
  appendAttemptContextUpdate?: (sessionId: string, update: string) => void;
  readVoiceAgentHandle?: (sessionId: string) => import('@/voice/agent/types').VoiceAgentHandle | undefined;
  commitUserTranscript?: (sessionId: string, userText: string, localId: string) => Promise<void>;
  stop?: (sessionId: string) => Promise<void>;
  sendTurn: (
    sessionId: string,
    userText: string,
    opts?: VoiceAgentSendTurnOptions,
  ) => Promise<{ assistantText: string; actions?: ReadonlyArray<unknown> }>;
}>;

export { VoiceMachineFailure as VoiceTextTurnError } from '@/voice/runtime/machine/VoiceMachineFailure';

export async function sendVoiceTextTurn(params: {
  sessionId: string;
  settings: any;
  userText: string;
  context?: string;
  turnOrigin?: import('@/voice/tools/executeSpokenAction').SpokenActionTurnOrigin;
  /** The host's words go on with what the person last asked for and may look at what they shared then. */
  continuesPersonTurn?: boolean;
  speechTurnSeq?: number;
  playbackController: VoicePlaybackControllerLike;
  voiceAgentSessions: VoiceAgentSessionsLike;
  signal?: AbortSignal;
  /**
   * Seed the barge-in echo guard + protected-head window with the assistant
   * reply text when the reply starts speaking. Mirrors the prewarm/welcome
   * seam (`noteTtsStarted` in `localVoiceEngine`) so the textual echo guard and
   * the 800 ms protected head are live for the PRIMARY reply, not only the
   * welcome speak. Without it both gates are inert for replies — harmless while
   * the loop is half-duplex (mic torn down during a reply), but a
   * self-interruption risk the moment full-duplex keeps the mic open over reply
   * TTS. A reply spoken in pieces reports all its words so far with each piece;
   * `startsReply` is true for the first one only.
   */
  onTtsStarted?: (replyText: string, assistantEntryId: string | null, startsReply: boolean) => void;
  /**
   * Update the exact persisted assistant final bound to the active playback.
   * Streaming speech may begin before this identity exists.
   */
  onAssistantFinalAvailable?: (assistantEntryId: string | null) => void;
  /** Clear the echo guard + protected-head window when the reply stops/aborts. */
  onTtsStopped?: () => void;
  /** A pending native request owns speech until its readout and listening rearm finish. */
  waitForPendingReadout?: () => Promise<boolean>;
  pendingPort?: VoiceTextTurnPendingPort;
  durableDispatch?: Readonly<{
    localId: string;
    deliveryCommand: 'interrupt_and_send';
  }>;
  onUserTranscriptAccepted?: () => Promise<void>;
  directInput?: VoiceDirectInput;
  onDirectSubmitted?: (result: VoiceDirectSubmission) => void;
  /** Provider-owned current UI port carried by this exact local voice attempt. */
  currentUiContext?: VoiceCurrentUiToolPort;
}): Promise<void> {
  const { sessionId, playbackController, voiceAgentSessions, ...input } = params;
  return prepareVoiceTextTurn({ sessionId, playbackController, voiceAgentSessions })(input);
}

type VoiceTextTurnContext = Pick<Parameters<typeof sendVoiceTextTurn>[0], 'sessionId' | 'playbackController' | 'voiceAgentSessions'>;

/** What typing to Voice reads from a message its Session took or refused. A message with a picture has a receipt without `persistence`. */
export type VoiceDirectSubmission = Partial<Pick<SubmitSessionUserMessageResult,
  'persistence' | 'localId' | 'errorCode' | 'wakeFailureReceipt'>>;

export type VoiceDirectInput = Readonly<{
  localId: string;
  lifetime: ServerAccountScopeLifetime;
  retry: boolean;
}>;

async function observeUnconfirmedDirectInput(
  input: VoiceDirectInput,
  sessionId: string,
  report: (submission: VoiceDirectSubmission) => void,
  errorCode: string | undefined,
  signal: AbortSignal,
): Promise<VoiceDirectSubmission | null> {
  if (signal.aborted || !input.lifetime.isCurrent()) return null;
  let stopObserving = () => {};
  let abort = () => {};
  try {
    return await new Promise(resolve => {
      let confirmed = false;
      stopObserving = observeSentMessageAtHome({ ...input, sessionId }, custody => {
        confirmed = true;
        const submission = {
          localId: input.localId,
          persistence: custody === 'queued' ? 'pending' : 'transcript_committed',
        } as const;
        report(submission);
        resolve(submission);
      });
      if (!confirmed) report({ localId: input.localId, persistence: 'none', errorCode });
      abort = () => resolve(null);
      signal.addEventListener('abort', abort, { once: true });
    });
  } finally {
    stopObserving();
    signal.removeEventListener('abort', abort);
  }
}

/** Capture existing output and attempt ownership before recognition or durable admission. */
export function prepareVoiceTextTurn(
  context: VoiceTextTurnContext,
): (input: Omit<Parameters<typeof sendVoiceTextTurn>[0], keyof VoiceTextTurnContext>) => Promise<void> {
  const playbackEpoch = context.playbackController.captureEpoch();
  const registerPlaybackStopper =
    context.playbackController.registerStopper.captureAttempt?.() ?? context.playbackController.registerStopper;
  return input => dispatchVoiceTextTurn({ ...context, ...input }, playbackEpoch, registerPlaybackStopper);
}

function resolveDirectSubmissionFailure(error: unknown): unknown {
  const details = error && typeof error === 'object' && 'details' in error ? error.details : undefined;
  return MachineAvailabilityDiagnosticV1Schema.safeParse(details).data?.reason === 'machine_offline'
    ? new VoiceMachineFailure('provider_error', 'machine_offline', error)
    : error;
}

async function dispatchVoiceTextTurn(
  params: Parameters<typeof sendVoiceTextTurn>[0],
  playbackEpoch: number,
  registerPlaybackStopper: VoicePlaybackStopperRegistrar,
): Promise<void> {
  const sessionId = normalizeNonEmptyString(params.sessionId);
  if (!sessionId) {
    throw new Error('session_id_required');
  }
  const { settings, userText } = params;
  const { adapterId, config } = resolveLocalVoiceAdapterSettings(settings);
  const networkTimeoutMs = resolveVoiceNetworkTimeoutMs(config?.networkTimeoutMs, 15_000);
  const { conversationMode } = config;
  const sessionBinding = resolveVoiceBindingBySessionId({ sessionId });
  const projectedConversationSessionId = sessionBinding?.conversationSessionId ?? null;
  const uiOwnsTranscriptProjection = sessionBinding?.transcriptMode === 'synthetic';
  const currentToolSessionAddress =
    sessionBinding?.targetSessionAddress
    ?? (sessionId === VOICE_AGENT_GLOBAL_SESSION_ID
      ? null
      : resolveSessionAddressFromLocalState(storage.getState(), sessionId));

  if (conversationMode === 'agent' && !params.durableDispatch) {
    if (!projectedConversationSessionId) throw new Error('voice_session_binding_required');
    const dispatchOutcome: { failure?: Readonly<{ error: unknown }> } = {};
    const result = await submitDurableVoiceTextTurn({
      conversationSessionId: projectedConversationSessionId,
      text: userText,
      pendingPort: params.pendingPort,
      dispatch: async ({ localId, deliveryCommand, onAccepted }) => {
        await dispatchVoiceTextTurn({
          ...params,
          durableDispatch: { localId, deliveryCommand },
          onUserTranscriptAccepted: onAccepted,
        }, playbackEpoch, registerPlaybackStopper).catch((error: unknown) => {
          dispatchOutcome.failure = { error };
          throw error;
        });
      },
    });
    // Pending owns durable delivery settlement; the original turn failure owns
    // the runtime diagnostic for both rejected and already accepted input.
    if (dispatchOutcome.failure) throw dispatchOutcome.failure.error;
    if (!result.ok) throw createDurableVoiceTextTurnError(result);
    if (result.disposition === 'settled' || result.disposition === 'accepted_unsettled') return;
    throw createDurableVoiceTextTurnError(result);
  }

  const transitionVoiceRuntimeToIdleIfCurrent = (idleParams: Parameters<typeof transitionVoiceRuntimeToIdle>[0]) => {
    if (params.signal?.aborted && !params.playbackController.isEpochCurrent(playbackEpoch)) return;
    const snapshot = voiceConversationRuntimeMachine.getSnapshot();
    if (snapshot.controlSessionId !== sessionId) {
      return;
    }
    if (snapshot.state === 'disconnected' || snapshot.state === 'ending') {
      return;
    }
    transitionVoiceRuntimeToIdle(idleParams);
  };

  if (projectedConversationSessionId && uiOwnsTranscriptProjection) {
    appendVoiceConversationUserText({
      conversationSessionId: projectedConversationSessionId,
      text: userText,
    });
  }

  const isTurnAbortedError = (error: unknown): boolean => {
    const err: any = error;
    if (err?.rpcErrorCode === 'cancelled' || err?.code === 'cancelled') return true;
    if (err?.name === 'AbortError' && typeof err?.message === 'string' && err.message.includes('turn_aborted')) return true;
    if (typeof err?.message === 'string' && (err.message.includes('turn_aborted') || err.message.includes('stream_cancelled'))) return true;
    if (typeof err === 'string' && (err.includes('turn_aborted') || err.includes('stream_cancelled'))) return true;
    return false;
  };

  const appendSyntheticToolResultNotes = (toolResults: ReadonlyArray<{ t?: unknown; result?: any }>) => {
    if (!projectedConversationSessionId || !uiOwnsTranscriptProjection) return;
    for (const toolResult of toolResults) {
      const toolName = typeof toolResult?.t === 'string' ? toolResult.t.trim() : '';
      if (!toolName) continue;
      const succeeded = toolResult?.result?.ok !== false;
      appendVoiceConversationNoteText({
        conversationSessionId: projectedConversationSessionId,
        text: `Tool result: ${toolName} ${succeeded ? 'succeeded' : 'failed'}`,
      });
    }
  };

  const throwIfAborted = () => {
    if (params.signal?.aborted) {
      throw Object.assign(new Error('turn_aborted'), { name: 'AbortError' });
    }
  };

  // Seed the barge-in echo guard + protected-head window at the reply's first
  // transition to `speaking`, and clear it on every reply exit
  // (success/abort/failure/interrupt). Each later piece adds its words, so the
  // guard knows everything spoken, while the protected head + the echo guard's
  // AEC "just started" window stay anchored to the start of the reply.
  let spokenReplyText = '';
  let currentAssistantEntryId: string | null = null;
  const noteAssistantFinal = (assistantEntryId: string | null) => {
    currentAssistantEntryId = normalizeNonEmptyString(assistantEntryId);
    params.onAssistantFinalAvailable?.(currentAssistantEntryId);
  };
  const seedReplyTtsGuard = (replyText: string, assistantEntryId?: string | null) => {
    const trimmed = replyText.trim();
    if (!trimmed) return;
    if (assistantEntryId !== undefined) noteAssistantFinal(assistantEntryId);
    const startsReply = !spokenReplyText;
    spokenReplyText = startsReply ? trimmed : `${spokenReplyText} ${trimmed}`;
    params.onTtsStarted?.(spokenReplyText, currentAssistantEntryId, startsReply);
  };
  const clearReplyTtsGuard = () => {
    if (params.signal?.aborted && !params.playbackController.isEpochCurrent(playbackEpoch)) return;
    noteAssistantFinal(null);
    if (!spokenReplyText) return;
    spokenReplyText = '';
    params.onTtsStopped?.();
  };

  if (conversationMode === 'agent') {
    const tts = parseLocalVoiceTtsSettings(config?.tts);
    const autoSpeak = tts.autoSpeakReplies !== false;
    const streamingSpeechEnabled =
      autoSpeak &&
      config?.streaming?.enabled === true &&
      config?.streaming?.ttsEnabled === true;

    voiceConversationRuntimeMachine.transitionToThinking({ controlSessionId: sessionId });
    const canonicalOutputTurnIds = new Set<string>();
    let streamingPlaybackError: unknown = null;
    let disposeStreamingSpeech = async () => {};
    const decisionLedger = readLocalVoiceSpokenDecisionLedger(params.voiceAgentSessions)!;
    try {
      throwIfAborted();
      let currentOutputTurnId: string | null = null;
      // The turn whose accepted answer the computer writes itself; the row carries this id.
      let nativeAnswerTurnId: string | null = null;
      let canonicalTurnFinalized = false;
      let canonicalTurnCancelled = false;
      let speakHandle: TtsSpeakHandle | null = null;
      let streamingGroupId = '';
      let queuedChunkCount = 0;
      let nextChunkIndex = 0;
      const pendingChunks: string[] = [];
      type SpeechChunk = {
        text: string;
        prepared?: ReturnType<typeof prepareAssistantSpeech>;
        playbackReady?: boolean;
      };
      const speechChunks = new Set<SpeechChunk>();
      let clearStreamingStopper = () => {};
      const stopStreamingSpeech = () => {
        canonicalTurnCancelled = true;
        speakHandle?.abort();
        for (const chunk of speechChunks) chunk.prepared?.cancel();
      };
      params.signal?.addEventListener('abort', stopStreamingSpeech, { once: true });
      disposeStreamingSpeech = async () => {
        clearStreamingStopper();
        params.signal?.removeEventListener('abort', stopStreamingSpeech);
        stopStreamingSpeech();
        await Promise.all(Array.from(speechChunks, chunk => chunk.prepared?.done));
        speechChunks.clear();
      };
      const prefetchSpeech = () => {
        if (canonicalTurnCancelled || params.signal?.aborted || streamingPlaybackError !== null) return;
        const chunks = speechChunks.values();
        const head = chunks.next().value;
        if (!head) return;
        prepareChunk(head);
        // A synthesis refusal ends the queue. Once the head reaches audio
        // output, prepare one successor while that audio plays.
        if (head.playbackReady) {
          const successor = chunks.next().value;
          if (successor) prepareChunk(successor);
        }
      };
      const prepareChunk = (chunk: SpeechChunk) => {
        chunk.prepared ??= prepareAssistantSpeech({
          sessionId, text: chunk.text, settings, networkTimeoutMs, registerPlaybackStopper,
          onPlaybackCancelled: () => {
            pendingReadoutAtStreamStart = null;
            streamedReadout = null;
          },
          onSpeaking: () => {
            if (pendingReadoutAtStreamStart) {
              decisionLedger.markReadoutBegun(pendingReadoutAtStreamStart);
              streamedReadout = pendingReadoutAtStreamStart;
              pendingReadoutAtStreamStart = null;
            }
            seedReplyTtsGuard(chunk.text);
            voiceConversationRuntimeMachine.transitionToSpeaking({ controlSessionId: sessionId });
          },
        }, () => {
          chunk.playbackReady = true;
          prefetchSpeech();
        });
      };

      let pendingReadoutAtStreamStart: VoiceReadoutSnapshot | null = null;
      let streamedReadout: VoiceReadoutSnapshot | null = null;
      const beginOutputTurn = (turnId: string) => {
        if (currentOutputTurnId === turnId) return;
        currentOutputTurnId = turnId;
        nativeAnswerTurnId = null;
        canonicalOutputTurnIds.add(turnId);
        canonicalTurnFinalized = false;
        canonicalTurnCancelled = false;
        pendingReadoutAtStreamStart = null;
        streamedReadout = null;
        speakHandle = null;
        streamingGroupId = `${sessionId}#${playbackEpoch}#${turnId}`;
        queuedChunkCount = 0;
        nextChunkIndex = 0;
        pendingChunks.splice(0, pendingChunks.length);
      };

      // Canonical ordered ack'd TTS queue (D10/L4.T2): chunks for one assistant
      // turn share a `groupId`, advance only on a contiguous `chunkIndex` run,
      // and the queue serializes `playChunk` with per-chunk backpressure. This is
      // the single ordering owner — the previous ad-hoc serial promise chain is
      // gone. Prepared speech retains the provider synthesis lifecycle while
      // this queue alone releases each sentence's audio for playback.
      const playbackQueue = createTtsPlaybackController<SpeechChunk>({
        playChunk: async (chunk) => {
          // The terminal sentinel carries empty text purely to mark the group's
          // last chunk; nothing to speak, just advance/retire the queue.
          if (!chunk.text) return;
          if (await params.waitForPendingReadout?.()) {
            pendingReadoutAtStreamStart = null;
            streamedReadout = null;
            chunk.prepared?.cancel();
            await chunk.prepared?.done;
            speechChunks.delete(chunk);
            prefetchSpeech();
            return;
          }
          if (params.signal?.aborted || !params.playbackController.isEpochCurrent(playbackEpoch)) return;
          await chunk.prepared?.play();
          speechChunks.delete(chunk);
          prefetchSpeech();
        },
        onPlaybackError: (_chunk, error) => {
          if (canonicalTurnCancelled || params.signal?.aborted || streamingPlaybackError !== null) return;
          streamingPlaybackError = error;
          stopStreamingSpeech();
        },
      });

      const ensureQueueStarted = () => {
        if (speakHandle) return;
        speakHandle = playbackQueue.speak();
        clearStreamingStopper = registerPlaybackStopper.registerTarget?.({
          stop: stopStreamingSpeech,
          // The first chunk is the one that sounds; its prepared successor waits for it.
          beginCandidate: () => speechChunks.values().next().value?.prepared?.beginInterruptionCandidate() ?? 'unsupported',
          resolveCandidate: resolution => {
            if (resolution !== 'false_alarm') return;
            for (const chunk of speechChunks) chunk.prepared?.resolveInterruptionCandidate(resolution);
          },
        }) ?? registerPlaybackStopper(stopStreamingSpeech);
      };

      // When the assistant text ends we mark the latest enqueued chunk as the
      // final one so the queue can retire the group and resolve `done`.
      const flushPendingChunks = (markLast: boolean) => {
        if (params.signal?.aborted) return;
        if (pendingChunks.length === 0) return;
        ensureQueueStarted();
        const batch = pendingChunks.splice(0, pendingChunks.length);
        batch.forEach((text, offset) => {
          const chunk: SpeechChunk = { text };
          speechChunks.add(chunk);
          prefetchSpeech();
          playbackQueue.enqueue(Object.assign(chunk, {
            groupId: streamingGroupId,
            chunkIndex: nextChunkIndex + offset,
            isLastChunk: markLast && offset === batch.length - 1,
          }));
        });
        nextChunkIndex += batch.length;
      };

      const snapshotReadout = (appReadout?: true) => appReadout
        ? decisionLedger.snapshotAppReadout()
        : decisionLedger.snapshotPendingReadout();

      const queueSpokenChunk = (chunkText: string) => {
        if (params.signal?.aborted || canonicalTurnCancelled || streamingPlaybackError !== null) return;
        const trimmed = chunkText.trim();
        if (!trimmed) return;
        if (queuedChunkCount === 0) pendingReadoutAtStreamStart = decisionLedger.snapshotPendingReadout();
        queuedChunkCount += 1;
        pendingChunks.push(trimmed);
        // Emit eagerly (no terminal marker) so audio starts as deltas stream;
        // the final marker is applied when the assistant turn completes.
        flushPendingChunks(false);
      };

      const isPlaybackUninterrupted = () => !params.signal?.aborted && params.playbackController.isEpochCurrent(playbackEpoch);

      // Mark the end of the streamed turn and wait for the queue to drain. If
      // every real chunk was already emitted eagerly, enqueue a terminal sentinel
      // (empty text → playback no-ops) so the group retires and the
      // speak handle's `done` resolves.
      const finalizeStreamedTurn = async () => {
        const handle = speakHandle;
        if (!handle) {
          // Nothing was ever enqueued (no speakable text): nothing to await.
          return;
        }
        // If an interrupt already advanced the playback epoch (barge-in/abort),
        // abort the queue handle directly so `done` resolves instead of draining
        // no-op chunks. Mirrors the old chain's epoch short-circuit.
        if (params.signal?.aborted || !params.playbackController.isEpochCurrent(playbackEpoch)) {
          handle.abort();
        } else if (pendingChunks.length > 0) {
          flushPendingChunks(true);
        } else {
          playbackQueue.enqueue({
            groupId: streamingGroupId,
            chunkIndex: nextChunkIndex,
            isLastChunk: true,
            text: '',
          });
          nextChunkIndex += 1;
        }
        try {
          await handle.done;
          if (streamingPlaybackError !== null) {
            throw streamingPlaybackError;
          }
          if (streamedReadout && !canonicalTurnCancelled && isPlaybackUninterrupted()) {
            // The runner withholds the final when an Action takes over the reply.
            const completedReadout = canonicalTurnFinalized
              ? streamedReadout
              : decisionLedger.snapshotAppReadout(streamedReadout);
            decisionLedger.markReadoutFinished(completedReadout);
          }
        } finally {
          pendingReadoutAtStreamStart = null;
          streamedReadout = null;
          speakHandle = null;
          clearStreamingStopper();
          noteAssistantFinal(null);
        }
      };

      const cancelStreamedTurn = async () => {
        if (canonicalTurnCancelled) return;
        canonicalTurnCancelled = true;
        canonicalTurnFinalized = true;
        pendingReadoutAtStreamStart = null;
        pendingChunks.splice(0, pendingChunks.length);
        const handle = speakHandle;
        if (handle) {
          handle.abort();
          for (const chunk of speechChunks) chunk.prepared?.cancel();
          params.playbackController.interrupt();
          await handle.done;
          await Promise.all(Array.from(speechChunks, chunk => chunk.prepared?.done));
        }
      };

      const consumeCanonicalOutputEvent = async ({ event, effects }: VoiceAgentAcceptedOutputV1) => {
        // The words before an Action that tells its own outcome have no final of their own: the next reply ends them.
        if (currentOutputTurnId !== event.turnId) await finalizeStreamedTurn();
        beginOutputTurn(event.turnId);
        let finalAccepted = false;
        for (const effect of effects) {
          if (effect.kind === 'speak') {
            if (!streamingSpeechEnabled) {
              continue;
            }
            // The output producer has already admitted this semantic segment.
            // Provider-owned synthesis applies its actual request-size limits;
            // repeating sentence admission here delays first audio until final.
            queueSpokenChunk(effect.text);
          } else if (effect.kind === 'display_status') {
            voiceOutputStatusStore.show({
              sessionId,
              turnId: event.turnId,
              statusId: effect.statusId,
              text: effect.text,
            });
          } else if (effect.kind === 'persist_final') {
            finalAccepted = true;
            voiceOutputStatusStore.clear({ sessionId, turnId: event.turnId });
          } else if (effect.kind === 'cancel_turn') {
            voiceOutputStatusStore.clear({ sessionId, turnId: event.turnId });
            await cancelStreamedTurn();
          }
        }
        if (finalAccepted && !canonicalTurnFinalized) {
          canonicalTurnFinalized = true;
          if (!uiOwnsTranscriptProjection) nativeAnswerTurnId = event.turnId;
          if (speakHandle) {
            noteAssistantFinal(nativeAnswerTurnId);
            // Required readouts must settle before the stream hands off its Actions.
            if (pendingReadoutAtStreamStart?.size || streamedReadout?.size) {
              await finalizeStreamedTurn();
            } else {
              await params.waitForPendingReadout?.();
            }
          }
        }
      };

      const speakAssistantReply = async (
        assistantText: string,
        assistantEntryId: string | null,
        { appReadout, prelude }: { appReadout?: true; prelude?: true } = {},
      ) => {
        if (!assistantText.trim()) return false;
        if (!autoSpeak) {
          // The whole reply stands in the conversation at once.
          if (!prelude) decisionLedger.markReadoutFinished(snapshotReadout(appReadout));
          return false;
        }
        const separateReadout = prelude || appReadout;
        if (separateReadout) await finalizeStreamedTurn();
        if (!separateReadout && streamingSpeechEnabled && canonicalTurnFinalized) {
          await finalizeStreamedTurn();
          return false;
        }
        if (!prelude) noteAssistantFinal(assistantEntryId);
        if (!separateReadout && queuedChunkCount > 0) {
          await finalizeStreamedTurn();
          return false;
        }

        if (await params.waitForPendingReadout?.()) return false;
        throwIfAborted();
        if (!params.playbackController.isEpochCurrent(playbackEpoch)) return false;
        const pendingAtSpeakStart = prelude ? undefined : snapshotReadout(appReadout);
        let started = false;
        await speakAssistantText({
          sessionId,
          text: assistantText,
          settings,
          networkTimeoutMs,
          registerPlaybackStopper,
          onPlaybackCancelled: () => { started = false; },
          onSpeaking: () => {
            started = true;
            if (pendingAtSpeakStart) decisionLedger.markReadoutBegun(pendingAtSpeakStart);
            seedReplyTtsGuard(assistantText);
            voiceConversationRuntimeMachine.transitionToSpeaking({ controlSessionId: sessionId });
          },
        });
        const completed = started && isPlaybackUninterrupted();
        if (completed && pendingAtSpeakStart) decisionLedger.markReadoutFinished(pendingAtSpeakStart);
        return completed;
      };

      await runVoiceAgentTurnWithTools({
        sessionId,
        userText,
        ...(params.context ? { context: params.context } : {}),
        turnOrigin: params.turnOrigin,
        speechTurnSeq: params.speechTurnSeq,
        ...(params.continuesPersonTurn ? { continuesPersonTurn: true } : {}),
        durableLocalId: params.durableDispatch!.localId,
        currentToolSessionAddress,
        ...(params.currentUiContext ? { currentUiContext: params.currentUiContext } : {}),
        voiceAgentSessions: params.voiceAgentSessions,
        signal: params.signal,
        onUserTranscriptAccepted: async () => {
          await params.onUserTranscriptAccepted?.();
          if (projectedConversationSessionId && params.turnOrigin !== 'synthetic') {
            fireAndForget(publishVoiceConversationFirstHumanTitle(projectedConversationSessionId, userText), {
              tag: 'voice.firstHumanTitle',
            });
          }
        },
        onOutputEvent: consumeCanonicalOutputEvent,
        onPreparedInstructionsFor: preparedInstructionsFor => {
          if (params.signal?.aborted || !params.playbackController.isEpochCurrent(playbackEpoch)) return;
          voiceConversationRuntimeMachine.setPreparedInstructionsFor({ controlSessionId: sessionId, preparedInstructionsFor });
        },
        onActionReadout: async text => {
          try {
            return await speakAssistantReply(text, null, { prelude: true });
          } finally {
            clearReplyTtsGuard();
          }
        },
        onAssistantTurn: async ({ assistantText, appReadout }) => {
          throwIfAborted();
          let assistantEntryId = nativeAnswerTurnId;
          if (projectedConversationSessionId && uiOwnsTranscriptProjection) {
            assistantEntryId = await persistVoiceConversationSpokenAssistantText({
              conversationSessionId: projectedConversationSessionId,
              text: assistantText,
            });
          }
          await speakAssistantReply(assistantText, assistantEntryId, { appReadout });
        },
        // The Action owner resumes its captured invocation after host playback.
        // A model follow-up is never responsible for delivering confirmation.
        playHostText: async ({ text, signal }) => {
          // Drain admitted narration before its next chunk can replace host playback.
          await finalizeStreamedTurn();
          await params.waitForPendingReadout?.();
          if (signal.aborted || !params.playbackController.isEpochCurrent(playbackEpoch)) return { status: 'cancelled' };
          clearReplyTtsGuard();
          let readBackStarted = false;
          try {
            await speakAssistantText({
              sessionId, text, settings, networkTimeoutMs, registerPlaybackStopper,
              onPlaybackCancelled: () => { readBackStarted = false; },
              onSpeaking: () => {
                readBackStarted = true;
                seedReplyTtsGuard(text, null);
                voiceConversationRuntimeMachine.transitionToSpeaking({ controlSessionId: sessionId });
              },
            });
            return { status: readBackStarted && !signal.aborted
              && params.playbackController.isEpochCurrent(playbackEpoch) ? 'completed' : 'cancelled' };
          } finally {
            clearReplyTtsGuard();
          }
        },
        onToolResults: async ({ toolResults }) => {
          appendSyntheticToolResultNotes(toolResults);
        },
      });
      await finalizeStreamedTurn();
      return;
    } catch (error) {
      // Queue/remote cancellation after a playback fault cannot erase its cause.
      // An explicit caller abort still retires the turn quietly.
      if (streamingPlaybackError !== null && !params.signal?.aborted) {
        if (streamingPlaybackError instanceof VoiceMachineFailure) throw streamingPlaybackError;
        const machineError = classifyVoiceMachineError(streamingPlaybackError, {
          kind: 'tts_failed',
          reason: 'tts_failed',
        });
        throw new VoiceMachineFailure(machineError.kind, machineError.reason, streamingPlaybackError);
      }
      if (isTurnAbortedError(error) || params.signal?.aborted) {
        transitionVoiceRuntimeToIdleIfCurrent({ controlSessionId: sessionId });
        return;
      }
      throw error instanceof Error ? error : new Error('send_failed');
    } finally {
      await disposeStreamingSpeech();
      for (const turnId of canonicalOutputTurnIds) {
        voiceOutputStatusStore.clear({ sessionId, turnId });
      }
      // Clear the echo guard + protected-head window for every reply exit
      // (success, abort, failure, or barge-in interrupt) so no stale window
      // outlives the reply.
      clearReplyTtsGuard();
      if (voiceConversationRuntimeMachine.getSnapshot().state !== 'listening') {
        transitionVoiceRuntimeToIdleIfCurrent({ controlSessionId: sessionId });
      }
    }
  }

  const { baselineCount, baselineIds } = captureAssistantTextMessageBaseline(sessionId);

  const autoSpeak = config?.tts?.autoSpeakReplies !== false;
  // The provider may reply before enqueue's HTTP acknowledgement. Demand its
  // transcript before submission so Sync retains that real reply for playback.
  const releaseReplyConsumer = autoSpeak || params.directInput ? registerSessionRealtimeTranscriptConsumer(sessionId) : null;
  let assistantEntry: Awaited<ReturnType<typeof waitForNextAssistantTextMessageEntry>>;
  if (params.playbackController.isEpochCurrent(playbackEpoch)) {
    voiceConversationRuntimeMachine.transitionToThinking({ controlSessionId: sessionId });
  }
  try {
    throwIfAborted();
    const activeDirectAddress = getLocalVoiceVisualSessionAddress();
    const directAddress = activeDirectAddress?.sessionId === sessionId
      ? activeDirectAddress
      : resolveSessionAddressFromLocalState(storage.getState(), sessionId);
    const directInput = params.directInput;
    const submit = async (): Promise<VoiceDirectSubmission> => {
      if (directInput?.retry && directInput.lifetime.isCurrent()) {
        const custody = selectCanonicalOutboundHandoffForLocalId(storage.getState(), sessionId, directInput.localId);
        if (custody !== 'absent') return {
          localId: directInput.localId, persistence: custody === 'queued' ? 'pending' : 'transcript_committed',
        };
      }
      const preparingPicture = directAddress && prepareLocalVoiceSessionPicture(directAddress, params.signal);
      const picture = preparingPicture ? await preparingPicture : null;
      const withPicture = picture ? await picture.send(userText, directInput?.localId) : null;
      if (!withPicture) throwIfAborted();
      return withPicture ?? await sync.submitMessage(sessionId, userText, undefined, undefined, {
        ...(directAddress ? { serverId: directAddress.serverId } : {}),
        ...(directInput ? { localId: directInput.localId } : {}),
        callerSurface: 'voice_turn',
        forceImmediate: true,
        hostAdmissionOrigin: 'voice',
      });
    };
    let submission: VoiceDirectSubmission | null = await submit().catch((error: unknown) => {
      const errorCode = readSafeVoiceRuntimeFailureCode(error) ?? undefined;
      if (params.onDirectSubmitted && errorCode === 'resume_failed' && error && typeof error === 'object' && 'details' in error) {
        const receipt = SessionMessageSendResultV1Schema.safeParse(error.details);
        if (receipt.success && receipt.data.status === 'failed' && receipt.data.code === 'resume_failed') {
          const submission = projectHomeSessionInputReceipt(receipt.data);
          if (submission) return submission;
        }
      }
      if (directInput && isActionOutcomeUnknownErrorCodeV1(errorCode)) return {
        localId: directInput.localId, persistence: 'none' as const, errorCode,
      };
      throw resolveDirectSubmissionFailure(error);
    });
    if (directInput && params.signal && params.onDirectSubmitted
        && isActionOutcomeUnknownErrorCodeV1(submission.errorCode)) {
      submission = await observeUnconfirmedDirectInput(directInput, sessionId, params.onDirectSubmitted,
        submission.errorCode, params.signal);
    } else {
      params.onDirectSubmitted?.(submission);
    }
    if (!submission || !autoSpeak || submission.wakeFailureReceipt || (directInput && submission.persistence === 'none')) {
      transitionVoiceRuntimeToIdleIfCurrent({ controlSessionId: sessionId });
      return;
    }
    assistantEntry = await waitForNextAssistantTextMessageEntry(
      sessionId,
      baselineIds,
      baselineCount,
      params.signal,
      submission.localId,
    );
  } finally {
    releaseReplyConsumer?.();
  }
  if (params.signal?.aborted) {
    transitionVoiceRuntimeToIdleIfCurrent({ controlSessionId: sessionId });
    return;
  }
  if (!assistantEntry) {
    transitionVoiceRuntimeToIdleIfCurrent({ controlSessionId: sessionId });
    return;
  }

  if (params.signal?.aborted) {
    transitionVoiceRuntimeToIdleIfCurrent({ controlSessionId: sessionId });
    return;
  }
  try {
    if (await params.waitForPendingReadout?.()) return;
    if (!params.playbackController.isEpochCurrent(playbackEpoch)) return;
    await speakAssistantText({
      sessionId,
      text: assistantEntry.text,
      settings,
      networkTimeoutMs,
      registerPlaybackStopper,
      onSpeaking: () => {
        seedReplyTtsGuard(assistantEntry.text, assistantEntry.entryId);
        voiceConversationRuntimeMachine.transitionToSpeaking({ controlSessionId: sessionId });
      },
    });
  } finally {
    // Clear on every reply exit (completion, abort, failure, or barge-in
    // interrupt) so no stale echo guard / protected-head window survives.
    clearReplyTtsGuard();
  }
  if (voiceConversationRuntimeMachine.getSnapshot().state !== 'listening') {
    transitionVoiceRuntimeToIdleIfCurrent({ controlSessionId: sessionId });
  }
}
