import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { delimiter, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '@playwright/test';
import { build, type BuildOptions } from 'esbuild';
import { unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';

import { hostedWebModuleAssets, hostedWebModuleOutputNames } from '../../../../plugin-sdk/src/ui/build/hostedWebModuleAssets';
import { isSvgAndroidTouchSoundImport } from '../../../../plugin-sdk/src/ui/build/isSvgAndroidTouchSoundImport';
import { resolveHostedWebAssetContentTypeV1 } from '../../../../protocol/src/plugins/ui/hostedWebAssetMime';

const root = fileURLToPath(new URL('../..', import.meta.url));
const adapter = resolve(root, 'src/office/viewer/xlsx.ts');
const workbook = resolve(root, 'test/fixtures/office/workbook-review-before.xlsx');

const requireUi = createRequire(new URL('../../../../../apps/ui/package.json', import.meta.url));

/** The whole page around the workbook, with Files as its host. */
const openPage = `
    const { officeSurface } = await import(${JSON.stringify(resolve(root, 'src/ui/office/OfficePage.tsx'))});
    const { createSurfaceContextFixture } = await import(${JSON.stringify(resolve(root, '../../plugin-sdk/src/ui/surfaceContext.fixture.ts'))});
    const { createRoot } = await import('react-dom/client');
    const { applyPluginUiThemeCssVariables } = await import('@happier-dev/plugin-sdk/ui/client');
    const surface = createSurfaceContextFixture({ colorScheme: 'light' });
    applyPluginUiThemeCssVariables(surface.theme, document.documentElement);
    const ref = { kind: 'workspaceFile', handle: 'workbook' }, mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const page = officeSurface({
        file: { ref, format: 'xlsx', source: { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'prices.xlsx' } },
        loadAdapter: async () => createOfficeAdapter, watchFile: () => () => {},
    });
    viewer.removeAttribute('style');
    viewer.removeAttribute('class');
    document.body.style.margin = '0';
    createRoot(viewer).render(page({
        surface, plugin: { id: 'com.acme.fixture', version: '1' },
        signal: new AbortController().signal,
        hostApi: {
            async statOpenableContent() { return { status: 'ready', sizeBytes: bytes.length, contentClass: 'binary', mimeType, extension: '.xlsx', revision: 'v1' }; },
            async readOpenableContent() {
                return { status: 'ready', revision: 'v1', content: { kind: 'base64', base64: btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')) } };
            },
            async readResource() { throw new Error('no Resource here'); },
            async executeAction() { return { kind: 'no_review' }; },
            async watchContext() { return { async dispose() {} }; },
            async deviceState() { return { status: 'ready', value: null }; },
            async saveOpenableContent() { throw new Error('nothing is saved here'); },
        },
    }));`;

async function withWorkbook(bytes: Uint8Array, opened: string, use: (page: Page) => Promise<void>) {
    const whole = opened === openPage;
    const outdir = resolve(root, 'test/office/xlsx-browser-output');
    const staged: Parameters<typeof hostedWebModuleAssets>[2] = new Map();
    const config: BuildOptions = {
        bundle: true, write: false, format: 'esm', conditions: ['happier-source'],
        target: ['es2022'], jsx: 'automatic', outdir, ...hostedWebModuleOutputNames,
        nodePaths: process.env.NODE_PATH?.split(delimiter),
        define: { 'process.env.NODE_ENV': '"production"', ...(whole && { global: 'globalThis' }) },
        ...(whole && {
            alias: {
                'react-native': requireUi.resolve('react-native-web/dist/index.js'),
                '@react-native/assets-registry/registry': requireUi.resolve('react-native-web/asset-registry'),
            },
            resolveExtensions: ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.css', '.json'],
        }),
    };
    const assets = hostedWebModuleAssets(async entry => (await build({
        ...config, entryPoints: { worker: entry }, plugins: [assets],
    })).outputFiles!, outdir, staged);
    const bundle = await build({
        ...config, plugins: [assets, {
            name: 'hosted-ui-browser-resolution',
            setup(build) {
                build.onResolve({ filter: /NativeSvgSoundModule/ }, ({ path, importer }) =>
                    isSvgAndroidTouchSoundImport(path, importer) ? { path, namespace: 'svg-android-sound' } : undefined);
                build.onLoad({ filter: /.*/, namespace: 'svg-android-sound' }, () => ({ contents: 'export default undefined;' }));
            },
        }], stdin: {
            sourcefile: 'entry.ts', resolveDir: root, loader: 'ts',
            contents: `
                import { createOfficeAdapter } from ${JSON.stringify(adapter)};
                import ${JSON.stringify(resolve(root, 'src/ui/office/office.css'))};
                ${whole ? `import ${JSON.stringify(resolve(root, 'src/ui/office/typing.css'))};` : ''}
                const file = await fetch('/workbook.xlsx');
                const viewer = document.getElementById('workbook');
                ${whole ? 'const bytes = new Uint8Array(await file.arrayBuffer());' : `const controller = new AbortController();
                const office = createOfficeAdapter(viewer, { signal: controller.signal });
                addEventListener('pagehide', () => controller.abort());
                await office.open(new Uint8Array(await file.arrayBuffer()));`}
                ${opened}
                viewer.dataset.ready = 'true';
            `,
        },
    });
    const output = new Map([...bundle.outputFiles!, ...staged.values()].map(file =>
        [relative(outdir, file.path), file.contents]));
    const styles = [...output.keys()].filter(name => name.endsWith('.css')).map(name =>
        `<link rel="stylesheet" href="/${name}">`).join('');
    const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
        ${styles}<div id="workbook" class="office-viewer" style="position:relative;height:600px;visibility:hidden"></div>
        <style>#workbook[data-ready] { visibility: visible !important; }</style>
        <script type="module" src="/stdin.js"></script>`;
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
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.stack ?? error.message));
        await page.goto(`http://127.0.0.1:${address.port}`);
        try {
            await page.locator('#workbook[data-ready]').waitFor({ timeout: 25_000 });
        } catch (error) {
            throw new Error(errors.join('\n'), { cause: error });
        }
        await use(page);
    } finally {
        await browser?.close();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}

test('fits the Prices sheet at 390 px and restores its original scale when widened', async () => {
    await withWorkbook(await readFile(workbook), '', async page => {
        const viewer = page.locator('#workbook');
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
    });
}, 60_000);

/** The same workbook with its chart held by two cells, so that it grows with the rows on the screen. */
function heldByTwoCells(bytes: Uint8Array) {
    const files = unzipSync(bytes);
    const name = 'xl/drawings/drawing1.xml';
    files[name] = new TextEncoder().encode(new TextDecoder().decode(files[name]).replaceAll('oneCellAnchor', 'twoCellAnchor')
        .replace(/<ext [^>]*\/>/, '<to><col>6</col><colOff>0</colOff><row>28</row><rowOff>0</rowOff></to>'));
    return zipSync(files);
}

test.each([['held by one cell', (bytes: Uint8Array) => bytes], ['held by two cells', heldByTwoCells]])('shows how tall a column of the chart was, exactly over the painted one: %s', async (_, prepare) => {
    // €24 became €19 for two bags, so the third column fell from 48 to 38.
    await withWorkbook(prepare(new Uint8Array(await readFile(workbook.replace('-before', '-after')))), `
        office.mark([
            { place: { format: 'xlsx', sheet: 'Prices', range: 'B6' }, kind: 'change', before: 24, after: 19 },
            { place: { format: 'xlsx', sheet: 'Prices', range: 'D6' }, kind: 'consequence', before: 48, after: 38 },
        ]);`, async page => {
        const old = page.locator('.office-xlsx-bar-before');
        const measure = async () => {
            const box = (await old.boundingBox())!;
            const canvas = await page.locator('#workbook canvas').first().evaluate((element: HTMLCanvasElement, box) => {
                const frame = element.getBoundingClientRect(), scale = element.width / frame.width;
                const pixels = element.getContext('2d')!.getImageData(0, 0, element.width, element.height);
                const colour = (x: number, y: number) => {
                    const at = (Math.round((y - frame.y) * scale) * element.width + Math.round((x - frame.x) * scale)) * 4;
                    return pixels.data[at]! - pixels.data[at + 2]! > 60;
                };
                const middle = box.x + box.width / 2, foot = box.y + box.height;
                const run = (step: number, x: number, y: number, along: 'x' | 'y') => {
                    let far = 0;
                    while (far < 400 && colour(along === 'x' ? x + step * far : x, along === 'y' ? y + step * far : y)) far += 1;
                    return far;
                };
                return { height: run(-1, middle, foot - 3, 'y') + 3, left: run(-1, middle, foot - 3, 'x'), right: run(1, middle, foot - 3, 'x'), foot: colour(middle, foot + 3) };
            }, box);
            return { box, canvas };
        };
        await expect.poll(() => old.count(), { timeout: 15_000 }).toBe(1);
        const scroller = page.getByTestId('xlsx-scroll');
        // First with the chart's own cell in view, then at the very end, with that cell scrolled away.
        for (const [height, end] of [[760, false], [360, true]] as const) {
            await page.locator('#workbook').evaluate((element, height) => { element.style.height = `${height}px`; }, height);
            await page.waitForTimeout(500);
            const before = (await old.boundingBox())!.y;
            const by = end ? await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; return element.scrollTop; }) : 0;
            await expect.poll(async () => Math.abs(before - by - (await old.boundingBox())!.y)).toBeLessThanOrEqual(1);
            const { box, canvas } = await measure();
            expect(canvas.foot).toBe(false);
            expect(Math.abs(canvas.height - box.height * 38 / 48)).toBeLessThanOrEqual(2);
            expect(Math.abs(canvas.left - box.width / 2)).toBeLessThanOrEqual(2);
            expect(Math.abs(canvas.right - box.width / 2)).toBeLessThanOrEqual(2);
        }
    });
}, 90_000);

