import { isPrivateEntryOpen } from '@/components/ui/forms/privateEntry';
import { normalizeRecognizedTranscriptText } from '@/voice/transcript/normalizeRecognizedTranscriptText';
import {
    createTurnEndpointController,
    type RecordedSpeechPreviewDisposition,
    type TurnEndpointController,
    type TurnEndpointSignal,
} from '@/voice/runtime/input/TurnEndpointController';
import { normalizeTurnEndpointPolicy } from '@/voice/runtime/input/TurnEndpointDetector';
import {
    createNativeVadController,
    type NativeVadController,
} from '@/voice/runtime/input/NativeVadController';
import { VOICE_RUNTIME_DAEMON_STT_PCM_FORMAT } from '@happier-dev/protocol/voice/runtimeConfig';
import { encodeWavPcm16 } from '@/voice/kokoro/audio/encodeWavPcm16';
import { createWebVadController } from '@/voice/runtime/input/WebVadController';
import { VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS } from '@/voice/adapters/local/settings';
import type { createDeviceSttController, DeviceSttController } from '@/voice/input/DeviceSttController';
import type {
    createSherpaStreamingSttController,
    SherpaStreamingSttController,
} from '@/voice/input/SherpaStreamingSttController';
import {
    createDaemonStreamingSttController,
    createDefaultDaemonVoiceInferenceClient,
    type DaemonStreamingSttController,
} from '@/voice/runtime/daemonInference/DaemonStreamingSttController';
import type { CreateMicSessionOptions, MicSession, MicSessionFailure } from '@/voice/runtime/mic/MicSession';
import type { RecordingMicSession } from '@/voice/runtime/mic/NativeMicSession';
import { createLiveMicSession } from '@/voice/runtime/mic/createLiveMicSession';
import {
    createRecordedAudioArtifactCleanup,
    deleteRecordedAudioArtifact,
} from '@/voice/runtime/input/recordedAudioArtifactCleanup';
import {
    createRuntimeTurnPolicyController,
    type RuntimeTurnCaptureProvider,
    type RuntimeTurnPolicyController,
    type RuntimeTurnStatus,
} from '@/voice/runtime/input/createRuntimeTurnPolicyController';
import type { VoiceMachineError, VoiceMachineErrorKind } from '@/voice/runtime/machine/voiceConversationRuntimeTypes';
import type { SttController, SttSink } from '@/voice/input/sttController';
import { presentVoiceCaptureRecovery } from '@/voice/runtime/machine/voiceConversationRuntimeHelpers';
import { isVoiceBargeInEnabled, resolveLocalVoiceAdapterSettings } from '@/voice/local/localVoiceSettings';
import { ensureInterruptionWordSegmentationAvailable } from './segmentInterruptionWords';

type RuntimeCaptureError = Readonly<{
    controlSessionId: string;
    kind: VoiceMachineErrorKind;
    reason: string;
}>;

type RuntimeCapturePartial = Readonly<{
    controlSessionId: string;
    transcript: string;
}>;

type DeviceSttControllerDeps = Parameters<typeof createDeviceSttController>[0];
type SherpaStreamingSttControllerDeps = Parameters<typeof createSherpaStreamingSttController>[0];
type DaemonStreamingSttControllerDeps = Parameters<typeof createDaemonStreamingSttController>[0];
export type LocalNeuralCaptureExecution = 'device' | 'daemon';

export type LocalVoiceCaptureProvider = RuntimeTurnCaptureProvider;

export type StopLocalVoiceCaptureResult =
    | Readonly<{ provider: 'recorded_audio'; uri: string | null }>
    | Readonly<{ provider: 'device' | 'local_neural'; text: string; continueHandsFree: boolean; error?: VoiceMachineError }>;

export type LocalVoiceCaptureOwner = Readonly<{
    /** Whether the session still owns active microphone input. */
    isCaptureActive: (sessionId: string) => boolean;
    getInputDeviceLabel: (sessionId: string) => string | undefined;
    hasRecordedSpeechDetector: (sessionId: string) => boolean;
    finishRecordedSpeech: (sessionId: string) => Promise<void> | undefined;
    resolveManualBargeInAction: (args: Readonly<{
        bargeInEnabled: boolean;
        currentSessionId: string | null;
        currentStatus: RuntimeTurnStatus;
        handsFree: boolean;
        provider: LocalVoiceCaptureProvider;
        requestedSessionId: string;
    }>) => ReturnType<RuntimeTurnPolicyController['resolveManualBargeInAction']>;
    resolveEndpointSignalAction: (args: Readonly<{
        currentSessionId: string | null;
        currentStatus: RuntimeTurnStatus;
        handsFreeEnabled: boolean;
        inFlight: boolean;
        provider: LocalVoiceCaptureProvider;
        signal: TurnEndpointSignal;
    }>) => ReturnType<RuntimeTurnPolicyController['resolveEndpointSignalAction']>;
    isHandsFreeCaptureSession: (args: Readonly<{
        sessionId: string;
        provider: Extract<LocalVoiceCaptureProvider, 'device' | 'local_neural'>;
    }>) => boolean;
    startCapture: (args: Readonly<{
        sessionId: string;
        provider: LocalVoiceCaptureProvider;
        capturePurpose?: 'dictation' | 'conversation';
        handsFree: boolean;
        recordedEndpoint?: 'silence' | 'send';
        localNeuralExecution?: LocalNeuralCaptureExecution;
        settings?: any;
        signal?: AbortSignal;
        callSignal?: AbortSignal;
    }>) => Promise<void>;
    stopCapture: (args: Readonly<{
        sessionId: string;
        provider: LocalVoiceCaptureProvider;
        capturePurpose?: 'dictation' | 'conversation';
    }>) => Promise<StopLocalVoiceCaptureResult>;
    stopEndpointDrivenCapture: (args: Readonly<{
        adaptiveConfig: Parameters<RuntimeTurnPolicyController['resolveStoppedCaptureAction']>[0]['adaptiveConfig'];
        provider: Extract<LocalVoiceCaptureProvider, 'device' | 'local_neural'>;
        sessionId: string;
    }>) => Promise<ReturnType<RuntimeTurnPolicyController['resolveStoppedCaptureAction']>>;
    /** False when capture retires before the platform acknowledges this request. */
    setMuted: (args: Readonly<{
        muted?: boolean;
        sessionId: string;
    }>) => Promise<boolean>;
    clearHandsFree: (args: Readonly<{
        sessionId?: string;
        provider: Extract<LocalVoiceCaptureProvider, 'device' | 'local_neural'>;
    }>) => void;
    stopSession: (sessionId?: string | null, options?: Readonly<{ mode: 'read_aloud' }>) => Promise<void>;
}>;

type LocalVoiceCaptureOwnerDeps = Readonly<{
    onCaptureStarted: (controlSessionId: string) => void;
    onCaptureFailureRetiring?: (controlSessionId: string) => void;
    onCaptureError: (error: RuntimeCaptureError) => void;
    getSettings: () => any;
    onEndpointSignal?: (signal: TurnEndpointSignal) => boolean | void;
    beginRecordedUtterance?: (sessionId: string) => Readonly<{
        finish: (signal: TurnEndpointSignal, recording: Blob) => void;
        beginPreview: () => ((signal: TurnEndpointSignal, recording: Blob) => Promise<RecordedSpeechPreviewDisposition>) | undefined;
    }> | undefined;
    onSpeechActivity?: (sessionId: string) => void;
    onAcousticPause?: (signal: TurnEndpointSignal) => void;
    onSpeechCandidateStart?: (input: Readonly<{
        controlSessionId: string;
        source: Extract<TurnEndpointSignal['source'], 'native_vad' | 'web_vad' | 'device_recognizer'>;
    }>) => boolean | void;
    onSpeechCandidateFalseAlarm?: (input: Readonly<{
        controlSessionId: string;
        source: Extract<TurnEndpointSignal['source'], 'native_vad' | 'web_vad' | 'device_recognizer'>;
    }>) => void;
    /** Changed interim text before the UI projection applies its throttle. */
    onInterimTranscript?: (partial: RuntimeCapturePartial & Readonly<{
        source: TurnEndpointSignal['source'];
    }>) => void;
    /** Interim/committed transcript updates, equality-gated + throttled by the owner. */
    onPartialTranscript?: (partial: RuntimeCapturePartial) => void;
    onPartialTranscriptCleared?: () => void;
    /**
     * Continuous capture amplitude in [0,1] from the live mic, forwarded so the
     * engine can drive the UI-thread level visualizer. Reset to 0 on teardown by
     * the mic owner.
     */
    onLevel?: (level: number) => void;
}>;

