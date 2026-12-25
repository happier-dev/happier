import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import * as tar from 'tar';

import { stageManagedRuntimeArchives } from './stageManagedRuntimeArchives.mjs';

test('publication stages the managed wrapper and process-custody helper in separate archives', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'managed-runtime-archive-'));
  t.after(async () => await rm(root, { recursive: true, force: true }));
  const archivesDir = join(root, 'archives');
  const platformDir = 'x64-linux';

  const licensesDir = join(root, 'packages', 'plugins', 'cliproxyapi', 'managed-runtime', 'licenses');
  await mkdir(licensesDir, { recursive: true });
  await writeFile(join(licensesDir, 'CLIProxyAPI-LICENSE'), 'license');
  await writeFile(join(licensesDir, 'THIRD-PARTY-NOTICES'), 'notices');

  await stageManagedRuntimeArchives({
    archivesDir,
    platformDirs: [platformDir],
    repoRoot: root,
    // The Go build is the outside program; the staging owner itself runs.
    runCommand: async (command, args) => {
      if (command === 'go') {
        await writeFile(args[args.indexOf('-o') + 1], 'custody');
      } else {
        assert.equal(command, 'pnpm');
        await writeFile(args[args.indexOf('--output') + 1], 'wrapper');
      }
    },
    pnpm: { cmd: 'pnpm', args: [] },
  });

  const entries = [];
  await tar.list({
    file: join(archivesDir, 'happier-cliproxyapi-managed-x64-linux.tar.gz'),
    onentry: (entry) => entries.push(entry.path),
  });
  assert.deepEqual(entries.sort(), [
    'CLIProxyAPI-LICENSE',
    'CLIProxyAPI-THIRD-PARTY-NOTICES',
    'happier-cliproxyapi-managed',
  ]);
  const custodyEntries = [];
  await tar.list({
    file: join(archivesDir, 'happier-process-custody-x64-linux.tar.gz'),
    onentry: (entry) => custodyEntries.push(entry.path),
  });
  assert.deepEqual(custodyEntries, ['happier-process-custody']);
  assert.match(
    await readFile(join(archivesDir, 'checksums.runtime-assets.sha256'), 'utf8'),
    /happier-cliproxyapi-managed-x64-linux\.tar\.gz/u,
  );
});
