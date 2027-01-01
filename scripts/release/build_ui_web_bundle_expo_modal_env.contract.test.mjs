import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { resolveUiWebExportEnv } from '../pipeline/release/build-ui-web-bundle.mjs';
import { exportUiWebDist } from '../pipeline/release/lib/binary-release.mjs';

test('release UI web bundle export enables Expo Router web modal support', () => {
  const env = resolveUiWebExportEnv({ baseEnv: {}, channel: 'preview' });
  assert.equal(env.EXPO_UNSTABLE_WEB_MODAL, '1');
});

test('the release export reads the plugin pages its own preparation wrote', async t => {
  const repoRoot = await mkdtemp(path.join(tmpdir(), 'ui-web-release-inventory-'));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const expectedInventory = path.join(repoRoot, 'apps', 'ui', '.expo', 'hstack', 'plugin-ui-inputs', 'inventory.js');
  const outputDir = path.join(repoRoot, 'export');
  await exportUiWebDist({
    repoRoot,
    outputDir,
    env: resolveUiWebExportEnv({ baseEnv: {}, channel: 'preview' }),
    commandProbe: command => command === 'pnpm',
    // The preparation and Expo commands meet through a file in the release tree.
    runCommand: async (command, args, { env }) => {
      const inventory = env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY;
      assert.equal(inventory, expectedInventory);
      if (args[0] === 'apps/ui/scripts/ensureWorkspacePackagesBuilt.mjs') {
        await mkdir(path.dirname(inventory), { recursive: true });
        await writeFile(inventory, 'prepared plugin pages');
        return;
      }
      assert.equal(command, 'pnpm');
      assert.ok(args.includes('expo') && args.includes('export'));
      await mkdir(outputDir);
      await writeFile(path.join(outputDir, 'index.html'), await readFile(inventory, 'utf8'));
    },
  });
  assert.equal(await readFile(path.join(outputDir, 'index.html'), 'utf8'), 'prepared plugin pages');
});
