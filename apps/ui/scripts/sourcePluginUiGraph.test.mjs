import '../../../packages/cli-common/registerSourceRuntime.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readWorkspacePackages } from '../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { createTempFixture } from '../../stack/scripts/testkit/core/temp_fixture.mjs';
import { readSourcePluginUiBuildInputs, readSourcePluginUiBuildInputRecord, readSourcePluginUiInventoryInputs } from '../../stack/scripts/utils/fs/workspaceBuildInputs.mjs';

for (const inventory of [false, true]) {
  test(`export-only repairs invalidate failed plugin UI graphs (inventory=${inventory})`, async t => {
    const fixture = await createTempFixture(t, { prefix: 'happier-ui-export-repair-' });
    const write = async (path, value) => {
      await mkdir(dirname(fixture.path(path)), { recursive: true });
      await writeFile(fixture.path(path), typeof value === 'string' ? value : JSON.stringify(value));
    };
    await write('packages/plugins/fixture/package.json', {
      name: '@happier-dev/plugins-fixture',
      exports: { './happier-plugin-ui/panel': './src/panel.ts' },
    });
    await write('packages/plugins/fixture/src/panel.ts', 'export { value } from "@fixture/shared/ui";');
    await write('packages/shared/src/ui.ts', 'export const value = "repaired";');
    await write('packages/unrelated/package.json', { name: '@fixture/unrelated' });
    const manifestPath = 'packages/shared/package.json';
    const options = { repoDir: fixture.root, pluginDirectory: 'fixture', inventory };
    for (const exports of [{}, { './ui': './src/missing.ts' }]) {
      await write(manifestPath, { name: '@fixture/shared', exports });
      const files = await readSourcePluginUiBuildInputs(options);
      assert.ok(files.includes(manifestPath), 'failed resolution must observe the export map that can repair it');
      assert.equal(files.includes('packages/unrelated/package.json'), false, 'unconsumed packages are not inputs');
      const retainedInputs = await readSourcePluginUiBuildInputRecord({ repoDir: fixture.root, files });
      await write(manifestPath, { name: '@fixture/shared', exports: { './ui': './src/ui.ts' } });
      const repaired = await readSourcePluginUiBuildInputs({ ...options, retainedInputs });
      assert.ok(repaired.includes('packages/shared/src/ui.ts'), 'export repair must rediscover the real dependency despite retained inputs');
    }
  });
}

test('a failed screen graph keeps its repair inputs without acquiring its siblings’ sources', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-ui-inventory-graph-' });
  for (const [directory, source] of [
    ['healthy', 'export const value = 1;'],
    ['broken', 'export { value } from "./missing";'],
  ]) {
    await mkdir(fixture.path(`packages/plugins/${directory}/src`), { recursive: true });
    await writeFile(fixture.path(`packages/plugins/${directory}/package.json`), JSON.stringify({
      name: `@happier-dev/plugins-${directory}`,
      exports: { './happier-plugin-ui/panel': './src/panel.ts' },
    }));
    await writeFile(fixture.path(`packages/plugins/${directory}/src/panel.ts`), source);
  }
  const options = { repoDir: fixture.root, pluginDirectories: ['healthy', 'broken'],
    packages: await readWorkspacePackages(fixture.root) };
  const brokenPath = 'packages/plugins/broken/src/panel.ts';
  const healthyPath = 'packages/plugins/healthy/src/panel.ts';
  const result = await readSourcePluginUiInventoryInputs(options);
  assert.deepEqual([...result].filter(([, files]) => files.includes(healthyPath)).map(([id]) => id), ['healthy']);
  assert.deepEqual([...result].filter(([, files]) => files.includes(brokenPath)).map(([id]) => id), ['broken']);

  const repair = 'packages/plugins/broken/src/missing.ts';
  await writeFile(fixture.path(repair), 'export const value = 2;');
  const repaired = await readSourcePluginUiInventoryInputs(options);
  assert.deepEqual([...repaired].filter(([, files]) => files.includes(repair)).map(([id]) => id), ['broken']);
});

test('hosted HTML entry points and executable screens share an inventory scan', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-ui-hosted-inventory-graph-' });
  for (const [directory, name, source] of [
    ['hosted', 'index.html', '<!doctype html><title>Hosted screen</title>'],
    ['executable', 'panel.ts', 'export const value = 1;'],
  ]) {
    await mkdir(fixture.path(`packages/plugins/${directory}/src`), { recursive: true });
    await writeFile(fixture.path(`packages/plugins/${directory}/package.json`), JSON.stringify({
      name: `@happier-dev/plugins-${directory}`,
      exports: { './happier-plugin-ui/panel': `./src/${name}` },
    }));
    await writeFile(fixture.path(`packages/plugins/${directory}/src/${name}`), source);
  }
  const result = await readSourcePluginUiInventoryInputs({ repoDir: fixture.root,
    pluginDirectories: ['hosted', 'executable'], packages: await readWorkspacePackages(fixture.root) });
  assert.deepEqual([...result].filter(([, files]) => files.includes('packages/plugins/hosted/src/index.html')).map(([id]) => id), ['hosted']);
  assert.deepEqual([...result].filter(([, files]) => files.includes('packages/plugins/executable/src/panel.ts')).map(([id]) => id), ['executable']);
});
