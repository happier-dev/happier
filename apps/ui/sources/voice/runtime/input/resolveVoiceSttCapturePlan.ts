import { supportsRecordedVoiceHandsFree } from './WebVadController';

import {
    parseLocalVoiceSttSettings,
    resolveLocalSttProvider,
    resolveLocalVoiceAdapterSettings,
    resolveLocalVoiceDaemonSttPackId,
} from '@/voice/local/localVoiceSettings';
import {
    resolveLocalNeuralExecutionPolicy,
} from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import { isWholeUtteranceSttPack } from '@/voice/sherpa/stt/sherpaStreamingSttPacks';

import type {
    LocalNeuralCaptureExecution,
    LocalVoiceCaptureProvider,
} from './LocalVoiceCaptureOwner';

/** Only browser Silero exposes the completed PCM segment, including pre-speech frames. */
export function supportsRecordedVoiceDuplex(bargeInEnabled: boolean): boolean {
    return supportsRecordedVoiceHandsFree() && bargeInEnabled;
}

export type VoiceSttCapturePlan = Readonly<{
    provider: LocalVoiceCaptureProvider;
    localNeuralExecution?: LocalNeuralCaptureExecution;
}>;

/**
 * Canonical bridge from the selected STT setting to the capture owner.
 * Streaming-capable providers capture text directly; all other providers
 * record one bounded utterance for the provider-neutral transcription owner,
 * and so does a local model on the computer that hears only whole utterances.
 */
export function resolveVoiceSttCapturePlan(settings: any): VoiceSttCapturePlan {
    const sttProvider = resolveLocalSttProvider(settings);
    if (sttProvider === 'device') {
        return { provider: 'device' };
    }
    if (sttProvider === 'local_neural') {
        const { config } = resolveLocalVoiceAdapterSettings(settings);
        const stt = parseLocalVoiceSttSettings(config?.stt);
        const policy = resolveLocalNeuralExecutionPolicy({
            requestedExecution: stt.localNeural.execution,
        });
        const { assetId, language } = stt.localNeural;
        const usesRecordedAudio = policy.preferredExecution === 'daemon'
            && isWholeUtteranceSttPack(resolveLocalVoiceDaemonSttPackId(assetId, language));
        return {
            provider: usesRecordedAudio ? 'recorded_audio' : 'local_neural',
            localNeuralExecution: policy.preferredExecution,
        };
    }
    return { provider: 'recorded_audio' };
}
