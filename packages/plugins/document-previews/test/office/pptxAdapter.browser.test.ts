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
import { PLUGIN_UI_HOST_API_BASE_VERSION_V1, PLUGIN_UI_HOST_API_VERSION_V1 } from '../../../../protocol/src/plugins/ui/hostApiDefinition';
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

test.each(['mounted deck-groups', 'mounted a', 'mounted picture', 'adapter'] as const)('the %s slide viewer draws a presentation under CSP', async mode => {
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
            const bytes = await readFile(resolve(fixtures, fixture + '.pptx'));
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
                            'watchOpenableContent', 'executeAction', 'pickWorkspaceFile',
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
                        case 'watchContext': break;
                        case 'statOpenableContent': result = { status: 'ready', sizeBytes, contentClass: 'binary', mimeType, extension: '.pptx', revision: now.revision }; break;
                        case 'readOpenableContent': result = { status: 'ready', revision: now.revision, content: { kind: 'base64', base64 } }; break;
                        case 'executeAction': result = now.review; break;
                        case 'pickWorkspaceFile': result = { status: 'cancelled' }; break;
                        default: throw new Error('Unexpected viewer host request ' + message.method);
                    }
                    reply('result', wire({ kind: 'result', requestId: message.requestId, method: message.method,
                        ...(result === undefined ? {} : { result }) }), envelope.sequence);
                });
                document.body.append(frame);
            }, {
                baseVersion: PLUGIN_UI_HOST_API_BASE_VERSION_V1, version: PLUGIN_UI_HOST_API_VERSION_V1,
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
                // In a narrow pane the reason a picture is refused stands beside the press that helps, not over it.
                await page.setViewportSize({ width: 340, height: 800 });
                await mounted.getByTestId('office-another-picture').click();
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
        await expect.poll(async () => (await selection())?.rects[0]?.width).toBeLessThan(beforeResize);
        const resized = await selection();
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
            await window.deck.adapter.showPart(1);
            await window.deck.open('b');
            return { ...result, current: window.deck.parts?.current };
        });
        expect(details).toEqual({ count: 2, thumbnailWidth: 200, mime: 'image/png', current: 1 });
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
