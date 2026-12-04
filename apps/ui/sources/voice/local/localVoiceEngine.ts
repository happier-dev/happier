import { AudioModule, RecordingPresets } from 'expo-audio';

import { requestMicrophonePermission, showMicrophonePermissionDeniedAlert } from '@/utils/platform/microphonePermissions';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { storage } from '@/sync/domains/state/storage';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError, type RpcErrorCarrier } from '@/sync/runtime/rpcErrors';
import { createDeviceSttController } from '@/voice/input/DeviceSttController';
import { createSherpaStreamingSttController } from '@/voice/input/SherpaStreamingSttController';
import { MissingGeminiApiKeyError, MissingSttBaseUrlError, transcribeRecordedAudioWithProvider } from '@/voice/input/transcribeRecordedAudioWithProvider';
import { resolveSttFailureCode } from '@/voice/input/sttRequestError';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { findVoiceConversationSessionId } from '@/voice/sessionBinding/voiceConversationSession';
import { voiceAgentSessions } from '@/voice/agent/voiceAgentSessions';
import { speakAssistantText } from '@/voice/output/speakAssistantText';
import { resolveVoiceNetworkTimeoutMs } from '@/voice/runtime/fetchWithTimeout';
import { localVoicePlaybackController as playbackController } from '@/voice/runtime/VoicePlaybackController';
import { voiceActivityController } from '@/voice/activity/voiceActivityController';
import { resetVoiceAgentPersistenceState } from '@/voice/persistence/resetVoiceAgentPersistenceState';
import { appendVoiceConversationAssistantText } from '@/voice/sessionBinding/voiceConversationTranscript';
import {
  resolveVoiceSessionBindingByControlSessionId,
  resolveVoiceSessionBindingByConversationSessionId,
} from '@/voice/sessionBinding/resolveVoiceSessionBinding';

import type { LocalVoiceState, LocalVoiceStatus } from './localVoiceState';
import {
  getLocalVoiceState,
  patchLocalVoiceState,
  resolveLocalVoiceError,
} from './localVoiceState';
import {
  isHandsFreeSttEnabled,
  isVoiceBargeInEnabled,
  resolveLocalSttProvider,
  resolveLocalVoiceAdapterSettings,
} from './localVoiceSettings';
import { prepareVoiceTextTurn, sendVoiceTextTurn as sendVoiceTextTurnImpl } from './sendVoiceTextTurn';
import { stopReadAloud } from './readAloudState';
import { insertVoiceTranscriptIntoComposer } from './voiceComposerDraft';

export type { LocalVoiceState, LocalVoiceStatus } from './localVoiceState';
export { getLocalVoiceState, useLocalVoiceStatus, subscribeLocalVoiceState } from './localVoiceState';

let recorder: InstanceType<typeof AudioModule.AudioRecorder> | null = null;
let inFlight: Promise<void> | null = null;
// Input startup can be awaiting native permission/preparation before status becomes recording.
let inputStartup: Promise<void> | null = null;
let inputShutdown: Promise<unknown> | null = null;
let activeTurnAbortController: AbortController | null = null;
let activeTurnAbortSessionId: string | null = null;
let pendingTranscription: { sessionId: string; abort: AbortController } | null = null;

const deviceSttController = createDeviceSttController({
  setState: patchLocalVoiceState,
  getSettings: () => storage.getState().settings as any,
  canAutoStopTurn: () => !inFlight,
  onAutoStopTurn: (sessionId: string) => {
    if (inFlight) return;
    inFlight = finishLocalVoiceInputTurn(sessionId, 'device')
      .catch((error) => {
        // Hands-free auto-stop has no awaiting caller; surface the failure on the voice surface.
        patchLocalVoiceState({ status: 'idle', ...resolveLocalVoiceError(error, 'stt_failed') });
      })
      .finally(() => {
        inFlight = null;
      });
  },
});
const sherpaSttController = createSherpaStreamingSttController({
  setState: patchLocalVoiceState,
  getSettings: () => storage.getState().settings as any,
  canAutoStopTurn: () => !inFlight,
  onAutoStopTurn: (sessionId: string) => {
    if (inFlight) return;
    inFlight = finishLocalVoiceInputTurn(sessionId, 'local_neural').finally(() => {
      inFlight = null;
    });
  },
});

