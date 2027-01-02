import { chromium } from 'playwright';
import { expect, it } from 'vitest';
import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { workflowRouteStartupBrowserOptions } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';
import type { mountUsageWorkAutopsy } from '@/dev/testkit/render/usageWorkAutopsyBrowserApp';

it('commits once when a displayed Session changes in the 240-Session Work fixture', async () => {
    const bundle = await buildWorkspaceHistoryBrowser({
        entryFile: 'sources/dev/testkit/render/usageWorkAutopsyBrowserApp.tsx',
        boundaryModules: {
            ...workflowRouteStartupBrowserOptions.boundaryModules,
            './generatedBundledPluginUiArtifacts': 'sources/dev/testkit/mocks/bundledPluginUiAssets.ts',
        },
    });
    const server = createWorkspaceBrowserServer(() => bundle);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing Work browser listener');
        const origin = `http://127.0.0.1:${address.port}`;
        const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
        try {
            const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
            const errors: string[] = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.goto(origin);
            await page.addScriptTag({ url: `${origin}/bundle.js` });
            await page.evaluate(() => {
                const mount = Reflect.get(globalThis, 'mountUsageWorkAutopsy') as typeof mountUsageWorkAutopsy;
                Reflect.set(globalThis, 'usageWorkAutopsy', mount());
            });
            const summary = page.getByTestId('qa-work-autopsy.summary');
            await summary.waitFor();
            expect(await summary.textContent()).toContain('initial-replay-autopsy');
            const counts = await page.evaluate(async () => {
                const autopsy = Reflect.get(globalThis, 'usageWorkAutopsy') as ReturnType<typeof mountUsageWorkAutopsy>;
                const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
                await frame();
                const baseline = autopsy.readCommits();
                for (let index = 0; index < 10; index += 1) {
                    autopsy.publishOffscreen(index);
                    await frame();
                }
                const offscreen = autopsy.readCommits() - baseline;
                const before = autopsy.readCommits();
                autopsy.publishDisplayed();
                await frame();
                return { offscreen, displayed: autopsy.readCommits() - before };
            });
            expect(errors).toEqual([]);
            expect(await summary.textContent()).toContain('updated-replay-autopsy');
            expect(counts).toEqual({ offscreen: 0, displayed: 1 });
        } finally {
            await browser.close();
        }
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
}, 1_200_000);
