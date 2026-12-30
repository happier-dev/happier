import { isPushNotificationBundledSoundId, PUSH_NOTIFICATION_SOUND_IDS } from '@happier-dev/protocol/push/pushNotificationActions';
import { playNotificationAudio } from './notificationSoundAudio';
import { BUNDLED_NOTIFICATION_SOUND_ASSETS, notificationSoundLibrary } from './notificationSoundLibrary';
import type { NotificationCue } from './notificationCue';

let activePlayback: AbortController | null = null;
let autoplayBlocked = false;
const autoplayListeners = new Set<() => void>();

export const readNotificationAutoplayBlocked = (): boolean => autoplayBlocked;
export function subscribeNotificationAutoplayBlocked(listener: () => void): () => void {
    autoplayListeners.add(listener);
    return () => { autoplayListeners.delete(listener); };
}

function setAutoplayBlocked(blocked: boolean): void {
    if (autoplayBlocked === blocked) return;
    autoplayBlocked = blocked;
    for (const listener of autoplayListeners) listener();
}

/** Explicit previews replace playback; notifications still skip while the player is busy. */
export async function playNotificationSound(
    { id, fallbackSoundId, volume }: NotificationCue,
    trigger: 'delivery' | 'preview' = 'delivery',
): Promise<boolean> {
    if (trigger === 'preview') {
        activePlayback?.abort();
        activePlayback = null;
        if (id === PUSH_NOTIFICATION_SOUND_IDS.none || id === PUSH_NOTIFICATION_SOUND_IDS.systemDefault) return false;
    }
    if (activePlayback || volume <= 0) return false;
    const playback = new AbortController();
    activePlayback = playback;
    const { signal } = playback;
    try {
        const bytes = isPushNotificationBundledSoundId(id) ? BUNDLED_NOTIFICATION_SOUND_ASSETS[id]()
            : (await notificationSoundLibrary.get(id).catch(() => undefined))?.bytes;
        if (signal.aborted) return false;
        const source = bytes ?? (fallbackSoundId ? BUNDLED_NOTIFICATION_SOUND_ASSETS[fallbackSoundId]() : undefined);
        if (source === undefined) return false;
        await playNotificationAudio(source, volume, signal);
        if (signal.aborted) return false;
        setAutoplayBlocked(false);
        return true;
    } catch (error) {
        if (signal.aborted) return false;
        if (typeof document !== 'undefined' && error instanceof Error && error.name === 'NotAllowedError') {
            setAutoplayBlocked(true);
        }
        throw error;
    } finally {
        if (activePlayback === playback) activePlayback = null;
    }
}