function isUnsupportedVoiceAgentPrewarmError(error: unknown): boolean {
  const carrier: RpcErrorCarrier =
    error && typeof error === 'object'
      ? (error as RpcErrorCarrier)
      : { message: typeof error === 'string' ? error : undefined };
  return isRpcMethodNotAvailableError(carrier) || isRpcMethodNotFoundError(carrier);
}

function isAbortedVoiceTurnError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  return error instanceof Error && error.message === 'turn_aborted';
}

/**
 * Runs one voice turn. Failures never reject: they are surfaced through the local voice error state
 * (rendered by the voice surface) so hands-free loops keep running and fire-and-forget callers do
 * not produce unhandled rejections. A more specific error already recorded by the turn is kept.
 */
async function runVoiceTurnWithSendFailureHandling(
  sessionId: string,
  runner: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  patchLocalVoiceState({ error: null });
  let signal: AbortSignal | null = null;
  try {
    await runAbortableVoiceTurn(sessionId, (turnSignal) => {
      signal = turnSignal;
      return runner(turnSignal);
    });
  } catch (error) {
    if (isAbortedVoiceTurnError(error) || (signal as AbortSignal | null)?.aborted) {
      return;
    }
    if (getLocalVoiceState().error) {
      return;
    }
    patchLocalVoiceState({ status: 'idle', sessionId, ...resolveLocalVoiceError(error, 'send_failed') });
  }
}

async function startRecording(sessionId: string): Promise<void> {
  const permission = await requestMicrophonePermission();
  if (!permission.granted) {
    showMicrophonePermissionDeniedAlert(permission.canAskAgain);
    return;
  }

  // Expo's types describe the native module; its web namespace exposes AudioRecorderWeb.
  const audioModule = AudioModule as typeof AudioModule & {
    AudioRecorderWeb?: typeof AudioModule.AudioRecorder;
  };
  const Recorder = audioModule.AudioRecorderWeb ?? audioModule.AudioRecorder;
  const nextRecorder = new Recorder(RecordingPresets.HIGH_QUALITY);
  try {
    await nextRecorder.prepareToRecordAsync();
    nextRecorder.record();
    recorder = nextRecorder;
    patchLocalVoiceState({ status: 'recording', sessionId, error: null });
  } catch (error) {
    try {
      await nextRecorder.stop?.();
    } catch {
      // best-effort
    }
    recorder = null;
    patchLocalVoiceState({ status: 'idle', sessionId: null, error: 'recording_start_failed' });
    throw error;
  }
}

function prepareLocalVoiceTextTurn(sessionId: string) {
  return prepareVoiceTextTurn({ sessionId, playbackController, voiceAgentSessions });
}

async function maybeFinishComposerDictation(
  sessionId: string,
  settings: Parameters<typeof resolveLocalVoiceAdapterSettings>[0],
  text: string | null,
  signal: AbortSignal,
  tryRearm?: () => Promise<void> | undefined,
): Promise<boolean> {
  const { adapterId, config } = resolveLocalVoiceAdapterSettings(settings);
  if (
    adapterId !== 'local_conversation'
    || (config.conversationMode ?? 'direct_session') !== 'direct_session'
    || config.transcriptDelivery !== 'composer'
  ) {
    return false;
  }

  if (signal.aborted) return true;
  const current = getLocalVoiceState();
  if (current.sessionId === sessionId && current.status === 'transcribing') {
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
  }
  if (text) insertVoiceTranscriptIntoComposer(sessionId, text);

  const afterDelivery = getLocalVoiceState();
  if (!signal.aborted && afterDelivery.sessionId === sessionId && afterDelivery.status === 'idle') {
    await (tryRearm?.() ?? stopLocalVoiceSession());
  }
  return true;
}

