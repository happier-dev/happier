import { chromium, type Page } from 'playwright';
import { expect, it } from 'vitest';

import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { workflowBrowserNodeBoundaryModules, workflowRouteStartupBrowserBuildTimeoutMs } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';

async function afterLayout(page: Page) {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

it('keeps Navigate on the same turn while reading and shows new turns at the top without browser scroll anchoring', async () => {
    const script = await buildWorkspaceHistoryBrowser({
        entryFile: 'sources/dev/testkit/render/transcriptNavigationBrowser.tsx',
        boundaryModules: {
            ...workflowBrowserNodeBoundaryModules,
            './localeAssets.generated': 'sources/dev/testkit/mocks/emptyLocaleAssets.ts',
        },
    });
    const server = createWorkspaceBrowserServer(() => script);
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Navigate browser fixture did not bind');
        const origin = `http://127.0.0.1:${address.port}`;
        const page = await browser.newPage({ reducedMotion: 'reduce' });
        await page.goto(origin);
        // Safari 26 has no native scroll anchoring.
        await page.addStyleTag({ content: '* { overflow-anchor: none !important }' });
        await page.addScriptTag({ url: `${origin}/bundle.js` });
        const add = page.getByRole('button', { name: 'Add turn' });
        const first = page.getByTestId('navigate-entry:99');
        await first.waitFor();
        const scroller = await first.evaluateHandle(row => {
            for (let node = row.parentElement; node; node = node.parentElement) {
                if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
            }
            throw new Error('No scrollable Navigate list');
        });

        await add.click();
        await page.getByTestId('navigate-entry:100').waitFor();
        await afterLayout(page);
        expect(await scroller.evaluate(node => node.scrollTop)).toBe(0);

        // Just below the top the day heading is still in view; further down only turns are.
        for (const [scrollTop, turnCount] of [[5, 102], [1200, 103]]) {
            await scroller.evaluate((node, top) => { node.scrollTop = top; }, scrollTop);
            await afterLayout(page);
            const anchor = await scroller.evaluate(node => {
                const bounds = node.getBoundingClientRect();
                const row = Array.from(node.querySelectorAll('[data-testid^="navigate-entry:"]')).find(item => {
                    const rect = item.getBoundingClientRect();
                    return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
                });
                if (!row) throw new Error('No visible turn');
                return { id: row.getAttribute('data-testid')!, y: row.getBoundingClientRect().top };
            });
            await add.click();
            await page.locator(`aside[data-turn-count="${turnCount}"]`).waitFor();
            await afterLayout(page);
            const y = await page.getByTestId(anchor.id).evaluate(row => row.getBoundingClientRect().top);
            expect(Math.abs(y - anchor.y), `shift from scrollTop ${scrollTop}`).toBeLessThan(1);
        }
    } finally {
        await browser.close();
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    }
}, workflowRouteStartupBrowserBuildTimeoutMs);
