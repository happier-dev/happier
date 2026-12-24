// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream, readdirSync } from 'node:fs';
import { mkdir, readdir, rm, watch } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createInterface } from 'node:readline';

import { buildStackHarnessEnv, writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { runFocusedSlot } from './focused_slot.mjs';

const GiB = 1024 ** 3;
const diskFloorBytes = 20 * GiB;
const hostAtFloor = {
  observeMemoryKiB: () => 20 * GiB / 1024,
  observeAvailableDiskBytes: () => diskFloorBytes,
};
const linux = { skip: process.platform !== 'linux', timeout: 15_000 };
const driver = fileURLToPath(new URL('./focused_slot.mjs', import.meta.url));

function startDriver(root, name, args, { memoryKiB = 20 * GiB / 1024, diskFloor = 1, env } = {}) {
  const meminfo = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readFileSync;
    fs.readFileSync = (path, ...args) => path === '/proc/meminfo' ? 'MemAvailable: ${memoryKiB} kB\\n' : read(path, ...args);
    syncBuiltinESMExports();
  `;
  return spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(meminfo)}`,
    driver, join(root, name), String(diskFloor), '16', '--', ...args],
  { env, stdio: ['pipe', 'pipe', 'pipe'] });
}

async function lockedPermits(root) {
  const directory = join(root, `focused-direct-slots-${process.getuid()}`);
  return (await readdir(directory)).filter(name => /^slot-\d+\.lock$/.test(name))
    .filter(name => spawnSync('flock', ['-n', join(directory, name), 'true']).status === 1).length;
}

function slot(root, name, { run, ...options }, host = hostAtFloor) {
  return runFocusedSlot({ execution: join(root, name), diskFloorBytes, slots: 16, ...options }, run, host);
}

test('direct slots admit at both floors and refuse before custody below either floor', linux, async t => {
  const { root } = await createTempFixture(t, { prefix: 'direct-focused-slot-' });
  const run = () => 'custody finished';
  assert.equal(await slot(root, 'at-floor', { run }), 'custody finished');
  const unexpectedRun = () => assert.fail('custody started below the host floor');
  await assert.rejects(slot(root, 'low-memory', { run: unexpectedRun }, {
    ...hostAtFloor, observeMemoryKiB: () => 20 * GiB / 1024 - 1,
  }), { code: 'HSTACK_FOCUSED_SLOT_MEMORY' });
  await assert.rejects(slot(root, 'low-disk', { run: unexpectedRun }, {
    ...hostAtFloor, observeAvailableDiskBytes: () => diskFloorBytes - 1,
  }), { code: 'HSTACK_FOCUSED_SLOT_DISK' });
  assert.equal(await slot(root, 'after-refusals', { run }), 'custody finished');
});

test('a run short of disk frees the longest unused kept checkouts before it is refused', linux, async t => {
  const { root } = await createTempFixture(t, { prefix: 'direct-focused-slot-' });
  const pool = join(root, `focused-direct-checkouts-${process.getuid()}`);
  await mkdir(pool, { mode: 0o700 });
  // Kept for another repository's store, so no run of this one can claim them.
  const kept = ['older', 'newer'].map((_, index) => join(pool, `checkout-00000000-0000-4000-8000-00000000000${index}`));
  for (const path of kept) {
    await mkdir(join(path, '.git'), { recursive: true, mode: 0o700 });
    await setTimeout(20);
  }
  const names = () => readdirSync(pool).length;
  // Each removed checkout gives its space back.
  const host = needed => ({ ...hostAtFloor, observeAvailableDiskBytes: () => diskFloorBytes - needed + (2 - names()) });
  assert.equal(await slot(root, 'one-is-enough', { run: () => 'ran' }, host(1)), 'ran');
  assert.deepEqual(readdirSync(pool), [basename(kept[1])]);
  await assert.rejects(slot(root, 'still-short', { run: () => assert.fail('started below the host floor') }, host(3)),
    { code: 'HSTACK_FOCUSED_SLOT_DISK' });
  assert.equal(names(), 0);
});

