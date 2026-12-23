// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, open, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { withPatchedProcessEnv } from '../../testkit/core/env_scope.mjs';
import { admitWorkerDiskBudget } from './worker_disk_budget.mjs';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const dayMs = 24 * 60 * 60 * 1000;
async function fixture(t) {
  const { root } = await createTempFixture(t, { prefix: 'worker-disk-reclaim-' });
  const mirror = join(root, 'mirror');
  const home = join(root, 'home');
  const cacheBaseDir = join(root, 'target/cache');
  const treesRoot = join(root, 'target/stack-state/source-revision-trees');
  const bin = join(root, 'bin');
  await Promise.all([mirror, home, cacheBaseDir, treesRoot, bin].map(path => mkdir(path, { recursive: true })));
  // The mirror runs this checkout's source; only its log tree belongs to the fixture.
  for (const name of ['apps', 'packages', 'scripts', 'node_modules', 'package.json']) {
    if (existsSync(join(sourceRoot, name))) await symlink(join(sourceRoot, name), join(mirror, name));
  }
  // Free space is the only modelled boundary: the host reaches 200 GB when $FREED disappears.
  const freed = join(root, 'freed');
  const release = join(root, 'release');
  const started = join(root, 'started');
  await writeFile(join(bin, 'df'), `#!/bin/sh
echo $PPID >> '${started}'
while [ ! -e '${release}' ]; do sleep 0.05; done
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
      const treeDir = join(root, 'target/stack-state/live/source-runtime/tree-server');
      await mkdir(treeDir, { recursive: true });
      await writeFile(join(treeDir, '.happier-revision-tree-ref.json'), JSON.stringify({ baseDir: path, revision: revision.repeat(40) }));
      await writeFile(join(root, 'target/stack-state/live/stack.runtime.json'), '{}');
      await mkdir(`${path}.refs`);
      await writeFile(join(`${path}.refs`, 'live.json'), JSON.stringify({ treeDir, pid: process.pid }));
      await writeFile(join(dirname(treeDir), 'start.pending.json'), JSON.stringify({ pid: process.pid }));
    }
    return path;
  };
  const log = async (name, ageDays) => {
    const path = join(mirror, '.project/logs/e2e', name);
    await mkdir(path, { recursive: true });
    const file = join(path, 'state.sqlite');
    await writeFile(file, 'evidence');
    const at = new Date(Date.now() - ageDays * dayMs);
    for (const entry of [file, path]) await utimes(entry, at, at);
    return path;
  };
  const admit = availableBytes => admitWorkerDiskBudget({
    repoDir: mirror, cacheBaseDir, commandClass: 'validation', procRoot: join(root, 'proc'),
    diskReclaim: { repoDir: mirror, retainedQaCuts: '[]' },
    observeFilesystem: () => ({ device: 'fixture', totalBytes: 1_700e9, availableBytes }),
  });
  // The hourly clean-up starts the sweep on the worker with the controller's named cuts.
  const sweepArgs = ['--conditions=happier-source', '--import', join(mirror, 'packages/cli-common/registerSourceRuntime.mjs'),
    join(mirror, 'apps/stack/scripts/utils/dev_targets/worker_disk_reclaim.mjs'), JSON.stringify({ repoDir: mirror, cacheBaseDir })];
  const sweepEnv = cuts => ({ ...process.env, HAPPIER_STACK_RETAINED_QA_CUTS: cuts && JSON.stringify(cuts) });
  const lock = join(home, '.happier/stacks/worker-disk-reclaim.lock');
  return { root, treesRoot, base, log, admit, sweepArgs, sweepEnv, lock, started, freed, release };
}

test('the sweep stops at 200 GB and keeps everything in use, named or recent', {
  skip: process.platform !== 'linux',
}, async t => {
  const f = await fixture(t);
  const named = await f.base('a', 90);
  const live = await f.base('b', 80, { live: true });
  const locked = await f.base('c', 70);
  await writeFile(`${locked}.lock`, JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), updatedAtMs: Date.now() }));
  const oldest = await f.base('d', 60);
  const next = await f.base('e', 50);
  const previous = await f.base('f', 2);
  const newest = await f.base('0', 1);
  const expired = await f.log('expired', 8);
  const expiredUi = await f.log('ui-playwright/expired', 8);
  const recent = await f.log('recent', 6);
  const recentUi = await f.log('ui-playwright/recent', 6);
  const opened = await f.log('opened', 8);
  const reader = await open(join(opened, 'state.sqlite'));
  t.after(() => reader.close());
  await writeFile(f.freed, oldest);

  const sweep = () => once(spawn(process.execPath, f.sweepArgs, { env: f.sweepEnv(['a'.repeat(40)]), stdio: 'inherit' }), 'exit');
  await writeFile(f.release, '');
  assert.deepEqual(await sweep(), [0, null]);
  assert.equal(existsSync(oldest), false);

  for (const path of [expired, expiredUi]) assert.equal(existsSync(path), false, path);
  for (const path of [named, live, locked, next, previous, newest, recent, recentUi, opened]) assert.ok(existsSync(path), path);

  // A small host never reaches the target: the sweep takes all that is removable and stops.
  await writeFile(f.freed, f.root);
  assert.deepEqual(await sweep(), [0, null]);
  assert.equal(existsSync(next), false);
  for (const path of [named, live, locked, previous, newest]) assert.ok(existsSync(path), path);
});

test('a short worker admits a job without starting a sweep', { skip: process.platform !== 'linux' }, async t => {
  const f = await fixture(t);
  await writeFile(f.release, '');
  assert.equal((await f.admit(90e9)).admitted, true);
  await new Promise(next => setTimeout(next, 3_000));
  assert.equal(existsSync(f.started), false);
});

test('the sweep removes nothing without the named QA cuts of the controller', { skip: process.platform !== 'linux' }, async t => {
  const f = await fixture(t);
  const named = await f.base('a', 90);
  const expired = await f.log('expired', 8);
  await writeFile(f.release, '');
  await writeFile(f.freed, f.root);
  const result = spawnSync(process.execPath, f.sweepArgs, { encoding: 'utf8', env: f.sweepEnv() });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /HAPPIER_STACK_RETAINED_QA_CUTS/u);
  for (const path of [named, expired]) assert.ok(existsSync(path), path);
});

test('a short host runs one sweep at a time', { skip: process.platform !== 'linux' }, async t => {
  const f = await fixture(t);
  const expired = await f.log('expired', 8);
  await writeFile(f.release, '');
  await writeFile(f.freed, f.root);
  await mkdir(dirname(f.lock), { recursive: true });
  await writeFile(f.lock, JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), updatedAtMs: Date.now() }));
  const result = spawnSync(process.execPath, f.sweepArgs, { encoding: 'utf8', env: f.sweepEnv([]) });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(expired), 'the running sweep keeps sole ownership');
});
