import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { buildTiptapWebViewBundle } from './buildTiptapWebViewBundle.mjs';

describe('buildTiptapWebViewBundle', () => {
    it('checks the repository TipTap wrapper and sibling packaged asset against current sources', async () => {
        const testDir = path.dirname(fileURLToPath(import.meta.url));
        const expoAppDir = path.resolve(testDir, '../..');
        const result = await buildTiptapWebViewBundle({
            expoAppDir,
            repoRootDir: path.resolve(expoAppDir, '../..'),
            check: true,
        });
        expect(result.wrote).toBe(false);

        const wrapper = await fs.readFile(result.outFile, 'utf8');
        const assetJs = await fs.readFile(result.assetFile, 'utf8');
        expect(wrapper).not.toContain('TIPTAP_WEBVIEW_BUNDLE_CHUNKS');
        expect(wrapper).not.toContain('TIPTAP_WEBVIEW_BUNDLE_JS');
        expect(wrapper).toContain('requireTiptapWebViewBundleAsset');
        expect(Buffer.byteLength(assetJs, 'utf8')).toBe(result.bundleBytes);
        expect(assetJs).toContain('HAPPIER_TIPTAP_WEBVIEW');
    });
});
