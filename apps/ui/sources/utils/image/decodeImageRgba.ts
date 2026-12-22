/** Decoded image pixels: row-major RGBA, `width * height * 4` bytes; `opaque` only when the decoder knows it. */
export type DecodedImageRgba = Readonly<{ width: number; height: number; rgba: Uint8Array; opaque?: boolean }>;

/** Browser decoder through `createImageBitmap` and a 2D canvas. Decoded canvas pixels are always RGBA. */
export async function decodeImageRgba(bytes: Uint8Array, mediaType: string): Promise<DecodedImageRgba> {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mediaType }), {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
    });
    try {
        const { width, height } = bitmap;
        const canvas = typeof OffscreenCanvas !== 'undefined'
            ? new OffscreenCanvas(width, height)
            : Object.assign(document.createElement('canvas'), { width, height });
        const context = canvas.getContext('2d', { willReadFrequently: true }) as
            CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
        if (!context) throw new Error('image_canvas_unavailable');
        context.drawImage(bitmap, 0, 0);
        const pixels = context.getImageData(0, 0, width, height);
        return { width, height, rgba: new Uint8Array(pixels.data.buffer) };
    } finally {
        bitmap.close();
    }
}
