// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { reclaimRetiredPackageOutput } from './ensureWorkspacePackagesBuilt.mjs';

test('workspace output retention preserves recent writes beneath an old cache directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-package-retention-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const publishing = join(root, 'a'.repeat(64));
  const recent = join(root, 'b'.repeat(64));
  await mkdir(recent);
  await writeFile(join(recent, 'payload'), 'newly-written output');
  const old = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
  await utimes(recent, old, old);
  await reclaimRetiredPackageOutput(publishing, 'b'.repeat(64));
  assert.equal((await lstat(join(recent, 'payload'))).isFile(), true);
});
