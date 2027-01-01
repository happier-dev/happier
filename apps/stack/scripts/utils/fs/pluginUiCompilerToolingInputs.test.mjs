import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { captureBuildInputFiles, readBuildInputIdentity } from '../../../../../scripts/workspaces/buildInputConvergence.mjs';
import { readSourceComponentBuildInputs } from './workspaceBuildInputs.mjs';

test('daemon capture follows the relative imports of the Plugin UI compiler tooling', async (t) => {
  const fixture = await createTempFixture(t, {
    prefix: 'happier-plugin-ui-tooling-closure-',
  });
  const entry = 'apps/ui/scripts/generateBundledPluginUiArtifacts.mjs';
  const codec = 'apps/ui/sources/sync/plugins/declarationCodec.mjs';
  const data = 'apps/ui/sources/sync/plugins/codecTable.json';
  const typed = 'apps/ui/sources/sync/plugins/codecTypes.ts';
  const sources = {
    'package.json': JSON.stringify({ workspaces: ['apps/*'] }),
    'apps/ui/package.json': JSON.stringify({ name: '@happier-dev/ui' }),
    'apps/ui/metro.config.js': 'module.exports = {};\n',
    'apps/ui/scripts/expo-router/_ctx.web-production.js': 'export {};\n',
    // A listed compiler script reaches source helpers outside every captured root.
    [entry]: "export { encode } from './declarationSource.mjs';\n",
    'apps/ui/scripts/declarationSource.mjs':
      "export { encode } from '../sources/sync/plugins/declarationCodec.mjs';\n",
    [codec]:
      "import table from './codecTable.json' with { type: 'json' };\nexport const encode = () => table.version;\nexport const types = () => import('./codecTypes.js');\n",
    [data]: '{"version":7}\n',
    [typed]: 'export type Codec = string;\n',
  };
  for (const [path, content] of Object.entries(sources)) {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await writeFile(fixture.path(path), content);
  }
  const inputs = await readSourceComponentBuildInputs({
    repoDir: fixture.root,
    component: 'daemon',
  });
  const readIdentity = ({ files }) => readBuildInputIdentity({ sourceDir: fixture.root, files });
  const initial = await readIdentity(inputs);
  const expoOnly = ['apps/ui/metro.config.js', 'apps/ui/scripts/expo-router/_ctx.web-production.js'];
  for (const path of expoOnly) await writeFile(fixture.path(path), 'throw new Error("for Expo only");\n');
  assert.equal(await readIdentity(await readSourceComponentBuildInputs({
    repoDir: fixture.root, component: 'daemon',
  })), initial, 'Expo-only changes keep the daemon input identity');
  const expo = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'expo' });
  assert.ok(expoOnly.every(path => expo.files.includes(path)), 'Expo still captures both inputs');
  for (const path of [codec, data, typed])
    assert.ok(inputs.files.includes(path), `${path} is captured`);
  const captureDir = fixture.path('capture');
  await captureBuildInputFiles({
    sourceDir: fixture.root,
    captureDir,
    readPaths: async () => inputs.files,
  });
  const captured = await import(pathToFileURL(join(captureDir, entry)));
  assert.equal(captured.encode(), 7);
  await writeFile(fixture.path(data), '{"version":8}\n');
  assert.notEqual(await readIdentity(inputs), initial, 'a real compiler input still changes the daemon identity');
});

test('real repo daemon capture includes apps/ui/sources/text/_all.ts reached by generateBundledPluginUiArtifacts', async () => {
  const repoDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../..');
  const inputs = await readSourceComponentBuildInputs({ repoDir, component: 'daemon' });
  assert.ok(
    inputs.files.includes('apps/ui/sources/text/_all.ts'),
    'daemon capture must include apps/ui/sources/text/_all.ts for guest-package builds',
  );
});
