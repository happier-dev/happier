import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { fieldDotLayer, glyphFieldDurationS, planetGlyphLayer, type GlyphFrame, type GlyphLayer } from '@happier-dev/brand/glyph-scene';
import type { GlyphMotion } from './glyphSurfaceTypes';

const spyState = vi.hoisted(() => ({
    sampleCalls: 0,
    rasterCalls: 0,
    drawImageCalls: 0,
}));

vi.mock('@happier-dev/brand/glyph-scene', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/brand/glyph-scene')>();
    return {
        ...actual,
        createGlyphFrameSampler: () => {
            return (
                scene: Parameters<ReturnType<typeof actual.createGlyphFrameSampler>>[0],
                _motion?: Readonly<{ time?: number }>,
            ): GlyphFrame => {
                spyState.sampleCalls += 1;
                const w = Math.max(1, Math.round(scene.view.w * scene.dpr));
                const h = Math.max(1, Math.round(scene.view.h * scene.dpr));
                const planetLayer = scene.layers.find(
                    (layer): layer is Extract<GlyphLayer, { kind: 'planet' }> => layer.kind === 'planet',
                );
                const cy = Math.round(planetLayer?.geometry?.cy ?? 8);
                return {
                    width: w,
                    height: h,
                    grid: { cell: [8, 16], cols: 4, rows: 2, origin: [0, 0] },
                    sprites: {
                        at: new Uint16Array([8, cy % 65535, 16, 16]),
                        glyph: new Uint8Array([1, 2]),
                        rgba: new Uint8Array([255, 255, 255, 200, 100, 150, 200, 255]),
                    },
                    field: null,
                    body: null,
                };
            };
        },
    };
});

vi.mock('./glyphRaster.web', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./glyphRaster.web')>();
    return {
        ...actual,
        warmGlyphAtlas: async () => ({
            width: 256,
            height: 16,
            pixels: new Uint8Array(256 * 16 * 4).fill(180),
        }),
        rasterGlyphFrame: (...args: Parameters<typeof actual.rasterGlyphFrame>) => {
            spyState.rasterCalls += 1;
            const [canvases, frame] = args;
            canvases.composed.width = frame.width;
            canvases.composed.height = frame.height;
            return true;
        },
    };
});

function createFakeCanvas(doc: Document): HTMLCanvasElement {
    const canvas = {
        width: 0,
        height: 0,
        dataset: {} as Record<string, string>,
        style: { visibility: 'hidden' },
        ownerDocument: doc,
        addEventListener() {},
        removeEventListener() {},
        getContext(kind: string) {
            if (kind === 'webgl2') return null;
            if (kind !== '2d') return null;
            return {
                canvas,
                globalCompositeOperation: 'source-over',
                fillStyle: '#000',
                createImageData(w: number, h: number) {
                    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
                },
                putImageData() {},
                drawImage() {
                    spyState.drawImageCalls += 1;
                },
                clearRect() {},
                save() {},
                restore() {},
                beginPath() {},
                arc() {},
                clip() {},
                createPattern() { return '#fff'; },
                fillRect() {},
            };
        },
    } as unknown as HTMLCanvasElement;
    return canvas;
}

const { GlyphSurface } = await import('./GlyphSurface.web');
const { paintWebStill, paintCachedWebStill } = await import('./glyphPainter.web');

