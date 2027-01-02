import { readFile } from 'node:fs/promises';
import { chromium, type Page } from 'playwright';
import { expect, it } from 'vitest';
import {
    buildArtifactHtmlDocumentV1,
    projectArtifactVisualSnapshotWordsV1,
} from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import {
    PLUGIN_UI_HOST_API_BASE_VERSION_V1,
    PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
} from '@happier-dev/protocol/plugins/ui';
import { buildWebAppContentSecurityPolicy, WEB_APP_SANDBOX_PATH } from '@happier-dev/protocol/webAppCsp';
import { buildHostedHtmlDocument } from '@/components/plugins/hostedWeb/buildHostedHtmlDocument';
import { HOSTED_HTML_VISUAL_SNAPSHOT_METHOD } from '@/components/plugins/hostedWeb/hostedHtmlVisualSnapshotCapture';
import { openVisualSnapshot } from '@/components/sessions/board/visualSnapshot';
import { createVisualSnapshotArtifactBoundary } from '@/dev/testkit/harness/visualSnapshotArtifact';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';

const host = 'https://snapshot.example.test';
const assets = 'https://chart-assets.example.test';
const tile = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#31ed47"/></svg>';
const inlineTile = 'data:image/svg+xml,' + encodeURIComponent(tile);
const identity = { instanceId: 'snapshot-test', mountNonce: 'snapshot-browser-mount' };

async function mountHostedHtml(page: Page, html: string, id: string, sandbox: string) {
    await page.evaluate(({ html, host, wrapperPath, id, sandbox, identity, method, apiVersion, wireVersion }) => {
        const frame = document.createElement('iframe');
        frame.id = id;
        frame.sandbox.add('allow-scripts');
        frame.src = wrapperPath + '#hostOrigin=' + encodeURIComponent(host);
        addEventListener('message', event => {
            if (event.source !== frame.contentWindow || event.origin !== 'null') return;
            if (event.data?.method === 'ui/notifications/sandbox-proxy-ready') {
                frame.contentWindow?.postMessage({ jsonrpc: '2.0',
                    method: 'ui/notifications/sandbox-resource-ready', params: { mode: 'hosted-html', html, sandbox },
                }, '*');
            }
            const port = event.ports[0];
            if (event.data?.kind !== 'ready' || !port) return;
            port.onmessage = ({ data }) => {
                if (data?.id === 'snapshot-request') frame.dataset.capture = JSON.stringify(data);
                if (data?.id === 'parts-request' || data?.method === 'ui/page-parts/changed') {
                    frame.dataset.parts = JSON.stringify(data.result ?? data.params?.parts ?? null);
                }
            };
            port.postMessage({
                version: 1, direction: 'hostToFrame', identity, origin: 'null', sequence: 1, kind: 'bootstrap',
                payload: { apiVersion, wireVersion, identity },
            });
            port.postMessage({
                version: 1, identity, sequence: 2, requestSequence: event.data.sequence, kind: 'ack',
                payload: { accepted: true },
            });
            frame.addEventListener('capture', () => {
                port.postMessage({ jsonrpc: '2.0', id: 'snapshot-request', method, params: { identity } });
            }, { once: true });
            frame.addEventListener('arrange', event => {
                port.postMessage({ jsonrpc: '2.0', id: 'parts-request', method: 'ui/page-parts/arrange',
                    params: { identity, arrangement: (event as CustomEvent).detail, watch: true } });
            });
            frame.dataset.ready = 'true';
        });
        document.body.append(frame);
    }, {
        html, host, wrapperPath: WEB_APP_SANDBOX_PATH, id, sandbox, identity,
        method: HOSTED_HTML_VISUAL_SNAPSHOT_METHOD,
        apiVersion: PLUGIN_UI_HOST_API_BASE_VERSION_V1,
        wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
    });
    return page.frameLocator('#' + id).frameLocator('iframe');
}

