// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { chmod, link, lstat, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { shareSourceImmutablePayload } from './source_immutable_payload.mjs';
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
