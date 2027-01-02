import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { basename, delimiter, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build, type BuildOptions, type OutputFile } from 'esbuild';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';

import { hostedWebModuleAssets, hostedWebModuleOutputNames } from '../../../../plugin-sdk/src/ui/build/hostedWebModuleAssets';
import { isSvgAndroidTouchSoundImport } from '../../../../plugin-sdk/src/ui/build/isSvgAndroidTouchSoundImport';
import { createSurfaceContextFixture } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture';
import { PLUGIN_UI_HOST_API_BASE_VERSION_V1 } from '../../../../protocol/src/plugins/ui/hostApiDefinition';
import { PLUGIN_UI_HOST_API_COPY_PICTURE_VERSION_V1 } from '../../../../protocol/src/plugins/ui/hostApiVersions';
import { buildWebAppContentSecurityPolicy } from '../../../../protocol/src/webAppCsp';
import type { OfficeAdapter, OfficeParts, OfficeSelection } from '../../src/office/viewer/adapter';

interface BrowserHarness {
    open(file: string): Promise<void>;
    adapter: OfficeAdapter;
    selection: OfficeSelection | null;
    parts: OfficeParts | null;
    violations: { directive: string; resource: string; disposition: string; source: string; line: number }[];
}

declare global {
    interface Window { deck: BrowserHarness }
}

