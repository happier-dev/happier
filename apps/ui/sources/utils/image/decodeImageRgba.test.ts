import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeImageRgba } from './decodeImageRgba';

describe('decodeImageRgba canvas backing-store release', () => {
    const originalCreateImageBitmap = globalThis.createImageBitmap;
    const originalOffscreenCanvas = globalThis.OffscreenCanvas;

    afterEach(() => {
        globalThis.createImageBitmap = originalCreateImageBitmap;
        globalThis.OffscreenCanvas = originalOffscreenCanvas;
        vi.restoreAllMocks();
    });

    it('releases the OffscreenCanvas backing store on both normal return and draw/read failure', async () => {
        const canvases: Array<{ width: number; height: number }> = [];
        const close = vi.fn();
        let shouldThrow = false;

        globalThis.createImageBitmap = vi.fn(async () => ({ width: 8, height: 6, close }) as unknown as ImageBitmap);
        globalThis.OffscreenCanvas = class FakeOffscreenCanvas {
            width: number;
            height: number;
            constructor(width: number, height: number) {
                this.width = width;
                this.height = height;
                canvases.push(this);
            }
            getContext() {
                return {
                    drawImage: vi.fn(),
                    getImageData: (_x: number, _y: number, w: number, h: number) => {
                        if (shouldThrow) throw new Error('readback_failed');
                        return { data: new Uint8ClampedArray(w * h * 4) };
                    },
                };
            }
        } as unknown as typeof OffscreenCanvas;

        const decoded = await decodeImageRgba(new Uint8Array([1, 2, 3]), 'image/png', () => ({ x: 1, y: 1, width: 4, height: 3 }));
        expect(decoded.width).toBe(4);
        expect(decoded.height).toBe(3);
        expect(close).toHaveBeenCalledTimes(1);
        expect({ width: canvases[0]!.width, height: canvases[0]!.height }).toEqual({ width: 0, height: 0 });

        shouldThrow = true;
        await expect(decodeImageRgba(new Uint8Array([1, 2, 3]), 'image/png')).rejects.toThrow('readback_failed');
        expect(close).toHaveBeenCalledTimes(2);
        expect({ width: canvases[1]!.width, height: canvases[1]!.height }).toEqual({ width: 0, height: 0 });
    });
});
