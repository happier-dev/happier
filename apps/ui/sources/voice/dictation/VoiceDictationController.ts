import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { isHostedVoiceStartFailure, type HostedVoiceStartFailure } from '@/voice/minutes/hostedVoiceStartCopy';
import { isHostedVoiceStopCause, type HostedVoiceStopCause } from '@happier-dev/protocol/voice/hostedVoice';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';

import { resolveLocalVoiceDaemonSpeechModels, type UnrecognisedSpeechLanguage } from '@/voice/local/localVoiceSettings';
import { normalizeRecognizedTranscriptText } from '@/voice/transcript/normalizeRecognizedTranscriptText';
import type {
    LocalVoiceCaptureOwner,
    LocalVoiceCaptureProvider,
    StopLocalVoiceCaptureResult,
} from '@/voice/runtime/input/LocalVoiceCaptureOwner';
import {
    refreshVoiceDictationRetryPack,
    resolveVoiceDictationSttCapturePlan,
} from '@/voice/dictation/voiceDictationRuntimeSettings';
import type {
    RecordedAudioTranscriptionRequest,
} from '@/voice/runtime/input/recordedAudioTranscriptionController';
import {
    MissingBundledSpeechCredentialError,
    resolveRecordedAudioTranscriptionFailureReason,
} from '@/voice/runtime/input/recordedAudioTranscriptionController';
import {
    createRecordedAudioArtifactCleanup,
    type RecordedAudioArtifactCleanup,
    type RecordedAudioArtifactCleanupResult,
} from '@/voice/runtime/input/recordedAudioArtifactCleanup';
import { VoiceCaptureBusyError } from '@/voice/runtime/input/VoiceCaptureAdmissionController';
import type {
    VoiceMachineErrorKind,
} from '@/voice/runtime/machine/voiceConversationRuntimeTypes';
import type {
    VoiceAudioSessionCoordinator,
    VoiceAudioSessionPlatformEvent,
} from '@happier-dev/audio-stream-native';

export const VOICE_DICTATION_LIMITS = Object.freeze({
    // This is the smallest current recorded-audio carrier ceiling: both bundled
    // speech and OpenAI-compatible daemon uploads reject payloads above 8 MiB.
    recordedAudioBytes: 8 * 1024 * 1024,
});

const TRANSCRIPTION_CANCELLED = Symbol('voice_dictation_transcription_cancelled');

export type VoiceDictationFailureReason =
    | 'capture_failed'
    | 'speech_recognition_unavailable'
    | 'mic_ended'
    | 'mic_permission_revoked'
    | 'provider_unavailable'
    | 'model_incompatible'
    | 'stt_language_unavailable'
    | 'runtime_unavailable'
    | HostedVoiceStopCause
    | HostedVoiceStartFailure
    | 'too_many_sessions'
    | typeof SERVER_UNREACHABLE_ERROR_CODE
    | 'transcription_credentials_required'
    | 'transcription_machine_unavailable'
    | 'speech_endpoint_unreachable'
    | 'transcription_model_not_installed'
    | 'transcription_transfer_failed'
    | 'transcription_failed'
    | 'recorded_audio_size_unavailable'
    | 'recorded_audio_limit_exceeded';

export type VoiceDictationFailure = Readonly<{
    id: number;
    sessionId: string;
    kind: VoiceMachineErrorKind;
    reason: VoiceDictationFailureReason;
    /** With `stt_language_unavailable`: what the chosen speech model can't recognise. */
    unrecognisedSpeechLanguage?: UnrecognisedSpeechLanguage;
    /** Present while a failed recording is retained; true once capture teardown settles. */
    canRetry?: boolean;
}>;

export type VoiceDictationCaptureError = Readonly<{
    controlSessionId: string;
    kind: VoiceMachineErrorKind;
    reason: string;
    /** The capture owner still holds what was said, so it can be sent again. */
    recordingKept?: boolean;
}>;

export type VoiceDictationSnapshot = Readonly<{
    sessionId: string | null;
    status: 'idle' | 'starting' | 'listening' | 'transcribing';
    failure?: VoiceDictationFailure;
}>;

function resolveDictationCaptureFailure(
    error: Pick<VoiceDictationCaptureError, 'kind' | 'reason'>,
): Pick<VoiceDictationFailure, 'kind' | 'reason'> {
    let reason: VoiceDictationFailureReason = 'capture_failed';
    if (isHostedVoiceStopCause(error.reason) || isHostedVoiceStartFailure(error.reason)
        || error.reason === 'too_many_sessions'
        || error.reason === SERVER_UNREACHABLE_ERROR_CODE || error.reason === 'model_incompatible'
        || error.reason === 'runtime_unavailable' || error.reason === 'stt_language_unavailable'
        || error.reason === 'transcription_failed' || error.reason === 'recorded_audio_limit_exceeded') {
        reason = error.reason;
    } else if (error.kind === 'mic_ended' || error.kind === 'mic_permission_revoked'
        || error.kind === 'speech_recognition_unavailable') {
        reason = error.kind;
    } else if (error.kind === 'transport_disconnect') {
        reason = 'transcription_transfer_failed';
    } else if (error.kind === 'provider_error') {
        reason = 'provider_unavailable';
    }
    return { kind: error.kind, reason };
}

