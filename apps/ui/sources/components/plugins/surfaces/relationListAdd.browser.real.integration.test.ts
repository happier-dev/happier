import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { workflowRouteStartupBrowserOptions } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

/**
 * Delta check 34 (cut 74): after a fresh load, the first press on a task's "Add a blocker" opened nothing (3 of 3,
 * `aria-expanded` false for 6 s); the second press opened it. Its options are lazy (round-5 P2 #1): the first press must
 * open the picker at once, and the options are listed by that opening, not before it.
 */
let script: string;
const server = createWorkspaceBrowserServer(() => script);
let origin: string;
beforeAll(async () => {
  // The real menu host reaches the packaged plugin UI inventory; its bundles stay behind the existing asset boundary.
  const packagedAssets = await readFile(
    'sources/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts.js',
    'utf8',
  );
  const assetBoundaries = Object.fromEntries(
    Array.from(
      packagedAssets.matchAll(/require\("([^"]+\.bundle)"\)/g),
      (match) => [
        match[1],
        'sources/dev/testkit/render/widgetSnapshotPackagedAssetBoundary.ts',
      ],
    ),
  );
  script = await buildWorkspaceHistoryBrowser({
    entryFile: 'sources/dev/testkit/render/relationListAddBrowser.tsx',
    realExpoRouter: true,
    boundaryModules: {
      ...workflowRouteStartupBrowserOptions.boundaryModules,
      ...assetBoundaries,
      'expo-router':
        'sources/dev/testkit/render/workspaceHistoryBrowserBoundary.tsx',
    },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing relation list browser listener');
  origin = `http://127.0.0.1:${address.port}`;
}, 600_000);
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

it('opens the Add a blocker picker on the first press after a fresh load, while the detail still gets ready', async () => {
  const browser = await chromium.launch({
    executablePath: resolveChromiumExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors: string[] = [];
  page.on('pageerror', (error) =>
    errors.push(`${error.name}: ${error.message}`),
  );
  try {
    await page.goto(origin);
    await page.addScriptTag({ url: `${origin}/bundle.js` });
    await page.evaluate(() => {
      const harness = Reflect.get(globalThis, 'relationListAddBrowser') as {
        mount(): void;
      };
      harness.mount();
    });
    const add = page.getByTestId('rel.add');
    await add.waitFor();
    const readReads = () =>
      page.evaluate(() =>
        (
          Reflect.get(globalThis, 'relationListAddBrowser') as {
            readReads(): number;
          }
        ).readReads(),
      );
    expect(await readReads()).toBe(0);
    // A person presses as soon as the row draws; Playwright would otherwise wait for the control to enable.
    await add.click({ force: true });
        // It opens at once, saying it is still getting ready, without listing anything it cannot offer yet…
        await page.getByText('Loading…').waitFor({ timeout: 1_000 });
        expect(await add.getAttribute('aria-expanded')).toBe('true');
        // …and the options arrive in the same open picker once the detail is ready.
        await page.getByText('Fix WebKit totals').waitFor({ timeout: 5_000 });
        expect(await add.getAttribute('aria-expanded')).toBe('true');
        expect(await readReads()).toBeGreaterThan(0);
        expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
