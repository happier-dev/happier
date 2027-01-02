import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { workflowBrowserNodeBoundaryModules } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

let script: string;
let origin: string;
let browser: Browser;
const server = createWorkspaceBrowserServer(() => script);
const PLUGIN_PAGES = 'sources/dev/testkit/mocks/bundledPluginUiAssets.ts';
beforeAll(async () => {
    script = await buildWorkspaceHistoryBrowser({ entryFile: 'sources/dev/testkit/render/workflowEditorDesignBrowserApp.tsx', lazy: false, boundaryModules: {
        ...workflowBrowserNodeBoundaryModules,
        // Packaged plugin pages are an asset boundary the editor doesn't draw.
        './generatedBundledPluginUiArtifacts': PLUGIN_PAGES, '@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts': PLUGIN_PAGES,
    } });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Editor browser harness did not bind');
    origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
}, 1_200_000);
afterAll(async () => {
    await browser?.close();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    script = '';
});

type State = 'release' | 'long-fields';
type View = 'flow' | 'steps' | 'sentence';
type Harness = { editorHarness: { mount: (phone: boolean, theme: 'light', state: State, view: View) => void; pin: () => void } };
const LAYER = 'workflow-editor-step-io';
const PANE = `${LAYER}-pane`;
const node = (id: string) => `workflow-editor-flow-node-${id}`;

async function open(page: Page, view: View = 'flow', phone = false, state: State = 'release') {
    await page.goto(`${origin}/workflows/new`);
    await page.addScriptTag({ url: `${origin}/bundle.js` });
    await page.evaluate(({ phone, view, state }) => (window as unknown as Harness).editorHarness.mount(phone, 'light', state, view), { phone, view, state });
}
async function withEditor(size: Readonly<{ width: number; height: number }>, run: (page: Page) => Promise<void>, view: View = 'flow', state: State = 'release') {
    const page = await browser.newPage({ viewport: size });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
        await open(page, view, size.width < 500, state);
        await run(page);
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}
const box = async (target: Locator) => {
    const found = await target.boundingBox();
    if (!found) throw new Error(`No box for ${target}`);
    return { left: found.x, right: found.x + found.width, top: found.y, bottom: found.y + found.height, width: found.width, height: found.height };
};
async function drag(page: Page, handle: Locator, by: Readonly<{ x?: number; y?: number }>) {
    const from = await box(handle);
    const [x, y] = [(from.left + from.right) / 2, (from.top + from.bottom) / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + (by.x ?? 0) / 2, y + (by.y ?? 0) / 2, { steps: 4 });
    await page.mouse.move(x + (by.x ?? 0), y + (by.y ?? 0), { steps: 4 });
    await page.mouse.up();
}
/** Opens a step from its card and waits until the pane stands on its settled box. */
async function openStep(page: Page, id: string) {
    await page.getByTestId(node(id)).first().click();
    await page.getByTestId(`${PANE}-resize-handle`).waitFor();
}
const prompt = (page: Page) => page.getByTestId('workflow-editor-step-io-step-prompt').locator('[contenteditable="true"], textarea').first();
/** What the prompt says, whether its field is being written in or stands at rest. */
const written = (page: Page) => page.getByTestId(PANE).evaluate(pane => [pane.textContent ?? '', ...[...pane.querySelectorAll('textarea')].map(field => field.value)].join('\n'));

