import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Page } from 'playwright';

import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { workflowRouteStartupBrowserBuildTimeoutMs } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

let script = '';
let origin = '';
const server = createWorkspaceBrowserServer(() => script);

beforeAll(async () => {
    script = await buildWorkspaceHistoryBrowser({ entryFile: 'sources/dev/testkit/render/virtualizedListFocusedRowBrowser.tsx', lazy: false });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Focused row browser fixture did not bind');
    origin = `http://127.0.0.1:${address.port}`;
}, workflowRouteStartupBrowserBuildTimeoutMs);

afterAll(async () => {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

async function open() {
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    const page = await browser.newPage();
    await page.goto(origin);
    await page.addScriptTag({ url: `${origin}/bundle.js` });
    await page.getByLabel('Search rows').waitFor();
    await page.waitForTimeout(800);
    return { browser, page };
}

/** The mounted rows in DOM (reading and Tab) order, once the list's debounced DOM order pass has run. */
async function domOrder(page: Page) {
    await page.waitForTimeout(800);
    return page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-row]')].map(row => row.dataset.row!));
}

it('keeps a focused field in a list row through typing that changes the rows, every letter arriving', async () => {
    const { browser, page } = await open();
    try {
        const field = page.getByLabel('Search rows');
        await field.focus();
        const states: unknown[] = [];
        for (const letter of 'abc') {
            await page.keyboard.type(letter);
            // Each letter waits out the list's DOM order pass (500 ms after a position update), which used to move the
            // field's container and drop focus, so the next letter went to whatever had focus then.
            await page.waitForTimeout(700);
            states.push(await field.evaluate((input: HTMLInputElement) => [document.activeElement === input, input.value, input.selectionStart]));
        }
        expect(states).toEqual([[true, 'a', 1], [true, 'ab', 2], [true, 'abc', 3]]);
        // The field kept its place; the rows moved around it to the data's order.
        expect(await domOrder(page)).toEqual(['field', 'abcess', 'abcissa']);
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('abcess');
    } finally {
        await browser.close();
    }
}, 60_000);

it('orders the rows by the data when nothing in them holds focus', async () => {
    const { browser, page } = await open();
    try {
        await page.getByRole('button', { name: 'Reverse the rows' }).click();
        expect(await domOrder(page)).toEqual(['field', 'charlie', 'bravo', 'amber', 'able', 'abcissa', 'abcess', 'abbey', 'abacus']);
        await page.getByRole('button', { name: 'Reverse the rows' }).click();
        expect(await domOrder(page)).toEqual(['field', 'abacus', 'abbey', 'abcess', 'abcissa', 'able', 'amber', 'bravo', 'charlie']);
    } finally {
        await browser.close();
    }
}, 60_000);