test('a finger pulls the corner of the selected cells, also past the edge, and scrolls the sheet everywhere else', async () => {
    await withWorkbook(await readFile(workbook), `
        window.said = [];
        window.cells = null;
        window.unselect = () => office.clearSelection();
        office.onSelect(value => { window.said.push(value ? value.place.range : null); window.cells = value?.cells?.map(cell => cell.ref + ' ' + cell.text) ?? null; });`, async page => {
        await page.setViewportSize({ width: 390, height: 844 });
        const viewer = page.locator('#workbook');
        const picked = () => page.evaluate(() => (window as unknown as { said: (string | null)[] }).said.at(-1) ?? null);
        const corner = (side: 'start' | 'end') => page.locator(`.office-xlsx-corner[data-corner=${side}]`);
        const middle = async (side: 'start' | 'end') => {
            const box = (await corner(side).boundingBox())!;
            expect([Math.round(box.width), Math.round(box.height)]).toEqual([44, 44]);
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        };
        const cdp = await page.context().newCDPSession(page);
        const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) =>
            cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] });
        const drag = async (from: { x: number; y: number }, to: { x: number; y: number }, hold = async () => {}) => {
            await finger('touchStart', from);
            for (let step = 1; step <= 8; step += 1) {
                await finger('touchMove', { x: from.x + (to.x - from.x) * step / 8, y: from.y + (to.y - from.y) * step / 8 });
                await page.waitForTimeout(20);
            }
            await hold();
            await finger('touchEnd');
        };
        const scrolled = () => page.getByTestId('xlsx-scroll').evaluate(element => element.scrollTop);
        const rows = page.getByTestId('xlsx-row-headers');
        const rowMiddle = async (row: number) => {
            const box = (await rows.locator(`[data-row="${row - 1}"]`).boundingBox())!;
            return box.y + box.height / 2;
        };
        // The sheet is fitted to the phone first; what is measured before that lies elsewhere.
        const lastColumn = page.getByTestId('xlsx-column-headers').locator('[data-col="3"]');
        await expect.poll(() => lastColumn.evaluate(column =>
            Math.round(column.getBoundingClientRect().right - column.parentElement!.getBoundingClientRect().right)), { timeout: 5000 }).toBeLessThanOrEqual(1);
        const columnB = (await page.getByTestId('xlsx-column-headers').locator('[data-col="1"]').boundingBox())!;
        const b = columnB.x + columnB.width / 2;

        const fourth = await rowMiddle(4);
        // The row headers follow the scrolled sheet a moment later; a press aimed before that lands on another row.
        const toTop = async () => {
            await page.getByTestId('xlsx-scroll').evaluate(element => { element.scrollTop = 0; });
            await expect.poll(() => rowMiddle(4)).toBe(fourth);
        };
        await page.touchscreen.tap(b, fourth);
        await expect.poll(picked).toBe('B4');

        // Wider: the bar's selection is withheld on the way and comes back with the whole range.
        await drag(await middle('end'), { x: b, y: await rowMiddle(9) }, async () => { expect(await picked()).toBeNull(); });
        await expect.poll(picked).toBe('B4:B9');
        expect(await scrolled()).toBe(0);
        // Narrower from below, then from above.
        await drag(await middle('end'), { x: b, y: await rowMiddle(6) });
        await expect.poll(picked).toBe('B4:B6');
        await drag(await middle('start'), { x: b, y: await rowMiddle(5) });
        await expect.poll(picked).toBe('B5:B6');

        // Anywhere else a drag scrolls and the selection stays.
        await viewer.evaluate(element => { element.style.height = '190px'; });
        await page.waitForTimeout(300);
        await drag({ x: 330, y: 150 }, { x: 330, y: 60 });
        await expect.poll(scrolled).toBeGreaterThan(0);
        expect(await picked()).toBe('B5:B6');

        // B9 lies below the edge: holding the corner there brings it up.
        await toTop();
        await page.touchscreen.tap(b, await rowMiddle(4));
        await expect.poll(picked).toBe('B4');
        const box = (await viewer.boundingBox())!;
        await drag(await middle('end'), { x: b, y: box.y + box.height - 6 }, async () => { await expect.poll(scrolled, { timeout: 5000 }).toBeGreaterThan(60); });
        const range = await expect.poll(picked).toMatch(/^B4:B\d+$/).then(picked);
        expect(Number(range!.slice(4))).toBeGreaterThanOrEqual(9);

        // Taken back, no frame stays; the very same cell can be pointed at again, and its value comes along again.
        await toTop();
        const cells = () => page.evaluate(() => (window as unknown as { cells: string[] | null }).cells);
        for (let time = 0; time < 2; time += 1) {
            await page.touchscreen.tap(b, await rowMiddle(4));
            await expect.poll(picked).toBe('B4');
            await expect.poll(cells).toEqual([expect.stringMatching(/^B4 .*14/u)]);
            await page.evaluate(() => (window as unknown as { unselect: () => void }).unselect());
            await expect.poll(picked).toBeNull();
            expect(await corner('end').count()).toBe(0);
        }
    });
}, 60_000);

