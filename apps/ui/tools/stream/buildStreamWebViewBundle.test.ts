import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildStreamWebViewBundle } from './buildStreamWebViewBundle.mjs';

const UI_DIR = resolve(__dirname, '../..');

describe('buildStreamWebViewBundle', () => {
    it('emits a packaged .bundle asset and a thin requireStreamWebViewBundleAsset wrapper', async () => {
        const tempDir = mkdtempSync(join(tmpdir(), 'stream-webview-bundle-'));
        try {
            const outputFile = join(tempDir, 'bundle.generated.ts');
            const assetDirectory = join(tempDir, 'assets');
            const built = await buildStreamWebViewBundle({
                expoAppDir: UI_DIR,
                outputFile,
                assetDirectory,
                check: false,
            });

            expect(built.bytes).toBeGreaterThan(10_000);
            expect(built.bytes).toBeLessThan(1_000_000);
            expect(built.assetPaths).toHaveLength(1);
            const [assetPath] = built.assetPaths;
            expect(assetPath).toMatch(/\.bundle$/u);

            const bundleBytes = readFileSync(assetPath);
            expect(bundleBytes.byteLength).toBe(built.bytes);

            const wrapper = readFileSync(outputFile, 'utf8');
            expect(Buffer.byteLength(wrapper, 'utf8')).toBeLessThan(1024);
            expect(wrapper).toContain('export function requireStreamWebViewBundleAsset()');
            expect(wrapper).toContain(`export const STREAM_WEBVIEW_BUNDLE_BYTES = ${built.bytes};`);
            expect(wrapper).not.toContain('export const STREAM_WEBVIEW_BUNDLE =');

            // --check passes immediately when both wrapper and asset match.
            await expect(buildStreamWebViewBundle({
                expoAppDir: UI_DIR,
                outputFile,
                assetDirectory,
                check: true,
            })).resolves.toMatchObject({ bytes: built.bytes, assetPaths: [assetPath] });
        } finally {
            rmSync(tempDir, { recursive: true, force: true });
        }
    }, 30_000);
});
