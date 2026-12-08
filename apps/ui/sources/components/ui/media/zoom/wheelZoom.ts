import { wheelZoomFactor, type ZoomPoint } from './zoomGeometry.ts';

export type WheelZoomTarget = Pick<EventTarget, 'addEventListener' | 'removeEventListener'> & Readonly<{
    getBoundingClientRect(): Readonly<{ left: number; top: number; width: number; height: number }>;
}>;
export type WheelZoomHandlers = Readonly<{
    onZoom: (factor: number, focal: ZoomPoint) => void;
    onPan: (delta: ZoomPoint) => void;
    /**
     * What an unmodified wheel does here: `pass` leaves it to the page (a scrolling document), `zoom` zooms around
     * the pointer like a pinch (a fitted picture has nothing to pan), `pan` moves the zoomed content.
     */
    plainWheel: () => PlainWheelAction;
}>;
export type PlainWheelAction = 'pan' | 'zoom' | 'pass';

/** The web wheel boundary, kept separate from pointer recognizers so modifiers are never lost. */
export function attachWheelZoom(target: WheelZoomTarget, handlers: WheelZoomHandlers): () => void {
    const listener: EventListener = (event) => {
        const wheel = event as WheelEvent;
        const plain = wheel.ctrlKey || wheel.metaKey ? null : handlers.plainWheel();
        if (plain === 'pass') return;
        const zoom = plain !== 'pan';
        event.preventDefault();
        const rect = target.getBoundingClientRect();
        if (zoom) {
            handlers.onZoom(wheelZoomFactor(wheel.deltaY), {
                x: wheel.clientX - rect.left - rect.width / 2,
                y: wheel.clientY - rect.top - rect.height / 2,
            });
            return;
        }
        let unit = 1;
        if (wheel.deltaMode === 2) unit = rect.height;
        if (wheel.deltaMode === 1 && typeof Element !== 'undefined' && target instanceof Element) {
            const style = target.ownerDocument.defaultView?.getComputedStyle(target);
            const lineHeight = Number.parseFloat(style?.lineHeight ?? '') || Number.parseFloat(style?.fontSize ?? '');
            if (Number.isFinite(lineHeight)) unit = lineHeight;
        }
        handlers.onPan({ x: -wheel.deltaX * (wheel.deltaMode === 2 ? rect.width : unit), y: -wheel.deltaY * unit });
    };
    target.addEventListener('wheel', listener, { passive: false });
    return () => target.removeEventListener('wheel', listener);
}