test('sixteen active custodies bound capacity, and release grants queued requests in arrival order', linux, async t => {
  const { root } = await createTempFixture(t, { prefix: 'direct-focused-slot-' });
  const entered = [];
  const pending = [];
  let samples = 0;
  const host = { ...hostAtFloor, observeMemoryKiB: () => { samples++; return hostAtFloor.observeMemoryKiB(); } };
  const submit = name => {
    const queued = Promise.withResolvers();
    const started = Promise.withResolvers();
    const complete = Promise.withResolvers();
    const signal = new AbortController();
    const settled = slot(root, name, { signal: signal.signal, onQueued: queued.resolve, run: () => {
      entered.push(name);
      started.resolve();
      return complete.promise;
    } }, host);
    settled.catch(() => {});
    pending.push({ signal, complete, settled });
    return { queued: queued.promise, started: started.promise, complete: complete.resolve, signal, settled };
  };
  try {
    const active = Array.from({ length: 16 }, (_, index) => submit(`active-${index}`));
    await Promise.all(active.map(request => request.started));
    const first = submit('first');
    await first.queued;
    const cancelled = submit('cancelled');
    await cancelled.queued;
    const last = submit('last');
    await last.queued;
    assert.equal(entered.length, 16);
    cancelled.signal.abort();
    await assert.rejects(cancelled.settled, { name: 'AbortError' });
    assert.equal(samples, 16, 'waiting requests sample neither floor before a slot frees');

    const watcher = watch(join(root, `focused-direct-slots-${process.getuid()}`));
    const queuedTransport = watcher.next();
    const disconnected = spawn(process.execPath, [driver, join(root, 'disconnected'), '1', '16', '--', 'true'],
      { stdio: ['pipe', 'pipe', 'inherit'] });
    const disconnectedExit = once(disconnected, 'close');
    let launchOutput = '';
    disconnected.stdout.on('data', chunk => { launchOutput += chunk; });
    try {
      await queuedTransport;
      disconnected.stdin.end();
      assert.deepEqual(await disconnectedExit, [130, null]);
      assert.equal(launchOutput, '');
    } finally {
      await watcher.return();
      disconnected.kill();
    }

    // The line has no end: the scheduled route never served a run that left it.
    const line = Array.from({ length: 20 }, (_, index) => submit(`line-${index}`));
    await Promise.all(line.map(request => Promise.race([request.queued, request.settled])));
    for (const request of line) request.signal.abort();
    await Promise.allSettled(line.map(request => request.settled));

    active[0].complete();
    await first.started;
    assert.equal(entered.at(-1), 'first');
    first.complete();
    await last.started;
    assert.deepEqual(entered.slice(16), ['first', 'last']);
    last.complete('later verdict');
    assert.equal(await last.settled, 'later verdict');
  } finally {
    for (const { signal, complete } of pending) {
      signal.abort();
      complete.resolve();
    }
    await Promise.allSettled(pending.map(request => request.settled));
  }
});

test('the attached driver preserves the remaining stdin and the custody exit code', linux, async t => {
  const { root } = await createTempFixture(t, { prefix: 'direct-focused-slot-' });
  const child = startDriver(root, 'run', [process.execPath, '-e',
    'process.stdin.pipe(process.stdout); process.stdin.on("end", () => { process.exitCode = 23; }); process.stderr.write("started\\n");']);
  t.after(() => child.kill());
  const completion = once(child, 'close');
  const payload = [];
  child.stdout.on('data', chunk => payload.push(chunk));
  const [begin] = await once(child.stderr, 'data');
  assert.equal(begin.toString(), 'started\n');
  const bytes = Buffer.from([0, 0x7f, 0xff, 0x0a]);
  child.stdin.end(bytes);
  assert.deepEqual(await completion, [23, null]);
  assert.deepEqual(Buffer.concat(payload), Buffer.concat([Buffer.from('[focused-slot] granted\n'), bytes]));
});


test('a host below its floors refuses before granting, and custody keeps its own exit code', linux, async t => {
  const { root } = await createTempFixture(t, { prefix: 'direct-focused-slot-' });
  for (const [options, expected, reason] of [
    [{ memoryKiB: 20 * GiB / 1024 - 1 }, 76, 'MEMORY'],
    [{ diskFloor: Number.MAX_SAFE_INTEGER }, 77, 'DISK'],
    [{}, 75, undefined],
  ]) {
    const child = startDriver(root, `outcome-${expected}`, ['bash', '-c', 'echo custody; exit 75'], options);
    t.after(() => child.kill());
    const completion = once(child, 'close');
    let output = '', error = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { error += chunk; });
    assert.deepEqual(await completion, [expected, null], output + error);
    if (reason) {
      assert.equal(output, '');
      assert.match(error, new RegExp(`refused=HSTACK_FOCUSED_SLOT_${reason}`));
    } else assert.match(output, /^custody$/m);
    child.stdin.destroy();
  }
});

test('an attached custody keeps the permit after its driver is killed, until custody exits', linux, async t => {
  const { root } = await createTempFixture(t, { prefix: 'direct-focused-slot-' });
  const fifo = join(root, 'cleanup');
  assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
  const child = startDriver(root, 'killed-driver', ['bash', '-c', `
    printf 'custody-started\n'
    read -r ignored || true
    printf 'custody-cleaning\n'
    read -r ignored < "$1"
  `, 'fixture', fifo]);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const completed = once(child, 'close');
  t.after(() => child.stdin.destroy());
  assert.equal((await lines.next()).value, '[focused-slot] granted');
  assert.equal((await lines.next()).value, 'custody-started');
  assert.equal(await lockedPermits(root), 1);
  child.kill('SIGKILL');
  assert.equal((await lines.next()).value, 'custody-cleaning');
  const heldDuringCleanup = await lockedPermits(root);
  const release = createWriteStream(fifo);
  release.end('finished\n');
  await once(release, 'close');
  assert.deepEqual(await completed, [null, 'SIGKILL']);
  assert.equal(heldDuringCleanup, 1, 'the custody shell still owns the permit after driver death');
  assert.equal(await lockedPermits(root), 0);
});

