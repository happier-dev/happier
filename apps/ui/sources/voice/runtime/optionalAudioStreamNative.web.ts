import type {
    VoiceAudioSessionCoordinator,
    VoiceEncodedAudioPlayback,
    VoiceFileRecording,
} from '@happier-dev/audio-stream-native';

export function getOptionalSharedVoiceAudioSessionCoordinator(): VoiceAudioSessionCoordinator | null {
    return null;
}

export function createOptionalVoiceFileRecording(): VoiceFileRecording | null {
    return null;
}

export function createOptionalVoiceEncodedAudioPlayback(): VoiceEncodedAudioPlayback | null {
    return null;
}
