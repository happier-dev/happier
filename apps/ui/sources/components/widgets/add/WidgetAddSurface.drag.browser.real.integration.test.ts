import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { workflowBrowserNodeBoundaryModules, workflowRouteStartupBrowserBuildTimeoutMs } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

type Sheet = 'plain-sheet' | 'widget-sheet';
let script: string;
let origin: string;
const server = createWorkspaceBrowserServer(() => script);

beforeAll(async () => {
    script = await buildWorkspaceHistoryBrowser({
        entryFile: 'sources/components/widgets/add/WidgetAddSurface.drag.browser.tsx',
        lazy: true,
        boundaryModules: workflowBrowserNodeBoundaryModules,
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Sheet browser harness did not bind');
    origin = `http://127.0.0.1:${address.port}`;
}, workflowRouteStartupBrowserBuildTimeoutMs * 2);

afterAll(async () => {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    script = '';
});

async function open(page: Page, sheet: Sheet) {
    await page.goto(origin);
    await page.addScriptTag({ url: `${origin}/bundle.js` });
    await page.evaluate(sheet => {
        const { sheetDragHarness } = window as unknown as { sheetDragHarness: { mount(sheet: Sheet): void } };
        sheetDragHarness.mount(sheet);
    }, sheet);
}

it.each([
    ['plain-sheet', 'touch'],
    ['widget-sheet', 'touch'],
    ['widget-sheet', 'mouse'],
] as const)('drags %s closed on a phone viewport with %s', async (sheet, input) => {
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const page = await browser.newPage({
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: input === 'touch',
            reducedMotion: 'reduce',
        });
        await open(page, sheet);
        const grabber = page.getByTestId(sheet === 'plain-sheet' ? 'sheet.grabber' : 'widgets.sheet.grabber');
        if (input === 'touch') {
            await grabber.tap();
            expect(await page.getByTestId('closed').count()).toBe(0);
            // Observe the next real touch from the document so the probe cannot make the grabber a touch target.
            await grabber.evaluate(element => {
                document.addEventListener('touchstart', event => {
                    const hit = event.isTrusted && event.target instanceof Node && element.contains(event.target);
                    element.setAttribute('data-test-drag-touch-hit', String(hit));
                }, { capture: true, once: true, passive: true });
            });
        } else {
            await grabber.click({ trial: true });
        }
        const box = await grabber.boundingBox();
        if (!box) throw new Error('Missing grabber');
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        const cdp = await page.context().newCDPSession(page);
        if (input === 'touch') {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
            expect(await grabber.getAttribute('data-test-drag-touch-hit')).toBe('true');
        } else {
            await page.mouse.move(x, y);
            await page.mouse.down();
        }
        // Begin within the grabber, then move well beyond the dismissal threshold.
        for (const distance of [2, 6, 10, 14, ...Array.from({ length: 12 }, (_, i) => 590 * (i + 1) / 12)]) {
            if (input === 'touch') {
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + distance }] });
            } else {
                await page.mouse.move(x, y + distance);
            }
        }
        expect((await grabber.boundingBox())?.y).toBeGreaterThan(y + 300);
        if (input === 'touch') {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
            await page.mouse.up();
        }
        await page.getByTestId('closed').waitFor({ state: 'attached' });
    } finally {
        await browser.close();
    }
}, 30_000);