test('reads the selected cells each time, however they are selected and also when they are the same again', async () => {
    await withWorkbook(await readFile(workbook), `
        window.now = null;
        window.unselect = () => office.clearSelection();
        window.reopen = async () => office.open(new Uint8Array(await (await fetch('/workbook.xlsx')).arrayBuffer()));
        office.onSelect(value => { window.now = value && { range: value.place.range, cells: value.cells?.map(cell => cell.ref) ?? null }; });`, async page => {
        type Now = { range: string; cells: string[] | null } | null;
        const now = () => page.evaluate(() => (window as unknown as { now: Now }).now);
        const center = async (part: 'column' | 'row', at: number) => {
            const box = (await page.getByTestId(`xlsx-${part}-headers`).locator(`[data-${part === 'column' ? 'col' : 'row'}="${at}"]`).boundingBox())!;
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        };
        const { x: b } = await center('column', 1);
        const row = async (number: number) => (await center('row', number - 1)).y;
        const pull = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
            await page.mouse.move(from.x, from.y);
            await page.mouse.down();
            await page.mouse.move(to.x, to.y, { steps: 6 });
            await page.mouse.up();
        };
        const cdp = await page.context().newCDPSession(page);
        const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) =>
            cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] });
        const pullHandle = async (side: 'start' | 'end', to: { x: number; y: number }) => {
            const box = (await page.locator(`.office-xlsx-corner[data-corner=${side}]`).boundingBox())!;
            const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
            await finger('touchStart', from);
            for (let step = 1; step <= 6; step += 1) {
                await finger('touchMove', { x: from.x + (to.x - from.x) * step / 6, y: from.y + (to.y - from.y) * step / 6 });
                await page.waitForTimeout(20);
            }
            await finger('touchEnd');
        };
        const prices = ['B4', 'B5', 'B6'];
        const ways: readonly (readonly [string, string, () => Promise<void>, readonly string[]])[] = [
            ['the mouse', 'B4:B6', async () => pull({ x: b, y: await row(4) }, { x: b, y: await row(6) }), prices],
            ['the last handle', 'B4:B6', async () => { await page.touchscreen.tap(b, await row(4)); await expect.poll(now, { message: 'the cell to pull from' }).toMatchObject({ range: 'B4' }); await pullHandle('end', { x: b, y: await row(6) }); }, prices],
            ['the first handle', 'B4:B6', async () => { await page.touchscreen.tap(b, await row(6)); await expect.poll(now, { message: 'the cell to pull from' }).toMatchObject({ range: 'B6' }); await pullHandle('start', { x: b, y: await row(4) }); }, prices],
            ['the keys', 'B4:B6', async () => {
                await page.mouse.click(b, await row(4));
                await expect.poll(now).toMatchObject({ range: 'B4' });
                for (let step = 0; step < 2; step += 1) await page.keyboard.press('Shift+ArrowDown');
            }, prices],
            ['a row', 'A6:XFD6', async () => { const { x, y } = await center('row', 5); await page.mouse.click(x, y); }, ['A6', 'B6', 'C6', 'D6']],
            ['a column', 'B1:B1048576', async () => { const { x, y } = await center('column', 1); await page.mouse.click(x, y); }, prices],
        ];
        for (const [way, range, select, refs] of ways) {
            for (const time of ['first', 'again', 'in the next version']) {
                if (time === 'in the next version') await page.evaluate(() => (window as unknown as { reopen: () => Promise<void> }).reopen());
                await select();
                await expect.poll(now, { timeout: 5000, message: `${way}, ${time}` }).toEqual({ range, cells: expect.arrayContaining([...refs]) });
                await page.evaluate(() => (window as unknown as { unselect: () => void }).unselect());
                await expect.poll(now).toBeNull();
                // The browser takes a tap right after a pull for half of a double tap, and sends no click.
                await page.waitForTimeout(400);
            }
        }
        // A cell pressed right after another one keeps its own value, whichever was read last.
        await page.mouse.click(b, await row(4));
        await page.mouse.click(b, await row(5));
        await expect.poll(now).toEqual({ range: 'B5', cells: ['B5'] });
        await page.waitForTimeout(600);
        expect(await now()).toEqual({ range: 'B5', cells: ['B5'] });
    });
}, 120_000);