function trackInputShutdown<T>(stopping: Promise<T>): Promise<T> {
  const owned = stopping.finally(() => {
    if (inputShutdown === owned) inputShutdown = null;
  });
  inputShutdown = owned;
  return owned;
}

async function finishRecordedTurn(sessionId: string, signal: AbortSignal): Promise<void> {
  if (!recorder) {
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
    return;
  }

  const dispatch = prepareLocalVoiceTextTurn(sessionId);
  patchLocalVoiceState({ status: 'transcribing', error: null });
  let uri: string | null = null;
  try {
    await trackInputShutdown(recorder.stop());
    uri = recorder.uri;
  } catch {
    recorder = null;
    if (signal.aborted) return;
    patchLocalVoiceState({ status: 'idle', sessionId, error: 'recording_stop_failed' });
    return;
  }
  recorder = null;
  if (signal.aborted) return;

  const settings = storage.getState().settings as any;
  let text: string | null = null;
  try {
    if (uri) text = await transcribeRecordedAudioWithProvider({ uri, settings });
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof MissingSttBaseUrlError) {
      patchLocalVoiceState({ status: 'idle', sessionId, error: 'missing_stt_base_url' });
      throw error;
    }
    if (error instanceof MissingGeminiApiKeyError) {
      patchLocalVoiceState({ status: 'idle', sessionId, error: 'missing_stt_api_key' });
      throw error;
    }
    patchLocalVoiceState({ status: 'idle', sessionId, error: resolveSttFailureCode(error) });
    return;
  }

  if (await maybeFinishComposerDictation(sessionId, settings, text, signal)) return;
  if (signal.aborted) return;

  if (!text) {
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
    return;
  }

  await runVoiceTurnWithSendFailureHandling(sessionId, (signal) =>
    dispatch({
      settings,
      userText: text,
      signal,
    }),
  );
}

async function startLocalVoiceInput(
  sessionId: string,
  provider: ReturnType<typeof resolveLocalSttProvider>,
  signal?: AbortSignal,
): Promise<void> {
  stopReadAloud();
  const starting = provider === 'device' ? deviceSttController.start(sessionId, signal)
    : provider === 'local_neural' ? sherpaSttController.start(sessionId) : startRecording(sessionId);
  inputStartup = starting;
  try {
    await starting;
  } finally {
    if (inputStartup === starting) inputStartup = null;
  }
}

async function stopLocalVoiceInput(sessionId: string): Promise<void> {
  // Disable endpointing before stopping recognition so discarded input cannot submit or re-arm.
  deviceSttController.clearHandsFreeSession(sessionId);
  sherpaSttController.clearHandsFreeSession(sessionId);
  if (inputShutdown) {
    // The turn already owns this capture's stop. Hang-up has revoked delivery above this layer.
    await inputShutdown;
    return;
  }
  const activeRecorder = recorder;
  const stopRecorder = async () => {
    if (!activeRecorder) return;
    await activeRecorder.stop();
    if (recorder === activeRecorder) recorder = null;
  };
  await trackInputShutdown(Promise.all([
    inputStartup,
    stopRecorder(),
    deviceSttController.stop(sessionId),
    sherpaSttController.stop(sessionId),
  ]));
}

async function finishLocalVoiceInputTurn(
  sessionId: string,
  provider: ReturnType<typeof resolveLocalSttProvider>,
): Promise<void> {
  const turn = { sessionId, abort: new AbortController() };
  pendingTranscription = turn;
  try {
    if (provider === 'device' || provider === 'local_neural') {
      await finishStreamingSttTurn(sessionId, provider, turn.abort.signal);
    } else {
      await finishRecordedTurn(sessionId, turn.abort.signal);
    }
  } finally {
    if (pendingTranscription === turn) pendingTranscription = null;
  }
}

