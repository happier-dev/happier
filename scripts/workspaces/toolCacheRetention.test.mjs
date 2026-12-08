// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, utimes, lstat, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { reclaimCommitTypecheckCaches } from './commitTypecheckRetention.mjs';
import { reclaimRetiredPackageOutput } from './ensureWorkspacePackagesBuilt.mjs';
import { reclaimToolCachesMain } from './reclaimToolCaches.mjs';
import { withWorkspaceBundleLock } from './workspaceBundleLock.mjs';

const now = Date.now();
const old = new Date(now - 4 * 24 * 60 * 60 * 1000);
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'happier-tool-retention-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function entry(root, name, recent = false) {
  const path = join(root, name);
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'payload'), 'rebuildable');
  if (!recent) await utimes(join(path, 'payload'), old, old);
  await utimes(path, old, old);
  return path;
}
const present = path => lstat(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });

test('workspace output retention protects recent descendants, held entries and dry runs', async t => {
  const cacheRoot = await fixture(t);
  const root = join(cacheRoot, 'workspace-package-output');
  const stale = await entry(root, 'a'.repeat(64));
  const recent = await entry(root, 'b'.repeat(64), true);
  const held = await entry(root, 'c'.repeat(64));
  const publishing = join(root, 'd'.repeat(64));
  await reclaimRetiredPackageOutput(publishing, 'b'.repeat(64));
  assert.equal(await present(recent), true, 'old directory mtime must not hide a recent child');
  const command = (...args) => reclaimToolCachesMain([`--cache-root=${cacheRoot}`, ...args]);
  assert.deepEqual((await command()).packageOutputs.removed, []);
  assert.equal(await present(stale), true);
  await withWorkspaceBundleLock(async () => {
    const result = await command('--apply');
    assert.deepEqual(result.packageOutputs.removed, [stale]);
    assert.equal(await present(held), true);
  }, { lockPath: held + '.lock' });
  assert.equal(await present(recent), true);
});

test('typecheck sweeps expire rebuildable payloads while retaining verdict and attribution records', async t => {
  const root = await fixture(t);
  const state = join(root, 'commit-typecheck-worker', 'repo', 'lane-changed-tests');
  const stale = await entry(state, 'declarations/packages__old');
  const oldRows = await entry(state, 'results/old-tree');
  const recent = await entry(state, 'results/new-tree', true);
  await writeFile(join(state, 'verdicts.log'), 'authoritative progress');
  await writeFile(join(state, 'attribution-pending-packages.json'), '[]');
  const dry = await reclaimCommitTypecheckCaches({ cacheRoot: root });
  assert.deepEqual(dry.candidates, [stale, oldRows]);
  assert.equal(await present(stale), true);
  await withWorkspaceBundleLock(async () => {
    assert.deepEqual((await reclaimCommitTypecheckCaches({ cacheRoot: root, apply: true })).removed, []);
  }, { lockPath: join(state, 'worktree.lock') });
  assert.deepEqual((await reclaimCommitTypecheckCaches({ cacheRoot: root, apply: true })).removed, [stale, oldRows]);
  for (const path of [recent, join(state, 'verdicts.log'), join(state, 'attribution-pending-packages.json')]) {
    assert.equal(await present(path), true);
  }
});

test('typecheck retention retires an old registered worktree through Git and keeps its repository', async t => {
  const root = await fixture(t);
  const repo = join(root, 'repository');
  const state = join(root, 'commit-typecheck-worker', 'repo', 'lane-old');
  const worktree = join(state, 'worktree');
  await mkdir(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init');
  git('-c', 'user.name=Retention Test', '-c', 'user.email=retention@example.test', 'commit', '--allow-empty', '-m', 'fixture');
  await mkdir(state, { recursive: true });
  git('worktree', 'add', '--detach', worktree);
  git('worktree', 'lock', worktree);
  await utimes(join(worktree, '.git'), old, old);
  await utimes(worktree, old, old);
  const result = await reclaimCommitTypecheckCaches({ cacheRoot: root, apply: true });
  assert.deepEqual(result.removed, [worktree]);
  assert.equal(await present(worktree), false);
  assert.doesNotMatch(git('worktree', 'list', '--porcelain'), /lane-old/u);
  assert.equal(await present(join(repo, '.git')), true);
});


test('typecheck retention reclaims abandoned git workers while protecting recent and open runners', async t => {
  const root = await fixture(t);
  const workers = join(root, 'commit-typecheck-worker');
  const stale = await entry(workers, 'git-worker.abandoned');
  const recent = await entry(workers, 'git-worker.recent', true);
  const held = await entry(workers, 'git-worker.held');
  const unrelated = await entry(workers, 'unregistered-scratch');
  const descriptor = await open(join(held, 'payload'));
  try {
    const dry = await reclaimCommitTypecheckCaches({ cacheRoot: root });
    assert.ok(dry.candidates.includes(stale));
    assert.equal(await present(stale), true);
    await withWorkspaceBundleLock(async () => {
      assert.deepEqual((await reclaimCommitTypecheckCaches({ cacheRoot: root, apply: true })).removed, []);
      assert.equal(await present(stale), true);
    }, { lockPath: `${stale}.lock` });
    const result = await reclaimCommitTypecheckCaches({ cacheRoot: root, apply: true });
    assert.deepEqual(result.removed, [stale]);
    for (const path of [recent, held, unrelated]) assert.equal(await present(path), true);
  } finally { await descriptor.close(); }
  assert.deepEqual((await reclaimCommitTypecheckCaches({ cacheRoot: root, apply: true })).removed, [held]);
});