test('says of one selected cell that a formula works it out', async () => {
    await withWorkbook(await readFile(workbook), `
        window.now = null;
        office.onSelect(value => { window.now = value?.cells ? { range: value.place.range, reason: value.readOnlyReason ?? null } : null; });`, async page => {
        const now = () => page.evaluate(() => (window as unknown as { now: { range: string; reason: string | null } | null }).now);
        const press = async (column: number, row: number) => {
            const across = (await page.getByTestId('xlsx-column-headers').locator(`[data-col="${column}"]`).boundingBox())!;
            const down = (await page.getByTestId('xlsx-row-headers').locator(`[data-row="${row}"]`).boundingBox())!;
            await page.mouse.click(across.x + across.width / 2, down.y + down.height / 2);
        };
        await press(1, 3);
        await expect.poll(now).toEqual({ range: 'B4', reason: null });
        await press(3, 3);
        await expect.poll(now).toEqual({ range: 'D4', reason: 'formula' });
        await press(1, 3);
        await expect.poll(now).toEqual({ range: 'B4', reason: null });
    });
}, 60_000);

test('takes merged cells for the one cell they are', async () => {
    const files = unzipSync(await readFile(workbook));
    const sheet = 'xl/worksheets/sheet1.xml';
    files[sheet] = new TextEncoder().encode(new TextDecoder().decode(files[sheet])
        .replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:D1"/></mergeCells>'));
    await withWorkbook(zipSync(files), `
        window.now = null;
        window.read = () => office.read(window.now);
        office.onSelect(value => { window.now = value?.cells ? value.place : null; });`, async page => {
        const across = (await page.getByTestId('xlsx-column-headers').locator('[data-col="2"]').boundingBox())!;
        const down = (await page.getByTestId('xlsx-row-headers').locator('[data-row="0"]').boundingBox())!;
        await page.mouse.click(across.x + across.width / 2, down.y + down.height / 2);
        await expect.poll(() => page.evaluate(() => (window as unknown as { now: { range: string } | null }).now?.range)).toBe('A1');
        expect(await page.evaluate(() => (window as unknown as { read(): Promise<unknown> }).read()))
            .toMatchObject({ ok: true, typed: 'Riverbank Clay' });
    });
}, 60_000);

test('opens the next version while a whole column is selected, and goes to a place that is one', async () => {
    await withWorkbook(await readFile(workbook), `
        window.now = null;
        window.reopen = async () => office.open(new Uint8Array(await (await fetch('/workbook.xlsx')).arrayBuffer()));
        window.visit = () => office.goTo({ format: 'xlsx', sheet: 'Prices', range: 'B1:B1048576' });
        office.onSelect(value => { window.now = value && value.place.range; });`, async page => {
        type Page = { now: string | null; reopen: () => Promise<void>; visit: () => Promise<void> };
        const now = () => page.evaluate(() => (window as unknown as Page).now);
        await page.getByTestId('xlsx-column-headers').locator('[data-col="1"]').click();
        await expect.poll(now).toBe('B1:B1048576');
        const scroll = page.getByTestId('xlsx-scroll');
        await page.locator('#workbook').evaluate(element => { element.style.height = '190px'; });
        await scroll.evaluate(element => { element.scrollTop = 60; });
        await page.evaluate(() => (window as unknown as Page).reopen());
        await expect.poll(now).toBeNull();
        // The next version stands where people were.
        expect(await scroll.evaluate(element => element.scrollTop)).toBe(60);
        await page.locator('#workbook').evaluate(element => { element.style.height = '600px'; });
        await scroll.evaluate(element => { element.scrollTop = 0; });
        await page.evaluate(() => (window as unknown as Page).visit());
        // Column B is marked, not the merged title that its first cell belongs to.
        const column = (await page.getByTestId('xlsx-column-headers').locator('[data-col="1"]').boundingBox())!;
        const marked = async () => {
            const box = await page.getByTestId('xlsx-selection').boundingBox();
            return box && [Math.round(box.x - column.x), Math.round(box.width - column.width), box.height > 400];
        };
        await expect.poll(marked).toEqual([0, 0, true]);
    });
}, 60_000);

test('a jump to cells that can be read already leaves the sheet where it stands', async () => {
    await withWorkbook(await readFile(workbook), `
        window.visit = range => office.goTo({ format: 'xlsx', sheet: 'Prices', range });`, async page => {
        await page.locator('#workbook').evaluate(element => { element.style.height = '190px'; });
        const scroll = page.getByTestId('xlsx-scroll');
        await scroll.evaluate(element => { element.scrollTop = 20; });
        await page.evaluate(() => (window as unknown as { visit: (range: string) => Promise<void> }).visit('B5'));
        await expect(page.getByTestId('xlsx-selection').count()).resolves.toBeGreaterThan(0);
        expect(await scroll.evaluate(element => element.scrollTop)).toBe(20);
    });
}, 60_000);

test('shows where a place begins, also under merged cells, and arrow keys go on there', async () => {
    const files = unzipSync(await readFile(workbook));
    const sheet = 'xl/worksheets/sheet1.xml';
    // A title across three rows, and a name beside three.
    files[sheet] = new TextEncoder().encode(new TextDecoder().decode(files[sheet])
        .replace(/<mergeCells.*<\/mergeCells>/, '<mergeCells count="2"><mergeCell ref="A1:D3"/><mergeCell ref="A6:A8"/></mergeCells>'));
    await withWorkbook(zipSync(files), `
        window.now = null;
        window.visit = range => office.goTo({ format: 'xlsx', sheet: 'Prices', range });
        office.onSelect(value => { window.now = value && value.place.range; });`, async page => {
        type Page = { now: string | null; visit: (range: string) => Promise<void> };
        const now = () => page.evaluate(() => (window as unknown as Page).now);
        const scroll = page.getByTestId('xlsx-scroll');
        const at = () => scroll.evaluate(element => [element.scrollTop, element.scrollLeft]);
        await page.locator('#workbook').evaluate(element => { element.style.height = '190px'; });
        const seen: unknown[] = [];
        for (const range of ['B1:B1048576', 'B1:D1048576', 'A7:XFD7', 'A1:XFD1048576', 'B1:D9']) {
            await scroll.evaluate(element => { element.scrollTop = 0; element.scrollLeft = 0; });
            await page.evaluate(range => (window as unknown as Page).visit(range), range);
            await expect.poll(now).toBeNull();
            await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
            const [top, left] = await at();
            await page.keyboard.press('ArrowDown');
            await expect.poll(now).not.toBeNull();
            seen.push([range, top < 100, left, /^[A-D]\d(:[A-D]\d)?$/.test((await now())!)]);
        }
        expect(seen).toEqual([['B1:B1048576', true, 0, true], ['B1:D1048576', true, 0, true], ['A7:XFD7', true, 0, true],
            ['A1:XFD1048576', true, 0, true], ['B1:D9', true, 0, true]]);

        // Cells that end close under the title are marked to their end, with the title they run through.
        await page.locator('#workbook').evaluate(element => { element.style.height = '600px'; });
        await scroll.evaluate(element => { element.scrollTop = 0; });
        await page.evaluate(() => (window as unknown as Page).visit('B1:B4'));
        const last = (await page.getByTestId('xlsx-row-headers').locator('[data-row="3"]').boundingBox())!;
        await expect.poll(async () => {
            const box = await page.getByTestId('xlsx-selection').boundingBox();
            return box && Math.abs(Math.round(box.y + box.height - last.y - last.height));
        }).toBe(0);

        // A corner pulled up into the title stays under the finger.
        const middle = async (kind: 'column' | 'row', index: number) => {
            const box = (await page.getByTestId(`xlsx-${kind}-headers`).locator(`[data-${kind === 'column' ? 'col' : 'row'}="${index}"]`).boundingBox())!;
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        };
        const { x } = await middle('column', 1);
        await page.touchscreen.tap(x, (await middle('row', 4)).y);
        await expect.poll(now).toBe('B5');
        const corner = (await page.locator('.office-xlsx-corner[data-corner=start]').boundingBox())!;
        const cdp = await page.context().newCDPSession(page);
        const from = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }, to = (await middle('row', 0)).y;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
        for (let step = 1; step <= 8; step += 1) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from.y + (to - from.y) * step / 8 }] });
            await page.waitForTimeout(20);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect.poll(now).toBe('B1:B5');
        expect(await at()).toEqual([0, 0]);
    });
}, 60_000);

