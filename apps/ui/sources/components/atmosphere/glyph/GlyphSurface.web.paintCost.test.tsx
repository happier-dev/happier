import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import type { GlyphFrame, GlyphLayer } from '@happier-dev/brand/glyph-scene';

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
            return (scene: Parameters<ReturnType<typeof actual.createGlyphFrameSampler>>[0]): GlyphFrame => {
                spyState.sampleCalls += 1;
                const w = Math.max(1, Math.round(scene.view.w * scene.dpr));
                const h = Math.max(1, Math.round(scene.view.h * scene.dpr));
                const firstLayer = scene.layers[0] as { geometry?: { cy?: number } } | undefined;
                const cy = Math.round(firstLayer?.geometry?.cy ?? 8);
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
            return actual.rasterGlyphFrame(...args);
        },
    };
});

function createFakeCanvas(doc: Document, gl?: WebGL2RenderingContext): HTMLCanvasElement {
    const canvas = Object.assign(new EventTarget(), {
        width: 0,
        height: 0,
        dataset: {} as Record<string, string>,
        style: { visibility: 'hidden' },
        ownerDocument: doc,
        getContext(kind: string) {
            if (kind === 'webgl2') return gl ?? null;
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
    }) as unknown as HTMLCanvasElement;
    return canvas;
}

const { GlyphSurface } = await import('./GlyphSurface.web');

describe('GlyphSurface.web still-paint & visibility cost contracts (W24-D)', () => {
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

    const makePlanetLayers = (cy = 200): readonly GlyphLayer[] => [{
        kind: 'planet',
        geometry: { cx: 320, cy, R: 120 },
        intensity: 'quiet',
        digits: true,
    } as unknown as GlyphLayer];

    it('paints exactly one visible fallback after WebGL loss with reduced motion enabled', async () => {
        // The real web painter and clock run against a GPU boundary that accepts WebGL calls.
        const newResource = () => ({});
        const draw = vi.fn();
        const gl = new Proxy({
            getExtension: () => null, isContextLost: () => false,
            createProgram: newResource, createShader: newResource, createTexture: newResource,
            createVertexArray: newResource, createBuffer: newResource,
            getShaderParameter: () => true, getProgramParameter: () => true, drawArraysInstanced: draw,
        }, {
            get: (target, key) => Reflect.get(target, key) ?? (/^[A-Z_0-9]+$/.test(String(key)) ? 0 : () => {}),
        }) as unknown as WebGL2RenderingContext;
        const canvas = createFakeCanvas(fakeDoc, gl);
        const fallback = createFakeCanvas(fakeDoc);
        const painted = vi.fn();
        const canvases = [canvas, fallback];
        setReducedMotionPreferenceOverride(true);
        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface width={64} height={48} pixelRatio={1} theme="dark" scene={makePlanetLayers(213)} onWebPaint={painted} />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock: (element) => element.type === 'canvas' ? canvases.shift() : null },
        );
        try {
            await vi.waitFor(() => expect(canvas.style.visibility).toBe('visible'));
            expect(fallback.style.visibility).toBe('hidden');
            expect(draw).toHaveBeenCalled();
            painted.mockClear();
            const loss = new Event('webglcontextlost', { cancelable: true });
            await act(() => { canvas.dispatchEvent(loss); });
            expect(loss.defaultPrevented).toBe(true);
            expect(canvas.style.visibility).toBe('hidden');
            expect(fallback.style.visibility).toBe('visible');
            expect(painted.mock.calls).toEqual([[fallback]]);
            expect(spyState.rasterCalls).toBe(1);
        } finally {
            await screen.unmount();
            setReducedMotionPreferenceOverride(null);
        }
    });

    it('skips sample() and paintWebStill() when a parent re-render passes a fresh scene closure with identical layers', async () => {
        let readyCount = 0;
        const makeScene = (cy: number) => () => makePlanetLayers(cy);

        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface width={64} height={48} dpr={1} pixelRatio={1} theme="dark" scene={makeScene(200)} onReady={() => { readyCount += 1; }} />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(readyCount).toBe(1));
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);

        // Fresh scene closure reference returning structurally identical layers must do 0 extra sample/raster work!
        await screen.update(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface width={64} height={48} dpr={1} pixelRatio={1} theme="dark" scene={makeScene(200)} onReady={() => { readyCount += 1; }} />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);

        // Visibility hide -> show without unmounting must also do 0 redundant sample/raster work!
        await screen.update(
            <PluginSurfaceFocusEligibilityProvider active={false}>
                <GlyphSurface width={64} height={48} dpr={1} pixelRatio={1} theme="dark" scene={makeScene(200)} onReady={() => { readyCount += 1; }} />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        await screen.update(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface width={64} height={48} dpr={1} pixelRatio={1} theme="dark" scene={makeScene(200)} onReady={() => { readyCount += 1; }} />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);

        // Changing actual geometry MUST re-sample and re-raster!
        await screen.update(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface width={64} height={48} dpr={1} pixelRatio={1} theme="dark" scene={makeScene(260)} onReady={() => { readyCount += 1; }} />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        expect(spyState.sampleCalls).toBe(2);
        expect(spyState.rasterCalls).toBe(2);
    });

    it('blits cached still canvas on remount/reveal of an identical scene without calling sample() or rasterGlyphFrame()', async () => {
        let readyCount = 0;
        const makeScene = () => () => makePlanetLayers(180);

        const screen1 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface width={64} height={48} pixelRatio={1} theme="dark" scene={makeScene()} onReady={() => { readyCount += 1; }} />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(readyCount).toBe(1));
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);
        await screen1.unmount();

        // Simulate J3 Home reveal / remount with a brand-new canvas and fresh scene closure of the same visual scene.
        let readyCount2 = 0;
        const drawBefore = spyState.drawImageCalls;
        const screen2 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface width={64} height={48} pixelRatio={1} theme="dark" scene={makeScene()} onReady={() => { readyCount2 += 1; }} />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(readyCount2).toBe(1));

        // Cost contract: remounting the same still scene hits the scene-key cache BEFORE sample() and rasterGlyphFrame(),
        // blitting the cached bitmap via drawImage!
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);
        expect(spyState.drawImageCalls).toBeGreaterThan(drawBefore);
        await screen2.unmount();
    });
});
