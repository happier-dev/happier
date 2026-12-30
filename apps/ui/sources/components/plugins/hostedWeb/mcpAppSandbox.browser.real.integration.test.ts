import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { buildWebAppContentSecurityPolicy, WEB_APP_SANDBOX_PATH } from '@happier-dev/protocol/webAppCsp';

import { resolveMcpAppFrameCsp } from './mcpAppFramePresentation';

const host = 'https://host.example.test';
const connect = 'https://connect.example.test';
const resources = 'https://assets.example.test';
const undeclared = 'https://unlisted.example.test';
const viewHtml = `<!doctype html><main id="result">MCP App</main>
<script>
    const send = (method, id, params) => parent.postMessage({ jsonrpc: '2.0', method, id, params }, '*');
    addEventListener('message', (event) => {
        if (event.source === parent && event.data.id === 1) {
            send('ui/notifications/initialized');
            send('tools/call', 2, { name: 'allowed' });
        }
    });
    const nested = document.createElement('iframe');
    nested.srcdoc = '<script>parent.parent.postMessage({ jsonrpc:"2.0", method:"tools/call",id:9,params:{name:"nested"} },"*")<' + '/script>';
    document.body.append(nested);
    document.getElementById('result').dataset.popup = window.open('${connect}/popup', '_blank') === null ? 'blocked' : 'opened';
    const form = document.createElement('form');
    form.action = '${connect}/form';
    form.method = 'POST';
    document.body.append(form);
    form.submit();
    fetch('${connect}/data').then(() => document.getElementById('result').dataset.fetch = 'ok');
    fetch('${resources}/cross-grant').catch(() => undefined);
    fetch('${undeclared}/refused').catch(() => undefined);
    send('ui/initialize', 1);
</script>
<script src="${resources}/app.js"></script>`;

