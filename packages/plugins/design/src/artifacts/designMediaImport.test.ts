import { describe, expect, it, vi } from 'vitest';

import { readDesignWorkspaceImage, readGoogleFontAssets } from './designMediaImport.js';
import { decodeDesignPackageV1, encodeDesignPackageV1 } from './designPackageV1.js';

describe('Design media acquisition', () => {
    it('uses the admitted workspace filesystem and preserves its typed path refusal', async () => {
        const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
        const refusal = Object.assign(new Error('Path escaped its root'), { code: 'plugin_fs_path_denied' });
        const readFile = vi.fn().mockResolvedValueOnce(bytes).mockRejectedValueOnce(refusal);
        const services = { fs: { readFile } };
        const asset = await readDesignWorkspaceImage(services, { path: 'media/logo.png', mime: 'image/png' });
        expect(readFile).toHaveBeenCalledWith({ root: 'workspace', relativePath: 'media/logo.png' }, undefined);
        expect(asset.bytes).toEqual(bytes);
        await expect(readDesignWorkspaceImage(services, { path: '../outside.png', mime: 'image/png' })).rejects.toBe(refusal);
    });

    it('keeps WOFF2 subsets and their descriptors available without a font request on reopen', async () => {
        const fontUrl = 'https://fonts.gstatic.com/s/example/latin.woff2';
        const extendedUrl = 'https://fonts.gstatic.com/s/example/latin-ext.woff2';
        const css = `@font-face {
            font-family: 'Example Font';
            font-weight: 400;
            font-style: normal;
            src: url(${fontUrl}) format('woff2');
            unicode-range: U+0000-00FF;
        }
        @font-face {
            font-family: 'Example Font';
            src: url('${extendedUrl}') format("woff2");
            unicode-range: U+0100-024F;
        }
        @font-face {
            font-family: 'Example Font';
            src: url(${fontUrl}) format('woff2');
            font-weight: 500;
        }`;
        let extendedRequested = false;
        const request = vi.fn(async ({ url }: { url: string }) => {
            if (url === fontUrl) {
                await Promise.resolve();
                expect(extendedRequested).toBe(true);
                return { status: 200, body: Uint8Array.of(119, 79, 70, 50, 1) };
            }
            if (url === extendedUrl) {
                extendedRequested = true;
                return { status: 200, body: Uint8Array.of(119, 79, 70, 50, 2) };
            }
            return { status: 200, body: new TextEncoder().encode(css) };
        });
        const { assets, faces } = await readGoogleFontAssets({ request }, { family: 'Example Font' });
        expect(request.mock.calls.map(([input]) => input.url)).toEqual([
            'https://fonts.googleapis.com/css2?family=Example+Font', fontUrl, extendedUrl,
        ]);
        const snapshot = JSON.stringify({ kind: 'design_work.v1', assets: assets.map(asset => asset.assetId) });
        const opened = decodeDesignPackageV1(encodeDesignPackageV1({ snapshot, assets, fontFaces: faces }));
        expect(opened.snapshot).toBe(snapshot);
        expect(opened.fontFaces).toEqual([
            { assetId: assets[0]?.assetId, family: 'Example Font', style: 'normal', weight: '400', unicodeRange: 'U+0000-00FF' },
            { assetId: assets[1]?.assetId, family: 'Example Font', unicodeRange: 'U+0100-024F' },
            { assetId: assets[0]?.assetId, family: 'Example Font', weight: '500' },
        ]);
        expect(opened.assets.get(assets[1]!.assetId)?.bytes).toEqual(Uint8Array.of(119, 79, 70, 50, 2));
    });

    it('refuses a stylesheet that points outside Google Fonts before downloading a face', async () => {
        const request = vi.fn().mockResolvedValue({
            status: 200,
            body: new TextEncoder().encode("@font-face { src: url(https://other.invalid/example.woff2) format('woff2'); }"),
        });
        await expect(readGoogleFontAssets({ request }, { family: 'Example' })).rejects.toMatchObject({ code: 'design_google_font_unavailable' });
        expect(request).toHaveBeenCalledTimes(1);
    });
});
