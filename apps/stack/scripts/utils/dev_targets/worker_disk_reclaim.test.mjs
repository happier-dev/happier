// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { withPatchedProcessEnv } from '../../testkit/core/env_scope.mjs';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const dayMs = 24 * 60 * 60 * 1000;
async function fixture(t) {
  const { root } = await createTempFixture(t, { prefix: 'worker-disk-reclaim-' });
  const home = join(root, 'home');
  const state = join(home, '.happier/dev-targets/one/stack-state');
  const treesRoot = join(state, 'source-revision-trees');
  const bin = join(root, 'bin');
  await Promise.all([treesRoot, bin].map(path => mkdir(path, { recursive: true })));
  // Free space is the only modelled boundary: the host reaches 200 GB when $FREED disappears.
  const freed = join(root, 'freed');
  await writeFile(join(bin, 'df'), `#!/bin/sh
free=90000000
[ -e "$(cat '${freed}')" ] || free=200000000
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nfixture 1700000000 0 %s 0%% /\\n' "$free"
`);
  await chmod(join(bin, 'df'), 0o755);
  withPatchedProcessEnv(t, { HOME: home, PATH: `${bin}:${process.env.PATH}`, HAPPIER_STACK_STORAGE_DIR: '' });
  const base = async (revision, age, { live } = {}) => {
    const path = join(treesRoot, revision.repeat(40));
    await mkdir(path);
    await writeFile(join(path, '.happier-revision-tree.json'), JSON.stringify({ builtAt: new Date(Date.now() - age * dayMs).toISOString() }));
    if (live) {
      const treeDir = join(state, 'live/source-runtime/tree-server');
      await mkdir(treeDir, { recursive: true });
      await writeFile(join(treeDir, '.happier-revision-tree-ref.json'), JSON.stringify({ baseDir: path, revision: revision.repeat(40) }));
      await writeFile(join(state, 'live/stack.runtime.json'), '{}');
      await mkdir(`${path}.refs`);
      await writeFile(join(`${path}.refs`, 'live.json'), JSON.stringify({ treeDir, pid: process.pid }));
      await writeFile(join(dirname(treeDir), 'start.pending.json'), JSON.stringify({ pid: process.pid }));
    }
    return path;
  };
  const sweep = () => spawnSync(process.execPath, ['--conditions=happier-source', '--import', join(sourceRoot, 'packages/cli-common/registerSourceRuntime.mjs'),
    join(sourceRoot, 'apps/stack/scripts/utils/dev_targets/worker_disk_reclaim.mjs')], { encoding: 'utf8' });
  return { root, base, sweep, freed };
}

test('the sweep stops at 200 GB and keeps what is in use or recent', {
  skip: process.platform !== 'linux',
}, async t => {
  const f = await fixture(t);
  const live = await f.base('b', 80, { live: true });
  const locked = await f.base('c', 70);
  await writeFile(`${locked}.lock`, JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), updatedAtMs: Date.now() }));
  const oldest = await f.base('d', 60);
  const next = await f.base('e', 50);
  const previous = await f.base('f', 2);
  const newest = await f.base('0', 1);
  await writeFile(f.freed, oldest);
  assert.match(f.sweep().stdout, /^removed 1 unused builds/u);
  assert.equal(existsSync(oldest), false);
  for (const path of [live, locked, next, previous, newest]) assert.ok(existsSync(path), path);

  // A small host never reaches the target: the sweep takes all that is removable and stops.
  await writeFile(f.freed, f.root);
  assert.equal(f.sweep().status, 0);
  assert.equal(existsSync(next), false);
  for (const path of [live, locked, previous, newest]) assert.ok(existsSync(path), path);
});
