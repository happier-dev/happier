import * as React from 'react';

import { releaseCanvasBackingStore } from './releaseCanvasBackingStore';

export { releaseCanvasBackingStore };

type CanvasSurface = { width: number; height: number };
const replayWebCanvas = new WeakMap<HTMLCanvasElement, () => void>();

/** WebGL clears its drawing buffer after composition. Replay the last painted frame only when captured. */
export function registerWebCanvasReplay(canvas: HTMLCanvasElement, replay: () => void): () => void {
    replayWebCanvas.set(canvas, replay);
    return () => { replayWebCanvas.delete(canvas); };
}

export function copyWebCanvasPixels(source: HTMLCanvasElement, copy: HTMLCanvasElement): void {
    if (!source.width || !source.height || source.style.visibility === 'hidden') return;
    const context = copy.getContext('2d');
    if (!context) return;
    replayWebCanvas.get(source)?.();
    context.drawImage(source, 0, 0);
}

/** An exact whole-device-pixel box avoids a resampled seam. */
export function snapCanvasBox(width: number, height: number, dpr: number) {
    const w = Math.floor(width * dpr + 1e-3) / dpr;
    const h = Math.floor(height * dpr + 1e-3) / dpr;
    return { width: w, height: h, pixelWidth: Math.round(w * dpr), pixelHeight: Math.round(h * dpr), dpr };
}

/**
 * Releases the mounted canvas's pixel buffer whenever its owner's effects go away: unmount, and also a
 * hidden `<Activity>` (or StrictMode's rehearsal), after which the size is given back before the owner's
 * later drawing effects repaint. Declare it before those drawing effects.
 */
export function useCanvasBackingStoreRelease(ref: React.RefObject<CanvasSurface | null>, pixelWidth: number, pixelHeight: number): void {
    React.useLayoutEffect(() => {
        const canvas = ref.current;
        if (!canvas) return;
        if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
        if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    }, [ref, pixelWidth, pixelHeight]);
    React.useEffect(() => {
        const canvas = ref.current;
        return () => releaseCanvasBackingStore(canvas);
    }, [ref]);
}
