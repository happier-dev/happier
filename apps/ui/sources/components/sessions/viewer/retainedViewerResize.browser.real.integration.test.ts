import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { workflowBrowserNodeBoundaryModules, workflowRouteStartupBrowserBuildTimeoutMs } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

let bundle: string;
let origin: string;
const server = createWorkspaceBrowserServer(() => bundle);

beforeAll(async () => {
    const assets = await readFile('sources/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts.js', 'utf8');
    const assetBoundaries = Object.fromEntries(Array.from(assets.matchAll(/require\("([^"]+\.bundle)"\)/g), ([, name]) => [
        name, 'sources/dev/testkit/render/widgetSnapshotPackagedAssetBoundary.ts',
    ]));
    bundle = await buildWorkspaceHistoryBrowser({
        entryFile: 'sources/dev/testkit/render/retainedViewerResizeBrowser.tsx',
        boundaryModules: { ...workflowBrowserNodeBoundaryModules, ...assetBoundaries },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing browser fixture listener');
    origin = `http://127.0.0.1:${address.port}`;
}, workflowRouteStartupBrowserBuildTimeoutMs);

afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

it.each(['controlling', 'watching'])('resizes a retained viewer by its corner while %s', async (mode) => {
    const browserServer = await chromium.launchServer({ executablePath: resolveChromiumExecutable() });
    try {
        const browser = await chromium.connect(browserServer.wsEndpoint());
        const page = await browser.newPage({ viewport: { width: 960, height: 760 } });
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(mode === 'watching' ? `${origin}/?watching` : origin);
        await page.addScriptTag({ url: `${origin}/bundle.js` });
        const picture = page.getByTestId('browser-presentation-portal-slot-viewer-picture');
        const grip = page.getByTestId('viewer-frame-grip');
        await page.waitForFunction(() => Array.isArray(Reflect.get(globalThis, 'retainedViewerGestures')));
        await grip.waitFor();
        await picture.waitFor();
        const before = await picture.boundingBox();
        const corner = await grip.boundingBox();
        if (!before || !corner) throw new Error('The retained picture or resize grip is missing');
        const x = corner.x + corner.width / 2;
        const y = corner.y + corner.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 64, y + 32, { steps: 4 });
        await page.mouse.up();
        const after = await picture.boundingBox();
        expect.soft(await page.evaluate(() => Reflect.get(globalThis, 'retainedViewerGestures'))).toEqual([]);
        expect(after?.width).toBeGreaterThan(before.width);
        if (mode === 'controlling' && after) {
            await page.mouse.click(after.x + after.width / 2, after.y + after.height / 2);
            expect(await page.evaluate(() => Reflect.get(globalThis, 'retainedViewerGestures'))).toEqual(['tap']);
        }
        expect(errors).toEqual([]);
    } finally {
        await browserServer.close();
    }
});
