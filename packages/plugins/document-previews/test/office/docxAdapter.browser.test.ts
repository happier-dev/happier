import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions, type OutputFile } from 'esbuild';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';
import type { OfficeChange, OfficeInspectResult } from '../../src/office/contracts.js';

import { buildUniversalPluginUiArtifacts } from '../../../../plugin-sdk/src/ui/build/buildUniversalUiArtifacts.js';
import { isSvgAndroidTouchSoundImport } from '../../../../plugin-sdk/src/ui/build/isSvgAndroidTouchSoundImport.js';
import { hostedWebModuleAssets, hostedWebModuleOutputNames } from '../../../../plugin-sdk/src/ui/build/hostedWebModuleAssets.js';
import { buildArtifactHtmlDocumentV1 } from '../../../../protocol/src/artifacts/artifactHtmlDocumentV1.js';
import { buildWebAppContentSecurityPolicy } from '../../../../protocol/src/webAppCsp.js';
import type { OfficeAdapter, OfficeMissingFont, OfficeRemarks, OfficeSelection } from '../../src/office/viewer/adapter.js';

declare global {
    interface Window {
        openWordReview(review: OfficeInspectResult, arrival: 'opening' | 'open'): Promise<void>;
        receiveWordReview(next?: OfficeInspectResult): void;
        word: { typeOver(text: string): void; adapter: OfficeAdapter; selection: OfficeSelection | null; remarks: OfficeRemarks | null; allPlaceless?: boolean[]; fonts?: readonly OfficeMissingFont[]; violations: { directive: string; uri: string; source: string; line: number }[] };
    }
}

const requireTests = createRequire(new URL('../../../../tests/package.json', import.meta.url));
const { chromium }: typeof import('@playwright/test') = requireTests('@playwright/test');
const requireUi = createRequire(new URL('../../../../../apps/ui/package.json', import.meta.url));

type WordBrowser = import('@playwright/test').Page;

async function withWordBrowser(
    fixtures: Record<string, Uint8Array>,
    run: (page: WordBrowser, external: readonly string[]) => Promise<void>,
    hostedReview = false,
    rejectWordFormatting = false,
    launch: Parameters<typeof chromium.launch>[0] = {},
) {
    const adapterFile = fileURLToPath(new URL('../../src/office/viewer/docx.ts', import.meta.url));
    const typingField = fileURLToPath(new URL('../../src/ui/office/lineStyle.ts', import.meta.url));
    const officePage = fileURLToPath(new URL('../../src/ui/office/OfficePage.tsx', import.meta.url));
    const surfaceFixture = fileURLToPath(new URL('../../../../plugin-sdk/src/ui/surfaceContext.fixture.ts', import.meta.url));
    const pageStyles = ['office', 'typing', 'word'].map(name => fileURLToPath(new URL(`../../src/ui/office/${name}.css`, import.meta.url)));
    const configureZod = fileURLToPath(new URL('../../../../plugin-sdk/src/ui/configureZodLocale.ts', import.meta.url));
    const outdir = resolve(dirname(adapterFile), 'word-browser');
    const assets = new Map<string, OutputFile>();
    const config: BuildOptions = {
        bundle: true, write: false, format: 'esm', conditions: ['happier-source'],
        target: ['es2022'], jsx: 'automatic', outdir, ...hostedWebModuleOutputNames,
        alias: {
            react: dirname(requireUi.resolve('react/package.json')), 'react-dom': dirname(requireUi.resolve('react-dom/package.json')),
            'react-native': requireUi.resolve('react-native-web/dist/index.js'),
            '@react-native/assets-registry/registry': requireUi.resolve('react-native-web/asset-registry'),
        },
        nodePaths: process.env.NODE_PATH?.split(delimiter),
        resolveExtensions: ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.css', '.json'],
        define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
    };
    const plugin = hostedWebModuleAssets(async entry => (await build({
        ...config, entryPoints: { worker: entry }, plugins: [plugin],
    })).outputFiles!, outdir, assets);
    const bundle = await build({ ...config, splitting: true, plugins: [plugin, {
        name: 'hosted-ui-browser-resolution',
        setup(build) {
            if (rejectWordFormatting) build.onResolve({ filter: /^@betteroffice\/docx\/styles$/ }, ({ importer }) =>
                importer === adapterFile ? { path: '/review-formatting.mjs', external: true } : undefined);
            build.onResolve({ filter: /NativeSvgSoundModule/ }, ({ path, importer }) =>
                isSvgAndroidTouchSoundImport(path, importer) ? { path, namespace: 'svg-android-sound' } : undefined);
            build.onLoad({ filter: /.*/, namespace: 'svg-android-sound' }, () => ({ contents: 'export default undefined;' }));
        },
    }], stdin: {
        sourcefile: 'entry.ts', resolveDir: dirname(adapterFile), loader: 'ts', contents: `
            import ${JSON.stringify(configureZod)};
            import { createOfficeAdapter } from ${JSON.stringify(adapterFile)};
            import { createElement } from 'react';
            import { createRoot } from 'react-dom/client';
            import { lineStyle } from ${JSON.stringify(typingField)};
            ${pageStyles.map(file => `import ${JSON.stringify(file)};`).join('\n')}
            ${hostedReview ? `window.openWordReview = async (review, arrival) => {
                const [{ officeSurface }, { createSurfaceContextFixture }] = await Promise.all([
                    import(${JSON.stringify(officePage)}), import(${JSON.stringify(surfaceFixture)}),
                ]);
                const response = await fetch('/letter.docx');
                const bytes = new Uint8Array(await response.arrayBuffer());
                const ref = { kind: 'workspaceFile', handle: 'letter' };
                const { source, changeId } = review.change;
                let pending = arrival === 'opening', refresh;
                window.receiveWordReview = next => {
                    pending = true;
                    if (next) review = next;
                    refresh(review.change.changeId);
                };
                const page = officeSurface({
                    file: { ref, source, format: 'docx', ...(pending && { changeId }) },
                    loadAdapter: async () => createOfficeAdapter,
                    watchFile(listener) { refresh = listener; return () => {}; },
                });
                createRoot(document.getElementById('word')).render(page({
                    surface: createSurfaceContextFixture({ colorScheme: 'light' }),
                    plugin: { id: 'com.acme.fixture', version: '1' },
                    signal: new AbortController().signal,
                    hostApi: {
                        async statOpenableContent() {
                            return { status: 'ready', sizeBytes: bytes.length, contentClass: 'binary', revision: 'letter' };
                        },
                        async readOpenableContent() {
                            return { status: 'ready', revision: 'letter', content: { kind: 'base64', base64: btoa(String.fromCharCode(...bytes)) } };
                        },
                        async executeAction() { return pending ? review : { kind: 'no_review' }; },
                        async watchContext() { return { async dispose() {} }; },
                        async readResource() { throw new Error("Unexpected resource read"); },
                    },
                }));
            };` : ''}
            const adapter = createOfficeAdapter(document.getElementById('word'), {
                signal: new AbortController().signal, beforeLabel: 'Before', remarksLabel: 'Comments', onMissingFonts: families => { window.word.fonts = families; },
            });
            window.word = { adapter, selection: null, remarks: null, violations: [], typeOver(text) {
                const { look } = window.word.selection;
                const layer = Object.assign(document.createElement('div'), { id: 'typing' });
                document.getElementById('word').append(layer);
                createRoot(layer).render(createElement('textarea', { className: 'office-typing-in-place', 'data-input': 'lines', style: lineStyle(look.rect, look),
                    defaultValue: text, ref: field => adapter.followField(field) }));
            } };
            adapter.onSelect(selection => { window.word.selection = selection; });
            adapter.onRemarks?.((remarks, allPlaceless) => { window.word.remarks = remarks; (window.word.allPlaceless ??= []).push(allPlaceless); });
            addEventListener('securitypolicyviolation', event => {
                window.word.violations.push({ directive: event.violatedDirective, uri: event.blockedURI,
                    source: event.sourceFile, line: event.lineNumber });
            });
        `,
    } });
    const output = new Map([...bundle.outputFiles!, ...assets.values()].map(file => [basename(file.path), file.contents]));
    const css = [...output.keys()].filter(file => file.endsWith('.css')).map(file => `<link rel="stylesheet" href="/${file}">`).join('');
    const entry = bundle.outputFiles!.find(file => basename(file.path).startsWith('stdin') && file.path.endsWith('.js'));
    if (!entry) throw new Error('Word entry is missing');
    const engine = [...output.keys()].find(file => file.startsWith('docx_edit_bg') && file.endsWith('.wasm'));
    const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">${css}
        <meta name="happier-deferred-preload" content="/${engine}">
        <style>:root { --happier-plugin-color-focus: #007aff; } #word { position: relative; height: min(80vh, 760px); width: 100%; }</style>
        <div id="word"></div><script type="module" src="/${basename(entry.path)}"></script>`;
    const csp = buildWebAppContentSecurityPolicy({ html, pathname: '/' });
    const mime: Record<string, string> = { '.css': 'text/css', '.js': 'text/javascript', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
    const server = createServer((request, response) => {
        const name = basename(request.url ?? '/');
        if (!name) {
            response.setHeader('content-type', 'text/html');
            response.setHeader('content-security-policy', csp.enforced);
            response.end(html);
        } else if (output.has(name)) {
            response.setHeader('content-type', mime[extname(name)] ?? 'application/octet-stream');
            response.end(output.get(name));
        } else if (Object.hasOwn(fixtures, name)) {
            response.end(fixtures[name]);
        } else {
            response.writeHead(404).end();
        }
    });
    await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ chromiumSandbox: true, ...launch });
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Word test server unavailable');
        const origin = `http://127.0.0.1:${address.port}`;
        const external: string[] = [];
        await page.route('**/*', route => {
            if (new URL(route.request().url()).origin === origin) return route.continue();
            external.push(route.request().url());
            return route.abort();
        });
        await page.goto(origin);
        await run(page, external);
    } finally {
        await browser?.close();
        await new Promise<void>(done => server.close(() => done()));
    }
}