it('replays a dated copy of the displayed page with readable pictures and two sized unavailable places', async () => {
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const page = await browser.newPage({ colorScheme: 'dark' });
        const wrapper = await readFile(new URL('../../../../../public/mcp-app-sandbox.html', import.meta.url), 'utf8');
        await page.route(host + '/**', route => {
            const pathname = new URL(route.request().url()).pathname;
            const html = pathname === WEB_APP_SANDBOX_PATH ? wrapper : '<!doctype html><title>Snapshot capture</title>';
            return route.fulfill({ contentType: 'text/html', body: html, headers: {
                'Content-Security-Policy': buildWebAppContentSecurityPolicy({ html, pathname, documentPathname: pathname }).enforced,
            } });
        });
        const assetRequests: string[] = [];
        await page.route(assets + '/**', route => {
            assetRequests.push(route.request().url());
            return route.fulfill({ contentType: 'image/svg+xml', body: tile });
        });
        await page.goto(host);
        const bundle = artifactHtmlBundleFromBodyV1(`
            <style id="theme">canvas, img { display: block; }
                @font-face { font-family: SnapshotFixture; src: url('${assets}/fixture.woff2'); }
                #display { font-family: SnapshotFixture, sans-serif; }
                h1 { color: rgb(1, 1, 1); }
                @media (prefers-color-scheme: dark) { h1 { color: rgb(250, 250, 250); } }
            </style>
            <h1>Chart</h1>
            <p id="display">0</p>
            <div style="display: flex"><b>4 of 4</b><span>Black clay</span></div>
            <table><tbody><tr><th>Unit</th><td>Workers</td></tr></tbody></table>
            <input id="name" value="before">
            <input id="password" type="password">
            <textarea id="note">Before</textarea>
            <input id="enabled" type="checkbox">
            <select id="range"><option>Week</option><option>Month</option></select>
            <canvas id="readable" width="32" height="32"></canvas>
            <canvas id="unreadable" width="32" height="32" style="width: 64px; height: 24px" aria-label="External chart"></canvas>
            <img id="inline-image" src="${inlineTile}" alt="Green square">
            <picture>
                <source media="(min-width: 1px)" srcset="${assets}/picture.svg">
                <img id="remote-image" src="${inlineTile}" style="width: 45px; height: 28px" alt="External picture">
            </picture>
            <svg id="vector" width="32" height="32"><rect width="32" height="32" fill="#31ed47"/></svg>
            <a id="link" href="https://example.test/chart">Chart link</a>
            <a id="unsafe-link" href="javascript:document.body.replaceChildren()" onclick="document.body.replaceChildren()">Unsafe link</a>
            <script>
                const paint = async (id, url) => {
                    const image = new Image();
                    image.src = url;
                    await image.decode();
                    document.getElementById(id).getContext('2d').drawImage(image, 0, 0);
                };
                Promise.all([
                    paint('readable', ${JSON.stringify(inlineTile)}),
                    paint('unreadable', ${JSON.stringify(assets + '/canvas.svg')}),
                    document.getElementById('remote-image').decode(),
                ]).then(() => {
                    document.querySelector('#theme').sheet.insertRule('#display { color: rgb(26, 40, 54); }');
                    document.querySelector('#name').value = 'Latest';
                    document.querySelector('#password').value = 'private-value';
                    document.querySelector('#note').value = 'Quarterly';
                    document.querySelector('#enabled').checked = true;
                    document.querySelector('#range').selectedIndex = 1;
                    document.querySelector('#display').textContent = '47 workers';
                });
            </script>`);
        const liveHtml = await buildHostedHtmlDocument(bundle, { identity, frameOrigin: 'null', hostOrigin: 'null', callerConnect: true }, {
            networkOrigins: [assets],
            visualSnapshotCapture: true,
        });
        const live = await mountHostedHtml(page, liveHtml, 'live', 'allow-scripts');
        await live.locator('#display').filter({ hasText: '47 workers' }).waitFor();
        expect(await live.locator('#name').inputValue()).toBe('Latest');
        expect(await live.locator('#name').evaluate(() => Reflect.has(window, 'happier'))).toBe(true);
        expect(await live.locator('#remote-image').evaluate((image: HTMLImageElement) => image.currentSrc)).toBe(assets + '/picture.svg');
        expect(await live.locator('#unreadable').evaluate((canvas: HTMLCanvasElement) => {
            try { canvas.toDataURL(); return 'readable'; } catch (error) { return (error as Error).name; }
        })).toBe('SecurityError');

        const { create, reopen } = await createVisualSnapshotArtifactBoundary('plain');
        const source = { sessionId: 'session-test', itemId: 'chart-test', revision: 'r1' };
        let captures = 0;
        const opened = await openVisualSnapshot({
            source,
            create,
            title: 'Chart',
            capture: {
                kind: 'hostedHtml',
                read: async () => {
                    captures += 1;
                    await page.locator('#live[data-ready]').dispatchEvent('capture');
                    await page.locator('#live[data-capture]').waitFor();
                    const response = JSON.parse((await page.locator('#live').getAttribute('data-capture'))!);
                    expect(response.error).toBeUndefined();
                    expect(response.result.html).toContain('47 workers');
                    return { ok: true, html: response.result.html, unavailablePlaces: response.result.unavailablePlaces };
                },
            },
        });
        if (!opened.ok) throw new Error(opened.code);
        expect(opened.preview.unavailablePlaces).toBe(2);

        await expect.poll(() => assetRequests).toContain(assets + '/fixture.woff2');
        const requestsBeforeReplay = [...assetRequests];
        const words = opened.preview.words;
        for (const word of ['Chart', '47 workers', 'Latest', 'Quarterly', 'Month', 'Workers', 'External chart', 'External picture']) {
            expect(words.text).toContain(word);
        }
        expect(words.text).toContain('4 of 4 Black clay');
        expect(words.text).not.toContain('private-value');
        expect(words.text).not.toContain('89 workers');
        expect(words.links).toEqual([{ href: 'https://example.test/chart', label: 'Chart link' }]);
        const replay = await mountHostedHtml(page, buildArtifactHtmlDocumentV1(opened.preview.bundle), 'replay', '');
        await replay.locator('#display').filter({ hasText: '47 workers' }).waitFor();
        expect(await page.frameLocator('#replay').locator('iframe').getAttribute('sandbox')).toBe('');
        expect(await replay.locator('#display').evaluate(node => getComputedStyle(node).color)).toBe('rgb(26, 40, 54)');
        expect(await replay.locator('h1').textContent()).toBe('Chart');
        expect(await replay.locator('td').textContent()).toBe('Workers');
        expect(await replay.locator('#name').inputValue()).toBe('Latest');
        expect(await replay.locator('#password').inputValue()).toBe('•'.repeat('private-value'.length));
        expect(await replay.locator('#note').inputValue()).toBe('Quarterly');
        expect(await replay.locator('#enabled').isChecked()).toBe(true);
        expect(await replay.locator('#range').inputValue()).toBe('Month');
        expect(await replay.locator('#name').isEditable()).toBe(false);
        expect(await replay.locator('#note').isEditable()).toBe(false);
        expect(await replay.locator('#enabled').isDisabled()).toBe(true);
        expect(await replay.locator('#range').isDisabled()).toBe(true);
        expect(await replay.locator('#readable').getAttribute('src')).toMatch(/^data:image\/png/);
        expect(await replay.locator('#inline-image').evaluate((image: HTMLImageElement) => image.decode().then(() => image.naturalWidth))).toBe(32);
        expect(await replay.locator('#vector rect').count()).toBe(1);
        expect(await replay.getByRole('img', { name: 'External chart' }).boundingBox()).toMatchObject({ width: 64, height: 24 });
        expect(await replay.getByRole('img', { name: 'External picture' }).boundingBox()).toMatchObject({ width: 45, height: 28 });
        expect(await replay.locator('script').count()).toBe(0);
        expect(await replay.locator('#display').evaluate(() => Reflect.has(window, 'happier'))).toBe(false);
        expect(await replay.locator('#link').getAttribute('href')).toBeNull();
        expect(await replay.locator('#unsafe-link').getAttribute('href')).toBeNull();
        expect(await replay.locator('#unsafe-link').getAttribute('onclick')).toBeNull();
        expect(assetRequests).toEqual(requestsBeforeReplay);

        const posted = await opened.post();
        if (!('ok' in posted) || !posted.ok) throw new Error('Artifact creation did not succeed');
        await page.locator('#live').evaluate(frame => frame.remove());
        const nextHtml = await buildHostedHtmlDocument(artifactHtmlBundleFromBodyV1('<p id="display">89 workers</p>'));
        const nextLive = await mountHostedHtml(page, nextHtml, 'live-next', 'allow-scripts');
        await nextLive.locator('#display').filter({ hasText: '89 workers' }).waitFor();

        const { artifact, bundle: saved } = await reopen(posted.value.artifactId);
        expect(artifact).toMatchObject({
            rawHeader: { visualSnapshot: { unavailablePlaces: 2 } },
            provenance: { returned: {
                v: 1, at: Date.parse(opened.preview.asOf), by: { kind: 'account', id: 'owner', sessionId: source.sessionId },
                source: { itemId: source.itemId, revision: source.revision },
            } },
        });
        expect(artifact?.rawHeader).not.toHaveProperty('returned');
        expect(projectArtifactVisualSnapshotWordsV1(saved)).toEqual(words);
        // A reader in the other theme sees the page as it was taken.
        await page.emulateMedia({ colorScheme: 'light' });
        const reopened = await mountHostedHtml(page, buildArtifactHtmlDocumentV1(saved), 'reopened', '');
        await reopened.locator('#display').filter({ hasText: '47 workers' }).waitFor();
        expect(await reopened.locator('#name').inputValue()).toBe('Latest');
        expect(await reopened.locator('h1').evaluate(node => getComputedStyle(node).color)).toBe('rgb(250, 250, 250)');
        expect(await reopened.locator('html').evaluate(node => getComputedStyle(node).colorScheme)).toBe('dark');
        expect(await reopened.locator('#readable').getAttribute('src')).toMatch(/^data:image\/png/);
        expect(await reopened.getByRole('img', { name: 'External picture' }).boundingBox()).toMatchObject({ width: 45, height: 28 });
        expect(await reopened.locator('script').count()).toBe(0);
        expect(assetRequests).toEqual(requestsBeforeReplay);
        expect(captures).toBe(1);
    } finally {
        await browser.close();
    }
});