function resolveDictationTranscriptionFailureReason(
    error: unknown,
): VoiceDictationFailureReason {
    const reason = error instanceof MissingBundledSpeechCredentialError
        ? 'stt_credential_unavailable'
        : resolveRecordedAudioTranscriptionFailureReason(error);
    switch (reason) {
        case 'stt_feature_disabled':
        case 'stt_provider_unavailable':
            return 'provider_unavailable';
        case 'stt_credential_unavailable':
            return 'transcription_credentials_required';
        case 'stt_machine_unavailable':
        case 'stt_machine_offline':
        case 'stt_target_unavailable':
        case 'stt_machine_unreachable':
        case 'stt_runtime_unavailable':
            return 'transcription_machine_unavailable';
        case 'stt_speech_endpoint_unreachable':
            return 'speech_endpoint_unreachable';
        case 'stt_model_not_installed':
            return 'transcription_model_not_installed';
        case 'stt_transfer_failed':
            return 'transcription_transfer_failed';
        case 'stt_language_unavailable':
        case SERVER_UNREACHABLE_ERROR_CODE:
            return reason;
        default:
            return 'transcription_failed';
    }
}

/** The language this attempt's model on the computer can't recognise, from the same choice its transcription makes. */
function readUnrecognisedDictationLanguage(
    attempt: Pick<ActiveDictation, 'provider' | 'settings'>,
): UnrecognisedSpeechLanguage | null {
    return attempt.provider === 'hosted' ? null : resolveLocalVoiceDaemonSpeechModels(attempt.settings.voice, {
        recognition: true, synthesis: false, capturePurpose: 'dictation',
    }).unrecognisedSpeechLanguage;
}

type VoiceDictationCompletion = Readonly<{
    kind: 'completed';
    text: string | null;
    cleanupFailure?: VoiceDictationCleanupFailure;
}>;

export type VoiceDictationToggleResult =
    | Readonly<{ kind: 'started' }>
    | VoiceDictationCompletion
    | Readonly<{ kind: 'cancelled' }>;

export type VoiceDictationDelivery = (completion: VoiceDictationCompletion) => boolean;
export type VoiceDictationMountedDelivery = (completion: VoiceDictationCompletion) =>
    boolean | ((signal: AbortSignal) => Promise<boolean>);

export type VoiceDictationTarget = Readonly<{
    /** Exact live capture/control owner. This need not be a Session. */
    controlId: string;
    /** Real Session routing context when one exists; never a fabricated substitute. */
    transcriptionSessionId: string | null;
}>;

type DictationCaptureProvider = LocalVoiceCaptureProvider | 'hosted';
export type DictationCaptureOwner = Readonly<{
    startCapture(args: Omit<Parameters<LocalVoiceCaptureOwner['startCapture']>[0], 'provider'> & Readonly<{
        provider: DictationCaptureProvider;
        transcriptionSessionId?: string | null;
    }>): Promise<void>;
    stopCapture(args: { sessionId: string; provider: DictationCaptureProvider; capturePurpose: 'dictation' }): Promise<
        StopLocalVoiceCaptureResult | Readonly<{ provider: 'hosted'; text: string | null }>
    >;
    stopSession: (sessionId?: string | null, options?: Readonly<{ preserveRecording?: boolean }>) => Promise<void>;
}>;

type ActiveDictation = {
    generation: number;
    sessionId: string;
    transcriptionSessionId: string | null;
    provider: DictationCaptureProvider;
    executionMachineId: string | null;
    settings: ReturnType<typeof resolveVoiceDictationSttCapturePlan>['runtimeSettings'];
    abortController: AbortController;
    phase: 'starting' | 'listening' | 'transcribing';
    cancelled: boolean;
    failed: boolean;
    retryableRecording: boolean;
    finishPromise: Promise<VoiceDictationToggleResult> | null;
    stopCapturePromise: Promise<Awaited<ReturnType<DictationCaptureOwner['stopCapture']>>> | null;
    stopCaptureSettled: boolean;
    stopSessionPromise: Promise<void> | null;
    recordedAudioCleanup: RecordedAudioArtifactCleanup;
    artifactCleanupPromise: Promise<RecordedAudioArtifactCleanupResult> | null;
    cleanupPromise: Promise<void> | null;
};

type VoiceDictationCleanupFailure = Readonly<{
    errorCode?: string;
    failureCause?: ActionFailureCauseV1;
    providerError?: ProviderErrorV1;
}>;

