import { describe, expect, it, vi } from 'vitest';
import {
    createBrowserAudioRecorderMediaDevices,
    createBrowserAudioRecorderStream,
    installBrowserAudioRecorderBoundary,
    loadExpoWebAudioRecorder,
} from '@/dev/testkit/harness/browserAudioRecorder';

import { createExpoAudioRecorder } from './createExpoAudioRecorder';

function createRecorderConstructor() {
    const calls: unknown[] = [];
    class Recorder {
        readonly options: unknown;
        uri: string | null = null;

        constructor(options: unknown) {
            this.options = options;
            calls.push(options);
        }

        async prepareToRecordAsync(): Promise<void> {}
        pause(): void {}
        record(): void {}
        async stop(): Promise<void> {}
    }
    return { calls, Recorder };
}

describe('createExpoAudioRecorder', () => {
    it('uses Expo AudioRecorder with the native preset outside browser runtimes', () => {
        const native = createRecorderConstructor();
        const nativePreset = { extension: '.m4a' };

        const recorder = createExpoAudioRecorder({
            audioModule: { AudioRecorder: native.Recorder },
            nativePreset,
            platformOS: 'ios',
        });

        expect(native.calls).toEqual([nativePreset]);
        expect(recorder).toBeInstanceOf(native.Recorder);
    });

    it('releases the Expo stream when capture is canceled after preparation', async () => {
        const native = createRecorderConstructor();
        const stream = createBrowserAudioRecorderStream();
        vi.stubGlobal('navigator', { mediaDevices: createBrowserAudioRecorderMediaDevices(async () => stream) });
        const onStart = vi.fn();
        const onFailure = vi.fn();
        installBrowserAudioRecorderBoundary({ onStart });
        const recorder = createExpoAudioRecorder({
            audioModule: { AudioRecorder: native.Recorder, AudioRecorderWeb: await loadExpoWebAudioRecorder() },
            platformOS: 'web',
            webPreset: { mimeType: 'audio/webm' },
            onFailure,
        });

        await recorder.prepareToRecordAsync();
        await recorder.stop();
        expect(stream.getTracks()[0].stop).toHaveBeenCalledOnce();
        expect(onStart).not.toHaveBeenCalled();
        expect(onFailure).not.toHaveBeenCalled();
    });
});
