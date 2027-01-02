import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { expect, it } from 'vitest';
import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { workflowRouteStartupBrowserOptions } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';
import type { mountUsageRecapStory } from '@/dev/testkit/render/usageRecapStoryBrowserApp';

const SLIDES = ['usage', 'streak', 'model', 'cache', 'rhythm', 'agentMix', 'work', 'night', 'parallel', 'coach'];
/** Optional: write every frame for a side-by-side with the design lab. */
const shots = process.env.HAPPIER_RECAP_STORY_SHOTS;

/** Text that spills out of the frame or into its footer, or whose box is shorter than its line (a cut "g" or "p"). */
const readClippedText = (page: Page) => page.evaluate(() => {
    const frame = document.querySelector('[data-testid="usage-recap-story-progress"]')!.parentElement!.parentElement!.getBoundingClientRect();
    const footer = document.querySelector('[data-testid="usage-recap-story-share"]')!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>('[data-testid="usage-recap-story-facts"] [dir="auto"]')].flatMap(node => {
        const box = node.getBoundingClientRect();
        const clipped = node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1
            || box.left < frame.left - 1 || box.right > frame.right + 1 || box.bottom > footer.top + 1;
        return clipped ? [{ text: node.textContent, width: box.width, height: box.height,
            scrollWidth: node.scrollWidth, scrollHeight: node.scrollHeight, bottom: box.bottom, footerTop: footer.top }] : [];
    });
});

it('plays full screen on a phone and as one card on a wide window, by key, tap and swipe, with nothing cut', async () => {
    const bundle = await buildWorkspaceHistoryBrowser({
        entryFile: 'sources/dev/testkit/render/usageRecapStoryBrowserApp.tsx',
        // The story's commands follow the real modal host; only the router stays a boundary.
        realExpoRouter: true,
        boundaryModules: {
            'expo-router': 'sources/dev/testkit/render/workspaceHistoryBrowserBoundary.tsx',
            ...workflowRouteStartupBrowserOptions.boundaryModules,
            './generatedBundledPluginUiArtifacts': 'sources/dev/testkit/mocks/bundledPluginUiAssets.ts',
        },
    });
    const server = createWorkspaceBrowserServer(() => bundle);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Recap story listener');
    const origin = `http://127.0.0.1:${address.port}`;
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        if (shots) await mkdir(shots, { recursive: true });
        for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }, { width: 844, height: 390 }, { width: 1440, height: 600 }]) {
            for (const theme of ['light', 'dark'] as const) {
                const page = await browser.newPage({ viewport, deviceScaleFactor: shots ? 2 : 1,
                    reducedMotion: viewport.height === 600 ? 'reduce' : 'no-preference' });
                const errors: string[] = [];
                page.on('pageerror', error => errors.push(error.message));
                await page.goto(origin);
                await page.addScriptTag({ url: `${origin}/bundle.js` });
                await page.evaluate(async chosen => {
                    const mount = Reflect.get(globalThis, 'mountUsageRecapStory') as typeof mountUsageRecapStory;
                    Reflect.set(globalThis, 'recapStory', await mount({ theme: chosen }));
                }, theme);
                const at = async (id: string) => {
                    await page.getByTestId(`usage-recap-story-slide-${id}`).waitFor({ timeout: 20_000 });
                    expect(await page.getByTestId('usage-recap-story-progress').getAttribute('aria-valuenow')).toBe(String(SLIDES.indexOf(id) + 1));
                };
                for (const [index, id] of SLIDES.entries()) {
                    if (index > 0) await page.keyboard.press('ArrowRight');
                    await at(id);
                    // With reduced motion a frame is complete the moment it is there.
                    if (viewport.height === 600) expect(await page.getByTestId('usage-recap-story-facts').evaluate(node => {
                        let opacity = 1;
                        for (let element: Element | null = node; element && element.getAttribute('data-testid') !== 'usage-recap-story'; element = element.parentElement) opacity *= Number(getComputedStyle(element).opacity);
                        return opacity;
                    })).toBe(1);
                    await page.waitForTimeout(shots ? 600 : 50);
                    if (shots) await page.screenshot({ path: path.join(shots, `${id}-${viewport.width}x${viewport.height}-${theme}.png`) });
                    expect(await readClippedText(page), `${id} at ${viewport.width}×${viewport.height} (${theme})`).toEqual([]);
                }
                if (viewport.width < 900) {
                    const root = (await page.getByTestId('usage-recap-story').boundingBox())!;
                    expect(root).toMatchObject({ x: 0, y: 0, ...viewport });
                }
                // Back by key, by the left tap zone and by a rightward drag; each turns exactly one page.
                await page.keyboard.press('ArrowLeft');
                await at('parallel');
                await page.getByTestId('usage-recap-story-back').click();
                await at('night');
                const zone = (await page.getByTestId('usage-recap-story-forward').boundingBox())!;
                const y = zone.y + zone.height / 2;
                const drag = async (from: number, to: number) => {
                    await page.mouse.move(from, y); await page.mouse.down();
                    await page.mouse.move((from + to) / 2, y, { steps: 4 }); await page.mouse.move(to, y, { steps: 4 });
                    await page.mouse.up();
                };
                await drag(zone.x + 10, zone.x + 150);
                await at('work');
                await drag(zone.x + 150, zone.x + 10);
                await at('night');
                for (const _ of SLIDES.slice(1, 8)) await page.keyboard.press('ArrowLeft');
                await at('usage');
                await page.keyboard.press('ArrowRight');
                await at('streak');
                // Enter on a focused control runs that control; it does not also turn the page.
                await page.getByTestId('usage-recap-activity-values-toggle').focus();
                await page.keyboard.press('Enter');
                await page.getByTestId('usage-recap-activity-values-header-1').waitFor({ timeout: 10_000 });
                if (shots) await page.screenshot({ path: path.join(shots, `values-${viewport.width}x${viewport.height}-${theme}.png`) });
                await at('streak');
                await page.keyboard.press('Escape');
                await page.getByTestId('usage-recap-story').waitFor({ state: 'detached', timeout: 10_000 });
                expect(await page.evaluate(() => (Reflect.get(globalThis, 'recapStory') as Awaited<ReturnType<typeof mountUsageRecapStory>>).readDismissals())).toBe(1);
                expect(errors).toEqual([]);
                await page.close();
            }
        }
    } finally {
        await browser.close();
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
}, 1_200_000);