type LocalVoiceCaptureOwnerOptions = Readonly<{
    createLiveMicSession?: (options?: Parameters<typeof createLiveMicSession>[0]) => MicSession;
    createRecordingMicSession?: (options: RecordingMicSessionOptions) => RecordingMicSession;
    createDeviceSttController?: (deps: DeviceSttControllerDeps) => DeviceSttController;
    createSherpaSttController?: (deps: SherpaStreamingSttControllerDeps) => SherpaStreamingSttController;
    createDaemonStreamingSttController?: (
        deps: DaemonStreamingSttControllerDeps,
    ) => DaemonStreamingSttController;
    nativeVadController?: NativeVadController;
    runtimeTurnPolicyController?: RuntimeTurnPolicyController;
    /** Unmuted live-capture window after provider startup; no audio within it surfaces `mic_plateau`. */
    micPlateauTimeoutMs?: number;
    /** Minimum spacing between forwarded partial-transcript snapshots. */
    partialThrottleMs?: number;
    /** Maximum time terminal teardown may wait for an uncooperative provider operation. */
    terminalAbandonmentMs?: number;
    setTimer?: (task: () => void, waitMs: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
    now?: () => number;
}>;

function createDefaultDeviceSttController(deps: DeviceSttControllerDeps): DeviceSttController {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('../../input/DeviceSttController.ts') as typeof import('../../input/DeviceSttController');
    return mod.createDeviceSttController(deps);
}

function createDefaultSherpaStreamingSttController(
    deps: SherpaStreamingSttControllerDeps,
): SherpaStreamingSttController {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('../../input/SherpaStreamingSttController.ts') as typeof import('../../input/SherpaStreamingSttController');
    return mod.createSherpaStreamingSttController(deps);
}

function createDefaultDaemonStreamingSttController(
    deps: DaemonStreamingSttControllerDeps,
): DaemonStreamingSttController {
    return createDaemonStreamingSttController(deps);
}

type RecordingMicSessionOptions = Pick<CreateMicSessionOptions, 'onFailure'>;

function createDefaultRecordingMicSession(options: RecordingMicSessionOptions): RecordingMicSession {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('../mic/NativeMicSession.ts') as typeof import('../mic/NativeMicSession');
    return mod.createExpoAudioRecordingMicSession(options);
}

export function createLocalVoiceCaptureOwner(
    deps: LocalVoiceCaptureOwnerDeps,
    options: LocalVoiceCaptureOwnerOptions = {},
): LocalVoiceCaptureOwner {
    let liveMicSession: MicSession | null = null;
    let liveMicGeneration = 0;
    let recordingMicSession: RecordingMicSession | null = null;
    type RecordedVad = Readonly<{
        controller: ReturnType<typeof createWebVadController>;
        endpoint: 'silence' | 'send';
    }>;
    let recordedVad: RecordedVad | null = null;
    // The newest start generation using the shared recording session.
    let recordingMicSessionGeneration = 0;
    const unretiredRecordingSessions = new Set<RecordingMicSession>();
    const unretiredSttControllers = new Set<SttController>();
    const pruneRetiredSttControllers = (): void => {
        for (const controller of unretiredSttControllers) {
            if (!controller.hasUnretiredInput()) unretiredSttControllers.delete(controller);
        }
    };
    let activeCaptureSessionId: string | null = null;
    let activeCaptureProvider: LocalVoiceCaptureProvider | null = null;
    let activeCaptureSettings: any | null = null;
    let mutedSessionId: string | null = null;
    let muted = false;
    // Per-capture streaming state (single capture active at a time).
    let activeAbortController: AbortController | null = null;
    let activeCaptureErrored = false;
    let activeCaptureStarted = false;
    let pendingCaptureStart: Promise<void> | null = null;
    let pendingFailureCleanup: Promise<void> | null = null;
    let captureLifecycleGeneration = 0;
    const retiredMicSessions = new WeakMap<object, Promise<void>>();
    let micPlateauTimer: ReturnType<typeof setTimeout> | null = null;
    let armActiveMicPlateauWatchdog: (() => void) | null = null;
    let latestPartialTranscript: string | null = null;
    let lastPublishedPartial: string | null = null;
    let lastPartialAt = 0;
    let nativeVadController: NativeVadController | null = options.nativeVadController ?? null;
    const normalizeSessionId = (sessionId: string | null | undefined): string | null =>
        typeof sessionId === 'string' && sessionId.trim().length > 0
            ? sessionId.trim()
            : null;
    const setTimer = options.setTimer ?? ((task, waitMs) => setTimeout(task, waitMs));
    const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
    const now = options.now ?? (() => Date.now());
    const micPlateauTimeoutMs = typeof options.micPlateauTimeoutMs === 'number' && options.micPlateauTimeoutMs >= 0
        ? options.micPlateauTimeoutMs
        : 8_000;
    const partialThrottleMs = typeof options.partialThrottleMs === 'number' && options.partialThrottleMs >= 0
        ? options.partialThrottleMs
        : 150;
    const terminalAbandonmentMs = typeof options.terminalAbandonmentMs === 'number' && options.terminalAbandonmentMs >= 0
        ? options.terminalAbandonmentMs
        : 1_000;
    const runtimeTurnPolicyController =
        options.runtimeTurnPolicyController
        ?? createRuntimeTurnPolicyController();
    const getCaptureSettings = (): any =>
        activeCaptureSettings ?? deps.getSettings();
    const clearMicPlateauWatchdog = (): void => {
        if (micPlateauTimer !== null) {
            clearTimer(micPlateauTimer);
            micPlateauTimer = null;
        }
    };
    const teardownMicSessionOnce = (session: MicSession | RecordingMicSession, finalize?: () => Promise<void>): Promise<void> => {
        const existing = retiredMicSessions.get(session);
        if (existing) return existing;
        const teardown = (async () => {
            if (finalize) await finalize();
            await session.teardown().catch(() => {});
            if ('hasUnretiredRecording' in session && !session.hasUnretiredRecording()) {
                unretiredRecordingSessions.delete(session);
            }
        })();
        retiredMicSessions.set(session, teardown);
        return teardown;
    };
    const waitUntilTerminalBound = async (
        work: Promise<unknown> | null,
        deadlineAt = now() + terminalAbandonmentMs,
    ): Promise<boolean> => {
        if (!work) return true;
        const remainingMs = deadlineAt - now();
        if (remainingMs <= 0) {
            void work.catch(() => {});
            return false;
        }
        return await new Promise<boolean>((resolve) => {
            let settled = false;
            let timer!: ReturnType<typeof setTimeout>;
            const settle = (value: boolean): void => {
                if (settled) return;
                settled = true;
                clearTimer(timer);
                resolve(value);
            };
            timer = setTimer(() => settle(false), remainingMs);
            void work.then(() => settle(true), () => settle(true));
        });
    };
    // Single owner-side handler for any failure of the active capture source:
    // tears the capture down and surfaces a typed, recoverable error. Used by
    // both the live-mic failure callback and the silent-capture watchdog so the
    // failure is bound to the actual capture source, not an unused stream.
    const waitForPendingFailureCleanup = async (): Promise<void> => {
        const cleanup = pendingFailureCleanup;
        if (cleanup) {
            await cleanup.catch(() => {});
        }
    };
    const clearPartialTranscript = (): void => {
        latestPartialTranscript = null;
        if (lastPublishedPartial === null) return;
        lastPublishedPartial = null;
        deps.onPartialTranscriptCleared?.();
    };
    const failActiveCapture = (failure: MicSessionFailure): Promise<void> => {
        const activeSessionId = activeCaptureSessionId;
        const activeProvider = activeCaptureProvider;
        if (!activeSessionId || !activeProvider) {
            return Promise.resolve();
        }

        clearMicPlateauWatchdog();
        activeCaptureErrored = true;
        activeCaptureStarted = false;
        clearPartialTranscript();
        activeCaptureSessionId = null;
        activeCaptureProvider = null;
        activeCaptureSettings = null;
        const failedCaptureAbortController = activeAbortController;
        activeAbortController = null;
        // Abort can synchronously tear down the detector and report a false alarm.
        deps.onCaptureFailureRetiring?.(activeSessionId);
        failedCaptureAbortController?.abort();
        if (activeProvider !== 'recorded_audio') {
            runtimeTurnPolicyController.clearHandsFreeCaptureSession({
                provider: activeProvider,
                sessionId: activeSessionId,
            });
        }

        const activeLiveMicSession = liveMicSession;
        const detector = recordedVad;
        recordedVad = null;
        const failedRecordingMicSession = activeProvider === 'recorded_audio' ? recordingMicSession : null;
        if (failedRecordingMicSession) recordingMicSession = null;
        const failedLocalNeuralExecution = activeLocalNeuralExecution;
        const cleanup = (async () => {
            // Physical input is local custody. Never retain it behind an STT
            // acknowledgement, including failure retirement.
            if (activeLiveMicSession) {
                await teardownMicSessionOnce(activeLiveMicSession);
            }
            await detector?.controller.stopSession();
            if (failedRecordingMicSession) await teardownMicSessionOnce(failedRecordingMicSession);
            if (liveMicSession === activeLiveMicSession) liveMicSession = null;
            if (activeProvider === 'local_neural' && nativeVadController) {
                await nativeVadController.stopSession(activeSessionId).catch(() => {});
            }
            if (activeProvider === 'device' && deviceSttController) {
                await deviceSttController.stop().catch(() => {});
            }
            if (activeProvider === 'local_neural') {
                const controller = failedLocalNeuralExecution === 'daemon'
                    ? daemonStreamingSttController
                    : sherpaSttController;
                await controller?.stop().catch(() => {});
            }
            const error: RuntimeCaptureError = {
                controlSessionId: activeSessionId,
                kind: failure.kind,
                reason: failure.reason,
            };
            Object.defineProperty(error, 'cause', { value: failure, enumerable: false });
            deps.onCaptureError(error);
        })();
        pendingFailureCleanup = cleanup;
        void cleanup.finally(() => {
            if (pendingFailureCleanup === cleanup) {
                pendingFailureCleanup = null;
            }
        }).catch(() => {});
        return cleanup;
    };
    const handleLiveMicFailure = (failure: MicSessionFailure): void => {
        void failActiveCapture(failure);
    };
    // Single mic-release path for a FAILED endpoint-driven capture startup. The
    // mic is activated (`ensureActive`) before the STT recognizer/stream setup, so
    // any startup failure — a thrown error OR a silent `sink.onError` — must
    // release the live mic + clear hands-free ownership so nothing leaks. Safe to
    // call when no mic is active (idempotent best-effort teardown).
    const releaseLiveMicAfterFailedStartup = async (
        sessionId: string,
        provider: Extract<LocalVoiceCaptureProvider, 'device' | 'local_neural'>,
        capturedMicSession?: MicSession,
    ): Promise<void> => {
        clearMicPlateauWatchdog();
        runtimeTurnPolicyController.clearHandsFreeCaptureSession({ provider, sessionId });
        if (activeCaptureSessionId === sessionId && activeCaptureProvider === provider) {
            clearPartialTranscript();
            activeCaptureSessionId = null;
            activeCaptureProvider = null;
            activeCaptureSettings = null;
        }
        const activeLiveMicSession = capturedMicSession ?? liveMicSession;
        if (activeLiveMicSession) {
            await teardownMicSessionOnce(activeLiveMicSession);
        }
        if (liveMicSession === activeLiveMicSession) liveMicSession = null;
        await waitForPendingFailureCleanup();
        if (provider === 'local_neural' && nativeVadController) {
            await nativeVadController.stopSession(sessionId).catch(() => {});
        }
    };
    const forwardEndpointSignal = (signal: TurnEndpointSignal): boolean | void => {
        // Correlate the controller's internal capture key to the live control
        // session before forwarding; also clears the watchdog (audio was heard).
        clearMicPlateauWatchdog();
        const controlSessionId = activeCaptureSessionId ?? signal.sessionId;
        return deps.onEndpointSignal?.({ ...signal, sessionId: controlSessionId });
    };
    const forwardSpeechCandidateStart = (input: Readonly<{
        sessionId: string;
        source: 'native_vad' | 'web_vad' | 'device_recognizer';
    }>): boolean | void => {
        return deps.onSpeechCandidateStart?.({
            controlSessionId: activeCaptureSessionId ?? input.sessionId,
            source: input.source,
        });
    };
    const forwardSpeechCandidateFalseAlarm = (input: Readonly<{
        sessionId: string;
        source: 'native_vad' | 'web_vad' | 'device_recognizer';
    }>): void => {
        deps.onSpeechCandidateFalseAlarm?.({
            controlSessionId: activeCaptureSessionId ?? input.sessionId,
            source: input.source,
        });
    };
    const emitThrottledPartial = (controlSessionId: string, transcript: string, flush: boolean): void => {
        if (isPrivateEntryOpen()) return;
        const trimmed = normalizeRecognizedTranscriptText(transcript) ?? '';
        if (trimmed.length === 0) {
            return;
        }
        const changed = latestPartialTranscript !== trimmed;
        latestPartialTranscript = trimmed;
        if (!flush && changed) {
            const source = activeCaptureProvider === 'device' ? 'device_recognizer'
                : activeLocalNeuralExecution === 'daemon' ? 'daemon_stream' : 'native_stream';
            deps.onInterimTranscript?.({ controlSessionId, transcript: trimmed, source });
        }
        if (!deps.onPartialTranscript) {
            return;
        }
        // Equality-gated: skip identical snapshots regardless of cadence.
        if (trimmed === lastPublishedPartial) {
            return;
        }
        const timestamp = now();
        // Throttled: interim snapshots are spaced; committed text flushes immediately.
        if (!flush && lastPublishedPartial !== null && timestamp - lastPartialAt < partialThrottleMs) {
            return;
        }
        lastPublishedPartial = trimmed;
        lastPartialAt = timestamp;
        deps.onPartialTranscript({ controlSessionId, transcript: trimmed });
    };
    const beginSttCapture = (
        controlSessionId: string,
        externalSignal?: AbortSignal,
        capturePurpose?: 'dictation' | 'conversation',
    ): Readonly<{
        armMicPlateauWatchdog: () => void;
        sink: SttSink;
        signal: AbortSignal;
        unlinkExternalAbort: () => void;
    }> => {
        clearMicPlateauWatchdog();
        clearPartialTranscript();
        let audioStarted = false;
        const abortController = new AbortController();
        activeAbortController = abortController;
        let unlinkExternalAbort = (): void => {};
        if (externalSignal) {
            const abortFromExternalSignal = (): void => {
                abortController.abort();
            };
            if (externalSignal.aborted) {
                abortFromExternalSignal();
            } else {
                externalSignal.addEventListener('abort', abortFromExternalSignal, { once: true });
                unlinkExternalAbort = () => {
                    externalSignal.removeEventListener('abort', abortFromExternalSignal);
                };
            }
        }
        const armMicPlateauWatchdog = (): void => {
            // Admission can legitimately outlive the silent-audio window (for
            // example, while a daemon stream negotiates its route). Start this
            // source-health timer only once the provider owns a live capture.
            if (
                audioStarted
                || !activeCaptureStarted
                || activeCaptureErrored
                || activeAbortController !== abortController
                || abortController.signal.aborted
                || (mutedSessionId === controlSessionId && muted)
            ) {
                return;
            }
            clearMicPlateauWatchdog();
            micPlateauTimer = setTimer(() => {
                micPlateauTimer = null;
                if (
                    activeCaptureSessionId !== controlSessionId
                    || activeAbortController !== abortController
                    || !activeCaptureStarted
                    || activeCaptureErrored
                    || abortController.signal.aborted
                    || (mutedSessionId === controlSessionId && muted)
                ) {
                    return;
                }
                void failActiveCapture({ kind: 'mic_plateau', reason: 'mic_audio_plateau' });
            }, micPlateauTimeoutMs);
        };
        armActiveMicPlateauWatchdog = armMicPlateauWatchdog;
        const sink: SttSink = {
            ...(capturePurpose === 'conversation' ? { onCaptureRecovery: (state) => {
                if (activeAbortController !== abortController || abortController.signal.aborted) return;
                if (state === 'reconnecting') {
                    clearMicPlateauWatchdog();
                    clearPartialTranscript();
                    audioStarted = false;
                } else if (state === 'recovered') {
                    armMicPlateauWatchdog();
                }
                if (state !== 'recovered') {
                    // Release the current track or any pending replacement acquisition.
                    // The same mic session can acquire again on capture start.
                    void liveMicSession?.teardown().catch(() => {});
                }
                presentVoiceCaptureRecovery(controlSessionId, state);
            } } satisfies Pick<SttSink, 'onCaptureRecovery'> : {}),
            onAudioStarted: () => {
                audioStarted = true;
                clearMicPlateauWatchdog();
            },
            onPartial: (text) => {
                if (activeAbortController === abortController && !abortController.signal.aborted) {
                    emitThrottledPartial(controlSessionId, text, false);
                }
            },
            onFinal: (text) => {
                if (activeAbortController === abortController && !abortController.signal.aborted) {
                    emitThrottledPartial(controlSessionId, text, true);
                }
            },
            onEndpoint: () => {
                audioStarted = true;
                clearMicPlateauWatchdog();
            },
            onError: (error) => {
                void failActiveCapture(error);
            },
        };
        return {
            armMicPlateauWatchdog,
            sink,
            signal: abortController.signal,
            unlinkExternalAbort,
        };
    };
    const getLiveMicSession = (): MicSession => {
        if (liveMicSession) {
            return liveMicSession;
        }
        const generation = ++liveMicGeneration;
        const micSessionOptions = {
            onFailure: (failure: MicSessionFailure) => {
                if (generation !== liveMicGeneration || !liveMicSession) {
                    return;
                }
                handleLiveMicFailure(failure);
            },
            ...(deps.onLevel ? { onLevel: deps.onLevel } : {}),
        };
        liveMicSession =
            options.createLiveMicSession?.(micSessionOptions)
            ?? createLiveMicSession(micSessionOptions);
        return liveMicSession;
    };
    const getRecordingMicSession = (): RecordingMicSession => {
        if (recordingMicSession) return recordingMicSession;
        const factory = options.createRecordingMicSession ?? createDefaultRecordingMicSession;
        const session = factory({
            onFailure: failure => {
                if (recordingMicSession === session && activeCaptureProvider === 'recorded_audio') {
                    void failActiveCapture(failure);
                }
            },
        });
        recordingMicSession = session;
        unretiredRecordingSessions.add(session);
        return session;
    };
    const createEndpointController = (): TurnEndpointController => createTurnEndpointController({
        onSignal: forwardEndpointSignal,
        shouldAcceptAcousticEndpoint: (source) => source !== 'native_stream'
            || !nativeVadController?.isActiveSession(activeCaptureSessionId),
    });
    // Latest in-flight partial transcript for the active capture, so the acoustic
    // VAD endpoint signal carries the recognized text (and, via duration, lets the
    // downstream barge-in gate evaluate real input) instead of an empty string.
    const getLatestPartialTranscript = (): string | null => latestPartialTranscript;
    const getNativeVadController = (): NativeVadController => {
        nativeVadController ??= createNativeVadController({
            onEndpointSignal: forwardEndpointSignal,
            onSpeechCandidateStart: forwardSpeechCandidateStart,
            onSpeechCandidateFalseAlarm: forwardSpeechCandidateFalseAlarm,
            getLatestPartialTranscript,
        });
        return nativeVadController;
    };
    const resolveHandsFreeTurnEndpointPolicy = () => {
        const adapter = resolveLocalVoiceAdapterSettings(getCaptureSettings()).config;
        return normalizeTurnEndpointPolicy({
            silenceMs:
                adapter?.handsFree?.endpointing?.silenceMs
                ?? VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs,
            minSpeechMs:
                adapter?.handsFree?.endpointing?.minSpeechMs
                ?? VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.minSpeechMs,
        });
    };
    let deviceSttController: DeviceSttController | null = null;
    const getDeviceSttController = (): DeviceSttController => {
        if (!deviceSttController) {
            const endpointController = createEndpointController();
            const deviceDeps: DeviceSttControllerDeps = {
                endpointController,
                getSettings: getCaptureSettings,
                onSpeechCandidateStart: forwardSpeechCandidateStart,
                onSpeechCandidateFalseAlarm: forwardSpeechCandidateFalseAlarm,
                webVadController: createWebVadController({
                    reuseDuringCapture: true,
                    onEndpointSignal: signal => endpointController.signalEndpointDetected({ ...signal, source: 'web_vad' }),
                    onSpeechCandidateStart: forwardSpeechCandidateStart,
                    onSpeechCandidateFalseAlarm: forwardSpeechCandidateFalseAlarm,
                    getLatestPartialTranscript,
                }),
            };
            deviceSttController = options.createDeviceSttController?.(deviceDeps)
                ?? createDefaultDeviceSttController(deviceDeps);
        }
        unretiredSttControllers.add(deviceSttController);
        return deviceSttController;
    };
    let sherpaSttController: SherpaStreamingSttController | null = null;
    let daemonStreamingSttController: DaemonStreamingSttController | null = null;
    let daemonStreamingSttCallClient: Readonly<{
        signal: AbortSignal;
        client: ReturnType<typeof createDefaultDaemonVoiceInferenceClient>;
    }> | null = null;
    let activeLocalNeuralExecution: LocalNeuralCaptureExecution = 'device';
    const getSherpaSttController = (): SherpaStreamingSttController => {
        const sherpaDeps: SherpaStreamingSttControllerDeps = {
            endpointController: createEndpointController(),
            getSettings: getCaptureSettings,
        };
        sherpaSttController ??= options.createSherpaSttController?.(sherpaDeps)
            ?? createDefaultSherpaStreamingSttController(sherpaDeps);
        unretiredSttControllers.add(sherpaSttController);
        return sherpaSttController;
    };
    const getDaemonStreamingSttController = (): DaemonStreamingSttController => {
        if (!daemonStreamingSttController) {
            const endpointController = createTurnEndpointController({
                onSignal: forwardEndpointSignal,
                shouldAcceptAcousticEndpoint: (source) => source !== 'daemon_stream' || !activeCaptureSessionId
                    || !runtimeTurnPolicyController.isHandsFreeCaptureSession({ provider: 'local_neural', sessionId: activeCaptureSessionId })
                    || !detector.isInterruptionSegmentActive(activeCaptureSessionId),
            });
            const detector = createWebVadController({
                reuseDuringCapture: true,
                onEndpointSignal: signal => {
                    if (runtimeTurnPolicyController.isHandsFreeCaptureSession({ provider: 'local_neural', sessionId: signal.sessionId })) {
                        endpointController.signalEndpointDetected({ ...signal, source: 'web_vad' });
                    }
                },
                onSpeechCandidateStart: forwardSpeechCandidateStart,
                onSpeechCandidateFalseAlarm: forwardSpeechCandidateFalseAlarm,
                onSpeechActivity: deps.onSpeechActivity,
                onAcousticPause: signal => deps.onAcousticPause?.(signal),
                getLatestPartialTranscript,
            });
            const daemonDeps: DaemonStreamingSttControllerDeps = {
                endpointController,
                getSettings: getCaptureSettings,
                webVad: {
                    getPolicy: () => isVoiceBargeInEnabled(getCaptureSettings())
                        ? resolveHandsFreeTurnEndpointPolicy()
                        : null,
                    controller: detector,
                },
                createClient: () => ({
                    createStreamingSttSender: (params) => {
                        const signal = params.callSignal;
                        if (!signal) return createDefaultDaemonVoiceInferenceClient().createStreamingSttSender(params);
                        if (daemonStreamingSttCallClient?.signal !== signal) {
                            daemonStreamingSttCallClient = { signal, client: createDefaultDaemonVoiceInferenceClient() };
                        }
                        return daemonStreamingSttCallClient.client.createStreamingSttSender(params);
                    },
                }),
            };
            daemonStreamingSttController = options.createDaemonStreamingSttController?.(daemonDeps)
                ?? createDefaultDaemonStreamingSttController(daemonDeps);
        }
        unretiredSttControllers.add(daemonStreamingSttController);
        return daemonStreamingSttController;
    };
    const getLocalNeuralSttController = (
        execution: LocalNeuralCaptureExecution,
    ): SherpaStreamingSttController | DaemonStreamingSttController => (
        execution === 'daemon'
            ? getDaemonStreamingSttController()
            : getSherpaSttController()
    );
    const isCurrentSttStopAuthority = (args: Readonly<{
        controller: SttController;
        generation: number;
        localNeuralExecution?: LocalNeuralCaptureExecution;
        provider: Extract<LocalVoiceCaptureProvider, 'device' | 'local_neural'>;
        sessionId: string;
    }>): boolean => {
        if (
            captureLifecycleGeneration !== args.generation
            || activeCaptureProvider !== args.provider
            || activeCaptureSessionId !== args.sessionId
        ) {
            return false;
        }
        if (args.provider === 'device') {
            return deviceSttController === args.controller;
        }
        const currentController = args.localNeuralExecution === 'daemon'
            ? daemonStreamingSttController
            : sherpaSttController;
        return currentController === args.controller;
    };
    const stopSttController = async (
        controller: SttController,
        isCurrent: () => boolean,
        capturePurpose?: 'dictation' | 'conversation',
    ): Promise<Readonly<{ finalText: string; failed: boolean; error?: VoiceMachineError }>> => {
        if (isCurrent()) activeCaptureStarted = false;
        const result = await controller.stop();
        if (isCurrent()) clearPartialTranscript();
        if ('error' in result) {
            if (isCurrent()) {
                if (capturePurpose === 'dictation' && result.settledText) {
                    return { finalText: result.settledText, failed: true, error: result.error };
                }
                await failActiveCapture(result.error);
            }
            return { finalText: '', failed: true };
        }
        return { finalText: normalizeRecognizedTranscriptText(result.finalText) ?? '', failed: false };
    };

    const configureHandsFree = (args: Readonly<{
        sessionId: string;
        provider: LocalVoiceCaptureProvider;
        handsFree: boolean;
    }>) => {
        (['device', 'local_neural'] as const).forEach((provider) => {
            runtimeTurnPolicyController.setHandsFreeCaptureSession({
                provider,
                sessionId: args.provider === provider && args.handsFree ? args.sessionId : null,
            });
        });
    };

    const startNativeVad = (sessionId: string): Promise<boolean> => {
        const endpointPolicy = resolveHandsFreeTurnEndpointPolicy();
        return getNativeVadController().startSession({
            minSpeechMs: endpointPolicy.minSpeechMs,
            redemptionMs: endpointPolicy.silenceMs,
            sessionId,
        });
    };

    const startRecordedVad = async (
        detector: RecordedVad,
        sessionId: string,
        micSession: MicSession,
    ): Promise<boolean> => {
        const policy = resolveHandsFreeTurnEndpointPolicy();
        return detector.controller.startSession({
            minSpeechMs: policy.minSpeechMs,
            redemptionMs: detector.endpoint === 'send' ? null : policy.silenceMs,
            sessionId,
            micSession,
        });
    };

    const syncMutedStateForSession = async (sessionId: string, requestedMuted?: boolean): Promise<void> => {
        const normalizedSessionId = normalizeSessionId(sessionId);
        const nextMuted = isPrivateEntryOpen() || (requestedMuted ?? (normalizedSessionId !== null && mutedSessionId === normalizedSessionId && muted));
        if (activeCaptureProvider === 'recorded_audio' && recordingMicSession) {
            await recordingMicSession.setMuted(nextMuted);
            return;
        }
        await liveMicSession?.setMuted(nextMuted);
        // Muted capture deliberately drops PCM. The mute operation rearms
        // source health after committing an acknowledged Unmute below.
        if (nextMuted) clearMicPlateauWatchdog();
    };

    const stopEndpointDrivenCapture = async (args: Readonly<{
        adaptiveConfig: Parameters<RuntimeTurnPolicyController['resolveStoppedCaptureAction']>[0]['adaptiveConfig'];
        provider: Extract<LocalVoiceCaptureProvider, 'device' | 'local_neural'>;
        sessionId: string;
    }>): Promise<ReturnType<RuntimeTurnPolicyController['resolveStoppedCaptureAction']>> => {
        clearMicPlateauWatchdog();
        const normalizedSessionId = normalizeSessionId(args.sessionId) ?? args.sessionId;
        const generation = captureLifecycleGeneration;
        const continueHandsFree = runtimeTurnPolicyController.isHandsFreeCaptureSession({
            provider: args.provider,
            sessionId: args.sessionId,
        });
        const stopped = await (async () => {
            switch (args.provider) {
                case 'device': {
                    const controller = getDeviceSttController();
                    const { finalText, failed } = await stopSttController(
                        controller,
                        () => isCurrentSttStopAuthority({
                            controller,
                            generation,
                            provider: args.provider,
                            sessionId: normalizedSessionId,
                        }),
                    );
                    return {
                        continueHandsFree: !failed && continueHandsFree,
                        text: finalText,
                    } as const;
                }
                case 'local_neural': {
                    const localNeuralExecution = activeLocalNeuralExecution;
                    const controller = getLocalNeuralSttController(localNeuralExecution);
                    if (nativeVadController) {
                        await nativeVadController.stopSession(args.sessionId).catch(() => {});
                    }
                    const { finalText, failed } = await stopSttController(
                        controller,
                        () => isCurrentSttStopAuthority({
                            controller,
                            generation,
                            localNeuralExecution,
                            provider: args.provider,
                            sessionId: normalizedSessionId,
                        }),
                    );
                    return {
                        continueHandsFree: !failed && continueHandsFree,
                        text: finalText,
                    } as const;
                }
            }
        })();

        return runtimeTurnPolicyController.resolveStoppedCaptureAction({
            adaptiveConfig: args.adaptiveConfig,
            continueHandsFree: stopped.continueHandsFree,
            provider: args.provider,
            sessionId: args.sessionId,
            transcript: stopped.text,
        });
    };

    return {
        isCaptureActive: (sessionId) => activeCaptureStarted
            && activeCaptureSessionId === normalizeSessionId(sessionId)
            && !activeCaptureErrored,
        getInputDeviceLabel: (sessionId) => {
            if (!activeCaptureStarted || activeCaptureErrored || activeCaptureSessionId !== normalizeSessionId(sessionId)) {
                return undefined;
            }
            const mic = liveMicSession ?? recordingMicSession;
            return mic?.getStream()?.getAudioTracks()[0]?.label?.trim() || undefined;
        },
        hasRecordedSpeechDetector: sessionId => recordedVad?.controller.isActiveSession(sessionId) === true,
        finishRecordedSpeech: sessionId => recordedVad?.controller.finishSpeech(sessionId),
        resolveManualBargeInAction: (args) => runtimeTurnPolicyController.resolveManualBargeInAction(args),
        resolveEndpointSignalAction: (args) => runtimeTurnPolicyController.resolveEndpointSignalAction(args),
        isHandsFreeCaptureSession: ({ sessionId, provider }) =>
            runtimeTurnPolicyController.isHandsFreeCaptureSession({ sessionId, provider }),
        startCapture: async ({
            sessionId,
            provider,
            capturePurpose = 'conversation',
            handsFree,
            recordedEndpoint: requestedRecordedEndpoint,
            localNeuralExecution,
            settings,
            signal: externalSignal,
            callSignal,
        }) => {
            const captureGeneration = ++captureLifecycleGeneration;
            let resolveCaptureStart!: () => void;
            const captureStart = new Promise<void>((resolve) => {
                resolveCaptureStart = resolve;
            });
            pendingCaptureStart = captureStart;
            try {
                await waitForPendingFailureCleanup();
                if (
                    capturePurpose === 'conversation'
                    && (handsFree || isVoiceBargeInEnabled(settings ?? deps.getSettings()))
                    && (provider === 'device' || provider === 'local_neural')
                ) {
                    // Endpoint/backchannel and interruption policy need real word boundaries;
                    // refuse setup before acquiring audio on an older binary.
                    ensureInterruptionWordSegmentationAvailable();
                }
                configureHandsFree({ sessionId, provider, handsFree });
                const normalizedSessionId = normalizeSessionId(sessionId) ?? sessionId;
                activeCaptureSessionId = normalizedSessionId;
                activeCaptureProvider = provider;
                activeCaptureSettings = settings ?? null;
                activeCaptureStarted = false;
                activeCaptureErrored = false;
                switch (provider) {
                case 'device': {
                    const micSession = getLiveMicSession();
                    await syncMutedStateForSession(normalizedSessionId);
                    const {
                        armMicPlateauWatchdog,
                        sink,
                        signal,
                        unlinkExternalAbort,
                    } = beginSttCapture(normalizedSessionId, externalSignal);
                    try {
                        await getDeviceSttController().start({
                            capturePurpose,
                            sessionId: normalizedSessionId,
                            micSession,
                            sink,
                            signal,
                        });
                    } catch (error) {
                        unlinkExternalAbort();
                        await releaseLiveMicAfterFailedStartup(normalizedSessionId, provider, micSession);
                        throw error;
                    }
                    unlinkExternalAbort();
                    if (signal.aborted) {
                        await releaseLiveMicAfterFailedStartup(normalizedSessionId, provider, micSession);
                        return;
                    }
                    // A silent startup failure surfaces via `sink.onError`
                    // (activeCaptureErrored) rather than a throw; release the mic too.
                    if (activeCaptureErrored) {
                        await releaseLiveMicAfterFailedStartup(normalizedSessionId, provider, micSession);
                        return;
                    }
                    activeCaptureStarted = true;
                    armMicPlateauWatchdog();
                    deps.onCaptureStarted(normalizedSessionId);
                    return;
                }
                case 'local_neural': {
                    activeLocalNeuralExecution = localNeuralExecution ?? 'device';
                    const micSession = getLiveMicSession();
                    await syncMutedStateForSession(normalizedSessionId);
                    const {
                        armMicPlateauWatchdog,
                        sink,
                        signal,
                        unlinkExternalAbort,
                    } = beginSttCapture(normalizedSessionId, externalSignal, capturePurpose);
                    if (signal.aborted) {
                        unlinkExternalAbort();
                        await releaseLiveMicAfterFailedStartup(normalizedSessionId, provider, micSession);
                        return;
                    }
                    if (activeLocalNeuralExecution === 'device' && handsFree && !micSession.isMuted()) {
                        const nativeVadStart = startNativeVad(normalizedSessionId);
                        const nativeVadSettledBeforeAbort = await new Promise<boolean>((resolve) => {
                            let settled = false;
                            const finish = (value: boolean): void => {
                                if (settled) {
                                    return;
                                }
                                settled = true;
                                signal.removeEventListener('abort', onAbort);
                                resolve(value);
                            };
                            const onAbort = (): void => finish(false);
                            if (signal.aborted) {
                                finish(false);
                                return;
                            }
                            signal.addEventListener('abort', onAbort, { once: true });
                            void nativeVadStart.then(
                                () => finish(true),
                                () => finish(true),
                            );
                        });
                        if (!nativeVadSettledBeforeAbort || signal.aborted) {
                            unlinkExternalAbort();
                            await releaseLiveMicAfterFailedStartup(normalizedSessionId, provider, micSession);
                            return;
                        }
                    } else if (nativeVadController) {
                        await nativeVadController.stopSession().catch(() => {});
                    }
                    try {
                        await getLocalNeuralSttController(activeLocalNeuralExecution).start({ capturePurpose, sessionId: normalizedSessionId, micSession, sink, signal, callSignal });
                        if (activeLocalNeuralExecution === 'daemon' && micSession.isMuted()) {
                            await daemonStreamingSttController?.setMuted(true);
                        }
                    } catch (error) {
                        unlinkExternalAbort();
                        await releaseLiveMicAfterFailedStartup(normalizedSessionId, provider, micSession);
                        throw error;
                    }
                    unlinkExternalAbort();
                    if (signal.aborted) {
                        await releaseLiveMicAfterFailedStartup(normalizedSessionId, provider, micSession);
                        return;
                    }
                    if (activeCaptureErrored) {
                        await releaseLiveMicAfterFailedStartup(normalizedSessionId, provider, micSession);
                        return;
                    }
                    activeCaptureStarted = true;
                    armMicPlateauWatchdog();
                    deps.onCaptureStarted(normalizedSessionId);
                    return;
                }
                default: {
                    if (requestedRecordedEndpoint && deps.beginRecordedUtterance) {
                        const micSession = getLiveMicSession();
                        const controller = createWebVadController({
                            reuseDuringCapture: true,
                            onSpeechCandidateFalseAlarm: forwardSpeechCandidateFalseAlarm,
                            onSpeechActivity: deps.onSpeechActivity,
                            beginSpeechSegment: (sessionId) => {
                                const isCurrent = () => recordedVad === detector && !micSession.isMuted() && !isPrivateEntryOpen();
                                if (!isCurrent()) return;
                                const segment = deps.beginRecordedUtterance?.(sessionId);
                                if (!segment) return;
                                const recording = (samples: Float32Array) => {
                                    const wav = encodeWavPcm16({ samples, sampleRate: VOICE_RUNTIME_DAEMON_STT_PCM_FORMAT.sampleRateHz });
                                    return new Blob([wav], { type: 'audio/wav' });
                                };
                                return {
                                    finish: (signal, samples) => {
                                        if (isCurrent()) segment.finish(signal, recording(samples));
                                    },
                                    beginPreview: () => {
                                        const preview = isCurrent() ? segment.beginPreview() : undefined;
                                        return preview ? (signal, samples) => preview(signal, recording(samples)) : undefined;
                                    },
                                };
                            },
                        });
                        const detector: RecordedVad = { controller, endpoint: requestedRecordedEndpoint };
                        recordedVad = detector;
                        try {
                            await syncMutedStateForSession(normalizedSessionId);
                            if (recordedVad !== detector || externalSignal?.aborted) return;
                            let ready = micSession.isMuted();
                            if (!ready) {
                                await micSession.ensureActive();
                                if (recordedVad !== detector || externalSignal?.aborted) return;
                                ready = micSession.isMuted() || await startRecordedVad(detector, normalizedSessionId, micSession);
                            }
                            if (recordedVad !== detector || externalSignal?.aborted) return;
                            if (ready) {
                                activeCaptureStarted = true;
                                deps.onCaptureStarted(normalizedSessionId);
                                return;
                            }
                            if (requestedRecordedEndpoint === 'silence') throw new Error('web_vad_unavailable');
                        } finally {
                            if (recordedVad === detector && !activeCaptureStarted) {
                                recordedVad = null;
                                liveMicSession = null;
                                await teardownMicSessionOnce(micSession);
                                await controller.stopSession();
                            }
                        }
                        // A missing Silero asset must still leave manual recording available.
                        if (captureGeneration !== captureLifecycleGeneration || externalSignal?.aborted) return;
                    }
                    const micSession = getRecordingMicSession();
                    recordingMicSessionGeneration = captureGeneration;
                    await syncMutedStateForSession(normalizedSessionId);
                    await micSession.beginRecording(externalSignal);
                    if (
                        captureGeneration !== captureLifecycleGeneration
                        || externalSignal?.aborted
                    ) {
                        // A newer rearm reuses this call's recording session; the
                        // superseded start must not retire what that start owns.
                        const adoptedByNewerStart = recordingMicSession === micSession
                            && recordingMicSessionGeneration !== captureGeneration;
                        if (!adoptedByNewerStart) {
                            if (recordingMicSession === micSession) recordingMicSession = null;
                            await teardownMicSessionOnce(micSession);
                        }
                    } else {
                        activeCaptureStarted = !activeCaptureErrored;
                    }
                }
                }
            } finally {
                resolveCaptureStart();
                if (pendingCaptureStart === captureStart) {
                    pendingCaptureStart = null;
                }
                for (const session of unretiredRecordingSessions) {
                    if (!session.hasUnretiredRecording()) unretiredRecordingSessions.delete(session);
                }
                pruneRetiredSttControllers();
            }
        },
        stopCapture: async ({ sessionId, provider, capturePurpose }) => {
            const normalizedSessionId = normalizeSessionId(sessionId) ?? sessionId;
            const generation = captureLifecycleGeneration;
            clearMicPlateauWatchdog();
            switch (provider) {
                case 'device': {
                    const controller = getDeviceSttController();
                    const continueHandsFree = runtimeTurnPolicyController.isHandsFreeCaptureSession({
                        provider,
                        sessionId,
                    });
                    const isCurrent = (): boolean => isCurrentSttStopAuthority({
                        controller,
                        generation,
                        provider,
                        sessionId: normalizedSessionId,
                    });
                    const { finalText, failed, error } = await stopSttController(controller, isCurrent, capturePurpose);
                    if (isCurrent()) {
                        activeCaptureProvider = null;
                        activeCaptureSessionId = null;
                        activeCaptureSettings = null;
                    }
                    return {
                        provider,
                        text: finalText,
                        continueHandsFree: !failed && continueHandsFree,
                        ...(error ? { error } : {}),
                    } as const;
                }
                case 'local_neural': {
                    const localNeuralExecution = activeLocalNeuralExecution;
                    const controller = getLocalNeuralSttController(localNeuralExecution);
                    const continueHandsFree = runtimeTurnPolicyController.isHandsFreeCaptureSession({
                        provider,
                        sessionId,
                    });
                    const isCurrent = (): boolean => isCurrentSttStopAuthority({
                        controller,
                        generation,
                        localNeuralExecution,
                        provider,
                        sessionId: normalizedSessionId,
                    });
                    if (nativeVadController) {
                        await nativeVadController.stopSession(normalizedSessionId).catch(() => {});
                    }
                    const { finalText, failed } = await stopSttController(controller, isCurrent);
                    const text = finalText;
                    if (isCurrent()) {
                        activeCaptureProvider = null;
                        activeCaptureSessionId = null;
                        activeCaptureSettings = null;
                    }
                    return {
                        provider,
                        text,
                        continueHandsFree: !failed && continueHandsFree,
                    } as const;
                }
                default: {
                    const controller = recordingMicSession;
                    const isCurrent = (): boolean => (
                        captureLifecycleGeneration === generation
                        && activeCaptureProvider === provider
                        && activeCaptureSessionId === normalizedSessionId
                        && recordingMicSession === controller
                    );
                    if (isCurrent()) {
                        activeCaptureProvider = null;
                        activeCaptureSessionId = null;
                        activeCaptureSettings = null;
                    }
                    return {
                        provider,
                        uri: controller
                            ? await controller.stopRecording()
                            : null,
                    } as const;
                }
            }
        },
        stopEndpointDrivenCapture,
        setMuted: async ({ muted: requestedMuted, sessionId }) => {
            const normalizedSessionId = normalizeSessionId(sessionId);
            if (!normalizedSessionId) {
                return false;
            }
            const generation = captureLifecycleGeneration;
            const provider = activeCaptureProvider;
            const controller = deviceSttController;
            const wasMuted = mutedSessionId === normalizedSessionId && muted;
            const nextMuted = requestedMuted ?? wasMuted;
            if (activeCaptureSessionId === normalizedSessionId) {
                const isCurrent = (): boolean => (
                    captureLifecycleGeneration === generation
                    && activeCaptureSessionId === normalizedSessionId
                    && activeCaptureProvider === provider
                    && (provider !== 'device' || deviceSttController === controller)
                );
                try {
                    const micWasMuted = liveMicSession?.isMuted() === true;
                    await syncMutedStateForSession(normalizedSessionId, nextMuted);
                    if (!isCurrent()) return false;
                    const effectiveMuted = isPrivateEntryOpen() || nextMuted;
                    if (effectiveMuted) clearPartialTranscript();
                    // Hands-free, only silence finishes a sentence: what Mute broke
                    // off is dropped. Manual input stays buffered until Send.
                    const handsFree = provider !== null && provider !== 'recorded_audio'
                        && runtimeTurnPolicyController.isHandsFreeCaptureSession({ provider, sessionId: normalizedSessionId });
                    if (recordedVad && liveMicSession && micWasMuted !== effectiveMuted) {
                        if (effectiveMuted) await recordedVad.controller.stopSession(normalizedSessionId);
                        else {
                            const detector = recordedVad;
                            const micSession = liveMicSession;
                            await micSession.ensureActive();
                            if (isCurrent() && recordedVad === detector) {
                                if (!await startRecordedVad(detector, normalizedSessionId, micSession) && isCurrent()) {
                                    throw new Error('web_vad_unavailable');
                                }
                            }
                        }
                    } else if (provider === 'device' && controller) {
                        await controller.setMuted(effectiveMuted, handsFree);
                    } else if (provider === 'local_neural' && activeLocalNeuralExecution === 'daemon') {
                        await daemonStreamingSttController?.setMuted(effectiveMuted, handsFree);
                    } else if (provider === 'local_neural' && handsFree && micWasMuted !== effectiveMuted) {
                        // This detector taps the microphone itself and would
                        // otherwise end and send the broken-off sentence.
                        if (effectiveMuted) {
                            await nativeVadController?.stopSession(normalizedSessionId);
                        } else {
                            await sherpaSttController?.discardUtterance();
                            if (isCurrent()) await startNativeVad(normalizedSessionId);
                        }
                    }
                    if (!isCurrent()) return false;
                } catch (error) {
                    if (!isCurrent()) return false;
                    // Preserve acknowledged Mute on rejected Unmute. A rejected
                    // Mute leaves the already closed track off until retirement.
                    if (!nextMuted) await syncMutedStateForSession(normalizedSessionId).catch(() => undefined);
                    throw error;
                }
            }
            // Keep the acknowledged preference while native input is changing;
            // a restart must not inherit an unfinished request from a retired mic.
            if (requestedMuted !== undefined) {
                mutedSessionId = normalizedSessionId;
                muted = requestedMuted;
            }
            if ((wasMuted || requestedMuted === undefined) && !nextMuted && provider !== 'recorded_audio') {
                armActiveMicPlateauWatchdog?.();
            }
            return true;
        },
        clearHandsFree: ({ sessionId, provider }) => {
            runtimeTurnPolicyController.clearHandsFreeCaptureSession({ provider, sessionId });
        },
        stopSession: async (sessionId, options) => {
            const normalizedSessionId = typeof sessionId === 'string' && sessionId.trim().length > 0
                ? sessionId.trim()
                : null;
            const recordingCaptureSessionId = activeCaptureProvider === 'recorded_audio'
                ? activeCaptureSessionId
                : null;
            const retiringSttControllers = options?.mode === 'read_aloud' ? [...unretiredSttControllers] : [];
            const retiringRecordingSessions = [...unretiredRecordingSessions];
            if (options?.mode === 'read_aloud') {
                (['device', 'local_neural'] as const).forEach(provider => {
                    runtimeTurnPolicyController.clearHandsFreeCaptureSession({ provider, sessionId: normalizedSessionId });
                });
            }
            let terminalRecordingCleanupError: unknown;
            let terminalRecordingCleanupFailed = false;
            const terminalDeadlineAt = now() + terminalAbandonmentMs;

            clearMicPlateauWatchdog();
            armActiveMicPlateauWatchdog = null;
            captureLifecycleGeneration += 1;
            clearPartialTranscript();
            const captureStart = pendingCaptureStart;
            if (pendingCaptureStart === captureStart) pendingCaptureStart = null;
            if (activeAbortController) {
                try {
                    activeAbortController.abort();
                } catch {
                    // ignore
                }
                activeAbortController = null;
            }
            const stoppedRecordedVad = recordedVad;
            recordedVad = null;
            const stoppedNativeVadController = nativeVadController;
            const stoppedDeviceSttController = deviceSttController;
            const stoppedSherpaSttController = sherpaSttController;
            const stoppedDaemonStreamingSttController = daemonStreamingSttController;
            const activeRecordingMicSession = recordingMicSession;
            const activeLiveMicSession = liveMicSession;
            recordingMicSession = null;
            liveMicSession = null;
            deviceSttController = null;
            sherpaSttController = null;
            daemonStreamingSttController = null;
            // Readout can abandon a slow controller stop while the call's client
            // remains reusable by a fresh controller. End retires both.
            if (daemonStreamingSttCallClient?.signal.aborted) daemonStreamingSttCallClient = null;
            activeCaptureStarted = false;
            activeCaptureSessionId = null;
            activeCaptureProvider = null;
            activeCaptureSettings = null;

            // Share finalization and teardown when concurrent End calls see a detached recorder.
            const recordingTeardown = options?.mode !== 'read_aloud' && activeRecordingMicSession
                ? teardownMicSessionOnce(activeRecordingMicSession, async () => {
                    if (!recordingCaptureSessionId) return;
                    // End consumes the artifact through the same cleanup owner as stop-and-send.
                    const artifactCleanup = createRecordedAudioArtifactCleanup(deleteRecordedAudioArtifact);
                    try {
                        artifactCleanup.admit(await activeRecordingMicSession.stopRecording());
                    } catch {
                        // `stopRecording` releases its lease in its own finally.
                    }
                    const cleanupResult = await artifactCleanup.cleanup();
                    if (cleanupResult.kind === 'failed') {
                        terminalRecordingCleanupError = cleanupResult.error;
                        terminalRecordingCleanupFailed = true;
                    }
                })
                : null;

            // End releases the owned microphone before joining any pending
            // startup, failure cleanup, recognizer or remote STT teardown.
            if (activeLiveMicSession) {
                await teardownMicSessionOnce(activeLiveMicSession);
            }

            await stoppedRecordedVad?.controller.stopSession();

            // End may abandon startup; strict Read aloud instead joins the
            // recording facades which still own actual pending native resources.
            if (options?.mode !== 'read_aloud') {
                await waitUntilTerminalBound(captureStart, terminalDeadlineAt);
                // Strict retirement can detach a recorder before its physical stop acknowledges.
                // End still owns those recorders, even after losing the active capture slot.
                await waitUntilTerminalBound(Promise.all([
                    waitForPendingFailureCleanup(),
                    ...retiringRecordingSessions
                        .filter(session => session !== activeRecordingMicSession)
                        .map(session => teardownMicSessionOnce(session)),
                ]), terminalDeadlineAt);
            }

            if (stoppedNativeVadController) {
                const retirement = stoppedNativeVadController.stopSession(
                    options?.mode === 'read_aloud' ? undefined : normalizedSessionId,
                    options,
                );
                if (options?.mode === 'read_aloud') await retirement;
                else await waitUntilTerminalBound(retirement, terminalDeadlineAt);
            }
            if (options?.mode === 'read_aloud') {
                await Promise.all([
                    ...retiringSttControllers.map(async controller => {
                        await controller.discardInput();
                        unretiredSttControllers.delete(controller);
                    }),
                    ...retiringRecordingSessions.map(async session => {
                        await session.teardown({ mode: 'read_aloud' });
                        if (!session.hasUnretiredRecording()) unretiredRecordingSessions.delete(session);
                    }),
                ]);
                // Physical input is retired; committed recognition/Agent work
                // and the person's acknowledged call mute remain independent.
                return;
            }
            if (stoppedDeviceSttController) {
                await waitUntilTerminalBound(stoppedDeviceSttController.stop(), terminalDeadlineAt);
            }
            if (stoppedSherpaSttController) {
                await waitUntilTerminalBound(stoppedSherpaSttController.stop(), terminalDeadlineAt);
            }
            if (stoppedDaemonStreamingSttController) {
                await waitUntilTerminalBound(
                    stoppedDaemonStreamingSttController.stop(),
                    terminalDeadlineAt,
                );
            }

            (['device', 'local_neural'] as const).forEach((provider) => {
                runtimeTurnPolicyController.clearHandsFreeCaptureSession({
                    provider,
                    sessionId: normalizedSessionId,
                });
            });


            await recordingTeardown;
            mutedSessionId = null;
            muted = false;
            pruneRetiredSttControllers();

            if (terminalRecordingCleanupFailed) {
                if (recordingCaptureSessionId) {
                    deps.onCaptureError({
                        controlSessionId: recordingCaptureSessionId,
                        kind: 'provider_error',
                        reason: 'recording_cleanup_failed',
                    });
                }
                throw terminalRecordingCleanupError;
            }
        },
    };
}
