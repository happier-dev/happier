/** Skia renderer/native handles cannot be loaded in the Node test process. */
export function createReactNativeSkiaMock() {
    return {
        Canvas: 'Canvas', Circle: 'Circle', Image: 'SkiaImage', Rect: 'Rect', Group: 'Group',
        LinearGradient: 'LinearGradient', RadialGradient: 'RadialGradient', Path: 'Path',
        RoundedRect: 'RoundedRect', DiffRect: 'DiffRect', Picture: 'Picture', ColorMatrix: 'ColorMatrix',
        // A recorded picture is opaque native state; the stub records nothing.
        createPicture: () => ({ dispose: () => undefined }),
        useFont: () => null,
        useTypeface: () => null,
        AlphaType: { Unpremul: 'unpremul' },
        ColorType: { RGBA_8888: 'rgba' },
        Skia: {
            Data: {
                fromBase64: (base64: string) => ({ base64, dispose: () => undefined }),
                fromBytes: (bytes: Uint8Array) => ({ bytes, dispose: () => undefined }),
                fromURI: async (uri: string) => ({ uri, dispose: () => undefined }),
            },
            // Font rasterization is a native port; the real glyph atlas callback
            // still owns its layout, draw loop, pixel extraction and disposal.
            Typeface: { MakeFreeTypeFaceFromData: () => ({ dispose: () => undefined }) },
            Font: () => ({
                getMetrics: () => ({ ascent: 0, descent: 0 }),
                getGlyphIDs: (text: string) => Array.from(text, (_character, index) => index),
                getGlyphWidths: (glyphs: readonly number[]) => glyphs.map(() => 0),
                dispose: () => undefined,
            }),
            Paint: () => ({ setAntiAlias() {}, setColor() {}, dispose() {} }),
            Surface: { Make: (width: number, height: number) => ({
                getCanvas: () => ({ drawText() {} }),
                flush() {},
                makeImageSnapshot: () => ({
                    readPixels: () => new Uint8Array(width * height * 4),
                    dispose() {},
                }),
                dispose() {},
            }) },
            Image: {
                MakeImage: () => ({ dispose: () => undefined }),
                MakeImageFromEncoded: (data: unknown) => data == null ? null : ({ data, dispose: () => undefined }),
            },
            Path: { Make: () => ({ addRect: () => undefined, addRRect: () => undefined, dispose: () => undefined }) },
            PathBuilder: {
                Make: () => {
                    const builder = {
                        addRect: () => builder,
                        addRRect: () => builder,
                        addCircle: () => builder,
                        reset: () => builder,
                        setFillType: () => builder,
                        setIsVolatile: () => builder,
                        moveTo: () => builder,
                        quadTo: () => builder,
                        build: () => ({ dispose: () => undefined }),
                        detach: () => ({ dispose: () => undefined }),
                        dispose: () => undefined,
                    };
                    return builder;
                },
                MakeFromPath: () => {
                    const builder = {
                        setFillType: () => builder,
                        setIsVolatile: () => builder,
                        build: () => ({ dispose: () => undefined }),
                        detach: () => ({ dispose: () => undefined }),
                        dispose: () => undefined,
                    };
                    return builder;
                },
            },
            XYWHRect: () => ({}), RRectXY: () => ({}),
        },
        FilterMode: { Nearest: 'nearest', Linear: 'linear' },
        MipmapMode: { None: 'none', Nearest: 'nearest', Linear: 'linear' },
        rect: () => ({}), rrect: () => ({}),
        useImage: (source: unknown) => source == null ? null : `skia-image:${String(source)}`,
        // Decoding raw bytes is native work; the stub yields no image, as before the data loads.
        useRawData: () => null,
        vec: (x: number, y: number) => ({ x, y }),
    };
}

/** Executes the real glyph paint callback against opaque native picture, image and transform handles. */
export function createReactNativeSkiaGlyphMock(observe: {
    onImage?: (info: { width: number; height: number }, bytes: Uint8Array) => void;
    onPicture?: () => void;
    onTransform?: () => void;
    onAtlas?: (sources: readonly { x: number }[], transforms: readonly { x: number; y: number }[], colours: readonly Float32Array[]) => void;
} = {}) {
    const boundary = createReactNativeSkiaMock();
    const dispose = () => undefined;
    const canvas = {
        save() {}, saveLayer() {}, restore() {}, scale() {}, clipPath() {}, clipRect() {},
        drawAtlas(_atlas: unknown, sources: readonly { x: number }[], transforms: readonly { x: number; y: number }[],
            _paint: unknown, _blend: number, colours: readonly Float32Array[]) { observe.onAtlas?.(sources, transforms, colours); },
        drawImageRectOptions() {}, drawRect() {}, drawCircle() {},
    };
    return {
        ...boundary,
        BlendMode: { Modulate: 1, DstIn: 2, SrcOver: 3 }, ClipOp: { Intersect: 1 }, TileMode: { Repeat: 1, Clamp: 0 },
        Skia: {
            ...boundary.Skia,
            Data: { fromBytes: (bytes: Uint8Array) => ({ bytes, dispose }) },
            Image: { MakeImage: (info: { width: number; height: number }, { bytes }: { bytes: Uint8Array }) => {
                observe.onImage?.(info, bytes);
                return { dispose, makeShaderOptions: () => ({ dispose }) };
            } },
            Color: (value: string) => value,
            Paint: () => ({ dispose, setAntiAlias() {}, setBlendMode() {}, setShader() {}, setColor() {}, setAlphaf() {} }),
            Path: { Make: () => ({ dispose, reset() {}, addCircle() {} }) },
            PathBuilder: { Make: () => ({ dispose, reset() {}, addCircle() {}, build: () => ({ dispose }), detach: () => ({ dispose }) }) },
            XYWHRect: (x: number, y: number, width: number, height: number) => ({ x, y, width, height }),
            RSXform: () => {
                observe.onTransform?.();
                return { dispose, x: 0, y: 0, set(_scale: number, _rotation: number, x: number, y: number) { this.x = x; this.y = y; } };
            },
        },
        createPicture: (draw: (value: typeof canvas) => void) => {
            draw(canvas);
            observe.onPicture?.();
            return { dispose };
        },
    };
}

/** Font rasterization runs in a native worker. Preserve the atlas dimensions at that boundary. */
export async function createGlyphAtlasRasterMock({ w, h, chars }: { w: number; h: number; chars: string }, dpr: number) {
    const cw = Math.max(3, Math.round(w * dpr));
    const ch = Math.max(5, Math.round(h * dpr));
    return { cw, ch, chars, masks: new Uint8Array(cw * ch * chars.length) };
}

/**
 * The Skia mock for a suite that renders with real react-dom beneath react-native-web: the default `Canvas` is a host string
 * that react-dom would turn into a DOM element and hand a React Native style array (jsdom 31 refuses it), so the Canvas is
 * react-native-web's own View. The sibling of `createReanimatedWebHostsMock`.
 */
export async function createReactNativeSkiaWebHostsMock() {
    const { View } = await import('react-native-web');
    return { ...createReactNativeSkiaMock(), Canvas: View };
}
