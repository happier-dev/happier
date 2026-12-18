import { useEffect, useRef, type PointerEvent } from 'react';

import { resolveFloatingWindowRect, type FloatingWindowResizeEdge, type FrameRect } from './floatingFrameGeometry.js';

type FloatingWindowGeometry = Omit<Parameters<typeof resolveFloatingWindowRect>[0], 'gesture'>;
type GestureKind = 'move' | 'resize';
type PointerGesture = {
    kind: GestureKind;
    edge?: FloatingWindowResizeEdge;
    pointerId: number;
    originX: number;
    originY: number;
    start: FrameRect;
    readGeometry: () => FloatingWindowGeometry;
    latest: FrameRect;
};

function sameRect(a: FrameRect, b: FrameRect): boolean {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** A captured web pointer previews one floating window and commits size or position only on release. */
export function useFloatingWindowPointerGesture(input: Readonly<{
    onPreview: (rect: FrameRect) => void;
    onRelease: (rect: FrameRect, changed: boolean) => void;
    onCancel: () => void;
}>) {
    const callbacks = useRef(input);
    callbacks.current = input;
    const active = useRef<PointerGesture | null>(null);
    const pending = useRef<number | null>(null);

    function cancelPaint() {
        if (pending.current === null) return;
        globalThis.cancelAnimationFrame(pending.current);
        pending.current = null;
    }

    useEffect(() => () => {
        cancelPaint();
        active.current = null;
    }, []);

    function project(gesture: PointerGesture, event: PointerEvent<HTMLElement>): FrameRect {
        return resolveFloatingWindowRect({
            ...gesture.readGeometry(),
            rect: gesture.start,
            gesture: {
                kind: gesture.kind,
                edge: gesture.edge,
                deltaX: event.clientX - gesture.originX,
                deltaY: event.clientY - gesture.originY,
            },
        });
    }

    function paint() {
        pending.current = null;
        if (active.current) callbacks.current.onPreview(active.current.latest);
    }

    return {
        activeRect: active.current?.latest,
        /** A resize without an edge starts from the trailing-bottom corner. */
        start(
            event: PointerEvent<HTMLElement>,
            kind: GestureKind,
            readGeometry: () => FloatingWindowGeometry,
            edge?: FloatingWindowResizeEdge,
        ): boolean {
            if (event.button !== 0 || !event.isPrimary || active.current) return false;
            const { rect } = readGeometry();
            active.current = {
                kind, edge: kind === 'resize' ? edge : undefined, pointerId: event.pointerId, originX: event.clientX, originY: event.clientY,
                start: rect, latest: rect, readGeometry,
            };
            try {
                event.currentTarget.setPointerCapture?.(event.pointerId);
            } catch {
                // A synthetic or detached pointer can still settle through the element's events.
            }
            event.preventDefault();
            return true;
        },
        move(event: PointerEvent<HTMLElement>) {
            const gesture = active.current;
            if (!gesture || gesture.pointerId !== event.pointerId) return;
            const next = project(gesture, event);
            if (sameRect(gesture.latest, next)) return;
            gesture.latest = next;
            if (pending.current !== null) return;
            if (typeof globalThis.requestAnimationFrame === 'function') pending.current = globalThis.requestAnimationFrame(paint);
            else paint();
        },
        finish(event: PointerEvent<HTMLElement>) {
            const gesture = active.current;
            if (!gesture || gesture.pointerId !== event.pointerId) return;
            const rect = project(gesture, event);
            cancelPaint();
            active.current = null;
            callbacks.current.onRelease(rect, !sameRect(gesture.start, rect));
        },
        cancel(event: PointerEvent<HTMLElement>) {
            if (active.current?.pointerId !== event.pointerId) return;
            cancelPaint();
            active.current = null;
            callbacks.current.onCancel();
        },
    };
}