test('keeps the sheet on the screen while its next version opens, and names the selected rows and columns', async () => {
    await withWorkbook(await readFile(workbook), `
        const bytes = new Uint8Array(await (await fetch('/workbook.xlsx')).arrayBuffer());
        /** How much of the drawn sheet can be seen: dark points of the canvas that stands on top. */
        const seen = () => {
            const sheet = [...document.querySelectorAll('.office-viewer')].at(-1);
            return [...sheet.querySelectorAll('canvas')].reduce((sum, canvas) => {
                if (!canvas.width || !canvas.height) return sum;
                const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
                let dark = 0;
                for (let at = 0; at < data.length; at += 4) if (data[at + 3] > 200 && data[at] < 120) dark += 1;
                return sum + dark;
            }, 0);
        };
        window.reopen = async () => {
            const before = seen(), during = [];
            let open = true;
            const watch = () => { during.push(seen()); if (open) requestAnimationFrame(watch); };
            requestAnimationFrame(watch);
            await office.open(bytes);
            open = false;
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            return { before, least: Math.min(...during, seen()), frames: during.length, sheets: document.querySelectorAll('.office-viewer').length };
        };`, async page => {
        const names = page.getByTestId('xlsx-column-headers'), rows = page.getByTestId('xlsx-row-headers');
        const column = (await names.locator('[data-col="1"]').boundingBox())!, row = (await rows.locator('[data-row="3"]').boundingBox())!;
        const weight = (part: typeof names, at: string) => part.locator(at).evaluate(element => getComputedStyle(element).fontWeight);
        expect(await weight(names, '[data-col="0"]')).toBe('400');
        await page.touchscreen.tap(column.x + column.width / 2, row.y + row.height / 2);
        await expect.poll(() => weight(names, '[data-col="1"]')).toBe('600');
        expect([await weight(rows, '[data-row="3"]'), await weight(names, '[data-col="2"]'), await weight(rows, '[data-row="4"]')]).toEqual(['600', '400', '400']);

        const { before, least, frames, sheets } = await page.evaluate(() => (window as unknown as { reopen: () => Promise<{ before: number; least: number; frames: number; sheets: number }> }).reopen());
        expect(before).toBeGreaterThan(500);
        expect(frames).toBeGreaterThan(1);
        expect(least).toBeGreaterThan(before / 2);
        expect(sheets).toBe(1);
    });
}, 60_000);

