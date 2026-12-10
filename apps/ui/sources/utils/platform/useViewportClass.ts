import * as React from 'react';
import { Dimensions } from 'react-native';

import { resolveViewportClass, type ViewportClass } from './viewportClass';

/** The window's viewport class right now, for decisions taken outside render (opening a surface). */
export function readViewportClass(): ViewportClass {
    const window = Dimensions?.get?.('window');
    if (!window) return 'medium';
    return resolveViewportClass({ width: window.width, height: window.height });
}

function subscribeToViewport(onChange: () => void): () => void {
    const subscription = Dimensions?.addEventListener?.('change', onChange);
    return () => subscription?.remove?.();
}

/**
 * The window's viewport class (`compact` is a phone-sized window), re-rendering only when the class
 * changes rather than on every resize step, so controls that recompose for phones can read it cheaply.
 */
export function useViewportClass(): ViewportClass {
    return React.useSyncExternalStore(subscribeToViewport, readViewportClass, readViewportClass);
}

/** Whether the window width is at least `minWidthPx` right now. */
export function readWindowWidthAtLeast(minWidthPx: number): boolean {
    const window = Dimensions?.get?.('window');
    if (!window) return true;
    return window.width >= minWidthPx;
}

/**
 * Boolean window-width threshold subscription backed by `Dimensions`, re-rendering only when
 * crossing `minWidthPx` rather than on height changes (soft keyboard) or within-side resizes.
 */
export function useWindowWidthAtLeast(minWidthPx: number): boolean {
    const getSnapshot = React.useCallback(
        () => readWindowWidthAtLeast(minWidthPx),
        [minWidthPx],
    );
    return React.useSyncExternalStore(subscribeToViewport, getSnapshot, getSnapshot);
}
