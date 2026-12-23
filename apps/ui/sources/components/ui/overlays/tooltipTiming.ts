import * as React from 'react';

// Owner-approved pointer intent: ignore flyovers, then let people browse neighbouring hints.
export const TOOLTIP_OPEN_DELAY_MS = 500;
export const TOOLTIP_WARM_WINDOW_MS = 300;

let pointerTriggers = 0;
let lastPointerLeave = -Infinity;
let warm = false;
let pointerTooltipsShown = 0;
const pointerTooltipListeners = new Set<() => void>();

/** Called only when the loaded tooltip is actually presented for a pointer; the returned call ends that presentation. */
export function markPointerTooltipShown(): () => void {
    warm = true;
    pointerTooltipsShown += 1;
    pointerTooltipListeners.forEach(listener => listener());
    return () => {
        pointerTooltipsShown -= 1;
        pointerTooltipListeners.forEach(listener => listener());
    };
}

const subscribePointerTooltips = (listener: () => void) => {
    pointerTooltipListeners.add(listener);
    return () => { pointerTooltipListeners.delete(listener); };
};
const pointerTooltipShown = () => pointerTooltipsShown > 0;

/** A pointer's tooltip is the one on screen: a keyboard-focused control's tooltip yields to it and returns when it closes. */
export function usePointerTooltipShown(): boolean {
    return React.useSyncExternalStore(subscribePointerTooltips, pointerTooltipShown, pointerTooltipShown);
}

/** Active triggers share warmth; only a cold, hovered trigger owns a pending timer. */
export function useTooltipTiming(hovered: boolean, immediate: boolean): boolean {
    const [ready, setReady] = React.useState(false);
    React.useEffect(() => {
        if (hovered) {
            if (pointerTriggers === 0 && Date.now() - lastPointerLeave >= TOOLTIP_WARM_WINDOW_MS) warm = false;
            pointerTriggers += 1;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        if (immediate || (hovered && warm)) setReady(true);
        else if (hovered) timer = setTimeout(() => setReady(true), TOOLTIP_OPEN_DELAY_MS);
        else setReady(false);
        return () => {
            if (timer !== undefined) clearTimeout(timer);
            if (hovered && --pointerTriggers === 0) lastPointerLeave = Date.now();
        };
    }, [hovered, immediate]);
    return immediate || ready;
}
