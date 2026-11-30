import * as React from 'react';

import { useDestinationFocusSignal } from '@/components/appShell/workspace/destinationInstanceContext';
import { readPressFocusReturnTarget, restoreFocusToBestTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';
import { listWebFocusableElements } from '@/keyboard/webFocusableElements';
import { paneRegionFocus, type PaneKeyboardRegion } from './paneRegionFocus';
export { focusPaneRegion } from './paneRegionFocus';

export { PaneRegionProvider, usePaneRegion, type PaneRegion } from './paneRegionContext';

let lastFocusedRegion: PaneKeyboardRegion | null = null;

/** Attach to the existing labelled region View; no wrapper or additional focus listener is needed. */
export function usePaneRegionFocusBoundary(
    region: PaneKeyboardRegion,
    visible: boolean,
    additionalRootRef?: React.RefObject<unknown>,
    entry: 'control' | 'region' = 'control',
    fallback = false,
) {
    const destinationFocusedSignal = useDestinationFocusSignal();
    const node = React.useRef<FocusReturnTarget>(null);
    const lastTarget = React.useRef<FocusReturnTarget>(null);
    const currentVisible = React.useRef(visible);
    currentVisible.current = visible;
    const ref = React.useCallback((value: unknown) => {
        // React Native host refs and DOM elements meet the shared focus-return boundary here.
        node.current = typeof value === 'object' && value !== null ? value as FocusReturnTarget : null;
    }, []);
    const onFocusCapture = React.useCallback((event: unknown) => {
        lastFocusedRegion = region;
        const focusEvent = typeof event === 'object' && event !== null
            ? event as Readonly<{ target?: unknown; nativeEvent?: unknown }> : null;
        const target = readPressFocusReturnTarget({ currentTarget: focusEvent?.target, nativeEvent: focusEvent?.nativeEvent });
        if (entry === 'region' || target !== node.current) lastTarget.current = target;
    }, [entry, region]);
    React.useEffect(() => {
        // Focus only starts and stops this registration: a subscription, so a tab switch renders nothing here.
        const start = (destinationFocused: boolean): (() => void) | void => {
            if (!destinationFocused || !visible) return;
            return paneRegionFocus.register(region, () => {
                const root = node.current;
                const additionalRoot = additionalRootRef?.current;
                return {
                    visible: currentVisible.current,
                    containsFocus: typeof HTMLElement !== 'undefined'
                        ? (root instanceof HTMLElement && root.contains(document.activeElement))
                            || (additionalRoot instanceof HTMLElement && additionalRoot.contains(document.activeElement))
                        : lastFocusedRegion === region,
                    focus: () => {
                        // Landmarks enter their current control; semantic keyboard zones own
                        // navigation themselves and enter through their existing root handlers.
                        const entryTarget = entry === 'region' ? root : [root, additionalRoot].flatMap(candidate => (
                            typeof HTMLElement !== 'undefined' && candidate instanceof HTMLElement
                                ? listWebFocusableElements(candidate) : []
                        ))[0] ?? root;
                        const restored = restoreFocusToBestTarget(lastTarget, { current: entryTarget });
                        if (restored) lastFocusedRegion = region;
                        return restored;
                    },
                };
            }, fallback);
        };
        let current = destinationFocusedSignal.get();
        let stop = start(current);
        const unsubscribe = destinationFocusedSignal.subscribe(() => {
            if (destinationFocusedSignal.get() === current) return;
            current = destinationFocusedSignal.get();
            stop?.();
            stop = start(current);
        });
        return () => { unsubscribe(); stop?.(); };
    }, [additionalRootRef, entry, region, visible, destinationFocusedSignal, fallback]);
    return { ref, onFocusCapture, onFocus: onFocusCapture };
}
