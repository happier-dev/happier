import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOT_ICONS, dotIconDots, paintDotIcon } from './doticon.js';

describe('doticon rasterization cache and draw batching', () => {
    const orig = {
        window: globalThis.window,
        document: globalThis.document,
        Path2D: globalThis.Path2D,
    };

    afterEach(() => {
        Object.assign(globalThis, orig);
    });

    it('caches theme-independent raster coverage across repeat paints and theme toggles (1 getImageData instead of N)', () => {
        let getImageDataCalls = 0;
        let fillCalls = 0;
        let scratchCanvasesCreated = 0;

        class FakePath2D {
            addPath() {}
            roundRect() {}
            arc() {}
        }

        const makeCtx = () => ({
            fillStyle: '',
            strokeStyle: '',
            lineCap: '',
            lineJoin: '',
            lineWidth: 1,
            fillRect: vi.fn(),
            clearRect: vi.fn(),
            setTransform: vi.fn(),
            save: vi.fn(),
            restore: vi.fn(),
            translate: vi.fn(),
            createLinearGradient: () => ({ addColorStop: vi.fn() }),
            fill: () => {
                fillCalls += 1;
            },
            stroke: vi.fn(),
            beginPath: vi.fn(),
            moveTo: vi.fn(),
            arc: vi.fn(),
            getImageData: (_x: number, _y: number, w: number, h: number) => {
                getImageDataCalls += 1;
                const data = new Uint8ClampedArray(w * h * 4);
                // Produce a deterministic non-empty square so dot sampling emits many dots.
                for (let py = 4; py < h - 4; py += 1) {
                    for (let px = 4; px < w - 4; px += 1) {
                        const idx = (py * w + px) * 4;
                        data[idx] = 200;
                        data[idx + 1] = 200;
                        data[idx + 2] = 200;
                        data[idx + 3] = 255;
                    }
                }
                return { width: w, height: h, data };
            },
        });

        const makeCanvas = () => {
            const ctx = makeCtx();
            return {
                width: 0,
                height: 0,
                style: {} as Record<string, string>,
                getContext: () => ctx,
                ctx,
            };
        };

        Object.assign(globalThis, {
            window: { devicePixelRatio: 1 },
            Path2D: FakePath2D,
            document: {
                createElement: () => {
                    scratchCanvasesCreated += 1;
                    return makeCanvas();
                },
            },
        });

        const target = makeCanvas();
        const darkDots = dotIconDots(DOT_ICONS.sessions, { size: 48, theme: 'dark', pitch: 2.5 });
        const lightDots = dotIconDots(DOT_ICONS.sessions, { size: 48, theme: 'light', pitch: 2.5 });

        expect(darkDots.length).toBeGreaterThan(50);
        expect(lightDots.length).toBe(darkDots.length);
        expect(darkDots[0].fill).not.toBe(lightDots[0].fill);

        // Repeat paints across both themes must reuse the single rasterized coverage map.
        for (let i = 0; i < 10; i += 1) {
            paintDotIcon(target as unknown as HTMLCanvasElement, DOT_ICONS.sessions, { size: 48, theme: 'dark', pitch: 2.5 });
            paintDotIcon(target as unknown as HTMLCanvasElement, DOT_ICONS.sessions, { size: 48, theme: 'light', pitch: 2.5 });
        }

        expect(getImageDataCalls).toBe(1);
        expect(scratchCanvasesCreated).toBe(1);

        // Painting a uniform-value dot icon once should batch identical fill styles into far fewer fill() calls than dots.
        fillCalls = 0;
        paintDotIcon(target as unknown as HTMLCanvasElement, DOT_ICONS.sessions, { size: 48, theme: 'dark', pitch: 2.5 });
        expect(fillCalls).toBeLessThan(darkDots.length / 4);
    });
});
