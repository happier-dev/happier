import { Asset } from 'expo-asset';
import { NOTIFICATION_SOUND_SAMPLE_RATE } from './prepareNotificationSound';

export async function decodeNotificationSound(bytes: ArrayBuffer): Promise<AudioBuffer> {
    const context = new OfflineAudioContext(1, 1, NOTIFICATION_SOUND_SAMPLE_RATE);
    return await context.decodeAudioData(bytes.slice(0));
}

export async function playNotificationAudio(source: number | string | ArrayBuffer, volume: number, signal: AbortSignal): Promise<void> {
    let objectUrl: string | undefined;
    try {
        let uri: string;
        if (source instanceof ArrayBuffer) {
            objectUrl = URL.createObjectURL(new Blob([source], { type: 'audio/wav' }));
            uri = objectUrl;
        } else {
            uri = Asset.fromModule(source).uri;
        }
        const audio = new Audio(uri);
        audio.volume = volume;
        let stop: (() => void) | undefined;
        try {
            await new Promise<void>((resolve, reject) => {
                stop = () => {
                    audio.pause();
                    resolve();
                };
                signal.addEventListener('abort', stop, { once: true });
                audio.onended = () => resolve();
                audio.onerror = () => reject(new Error('notification_sound_playback_failed'));
                audio.play().catch(reject);
            });
        } finally {
            if (stop) signal.removeEventListener('abort', stop);
            audio.onended = null;
            audio.onerror = null;
        }
    } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
}
