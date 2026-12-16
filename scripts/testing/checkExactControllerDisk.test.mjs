import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const entry = fileURLToPath(new URL('./checkExactControllerDisk.mjs', import.meta.url));

test('a streamed exact launch at 15 GB free is limited by its declared controller writes', { skip: process.platform === 'win32' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-exact-controller-disk-'));
  t.after(() => rm(directory, { recursive: true }));
  await writeFile(join(directory, 'df'), '#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted on\\nfixture 30000000 1 %s 1%% /\\n" "$FIXTURE_DISK_KIB"\n', { mode: 0o700 });
  const check = (availableBytes, writeBytes) => spawnSync(process.execPath, [entry, String(writeBytes), directory], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${directory}${delimiter}${process.env.PATH}`, FIXTURE_DISK_KIB: String(Math.floor(availableBytes / 1024)) },
  });
  const streamed = check(15_000_000_000, 700_000_000);
  assert.equal(streamed.status, 0, streamed.stderr);
  const largerWrite = check(15_000_000_000, 7_000_000_000);
  assert.equal(largerWrite.status, 75, largerWrite.stderr);
  assert.match(largerWrite.stderr, /15600000000 free bytes/);
  const emergencyReserve = check(8_500_000_000, 0);
  assert.equal(emergencyReserve.status, 75, emergencyReserve.stderr);
  assert.match(emergencyReserve.stderr, /8600000000 free bytes/);
});
