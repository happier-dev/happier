import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { GlyphFrame, GlyphLayer } from '@happier-dev/brand/glyph-scene';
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
                motion?: Readonly<{ time?: number }>,
            ): GlyphFrame => {
                spyState.sampleCalls += 1;
                const w = Math.max(1, Math.round(scene.view.w * scene.dpr));
                const h = Math.max(1, Math.round(scene.view.h * scene.dpr));
                const planetLayer = scene.layers.find(
                    (layer): layer is Extract<GlyphLayer, { kind: 'planet' }> => layer.kind === 'planet',
                );
                const cy = Math.round(planetLayer?.geometry?.cy ?? 8);
                const timeByte = planetLayer?.assemble ? Math.round((motion?.time ?? 0) * 10) & 255 : 0;
                return {
                    width: w,
                    height: h,
                    grid: { cell: [8, 16], cols: 4, rows: 2, origin: [0, 0] },
                    sprites: {
                        at: new Uint16Array([8, cy % 65535, 16, 16]),
                        glyph: new Uint8Array([1, (2 + timeByte) & 255]),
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
            return actual.rasterGlyphFrame(...args);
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
            if (kind === 'webgl2') return null; // Force still fallback (Headless Chromium J1/J3/J4 path)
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

describe('GlyphSurface.web cross-route still-cache contracts (W29-G)', () => {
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

    const makeStaticHomePlanetLayers = (cy = 200): readonly GlyphLayer[] => [
        {
            kind: 'field',
            mode: 'still',
            strength: 0.6,
            phaseS: -1.25,
            planet: { cx: 320, cy, R: 120 },
        } as unknown as GlyphLayer,
        {
            kind: 'planet',
            geometry: { cx: 320, cy, R: 120 },
            intensity: 'quiet',
            digits: true,
            digitTimeS: 0,
        } as unknown as GlyphLayer,
    ];

    it('hits cached still across J1 field-calm (seconds=5) -> J4 resting Home reveal (motion=null, seconds=0) with 0 sample/raster calls', async () => {
        let readyCount1 = 0;
        const fieldCalmMotion: GlyphMotion = {
            kind: 'field-calm',
            epoch: performance.now(),
            durationS: 5,
            onSettled: () => {},
        };

        const screen1 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    motion={fieldCalmMotion}
                    scene={() => makeStaticHomePlanetLayers(200)}
                    onReady={() => { readyCount1 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(readyCount1).toBe(1));
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);
        await screen1.unmount();

        // J4 Home reveal remounts HomePlanet with motion=null (seconds=0) while layers are identical static still layers.
        let readyCount2 = 0;
        const drawBefore = spyState.drawImageCalls;
        const screen2 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    motion={null}
                    scene={() => makeStaticHomePlanetLayers(200)}
                    onReady={() => { readyCount2 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(readyCount2).toBe(1));
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);
        expect(spyState.drawImageCalls).toBeGreaterThan(drawBefore);
        await screen2.unmount();
    });

    it('retains two full-window DPR=2 route stills (Home + /new) simultaneously without evicting Home on route reveal', async () => {
        // Two 1440x960 @ DPR=2 canvases = 2 x 22.1 MiB = 44.2 MiB (> old 32 MiB cap, <= 64 MiB budget).
        let readyHome1 = 0;
        const home1 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={1440}
                    height={960}
                    pixelRatio={2}
                    theme="dark"
                    scene={() => makeStaticHomePlanetLayers(210)}
                    onReady={() => { readyHome1 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(readyHome1).toBe(1));
        expect(spyState.rasterCalls).toBe(1);
        await home1.unmount();

        let readyNew = 0;
        const newRoute = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={1440}
                    height={960}
                    pixelRatio={2}
                    theme="dark"
                    scene={() => makeStaticHomePlanetLayers(260)}
                    onReady={() => { readyNew += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(readyNew).toBe(1));
        expect(spyState.rasterCalls).toBe(2);
        await newRoute.unmount();

        // Returning to Home must hit the cached Home still bitmap (0 new rasters!).
        let readyHome2 = 0;
        const home2 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={1440}
                    height={960}
                    pixelRatio={2}
                    theme="dark"
                    scene={() => makeStaticHomePlanetLayers(210)}
                    onReady={() => { readyHome2 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(readyHome2).toBe(1));
        expect(spyState.sampleCalls).toBe(2);
        expect(spyState.rasterCalls).toBe(2);
        await home2.unmount();
    });

    it('still keys time-dependent scenes (assemble) by seconds so distinct animation timestamps do not collide', async () => {
        const makeAnimatedLayers = (): readonly GlyphLayer[] => [{
            kind: 'planet',
            geometry: { cx: 320, cy: 200, R: 120 },
            intensity: 'quiet',
            digits: false,
            assemble: { startS: 0, durationS: 2 },
        } as unknown as GlyphLayer];

        let ready1 = 0;
        const screen1 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    motion={{ kind: 'sequence', readTimeS: () => 0.4, continues: () => false }}
                    scene={makeAnimatedLayers}
                    onReady={() => { ready1 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready1).toBe(1));
        expect(spyState.sampleCalls).toBe(1);
        await screen1.unmount();

        let ready2 = 0;
        const screen2 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    motion={{ kind: 'sequence', readTimeS: () => 1.6, continues: () => false }}
                    scene={makeAnimatedLayers}
                    onReady={() => { ready2 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready2).toBe(1));
        expect(spyState.sampleCalls).toBe(2);
        await screen2.unmount();
    });
});
