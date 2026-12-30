import { createHash } from 'node:crypto';
import { backdropBandGrade, cropOf, pictureBackdropProps, releaseLook, renderBackdrop,
    type AtmospherePixels, type AtmosphereRgb, type AtmosphereTheme } from '@happier-dev/brand/atmosphere';
import type { PublicProfilePictureDescriptorV1 } from '@happier-dev/protocol/account/publicProfileAtmosphere';
import * as privacyKit from 'privacy-kit';
import { IMAGE_MAX_DECODE_PIXELS } from '@/storage/blob/processImage';
import { loadSharp } from '@/storage/blob/sharpRuntime';

export interface PublicProfileBackdropInput {
    bytes: Buffer;
    picture: PublicProfilePictureDescriptorV1;
    layout: 'horizon' | 'wallpaper';
    width: number;
    height: number;
    /** Device pixels per CSS pixel, as supplied to Brand by BackdropCanvas. */
    dpr?: number;
    theme: AtmosphereTheme;
    page: AtmosphereRgb;
    horizonAt: number;
}

export interface PublicProfileBackdrop {
    bytes: Buffer;
    mimeType: 'image/png';
    width: number;
    height: number;
}

// Each fixed hero/card/OG edition retains its latest paint. The request
// must already have loaded the currently admitted picture to reuse it.
const latestPaintByEdition = new Map<string, {
    key: string;
    paint: Promise<PublicProfileBackdrop>;
}>();

/**
 * Physical raster adapter only. The caller admits the current publication before
 * supplying its normalized local bytes; this function has no URL/storage authority.
 * Brand owns composition, crop, grade, effect and dissolve decisions.
 */
export async function renderPublicProfileBackdrop(input: PublicProfileBackdropInput): Promise<PublicProfileBackdrop> {
    if (!Number.isInteger(input.width) || input.width <= 0 || !Number.isInteger(input.height) || input.height <= 0) {
        throw new RangeError('Backdrop dimensions must be positive integer pixels');
    }
    const { bytes, picture, layout, width, height, dpr, theme, page, horizonAt } = input;
    const edition = JSON.stringify([width, height, dpr ?? 1, theme, horizonAt]);
    const key = createHash('sha256').update(JSON.stringify([picture, layout, page])).update(bytes).digest('hex');
    const latest = latestPaintByEdition.get(edition);
    if (latest?.key === key) return latest.paint;

    const paint = paintPublicProfileBackdrop(input);
    latestPaintByEdition.set(edition, { key, paint });
    try {
        return await paint;
    } catch (error) {
        if (latestPaintByEdition.get(edition)?.paint === paint) latestPaintByEdition.delete(edition);
        throw error;
    }
}

async function paintPublicProfileBackdrop(input: PublicProfileBackdropInput): Promise<PublicProfileBackdrop> {
    const sharp = await loadSharp();
    const decoded = await sharp(input.bytes, { limitInputPixels: IMAGE_MAX_DECODE_PIXELS, autoOrient: true })
        .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    // Embed only freshly decoded pixels, never a supplied SVG, URL or original
    // metadata. The SVG below is solely Sharp's fixed-size sampling viewport.
    const png = await sharp(decoded.data, { raw: { width: decoded.info.width, height: decoded.info.height, channels: 4 } }).png().toBuffer();
    const source = { uri: `data:image/png;base64,${privacyKit.encodeBase64(png)}`, w: decoded.info.width, h: decoded.info.height };
    const props = pictureBackdropProps({ picture: input.picture, look: releaseLook(input.picture),
        layout: input.layout, theme: input.theme, page: input.page, horizonAt: input.horizonAt });
    const crop = cropOf(source, input.width, input.height, props.focus, props.horizon);
    const sampled = await sampleCrop(source, crop, input.width, input.height);
    const backdrop = renderBackdrop({ ...props, source: sampled, dpr: input.dpr,
        grade: backdropBandGrade(props.grade, crop, props.horizon) });
    const bytes = await sharp(Buffer.from(backdrop.rgba), { raw: { width: input.width, height: input.height, channels: 4 } }).png().toBuffer();
    return { bytes, mimeType: 'image/png', width: input.width, height: input.height };
}

async function sampleCrop(source: Readonly<{ uri: string; w: number; h: number }>, crop: ReturnType<typeof cropOf>, width: number, height: number): Promise<AtmospherePixels> {
    if (!Number.isFinite(crop.s) || crop.s <= 0 || !Number.isFinite(crop.sx) || !Number.isFinite(crop.sy)) {
        throw new RangeError('Invalid atmosphere crop');
    }
    const sharp = await loadSharp();
    // Sharp applies all extract operations before affine, so a raw affine result
    // expands with zoom before it can be clipped. Its existing librsvg adapter
    // samples directly into this viewport, preserving fractional source offsets
    // and transparency outside the source without materializing a zoomed image.
    const viewport = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image href="${source.uri}" x="${-crop.sx * crop.s}" y="${-crop.sy * crop.s}" width="${source.w * crop.s}" height="${source.h * crop.s}" preserveAspectRatio="none"/></svg>`;
    const sampled = await sharp(Buffer.from(viewport)).ensureAlpha().raw().toBuffer();
    return { rgba: new Uint8ClampedArray(sampled), w: width, h: height };
}