export type VoiceDictationCleanupResult = string | VoiceDictationCleanupFailure | null;

export type FinalizedDictationCleanup = (input: Readonly<{
    text: string;
    sessionId: string | null;
    executionMachineId: string | null;
    signal: AbortSignal;
    invocation?: ActionExecutorContext;
}>) => Promise<VoiceDictationCleanupResult> | null;

export type VoiceDictationController = Readonly<{
    cancel: (sessionId?: string | null) => Promise<void>;
    attachComposer: (sessionId: string, deliver: VoiceDictationMountedDelivery, handBack?: VoiceDictationDelivery) => () => void;
    releaseComposer: (sessionId: string) => Promise<void>;
    suspendComposer: (sessionId: string) => Promise<void>;
    discard: (sessionId: string) => Promise<void>;
    retry: (sessionId: string, invocation?: ActionExecutorContext) => Promise<VoiceDictationToggleResult>;
    dismissFailure: (failureId: number) => void;
    getSnapshot: () => VoiceDictationSnapshot;
    getPartialTranscript: (sessionId: string) => string | null;
    subscribePartialTranscript: (sessionId: string, listener: () => void) => () => void;
    reportPartialTranscript: (partial: Readonly<{ controlSessionId: string; transcript: string }>) => void;
    reportCaptureError: (error: VoiceDictationCaptureError) => void;
    subscribe: (listener: () => void) => () => void;
    toggle: (
        target: string | VoiceDictationTarget,
        invocation?: ActionExecutorContext,
        canStartAfterHandoff?: () => boolean,
    ) => Promise<VoiceDictationToggleResult>;
}>;

