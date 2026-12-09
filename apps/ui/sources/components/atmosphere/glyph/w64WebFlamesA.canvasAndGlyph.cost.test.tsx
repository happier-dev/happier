import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
    createLoadingMarkScene,
    fieldDotLayer,
    planetGlyphLayer,
    type GlyphFrame,
    type GlyphLayer,
} from '@happier-dev/brand/glyph-scene';
import { releaseCanvasBackingStore } from '@/components/ui/media/releaseCanvasBackingStore';
import { useCanvasBackingStoreRelease } from '@/components/ui/media/canvasBackingStore';

const spyState = vi.hoisted(() => ({
    sampleCalls: 0,
    rasterCalls: 0,
    drawImageCalls: 0,
    bodyRgbaReads: 0,
    createdCanvases: [] as Array<{
        canvas: HTMLCanvasElement;
        widthSets: number;
        heightSets: number;
        zeroWidthSets: number;
        zeroHeightSets: number;
    }>,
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
                const rawBodyRgba = new Uint8Array(16 * 16 * 4).fill(99);
                const trackedBodyRgba = new Proxy(rawBodyRgba, {
                    get(target, prop) {
                        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                            spyState.bodyRgbaReads += 1;
                        }
                        const value = Reflect.get(target, prop, target);
                        return typeof value === 'function' ? value.bind(target) : value;
                    },
                });
                return {
                    width: w,
                    height: h,
                    grid: { cell: [8, 16], cols: 4, rows: 2, origin: [0, 0] },
                    sprites: {
                        at: new Uint16Array([8, 8, 16, 16]),
                        glyph: new Uint8Array([1, 2]),
                        rgba: new Uint8Array([255, 255, 255, 200, 100, 150, 200, 255]),
                    },
                    field: null,
                    body: {
                        cols: 16,
                        rows: 16,
                        disc: { cx: 8, cy: 8, R: 6 },
                        rgba: trackedBodyRgba,
                        fadeMask: null,
                        clip: null,
                    },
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

function createTrackedCanvas(doc: Document, initialWidth = 300, initialHeight = 150) {
    let w = initialWidth;
    let h = initialHeight;
    const record = {
        canvas: null as unknown as HTMLCanvasElement,
        widthSets: 0,
        heightSets: 0,
        zeroWidthSets: 0,
        zeroHeightSets: 0,
    };
    const canvas = {
        get width() { return w; },
        set width(next: number) {
            record.widthSets += 1;
            if (next === 0) record.zeroWidthSets += 1;
            w = next;
        },
        get height() { return h; },
        set height(next: number) {
            record.heightSets += 1;
            if (next === 0) record.zeroHeightSets += 1;
            h = next;
        },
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
                createImageData(cw: number, ch: number) {
                    return { width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) };
                },
                putImageData() {},
                drawImage() { spyState.drawImageCalls += 1; },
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
    record.canvas = canvas;
    spyState.createdCanvases.push(record);
    return record;
}

const { GlyphSurface } = await import('./GlyphSurface.web');
const { createWebGlyphPainter } = await import('./glyphPainter.web');

describe('W64-WEB-FLAMES-A P0-W64-1 Canvas, GlyphSurface.web, and glyphPainter.web cost contracts', () => {
    let fakeDoc: Document;

    beforeEach(() => {
        spyState.sampleCalls = 0;
        spyState.rasterCalls = 0;
        spyState.drawImageCalls = 0;
        spyState.bodyRgbaReads = 0;
        spyState.createdCanvases = [];
        fakeDoc = {
            createElement(tag: string) {
                if (tag !== 'canvas') throw new Error(`Unexpected tag: ${tag}`);
                return createTrackedCanvas(fakeDoc, 300, 150).canvas;
            },
        } as unknown as Document;
    });

    afterEach(() => {
        standardCleanup();
    });

    it('T1a: releaseCanvasBackingStore skips redundant width/height setter writes when already 0 and skips already-lost WebGL contexts', () => {
        const tracked = createTrackedCanvas(fakeDoc, 128, 64);
        let loseContextCalls = 0;
        let lost = false;
        const fakeGl = {
            isContextLost: () => lost,
            getExtension: (name: string) => (name === 'WEBGL_lose_context' ? {
                loseContext() {
                    loseContextCalls += 1;
                    lost = true;
                },
            } : null),
        } as unknown as WebGL2RenderingContext;

        releaseCanvasBackingStore(tracked.canvas, fakeGl);
        expect(tracked.canvas.width).toBe(0);
        expect(tracked.canvas.height).toBe(0);
        expect(tracked.widthSets).toBe(1);
        expect(tracked.heightSets).toBe(1);
        expect(loseContextCalls).toBe(1);

        // Second release on the same already-zeroed canvas + already-lost context must perform 0 DOM/GL writes!
        releaseCanvasBackingStore(tracked.canvas, fakeGl);
        expect(tracked.widthSets).toBe(1);
        expect(tracked.heightSets).toBe(1);
        expect(loseContextCalls).toBe(1);
    });

    it('T1b: useCanvasBackingStoreRelease resizes directly without 0x0 teardown on dimension changes, and still frees on Activity hide and unmount', async () => {
        const tracked = createTrackedCanvas(fakeDoc, 64, 64);
        function Probe({ w, h, mode = 'visible' }: { w: number; h: number; mode?: 'visible' | 'hidden' }) {
            const ref = React.useRef<{ width: number; height: number } | null>(tracked.canvas);
            useCanvasBackingStoreRelease(ref, w, h);
            return React.createElement('div');
        }
        const Wrap = ({ w, h, mode = 'visible' }: { w: number; h: number; mode?: 'visible' | 'hidden' }) => (
            <React.Activity mode={mode}><Probe w={w} h={h} /></React.Activity>
        );

        const screen = await renderScreen(<Wrap w={64} h={64} />);
        expect(tracked.zeroWidthSets).toBe(0);
        expect(tracked.zeroHeightSets).toBe(0);

        // Resizing while mounted must update dimensions directly without calling releaseCanvasBackingStore (0x0 teardown)!
        await screen.update(<Wrap w={128} h={64} />);
        await screen.update(<Wrap w={128} h={96} />);
        expect(tracked.canvas.width).toBe(128);
        expect(tracked.canvas.height).toBe(96);
        expect(tracked.zeroWidthSets).toBe(0);
        expect(tracked.zeroHeightSets).toBe(0);

        // Hiding via Activity MUST release backing store to 0x0.
        await screen.update(<Wrap w={128} h={96} mode="hidden" />);
        expect(tracked.canvas.width).toBe(0);
        expect(tracked.canvas.height).toBe(0);

        // Revealing via Activity MUST restore dimensions before paint.
        await screen.update(<Wrap w={128} h={96} mode="visible" />);
        expect(tracked.canvas.width).toBe(128);
        expect(tracked.canvas.height).toBe(96);

        // Unmounting MUST release backing store to 0x0.
        await screen.unmount();
        expect(tracked.canvas.width).toBe(0);
        expect(tracked.canvas.height).toBe(0);
    });

    it('T2a: GlyphSurface.web mounts canvases at 0x0 (no unused 300x150 default buffer) and createWebGlyphPainter.dispose avoids redundant release when gl is null', async () => {
        const tracked = createTrackedCanvas(fakeDoc, 300, 150);
        const painter = createWebGlyphPainter(tracked.canvas, () => {}, () => {});
        expect(painter.ready).toBe(false);
        let releaseCheckCalls = 0;
        painter.dispose(() => {
            releaseCheckCalls += 1;
            return true;
        });
        await Promise.resolve();
        // When gl === null (2D still fallback), dispose should NOT schedule a redundant microtask release!
        expect(releaseCheckCalls).toBe(0);
        expect(tracked.widthSets).toBe(1);
        expect(tracked.heightSets).toBe(1);

        // Also verify GlyphSurface.web passes width={0} height={0} on its <canvas> elements.
        const initialProps: Array<{ width?: unknown; height?: unknown }> = [];
        let ready = 0;
        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    scene={() => [planetGlyphLayer({
                        geometry: { cx: 32, cy: 24, R: 18, rotate: 0, halo: { top: 1, right: 1, bottom: 1, left: 1 } },
                        intensity: 'quiet',
                        digits: false,
                    })]}
                    onReady={() => { ready += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            {
                createNodeMock: (element: { type?: unknown; props?: Record<string, unknown> }) => {
                    if (element.type !== 'canvas') return null;
                    initialProps.push({ width: element.props?.width, height: element.props?.height });
                    const w = typeof element.props?.width === 'number' ? element.props.width : 300;
                    const h = typeof element.props?.height === 'number' ? element.props.height : 150;
                    return createTrackedCanvas(fakeDoc, w, h).canvas;
                },
            },
        );
        await vi.waitFor(() => expect(ready).toBe(1));
        expect(initialProps).toEqual([
            { width: 0, height: 0 },
            { width: 0, height: 0 },
        ]);
        await screen.unmount();
    });

    it('T2b: GlyphSurface.web canonicalizes still field planet metadata and empty stirs/ripples, and keys Float32Array traveller scenes without RGBA byte scanning', async () => {
        const createNodeMock = (element: { type?: unknown; props?: Record<string, unknown> }) => {
            if (element.type !== 'canvas') return null;
            const w = typeof element.props?.width === 'number' ? element.props.width : 0;
            const h = typeof element.props?.height === 'number' ? element.props.height : 0;
            return createTrackedCanvas(fakeDoc, w, h).canvas;
        };

        // 1) Two still field scenes differing only in ignored planet fields (limb/rotate/halo) and empty stirs/ripples MUST share 1 cache entry!
        let ready1 = 0;
        const s1 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    scene={() => [fieldDotLayer({
                        mode: 'still',
                        strength: 0.6,
                        phaseS: 0,
                        planet: { cx: 32, cy: 24, R: 18, rotate: 0, limb: 6, halo: { top: 1, right: 1, bottom: 1, left: 1 } } as any,
                        stirs: [],
                        ripples: [],
                    })]}
                    onReady={() => { ready1 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready1).toBe(1));
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);
        await s1.unmount();

        let ready2 = 0;
        const s2 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    scene={() => [fieldDotLayer({
                        mode: 'still',
                        strength: 0.6,
                        phaseS: 0,
                        planet: { cx: 32, cy: 24, R: 18 },
                    })]}
                    onReady={() => { ready2 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready2).toBe(1));
        expect(spyState.sampleCalls).toBe(1);
        expect(spyState.rasterCalls).toBe(1);
        await s2.unmount();

        // 2) Loading mark scene (contains Float32Array `particles` in traveller layer) MUST produce a deterministic stillSceneKey
        // so paintWebStill skips scanning frame.body.rgba byte-by-byte AND hits cache on remount!
        spyState.bodyRgbaReads = 0;
        const loadingScene = createLoadingMarkScene();
        let ready3 = 0;
        const s3 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={64}
                    pixelRatio={1}
                    theme="dark"
                    scene={() => loadingScene(0) as readonly GlyphLayer[]}
                    onReady={() => { ready3 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready3).toBe(1));
        expect(spyState.bodyRgbaReads).toBe(0);
        expect(spyState.rasterCalls).toBe(2);
        await s3.unmount();

        let ready4 = 0;
        const s4 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={64}
                    pixelRatio={1}
                    theme="dark"
                    scene={() => loadingScene(0) as readonly GlyphLayer[]}
                    onReady={() => { ready4 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready4).toBe(1));
        expect(spyState.bodyRgbaReads).toBe(0);
        expect(spyState.sampleCalls).toBe(2);
        expect(spyState.rasterCalls).toBe(2);
        await s4.unmount();
    });
});
