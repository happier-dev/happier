import { expect, it } from 'vitest';

import type { DesignBuildManifestV1 } from '../../artifacts/designBuildManifestV1.js';
import { designBuiltPairPicture } from './designBuiltPairPicture.js';

const stored = { blobId: 'b', sha256: 'a'.repeat(64), mime: 'image/png' as const, sizeBytes: 3, width: 390, height: 840 };
const phone = { id: 'phone', frameId: 'shop', viewportId: 'phone', modeId: 'light', reference: stored, built: { ...stored, width: 1170, height: 2520, measuredViewport: { width: 390, height: 840 } } };
const desk = { ...phone, id: 'desk', viewportId: 'desk', reference: { ...stored, width: 1440, height: 900 }, built: { ...stored, width: 1440, height: 900 } };
const seen = (id: string, viewId: string, y: number, look?: { x: number; y: number; width: number }) =>
    ({ id, number: 1, viewId, text: id, place: { x: 0.4, y, width: 0.2, height: 0.05 }, ...(look ? { look } : {}) });
const views = [desk, phone] as DesignBuildManifestV1['views'];

it('shows the size and the place that is talked about: what is new, else what was put right', () => {
    const look = { x: 0, y: 1.1, width: 0.66 };
    expect(designBuiltPairPicture({ views, observations: [seen('colour', 'phone', 0.6, look)] }, [seen('price', 'desk', 0.2)]))
        .toMatchObject({ viewId: 'phone', look, shape: 1.5, built: { width: 1170, height: 2520 } });
    // One that was there before says nothing new.
    expect(designBuiltPairPicture({ views, observations: [seen('colour', 'phone', 0.6, look)] }, [seen('price', 'desk', 0.2)], new Set(['colour'])))
        .toMatchObject({ viewId: 'desk', look: { width: 640 / 1440 }, shape: 1.9 });
});

it('shows several things in one look when they stand close, and else the whole page', () => {
    const near = designBuiltPairPicture({ views, observations: [seen('price', 'phone', 0.5), seen('button', 'phone', 0.7)] })!;
    expect([near.look?.x, near.look?.width, near.shape]).toEqual([0, 1, 1.05]);
    expect(near.look!.y).toBeLessThan(0.5 * 840 / 390);
    expect(designBuiltPairPicture({ views, observations: [seen('mug', 'phone', 0.05), seen('line', 'phone', 0.9)] })).toMatchObject({ viewId: 'phone', shape: 0.8 });
    const { blobId, sha256, mime, sizeBytes } = stored;
    const reference = { blobId, sha256, mime, sizeBytes };
    expect(designBuiltPairPicture({ views })).toEqual({
        viewId: 'desk', design: { width: 1440, height: 900 }, built: { width: 1440, height: 900 },
        references: { reference, built: reference }, shape: 0.8,
    });
    expect(designBuiltPairPicture({ views: [{ ...phone, built: undefined }] })).toBeNull();
});
