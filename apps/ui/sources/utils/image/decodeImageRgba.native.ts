import { AlphaType, ColorType, Skia } from '@shopify/react-native-skia';

import type { DecodedImageRgba } from './decodeImageRgba';

export type { DecodedImageRgba } from './decodeImageRgba';

/** Native decoder through the app's existing Skia image stack. */
export async function decodeImageRgba(bytes: Uint8Array, _mediaType: string): Promise<DecodedImageRgba> {
    const data = Skia.Data.fromBytes(new Uint8Array(bytes));
    try {
        const image = Skia.Image.MakeImageFromEncoded(data);
        if (!image) throw new Error('image_decode_failed');
        try {
            const width = image.width();
            const height = image.height();
            const rgba = image.readPixels(0, 0, {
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
