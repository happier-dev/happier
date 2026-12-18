import * as React from 'react';
import { Dimensions } from 'react-native';

import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

function subscribeToWindowDimensions(onChange: () => void): () => void {
    const subscription = Dimensions?.addEventListener?.('change', onChange);
    return () => subscription?.remove?.();
}

/** The window's current width in logical points, defaulting to `0` when unavailable. */
export function readWindowWidth(): number {
    const width = Dimensions?.get?.('window')?.width;
    return typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : 0;
}

/** The window's current OS font scale, defaulting to `1` when unavailable. */
function readWindowFontScaleValue(): number {
    const fontScale = Dimensions?.get?.('window')?.fontScale;
    return typeof fontScale === 'number' && Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
}

/**
 * Window `width` subscription backed by `Dimensions`, re-rendering only when width actually
 * changes rather than on Android/iOS soft-keyboard height jitter or OS font-scale updates.
 */
export function useWindowWidth(): number {
    return React.useSyncExternalStore(
        subscribeToWindowDimensions,
        readWindowWidth,
        readWindowWidth,
    );
}

/**
 * Presentation-gated window selector backed by `Dimensions`: detaches its listener while a
 * retained pane is hidden, re-reads once on reveal, and re-renders only when the selected
 * primitive actually changes (0 renders on soft-keyboard height jitter).
 */
function readSelectedWindowValue<T>(select: () => T, _revision: number): T {
    return select();
}

function usePresentationWindowSelector<T>(select: () => T, enabled = true): T {
    const presentation = useLayoutPresentationSignal();
    const [revision, invalidate] = React.useReducer((current: number) => current + 1, 0);
    const value = readSelectedWindowValue(select, revision);
    const selectRef = React.useRef(select);
    selectRef.current = select;

    React.useLayoutEffect(() => {
        if (!enabled) return;
        const onChange = () => {
            if (!Object.is(selectRef.current(), value)) {
                invalidate();
            }
        };
        let subscription: ReturnType<typeof Dimensions.addEventListener> | null = null;
        const follow = () => {
            if (!presentation.get()) {
                subscription?.remove?.();
                subscription = null;
                return;
            }
            if (subscription) return;
            subscription = Dimensions?.addEventListener?.('change', onChange) ?? null;
            onChange();
        };
        follow();
        const stopFollowing = presentation.subscribe(follow);
        return () => {
            stopFollowing();
            subscription?.remove?.();
        };
    }, [enabled, presentation, value]);

    return value;
}

/** Presentation-gated window `width` subscription (0 listeners while hidden, 0 renders on keyboard height jitter). */
export function usePresentationWindowWidth(): number {
    return usePresentationWindowSelector(readWindowWidth);
}

/** Presentation-gated OS `fontScale` subscription (0 listeners while hidden, 0 renders on width/height/keyboard resize). */
export function usePresentationWindowFontScale(): number {
    return usePresentationWindowSelector(readWindowFontScaleValue);
}

/** Presentation-gated boolean width threshold (0 listeners while hidden, 0 renders except when crossing `minWidthPx`). */
export function usePresentationWindowWidthAtLeast(minWidthPx: number, enabled = true): boolean {
    const select = React.useCallback(() => {
        const window = Dimensions?.get?.('window');
        if (!window) return true;
        return window.width >= minWidthPx;
    }, [minWidthPx]);
    return usePresentationWindowSelector(select, enabled);
}
