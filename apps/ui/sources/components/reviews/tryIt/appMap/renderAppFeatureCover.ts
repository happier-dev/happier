import type { ImageRectV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';

import { flattenAnnotatedImage } from '@/components/ui/media/annotation/flattenImage';
import { withVideoFrameSource } from '@/components/workspaces/files/file/videoFrameAccess';

const COVER_WIDTH = 8;
const COVER_HEIGHT = 5;
export const APP_FEATURE_COVER_ASPECT_RATIO = COVER_WIDTH / COVER_HEIGHT;

function fitCrop(crop: ImageRectV1, frame: Readonly<{ width: number; height: number }>): ImageRectV1 | null {
    const { x, y, width, height } = crop;
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0
        || x >= frame.width || y >= frame.height || x + width <= 0 || y + height <= 0) return null;

    // Round outwards to keep the selected pixels. The two sides use the same integer scale.
    const left = Math.max(0, Math.floor(x));
    const top = Math.max(0, Math.floor(y));
    const right = Math.min(frame.width, Math.ceil(x + width));
    const bottom = Math.min(frame.height, Math.ceil(y + height));
    const needed = Math.ceil(Math.max((right - left) / COVER_WIDTH, (bottom - top) / COVER_HEIGHT));
    const available = Math.floor(Math.min(frame.width / COVER_WIDTH, frame.height / COVER_HEIGHT));
    const inside = x >= 0 && y >= 0 && x + width <= frame.width && y + height <= frame.height;
    const scale = inside ? Math.min(needed, available) : available;
    if (scale === 0) return null;

    const fitWidth = COVER_WIDTH * scale;
    const fitHeight = COVER_HEIGHT * scale;
    const place = (center: number, size: number, extent: number, start: number, end: number) => {
        const first = Math.max(0, end - size);
        const last = Math.min(start, extent - size);
        const centered = Math.round(center - size / 2);
        return first <= last ? Math.min(last, Math.max(first, centered))
            : Math.min(extent - size, Math.max(0, centered));
    };
    return {
        x: place(x + width / 2, fitWidth, frame.width, left, right),
        y: place(y + height / 2, fitHeight, frame.height, top, bottom),
        width: fitWidth,
        height: fitHeight,
    };
}

type Frame = Readonly<{ uri: string; width: number; height: number }>;

/** The chosen part of one picture, as it stands there. */
async function cropAppFeatureFrame(frame: Frame, crop: ImageRectV1) {
    const fitted = fitCrop(crop, frame);
    if (!fitted) return { ok: false as const, reason: 'invalidCrop' as const };
    const image = { width: frame.width, height: frame.height, scale: 1 };
    return flattenAnnotatedImage({ ...image, uri: frame.uri }, { v: 1, image, crop: fitted, marks: [] });
}

/** The part of a live picture the tester points at. The stream may be smaller than the screen the part was measured on. */
export async function readLiveAppFeaturePicture(frame: Frame, crop: ImageRectV1, measuredOn: Readonly<{ width: number; height: number }>): Promise<Uint8Array | null> {
    const scale = frame.width / measuredOn.width;
    const result = await cropAppFeatureFrame(frame, { x: crop.x * scale, y: crop.y * scale, width: crop.width * scale, height: crop.height * scale });
    return result.ok ? result.png : null;
}

/** Use a URI held by the authorized Review recording reader. The PNG retains the source crop's pixels. */
export async function renderAppFeatureCover(
    uri: string,
    { atMs, crop }: Readonly<{ atMs: number; crop: ImageRectV1 }>,
    signal?: AbortSignal,
) {
    return withVideoFrameSource(uri, async controls => {
        const frame = await controls.readFrame({ timeSeconds: atMs / 1000, signal });
        const result = await cropAppFeatureFrame(frame, crop);
        signal?.throwIfAborted();
        return result;
    }, signal);
}
