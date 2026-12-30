import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { buildWebAppContentSecurityPolicy, WEB_APP_SANDBOX_PATH } from '@happier-dev/protocol/webAppCsp';
import { chromium, webkit } from 'playwright';
import { describe, expect, it } from 'vitest';

import { buildHostedHtmlDocument } from './buildHostedHtmlDocument';

const host = 'https://scheme.example.test';
const ink = { light: 'rgb(0, 0, 0)', dark: 'rgb(255, 255, 255)' } as const;

describe.each([{ name: 'Chromium', engine: chromium },
    { name: 'WebKit', engine: webkit }])('a hosted page in the light or dark of the App, in $name', ({ engine }) => {
    it.skipIf(!existsSync(engine.executablePath()))('shows text without a color for the App theme, not the system theme, and follows a switch', async () => {
        const browser = await engine.launch({ headless: true });
        try {
            // No emulated media: Playwright would force it on every frame and hide the frame's own scheme.
            const page = await browser.newPage({ colorScheme: null });
            const wrapper = await readFile(new URL('../../../../public/mcp-app-sandbox.html', import.meta.url), 'utf8');
            await page.route(host + '/**', route => {
                const pathname = new URL(route.request().url()).pathname;
                const html = pathname === WEB_APP_SANDBOX_PATH ? wrapper : '<!doctype html><title>App</title><body style="background:#111">';
                return route.fulfill({ contentType: 'text/html', body: html, headers: {
                    'Content-Security-Policy': buildWebAppContentSecurityPolicy({ html, pathname, documentPathname: pathname }).enforced,
                } });
            });
            await page.goto(host);
            const mount = async (id: string, body: string, scheme: 'light' | 'dark') => {
                const html = await buildHostedHtmlDocument(artifactHtmlBundleFromBodyV1(body));
                await page.evaluate(({ id, html, host, path, scheme }) => {
                    const frame = document.createElement('iframe');
                    frame.id = id;
                    frame.sandbox.add('allow-scripts');
                    frame.style.colorScheme = scheme;
                    frame.src = path + '#hostOrigin=' + encodeURIComponent(host);
                    addEventListener('message', event => {
                        if (event.source !== frame.contentWindow || event.data?.method !== 'ui/notifications/sandbox-proxy-ready') return;
                        frame.contentWindow?.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-resource-ready',
                            params: { mode: 'hosted-html', html, sandbox: 'allow-scripts' } }, '*');
                    });
                    document.body.append(frame);
                }, { id, html, host, path: WEB_APP_SANDBOX_PATH, scheme });
                return page.frameLocator('#' + id).frameLocator('iframe').locator('p');
            };
            const color = (text: Awaited<ReturnType<typeof mount>>) => text.evaluate(node => getComputedStyle(node).color);

            for (const scheme of ['light', 'dark'] as const) {
                const text = await mount(scheme, '<p>Text without a color</p>', scheme);
                await expect.poll(() => color(text)).toBe(ink[scheme]);
                const other = scheme === 'dark' ? 'light' : 'dark';
                await page.locator('#' + scheme).evaluate((frame, next) => { frame.style.colorScheme = next; }, other);
                await expect.poll(() => color(text)).toBe(ink[other]);
            }
            // A page with colors that says nothing about light and dark is a light page on white paper, in a dark App too.
            const light = await mount('light-page', '<style>i{background:teal}</style><p>Default ink</p><i>Bar</i>', 'dark');
            await expect.poll(() => color(light)).toBe(ink.light);
            const picture = (await page.locator('#light-page').screenshot()).toString('base64');
            const corner = await page.evaluate(async source => {
                const image = new Image();
                image.src = 'data:image/png;base64,' + source;
                await image.decode();
                const canvas = document.createElement('canvas');
                const context = canvas.getContext('2d')!;
                context.drawImage(image, 0, 0);
                return [...context.getImageData(image.width - 20, image.height - 20, 1, 1).data];
            }, picture);
            expect(corner).toEqual([255, 255, 255, 255]);
            // A page that gives both sets of colors gets the set and the paper of the App, never one of each.
            const both = await mount('both', `<style>:root{color-scheme:light dark}p{color:light-dark(rgb(1, 1, 1),rgb(250, 250, 250))}
                @media (prefers-color-scheme:dark){p{border-top:3px solid}}</style><p>Both</p>`, 'dark');
            await expect.poll(() => color(both)).toBe('rgb(250, 250, 250)');
            await expect.poll(() => both.evaluate(node => getComputedStyle(node).borderTopWidth)).toBe('3px');
            // The author's own choice stands.
            const own = await mount('own', '<style>:root{color-scheme:light}</style><p>Paper</p>', 'dark');
            await expect.poll(() => color(own)).toBe(ink.light);
        } finally { await browser.close(); }
    });
});
