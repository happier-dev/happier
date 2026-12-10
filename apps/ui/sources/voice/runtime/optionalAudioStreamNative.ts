import {
    createVoiceEncodedAudioPlayback,
    createVoiceFileRecording,
    getSharedVoiceAudioSessionCoordinator,
    type VoiceAudioSessionCoordinator,
    type VoiceEncodedAudioPlayback,
    type VoiceFileRecording,
} from '@happier-dev/audio-stream-native';

export function getOptionalSharedVoiceAudioSessionCoordinator(): VoiceAudioSessionCoordinator | null {
    return getSharedVoiceAudioSessionCoordinator();
}

export function createOptionalVoiceFileRecording(): VoiceFileRecording | null {
    return createVoiceFileRecording();
}

export function createOptionalVoiceEncodedAudioPlayback(): VoiceEncodedAudioPlayback | null {
    return createVoiceEncodedAudioPlayback();
}
