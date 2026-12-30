import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build, type BuildOptions } from 'esbuild';
import { expect, test } from 'vitest';

import { hostedWebModuleAssets, hostedWebModuleOutputNames } from '../../../../plugin-sdk/src/ui/build/hostedWebModuleAssets';
import { resolveHostedWebAssetContentTypeV1 } from '../../../../protocol/src/plugins/ui/hostedWebAssetMime';

const root = fileURLToPath(new URL('../..', import.meta.url));
const adapter = resolve(root, 'src/office/viewer/xlsx.ts');
const workbook = resolve(root, 'test/fixtures/office/workbook-review-before.xlsx');

test('fits the Prices sheet at 390 px and restores its original scale when widened', async () => {
    const outdir = resolve(root, 'test/office/xlsx-browser-output');
    const staged: Parameters<typeof hostedWebModuleAssets>[2] = new Map();
    const config: BuildOptions = {
        bundle: true, write: false, format: 'esm', conditions: ['happier-source'],
        target: ['es2022'], jsx: 'automatic', outdir, ...hostedWebModuleOutputNames,
        nodePaths: process.env.NODE_PATH?.split(delimiter),
        define: { 'process.env.NODE_ENV': '"production"' },
    };
    const assets = hostedWebModuleAssets(async entry => (await build({
        ...config, entryPoints: { worker: entry }, plugins: [assets],
    })).outputFiles!, outdir, staged);
    const bundle = await build({
        ...config, plugins: [assets], stdin: {
            sourcefile: 'entry.ts', resolveDir: root, loader: 'ts',
            contents: `
                import { createOfficeAdapter } from ${JSON.stringify(adapter)};
                const file = await fetch('/workbook.xlsx');
                const viewer = document.getElementById('workbook');
                const controller = new AbortController();
                const office = createOfficeAdapter(viewer, { signal: controller.signal });
                addEventListener('pagehide', () => controller.abort());
                await office.open(new Uint8Array(await file.arrayBuffer()));
                viewer.dataset.ready = 'true';
            `,
        },
    });
    const output = new Map([...bundle.outputFiles!, ...staged.values()].map(file =>
        [relative(outdir, file.path), file.contents]));
    const styles = [...output.keys()].filter(name => name.endsWith('.css')).map(name =>
        `<link rel="stylesheet" href="/${name}">`).join('');
    const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
        ${styles}<div id="workbook" style="height:600px;visibility:hidden"></div>
        <style>#workbook[data-ready] { visibility: visible !important; }</style>
        <script type="module" src="/stdin.js"></script>`;
    const bytes = await readFile(workbook);
    const server = createServer((request, response) => {
        const name = new URL(request.url ?? '/', 'http://localhost').pathname.slice(1);
        if (!name) return response.setHeader('content-type', 'text/html').end(html);
        if (name === 'workbook.xlsx') return response.end(bytes);
        const asset = output.get(name);
        if (!asset) return response.writeHead(404).end();
        response.setHeader('content-type', resolveHostedWebAssetContentTypeV1(name) ?? 'application/octet-stream').end(asset);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 900, height: 844 }, isMobile: true, hasTouch: true });
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server unavailable');
        await page.goto(`http://127.0.0.1:${address.port}`);
        const viewer = page.locator('#workbook[data-ready]');
        await viewer.waitFor({ timeout: 25_000 });
        const headers = viewer.getByTestId('xlsx-column-headers');
        const firstColumn = headers.locator('[data-col="0"]');
        const lastColumn = headers.locator('[data-col="3"]');
        await lastColumn.waitFor();
        const firstColumnWidth = () => firstColumn.evaluate(column => column.getBoundingClientRect().width);
        const wideWidth = await firstColumnWidth();

        await page.setViewportSize({ width: 390, height: 844 });
        await expect.poll(() => lastColumn.evaluate(column => {
            const clip = column.parentElement!.getBoundingClientRect();
            const header = column.getBoundingClientRect();
            return Math.round(header.right - clip.right);
        }), { timeout: 5000 }).toBeLessThanOrEqual(1);
        expect(await firstColumnWidth()).toBeLessThan(wideWidth);

        await page.setViewportSize({ width: 900, height: 844 });
        await expect.poll(firstColumnWidth).toBe(wideWidth);
    } finally {
        await browser?.close();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}, 60_000);
