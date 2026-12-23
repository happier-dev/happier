// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, open, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { withPatchedProcessEnv } from '../../testkit/core/env_scope.mjs';
import { admitWorkerDiskBudget } from './worker_disk_budget.mjs';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const dayMs = 24 * 60 * 60 * 1000;
const until = async (ready, message) => {
  for (let waited = 0; !ready(); waited += 50) {
    assert.ok(waited < 60_000, message);
    await new Promise(next => setTimeout(next, 50));
  }
};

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
  const admit = (availableBytes, retainedQaCuts = []) => admitWorkerDiskBudget({
    repoDir: mirror, cacheBaseDir, commandClass: 'validation', procRoot: join(root, 'proc'),
    diskReclaim: { repoDir: mirror, retainedQaCuts: JSON.stringify(retainedQaCuts) },
    observeFilesystem: () => ({ device: 'fixture', totalBytes: 1_700e9, availableBytes }),
  });
  const lock = join(home, '.happier/stacks/worker-disk-reclaim.lock');
  return { root, treesRoot, base, log, admit, lock, started, freed, release };
}

test('an admission below 100 GB starts the sweep beside the job, which stops at 200 GB and keeps everything in use', {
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

  assert.equal((await f.admit(100e9)).admitted, true);
  assert.equal((await f.admit(99e9, ['a'.repeat(40)])).admitted, true);
  await until(() => existsSync(f.started), 'the sweep never started');
  assert.ok(existsSync(oldest) && existsSync(expired), 'admission returned while the sweep was still held');
  // Another job arriving within the hour is admitted without a second sweep.
  assert.equal((await f.admit(99e9)).admitted, true);
  await writeFile(f.release, '');
  await until(() => !existsSync(oldest) && !existsSync(f.lock), 'the sweep never finished');

  for (const path of [expired, expiredUi]) assert.equal(existsSync(path), false, path);
  for (const path of [named, live, locked, next, previous, newest, recent, recentUi, opened]) assert.ok(existsSync(path), path);

  // A small host never reaches the target: the sweep takes all that is removable and stops.
  await writeFile(f.freed, f.root);
  assert.equal((await f.admit(99e9, ['a'.repeat(40)])).admitted, true);
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + 60 * 60 * 1000);
  assert.equal((await f.admit(99e9, ['a'.repeat(40)])).admitted, true);
  await until(() => !existsSync(next) && !existsSync(f.lock), 'the second sweep never finished');
  assert.equal(new Set(readFileSync(f.started, 'utf8').trim().split('\n')).size, 2, 'four short admissions ran two sweeps');
  for (const path of [named, live, locked, previous, newest]) assert.ok(existsSync(path), path);
});

test('a short host runs one sweep at a time', { skip: process.platform !== 'linux' }, async t => {
  const f = await fixture(t);
  const expired = await f.log('expired', 8);
  await writeFile(f.release, '');
  await writeFile(f.freed, f.root);
  await mkdir(dirname(f.lock), { recursive: true });
  await writeFile(f.lock, JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), updatedAtMs: Date.now() }));
  const mirror = join(f.root, 'mirror');
  const result = spawnSync(process.execPath, ['--conditions=happier-source', '--import',
    join(mirror, 'packages/cli-common/registerSourceRuntime.mjs'),
    join(mirror, 'apps/stack/scripts/utils/dev_targets/worker_disk_reclaim.mjs'),
    JSON.stringify({ repoDir: mirror, cacheBaseDir: join(f.root, 'target/cache') })], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(expired), 'the running sweep keeps sole ownership');
});

test('only a short worker receives the controller\'s named cuts', async () => {
  const owner = fileURLToPath(new URL('./worker_disk_budget.mjs', import.meta.url));
  const cuts = kib => spawnSync(process.execPath, [owner, '--retained-cuts', `--free-kib=${kib}`],
    { encoding: 'utf8', env: { ...process.env, HAPPIER_STACK_RETAINED_QA_CUTS: JSON.stringify(['a'.repeat(40)]) } }).stdout;
  assert.equal(cuts(100e9 / 1024), '');
  assert.equal(cuts(90e9 / 1024), JSON.stringify(['a'.repeat(40)]));
});
