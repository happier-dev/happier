import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspaceHistoryBrowser } from '@/dev/testkit/render/buildWorkspaceHistoryBrowser.mjs';
import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { createWorkspaceBrowserServer } from '@/dev/testkit/render/workspaceBrowserServer';
import { workflowRouteStartupBrowserOptions } from '@/dev/testkit/render/workflowRouteStartupBrowserOptions';

/**
 * Delta check 37 (cut 77b): opened cold, a task's detail first painted "This source's detail view is unavailable", then
 * a four-row Notes placeholder that collapsed about a second later, moving "Add a blocker" 219 px under the pointer (the
 * 1-in-12 swallowed press). This opens the real story with the real Notes body while its source read lands late, and
 * samples every frame from first paint to settled.
 */
let script: string;
const server = createWorkspaceBrowserServer(() => script);
let origin: string;
beforeAll(async () => {
  // The real presentation host reaches the packaged plugin UI inventory; its bundles stay behind the asset boundary.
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
    entryFile: 'sources/dev/testkit/render/triageColdDetailBrowser.tsx',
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
    throw new Error('Missing cold detail browser listener');
  origin = `http://127.0.0.1:${address.port}`;
}, 600_000);
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

it('keeps Add a blocker still and never says the detail is unavailable while a cold task detail settles', async () => {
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
    // Sample from the frame the detail mounts in: the Add row's top and whether any frame said "unavailable".
    await page.evaluate(() => {
      const samples: Array<{
        top: number | null;
        unavailable: boolean;
        reading: boolean;
      }> = [];
      Reflect.set(globalThis, 'coldDetailSamples', samples);
      const sample = () => {
        const row = document.querySelector('[data-testid="rel.addRow"]');
        const text = document.body.textContent ?? '';
        samples.push({
          top: row === null ? null : row.getBoundingClientRect().top,
          unavailable: /unavailable|couldn.t open/i.test(text),
          reading: text.includes('Reading task'),
        });
        if (samples.length < 400) requestAnimationFrame(sample);
      };
      (
        Reflect.get(globalThis, 'triageColdDetailBrowser') as { mount(): void }
      ).mount();
      requestAnimationFrame(sample);
    });
    await page.getByText('Add notes…').waitFor({ timeout: 10_000 });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const samples = await page.evaluate(
      () =>
        Reflect.get(globalThis, 'coldDetailSamples') as Array<{
          top: number | null;
          unavailable: boolean;
          reading: boolean;
        }>,
    );
    const tops = samples
      .map((sample) => sample.top)
      .filter((top): top is number => top !== null);
    // The read really landed late: some frames drew the reading state before the settled notes.
    expect(samples.some((sample) => sample.reading)).toBe(true);
    expect(samples.filter((sample) => sample.unavailable)).toEqual([]);
    expect(tops.length).toBeGreaterThan(0);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(3);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
