import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { buildXtermWebViewBundle } from './buildXtermWebViewBundle.mjs';

describe('buildXtermWebViewBundle', () => {
    it('checks the repository Xterm wrapper, sibling packaged asset, and helpers against current sources', async () => {
        const testDir = path.dirname(fileURLToPath(import.meta.url));
        const expoAppDir = path.resolve(testDir, '../..');
        const result = await buildXtermWebViewBundle({
            expoAppDir,
            repoRootDir: path.resolve(expoAppDir, '../..'),
            check: true,
        });
        expect(result.wrote).toBe(false);

        const wrapper = await fs.readFile(result.outFile, 'utf8');
        const assetJs = await fs.readFile(result.assetFile, 'utf8');
        expect(wrapper).not.toContain('XTERM_WEBVIEW_BUNDLE_CHUNKS');
        expect(wrapper).not.toContain('XTERM_WEBVIEW_BUNDLE_JS');
        expect(wrapper).toContain('requireXtermWebViewBundleAsset');
        expect(Buffer.byteLength(wrapper, 'utf8')).toBeLessThan(16 * 1024);
        expect(Buffer.byteLength(assetJs, 'utf8')).toBe(result.bundleBytes);

        const target: Record<string, unknown> = {};
        new Function('globalThis', assetJs)(target);
        const abi = target.HAPPIER_XTERM_WEBVIEW;
        for (const member of ['Terminal', 'FitAddon', 'WebLinksAddon', 'SearchAddon']) {
            expect(abi).toHaveProperty(member);
        }
    });
});
