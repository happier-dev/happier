import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
    TIPTAP_WEBVIEW_BUNDLE_BYTES,
    TIPTAP_WEBVIEW_CSS,
    requireTiptapWebViewBundleAsset,
} from '../tiptapWebViewBundle.generated';

const BRIDGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WRAPPER_PATH = path.join(BRIDGE_DIR, 'tiptapWebViewBundle.generated.ts');
const ASSET_PATH = path.join(BRIDGE_DIR, 'tiptapWebViewBundle.generated.bundle');

/**
 * R6 / D9: the committed native WebView bundle asset is load-bearing — there is NO CDN
 * fallback. If the generated bundle asset regresses to empty/placeholder, the native
 * rich editor fails closed to raw for everyone. At the same time, the TypeScript wrapper
 * must stay small so the ~475 KB runtime stays out of the app's JS/Hermes bundle.
 */

describe('tiptapWebViewBundle.generated', () => {
    it('keeps the generated TypeScript wrapper tiny and ships the runtime as a sibling packaged asset', () => {
        const wrapperSource = fs.readFileSync(WRAPPER_PATH, 'utf8');
        expect(wrapperSource).not.toContain('TIPTAP_WEBVIEW_BUNDLE_CHUNKS');
        expect(wrapperSource).not.toContain('TIPTAP_WEBVIEW_BUNDLE_JS');
        expect(Buffer.byteLength(wrapperSource, 'utf8')).toBeLessThan(16 * 1024);
        expect(typeof requireTiptapWebViewBundleAsset).toBe('function');

        const bundleJs = fs.readFileSync(ASSET_PATH, 'utf8');
        expect(bundleJs.length).toBeGreaterThan(0);
        expect(Buffer.byteLength(bundleJs, 'utf8')).toBe(TIPTAP_WEBVIEW_BUNDLE_BYTES);
    });

    it('embeds the headless WebView runtime global assignment in the sibling asset', () => {
        const bundleJs = fs.readFileSync(ASSET_PATH, 'utf8');
        // The esbuild entry assigns `globalThis.HAPPIER_TIPTAP_WEBVIEW`; a real
        // build contains that identifier (a placeholder would not).
        expect(bundleJs).toContain('HAPPIER_TIPTAP_WEBVIEW');
    });

    it('does not dispatch raw bridge command names by spreading arbitrary args', () => {
        const bundleJs = fs.readFileSync(ASSET_PATH, 'utf8');
        expect(bundleJs).not.toMatch(/kind:[A-Za-z_$][\w$]*,\.\.\.[A-Za-z_$][\w$]*/);
    });

    it('exports the ProseMirror CSS as a string', () => {
        expect(typeof TIPTAP_WEBVIEW_CSS).toBe('string');
        expect(TIPTAP_WEBVIEW_CSS.length).toBeGreaterThan(0);
    });

    it('replaces upstream hardcoded selection chrome colors with theme CSS variables', () => {
        expect(TIPTAP_WEBVIEW_CSS).not.toContain('#8cf');
        expect(TIPTAP_WEBVIEW_CSS).not.toContain('border-top: 1px solid black;');
        expect(TIPTAP_WEBVIEW_CSS).toContain('var(--happier-tiptap-selection-accent-color)');
        expect(TIPTAP_WEBVIEW_CSS).toContain('var(--happier-tiptap-gap-cursor-color)');
    });
});
