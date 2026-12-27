import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { Server } from 'socket.io';

import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { workflowRouteStartupBrowserBuildTimeoutMs } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

let script = '';
let origin = '';
const server = createWorkspaceBrowserServer(() => script);
let updates: Server | undefined;

beforeAll(async () => {
    script = await buildWorkspaceHistoryBrowser({
        entryFile: 'sources/dev/testkit/render/sidebarSessionsActivityBrowser.tsx',
        lazy: false,
        boundaryModules: {
            'node:async_hooks': 'sources/dev/testkit/render/workflowRouteStartupNodeBoundary.ts',
        },
        boundaryFiles: {
            'sources/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts.js':
                'sources/dev/testkit/mocks/bundledPluginUiAssets.ts',
            'sources/text/localeAssets.generated.js': 'sources/dev/testkit/mocks/emptyLocaleAssets.ts',
        },
    });
    updates = new Server(server, { path: '/v1/updates' });
    updates.on('connection', socket => {
        socket.on('ping', acknowledge => acknowledge({ ok: true }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Sidebar browser fixture did not bind');
    origin = `http://127.0.0.1:${address.port}`;
}, workflowRouteStartupBrowserBuildTimeoutMs);

afterAll(async () => {
    await updates?.close();
});

it('reveals the docked Sessions list at the same offset and first visible Session', async () => {
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        const pageErrors: string[] = [];
        page.on('pageerror', error => pageErrors.push(error.message.slice(0, 300)));
        await page.goto(origin);
        await page.addScriptTag({ url: `${origin}/bundle.js` });
        await page.evaluate(() => (globalThis as typeof globalThis & {
            sidebarSessionsActivityBrowser: { mount(): Promise<void> };
        }).sidebarSessionsActivityBrowser.mount());

        const sidebar = page.getByTestId('navigation-sidebar');
        const activity = page.locator('html');
        const list = sidebar.locator('.legend-list-content-container').locator('..');
        const readViewport = () => list.evaluate(node => {
            const viewport = node.getBoundingClientRect();
            const rows = [...node.querySelectorAll<HTMLElement>('[data-testid^="session-list-item-session:"]')]
                .map(row => ({ id: row.dataset.testid, rect: row.getBoundingClientRect() }))
                .filter(row => row.rect.bottom > viewport.top && row.rect.top < viewport.bottom)
                .sort((left, right) => left.rect.top - right.rect.top)
                .map(row => row.id);
            return { offset: node.scrollTop, rows };
        });
        try {
            await list.waitFor({ state: 'visible' });
            await expect.poll(() => list.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(1372);
        } catch (error) {
            const rendered = await page.evaluate(() => ({
                activity: document.documentElement.dataset.sessionsActivity,
                request: document.documentElement.dataset.sessionListRequest,
                observation: (globalThis as typeof globalThis & {
                    sidebarSessionsActivityBrowser: { readListObservation(): unknown };
                }).sidebarSessionsActivityBrowser.readListObservation(),
                text: document.getElementById('root')?.textContent?.slice(0, 400),
                rowCount: document.querySelectorAll('[data-testid^="session-list-item-session:"]').length,
                viewport: Array.from(document.querySelectorAll('.legend-list-content-container'), node => ({
                    scrollHeight: node.parentElement?.scrollHeight,
                    clientHeight: node.parentElement?.clientHeight,
                })),
            }));
            throw new Error(JSON.stringify({ rendered, pageErrors, sockets: updates?.sockets.sockets.size }), { cause: error });
        }
        const original = await list.elementHandle();
        for (const offset of [1372, 450]) {
            await list.evaluate((node, top) => node.scrollTo({ top, behavior: 'instant' }), offset);
            await expect.poll(async () => {
                const { offset: current, rows } = await readViewport();
                return { offset: current, firstRow: rows[0] };
            }).toEqual({ offset, firstRow: expect.stringContaining('sidebar-') });
            const before = await readViewport();
            await page.getByRole('button', { name: 'Collapse', exact: true }).click();
            await sidebar.waitFor({ state: 'hidden' });
            await expect.poll(() => activity.getAttribute('data-sessions-activity')).toBe('disconnected');
            await page.getByRole('button', { name: 'Expand', exact: true }).click();
            await sidebar.waitFor({ state: 'visible' });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            expect(await list.evaluate((node, previous) => node === previous, original)).toBe(true);
            expect(await readViewport()).toEqual(before);
        }
    } finally {
        await browser.close();
    }
}, 60_000);