export function createVoiceDictationController(deps: Readonly<{
    captureOwner: DictationCaptureOwner;
    captureAccountLifetime?: () => ServerAccountScopeLifetime | null;
    getSettings: () => any;
    nativeAudioSessionCoordinator?: VoiceAudioSessionCoordinator | null;
    resolveExecutionMachineId?: () => string | null;
    cleanupFinalizedText?: FinalizedDictationCleanup;
    transcribeRecordedAudio: (
        params: RecordedAudioTranscriptionRequest,
    ) => Promise<string | null>;
    measureRecordedAudioBytes: (uri: string) => Promise<number | null>;
    deleteRecordedAudio: (uri: string) => Promise<void>;
}>): VoiceDictationController {
    const listeners = new Set<() => void>();
    const partialListeners = new Map<string, Set<() => void>>();
    let partialSessionId: string | null = null;
    let partialTranscript: string | null = null;
    let snapshot: VoiceDictationSnapshot = {
        sessionId: null,
        status: 'idle',
    };
    let active: ActiveDictation | null = null;
    let latestAttemptGeneration = 0;
    let nextFailureId = 1;
    let nativeLifecycleWork = Promise.resolve();
    const composers = new Map<string, { deliver?: VoiceDictationMountedDelivery; handBack?: VoiceDictationDelivery; pendingText?: string }>();
    let accountRetirement: ReturnType<ServerAccountScopeLifetime['onRetire']> | null = null;

    const publish = (next: VoiceDictationSnapshot): void => {
        if (partialSessionId !== null && (next.status === 'idle' || next.sessionId !== partialSessionId)) {
            const previousSessionId = partialSessionId;
            partialSessionId = null;
            partialTranscript = null;
            partialListeners.get(previousSessionId)?.forEach(listener => listener());
        }
        if (
            snapshot.sessionId === next.sessionId
            && snapshot.status === next.status
            && snapshot.failure?.id === next.failure?.id
            && snapshot.failure?.canRetry === next.failure?.canRetry
        ) {
            return;
        }
        snapshot = next;
        listeners.forEach((listener) => listener());
    };

    const stopCapture = (
        attempt: ActiveDictation,
    ): Promise<Awaited<ReturnType<DictationCaptureOwner['stopCapture']>>> => {
        attempt.stopCapturePromise ??= deps.captureOwner.stopCapture({
            sessionId: attempt.sessionId,
            provider: attempt.provider,
            capturePurpose: 'dictation',
        }).then((stopped) => {
            if (stopped.provider === 'recorded_audio') {
                attempt.recordedAudioCleanup.admit(stopped.uri);
            }
            return stopped;
        }).finally(() => {
            attempt.stopCaptureSettled = true;
        });
        return attempt.stopCapturePromise;
    };

    const stopSessionAfterCapture = (
        attempt: ActiveDictation,
        options?: Readonly<{ preserveRecording?: boolean }>,
    ): Promise<void> => {
        attempt.stopSessionPromise ??= Promise.resolve()
            .then(async () => {
                // Terminal capture ownership is independent from artifact
                // finalization. The recorder may yield its URI later; its
                // attempt-local cleanup remains fenced below while the capture
                // owner retires physical input and releases product admission.
                await deps.captureOwner.stopSession(attempt.sessionId, ...(options ? [options] : []));
            })
            .catch(() => {});
        return attempt.stopSessionPromise;
    };

    const cleanupArtifact = (
        attempt: ActiveDictation,
    ): Promise<RecordedAudioArtifactCleanupResult> => {
        attempt.artifactCleanupPromise ??= (async () => {
            await attempt.stopCapturePromise?.catch(() => {});
            return await attempt.recordedAudioCleanup.cleanup();
        })();
        return attempt.artifactCleanupPromise;
    };

    const cleanup = (attempt: ActiveDictation): Promise<void> => {
        if (attempt.phase === 'listening') {
            // Cancellation starts the existing capture-owner stop before the
            // session teardown. Its promise remains attempt-owned, so a late
            // native URI or web Blob is admitted and deleted exactly once.
            void stopCapture(attempt).catch(() => {});
        }
        attempt.cleanupPromise ??= (async () => {
            const artifactCleanup = cleanupArtifact(attempt);
            await stopSessionAfterCapture(attempt);
            if (active !== attempt) return;
            // Release controller ownership before file deletion settles so a
            // slow cleanup never pins a same-session retry. The attempt-local
            // artifact promise still owns exact-once cleanup and may report its
            // bounded failure only while no replacement has become current.
            active = null;
            if (attempt.stopCaptureSettled) {
                const artifactSettled = artifactCleanup.then(cleanupResult => {
                    if (
                        cleanupResult.kind === 'failed'
                        && latestAttemptGeneration === attempt.generation
                        && active === null
                        && !snapshot.failure
                    ) {
                        publish({
                            sessionId: null,
                            status: 'idle',
                            failure: {
                                id: nextFailureId++,
                                sessionId: attempt.sessionId,
                                kind: 'provider_error',
                                reason: 'capture_failed',
                            },
                        });
                    }
                });
                // A retry already waiting for physical teardown must not also
                // wait for the retired recording's independent file deletion.
                if (!attempt.cancelled) await artifactSettled;
            } else {
                void artifactCleanup;
            }
        })();
        return attempt.cleanupPromise;
    };

    const cleanupInBackground = (attempt: ActiveDictation): void => {
        void cleanup(attempt);
    };

    const failAttempt = (
        attempt: ActiveDictation,
        failure: Readonly<{
            kind: VoiceMachineErrorKind;
            reason: VoiceDictationFailureReason;
        }>,
        retainRecording = false,
    ): boolean => {
        if (attempt.cancelled || attempt.failed) return false;
        attempt.failed = true;
        attempt.retryableRecording = retainRecording;
        attempt.abortController.abort();
        if (active === attempt) {
            const unrecognisedSpeechLanguage = failure.reason === 'stt_language_unavailable'
                ? readUnrecognisedDictationLanguage(attempt) : null;
            publish({
                sessionId: null,
                status: 'idle',
                failure: {
                    id: nextFailureId++,
                    sessionId: attempt.sessionId,
                    ...failure,
                    ...(unrecognisedSpeechLanguage ? { unrecognisedSpeechLanguage } : {}),
                    ...(retainRecording ? { canRetry: false } : {}),
                },
            });
        }
        return true;
    };

    /**
     * Release microphone admission, retaining only this attempt's
     * recording and cleanup owner for deliberate Retry or Discard.
     */
    const offerRetry = async (attempt: ActiveDictation): Promise<void> => {
        if (!attempt.retryableRecording || attempt.cancelled) return;
        await stopSessionAfterCapture(attempt, { preserveRecording: true });
        if (active === attempt && attempt.failed && snapshot.failure && snapshot.failure.canRetry !== true
            && snapshot.failure.reason !== 'recorded_audio_limit_exceeded') {
            publish({ sessionId: null, status: 'idle', failure: { ...snapshot.failure, canRetry: true } });
        }
    };

    const startCaptureUntilAbort = (
        attempt: ActiveDictation,
        request: Promise<void>,
    ): Promise<'started' | 'aborted'> => (
        new Promise((resolve, reject) => {
            let settled = false;
            const settle = (result: 'started' | 'aborted'): void => {
                if (settled) return;
                settled = true;
                attempt.abortController.signal.removeEventListener('abort', onAbort);
                resolve(result);
            };
            const onAbort = (): void => {
                settle('aborted');
            };
            attempt.abortController.signal.addEventListener('abort', onAbort, { once: true });
            request.then(
                () => settle('started'),
                (error) => {
                    if (settled) return;
                    settled = true;
                    attempt.abortController.signal.removeEventListener('abort', onAbort);
                    reject(error);
                },
            );
            if (attempt.abortController.signal.aborted) {
                onAbort();
            }
        })
    );

    const transcribeUntilCancelled = <T,>(
        attempt: ActiveDictation,
        request: () => Promise<T>,
    ): Promise<T | typeof TRANSCRIPTION_CANCELLED> => (
        new Promise((resolve, reject) => {
            let settled = false;
            const onAbort = (): void => {
                settle(TRANSCRIPTION_CANCELLED);
            };
            const settle = (
                value: T | typeof TRANSCRIPTION_CANCELLED,
            ): void => {
                if (settled) return;
                settled = true;
                attempt.abortController.signal.removeEventListener('abort', onAbort);
                resolve(value);
            };
            attempt.abortController.signal.addEventListener('abort', onAbort, { once: true });
            request().then(settle, (error) => {
                if (settled) return;
                settled = true;
                attempt.abortController.signal.removeEventListener('abort', onAbort);
                reject(error);
            });
            if (attempt.abortController.signal.aborted) {
                onAbort();
            }
        })
    );

    const finishAttempt = async (
        attempt: ActiveDictation,
        invocation?: ActionExecutorContext,
    ): Promise<VoiceDictationToggleResult> => {
        if (attempt.cancelled || attempt.failed) return { kind: 'cancelled' };
        attempt.phase = 'transcribing';
        publish({
            sessionId: attempt.sessionId,
            status: 'transcribing',
        });
        try {
            const result = await transcribeUntilCancelled(attempt, async () => {
                const stopped = await stopCapture(attempt);
                if (
                    attempt.cancelled
                    || attempt.failed
                    || attempt.abortController.signal.aborted
                ) {
                    return { kind: 'cancelled' } as const;
                }

                let rawText: string | null;
                if (stopped.provider === 'recorded_audio') {
                    if (!stopped.uri) {
                        rawText = null;
                    } else {
                        const sizeBytes = await deps
                            .measureRecordedAudioBytes(stopped.uri)
                            .catch(() => null);
                        if (
                            typeof sizeBytes !== 'number'
                            || !Number.isSafeInteger(sizeBytes)
                            || sizeBytes < 0
                        ) {
                            failAttempt(attempt, {
                                kind: 'provider_error',
                                reason: 'recorded_audio_size_unavailable',
                            }, true);
                            return { kind: 'cancelled' } as const;
                        }
                        if (sizeBytes > VOICE_DICTATION_LIMITS.recordedAudioBytes) {
                            failAttempt(attempt, {
                                kind: 'provider_error',
                                reason: 'recorded_audio_limit_exceeded',
                            }, true);
                            return { kind: 'cancelled' } as const;
                        }
                        try {
                            rawText = await deps.transcribeRecordedAudio({
                                capturePurpose: 'dictation',
                                sessionId: attempt.transcriptionSessionId,
                                uri: stopped.uri,
                                executionMachineId: attempt.executionMachineId,
                                settings: attempt.settings,
                                signal: attempt.abortController.signal,
                            });
                        } catch (error) {
                            failAttempt(attempt, {
                                kind: 'provider_error',
                                reason: resolveDictationTranscriptionFailureReason(error),
                            }, true);
                            return { kind: 'cancelled' } as const;
                        }
                    }
                } else {
                    rawText = stopped.text;
                }
                if (
                    attempt.cancelled
                    || attempt.failed
                    || attempt.abortController.signal.aborted
                ) {
                    return { kind: 'cancelled' } as const;
                }
                const text = normalizeRecognizedTranscriptText(rawText);
                const captureError = stopped.provider === 'device' ? stopped.error : undefined;
                const completed = { kind: 'completed', text, captureError } as const;
                if (text && deps.cleanupFinalizedText) {
                    try {
                        const cleanup = deps.cleanupFinalizedText({ text, sessionId: attempt.transcriptionSessionId,
                            executionMachineId: attempt.executionMachineId, signal: attempt.abortController.signal, invocation });
                        if (cleanup) {
                            void stopSessionAfterCapture(attempt);
                            const cleaned = await cleanup;
                            return cleaned !== null && typeof cleaned !== 'string'
                                ? { ...completed, cleanupFailure: cleaned }
                                : { ...completed, text: cleaned?.trim() || text };
                        }
                    } catch {
                        // The finalized original is still usable if the optional Run fails.
                    }
                }
                return completed;
            });
            if (result === TRANSCRIPTION_CANCELLED) {
                return { kind: 'cancelled' };
            }
            if (
                attempt.cancelled
                || attempt.failed
                || attempt.abortController.signal.aborted
            ) {
                return { kind: 'cancelled' };
            }
            if (result.kind === 'cancelled') return result;
            const { captureError, ...completed } = result;
            if (completed.text) {
                const composer = composers.get(attempt.sessionId) ?? {};
                if (composer.pendingText) {
                    const text = `${composer.pendingText} ${completed.text}`;
                    if (composer.handBack?.({ ...completed, text })) delete composer.pendingText;
                    else composer.pendingText = text;
                } else {
                    const delivery = composer.deliver?.(completed);
                    let accepted = delivery === true;
                    if (typeof delivery === 'function') {
                        void stopSessionAfterCapture(attempt);
                        accepted = await delivery(attempt.abortController.signal);
                        if (!accepted && (attempt.cancelled || attempt.failed || attempt.abortController.signal.aborted)) {
                            return { kind: 'cancelled' };
                        }
                        if (!accepted) accepted = composers.get(attempt.sessionId)?.handBack?.(completed) === true;
                    }
                    if (!accepted) {
                        const current = composers.get(attempt.sessionId) ?? {};
                        current.pendingText = completed.text;
                        composers.set(attempt.sessionId, current);
                        if (typeof delivery === 'function') return { kind: 'cancelled' };
                    }
                }
            }
            if (captureError) failAttempt(attempt, resolveDictationCaptureFailure(captureError));
            return completed;
        } catch (error) {
            if (
                attempt.cancelled
                || attempt.failed
                || attempt.abortController.signal.aborted
            ) {
                return { kind: 'cancelled' };
            }
            throw error;
        } finally {
            if (attempt.retryableRecording && !attempt.cancelled) {
                await offerRetry(attempt);
            } else {
                if ((attempt.failed || attempt.cancelled) && !attempt.stopCaptureSettled) {
                    // A capture provider may still be finalizing a late URI. Its
                    // attempt-owned cleanup retains that URI/session work without
                    // keeping this cancellation result pending indefinitely.
                    cleanupInBackground(attempt);
                } else {
                    await cleanup(attempt);
                }
                if (
                    snapshot.sessionId === attempt.sessionId
                    && snapshot.failure?.sessionId !== attempt.sessionId
                ) {
                    publish({ sessionId: null, status: 'idle' });
                }
            }
        }
    };

    const finish = (attempt: ActiveDictation, invocation?: ActionExecutorContext): Promise<VoiceDictationToggleResult> => {
        attempt.finishPromise ??= Promise.resolve().then(() => finishAttempt(attempt, invocation));
        return attempt.finishPromise;
    };

    const cancel = async (
        sessionId?: string | null,
        options: Readonly<{ awaitTeardown?: boolean }> = {},
    ): Promise<void> => {
        const attempt = active;
        const normalizedSessionId = typeof sessionId === 'string'
            ? sessionId.trim()
            : '';
        if (!attempt) {
            if (
                snapshot.failure
                && (
                    !normalizedSessionId
                    || snapshot.failure.sessionId === normalizedSessionId
                )
            ) {
                publish({ sessionId: null, status: 'idle' });
            }
            return;
        }
        if (normalizedSessionId && normalizedSessionId !== attempt.sessionId) {
            return;
        }
        attempt.cancelled = true;
        attempt.abortController.abort();
        if (active === attempt) {
            publish({ sessionId: null, status: 'idle' });
        }
        // The earlier stop kept the recording for Retry; this one lets it go.
        if (attempt.retryableRecording) attempt.stopSessionPromise = null;
        const cleanupPromise = cleanup(attempt);
        // A listening recorder may take time to finalize its URI. Cancellation
        // remains prompt, while a caller that immediately starts
        // another session waits for the existing admission to release.
        if (
            options.awaitTeardown === true
            || (attempt.phase === 'starting' && attempt.stopCapturePromise === null)
        ) {
            await cleanupPromise;
        }
    };

    const isTerminalNativeLifecycleEvent = (
        event: VoiceAudioSessionPlatformEvent,
    ): boolean => (
        event.kind === 'interruption_began'
        || (event.kind === 'interruption_ended' && !event.shouldResume)
        || (event.kind === 'focus_changed' && event.state === 'lost_permanent')
        || (event.kind === 'lifecycle_changed' && event.state === 'background')
        // The native graph this attempt records through is gone, so the attempt
        // is capturing nothing no matter how healthy it still looks here.
        || event.kind === 'audio_graph_terminal'
    );

    deps.nativeAudioSessionCoordinator?.subscribe((event) => {
        if (!isTerminalNativeLifecycleEvent(event)) return;
        // The coordinator already rejects stale native generations. Retain the
        // exact active attempt so queued cleanup cannot terminate a later retry.
        const attempt = active;
        if (!attempt || attempt.failed) return;
        nativeLifecycleWork = nativeLifecycleWork
            .catch(() => undefined)
            .then(async () => {
                if (active !== attempt || attempt.failed) return;
                await cancel(attempt.sessionId);
            });
    });

    const start = async (
        sessionId: string,
        transcriptionSessionId: string | null,
    ): Promise<VoiceDictationToggleResult> => {
        const {
            plan,
            runtimeSettings: settings,
        } = resolveVoiceDictationSttCapturePlan(deps.getSettings());
        const attempt: ActiveDictation = {
            generation: ++latestAttemptGeneration,
            sessionId,
            transcriptionSessionId,
            provider: plan.provider,
            executionMachineId: deps.resolveExecutionMachineId?.() ?? null,
            settings,
            abortController: new AbortController(),
            phase: 'starting',
            cancelled: false,
            failed: false,
            retryableRecording: false,
            finishPromise: null,
            stopCapturePromise: null,
            stopCaptureSettled: false,
            stopSessionPromise: null,
            recordedAudioCleanup: createRecordedAudioArtifactCleanup(deps.deleteRecordedAudio),
            artifactCleanupPromise: null,
            cleanupPromise: null,
        };
        active = attempt;
        accountRetirement ??= deps.captureAccountLifetime?.()?.onRetire(() => {
            accountRetirement = null;
            for (const [id, composer] of composers) {
                if (composer.deliver) delete composer.pendingText;
                else composers.delete(id);
            }
            void cancel();
        }) ?? null;
        publish({ sessionId, status: 'starting' });
        try {
            // Said before the microphone opens: these words could never be written.
            if (readUnrecognisedDictationLanguage(attempt)) {
                failAttempt(attempt, { kind: 'provider_error', reason: 'stt_language_unavailable' });
                return { kind: 'cancelled' };
            }
            const captureStart = deps.captureOwner.startCapture({
                sessionId,
                provider: plan.provider,
                ...(plan.provider === 'hosted' ? { transcriptionSessionId } : {}),
                capturePurpose: 'dictation',
                handsFree: false,
                ...(plan.localNeuralExecution
                    ? { localNeuralExecution: plan.localNeuralExecution }
                    : {}),
                settings,
                signal: attempt.abortController.signal,
            });
            const startOutcome = await startCaptureUntilAbort(attempt, captureStart);
            if (startOutcome === 'aborted') {
                return { kind: 'cancelled' };
            }
            if (
                attempt.cancelled
                || attempt.failed
                || attempt.abortController.signal.aborted
            ) {
                return { kind: 'cancelled' };
            }
            attempt.phase = 'listening';
            publish({ sessionId, status: 'listening' });
            return { kind: 'started' };
        } catch (error) {
            if (
                attempt.cancelled
                || attempt.failed
                || attempt.abortController.signal.aborted
            ) {
                return { kind: 'cancelled' };
            }
            throw error;
        } finally {
            if (
                attempt.cancelled
                || attempt.failed
                || attempt.abortController.signal.aborted
            ) {
                cleanupInBackground(attempt);
            } else if (snapshot.status === 'starting') {
                await cleanup(attempt);
                if (
                    snapshot.sessionId === attempt.sessionId
                    && snapshot.failure?.sessionId !== attempt.sessionId
                ) {
                    publish({ sessionId: null, status: 'idle' });
                }
            }
        }
    };

    return {
        cancel,
        attachComposer: (sessionId, deliver, handBack = completion => deliver(completion) === true) => {
            const id = sessionId.trim();
            const composer = composers.get(id) ?? {};
            composer.deliver = deliver;
            composer.handBack = handBack;
            composers.set(id, composer);
            const text = composer.pendingText;
            if (text && handBack({ kind: 'completed', text })) delete composer.pendingText;
            return () => {
                if (composer.deliver !== deliver || composer.handBack !== handBack) return;
                delete composer.deliver;
                delete composer.handBack;
                if (!composer.pendingText) composers.delete(id);
            };
        },
        releaseComposer: async (sessionId) => {
            const attempt = active;
            if (!attempt || attempt.sessionId !== sessionId.trim() || attempt.cancelled || attempt.failed) return;
            if (attempt.phase === 'starting') {
                await cancel(sessionId);
            } else if (attempt.phase === 'listening') {
                await finish(attempt).catch(() => {});
            }
        },
        suspendComposer: async (sessionId) => {
            if (active?.sessionId === sessionId.trim() && active.retryableRecording) return;
            await cancel(sessionId);
        },
        discard: (sessionId) => cancel(sessionId, { awaitTeardown: true }),
        retry: async (sessionId, invocation) => {
            const attempt = active;
            if (!attempt || attempt.sessionId !== sessionId.trim() || !attempt.failed || snapshot.failure?.canRetry !== true) {
                return { kind: 'cancelled' };
            }
            if (snapshot.failure.reason === 'transcription_model_not_installed' || snapshot.failure.reason === 'stt_language_unavailable') {
                attempt.settings = refreshVoiceDictationRetryPack(attempt.settings, deps.getSettings());
            }
            attempt.failed = false;
            attempt.retryableRecording = false;
            attempt.finishPromise = null;
            attempt.abortController = new AbortController();
            if (attempt.provider === 'hosted') {
                attempt.stopCapturePromise = null;
                attempt.stopCaptureSettled = false;
                attempt.stopSessionPromise = null;
                publish({ sessionId: attempt.sessionId, status: 'transcribing' });
                try {
                    const startOutcome = await startCaptureUntilAbort(attempt, deps.captureOwner.startCapture({
                        sessionId: attempt.sessionId,
                        provider: 'hosted',
                        transcriptionSessionId: attempt.transcriptionSessionId,
                        capturePurpose: 'dictation',
                        handsFree: false,
                        settings: attempt.settings,
                        signal: attempt.abortController.signal,
                    }));
                    if (startOutcome === 'aborted') {
                        await offerRetry(attempt);
                        return { kind: 'cancelled' };
                    }
                } catch (error) {
                    // A call that started meanwhile has the microphone. The recording waits for the next Retry.
                    failAttempt(attempt, { kind: 'provider_error', reason: 'capture_failed' }, true);
                    await offerRetry(attempt);
                    throw error;
                }
            }
            return await finish(attempt, invocation);
        },
        dismissFailure: (failureId) => {
            // Only Discard releases a recording that can still be retried.
            if (snapshot.failure?.id !== failureId || active?.retryableRecording) return;
            publish({ sessionId: null, status: 'idle' });
        },
        getSnapshot: () => snapshot,
        reportCaptureError: (error) => {
            const attempt = active;
            const sessionId = error.controlSessionId.trim();
            if (!attempt || !sessionId || attempt.sessionId !== sessionId) {
                return;
            }
            if (!failAttempt(attempt, resolveDictationCaptureFailure(error), error.recordingKept)) return;
            void (error.recordingKept ? offerRetry(attempt) : cleanup(attempt));
        },
        getPartialTranscript: sessionId => partialSessionId === sessionId ? partialTranscript : null,
        subscribePartialTranscript: (sessionId, listener) => {
            const subscribers = partialListeners.get(sessionId) ?? new Set<() => void>();
            partialListeners.set(sessionId, subscribers);
            subscribers.add(listener);
            return () => {
                subscribers.delete(listener);
                if (subscribers.size === 0) partialListeners.delete(sessionId);
            };
        },
        reportPartialTranscript: ({ controlSessionId, transcript }) => {
            if (!active || active.sessionId !== controlSessionId || active.cancelled || active.failed) return;
            const text = normalizeRecognizedTranscriptText(transcript);
            if (partialSessionId === controlSessionId && partialTranscript === text) return;
            partialSessionId = controlSessionId;
            partialTranscript = text;
            partialListeners.get(controlSessionId)?.forEach(listener => listener());
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        toggle: async (requestedTarget, invocation, canStartAfterHandoff) => {
            const sessionId = (typeof requestedTarget === 'string'
                ? requestedTarget
                : requestedTarget.controlId).trim();
            const transcriptionSessionId = typeof requestedTarget === 'string'
                ? sessionId
                : requestedTarget.transcriptionSessionId?.trim() || null;
            if (!sessionId) {
                throw new Error('dictation_session_required');
            }
            const attempt = active;
            if (!attempt) {
                return await start(sessionId, transcriptionSessionId);
            }
            const startAfterTeardown = async (): Promise<VoiceDictationToggleResult> => {
                // Another waiter can claim the released controller before this one resumes.
                if (active !== null || canStartAfterHandoff?.() === false) return { kind: 'cancelled' };
                return await start(sessionId, transcriptionSessionId);
            };
            if (attempt.cancelled) {
                // Cancellation is intentionally prompt while a
                // recorder finalizes. A deliberate retry must instead wait
                // for that same attempt-owned teardown before reacquiring the
                // capture admission.
                await cleanup(attempt);
                return await startAfterTeardown();
            }
            if (attempt.sessionId !== sessionId
                && (attempt.finishPromise || attempt.phase === 'transcribing' || attempt.retryableRecording)) {
                // Finish hands back the microphone and the words before a new field starts.
                await attempt.finishPromise?.catch(() => {});
                if (attempt.cancelled || canStartAfterHandoff?.() === false) return { kind: 'cancelled' };
                if (active === null) return await start(sessionId, transcriptionSessionId);
                if (active !== attempt) return { kind: 'cancelled' };
                throw new VoiceCaptureBusyError('dictation');
            }
            if (attempt.failed) {
                if (!attempt.retryableRecording) cleanupInBackground(attempt);
                return { kind: 'cancelled' };
            }
            if (attempt.sessionId !== sessionId) {
                await cancel(attempt.sessionId, { awaitTeardown: true });
                return await startAfterTeardown();
            }
            if (snapshot.status === 'listening') {
                return await finish(attempt, invocation);
            }
            if (snapshot.status === 'transcribing') {
                await cancel(sessionId, { awaitTeardown: true });
                // Teardown releases capture admission; a concurrent fresh attempt
                // may already own it when this waiter resumes.
                if (active !== null) return { kind: 'cancelled' };
                return await start(sessionId, transcriptionSessionId);
            }
            await cancel(sessionId);
            return { kind: 'cancelled' };
        },
    };
}