describe('W51-C GlyphSurface.web & glyphPainter.web still-cache cost contracts', () => {
    let fakeDoc: Document;

    beforeEach(() => {
        spyState.sampleCalls = 0;
        spyState.rasterCalls = 0;
        spyState.drawImageCalls = 0;
        fakeDoc = {
            createElement(tag: string) {
                if (tag !== 'canvas') throw new Error(`Unexpected tag: ${tag}`);
                return createFakeCanvas(fakeDoc);
            },
        } as unknown as Document;
    });

    afterEach(() => {
        standardCleanup();
    });

    const createNodeMock = (element: { type?: unknown }) => (
        element.type === 'canvas' ? createFakeCanvas(fakeDoc) : null
    );

    it('canonicalizes settled field-calm + settled planet.settle so post-settle still render hits cache with 0 extra rasters', async () => {
        const geometry = { cx: 320, cy: 210, R: 120, rotate: 0, halo: { top: 0, right: 0, bottom: 0, left: 0 } } as const;
        let ready1 = 0;
        const fieldCalmMotion: GlyphMotion = {
            kind: 'field-calm',
            epoch: performance.now(),
            durationS: glyphFieldDurationS,
            onSettled: () => {},
        };

        // 1) Initial still render while field-calm motion + planet settle have just completed (seconds = glyphFieldDurationS = 5).
        const screen1 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    motion={fieldCalmMotion}
                    scene={(seconds) => [
                        fieldDotLayer({
                            mode: 'animated',
                            strength: 0.6,
                            planet: geometry,
                            phaseS: 0,
                            elapsedS: seconds,
                            stampTimeS: seconds,
                            stirs: [],
                            ripples: [],
                        }),
                        planetGlyphLayer({
                            geometry,
                            intensity: 'quiet',
                            digits: true,
                            digitTimeS: 0,
                            settle: { startS: 0, durationS: 1.5 },
                        }),
                    ]}
                    onReady={() => { ready1 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready1).toBe(1));
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);
        await screen1.unmount();

        // 2) Post-settle Home render (motion=null, field mode='still', settle=undefined) MUST hit the cached still!
        let ready2 = 0;
        const drawBefore = spyState.drawImageCalls;
        const screen2 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    motion={null}
                    scene={() => [
                        fieldDotLayer({
                            mode: 'still',
                            strength: 0.6,
                            planet: geometry,
                            phaseS: 0,
                        }),
                        planetGlyphLayer({
                            geometry,
                            intensity: 'quiet',
                            digits: true,
                            digitTimeS: 0,
                        }),
                    ]}
                    onReady={() => { ready2 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready2).toBe(1));
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);
        expect(spyState.drawImageCalls).toBeGreaterThan(drawBefore);
        await screen2.unmount();

        // 3) Control: an active unexpired ripple MUST NOT collide with the settled still cache!
        let ready3 = 0;
        const screen3 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    motion={fieldCalmMotion}
                    scene={(seconds) => [
                        fieldDotLayer({
                            mode: 'animated',
                            strength: 0.6,
                            planet: geometry,
                            phaseS: 0,
                            elapsedS: seconds,
                            stampTimeS: seconds,
                            stirs: [],
                            ripples: [{ x: 10, y: 10, at: seconds - 0.5 }],
                        }),
                        planetGlyphLayer({
                            geometry,
                            intensity: 'quiet',
                            digits: true,
                            digitTimeS: 0,
                        }),
                    ]}
                    onReady={() => { ready3 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready3).toBe(1));
        expect(spyState.sampleCalls).toBe(2);
        expect(spyState.rasterCalls).toBe(2);
        await screen3.unmount();
    });

    it('skips full-buffer stillFrameCacheKey RGBA byte hashing in paintWebStill when a deterministic sceneKey is supplied', () => {
        const targetA = createFakeCanvas(fakeDoc);
        const targetB = createFakeCanvas(fakeDoc);
        const atlas = { width: 256, height: 16, pixels: new Uint8Array(256 * 16 * 4).fill(180) };
        let bodyRgbaReads = 0;
        const rawBodyRgba = new Uint8Array(64 * 64 * 4).fill(42);
        const trackedBodyRgba = new Proxy(rawBodyRgba, {
            get(target, prop) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                    bodyRgbaReads += 1;
                }
                const value = Reflect.get(target, prop, target);
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
        const frame: GlyphFrame = {
            width: 64,
            height: 48,
            grid: { cell: [8, 16], cols: 8, rows: 3, origin: [0, 0] },
            sprites: {
                at: new Uint16Array([8, 8]),
                glyph: new Uint8Array([1]),
                rgba: new Uint8Array([255, 255, 255, 255]),
            },
            field: null,
            body: {
                cols: 64,
                rows: 64,
                disc: { cx: 32, cy: 24, R: 20 },
                rgba: trackedBodyRgba,
                fadeMask: null,
                clip: null,
            },
        };

        paintWebStill(targetA, frame, atlas, 'w51c-scene-key-1');
        expect(spyState.rasterCalls).toBe(1);
        // Cost contract: when sceneKey is provided, paintWebStill must NOT scan frame.body.rgba byte-by-byte!
        expect(bodyRgbaReads).toBe(0);

        // And paintCachedWebStill MUST hit on the stored sceneKey with 0 new raster calls!
        expect(paintCachedWebStill(targetB, 'w51c-scene-key-1', 64, 48)).toBe(true);
        expect(spyState.rasterCalls).toBe(1);
    });
});
