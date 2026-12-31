import * as React from 'react';
import { Platform, type View } from 'react-native';

import { captureElementFlightRect, playElementRectFlight, type WindowFlightRect } from '@/components/ui/motion/rectFlight';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

export type TilePlaces = ReadonlyMap<string, WindowFlightRect>;
const NOWHERE: TilePlaces = new Map();
const ANIMATION_ID = 'app-map-tile';

/**
 * Tiles that move to a new place go there instead of jumping: read where they stand, draw them anew, play the way.
 * Only the web measures before it paints; on a phone's own App the list is drawn in place.
 */
export function useTileGlide() {
    const reducedMotion = useReducedMotionPreference();
    const nodes = React.useRef(new Map<string, HTMLElement>());
    const refs = React.useRef(new Map<string, (node: View | null) => void>());
    const register = React.useCallback((name: string) => {
        const known = refs.current.get(name);
        if (known) return known;
        const ref = (node: View | null) => {
            if (node && Platform.OS === 'web') nodes.current.set(name, node as unknown as HTMLElement);
            else nodes.current.delete(name);
        };
        refs.current.set(name, ref);
        return ref;
    }, []);
    const read = React.useCallback((): TilePlaces => {
        if (Platform.OS !== 'web' || typeof HTMLElement === 'undefined') return NOWHERE;
        return new Map([...nodes.current].flatMap(([name, node]) => typeof node.getBoundingClientRect === 'function' ? [[name, captureElementFlightRect(node)] as const] : []));
    }, []);
    const play = React.useCallback((from: TilePlaces, timing: Readonly<{ durationMs: number; staggerMs?: number }>) => {
        if (reducedMotion) return;
        let index = 0;
        for (const [name, node] of nodes.current) {
            const origin = from.get(name);
            if (origin && typeof node.getBoundingClientRect === 'function') playElementRectFlight(node, origin, { animationId: ANIMATION_ID, durationMs: timing.durationMs, delayMs: (timing.staggerMs ?? 0) * index++ });
        }
    }, [reducedMotion]);
    /** The tile under a point of the window. */
    const at = React.useCallback((x: number, y: number, except: string): string | null => {
        for (const [name, node] of nodes.current) {
            if (name === except) continue;
            const { left, top, right, bottom } = node.getBoundingClientRect();
            if (x >= left && x <= right && y >= top && y <= bottom) return name;
        }
        return null;
    }, []);
    return React.useMemo(() => ({ register, read, play, at }), [at, play, read, register]);
}
