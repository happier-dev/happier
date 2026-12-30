import { File, Paths } from 'expo-file-system';
import { randomUUID } from '@/platform/randomUUID';
import { hasActiveNativeVoiceAudioMode } from '@/voice/runtime/voiceAudioMode';
import { NOTIFICATION_SOUND_SAMPLE_RATE } from './prepareNotificationSound';

export async function decodeNotificationSound(bytes: ArrayBuffer) {
    const { AudioContext } = await import('react-native-audio-api');
    const context = new AudioContext({ sampleRate: NOTIFICATION_SOUND_SAMPLE_RATE, initSuspended: true });
    try {
        return await context.decodeAudioData(bytes);
    } finally {
        await context.close();
    }
}

export async function playNotificationAudio(source: number | string | ArrayBuffer, volume: number, signal: AbortSignal): Promise<void> {
    const { createAudioPlayer } = await import('expo-audio');
    if (signal.aborted || hasActiveNativeVoiceAudioMode()) return;
    let file: File | undefined;
    try {
        let asset: number | string;
        if (source instanceof ArrayBuffer) {
            file = new File(Paths.cache, `notification-sound-${randomUUID()}.wav`);
            file.writeSync(new Uint8Array(source));
            asset = file.uri;
        } else {
            asset = source;
        }
        const player = createAudioPlayer(asset, { keepAudioSessionActive: true });
        let stop: (() => void) | undefined;
        try {
            player.volume = volume;
            await new Promise<void>((resolve, reject) => {
                stop = () => resolve();
                signal.addEventListener('abort', stop, { once: true });
                player.addListener('playbackStatusUpdate', status => {
                    if (status.didJustFinish || hasActiveNativeVoiceAudioMode()) resolve();
                    else if (status.playbackState === 'error') reject(new Error('notification_sound_playback_failed'));
                });
                player.play();
            });
        } finally {
            if (stop) signal.removeEventListener('abort', stop);
            player.remove();
        }
    } finally {
        if (file?.exists) file.delete();
    }
}
