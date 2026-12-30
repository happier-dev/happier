import { useCallback, useLayoutEffect, useRef } from 'react';

/** Window listeners exist only for the active drag, even if its panel closes before release. */
export function useDesignPointerDrag() {
    const active = useRef<(() => void) | null>(null);
    const cancel = useCallback(() => active.current?.(), []);
    useLayoutEffect(() => cancel, [cancel]);

    function start(
        pointerId: number,
        move: (event: PointerEvent) => void,
        finish: (reason: 'release' | 'cancel') => void,
    ) {
        if (active.current) return;
        const onMove = (event: PointerEvent) => {
            if (event.pointerId === pointerId) move(event);
        };
        const onEnd = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return;
            cancel();
            finish(event.type === 'pointerup' ? 'release' : 'cancel');
        };
        active.current = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onEnd);
            window.removeEventListener('pointercancel', onEnd);
            active.current = null;
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onEnd);
        window.addEventListener('pointercancel', onEnd);
    }

    return { start, cancel };
}
