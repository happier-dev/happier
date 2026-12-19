import * as React from 'react';
import type { LayoutChangeEvent } from 'react-native';

/**
 * The presented cards, as what floats over the window (the notice host) needs them. The card frame is the one reporter:
 * - whether any card is in front, on the modal stack or stood on a route page by its own host (Connect, restore and
 *   share routes present their flow sheet without the modal stack), so the notice keeps off the card's head;
 * - how far the action bars of the presented bottom-anchored cards (a phone's bottom sheet, a fullscreen page) reach up
 *   from the window's bottom edge, from its footer slot, so the notice stands above the tallest one instead of over the
 *   card's primary actions.
 */
const extents = new Map<symbol, number>();
const presented = new Set<symbol>();
const listeners = new Set<() => void>();
let snapshot = 0;
let presentedSnapshot = false;

function publish(): void {
    let next = 0;
    for (const extent of extents.values()) next = Math.max(next, extent);
    const nextPresented = presented.size > 0;
    if (next === snapshot && nextPresented === presentedSnapshot) return;
    snapshot = next;
    presentedSnapshot = nextPresented;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const readSnapshot = () => snapshot;
const readNone = () => 0;
const readPresented = () => presentedSnapshot;
const readNotPresented = () => false;

/** A card frame reports itself while it is presented (mounted as a framed card). */
export function useCardPresenceReport(isPresented: boolean): void {
    const [key] = React.useState(() => Symbol('presented-card'));
    React.useLayoutEffect(() => {
        if (!isPresented) return;
        presented.add(key);
        publish();
        return () => {
            presented.delete(key);
            publish();
        };
    }, [isPresented, key]);
}

/** Whether any card is presented, whichever host stands it (the modal stack or a route page). */
export function useCardInFront(): boolean {
    return React.useSyncExternalStore(subscribe, readPresented, readNotPresented);
}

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
 * The card frame's footer reports itself: `footPx` is what the card keeps under it (the home-indicator inset); the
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
