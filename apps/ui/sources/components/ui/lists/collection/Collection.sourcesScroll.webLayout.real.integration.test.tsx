import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { workflowRouteStartupBrowserBuildTimeoutMs } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

let script = '';
let origin = '';
let browser: Browser | undefined;
const server = createWorkspaceBrowserServer(() => script);

beforeAll(async () => {
    script = await buildWorkspaceHistoryBrowser({
        entryFile: 'sources/components/ui/lists/collection/Collection.sourcesScroll.browserFixture.tsx',
        lazy: false,
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Sources browser fixture did not bind');
    origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
}, workflowRouteStartupBrowserBuildTimeoutMs);

afterAll(async () => {
    await browser?.close();
    if (server.listening) await new Promise<void>((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve()));
});

function row(page: Page, key: string) {
    return page.getByTestId(`sources:row:${key}`);
}

async function settleLayout(page: Page) {
    await page.evaluate(async () => {
        await document.fonts.ready;
        // Let RNW's ResizeObservers deliver the viewport and row measurements.
        for (let frame = 0; frame < 5; frame++) await new Promise(requestAnimationFrame);
    });
}

async function withSources(height: number, initialSource: string, verify: (page: Page) => Promise<void>) {
    if (!browser) throw new Error('Missing fixture browser');
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
        await page.goto(origin);
        await page.addScriptTag({ url: `${origin}/bundle.js` });
        await page.evaluate(value => {
            const mount = Reflect.get(globalThis, 'mountSources') as (arg: typeof value) => void;
            mount(value);
        }, { height, initialSource });
        await row(page, 'registry:new').waitFor();
        expect(await page.locator('[data-testid^="sources:row:source-"]').count()).toBe(0);
        await page.getByRole('button', { name: 'Deliver registry sources' }).click();
        const detail = page.getByTestId('sources:detail-selection');
        await detail.waitFor();
        expect(await detail.textContent()).toBe(initialSource);
        await settleLayout(page);
        await verify(page);
        expect(errors).toEqual([]);
    } finally {
        await page.close();
    }
}

function geometry(page: Page, key: string) {
    return row(page, key).evaluate(target => {
        let scroller = target.parentElement;
        while (scroller !== null && getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement;
        if (scroller === null) throw new Error('Expected the row to be in the split column scroller');
        const viewport = scroller.getBoundingClientRect();
        const bounds = target.getBoundingClientRect();
        return {
            top: viewport.top, bottom: viewport.bottom, left: viewport.left, right: viewport.right,
            height: scroller.clientHeight, contentHeight: scroller.scrollHeight, offset: scroller.scrollTop,
            rowTop: bounds.top, rowBottom: bounds.bottom,
        };
    });
}

it.each([{ height: 900, overflows: false }, { height: 733, overflows: true }, { height: 360, overflows: true }])(
    'keeps New registry at the top after ten sources arrive in a $height px column',
    async ({ height, overflows }) => withSources(height, 'source-0', async page => {
        const first = await geometry(page, 'registry:new');
        const detail = await page.getByTestId('sources:detail-pane').boundingBox();
        expect(detail?.x).toBeGreaterThanOrEqual(first.right);
        expect(first.contentHeight > first.height).toBe(overflows);
        expect(first.rowTop).toBeGreaterThanOrEqual(first.top);
        expect(first.rowBottom).toBeLessThanOrEqual(first.bottom);
        expect(first.offset).toBe(0);
    }),
);

it('reveals a default selection below the initial viewport', async () => {
    await withSources(360, 'source-8', async page => {
        const selected = await geometry(page, 'source-8');
        expect(selected.offset).toBeGreaterThan(0);
        expect(selected.rowTop).toBeGreaterThanOrEqual(selected.top);
        expect(selected.rowBottom).toBeLessThanOrEqual(selected.bottom);
    });
});

it('preserves the wheel offset when opening a row that is already visible', async () => {
    await withSources(360, 'source-0', async page => {
        const first = await geometry(page, 'registry:new');
        await page.mouse.move((first.left + first.right) / 2, (first.top + first.bottom) / 2);
        await page.mouse.wheel(0, 120);
        await settleLayout(page);
        const before = await geometry(page, 'source-3');
        expect(before.offset).toBeGreaterThan(0);
        expect(before.rowTop).toBeGreaterThanOrEqual(before.top);
        expect(before.rowBottom).toBeLessThanOrEqual(before.bottom);
        await row(page, 'source-3').click();
        expect(await page.getByTestId('sources:detail-selection').textContent()).toBe('source-3');
        await settleLayout(page);
        expect((await geometry(page, 'source-3')).offset).toBe(before.offset);
    });
});
