import { AlphaType, BlendMode, ClipOp, ColorType, FilterMode, MipmapMode, Skia, TileMode, createPicture } from '@shopify/react-native-skia';
import type { SkCanvas, SkColor, SkImage, SkPath, SkRSXform, SkRect } from '@shopify/react-native-skia';
import { glyphSmallDigitHeight, type GlyphFrame, type GlyphGrid } from '@happier-dev/brand/glyph-scene';

const INV_255 = 1 / 255;

import { glyphAtlas } from './glyphAtlas.native';
import { glyphAtlasChars, glyphAtlasColumns, glyphRampHeight, packGlyphAtlas } from './glyphAtlasLayout';

function makeImage(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray) {
    const data = Skia.Data.fromBytes(new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength));
    const image = Skia.Image.MakeImage({ width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul }, data, width * 4);
    data.dispose();
    return image;
}

export async function warmNativeGlyphAtlas(grid: GlyphGrid, dpr: number) {
    const [w, h] = grid.cell;
    const [regular, small, ramp] = await Promise.all([
        glyphAtlas({ w: w / dpr, h: h / dpr, chars: glyphAtlasChars }, dpr),
        glyphAtlas({ w: w * 0.75 / dpr, h: h * glyphSmallDigitHeight / dpr, chars: glyphAtlasChars }, dpr),
        glyphAtlas({ w: w / dpr, h: h * glyphRampHeight / dpr, chars: glyphAtlasChars }, dpr),
    ]);
    return packGlyphAtlas(grid, regular, small, ramp, dpr);
}