async function finishStreamingSttTurn(
  sessionId: string,
  provider: 'device' | 'local_neural',
  signal: AbortSignal,
): Promise<void> {
  const controller = provider === 'device' ? deviceSttController : sherpaSttController;
  const dispatch = prepareLocalVoiceTextTurn(sessionId);
  patchLocalVoiceState({ status: 'transcribing', error: null });

  const text = await trackInputShutdown(controller.stop(sessionId));
  if (signal.aborted) return;
  const settings = storage.getState().settings as any;
  const tryRearm = () => {
    if (!signal.aborted && controller.isHandsFreeSession(sessionId) && isHandsFreeSttEnabled(storage.getState().settings)) {
      return startLocalVoiceInput(sessionId, provider, signal);
    }
  };

  if (await maybeFinishComposerDictation(sessionId, settings, text, signal, tryRearm)) return;

  if (text) {
    await runVoiceTurnWithSendFailureHandling(sessionId, (signal) =>
      dispatch({ settings, userText: text, signal }),
    );
  }

  const rearming = tryRearm();
  if (rearming) {
    await rearming;
  } else if (!signal.aborted && !text) {
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
  }
}

export async function stopLocalVoiceAgent(sessionId: string): Promise<void> {
  deviceSttController.clearHandsFreeSession(sessionId);
  sherpaSttController.clearHandsFreeSession(sessionId);
  await voiceAgentSessions.stop(sessionId);
}

export async function resetLocalVoiceAgentPersistence(): Promise<void> {
  await resetVoiceAgentPersistenceState({
    stop: async () => await stopLocalVoiceAgent(VOICE_AGENT_GLOBAL_SESSION_ID),
  });
}

export function isLocalVoiceAgentActive(sessionId: string): boolean {
  return voiceAgentSessions.isActive(sessionId);
}

export function appendLocalVoiceAgentContextUpdate(sessionId: string, update: string): void {
  voiceAgentSessions.appendContextUpdate(sessionId, update);
}

export function announceLocalVoiceAgentAssistantText(sessionId: string, text: string): void {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return;

  voiceActivityController.appendAssistantText(sessionId, 'local_conversation', trimmed);

  const binding =
    resolveVoiceSessionBindingByControlSessionId({ controlSessionId: sessionId })
    ?? resolveVoiceSessionBindingByConversationSessionId({ conversationSessionId: sessionId })
    ?? null;
  const conversationSessionId = typeof binding?.conversationSessionId === 'string' ? binding.conversationSessionId.trim() : '';
  if (!conversationSessionId) return;

  appendVoiceConversationAssistantText({
    conversationSessionId,
    text: trimmed,
  });
}

export async function sendLocalVoiceAgentTextUpdate(sessionId: string, update: string): Promise<void> {
  const text = update.trim();
  if (!text) return;

  const settings = storage.getState().settings as any;
  await runVoiceTurnWithSendFailureHandling(sessionId, (signal) =>
    sendVoiceTextTurnImpl({
      sessionId,
      settings,
      userText: text,
      playbackController,
      voiceAgentSessions: {
        sendTurn: (nextSessionId, userText, opts) =>
          voiceAgentSessions.sendInterruptingTextUpdate(nextSessionId, userText, opts),
      },
      signal,
    }),
  );
}

async function runAbortableVoiceTurn(sessionId: string, runner: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const controller = new AbortController();
  if (activeTurnAbortController) {
    try {
      activeTurnAbortController.abort();
    } catch {
      // ignore
    }
  }
  activeTurnAbortController = controller;
  activeTurnAbortSessionId = sessionId;
  try {
    await runner(controller.signal);
  } finally {
    if (activeTurnAbortController === controller) {
      activeTurnAbortController = null;
      activeTurnAbortSessionId = null;
    }
  }
}

