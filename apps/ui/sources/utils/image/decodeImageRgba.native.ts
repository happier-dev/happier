import { AlphaType, ColorType, Skia } from '@shopify/react-native-skia';

import type { DecodedImageRgba, ImageRgbaRegionSelector } from './decodeImageRgba';

export type { DecodedImageRgba, ImageRgbaRegionSelector } from './decodeImageRgba';

/** Native decoder through the app's existing Skia image stack. */
export async function decodeImageRgba(bytes: Uint8Array, _mediaType: string, selectRegion?: ImageRgbaRegionSelector): Promise<DecodedImageRgba> {
    const data = Skia.Data.fromBytes(new Uint8Array(bytes));
    try {
        const image = Skia.Image.MakeImageFromEncoded(data);
        if (!image) throw new Error('image_decode_failed');
        try {
            const size = { width: image.width(), height: image.height() };
            const { x, y, width, height } = selectRegion?.(size) ?? { x: 0, y: 0, ...size };
            const rgba = image.readPixels(x, y, {
                width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul,
            });
            if (!(rgba instanceof Uint8Array)) throw new Error('image_decode_failed');
            return { width, height, rgba, opaque: image.getImageInfo().alphaType === AlphaType.Opaque };
        } finally {
            image.dispose();
        }
    } finally {
        data.dispose();
    }
}
