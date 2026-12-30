import * as ExpoSpeech from 'expo-speech';
import { projectActionFailureCauseV1, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { acquireVoicePlaybackAudioMode } from '@/voice/runtime/voiceAudioMode';

/**
 * Speak `text` through the on-device speech engine.
 *
 * `onStart` is the transition-to-speaking hook: it fires from Expo Speech's
 * playback-start event, never merely because synthesis was requested. When
 * `signal` is already aborted (a barge-in landed before this call ran) we skip
 * `ExpoSpeech.speak()` entirely and never transition to speaking.
 */
export async function speakDeviceText(
    text: string,
    onStart?: () => void,
    opts?: Readonly<{ language?: string | null; signal?: AbortSignal | null; isCurrent?: () => boolean; onPlaybackCancelled?: () => void }>,
): Promise<void> {
    if (opts?.signal?.aborted || opts?.isCurrent?.() === false) {
        // Pre-interrupt: a barge-in already advanced the playback epoch before
        // this chunk reached the device. Do not start audio.
        return;
    }

    const playbackLease = await acquireVoicePlaybackAudioMode('device-speech');
    try {
        if (opts?.signal?.aborted || opts?.isCurrent?.() === false) {
            return;
        }
        return await new Promise<void>((resolve, reject) => {
            let settled = false;
            let started = false;
            const notifyStarted = () => {
                if (settled || started) return;
                started = true;
                try {
                    onStart?.();
                } catch {
                    // State notification must not break already-started speech.
                }
            };
            const done = (cancelled = false) => {
                if (settled) return;
                settled = true;
                resolve();
                if (cancelled) opts?.onPlaybackCancelled?.();
            };
            const fail = (err: unknown) => {
                if (settled) return;
                settled = true;
                reject(err);
            };

            const onAbort = () => {
                // An interrupt landed mid-speak: stop the device engine and settle.
                stopDeviceSpeech();
                done(true);
            };
            opts?.signal?.addEventListener('abort', onAbort, { once: true });

            try {
                ExpoSpeech.speak(text, {
                    ...(opts?.language ? { language: opts.language } : {}),
                    onStart: notifyStarted,
                    onDone: () => {
                        opts?.signal?.removeEventListener('abort', onAbort);
                        done();
                    },
                    onStopped: () => {
                        opts?.signal?.removeEventListener('abort', onAbort);
                        done(true);
                    },
                    onError: (err: unknown) => {
                        opts?.signal?.removeEventListener('abort', onAbort);
                        // Web forwards SpeechSynthesisErrorEvent rather than Error.
                        // Project only its code, never the event's utterance content.
                        if (err && typeof err === 'object' && 'error' in err && typeof err.error === 'string') {
                            fail(Object.assign(new Error('tts_failed'), {
                                failureCause: readActionFailureCauseV1({
                                    ...projectActionFailureCauseV1(err, 'voice.tts.device', { allowUnknownErrorCode: false }),
                                    nativeErrorCode: err.error,
                                }),
                            }));
                            return;
                        }
                        fail(err);
                    },
                });
            } catch (err) {
                opts?.signal?.removeEventListener('abort', onAbort);
                fail(err);
            }
        });
    } finally {
        await playbackLease.release();
    }
}

export function stopDeviceSpeech(): void {
    try {
        ExpoSpeech.stop();
    } catch {
        // best-effort
    }
}
