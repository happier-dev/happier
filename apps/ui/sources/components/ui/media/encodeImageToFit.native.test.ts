import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';

vi.mock('@shopify/react-native-skia', async () => {
    const requireSkia = createRequire(import.meta.url);
    const { LoadSkiaWeb } = requireSkia('@shopify/react-native-skia/lib/commonjs/web/LoadSkiaWeb');
    const { JsiSkApi } = requireSkia('@shopify/react-native-skia/lib/commonjs/skia/web/JsiSkia');
    await LoadSkiaWeb({ locateFile: (file: string) => requireSkia.resolve(`canvaskit-wasm/bin/full/${file}`) });
    return { ...requireSkia('@shopify/react-native-skia/lib/commonjs/skia/types'), Skia: JsiSkApi(globalThis.CanvasKit) };
});

it('lowers the quality of a large picture first and makes it smaller only when that is not enough', async () => {
    const { AlphaType, ColorType, Skia } = await import('@shopify/react-native-skia');
    const { encodeImageToFit } = await import('./encodeImageToFit.native');
    const width = 1920, height = 1080;
    const pixels = new Uint8Array(width * height * 4);
    let seed = 1;
    for (let index = 0; index < pixels.length; index += 1) {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
        pixels[index] = index % 4 === 3 ? 255 : seed;
    }
    const png = Skia.Image.MakeImage({ width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul },
        Skia.Data.fromBytes(pixels), width * 4)!.encodeToBytes();
    const fit = async (maxBytes: number) => {
        const { mimeType, bytes } = await encodeImageToFit(png, 'image/png', maxBytes);
        expect(mimeType).toBe('image/webp');
        expect(bytes.length).toBeLessThanOrEqual(maxBytes);
        const image = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(bytes))!;
        return { width: image.width(), height: image.height() };
    };

    expect(await fit(png.length / 3)).toEqual({ width, height });
    const smaller = await fit(64 * 1024);
    expect(smaller.width).toBeLessThan(width);
    expect(smaller.width / smaller.height).toBeCloseTo(width / height, 1);
});
