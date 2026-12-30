import { chromium } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { workflowRouteStartupBrowserBuildTimeoutMs } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

let bundle = '';
let origin = '';
const server = createWorkspaceBrowserServer(() => bundle);

beforeAll(async () => {
    bundle = await buildWorkspaceHistoryBrowser({
        entryFile: 'sources/components/ui/panels/MultiPaneHost.drawerTouch.browser.tsx',
        boundaryModules: {
            './localeAssets.generated': 'sources/components/ui/panels/MultiPaneHost.drawerTouchAssets.browser.ts',
            './artifactReadOnlyViewerLoaders.generated.js': 'sources/components/ui/panels/MultiPaneHost.drawerTouchAssets.browser.ts',
        },
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Drawer browser fixture did not bind');
    origin = `http://127.0.0.1:${address.port}`;
}, workflowRouteStartupBrowserBuildTimeoutMs);

afterAll(async () => {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

it.each(['no-preference', 'reduce'] as const)('closes from the touch release position with motion preference %s', async reducedMotion => {
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 640 }, hasTouch: true, isMobile: true, reducedMotion });
        await page.goto(origin);
        await page.addScriptTag({ url: origin + '/bundle.js' });
        const drawer = page.getByTestId('multi-pane-main-column');
        const edge = drawer.getByTestId('multi-pane-main-underlay');
        await edge.waitFor();
        const open = await edge.boundingBox();
        if (!open) throw new Error('Open drawer is missing');
        const devtools = await page.context().newCDPSession(page);
        const point = { x: open.x + 45, y: open.y + 110 };
        await devtools.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        for (const distance of [25, 55, 85, 115, 145]) {
            await devtools.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, x: point.x + distance }] });
        }
        await expect.poll(async () => (await edge.boundingBox())?.x ?? 0).toBeGreaterThan(open.x + 110);
        const sample = await edge.evaluateHandle(element => {
            const drawer = element.closest('[data-testid="multi-pane-main-column"]')!;
            const slide = drawer.firstElementChild!;
            const result = new Promise<{ release: number; frames: { left: number; opacity: number }[] }>(resolve => {
                document.addEventListener('touchend', () => {
                    const release = element.getBoundingClientRect().left;
                    const frames: { left: number; opacity: number }[] = [];
                    const next = () => {
                        if (drawer.getBoundingClientRect().width === 0) { resolve({ release, frames }); return; }
                        const opacity = Number(getComputedStyle(slide).opacity);
                        if (opacity > 0) frames.push({ left: element.getBoundingClientRect().left, opacity });
                        requestAnimationFrame(next);
                    };
                    requestAnimationFrame(next);
                }, { capture: true, once: true });
            });
            return { result };
        });
        await devtools.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect.poll(async () => (await drawer.boundingBox())?.width ?? 0).toBe(0);
        const { release, frames } = await sample.evaluate(observation => observation.result);
        expect(frames.length).toBeGreaterThan(1);
        for (const [index, frame] of frames.entries()) {
            expect(frame.left).toBeGreaterThanOrEqual((frames[index - 1]?.left ?? release) - 1);
            if (reducedMotion === 'reduce') expect(frame.left).toBeCloseTo(release, 0);
        }
        expect(frames.at(-1)!.opacity).toBeLessThan(0.9);
        if (reducedMotion === 'no-preference') expect(frames.at(-1)!.left).toBeGreaterThan(release + 20);
    } finally { await browser.close(); }
});
