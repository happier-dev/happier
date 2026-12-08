import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { test } from 'node:test';
import { build, transform } from 'esbuild';
import { chromium } from '@playwright/test';

test('Metro selects the CSP-safe web evaluator and preserves the native compiler', async () => {
    const require = createRequire(import.meta.url);
    const uiRoot = fileURLToPath(new URL('../apps/ui/', import.meta.url));
    const config = await require('metro').loadConfig({ cwd: uiRoot, config: join(uiRoot, 'metro.config.js') });
    config.maxWorkers = 2;
    config.reporter = { update() {} };
    const Bundler = require('metro/private/Bundler').default;
    const bundler = new Bundler(config, { watch: false });
    try {
        const graph = await bundler.getDependencyGraph();
        const origin = join(uiRoot, 'sources/components/plugins/reactNative/commonJsLoaderBackend.ts');
        const dependency = { name: './commonJsEvaluator', data: { isESMImport: true } };
        const web = graph.resolveDependency(origin, dependency, 'web', { dev: false });
        const native = graph.resolveDependency(origin, dependency, 'ios', { dev: false });
        assert.equal(web.filePath, join(uiRoot, 'sources/components/plugins/reactNative/commonJsEvaluator.web.ts'));
        assert.equal(native.filePath, join(uiRoot, 'sources/components/plugins/reactNative/commonJsEvaluator.ts'));
        assert.doesNotMatch(await readFile(web.filePath, 'utf8'), /new\s+Function\s*\(/u);
    } finally { await bundler.end(); }
});

// The entry is a network script: Playwright evaluation itself bypasses CSP's eval restriction.
test('installed executable compiler returns same-realm React functions under strict CSP', async () => {
    const source = await readFile(new URL('../apps/ui/sources/components/plugins/reactNative/commonJsLoaderBackend.ts', import.meta.url), 'utf8');
    const backend = await transform(source, { loader: 'ts', format: 'esm' });
    const entrySource = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { compilePluginUiCommonJsModule } from '/backend.js';
(async () => { try {
let evalRefused = false; try { new Function('return 1')(); } catch { evalRefused = true; }
const identity = { pluginId: 'strict-csp', artifactId: 'surface', digest: 'sha256:admitted' };
const run = await compilePluginUiCommonJsModule('exports.renderSurface = () => require("react").createElement("p", null, "Installed UI");', identity);
const plugin = { exports: {} }; run(plugin, plugin.exports, name => name === 'react' ? React : undefined);
const element = plugin.exports.renderSurface();
flushSync(() => createRoot(document.getElementById('plugin')).render(element));
globalThis.result = { evalRefused, isReactElement: React.isValidElement(element), type: element.type, text: document.getElementById('plugin').textContent };
} catch (error) { globalThis.result = { error: error.message }; } })();`;
    const entry = await build({ stdin: { contents: entrySource, resolveDir: new URL('../', import.meta.url).pathname },
        bundle: true, write: false, format: 'esm', platform: 'browser', external: ['/backend.js'],
        define: { 'process.env.NODE_ENV': '"production"' } });
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage();
        await page.route('https://plugin-csp.test/**', route => {
            const path = new URL(route.request().url()).pathname;
            if (path === '/entry.js' || path === '/backend.js') return route.fulfill({ contentType: 'text/javascript', body: path === '/entry.js' ? entry.outputFiles[0].text : backend.code });
            return route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': "default-src 'none'; script-src 'self' blob:" }, body: '<!doctype html><div id="plugin"></div><script type="module" src="/entry.js"></script>' });
        });
        const pageError = new Promise((_, reject) => page.once('pageerror', reject));
        const completed = Promise.race([page.waitForFunction(() => globalThis.result), pageError]);
        await page.goto('https://plugin-csp.test/');
        await completed;
        assert.deepEqual(await page.evaluate(() => globalThis.result), { evalRefused: true, isReactElement: true, type: 'p', text: 'Installed UI' });
    } finally { await browser.close(); }
});
