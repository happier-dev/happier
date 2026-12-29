import { describe, expect, it, vi } from 'vitest';
import type { GlyphFrame } from '@happier-dev/brand/glyph-scene';

import { paintWebStill, warmWebGlyphAtlas } from './glyphPainter.web';

type FakeCanvasRecord = {
    canvas: HTMLCanvasElement;
    createImageDataCalls: number;
    drawImageCalls: number;
    /** Draws that replace the target's own pixels, so nothing painted earlier shows through. */
    replacingDrawCalls: number;
    lastDrawnSource: unknown;
};

function createFakeDocument(loadFont = async () => {}) {
    const created: FakeCanvasRecord[] = [];
    const makeCanvas = (): HTMLCanvasElement => {
        const record: FakeCanvasRecord = {
            canvas: null as unknown as HTMLCanvasElement,
            createImageDataCalls: 0,
            drawImageCalls: 0,
            replacingDrawCalls: 0,
            lastDrawnSource: null,
        };
        const canvas = {
            width: 0,
            height: 0,
            ownerDocument: doc,
            getContext(kind: string) {
                if (kind !== '2d') return null;
                return {
                    canvas,
                    globalCompositeOperation: 'source-over',
                    fillStyle: '#000',
                    createImageData(w: number, h: number) {
                        record.createImageDataCalls++;
                        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
                    },
                    fillText() {},
                    getImageData(_x: number, _y: number, w: number, h: number) {
                        return { data: new Uint8ClampedArray(w * h * 4).fill(255) };
                    },
                    putImageData() {},
                    drawImage(this: { globalCompositeOperation: string }, source: unknown) {
                        if (this.globalCompositeOperation === 'copy') record.replacingDrawCalls++;
                        record.drawImageCalls++;
                        record.lastDrawnSource = source;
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
        record.canvas = canvas;
        created.push(record);
        return canvas;
    };
    const doc = {
        fonts: { load: loadFont },
        createElement(tag: string) {
            if (tag !== 'canvas') throw new Error(`Unexpected element: ${tag}`);
            return makeCanvas();
        },
    } as unknown as Document;
    return {
        doc,
        created,
        makeTarget: () => makeCanvas(),
        totalRasterPasses: () => created.reduce((sum, entry) => sum + entry.createImageDataCalls, 0),
    };
}

function makeFrame(overrides: Partial<GlyphFrame> = {}): GlyphFrame {
    return {
        width: 32,
        height: 32,
        grid: { cell: [8, 16], cols: 4, rows: 2, origin: [0, 0] },
        sprites: {
            at: new Uint16Array([8, 8, 16, 16]),
            glyph: new Uint8Array([1, 2]),
            rgba: new Uint8Array([255, 255, 255, 200, 100, 150, 200, 255]),
        },
        field: null,
        body: null,
        ...overrides,
    };
}

function makeAtlas(fill = 200) {
    const width = 8 * 32;
    const height = 16;
    const pixels = new Uint8Array(width * height * 4).fill(fill);
    return { width, height, pixels };
}

it('paints the Home planet when the preferred web font fails to load', async () => {
    const env = createFakeDocument(async () => { throw new Error('font download failed'); });
    vi.stubGlobal('document', env.doc);
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
    try {
        const frame = makeFrame();
        const atlas = await warmWebGlyphAtlas(frame.grid, 1);
        expect(atlas.pixels.some((pixel) => pixel > 0)).toBe(true);
        const target = env.makeTarget();
        paintWebStill(target, frame, atlas);
        expect(env.created.find((entry) => entry.canvas === target)?.drawImageCalls).toBe(1);
    } finally { vi.unstubAllGlobals(); }
});

describe('paintWebStill bounded raster cache (B4)', () => {
    it('reuses the composed still canvas on identical Home re-entry instead of re-rasterizing pixels', () => {
        const env = createFakeDocument();
        const atlas = makeAtlas();
        const targetA = env.makeTarget();
        const targetB = env.makeTarget();
        const frameA = makeFrame();
        const frameB = makeFrame(); // Fresh typed arrays with identical bytes (simulating remount!)

        paintWebStill(targetA, frameA, atlas);
        expect(env.totalRasterPasses()).toBe(1);

        // Re-entry with a brand-new target canvas and newly sampled identical frame skips rasterization completely!
        paintWebStill(targetB, frameB, atlas);
        expect(env.totalRasterPasses()).toBe(1);
        const targetBRecord = env.created.find(entry => entry.canvas === targetB)!;
        expect(targetBRecord.replacingDrawCalls).toBe(1);
        expect(targetBRecord.drawImageCalls).toBe(1);
    });

    it('re-renders on any sprite, colour, size, or atlas change', () => {
        const env = createFakeDocument();
        const atlasA = makeAtlas(200);
        const atlasB = makeAtlas(120);
        const target = env.makeTarget();

        paintWebStill(target, makeFrame(), atlasA);
        expect(env.totalRasterPasses()).toBe(1);

        // Sprite RGBA colour change (e.g. theme change) MUST miss and re-rasterize!
        const recolored = makeFrame({
            sprites: {
                at: new Uint16Array([8, 8, 16, 16]),
                glyph: new Uint8Array([1, 2]),
                rgba: new Uint8Array([10, 20, 30, 200, 100, 150, 200, 255]),
            },
        });
        paintWebStill(target, recolored, atlasA);
        expect(env.totalRasterPasses()).toBe(2);

        // Atlas pixel change (e.g. font load / DPR change) MUST miss and re-rasterize!
        paintWebStill(target, makeFrame(), atlasB);
        expect(env.totalRasterPasses()).toBe(3);

        // Size change MUST miss and re-rasterize!
        paintWebStill(target, makeFrame({ width: 64, height: 32 }), atlasA);
        expect(env.totalRasterPasses()).toBe(4);
    });

    it('evicts oldest cached canvases deterministically and releases their backing store, and isolates separate documents', () => {
        const envA = createFakeDocument();
        const envB = createFakeDocument();
        const atlas = makeAtlas();
        const targetA = envA.makeTarget();
        const targetB = envB.makeTarget();

        // Populate 20 distinct frames (> cache entry cap of 16) in document A.
        for (let i = 0; i < 20; i++) {
            paintWebStill(targetA, makeFrame({
                sprites: {
                    at: new Uint16Array([8, 8, 16, 16]),
                    glyph: new Uint8Array([1, i % 10]),
                    rgba: new Uint8Array([i, 255, 255, 200, 100, 150, 200, 255]),
                },
            }), atlas);
        }
        expect(envA.totalRasterPasses()).toBe(20);

        // Evicted oldest canvases had their backing store released (width/height reset to 0).
        const releasedOffscreen = envA.created.filter(entry => entry.canvas !== targetA && entry.canvas.width === 0 && entry.canvas.height === 0);
        expect(releasedOffscreen.length).toBeGreaterThanOrEqual(4);

        // Most recent frame (i=19) is still cached (hit!).
        paintWebStill(targetA, makeFrame({
            sprites: {
                at: new Uint16Array([8, 8, 16, 16]),
                glyph: new Uint8Array([1, 19 % 10]),
                rgba: new Uint8Array([19, 255, 255, 200, 100, 150, 200, 255]),
            },
        }), atlas);
        expect(envA.totalRasterPasses()).toBe(20);

        // Document B does NOT share Document A's cached canvas elements.
        paintWebStill(targetB, makeFrame({
            sprites: {
                at: new Uint16Array([8, 8, 16, 16]),
                glyph: new Uint8Array([1, 19 % 10]),
                rgba: new Uint8Array([19, 255, 255, 200, 100, 150, 200, 255]),
            },
        }), atlas);
        expect(envB.totalRasterPasses()).toBe(1);
    });
});
