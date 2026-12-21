import * as React from 'react';
import { PixelRatio } from 'react-native';
import { BlendMode, Canvas, Picture, Skia, createPicture, useTypeface, type SkCanvas, type SkTypeface } from '@shopify/react-native-skia';
import { createPlanetScene, type PlanetScene, type PlanetSceneOptions } from '@happier-dev/brand/planet';

import { paintNativePlanetDots } from '@/components/atmosphere/planetCanvasPaintDots.native';
import { snapCanvasBox } from '@/components/ui/media/canvasBackingStore';

/** Static artwork for the public SceneArt style, fullness and digits choices. */
export const SceneArtAuthoredPlanet = React.memo(function SceneArtAuthoredPlanet({ options }: Readonly<{ options: PlanetSceneOptions }>) {
    const regular = useTypeface(require('@/assets/fonts/IBMPlexMono-Regular.ttf'));
    const strong = useTypeface(require('@/assets/fonts/IBMPlexMono-SemiBold.ttf'));
    const dpr = PixelRatio.get();
    const box = snapCanvasBox(options.view.w, options.view.h, dpr);
    const scene = React.useMemo(() => createPlanetScene({ ...options, dpr }), [dpr, options]);
    const picture = React.useMemo(() => {
        if (scene.cells.length && (!regular || !strong)) return null;
        return createPicture(canvas => paintNativeSceneArtPlanet(canvas, scene, regular, strong), { width: box.width, height: box.height });
    }, [box.height, box.width, regular, scene, strong]);
    // Skia retains the published picture until its native renderer finishes with it.
    const canvasStyle = React.useMemo(() => ({ width: box.width, height: box.height }), [box.height, box.width]);
    return <Canvas pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={canvasStyle}>
        {picture ? <Picture picture={picture} /> : null}
    </Canvas>;
});

/** Use the loaded typefaces directly. Skia 2.4.18's getTypeface adopts and can free a borrowed reference. */
export function paintNativeSceneArtPlanet(canvas: SkCanvas, scene: PlanetScene, regular: SkTypeface | null, strong: SkTypeface | null) {
    const paint = Skia.Paint(); paint.setAntiAlias(true);
    const fonts = new Map<string, {
        font: ReturnType<typeof Skia.Font>;
        halfCenterY: number;
        halfWidths: Map<string, number>;
    }>();
    const rgba = new Float32Array(4);
    const resolveFont = (over: boolean, fs: number, embolden: boolean) => {
        const size = Number(fs.toFixed(2));
        const key = `${over ? 1 : 0}:${embolden ? 1 : 0}:${size}`;
        let entry = fonts.get(key);
        if (entry) return entry;
        const typeface = over ? strong : regular;
        if (!typeface) throw new Error('Atmosphere mono typeface is unavailable');
        const font = Skia.Font(typeface, size);
        // Native Skia 2.4.18 reads a JSI number despite its shared boolean declaration.
        font.setEmbolden(Number(embolden) as unknown as boolean);
        const metrics = font.getMetrics();
        entry = { font, halfCenterY: (metrics.ascent + metrics.descent) / 2, halfWidths: new Map<string, number>() };
        fonts.set(key, entry);
        return entry;
    };
    const cells = (over: boolean) => {
        for (const cell of scene.cells) {
            if (cell.over !== over) continue;
            const entry = resolveFont(over, cell.fs, over && cell.cut);
            const { font, halfCenterY, halfWidths } = entry;
            let halfWidth = halfWidths.get(cell.ch);
            if (halfWidth === undefined) {
                halfWidth = font.getGlyphWidths(font.getGlyphIDs(cell.ch))[0] / 2;
                halfWidths.set(cell.ch, halfWidth);
            }
            rgba[0] = Math.round(cell.rgb[0]) / 255;
            rgba[1] = Math.round(cell.rgb[1]) / 255;
            rgba[2] = Math.round(cell.rgb[2]) / 255;
            rgba[3] = over ? Math.min(1, cell.a * (cell.cut ? 1.6 : 3.2)) : cell.a;
            paint.setColor(rgba);
            paint.setBlendMode(over && !cell.cut ? BlendMode.SrcATop : BlendMode.SrcOver);
            canvas.drawText(cell.ch, cell.x - halfWidth, cell.y - halfCenterY, paint, font);
        }
        paint.setBlendMode(BlendMode.SrcOver);
    };
    try {
        canvas.saveLayer();
        paintNativePlanetDots(canvas, paint, scene.body);
        cells(true);
        canvas.restore();
        paintNativePlanetDots(canvas, paint, scene.haze);
        cells(false);
    } finally {
        for (const { font } of fonts.values()) font.dispose();
        paint.dispose();
    }
}