/** Disarms automatic input and discards recording without ending live voice; null means no input to await. */
export function cancelLocalVoiceRecording(): Promise<void> | null {
  deviceSttController.clearHandsFreeSession();
  sherpaSttController.clearHandsFreeSession();
  if (inputShutdown) return inputShutdown.then(() => {});
  const starting = inputStartup;
  if (!starting && getLocalVoiceState().status !== 'recording') return null;
  return cancelRecording();

  async function cancelRecording(): Promise<void> {
    if (starting) await starting;
    if (inputShutdown) await inputShutdown;
    const current = getLocalVoiceState();
    const sessionId = current.sessionId;
    if (!sessionId) return;
    if (current.status === 'recording') {
      while (inFlight) await inFlight;
      const recording = getLocalVoiceState();
      if (recording.status === 'recording' && recording.sessionId === sessionId) {
        const stopping = stopLocalVoiceInput(sessionId);
        inFlight = stopping;
        try {
          await stopping;
        } catch (error) {
          patchLocalVoiceState(resolveLocalVoiceError(error, 'recording_stop_failed'));
          throw error;
        } finally {
          if (inFlight === stopping) inFlight = null;
        }
      }
    }

    if (getLocalVoiceState().status === 'recording' && getLocalVoiceState().sessionId === sessionId) {
      patchLocalVoiceState({ status: 'idle', sessionId, error: null });
    }
  }
}

export async function abortLocalVoiceTurn(sessionId: string): Promise<void> {
  const current = getLocalVoiceState();
  if (!current.sessionId) return;
  if (current.sessionId !== sessionId) return;

  playbackController.interrupt();
  if (pendingTranscription?.sessionId === sessionId) pendingTranscription.abort.abort();
  if (activeTurnAbortController && activeTurnAbortSessionId === sessionId) {
    try {
      activeTurnAbortController.abort();
    } catch {
      // ignore
    }
  }
  await cancelLocalVoiceRecording();
  if (getLocalVoiceState().sessionId === sessionId) {
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
  }
}

