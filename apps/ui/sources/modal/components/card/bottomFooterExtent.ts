import * as React from 'react';
import type { LayoutChangeEvent } from 'react-native';

/**
 * How far the action bars of the presented bottom-anchored cards (a phone's bottom sheet, a fullscreen page) reach up
 * from the window's bottom edge. The card frame reports its own footer and tells a bar drawn in its content what stands
 * under it (`BottomEdgeFootContext`); whatever floats at the bottom of the window (the notice host) stands above the
 * tallest one instead of over the card's primary actions.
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

/** What a bottom-anchored card keeps under its content (edge inset, end room); null where the card is not bottom-anchored. */
export const BottomEdgeFootContext = React.createContext<number | null>(null);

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
 * An action bar standing on a bottom-anchored card's edge reports itself: `footPx` is what the card keeps under it,
 * `belowPx` what the bar's own container adds. Returns the bar's `onLayout`. Null `footPx` reports nothing.
 */
export function useBottomEdgeBarExtent(footPx: number | null, belowPx = 0): (event: LayoutChangeEvent) => void {
    const [heightPx, setHeightPx] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = Math.round(event.nativeEvent.layout.height);
        setHeightPx(previous => (previous === height ? previous : height));
    }, []);
    useReportExtent(footPx !== null && heightPx > 0 ? heightPx + belowPx + footPx : null);
    return onLayout;
}

/** The same report for a bar drawn in a card's content, on the foot the card publishes. */
export function useBottomEdgeBar(belowPx = 0): (event: LayoutChangeEvent) => void {
    return useBottomEdgeBarExtent(React.useContext(BottomEdgeFootContext), belowPx);
}

/** The tallest presented bottom action bar, from the window's bottom edge; 0 while none is presented. */
export function useBottomFooterExtent(): number {
    return React.useSyncExternalStore(subscribe, readSnapshot, readNone);
}
