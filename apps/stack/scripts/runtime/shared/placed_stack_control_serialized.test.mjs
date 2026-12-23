import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readPlacedStackControl } from './source_selection_rollback.mjs';
import { resolveStackSourceRuntimeDir } from './runtime_paths.mjs';

// Native dispatch ships this function to the worker as source text
// (`readPlacedStackControl.toString()`), so it must not close over module imports.
test('readPlacedStackControl runs as serialized source without module scope', async t => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'hstack-placed-control-'));
  t.after(() => rm(stackBaseDir, { recursive: true, force: true }));
  const sourceRoot = resolveStackSourceRuntimeDir(stackBaseDir);
  const controlRoot = join(stackBaseDir, 'control');
  await mkdir(sourceRoot, { recursive: true });
  await mkdir(controlRoot, { recursive: true });
  await writeFile(join(sourceRoot, 'selected-daemon.json'), JSON.stringify({ stackControl: { root: controlRoot } }));
  const serialized = new Function(`return (${readPlacedStackControl.toString()});`)();
  assert.deepEqual(serialized({ sourceRoot, component: 'daemon' }, { readFileSync, existsSync, join }), { root: controlRoot });
});
