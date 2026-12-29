import type { DaemonVoiceInferenceNormalizationDecision } from '@happier-dev/protocol/daemon/voiceInference';
import { VOICE_RUNTIME_DAEMON_STT_PCM_FORMAT } from '@happier-dev/protocol/voice/runtimeConfig';
import { Platform } from 'react-native';

import type { LocalUploadSource } from '@/sync/runtime/files/localUploadSourceReader';
import { runtimeFetch } from '@/utils/system/runtimeFetch';
import { guessAudioMimeType } from '@/voice/input/guessAudioMimeType';
import { encodeWavPcm16 } from '@/voice/kokoro/audio/encodeWavPcm16';

function createFallbackNormalizationDecision(): DaemonVoiceInferenceNormalizationDecision {
    return {
        inputTransport: 'upload_transfer',
        strategy: 'ui_pretranscoded_pcm16_fallback',
        systemFfmpegAllowed: false,
    };
}

function createDaemonDecodeNormalizationDecision(): DaemonVoiceInferenceNormalizationDecision {
    return {
        inputTransport: 'upload_transfer',
        strategy: 'daemon_decode',
        systemFfmpegAllowed: false,
    };
}

function mixAudioBufferToMono(audioBuffer: AudioBuffer): Float32Array {
    const channelCount = Math.max(1, audioBuffer.numberOfChannels);
    const reference = audioBuffer.getChannelData(0);
    if (channelCount === 1) return reference;
    const mixed = new Float32Array(reference.length);
    for (let channelIndex = 0; channelIndex < channelCount; channelIndex += 1) {
        const channelData = audioBuffer.getChannelData(channelIndex);
        for (let sampleIndex = 0; sampleIndex < mixed.length; sampleIndex += 1) {
            mixed[sampleIndex] += (channelData[sampleIndex] ?? 0) / channelCount;
        }
    }
    return mixed;
}

async function resampleToMono(audio: AudioBuffer, sampleRate: number): Promise<Float32Array> {
    if (audio.sampleRate === sampleRate) {
        return mixAudioBufferToMono(audio);
    }

    const length = Math.ceil(audio.duration * sampleRate);
    if (typeof globalThis.OfflineAudioContext === 'function') {
        const offline = new OfflineAudioContext(1, length, sampleRate);
        const source = offline.createBufferSource();
        source.buffer = audio;
        source.connect(offline.destination);
        source.start();
        return (await offline.startRendering()).getChannelData(0);
    }

    const mono = mixAudioBufferToMono(audio);
    const result = new Float32Array(length);
    const ratio = audio.sampleRate / sampleRate;
    for (let index = 0; index < length; index += 1) {
        const position = index * ratio;
        const leftIndex = Math.floor(position);
        const left = mono[leftIndex]!;
        if (position === leftIndex) {
            result[index] = Number.isFinite(left) ? left : 0;
            continue;
        }
        const right = mono[Math.min(leftIndex + 1, mono.length - 1)]!;
        if (!Number.isFinite(left)) {
            result[index] = Number.isFinite(right) ? right : 0;
        } else {
            result[index] = Number.isFinite(right) ? left + (right - left) * (position - leftIndex) : left;
        }
    }
    return result;
}

async function maybePretranscodeWebBlobToWav(blob: Blob): Promise<File | null> {
    const browser = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext };
    const AudioContextCtor = browser.AudioContext ?? browser.webkitAudioContext;
    if (!AudioContextCtor) {
        return null;
    }

    let audioContext: InstanceType<typeof AudioContextCtor> | null = null;
    try {
        audioContext = new AudioContextCtor();
        const decoded = await audioContext.decodeAudioData(await blob.arrayBuffer());
        const sampleRate = VOICE_RUNTIME_DAEMON_STT_PCM_FORMAT.sampleRateHz;
        const samples = await resampleToMono(decoded, sampleRate);
        const wavBytes = encodeWavPcm16({ samples, sampleRate });
        return new File([wavBytes], 'recording.wav', { type: 'audio/wav' });
    } catch {
        return null;
    } finally {
        try {
            await audioContext?.close?.();
        } catch {
            // Browser Web Audio is only an optional normalization optimization.
            // Context startup/teardown failures must preserve daemon-side decode.
        }
    }
}

export async function prepareDaemonVoiceInferenceSttSource(params: Readonly<{
    uri: string;
    webBlob?: Blob | null;
}>): Promise<Readonly<{
    source: LocalUploadSource;
    inputMimeType: string;
    normalization: DaemonVoiceInferenceNormalizationDecision;
}>> {
    if (params.webBlob || (Platform.OS === 'web' && params.uri.startsWith('blob:'))) {
        const blob = params.webBlob ?? await (await runtimeFetch(params.uri)).blob();
        const transcodedWav = await maybePretranscodeWebBlobToWav(blob);
        if (transcodedWav) {
            return {
                source: {
                    kind: 'web',
                    file: transcodedWav,
                },
                inputMimeType: transcodedWav.type,
                normalization: createFallbackNormalizationDecision(),
            };
        }

        return {
            source: {
                kind: 'web',
                file: new File([blob], 'recording.webm', { type: blob.type || 'audio/webm' }),
            },
            inputMimeType: blob.type || 'audio/webm',
            normalization: createDaemonDecodeNormalizationDecision(),
        };
    }

    const inputMimeType = guessAudioMimeType(params.uri);
    return {
        source: {
            kind: 'native',
            uri: params.uri,
        },
        inputMimeType,
        // Native wav inputs are not guaranteed to be PCM16 (and the UI does not pretranscode them),
        // so always let the daemon decode unless we explicitly produced a PCM16 wav ourselves on web.
        normalization: createDaemonDecodeNormalizationDecision(),
    };
}
