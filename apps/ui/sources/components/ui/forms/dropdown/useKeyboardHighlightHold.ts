import * as React from 'react';
import { Platform } from 'react-native';

/**
 * Keys scroll a menu's rows under a resting pointer, and the browser reports that as entering a row. Such a hover
 * waits: the row the keys reached stays the choice until the pointer itself moves, which then counts again at once.
 */
export function useKeyboardHighlightHold(): Readonly<{ hold: () => void; admitHover: (enter: () => void) => void }> {
    const heldRef = React.useRef(false);
    const waitingRef = React.useRef<(() => void) | null>(null);
    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
        let resting: Readonly<{ x: number; y: number }> | null = null;
        const move = (event: PointerEvent) => {
            // Browsers also send a move with the same place when content slides under the pointer.
            const moved = resting !== null && (event.clientX !== resting.x || event.clientY !== resting.y);
            resting = { x: event.clientX, y: event.clientY };
            if (!moved || !heldRef.current) return;
            heldRef.current = false;
            const waiting = waitingRef.current;
            waitingRef.current = null;
            waiting?.();
        };
        window.addEventListener('pointermove', move, true);
        return () => window.removeEventListener('pointermove', move, true);
    }, []);
    return React.useMemo(() => ({
        hold: () => {
            heldRef.current = Platform.OS === 'web';
            waitingRef.current = null;
        },
        admitHover: (enter) => {
            if (heldRef.current) waitingRef.current = enter;
            else enter();
        },
    }), []);
}
