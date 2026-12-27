import type { VideoView } from 'expo-video';
import { Platform } from 'react-native';

export function listenForWebVideoError(view: VideoView | null, onError: () => void): (() => void) | undefined {
    if (Platform.OS !== 'web') return;
    const video = view?.nativeRef.current as HTMLVideoElement | null | undefined;
    if (!video) return;

    video.addEventListener('error', onError);
    // The source can fail before Expo's listener is attached, without changing the player status.
    if (video.error) onError();
    return () => video.removeEventListener('error', onError);
}
