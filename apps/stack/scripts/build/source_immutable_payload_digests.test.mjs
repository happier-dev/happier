// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { shareSourceImmutablePayload } from './source_immutable_payload.mjs';

test('a later guest donor only revisits unresolved subtrees and removes only unadopted links', {
  skip: process.platform === 'win32',
}, async t => {
  const fixture = await createTempFixture(t);
  const bundleRoot = fixture.path('source-bundles');
  const prepare = async (name, version, completed) => {
    const root = join(bundleRoot, name);
    const guest = join(root, 'guest-payload');
    await mkdir(join(guest, 'stable'), { recursive: true });
    await writeFile(join(guest, 'stable', 'tool'), 'tool', { mode: 0o444 });
    await fs.promises.symlink('tool', join(guest, 'stable', 'alias'));
    await writeFile(join(guest, 'version'), version, { mode: 0o444 });
    if (completed) await writeFile(join(root, 'source-bundle.json'), '{}');
    return { root, guest, runtimeDir: join(root, 'apps', 'server') };
  };
  const older = await prepare('runtime-older', 'next', true);
  const selected = await prepare('runtime-selected', 'prev', true);
  const output = await prepare('runtime-output', 'next', false);
  const reads = t.mock.method(fs.promises, 'readdir');
  const unlinks = t.mock.method(fs.promises, 'unlink');
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  await shareSourceImmutablePayload({ bundleRoot, outputDir: output.root, retainedRuntime: selected,
    record: { runtimeDir: output.runtimeDir, guestPayload: { root: output.guest } } });

  assert.equal((await lstat(join(output.guest, 'stable', 'tool'))).ino, (await lstat(join(selected.guest, 'stable', 'tool'))).ino);
  assert.equal(await fs.promises.readlink(join(output.guest, 'stable', 'alias')), 'tool');
  assert.equal((await lstat(join(output.guest, 'version'))).ino, (await lstat(join(older.guest, 'version'))).ino);
  assert.deepEqual({
    stableWalks: reads.mock.calls.filter(call => call.arguments[0] === join(output.guest, 'stable')).length,
    scratchUnlinks: unlinks.mock.callCount(),
  }, { stableWalks: 1, scratchUnlinks: 1 });
});

test('shares files attested by sealed emission digests and reads legacy content', {
  skip: process.platform === 'win32',
}, async t => {
  const fixture = await createTempFixture(t);
  const bundleRoot = fixture.path('source-bundles');
  const previousDir = join(bundleRoot, 'runtime-previous');
  const previous = join(previousDir, 'apps', 'cli');
  const outputDir = join(bundleRoot, 'runtime-output');
  const runtimeDir = join(outputDir, 'apps', 'cli');
  await Promise.all([mkdir(previous, { recursive: true }), mkdir(runtimeDir, { recursive: true })]);
  for (const [name, oldBytes, newBytes] of [
    ['recorded', 'same', 'same'],
    ['different', 'old!', 'new!'],
    ['legacy', 'match', 'match'],
  ]) {
    await writeFile(join(previous, name), oldBytes, { mode: 0o444 });
    await writeFile(join(runtimeDir, name), newBytes);
  }
  const payloadDigests = differing => [['recorded', 'same'], ['different', differing]].map(([name, bytes]) =>
    [join('apps', 'cli', name), createHash('sha256').update(bytes).digest('hex')]);
  await writeFile(join(previousDir, 'source-bundle.json'),
    JSON.stringify({ payloadDigests: payloadDigests('old!') }), { mode: 0o444 });
  const streams = t.mock.method(fs, 'createReadStream');
  syncBuiltinESMExports();
  t.after(() => {
    streams.mock.restore();
    syncBuiltinESMExports();
  });

  await shareSourceImmutablePayload({ bundleRoot, outputDir, record: { runtimeDir, payloadDigests: payloadDigests('new!') } });

  for (const name of ['recorded', 'legacy']) {
    assert.equal((await lstat(join(runtimeDir, name))).ino, (await lstat(join(previous, name))).ino);
  }
  assert.equal(await readFile(join(runtimeDir, 'different'), 'utf8'), 'new!');
  assert.equal(streams.mock.callCount(), 2, 'only the old and new copies of the legacy file open streams');
});
