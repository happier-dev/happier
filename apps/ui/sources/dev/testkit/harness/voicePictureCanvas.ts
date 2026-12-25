import { createRequire } from 'node:module';
import { vi } from 'vitest';

/** Use CanvasKit for the browser image and Canvas2D boundaries in the Voice socket journey. */
export async function installVoicePictureCanvas() {
    const requireSkia = createRequire(import.meta.url);
    const { LoadSkiaWeb }: typeof import('@shopify/react-native-skia/lib/typescript/src/web/LoadSkiaWeb') = requireSkia('@shopify/react-native-skia/lib/commonjs/web/LoadSkiaWeb');
    const { JsiSkApi }: typeof import('@shopify/react-native-skia/lib/typescript/src/skia/web/JsiSkia') = requireSkia('@shopify/react-native-skia/lib/commonjs/skia/web/JsiSkia');
    const { ColorType, AlphaType }: typeof import('@shopify/react-native-skia/lib/typescript/src/skia/types') = requireSkia('@shopify/react-native-skia/lib/commonjs/skia/types');
    await LoadSkiaWeb({ locateFile: file => requireSkia.resolve(`canvaskit-wasm/bin/full/${file}`) });
    const kit = globalThis.CanvasKit;
    const skia = JsiSkApi(kit);
    const bytes = (uri: string) => Buffer.from(uri.split(',')[1]!, 'base64');
    vi.stubGlobal('createImageBitmap', async (blob: Blob) => Object.assign(
        kit.MakeCanvas(1, 1).decodeImage(new Uint8Array(await blob.arrayBuffer())), { close() {} },
    ));
    vi.stubGlobal('OffscreenCanvas', class {
        constructor(width: number, height: number) {
            const canvas = kit.MakeCanvas(width, height);
            return Object.assign(canvas, {
                convertToBlob: async ({ type = 'image/png', quality = 0.92 }: { type?: string; quality?: number } = {}) => {
                    const png = new Uint8Array(bytes(canvas.toDataURL()));
                    // An engine answers PNG for a type it cannot encode.
                    const format = type === 'image/jpeg' ? kit.ImageFormat.JPEG
                        : type === 'image/webp' && raster.encodesWebp ? kit.ImageFormat.WEBP : null;
                    if (!format) return new Blob([png], { type: 'image/png' });
                    const image = kit.MakeImageFromEncoded(png)!;
                    try { return new Blob([new Uint8Array(image.encodeToBytes(format, quality * 100)!)], { type }); } finally { image.delete(); }
                },
            });
        }
    });
    vi.stubGlobal('Image', class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(uri: string) {
            try {
                const image = kit.MakeCanvas(1, 1).decodeImage(bytes(uri));
                Object.setPrototypeOf(this, Object.getPrototypeOf(image));
                Object.assign(this, image);
                queueMicrotask(() => this.onload?.());
            } catch {
                queueMicrotask(() => this.onerror?.());
            }
        }
    });
    function picture(center: string) {
        const canvas = kit.MakeCanvas(3, 3);
        const context = canvas.getContext('2d')!;
        context.fillStyle = '#ff0000';
        context.fillRect(0, 0, 3, 3);
        context.fillStyle = center;
        context.fillRect(1, 1, 1, 1);
        return canvas.toDataURL();
    }
    const raster = {
        encodesWebp: true,
        uri: picture('#0000ff'),
        picture,
        /** Random pixels: the picture that compresses worst. */
        noise(width: number, height: number) {
            const data = new Uint8ClampedArray(width * height * 4);
            let seed = 1;
            for (let index = 0; index < data.length; index += 1) {
                seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
                data[index] = index % 4 === 3 ? 255 : seed;
            }
            const canvas = kit.MakeCanvas(width, height);
            canvas.getContext('2d')!.putImageData({ data, width, height } as ImageData, 0, 0);
            return canvas.toDataURL();
        },
        size(uri: string) {
            const image = kit.MakeImageFromEncoded(new Uint8Array(bytes(uri)))!;
            try { return { width: image.width(), height: image.height() }; } finally { image.delete(); }
        },
        pixel(uri: string, x: number, y: number) {
            const data = skia.Data.fromBytes(bytes(uri));
            const image = skia.Image.MakeImageFromEncoded(data);
            try {
                if (!image) throw new Error('Expected a decodable picture');
                return Array.from(image.readPixels(x, y, { width: 1, height: 1, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul }) ?? []);
            } finally {
                image?.dispose();
                data.dispose();
            }
        },
    };
    return raster;
}
