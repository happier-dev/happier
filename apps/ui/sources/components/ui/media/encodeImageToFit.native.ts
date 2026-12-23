import { FilterMode, ImageFormat, MipmapMode, Skia } from '@shopify/react-native-skia';

import { encodeToFit, type EncodedImage } from './encodeToFit';

/** The picture as WebP of at most `maxBytes`, through the App's existing Skia image stack. */
export async function encodeImageToFit(source: Uint8Array, _mimeType: string, maxBytes: number): Promise<EncodedImage> {
    const data = Skia.Data.fromBytes(source);
    try {
        const image = Skia.Image.MakeImageFromEncoded(data);
        if (!image) throw new Error('image_decode_failed');
        try {
            return await encodeToFit(maxBytes, (quality, scale) => {
                const width = Math.max(1, Math.round(image.width() * scale)), height = Math.max(1, Math.round(image.height() * scale));
                const surface = Skia.Surface.Make(width, height);
                if (!surface) throw new Error('image_canvas_unavailable');
                try {
                    surface.getCanvas().drawImageRectOptions(image, Skia.XYWHRect(0, 0, image.width(), image.height()),
                        Skia.XYWHRect(0, 0, width, height), FilterMode.Linear, MipmapMode.Linear);
                    surface.flush();
                    const output = surface.makeImageSnapshot();
                    try {
                        const bytes = output.encodeToBytes(ImageFormat.WEBP, quality * 100);
                        // Skia's native encoder returns nothing on failure despite its type.
                        if (!bytes?.length) throw new Error('image_encode_failed');
                        return { mimeType: 'image/webp', bytes: new Uint8Array(bytes) };
                    } finally { output.dispose(); }
                } finally { surface.dispose(); }
            });
        } finally { image.dispose(); }
    } finally { data.dispose(); }
}
