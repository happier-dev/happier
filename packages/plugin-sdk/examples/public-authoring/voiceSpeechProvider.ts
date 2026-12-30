import { throwIfAborted } from '@happier-dev/plugin-sdk/async';
import type { RegisteredVoiceProviderRuntime } from '@happier-dev/plugin-sdk/voice';
import type {
    SpeechProviderRuntime,
    VoiceSpeechSynthesizeRequest,
    VoiceSpeechTranscribeRequest,
} from '@happier-dev/plugin-sdk/voice/speech';

export const speechToTextRuntime: SpeechProviderRuntime = {
    kind: 'speech',
    catalog: {
        async list({ catalog }, context) {
            throwIfAborted(context.signal);
            if (catalog !== 'models') throw new Error('voice_catalog_unsupported');
            return [{ id: 'synthetic-stt-v1', name: 'Synthetic STT v1', metadata: {} }];
        },
    },
    async transcribe(request: VoiceSpeechTranscribeRequest, context) {
        throwIfAborted(context.signal);
        return { requestId: request.requestId, text: 'synthetic transcript' };
    },
};

export const textToSpeechRuntime: SpeechProviderRuntime & Pick<RegisteredVoiceProviderRuntime, 'settingsActions'> = {
    kind: 'speech',
    catalog: {
        async list({ catalog }, context) {
            throwIfAborted(context.signal);
            if (catalog !== 'voices') throw new Error('voice_catalog_unsupported');
            return [{ id: 'synthetic-voice', name: 'Synthetic Voice', metadata: { locale: 'en' } }];
        },
    },
    async synthesize(request: VoiceSpeechSynthesizeRequest, context) {
        throwIfAborted(context.signal);
        // A short test tone lets authors hear the playback path without calling a speech service.
        const sampleRate = 16_000;
        const frameCount = 2_400;
        const pcmBytes = frameCount * 2;
        const bytes = new Uint8Array(44 + pcmBytes);
        const wav = new DataView(bytes.buffer);
        wav.setUint32(0, 0x52494646); // RIFF
        wav.setUint32(4, bytes.length - 8, true);
        wav.setUint32(8, 0x57415645); // WAVE
        wav.setUint32(12, 0x666d7420); // fmt
        wav.setUint32(16, 16, true);
        wav.setUint16(20, 1, true); // PCM
        wav.setUint16(22, 1, true); // mono
        wav.setUint32(24, sampleRate, true);
        wav.setUint32(28, sampleRate * 2, true);
        wav.setUint16(32, 2, true);
        wav.setUint16(34, 16, true);
        wav.setUint32(36, 0x64617461); // data
        wav.setUint32(40, pcmBytes, true);
        for (let frame = 0; frame < frameCount; frame += 1) {
            const amplitude = Math.sin(Math.PI * frame / frameCount) * 4_000;
            const sample = Math.sin(2 * Math.PI * 440 * frame / sampleRate) * amplitude;
            wav.setInt16(44 + frame * 2, Math.round(sample), true);
        }
        return { requestId: request.requestId, bytes, mimeType: 'audio/wav' };
    },
    settingsActions: {
        async execute(input, context) {
            throwIfAborted(context.signal);
            if (input.actionId !== 'refresh-voices') {
                throw new Error('voice_settings_action_unsupported');
            }
            return { patch: { voice: 'synthetic-voice' } };
        },
    },
};
