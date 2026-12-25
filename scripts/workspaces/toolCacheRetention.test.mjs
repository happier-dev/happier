// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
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
