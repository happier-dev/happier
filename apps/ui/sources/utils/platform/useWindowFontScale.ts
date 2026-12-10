import * as React from 'react';
import { Dimensions } from 'react-native';

function subscribeToWindowDimensions(onChange: () => void): () => void {
    const subscription = Dimensions?.addEventListener?.('change', onChange);
    return () => subscription?.remove?.();
}

/** The window's current OS font scale right now, defaulting to `1` when unavailable. */
export function readWindowFontScale(): number {
    const fontScale = Dimensions?.get?.('window')?.fontScale;
    return typeof fontScale === 'number' && Number.isFinite(fontScale) && fontScale > 0
        ? fontScale
        : 1;
}

/**
 * Window `fontScale` subscription backed by `Dimensions`, re-rendering only when the OS text
 * scale actually changes rather than on soft-keyboard height jitter or window width/height resizes.
 */
export function useWindowFontScale(): number {
    return React.useSyncExternalStore(
        subscribeToWindowDimensions,
        readWindowFontScale,
        readWindowFontScale,
    );
}