export async function toggleLocalVoiceTurn(sessionId: string): Promise<void> {
  const realtimeStatus = (storage.getState() as any)?.realtimeStatus;
  if (realtimeStatus === 'connected' || realtimeStatus === 'connecting') {
    // Avoid audio-session conflicts: local voice should not start while a realtime call is active.
    return;
  }

  const initialState = getLocalVoiceState();
  const canAttemptBargeIn =
    initialState.status === 'speaking' && initialState.sessionId === sessionId && isVoiceBargeInEnabled(storage.getState().settings);
  const shouldNoopWhileSpeaking =
    initialState.status === 'speaking' && initialState.sessionId === sessionId && !isVoiceBargeInEnabled(storage.getState().settings);

  if (shouldNoopWhileSpeaking) {
    return;
  }

  if (inFlight && !canAttemptBargeIn) {
    // A tap while a turn is starting, transcribing, or waiting for its reply is not a request to
    // record once that turn finishes; cancelling a pending reply is the surface's cancel control.
    return;
  }

  const current = getLocalVoiceState();
  const prewarmLocalVoiceAgentOnConnect = (params: Readonly<{ settings: any; config: any }>): void => {
    const { config } = params;
    if (config?.conversationMode !== 'agent' || config?.agent?.prewarmOnConnect !== true) return;
    const playbackEpoch = playbackController.captureEpoch();

    fireAndForget(
      (async () => {
        const networkTimeoutMs = resolveVoiceNetworkTimeoutMs(config?.networkTimeoutMs, 15_000);
        const welcomeMode = config?.agent?.welcome?.mode === 'on_first_turn' ? 'on_first_turn' : 'immediate';
        const welcomeEnabled = config?.agent?.welcome?.enabled === true;
        const canSpeakWelcome = config?.tts?.autoSpeakReplies !== false;

        if (welcomeEnabled && welcomeMode === 'immediate' && canSpeakWelcome) {
          const assistantText = await voiceAgentSessions.ensureRunningAndMaybeWelcome(sessionId).catch(() => null);
          const text = typeof assistantText === 'string' ? assistantText.trim() : '';
          if (text) {
            voiceActivityController.appendAssistantText(sessionId, 'local_conversation', text);
            if (!playbackController.isEpochCurrent(playbackEpoch)) return;
            // The welcome plays while the mic is already being armed for the first turn. It only
            // owns the status when nothing else does, and hands it back when it finishes.
            let welcomeOwnsSpeakingStatus = false;
            await speakAssistantText({
              text,
              settings: params.settings,
              networkTimeoutMs,
              registerPlaybackStopper: playbackController.registerStopper,
              onSpeaking: () => {
                const state = getLocalVoiceState();
                if (state.status !== 'idle' || state.sessionId !== sessionId) return;
                welcomeOwnsSpeakingStatus = true;
                patchLocalVoiceState({ status: 'speaking' });
              },
            });
            const state = getLocalVoiceState();
            if (welcomeOwnsSpeakingStatus && state.status === 'speaking' && state.sessionId === sessionId) {
              patchLocalVoiceState({ status: 'idle' });
            }
          }
          return;
        }

        await voiceAgentSessions.ensureRunning(sessionId);
      })().catch((error) => {
        if (isUnsupportedVoiceAgentPrewarmError(error)) return;
        throw error;
      }),
      { tag: 'localVoiceEngine.prewarmLocalVoiceAgentOnConnect' },
    );
  };

  if (current.status === 'speaking') {
    if (current.sessionId !== sessionId) {
      return;
    }

    if (!isVoiceBargeInEnabled(storage.getState().settings)) {
      return;
    }

    playbackController.interrupt();
    if (inFlight) {
      await inFlight.catch(() => {});
    }
  }

  if (current.status === 'idle' || current.status === 'speaking') {
    const settings = storage.getState().settings as any;
    const { config } = resolveLocalVoiceAdapterSettings(settings);
    prewarmLocalVoiceAgentOnConnect({ settings, config });
    const sttProvider = resolveLocalSttProvider(settings);
    const useDeviceStt = sttProvider === 'device';
    const useSherpaStt = sttProvider === 'local_neural';
    deviceSttController.setHandsFreeSession(useDeviceStt && config?.handsFree?.enabled === true ? sessionId : null);
    sherpaSttController.setHandsFreeSession(useSherpaStt && config?.handsFree?.enabled === true ? sessionId : null);
    inFlight = startLocalVoiceInput(sessionId, sttProvider).finally(() => {
      inFlight = null;
    });
    await inFlight;
    return;
  }

  if (current.status === 'recording') {
    if (current.sessionId !== sessionId) {
      return;
    }

    const settings = storage.getState().settings as any;
    const { config } = resolveLocalVoiceAdapterSettings(settings);
    const sttProvider = resolveLocalSttProvider(settings);
    const useDeviceStt = sttProvider === 'device';
    const useSherpaStt = sttProvider === 'local_neural';
    if (useDeviceStt) {
      deviceSttController.clearHandsFreeSession();
    }

    if (useSherpaStt) {
      sherpaSttController.clearHandsFreeSession();
    }

    inFlight = finishLocalVoiceInputTurn(sessionId, sttProvider).finally(() => {
      inFlight = null;
    });
    await inFlight;
  }
}

export async function stopLocalVoiceSession(): Promise<void> {
  const current = getLocalVoiceState();
  if (!current.sessionId) return;

  playbackController.interrupt();

  const activeSessionId = current.sessionId;
  if (pendingTranscription?.sessionId === activeSessionId) pendingTranscription.abort.abort();
  if (activeTurnAbortController && activeTurnAbortSessionId === activeSessionId) {
    try {
      activeTurnAbortController.abort();
    } catch {
      // ignore
    }
    activeTurnAbortController = null;
    activeTurnAbortSessionId = null;
  }

  if (typeof activeSessionId === 'string' && activeSessionId.trim().length > 0) {
    try {
      if (current.status === 'recording') await cancelLocalVoiceRecording();
      else await stopLocalVoiceInput(activeSessionId);
    } catch {
      // ignore
    }

    try {
      await voiceAgentSessions.stop(activeSessionId);
    } catch {
      // ignore
    }
  } else {
    deviceSttController.clearHandsFreeSession();
    sherpaSttController.clearHandsFreeSession();
  }

  patchLocalVoiceState({ status: 'idle', sessionId: null, error: null });
}
