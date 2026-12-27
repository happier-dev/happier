import { AudioModule, RecordingPresets, type RecordingOptions, type RecordingOptionsWeb } from 'expo-audio';
import { Platform } from 'react-native';
import { resolveEndedMicrophoneKind } from '@/utils/platform/microphonePermissions';
import type { CreateMicSessionOptions } from './MicSession';

export type ExpoAudioRecorderLike = Readonly<{
    uri: string | null;
    prepareToRecordAsync: () => Promise<void>;
    pause: () => void;
    record: () => void;
    stop: () => Promise<void>;
}>;

type ExpoAudioRecorderConstructor = new (options: unknown) => ExpoAudioRecorderLike;

type ExpoAudioRecorderModule = Readonly<{
    AudioRecorder: ExpoAudioRecorderConstructor;
    AudioRecorderWeb?: new (options: Partial<RecordingOptions> & RecordingOptionsWeb) => ExpoAudioRecorderLike;
}>;

type CreateExpoAudioRecorderParams = Readonly<{
    audioModule?: ExpoAudioRecorderModule;
    nativePreset?: unknown;
    platformOS?: string;
    webPreset?: RecordingOptionsWeb;
}> & Pick<CreateMicSessionOptions, 'onFailure'>;

function wrapWebRecorder(recorder: ExpoAudioRecorderLike, onFailure: CreateMicSessionOptions['onFailure']): ExpoAudioRecorderLike {
    let mediaRecorder: MediaRecorder | undefined;
    let endListeners: AbortController | undefined;
    let started = false;
    let requestedStop = false;
    return {
        get uri() { return recorder.uri; },
        async prepareToRecordAsync() {
            await recorder.prepareToRecordAsync();
            // Expo exposes this private field on its web class after preparation.
            mediaRecorder = (recorder as ExpoAudioRecorderLike & { mediaRecorder: MediaRecorder }).mediaRecorder;
            endListeners = new AbortController();
            const options = { signal: endListeners.signal };
            const onEnded = async () => {
                endListeners?.abort();
                if (!onFailure) return;
                const kind = await resolveEndedMicrophoneKind();
                if (!requestedStop) onFailure({ kind, reason: 'web_mic_track_ended' });
            };
            mediaRecorder.addEventListener('stop', onEnded, options);
            // Chrome can end a track on permission revocation while its recorder stays active.
            for (const track of mediaRecorder.stream.getTracks()) track.addEventListener('ended', onEnded, options);
        },
        pause: () => recorder.pause(),
        record: () => {
            recorder.record();
            started = true;
        },
        async stop() {
            if (!mediaRecorder || requestedStop) return;
            requestedStop = true;
            endListeners?.abort();
            if (mediaRecorder.state === 'inactive' && started) return;
            // A canceled preparation has tracks but no recording to emit stop. Run Expo's cleanup listener.
            if (!started) mediaRecorder.dispatchEvent(new Event('stop'));
            else await recorder.stop();
        },
    };
}

export function createExpoAudioRecorder(
    params: CreateExpoAudioRecorderParams = {},
): ExpoAudioRecorderLike {
    const platformOS = params.platformOS ?? Platform.OS;
    const audioModule = params.audioModule
        ?? (AudioModule as unknown as ExpoAudioRecorderModule);
    if (platformOS === 'web') {
        const Recorder = audioModule.AudioRecorderWeb;
        if (typeof Recorder !== 'function') throw new Error(`expo_audio_recorder_unavailable:${platformOS}`);
        return wrapWebRecorder(new Recorder(params.webPreset ?? RecordingPresets.HIGH_QUALITY.web), params.onFailure);
    }

    const Recorder = audioModule.AudioRecorder;
    if (typeof Recorder !== 'function') {
        throw new Error(`expo_audio_recorder_unavailable:${platformOS}`);
    }

    return new Recorder(params.nativePreset ?? RecordingPresets.HIGH_QUALITY);
}