/** Forty rows of clay, a tall one and two merged ones side by side among them, under three frozen ones. */
async function longSheet() {
    const files = unzipSync(await readFile(workbook));
    const name = 'xl/worksheets/sheet1.xml';
    const rows = Array.from({ length: 50 }, (_, index) => index + 11).map(row => `<row r="${row}" ht="${row === 40 ? 320 : 21}" customHeight="1"><c r="A${row}" t="inlineStr"><is><t>Clay ${row}</t></is></c><c r="B${row}" t="n"><v>${row}</v></c></row>`).join('');
    files[name] = new TextEncoder().encode(new TextDecoder().decode(files[name])
        .replace('</sheetData>', `${rows}</sheetData>`)
        .replace('<mergeCells count="2">', '<mergeCells count="4"><mergeCell ref="A26:A28" /><mergeCell ref="B26:B28" />')
        .replace(/(<sheetView [^>]*>)/, '$1<pane xSplit="1" ySplit="3" topLeftCell="B4" activePane="bottomRight" state="frozen" />'));
    return zipSync(files);
}

test.each([
    { at: 'an ordinary cell', cell: 'B24' }, { at: 'a merged cell', cell: 'B26', last: 'B28' },
    { at: 'a cell higher than what is left', cell: 'B40', tall: true }, { at: 'a frozen cell', cell: 'B3', stays: true },
    { at: 'a cell that is in view already', cell: 'B5', stays: true },
])('a page that gets lower while somebody types keeps $at in view', async ({ cell, last = cell, tall, stays }) => {
    await withWorkbook(await longSheet(), openPage, async page => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator('[data-viewer=ready]').waitFor();
        await page.waitForTimeout(500);
        const scroll = page.getByTestId('xlsx-scroll');
        const top = () => scroll.evaluate(element => element.scrollTop);
        const seen = () => page.getByTestId('xlsx-row-headers').evaluate((headers, rows) => {
            const box = (row: number) => headers.querySelector(`[data-row="${row - 1}"]`)?.getBoundingClientRect();
            const view = document.querySelector('[data-testid="xlsx-scroll"]')!.getBoundingClientRect();
            return { above: (box(rows[0])?.top ?? NaN) - (box(3)?.bottom ?? NaN), below: view.bottom - (box(rows[1])?.bottom ?? NaN) };
        }, [cell, last].map(ref => Number(ref.slice(1))));
        const press = async (ref: string) => {
            const column = (await page.getByTestId('xlsx-column-headers').locator('[data-col="1"]').boundingBox())!;
            const row = (await page.getByTestId('xlsx-row-headers').locator(`[data-row="${Number(ref.slice(1)) - 1}"]`).boundingBox())!;
            await page.mouse.click(column.x + column.width / 2, row.y + Math.min(row.height / 2, 10));
        };
        // A phone's keyboard takes the height in many small steps.
        const low = async () => {
            for (let height = 820; height >= 500; height -= 20) await page.setViewportSize({ width: 390, height });
            await page.waitForTimeout(600);
        };
        const high = async () => { await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(600); };
        if (cell === 'B40') await scroll.evaluate(element => { element.scrollTop = 420; });
        await page.waitForTimeout(300);

        // Nobody types yet: the sheet stands.
        await press(cell);
        const before = await top();
        await low();
        expect(await top()).toBe(before);
        await high();

        await page.getByTestId('office-type').click();
        await page.getByTestId('office-typing-field').waitFor();
        await page.waitForTimeout(600);
        const open = await top();
        if (process.env.HAPPIER_SHEET_PICTURES) console.log(`SHEET-${cell}-844 ` + (await page.screenshot()).toString('base64'));
        await low();
        if (process.env.HAPPIER_SHEET_PICTURES) console.log(`SHEET-${cell}-500 ` + (await page.screenshot()).toString('base64'));
        const { above, below } = await seen();
        if (stays) expect(await top()).toBe(open);
        else {
            expect(above).toBeGreaterThanOrEqual(-1);
            if (tall) expect(above).toBeLessThanOrEqual(1);
            else {
                expect(below).toBeGreaterThanOrEqual(-1);
                // The least movement: its foot stands at the edge.
                expect(below).toBeLessThanOrEqual(2);
            }
        }
        const field = page.getByTestId('office-typing-field');
        expect(await field.evaluate(element => document.activeElement === element)).toBe(true);

        if (cell === 'B24') {
            // Somebody looks elsewhere in the sheet and types on: it stays where they scrolled.
            await field.press('1');
            await page.waitForTimeout(600);
            await scroll.evaluate(element => { element.scrollTop = 0; });
            await page.waitForTimeout(300);
            await field.press('2');
            await page.waitForTimeout(600);
            expect(await top()).toBe(0);
        }

        // The page gets its height back, and nothing jumps.
        const settled = await top();
        await high();
        expect(await top()).toBe(settled);
    });
}, 90_000);