test('a direct payload runs without Vitest\'s module cache and inherits neither the slot lock nor its private descriptor', linux, async t => {
  const { root } = await createTempFixture(t, { prefix: 'direct-focused-slot-' });
  const custody = fileURLToPath(new URL('./remote_execution_custody.sh', import.meta.url));
  const { binDir } = writeFakeBin({ root, name: 'systemctl', content: `#!/bin/bash
    case "$*" in
      *LoadState*) echo loaded ;;
      *ActiveState*) echo inactive ;;
    esac
  ` });
  writeFakeBin({ root, name: 'systemd-run', content: `#!/bin/bash
    while [ "$1" != -- ]; do shift; done
    shift
    exec "$@"
  ` });
  writeFakeBin({ root, name: 'mktemp', content: `#!/bin/bash
    if [[ "$*" == '-d /var/tmp/hstack-XXXXXX' ]]; then
      mkdir -m 700 -- "$FIXTURE_CUSTODY_SCRATCH" || exit
      printf '%s\n' "$FIXTURE_CUSTODY_SCRATCH"
    else
      exec /usr/bin/mktemp "$@"
    fi
  ` });
  const env = buildStackHarnessEnv({ binDirs: [binDir], extraEnv: {
    HAPPIER_REMOTE_EXEC_OWN_JOB_SCOPE: '1', HAPPIER_REMOTE_EXEC_LIFELINE: '1',
    FIXTURE_CUSTODY_SCRATCH: join(root, 'hstack-payload'),
  } });
  const program = `
    const fs = require('node:fs');
    const links = fs.readdirSync('/proc/self/fd').map(fd => {
      try { return fs.readlinkSync('/proc/self/fd/' + fd); } catch { return ''; }
    });
    const leaked = process.env.HAPPIER_FOCUSED_SLOT_LEASE_FD || links.some(path => path.includes('focused-direct-slots-'));
    process.exit(leaked ? 99 : process.env.VITEST_FS_MODULE_CACHE !== '0' ? 98 : 81);
  `;
  const child = startDriver(root, 'payload', ['bash', custody, 'run', join(root, 'payload.pid'), 'payload',
    process.execPath, '-e', program], { env });
  t.after(() => child.kill());
  const completion = once(child, 'close');
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  try { assert.deepEqual(await completion, [81, null], output); }
  finally { child.stdin.destroy(); }
});

test('a build inside a direct payload uses its place and never asks the host for a second one', linux, async t => {
  const { root } = await createTempFixture(t, { prefix: 'direct-focused-slot-' });
  const client = new URL('../proc/admission_client.mjs', import.meta.url).href;
  const program = `
    const { runHostAdmittedTask } = await import(${JSON.stringify(client)});
    await runHostAdmittedTask({ className: 'package-dist', requireInherited: true }, async () => console.log('BUILT'));
  `;
  const { HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT: _slot, HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN: _token, ...env } = process.env;
  const child = startDriver(root, 'build', [process.execPath, '--input-type=module', '-e', program], { env });
  t.after(() => child.kill());
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  try { assert.deepEqual(await once(child, 'close'), [0, null], output); }
  finally { child.stdin.destroy(); }
  assert.match(output, /^BUILT$/mu);
});

test('runs in one slot get the same scratch path, and a leftover folder falls back to a new one', linux, async t => {
  const { root } = await createTempFixture(t, { prefix: 'direct-focused-slot-' });
  const custody = fileURLToPath(new URL('./remote_execution_custody.sh', import.meta.url));
  const { binDir } = writeFakeBin({ root, name: 'systemctl', content: '#!/bin/bash\ncase "$*" in *LoadState*) echo loaded ;; *ActiveState*) echo inactive ;; esac\n' });
  writeFakeBin({ root, name: 'systemd-run', content: '#!/bin/bash\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n' });
  const env = buildStackHarnessEnv({ binDirs: [binDir], extraEnv: { HAPPIER_REMOTE_EXEC_OWN_JOB_SCOPE: '1', HAPPIER_REMOTE_EXEC_LIFELINE: '1' } });
  const run = async name => {
    const child = startDriver(root, name, ['bash', custody, 'run', join(root, `${name}.pid`), name,
      process.execPath, '-e', 'console.log("SCRATCH=" + process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP)'], { env });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    try { assert.deepEqual(await once(child, 'close'), [0, null], output); }
    finally { child.stdin.destroy(); }
    return /^SCRATCH=(.*)$/mu.exec(output)[1];
  };
  const taken = await run('first');
  assert.match(taken, /^\/var\/tmp\/hstack-slot\d\d$/u);
  assert.equal(await run('second'), taken);
  await mkdir(taken, { mode: 0o700 });
  t.after(() => rm(taken, { recursive: true, force: true }));
  assert.notEqual(await run('leftover'), taken);
});
