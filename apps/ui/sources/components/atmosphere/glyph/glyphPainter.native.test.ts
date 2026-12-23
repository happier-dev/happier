import { expect, it, vi } from 'vitest';
import { createLoadingMarkScene, fieldDotLayer, frontGlyphLayer, glyphFrame, loadingMarkSize, planetGlyphLayer } from '@happier-dev/brand/glyph-scene';
import { horizonPlanetGeometry } from '@happier-dev/brand/planet-placement';

import { createNativeGlyphPainter, warmNativeGlyphAtlas } from './glyphPainter.native';

const native = vi.hoisted(() => ({
    transformAllocations: 0,
    images: 0,
    imageSizes: [] as string[],
    atlasDraws: 0,
    sprites: [] as [number, number, number, number][],
}));

vi.mock('@shopify/react-native-skia', async () => {
    const { createReactNativeSkiaGlyphMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    return createReactNativeSkiaGlyphMock({
        onTransform: () => { native.transformAllocations++; },
        onImage: (info) => { native.images++; native.imageSizes.push(`${info.width}x${info.height}`); },
        onAtlas: (sources, transforms, colours) => {
            expect(sources).toHaveLength(transforms.length);
            expect(colours).toHaveLength(transforms.length);
            native.atlasDraws++;
            for (let i = 0; i < transforms.length; i++) {
                native.sprites.push([sources[i].x, transforms[i].x, transforms[i].y, Math.round(colours[i][3] * 255)]);
            }
        },
    });
});

vi.mock('./glyphAtlas.native', async () => {
    const { createGlyphAtlasRasterMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    return { glyphAtlas: createGlyphAtlasRasterMock };
});

it('streams all field and planet glyphs in painter order using transforms reserved before a frame', async () => {
    const width = 390;
    const height = 600;
    const frame = glyphFrame({ view: { w: width, h: height }, dpr: 1, theme: 'light', layers: [
        fieldDotLayer({ mode: 'still' }),
        planetGlyphLayer({ geometry: horizonPlanetGeometry({ width, height }, { phone: true, composerTop: 260 }),
            intensity: 'quiet', digits: true, fade: { from: 400, to: 560 } }),
    ] });
    const painter = createNativeGlyphPainter(frame.grid, 1, await warmNativeGlyphAtlas(frame.grid, 1));
    try {
        painter.reserveSpriteBatch(width, height);
        const initialAllocations = native.transformAllocations;
        const [w, h] = frame.grid.cell;
        const batches = [frame.field!.sprites, frame.sprites];
        const slots = frame.grid.cols * frame.grid.rows;
        expect(initialAllocations).toBe(slots);
        expect(batches[0].glyph.length).toBeGreaterThan(slots);
        expect(batches[1].glyph.length).toBeGreaterThan(slots);
        painter.paint(frame).dispose();
        expect(native.transformAllocations - initialAllocations).toBe(0);
        expect(native.sprites).toEqual(batches.flatMap(({ at, glyph, rgba }) => Array.from(glyph, (tile, i) => [
            tile * w, at[i * 2] - w / 2, at[i * 2 + 1] - h / 2, rgba[i * 4 + 3],
        ])));
        expect(native.atlasDraws).toBe(batches.reduce((draws, batch) => draws + Math.ceil(batch.glyph.length / slots), 0));

        const initializedImages = native.images;
        native.sprites.length = 0;
        painter.paint(frame).dispose();
        expect(native.transformAllocations).toBe(initialAllocations);
        expect(native.images).toBe(initializedImages);
    } finally {
        painter.dispose();
    }
});

it("clips the Loading mark's body to its own silhouette, its mask uploaded once while the mark breathes", async () => {
    const scene = createLoadingMarkScene();
    const view = { w: loadingMarkSize, h: loadingMarkSize };
    const frames = [0, 0.7].map(seconds => glyphFrame({ view, dpr: 2, theme: 'dark', layers: scene(seconds) }, { time: seconds }));
    const mask = frames[0].body!.clip!.mask;
    expect(frames[1].body!.clip!.mask).toBe(mask);
    expect(frames[1].body!.clip!.rect).not.toEqual(frames[0].body!.clip!.rect);
    const painter = createNativeGlyphPainter(frames[0].grid, 2, await warmNativeGlyphAtlas(frames[0].grid, 2));
    try {
        native.imageSizes.length = 0;
        for (const frame of frames) painter.paint(frame).dispose();
        expect(native.imageSizes.filter(size => size === `${mask.width}x${mask.height}`)).toHaveLength(1);
    } finally {
        painter.dispose();
    }
});

it('sets a page cover on whole pixels, so an odd cell width leaves no seam between cells', async () => {
    // Most Android phones: 2.625 pixels a point makes a cell 21 pixels wide.
    const dpr = 2.625;
    const frame = glyphFrame({ view: { w: 80, h: 80 }, dpr, theme: 'light', layers: [frontGlyphLayer({
        shape: 'horizontal', rect: { x: 0, y: 0, width: 80, height: 80 }, front: 400, band: 8, ragged: 0, alpha: 1,
        ink: [0, 0, 0], mode: 'decode', cover: [255, 255, 255],
    })] });
    const [w, h] = frame.grid.cell;
    expect(w % 2).toBe(1);
    const painter = createNativeGlyphPainter(frame.grid, dpr, await warmNativeGlyphAtlas(frame.grid, dpr));
    try {
        native.sprites.length = 0;
        painter.paint(frame).dispose();
        const covers = native.sprites.filter(([tile]) => tile === 20 * w);
        expect(covers.length).toBeGreaterThan(0);
        expect(covers.filter(([, x, y]) => x % w !== 0 || y % h !== 0)).toEqual([]);
    } finally {
        painter.dispose();
    }
});