test('a letter opens after its engine took longer to download than the library waits for its worker', async () => {
    const letter = await wordFixture('<w:p><w:r><w:t>Orders must be received by 27 March.</w:t></w:r></w:p>');
    await withWordBrowser({ 'letter.docx': letter }, async page => {
        let release!: () => void;
        const arrived = new Promise<void>(done => { release = done; });
        await page.route('**/docx_edit_bg*', async route => { await arrived; await route.continue(); });
        await page.clock.install();
        const asked = page.waitForRequest('**/docx_edit_bg*');
        const opened = page.evaluate(async () => {
            await window.word.adapter.open(new Uint8Array(await (await fetch('/letter.docx')).arrayBuffer()));
            return true;
        }).catch(error => String(error));
        await asked;
        await page.clock.fastForward(90_000);
        release();
        expect(await opened).toBe(true);
    });
}, 180_000);

test('a phone shows the letter in its own size, opens it without pointing at anything, and saves the file\'s own paper', async () => {
    const letter = await wordFixture('<w:p><w:r><w:t>Dear shop owners, our spring collection is out of the kiln. There are six new pieces, and you find them on the next page.</w:t></w:r></w:p><w:p><w:r><w:t>Orders must be received by 27 March.</w:t></w:r></w:p>');
    const papers = (bytes: Uint8Array) => new TextDecoder().decode(unzipSync(bytes)['word/document.xml']).match(/<w:(?:pgSz|pgMar)[^>]*>/gu);
    await withWordBrowser({ 'letter.docx': letter }, async page => {
        await page.setViewportSize({ width: 390, height: 780 });
        await page.evaluate(async () => {
            await window.word.adapter.open(new Uint8Array(await (await fetch('/letter.docx')).arrayBuffer()));
        });
        const paragraphs = await page.evaluate(() => window.word.adapter.paragraphs?.());
        const place = { format: 'docx', paragraph: 1, text: paragraphs![1] } as const;
        await page.evaluate(place => window.word.adapter.mark([{ place, kind: 'change' }]), place);
        const mark = page.locator('.office-docx-mark').first();
        await expect.poll(async () => !!await mark.boundingBox()).toBe(true);
        // The paper fills the screen: a word of the file keeps its size, so the long paragraph wraps.
        const drawn = (await mark.boundingBox())!;
        expect(drawn.height).toBeGreaterThan(13);
        expect(await page.evaluate(() => window.word.selection)).toBeNull();
        await page.mouse.click(drawn.x + 5, drawn.y + drawn.height / 2);
        await expect.poll(() => page.evaluate(() => window.word.selection?.place)).toEqual(place);
        await page.evaluate(place => window.word.adapter.edit({ kind: 'replaceText', place, text: 'Send us your order by 27 March.' }), place);
        const saved = Uint8Array.from(await page.evaluate(async () => [...await window.word.adapter.save()]));
        expect(papers(saved)).toEqual(papers(letter));
        expect(new TextDecoder().decode(unzipSync(saved)['word/document.xml'])).toContain('27 March');
    });
}, 60_000);

