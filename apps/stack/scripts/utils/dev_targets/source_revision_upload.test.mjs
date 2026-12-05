// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import test from 'node:test';
import { access, mkdir, open, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

test('upload sweep removes only old unreferenced upload files and supports dry-run', async t => {
  const fixture = await createTempFixture(t, { prefix: 'source-revision-sweep-' });
  const root = fixture.path('stack-state');
  await mkdir(root);
  const orphan = join(root, 'source-revision-orphan.json.gz');
  const held = join(root, 'source-revision-held.json.gz');
  const recent = join(root, 'source-revision-recent.json.gz');
  const unrelated = join(root, 'retained.json.gz');
  const directory = join(root, 'source-revision-directory.json.gz');
  const alias = join(root, 'source-revision-link.json.gz');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const path of [orphan, held, recent, unrelated]) {
    await writeFile(path, 'keep except orphan');
    if (path !== recent) await utimes(path, old, old);
  }
  await mkdir(directory);
  await utimes(directory, old, old);
  await symlink(unrelated, alias);
  const handle = await open(held);
  t.after(() => handle.close());
  // Procfs is the OS boundary; its real filesystem fixture identifies the open inode.
  const procRoot = fixture.path('proc');
  const processRoot = join(procRoot, String(process.pid));
  await mkdir(join(processRoot, 'fd'), { recursive: true });
  await writeFile(join(processRoot, 'status'), `State:\tS\nUid:\t${Array(4).fill(process.getuid()).join('\t')}\n`);
  await writeFile(join(processRoot, 'environ'), '');
  await writeFile(join(processRoot, 'maps'), '');
  await symlink(fixture.root, join(processRoot, 'cwd'));
  await symlink(held, join(processRoot, 'fd', String(handle.fd)));
  const { sweepSourceRevisionUploads } = await import('./source_revision_upload.mjs');
  const options = { root, procRoot };
  const preview = await sweepSourceRevisionUploads({ ...options, dryRun: true });
  assert.deepEqual(preview.reclaimablePaths, [orphan]);
  await access(orphan);
  const applied = await sweepSourceRevisionUploads(options);
  assert.deepEqual(applied.reclaimedPaths, [orphan]);
  await assert.rejects(access(orphan), { code: 'ENOENT' });
  for (const path of [held, recent, unrelated, directory, alias]) await access(path);
});

test('upload sweep retains old uploads when process observation is unavailable', async t => {
  const fixture = await createTempFixture(t, { prefix: 'source-revision-sweep-unavailable-' });
  const path = fixture.path('source-revision-orphan.json.gz');
  await writeFile(path, 'keep without process proof');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(path, old, old);
  const { sweepSourceRevisionUploads } = await import('./source_revision_upload.mjs');
  const result = await sweepSourceRevisionUploads({ root: fixture.root, procRoot: fixture.path('unavailable-proc') });
  assert.ok(result.observationUnavailable);
  assert.deepEqual(result.reclaimedPaths, []);
  await access(path);
});

test('consumed upload cleanup reports filesystem failure without replacing the consumer result', async t => {
  const fixture = await createTempFixture(t, { prefix: 'source-revision-cleanup-failed-' });
  const path = fixture.path('source-revision-directory.json.gz');
  await mkdir(path);
  await writeFile(join(path, 'keep'), 'a non-file cannot be unlinked');
  const diagnostics = [];
  const { removeSourceRevisionUpload } = await import('./source_revision_upload.mjs');
  await removeSourceRevisionUpload(path, { error: line => diagnostics.push(line) });
  assert.equal(diagnostics.length, 1);
  await access(path);
});
