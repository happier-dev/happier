import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { captureBuildInputFiles } from '../../../../../scripts/workspaces/buildInputConvergence.mjs';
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
    'package.json': '{}',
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
  for (const path of [codec, data, typed])
    assert.ok(inputs.files.includes(path), `${path} is captured`);
  assert.ok(
    inputs.watchPaths.includes(fixture.path(codec)),
    'helper edits invalidate the daemon capture',
  );
  const captureDir = fixture.path('capture');
  await captureBuildInputFiles({
    sourceDir: fixture.root,
    captureDir,
    readPaths: async () => inputs.files,
  });
  const captured = await import(pathToFileURL(join(captureDir, entry)));
  assert.equal(captured.encode(), 7);
});
