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