describe.each([{ name: 'Chromium', engine: chromium, available: true },
    { name: 'WebKit', engine: webkit, available: existsSync(webkit.executablePath()) }])('MCP Apps proxy in $name', ({ engine, available }) => {
    it.skipIf(!available)('runs trusted guest scripts in a same-host opaque URL frame under a strict parent', async () => {
        const browser = await engine.launch({ headless: true });
        try {
            const page = await browser.newPage();
            const sandbox = await readFile(new URL('../../../../public/mcp-app-sandbox.html', import.meta.url), 'utf8');
            await page.route('**/*', route => route.fulfill({ contentType: 'text/html',
                headers: { 'Content-Security-Policy': new URL(route.request().url()).pathname === '/mcp-app-sandbox.html'
                    ? "frame-ancestors 'self'" : "default-src 'none'; script-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'" },
                body: new URL(route.request().url()).pathname === '/mcp-app-sandbox.html' ? sandbox : '<!doctype html><title>Host</title>',
            }));
            await page.goto(host);
            await page.evaluate(({ host }) => {
                localStorage.setItem('host-secret', 'private');
                const frame = document.createElement('iframe');
                frame.sandbox = 'allow-scripts';
                frame.src = '/mcp-app-sandbox.html#hostOrigin=' + encodeURIComponent(host);
                addEventListener('message', event => {
                    if (event.source !== frame.contentWindow || event.origin !== 'null') return;
                    if (event.data?.method === 'ui/notifications/sandbox-proxy-ready') {
                        frame.contentWindow?.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-resource-ready',
                            params: { mode: 'hosted-html', sandbox: 'allow-scripts', html: `<script>
                                let storage = 'blocked'; try { storage = top.localStorage.getItem('host-secret'); } catch {}
                                parent.postMessage({ executed: true, storage }, '*');
                            <` + '/script>' } }, '*');
                    } else if (event.data?.executed) {
                        document.body.dataset.guest = event.data.storage;
                    }
                });
                document.body.append(frame);
            }, { host });
            await expect.poll(() => page.locator('body').getAttribute('data-guest')).toBe('blocked');
        } finally { await browser.close(); }
    });
    // Trusted plugin documents get only this outer policy; players such as asciinema compile WebAssembly.
    it.skipIf(!available)('lets a hosted plugin document compile WebAssembly while JavaScript eval stays refused', async () => {
        const browser = await engine.launch({ headless: true });
        try {
            const page = await browser.newPage();
            const sandbox = await readFile(new URL('../../../../public/mcp-app-sandbox.html', import.meta.url), 'utf8');
            await page.route('**/*', route => route.fulfill({ contentType: 'text/html',
                headers: { 'Content-Security-Policy': new URL(route.request().url()).pathname === '/mcp-app-sandbox.html'
                    ? "frame-ancestors 'self'" : "default-src 'none'; script-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'" },
                body: new URL(route.request().url()).pathname === '/mcp-app-sandbox.html' ? sandbox : '<!doctype html><title>Host</title>',
            }));
            await page.goto(host);
            await page.evaluate(({ host }) => {
                const frame = document.createElement('iframe');
                frame.sandbox = 'allow-scripts';
                frame.src = '/mcp-app-sandbox.html#hostOrigin=' + encodeURIComponent(host);
                addEventListener('message', event => {
                    if (event.source !== frame.contentWindow || event.origin !== 'null') return;
                    if (event.data?.method === 'ui/notifications/sandbox-proxy-ready') {
                        frame.contentWindow?.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-resource-ready',
                            params: { mode: 'hosted-html', sandbox: 'allow-scripts', html: `<script>
                                let evaluated = 'blocked'; try { evaluated = String(eval('1 + 1')); } catch {}
                                WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
                                    .then(() => 'compiled', () => 'blocked')
                                    .then(wasm => parent.postMessage({ wasm, evaluated }, '*'));
                            <` + '/script>' } }, '*');
                    } else if (event.data?.wasm) {
                        document.body.dataset.wasm = event.data.wasm;
                        document.body.dataset.evaluated = event.data.evaluated;
                    }
                });
                document.body.append(frame);
            }, { host });
            await expect.poll(() => page.locator('body').getAttribute('data-wasm')).toBe('compiled');
            expect(await page.locator('body').getAttribute('data-evaluated')).toBe('blocked');
        } finally { await browser.close(); }
    });
    it.skipIf(!available)('serves the live opaque view and refuses nested senders, undeclared egress, popups, forms, and replacement', async () => {
        const browser = await engine.launch({ headless: true });
        try {
            const page = await browser.newPage();
            const sandbox = await readFile(new URL('../../../../public/mcp-app-sandbox.html', import.meta.url), 'utf8');
            const paths: string[] = [];
            await page.route('**/*', async (route) => {
                const url = new URL(route.request().url());
                if (url.origin === host) {
                    const documentPathname = url.pathname;
                    const body = documentPathname === WEB_APP_SANDBOX_PATH ? sandbox : '<!doctype html><title>Host</title>';
                    await route.fulfill({ contentType: 'text/html', body, headers: { 'Content-Security-Policy':
                        buildWebAppContentSecurityPolicy({ html: body, pathname: documentPathname, documentPathname }).enforced } });
                } else {
                    paths.push(url.pathname);
                    await route.fulfill({
                        contentType: 'text/javascript',
                        headers: { 'Access-Control-Allow-Origin': '*' },
                        body: "document.getElementById('result').dataset.script = 'ok'",
                    });
                }
            });
            await page.goto(host);
            const { csp, policy } = resolveMcpAppFrameCsp({ connectDomains: [connect], resourceDomains: [resources] });
            await page.evaluate(({ host, html, csp, policy }) => {
                const frame = document.createElement('iframe');
                frame.setAttribute('sandbox', 'allow-scripts');
                frame.src = '/mcp-app-sandbox.html#hostOrigin=' + encodeURIComponent(host);
                const events: string[] = [];
                document.body.dataset.events = '';
                addEventListener('message', (event) => {
                    if (event.source !== frame.contentWindow || event.origin !== 'null') return;
                    const { method, params } = event.data;
                    if (method === 'ui/notifications/sandbox-proxy-ready') {
                        frame.contentWindow?.postMessage({
                            jsonrpc: '2.0', method: 'ui/notifications/sandbox-resource-ready',
                            params: { html, csp, _meta: { contentSecurityPolicy: policy } },
                        }, '*');
                    } else if (method === 'ui/initialize') {
                        frame.contentWindow?.postMessage({ jsonrpc: '2.0', id: 1, result: {} }, '*');
                    }
                    events.push(method === 'tools/call' ? params.name : method);
                    document.body.dataset.events = events.join(',');
                });
                document.body.append(frame);
            }, { host, html: viewHtml, csp, policy });
            const view = page.frameLocator('iframe').frameLocator('iframe').locator('#result');
            await view.waitFor();
            await expect.poll(() => view.getAttribute('data-fetch')).toBe('ok');
            await expect.poll(() => view.getAttribute('data-script')).toBe('ok');
            expect(await view.getAttribute('data-popup')).toBe('blocked');
            await expect.poll(() => page.locator('body').getAttribute('data-events')).toBe(
                'ui/notifications/sandbox-proxy-ready,ui/initialize,ui/notifications/initialized,allowed',
            );
            expect(paths.sort()).toEqual(['/app.js', '/data']);
            await view.evaluate(node => { node.ownerDocument.location!.href = 'https://unlisted.example.test/replacement'; });
            await expect.poll(() => page.locator('body').getAttribute('data-events')).toMatch(/sandbox-document-retired$/);
            expect(paths.sort()).toEqual(['/app.js', '/data']);
        } finally {
            await browser.close();
        }
    }, 30_000);
});
