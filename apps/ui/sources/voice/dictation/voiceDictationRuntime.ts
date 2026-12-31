import { Platform } from 'react-native';
import { getOptionalSharedVoiceAudioSessionCoordinator } from '@/voice/runtime/optionalAudioStreamNative';

import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { resolveLocalUploadSourceSizeBytes } from '@/sync/runtime/files/localUploadSourceReader';
import { runtimeFetch } from '@/utils/system/runtimeFetch';
import { createLocalVoiceCaptureOwner } from '@/voice/runtime/input/LocalVoiceCaptureOwner';
import { createVoiceCaptureAdmissionBinding } from '@/voice/runtime/input/VoiceCaptureAdmissionBinding';
import { voiceCaptureAdmissionController } from '@/voice/runtime/input/VoiceCaptureAdmissionController';
import { resolveVoiceExecutionMachineId } from '@/voice/settings/executionMachine';
import { recordedAudioTranscriptionController } from '@/voice/runtime/input/recordedAudioTranscriptionController';
import { deleteRecordedAudioArtifact } from '@/voice/runtime/input/recordedAudioArtifactCleanup';

import { createVoiceDictationController, VOICE_DICTATION_LIMITS, type DictationCaptureOwner } from './VoiceDictationController';
import { createHostedDictationCapture } from './hostedDictationCapture';

const rawDictationCaptureOwner = createLocalVoiceCaptureOwner({
    getSettings: () => storage.getState().settings,
    onCaptureError: (error) => {
        voiceDictationController.reportCaptureError(error);
    },
    onCaptureStarted: () => {},
    onPartialTranscript: partial => voiceDictationController.reportPartialTranscript(partial),
});
const hostedCapture = createHostedDictationCapture({
    onWithdraw: async sessionId => { await voiceDictationController.cancel(sessionId); },
    onError: error => voiceDictationController.reportCaptureError(error),
    onPartialTranscript: partial => voiceDictationController.reportPartialTranscript(partial),
    maxRecordingBytes: VOICE_DICTATION_LIMITS.recordedAudioBytes,
});
const captureOwner: DictationCaptureOwner = {
    startCapture: args => args.provider === 'hosted'
        ? hostedCapture.startCapture(args)
        : rawDictationCaptureOwner.startCapture({ ...args, provider: args.provider }),
    stopCapture: async args => args.provider === 'hosted'
        ? { provider: 'hosted', text: await hostedCapture.stopCapture(args.sessionId) }
        : rawDictationCaptureOwner.stopCapture({ ...args, provider: args.provider }),
    async stopSession(sessionId, options) {
        await Promise.all([hostedCapture.stopSession(sessionId, options), rawDictationCaptureOwner.stopSession(sessionId)]);
    },
};
const dictationCaptureOwner = createVoiceCaptureAdmissionBinding({
    admission: voiceCaptureAdmissionController,
    captureOwner,
    productOwner: 'dictation',
});

const admittedWebRecordingBlobs = new Map<string, Blob>();

async function measureRecordedAudioBytes(uri: string): Promise<number | null> {
    if (Platform.OS === 'web' && uri.startsWith('blob:')) {
        const blob = await (await runtimeFetch(uri)).blob();
        admittedWebRecordingBlobs.set(uri, blob);
        return blob.size;
    }
    return await resolveLocalUploadSourceSizeBytes({ kind: 'native', uri });
}

async function deleteRecordedAudio(uri: string): Promise<void> {
    await deleteRecordedAudioArtifact(uri);
    if (Platform.OS === 'web' && uri.startsWith('blob:')) admittedWebRecordingBlobs.delete(uri);
}

export const voiceDictationController = createVoiceDictationController({
    cleanupFinalizedText: (input) => {
        if (!input.invocation) return null;
        const { voiceCleanupRunnerV1 } = storage.getState().settings;
        if (voiceCleanupRunnerV1 == null) return null;
        return import('./runVoiceDictationCleanup').then(({ runVoiceDictationCleanup }) =>
            runVoiceDictationCleanup(input));
    },
    captureOwner: dictationCaptureOwner,
    captureAccountLifetime: captureActiveServerAccountScopeLifetime,
    getSettings: () => storage.getState().settings,
    nativeAudioSessionCoordinator: getOptionalSharedVoiceAudioSessionCoordinator(),
    resolveExecutionMachineId: () => resolveVoiceExecutionMachineId(),
    measureRecordedAudioBytes,
    deleteRecordedAudio,
    transcribeRecordedAudio: (params) => recordedAudioTranscriptionController.transcribe({
        ...params,
        webBlob: admittedWebRecordingBlobs.get(params.uri) ?? null,
    }),
});
