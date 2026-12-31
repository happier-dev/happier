import type { ImageRectV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import { releaseCanvasBackingStore } from '@/components/ui/media/releaseCanvasBackingStore';

/** Decoded image pixels: row-major RGBA, `width * height * 4` bytes; `opaque` only when the decoder knows it. */
export type DecodedImageRgba = Readonly<{ width: number; height: number; rgba: Uint8Array; opaque?: boolean }>;
export type ImageRgbaRegionSelector = (size: Readonly<{ width: number; height: number }>) => Readonly<ImageRectV1>;

/** Decode the bitmap, then read the whole image or a region picked from its actual dimensions. */
export async function decodeImageRgba(bytes: Uint8Array, mediaType: string, selectRegion?: ImageRgbaRegionSelector): Promise<DecodedImageRgba> {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mediaType }), {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
    });
    try {
        const { x, y, width, height } = selectRegion?.(bitmap) ?? { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
        const canvas = typeof OffscreenCanvas !== 'undefined'
            ? new OffscreenCanvas(width, height)
            : Object.assign(document.createElement('canvas'), { width, height });
        try {
            const context = canvas.getContext('2d', { willReadFrequently: true }) as
                CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
            if (!context) throw new Error('image_canvas_unavailable');
            context.drawImage(bitmap, -x, -y);
            const pixels = context.getImageData(0, 0, width, height);
            return { width, height, rgba: new Uint8Array(pixels.data.buffer) };
        } finally {
            releaseCanvasBackingStore(canvas);
        }
    } finally {
        bitmap.close();
    }
}
