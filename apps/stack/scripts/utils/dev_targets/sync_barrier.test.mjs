// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';

const control = resolve(import.meta.dirname, '../../../bin/hstack-dev-target-control');

test('a missing controller Mutagen fails before a causal flush is admitted', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-sync-missing-mutagen-' });
  const dataDir = fixture.path('mutagen/data');
  const stateDir = `/tmp/happier-sync-control-${process.getuid()}${dirname(dataDir)}`;
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const binDir = fixture.path('bin');
  await mkdir(binDir);
  // Retain the native tools the barrier needs, even on a host with Mutagen in /usr/bin.
  for (const command of ['id', 'mkdir', 'sed', 'sleep']) {
    const tool = spawnSync('/bin/sh', ['-c', 'command -p -v "$1"', 'sh', command], { encoding: 'utf8' });
    assert.equal(tool.status, 0, tool.stderr);
    await symlink(tool.stdout.trim(), fixture.path(`bin/${command}`));
  }
  const session = 'happier-missing-mutagen';
  const result = spawnSync(control, ['--sync-flush', session, '--', 'mutagen', 'sync', 'flush', session], {
    env: { ...process.env, PATH: binDir, DBUS_SESSION_BUS_ADDRESS: '', MUTAGEN_DATA_DIRECTORY: dataDir,
      HAPPIER_STACK_SYNC_PREPARE_TOOLING: '0' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 127, result.stderr);
  assert.match(result.stderr, /mutagen on PATH/i);
  await assert.rejects(stat(stateDir), { code: 'ENOENT' });
});

for (const family of ['scan', 'transition']) {
  for (const persistent of [false, true]) {
    test(`stale ${family} problems reach one fresh rescan: persistent=${persistent}`, { skip: process.platform === 'win32' }, async t => {
      const fixture = await createTempFixture(t, { prefix: 'hstack-stale-sync-' });
      const dataDir = fixture.path('mutagen/data');
      t.after(() => rm(`/tmp/happier-sync-control-${process.getuid()}${dirname(dataDir)}`, { recursive: true, force: true }));
      const { binDir } = writeFakeBin({ root: fixture.root, name: 'mutagen', content: `#!/bin/sh
case "$2" in
  flush) printf 'cycle\\n' >> "$SYNC_FIXTURE/cycles" ;;
  list)
    scan=0/0; transition=0/0
    if [ "$SYNC_PERSISTENT" = 1 ] || [ ! -e "$SYNC_FIXTURE/cycles" ]; then
      ${family}=1/0
    fi
    printf '%s|Watching|false|true|1|%s|%s|true|1|0/0|0/0|active|2|ok|0|0\\n' "$3" "$scan" "$transition"
    if [ "$scan/$transition" != 0/0/0/0 ]; then
      printf 'source/removed-link|invalid symbolic link: target is absolute\\n'
    fi
    ;;
esac
` });
      const env = { ...process.env, PATH: `${binDir}:/usr/bin:/bin`, DBUS_SESSION_BUS_ADDRESS: '', MUTAGEN_DATA_DIRECTORY: dataDir,
        SYNC_FIXTURE: fixture.root, SYNC_PERSISTENT: persistent ? '1' : '0' };
      const candidate = spawnSync('/bin/sh', [control, '--sync-check', 'happier-stale'], { env, encoding: 'utf8' });
      assert.equal(candidate.status, 0, candidate.stderr);
      await assert.rejects(readFile(fixture.path('cycles')), { code: 'ENOENT' });
      const result = spawnSync('/bin/sh', [control, '--sync-flush', 'happier-stale', '--', 'mutagen', 'sync', 'flush', 'happier-stale'], { env, encoding: 'utf8' });
      assert.equal(result.status, persistent ? 1 : 0, result.stderr);
      assert.equal(result.stdout, '');
      assert.equal(await readFile(fixture.path('cycles'), 'utf8'), persistent ? 'cycle\ncycle\n' : 'cycle\n', 'one causal flush and at most one fresh rescan');
      if (persistent) assert.match(result.stderr, /HSTACK_SYNC_PROBLEM:.*source\/removed-link/);
    });
  }
}

for (const problem of [null, 'hashed size mismatch: 12 != 13', 'permission denied']) {
  test(`causal flush settles during alpha churn: ${problem ?? 'completed transfer'}`, { skip: process.platform === 'win32' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-sync-barrier-' });
    const dataDir = fixture.path('mutagen/data');
    t.after(() => rm(`/tmp/happier-sync-control-${process.getuid()}${dirname(dataDir)}`, { recursive: true, force: true }));
    await writeFile(fixture.path('source'), 'requested source\n');
    // Mutagen is the external process boundary. Its cycle acknowledges the
    // requested bytes while subsequent alpha writes keep its state Scanning.
    const { binDir } = writeFakeBin({ root: fixture.root, name: 'mutagen', content: `#!/bin/sh
case "$2" in
  flush)
    cp "$SYNC_FIXTURE/source" "$SYNC_FIXTURE/mirror"
    printf 'cycle\\n' >> "$SYNC_FIXTURE/cycles"
    printf 'later change\\n' >> "$SYNC_FIXTURE/churn"
    ;;
  list)
    scan=0/0
    [ -z "$SYNC_FIXTURE_PROBLEM" ] || scan=1/0
    printf '%s|Scanning|false|true|1|%s|0/0|true|1|0/0|0/0|active|2|ok|0|0\\n' "$3" "$scan"
    [ -z "$SYNC_FIXTURE_PROBLEM" ] || printf 'source/churn.mjs|%s\\n' "$SYNC_FIXTURE_PROBLEM"
    ;;
esac
exit 0
` });
    const result = spawnSync('/bin/sh', [control, '--sync-flush', 'happier-churn', '--', 'mutagen', 'sync', 'flush', 'happier-churn'], {
      env: { ...process.env, PATH: `${binDir}:/usr/bin:/bin`, DBUS_SESSION_BUS_ADDRESS: '', MUTAGEN_DATA_DIRECTORY: dataDir,
        SYNC_FIXTURE: fixture.root, SYNC_FIXTURE_PROBLEM: problem ?? '' },
      encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.error, undefined, `barrier must settle after the acknowledged cycle: ${result.error?.code}`);
    assert.equal(result.status, problem ? 1 : 0, result.stderr);
    assert.equal(result.stdout, '', 'synchronization must preserve the payload output stream');
    assert.equal(await readFile(fixture.path('cycles'), 'utf8'), problem ? 'cycle\ncycle\n' : 'cycle\n', 'only a reported problem may request one fresh rescan');
    assert.equal(await readFile(fixture.path('mirror'), 'utf8'), 'requested source\n');
    if (problem) assert.match(result.stderr, /HSTACK_SYNC_PROBLEM:.*source\/churn\.mjs/);
  });
}

for (const nativeRecovery of [true, false]) {
  test(`beta staged-file ENOENT waits for the already-running native cycle: clean=${nativeRecovery}`, { skip: process.platform === 'win32' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-native-stage-recovery-' });
    const dataDir = fixture.path('mutagen/data');
    t.after(() => rm(`/tmp/happier-sync-control-${process.getuid()}${dirname(dataDir)}`, { recursive: true, force: true }));
    const { binDir } = writeFakeBin({ root: fixture.root, name: 'mutagen', content: `#!/bin/sh
snapshot() {
  printf '%s|%s|false|true|1|0/0|0/0|true|1|0/0|%s|active|%s|ok|0|0|WatchModeNoWatch|WatchModeNoWatch||sync_fixture||/fixture\\n' "$session" "$1" "$2" "$3"
  [ "$2" = 0/0 ] || printf '%s\\n' 'source/removed.ts|unable to swap file: unable to set staged file permissions: unable to set permission bits: chmod /fixture/.mutagen/staging/session-beta/ab/abcd: no such file or directory'
}
session=$3
case "$2" in
  flush) printf 'cycle\\n' >> "$SYNC_FIXTURE/cycles" ;;
  list)
    if [ -e "$SYNC_FIXTURE/native-cycle" ]; then
      snapshot Watching "$SYNC_PERSISTENT" 22
    elif [ "$(wc -l < "$SYNC_FIXTURE/cycles" 2>/dev/null)" = 2 ]; then
      snapshot Scanning 1/0 21
      : > "$SYNC_FIXTURE/second-check"
    else
      snapshot Watching 1/0 20
    fi ;;
  monitor)
    if [ -e "$SYNC_FIXTURE/second-check" ]; then
      case "$5" in
        *'|Paused|0'*)
          printf '%s|Scanning|21|sync_fixture\\n' "$session"
          : > "$SYNC_FIXTURE/native-cycle"
          printf '%s|Watching|22|sync_fixture\\n' "$session" ;;
        *)
          snapshot Scanning 1/0 21
          printf '\\n'
          : > "$SYNC_FIXTURE/native-cycle"
          snapshot Watching "$SYNC_PERSISTENT" 22
          printf '\\n' ;;
      esac
    fi ;;
esac
exit 0
` });
    const result = spawnSync('/bin/sh', [control, '--sync-flush', 'happier-staging', '--', 'mutagen', 'sync', 'flush', 'happier-staging'], {
      env: { ...process.env, PATH: `${binDir}:/usr/bin:/bin`, DBUS_SESSION_BUS_ADDRESS: '', MUTAGEN_DATA_DIRECTORY: dataDir,
        HAPPIER_STACK_SYNC_PREPARE_TOOLING: '0', SYNC_FIXTURE: fixture.root, SYNC_PERSISTENT: nativeRecovery ? '0/0' : '1/0' },
      encoding: 'utf8', timeout: 60000,
    });
    assert.equal(result.error, undefined, result.stderr);
    assert.equal(result.status, nativeRecovery ? 0 : 1, result.stderr);
    assert.equal(await readFile(fixture.path('cycles'), 'utf8'), 'cycle\ncycle\n');
    assert.equal(await readFile(fixture.path('native-cycle'), 'utf8'), '', 'the native follow-up must actually settle');
    if (!nativeRecovery) assert.match(result.stderr, /HSTACK_SYNC_PROBLEM:.*source\/removed\.ts/u);
  });
}

test('native sync barrier accepts only beta stage keys superseded by present alpha bytes', {
  skip: process.platform === 'win32',
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-sync-stage-churn-' });
  const dataDir = fixture.path('mutagen/data');
  t.after(() => rm(`/tmp/happier-sync-control-${process.getuid()}${dirname(dataDir)}`, { recursive: true, force: true }));
  const source = fixture.path('alpha');
  await mkdir(source);
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'mutagen', content: `#!/bin/sh
case "$2" in
  list) printf "%s\\n" "$FAKE_MUTAGEN_STATUS" ;;
  monitor) printf "%s\\n\\n" "$FAKE_MUTAGEN_STATUS" ;;
  flush) exit 0 ;;
esac
` });

  const sessionId = 'sync_fixture';
  const original = 'scanned bytes';
  const scanned = createHash('sha1').update(original).digest('hex');
  const stagedKey = scanned + 'a'.repeat(32);
  const missingStage = path => `${path}|unable to swap file: unable to set staged file permissions: unable to set permission bits: chmod /home/test/.mutagen/staging/${sessionId}-beta/${scanned.slice(0, 2)}/${stagedKey}: no such file or directory`;
  await writeFile(fixture.path('alpha/moved source.txt'), 'new alpha bytes');
  await writeFile(fixture.path('alpha/unchanged.txt'), original);
  const check = (betaRows, excluded = 0, alphaRows = [], alphaHost = '') => {
    const header = [
      'happier-linux', 'Watching', 'false', 'true', '1', '0/0', `${alphaRows.length}/0`,
      'true', '1', '0/0', `${betaRows.length}/${excluded}`, 'active', '2', 'ok', '0', '0',
      '', '', '', sessionId, alphaHost, source,
    ].join('|');
    return spawnSync('/bin/sh', [control,
      '--sync-flush', 'happier-linux', '--', 'mutagen', 'sync', 'flush', 'happier-linux',
    ], {
      env: {
        ...process.env,
        PATH: `${binDir}:/usr/bin:/bin`,
        DBUS_SESSION_BUS_ADDRESS: '',
        HAPPIER_STACK_SYNC_PREPARE_TOOLING: '0',
        MUTAGEN_DATA_DIRECTORY: dataDir,
        FAKE_MUTAGEN_STATUS: [header, ...alphaRows, ...betaRows].join('\n'),
      },
      encoding: 'utf8', timeout: 60000,
    });
  };
  const churn = missingStage('moved source.txt');
  const rejected = [
    [check([churn, missingStage('unchanged.txt')]), /HSTACK_SYNC_PROBLEM/u],
    [check([churn, missingStage('absent.txt')]), /HSTACK_SYNC_PROBLEM/u],
    [check([churn, 'other.txt|permission denied']), /HSTACK_SYNC_PROBLEM/u],
    [check([churn], 1), /excluded transition problems/u],
    [check([], 0, [churn]), /HSTACK_SYNC_PROBLEM/u],
    [check([churn], 0, [], 'remote-alpha'), /HSTACK_SYNC_PROBLEM/u],
  ];
  for (const [result, reason] of rejected) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, reason);
  }
  const accepted = check([churn]);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stderr, /alpha changed after scan.*moved source\.txt/u);
});
