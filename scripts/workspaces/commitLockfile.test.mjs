// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { commitLockfile } from './commitLockfile.mjs';

test('a lockfile change reports missing controller store data without refusing publication', { skip: process.platform === 'win32' }, t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-lockfile-store-test-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const bin = join(repo, 'bin');
  mkdirSync(bin);
  // The fake is the package manager boundary: frozen metadata passes, but strict offline linking can fail.
  writeFileSync(join(bin, 'pnpm'), `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = --lockfile-only ]; then exit 0; fi
done
if [ "$STORE_FIXTURE_READY" != 1 ]; then
  printf 'ERR_PNPM_NO_OFFLINE_TARBALL: dependency absent from the store\\n' >&2
  exit 1
fi
`, { mode: 0o755 });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(repo, 'package.json'), '{}\n');
  writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"\n');
  git('add', '--', 'package.json', 'pnpm-lock.yaml');
  git('-c', 'user.name=Lock Fixture', '-c', 'user.email=lock-fixture@example.invalid', 'commit', '-qm', 'lock fixture');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"\nsettings: {}\n');
  git('add', '--', 'pnpm-lock.yaml');
  const tree = git('write-tree');
  const originalPath = process.env.PATH;
  const originalReady = process.env.STORE_FIXTURE_READY;
  const originalWorker = process.env.HAPPIER_DEV_TARGET_EXECUTION;
  process.env.PATH = `${bin}:${originalPath}`;
  delete process.env.STORE_FIXTURE_READY;
  delete process.env.HAPPIER_DEV_TARGET_EXECUTION;
  t.after(() => {
    process.env.PATH = originalPath;
    if (originalReady === undefined) delete process.env.STORE_FIXTURE_READY;
    else process.env.STORE_FIXTURE_READY = originalReady;
    if (originalWorker === undefined) delete process.env.HAPPIER_DEV_TARGET_EXECUTION;
    else process.env.HAPPIER_DEV_TARGET_EXECUTION = originalWorker;
  });

  const check = () => commitLockfile({ repo, base, tree, assertStoreDisk: () => {} });
  const cold = check();
  assert.deepEqual(cold.findings, []);
  assert.match(cold.note, /HSTACK_PNPM_STORE_REFRESH_REQUIRED/u);
  process.env.STORE_FIXTURE_READY = '1';
  const warm = check();
  assert.deepEqual(warm.findings, []);
  assert.doesNotMatch(warm.note, /HSTACK_PNPM_STORE_REFRESH_REQUIRED/u);
  delete process.env.STORE_FIXTURE_READY;
  process.env.HAPPIER_DEV_TARGET_EXECUTION = '1';
  const worker = check();
  assert.deepEqual(worker.findings, []);
  assert.doesNotMatch(worker.note, /HSTACK_PNPM_STORE_REFRESH_REQUIRED/u);
});
