import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImageMarksDocumentV1 } from '@happier-dev/protocol';
import { flattenAnnotatedImage, rasterizeBlurPreview } from './flattenImage.web';

afterEach(() => vi.unstubAllGlobals());

function installTrackedCanvasBoundary(options: Readonly<{ width: number; height: number }>) {
    const allocated: Array<{ width: number; height: number; initialWidth: number; initialHeight: number }> = [];
    vi.stubGlobal('Image', class {
        onload?: () => void;
        onerror?: () => void;
        width = options.width;
        height = options.height;
        set src(_uri: string) { queueMicrotask(() => this.onload?.()); }
    });
    vi.stubGlobal('Path2D', class { constructor(readonly d: string) {} });
    vi.stubGlobal('OffscreenCanvas', class {
        width: number;
        height: number;
        readonly initialWidth: number;
        readonly initialHeight: number;
        constructor(width: number, height: number) {
            this.width = width;
            this.height = height;
            this.initialWidth = width;
            this.initialHeight = height;
            allocated.push(this);
        }
        getContext() {
            const canvas = this;
            return {
                globalAlpha: 1,
                globalCompositeOperation: 'source-over',
                drawImage() {},
                getImageData(_x: number, _y: number, width: number, height: number) {
                    return { width, height, data: new Uint8ClampedArray(width * height * 4) };
                },
                putImageData() {},
                translate() {},
                save() {},
                restore() {},
                fill() {},
                stroke() {},
                fillText() {},
                measureText: () => ({ width: 10 }),
                canvas,
            };
        }
        async convertToBlob() {
            return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
        }
    });
    return {
        allocated,
        totalAllocatedPixels: () => allocated.reduce((sum, canvas) => sum + canvas.initialWidth * canvas.initialHeight, 0),
        leakedCanvases: () => allocated.filter(canvas => canvas.width !== 0 || canvas.height !== 0),
    };
}

describe('flattenImage.web memory & backing-store cost contracts (W20-F)', () => {
    const source4k = { uri: 'blob:4k-fixture', width: 3840, height: 2160, scale: 2 };

    it('rasterizeBlurPreview allocates only the tiny blur rect instead of a 4K full-image canvas and releases backing stores', async () => {
        const tracker = installTrackedCanvasBoundary({ width: source4k.width, height: source4k.height });
        const rect = { x: 1200, y: 800, width: 100, height: 40 };

        const result = await rasterizeBlurPreview(source4k, rect, 's');
        expect(result).toMatchObject({ ok: true, width: 100, height: 40 });
        // Before fix: allocated 3840*2160 (8,294,400 px = 33.2 MB) + 100*40 = 8,298,400 px and leaked both!
        // After fix: only tiny rect-sized canvas(es) (<= 2 * 100 * 40 = 8,000 px = 32 KB — >1,000x less!).
        expect(tracker.totalAllocatedPixels()).toBeLessThanOrEqual(100 * 40 * 2);
        expect(tracker.leakedCanvases()).toHaveLength(0);
    });

    it('flattenAnnotatedImage with crop + vectors (no blur) skips full-source canvas allocation and releases output backing store', async () => {
        const tracker = installTrackedCanvasBoundary({ width: source4k.width, height: source4k.height });
        const doc: ImageMarksDocumentV1 = {
            v: 1,
            image: { width: source4k.width, height: source4k.height, scale: source4k.scale },
            crop: { x: 500, y: 500, width: 400, height: 300 },
            marks: [{ id: 'arrow-1', kind: 'arrow', from: { x: 510, y: 510 }, to: { x: 700, y: 650 }, color: 'red', size: 'm' }],
        };

        const result = await flattenAnnotatedImage(source4k, doc);
        expect(result).toMatchObject({ ok: true, width: 400, height: 300 });
        expect(tracker.allocated).toHaveLength(1);
        expect(tracker.totalAllocatedPixels()).toBe(400 * 300);
        expect(tracker.leakedCanvases()).toHaveLength(0);
    });

    it('flattenAnnotatedImage with a small blur mark avoids allocating a second full-source canvas', async () => {
        const tracker = installTrackedCanvasBoundary({ width: 1000, height: 800 });
        const source = { uri: 'blob:1000x800', width: 1000, height: 800, scale: 1 };
        const doc: ImageMarksDocumentV1 = {
            v: 1,
            image: { width: 1000, height: 800, scale: 1 },
            marks: [{ id: 'blur-1', kind: 'blur', rect: { x: 100, y: 100, width: 80, height: 30 }, size: 's' }],
        };

        const result = await flattenAnnotatedImage(source, doc);
        expect(result).toMatchObject({ ok: true, width: 1000, height: 800 });
        // Output (1000*800) + tiny blur scratch (80*30) = 802,400 px (not 1,600,000 px!).
        expect(tracker.totalAllocatedPixels()).toBeLessThanOrEqual(1000 * 800 + 80 * 30);
        expect(tracker.leakedCanvases()).toHaveLength(0);
    });
});
