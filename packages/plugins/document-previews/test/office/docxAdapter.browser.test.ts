import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions, type OutputFile } from 'esbuild';
import { unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';

import { buildUniversalPluginUiArtifacts } from '../../../../plugin-sdk/src/ui/build/buildUniversalUiArtifacts.js';
import { hostedWebModuleAssets, hostedWebModuleOutputNames } from '../../../../plugin-sdk/src/ui/build/hostedWebModuleAssets.js';
import { buildArtifactHtmlDocumentV1 } from '../../../../protocol/src/artifacts/artifactHtmlDocumentV1.js';
import { buildWebAppContentSecurityPolicy } from '../../../../protocol/src/webAppCsp.js';
import type { OfficeAdapter, OfficeMissingFont, OfficeSelection } from '../../src/office/viewer/adapter.js';

declare global {
    interface Window {
        word: { typeOver(text: string): void; adapter: OfficeAdapter; selection: OfficeSelection | null; fonts?: readonly OfficeMissingFont[]; violations: { directive: string; uri: string; source: string; line: number }[] };
    }
}

const requireTests = createRequire(new URL('../../../../tests/package.json', import.meta.url));
const { chromium }: typeof import('@playwright/test') = requireTests('@playwright/test');
const requireUi = createRequire(new URL('../../../../../apps/ui/package.json', import.meta.url));

async function withWordBrowser(
    fixtures: Record<string, Uint8Array>,
    run: (page: import('@playwright/test').Page, external: readonly string[]) => Promise<void>,
) {
    const adapterFile = fileURLToPath(new URL('../../src/office/viewer/docx.ts', import.meta.url));
    const typingField = fileURLToPath(new URL('../../src/ui/office/lineStyle.ts', import.meta.url));
    const pageStyles = ['office', 'typing', 'word'].map(name => fileURLToPath(new URL(`../../src/ui/office/${name}.css`, import.meta.url)));
    const configureZod = fileURLToPath(new URL('../../../../plugin-sdk/src/ui/configureZodLocale.ts', import.meta.url));
    const outdir = resolve(dirname(adapterFile), 'word-browser');
    const assets = new Map<string, OutputFile>();
    const config: BuildOptions = {
        bundle: true, write: false, format: 'esm', conditions: ['happier-source'],
        target: ['es2022'], outdir, ...hostedWebModuleOutputNames,
        alias: { react: dirname(requireUi.resolve('react/package.json')), 'react-dom': dirname(requireUi.resolve('react-dom/package.json')) },
        nodePaths: process.env.NODE_PATH?.split(delimiter),
        define: { 'process.env.NODE_ENV': '"production"' },
    };
    const plugin = hostedWebModuleAssets(async entry => (await build({
        ...config, entryPoints: { worker: entry }, plugins: [plugin],
    })).outputFiles!, outdir, assets);
    const bundle = await build({ ...config, splitting: true, plugins: [plugin], stdin: {
        sourcefile: 'entry.ts', resolveDir: dirname(adapterFile), loader: 'ts', contents: `
            import ${JSON.stringify(configureZod)};
            import { createOfficeAdapter } from ${JSON.stringify(adapterFile)};
            import { createElement } from 'react';
            import { createRoot } from 'react-dom/client';
            import { lineStyle } from ${JSON.stringify(typingField)};
            ${pageStyles.map(file => `import ${JSON.stringify(file)};`).join('\n')}
            const adapter = createOfficeAdapter(document.getElementById('word'), {
                signal: new AbortController().signal, beforeLabel: 'Before', onMissingFonts: families => { window.word.fonts = families; },
            });
            window.word = { adapter, selection: null, violations: [], typeOver(text) {
                const { look } = window.word.selection;
                const layer = Object.assign(document.createElement('div'), { id: 'typing' });
                document.getElementById('word').append(layer);
                createRoot(layer).render(createElement('textarea', { className: 'office-typing-in-place', 'data-input': 'lines', style: lineStyle(look.rect, look),
                    defaultValue: text, ref: field => adapter.followField(field) }));
            } };
            adapter.onSelect(selection => { window.word.selection = selection; });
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
        browser = await chromium.launch({ chromiumSandbox: true });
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

test('a copy with tracked changes shows them in the text, without boxes beside the paper, and a comment stays readable', async () => {
    const revision = 'w:author="Nora" w:date="2026-03-05T09:00:00Z"';
    const changed = `<w:p><w:del w:id="1" ${revision}><w:r><w:delText>No exceptions.</w:delText></w:r></w:del><w:ins w:id="2" ${revision}><w:r><w:t>Send us your order by Friday.</w:t></w:r></w:ins></w:p>`;
    const tracked = await wordFixture(changed);
    const remark = 'Is Friday early enough?';
    const files = unzipSync(await wordFixture(changed.replace('<w:p>', '<w:p><w:commentRangeStart w:id="0"/>')
        .replace('</w:p>', '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>')));
    const extend = (name: string, end: string, part: string) => {
        files[name] = new TextEncoder().encode(new TextDecoder().decode(files[name]).replace(end, part + end));
    };
    extend('[Content_Types].xml', '</Types>', '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>');
    extend('word/_rels/document.xml.rels', '</Relationships>', '<Relationship Id="rIdRemark" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>');
    files['word/comments.xml'] = new TextEncoder().encode(`<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" ${revision} w:initials="N"><w:p><w:r><w:t>${remark}</w:t></w:r></w:p></w:comment></w:comments>`);
    await withWordBrowser({ 'tracked.docx': tracked, 'commented.docx': zipSync(files) }, async page => {
        await page.setViewportSize({ width: 690, height: 900 });
        const open = (name: string) => page.evaluate(async name => {
            await window.word.adapter.open(new Uint8Array(await (await fetch(name)).arrayBuffer()));
        }, name);
        const boxes = page.locator('.docx-unified-sidebar');
        // The commented letter first: its strip also shows when the boxes have had time to appear.
        await open('/commented.docx');
        await expect.poll(() => boxes.innerText().catch(() => ''), { timeout: 20_000 }).toContain(remark);
        await open('/tracked.docx');
        const opened = await page.evaluate(() => window.word.adapter.paragraphs?.());
        expect(opened![0]).toBe('Send us your order by Friday.');
        await page.waitForTimeout(3_000);
        expect(await boxes.count()).toBe(0);
        const scroller = page.locator('.docx-editor__scroll-container').last();
        expect(await scroller.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    });
}, 90_000);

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
        await expect.poll(() => before.locator('p').evaluate(words => {
            const families = getComputedStyle(words).fontFamily.split(',').map(family => family.trim().replace(/"/gu, ''));
            return [...document.fonts].some(face => face.status === 'loaded' && families.includes(face.family));
        })).toBe(true);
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
