import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import * as tar from 'tar';

import { stageManagedRuntimeArchives } from './stageManagedRuntimeArchives.mjs';

test('npm publication stages only the process-custody helper', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'managed-runtime-archive-'));
  t.after(async () => await rm(root, { recursive: true, force: true }));
  const archivesDir = join(root, 'archives');
  const platformDir = 'x64-linux';

  await stageManagedRuntimeArchives({
    archivesDir,
    platformDirs: [platformDir],
    repoRoot: root,
    // The Go build is the outside program; the staging owner itself runs.
    runCommand: async (command, args) => {
      assert.equal(command, 'go');
      await writeFile(args[args.indexOf('-o') + 1], 'custody');
    },
  });
  assert.deepEqual((await readdir(archivesDir)).sort(), [
    'checksums.runtime-assets.sha256',
    'happier-process-custody-x64-linux.tar.gz',
  ]);
  const custodyEntries = [];
  await tar.list({
    file: join(archivesDir, 'happier-process-custody-x64-linux.tar.gz'),
    onentry: (entry) => custodyEntries.push(entry.path),
  });
  assert.deepEqual(custodyEntries, ['happier-process-custody']);
  assert.match(
    await readFile(join(archivesDir, 'checksums.runtime-assets.sha256'), 'utf8'),
    /happier-process-custody-x64-linux\.tar\.gz/u,
  );
});
