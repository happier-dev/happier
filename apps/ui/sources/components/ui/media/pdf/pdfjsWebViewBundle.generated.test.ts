import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

import { PDFJS_WEBVIEW_BUNDLE_BYTES } from './pdfjsWebViewBundle.generated';
import {
    createPdfjsWebViewBundleSource,
    PDFJS_WEBVIEW_BUNDLE_OUTPUT_RELATIVE_PATHS,
    verifyPdfjsWebViewBundle,
} from '../../../../../tools/pdfjs/buildPdfjsWebViewBundle.mjs';

const expoAppDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const [generatedModulePath, assetPath] = PDFJS_WEBVIEW_BUNDLE_OUTPUT_RELATIVE_PATHS.map(output => path.resolve(expoAppDir, output));

describe('native PDF.js WebView bundle', () => {
    it('ships the runtime as a packaged .bundle asset with no CDN fallback and keeps the TS wrapper tiny', () => {
        const wrapperSource = fs.readFileSync(generatedModulePath!, 'utf8');
        const bundleJs = fs.readFileSync(assetPath!, 'utf8');
        expect(Buffer.byteLength(wrapperSource, 'utf8')).toBeLessThan(1024);
        expect(wrapperSource).not.toContain('PDFJS_WEBVIEW_BUNDLE_JS');
        expect(bundleJs).toContain('__pdfAppend');
        expect(bundleJs).not.toContain('cdn.jsdelivr.net');
        expect(bundleJs).not.toContain('unpkg.com');
        expect(Buffer.byteLength(bundleJs, 'utf8')).toBe(PDFJS_WEBVIEW_BUNDLE_BYTES);
    });

    it('is byte-for-byte fresh from the current entry and locked dependencies', async () => {
        const expected = await createPdfjsWebViewBundleSource({ expoAppDir });
        expect(fs.readFileSync(generatedModulePath!, 'utf8')).toBe(expected.contents);
        expect(fs.readFileSync(assetPath!, 'utf8')).toBe(expected.asset);
        await expect(verifyPdfjsWebViewBundle({ expoAppDir })).resolves.toMatchObject({
            bundleBytes: expected.bundleBytes,
        });
    });
});
