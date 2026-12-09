import { Skia, type SkCanvas, type SkPaint } from '@shopify/react-native-skia';
import type { PlanetMarkDot } from './planetCanvasDots';

export function paintNativePlanetDots(canvas: SkCanvas, paint: SkPaint, dots: readonly PlanetMarkDot[], ink?: string) {
    if (dots.length === 0) return;
    if (ink) {
        const inkColor = Skia.Color(ink);
        paint.setColor(inkColor);
        for (const dot of dots) {
            paint.setAlphaf(dot.opacity);
            canvas.drawCircle(dot.x, dot.y, dot.r, paint);
        }
        return;
    }
    const colorBuffer = new Float32Array(4);
    colorBuffer[3] = 1;
    for (const dot of dots) {
        colorBuffer[0] = (dot.rgb[0] | 0) / 255;
        colorBuffer[1] = (dot.rgb[1] | 0) / 255;
        colorBuffer[2] = (dot.rgb[2] | 0) / 255;
        paint.setColor(colorBuffer);
        paint.setAlphaf(dot.opacity);
        canvas.drawCircle(dot.x, dot.y, dot.r, paint);
    }
}
