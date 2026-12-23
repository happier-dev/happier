// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import fs, { chmod, cp, link, lstat, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { removeOwnedDirectorySync } from '../utils/fs/fs.mjs';
import { cloneTree, shareSourceImmutablePayload } from './source_immutable_payload.mjs';
import { withSourceBundlePublication } from './build_source_runtime.mjs';

test('shares sealed payloads across every completed bundle, including multiply linked and owner-only files', {skip: process.platform === 'win32'}, async t => {
  const fixture = await createTempFixture(t);
  const bundleRoot = fixture.path('source-bundles');
  const relative = 'apps/cli/authoring/node_modules/pkg/data';
  const make = async (name, bytes, mode, complete = true) => {
    const root = join(bundleRoot, name);
    const file = join(root, relative);
    await mkdir(dirname(file), {recursive:true});
    await writeFile(file, bytes, {mode});
    if (complete) await writeFile(join(root, 'source-bundle.json'), '{}');
    return {root, file};
  };
  const older = await make('runtime-a', 'same', 0o400);
  await link(older.file, join(dirname(older.file), 'already-shared'));
  const selected = await make('runtime-b', 'diff', 0o444);
  const unfinished = await make('runtime-c', 'new!', 0o444, false);
  const output = await make('runtime-output', 'same', 0o644, false);
  const other = join(dirname(output.file), 'different');
  await writeFile(other, 'keep');
  await symlink('data', join(dirname(output.file), 'alias'));
  const before = await lstat(older.file);
  await shareSourceImmutablePayload({bundleRoot, outputDir:output.root,
    record:{component:'daemon',runtimeDir:join(output.root,'apps/cli')},
    retainedRuntime:{runtimeDir:join(selected.root,'apps/cli')},onRefused:()=>{}});
  assert.equal((await lstat(output.file)).ino, before.ino);
  assert.equal((await lstat(older.file)).mode, before.mode, 'published permissions stay unchanged');
  assert.equal(await readFile(selected.file,'utf8'), 'diff');
  assert.equal(await readFile(other,'utf8'), 'keep');
  assert.equal((await lstat(join(dirname(output.file),'alias'))).isSymbolicLink(),true);
  // No predecessor selection on a first build: the same retained pool still applies.
  const next = await make('runtime-next', 'same', 0o644, false);
  await withSourceBundlePublication({stackBaseDir:fixture.path('consumer'),outputDir:next.root,
    record:{runtimeDir:join(next.root,'apps/cli'),cliDir:join(next.root,'apps/cli')}},async()=>{});
  assert.equal((await lstat(next.file)).ino, before.ino);
  const beforeBytes = before.blocks * 512 * 3;
  const afterBytes = (await lstat(next.file)).blocks * 512;
  assert.ok(afterBytes < beforeBytes);
  t.diagnostic(`three identical retained payloads: ${beforeBytes} → ${afterBytes} allocated bytes`);
  // Unpublished output must never become a source, nor may executable bits drift.
  await chmod(unfinished.file,0o444);
  const privateOutput = await make('runtime-private', 'new!',0o644,false);
  await shareSourceImmutablePayload({bundleRoot,outputDir:privateOutput.root,
    record:{component:'daemon',runtimeDir:join(privateOutput.root,'apps/cli')},onRefused:()=>{}});
  assert.notEqual((await lstat(privateOutput.file)).ino,(await lstat(unfinished.file)).ino);
});

test('publishes the same daemon runtime again with a sealed author package and shared writable output', {
  skip: process.platform === 'win32',
}, async t => {
  const fixture = await createTempFixture(t, { beforeCleanup: removeOwnedDirectorySync });
  const stackBaseDir = fixture.path('producer');
  const authorPackage = join('authoring', 'node_modules', '@happier-dev', 'brand');
  const license = join(authorPackage, 'dist', '.happier-source', 'node_modules', '@types', 'archiver', 'LICENSE');
  const prepare = async name => {
    const outputDir = fixture.path('source-bundles', name);
    const runtimeDir = join(outputDir, 'apps', 'cli');
    await mkdir(runtimeDir, { recursive: true });
    await writeFile(join(runtimeDir, 'entry.mjs'), 'export {};');
    return { stackBaseDir, outputDir, record: { runtimeDir, cliDir: runtimeDir, identity: 'same-runtime' } };
  };
  const first = await prepare('runtime-first');
  const firstLicense = join(first.record.runtimeDir, license);
  await mkdir(dirname(firstLicense), { recursive: true });
  await writeFile(firstLicense, 'license');
  await withSourceBundlePublication(first, async () => {});
  const firstEntry = await lstat(join(first.record.runtimeDir, 'entry.mjs'));

  const replacement = await prepare('runtime-replacement');
  const retainedPackage = join(first.record.runtimeDir, authorPackage);
  const copiedPackage = join(replacement.record.runtimeDir, authorPackage);
  await mkdir(dirname(copiedPackage), { recursive: true });
  // The author producer reuses unchanged packages with this mode-preserving copy.
  await cp(retainedPackage, copiedPackage, { recursive: true, verbatimSymlinks: true });
  const copiedLicense = join(replacement.record.runtimeDir, license);
  const copiedParent = await lstat(dirname(copiedLicense));
  const copiedInode = (await lstat(copiedLicense)).ino;
  assert.equal(copiedParent.mode & 0o222, 0);
  assert.notEqual(copiedInode, (await lstat(firstLicense)).ino);

  await withSourceBundlePublication({ ...replacement, retainedRuntime: first.record }, async () => {});

  assert.equal((await lstat(copiedLicense)).ino, copiedInode);
  assert.equal((await lstat(dirname(copiedLicense))).mode, copiedParent.mode);
  assert.equal(await readFile(copiedLicense, 'utf8'), 'license');
  const replacementEntry = await lstat(join(replacement.record.runtimeDir, 'entry.mjs'));
  assert.equal(replacementEntry.ino, firstEntry.ino);
  assert.equal(replacementEntry.mode & 0o222, 0);
});


test('clones an immutable file at the filesystem hard-link limit without disturbing ordinary shared files', async t => {
  const fixture = await createTempFixture(t);
  const input = fixture.path('input');
  const output = fixture.path('output');
  await mkdir(input);
  const saturated = join(input, 'saturated');
  const shared = join(input, 'shared');
  await writeFile(saturated, 'saturated payload', { mode: 0o444 });
  await writeFile(shared, 'shareable payload', { mode: 0o444 });
  const nativeLink = fs.link;
  const filesystem = t.mock.method(fs, 'link', async (from, to) => {
    if (from === saturated) throw Object.assign(new Error('too many links'), { code: 'EMLINK' });
    return await nativeLink(from, to);
  });
  syncBuiltinESMExports();
  try {
    await cloneTree(input, output);
  } finally {
    filesystem.mock.restore();
    syncBuiltinESMExports();
  }
  const copy = join(output, 'saturated');
  assert.equal(await readFile(copy, 'utf8'), 'saturated payload');
  const original = await lstat(saturated);
  const cloned = await lstat(copy);
  assert.equal(cloned.mode, original.mode);
  assert.notEqual(cloned.ino, original.ino);
  assert.equal((await lstat(join(output, 'shared'))).ino, (await lstat(shared)).ino);
});