describe('an open step over the lower part of the editor', () => {
    it('opens on the lower half, leaves the Canvas in use, and closes only when asked', async () => {
        await withEditor({ width: 1440, height: 900 }, async page => {
            await openStep(page, 'gather');
            const layer = await box(page.getByTestId(LAYER));
            const pane = await box(page.getByTestId(PANE));
            expect(pane.bottom).toBe(layer.bottom);
            expect(Math.abs(pane.height - layer.height / 2)).toBeLessThanOrEqual(1);
            expect(pane.width).toBeGreaterThan(layer.width - 40);

            // The zoom answers, and the drawing moves under the wheel and under a drag of its ground.
            await page.getByTestId('workflow-editor-flow-zoom-out').click();
            await expect.poll(() => page.getByTestId('workflow-editor-flow-zoom').innerText()).toBe('90%');
            const viewport = page.getByTestId('workflow-editor-flow-viewport');
            const scrolled = () => viewport.evaluate(element => element.scrollTop);
            const before = await scrolled();
            await page.mouse.move(layer.left + 60, layer.top + 150);
            await page.mouse.wheel(0, 240);
            await expect.poll(scrolled).toBeGreaterThan(before);
            const panned = await scrolled();
            await page.mouse.down();
            await page.mouse.move(layer.left + 60, layer.top + 220, { steps: 5 });
            await page.mouse.up();
            await expect.poll(scrolled).toBeLessThan(panned);
            await page.mouse.click(layer.left + 60, layer.top + 150);
            expect(await page.getByTestId(PANE).count()).toBe(1);

            await page.keyboard.press('Escape');
            await expect.poll(() => page.getByTestId(LAYER).count()).toBe(0);
        });
    });

    it('shows the pressed step in the same pane, in view and marked, with what was typed before kept', async () => {
        await withEditor({ width: 1440, height: 900 }, async page => {
            await openStep(page, 'gather');
            await prompt(page).click();
            await page.keyboard.press('Control+End');
            await page.keyboard.type(' Typed before the switch.');
            const pane = await box(page.getByTestId(PANE));
            await page.getByTestId(`${LAYER}-next`).click();
            await expect.poll(() => page.getByTestId(`${LAYER}-number`).innerText()).toBe('2');
            expect(await box(page.getByTestId(PANE))).toEqual(pane);

            // The last step stands below the pane's edge until it is the open one.
            for (let index = 0; index < 12 && !await page.getByTestId(`${LAYER}-next`).isDisabled(); index += 1) await page.getByTestId(`${LAYER}-next`).click();
            const last = page.getByTestId(node('announce')).first();
            await expect.poll(async () => (await box(last)).bottom).toBeLessThanOrEqual(pane.top);
            expect((await box(last)).top).toBeGreaterThanOrEqual((await box(page.getByTestId(LAYER))).top);

            await page.getByTestId(node('approve')).first().click();
            await expect.poll(() => page.getByTestId(`${LAYER}-name`).inputValue()).toBe('Approve the release');
            await page.getByTestId('workflow-editor-flow-viewport').evaluate(element => element.scrollTo(0, 0));
            await page.getByTestId(node('gather')).first().click();
            await expect.poll(() => written(page), { timeout: 10_000 }).toContain('Typed before the switch.');
        });
    });

    it('is sized by its top and side edges, with pointer and keys, and remembers it', async () => {
        await withEditor({ width: 1440, height: 900 }, async page => {
            await openStep(page, 'gather');
            const at = () => box(page.getByTestId(PANE));
            const [top, left, right] = ['handle', 'left', 'right'].map(edge => page.getByTestId(`${PANE}-resize-${edge}`)) as [Locator, Locator, Locator];
            const start = await at();
            await drag(page, top, { y: -90 });
            await expect.poll(async () => (await at()).height).toBe(start.height + 90);
            await drag(page, left, { x: 120 });
            await drag(page, right, { x: -200 });
            const sized = { left: start.left + 120, right: start.right - 200, height: start.height + 90 };
            await expect.poll(at).toMatchObject(sized);

            await top.focus();
            await page.keyboard.press('ArrowDown');
            await expect.poll(async () => (await at()).height).toBe(sized.height - 8);
            await left.focus();
            await page.keyboard.press('Shift+ArrowLeft');
            await expect.poll(async () => (await at()).left).toBe(sized.left - 32);

            // The whole editor, and back to the person's own size.
            const own = await at();
            const layer = await box(page.getByTestId(LAYER));
            await page.getByTestId(`${LAYER}-expand`).click();
            await expect.poll(at).toEqual(layer);
            await page.getByTestId(`${LAYER}-expand`).click();
            await expect.poll(at).toEqual(own);

            await open(page);
            await openStep(page, 'gather');
            expect(await at()).toEqual(own);
            await top.dblclick();
            await expect.poll(async () => (await at()).height).toBe(start.height);
            await left.dblclick();
            await right.dblclick();
            await expect.poll(at).toEqual(start);
        });
    });

    it('keeps a side edge where it is released in an editor that got narrower', async () => {
        await withEditor({ width: 1440, height: 900 }, async page => {
            await openStep(page, 'gather');
            const at = async () => { const { left, right } = await box(page.getByTestId(PANE)); return { left, right }; };
            const left = page.getByTestId(`${PANE}-resize-left`);
            await drag(page, left, { x: 300 });
            await drag(page, page.getByTestId(`${PANE}-resize-right`), { x: -300 });
            const wide = await at();

            // Both edges give way in the narrow window, and come back with the room: nobody dragged them.
            await page.setViewportSize({ width: 1024, height: 900 });
            await expect.poll(async () => (await at()).left).toBeLessThan(wide.left);
            await page.setViewportSize({ width: 1440, height: 900 });
            await expect.poll(at).toEqual(wide);

            await page.setViewportSize({ width: 1024, height: 900 });
            await expect.poll(async () => (await at()).left).toBeLessThan(wide.left);
            const narrow = await at();
            await drag(page, left, { x: -80 });
            await expect.poll(at).toEqual({ left: narrow.left - 80, right: narrow.right });
            await open(page);
            await openStep(page, 'gather');
            expect(await at()).toEqual({ left: narrow.left - 80, right: narrow.right });
        });
    });

    it('keeps an unfinished edit through a resize and Expand', async () => {
        await withEditor({ width: 1440, height: 900 }, async page => {
            await openStep(page, 'gather');
            await prompt(page).click();
            await page.keyboard.press('Control+End');
            await page.keyboard.type(' Still writing');
            await prompt(page).evaluate(element => { (window as unknown as { kept: Element }).kept = element; });
            await drag(page, page.getByTestId(`${PANE}-resize-handle`), { y: -60 });
            await page.getByTestId(`${LAYER}-expand`).click();
            expect(await written(page)).toContain('Still writing');
            // The field itself stays mounted, with its caret and its undo.
            expect(await prompt(page).evaluate(element => (window as unknown as { kept: Element }).kept === element)).toBe(true);
        });
    });

    it.each([[1440, 600], [1024, 768]])('keeps the step and room to work in a %s by %s window', async (width, height) => {
        await withEditor({ width, height }, async page => {
            await openStep(page, 'run-tests');
            const layer = await box(page.getByTestId(LAYER));
            const pane = await box(page.getByTestId(PANE));
            expect(pane.top - layer.top).toBeGreaterThanOrEqual(120);
            expect(pane.height).toBeGreaterThanOrEqual(240);
            // Clear of the pane, and of the zoom that floats above it.
            const zoom = await box(page.getByTestId('workflow-editor-flow-zoom-out'));
            await expect.poll(async () => (await box(page.getByTestId(node('run-tests')).first())).bottom).toBeLessThanOrEqual(zoom.top);
            expect((await box(page.getByTestId(node('run-tests')).first())).top).toBeGreaterThanOrEqual(layer.top);
        });
    });

    it('gives Settings the room first in a narrower pane, and a dragged column keeps its width', async () => {
        await withEditor({ width: 1440, height: 900 }, async page => {
            await openStep(page, 'read');
            const width = async (column: string) => (await box(page.getByTestId(`${LAYER}-${column}`))).width;
            await drag(page, page.getByTestId(`${PANE}-resize-left`), { x: (await box(page.getByTestId(PANE))).width - 1040 });
            await expect.poll(async () => (await box(page.getByTestId(PANE))).width).toBe(1040);
            await expect.poll(async () => await width('centre') / await width('output-pane')).toBeGreaterThan(1.9);
            expect(await width('centre')).toBeGreaterThan(1.9 * await width('input-pane'));

            await drag(page, page.getByTestId(`${LAYER}-output-pane-resize-left`), { x: -60 });
            const chosen = await width('output-pane');
            expect(chosen).toBeGreaterThan(300);
            await page.getByTestId(`${LAYER}-expand`).click();
            await expect.poll(() => width('output-pane')).toBe(chosen);
            await page.getByTestId(`${LAYER}-expand`).click();
            await expect.poll(() => width('output-pane')).toBe(chosen);
        }, 'flow', 'long-fields');
    });

    it.each([[1440, 900], [1024, 768]])('shows every field name whole in a %s by %s window', async (width, height) => {
        await withEditor({ width, height }, async page => {
            await openStep(page, 'read');
            const name = page.getByTestId(`${LAYER}-centre`).getByText('For Session Pull Request', { exact: true });
            await name.waitFor();
            expect(await name.evaluate(element => element.scrollHeight <= element.clientHeight + 1 && element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        }, 'flow', 'long-fields');
    });

    it('names every view of an output whole in the narrowest column', async () => {
        await withEditor({ width: 1024, height: 768 }, async page => {
            await page.evaluate(() => (window as unknown as Harness).editorHarness.pin());
            await openStep(page, 'read');
            const output = page.getByTestId(`${LAYER}-output-pane`);
            for (const view of ['Preview', 'Table', 'JSON', 'Schema']) {
                const name = output.getByText(view, { exact: true }).first();
                await name.waitFor();
                expect(await name.evaluate(element => element.scrollWidth <= element.clientWidth + 1), view).toBe(true);
                expect((await box(name)).right, view).toBeLessThanOrEqual((await box(output)).right);
            }
        }, 'flow', 'long-fields');
    });

    it('opens a trigger in the same place, one pane at a time', async () => {
        await withEditor({ width: 1440, height: 900 }, async page => {
            await openStep(page, 'gather');
            const step = await box(page.getByTestId(PANE));
            await page.locator('[data-testid^="workflow-editor-sentence-trigger:"][data-testid$="-detail"]').first().click();
            const trigger = page.locator('[data-testid^="workflow-editor-sentence-trigger:"][data-testid$="-step-io-pane"]');
            await trigger.waitFor();
            await expect.poll(() => page.getByTestId(LAYER).count()).toBe(0);
            await expect.poll(() => box(trigger)).toEqual(step);
            await page.getByTestId(node('gather')).first().click();
            await page.getByTestId(PANE).waitFor();
            await expect.poll(() => trigger.count()).toBe(0);
        });
    });

    it('uses the same pane from the List, whose opened step stays above it', async () => {
        await withEditor({ width: 1440, height: 900 }, async page => {
            await page.getByTestId('workflow-editor-step-gather-summary-prompt').first().click();
            await page.getByTestId('workflow-editor-step-gather-customize').first().click();
            await page.getByTestId(`${PANE}-resize-handle`).waitFor();
            const pane = await box(page.getByTestId(PANE));
            const layer = await box(page.getByTestId(LAYER));
            expect(Math.abs(pane.height - layer.height / 2)).toBeLessThanOrEqual(1);
            await expect.poll(async () => (await box(page.getByTestId('workflow-editor-step-gather-customize').first())).top).toBeLessThan(pane.top);
            await page.getByTestId('workflow-editor-step-changelog-write-summary-prompt').first().click();
            await expect.poll(() => page.getByTestId(`${LAYER}-number`).innerText()).toBe('2');
            expect(await box(page.getByTestId(PANE))).toEqual(pane);
        }, 'steps');
    });

    it('is a page of its own on a phone', async () => {
        await withEditor({ width: 390, height: 844 }, async page => {
            await page.getByTestId(node('gather')).first().click();
            await page.getByTestId(`${LAYER}-back-line`).waitFor();
            expect(await box(page.getByTestId(PANE))).toEqual(await box(page.getByTestId(LAYER)));
            expect(await page.getByTestId(`${PANE}-resize-handle`).count()).toBe(0);
            expect(await page.getByTestId(`${LAYER}-expand`).count()).toBe(0);
        });
    });
});
