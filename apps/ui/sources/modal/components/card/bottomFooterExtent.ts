import * as React from 'react';

/**
 * How far the footers of the presented bottom-anchored cards (a phone's bottom sheet, a fullscreen page) reach up
 * from the window's bottom edge. The card frame publishes it once from the footer it already lays out; whatever
 * floats at the bottom of the window (the notice host) stands above it instead of over the card's primary actions.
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

/** The card frame's report: its footer plus the bottom edge inset under it, or null when it has no such footer. */
export function useReportBottomFooterExtent(extentPx: number | null): void {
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

/** The tallest presented bottom footer, from the window's bottom edge; 0 while none is presented. */
export function useBottomFooterExtent(): number {
    return React.useSyncExternalStore(subscribe, readSnapshot, readNone);
}