test('on a phone whose browser knows no scrollbar-width a letter fits its frame, and a wide table can still be moved sideways', async () => {
    const line = '<w:p><w:r><w:t>The garden opens at nine and closes when the last visitor has gone home.</w:t></w:r></w:p>';
    const cell = '<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Price</w:t></w:r></w:p></w:tc>';
    const table = `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid><w:tr>${cell}${cell}</w:tr></w:tbl>`;
    for (const [width, body, wide] of [[390, '', false], [422, '', false], [390, table, true]] as const) {
        await withWordBrowser({ 'letter.docx': await wordFixture(line.repeat(40) + body + line) }, async page => {
            await page.setViewportSize({ width, height: 780 });
            // Android's WebView switches both off (android_webview/browser/aw_field_trials.cc); the viewer's own bars then stand.
            expect(await page.evaluate(() => ['scrollbar-width: auto', 'scrollbar-color: auto'].some(rule => CSS.supports(rule)))).toBe(false);
            await page.evaluate(() => window.openWordReview({ kind: 'review', state: 'prepared', change: {
                changeId: 'c0d0e0f0-1234-1234-1234-123456789012',
                source: { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'letter.docx' },
                before: { sha256: 'a'.repeat(64) }, after: { sha256: 'b'.repeat(64) }, changes: [], consequences: [], notices: [],
            } }, 'open'));
            await page.locator('.office-viewer[data-ready] .layout-run-text').first().waitFor({ state: 'attached' });
            const frame = () => page.locator('.office-viewer .docx-editor__scroll-container').evaluate(scroll => ({
                down: scroll.scrollHeight > scroll.clientHeight, sideways: scroll.scrollWidth - scroll.clientWidth,
                bars: [(scroll as HTMLElement).offsetWidth - scroll.clientWidth, (scroll as HTMLElement).offsetHeight - scroll.clientHeight],
            }));
            await expect.poll(async () => (await frame()).down).toBe(true);
            expect(await frame()).toEqual({ down: true, sideways: wide ? expect.any(Number) : 0, bars: [0, 0] });
            if (wide) {
                await page.mouse.move(width / 2, 400);
                await page.mouse.wheel(20, 0);
                await expect.poll(() => page.locator('.office-viewer .docx-editor__scroll-container').evaluate(scroll => scroll.scrollLeft)).toBeGreaterThan(0);
            }
        }, true, false, { ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-blink-features=ScrollbarWidth,ScrollbarColor'] });
    }
}, 120_000);

test('tracked changes and comments stay in the text without boxes beside the paper, and pressing the marked words gives the whole comment', async () => {
    const by = (name: string, day: number) => `w:author="${name}" w:date="2026-03-0${day}T09:00:00Z"`;
    const changed = `<w:p><w:del w:id="1" ${by('Nora', 5)}><w:r><w:delText>No exceptions.</w:delText></w:r></w:del><w:ins w:id="2" ${by('Nora', 5)}><w:r><w:t>Send us your order by Friday.</w:t></w:r></w:ins></w:p>`;
    const long = 'Is Friday early enough? The kiln is full until Thursday evening, and whoever orders later waits for the next firing. '.repeat(4).trim();
    const range = (id: number, words: string) => `<w:commentRangeStart w:id="${id}"/><w:r><w:t>${words}</w:t></w:r><w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;
    const files = unzipSync(await wordFixture(`${changed}<w:p><w:del w:id="3" ${by('Nora', 5)}><w:r><w:delText>Plastic is over. </w:delText></w:r></w:del>${range(0, 'Every piece travels in paper.')}<w:r><w:t> Nothing here. </w:t></w:r><w:commentRangeStart w:id="2"/>${range(3, 'Eight days at most.')}<w:commentRangeEnd w:id="2"/><w:r><w:commentReference w:id="2"/></w:r></w:p>`));
    const extend = (name: string, end: string, part: string) => {
        files[name] = new TextEncoder().encode(new TextDecoder().decode(files[name]).replace(end, part + end));
    };
    extend('[Content_Types].xml', '</Types>', '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/><Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/>');
    extend('word/_rels/document.xml.rels', '</Relationships>', '<Relationship Id="rIdRemark" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/><Relationship Id="rIdRemarkMore" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>');
    const comment = (id: number, name: string, day: number, words: string) => `<w:comment w:id="${id}" ${by(name, day)} w:initials="N"><w:p w14:paraId="0000AA0${id}"><w:r><w:t>${words}</w:t></w:r></w:p></w:comment>`;
    files['word/comments.xml'] = new TextEncoder().encode(`<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">${
        comment(0, 'Nora', 5, long)}${comment(1, 'Kim', 6, 'Friday is fine.')}${comment(2, 'Nora', 7, 'Eight or ten?')}${comment(3, 'Kim', 8, 'Ten in winter.')}${comment(4, 'Ada', 9, 'Nobody finds my place.')}</w:comments>`);
    files['word/commentsExtended.xml'] = new TextEncoder().encode('<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"><w15:commentEx w15:paraId="0000AA00" w15:done="1"/><w15:commentEx w15:paraId="0000AA01" w15:paraIdParent="0000AA00" w15:done="1"/></w15:commentsEx>');
    const commented = zipSync(files);
    const body = strFromU8(files['word/document.xml']!);
    files['word/document.xml'] = new TextEncoder().encode(body.replace(/<w:commentRange(?:Start|End) [^>]*>|<w:r><w:commentReference [^>]*><\/w:r>/gu, ''));
    await withWordBrowser({ 'tracked.docx': await wordFixture(changed), 'commented.docx': commented, 'placeless.docx': zipSync(files) }, async page => {
        const open = (name: string) => page.evaluate(async name => {
            await window.word.adapter.open(new Uint8Array(await (await fetch(name)).arrayBuffer()));
        }, name);
        const pressed = () => page.evaluate(() => {
            const said = (remarks: OfficeRemarks['remarks']) => remarks.map(({ author, text, reply, resolved }) => ({ author, text, reply, resolved }));
            return window.word.remarks && { here: said(window.word.remarks.remarks), placeless: said(window.word.remarks.placeless) };
        });
        const marks = page.getByTestId('office-remark');
        for (const width of [690, 390]) {
            await page.setViewportSize({ width, height: 900 });
            await open('/tracked.docx');
            await page.waitForTimeout(1_000);
            expect(await marks.count()).toBe(0);
            const sideways = () => page.locator('.docx-editor__scroll-container').last().evaluate(element => element.scrollWidth - element.clientWidth);
            const without = await sideways();
            // The narrow round comes after the placeless letter of the wide one.
            expect(await page.evaluate(() => window.word.allPlaceless!.at(-1))).toBe(false);
            await page.evaluate(() => { window.word.allPlaceless = []; });
            await open('/commented.docx');
            expect((await page.evaluate(() => window.word.adapter.paragraphs?.()))![0]).toBe('Send us your order by Friday.');
            await expect.poll(() => marks.count(), { timeout: 20_000 }).toBe(2);
            await page.waitForTimeout(3_000);
            expect(await page.locator('.docx-unified-sidebar').count()).toBe(0);
            expect(await sideways()).toBe(without);
            expect(await pressed()).toBeNull();
            const middle = async (index: number) => {
                // A press lays the page out anew, and its places with it.
                await expect.poll(() => marks.count()).toBe(2);
                const box = (await marks.nth(index).boundingBox())!;
                return [box.x + box.width / 2, box.y + box.height / 2] as const;
            };
            // Words taken out in front of them don't move a comment from its own words.
            const words = await page.evaluate(() => [...document.querySelectorAll('.layout-run-text')].find(run => run.textContent?.startsWith('Every piece'))!.getBoundingClientRect().x);
            expect(Math.abs((await marks.first().boundingBox())!.x + 3 - words)).toBeLessThan(3);
            // The long one with its reply, and the one that has no place of its own.
            await page.mouse.click(...await middle(0));
            await expect.poll(pressed).toEqual({ here: [{ author: 'Nora', text: long, reply: false, resolved: true }, { author: 'Kim', text: 'Friday is fine.', reply: true, resolved: false }],
                placeless: [{ author: 'Ada', text: 'Nobody finds my place.', reply: false, resolved: false }] });
            // Two at the same words, one below the other.
            await page.mouse.click(...await middle(1));
            const both = { here: [{ author: 'Nora', text: 'Eight or ten?', reply: false, resolved: false }, { author: 'Kim', text: 'Ten in winter.', reply: false, resolved: false }], placeless: [] };
            await expect.poll(pressed).toEqual(both);
            await page.evaluate(() => window.word.adapter.closeRemarks?.());
            await expect.poll(pressed).toBeNull();
            await expect.poll(() => marks.count()).toBe(2);
            expect(await marks.nth(1).getAttribute('aria-label')).toBe('Comments: Nora');
            // The layout of the press before may still be on its way, and takes the focus with the old marks.
            await expect.poll(async () => {
                if (!await pressed()) await marks.nth(1).press('Enter');
                return pressed();
            }, { timeout: 10_000 }).toEqual(both);
            await page.evaluate(() => window.word.adapter.closeRemarks?.());
            await expect.poll(pressed).toBeNull();
            // The same letter with no comment at any words: nothing to press, and the page learns that there are some.
            const allPlaceless = () => page.evaluate(() => window.word.allPlaceless!.at(-1));
            // Not for a moment either, from its opening through every layout since.
            expect(await page.evaluate(() => window.word.allPlaceless)).not.toContain(true);
            await marks.nth(1).press('Enter');
            await expect.poll(pressed).toEqual(both);
            // They belong to the letter before: they close when the next one comes, once and for good.
            expect(await page.evaluate(async () => {
                const next = new Uint8Array(await (await fetch('/placeless.docx')).arrayBuffer());
                const seen: boolean[] = [];
                const { adapter } = window.word;
                const opened = adapter.open(next);
                const stop = adapter.onRemarks!(remarks => { seen.push(remarks !== null); });
                document.querySelector<HTMLElement>('.docx-editor__scroll-container')!.style.paddingTop = '40px';
                window.dispatchEvent(new Event('resize'));
                await opened;
                stop();
                return seen.includes(true);
            })).toBe(false);
            await expect.poll(allPlaceless, { timeout: 20_000 }).toBe(true);
            expect(await marks.count()).toBe(0);
            await page.evaluate(() => window.word.adapter.openRemarks?.());
            await page.waitForTimeout(1_000);
            expect((await pressed())).toMatchObject({ here: [], placeless: { length: 5 } });
            await page.evaluate(() => window.word.adapter.closeRemarks?.());
            await expect.poll(pressed).toBeNull();
            expect(await allPlaceless()).toBe(true);
        }
    });
}, 150_000);

async function wordFixture(paragraphs: string, extraStyle = '') {
    const original = unzipSync(await readFile(new URL('./fixtures/word-section-marks.docx', import.meta.url)));
    const path = 'word/document.xml';
    original[path] = new TextEncoder().encode(new TextDecoder().decode(original[path]).replace(/<w:p>.*?<\/w:p>/u, paragraphs));
    if (extraStyle) {
        const styles = 'word/styles.xml';
        original[styles] = new TextEncoder().encode(new TextDecoder().decode(original[styles]).replace('</w:styles>', extraStyle + '</w:styles>'));
    }
    return zipSync(original);
}

test('a Word field starts at the painted text column in both sections of a letter', async () => {
    const bytes = unzipSync(await readFile(new URL('./fixtures/word-section-marks.docx', import.meta.url)));
    const path = 'word/document.xml';
    const later = 'Later section text.';
    bytes[path] = new TextEncoder().encode(new TextDecoder().decode(bytes[path]).replace(
        /<\/w:p>(?=<w:sectPr\b)/u, `</w:p><w:p><w:r><w:t>${later}</w:t></w:r></w:p>`,
    ));
    await withWordBrowser({ 'sections.docx': zipSync(bytes) }, async page => {
        await page.setViewportSize({ width: 690, height: 900 });
        await page.evaluate(async () => {
            const response = await fetch('/sections.docx');
            await window.word.adapter.open(new Uint8Array(await response.arrayBuffer()));
        });
        const paragraphs = await page.evaluate(() => window.word.adapter.paragraphs?.());
        expect(paragraphs).toEqual(['Trial sentence before.', '', later]);
        const textOffsets: number[] = [];
        for (const paragraph of [0, 2]) {
            const place = { format: 'docx', paragraph, text: paragraphs![paragraph] } as const;
            await page.evaluate(async place => {
                await window.word.adapter.goTo(place);
                window.word.adapter.mark([{ place, kind: 'change' }]);
            }, place);
            const mark = page.locator(`.office-docx-mark[data-paragraph="${paragraph}"]`).first();
            await expect.poll(async () => !!await mark.boundingBox()).toBe(true);
            const drawn = await mark.boundingBox();
            const viewport = await page.locator('#word').boundingBox();
            if (!drawn || !viewport) throw new Error('The rendered letter has no visible text rectangle');
            await page.mouse.click(drawn.x + 5, drawn.y + drawn.height / 2);
            await expect.poll(() => page.evaluate(() => window.word.selection?.place)).toEqual(place);
            const field = await page.evaluate(() => window.word.selection?.look?.rect);
            const textX = drawn.x - viewport.x;
            textOffsets.push(textX);
            expect(Math.abs((field?.x ?? NaN) - textX)).toBeLessThanOrEqual(1);
            expect(field?.width).toBeGreaterThan(drawn.width * 2);
        }
        expect(Math.abs(textOffsets[0] - textOffsets[1])).toBeGreaterThan(1);
    });
}, 60_000);

test('Word marks and selects all the fragments of the second equal paragraph and reopens its typed result', async () => {
    const paragraph = 'The same sentence wraps over more than one line. '.repeat(5).trim();
    const text = `<w:p><w:r><w:rPr><w:rFonts w:ascii="Happier Missing Trial Face" w:hAnsi="Happier Missing Trial Face" w:eastAsia="Happier Unused Asia Face"/></w:rPr><w:t>${paragraph}</w:t></w:r></w:p>`;
    const serif = `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:b/><w:color w:val="8D2F56"/><w:sz w:val="36"/></w:rPr><w:t>${paragraph}</w:t></w:r></w:p>`;
    const short = 'Trial sentence before.';
    const indented = `<w:p><w:pPr><w:ind w:left="720" w:right="1440"/></w:pPr><w:r><w:t>${short}</w:t></w:r></w:p>`;
    const unusedStyle = '<w:style w:type="character" w:styleId="UnusedTrial"><w:rPr><w:rFonts w:ascii="Happier Unused Style Face" w:hAnsi="Happier Unused Style Face"/></w:rPr></w:style>';
    await withWordBrowser({ 'fixture.docx': await wordFixture(text + serif + indented, unusedStyle) }, async (page, external) => {
        const place = { format: 'docx', paragraph: 1, text: paragraph } as const;
        await page.evaluate(async place => {
            const response = await fetch('/fixture.docx');
            await window.word.adapter.open(new Uint8Array(await response.arrayBuffer()));
            window.word.adapter.mark([{ place, kind: 'change', current: true }]);
        }, place);
        await expect.poll(() => page.evaluate(() => window.word.fonts)).toContainEqual({ wanted: 'Happier Missing Trial Face', shown: 'Liberation Sans' });
        const reported = await page.evaluate(() => window.word.fonts?.map(font => typeof font === 'string' ? font : font.wanted));
        expect(reported).not.toContain('Happier Unused Asia Face');
        expect(reported).not.toContain('Happier Unused Style Face');
        const marks = page.locator('.office-docx-mark[data-paragraph="1"]');
        await expect.poll(() => marks.count()).toBeGreaterThan(0);
        const second = await marks.first().boundingBox();
        if (!second) throw new Error('The mark has no visible rectangle');
        await page.mouse.click(second.x + 12, second.y + second.height / 2);
        await expect.poll(() => page.evaluate(() => window.word.selection?.place)).toEqual(place);
        // One mark covers every line the person's selection covers.
        const lines = await page.evaluate(() => window.word.selection!.rects);
        expect(lines.length).toBeGreaterThan(1);
        expect(second.height).toBeCloseTo(Math.max(...lines.map(line => line.y + line.height)) - Math.min(...lines.map(line => line.y)), 0);
        expect(await page.evaluate(() => window.word.selection?.look)).toMatchObject({
            fontFamily: expect.stringMatching(/Times New Roman|Liberation Serif/iu),
            fontSize: 24, fontWeight: 700, color: expect.stringMatching(/^#8d2f56$|^rgb\(141, 47, 86\)$/iu), align: 'center',
        });
        const shortPlace = { format: 'docx', paragraph: 2, text: short } as const;
        await page.evaluate(place => window.word.adapter.mark([{ place, kind: 'change' }]), shortPlace);
        const shortMark = page.locator('.office-docx-mark[data-paragraph="2"]').first();
        const shortBox = await shortMark.boundingBox();
        if (!shortBox) throw new Error('The short mark has no visible rectangle');
        await page.mouse.click(shortBox.x + 12, shortBox.y + shortBox.height / 2);
        await expect.poll(() => page.evaluate(() => window.word.selection?.place)).toEqual(shortPlace);
        const shortSelection = await page.evaluate(() => window.word.selection);
        expect(shortSelection?.look?.rect?.width).toBeGreaterThan(shortBox.width * 2);
        const [pageBox, viewerBox] = await Promise.all([
            page.locator('.layout-page-mirror[data-page-index="0"]').boundingBox(),
            page.locator('#word').boundingBox(),
        ]);
        if (!pageBox || !viewerBox) throw new Error('The rendered page has no rectangle');
        // The first section has default 1,440-twip margins. The indents are 720/1,440 twips.
        expect(shortSelection?.look?.rect?.x).toBeCloseTo(pageBox.x - viewerBox.x + pageBox.width * (1440 + 720) / 12240, 0);
        expect(shortSelection?.look?.rect?.width).toBeCloseTo(pageBox.width * (12240 - 1440 - 1440 - 720 - 1440) / 12240, 0);
        expect(shortSelection?.rects[0].width).toBeCloseTo(shortBox.width, 0);
        await page.setViewportSize({ width: 1040, height: 900 });
        await expect.poll(async () => {
            const resizedPage = await page.locator('.layout-page-mirror[data-page-index="0"]').boundingBox();
            const resizedViewer = await page.locator('#word').boundingBox();
            const field = await page.evaluate(() => window.word.selection?.look?.rect);
            if (!resizedPage || !resizedViewer || !field || field.x === shortSelection?.look?.rect?.x) return;
            return Math.abs(field.x - (resizedPage.x - resizedViewer.x + resizedPage.width * (1440 + 720) / 12240));
        }).toBeLessThan(1);
        const edited = await page.evaluate(async place => {
            const adapter = window.word.adapter;
            await adapter.edit({ kind: 'replaceText', place, text: place.text.replace('same', 'edited') });
            await adapter.open(await adapter.save());
            await adapter.goTo(place);
            return adapter.paragraphs?.();
        }, place);
        expect(edited?.slice(0, 2)).toEqual([paragraph, paragraph.replace('same', 'edited')]);
        expect(external).toEqual([]);
        expect(await page.evaluate(() => window.word.violations)).toEqual([]);
        await page.evaluate(() => window.word.adapter.dispose());
    });
}, 60_000);

test.each([['a phone', 390], ['a wide page', 690]] as const)('the field over a paragraph breaks its lines where the letter does on %s, and the letter moves down for it', async (_where, width) => {
    const run = (text: string) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    const long = 'We have to tell you: To. Vera and AVA Tyler, Yes. Very Warm. We Take Your order. Tomorrow We Travel. '.repeat(4).trim();
    const later = 'We hope to see you there.';
    await withWordBrowser({ 'letter.docx': await wordFixture(run('Dear neighbours,') + run('Tell Vera.') + run(long) + run(later)) }, async page => {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(async () => {
            await window.word.adapter.open(new Uint8Array(await (await fetch('/letter.docx')).arrayBuffer()));
        });
        const next = page.locator('.office-docx-mark[data-paragraph="3"]').first();
        await page.evaluate(text => window.word.adapter.mark([{ place: { format: 'docx', paragraph: 3, text }, kind: 'consequence' }]), later);
        for (const [paragraph, text] of [[2, long], [1, 'Tell Vera.']] as const) {
            await page.evaluate(place => window.word.adapter.mark([place, { format: 'docx' as const, paragraph: 3, text: 'We hope to see you there.' }].map(place => ({ place, kind: 'consequence' }))),
                { format: 'docx', paragraph, text } as const);
            const mark = page.locator(`.office-docx-mark[data-paragraph="${paragraph}"]`).first();
            await expect.poll(async () => !!await mark.boundingBox()).toBe(true);
            const drawn = (await mark.boundingBox())!;
            const untouched = (await next.boundingBox())!;
            await page.mouse.click(drawn.x + 5, drawn.y + 5);
            await expect.poll(() => page.evaluate(() => window.word.selection?.place)).toMatchObject({ paragraph });
            await page.evaluate(text => window.word.typeOver(text), text);
            const field = page.locator('#typing textarea');
            await field.waitFor();
            await page.evaluate(() => document.fonts.ready);
            const [letter, typed] = await page.evaluate(() => {
                const field = document.querySelector<HTMLTextAreaElement>('#typing textarea')!;
                const copy = Object.assign(document.createElement('div'), { className: field.className, textContent: field.value });
                copy.dataset.input = 'lines';
                copy.style.cssText = `${field.style.cssText};white-space:pre-wrap;height:auto`;
                field.after(copy);
                const range = document.createRange();
                range.selectNodeContents(copy);
                const answer = [window.word.selection!.rects, range.getClientRects()].map(rects => {
                    const lines: { y: number; width: number }[] = [];
                    // The space a line ends with is a box of its own in the field.
                    for (const { y, width } of rects) if (lines.at(-1)?.y === y) lines.at(-1)!.width += width; else lines.push({ y, width });
                    return { widths: lines.map(line => line.width), pitch: lines.length > 1 ? lines[1]!.y - lines[0]!.y : 0 };
                });
                copy.remove();
                return answer;
            });
            expect(typed!.widths).toHaveLength(letter!.widths.length);
            for (const [index, line] of letter!.widths.entries()) expect(Math.abs(typed!.widths[index]! - line)).toBeLessThan(1);
            expect(typed!.pitch).toBeCloseTo(letter!.pitch, 0);
            const over = (await field.boundingBox())!;
            // At least three lines of room, as much as somebody needs to see what they type.
            expect(over.height).toBeGreaterThanOrEqual(80);
            await expect.poll(async () => (await next.boundingBox())!.y - over.y - over.height).toBeGreaterThan(paragraph === 1 ? -8 : -20);
            // The room is asked for once, not given back and asked for again with each layout.
            const places = await page.evaluate(async () => {
                const places: number[] = [];
                for (let frame = 0; frame < 90; frame++) {
                    await new Promise(requestAnimationFrame);
                    const mark = document.querySelector('.office-docx-mark[data-paragraph="3"]');
                    if (mark) places.push(Math.round(mark.getBoundingClientRect().y));
                }
                return places.filter((place, frame) => place !== places[frame - 1]);
            });
            expect(places.length).toBeLessThan(4);
            // The letter goes on taking what is typed while it keeps that room.
            const lines = letter!.widths.length;
            for (const added of [' We pay', ' We pay the postage, both ways, for every shop.'.repeat(4)]) {
                await page.evaluate(([place, text]) => Promise.race([window.word.adapter.edit({ kind: 'replaceText', place, text }),
                    new Promise((_, reject) => setTimeout(reject, 8_000, new Error('The letter does not take the typed words')))]),
                [{ format: 'docx' as const, paragraph, text }, text + added] as const);
            }
            await expect.poll(() => page.evaluate(() => window.word.selection!.rects.length)).toBeGreaterThan(lines);
            await page.evaluate(([place, text]) => window.word.adapter.edit({ kind: 'replaceText', place, text }), [{ format: 'docx' as const, paragraph, text }, text] as const);
            await page.evaluate(() => { document.getElementById('typing')!.remove(); window.word.adapter.followField!(null); });
            await expect.poll(async () => (await next.boundingBox())!.y).toBeCloseTo(untouched.y, 0);
        }
    });
}, 60_000);

test('a changed paragraph is followed by its earlier words, and the rest of the letter moves down for them', async () => {
    const line = (text: string) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    const later = 'We hope to see you there.';
    const old = 'The market is closed on Monday, and stalls have to be cleared by noon on the Sunday before. '.repeat(2).trim();
    const letter = await wordFixture(line('Dear neighbours,') + line('Thank you for your letter.') + line('We are closed on Monday, the holiday. Come and see us on Tuesday!') + line(later));
    await withWordBrowser({ 'letter.docx': letter }, async page => {
        const place = { format: 'docx', paragraph: 2, text: 'We are closed on Monday, the holiday. Come and see us on Tuesday!' } as const;
        await page.evaluate(async () => {
            await window.word.adapter.open(new Uint8Array(await (await fetch('/letter.docx')).arrayBuffer()));
        });
        // The greeting is no paragraph a reader counts.
        expect(await page.evaluate(place => window.word.adapter.nameParagraph?.(place), place)).toEqual({ nth: 2, of: 3 });
        const next = page.locator('.office-docx-mark[data-paragraph="3"]').first();
        const laterPlace = { format: 'docx', paragraph: 3, text: later } as const;
        await page.evaluate(place => window.word.adapter.mark([{ place, kind: 'consequence' }]), laterPlace);
        await expect.poll(async () => !!await next.boundingBox()).toBe(true);
        const untouched = (await next.boundingBox())!;
        await page.evaluate(([place, laterPlace, old]) => window.word.adapter.mark([
            { place, kind: 'change', current: true, before: null, beforeText: old }, { place: laterPlace, kind: 'consequence' },
        ]), [place, laterPlace, old] as const);
        const before = page.getByTestId('office-paragraph-before');
        await expect.poll(async () => await before.isVisible() && (await next.boundingBox())!.y > untouched.y + 20).toBe(true);
        expect(await before.innerText()).toMatch(/^Before\s+The market is closed/u);
        // In the letter's own typeface, also when another one stands in for it.
        const [drawn, earlier] = await Promise.all([page.locator('.layout-page-mirror .layout-run-text', { hasText: 'We are closed' }).first(), before.locator('p')]
            .map(words => words.evaluate(element => getComputedStyle(element).fontFamily)));
        expect(earlier!.split(',')[0]).toBe(drawn!.split(',')[0]);
        // Chromium reports the faces that actually paint these words, including local faces.
        const fontInspector = await page.context().newCDPSession(page);
        try {
            await fontInspector.send('DOM.enable');
            await fontInspector.send('CSS.enable');
            const { root } = await fontInspector.send('DOM.getDocument');
            const { nodeId } = await fontInspector.send('DOM.querySelector', {
                nodeId: root.nodeId, selector: '[data-testid="office-paragraph-before"] p',
            });
            await expect.poll(async () => {
                const { fonts } = await fontInspector.send('CSS.getPlatformFontsForNode', { nodeId });
                return fonts.filter(face => face.glyphCount > 0).map(face => face.familyName);
            }).toEqual([expect.stringMatching(/^(?:Times New Roman|Liberation Serif)$/u)]);
        } finally {
            await fontInspector.detach();
        }
        const changed = page.locator('.office-docx-mark[data-paragraph="2"]').last();
        const [now, was, pushed] = await Promise.all([changed.boundingBox(), before.boundingBox(), next.boundingBox()]);
        expect(was!.y).toBeGreaterThanOrEqual(now!.y + now!.height);
        expect(was!.y + was!.height).toBeLessThanOrEqual(pushed!.y + 1);
        expect(Math.abs(was!.x - now!.x)).toBeLessThanOrEqual(1);
        await page.evaluate(place => window.word.adapter.mark([{ place, kind: 'consequence' }]), laterPlace);
        await expect.poll(async () => (await next.boundingBox())!.y).toBeCloseTo(untouched.y, 0);
        await page.evaluate(() => window.word.adapter.dispose());
    });
}, 60_000);

test.each([
    ['opening', 'loads'],
    ['opening', 'fails'],
    ['open', 'loads'],
] as const)('at phone width, review arrives while the letter is %s and its stand-in typeface %s', async (arrival, outcome) => {
    // This document requests a face absent from the host, so the bundled fallback always runs.
    const line = (text: string) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Happier Missing Trial Face" w:hAnsi="Happier Missing Trial Face"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    const earlier = 'The market is closed on Monday, and stalls have to be cleared by noon on the Sunday before.';
    const current = 'We are closed on Monday, the holiday.';
    const later = 'We hope to see you there.';
    const letter = await wordFixture(line('Dear neighbours,') + line(current) + line(later));
    const review = {
        kind: 'review', state: 'prepared', change: {
            changeId: 'c0d0e0f0-1234-1234-1234-123456789012',
            source: { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'letter.docx' },
            before: { sha256: 'a'.repeat(64) }, after: { sha256: 'b'.repeat(64) },
            changes: [{ place: { format: 'docx', paragraph: 1, text: current }, label: current, before: earlier, after: current }],
            consequences: [{ place: { format: 'docx', paragraph: 2, text: later }, label: later, before: null, after: later }], notices: [],
        },
    } satisfies OfficeInspectResult;
    await withWordBrowser({ 'letter.docx': letter }, async page => {
        await page.setViewportSize({ width: 390, height: 780 });
        const pageErrors: string[] = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        // The worker draws with the compressed font bytes. Hold the page's registration of the
        // same face independently so the fixture can distinguish a drawn letter from its old words.
        const face = '**/register-review-font';
        const release = Promise.withResolvers<void>();
        await page.route(face, async route => {
            await release.promise;
            if (outcome === 'fails') await route.abort();
            else await route.fulfill({ status: 204 });
        });
        await page.evaluate(() => {
            const load = FontFace.prototype.load;
            FontFace.prototype.load = async function () {
                if (this.family === 'Liberation Sans' && this.weight === '400') await fetch('/register-review-font');
                return load.call(this);
            };
        });
        const requested = page.waitForRequest(face, { timeout: 12_000 }).catch(() => undefined);
        await page.evaluate(() => {
            const visible = (element: Element | null | undefined) => element?.checkVisibility({ visibilityProperty: true }) ?? false;
            const frames: { at: number; letter: boolean; preview: boolean; card: boolean; bar: boolean; height: number; bottom: number; next: number }[] = [];
            (window as Window & { reviewFrames?: typeof frames }).reviewFrames = frames;
            {
                function sample() {
                    const before = document.querySelector('[data-testid="office-paragraph-before"]');
                    const next = [...document.querySelectorAll('.office-viewer .layout-run-text')]
                        .find(element => element.textContent?.includes('We hope to see you there.'));
                    const nextMark = document.querySelector('.office-docx-mark[data-kind="consequence"][data-paragraph="2"]');
                    const box = visible(before) ? before!.getBoundingClientRect() : undefined;
                    const scroll = document.querySelector<HTMLElement>('.office-viewer .docx-editor__scroll-container');
                    const origin = scroll ? scroll.getBoundingClientRect().top - scroll.scrollTop : 0;
                    const following = (nextMark ?? next)?.getBoundingClientRect();
                    frames.push({
                        at: performance.now(), letter: visible(next),
                        preview: visible(document.querySelector('.office-quick')),
                        card: visible(document.querySelector('[data-testid="office-change-card"]')),
                        bar: visible(document.querySelector('.office-docx-mark[data-kind="change"]')),
                        height: box?.height ?? 0, bottom: box ? box.bottom - origin : 0, next: following ? following.top - origin : 0,
                    });
                    if (!(window as Window & { finishReviewFrames?: boolean }).finishReviewFrames) requestAnimationFrame(sample);
                }
                requestAnimationFrame(sample);
            }
        });
        await page.evaluate(({ review, arrival }) => window.openWordReview(review, arrival), { review, arrival });
        if (arrival === 'open') {
            await page.locator('.office-viewer[data-ready]').waitFor({ state: 'attached', timeout: 12_000 }).catch(async error => {
                console.log('Office page', await page.locator('body').innerText());
                throw error;
            });
            await page.evaluate(() => window.receiveWordReview());
        }
        const request = await requested;
        if (!request) throw new Error('No bundled face was requested. ' + pageErrors.join('; ') + ' Office page: ' + await page.locator('body').innerText());
        const started = await page.evaluate(() => performance.now());
        const held = await page.evaluate(async () => {
            for (let frame = 0; frame < 30; frame++) await new Promise(requestAnimationFrame);
            return performance.now();
        });
        const preview = page.locator('.office-quick iframe');
        const readablePreview = await preview.isVisible()
            && (await preview.contentFrame().locator('body').innerText()).includes(current);
        release.resolve();
        const before = page.getByTestId('office-paragraph-before');
        await before.waitFor();
        await page.getByTestId('office-change-card').waitFor();
        await page.evaluate(async () => {
            for (let frame = 0; frame < 30; frame++) await new Promise(requestAnimationFrame);
            Object.assign(window, { finishReviewFrames: true });
        });
        const frames = await page.evaluate(() => (window as Window & {
            reviewFrames: { at: number; letter: boolean; preview: boolean; card: boolean; bar: boolean; height: number; bottom: number; next: number }[];
        }).reviewFrames);
        const early = frames.filter(frame => frame.at <= held);
        const visible = frames.filter(frame => frame.height > 0);
        const first = visible[0]!;
        console.log(`Review font ${new URL(request.url()).pathname} (${arrival}, ${outcome}), held ${(held - started).toFixed(0)}ms, first visible at ${first.at.toFixed(0)}ms (${(first.at - held).toFixed(0)}ms after release)`);
        expect(await before.innerText()).toContain(earlier);
        expect(early.some(frame => frame.letter)).toBe(arrival === 'open');
        expect(early.filter(frame => frame.card || frame.bar || frame.height > 0)).toEqual([]);
        expect(frames.find(frame => frame.card)).toEqual(first);
        expect(frames.find(frame => frame.bar)).toEqual(first);
        if (arrival === 'opening') {
            expect(readablePreview, 'the simple preview shows the letter text while its review face loads').toBe(true);
            expect(early.at(-1)?.preview).toBe(true);
            expect(first.preview).toBe(false);
            expect(frames.find(frame => frame.letter)).toEqual(first);
        }
        else expect(first.next).toBeGreaterThan(early.filter(frame => frame.letter).at(-1)!.next);
        const moved = frames.slice(frames.indexOf(first)).find(frame =>
            frame.height !== first.height || Math.abs(frame.next - first.next) > 1 || frame.bottom > frame.next + 1);
        expect(moved, `First review frame ${JSON.stringify(first)}`).toBeUndefined();
    }, true);
}, 60_000);

type LetterChange = OfficeChange['changes'][number];

function letterChange(paragraph: number, after: string | null, before: string | null): LetterChange {
    return { place: { format: 'docx', paragraph, text: after ?? '' }, label: after || before || 'Paragraph', before, after };
}

function waitingLetter(changes: LetterChange[], changeId = 'c0d0e0f0-1234-1234-1234-123456789012'): OfficeInspectResult {
    return {
        kind: 'review', state: 'prepared', change: {
            changeId, source: { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'letter.docx' },
            before: { sha256: 'a'.repeat(64) }, after: { sha256: 'b'.repeat(64) }, changes, consequences: [], notices: [],
        },
    };
}

function letterParagraph(text: string, fonts = '') {
    return `<w:p><w:r>${fonts}<w:t>${text}</w:t></w:r></w:p>`;
}

async function assertLetterReview(page: WordBrowser) {
    await page.locator('.office-viewer[data-ready]').waitFor({ state: 'visible', timeout: 14_000 });
    const card = page.getByTestId('office-change-card');
    await card.waitFor({ timeout: 5_000 });
    expect(await card.getByTestId('office-change-keep').isEnabled()).toBe(true);
    expect(await card.getByTestId('office-change-undo').isEnabled()).toBe(true);
}

async function reviewInWordStories() {
    const table = '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>'
        + letterParagraph('In a table cell.') + '</w:tc></w:tr></w:tbl>';
    const box = '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" style="width:160pt;height:40pt">'
        + '<v:textbox><w:txbxContent>' + letterParagraph('In a text box.') + '</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>';
    const noteRef = '<w:p><w:r><w:t>The note below.</w:t><w:footnoteReference w:id="1"/></w:r></w:p>';
    const word = unzipSync(await wordFixture(letterParagraph('Body control text.') + table + box + noteRef));
    const encode = (name: string, text: string) => { word[name] = new TextEncoder().encode(text); };
    const append = (name: string, end: string, text: string) => encode(name, strFromU8(word[name]!).replace(end, text + end));
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    append('word/_rels/document.xml.rels', '</Relationships>',
        `<Relationship Id="rIdHeaderCase" Type="${relationships}/header" Target="headerReview.xml"/>`
        + `<Relationship Id="rIdFootnoteCase" Type="${relationships}/footnotes" Target="footnotes.xml"/>`);
    append('[Content_Types].xml', '</Types>',
        '<Override PartName="/word/headerReview.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
        + '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>');
    encode('word/document.xml', strFromU8(word['word/document.xml']!).replace(/<w:sectPr[^>]*>/gu,
        start => start + '<w:headerReference w:type="default" r:id="rIdHeaderCase"/>'));
    encode('word/headerReview.xml', `<w:hdr ${ns}>${letterParagraph('In a header.')}</w:hdr>`);
    encode('word/footnotes.xml', `<w:footnotes ${ns}><w:footnote w:id="1">${letterParagraph('In a footnote.')}</w:footnote></w:footnotes>`);
    return zipSync(word);
}

const readyCases = ['outside the letter', 'in Word stories', 'sharing one paragraph', 'added or deleted', 'in a hidden pane', 'without formatting'] as const;

test.each(readyCases)('a waiting Word review becomes ready with changes %s', async which => {
    const current = 'Current letter text.';
    const earlier = 'Earlier letter text.';
    let letter = await wordFixture(letterParagraph(current));
    let changes = [letterChange(0, current, earlier)];
    switch (which) {
        case 'outside the letter':
            changes = [letterChange(64, 'Words that disappeared.', earlier)];
            break;
        case 'in Word stories':
            letter = await reviewInWordStories();
            changes = ['In a table cell.', 'In a text box.', 'In a header.', 'In a footnote.']
                .map((text, index) => letterChange(index + 1, text, earlier));
            break;
        case 'sharing one paragraph':
            changes.push(letterChange(0, current, 'Another earlier version.'));
            break;
        case 'added or deleted':
            letter = await wordFixture(letterParagraph(current) + '<w:p/>');
            changes = [letterChange(0, current, ''), letterChange(1, null, earlier)];
            break;
    }
    await withWordBrowser({ 'letter.docx': letter }, async page => {
        await page.setViewportSize({ width: 390, height: 780 });
        const pane = page.locator('#word');
        const hidden = which === 'in a hidden pane';
        if (hidden) await pane.evaluate(element => { element.style.display = 'none'; });
        const started = hidden && page.waitForRequest('**/docx_edit_bg*', { timeout: 14_000 });
        let rejectedFormatting = false;
        if (which === 'without formatting') {
            await page.route('**/review-formatting.mjs', route => { rejectedFormatting = true; return route.abort(); });
        }
        await page.evaluate(review => window.openWordReview(review, 'opening'), waitingLetter(changes));
        if (started) {
            await started;
            expect(await pane.boundingBox()).toBeNull();
            await pane.evaluate(element => { element.style.removeProperty('display'); });
        }
        await assertLetterReview(page);
        if (which === 'without formatting') {
            expect(rejectedFormatting).toBe(true);
            expect(await page.getByTestId('office-paragraph-before').count()).toBe(0);
        }
        if (which === 'sharing one paragraph') {
            const before = page.getByTestId('office-paragraph-before');
            expect(await before.count()).toBe(1);
            expect(await before.innerText()).toContain(earlier);
        }
    }, true, which === 'without formatting');
}, 60_000);

test('a waiting Word review becomes ready when a newer change arrives during its first typeface', async () => {
    const first = 'The Tuesday market.';
    const second = 'The Wednesday market.';
    const letter = await wordFixture(letterParagraph(first, '<w:rPr><w:rFonts w:ascii="Happier Missing Trial Face" w:hAnsi="Happier Missing Trial Face"/></w:rPr>')
        + letterParagraph(second));
    await withWordBrowser({ 'letter.docx': letter }, async page => {
        await page.setViewportSize({ width: 390, height: 780 });
        const release = Promise.withResolvers<void>();
        await page.route('**/first-review-face', async route => { await release.promise; await route.fulfill({ status: 204 }); });
        await page.evaluate(() => {
            const load = FontFace.prototype.load;
            FontFace.prototype.load = async function () {
                if (this.family === 'Liberation Sans' && this.weight === '400') await fetch('/first-review-face');
                return load.call(this);
            };
        });
        try {
            const asked = page.waitForRequest('**/first-review-face', { timeout: 14_000 });
            await page.evaluate(review => window.openWordReview(review, 'opening'), waitingLetter([letterChange(0, first, 'The Monday market.')]));
            await asked;
            expect(await page.getByTestId('office-change-card').isVisible()).toBe(false);
            await page.evaluate(review => window.receiveWordReview(review),
                waitingLetter([letterChange(1, second, 'The Thursday market.')], 'c0d0e0f1-1234-1234-1234-123456789012'));
            await assertLetterReview(page);
            await page.locator('.office-docx-mark[data-paragraph="1"][data-current="true"]').waitFor({ timeout: 5_000 });
        } finally {
            release.resolve();
        }
        expect(await page.locator('.office-docx-before[data-current="true"]').innerText()).toContain('The Thursday market.');
    }, true);
}, 60_000);

test('a later bold typeface leaves the earlier words and their room in place', async () => {
    const run = (text: string, bold = false) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Happier Missing Trial Face" w:hAnsi="Happier Missing Trial Face"/>${bold ? '<w:b/>' : ''}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    const earlier = 'We have to tell you: To. Vera and AVA Tyler, Yes. Very Warm. We Take Your order.';
    const current = 'Orders close on Monday.';
    const bold = 'We hope to see you there.';
    const letter = await wordFixture(run(current) + run(bold, true) + run('There will be signs at the west entrance.'));
    await withWordBrowser({ 'letter.docx': letter }, async page => {
        await page.setViewportSize({ width: 390, height: 780 });
        const face = '**/register-field-font';
        const release = Promise.withResolvers<void>();
        await page.route(face, async route => { await release.promise; await route.fulfill({ status: 204 }); });
        await page.evaluate(({ current, earlier, bold }) => {
            const load = FontFace.prototype.load;
            FontFace.prototype.load = async function () {
                if (this.family === 'Liberation Sans' && this.weight === '700') await fetch('/register-field-font');
                return load.call(this);
            };
            return fetch('/letter.docx').then(async response => {
                await window.word.adapter.open(new Uint8Array(await response.arrayBuffer()));
                await window.word.adapter.mark([
                    { place: { format: 'docx', paragraph: 0, text: current }, kind: 'change', before: earlier },
                    { place: { format: 'docx', paragraph: 1, text: bold }, kind: 'consequence' },
                ]);
            });
        }, { current, earlier, bold });
        const before = page.getByTestId('office-paragraph-before');
        await before.waitFor();
        const target = page.locator('.office-docx-mark[data-paragraph="1"]').first();
        await expect.poll(() => target.boundingBox()).not.toBeNull();
        await expect.poll(() => page.evaluate(() => [...document.fonts].some(font => font.family === 'Liberation Sans' && font.weight === '400'))).toBe(true);
        const next = await target.boundingBox();
        const old = await before.boundingBox();
        const asked = page.waitForRequest(face, { timeout: 12_000 }).catch(() => undefined);
        await page.mouse.click(next!.x + 5, next!.y + 5);
        expect(await asked).toBeDefined();
        const fieldOpened = await page.evaluate(async () => {
            for (let frame = 0; frame < 20; frame++) {
                await new Promise(requestAnimationFrame);
                if (window.word.selection) {
                    window.word.typeOver('We have something more to tell you: Vera and AVA Tyler. '.repeat(5));
                    return true;
                }
            }
            return false;
        });
        expect(await before.boundingBox()).toEqual(old);
        expect(await target.boundingBox()).toEqual(next);
        release.resolve();
        expect(fieldOpened).toBe(false);
        await expect.poll(() => page.evaluate(() => window.word.selection?.place)).toMatchObject({ paragraph: 1 });
        await page.evaluate(() => window.word.typeOver('We have something more to tell you: Vera and AVA Tyler. '.repeat(5)));
        await page.locator('#typing textarea').waitFor();
        expect(await before.boundingBox()).toEqual(old);
    });
}, 60_000);

test('on a phone a change comes into view with its earlier words, and what is pointed at stays above the bar', async () => {
    const lines = Array.from({ length: 24 }, (_, index) => `Paragraph ${index} of a letter that is longer than the screen of a phone.`);
    const letter = await wordFixture(lines.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join(''));
    await withWordBrowser({ 'letter.docx': letter }, async page => {
        await page.setViewportSize({ width: 390, height: 780 });
        await page.evaluate(async () => {
            await window.word.adapter.open(new Uint8Array(await (await fetch('/letter.docx')).arrayBuffer()));
        });
        const word = page.locator('#word');
        const place = { format: 'docx', paragraph: 16, text: lines[16] } as const;
        await page.evaluate(place => window.word.adapter.mark([{ place, kind: 'change', current: true, before: null, beforeText: 'As it stood in the letter before. '.repeat(4) }]), place);
        const mark = page.locator('.office-docx-mark[data-current=true]').first();
        const before = page.getByTestId('office-paragraph-before');
        const outside = async () => {
            const [frame, first, last] = await Promise.all([word.boundingBox(), mark.boundingBox(), before.boundingBox()]);
            return frame && first && last && await before.isVisible()
                ? Math.max(0, frame.y - first.y, last.y + last.height - frame.y - frame.height) : NaN;
        };
        await expect.poll(outside).toBe(0);
        // The card takes its room from the letter.
        const { height } = (await word.boundingBox())!;
        await word.evaluate((element, height) => { element.style.height = `${height}px`; }, height - 150);
        await expect.poll(outside).toBe(0);

        // The lowest line is pointed at, and the bar comes over it.
        const frame = (await word.boundingBox())!;
        await page.mouse.click(frame.x + 60, frame.y + frame.height - 12);
        await expect.poll(() => page.evaluate(() => window.word.selection?.place.format)).toBe('docx');
        await word.evaluate((element, height) => { element.style.height = `${height}px`; }, frame.height - 64);
        await expect.poll(() => page.evaluate(() => {
            const { rects } = window.word.selection!;
            return Math.max(...rects.map(rect => rect.y + rect.height)) <= document.getElementById('word')!.clientHeight;
        })).toBe(true);

        // The page's field stands over the paragraph and grows before the letter does.
        await word.evaluate(element => {
            const field = Object.assign(document.createElement('textarea'), { id: 'field' });
            Object.assign(field.style, { position: 'absolute', height: '60px' });
            element.after(field);
            window.word.adapter.followField!(field);
        });
        const below = () => page.evaluate(() => {
            const word = document.getElementById('word')!;
            const place = word.querySelector('.office-docx-place')!.getBoundingClientRect();
            return word.getBoundingClientRect().bottom - place.top - document.getElementById('field')!.offsetHeight;
        });
        await expect.poll(below).toBeGreaterThan(10);
        await page.evaluate(() => { document.getElementById('field')!.style.height = '140px'; });
        await expect.poll(below).toBeGreaterThan(10);

        // Taken out, the paragraph is not pointed at in newer bytes either, until somebody points again.
        await page.evaluate(async () => {
            const { adapter } = window.word;
            document.getElementById('field')!.remove();
            adapter.followField!(null);
            adapter.clearSelection!();
            await adapter.open(new Uint8Array(await (await fetch('/letter.docx')).arrayBuffer()));
        });
        await page.waitForTimeout(500);
        expect(await page.evaluate(() => window.word.selection)).toBeNull();
        const again = (await word.boundingBox())!;
        await page.mouse.click(again.x + 60, again.y + 100);
        await expect.poll(() => page.evaluate(() => window.word.selection?.place.format)).toBe('docx');
        await page.evaluate(() => window.word.adapter.clearSelection!());
        expect(await page.evaluate(() => window.word.selection)).toBeNull();
        await page.waitForTimeout(600);
        await page.mouse.click(again.x + 60, again.y + 100);
        await expect.poll(() => page.evaluate(() => window.word.selection?.place.format)).toBe('docx');
    });
}, 60_000);

test('a jump leaves a letter where it stands when the paragraph can be read there, and otherwise shows all of it with air above', async () => {
    const lines = Array.from({ length: 24 }, (_, index) => `Paragraph ${index} of a letter that is longer than the screen of a phone.`);
    const letter = await wordFixture(lines.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join(''));
    await withWordBrowser({ 'letter.docx': letter }, async page => {
        await page.setViewportSize({ width: 390, height: 600 });
        const scroll = () => page.evaluate(() => document.querySelector('.docx-editor__scroll-container')!.scrollTop);
        const goTo = (paragraph: number) => page.evaluate(place => window.word.adapter.goTo(place), { format: 'docx', paragraph, text: lines[paragraph] } as const);
        // Above and below the paragraph, inside the part of the letter that is in view.
        const air = async (paragraph: number) => {
            await page.evaluate(place => window.word.adapter.mark([{ place, kind: 'change' }]), { format: 'docx', paragraph, text: lines[paragraph] } as const);
            const marks = page.locator(`.office-docx-mark[data-paragraph="${paragraph}"]`);
            await expect.poll(() => marks.count()).toBeGreaterThan(0);
            return marks.evaluateAll(marks => {
                const frame = document.querySelector('.docx-editor__scroll-container')!.getBoundingClientRect();
                const boxes = marks.map(mark => mark.getBoundingClientRect());
                return { above: Math.min(...boxes.map(box => box.top)) - frame.top, below: frame.bottom - Math.max(...boxes.map(box => box.bottom)) };
            });
        };
        // At once after opening, as a page does that was opened at a change.
        await page.evaluate(async place => {
            await window.word.adapter.open(new Uint8Array(await (await fetch('/letter.docx')).arrayBuffer()));
            await window.word.adapter.goTo(place);
        }, { format: 'docx', paragraph: 2, text: lines[2] } as const);
        expect(await scroll()).toBe(0);
        expect((await air(2)).above).toBeGreaterThan(0);

        await goTo(14);
        const down = await scroll();
        expect(down).toBeGreaterThan(0);
        const first = await air(14);
        expect(first.above).toBeGreaterThan(10);
        expect(first.below).toBeGreaterThanOrEqual(0);
        await goTo(15);
        expect(await scroll()).toBe(down);

        await goTo(1);
        expect(await scroll()).toBeLessThan(down);
        expect((await air(1)).above).toBeGreaterThan(10);
    });
}, 60_000);

test('Word keeps the letter painted at the same scroll position while opening newer bytes', async () => {
    const pages = ['Opening paragraph', 'Second page paragraph', 'Closing paragraph'];
    const documentPages = (values: string[]) => values.map((text, index) =>
        `<w:p>${index ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`).join('');
    const edited = ['Opening paragraph', 'Second page revised', 'Closing paragraph'];
    const [before, after] = await Promise.all([wordFixture(documentPages(pages)), wordFixture(documentPages(edited))]);
    await withWordBrowser({ 'before.docx': before, 'after.docx': after }, async page => {
        const { frames, position, paragraphs, initialCanvases } = await page.evaluate(async () => {
            const adapter = window.word.adapter;
            const read = async (name: string) => new Uint8Array(await (await fetch(name)).arrayBuffer());
            const [before, after] = await Promise.all([read('/before.docx'), read('/after.docx')]);
            await adapter.open(before);
            await adapter.goTo({ format: 'docx', paragraph: 1, text: 'Second page paragraph' });
            const selectors = { page: 'canvas', scroll: '.docx-editor__scroll-container' };
            const visible = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true });
            const scroller = () => [...document.querySelectorAll<HTMLElement>(selectors.scroll)].find(visible);
            const position = scroller()?.scrollTop;
            const initialCanvases = [...document.querySelectorAll<HTMLCanvasElement>(selectors.page)].map(canvas => ({
                parent: canvas.parentElement?.className,
                box: canvas.getBoundingClientRect().toJSON(),
                pixelWidth: canvas.width,
                pixelHeight: canvas.height,
                visible: visible(canvas),
                inScroll: scroller()?.contains(canvas),
            }));
            const frames: { painted: boolean; scroll: number | undefined }[] = [];
            let frame = 0;
            function sample() {
                const scroll = scroller();
                const viewport = scroll?.getBoundingClientRect();
                const painted = !!scroll && !!viewport && [...scroll.querySelectorAll<HTMLCanvasElement>(selectors.page)].some(canvas => {
                    if (!visible(canvas)) return false;
                    const box = canvas.getBoundingClientRect();
                    return box.width > 300 && box.height > 150 && box.bottom > viewport.top && box.top < viewport.bottom;
                });
                frames.push({ painted, scroll: scroll?.scrollTop });
                frame = requestAnimationFrame(sample);
            }
            frame = requestAnimationFrame(sample);
            try {
                await adapter.open(after);
                await new Promise(requestAnimationFrame);
                return { frames, position, paragraphs: await adapter.paragraphs?.(), initialCanvases };
            } finally {
                cancelAnimationFrame(frame);
            }
        });
        expect(position).toBeGreaterThan(0);
        expect(frames.length).toBeGreaterThan(0);
        expect(frames.filter(frame => !frame.painted || frame.scroll !== position), JSON.stringify(initialCanvases)).toEqual([]);
        expect(paragraphs?.slice(0, 3)).toEqual(edited);
        expect(await page.getByRole('button', { name: /document outline/i }).count()).toBe(0);
        await page.evaluate(() => window.word.adapter.dispose());
    });
}, 60_000);

/** Built by the real page builder and shown as the App shows a plugin's page: in an opaque frame that asks for its files. */
async function withHostedWord(run: (frame: import('@playwright/test').Frame) => Promise<void>) {
    const adapterFile = fileURLToPath(new URL('../../src/office/viewer/docx.ts', import.meta.url));
    const root = await mkdtemp(join(tmpdir(), 'happier-hosted-word-'));
    const source = join(root, '.happier-plugin/ui/hosted-web/word');
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let server: ReturnType<typeof createServer> | undefined;
    try {
        await mkdir(source, { recursive: true });
        await writeFile(join(root, 'package.json'), '{"name":"fixture"}');
        await writeFile(join(root, '.happier-plugin/plugin.json'), JSON.stringify({ contributes: { ui: { renderers: [
            { id: 'word', kind: 'hostedWeb', source: { kind: 'artifact', artifact: 'word' } },
        ] } } }));
        await writeFile(join(source, 'index.html'), `<!doctype html><link rel="stylesheet" href="./assets/app.css">
            <style>:root { --happier-plugin-color-focus: #007aff; } #word { position: relative; height: 760px; width: 100%; }</style><div id="word"></div><script type="module" src="./assets/app.js"></script>`);
        await writeFile(join(source, 'entry.ts'), `import { createOfficeAdapter } from ${JSON.stringify(adapterFile)};
            window.word = { adapter: createOfficeAdapter(document.getElementById('word'), { signal: new AbortController().signal, beforeLabel: 'Before' }) };`);
        const { artifactsRoot, manifest } = await buildUniversalPluginUiArtifacts(root, undefined, { exportConditions: ['happier-source'] });
        const files = new Map(await Promise.all(manifest.entries[0]!.files.map(async ({ relativePath }) =>
            [relativePath.replace('hosted-web/word/', ''), await readFile(join(artifactsRoot, relativePath))] as const)));
        const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.wasm': 'application/wasm' };
        const type = (name: string) => types[extname(name)] ?? 'application/octet-stream';
        const inPage = (name: string) => /\.(?:html|css|js)$/u.test(name) && !name.includes('.worker');
        const document = buildArtifactHtmlDocumentV1({ v: 1, entrypoint: 'index.html', files: Object.fromEntries([...files].filter(([name]) => inPage(name))
            .map(([name, bytes]) => [name, { mime: type(name), contentBase64: bytes.toString('base64') }])) }, {
            generatedArtifactNonce: 'n', pluginAuthored: true,
            deferredResources: Object.fromEntries([...files.keys()].filter(name => !inPage(name)).map(name => [name, type(name)])),
            guestBootstrapScript: `(()=>{const t=globalThis.__HAPPIER_HTML_BUNDLE_RESOURCE_TRANSPORT_V1__;addEventListener('message',e=>t.receive(e.data));t.connect(q=>parent.postMessage(q,'*'));})()`,
        });
        const app = `<!doctype html><script>addEventListener('message', async ({ data, source }) => {
            if (data?.kind !== 'artifact-html-resource-read-v1') return;
            const bytes = await (await fetch('/' + data.path)).arrayBuffer();
            source.postMessage({ kind: 'artifact-html-resource-result-v1', id: data.id, bytes }, '*', [bytes]);
        });</script><iframe sandbox="allow-scripts" src="/page" width="1200" height="800"></iframe>`;
        server = createServer((request, response) => {
            const name = (request.url ?? '/').slice(1);
            const body = name === '' ? app : name === 'page' ? document : files.get(name);
            response.writeHead(body ? 200 : 404, { 'content-type': name === '' || name === 'page' ? 'text/html' : type(name) }).end(body);
        });
        await new Promise<void>(ready => server!.listen(0, '127.0.0.1', ready));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Hosted Word test server unavailable');
        browser = await chromium.launch({ chromiumSandbox: true });
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        await page.goto(`http://127.0.0.1:${address.port}/`);
        const frame = page.frames()[1]!;
        await frame.waitForFunction(() => !!window.word);
        await run(frame);
    } finally {
        await browser?.close();
        if (server) await new Promise<void>(done => server!.close(() => done()));
        await rm(root, { recursive: true, force: true });
    }
}

test('a letter is saved from the page as the App shows it, and opens again with the typed words', async () => {
    const letter = await wordFixture('<w:p><w:r><w:t>Dear shop owners,</w:t></w:r></w:p><w:p><w:r><w:t>Orders must be received by 27 March.</w:t></w:r></w:p>');
    await withHostedWord(async frame => {
        const reopened = await frame.evaluate(async bytes => {
            const { adapter } = window.word;
            await adapter.open(Uint8Array.from(bytes));
            await adapter.edit({ kind: 'replaceText', place: { format: 'docx', paragraph: 1, text: 'Orders must be received by 27 March.' }, text: 'Orders must be received by 27 March. We pay the postage.' });
            const saved = await adapter.save();
            await adapter.open(saved);
            return { origin: self.origin, paragraphs: (await adapter.paragraphs?.())?.slice(0, 2) };
        }, [...letter]);
        expect(reopened).toEqual({ origin: 'null', paragraphs: ['Dear shop owners,', 'Orders must be received by 27 March. We pay the postage.'] });
    });
}, 120_000);
