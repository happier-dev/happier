import { chromium, type Page } from 'playwright';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { LAUNCH_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { workflowRouteStartupBrowserOptions } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../../../../../packages/tests/src/testkit/uiE2e/browserDiagnostics';

let script: string;
let origin: string;
const server = createWorkspaceBrowserServer(() => script);
beforeAll(async () => {
    script = await buildWorkspaceHistoryBrowser({ entryFile: 'sources/dev/testkit/render/workflowLibraryBrowserApp.tsx', lazy: false,
        // The editor graph includes unselected CLI acquisition. Reuse its existing Node IO boundaries.
        boundaryModules: workflowRouteStartupBrowserOptions.boundaryModules, boundaryFiles: {
        // This journey exercises the real dialog/focus/portal owner, unlike the guard fixture.
        'sources/modal/index.ts': 'sources/modal/index.ts',
    } });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Library browser HTTP boundary unavailable');
    origin = `http://127.0.0.1:${address.port}`;
}, 1_200_000);
afterAll(async () => { if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });
type Harness = { libraryHttpTrace: string[]; libraryHarness: { mount(phone: boolean, theme: 'light' | 'dark', singleDefinition?: boolean, surface?: 'library' | 'artifacts', shell?: 'home' | 'destination', columnVisible?: boolean): Promise<void>; settleDeletion(success: boolean): void; deletionPending(): boolean; switchAccount(): Promise<void>; reactivateRuntime(): void } };

function workflowCollectionRow(row: ReturnType<Page['getByTestId']>) {
    return row.locator('xpath=ancestor-or-self::*[@role="row"][1]');
}

async function openWorkflowRowMenu(page: Page, row: ReturnType<Page['getByTestId']>) {
    if (await page.evaluate(() => matchMedia('(hover: hover)').matches)) await row.hover();
    await workflowCollectionRow(row).getByRole('button', { name: 'Workflow options', exact: true }).click();
}

async function settleDeletion(page: Page, success: boolean) {
    // UI busy precedes transport admission; acknowledge only the real delayed DELETE request.
    await expect.poll(() => page.evaluate(() => {
        const harness = window as unknown as Harness;
        return harness.libraryHarness.deletionPending() ? 'admitted' : harness.libraryHttpTrace.join('\n');
    })).toBe('admitted');
    await page.evaluate(value => (window as unknown as Harness).libraryHarness.settleDeletion(value), success);
}

describe('real workspace workflow library row actions (DESIGN12)', () => {
    it.each([[1440, false, false], [390, false, false], [1440, true, false], [390, true, false],
        [1440, false, true], [390, false, true], [1440, true, true], [390, true, true]] as const)
    ('projects editor-menu Delete pending, receipt and surviving focus at %i px (last=%s, cold=%s)', async (width, last, cold) => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        let diagnostics = () => '';
        try {
            const page = await browser.newPage({ hasTouch: width === 390, viewport: { width, height: width === 390 ? 844 : 1000 } });
            diagnostics = collectBrowserDiagnostics({ page });
            await page.goto(`${origin}/workflows${cold ? '/10000000-0000-4000-8000-000000000001' : ''}`);
            await page.addScriptTag({ url: `${origin}/bundle.js` });
            await page.evaluate(({ width, last }) => (window as unknown as Harness).libraryHarness.mount(width === 390, 'light', last), { width, last });
            if (!cold) await page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001').click();
            await page.getByTestId(width === 390 ? 'page-header-actions.trigger' : 'workflow-editor-menu.trigger').click();
            await page.getByTestId('workflow-editor-menu-delete').click();
            await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
            await page.getByTestId('workflow-editor-deleting').waitFor();
            expect(await page.getByTestId('workflows-home:deleted').count()).toBe(0);
            if (cold) {
                const trace = await page.evaluate(() => (window as unknown as Harness).libraryHttpTrace);
                expect(trace).toContain('GET /v1/artifacts/10000000-0000-4000-8000-000000000001');
                const listReads = trace.filter(line => line === 'GET /v1/artifacts' || line.startsWith('GET /v1/artifacts?'));
                // The editor's launch profile picker may read its own kind, without listing the account's workflows.
                for (const read of listReads) {
                    const url = new URL(read.slice('GET '.length), origin);
                    expect(url.searchParams.get('kinds')).toBe(JSON.stringify([LAUNCH_PROFILE_ARTIFACT_KIND_V1]));
                }
            }
            await settleDeletion(page, true);
            await page.getByTestId('workflows-home:deleted').waitFor();
            expect(await page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001').count()).toBe(0);
            const target = last ? page.getByTestId('workflows-home:new') : page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000002');
            await expect.poll(() => target.evaluate(node => node.contains(document.activeElement))).toBe(true);
            console.log('editor-menu Delete outcome', { width, last, cold, focus: await page.evaluate(() => document.activeElement?.getAttribute('data-testid')) });
        } catch (error) { throw appendBrowserDiagnostics(error, diagnostics()); }
        finally { await browser.close(); }
    }, 180_000);
    it.each([[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']] as const)
    ('keeps the related Artifacts List on its page edge at %i px in %s', async (width, theme) => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        try {
            const page = await browser.newPage({ hasTouch: width === 390, viewport: { width, height: width === 390 ? 844 : 1000 } });
            await page.goto(`${origin}/artifacts`);
            await page.addScriptTag({ url: `${origin}/bundle.js` });
            await page.evaluate(({ width, theme }) => (window as unknown as Harness).libraryHarness.mount(width === 390, theme, false, 'artifacts'), { width, theme });
            const row = page.getByTestId('artifacts:row:layout-note');
            await row.waitFor();
            await page.evaluate(() => document.fonts.ready);
            const geometry = async () => ({
                mark: (await row.locator('svg').first().boundingBox())!,
                title: await page.getByTestId('artifacts:header').getByText('Artifacts', { exact: true }).evaluate(node => {
                    const range = document.createRange(); range.selectNodeContents(node);
                    return range.getBoundingClientRect().left;
                }),
            });
            const artifactDir = process.env.HAPPIER_DESIGN12_CAPTURE_DIR;
            if (artifactDir) {
                await mkdir(artifactDir, { recursive: true });
                await page.screenshot({ path: path.join(artifactDir, `collection-artifacts-${process.env.HAPPIER_DESIGN12_CAPTURE_PHASE ?? 'after'}-${width}-${theme}.png`) });
            }
            console.log('Artifacts List page-edge geometry', width, theme, await geometry());
            await expect.poll(async () => { const rect = await geometry(); return Math.abs(rect.mark.x - rect.title); }).toBeLessThanOrEqual(1);
        } finally { await browser.close(); }
    }, 180_000);
    it.each(['pending', 'receipt', 'pending after runtime reactivation'] as const)('retires deletion %s without stealing focus when a kept Library changes Account', async (phase) => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        try {
            const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
            await page.goto(`${origin}/workflows`);
            await page.addScriptTag({ url: `${origin}/bundle.js` });
            await page.evaluate(() => (window as unknown as Harness).libraryHarness.mount(false, 'light'));
            const row = page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001');
            await row.waitFor();
            if (phase === 'pending after runtime reactivation') {
                await page.evaluate(() => (window as unknown as Harness).libraryHarness.reactivateRuntime());
            }
            await openWorkflowRowMenu(page, row);
            await page.getByRole('button', { name: 'Delete', exact: true }).click();
            await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
            await expect.poll(() => row.getAttribute('aria-busy')).toBe('true');
            await expect.poll(() => page.evaluate(() => {
                const harness = window as unknown as Harness;
                return harness.libraryHarness.deletionPending() ? 'admitted' : harness.libraryHttpTrace.join('\n');
            })).toBe('admitted');
            if (phase === 'receipt') {
                await settleDeletion(page, true);
                await page.getByTestId('workflows-home:deleted').waitFor();
            }
            const creation = page.getByRole('button', { name: 'New workflow', exact: true });
            await creation.focus();
            await page.evaluate(() => (window as unknown as Harness).libraryHarness.switchAccount());
            await page.getByText('Account B neighbor', { exact: true }).waitFor();
            expect(await page.getByTestId('workflows-home:deleted').count()).toBe(0);
            if (phase !== 'receipt') {
                await expect.poll(() => row.getAttribute('aria-busy')).not.toBe('true');
                await settleDeletion(page, false);
                expect(await page.getByRole('dialog').count()).toBe(0);
            }
            await expect.poll(() => creation.evaluate(node => node.contains(document.activeElement))).toBe(true);
        } finally { await browser.close(); }
    }, 180_000);
    it.each([390, 1440])('focuses the library creation action after deleting the last visible workflow at %i px', async width => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        let diagnostics = () => '';
        try {
            const page = await browser.newPage({ hasTouch: width === 390, viewport: { width, height: 844 } });
            diagnostics = collectBrowserDiagnostics({ page });
            await page.goto(`${origin}/workflows`);
            await page.addScriptTag({ url: `${origin}/bundle.js` });
            await page.evaluate(width => (window as unknown as Harness).libraryHarness.mount(width === 390, 'light', true, 'library', 'destination', false), width);
            const row = page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001');
            await row.waitFor().catch(async error => {
                console.log('Library focus browser state', await page.evaluate(() => ({
                    text: document.body.innerText, trace: (window as unknown as Harness).libraryHttpTrace,
                })));
                throw error;
            });
            await openWorkflowRowMenu(page, row);
            await page.getByRole('button', { name: 'Delete', exact: true }).click();
            await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
            await expect.poll(() => row.getAttribute('aria-busy')).toBe('true');
            await settleDeletion(page, true);
            await expect.poll(() => row.count()).toBe(0);
            const captureDir = path.resolve('../../.happier/qa/fin-parity-fix');
            await mkdir(captureDir, { recursive: true });
            await page.getByTestId('workflows-column').first().screenshot({ path: path.join(captureDir, `deletion-focus-${width}-${Date.now()}.png`) });
            console.log('last workflow deletion focus', { width, focus: await page.evaluate(() => document.activeElement?.getAttribute('data-testid')) });
            await expect.poll(() => page.getByTestId('workflows-home:new').evaluate(node => node.contains(document.activeElement))).toBe(true);
        } catch (error) { throw appendBrowserDiagnostics(error, diagnostics()); }
        finally { await browser.close(); }
    }, 180_000);
    it('keeps Needs you on the phone row\'s own line, beside its one overflow column', async () => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        try {
            const page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } });
            await page.goto(`${origin}/workflows`);
            await page.addScriptTag({ url: `${origin}/bundle.js` });
            await page.evaluate(() => (window as unknown as Harness).libraryHarness.mount(true, 'light'));
            const row = page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001');
            const needsYou = page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001:state');
            await needsYou.getByText('Needs you', { exact: true }).waitFor();
            // The shared adaptive owner commits after its platform layout measurement.
            await expect.poll(async () => (await row.boundingBox())!.width).toBeGreaterThan(250);
            const primaryRect = await row.boundingBox();
            const accessoryRect = await needsYou.boundingBox();
            // Like the Sessions list on a phone (lab `convo-N6b`): the state word stays inside the row, nothing wraps beneath it.
            expect(accessoryRect!.y + accessoryRect!.height).toBeLessThanOrEqual(primaryRect!.y + primaryRect!.height);
            const plainRow = await page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000002').boundingBox();
            const plainOverflow = await page.getByRole('button', { name: 'Workflow options', exact: true }).nth(1).boundingBox();
            const overflowCenter = plainOverflow!.y + plainOverflow!.height / 2;
            expect(overflowCenter).toBeGreaterThanOrEqual(plainRow!.y);
            expect(overflowCenter).toBeLessThanOrEqual(plainRow!.y + plainRow!.height);
        } finally { await browser.close(); }
    }, 180_000);
    it('returns focus to the row after cancelling deletion', async () => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        try {
            const page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } });
            await page.goto(`${origin}/workflows`);
            await page.addScriptTag({ url: `${origin}/bundle.js` });
            await page.evaluate(() => (window as unknown as Harness).libraryHarness.mount(true, 'light'));
            const row = page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001');
            await row.waitFor();
            await openWorkflowRowMenu(page, row);
            await page.getByRole('button', { name: 'Delete', exact: true }).click();
            await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
            await expect.poll(() => page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001').evaluate(node => node.contains(document.activeElement))).toBe(true);
        } finally { await browser.close(); }
    }, 180_000);
    it('keeps the workflow and returns focus after a failed deletion is acknowledged', async () => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        try {
            const page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } });
            await page.goto(`${origin}/workflows`);
            await page.addScriptTag({ url: `${origin}/bundle.js` });
            await page.evaluate(() => (window as unknown as Harness).libraryHarness.mount(true, 'light'));
            const row = page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001');
            await row.waitFor();
            await openWorkflowRowMenu(page, row);
            await page.getByRole('button', { name: 'Delete', exact: true }).click();
            await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
            await expect.poll(() => row.getAttribute('aria-busy')).toBe('true');
            await settleDeletion(page, false);
            await page.getByRole('dialog').getByRole('button', { name: 'OK', exact: true }).click();
            await expect.poll(() => row.getAttribute('aria-busy')).not.toBe('true');
            await expect.poll(() => row.evaluate(node => node.contains(document.activeElement))).toBe(true);
            expect(await page.getByTestId('workflows-home:deleted').count()).toBe(0);
        } finally { await browser.close(); }
    }, 180_000);
    it.each([
        [1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark'],
    ] as const)('fits its menu, preserves destructive semantics and returns focus after deletion at %i px in %s', async (width, theme) => {
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        try {
                const page = await browser.newPage({ hasTouch: width === 390, viewport: { width, height: width === 390 ? 844 : 1000 } });
                await page.goto(`${origin}/workflows`);
                await page.addScriptTag({ url: `${origin}/bundle.js` });
                await page.evaluate(async ({ phone, theme }) => (window as unknown as Harness).libraryHarness.mount(phone, theme), { phone: width === 390, theme });
                const row = page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001');
                await row.waitFor();
                await page.evaluate(() => document.fonts.ready);
                const bootstrap = await page.evaluate(() => ({
                    rootHeight: document.getElementById('root')!.getBoundingClientRect().height,
                    regularFontReady: document.fonts.check('14px "Inter-Regular"'),
                    fontsLoaded: Array.from(document.fonts).filter(face => face.status === 'loaded').length,
                }));
                console.log('Library canonical bootstrap', { width, theme, ...bootstrap });
                expect(bootstrap.rootHeight).toBe(width === 390 ? 844 : 1000);
                expect(bootstrap.regularFontReady).toBe(true);
                if (width === 390) await expect.poll(async () => (await row.boundingBox())!.width).toBeGreaterThan(250);
                const artifactDir = process.env.HAPPIER_DESIGN12_CAPTURE_DIR;
                if (artifactDir) {
                    await mkdir(artifactDir, { recursive: true });
                    await page.screenshot({ path: path.join(artifactDir, `collection-${process.env.HAPPIER_DESIGN12_CAPTURE_PHASE ?? 'after'}-${width}-${theme}-page.png`) });
                }
                await openWorkflowRowMenu(page, row);
                const menu = page.locator('[id^="popover-"][data-testid^="popover-"]').filter({
                    has: page.getByRole('button', { name: 'Delete', exact: true }),
                });
                await menu.waitFor();
                await expect.poll(() => menu.evaluate(node => {
                    for (let current: Element | null = node; current; current = current.parentElement) {
                        if (Number(getComputedStyle(current).opacity) < 1) return false;
                    }
                    return true;
                })).toBe(true);
                if (artifactDir) {
                    await mkdir(artifactDir, { recursive: true });
                    await page.screenshot({ path: path.join(artifactDir, `collection-${process.env.HAPPIER_DESIGN12_CAPTURE_PHASE ?? 'after'}-${width}-${theme}.png`) });
                }
                const remove = menu.getByRole('button', { name: 'Delete', exact: true });
                // A finger gets the taller row; a mouse menu is compact.
                await expect.poll(async () => (await remove.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(width === 390 ? 36 : 30);
                const rect = await menu.boundingBox();
                expect(rect).not.toBeNull();
                expect(rect!.x).toBeGreaterThanOrEqual(0);
                expect(rect!.x + rect!.width).toBeLessThanOrEqual(width);
                const run = menu.getByRole('button', { name: 'Run now', exact: true });
                expect(await remove.getByText('Delete', { exact: true }).evaluate(node => getComputedStyle(node).color))
                    .not.toBe(await run.getByText('Run now', { exact: true }).evaluate(node => getComputedStyle(node).color));
                await remove.click();
                const dialog = page.getByRole('dialog');
                await dialog.waitFor();
                await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
                await expect.poll(() => row.getAttribute('aria-busy')).toBe('true');
                const pendingIndicator = workflowCollectionRow(row).getByRole('progressbar', { includeHidden: true });
                await pendingIndicator.waitFor();
                expect(await pendingIndicator.count()).toBe(1);
                expect((await pendingIndicator.boundingBox())!.width).toBeGreaterThan(0);
                if (artifactDir) await page.screenshot({ path: path.join(artifactDir, `collection-${process.env.HAPPIER_DESIGN12_CAPTURE_PHASE ?? 'after'}-${width}-${theme}-pending.png`) });
                await settleDeletion(page, true);
                await expect.poll(() => row.count()).toBe(0);
                await page.getByTestId('workflows-home:deleted').waitFor();
                const neighbor = page.getByTestId('workflows-home:row:10000000-0000-4000-8000-000000000002');
                await expect.poll(() => neighbor.evaluate(node => node.contains(document.activeElement))).toBe(true);
                if (artifactDir) await page.screenshot({ path: path.join(artifactDir, `collection-${process.env.HAPPIER_DESIGN12_CAPTURE_PHASE ?? 'after'}-${width}-${theme}-receipt.png`) });
                await openWorkflowRowMenu(page, neighbor);
                await page.getByRole('button', { name: 'Delete', exact: true }).click();
                await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
                await expect.poll(() => neighbor.getAttribute('aria-busy')).toBe('true');
                expect(await page.getByTestId('workflows-home:deleted').count()).toBe(0);
                await settleDeletion(page, true);
                await expect.poll(() => neighbor.count()).toBe(0);
                await page.getByTestId('workflows-home:deleted').waitFor();
                await expect.poll(() => page.getByTestId('workflows-home:new').evaluate(node => node.contains(document.activeElement))).toBe(true);
                await page.close();
        } finally { await browser.close(); }
    }, 180_000);
});
