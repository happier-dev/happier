import { context2d, createRaster, encodeRaster } from './annotation/flattenImage.web';
import { encodeToFit, type EncodedImage } from './encodeToFit';
import { releaseCanvasBackingStore } from './releaseCanvasBackingStore';

/** The picture as WebP or JPEG of at most `maxBytes`: first with less quality, then smaller. */
export async function encodeImageToFit(source: Uint8Array, mimeType: string, maxBytes: number): Promise<EncodedImage> {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(source)], { type: mimeType }));
    try {
        let type: EncodedImage['mimeType'] = 'image/webp';
        return await encodeToFit(maxBytes, async (quality, scale) => {
            const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
            const raster = createRaster(width, height);
            const context = raster && context2d(raster);
            if (!context) throw new Error('image_canvas_unavailable');
            try {
                context.imageSmoothingQuality = 'high';
                context.drawImage(bitmap, 0, 0, width, height);
                let blob = await encodeRaster(raster, type, quality);
                if (type === 'image/webp' && blob?.type !== type) {
                    // WebKit cannot encode WebP and answers with PNG instead.
                    type = 'image/jpeg';
                    blob = await encodeRaster(raster, type, quality);
                }
                if (blob?.type !== type) throw new Error('image_encode_failed');
                return { mimeType: type, bytes: new Uint8Array(await blob.arrayBuffer()) };
            } finally {
                releaseCanvasBackingStore(raster);
            }
        });
    } finally {
        bitmap.close();
    }
}
