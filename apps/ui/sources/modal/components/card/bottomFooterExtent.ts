import * as React from 'react';
import type { LayoutChangeEvent } from 'react-native';

/**
 * How far the action bars at the window's bottom edge reach up from it: those of the presented bottom-anchored cards
 * (a phone's bottom sheet, a fullscreen page), reported by the card frame, and a page's own, reported by `PagePinnedBar`.
 * Whatever floats at the bottom of the window (the notice host) stands above the tallest one, not over its actions.
 */
const extents = new Map<symbol, number>();
const listeners = new Set<() => void>();
let snapshot = 0;

function publish(): void {
    let next = 0;
    for (const extent of extents.values()) next = Math.max(next, extent);
    if (next === snapshot) return;
    snapshot = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const readSnapshot = () => snapshot;
const readNone = () => 0;

function useReportExtent(extentPx: number | null): void {
    const [key] = React.useState(() => Symbol('bottom-footer'));
    React.useLayoutEffect(() => {
        if (extentPx === null || extentPx <= 0) return;
        extents.set(key, extentPx);
        publish();
        return () => {
            extents.delete(key);
            publish();
        };
    }, [extentPx, key]);
}

/**
 * A footer reports itself: `footPx` is what stands under it (a card's home-indicator inset, a tab bar); the
 * footer's own height comes from its layout. Returns the footer's `onLayout`. Null `footPx` reports nothing.
 */
export function useBottomFooterReport(footPx: number | null): (event: LayoutChangeEvent) => void {
    const [heightPx, setHeightPx] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = Math.round(event.nativeEvent.layout.height);
        setHeightPx(previous => (previous === height ? previous : height));
    }, []);
    useReportExtent(footPx !== null && heightPx > 0 ? heightPx + footPx : null);
    return onLayout;
}

/** The tallest presented bottom action bar, from the window's bottom edge; 0 while none is presented. */
export function useBottomFooterExtent(): number {
    return React.useSyncExternalStore(subscribe, readSnapshot, readNone);
}
