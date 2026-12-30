import { describe, expect, it } from 'vitest';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';

import { decodeDesignPackageV1, encodeDesignPackageV1 } from './designPackageV1.js';

const image = {
    assetId: 'image-1',
    mime: 'image/png',
    bytes: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
};
const font = {
    assetId: 'font-1',
    mime: 'font/woff2',
    bytes: Uint8Array.of(119, 79, 70, 50, 0, 0, 1, 0),
};
const snapshot = JSON.stringify({ image: image.assetId, font: font.assetId });

describe('Design snapshot package V1', () => {
    it('reopens the snapshot with both complete media assets after the source bytes are gone', () => {
        const source = image.bytes.slice();
        const stored = encodeDesignPackageV1({ snapshot, assets: [{ ...image, bytes: source }, font] });
        source.fill(0);

        const opened = decodeDesignPackageV1(stored);
        expect(opened.snapshot).toBe(snapshot);
        expect(opened.assets).toEqual(new Map([[image.assetId, image], [font.assetId, font]]));
        expect(encodeDesignPackageV1({ snapshot, assets: [...opened.assets.values()] })).toEqual(stored);
    });

    it('rejects duplicate identities and identities that would escape a package-relative asset path', () => {
        expect(() => encodeDesignPackageV1({ snapshot, assets: [image, image] })).toThrow(/asset identity/i);
        for (const assetId of ['../image', 'C:\\image', '%2e%2e', '.']) {
            expect(() => encodeDesignPackageV1({ snapshot, assets: [{ ...image, assetId }] })).toThrow(/asset identity/i);
        }
    });

    it('refuses tampered, truncated and extended package content', () => {
        const stored = encodeDesignPackageV1({ snapshot, assets: [image, font] });
        const tampered = stored.slice();
        tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
        const extended = new Uint8Array(stored.length + 1);
        extended.set(stored);
        expect(() => decodeDesignPackageV1(tampered)).toThrow(/digest/i);
        expect(() => decodeDesignPackageV1(stored.slice(0, -1))).toThrow(/length/i);
        expect(() => decodeDesignPackageV1(extended)).toThrow(/length/i);
    });

    it('refuses a package manifest with escaped paths or an unsupported version', () => {
        const stored = encodeDesignPackageV1({ snapshot, assets: [image] });
        const newline = stored.indexOf(10);
        const manifest = new TextDecoder().decode(stored.subarray(0, newline));
        const replaceManifest = (replacement: string) => {
            const header = new TextEncoder().encode(replacement + '\n');
            const bytes = new Uint8Array(header.length + stored.length - newline - 1);
            bytes.set(header);
            bytes.set(stored.subarray(newline + 1), header.length);
            return bytes;
        };
        expect(() => decodeDesignPackageV1(replaceManifest(manifest.replace('assets/image-1', '../image-1')))).toThrow(/path/i);
        expect(() => decodeDesignPackageV1(replaceManifest(manifest.replace('"v":1', '"v":2')))).toThrow(/manifest/i);
    });

    it('refuses font descriptors addressing an image or a missing package asset', () => {
        for (const assetId of [image.assetId, font.assetId]) {
            expect(() => encodeDesignPackageV1({ snapshot, assets: [image], fontFaces: [{ assetId, family: 'Example' }] }))
                .toThrow(expect.objectContaining({ code: 'design_package_invalid' }));
        }
    });

    it('opens the snapshot and verifies its font references without materializing media', () => {
        const fontFaces = [{ assetId: font.assetId, family: 'Example' }];
        const stored = encodeDesignPackageV1({ snapshot, assets: [image, font], fontFaces });

        expect(decodeDesignPackageV1(stored, { includeAssets: false })).toEqual({
            snapshot, assets: new Map(), mimeByAssetId: new Map([[image.assetId, image.mime], [font.assetId, font.mime]]), fontFaces,
            sha256ByImageId: new Map([[image.assetId, computeSha256HexDigest(image.bytes)]]),
        });
    });

    it('rewrites a media-bearing snapshot from verified bytes without exposing members to the editor', () => {
        const largeImage = { ...image, bytes: new Uint8Array(1024 * 1024) };
        largeImage.bytes.set(image.bytes);
        const assets = [largeImage, font];
        const fontFaces = [{ assetId: font.assetId, family: 'Example' }];
        const nextSnapshot = JSON.stringify({ text: 'Updated', image: image.assetId });
        const stored = encodeDesignPackageV1({ snapshot, assets, fontFaces });
        const baseline = decodeDesignPackageV1(stored);
        const expected = encodeDesignPackageV1({ snapshot: nextSnapshot, assets: [...baseline.assets.values()], fontFaces });
        expect(stored.length - stored.indexOf(10) - 1).toBe(1_048_584);

        const rewrite = decodeDesignPackageV1(stored, { prepareSnapshotRewrite: true });
        expect(rewrite.assets.size).toBe(0);
        stored.fill(0);
        expect(rewrite.rewriteSnapshot).toBeTypeOf('function');
        expect(rewrite.rewriteSnapshot?.(nextSnapshot)).toEqual(expected);
    });
});
