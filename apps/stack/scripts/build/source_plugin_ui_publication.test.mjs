// @happier-test-preparation source
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { WORKSPACE_PACKAGE_BUILD_INPUT_RECORD } from '../../../../packages/cli-common/packageBuildOutputTargets.mjs';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';

test('warm source App publication validates every retained bundle once and rebuilds edited inputs', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-ui-app-reuse-' });
  const repoRoot = fixture.path('repo');
  const outputPath = fixture.path('app/inventory.js');
  const artifactStoreDir = fixture.path('app/artifacts');
  const write = async (path, content) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  };
  await write(join(repoRoot, 'apps/ui/package.json'), '{}');
  await write(join(repoRoot, 'packages/shared/package.json'), JSON.stringify({
    name: '@fixture/shared', exports: { '.': { 'happier-source': './index.ts' } },
  }));
  const shared = join(repoRoot, 'packages/shared/index.ts');
  await write(shared, 'export const value = "shared-one";');
  const plugins = [];
  for (const directory of ['alpha', 'beta', 'gamma']) {
    const root = join(repoRoot, 'packages/plugins', directory);
    await write(join(root, 'package.json'), JSON.stringify({ name: `@happier-dev/plugins-${directory}`,
      version: '0.0.0', exports: { './happier-plugin-ui/panel': { 'happier-source': './src/ui.ts' } } }));
    await write(join(root, 'src/ui.ts'), directory === 'gamma' ? 'export function renderSurface() { return "unrelated"; }'
      : `import { value } from "@fixture/shared"; export function renderSurface() { return "${directory}-" + value; }`);
    plugins.push({ directory, manifest: { schemaVersion: 2, id: `happier.${directory}`, version: '0.0.0',
      displayName: directory, runtime: { apiVersion: 1 }, contributes: { ui: {
        renderers: [{ id: 'panel', kind: 'reactNative', artifact: 'panel' }],
        views: [{ id: 'panel', container: 'appPage', target: { kind: 'app' }, renderer: 'panel', title: directory }],
      } } } });
  }
  await import('../../bin/localSourceRuntimeBootstrap.mjs');
  const { prepareSourcePluginUiArtifacts } = await import('../../../ui/scripts/prepareSourcePluginUiArtifacts.mjs');
  const prepare = async name => {
    const started = performance.now();
    const result = await prepareSourcePluginUiArtifacts({ repoRoot, outputDir: fixture.path(name),
      outputPath, artifactStoreDir, plugins });
    assert.deepEqual(result.pluginFailures, []);
    t.diagnostic(`${name} ${Math.round(performance.now() - started)}ms`);
    return result.artifactRoots;
  };
  const bundle = root => join(root, 'react-native/panel/entry.cjs.bundle');
  const incumbent = await prepare('startup');
  const counts = new Map(Object.values(incumbent).map(root => [bundle(root), 0]));
  const actualReadFile = fs.promises.readFile;
  let editedWhileValidating;
  t.mock.method(fs.promises, 'readFile', async (path, ...args) => {
    if (counts.has(path)) counts.set(path, counts.get(path) + 1);
    if (path === editedWhileValidating) {
      editedWhileValidating = undefined;
      await write(shared, 'export const value = "shared-three";');
    }
    return actualReadFile(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  assert.deepEqual(await prepare('all-hit'), incumbent);
  t.diagnostic(`all-hit retained reads=${JSON.stringify([...counts.values()])}`);
  assert.deepEqual([...counts.values()], [1, 1, 1], 'each unchanged publication root was checked once');
  for (const path of counts.keys()) counts.set(path, 0);

  await write(join(repoRoot, 'packages/plugins/alpha/src/ui.ts'),
    'import { value } from "@fixture/shared"; export function renderSurface() { return "edited-alpha-" + value; }');
  const pluginEdit = await prepare('plugin-edit');
  assert.notEqual(pluginEdit.alpha, incumbent.alpha);
  assert.equal(pluginEdit.beta, incumbent.beta);
  assert.equal(pluginEdit.gamma, incumbent.gamma);
  t.diagnostic(`plugin edit retained reads=${JSON.stringify([...counts.values()])}`);
  assert.deepEqual([...counts.values()], [0, 1, 1], 'unchanged publication bytes have one integrity check');

  await write(shared, 'export const value = "shared-two";');
  counts.set(bundle(incumbent.gamma), 0);
  const dependencyEdit = await prepare('dependency-edit');
  assert.notEqual(dependencyEdit.alpha, pluginEdit.alpha);
  assert.notEqual(dependencyEdit.beta, pluginEdit.beta);
  assert.equal(dependencyEdit.gamma, pluginEdit.gamma);
  assert.equal(counts.get(bundle(incumbent.gamma)), 1);
  for (const directory of ['alpha', 'beta']) {
    assert.match(await actualReadFile(bundle(dependencyEdit[directory]), 'utf8'), /shared-two/);
  }

  await write(bundle(dependencyEdit.beta), 'incomplete retained bytes');
  const repaired = await prepare('repair');
  assert.match(await actualReadFile(bundle(repaired.beta), 'utf8'), /shared-two/);

  editedWhileValidating = bundle(repaired.alpha);
  const duringEdit = await prepare('late-edit');
  assert.equal(editedWhileValidating, undefined, 'the edit happened after selecting the retained UI input');
  const record = JSON.parse(await actualReadFile(join(duringEdit.alpha, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD), 'utf8'));
  assert.equal(record.fingerprint, undefined, 'a late source edit invalidates reuse of the inspected graph');
  const afterEdit = await prepare('after-edit');
  for (const directory of ['alpha', 'beta']) {
    assert.match(await actualReadFile(bundle(afterEdit[directory]), 'utf8'), /shared-three/);
  }

  await write(join(repoRoot, 'packages/plugins/beta/src/ui.ts'), 'export function renderSurface() {');
  assert.deepEqual(await prepare('retain-last-good'), afterEdit);
});
