import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { transformSync } from '@babel/core';
import { build, type Plugin } from 'esbuild';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';

declare const showVoiceMark: (pose: string) => void;

const require = createRequire(import.meta.url);
const sources = resolve(import.meta.dirname, '../../..');

/** The mark's own files and the animation runtime get the worklets transform the App gives them. */
const worklets: Plugin = { name: 'worklets', setup(bundle) {
    bundle.onLoad({ filter: /components\/voice\/presence\/.*\.tsx$|react-native-reanimated\/.*\.js$/ }, async ({ path }) => ({
        contents: transformSync(await readFile(path, 'utf8'), { filename: path, configFile: false, babelrc: false, plugins: [
            ...(path.endsWith('x') ? [[require.resolve('@babel/plugin-transform-typescript'), { isTSX: true }],
                [require.resolve('@babel/plugin-transform-react-jsx'), { runtime: 'automatic' }]] : []),
            require.resolve('react-native-worklets/plugin'),
        ] })!.code!,
        loader: 'jsx', resolveDir: dirname(path),
    }));
} };
/** The line glyph beside the canvas comes from the App's icon files, which load on demand; the canvas is drawn without them. */
const noIcons: Plugin = { name: 'no-icons', setup(bundle) {
    bundle.onResolve({ filter: /components\/ui\/icons\/(Icon|chromeGlyphInk)$/ }, ({ path }) => ({ path, namespace: 'no-icons' }));
    bundle.onLoad({ filter: /.*/, namespace: 'no-icons' }, () => ({ contents: 'export const Icon = () => null; export const ChromeGlyph = () => null;' }));
} };

async function buildMark(): Promise<string> {
    const result = await build({
        stdin: { resolveDir: sources, loader: 'tsx', contents: `
            import { StyleSheet } from 'react-native-unistyles';
            import { createRoot } from 'react-dom/client';
            import { VoiceMarkArt } from '@/components/voice/presence/VoiceMark';
            StyleSheet.configure({ themes: { light: { dark: false } }, settings: { initialTheme: 'light' } } as never);
            const root = createRoot(document.getElementById('root')!);
            Object.assign(globalThis, { showVoiceMark: (pose: 'mic') => root.render(<VoiceMarkArt pose={pose} size={20} testID="mark" />) });
        ` },
        bundle: true, write: false, format: 'iife', jsx: 'automatic', platform: 'browser', logLevel: 'error',
        conditions: ['happier-source', 'browser', 'import'], mainFields: ['browser', 'module', 'main'],
        resolveExtensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.js', '.json'],
        loader: { '.js': 'jsx', '.ttf': 'empty', '.png': 'empty' },
        define: { 'process.env.NODE_ENV': '"development"', 'process.env.JEST_WORKER_ID': 'undefined', 'process.env': '{}', __DEV__: 'true', global: 'globalThis' },
        alias: { '@': sources, 'react-native': 'react-native-web', '@react-native/assets-registry/registry': 'react-native-web/dist/modules/AssetRegistry' },
        plugins: [noIcons, worklets],
    });
    return result.outputFiles[0]!.text;
}

// LIVE-21 D1: with reduced motion nothing moves, so the picture painted last stays. It was the full cloud of a ready
// call for the whole time the call was still connecting.
it('with reduced motion a call that starts shows the waiting arc, as a mark that was waiting from the start', async () => {
    const script = await buildMark();
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    const settledPixels = async (poses: readonly string[]) => {
        const page = await browser.newPage({ viewport: { width: 200, height: 120 }, reducedMotion: 'reduce' });
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.stack ?? error.message));
        try {
            await page.setContent('<!doctype html><body><div id="root" style="padding:40px"></div></body>');
            await page.addScriptTag({ content: script });
            expect(errors).toEqual([]);
            for (const pose of poses) {
                await page.evaluate(next => showVoiceMark(next), pose);
                // The animation runtime replaces its listeners a frame after a commit.
                await page.evaluate(async () => { for (let frame = 0; frame < 10; frame += 1) await new Promise(done => { requestAnimationFrame(done); }); });
                expect(errors).toEqual([]);
            }
            const shots = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
            if (shots) await page.screenshot({ path: `${shots}/mark-${poses.join('-')}.png` });
            return await page.locator('[data-testid="mark"] canvas').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL(), undefined, { timeout: 10_000 });
        } finally { await page.close(); }
    };
    try {
        const waiting = await settledPixels(['shadow']);
        const ready = await settledPixels(['ready']);
        const started = await settledPixels(['mic', 'shadow']);
        expect(waiting).not.toBe(ready);
        expect({ waiting: started === waiting, ready: started === ready }).toEqual({ waiting: true, ready: false });
    } finally { await browser.close(); }
}, 120_000);
