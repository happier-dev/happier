import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';

const requireSkia = createRequire(import.meta.url);
const { LoadSkiaWeb }: typeof import('@shopify/react-native-skia/lib/typescript/src/web/LoadSkiaWeb') = requireSkia('@shopify/react-native-skia/lib/commonjs/web/LoadSkiaWeb');
const { JsiSkApi }: typeof import('@shopify/react-native-skia/lib/typescript/src/skia/web/JsiSkia') = requireSkia('@shopify/react-native-skia/lib/commonjs/skia/web/JsiSkia');
const skiaTypes: typeof import('@shopify/react-native-skia/lib/typescript/src/skia/types') = requireSkia('@shopify/react-native-skia/lib/commonjs/skia/types');
let skia: ReturnType<typeof JsiSkApi>;

// Run the native decoder with Skia's real raster engine in the Node test environment.
vi.mock('@shopify/react-native-skia', () => ({ ...skiaTypes, Skia: skia }));

it('reads the selected rectangle from Skia with the same RGBA as a full read', async () => {
    await LoadSkiaWeb({ locateFile: file => requireSkia.resolve(`canvaskit-wasm/bin/full/${file}`) });
    const kit = globalThis.CanvasKit;
    skia = JsiSkApi(kit);
    const canvas = kit.MakeCanvas(4, 3);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ff0000';
    context.fillRect(0, 0, 4, 3);
    context.clearRect(1, 1, 1, 1);
    context.fillStyle = 'rgba(0, 80, 255, 0.4)';
    context.fillRect(2, 2, 1, 1);
    const bytes = Buffer.from(canvas.toDataURL().split(',')[1]!, 'base64');

    const { decodeImageRgba } = await import('./decodeImageRgba.native');
    const full = await decodeImageRgba(bytes, 'image/png');
    const region = await decodeImageRgba(bytes, 'image/png', ({ width, height }: { width: number; height: number }) =>
        ({ x: width - 3, y: height - 2, width: 2, height: 2 }));
    expect(region).toEqual({ width: 2, height: 2, opaque: full.opaque,
        rgba: new Uint8Array([...full.rgba.subarray(20, 28), ...full.rgba.subarray(36, 44)]),
    });
});