export function createNativeGlyphPainter(grid: GlyphGrid, dpr: number, pixels: Awaited<ReturnType<typeof warmNativeGlyphAtlas>>) {
    const [w, h] = grid.cell;
    // A sprite's centre is a whole pixel, so an odd cell reaches half a pixel further before it: its corner stays whole.
    const halfW = Math.ceil(w / 2);
    const halfH = Math.ceil(h / 2);
    const atlasImage = makeImage(pixels.width, pixels.height, pixels.pixels);
    if (!atlasImage) throw new Error('Could not create the glyph atlas');
    const atlas = atlasImage;
    const glyphRects = Array.from({ length: glyphAtlasColumns }, (_, index) => Skia.XYWHRect(index * w, 0, w, h));
    const source: SkRect[] = [], destination: SkRSXform[] = [], colours: SkColor[] = [];
    const transforms = [Skia.RSXform(1, 0, 0, 0)];
    const ink: SkColor[] = [new Float32Array(4)];
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    const pathBuilder = Skia.PathBuilder.Make();
    let discPath: SkPath | null = null;
    let cachedDiscCx = Number.NaN, cachedDiscCy = Number.NaN, cachedDiscR = Number.NaN;
    let boundsRect: SkRect | null = null, cachedBoundsW = -1, cachedBoundsH = -1;
    let fieldSrcRect: SkRect | null = null, cachedFieldSrcW = -1, cachedFieldSrcH = -1;
    let fieldDstRect: SkRect | null = null, cachedFieldDstW = -1, cachedFieldDstH = -1;
    let bodySrcRect: SkRect | null = null, cachedBodyCols = -1, cachedBodyRows = -1;
    let bodyDstRect: SkRect | null = null;
    let clipSrcRect: SkRect | null = null, cachedClipSrcW = -1, cachedClipSrcH = -1;
    let clipDstRect: SkRect | null = null, cachedClipX = Number.NaN, cachedClipY = Number.NaN, cachedClipW = -1, cachedClipH = -1;
    let previousBody: GlyphFrame['body'];
    let previousMask: NonNullable<GlyphFrame['body']>['fadeMask'] = null;
    let bodyImage: SkImage | null = null, fadeImage: SkImage | null = null;
    let previousClip: NonNullable<NonNullable<GlyphFrame['body']>['clip']>['mask'] | null = null;
    let clipImage: SkImage | null = null;
    const clipPaint = Skia.Paint();
    clipPaint.setBlendMode(BlendMode.DstIn);
    const maskPaint = Skia.Paint();
    maskPaint.setBlendMode(BlendMode.DstIn);
    const fieldPaint = Skia.Paint();
    fieldPaint.setBlendMode(BlendMode.DstIn);
    let fieldImage: SkImage | null = null;
    let previousField: GlyphFrame['field'] = null, previousFieldRevision = -1;
    function reserveSpriteBatch(width: number, height: number) {
        const cols = Math.ceil(Math.round(width * dpr) / w);
        const rows = Math.ceil(Math.round(height * dpr) / h);
        const slots = cols * rows;
        for (let i = transforms.length; i < slots; i++) {
            transforms.push(Skia.RSXform(1, 0, 0, 0));
            ink.push(new Float32Array(4));
        }
    }
    function drawSprites(canvas: SkCanvas, sprites: GlyphFrame['sprites']) {
        // Skia takes equal-length JS arrays and copies their entries synchronously. Refill
        // the layout-sized batch in order when several layers share the same cells.
        const slots = transforms.length;
        for (let start = 0; start < sprites.glyph.length; start += slots) {
            const length = Math.min(slots, sprites.glyph.length - start);
            for (let slot = 0; slot < length; slot++) {
                const i = start + slot;
                const atOffset = i * 2;
                const transform = transforms[slot];
                transform.set(1, 0, sprites.at[atOffset] - halfW, sprites.at[atOffset + 1] - halfH);
                const rgbaOffset = i * 4;
                const colour = ink[slot];
                colour[0] = sprites.rgba[rgbaOffset] * INV_255;
                colour[1] = sprites.rgba[rgbaOffset + 1] * INV_255;
                colour[2] = sprites.rgba[rgbaOffset + 2] * INV_255;
                colour[3] = sprites.rgba[rgbaOffset + 3] * INV_255;
                destination[slot] = transform;
                colours[slot] = colour;
                source[slot] = glyphRects[sprites.glyph[i]];
            }
            source.length = destination.length = colours.length = length;
            canvas.drawAtlas(atlas, source, destination, paint, BlendMode.Modulate, colours);
        }
    }
    function draw(canvas: SkCanvas, frame: GlyphFrame) {
        const { body, field, sprites } = frame;
        if (field !== previousField || (field && field.revision !== previousFieldRevision)) {
            fieldImage?.dispose();
            fieldImage = field ? makeImage(field.mask.width, field.mask.height, field.mask.rgba) : null;
            previousField = field;
            previousFieldRevision = field?.revision ?? -1;
        }
        if (body !== previousBody) {
            bodyImage?.dispose();
            bodyImage = body ? makeImage(body.cols, body.rows, body.rgba) : null;
            previousBody = body;
        }
        const fadeMask = body?.fadeMask ?? null;
        if (fadeMask !== previousMask) {
            fadeImage?.dispose();
            fadeImage = fadeMask ? makeImage(fadeMask.width, fadeMask.height, fadeMask.rgba) : null;
            const shader = fadeImage?.makeShaderOptions(TileMode.Repeat, TileMode.Clamp, FilterMode.Nearest, MipmapMode.None);
            maskPaint.setShader(shader ?? null);
            shader?.dispose();
            previousMask = fadeMask;
        }
        canvas.save();
        try {
            canvas.scale(1 / dpr, 1 / dpr);
            if (field && fieldImage) {
                const { mask, maskExtent } = field;
                if (!fieldSrcRect || cachedFieldSrcW !== mask.width || cachedFieldSrcH !== mask.height) {
                    fieldSrcRect = Skia.XYWHRect(0, 0, mask.width, mask.height);
                    cachedFieldSrcW = mask.width;
                    cachedFieldSrcH = mask.height;
                }
                const extentW = maskExtent[0], extentH = maskExtent[1];
                if (!fieldDstRect || cachedFieldDstW !== extentW || cachedFieldDstH !== extentH) {
                    fieldDstRect = Skia.XYWHRect(0, 0, extentW, extentH);
                    cachedFieldDstW = extentW;
                    cachedFieldDstH = extentH;
                }
                canvas.saveLayer();
                drawSprites(canvas, field.sprites);
                canvas.drawImageRectOptions(fieldImage, fieldSrcRect, fieldDstRect, FilterMode.Linear, MipmapMode.None, fieldPaint);
                canvas.restore();
            }
            const clip = body?.clip ?? null;
            if ((clip?.mask ?? null) !== previousClip) {
                clipImage?.dispose();
                clipImage = clip ? makeImage(clip.mask.width, clip.mask.height, clip.mask.rgba) : null;
                previousClip = clip?.mask ?? null;
            }
            if (body && bodyImage) {
                const layered = fadeImage || (clip && clipImage);
                if (layered) canvas.saveLayer();
                canvas.save();
                const { cx, cy, R } = body.disc;
                if (!discPath || cachedDiscCx !== cx || cachedDiscCy !== cy || cachedDiscR !== R) {
                    discPath?.dispose();
                    pathBuilder.reset();
                    pathBuilder.addCircle(cx, cy, R);
                    discPath = pathBuilder.build();
                    cachedDiscCx = cx;
                    cachedDiscCy = cy;
                    cachedDiscR = R;
                }
                canvas.clipPath(discPath, ClipOp.Intersect, true);
                // The body's own silhouette (the mark): the wash stays inside its mask's rect, then only its
                // coverage keeps it.
                if (clip && clipImage) {
                    if (!clipDstRect || cachedClipX !== clip.rect.x || cachedClipY !== clip.rect.y || cachedClipW !== clip.rect.width || cachedClipH !== clip.rect.height) {
                        clipDstRect = Skia.XYWHRect(clip.rect.x, clip.rect.y, clip.rect.width, clip.rect.height);
                        cachedClipX = clip.rect.x;
                        cachedClipY = clip.rect.y;
                        cachedClipW = clip.rect.width;
                        cachedClipH = clip.rect.height;
                    }
                    canvas.clipRect(clipDstRect, ClipOp.Intersect, true);
                }
                if (!bodySrcRect || !bodyDstRect || cachedBodyCols !== body.cols || cachedBodyRows !== body.rows) {
                    bodySrcRect = Skia.XYWHRect(0, 0, body.cols, body.rows);
                    bodyDstRect = Skia.XYWHRect(0, 0, body.cols * w, body.rows * h);
                    cachedBodyCols = body.cols;
                    cachedBodyRows = body.rows;
                }
                canvas.drawImageRectOptions(bodyImage, bodySrcRect, bodyDstRect, FilterMode.Linear, MipmapMode.None, paint);
                canvas.restore();
                if (clip && clipImage && clipDstRect) {
                    if (!clipSrcRect || cachedClipSrcW !== clip.mask.width || cachedClipSrcH !== clip.mask.height) {
                        clipSrcRect = Skia.XYWHRect(0, 0, clip.mask.width, clip.mask.height);
                        cachedClipSrcW = clip.mask.width;
                        cachedClipSrcH = clip.mask.height;
                    }
                    canvas.drawImageRectOptions(clipImage, clipSrcRect, clipDstRect, FilterMode.Linear, MipmapMode.None, clipPaint);
                }
                if (fadeImage) {
                    if (!boundsRect || cachedBoundsW !== frame.width || cachedBoundsH !== frame.height) {
                        boundsRect = Skia.XYWHRect(0, 0, frame.width, frame.height);
                        cachedBoundsW = frame.width;
                        cachedBoundsH = frame.height;
                    }
                    canvas.drawRect(boundsRect, maskPaint);
                }
                if (layered) canvas.restore();
            }
            drawSprites(canvas, sprites);
        } finally {
            canvas.restore();
        }
    }
    return {
        reserveSpriteBatch,
        draw,
        paint(frame: GlyphFrame) {
            return createPicture(canvas => draw(canvas, frame), { width: frame.width / dpr, height: frame.height / dpr });
        },
        dispose() {
            atlas.dispose();
            discPath?.dispose();
            bodyImage?.dispose();
            fadeImage?.dispose();
            clipImage?.dispose();
            clipPaint.dispose();
            fieldImage?.dispose();
            fieldPaint.dispose();
            pathBuilder.dispose();
            paint.dispose();
            maskPaint.dispose();
            for (const transform of transforms) transform.dispose();
        },
    };
}
