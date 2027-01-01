import * as React from 'react';
import { drawPlanetMarkFrame } from '@happier-dev/brand/planet';
import { useAnimatedReaction } from 'react-native-reanimated';

import type { VoiceMarkCanvasProps } from './voiceMarkCanvasTypes';
import { useCanvasBackingStoreRelease } from '@/components/ui/media/canvasBackingStore';

/**
 * Web renderer for the Voice mark.
 *
 * The web bundle keeps `@shopify/react-native-skia` out (CanvasKit is never loaded at startup; see
 * `LiquidFill.web.tsx`), so the same frame is painted into a plain 2D canvas: the same Brand
 * geometry, the same Brand `drawPlanetMarkFrame`, the same SharedValues. Painting happens only when one of
 * those values changes, so a settled mark draws once and then idles.
 */
export const VoiceMarkCanvas = React.memo(function VoiceMarkCanvas(props: VoiceMarkCanvasProps) {
    const { to, from, morph, pose, energy, flow, gather, leave } = props;
    const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
    const width = to.maxX - to.minX;
    const height = to.maxY - to.minY;
    const ratio = typeof window === 'undefined' ? 2 : Math.min(3, Math.max(2, window.devicePixelRatio || 1));
    useCanvasBackingStoreRelease(canvasRef, Math.ceil(width * ratio), Math.ceil(height * ratio));

    const paint = React.useCallback((m: number, p: number, e: number, f: number, g: number, l: number) => {
        const canvas = canvasRef.current;
        const context = canvas?.getContext('2d');
        if (!canvas || !context) return;
        context.setTransform(ratio, 0, 0, ratio, -to.minX * ratio, -to.minY * ratio);
        context.clearRect(to.minX, to.minY, width, height);
        drawPlanetMarkFrame(to, from, m, p, e, f, (x, y, radius, r, g, b, a) => {
            context.fillStyle = `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;
            context.beginPath();
            context.arc(x, y, radius, 0, Math.PI * 2);
            context.fill();
        }, g, l);
    }, [from, height, ratio, to, width]);

    // The reaction below is replaced a frame after a commit, so one started for an earlier look may still run: it
    // paints the look committed last, or reduced motion, which paints no further frame, would keep the earlier one.
    const committedPaint = React.useRef(paint);
    // Geometry or theme changed: repaint the current values once.
    React.useLayoutEffect(() => {
        committedPaint.current = paint;
        paint(morph.value, pose.value, energy.value, flow.value, gather.value, leave.value);
    }, [energy, flow, gather, leave, morph, paint, pose]);

    useAnimatedReaction(
        () => [morph.value, pose.value, energy.value, flow.value, gather.value, leave.value] as const,
        (next, previous) => {
            if (previous == null) return;
            if (next.every((value, index) => value === previous[index])) return;
            committedPaint.current(next[0], next[1], next[2], next[3], next[4], next[5]);
        },
        [energy, flow, gather, leave, morph, pose],
    );

    const canvasStyle = React.useMemo(() => ({
        position: 'absolute' as const,
        left: to.minX,
        top: to.minY,
        width,
        height,
        pointerEvents: 'none' as const,
    }), [height, to.minX, to.minY, width]);

    return React.createElement('canvas', {
        ref: canvasRef,
        width: Math.ceil(width * ratio),
        height: Math.ceil(height * ratio),
        'aria-hidden': true,
        style: canvasStyle,
    });
});
