import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium } from 'playwright';

import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { workflowRouteStartupBrowserBuildTimeoutMs } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

let script = '';
let origin = '';
const server = createWorkspaceBrowserServer(() => script);

beforeAll(async () => {
    script = await buildWorkspaceHistoryBrowser({
        entryFile: 'sources/dev/testkit/render/virtualizedListActivityBrowser.tsx',
        lazy: false,
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Sessions browser fixture did not bind');
    origin = `http://127.0.0.1:${address.port}`;
}, workflowRouteStartupBrowserBuildTimeoutMs);

afterAll(async () => {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

it('retains the docked Sessions offset and first visible row through Activity reveal', async () => {
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const page = await browser.newPage();
        await page.goto(origin);
        await page.addScriptTag({ url: `${origin}/bundle.js` });
        const list = page.getByTestId('docked-sessions');
        const readViewport = () => list.evaluate(node => {
            const viewport = node.getBoundingClientRect();
            const firstRow = [...node.querySelectorAll<HTMLElement>('[data-session-row]')]
                .map(row => ({ id: row.dataset.sessionRow, rect: row.getBoundingClientRect() }))
                .filter(row => row.rect.bottom > viewport.top && row.rect.top < viewport.bottom)
                .sort((left, right) => left.rect.top - right.rect.top)[0]?.id;
            return { offset: node.scrollTop, firstRow };
        });

        await expect.poll(readViewport).toEqual({ offset: 472, firstRow: 'Session 9' });
        const original = await list.elementHandle();
        await list.evaluate(node => node.scrollTo({ top: 772, behavior: 'instant' }));
        const before = { offset: 772, firstRow: 'Session 15' };
        await expect.poll(readViewport).toEqual(before);

        await page.getByRole('button', { name: 'Collapse' }).click();
        await list.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: 'Expand' }).click();
        await list.waitFor({ state: 'visible' });
        // Let Legend's reconnect effects and their next-frame writes run before reading the viewport.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

        expect(await list.evaluate((node, previous) => node === previous, original)).toBe(true);
        expect(await readViewport()).toEqual(before);
    } finally {
        await browser.close();
    }
}, 60_000);