const adapterFile = fileURLToPath(new URL('../../src/office/viewer/pptx.ts', import.meta.url));
const officeEntry = fileURLToPath(new URL('../../src/ui/hosted-web/office-pptx/entry.ts', import.meta.url));
const requireUi = createRequire(new URL('../../../../../apps/ui/package.json', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const mime: Record<string, string> = {
    '.css': 'text/css', '.js': 'text/javascript', '.wasm': 'application/wasm', '.woff2': 'font/woff2',
};

test.each(['mounted deck-groups', 'mounted a', 'mounted picture', 'mounted low text', 'mounted other slide', 'adapter'] as const)('the %s slide viewer draws a presentation under CSP', async mode => {
    const outdir = resolve(fixtures, 'deck-browser');
    const assets = new Map<string, OutputFile>();
    const config: BuildOptions = {
        bundle: true, write: false, format: 'esm', conditions: ['happier-source'],
        target: ['es2022'], jsx: 'automatic', outdir, ...hostedWebModuleOutputNames,
        nodePaths: process.env.NODE_PATH?.split(delimiter),
        alias: {
            'react-native': requireUi.resolve('react-native-web/dist/index.js'),
            '@react-native/assets-registry/registry': requireUi.resolve('react-native-web/asset-registry'),
        },
        resolveExtensions: ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.css', '.json'],
        define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
    };
    const plugin = hostedWebModuleAssets(async (entry) => (await build({
        ...config, entryPoints: { worker: entry }, plugins: [plugin],
    })).outputFiles!, outdir, assets);
    const bundle = await build({
        ...config, splitting: true, entryNames: 'deck-entry', plugins: [plugin, {
            name: 'hosted-ui-browser-resolution',
            setup(build) {
                build.onResolve({ filter: /NativeSvgSoundModule/ }, ({ path, importer }) =>
                    isSvgAndroidTouchSoundImport(path, importer) ? { path, namespace: 'svg-android-sound' } : undefined);
                build.onLoad({ filter: /.*/, namespace: 'svg-android-sound' }, () => ({ contents: 'export default undefined;' }));
            },
        }],
        stdin: {
            sourcefile: 'entry.ts', resolveDir: fixtures, loader: 'ts',
            contents: mode !== 'adapter' ? `await import(${JSON.stringify(officeEntry)});` : `
                const { createOfficeAdapter }: { createOfficeAdapter: import(${JSON.stringify(adapterFile)}).CreateOfficeAdapter }
                    = await import(${JSON.stringify(adapterFile)});
                const controller = new AbortController();
                const adapter = createOfficeAdapter(document.getElementById('deck'), { signal: controller.signal });
                const harness = window.deck = {
                    adapter, selection: null, parts: null, violations: [],
                    open: async (file) => adapter.open(new Uint8Array(await (await fetch('/' + file + '.pptx')).arrayBuffer())),
                };
                adapter.onSelect((selection) => { harness.selection = selection; });
                adapter.onParts((parts) => { harness.parts = parts; });
                addEventListener('securitypolicyviolation', event => {
                    harness.violations.push({
                        directive: event.violatedDirective, resource: event.blockedURI, disposition: event.disposition,
                        source: event.sourceFile, line: event.lineNumber,
                    });
                });
            `,
        },
    });
    const output = new Map([...bundle.outputFiles!, ...assets.values()].map(file => [basename(file.path), file.contents]));
    const css = [...output.keys()].filter(file => file.endsWith('.css')).map(file => `<link rel="stylesheet" href="/${file}">`).join('');
    const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">${css}
        <style>#deck { height: min(80vh, 760px); width: 100%; }</style>
        <button id="before">Before</button><div id="deck"></div><button id="after">After</button>
        <script type="module" src="/deck-entry.js"></script>`;
    const officeHtml = (await readFile(resolve(officeEntry, '../index.html'), 'utf8'))
        .replace('<link rel="stylesheet" href="./assets/app.css">', css)
        .replace('./assets/app.js', '/deck-entry.js');
    const server = createServer(async (request, response) => {
        const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
        const name = basename(pathname);
        if (name === '' || name === 'office' || name === 'host') {
            const body = name === 'office' ? officeHtml : name === 'host' ? '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"></body>' : html;
            const csp = buildWebAppContentSecurityPolicy({ html: body, pathname });
            response.setHeader('content-type', 'text/html');
            response.setHeader('content-security-policy', csp.enforced);
            if (csp.reportOnly) response.setHeader('content-security-policy-report-only', csp.reportOnly);
            response.end(body);
        } else if (output.has(name)) {
            response.setHeader('content-type', mime[extname(name)] ?? 'application/octet-stream');
            response.end(output.get(name));
        } else if (name === 'pictures.pptx') {
            // A blue slide with one picture many times: cut and turned under a green shape, plain, cut, partly outside, in a group,
            // with a red outline 12 pixels wide, with red shadows, turned with both; and a Windows drawing.
            const parts = unzipSync(await readFile(resolve(fixtures, 'crop-rotated-original.pptx')));
            const path = 'ppt/slides/slide1.xml';
            const box = (x: number, y: number, by = 1) =>
                `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${2926080 * by}" cy="${1645920 * by}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
            const picture = (id: number, place: string, cut = '', image = 'rId2') => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${image}"/>${cut}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${place}</p:spPr></p:pic>`;
            const red = '<a:srgbClr val="FF0000"/>';
            const outline = `<a:ln w="114300"><a:solidFill>${red}</a:solidFill><a:miter lim="800000"/></a:ln>`;
            const shadow = (how: string) => `<a:effectLst><a:outerShdw algn="ctr" rotWithShape="0" ${how}>${red}</a:outerShdw></a:effectLst>`;
            const aside = shadow('blurRad="38100" dist="114300" dir="0"');
            // One green pixel stretched over the whole drawing: a Windows drawing with a bitmap in it stays one picture on the slide.
            const drawing = Buffer.alloc(232);
            [1, 88, 0, 0, 99, 55, 0, 0, 2646, 1482, 0x464d4520, 0x10000, drawing.length, 3, 1, 0, 0, 0, 1000, 1000, 265, 265,
                81, 124, 0, 0, 99, 55, 0, 0, 0, 0, 1, 1, 80, 40, 120, 4, 0, 0xcc0020, 100, 56, 40, 1, 1, 0x180001, 0, 4, 0, 0, 0, 0, 0x007800,
                14, 20, 0, 16, 20,
            ].forEach((value, index) => drawing.writeUInt32LE(value, index * 4));
            parts['ppt/media/drawing.emf'] = new Uint8Array(drawing);
            const related = 'ppt/slides/_rels/slide1.xml.rels';
            parts[related] = strToU8(strFromU8(parts[related]).replace('</Relationships>',
                '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/drawing.emf"/></Relationships>'));
            parts['[Content_Types].xml'] = strToU8(strFromU8(parts['[Content_Types].xml']).replace('<Default ', '<Default Extension="emf" ContentType="image/x-emf"/><Default '));
            parts[path] = strToU8(strFromU8(parts[path])
                .replace('<p:cSld>', '<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>')
                .replace('</p:pic>', `</p:pic><p:sp><p:nvSpPr><p:cNvPr id="9" name="Cover"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="1920240" y="1280160"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></p:spPr></p:sp>${
                    picture(10, box(5486400, 914400))}${picture(11, box(5486400, 2743200), '<a:srcRect l="50000"/>')}${picture(12, box(-1463040, 4572000))
                }<p:grpSp><p:nvGrpSpPr><p:cNvPr id="13" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="5486400" y="4572000"/><a:ext cx="2926080" cy="1645920"/><a:chOff x="0" y="0"/><a:chExt cx="5852160" cy="3291840"/></a:xfrm></p:grpSpPr>${
                    picture(14, box(0, 0, 2))}</p:grpSp>${
                    picture(15, box(5486400, 914400) + outline)}${picture(16, box(5486400, 914400) + aside)}${
                    picture(17, box(5486400, 914400).replace('<a:xfrm>', '<a:xfrm rot="5400000">') + outline + aside)}${
                    picture(18, box(5486400, 914400) + shadow('sx="120000" sy="120000"'))}${picture(19, box(5486400, 914400), '', 'rId9')}`));
            response.end(zipSync(parts));
        } else if (/^(a|b|d-group|d-layout|d-logo|deck-groups|deck-mixed)\.pptx$/u.test(name)) {
            const bytes = await readFile(resolve(fixtures, name));
            if (name !== 'deck-groups.pptx' || mode !== 'adapter') {
                response.end(bytes);
                return;
            }
            const parts = unzipSync(bytes);
            const path = 'ppt/slides/slide1.xml';
            parts[path] = strToU8(strFromU8(parts[path])
                .replace(/<p:cSld\b[^>]*>/u, '$&<p:bg><p:bgPr><a:solidFill><a:srgbClr val="203040"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>')
                .replace('<a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Trial title before</a:t></a:r></a:p>',
                    '<a:bodyPr anchor="ctr" lIns="190500"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="4800" b="1"><a:solidFill><a:srgbClr val="F8D060"/></a:solidFill></a:rPr><a:t>Trial title </a:t></a:r><a:r><a:rPr sz="1800" i="1"/><a:t>before</a:t></a:r></a:p>'));
            response.end(zipSync(parts));
        } else {
            response.writeHead(404).end();
        }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch();
        const browserContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true });
        await browserContext.addInitScript(() => {
            const seats: string[] = [];
            Reflect.set(window, 'officeSeats', seats);
            const look = () => {
                const slide = document.querySelector('[data-viewer=ready] [data-testid=pptx-slide-canvas]')?.getBoundingClientRect();
                if (slide) seats.push([slide.x, slide.y, slide.width, slide.height].map(Math.round).join(' '));
                requestAnimationFrame(look);
            };
            requestAnimationFrame(look);
            const received: object[] = [];
            Reflect.set(window, 'officeHostReceived', received);
            addEventListener('message', event => {
                const { kind, payload, sequence, requestSequence } = event.data ?? {};
                received.push({ kind, method: payload?.method, requestId: payload?.requestId, sequence, requestSequence });
            });
        });
        const page = await browserContext.newPage();
        const external: string[] = [];
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const pageConsole: string[] = [];
        page.on('console', message => { if (message.type() === 'error') pageConsole.push(message.text()); });
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server unavailable');
        const origin = `http://127.0.0.1:${address.port}`;
        await browserContext.route('**/*', route => {
            if (new URL(route.request().url()).origin === origin) return route.continue();
            external.push(route.request().url());
            return route.abort();
        });
        if (mode !== 'adapter') {
            const fixture = mode === 'mounted deck-groups' ? 'deck-groups' : 'a';
            let bytes = await readFile(resolve(fixtures, fixture + '.pptx'));
            if (mode === 'mounted low text') {
                const parts = unzipSync(bytes), path = 'ppt/slides/slide1.xml';
                parts[path] = strToU8(strFromU8(parts[path]).replace('<a:off x="914400" y="182880"/><a:ext cx="4572000" cy="365760"/>',
                    '<a:off x="914400" y="5486400"/><a:ext cx="7315200" cy="1097280"/>').replace('<a:bodyPr wrap="none"><a:spAutoFit/></a:bodyPr>', '<a:bodyPr wrap="square"/>'));
                bytes = Buffer.from(zipSync(parts));
            }
            await page.goto(`${origin}/host`);
            // Stand in for the Files host at the frame boundary so the page uses the real SDK bridge.
            await page.evaluate(({ baseVersion, version, surface, sizeBytes, base64, fixture }) => {
                const identity = { instanceId: 'deck-qa', mountNonce: 'deck-qa-nonce' };
                // The file as the computer holds it now; a test writes the next edition here.
                const now = { revision: 'v1', review: { kind: 'no_review' } as object };
                Reflect.set(window, 'officeNow', now);
                const hostRequests: string[] = [];
                Reflect.set(window, 'officeHostRequests', hostRequests);
                const frame = document.createElement('iframe');
                frame.style.cssText = 'display:block;border:0;width:100%;height:100vh';
                frame.src = '/embed/office?' + new URLSearchParams({
                    happierInstanceId: identity.instanceId, happierBridgeNonce: identity.mountNonce, happierHostOrigin: location.origin,
                });
                let sequence = 0;
                const mimeType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
                addEventListener('message', event => {
                    if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
                    const envelope = event.data;
                    const reply = (kind: string, payload: object, requestSequence?: number) => frame.contentWindow!.postMessage({
                        version: 1, identity, sequence: ++sequence, kind, payload,
                        ...(requestSequence === undefined
                            ? { direction: 'hostToFrame', ...(kind === 'bootstrap' ? { origin: location.origin } : {}) }
                            : { requestSequence }),
                    }, location.origin);
                    hostRequests.push(envelope.payload?.method ?? envelope.payload?.kind ?? envelope.kind);
                    if (envelope.kind === 'ready') {
                        reply('bootstrap', {
                            identity, apiVersion: baseVersion, wireVersion: 1, authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
                            launchInput: { ref: { kind: 'workspaceFile', handle: 'opaque' },
                                workspaceFile: { workspaceId: 'ws', machineId: 'machine', path: fixture + '.pptx' } },
                        });
                        reply('ack', { accepted: true }, envelope.sequence);
                        return;
                    }
                    if (envelope.kind !== 'hostApi') return;
                    const message = envelope.payload;
                    const wire = (payload: object) => ({ wireVersion: 1, identity, ...payload });
                    if (message.kind === 'negotiate') {
                        reply('result', wire({ kind: 'negotiated', apiVersion: version, methods: [
                            'context', 'watchContext', 'statOpenableContent', 'readOpenableContent',
                            'watchOpenableContent', 'executeAction', 'pickWorkspaceFile', 'writeClipboardImage',
                            'saveOpenableContent', 'deviceState', 'setHead', 'onHeadPress',
                        ] }), envelope.sequence);
                        return;
                    }
                    if (message.kind !== 'request' && message.kind !== 'subscribe') return;
                    let result: object | undefined;
                    switch (message.method) {
                        case 'context': result = { surface, activity: { active: true } }; break;
                        case 'watchOpenableContent':
                            Reflect.set(window, 'officeFileChanged', () => reply('hostApi', wire({
                                kind: 'subscription', subscriptionId: message.subscriptionId, event: 'invalidated' })));
                            break;
                        case 'onHeadPress':
                            Reflect.set(window, 'officeHeadPress', (press: string) => reply('hostApi', wire({
                                kind: 'subscription', subscriptionId: message.subscriptionId, event: { press } })));
                            break;
                        case 'watchContext': case 'setHead': break;
                        case 'statOpenableContent': result = { status: 'ready', sizeBytes, contentClass: 'binary', mimeType, extension: '.pptx', revision: now.revision }; break;
                        case 'readOpenableContent': result = { status: 'ready', revision: now.revision, content: { kind: 'base64', base64 } }; break;
                        case 'executeAction': result = now.review; break;
                        case 'saveOpenableContent':
                            Reflect.set(window, 'officeSaved', message.payload.base64);
                            result = { status: 'saved', revision: now.revision = 'saved' };
                            break;
                        case 'pickWorkspaceFile': result = { status: 'cancelled' }; break;
                        case 'deviceState': result = { status: 'ready', value: null }; break;
                        default: throw new Error('Unexpected viewer host request ' + message.method);
                    }
                    reply('result', wire({ kind: 'result', requestId: message.requestId, method: message.method,
                        ...(result === undefined ? {} : { result }) }), envelope.sequence);
                });
                document.body.append(frame);
            }, {
                baseVersion: PLUGIN_UI_HOST_API_BASE_VERSION_V1, version: PLUGIN_UI_HOST_API_COPY_PICTURE_VERSION_V1,
                surface: createSurfaceContextFixture(),
                sizeBytes: bytes.length, base64: bytes.toString('base64'), fixture,
            });
            const mounted = page.frameLocator('iframe');
            try {
                await expect.poll(() => mounted.getByTestId('office-page').getAttribute('data-viewer', { timeout: 1000 }),
                    { timeout: 10_000 }).toBe('ready');
            } catch (error) {
                const status = {
                    frames: page.frames().map(frame => frame.url()),
                    contents: await mounted.locator('#office').textContent({ timeout: 1000 }).catch(() => undefined),
                    requests: await page.evaluate(() => Reflect.get(window, 'officeHostRequests')),
                    replies: await mounted.locator('#office').evaluate(() => Reflect.get(window, 'officeHostReceived')).catch(() => undefined),
                };
                throw new Error(JSON.stringify({ status, errors, pageConsole }), { cause: error });
            }
            expect(await mounted.getByTestId('office-page').getAttribute('data-format')).toBe('pptx');
            expect(await mounted.getByTestId('pptx-slide-canvas').count()).toBe(1);
            expect(await page.evaluate(() => Reflect.get(window, 'officeHostRequests'))).toContain('watchOpenableContent');
            await expect.poll(() => mounted.getByTestId('office-slides').locator('img').count()).toBe(2);
            if (mode === 'mounted other slide') {
                await page.setViewportSize({ width: 390, height: 844 });
                await page.waitForTimeout(500);
                await mounted.locator('[data-office-shape="slide:0:256:shape:0"]').evaluate(element => (element as HTMLButtonElement).focus());
                await page.evaluate(() => Reflect.get(window, 'officeHeadPress')('edit'));
                const field = mounted.getByTestId('office-typing-field'), says = mounted.getByTestId('office-typing-slide');
                await field.fill('Clay week');
                expect(await says.count()).toBe(0);
                const slides = mounted.getByTestId('office-slides').getByRole('tab');
                await slides.nth(1).click();
                await expect.poll(() => slides.nth(1).getAttribute('aria-selected')).toBe('true');
                await page.waitForTimeout(500);
                await field.press('End');
                await field.pressSequentially(' two');
                expect(await field.inputValue()).toBe('Clay week two');
                if (process.env.HAPPIER_DECK_SCREENSHOTS) console.log('DECK-OTHER-844 ' + (await page.screenshot()).toString('base64'));
                const label = { text: await says.count() ? await says.textContent() : null, name: await field.getAttribute('aria-label') };
                await mounted.getByTestId('office-typing-save').click();
                await expect.poll(() => page.evaluate(() => Reflect.get(window, 'officeSaved'))).toBeTruthy();
                const before = unzipSync(bytes), after = unzipSync(Buffer.from(await page.evaluate(() => Reflect.get(window, 'officeSaved')), 'base64'));
                const words = (parts: typeof before, slide: number) => [...strFromU8(parts[`ppt/slides/slide${slide}.xml`]).matchAll(/<a:t>([^<]*)/g)].map(match => match[1]);
                console.log('OTHER ' + JSON.stringify([words(after, 1), words(after, 2)]));
                expect(words(after, 1)).toEqual(['Clay week two']);
                expect(words(after, 2)).toEqual(words(before, 2));
                expect(Buffer.from(after['ppt/slides/slide2.xml'])).toEqual(Buffer.from(before['ppt/slides/slide2.xml']));
                expect(label).toEqual({ text: 'Slide 1', name: expect.stringContaining('Slide 1') });
                expect(errors).toEqual([]);
                return;
            }
            if (mode === 'mounted low text') {
                await page.setViewportSize({ width: 390, height: 844 });
                await page.waitForTimeout(500);
                const words = mounted.locator('[data-office-shape="slide:0:256:shape:0"]');
                await words.evaluate(element => (element as HTMLButtonElement).focus());
                await page.evaluate(() => Reflect.get(window, 'officeHeadPress')('edit'));
                const field = mounted.getByTestId('office-typing-field');
                await field.fill(Array.from({ length: 24 }, () => 'Clay is dug in spring').join(' '));
                await page.waitForTimeout(800);
                const scrolled = () => mounted.getByTestId('office-page').evaluate(element => element.scrollTop);
                const open = await scrolled();
                const shows = async () => {
                    const [text, seat] = await Promise.all([words.boundingBox(), mounted.getByTestId('office-typing-seat').boundingBox()]);
                    return { above: text!.y, below: seat!.y - text!.y - text!.height };
                };
                if (process.env.HAPPIER_DECK_SCREENSHOTS) console.log('DECK-LOW-844 ' + (await page.screenshot()).toString('base64'));
                // A phone's keyboard takes the height in many small steps.
                for (let height = 820; height >= 500; height -= 20) await page.setViewportSize({ width: 390, height });
                await page.waitForTimeout(800);
                if (process.env.HAPPIER_DECK_SCREENSHOTS) console.log('DECK-LOW-500 ' + (await page.screenshot()).toString('base64'));
                const low = await shows();
                console.log('LOW ' + JSON.stringify({ open, low, scrolled: await scrolled() }));
                expect(low.above).toBeGreaterThanOrEqual(-1);
                expect(low.below).toBeGreaterThanOrEqual(-1);
                expect(await field.evaluate(element => document.activeElement === element)).toBe(true);
                expect(errors).toEqual([]);
                return;
            }
            // Once the slide shows it stays where it is, so the first press reaches what the person points at.
            await page.waitForTimeout(500);
            expect(new Set(await mounted.locator('#office').evaluate(() => Reflect.get(window, 'officeSeats') as string[])).size).toBe(1);
            // A low page, as with a question below it, keeps the slide readable.
            await page.setViewportSize({ width: 390, height: 260 });
            await expect.poll(async () => (await mounted.getByTestId('pptx-slide-canvas').boundingBox())?.height ?? 0).toBeGreaterThan(150);
            await page.setViewportSize({ width: 1440, height: 900 });
            if (mode === 'mounted picture') {
                // The bar at a selected picture stands whole on a page that only just has room for it.
                const shown = async (testId: string) => (await mounted.getByTestId(testId).boundingBox())!;
                const look = async (name: string) => {
                    if (process.env.HAPPIER_DECK_SCREENSHOTS) console.log(`DECK-F-${name} ` + (await page.screenshot()).toString('base64'));
                };
                await page.setViewportSize({ width: 660, height: 800 });
                await page.waitForTimeout(500);
                const picture = (await mounted.locator('[data-office-shape="slide:0:256:shape:1"]').boundingBox())!;
                await page.mouse.click(picture.x + picture.width / 2, picture.y + picture.height / 2);
                await mounted.getByTestId('office-another-picture').waitFor();
                await page.waitForTimeout(500);
                await look('bar');
                // The bar stands in the room above the slide. The slide doesn't move for it.
                const free = await shown('office-selection-bar');
                const slide = await shown('pptx-slide-canvas');
                expect(free.y).toBeGreaterThanOrEqual(0);
                expect(free.y + free.height).toBeLessThanOrEqual(slide.y);
                await page.keyboard.press('Escape');
                await expect.poll(() => mounted.getByTestId('office-another-picture').count()).toBe(0);
                expect(await shown('pptx-slide-canvas')).toEqual(slide);
                await page.mouse.click(picture.x + picture.width / 2, picture.y + picture.height / 2);
                await mounted.getByTestId('office-another-picture').waitFor();
                // A phone shows the place and all that can be done there, each press whole.
                await page.setViewportSize({ width: 360, height: 800 });
                await page.waitForTimeout(500);
                const phoneVerbs = await shown('office-selection-bar:verbs');
                const phonePicture = await shown('office-another-picture');
                const phoneAdd = await shown('office-add-to-message');
                expect(phonePicture.x).toBeGreaterThanOrEqual(phoneVerbs.x);
                expect(phonePicture.x + phonePicture.width).toBeLessThanOrEqual(phoneAdd.x);
                expect(phoneAdd.x + phoneAdd.width).toBeLessThanOrEqual(phoneVerbs.x + phoneVerbs.width);
                expect((await mounted.getByTestId('office-selection-bar').getByText('the picture', { exact: false }).first().boundingBox())!.width).toBeGreaterThan(80);
                await look('phone');
                await page.setViewportSize({ width: 660, height: 800 });
                await page.waitForTimeout(500);
                const wide = await shown('office-selection-bar');
                expect(wide.x).toBeGreaterThanOrEqual(0);
                expect(wide.x + wide.width).toBeLessThanOrEqual(660);
                expect((await shown('office-picture-describe')).x + (await shown('office-picture-describe')).width).toBeLessThanOrEqual(660);
                // What the press opens stands at the bar, whole and inside the page.
                await mounted.getByTestId('office-another-picture').click();
                await page.waitForTimeout(500);
                const choice = await shown('office-picture-choice');
                const bar = await shown('office-selection-bar');
                expect(Math.abs(choice.x - bar.x)).toBeLessThanOrEqual(1);
                expect(choice.y >= bar.y + bar.height || choice.y + choice.height <= bar.y).toBe(true);
                expect(choice.y).toBeGreaterThanOrEqual(0);
                expect(choice.y + choice.height).toBeLessThanOrEqual(800);
                await look('choice');
                // In a narrow pane the reason a picture is refused stands beside the press that helps, not over it.
                await page.setViewportSize({ width: 340, height: 800 });
                await mounted.getByTestId('office-another-picture').click();
                await page.waitForTimeout(500);
                await look('choice-phone');
                await mounted.getByTestId('office-picture-input').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: Buffer.from('no picture') });
                await mounted.getByTestId('office-selection-status').waitFor();
                await page.waitForTimeout(500);
                await look('refused');
                const reason = await shown('office-selection-status');
                expect(reason.x + reason.width).toBeLessThanOrEqual((await shown('office-another-picture')).x);
                return;
            }
            if (fixture === 'a') {
                // A change waits and the file has a new edition: the slide that was drawn stands until the next one is.
                await page.setViewportSize({ width: 390, height: 844 });
                await page.waitForTimeout(500);
                await mounted.locator('#office').evaluate(() => {
                    const frames: string[] = [];
                    Reflect.set(window, 'officeFrames', frames);
                    const probe = document.createElement('canvas');
                    probe.width = probe.height = 8;
                    const context = probe.getContext('2d', { willReadFrequently: true })!;
                    const look = () => {
                        const canvas = [...document.querySelectorAll<HTMLCanvasElement>('[data-viewer=ready] [data-testid=pptx-slide-canvas]')]
                            .find(element => element.checkVisibility({ visibilityProperty: true }));
                        const box = canvas?.getBoundingClientRect();
                        context.clearRect(0, 0, 8, 8);
                        if (canvas?.width) context.drawImage(canvas, 0, 0, 8, 8);
                        const drawn = context.getImageData(0, 0, 8, 8).data.some(value => value !== 0);
                        const status = document.querySelector('[data-testid=pptx-worker-status]')?.checkVisibility({ visibilityProperty: true });
                        frames.push(box ? `${Math.round(box.width)}x${Math.round(box.height)} ${drawn ? 'drawn' : 'empty'}${status ? ' status' : ''}` : 'no slide');
                        requestAnimationFrame(look);
                    };
                    look();
                });
                await page.evaluate(review => {
                    Object.assign(Reflect.get(window, 'officeNow') as object, { revision: 'v2', review });
                    (Reflect.get(window, 'officeFileChanged') as () => void)();
                }, { kind: 'review', state: 'prepared', change: {
                    changeId: 'c0d0e0f0-1234-1234-1234-123456789012',
                    source: { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'a.pptx' },
                    before: { sha256: 'a'.repeat(64) }, after: { sha256: createHash('sha256').update(bytes).digest('hex') },
                    changes: [{ place: { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:0' }, label: 'Slide 1, the title', before: 'Before', after: 'After' }],
                    consequences: [], notices: [],
                } });
                const card = mounted.getByTestId('office-change-card');
                await card.waitFor({ timeout: 10_000 });
                await expect.poll(() => mounted.locator('[data-office-shape]').count()).toBeGreaterThan(0);
                await page.waitForTimeout(500);
                const frames = await mounted.locator('#office').evaluate(() => Reflect.get(window, 'officeFrames') as string[]);
                expect(frames.length).toBeGreaterThan(30);
                expect(frames.filter(frame => !frame.endsWith('drawn'))).toEqual([]);
                // Two drawings of one slide may differ by a rounded pixel, never by a move.
                expect(new Set(frames.map(frame => frame.split(/[x ]/u)[1])).size).toBe(1);
                // Scrolled to the end, the small slides lie free above the card, their numbers too.
                await mounted.getByTestId('office-page').evaluate(element => { element.scrollTop = element.scrollHeight; });
                const strip = await mounted.locator('.office-slide-number').last().boundingBox();
                const bar = await card.boundingBox();
                expect(strip!.y + strip!.height).toBeLessThanOrEqual(bar!.y);
                await page.setViewportSize({ width: 1440, height: 900 });
            }
            if (fixture === 'deck-groups') {
                // Somebody types into the title. With every letter the slide is laid out again, and the field stays as it is.
                await page.waitForTimeout(500);
                const title = (await mounted.locator('[data-office-shape="slide:0:256:shape:0"]').boundingBox())!;
                await page.mouse.click(title.x + title.width / 2, title.y + 20);
                await mounted.getByTestId('office-type').click();
                const field = mounted.getByTestId('office-typing-field');
                await field.evaluate(element => { element.dataset.first = 'true'; });
                const typed = () => field.evaluate((element: HTMLTextAreaElement) =>
                    [element.value, element.selectionStart, element.selectionEnd, element.dataset.first, element === document.activeElement]);
                const input = await browserContext.newCDPSession(page);
                for (const slower of [1, 6]) {
                    await input.send('Emulation.setCPUThrottlingRate', { rate: slower });
                    await page.keyboard.press('ControlOrMeta+A');
                    await page.keyboard.type('Come by', { delay: 80 });
                    expect(await typed()).toEqual(['Come by', 7, 7, 'true', true]);
                    for (let steps = 0; steps < 3; steps++) await page.keyboard.press('ArrowLeft');
                    await page.keyboard.type(' in', { delay: 80 });
                    expect(await typed()).toEqual(['Come in by', 7, 7, 'true', true]);
                    await page.keyboard.press('Shift+Home');
                    await page.keyboard.type('Walk over', { delay: 80 });
                    expect(await typed()).toEqual(['Walk over by', 9, 9, 'true', true]);
                    await page.keyboard.press('End');
                    // A word an input method composes before it is put in.
                    for (const text of ['n', 'ni', 'nih', '\u4f60']) {
                        await input.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
                        await page.waitForTimeout(80);
                    }
                    await input.send('Input.insertText', { text: '\u4f60\u597d' });
                    // The slide is drawn with these words by now.
                    await page.waitForTimeout(1000);
                    expect(await typed()).toEqual(['Walk over by\u4f60\u597d', 14, 14, 'true', true]);
                }
                await input.send('Emulation.setCPUThrottlingRate', { rate: 1 });
                await page.keyboard.press('Escape');
                await expect.poll(() => field.count()).toBe(0);
            }
            if (process.env.HAPPIER_DECK_SCREENSHOTS) {
                for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
                    await page.setViewportSize(viewport);
                    const canvas = mounted.getByTestId('pptx-slide-canvas');
                    await expect.poll(async () => (await canvas.boundingBox())?.width).toBeGreaterThan(0);
                    console.log(`DECK-F-${fixture}-${viewport.width} ` + (await page.screenshot()).toString('base64'));
                }
            }
            expect(external).toEqual([]);
            expect(errors).toEqual([]);
            return;
        }
        await page.goto(origin);
        await expect.poll(async () => errors[0] ?? await page.evaluate(() => typeof window.deck?.open === 'function')).toBe(true);
        const canvas = page.getByTestId('pptx-slide-canvas');
        const selection = () => page.evaluate(() => window.deck.selection);
        for (const [file, shapeId, readOnlyReason] of [
            ['a', 'slide:0:256:shape:1', undefined],
            ['b', 'slide:0:256:shape:1', undefined],
            ['d-group', 'slide:0:256:shape:1.0', undefined],
            ['d-layout', 'layout:ppt/slideLayouts/slideLayout7.xml:0', 'layout'],
            ['d-logo', 'layout:ppt/slideLayouts/slideLayout7.xml:0', 'layout'],
        ] as const) {
            await page.evaluate(file => window.deck.open(file), file);
            const box = await canvas.boundingBox();
            if (!box) throw new Error('slide canvas unavailable');
            await page.touchscreen.tap(box.x + box.width * 0.26, box.y + box.height * (1.9 / 7.5));
            await expect.poll(selection).toMatchObject({ kind: file === 'd-logo' ? 'logo' : 'picture', place: { format: 'pptx', slide: 0, shapeId } });
            expect((await selection())?.readOnlyReason).toBe(readOnlyReason);
        }
        await page.evaluate(() => window.deck.open('deck-groups'));
        const titleButton = page.locator('[data-office-shape="slide:0:256:shape:0"]');
        await titleButton.waitFor({ state: 'attached' });
        // Two boxes with the same words overlap. Each is chosen where it lies on top.
        const deck = await canvas.boundingBox();
        if (!deck) throw new Error('slide canvas unavailable');
        for (const [across, down, shapeId] of [[0.5, 0.345, 'slide:0:256:shape:0'], [0.3, 0.467, 'slide:0:256:shape:2']] as const) {
            await page.mouse.click(deck.x + deck.width * across, deck.y + deck.height * down);
            await expect.poll(selection).toMatchObject({ kind: 'text', place: { shapeId, text: 'Trial title before' } });
        }
        await page.locator('#before').focus();
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 400))).toContain('data-office-shape="slide:0:256:shape:0"');
        await expect.poll(selection).toMatchObject({ kind: 'text', place: { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:0' } });
        const beforeResize = (await selection())?.rects[0]?.width ?? 0;
        expect(beforeResize).toBeGreaterThan(0);
        const titleLook = (await selection())?.look;
        expect(titleLook).toMatchObject({
            align: 'center', vertical: 'middle', fontWeight: 700, italic: false,
            color: expect.stringMatching(/^#f8d060(?:ff)?$/iu), background: expect.stringMatching(/^#203040(?:ff)?$/iu),
            padding: { left: expect.any(Number) },
        });
        expect(titleLook?.fontSize).toBeGreaterThan(40);
        expect(titleLook?.rect).toEqual((await selection())?.rects[0]);
        // Without the deck's typeface on this computer, the field gets the one the slide is drawn with.
        await expect.poll(() => page.evaluate(families => {
            const wanted = families.split(',').map(family => family.trim().replace(/"/gu, ''));
            return [...document.fonts].some(face => face.status === 'loaded' && wanted.includes(face.family));
        }, titleLook?.fontFamily ?? '')).toBe(true);
        if (process.env.HAPPIER_DECK_SCREENSHOTS) console.log('DECK-C-ADAPTER-1440 ' + (await page.screenshot()).toString('base64'));
        await page.setViewportSize({ width: 390, height: 844 });
        // Selection clipping can see the new viewport before the viewer has fitted the drawn slide.
        const fitted: { selection: Awaited<ReturnType<typeof selection>> } = { selection: null };
        await expect.poll(async () => {
            fitted.selection = await selection();
            return fitted.selection?.look?.rect?.width;
        }).toBeLessThan(beforeResize);
        const resized = fitted.selection;
        expect(resized?.look?.rect).toEqual(resized?.rects[0]);
        expect(resized?.look?.fontSize! / titleLook?.fontSize!).toBeCloseTo(resized?.rects[0]?.width! / beforeResize);
        expect(resized?.look?.padding?.left! / titleLook?.padding?.left!).toBeCloseTo(resized?.rects[0]?.width! / beforeResize);
        expect(await titleButton.evaluate(element => element === document.activeElement)).toBe(true);
        if (process.env.HAPPIER_DECK_SCREENSHOTS) console.log('DECK-C-ADAPTER-390 ' + (await page.screenshot()).toString('base64'));
        await page.keyboard.press('Escape');
        await expect.poll(selection).toBeNull();
        const shapeCount = await page.locator('[data-office-shape]').count();
        const tabOrder: string[] = [];
        for (let tabs = 0; tabs < shapeCount; tabs++) {
            await page.keyboard.press('Tab');
            tabOrder.push(await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 170) ?? ''));
        }
        expect(tabOrder.at(-1)).toContain('id="after"');
        await page.evaluate(() => window.deck.open('deck-mixed'));
        const title = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:0' } as const;
        await page.evaluate(place => window.deck.adapter.goTo(place), title);
        const titleRect = (await selection())?.rects[0];
        const deckRect = await page.locator('#deck').boundingBox();
        if (!titleRect || !deckRect) throw new Error('title selection rectangle unavailable');
        await page.mouse.click(deckRect.x + titleRect.x + titleRect.width / 2, deckRect.y + titleRect.y + titleRect.height / 2);
        await expect.poll(selection).toMatchObject({ place: title });
        await page.keyboard.type('x');
        const mixed = await page.evaluate(async place => {
            const { adapter } = window.deck;
            const before = await adapter.read!(place, 'current');
            await adapter.edit({ kind: 'replaceText', place, text: 'Trial title after' });
            const bytes = await adapter.save();
            await adapter.open(bytes);
            const after = await adapter.read!(place, 'current');
            return { before, after, bytes: Array.from(bytes) };
        }, title);
        expect(mixed.before).toMatchObject({ ok: true, typed: 'Trial title before' });
        expect(mixed.after).toMatchObject({ ok: true, typed: 'Trial title after' });
        const slide = strFromU8(unzipSync(Uint8Array.from(mixed.bytes))['ppt/slides/slide1.xml']);
        expect(slide).toMatch(/<a:rPr\b[^>]*\bb="1"[^>]*(?:\/>|>.*?<\/a:rPr>)<a:t[^>]*>Trial <\/a:t>/u);
        expect(slide).toMatch(/<a:rPr\b[^>]*\bi="1"[^>]*(?:\/>|>.*?<\/a:rPr>)<a:t[^>]*>title <\/a:t>/u);
        // The field somebody types in stands on the selection, so no letter may leave it without a place.
        const places = await page.evaluate(async place => {
            const { adapter } = window.deck;
            await adapter.goTo(place);
            const rects: number[] = [];
            const stop = adapter.onSelect(selection => { rects.push(selection?.rects.length ?? 0); });
            for (const text of ['C', 'Co', 'Com']) await adapter.edit({ kind: 'replaceText', place, text });
            stop();
            return rects;
        }, title);
        expect(places.length).toBeGreaterThan(0);
        expect(places.filter(count => count !== 1)).toEqual([]);
        // A place that was let go stays so: not at another width, and not in the file's next edition.
        await page.evaluate(async place => {
            await window.deck.adapter.goTo(place);
            window.deck.adapter.clearSelection!();
        }, title);
        expect(await selection()).toBeNull();
        await page.setViewportSize({ width: 800, height: 844 });
        await page.evaluate(() => window.deck.open('deck-mixed'));
        expect(await selection()).toBeNull();
        await page.evaluate(() => window.deck.open('a'));
        const details = await page.evaluate(async () => {
            const parts = window.deck.parts!;
            const blob = await parts.thumbnail!(1, 200);
            const image = await createImageBitmap(blob);
            const result = { count: parts.labels.length, thumbnailWidth: image.width, mime: blob.type };
            image.close();
            const picture = await createImageBitmap(await parts.drawing!({ format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' }));
            const probe = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!;
            probe.drawImage(picture, 0, 0);
            const centre = [...probe.getImageData(picture.width >> 1, picture.height >> 1, 1, 1).data];
            const drawn = { wide: picture.width > 100 && picture.height > 100, painted: centre[3] === 255 };
            const missing = await parts.drawing!({ format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:99' }).then(() => 'drawn', () => 'refused');
            await window.deck.adapter.showPart(1);
            await window.deck.open('b');
            return { ...result, drawn, missing, current: window.deck.parts?.current };
        });
        expect(details).toEqual({ count: 2, thumbnailWidth: 200, mime: 'image/png', drawn: { wide: true, painted: true }, missing: 'refused', current: 1 });
        const copied = await page.evaluate(async () => {
            await window.deck.adapter.showPart(0);
            await window.deck.open('pictures');
            const copy = async (shape: string) => {
                const picture = await createImageBitmap(await window.deck.parts!.drawing!({ format: 'pptx', slide: 0, shapeId: `slide:0:256:shape:${shape}` }));
                const probe = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!;
                probe.drawImage(picture, 0, 0);
                // The stored picture: a blue bar, a white ellipse and a dark green box on light blue.
                const at = (x: number, y: number) => {
                    const [red, green, blue, alpha] = probe.getImageData(Math.round(picture.width * x), Math.round(picture.height * y), 1, 1).data;
                    return alpha === 0 ? 'clear' : alpha < 255 ? 'half clear' : red > 200 ? green > 200 ? 'white' : 'red'
                        : green > 150 && blue > 200 ? 'light' : green < 90 && blue > 150 ? 'bar' : green > 90 && green < 150 ? 'box' : `${red} ${green} ${blue}`;
                };
                return { size: [picture.width, picture.height], row: [0.05, 0.2, 0.5, 0.78].map(x => at(x, 0.5)), corner: at(0.002, 0.002),
                    sides: [at(0.005, 0.5), at(0.995, 0.5), at(0.5, 0.01), at(0.5, 0.99)] };
            };
            const copies = { plain: await copy('3'), cut: await copy('4'), outside: await copy('5'), grouped: await copy('6.0'), turned: await copy('1'),
                outlined: await copy('7'), shadowed: await copy('8'), both: await copy('9'), larger: await copy('10'), drawing: await copy('11') };
            // The next slide opens while the copy is being made, and shows afterwards.
            const leaving = copy('3');
            await window.deck.adapter.showPart(1);
            return { ...copies, leaving: await leaving, left: await copy('3'), current: window.deck.parts!.current };
        });
        const whole = { size: [922, 518], row: ['light', 'bar', 'white', 'box'], corner: 'light' };
        expect(copied).toMatchObject({
            plain: whole, outside: whole, grouped: whole, leaving: whole, left: whole, current: 1,
            cut: { size: [922, 518], row: ['white', 'white', 'box', 'light'], corner: 'light' },
            // 307 by 173 slide pixels turned by 18 degrees, three times as sharp: every corner is there, and nothing of the slide.
            turned: { size: [1037, 778], corner: 'clear' },
            // Half of the outline's 12 pixels on each side, three times as sharp.
            outlined: { size: [958, 554], corner: 'red', sides: ['red', 'red', 'red', 'red'] },
            // 12 pixels to the right, and 6 on each side in which the edge grows soft.
            shadowed: { size: [976, 554], corner: 'clear' },
            both: { size: [608, 994], corner: 'clear' },
            // A fifth larger than its picture, all around it.
            larger: { size: [1106, 622], corner: 'red', sides: ['red', 'red', 'red', 'red'] },
            drawing: { size: [922, 518], row: ['box', 'box', 'box', 'box'] },
        });
        expect(copied.turned.row[2]).toBe('white');
        await page.evaluate(() => window.deck.adapter.dispose());
        expect(external).toEqual([]);
        expect(errors).toEqual([]);
        const violations = await page.evaluate(() => window.deck.violations);
        if (violations.length) console.log('Office CSP diagnostics', violations);
        // The policy blocks the optional eval probe. The rendering and edit assertions prove the fallback.
        expect(violations.filter(({ disposition, resource }) => disposition === 'enforce' && resource !== 'eval')).toEqual([]);
    } finally {
        await browser?.close();
        await new Promise<void>(done => server.close(() => done()));
    }
}, 60_000);
