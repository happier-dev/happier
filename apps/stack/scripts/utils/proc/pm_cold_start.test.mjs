import assert from 'node:assert/strict';
import { cp } from 'node:fs/promises';
import { basename } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runNodeCapture } from '../../testkit/core/run_node_capture.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

test('ensureDepsInstalled can be imported before workspace dependencies are installed', async (t) => {
  const checkout = await createTempFixture(t, { prefix: 'hstack-pm-cold-start-' });
  await cp(fileURLToPath(new URL('../', import.meta.url)), checkout.path('apps', 'stack', 'scripts', 'utils'), {
    recursive: true,
  });
  // A fresh checkout contains the workspace lock's source fallback.
  await cp(fileURLToPath(new URL('../../../../../packages/cli-common', import.meta.url)),
    checkout.path('packages', 'cli-common'), {
      recursive: true,
      filter: (path) => basename(path) !== 'node_modules',
    });

  const loaded = await runNodeCapture([
    '--input-type=module',
    '-e',
    "import { ensureDepsInstalled } from './apps/stack/scripts/utils/proc/pm.mjs';",
  ], { cwd: checkout.root, env: { ...process.env, NODE_OPTIONS: undefined } });
  assert.equal(loaded.code, 0, loaded.stderr);
});
