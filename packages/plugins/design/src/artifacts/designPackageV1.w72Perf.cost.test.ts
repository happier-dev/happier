import { describe, expect, it } from 'vitest';
import { prepareDesignWorkMedia, type DesignPackageAssetV1, type DesignPackageFontFaceV1 } from './designPackageV1.js';
import type { DesignWorkV1 } from './designWorkV1.js';

describe('W72 designPackageV1 O(F^2)->O(F) fontFaces deduplication cost contract', () => {
    it('deduplicates fontFaces in O(F) property reads rather than O(F^2) pluginJsonValuesEqual scans', () => {
        const count = 120;
        const woff2 = Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 0, 0, 1, 0);
        const assets = new Map<string, DesignPackageAssetV1>();
        let propertyReads = 0;
        const makeTrackedFace = (i: number): DesignPackageFontFaceV1 => {
            const raw: DesignPackageFontFaceV1 = {
                family: `FontFamily-${i}`,
                assetId: `font-${i}`,
                style: 'normal',
                weight: String(400 + (i % 5) * 100),
            };
            return new Proxy(raw, {
                get(target, prop, receiver) {
                    if (prop === 'family' || prop === 'assetId' || prop === 'weight') propertyReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
                getOwnPropertyDescriptor(target, prop) {
                    if (prop === 'family' || prop === 'assetId' || prop === 'weight') propertyReads += 1;
                    return Reflect.getOwnPropertyDescriptor(target, prop);
                },
            });
        };

        const existingFaces: DesignPackageFontFaceV1[] = [];
        const addedFaces: DesignPackageFontFaceV1[] = [];
        for (let i = 0; i < count; i += 1) {
            const assetId = `font-${i}`;
            assets.set(assetId, { assetId, mime: 'font/woff2', bytes: woff2 });
            existingFaces.push(makeTrackedFace(i));
        }
        for (let i = 0; i < count; i += 1) {
            const idx = i < count / 2 ? i : count + i;
            if (idx >= count) {
                const assetId = `font-${idx}`;
                assets.set(assetId, { assetId, mime: 'font/woff2', bytes: woff2 });
            }
            addedFaces.push(makeTrackedFace(idx));
        }

        const work = { v: 1, title: 'Perf', assets: [] } as unknown as DesignWorkV1;
        const result = prepareDesignWorkMedia(
            work,
            { assets, fontFaces: existingFaces },
            { assets: [], faces: addedFaces },
        );

        expect(result.fontFaces).toHaveLength(count + count / 2);
        // On pure origin/v0.3: O(F^2) pluginJsonValuesEqual calls getOwnPropertyDescriptor > 25,000 times.
        // With O(F) Set keying: <= (existing + added) * 3 = 720 reads.
        expect(propertyReads).toBeLessThan(1_200);
    });
});