it('moves live parts with their state and captures only the shown parts in both forms', async () => {
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const page = await browser.newPage();
        const wrapper = await readFile(new URL('../../../../../public/mcp-app-sandbox.html', import.meta.url), 'utf8');
        await page.route(host + '/**', route => {
            const pathname = new URL(route.request().url()).pathname;
            const html = pathname === WEB_APP_SANDBOX_PATH ? wrapper : '<!doctype html><title>Arranged page</title>';
            return route.fulfill({ contentType: 'text/html', body: html, headers: {
                'Content-Security-Policy': buildWebAppContentSecurityPolicy({ html, pathname, documentPathname: pathname }).enforced,
            } });
        });
        await page.goto(host);
        const html = await buildHostedHtmlDocument(artifactHtmlBundleFromBodyV1(`
            <main>
                <section data-part="count"><h2>Count</h2><button id="count">0</button></section>
                <section data-part="secret"><h2>Excluded words</h2></section>
                <section data-part="text" aria-label="Text entry"><input id="entry"></section>
            </main>
            <button id="add">Add part</button>
            <script>
                const count = document.querySelector('#count');
                count.onclick = () => count.textContent = Number(count.textContent) + 1;
                document.querySelector('#add').onclick = () => {
                    const part = document.createElement('section');
                    part.dataset.part = 'extra';
                    part.textContent = 'New part';
                    document.querySelector('[data-part="count"]').after(part);
                };
            </script>`), { identity, frameOrigin: 'null', hostOrigin: 'null' }, { visualSnapshotCapture: true });
        const live = await mountHostedHtml(page, html, 'parts-live', 'allow-scripts');
        const frame = page.locator('#parts-live[data-ready]');
        const currentParts = () => frame.getAttribute('data-parts').then(value => value && JSON.parse(value));
        await live.locator('#count').click();
        await live.locator('#entry').fill('Still typed');
        const arrangement = { order: ['text', 'count', 'secret'], takenOut: ['secret'] };
        await frame.evaluate((node, detail) => node.dispatchEvent(new CustomEvent('arrange', { detail })), arrangement);
        await expect.poll(currentParts).toEqual([
            { id: 'text', label: 'Text entry', takenOut: false },
            { id: 'count', label: 'Count', takenOut: false },
            { id: 'secret', label: 'Excluded words', takenOut: true },
        ]);
        expect(await live.locator('#count').textContent()).toBe('1');
        expect(await live.locator('#entry').inputValue()).toBe('Still typed');
        expect(await live.locator('[data-part="secret"]').isVisible()).toBe(false);
        await live.locator('#add').click();
        await expect.poll(async () => (await currentParts())?.map((part: { id: string }) => part.id))
            .toEqual(['text', 'count', 'extra', 'secret']);

        const opened = await openVisualSnapshot({
            source: { sessionId: 'session-test', itemId: 'chart-test', revision: 'r1' },
            create: (await createVisualSnapshotArtifactBoundary('plain')).create,
            title: 'Arranged page',
            capture: { kind: 'hostedHtml', read: async () => {
                await frame.dispatchEvent('capture');
                await page.locator('#parts-live[data-capture]').waitFor();
                const response = JSON.parse((await frame.getAttribute('data-capture'))!);
                return { ok: true, ...response.result };
            } },
        });
        if (!opened.ok) throw new Error(opened.code);
        const words = opened.preview.words.text;
        expect(words).not.toContain('Excluded words');
        expect(words).toContain('Still typed');
        expect(words.indexOf('Still typed')).toBeLessThan(words.indexOf('Count'));
        const replay = await mountHostedHtml(page, buildArtifactHtmlDocumentV1(opened.preview.bundle), 'arranged-copy', '');
        await replay.locator('#entry').waitFor();
        expect(await replay.locator('[data-part]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-part'))))
            .toEqual(['text', 'count', 'extra']);

        await frame.evaluate(node => node.dispatchEvent(new CustomEvent('arrange', { detail: null })));
        await expect.poll(async () => (await currentParts())?.map((part: { id: string }) => part.id))
            .toEqual(['count', 'extra', 'secret', 'text']);
        expect(await live.locator('[data-part="secret"]').isVisible()).toBe(true);

        const revised = await mountHostedHtml(page, await buildHostedHtmlDocument(artifactHtmlBundleFromBodyV1(`
            <main><section data-part="count">Count</section><section data-part="extra">New part</section>
            <section data-part="secret">Excluded words</section><section data-part="text">Text</section></main>
        `), { identity, frameOrigin: 'null', hostOrigin: 'null' }, { visualSnapshotCapture: true }), 'revised-parts', 'allow-scripts');
        const revisedFrame = page.locator('#revised-parts[data-ready]');
        await revisedFrame.evaluate((node, detail) => node.dispatchEvent(new CustomEvent('arrange', { detail })), arrangement);
        await expect.poll(() => revised.locator('[data-part]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-part'))))
            .toEqual(['text', 'count', 'extra', 'secret']);
        expect(await revised.locator('[data-part="secret"]').isVisible()).toBe(false);

        const unmarked = await mountHostedHtml(page, await buildHostedHtmlDocument(artifactHtmlBundleFromBodyV1('<p>Unmarked</p>'),
            { identity, frameOrigin: 'null', hostOrigin: 'null' }, { visualSnapshotCapture: true }), 'no-parts', 'allow-scripts');
        await unmarked.getByText('Unmarked').waitFor();
        const plainFrame = page.locator('#no-parts[data-ready]');
        await plainFrame.evaluate(node => node.dispatchEvent(new CustomEvent('arrange', { detail: null })));
        await expect.poll(() => plainFrame.getAttribute('data-parts')).toBe('null');
    } finally {
        await browser.close();
    }
});
