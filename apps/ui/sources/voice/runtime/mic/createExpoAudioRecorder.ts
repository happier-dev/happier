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
    let started = false;
    let requestedStop = false;
    return {
        get uri() { return recorder.uri; },
        async prepareToRecordAsync() {
            await recorder.prepareToRecordAsync();
            // Expo exposes this private field on its web class after preparation.
            mediaRecorder = (recorder as ExpoAudioRecorderLike & { mediaRecorder: MediaRecorder }).mediaRecorder;
            mediaRecorder.addEventListener('stop', async () => {
                if (!requestedStop && onFailure) onFailure({ kind: await resolveEndedMicrophoneKind(), reason: 'web_mic_track_ended' });
            }, { once: true });
        },
        pause: () => recorder.pause(),
        record: () => {
            recorder.record();
            started = true;
        },
        async stop() {
            if (!mediaRecorder || requestedStop) return;
            if (mediaRecorder.state === 'inactive' && started) return;
            requestedStop = true;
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
