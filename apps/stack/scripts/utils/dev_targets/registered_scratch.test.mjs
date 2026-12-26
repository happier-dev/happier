// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTempFixtureSync } from '../../testkit/core/temp_fixture.mjs';
import { getHappierTempDirOwnerPath, getHappierTempRoot, readHappierTempDirOwnerForDirectory } from '../../../../../packages/cli-common/tempDirOwnership.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES } from '../../../../../scripts/workspaces/controllerDiskFloorBytes.mjs';
import { allocateRegisteredScratch, reclaimRegisteredScratch, removeRegisteredScratch } from './registered_scratch.mjs';

test('the producer registers and removes scratch through the canonical private namespace', { skip: process.platform !== 'linux' }, t => {
  const fixture = createTempFixtureSync(t);
  const directory = allocateRegisteredScratch('commit-scratch', fixture.root);
  const marker = getHappierTempDirOwnerPath(directory);
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  assert.equal(statSync(marker).mode & 0o777, 0o600);
  const owner = readHappierTempDirOwnerForDirectory(directory, process.getuid());
  assert.equal(owner?.purpose, 'commit-scratch');
  assert.equal(owner?.pid, process.pid);
  removeRegisteredScratch(directory);
  assert.equal(existsSync(directory), false);
  assert.equal(existsSync(marker), false);
});

test('pre-allocation reclaims oldest registered scratch and preserves process references', { skip: process.platform !== 'linux' }, async t => {
  const fixture = createTempFixtureSync(t);
  const root = fixture.path('scratch');
  const namespace = getHappierTempRoot(root);
  const procRoot = fixture.path('proc');
  mkdirSync(namespace, { recursive: true, mode: 0o700 });
  mkdirSync(procRoot);
  const pid = Number(execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }));
  const make = (purpose, seconds, registered = true, live = false) => {
    const directory = mkdtempSync(join(namespace, purpose + '-'));
    if (registered) {
      writeFileSync(getHappierTempDirOwnerPath(directory), JSON.stringify({
        v: 1, purpose, pid: live ? process.pid : pid, processInstanceFingerprint: 'finished',
      }));
      if (live) writeFileSync(getHappierTempDirOwnerPath(directory), JSON.stringify({
        v: 1, purpose, pid: process.pid, processInstanceFingerprint: null,
      }));
    }
    utimesSync(directory, seconds, seconds);
    return directory;
  };
  const cwd = make('commit-scratch', 1);
  const held = make('export-scratch', 2);
  const first = make('hstack-qa-browser', 3);
  const second = make('commit-scratch', 4);
  const live = make('commit-scratch', 5, true, true);
  const unregistered = make('commit-scratch', 6, false);
  const protectedRoot = make('runtime-build', 7);
  const opened = join(held, 'opened');
  writeFileSync(opened, 'in use');
  const proc = join(procRoot, '7');
  mkdirSync(join(proc, 'fd'), { recursive: true });
  writeFileSync(join(proc, 'status'), `Uid: ${process.getuid()} ${process.getuid()} ${process.getuid()} ${process.getuid()}\n`);
  writeFileSync(join(proc, 'environ'), '');
  writeFileSync(join(proc, 'cmdline'), '');
  writeFileSync(join(proc, 'maps'), '');
  symlinkSync(cwd, join(proc, 'cwd'));
  symlinkSync(opened, join(proc, 'fd', '10'));
  const observe = () => ({ availableBytes: CONTROLLER_DISK_FLOOR_BYTES - Number(existsSync(first)) });
  await reclaimRegisteredScratch(root, { observe, procRoot });
  assert.equal(existsSync(first), false);
  assert.equal(existsSync(getHappierTempDirOwnerPath(first)), false);
  assert.equal(existsSync(second), false, 'abandoned commit scratch is also reclaimed after space recovers');
  for (const path of [cwd, held, live, unregistered, protectedRoot]) assert.equal(existsSync(path), true, path);
});

test('pressure reclaims an abandoned native test root before newer registered scratch', { skip: process.platform !== 'linux' }, async t => {
  const fixture = createTempFixtureSync(t);
  const root = fixture.path('scratch');
  const namespace = getHappierTempRoot(root);
  const procRoot = fixture.path('proc');
  mkdirSync(namespace, { recursive: true, mode: 0o700 });
  mkdirSync(procRoot);
  const native = mkdtempSync(join(root, 'happier-test-'));
  const nativeIdentity = new URL('../proc/native_process_identity.sh', import.meta.url);
  const [pid, token] = execFileSync('/bin/bash', ['-c',
    '. "$1"; printf "%s %s" "$BASHPID" "$(native_process_token "$BASHPID")"',
    'test-temp-owner', fileURLToPath(nativeIdentity)], { encoding: 'utf8' }).trim().split(' ');
  const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  writeFileSync(join(native, '.happier-test-temp-owner'), `happier-test-temp-v1\n${bootId}\n${pid}\n${token}\n${pid}\n`, { mode: 0o600 });
  utimesSync(native, 1, 1);
  const newer = mkdtempSync(join(namespace, 'commit-scratch-'));
  writeFileSync(getHappierTempDirOwnerPath(newer), JSON.stringify({
    v: 1, purpose: 'commit-scratch', pid: Number(pid), processInstanceFingerprint: 'finished',
  }));
  const observe = () => ({ availableBytes: CONTROLLER_DISK_FLOOR_BYTES - Number(existsSync(native)) });
  await reclaimRegisteredScratch(root, { observe, procRoot });
  assert.equal(existsSync(native), false);
  assert.equal(existsSync(newer), false);
});

test('the next allocation can reclaim abandoned commit scratch without waiting for disk pressure', { skip: process.platform !== 'linux' }, async t => {
  const fixture = createTempFixtureSync(t);
  const procRoot = fixture.path('proc');
  mkdirSync(procRoot);
  const directory = allocateRegisteredScratch('commit-scratch', fixture.root);
  const pid = Number(execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }));
  writeFileSync(getHappierTempDirOwnerPath(directory), JSON.stringify({
    v: 1, purpose: 'commit-scratch', pid, processInstanceFingerprint: 'finished',
  }));
  await reclaimRegisteredScratch(fixture.root, { observe: () => ({ availableBytes: 90 * 1024 ** 3 }), procRoot });
  assert.equal(existsSync(directory), false);
  assert.equal(existsSync(getHappierTempDirOwnerPath(directory)), false);
});
