// @happier-test-preparation source
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { spawn } from 'node:child_process';
import { once, setMaxListeners } from 'node:events';
import fs from 'node:fs';
import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { createServer, Socket } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { basisTreesRoot, INSTALL_MARKER, revisionInstallDir, revisionInstallDiskDemand } from '../../build/source_revision_install_disk.mjs';
import { withPatchedProcessEnv } from '../../testkit/core/env_scope.mjs';
import { buildNativeAdmissionFixtureEnv, installNativeAdmissionFixture } from '../../testkit/core/native_admission_fixture.mjs';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';
import { brokerAddress } from './admission_socket.mjs';
import { createAdmissionBroker, readAdmissionMemorySample } from './admission_broker.mjs';
import { DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import { requestAdmissionSample, runAdmissionCommand } from './admission_client.mjs';
import * as admissionClient from './admission_client.mjs';
import { admitWorkerDiskBudget, inspectWorkerDiskBudget, workerDiskAdditionalBytes } from '../dev_targets/worker_disk_budget.mjs';
import { COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, HEAVYWEIGHT_COMMAND_RESOURCES } from '../dev_targets/command_resources.mjs';
import { resolveCommandWorkspaceLocks, resolveRemoteCommandPolicy } from '../dev_targets/remote_commands.mjs';

// Finite cutover coverage consumes an explicitly selected pre-broker producer.
// Remove with the old admitted cohort; never reinterpret the current checkout
// as historical input after the canonical producer has changed.
const oldSourceRoot = process.env.HAPPIER_TEST_PRE_BROKER_REPO;
const legacy = { skip: process.platform !== 'linux' || !oldSourceRoot };
const clientPath = fileURLToPath(new URL('./admission_client.mjs', import.meta.url));

async function restartFixture(t) {
  // In-process clients default to the runner's cache. Disk fixtures supply their own cacheBaseDir.
  withPatchedProcessEnv(t, { HAPPIER_STACK_PM_CACHE_BASE_DIR: undefined });
  const children = new Map();
  const fixture = await createTempFixture(t, { prefix: 'hstack-client-restart-', beforeCleanup: async () => {
    for (const [child, closed] of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await closed;
    }
  } });
  const native = await installNativeAdmissionFixture({ root: fixture.root });
  await native.setMemoryObservation({ availableMemoryKiB: 100, totalMemoryKiB: 100 });
  const own = child => {
    const closed = once(child, 'close');
    children.set(child, closed);
    return { child, closed };
  };
  const start = (payload, options = [], { className = 'validation', env = {} } = {}) => {
    const client = own(spawn(process.execPath, [native.admissionClientPath, '--run',
      `--root=${native.admissionRoot}`, `--class=${className}`, '--floor-kib=1', '--machine=fixture',
      `--repo=${fixture.root}`, '--failure-id=restart-client', ...options, '--', process.execPath, '-e', payload],
    { env: { ...buildNativeAdmissionFixtureEnv(), ...env }, stdio: ['pipe', 'pipe', 'pipe'] }));
    let stdout = '', stderr = '';
    client.child.stdout.on('data', value => { stdout += value; });
    client.child.stderr.on('data', value => { stderr += value; });
    return { ...client, stdout: () => stdout, stderr: () => stderr };
  };
  return { ...fixture, native, own, start };
}

async function resetFirstBrokerRequest(fixture) {
  // Closing a real Unix socket with an unread request produces a kernel
  // reset, unlike clean EOF (which command admission already reconnects).
  const resetting = fixture.own(spawn('/usr/bin/python3', ['-c', `
import os, socket, sys
address = sys.argv[1]
listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
listener.bind(address)
listener.listen()
print('ready', flush=True)
peer, _ = listener.accept()
peer.recv(1, socket.MSG_PEEK)
listener.close()
os.unlink(address)
peer.close()
`, brokerAddress(fixture.native.admissionRoot)], { stdio: ['ignore', 'pipe', 'ignore'] }));
  const ready = createInterface({ input: resetting.child.stdout });
  assert.equal((await once(ready, 'line'))[0], 'ready');
  ready.close();
  return resetting;
}

test('a waiting client carries its arrival and reports only changed queue positions through a broker reconnect',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const requests = [];
    let firstSocket;
    const queue = (queuePosition, waitingCount) => JSON.stringify({
      kind: 'queued', queuePosition, countAhead: queuePosition - 1, waitingCount,
    }) + '\n';
    let firstArrival;
    const arrived = new Promise(resolve => { firstArrival = resolve; });
    const server = createServer(socket => {
      const lines = createInterface({ input: socket });
      lines.once('line', line => {
        requests.push(JSON.parse(line));
        if (requests.length === 1) {
          firstSocket = socket;
          firstArrival();
        } else {
          socket.end(queue(2, 3) + queue(1, 2)
            + JSON.stringify({ kind: 'refused', reason: 'HSTACK_MEMORY_BUSY', cause: 'denied for private-recipient' }) + '\n');
        }
      });
    });
    server.listen(brokerAddress(fixture.native.admissionRoot));
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const client = fixture.start('process.stdout.write("unexpected");');
    await arrived;
    assert.ok(Number.isSafeInteger(requests[0].arrivedAt), 'the admission request carries its original arrival time');
    // Cross the real clock boundary so a new timestamp cannot pass by chance.
    while (Date.now() === requests[0].arrivedAt) await new Promise(setImmediate);
    firstSocket.end(queue(2, 2));
    assert.deepEqual(await client.closed, [75, null]);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].arrivedAt, requests[0].arrivedAt);
    assert.equal(client.stdout(), '');
    const waiting = client.stderr().split('\n').filter(line => line.includes('waiting for admission'));
    assert.deepEqual(waiting.map(line => Number(line.match(/position=(\d+)/u)?.[1])), [2, 1]);
    assert.match(client.stderr(), /^HSTACK_ADMISSION_BUSY:restart-client$/mu);
    assert.doesNotMatch(client.stderr(), /private-recipient/u);
  });

test('malformed broker frames after queue progress identify the parse site without disclosing the reply',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const server = createServer(socket => {
      const lines = createInterface({ input: socket });
      lines.once('line', () => {
        socket.end(JSON.stringify({ kind: 'queued', queuePosition: 2, countAhead: 1, waitingCount: 2 }) + '\n'
          + 'private-reply-token is not JSON\n');
      });
    });
    server.listen(brokerAddress(fixture.native.admissionRoot));
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const client = fixture.start('process.stdout.write("private-argument");');
    assert.deepEqual(await client.closed, [75, null]);
    assert.equal(client.stdout(), '');
    assert.match(client.stderr(), /waiting for admission .*position=2/u);
    assert.match(client.stderr(), /SyntaxError.*phase=broker-response.*admission_client\.mjs:\d+:\d+/u);
    assert.match(client.stderr(), /^HSTACK_ADMISSION_UNAVAILABLE:restart-client$/mu);
    assert.doesNotMatch(client.stderr(), /private-|hstack-client-restart-|is not JSON/u);
  });

test('invalid prepared admission keeps its typed failure without exposing the setup or replica',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const client = fixture.start('process.stdout.write("private-argument");', ['--run-prepared-validation'], {
      env: { HAPPIER_PREPARED_VALIDATION_REPLICA: join(fixture.root, 'private-replica'),
        HAPPIER_PREPARED_VALIDATION: JSON.stringify({ setup: ['private-command', null] }) },
    });
    assert.deepEqual(await client.closed, [75, null]);
    assert.equal(client.stdout(), '');
    assert.match(client.stderr(), /HSTACK_INVALID_ADMISSION.*phase=prepared-validation/u);
    assert.match(client.stderr(), /admission refused \(HSTACK_INVALID_ADMISSION\)/u);
    assert.match(client.stderr(), /^HSTACK_ADMISSION_UNAVAILABLE:restart-client$/mu);
    assert.doesNotMatch(client.stderr(), /private-|hstack-client-restart-|valid admitted preparation command/u);

    const inherited = fixture.start('process.stdout.write("private-argument");', ['--require-inherited'], {
      env: { HAPPIER_PREPARED_VALIDATION_REPLICA: join(fixture.root, 'private-replica'),
        HAPPIER_PREPARED_VALIDATION: 'private-frame' },
    });
    assert.deepEqual(await inherited.closed, [1, null]);
    assert.match(inherited.stderr(), /SyntaxError.*phase=prepared-validation/u);
    assert.doesNotMatch(inherited.stderr(), /private-|hstack-client-restart-/u);
  });

test('admission input read errors expose the OS code without the submitted filename',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const client = fixture.start('process.stdout.write("private-argument");',
      [`--judged-files-file=${join(fixture.root, 'private-file')}`]);
    assert.deepEqual(await client.closed, [1, null]);
    assert.equal(client.stdout(), '');
    assert.match(client.stderr(), /ENOENT.*phase=client-input/u);
    assert.doesNotMatch(client.stderr(), /private-|hstack-client-restart-/u);
  });

test('queued admission reconnects survive a full broker listen queue without spinning and remain cancellable',
  { skip: process.platform !== 'linux' }, async t => {
    for (const cancel of [false, true]) await t.test(cancel ? 'cancel' : 'resume', async t => {
      const fixture = await restartFixture(t);
      const root = fixture.native.admissionRoot;
      // The nl3 restart had 360 waiters. Linux accepts backlog + 1 pending connections.
      const count = cancel ? 3 : 360;
      const server = createServer(socket => socket.end());
      server.listen(brokerAddress(root), Math.floor(count / 2));
      await once(server, 'listening');
      t.after(() => new Promise(resolve => server.close(resolve)));

      // Synchronize the first wave at the OS boundary, so libuv cannot drain the
      // listen queue while the clients are still checking the root directory.
      const connect = Socket.prototype.connect;
      const wave = [];
      const waveFinished = Promise.withResolvers();
      let attempts = 0;
      t.mock.method(Socket.prototype, 'connect', function (...args) {
        if (++attempts > count) return connect.apply(this, args);
        wave.push({ socket: this, args });
        if (wave.length === count) {
          waveFinished.resolve(Promise.allSettled(wave.map(({ socket }) => once(socket, 'connect'))));
          for (const peer of wave) connect.apply(peer.socket, peer.args);
        }
        return this;
      });
      const stop = new AbortController();
      setMaxListeners(count, stop.signal);
      const results = Promise.allSettled(Array.from({ length: count }, async () => {
        const socket = await admissionClient.connectAdmissionBroker(root, { queuedSignal: stop.signal });
        socket.destroy();
      }));
      try {
        const initial = await Promise.race([waveFinished.promise, results]);
        assert.ok(initial.some(result => result.reason?.code === 'EAGAIN'));
        await new Promise(setImmediate);
        assert.equal(attempts, count, 'a full listener must not trigger immediate reconnects');
        if (cancel) stop.abort();
        const failures = (await results).filter(result => result.status === 'rejected');
        if (cancel) {
          assert.equal(failures.length, 1);
          assert.equal(failures[0].reason, stop.signal.reason);
        } else {
          assert.equal(failures.length, 0, failures[0]?.reason?.message);
          assert.ok(attempts > count, 'the real backlog must have forced a retry');
        }
      } finally {
        stop.abort();
        await results;
      }
    });
  });

test('admitted callbacks preserve their result and failure, and refusal never runs their work',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    let availableMemoryKiB = 100;
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB, totalMemoryKiB: 100 }) });
    await broker.start();
    t.after(() => broker.close());
    const options = { root: fixture.native.admissionRoot, className: 'validation', floorKiB: 1,
      machine: 'fixture', env: buildNativeAdmissionFixtureEnv(), repoDir: fixture.root };
    const value = { refreshed: true };
    assert.equal(await admissionClient.runAdmittedTask(options, async env => {
      assert.ok(env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT);
      assert.equal((await requestAdmissionSample(fixture.native.admissionRoot)).activeCount, 1);
      return value;
    }), value);
    const expectedFailure = new Error('fixture installer failed');
    await assert.rejects(admissionClient.runAdmittedTask(options, async () => { throw expectedFailure; }),
      error => error === expectedFailure);
    availableMemoryKiB = 0;
    await assert.rejects(admissionClient.runAdmittedTask({ ...options, noWait: true },
      async () => assert.fail('a refused callback ran')), { code: 'HSTACK_MEMORY_BUSY' });
    assert.equal((await requestAdmissionSample(fixture.native.admissionRoot)).activeCount, 0);
  });

test('a source bundle that releases its slot records its peak as a finished run', { skip: process.platform !== 'linux' }, async t => {
  // windows2-linux 2026-12-23: 0 of 27 source-bundle rows carried an exit
  // status, so their 16-18 GiB peaks never corrected the 12 GiB booking.
  const fixture = await restartFixture(t);
  const peakBytes = 17 * 1024 ** 3;
  const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
    oldLockPath: join(fixture.root, 'old-admission.lock'),
    sampleResources: async () => ({ availableMemoryKiB: 64 * 1024 ** 2, totalMemoryKiB: 64 * 1024 ** 2 }),
    readSlotMemoryPeakBytes: () => peakBytes });
  await broker.start();
  t.after(() => broker.close());
  const rowsPath = join(fixture.native.admissionRoot, 'completed-slot-memory.jsonl');
  const bundleRows = async () => (await readFile(rowsPath, 'utf8').catch(() => '')).split('\n').filter(Boolean)
    .map(line => JSON.parse(line)).filter(row => row.className === 'source-bundle');
  await admissionClient.runAdmittedTask({ root: fixture.native.admissionRoot, className: 'source-bundle', floorKiB: 1024,
    machine: 'fixture', env: buildNativeAdmissionFixtureEnv(), repoDir: fixture.root }, async env => {
    await admissionClient.releaseSourceBuildAdmission(env);
    // The producer keeps serving after its bundle; the row exists before it exits.
    for (let tries = 0; tries < 200 && !(await bundleRows()).length; tries++) await new Promise(done => setTimeout(done, 10));
    const [row] = await bundleRows();
    assert.equal(row?.exitCode, 0, 'the released bundle is a finished measurement');
    assert.equal(row.cgroupMemoryPeakBytes, peakBytes);
  });
});

test('a finite checkout and an exact phase contend for the same worker filesystem',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const root = fixture.native.admissionRoot;
    const diskOptions = request => ({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'root-filesystem', availableBytes: 29_000_000_000, totalBytes: 50_000_000_000 }) });
    const memoryKiB = 128 * 1024 * 1024;
    const broker = createAdmissionBroker({ root, oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB: memoryKiB, totalMemoryKiB: memoryKiB }),
      readHostMemory: () => ({ hostAvailableMemoryKiB: memoryKiB, hostTotalMemoryKiB: memoryKiB }),
      readCpuCapacity: () => 128, readCpuPressure: () => 0,
      admitDisk: request => admitWorkerDiskBudget(diskOptions(request)),
      checkDisk: request => inspectWorkerDiskBudget(diskOptions(request)) });
    await broker.start();
    t.after(() => broker.close());

    const machine = 'fixture';
    const cacheBaseDir = join(fixture.root, 'cache');
    const env = { ...buildNativeAdmissionFixtureEnv(), HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT: root,
      HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE: machine, HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: '20000000000' };
    const checkoutEntered = Promise.withResolvers();
    const finishCheckout = Promise.withResolvers();
    const checkout = admissionClient.runHostAdmittedTask({ className: 'runtime-build',
      repoDir: join(fixture.root, 'seat'), cacheBaseDir, requiredAdditionalBytes: 7_757_864_960, env }, async () => {
      checkoutEntered.resolve();
      await finishCheckout.promise;
    });
    checkout.catch(checkoutEntered.reject);
    const exact = action => admissionClient.runAdmittedTask({ root, machine, className: 'focused-validation', floorKiB: 1,
      repoDir: join(fixture.root, 'exact'), cacheBaseDir, env, noWait: true }, action);
    try {
      await checkoutEntered.promise;
      await assert.rejects(exact(async () => 'exact phase entered while seat held disk'), { code: 'HSTACK_DISK_UNAVAILABLE' });
    } finally {
      finishCheckout.resolve();
      await checkout;
    }
    assert.equal(await exact(async () => 'exact phase entered after seat finished'), 'exact phase entered after seat finished');

    const client = fixture.start('process.exit(0)', ['--no-wait'], {
      env: { ...env, HAPPIER_STACK_PM_CACHE_BASE_DIR: cacheBaseDir, HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: '30000000001' },
    });
    assert.deepEqual(await client.closed, [75, null], client.stderr());
    assert.match(client.stderr(), /HSTACK_DISK_UNAVAILABLE.*30000000001 bytes/u);
    assert.match(client.stderr(), /^HSTACK_ADMISSION_DISK:restart-client$/mu);
  });

test('a routed finite Vitest yields only its own rotational writer through payload exit',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const { native } = fixture;
    const root = native.admissionRoot;
    const availableBytes = 40_000_000_000;
    const diskOptions = request => ({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'root-filesystem', availableBytes, totalBytes: 50_000_000_000 }) });
    const memoryKiB = 128 * 1024 * 1024;
    const memory = () => ({ availableMemoryKiB: memoryKiB, totalMemoryKiB: memoryKiB });
    const broker = createAdmissionBroker({ root, oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: ({ slots }) => readAdmissionMemorySample({ slots, readMemory: memory, readProcesses: () => new Map() }),
      readHostMemory: memory, readCpuCapacity: () => 128, readCpuPressure: () => 0, readHostLoad: () => 0,
      readIoFullPressure: () => 0, readRotationalDisk: () => true,
      admitDisk: request => admitWorkerDiskBudget(diskOptions(request)),
      checkDisk: request => inspectWorkerDiskBudget(diskOptions(request)) });
    await broker.start();
    t.after(() => broker.close());

    const cacheBaseDir = join(fixture.root, 'cache');
    const scratch = join(fixture.root, 'scratch');
    await mkdir(scratch, { mode: 0o700 });
    // The pinned package-manager binary is the subprocess boundary. Keep
    // the real client CLI, routed shell and broker protocol below this stub.
    const { binPath: pnpm } = writeFakeBin({ root: fixture.root, name: 'pnpm', content: [
      '#!/bin/sh', 'printf "vitest entered\\n"', 'cat >/dev/null',
    ].join('\n') + '\n' });
    const env = { ...buildNativeAdmissionFixtureEnv(), HAPPIER_STACK_PM_CACHE_BASE_DIR: cacheBaseDir,
      HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: '20000000000',
      HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch, TMPDIR: scratch };
    const options = { root, machine: 'fixture', floorKiB: 1, repoDir: fixture.root, cacheBaseDir, env, noWait: true };
    const probe = (minimumFreeBytes = env.HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES) => admissionClient.runAdmittedTask({
      ...options, className: 'validation', env: { ...env, HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: minimumFreeBytes },
    }, () => requestAdmissionSample(root));
    const refusesWriter = () => assert.rejects(probe(), {
      code: 'HSTACK_DISK_UNAVAILABLE', cause: 'rotational disk already has an active writer',
    });
    const vitestArgs = (...args) => [pnpm, ...args, 'useDaemonVoiceModelCatalogState.test.tsx'];
    const withPayload = async (authoredArgs, check, {
      payloadEnv = env, className = 'focused-validation-ui', component = 'apps/ui', payload = authoredArgs,
      caller = 'routed-validation', entered = 'vitest entered',
    } = {}) => {
      const { child, closed } = fixture.own(spawn(process.execPath, [native.admissionClientPath, '--run',
        `--root=${root}`, `--class=${className}`, '--floor-kib=1', '--machine=fixture',
        `--repo=${fixture.root}`, `--repo-dir=${fixture.root}`, `--component-relative-dir=${component}`, '--validation-kind=source-test',
        ...authoredArgs.map(arg => `--identity-arg=${arg}`), '--',
        'bash', '-c', 'exec "$@"', caller, ...payload],
      { env: payloadEnv, stdio: ['pipe', 'pipe', 'pipe'] }));
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      const lines = createInterface({ input: child.stdout });
      try {
        const first = await Promise.race([once(lines, 'line').then(([line]) => line), closed.then(() => stderr)]);
        assert.equal(first, entered);
        await check(child, lines);
      } finally {
        lines.close();
        child.stdin.end();
        assert.deepEqual(await closed, [0, null], stderr);
      }
    };

    for (const [mode, args] of [
      ['watch', vitestArgs('exec', 'vitest', 'run', '-w')],
      ['snapshot update', vitestArgs('exec', 'vitest', 'run', '--update')],
      ['package download', vitestArgs('dlx', 'vitest', 'run')],
      ['an authored shell command', ['bash', '-c', 'exec "$@"', 'authored-shell', ...vitestArgs('exec', 'vitest', 'run')]],
    ]) {
      await t.test(mode + ' keeps the writer', () => withPayload(args, refusesWriter));
    }
    await t.test('direct package scripts yield only for a finite Vitest without lifecycle work', async () => {
      const component = 'packages/plugins/example';
      await mkdir(join(fixture.root, component), { recursive: true });
      const scripts = {
        'test:local': 'vitest run', 'vitest:local': 'vitest',
        composite: 'vitest run && node build.mjs', hooked: 'vitest run', posthooked: 'node build.mjs',
      };
      await writeFile(join(fixture.root, component, 'package.json'), JSON.stringify({ scripts }));
      const yields = async () => assert.equal((await probe()).activeCount, 2);
      const run = (args, check) => withPayload([pnpm, ...args], check, { component, className: 'focused-validation' });
      await run(['run', '--silent', 'test:local', 'example.test.ts'], yields);
      await run(['--dir', component, 'run', 'vitest:local', 'run', 'example.test.ts'], yields);
      await run(['run', 'test:local', '--update'], refusesWriter);
      await run(['run', 'vitest:local', 'watch'], refusesWriter);
      await run(['run', 'composite'], refusesWriter);
      await run(['run', 'hooked'], refusesWriter);
      await run(['--dir', 'apps/cli', 'run', 'test:local'], refusesWriter);
    });
    await t.test('a nested Vitest cannot yield its parent writer', () => admissionClient.runAdmittedTask({
      ...options, className: 'focused-validation-ui',
    }, payloadEnv => withPayload(vitestArgs('exec', 'vitest', 'run'), refusesWriter, { payloadEnv })));

    await t.test('plain npx uses a prepared local Vitest and yields the writer only on that path', async () => {
      const { binDir } = writeFakeBin({ root: fixture.root, name: 'npx',
        content: '#!/bin/sh\nprintf "npx entered\\n"\ncat >/dev/null\n' });
      writeFakeBin({ root: fixture.root, binDirName: 'node_modules/.bin', name: 'vitest',
        content: '#!/bin/sh\nprintf "local Vitest %s:%s:%s\\n" "$#" "$1" "$2"\ncat >/dev/null\n' });
      const payloadEnv = { ...env, PATH: `${binDir}:${env.PATH}` };
      const launch = (args, entered, check) => withPayload(args, check, {
        payloadEnv, entered, caller: 'hstack-routed-vitest',
      });
      const command = ['npx', 'vitest', 'run', "file with apostrophe'.test.ts"];
      await launch(command, "local Vitest 2:run:file with apostrophe'.test.ts", async () => {
        assert.equal((await probe()).activeCount, 2);
      });
      await launch([...command, '--update'], 'npx entered', refusesWriter);
      await launch(['npx', 'vitest@4', ...command.slice(2)], 'npx entered', refusesWriter);
      await unlink(join(fixture.root, 'node_modules/.bin/vitest'));
      await launch(command, 'npx entered', refusesWriter);
    });

    await t.test('UI unit scripts hold the writer for browser preparation and yield before running shards', async () => {
      const runner = new URL('../../../../ui/scripts/runVitestShards.mjs', import.meta.url);
      const payload = [process.execPath, '--input-type=module', '-e', `
        import { runVitestShardRunPlan } from '${runner.href}';
        import { once } from 'node:events';
        console.log('vitest entered');
        await once(process.stdin, 'data');
        await runVitestShardRunPlan({ plan: [{ shardSpec: '1/1' }], concurrency: 1, startShard() {
          console.log('shard entered');
          return { promise: once(process.stdin, 'end').then(() => ({ ok: true, code: 0, signal: null })) };
        } });
      `];
      // `test:unit` is the public alias that re-enters through `test:unit:local`.
      for (const script of [['--silent', 'test:unit:local'], ['test:unit']]) {
        const args = [pnpm, 'run', ...script, 'example.test.tsx'];
        for (const flags of [[], ['--update']]) {
          await withPayload([...args, ...flags], async (child, lines) => {
            await refusesWriter();
            const started = once(lines, 'line');
            child.stdin.write('start');
            assert.deepEqual(await started, ['shard entered']);
            if (flags.length) await refusesWriter();
            else assert.equal((await probe()).activeCount, 2);
          }, { payload });
        }
      }

      // An exact tree owns the writer and runs the UI script through a nested
      // admission. The shard runner still yields the exact tree's turn after setup.
      await admissionClient.runAdmittedTask({ ...options, className: 'validation' }, async granted => {
        const exactEnv = { ...granted };
        assert.ok(exactEnv.HAPPIER_ADMISSION_DISK_SLOT);
        await admissionClient.handOffPreparedVitestWriter(exactEnv, [pnpm, 'run', 'test:unit', 'example.test.tsx'],
          { repoDir: fixture.root, componentRelativeDir: 'apps/ui' });
        await withPayload([pnpm, 'run', '--silent', 'test:unit:local', 'example.test.tsx'], async (child, lines) => {
          await refusesWriter();
          const started = once(lines, 'line');
          child.stdin.write('start');
          assert.deepEqual(await started, ['shard entered']);
          assert.ok((await probe()).activeCount >= 2);
        }, { payload, payloadEnv: exactEnv, className: 'compilation' });
      });
    });

    await t.test('the core heartbeat keeps the writer through global setup and yields at the first module', async () => {
      const reporter = new URL('../../../../../packages/tests/scripts/vitestHeartbeatReporter.mjs', import.meta.url);
      const payload = [process.execPath, '--input-type=module', '-e', `
        import Reporter from '${reporter.href}';
        import { once } from 'node:events';
        console.log('vitest entered');
        await once(process.stdin, 'data');
        await new Reporter().onTestModuleStart({ moduleId: 'suite' });
        console.log('module entered');
        process.stdin.resume();
      `];
      const wrapper = ['node', 'scripts/run-vitest-with-heartbeat.mjs', '--config', 'vitest.core.slow.config.ts'];
      const prefixed = ['env', 'CI=true', 'HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=1', ...wrapper];
      for (const args of [wrapper, prefixed, [...prefixed, '--update']]) {
        await withPayload(args, async (child, lines) => {
          await refusesWriter();
          const started = once(lines, 'line');
          child.stdin.write('start');
          assert.deepEqual(await started, ['module entered']);
          if (args.includes('--update')) await refusesWriter();
          else assert.equal((await probe()).activeCount, 2);
        }, { component: 'packages/tests', className: 'focused-validation', payload });
      }
    });

    for (const className of ['validation', 'focused-validation-ui']) {
      await t.test(`${className} permits an independent writer while retaining byte and compute reservations`, async () => {
        await withPayload(vitestArgs('exec', 'vitest', 'run'), async () => {
          const before = await requestAdmissionSample(root);
          assert.equal(before.activeCount, 1);
          assert.ok(before.reservedMemoryKiB > 0);
          assert.ok(before.reservedCpuCores > 0);
          const overlap = await probe();
          assert.equal(overlap.activeCount, 2);
          await assert.rejects(probe(String(availableBytes - workerDiskAdditionalBytes('validation'))), error => {
            assert.equal(error.code, 'HSTACK_DISK_UNAVAILABLE');
            assert.doesNotMatch(error.cause, /rotational disk/u, 'the idle test still charges bytes');
            return true;
          });
        }, { className });
      });
    }
  });

test('exact compiler and runtime builds reserve checkout and cold installation in one rotational write turn',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const { native } = fixture;
    const root = native.admissionRoot;
    const floor = 20_000_000_000;
    const checkout = workerDiskAdditionalBytes('validation');
    let availableBytes = floor + checkout;
    const disk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'root-filesystem', availableBytes, totalBytes: 50_000_000_000 }) });
    const memoryKiB = 128 * 1024 * 1024;
    const broker = createAdmissionBroker({ root, oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB: memoryKiB, totalMemoryKiB: memoryKiB }),
      readHostMemory: () => ({ hostAvailableMemoryKiB: memoryKiB, hostTotalMemoryKiB: memoryKiB }),
      readCpuCapacity: () => 128, readCpuPressure: () => 0, readIoFullPressure: () => 0, readRotationalDisk: () => true,
      admitDisk: disk, checkDisk: disk });
    await broker.start();
    t.after(() => broker.close());

    const cacheBaseDir = join(fixture.root, 'cache');
    const env = { ...buildNativeAdmissionFixtureEnv(), HAPPIER_STACK_PM_CACHE_BASE_DIR: cacheBaseDir,
      HAPPIER_STACK_STORAGE_DIR: fixture.root, HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: String(floor) };
    env.HAPPIER_GIT_WORKER_REQUEST = join(fixture.root, 'parked-request.json');
    env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP = fixture.root;
    const tree = 'a'.repeat(40);
    const installIdentity = 'b'.repeat(64);
    const demand = revisionInstallDiskDemand(basisTreesRoot(env), env);
    const dir = revisionInstallDir(basisTreesRoot(env), installIdentity);
    await writeFile(env.HAPPIER_GIT_WORKER_REQUEST, JSON.stringify({
      revisionInstalls: { [tree]: { nodeAbi: process.versions.modules, [process.arch]: installIdentity } },
    }));
    const exactEntry = join(fixture.root, 'native-owner/scripts/testing/runExactTree.mjs');
    const materialized = join(fixture.root, 'materialized');
    const compiled = join(fixture.root, 'compiled');
    const clientUrl = pathToFileURL(native.admissionClientPath).href;
    const client = await import(clientUrl);
    await mkdir(dirname(exactEntry), { recursive: true });
    // Replace the checkout and payload at their subprocess boundary. The
    // cold writer still requests an authenticated nested grant from the real broker.
    await writeFile(exactEntry, `
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { isRevisionInstallComplete } from '../../apps/stack/scripts/build/source_revision_install_disk.mjs';
import { runHostAdmittedTask } from ${JSON.stringify(clientUrl)};
await writeFile(${JSON.stringify(materialized)}, 'checkout');
if (!await isRevisionInstallComplete(${JSON.stringify(dir)}, ${JSON.stringify(installIdentity)})) {
  await runHostAdmittedTask({ className: 'dependency-install', repoDir: ${JSON.stringify(join(fixture.root, 'GREEN'))},
    ...${JSON.stringify(demand)} }, async env => {
    assert.ok(process.env.HAPPIER_ADMISSION_DISK_SLOT);
    assert.equal(env.HAPPIER_ADMISSION_DISK_SLOT, process.env.HAPPIER_ADMISSION_DISK_SLOT);
  });
}
await writeFile(${JSON.stringify(compiled)}, 'payload');
`);
    const options = { root, machine: 'fixture', floorKiB: 1, repoDir: fixture.root, cacheBaseDir, env, noWait: true };
    const holderEntered = Promise.withResolvers();
    const finishHolder = Promise.withResolvers();
    const holder = admissionClient.runAdmittedTask({ ...options, className: 'dependency-install',
      requiredAdditionalBytes: 4096 }, async () => {
      holderEntered.resolve();
      await finishHolder.promise;
    });
    holder.catch(holderEntered.reject);
    const run = (className, args) => client.runAdmissionCommand({ ...options, className,
      command: native.launcher, args: ['--heavyweight-admitted-exec', '--', process.execPath, ...args],
      authoredArgs: [process.execPath, 'scripts/workspaces/runTypeScriptCli.mjs'] });
    const exact = className => run(className, [exactEntry, '--admitted', 'GREEN', tree]);
    availableBytes += demand.requiredAdditionalBytes;
    try {
      await holderEntered.promise;
      for (const className of ['compilation-ui', 'runtime-build']) {
        assert.equal(await run(className, ['-e', '']), 0);
        assert.equal(await exact(className), 75, className);
      }
      await assert.rejects(readFile(materialized), { code: 'ENOENT' });
    } finally {
      finishHolder.resolve();
      await holder;
    }
    availableBytes--;
    assert.equal(await exact('runtime-build'), 75);
    await assert.rejects(readFile(materialized), { code: 'ENOENT' });
    availableBytes++;
    for (const className of ['compilation-ui', 'runtime-build']) assert.equal(await exact(className), 0, className);
    assert.equal(await readFile(compiled, 'utf8'), 'payload');
    await mkdir(join(dir, 'node_modules'), { recursive: true });
    await writeFile(join(dir, INSTALL_MARKER), JSON.stringify({ installIdentity, binPaths: [] }));
    availableBytes = floor + checkout;
    assert.equal(await exact('runtime-build'), 0);
    availableBytes--;
    assert.equal(await exact('runtime-build'), 75);
  });

test('two exact worktree jobs jointly acquire capacity and any free slot without blocking unrelated work',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB: 128 * 1024 * 1024, totalMemoryKiB: 128 * 1024 * 1024 }),
      readCpuCapacity: () => 128 });
    await broker.start();
    t.after(() => broker.close());
    const { tryWorkspaceBuildResources } = await import('./workspace_build_admission.mjs');
    const { callerHoldsWorkspaceBundleLock } = await import('../../../../../packages/cli-common/workspaceBundleLock.mjs');
    const first = join(fixture.root, 'worktree.lock');
    const second = join(fixture.root, 'worktree-2.lock');
    const env = buildNativeAdmissionFixtureEnv();
    const incumbent = await tryWorkspaceBuildResources({ locks: [{ path: first }], env });
    assert.equal(incumbent.acquired, true);
    const options = { root: fixture.native.admissionRoot, className: 'gate-entry-loads', floorKiB: 1,
      machine: 'fixture', env, repoDir: fixture.root };
    const stop = new AbortController();
    const jobs = [];
    const start = () => {
      const entered = Promise.withResolvers();
      const finish = Promise.withResolvers();
      const completion = admissionClient.runAdmittedTask({ ...options, signal: stop.signal,
        locks: [{ path: first, alternativePaths: [second] }],
      }, async admittedEnv => {
        entered.resolve([first, second].filter(path => JSON.parse(admittedEnv.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES)
          .some(lease => callerHoldsWorkspaceBundleLock(path, lease))));
        await finish.promise;
      });
      completion.catch(entered.reject);
      const job = { entered: entered.promise, finish: finish.resolve, completion };
      job.entered.catch(() => {});
      jobs.push(job);
      return job;
    };
    const wait = async condition => {
      const deadline = AbortSignal.timeout(3000);
      while (!await condition()) {
        if (deadline.aborted) return false;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return true;
    };
    try {
      const one = start();
      assert.equal(await wait(async () => (await requestAdmissionSample(fixture.native.admissionRoot)).activeCount === 1),
        true, 'the first job can use the second slot while the first is held');
      assert.deepEqual(await one.entered, [second]);
      const two = start();
      assert.equal(await wait(async () => (await requestAdmissionSample(fixture.native.admissionRoot)).waitingCount === 1),
        true, 'the second job waits for the pool');
      assert.equal(await admissionClient.runAdmittedTask({ ...options, className: 'validation', noWait: true },
        async () => 'unrelated work ran'), 'unrelated work ran');
      assert.equal((await requestAdmissionSample(fixture.native.admissionRoot)).activeCount, 1,
        'the queued job retained no capacity');
      await incumbent.release();
      assert.equal(await wait(async () => (await requestAdmissionSample(fixture.native.admissionRoot)).activeCount === 2),
        true, 'the second job starts when either slot opens');
      assert.deepEqual(await two.entered, [first]);
    } finally {
      stop.abort();
      await incumbent.release();
      for (const job of jobs) job.finish();
      await Promise.allSettled(jobs.map(job => job.completion));
    }
  });

test('compile-bearing gate preparation admits its nested coherence phase with one reservation',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB: 128 * 1024 * 1024, totalMemoryKiB: 128 * 1024 * 1024 }) });
    await broker.start();
    t.after(() => broker.close());
    const options = { root: fixture.native.admissionRoot, className: 'gate-entry-loads', floorKiB: 1,
      machine: 'fixture', env: { ...buildNativeAdmissionFixtureEnv(), HAPPIER_COMMIT_GATE_COMPILE: '1', HAPPIER_COMMIT_COHERENCE_SLOT: '2' },
      repoDir: fixture.root };
    await admissionClient.runAdmittedTask(options, async env => {
      const slot = env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT;
      await assert.rejects(admissionClient.runAdmittedTask({ ...options, className: 'gate-type-coherence',
        requireInherited: true, env: { ...env, HAPPIER_COMMIT_COHERENCE_SLOT: '3' } },
      async () => assert.fail('a different slot must not authenticate with this lease')),
      { code: 'HSTACK_WORKSPACE_BUILD_RESOURCES_CHANGED' });
      assert.equal(await admissionClient.runAdmittedTask({ ...options, className: 'gate-type-coherence',
        requireInherited: true, env }, async nestedEnv => {
        assert.equal(nestedEnv.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT, slot);
        assert.equal((await requestAdmissionSample(fixture.native.admissionRoot)).activeCount, 1);
        return 'compiled';
      }), 'compiled');
    });
    assert.equal((await requestAdmissionSample(fixture.native.admissionRoot)).activeCount, 0);
  });

test('non-compiling gate preparation holds no coherence lease and cannot admit a nested compiler',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB: 128 * 1024 * 1024, totalMemoryKiB: 128 * 1024 * 1024 }) });
    await broker.start();
    t.after(() => broker.close());
    const options = { root: fixture.native.admissionRoot, className: 'gate-entry-loads', floorKiB: 1,
      machine: 'fixture', env: { ...buildNativeAdmissionFixtureEnv(), HAPPIER_COMMIT_GATE_COMPILE: '' },
      repoDir: fixture.root };
    await admissionClient.runAdmittedTask(options, async env => {
      await assert.rejects(admissionClient.runAdmittedTask({ ...options, className: 'gate-type-coherence',
        requireInherited: true, env }, async () => assert.fail('unadmitted compiler ran')),
      { code: 'HSTACK_WORKSPACE_BUILD_RESOURCES_CHANGED' });
      // A separate cold coherence admission must remain possible while the light gate runs.
      assert.equal(await admissionClient.runAdmittedTask({ ...options, className: 'gate-type-coherence',
        noWait: true }, async () => 'lease available'), 'lease available');
    });
    await assert.rejects(admissionClient.runAdmittedTask({ ...options, className: 'gate-type-coherence',
      requireInherited: true }, async () => assert.fail('unadmitted compiler ran')),
    { code: 'HSTACK_ADMISSION_INHERITANCE_REQUIRED' });
  });

test('coherence slots admit two isolated worktrees and queue a third until host memory releases',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const floor = HEAVYWEIGHT_COMMAND_RESOURCES[COMMIT_TYPE_COHERENCE_ADMISSION_CLASS].memoryKiB;
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB: floor * 2, totalMemoryKiB: floor * 2 }),
      readCpuCapacity: () => 128 });
    await broker.start();
    t.after(() => broker.close());
    const options = { root: fixture.native.admissionRoot, className: 'gate-type-coherence', floorKiB: 1,
      machine: 'fixture', repoDir: fixture.root };
    const entered = [Promise.withResolvers(), Promise.withResolvers()];
    const release = [Promise.withResolvers(), Promise.withResolvers()];
    const worktrees = new Set();
    const stop = new AbortController();
    const launch = (index, slot) => admissionClient.runAdmittedTask({ ...options, noWait: index < 2, signal: stop.signal,
      env: { ...buildNativeAdmissionFixtureEnv(), HAPPIER_COMMIT_COHERENCE_SLOT: String(slot) } }, async env => {
      const worktree = join(fixture.root, `slot-${slot}`, 'worktree');
      assert.ok(!worktrees.has(worktree), 'live jobs cannot share a slot worktree');
      worktrees.add(worktree);
      if (index < 2) {
        entered[index].resolve(env);
        await release[index].promise;
      }
      worktrees.delete(worktree);
      return slot;
    });
    const first = launch(0, 1);
    const second = launch(1, 2);
    let third;
    try {
      await Promise.race([Promise.all([entered[0].promise, entered[1].promise]), first, second]);
      // Broker status watches coalesce queue-only changes. Sample after the client enters the queue.
      const queued = Promise.withResolvers();
      t.mock.method(console, 'error', message => {
        if (message.includes('waiting for admission')) queued.resolve('queued');
      });
      third = launch(2, 3);
      assert.equal(await Promise.race([queued.promise, third]), 'queued');
      assert.equal(worktrees.size, 2);
      const sample = await requestAdmissionSample(fixture.native.admissionRoot);
      assert.equal(sample.waitingCount, 1);
      assert.equal(sample.activeCount, 2);
      release[0].resolve();
      assert.equal(await third, 3);
    } finally {
      stop.abort();
      release.forEach(item => item.resolve());
      await Promise.allSettled([first, second, third]);
    }
  });

test('a pooled coherence turn uses a host slot beside an incumbent numbered turn',
  { skip: process.platform !== 'linux' }, async t => {
    // Running on a worker must not impose its compiler scope on the simulated host.
    withPatchedProcessEnv(t, { HAPPIER_DEV_TARGET_EXECUTION: '1' });
    const fixture = await restartFixture(t);
    const floor = HEAVYWEIGHT_COMMAND_RESOURCES[COMMIT_TYPE_COHERENCE_ADMISSION_CLASS].memoryKiB;
    const root = fixture.native.admissionRoot;
    const broker = createAdmissionBroker({ root, oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB: floor * 2, totalMemoryKiB: floor * 2 }),
      readCpuCapacity: () => 128 });
    await broker.start();
    t.after(() => broker.close());
    const options = { root, className: COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, floorKiB: 1, noWait: true,
      machine: 'fixture', repoDir: fixture.root };
    const env = buildNativeAdmissionFixtureEnv();
    const { assertInheritedWorkspaceBuildResources } = await import('./workspace_build_admission.mjs');
    await admissionClient.runAdmittedTask(optionsWithSlot('1'), async () => {
      await admissionClient.runAdmittedTask(optionsWithSlot('any'), async acquired => {
        assertInheritedWorkspaceBuildResources({ locks: [{ path: join(root, 'commit-type-coherence-2.lock') }], env: acquired });
        assert.equal((await requestAdmissionSample(root)).activeCount, 2);
      });
    });

    function optionsWithSlot(slot) {
      return { ...options, env: { ...env, HAPPIER_COMMIT_COHERENCE_SLOT: slot } };
    }
  });

test('a Node payload in the jobs slice skips the launcher reentry while retaining process custody',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB: 8 * 1024 * 1024, totalMemoryKiB: 16 * 1024 * 1024 }) });
    await broker.start();
    t.after(() => broker.close());
    const launcher = fileURLToPath(new URL('../../../bin/hstack-exec', import.meta.url));
    const currentCgroup = `/proc/${process.pid}/cgroup`;
    const uid = process.getuid();
    let cgroup = `0::/user.slice/user-${uid}.slice/user@${uid}.service/happier.slice/happier-jobs.slice/happier-jobs-${process.pid}-fixture.scope\n`;
    const readFileSync = fs.readFileSync;
    const fork = childProcess.fork;
    const commands = [];
    t.mock.method(fs, 'readFileSync', (path, ...args) => path === currentCgroup ? cgroup : readFileSync(path, ...args));
    t.mock.method(childProcess, 'fork', (path, args, options) => {
      if (path.endsWith('/proc.mjs')) commands.push(JSON.parse(args[1]).command);
      return fork(path, args, options);
    });
    syncBuiltinESMExports();
    try {
      const options = { root: fixture.native.admissionRoot, className: 'validation', floorKiB: 1,
        machine: 'fixture', env: buildNativeAdmissionFixtureEnv(), repoDir: fixture.root,
        command: launcher, args: ['--heavyweight-admitted-exec', '--', process.execPath, '-e', 'process.exit(7)'] };
      assert.equal(await runAdmissionCommand(options), 7);
      cgroup = '0::/outside-jobs.slice\n';
      assert.equal(await runAdmissionCommand(options), 7);
      assert.deepEqual(commands, [process.execPath, launcher]);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

test('a queued admission client spawns no processes and schedules no recurring work',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    let connection;
    let enqueue;
    const queued = new Promise(resolve => { enqueue = resolve; });
    const server = createServer(socket => {
      connection = socket;
      const lines = createInterface({ input: socket });
      lines.once('line', () => {
        socket.write(JSON.stringify({ kind: 'queued', waitingCount: 1 }) + '\n');
      });
    });
    server.listen(brokerAddress(fixture.native.admissionRoot));
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    t.mock.method(console, 'error', () => enqueue());
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let timerFires = 0;
    for (const name of ['setTimeout', 'setInterval']) {
      const schedule = globalThis[name];
      t.mock.method(globalThis, name, (callback, ...args) => schedule((...values) => {
        timerFires++;
        return callback(...values);
      }, ...args));
    }
    const processCalls = [];
    for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
      const original = childProcess[name];
      t.mock.method(childProcess, name, (...args) => {
        processCalls.push(name);
        return original(...args);
      });
    }
    syncBuiltinESMExports();
    try {
      const completion = runAdmissionCommand({ root: fixture.native.admissionRoot,
        className: 'validation', floorKiB: 1, machine: 'fixture',
        command: process.execPath, args: ['-e', 'process.exit(0)'],
        locks: [{ path: join(fixture.root, 'publication.lock') }],
        env: buildNativeAdmissionFixtureEnv(), repoDir: fixture.root });
      await queued;
      processCalls.length = 0;
      t.mock.timers.tick(60_000);
      await new Promise(setImmediate);
      assert.deepEqual(processCalls, [], 'idle capacity waiters must not launch ps or other helper processes');
      assert.equal(timerFires, 0, 'idle capacity waiters must not run timed checks');
      connection.end(JSON.stringify({ kind: 'refused', reason: 'HSTACK_MEMORY_BUSY' }) + '\n');
      assert.equal(await completion, 75);
    } finally {
      for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) childProcess[name].mock.restore();
      syncBuiltinESMExports();
      connection?.destroy();
    }
  });

test('admission reports one waiting line with enqueue facts only when capacity queues the command',
  { skip: process.platform !== 'linux' }, async t => {
    for (const mode of ['queued', 'immediate', 'older-broker']) await t.test(mode, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const queued = mode !== 'immediate';
      const fixture = await restartFixture(t);
      if (mode === 'older-broker') {
        // The pre-position producer at 6ef4c629e8 has no per-request queue fields.
        // Adapt only the network boundary; admission and payload remain real.
        const nativeWrite = Socket.prototype.write;
        t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
          if (typeof chunk === 'string' && chunk.startsWith('{')) {
            const response = JSON.parse(chunk);
            if (response.kind === 'queued') {
              delete response.queuePosition;
              delete response.countAhead;
              chunk = JSON.stringify(response) + '\n';
            }
          }
          return nativeWrite.call(this, chunk, ...args);
        });
      }
      let availableMemoryKiB = queued ? 0 : 100;
      let observed;
      const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
        oldLockPath: join(fixture.root, 'old-admission.lock'),
        sampleResources: async () => {
          observed?.();
          return { availableMemoryKiB, totalMemoryKiB: 100 };
        } });
      await broker.start();
      t.after(() => broker.close());
      const arrival = new Promise(resolve => { observed = resolve; });
      const client = fixture.start('process.stdout.write("entered");');
      await arrival;
      // A status request on the real broker serializes after the arrival's
      // first admission attempt; no polling or diagnostic timer is needed.
      const sample = await requestAdmissionSample(fixture.native.admissionRoot);
      if (queued) {
        assert.equal(sample.waitingCount, 1);
        const busy = fixture.start('process.stdout.write("unexpected");', ['--no-wait']);
        assert.deepEqual(await busy.closed, [75, null]);
        assert.equal(busy.stdout(), '');
        assert.equal(busy.stderr().split('\n').filter(line => line.includes('waiting for admission')).length, 0);
        availableMemoryKiB = 100;
        // Reconnecting demand shares the sample; external memory recovery is
        // observed by the broker's existing shared catch-up, not a new arrival.
        t.mock.timers.tick(DEFAULT_FILE_CHANGE_CATCH_UP_MS);
        await requestAdmissionSample(fixture.native.admissionRoot);
        const next = fixture.start('process.stdout.write("next");', ['--no-wait']);
        assert.deepEqual(await next.closed, [0, null], next.stderr());
        assert.equal(next.stderr().split('\n').filter(line => line.includes('waiting for admission')).length, 0);
      }
      assert.deepEqual(await client.closed, [0, null], client.stderr());
      assert.equal(client.stdout(), 'entered');
      const waiting = client.stderr().split('\n').filter(line => line.includes('waiting for admission'));
      assert.equal(waiting.length, queued ? 1 : 0);
      if (queued) {
        assert.match(waiting[0], /\bclass=validation\b/);
        assert.match(waiting[0], /\bfloorKiB=1\b/);
        assert.match(waiting[0], /\bwaiting=1\b/);
        if (mode === 'older-broker') assert.doesNotMatch(waiting[0], /\bposition=/);
        else assert.match(waiting[0], /\bposition=1, ahead=0\b/);
      }
    });
  });

test('the broker snapshot identifies waiting and recently finished judgments without exposing argv',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    let availableMemoryKiB = 100;
    let observed;
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => {
        observed?.();
        observed = undefined;
        return { availableMemoryKiB, totalMemoryKiB: 100 };
      } });
    await broker.start();
    t.after(() => broker.close());
    const root = fixture.native.admissionRoot;
    const snapshot = () => requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
    const tree = 'a'.repeat(40);
    const anotherTree = 'b'.repeat(40);
    const command = (file, trees = tree, files = ['private/a.ts', 'private/b.ts']) => [`--judged-trees=${trees}`,
      '--identity-arg=node', '--identity-arg=--test', `--identity-arg=${file}`,
      ...files.map(selected => `--judged-file=${selected}`)];
    const completed = fixture.start('process.exit(1)', command('private/customer-a.test.mjs'));
    assert.deepEqual(await completed.closed, [1, null], completed.stderr());
    const initial = await snapshot();
    assert.equal(initial.queue.recentlyFinished.length, 1);
    assert.deepEqual(initial.queue.recentlyFinished[0].treeIds, [tree]);
    assert.match(initial.queue.recentlyFinished[0].commandDigest, /^[0-9a-f]{64}$/);
    assert.equal(initial.queue.recentlyFinished[0].finishedAt <= initial.queue.sampledAt, true);

    const selection = join(fixture.root, 'selection.json');
    await writeFile(selection, JSON.stringify(['private/b.ts', 'private/a.ts']));
    availableMemoryKiB = 0;
    for (const args of [[...command('private/customer-a.test.mjs', `${tree},${anotherTree}`, []), `--judged-files-file=${selection}`],
      command('private/customer-b.test.mjs'), command('private/customer-a.test.mjs', 'private/source'),
      command('private/customer-a.test.mjs', tree, ['private/a.ts']),
      [...command(join(fixture.root, 'private/customer-a.test.mjs')), '--identity-cwd=apps/stack'],
      [...command('private/customer-a.test.mjs'), '--identity-cwd=apps/stack']]) {
      const arrival = new Promise(resolve => { observed = resolve; });
      fixture.start('process.exit(0)', args);
      await arrival;
    }
    const queued = await snapshot();
    assert.equal(queued.waitingCount, 6);
    assert.equal(queued.queue.waiting.length, 6);
    assert.deepEqual(queued.queue.waiting[0].treeIds, [tree, anotherTree]);
    assert.equal(queued.queue.waiting[0].commandDigest, initial.queue.recentlyFinished[0].commandDigest);
    assert.notEqual(queued.queue.waiting[1].commandDigest, queued.queue.waiting[0].commandDigest);
    assert.deepEqual(queued.queue.waiting[2].treeIds, []);
    assert.notEqual(queued.queue.waiting[3].commandDigest, queued.queue.waiting[0].commandDigest);
    assert.notEqual(queued.queue.waiting[4].commandDigest, queued.queue.waiting[5].commandDigest);
    assert.doesNotMatch(JSON.stringify(queued.queue), /private|customer|node --test/);
    assert.equal((await requestAdmissionSample(root)).queue, undefined);
    t.mock.timers.enable({ apis: ['Date'], now: queued.queue.sampledAt });
    t.mock.timers.tick(900_001);
    assert.deepEqual((await snapshot()).queue.recentlyFinished, []);
  });

test('ordinary admission records the checkout tree and command selection without caller flags',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const git = (...args) => childProcess.execFileSync('git', args, { cwd: fixture.root, encoding: 'utf8' }).trim();
    git('init', '--quiet');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--quiet', '--allow-empty', '-m', 'Fixture');
    const tree = git('rev-parse', 'HEAD^{tree}');
    const root = fixture.native.admissionRoot;
    const broker = createAdmissionBroker({ root, oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB: 100, totalMemoryKiB: 100 }) });
    await broker.start();
    t.after(() => broker.close());

    for (const file of ['private/first.test.mjs', 'private/first.test.mjs', 'private/second.test.mjs']) {
      const client = fixture.start('process.exit(0)', ['--identity-arg=node', '--identity-arg=--test', `--identity-arg=${file}`]);
      assert.deepEqual(await client.closed, [0, null], client.stderr());
    }
    const { queue } = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
    assert.equal(queue.recentlyFinished.length, 3);
    for (const row of queue.recentlyFinished) {
      assert.deepEqual(row.treeIds, [tree]);
      assert.match(row.commandDigest, /^[0-9a-f]{64}$/);
    }
    const [first, repeated, different] = queue.recentlyFinished;
    assert.equal(first.commandDigest, repeated.commandDigest);
    assert.notEqual(first.commandDigest, different.commandDigest);
    assert.doesNotMatch(JSON.stringify(queue), /private|first[.]test|second[.]test/);
  });

test('a broker started before a newer admission class admits it through the client-resolved disk class',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    // A long-lived worker broker keeps the catalog it loaded at startup; this
    // one knows only disk shapes, as any broker predating a new class does.
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: async () => ({ availableMemoryKiB: 100, totalMemoryKiB: 100 }),
      admitDisk: request => {
        if (!['compilation', 'validation'].includes(request.className)) {
          throw new Error(`unknown worker disk class: ${request.className}`);
        }
        return { admitted: true };
      } });
    await broker.start();
    t.after(() => broker.close());
    const client = fixture.start('process.stdout.write("compiled");', [], { className: 'compilation-ui-tsrs' });
    assert.deepEqual(await client.closed, [0, null], client.stderr());
    assert.equal(client.stdout(), 'compiled');
  });

test('a transient admission observation failure retains the client until the next successful pass',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    let failObservation = false;
    let observed;
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      sampleResources: ({ slots }) => readAdmissionMemorySample({ slots, readProcesses: () => new Map(), readMemory: async () => {
        if (failObservation) {
          observed?.();
          throw Object.assign(new Error('OS memory observation failed'), { code: 'EIO' });
        }
        return { availableMemoryKiB: 100, totalMemoryKiB: 100 };
      } }) });
    await broker.start();
    t.after(() => broker.close());
    failObservation = true;
    const failed = new Promise(resolve => { observed = resolve; });
    const client = fixture.start('process.stdout.write("entered");');
    await failed;
    const sample = await requestAdmissionSample(fixture.native.admissionRoot);
    assert.equal(sample.waitingCount, 1);
    assert.equal(client.stdout(), '');
    // The brief replaces the old terminal-refusal contract: a fresh arrival
    // is another natural pass, and must recover the original client once.
    failObservation = false;
    const next = fixture.start('process.stdout.write("next");');
    assert.deepEqual(await client.closed, [0, null], client.stderr());
    assert.deepEqual(await next.closed, [0, null], next.stderr());
    assert.equal(client.stdout(), 'entered');
    assert.doesNotMatch(client.stderr(), /admission refused/);
  });

test('a pre-admission real socket reset reconnects through broker startup and launches the payload once',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const resetting = await resetFirstBrokerRequest(fixture);
    const client = fixture.start('process.stdout.write("entered");');
    const [status, signal] = await client.closed;
    assert.equal((await resetting.closed)[0], 0);
    assert.equal(status, 0, client.stderr());
    assert.equal(signal, null);
    assert.equal(client.stdout(), 'entered', 'reconnecting admission must launch the payload exactly once');
    assert.equal((await fixture.native.brokerStatus()).activeCount, 0);
  });

test('pre-admission EOF waits for a broker socket change instead of polling its listener',
  { skip: process.platform !== 'linux', timeout: 15_000 }, async t => {
    const fixture = await restartFixture(t);
    const root = fixture.native.admissionRoot;
    const firstClose = Promise.withResolvers();
    let requests = 0;
    const listener = createServer(socket => {
      socket.once('data', () => { requests++; socket.end(firstClose.resolve); });
    });
    const closeListener = () => new Promise(resolve => listener.close(resolve));
    t.after(closeListener);
    listener.listen(brokerAddress(root));
    await once(listener, 'listening');
    const client = fixture.start('process.stdout.write("entered");');
    await Promise.race([firstClose.promise, client.closed.then(result => {
      assert.fail(`client exited before its first acquisition: ${result}: ${client.stderr()}`);
    })]);
    // Let the client process the EOF while the old endpoint is still present.
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(requests, 2, 'one attempt can retry a transient disconnect, then it must wait');
    assert.equal(client.child.exitCode, null, 'the original request must survive to the successor');

    // Removing the endpoint wakes the original client. Its existing startup
    // path brings up the real successor.
    await closeListener();
    assert.deepEqual(await client.closed, [0, null], client.stderr());
    assert.equal(client.stdout(), 'entered');
  });

test('a real socket reset retries a finite broker sample while a typed check refusal stays terminal',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const resetting = await resetFirstBrokerRequest(fixture);
    const { requestAdmissionSample } = await import(pathToFileURL(fixture.native.admissionClientPath));
    const sample = await requestAdmissionSample(fixture.native.admissionRoot);
    assert.equal((await resetting.closed)[0], 0);
    assert.equal(sample.kind, 'sample');
    assert.equal(sample.activeCount, 0);
    const refused = await requestAdmissionSample(fixture.native.admissionRoot, { kind: 'check', floorKiB: 101 });
    assert.equal(refused.kind, 'refused');
    assert.equal(refused.reason, 'HSTACK_MEMORY_CAPACITY');
  });

test('an admitted payload survives a real broker replacement without another payload or slot',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const startBroker = async () => {
      const broker = fixture.own(spawn(process.execPath,
        [join(dirname(fixture.native.admissionClientPath), 'admission_broker.mjs'), '--serve', fixture.native.admissionRoot],
        { env: buildNativeAdmissionFixtureEnv(), stdio: ['ignore', 'pipe', 'ignore'] }));
      const lines = createInterface({ input: broker.child.stdout });
      assert.equal((await once(lines, 'line'))[0], 'ready');
      lines.close();
      return broker;
    };
    const original = await startBroker();
    const client = fixture.start('process.stdout.write("entered"); process.stdin.once("data", () => process.exit(0));');
    await once(client.child.stdout, 'data');
    assert.equal((await fixture.native.brokerStatus()).activeCount, 1);
    original.child.kill('SIGKILL');
    await original.closed;
    await startBroker();
    assert.equal((await fixture.native.brokerStatus()).activeCount, 1, 'replacement must recover the same client listener');
    client.child.stdin.end('finish\n');
    assert.deepEqual(await client.closed, [0, null], client.stderr());
    assert.equal(client.stdout(), 'entered', 'broker replacement must not replay admitted work');
    assert.equal((await fixture.native.brokerStatus()).activeCount, 0);
  });

test('intentional cancellation of a queued admission settles instead of reconnecting',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const server = createServer();
    server.listen(brokerAddress(fixture.native.admissionRoot));
    await once(server, 'listening');
    const connected = once(server, 'connection');
    const client = fixture.start('process.stdout.write("unexpected");');
    const [peer] = await connected;
    peer.on('error', () => {});
    t.after(async () => { peer.destroy(); await new Promise(done => server.close(done)); });
    const lines = createInterface({ input: peer });
    assert.equal(JSON.parse((await once(lines, 'line'))[0]).kind, 'acquire');
    lines.close();
    client.child.kill('SIGTERM');
    assert.deepEqual(await client.closed, [130, null], client.stderr());
    assert.equal(client.stdout(), '');
    // A `timeout` around a queued typecheck lands here; its log must never read as a clean run.
    assert.match(client.stderr(), /interrupted by SIGTERM while queued for admission; the command was not run/);
  });

test('SIGTERM after an inherited command returns a result does not report queued cancellation',
  { skip: process.platform !== 'linux', timeout: 15_000 }, async t => {
    const fixture = await restartFixture(t);
    await fixture.native.setMemoryObservation({ availableMemoryKiB: 64 * 1024 * 1024, totalMemoryKiB: 64 * 1024 * 1024 });
    writeFakeBin({ root: fixture.root, name: 'systemctl', content: '#!/bin/sh\nexit 1\n' });
    const checker = `
      const { spawn } = require('node:child_process');
      const { createInterface } = require('node:readline');
      const launcher = process.argv[1];
      const payload = ${JSON.stringify(`
        const assert = require('node:assert/strict');
        assert.ok(process.env.TEST_PARENT_SLOT);
        assert.equal(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT, process.env.TEST_PARENT_SLOT);
        process.stdin.resume();
        console.log('native diagnostics');
      `)};
      const api = spawn('/bin/sh', [launcher, '--heavyweight-admission', '--class=compilation-cli',
        '--machine=worker', '--exec-admitted', '--', process.execPath, '-e', payload],
      { env: { ...process.env, TEST_PARENT_SLOT: process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT },
        stdio: ['pipe', 'pipe', 'inherit'] });
      createInterface({ input: api.stdout }).once('line', result => {
        console.log(result);
        // The native API closes its own wrapper after returning diagnostics.
        api.kill('SIGTERM');
      });
      api.once('close', (status, signal) => console.log(JSON.stringify({ status, signal })));
    `;
    const parent = fixture.own(spawn('/bin/sh', [fixture.native.launcher,
      '--heavyweight-admission', '--class=validation', '--machine=worker', '--',
      process.execPath, '-e', checker, fixture.native.launcher],
    { env: { ...buildNativeAdmissionFixtureEnv(), PATH: `${fixture.path('bin')}:${process.env.PATH}`,
      HAPPIER_STACK_PM_CACHE_BASE_DIR: '', HAPPIER_DEV_TARGET_EXECUTION: '1' }, stdio: ['ignore', 'pipe', 'pipe'] }));
    let stdout = '', stderr = '';
    parent.child.stdout.on('data', value => { stdout += value; });
    parent.child.stderr.on('data', value => { stderr += value; });
    assert.deepEqual(await parent.closed, [0, null], stderr);
    assert.equal(stdout, 'native diagnostics\n{"status":130,"signal":null}\n', stderr);
    assert.doesNotMatch(stderr, /while queued for admission; the command was not run/u);
  });

test('a live exact watch survives a failed successor startup and receives its new baseline',
  { skip: process.platform !== 'linux', timeout: 15_000 }, async t => {
    const fixture = await restartFixture(t);
    const root = fixture.native.admissionRoot;
    const broker = createAdmissionBroker({ root });
    await broker.start();
    t.after(() => broker.close());
    const localBroker = join(dirname(fixture.native.admissionClientPath), 'admission_broker.mjs');
    const failedStart = join(fixture.root, 'failed-succession');
    const source = await readFile(localBroker, 'utf8');
    await writeFile(localBroker, `import * as startupFS from 'node:fs';
if (!startupFS.existsSync(${JSON.stringify(failedStart)})) {
  startupFS.writeFileSync(${JSON.stringify(failedStart)}, 'started');
  process.exit(76);
}
${source}`);
    const client = await import(pathToFileURL(fixture.native.admissionClientPath));
    const watch = client.watchAdmissionSamples(root, { signal: t.signal, capacity: true });
    t.after(() => watch.return());
    const first = (await watch.next()).value;
    assert.ok(first.capacityWatchId);
    await broker.close();
    assert.equal((await watch.next()).value.kind, 'watch-disconnected');
    const replacement = (await watch.next()).value;
    assert.ok(replacement.capacityWatchId);
    assert.notEqual(replacement.capacityWatchId, first.capacityWatchId);
    assert.equal(await readFile(failedStart, 'utf8'), 'started');
  });

test('a queued client survives a failed successor startup and launches only once',
  { skip: process.platform !== 'linux', timeout: 15_000 }, async t => {
    const fixture = await restartFixture(t);
    const root = fixture.native.admissionRoot;
    const broker = createAdmissionBroker({ root, sampleResources: async () => ({ availableMemoryKiB: 0, totalMemoryKiB: 100 }) });
    await broker.start();
    t.after(() => broker.close());
    const localBroker = join(dirname(fixture.native.admissionClientPath), 'admission_broker.mjs');
    const failedStart = join(fixture.root, 'failed-succession');
    // The restarted process writes a receipt and exits before signalling readiness.
    // Later startup attempts run the original fixture broker and its real socket protocol.
    const source = await readFile(localBroker, 'utf8');
    await writeFile(localBroker, `import { existsSync as didStartupFail, writeFileSync } from 'node:fs';
if (!didStartupFail(${JSON.stringify(failedStart)})) {
  writeFileSync(${JSON.stringify(failedStart)}, 'started');
  process.exit(76);
}
${source}`);
    const client = fixture.start('process.stdout.write("entered");');
    while (broker.status().waitingCount !== 1 && client.child.exitCode === null) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(broker.status().waitingCount, 1, client.stderr());
    await broker.close();
    assert.deepEqual(await client.closed, [0, null], client.stderr());
    assert.equal(await readFile(failedStart, 'utf8'), 'started');
    assert.equal(client.stdout(), 'entered');
  });

for (const configured of ['mirror', 'dangling', 'direct', 'direct-without-ready']) {
  test(`a cold worker admission uses the account broker binding from a replica (${configured})`,
    { skip: process.platform !== 'linux' }, async t => {
      const fixture = await restartFixture(t);
      const { admissionClientPath, admissionRoot } = fixture.native;
      const replica = dirname(admissionClientPath);
      // Isolate both OS boundaries. Never connect to the test worker's own host socket.
      const socketModule = join(replica, 'admission_socket.mjs');
      await writeFile(socketModule, (await readFile(socketModule, 'utf8')).replace(
        /^export const HOST_ADMISSION_ROOT = .*;$/mu, `export const HOST_ADMISSION_ROOT = ${JSON.stringify(admissionRoot)};`));
      const account = join(fixture.root, 'worker account');
      const setup = join(fixture.root, 'worker-account.mjs');
      const direct = configured.startsWith('direct');
      await writeFile(setup, `
        import fs from 'node:fs';
        import os from 'node:os';
        import { syncBuiltinESMExports } from 'node:module';
        const info = os.userInfo();
        os.userInfo = () => ({ ...info, homedir: ${JSON.stringify(account)} });
        if (${direct} && process.argv[1] === ${JSON.stringify(admissionClientPath)}) {
          const read = fs.readFileSync;
          fs.readFileSync = (path, ...args) => path === '/proc/self/cgroup' ? '0::/\\n' : read(path, ...args);
        }
        syncBuiltinESMExports();
      `);
      withPatchedProcessEnv(t, { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(setup).href}`,
        HAPPIER_STACK_CANONICAL_HOME_DIR: join(fixture.root, 'isolated-stack') });
      const binding = join(account, '.happier-stack/admission-broker-v3.mjs');
      const mirror = join(fixture.root, 'executor');
      const script = join(mirror, 'admission_broker.mjs');
      await mkdir(dirname(binding), { recursive: true });
      await fs.promises.symlink(script, binding);
      if (configured === 'direct-without-ready') {
        await mkdir(mirror);
        await writeFile(script, 'process.exitCode = 0;\n');
      } else if (configured !== 'dangling') {
        await mkdir(mirror);
        await fs.promises.symlink(join(replica, 'admission_memory.mjs'), join(mirror, 'admission_memory.mjs'));
        const broker = join(replica, 'admission_broker.mjs');
        await copyFile(broker, script);
        await fs.promises.appendFile(script, `
          if (process.argv[2] === '--serve') appendFileSync(${JSON.stringify(join(mirror, 'scope'))},
            readFileSync('/proc/self/cgroup', 'utf8'));
        `);
        await writeFile(broker, 'process.exitCode = 76;\n');
      }
      const client = fixture.start('process.stdout.write("admitted");');
      if (configured === 'dangling' || configured === 'direct-without-ready') {
        assert.deepEqual(await client.closed, [75, null], client.stderr());
        assert.match(client.stderr(), /HSTACK_ADMISSION_UNAVAILABLE:restart-client/);
        assert.equal(fs.existsSync(brokerAddress(admissionRoot)), false);
      } else {
        assert.deepEqual(await client.closed, [0, null], client.stderr());
        assert.equal(client.stdout(), 'admitted');
        const callerScope = await readFile('/proc/self/cgroup', 'utf8');
        const brokerScope = await readFile(join(mirror, 'scope'), 'utf8');
        if (!direct && callerScope.includes(`0::/user.slice/user-${process.getuid()}.slice/`)) {
          assert.notEqual(brokerScope, callerScope);
          assert.match(brokerScope, /\/[^/]+\.service\s*$/u);
        } else {
          assert.equal(brokerScope, callerScope);
        }
      }
    });
}

test('a genuine broker startup failure remains a typed terminal refusal',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    // Child-process startup is the external boundary. The client must retain
    // this failed producer result instead of treating every failure as restart.
    await writeFile(join(dirname(fixture.native.admissionClientPath), 'admission_broker.mjs'), 'process.exitCode = 76;\n');
    const client = fixture.start('process.stdout.write("unexpected");');
    assert.deepEqual(await client.closed, [75, null]);
    assert.match(client.stderr(), /HSTACK_ADMISSION_UNAVAILABLE:restart-client/);
    assert.equal(client.stdout(), '');
  });

test('a live broker refusal stays terminal instead of requeueing the command',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    await fixture.native.setMemoryObservation({ availableMemoryKiB: 0, totalMemoryKiB: 100 });
    const client = fixture.start('process.stdout.write("unexpected");', ['--no-wait']);
    assert.deepEqual(await client.closed, [75, null]);
    assert.match(client.stderr(), /HSTACK_ADMISSION_BUSY:restart-client/);
    assert.equal(client.stdout(), '');
    const status = await fixture.native.brokerStatus();
    assert.equal(status.activeCount, 0);
    assert.equal(status.waitingCount, 0);
  });

test('an admitted parent reuses its reservation for its own nested compiler despite a larger leaf class',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    await fixture.native.setMemoryObservation({ availableMemoryKiB: 1, totalMemoryKiB: 1 });
    const parent = fixture.start(`(async () => {
      const { spawnSync } = await import('node:child_process');
      const result = spawnSync(process.execPath, [${JSON.stringify(fixture.native.admissionClientPath)}, '--run',
        '--root=' + process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT,
        '--class=compilation', '--floor-kib=2', '--machine=fixture', '--', process.execPath,
        '--input-type=module', '-e', ${JSON.stringify(`
          const { requestAdmissionSample } = await import(${JSON.stringify(pathToFileURL(fixture.native.admissionClientPath).href)});
          const sample = await requestAdmissionSample(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT);
          process.stdout.write(JSON.stringify({ active: sample.activeCount, waiting: sample.waitingCount,
            floor: process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB }));
        `)}], { env: process.env, encoding: 'utf8' });
      process.stdout.write(result.stdout);
      process.stderr.write(result.stderr);
      process.exitCode = result.status;
    })().catch(error => { console.error(error); process.exitCode = 1; });`);
    assert.deepEqual(await parent.closed, [0, null], parent.stderr());
    assert.deepEqual(JSON.parse(parent.stdout()), { active: 1, waiting: 0, floor: '1' });
    assert.equal((await fixture.native.brokerStatus()).activeCount, 0);
  });

test('failed modern inheritance diagnoses missing and mismatched fields without their values', async t => {
  for (const identity of [{}, {
    HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT: '/private-parent-root',
    HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE: 'private-parent-machine',
    HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT: 'private-parent-slot',
  }]) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { runAdmittedTask } from ${JSON.stringify(pathToFileURL(clientPath).href)};
      try {
        await runAdmittedTask({ root: '/private-child-root', machine: 'private-child-machine',
          requireInherited: true, env: ${JSON.stringify(identity)} }, () => { throw new Error('unexpected payload'); });
      } catch (error) { process.stdout.write(error.code ?? error.message); }
    `], { env: buildNativeAdmissionFixtureEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    assert.deepEqual(await once(child, 'close'), [0, null]);
    assert.equal(stdout, 'HSTACK_ADMISSION_INHERITANCE_REQUIRED');
    assert.match(stderr, /ROOT=(?:absent|mismatched)/);
    assert.match(stderr, /MACHINE=(?:absent|mismatched)/);
    assert.match(stderr, identity.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT ? /SLOT=present/ : /SLOT=absent/);
    assert.equal(stderr.trim().split('\n').length, 1);
    assert.doesNotMatch(stderr, /private-/);
  }
});

test('an admitted worker runs nested public scripts inline and refuses a routing request',
  { skip: process.platform !== 'linux', timeout: 30_000 }, async t => {
    const fixture = await restartFixture(t);
    const trace = fixture.path('acquisitions');
    const preload = fixture.path('observe-socket.mjs');
    // Observe only the OS socket write boundary; the real broker and launcher run unchanged.
    await writeFile(preload, `import { Socket } from 'node:net';
import { appendFileSync } from 'node:fs';
const write = Socket.prototype.write;
Socket.prototype.write = function (chunk, ...args) {
  if (typeof chunk === 'string' && chunk.startsWith('{"kind":"acquire"')) {
    appendFileSync(${JSON.stringify(trace)}, chunk);
  }
  return write.call(this, chunk, ...args);
};
`);
    await writeFile(trace, '');
    await fixture.native.setMemoryObservation({ availableMemoryKiB: 64 * 1024 * 1024, totalMemoryKiB: 64 * 1024 * 1024 });
    const bin = fixture.path('bin');
    const { NODE_TEST_CONTEXT, ...env } = buildNativeAdmissionFixtureEnv();
    writeFakeBin({ root: fixture.root, name: 'systemctl', content: '#!/bin/sh\nexit 1\n' });
    const repoDir = join(dirname(fixture.native.launcher), '../../..');
    const component = join(repoDir, 'apps/server');
    const manifest = JSON.parse(await readFile(new URL('../../../../server/package.json', import.meta.url), 'utf8'));
    await mkdir(component, { recursive: true });
    const smoke = join(component, 'nested.test.mjs');
    await writeFile(smoke, `
      import assert from 'node:assert/strict';
      assert.equal(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT, process.env.TEST_PARENT_SLOT);
      console.log(process.argv.at(-1) === 'public-operand' ? 'public-script' : 'nested');
    `);
    // Keep both repository script definitions. The database test process is the leaf boundary.
    writeFakeBin({ root: fixture.root, name: 'vitest', content: '#!/bin/sh\nexec "$TEST_NODE" "$TEST_DB_LEAF" "$@"\n' });
    await writeFile(join(component, 'package.json'), JSON.stringify({
      name: '@happier-dev/server',
      scripts: {
        'test:db-contract': manifest.scripts['test:db-contract'],
        'test:db-contract:local': manifest.scripts['test:db-contract:local'],
      },
    }));
    const workerEnv = { ...env, PATH: `${bin}:${process.env.PATH}`, npm_config_manage_package_manager_versions: 'false',
      TEST_NODE: process.execPath, TEST_DB_LEAF: smoke,
      NODE_OPTIONS: `${env.NODE_OPTIONS} --import=${pathToFileURL(preload).href}`,
      HAPPIER_STACK_HOME_DIR: fixture.root, HAPPIER_STACK_PM_CACHE_BASE_DIR: '', HAPPIER_DEV_TARGET_EXECUTION: '1' };
    // The outer shell stands in for a dispatched validation. Declare the
    // dependency reader its nested validation inherits from the real launcher.
    const policy = resolveRemoteCommandPolicy([process.execPath, '--test', smoke], { cwd: repoDir, repoRoot: repoDir, env: workerEnv });
    const locks = resolveCommandWorkspaceLocks(policy, repoDir, workerEnv);
    const parent = fixture.own(spawn('/bin/sh', [fixture.native.launcher,
      '--heavyweight-admission', '--class=focused-validation', '--machine=worker', `--workspace-locks=${JSON.stringify(locks)}`, '--',
      '/bin/bash', '-c', [
        'set -eu',
        'export TEST_PARENT_SLOT="$HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT"',
        '/bin/sh "$1" --heavyweight-admission --class=focused-validation --require-inherited -- /usr/bin/printf inherited',
        'status=0; /bin/sh "$1" --allow-target --target=other-worker -- /usr/bin/printf bad-dispatch || status=$?',
        'printf " target=%s\\n" "$status"',
        'local_status=0; /bin/sh "$1" --local -- "$2" --test "$3" || local_status=$?',
        'public_status=0; pnpm --dir "$4" run --silent test:db-contract public-operand || public_status=$?',
        'printf "local=%s public=%s\\n" "$local_status" "$public_status"',
      ].join('\n'), 'nested-admission', fixture.native.launcher, process.execPath, smoke, component],
    { cwd: repoDir, env: workerEnv, stdio: ['ignore', 'pipe', 'pipe'] }));
    let stdout = '', stderr = '';
    parent.child.stdout.on('data', value => { stdout += value; });
    parent.child.stderr.on('data', value => { stderr += value; });
    assert.deepEqual(await parent.closed, [0, null], stderr);
    assert.match(stdout, /inherited/);
    assert.match(stdout, /target=64[\s\S]*local=0 public=0/u, `${stdout}\n${stderr}`);
    assert.doesNotMatch(stdout, /bad-dispatch/u);
    assert.equal((stderr.match(/HSTACK_NESTED_WORKER_DISPATCH/g) ?? []).length, 1, stderr);
    assert.match(stdout, /public-script/u);
    assert.match(stdout, /nested/, stderr);
    assert.equal((await readFile(trace, 'utf8')).trim().split('\n').length, 1,
      'one outer acquisition and zero nested acquisitions');
    assert.equal((await fixture.native.brokerStatus()).activeCount, 0, 'payload exit releases the reservation');
  });

test('a malformed broker response fails instead of reconnecting a finite read',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const server = createServer(peer => {
      peer.on('error', () => {});
      peer.once('data', () => peer.end('{malformed\n'));
    });
    server.listen(brokerAddress(fixture.native.admissionRoot));
    await once(server, 'listening');
    t.after(() => new Promise(done => server.close(done)));
    const { requestAdmissionSample } = await import(pathToFileURL(fixture.native.admissionClientPath));
    await assert.rejects(requestAdmissionSample(fixture.native.admissionRoot), SyntaxError);
  });

async function oldParent(t) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-old-parent-', registerCleanup: false });
  let newAdmission, trap, parent, exited;
  const peers = new Set();
  t.after(async () => {
    try {
      if (parent) {
        parent.stdin.end();
        if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGTERM');
        await exited;
      }
    } finally {
      for (const peer of peers) peer.destroy();
      if (trap?.listening) await new Promise(resolveClosed => trap.close(resolveClosed));
      await newAdmission?.cleanup();
      await fixture.cleanup();
    }
  });
  const { installNativeAdmissionFixture: installOldFixture } = await import(pathToFileURL(
    join(oldSourceRoot, 'apps/stack/scripts/testkit/core/native_admission_fixture.mjs')));
  // The canonical old fixture preserves its producer/helper closure and real
  // observer arithmetic. Null selects an empty OS snapshot, never host owners.
  const { launcher, admissionRoot } = await installOldFixture({ root: fixture.root, observedPidsPath: null });
  assert.ok(admissionRoot.startsWith(fixture.root + '/'), 'old records must remain in the private fixture');
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'awk', content: `#!/bin/sh
case "$*" in */proc/meminfo*) printf '134217728 134217728\\n' ;; *) exec /usr/bin/awk "$@" ;; esac
` });
  await mkdir(admissionRoot, { recursive: true, mode: 0o700 });
  // Numeric-UID root activation renames the new authority. The old admitted
  // parent keeps its original root and identity; the new client requests the
  // different canonical root and must authenticate inheritance read-only.
  newAdmission = await createTempFixture(t, { parentDir: '/tmp', prefix: 'ha-client-', registerCleanup: false });
  const clientAdmissionRoot = newAdmission.root;
  let brokerConnections = 0;
  trap = createServer(socket => {
    brokerConnections++;
    peers.add(socket);
    socket.once('close', () => peers.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.resume();
    socket.end(JSON.stringify({ kind: 'refused', reason: 'HSTACK_MEMORY_BUSY' }) + '\n');
  });
  trap.listen(brokerAddress(clientAdmissionRoot));
  await once(trap, 'listening');
  const driver = fixture.path('old-parent.mjs');
  await writeFile(driver, `
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const identityKey = 'HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN';
const root = process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT;
const [pid, birth] = process.env[identityKey].split(':');
const original = join(root, 'owners', pid + '-' + birth);
process.stdout.write('ready\\n');
for await (const mode of createInterface({ input: process.stdin })) {
  const env = { ...process.env };
  let forged;
  if (mode === 'stale') {
    env[identityKey] = pid + ':0';
    forged = join(root, 'owners', pid + '-0');
    mkdirSync(forged);
    writeFileSync(join(forged, 'process'), pid + ' 0\\n');
    for (const field of ['machine', 'class']) copyFileSync(join(original, field), join(forged, field));
  }
  if (mode === 'machine') env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE = 'wrong-machine';
  if (mode === 'mixed') env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT = pid;
  const result = spawnSync(process.execPath, [${JSON.stringify(clientPath)}, '--run',
    '--root=' + ${JSON.stringify(clientAdmissionRoot)}, '--class=native-source-test', '--floor-kib=1048576',
    '--machine=' + env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE,
    ...(mode === 'ordinary' ? [] : ['--require-inherited']), '--', process.execPath,
    '-e', 'process.stdout.write("nested");'], { env, encoding: 'utf8' });
  if (forged) rmSync(forged, { recursive: true });
  process.stdout.write(JSON.stringify({ status: result.status, stdout: result.stdout }) + '\\n');
}
`);
  const env = { ...buildNativeAdmissionFixtureEnv(), PATH: `${binDir}:${process.env.PATH}`,
    HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_STACK_PM_CACHE_BASE_DIR: '',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1' };
  parent = spawn('/bin/sh', [launcher, '--heavyweight-admission', '--class=native-source-test',
    '--machine=worker', '--', process.execPath, driver], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  exited = once(parent, 'close');
  const exitFailure = ([code, signal]) => new Error('private old parent closed before response: '
    + JSON.stringify({ code, signal }));
  const lines = createInterface({ input: parent.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const result = await Promise.race([lines.next(), exited.then(status => {
      throw exitFailure(status);
    })]);
    if (result.done) throw exitFailure(await exited);
    return result.value;
  };
  assert.equal(await next(), 'ready', 'the original launcher must admit the private old parent');
  const ownerNames = await readdir(join(admissionRoot, 'owners'));
  assert.equal(ownerNames.length, 1);
  const owner = join(admissionRoot, 'owners', ownerNames[0]);
  const fields = ['process', 'class', 'machine'];
  const before = await Promise.all(fields.map(field => readFile(join(owner, field))));
  return { fixture, parent, run: async mode => {
    parent.stdin.write(mode + '\n');
    return JSON.parse(await next());
  }, connections: () => brokerConnections,
  unchanged: async () => (await Promise.all(fields.map(field => readFile(join(owner, field)))))
    .every((value, index) => value.equals(before[index])) };
}

test('a live old-format admitted parent passes required and ordinary nested children without another admission',
  legacy, async t => {
    const owner = await oldParent(t);
    const required = await owner.run('required');
    const ordinary = await owner.run('ordinary');
    assert.equal(required.status, 0, 'the admitted old parent must satisfy inherited admission');
    assert.equal(ordinary.status, 0, 'an ordinary nested child must reuse the same admitted parent');
    assert.equal(required.stdout, 'nested');
    assert.equal(ordinary.stdout, 'nested');
    assert.equal(owner.connections(), 0, 'old-parent inheritance must never request a broker slot');
    assert.equal(await owner.unchanged(), true, 'the adapter must preserve the original owner record');
  });

test('old-format inheritance refuses a forged incarnation, mismatched machine and mixed modern slot',
  legacy, async t => {
    const owner = await oldParent(t);
    for (const mode of ['stale', 'machine', 'mixed']) {
      const result = await owner.run(mode);
      assert.equal(result.status, 1, 'unproven old admission must be refused');
      assert.equal(result.stdout, '');
    }
    assert.equal(owner.connections(), 0);
    assert.equal(await owner.unchanged(), true);
  });

test('placement leaves inline programs and option values on the selected worker', () => {
  const entry = (...args) => admissionClient.admissionCommandIdentity({ command: 'pnpm', args: ['exec', ...args], forPlacement: true }).entry;
  assert.equal(entry('node', '--test', 'private.test.mjs'), 'node --test');
  assert.equal(entry('node', '--conditions=happier-source', '--import=./setup.mjs', '--test', 'private.test.mjs'), 'node --test');
  assert.equal(entry('node', '--import', './private-loader.mjs', '--test', 'private.test.mjs'), 'node --test');
  assert.equal(entry('node', '-r', 'setup', '--enable-source-maps', 'scripts/suite.mjs'), 'node scripts/suite.mjs');
  assert.equal(entry('node', 'scripts/suite.mjs', 'private.test.mjs'), 'node scripts/suite.mjs');
  assert.equal(entry('node', '--eval=void(0)', 'private.test.mjs'), 'node');
  assert.equal(entry('bash', '-c', 'private/input'), 'bash');
});

test('a command identity names the program it runs, not its env prefix or package-manager launcher', () => {
  // P03-INFRA-SWEEP-5 (2026-11-18): `env HAPPIER_E2E_…=1 pnpm run …` became the identity
  // `env HAPPIER_E2E_…=1` and `pnpm exec node <script>` became `pnpm exec node`, so a core
  // e2e run (recorded peak 4.2 GiB as `node <script>`) missed its record and reserved 33 GiB
  // as the controller head, while unrelated `pnpm exec node` scripts shared one peak.
  const identity = (...argv) => admissionClient.admissionCommandIdentity({ repoDir: '/r', cwd: '/r', command: argv[0], args: argv.slice(1) }).entry;
  const script = 'packages/tests/scripts/run-extended-db-docker.mjs';
  const direct = identity('node', script, '--db', 'postgres');
  assert.equal(direct, `node ${script}`);
  assert.equal(identity('pnpm', 'exec', 'node', script, '--mode', 'e2e'), direct);
  assert.equal(identity('env', 'A=1', 'B=2', 'node', script), direct);
  assert.equal(identity('/usr/bin/env', 'A=1', 'pnpm', 'run', 'test:e2e:core:postgres:docker', '--e2e-file', 'x.ts'),
    identity('pnpm', 'run', 'test:e2e:core:postgres:docker', '--e2e-file', 'y.ts'));
  assert.notEqual(identity('pnpm', 'exec', 'node', 'scripts/a.mjs'), identity('pnpm', 'exec', 'node', 'scripts/b.mjs'));
  // Unchanged forms keep their recorded keys.
  assert.equal(identity('pnpm', 'run', 'test:local', '--run', 'x.test.tsx'), 'pnpm run test:local');
  assert.equal(identity('node', '--test', 'a.test.mjs'), 'node --test');
  assert.equal(identity('node', '--import', './private-loader.mjs', '--test', 'a.test.mjs'), 'node --test');
  assert.equal(identity('node', '--eval=run()', 'private.txt'), 'node');
  assert.equal(identity('node', '-e', 'run()'), 'node');
  // A tool is its own identity: its arguments (subcommands, file lists) never split it.
  // b50ffd2d5eb peeled `pnpm exec vitest run <files>` to `vitest run <file>`, a new identity
  // per test file that took the class's related maximum (9 GiB instead of 1.5 GiB).
  assert.equal(identity('pnpm', 'exec', 'vitest', 'run', 'sources/a.test.ts'), 'vitest');
  assert.equal(identity('npx', 'vitest', 'run', 'sources/b.test.ts'), 'vitest');
  assert.equal(identity('vitest', 'sources/c.test.ts'), 'vitest');
});

test('an exact grant carries two judgments only for the published dependency basis', {
  skip: process.platform !== 'linux',
}, async t => {
  const fixture = await restartFixture(t);
  const acquisitions = [];
  const peer = createServer(socket => {
    const admittedAt = Date.now();
    const slotAddress = fixture.path('slot');
    const lines = createInterface({ input: socket });
    lines.on('line', line => {
      const frame = JSON.parse(line);
      if (frame.kind === 'acquire') {
        acquisitions.push(frame);
        socket.write(JSON.stringify({ kind: 'reserved', floorKiB: frame.floorKiB, slotAddress }) + '\n');
      }
      if (frame.kind === 'ready') {
        socket.write(JSON.stringify({ kind: 'admitted', slotId: 'fixture', admittedAt }) + '\n');
      }
    });
  });
  peer.listen(brokerAddress(fixture.native.admissionRoot));
  await once(peer, 'listening');
  t.after(() => new Promise(resolve => peer.close(resolve)));
  const red = 'a'.repeat(40);
  const green = 'b'.repeat(40);
  const installIdentity = 'c'.repeat(64);
  const scratch = fixture.path('scratch');
  const storage = fixture.path('storage');
  await mkdir(scratch, { mode: 0o700 });
  const request = { red, green, command: ['pnpm', 'exec', 'vitest', 'run', 'one.test.ts'],
    tests: ['one.test.ts'], component: 'apps/stack', resourceClass: 'focused-validation',
    revisionInstalls: { [red]: { nodeAbi: process.versions.modules, [process.arch]: installIdentity } } };
  const admission = await admissionClient.projectExactAdmission({ repoDir: fixture.root, request, phase: 'RED' });
  const launch = pair => fixture.start('process.exit(42)', ['--no-wait', `--exact-admission=${JSON.stringify({ ...admission, ...pair })}`], {
    className: request.resourceClass,
    env: { HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch, HAPPIER_STACK_STORAGE_DIR: storage,
      HAPPIER_STACK_PM_CACHE_BASE_DIR: fixture.root },
  });
  const cold = launch({ pairedJudgmentTreeId: green });
  assert.deepEqual(await cold.closed, [42, null], cold.stderr());
  assert.deepEqual(acquisitions.at(-1).judgment.treeIds, [red]);
  assert.match(cold.stderr(), /^HSTACK_ADMISSION_GRANT:restart-client:fixture:\d+$/mu);
  const install = join(storage, 'source-revision-trees', 'installs', installIdentity);
  await mkdir(join(install, 'node_modules'), { recursive: true });
  await writeFile(join(install, '.happier-revision-tree.json'), JSON.stringify({ installIdentity, binPaths: [] }));
  const legacyCarrier = launch({ pairedTreeId: green });
  assert.deepEqual(await legacyCarrier.closed, [42, null], legacyCarrier.stderr());
  assert.deepEqual(acquisitions.at(-1).judgment.treeIds, [red]);
  assert.match(legacyCarrier.stderr(), /^HSTACK_ADMISSION_GRANT:restart-client:fixture:\d+$/mu);
  const warm = launch({ pairedJudgmentTreeId: green });
  assert.deepEqual(await warm.closed, [42, null], warm.stderr());
  assert.deepEqual(acquisitions.at(-1).judgment.treeIds, [red, green]);
  assert.match(warm.stderr(), /^HSTACK_ADMISSION_GRANT:restart-client:fixture:\d+:pair$/mu);
});

test('a focused primary rejects an unclaimed legacy grant and releases its slot before the next offer', {
  skip: process.platform !== 'linux',
}, async t => {
  const fixture = await restartFixture(t);
  const scratch = fixture.path('command');
  await mkdir(scratch, { mode: 0o700 });
  const slotAddress = fixture.path('slot');
  const offers = [];
  const broker = createServer(socket => {
    createInterface({ input: socket }).on('line', line => {
      const frame = JSON.parse(line);
      if (frame.kind === 'acquire') {
        offers.push(frame);
        socket.write(JSON.stringify({ kind: 'reserved', floorKiB: frame.floorKiB, slotAddress }) + '\n');
      } else if (frame.kind === 'ready') {
        socket.write(JSON.stringify({ kind: 'admitted', slotId: 'primary-slot', admittedAt: Date.now(),
          ...(offers.length > 1 ? { focusedSourceClaimed: true } : {}) }) + '\n');
      }
    });
  });
  broker.listen(brokerAddress(fixture.native.admissionRoot));
  await once(broker, 'listening');
  t.after(() => new Promise(resolve => broker.close(resolve)));
  const green = 'b'.repeat(40);
  const identity = 'c'.repeat(64);
  const request = { green, command: ['pnpm', 'exec', 'vitest', 'run', 'one.test.ts'],
    tests: ['one.test.ts'], component: 'apps/cli', resourceClass: 'focused-validation-cli', focusedWorktree: true,
    revisionInstalls: { [green]: { nodeAbi: process.versions.modules, [process.arch]: identity } } };
  const admission = await admissionClient.projectExactAdmission({ repoDir: fixture.root, request, phase: 'GREEN' });
  const launch = () => fixture.start(`process.exit(process.env.HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED === '${identity}' ? 42 : 43)`, [
    '--no-wait', `--exact-admission=${JSON.stringify({ ...admission, requiredFocusedSourceRepo: 'store/repo.git' })}`,
  ], { className: request.resourceClass, env: { HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch,
    HAPPIER_STACK_PM_CACHE_BASE_DIR: fixture.root } });
  const legacy = launch();
  assert.deepEqual(await legacy.closed, [75, null], legacy.stderr());
  assert.ok(offers[0].requiredFocusedSourceRepo);
  assert.match(legacy.stderr(), /^HSTACK_ADMISSION_PRE_GRANT:restart-client:HSTACK_FOCUSED_CHECKOUT_UNAVAILABLE$/mu);
  assert.doesNotMatch(legacy.stderr(), /HSTACK_ADMISSION_GRANT/u);
  const claimed = launch();
  assert.deepEqual(await claimed.closed, [42, null], claimed.stderr());
  assert.match(claimed.stderr(), /^HSTACK_ADMISSION_GRANT:restart-client:primary-slot:/mu);
});

test('an exact compiler test suite asks the broker for its own peak record', {
  skip: process.platform !== 'linux',
}, async t => {
  const fixture = await restartFixture(t);
  const acquired = [];
  const broker = createServer(socket => {
    createInterface({ input: socket }).on('line', line => {
      const request = JSON.parse(line);
      if (request.kind === 'acquire') {
        acquired.push(request);
        socket.write(JSON.stringify({ kind: 'reserved', floorKiB: request.floorKiB, slotAddress: fixture.path('suite-slot') }) + '\n');
      } else if (request.kind === 'ready') {
        socket.write(JSON.stringify({ kind: 'admitted', slotId: 'suite-slot', admittedAt: Date.now() }) + '\n');
      }
    });
  });
  broker.listen(brokerAddress(fixture.native.admissionRoot));
  await once(broker, 'listening');
  t.after(() => new Promise(resolve => broker.close(resolve)));
  const request = { green: 'b'.repeat(40), command: ['pnpm', 'run', 'test:unit'], tests: [], component: 'apps/ui',
    resourceClass: 'compilation', compilerTestSuite: true };
  const projected = await admissionClient.projectExactAdmission({ repoDir: fixture.root, request, phase: 'GREEN' });
  const run = fixture.start('process.exit(42)', ['--no-wait', `--exact-admission=${JSON.stringify(projected)}`],
    { className: request.resourceClass });
  assert.deepEqual(await run.closed, [42, null], run.stderr());
  assert.equal(acquired[0]?.compilerTestSuite, true);
});

test('a checkout seed batch starts only when its scratch filesystem receives the full reservation', {
  skip: process.platform !== 'linux',
}, async t => {
  const { focusedCheckoutSeedDiskBytes } = await import('../dev_targets/command_resources.mjs');
  const { stat } = await import('node:fs/promises');
  const fixture = await restartFixture(t);
  const scratch = fixture.path('seed-scratch');
  await mkdir(scratch, { mode: 0o700 });
  const device = String((await stat(scratch)).dev);
  const bytes = focusedCheckoutSeedDiskBytes(3);
  const acquired = [];
  const retainedBroker = createServer(socket => {
    createInterface({ input: socket }).on('line', line => {
      const request = JSON.parse(line);
      if (request.kind === 'acquire') {
        acquired.push(request);
        const diskReservations = [{ device, bytes: acquired.length === 1 ? bytes - 1 : bytes }];
        socket.write(JSON.stringify({ kind: 'reserved', floorKiB: request.floorKiB,
          slotAddress: fixture.path('seed-slot'), diskReservations }) + '\n');
      } else if (request.kind === 'ready') {
        socket.write(JSON.stringify({ kind: 'admitted', slotId: 'seed-slot', admittedAt: Date.now() }) + '\n');
      }
    });
  });
  retainedBroker.listen(brokerAddress(fixture.native.admissionRoot));
  await once(retainedBroker, 'listening');
  t.after(() => new Promise(resolve => retainedBroker.close(resolve)));
  const request = { green: 'b'.repeat(40), command: ['pnpm', 'exec', 'vitest', 'run', 'one.test.ts'],
    tests: ['one.test.ts'], component: 'apps/cli', resourceClass: 'focused-validation-cli', focusedWorktree: true };
  const projected = await admissionClient.projectExactAdmission({ repoDir: fixture.root, request, phase: 'GREEN' });
  const launch = () => fixture.start("process.exit(process.env.HAPPIER_EXACT_FOCUSED_SEED_COUNT === '3' ? 42 : 43)", [
    '--no-wait', `--exact-admission=${JSON.stringify({ ...projected, seedFocusedCheckoutCount: 3 })}`,
  ], { className: request.resourceClass, env: { HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch,
    HAPPIER_STACK_PM_CACHE_BASE_DIR: fixture.root } });
  const underfunded = launch();
  assert.notDeepEqual(await underfunded.closed, [42, null], underfunded.stderr());
  assert.match(underfunded.stderr(), /HSTACK_DISK_UNAVAILABLE/u);
  const fullyFunded = launch();
  assert.deepEqual(await fullyFunded.closed, [42, null], fullyFunded.stderr());
  assert.deepEqual(acquired.map(row => row.requiredAdditionalBytes), [bytes, bytes]);
});

for (const handback of [true, false]) test(handback
  ? 'the scoped carrier forwards only an authenticated pre-test build handback after custody exits'
  : 'a scoped carrier preserves pair grants and forwards test starts from the admitted control pipe', {
  skip: process.platform !== 'linux', timeout: 90_000,
}, async t => {
  const fixture = await restartFixture(t);
  const checkout = dirname(fixture.native.memoryOverridePath);
  const driver = join(checkout, 'apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs');
  await copyFile(new URL('../dev_targets/exact_admission_scope.mjs', import.meta.url), driver);
  const storage = fixture.path('storage');
  const installIdentity = 'c'.repeat(64);
  const install = join(storage, 'source-revision-trees', 'installs', installIdentity);
  await mkdir(join(install, 'node_modules'), { recursive: true });
  await writeFile(join(install, '.happier-revision-tree.json'), JSON.stringify({ installIdentity, binPaths: [] }));
  const red = 'a'.repeat(40);
  const green = 'b'.repeat(40);
  const capacityWatchId = 'pair-watch';
  const admittedAt = Date.now();
  const slotId = 'pair-slot';
  const connections = new Set();
  const acquisitions = [];
  const send = (stream, frame) => stream.write(JSON.stringify(frame) + '\n');
  const broker = createServer(socket => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
    createInterface({ input: socket }).on('line', line => {
      const request = JSON.parse(line);
      if (request.kind === 'watch') {
        send(socket, { kind: 'sample', capacityWatchId, capacityChanged: false, capacityWatchSequence: 0,
          capacityHeadSupported: true, nextServiceClass: 'focused' });
        send(socket, { kind: 'sample', capacityWatchId, capacityWatchSequence: 1, placement: { nextServiceClass: 'aged' } });
      }
      if (request.kind === 'acquire') {
        acquisitions.push(request);
        send(socket, { kind: 'reserved', floorKiB: request.floorKiB, slotAddress: fixture.path('slot') });
      }
      if (request.kind === 'ready') {
        const nextServiceClass = [undefined, 'aged', 'focused', 'unknown'][acquisitions.length - 1];
        send(socket, { kind: 'admitted', slotId, admittedAt,
          ...(acquisitions.at(-1).requiredFocusedSourceRepo && { focusedSourceClaimed: true }),
          ...(nextServiceClass && { nextServiceClass, capacityWatchId, capacityWatchSequence: acquisitions.length }) });
      }
    });
  });
  t.after(() => {
    for (const socket of connections) socket.destroy();
    broker.close();
  });
  broker.listen(brokerAddress(fixture.native.admissionRoot));
  await once(broker, 'listening');
  const { child, closed } = fixture.own(spawn(process.execPath, [driver, '--scope', fixture.path('cli'), 'fixture'], {
    cwd: checkout, env: { ...buildNativeAdmissionFixtureEnv(), HAPPIER_DEV_TARGET_EXECUTION: '1',
      HAPPIER_STACK_HOME_DIR: fixture.root, HAPPIER_STACK_STORAGE_DIR: storage,
      HAPPIER_STACK_PM_CACHE_BASE_DIR: fixture.root }, stdio: ['pipe', 'pipe', 'pipe'],
  }));
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    for (;;) {
      const { value, done } = await lines.next();
      assert.equal(done, false, stderr);
      const { ioFullPressureAvg10, ...frame } = JSON.parse(value);
      if (frame.kind !== 'stream') return frame;
      send(child.stdin, { kind: 'output-written', attemptId: frame.attemptId, stream: frame.stream });
    }
  };
  assert.deepEqual(await next(), { kind: 'baseline', capacityWatchId, capacityWatchSequence: 0,
    offerVersion: 2, nextServiceClass: 'focused' });
  assert.deepEqual(await next(), { kind: 'placement', capacityWatchId, capacityWatchSequence: 1,
    placement: { nextServiceClass: 'aged' } });
  const admission = await admissionClient.projectExactAdmission({ repoDir: checkout, phase: 'RED',
    request: { resourceClass: 'focused-validation', component: '.', command: ['node', '--test'], tests: [], red, green,
      revisionInstalls: { [red]: { nodeAbi: process.versions.modules, [process.arch]: installIdentity } } } });
  if (!handback) for (const pairGrant of [undefined, true]) {
    const attemptId = pairGrant ? 'ready-pair' : 'legacy-offer';
    send(child.stdin, { kind: 'offer', attemptId, capacityWatchId, arrivedAt: Date.now(), pairGrant,
      admission: { ...admission, pairedTreeId: green } });
    assert.deepEqual(await next(), { kind: 'grant', attemptId, slotId, admittedAt,
      ...(pairGrant && { paired: true, nextServiceClass: 'aged', capacityWatchId, capacityWatchSequence: 2 }) });
    assert.deepEqual(acquisitions.at(-1).judgment.treeIds, pairGrant ? [red, green] : [red]);
    assert.deepEqual(await next(), { kind: 'transfer', attemptId });
    send(child.stdin, { kind: 'cancel', attemptId });
    assert.deepEqual(await next(), { kind: 'settled', attemptId, status: 130 });
  }
  if (!handback) for (const testStarts of [false, true]) {
    const attemptId = testStarts ? 'actual-start' : 'setup-only';
    send(child.stdin, { kind: 'offer', attemptId, capacityWatchId, arrivedAt: Date.now(), testStart: true, admission });
    assert.deepEqual(await next(), { kind: 'grant', attemptId, slotId, admittedAt, capacityWatchId,
      capacityWatchSequence: testStarts ? 4 : 3,
      ...(!testStarts && { nextServiceClass: 'focused' }) });
    assert.deepEqual(await next(), { kind: 'transfer', attemptId });
    // Both payloads try ordinary stdout. Only the owner's descriptor can send a start.
    const launch = `printf '%s\\n' '{"kind":"test-start","attemptId":"${attemptId}","workerElapsedMs":1}'\n`
      + (testStarts ? `node -e 'require("node:fs").writeSync(10, "150\\n")'` : 'exit 80');
    send(child.stdin, { kind: 'payload', attemptId, launch });
    if (testStarts) assert.deepEqual(await next(), { kind: 'test-start', attemptId, workerElapsedMs: 150 });
    assert.deepEqual(await next(), { kind: 'settled', attemptId, status: testStarts ? 0 : 80 });
  }
  if (handback) for (const [attemptId, command] of [
    ['stdout-only', 'printf "needs-build\\n"'],
    ['started', 'printf "150\\nneeds-build\\n" >&10'],
    ['handback', 'printf "needs-build\\n" >&10'],
  ]) {
    send(child.stdin, { kind: 'offer', attemptId, capacityWatchId, arrivedAt: Date.now(), testStart: true,
      admission: { ...admission, requiredFocusedSourceRepo: 'store/repo.git', focusedWorktree: true } });
    assert.equal((await next()).kind, 'grant', stderr);
    assert.deepEqual(await next(), { kind: 'transfer', attemptId });
    send(child.stdin, { kind: 'payload', attemptId, launch: command + '\nexit 80' });
    if (attemptId === 'started') assert.deepEqual(await next(), { kind: 'test-start', attemptId, workerElapsedMs: 150 });
    assert.deepEqual(await next(), { kind: 'settled', attemptId, status: 80,
      ...(attemptId === 'handback' && { code: 'HSTACK_FOCUSED_NEEDS_BUILD' }) });
  }
  child.stdin.end();
  assert.deepEqual(await closed, [0, null], stderr);
});

test('an exact admission offer carries the same identity and judgment without sending authored argv',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const requests = [];
    const busy = { kind: 'refused', reason: 'HSTACK_MEMORY_BUSY', preGrant: true };
    let response = busy;
    const peer = createServer(socket => {
      const lines = createInterface({ input: socket });
      lines.once('line', line => {
        requests.push(JSON.parse(line));
        socket.end(response ? JSON.stringify(response) + '\n' : undefined);
        response ??= busy;
      });
    });
    peer.listen(brokerAddress(fixture.native.admissionRoot));
    await once(peer, 'listening');
    t.after(() => new Promise(resolve => peer.close(resolve)));
    const testA = 'private/selected-a.test.mjs';
    const testB = 'private/selected-b.test.mjs';
    const secret = 'private_inline_program()';
    const red = 'a'.repeat(40);
    const green = 'b'.repeat(40);
    const cases = [
      ['focused-validation', ['pnpm', 'exec', 'vitest', 'run', '--maxWorkers=1'], [testA], 'RED', 'vitest'],
      ['focused-validation', ['pnpm', 'exec', 'vitest', 'run', '--maxWorkers=1'], [testB], 'GREEN', 'vitest'],
      ['focused-validation', ['node', '--import', './private-loader.mjs', '--test', testA], [testA], 'GREEN', 'node --test'],
      ['focused-validation', ['node', '-e', secret], [], 'GREEN', 'node'],
      ['focused-validation', ['node', '--input-type=module', '-e', secret], [], 'GREEN', 'node'],
      ['focused-validation', ['node', '--input-type', 'commonjs', '-e', secret], [], 'GREEN', 'node'],
      ['focused-validation', ['node', '--enable-source-maps', 'scripts/compiler.mjs'], [], 'GREEN', 'node scripts/compiler.mjs'],
      ['focused-validation', ['node', '../../packages/tests/scripts/run-extended-db-docker.mjs', '--db', 'postgres'],
        [], 'GREEN', 'node @repo/packages/tests/scripts/run-extended-db-docker.mjs'],
      ['focused-validation', ['node', '--max-old-space-size=4096', 'scripts/compiler.mjs'], [], 'GREEN', 'node scripts/compiler.mjs'],
      ['compilation-cli', ['node', 'scripts/compiler.mjs', '--singleThreaded'], [], 'GREEN', 'node scripts/compiler.mjs'],
      ['compilation-cli', ['node', 'scripts/compiler.mjs', '--singleThreaded=false'], [], 'GREEN', 'node scripts/compiler.mjs'],
    ];
    const matchAcquire = acquire => Object.fromEntries([
      'className', 'resourceClass', 'floorKiB', 'entry', 'component', 'projects', 'locks',
      'noWait', 'queueFirst', 'arrivedAt', 'cpuCost', 'judgment',
    ].map(key => [key, acquire[key]]));
    const seen = [];
    for (const [resourceClass, command, tests, phase, entry] of cases) {
      const component = resourceClass === 'compilation-cli' ? 'apps/cli' : 'apps/stack';
      const request = { resourceClass, component, command, tests, red, green };
      const arrival = ['--no-wait', '--arrived-at=1797352347902', '--queue-first'];
      const tree = phase === 'RED' ? red : green;
      const reference = fixture.start('process.exit(42)', [...arrival, `--identity-cwd=${component}`, '--projects=.',
        `--judged-trees=${tree}`, ...tests.map(file => `--judged-file=${join(component, file)}`),
        ...command.map(arg => `--identity-arg=${arg}`)], { className: resourceClass });
      assert.deepEqual(await reference.closed, [75, null], reference.stderr());
      assert.doesNotMatch(reference.stderr(), /^HSTACK_ADMISSION_PRE_GRANT:/mu);
      assert.match(reference.stderr(), /^HSTACK_ADMISSION_BUSY:restart-client$/mu);
      const admission = await admissionClient.projectExactAdmission({ repoDir: fixture.root, request, phase });
      if (phase === 'RED') admission.pairedTreeId = green;
      assert.doesNotMatch(JSON.stringify(admission), /private(?:[\/_-])/u);
      assert.equal(admission.entry, entry);
      const offered = fixture.start('process.exit(42)', [...arrival, `--exact-admission=${JSON.stringify(admission)}`],
        { className: resourceClass });
      assert.deepEqual(await offered.closed, [75, null], offered.stderr());
      assert.match(offered.stderr(), /^HSTACK_ADMISSION_PRE_GRANT:restart-client:HSTACK_MEMORY_BUSY$/mu);
      assert.ok(offered.stderr().includes(`[preferred-execution] ${resourceClass} admission refused (HSTACK_MEMORY_BUSY)`), offered.stderr());
      assert.doesNotMatch(offered.stderr(), /^HSTACK_ADMISSION_BUSY:/mu);
      const [legacy, offer] = requests.slice(-2).map(matchAcquire);
      assert.deepEqual(offer, legacy);
      assert.deepEqual(offer.judgment.treeIds, [tree]);
      assert.equal(offer.arrivedAt, 1797352347902);
      assert.equal(offer.queueFirst, true);
      assert.deepEqual(offer.locks, []);
      assert.equal(offer.noWait, true);
      seen.push(offer);
    }
    assert.equal(requests.length, cases.length * 2);
    assert.notEqual(seen[0].judgment.commandDigest, seen[1].judgment.commandDigest);
    assert.ok(seen.at(-2).cpuCost < seen.at(-1).cpuCost);
    for (const command of [
      ['bash', '-c', secret],
      ['node', '../../../outside.mjs'],
      ['node', '--env-file', 'private.env', 'scripts/compiler.mjs'],
      ['node', '--input-type', '--env-file', 'private.env', '-e', secret],
    ]) {
      assert.equal(await admissionClient.projectExactAdmission({ repoDir: fixture.root, phase: 'GREEN',
        request: { resourceClass: 'focused-validation', component: 'apps/stack', command, tests: [], green } }), null);
    }
    const admission = await admissionClient.projectExactAdmission({ repoDir: fixture.root, phase: 'GREEN',
      request: { resourceClass: 'focused-validation', component: 'apps/stack', command: ['node', '--test'],
        tests: [testA], green } });
    const watchId = 'fixture-watch/broker-B';
    const offer = () => fixture.start('process.exit(42)', [
      '--no-wait', `--exact-admission=${JSON.stringify(admission)}`, `--capacity-watch-id=${watchId}`,
    ], { className: admission.className });
    const blockingOfferSlotId = 'c0d0d356-c085-4782-a787-6fced7614c0f';
    response = { ...busy, blockingOfferSlotId, capacityWatchArmed: true, capacityReason: 'memory', capacityWatchSequence: 17 };
    const blocked = offer();
    assert.deepEqual(await blocked.closed, [75, null], blocked.stderr());
    assert.equal(requests.at(-1).capacityWatchId, watchId);
    assert.equal(blocked.stderr().trim(),
      `HSTACK_ADMISSION_PRE_GRANT:restart-client:HSTACK_MEMORY_BUSY:blocker=${blockingOfferSlotId}:armed=memory:seq=17`);
    response = { ...busy, preGrant: false, blockingOfferSlotId, capacityWatchArmed: true, capacityReason: 'slot',
      capacityWatchSequence: 17 };
    const noProof = offer();
    assert.deepEqual(await noProof.closed, [75, null], noProof.stderr());
    assert.match(noProof.stderr(), /^HSTACK_ADMISSION_FAILURE:restart-client:HSTACK_MEMORY_BUSY$/mu);
    assert.doesNotMatch(noProof.stderr(), /HSTACK_ADMISSION_PRE_GRANT:|:blocker=|:armed/u);
    const disk = { kind: 'refused', reason: 'HSTACK_DISK_UNAVAILABLE', preGrant: true };
    response = { ...disk, waitingFor: 'disk', capacityWatchArmed: true, capacityReason: 'disk', capacityWatchSequence: 0 };
    response.cause = 'worker disk headroom below configured host floor (123 bytes free required)';
    const waiting = offer();
    assert.deepEqual(await waiting.closed, [75, null], waiting.stderr());
    assert.match(waiting.stderr(), /^HSTACK_ADMISSION_PRE_GRANT:restart-client:HSTACK_DISK_UNAVAILABLE:armed=disk:seq=0$/mu);
    assert.match(waiting.stderr(), /123 bytes free required/u);
    response = disk;
    const exhausted = offer();
    assert.deepEqual(await exhausted.closed, [75, null], exhausted.stderr());
    assert.match(exhausted.stderr(), /^HSTACK_ADMISSION_PRE_GRANT:restart-client:HSTACK_DISK_UNAVAILABLE$/mu);
    response = { ...busy, reason: 'HSTACK_WORKSPACE_RESOURCE_BUSY' };
    const locked = offer();
    assert.deepEqual(await locked.closed, [75, null], locked.stderr());
    assert.match(locked.stderr(), /^HSTACK_ADMISSION_PRE_GRANT:restart-client:HSTACK_WORKSPACE_RESOURCE_BUSY$/mu);
    response = { kind: 'refused', reason: 'HSTACK_CAPACITY_WATCH_STALE', preGrant: true };
    const stale = offer();
    assert.deepEqual(await stale.closed, [75, null], stale.stderr());
    assert.match(stale.stderr(), /^HSTACK_ADMISSION_PRE_GRANT:restart-client:HSTACK_CAPACITY_WATCH_STALE$/mu);
    response = null;
    const disconnected = offer();
    assert.deepEqual(await disconnected.closed, [75, null], disconnected.stderr());
    assert.match(disconnected.stderr(), /^HSTACK_ADMISSION_FAILURE:restart-client:HSTACK_ADMISSION_OUTCOME_UNKNOWN$/mu);
    assert.doesNotMatch(disconnected.stderr(), /HSTACK_ADMISSION_PRE_GRANT:/u);
    assert.equal(requests.length, cases.length * 2 + 7);
  });

test('ordinary focused arrival follows the exact admission envelope, named offer and legacy worker request',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const requests = [];
    const peer = createServer(socket => {
      createInterface({ input: socket }).once('line', line => {
        requests.push(JSON.parse(line));
        socket.end(JSON.stringify({ kind: 'refused', reason: 'HSTACK_MEMORY_BUSY', preGrant: true }) + '\n');
      });
    });
    peer.listen(brokerAddress(fixture.native.admissionRoot));
    await once(peer, 'listening');
    t.after(() => new Promise(resolve => peer.close(resolve)));
    const className = 'focused-validation';
    const green = 'b'.repeat(40);
    const testFile = 'suite.test.mjs';
    const request = { resourceClass: className, component: 'apps/stack', command: ['node', '--test', testFile],
      tests: [testFile], green, focusedTestTrees: [green] };
    const arrivedAt = 1797352347902;
    const arrival = [`--arrived-at=${arrivedAt}`, '--queue-first'];
    const watchId = 'fixture-watch/broker';
    const headId = 'fixture-head';
    const offerId = 'restart-client';
    const requestFile = fixture.path('worker-request.json');
    const legacyRunner = fixture.path('native-owner/scripts/testing/runExactTree.mjs');
    const legacyOptions = [...arrival, '--no-wait', '--identity-cwd=apps/stack', '--projects=.',
      `--judged-trees=${green}`, `--judged-file=apps/stack/${testFile}`, ...request.command.map(arg => `--identity-arg=${arg}`)];
    let ordinary;
    for (const focusedWorktree of [undefined, true]) {
      const input = { ...request, focusedWorktree };
      const envelope = await admissionClient.projectExactAdmission({ repoDir: fixture.root, phase: 'GREEN', request: input });
      const foreground = fixture.start('process.exit(42)', [...arrival, '--no-wait',
        `--exact-admission=${JSON.stringify(envelope)}`], { className });
      assert.deepEqual(await foreground.closed, [75, null], foreground.stderr());
      const named = fixture.start('process.exit(42)', [...arrival, '--no-wait',
        `--exact-admission=${JSON.stringify({ ...envelope, capacityOfferId: offerId })}`,
        `--capacity-watch-id=${watchId}`, `--capacity-head-id=${headId}`], { className });
      assert.deepEqual(await named.closed, [75, null], named.stderr());
      await writeFile(requestFile, JSON.stringify(input));
      const legacy = fixture.own(spawn(process.execPath, [fixture.native.admissionClientPath, '--run',
        `--root=${fixture.native.admissionRoot}`, `--class=${className}`, '--floor-kib=1', '--machine=fixture',
        `--repo=${fixture.root}`, `--failure-id=${offerId}`, ...legacyOptions, '--',
        process.execPath, legacyRunner, '--admitted', 'GREEN', green], {
        env: { ...buildNativeAdmissionFixtureEnv(), HAPPIER_GIT_WORKER_REQUEST: requestFile }, stdio: 'ignore',
      }));
      assert.deepEqual(await legacy.closed, [75, null]);
      if (focusedWorktree) ordinary = envelope;
    }
    assert.deepEqual(requests.map(({ kind, resourceClass, arrivedAt: time, focusedWorktree, capacityWatchId,
      capacityHeadId, capacityOfferId, judgment }) => ({ kind, resourceClass, time, focusedWorktree, capacityWatchId,
      capacityHeadId, capacityOfferId, judgment })), [undefined, true].flatMap(focusedWorktree => [false, true, false].map(named => ({
      kind: 'acquire', resourceClass: className, time: arrivedAt, focusedWorktree, judgment: ordinary.judgment,
      capacityWatchId: named ? watchId : undefined, capacityHeadId: named ? headId : undefined,
      capacityOfferId: named ? offerId : undefined,
    }))));
    const invalid = fixture.start('process.exit(42)', [...arrival, '--no-wait',
      `--exact-admission=${JSON.stringify({ ...ordinary, focusedWorktree: 'true' })}`], { className });
    assert.deepEqual(await invalid.closed, [1, null], invalid.stderr());
    assert.equal(requests.length, 6);
  });

test('an exact admission offer requires a usable Docker daemon only when requested',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const workerMemoryKiB = 64 * 1024 * 1024;
    await fixture.native.setMemoryObservation({ availableMemoryKiB: workerMemoryKiB, totalMemoryKiB: workerMemoryKiB });
    writeFakeBin({ root: fixture.root, name: 'systemctl', content: '#!/bin/sh\nexit 1\n' });
    const trace = fixture.path('docker-calls');
    await writeFile(trace, '');
    writeFakeBin({ root: fixture.root, name: 'docker', content: `#!/bin/sh
[ "$#" -eq 1 ] && [ "$1" = info ] || exit 98
printf '%s\n' "$DOCKER_FIXTURE_STATUS" >> "$DOCKER_FIXTURE_TRACE"
exit "$DOCKER_FIXTURE_STATUS"
` });
    const className = 'focused-validation';
    const { watchAdmissionSamples } = await import(pathToFileURL(fixture.native.admissionClientPath));
    const watchStop = new AbortController();
    const observations = watchAdmissionSamples(fixture.native.admissionRoot, {
      signal: AbortSignal.any([watchStop.signal, t.signal]), capacity: true,
    });
    async function offer(capacityWatchId, id, requiredTools, dockerStatus) {
      const admission = await admissionClient.projectExactAdmission({ repoDir: fixture.root, phase: 'GREEN',
        request: { resourceClass: className, component: 'apps/stack', command: ['node', 'scripts/check.mjs'],
          tests: [], green: 'b'.repeat(40), requiredTools } });
      const { child, closed } = fixture.own(spawn('/bin/sh', [fixture.native.launcher, '--heavyweight-admission',
        `--class=${className}`, '--machine=worker', '--no-wait', `--failure-id=${id}`, `--required-tools=${requiredTools}`,
        `--exact-admission=${JSON.stringify(admission)}`, `--capacity-watch-id=${capacityWatchId}`,
        '--', process.execPath, '-e', 'console.log("payload ran")'], {
        env: { ...buildNativeAdmissionFixtureEnv(), PATH: `${fixture.path('bin')}:${process.env.PATH}`,
          HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_STACK_PM_CACHE_BASE_DIR: '',
          DOCKER_FIXTURE_STATUS: String(dockerStatus), DOCKER_FIXTURE_TRACE: trace },
        stdio: ['ignore', 'pipe', 'pipe'],
      }));
      let stdout = '', stderr = '';
      child.stdout.on('data', value => { stdout += value; });
      child.stderr.on('data', value => { stderr += value; });
      return { result: await closed, stdout, stderr };
    }
    try {
      const { value: baseline } = await observations.next();
      const { capacityWatchId } = baseline;
      assert.ok(capacityWatchId);
      assert.equal((await fixture.native.brokerStatus()).totalMemoryKiB, workerMemoryKiB,
        'the capacity watch starts the broker wired to the isolated worker memory observation');
      const unavailable = await offer(capacityWatchId, 'docker-dead', 'docker', 1);
      assert.deepEqual(unavailable.result, [64, null], unavailable.stderr);
      assert.match(unavailable.stderr, /^HSTACK_EXACT_WORKER_INELIGIBLE:docker-dead:HSTACK_COMMAND_REQUIREMENTS_MISSING$/mu);
      assert.doesNotMatch(unavailable.stderr, /HSTACK_ADMISSION_GRANT:/u);
      assert.equal(unavailable.stdout, '');
      const unrelated = await offer(capacityWatchId, 'tool-free', 'sh', 1);
      assert.deepEqual(unrelated.result, [0, null], unrelated.stderr);
      assert.equal(unrelated.stdout.trim(), 'payload ran');
      assert.equal(await readFile(trace, 'utf8'), '1\n');
      const available = await offer(capacityWatchId, 'docker-ready', 'docker', 0);
      assert.deepEqual(available.result, [0, null], available.stderr);
      assert.match(available.stderr, /^HSTACK_ADMISSION_GRANT:docker-ready:/mu);
      assert.equal(available.stdout.trim(), 'payload ran');
      assert.equal(await readFile(trace, 'utf8'), '1\n0\n');
    } finally {
      watchStop.abort();
      await observations.return();
    }
  });

test('an exact admission offer starts its continuation with one native grant',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const workerMemoryKiB = 64 * 1024 * 1024;
    await fixture.native.setMemoryObservation({ availableMemoryKiB: workerMemoryKiB, totalMemoryKiB: workerMemoryKiB });
    const trace = fixture.path('acquisitions');
    const preload = fixture.path('observe-socket.mjs');
    await writeFile(preload, `import { Socket } from 'node:net';
import { appendFileSync } from 'node:fs';
const write = Socket.prototype.write;
Socket.prototype.write = function (chunk, ...args) {
  if (typeof chunk === 'string' && chunk.startsWith('{"kind":"acquire"')) {
    appendFileSync(${JSON.stringify(trace)}, chunk);
  }
  return write.call(this, chunk, ...args);
};`);
    writeFakeBin({ root: fixture.root, name: 'systemctl', content: '#!/bin/sh\nexit 1\n' });
    const className = 'focused-validation';
    const learnedFloorKiB = 2 * 1024 * 1024;
    await writeFile(join(fixture.native.admissionRoot, 'identity-kernel-peaks.json'), JSON.stringify({
      [JSON.stringify([className, 'apps/stack', 'node scripts/compiler.mjs', ['.']])]: [learnedFloorKiB],
      [JSON.stringify([className, 'apps/stack', 'node', ['.']])]: [128 * 1024 * 1024],
    }));
    const admission = await admissionClient.projectExactAdmission({ repoDir: fixture.root, phase: 'GREEN',
      request: { resourceClass: className, component: 'apps/stack', command: ['node', '--enable-source-maps',
        '--max-old-space-size=4096', 'scripts/compiler.mjs'],
        tests: ['private.test.mjs'], green: 'b'.repeat(40), requiredTools: 'sh' } });
    const workerEnv = buildNativeAdmissionFixtureEnv({
      PATH: [fixture.path('bin'), dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
      HAPPIER_DEV_TARGET_EXECUTION: '1',
      HAPPIER_STACK_PM_CACHE_BASE_DIR: '',
    });
    // The first watcher can start the broker; use the copy wired to fixture OS observations.
    const { watchAdmissionSamples } = await import(pathToFileURL(fixture.native.admissionClientPath));
    const watchStop = new AbortController();
    const observations = watchAdmissionSamples(fixture.native.admissionRoot, { signal: watchStop.signal, capacity: true });
    t.after(async () => {
      watchStop.abort();
      await observations.return();
    });
    const { value: baseline } = await observations.next();
    assert.equal(baseline.capacityChanged, false);
    assert.equal(baseline.capacityWatchSequence, 0);
    assert.ok(baseline.capacityWatchId);
    assert.equal((await fixture.native.brokerStatus()).totalMemoryKiB, workerMemoryKiB,
      'capacity watch started the broker that reads the isolated worker memory observation');
    const child = fixture.own(spawn('/bin/sh', [fixture.native.launcher, '--heavyweight-admission',
      `--class=${className}`, '--machine=worker', '--no-wait', '--failure-id=exact-offer', '--required-tools=sh',
      `--exact-admission=${JSON.stringify(admission)}`, `--capacity-watch-id=${baseline.capacityWatchId}`,
      '--', process.execPath, '-e',
      'console.log(JSON.stringify({slot: process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT, '
        + ' floor: Number(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB)})); process.exitCode = 75'], {
      env: { ...workerEnv, NODE_OPTIONS: `${workerEnv.NODE_OPTIONS} --import=${pathToFileURL(preload).href}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
    let stdout = '', stderr = '';
    child.child.stdout.on('data', value => { stdout += value; });
    child.child.stderr.on('data', value => { stderr += value; });
    const exit = await child.closed;
    const output = `Launcher stdout = ${JSON.stringify(stdout)}\nLauncher stderr = ${JSON.stringify(stderr)}`;
    assert.deepEqual(exit, [75, null], output);
    assert.doesNotMatch(stderr, /HSTACK_ADMISSION_PRE_GRANT:/u, output);
    assert.match(stderr, /HSTACK_ADMISSION_GRANT:exact-offer:[^:\n]+:\d+/u, output);
    const rows = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, 1, output);
    assert.equal(stdout.trim(), JSON.stringify({ slot: String(rows[0].pid), floor: learnedFloorKiB }), output);
    assert.equal(rows[0].noWait, true);
    assert.equal(rows[0].capacityWatchId, baseline.capacityWatchId);
    assert.equal((await fixture.native.brokerStatus()).activeCount, 0);
  });

test('an exact capacity carrier keeps legacy disk waits and reconnects to a replaced endpoint',
  { skip: process.platform !== 'linux', timeout: 10_000 }, async t => {
    const fixture = await restartFixture(t);
    const watches = [Promise.withResolvers(), Promise.withResolvers()];
    const [initial, successor] = watches.map(watch => watch.promise);
    const connections = new Set();
    const acceptWatch = socket => {
      connections.add(socket);
      socket.once('close', () => connections.delete(socket));
      createInterface({ input: socket }).once('line', line => {
        assert.deepEqual(JSON.parse(line), { kind: 'watch', capacity: true, placement: true });
        watches.shift().resolve(socket);
      });
    };
    const broker = createServer(acceptWatch);
    const nextBroker = createServer(acceptWatch);
    t.after(() => {
      for (const socket of connections) socket.destroy();
      nextBroker.close();
      broker.close();
    });
    const address = brokerAddress(fixture.native.admissionRoot);
    broker.listen(address);
    await once(broker, 'listening', { signal: t.signal });
    const checkout = dirname(fixture.native.memoryOverridePath);
    const driver = join(checkout, 'apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs');
    await copyFile(new URL('../dev_targets/exact_admission_scope.mjs', import.meta.url), driver);
    const { child, closed } = fixture.own(spawn(process.execPath, [driver, '--scope', fixture.path('cli'), 'fixture'], {
      cwd: checkout, env: { ...buildNativeAdmissionFixtureEnv(), HAPPIER_DEV_TARGET_EXECUTION: '1',
        HAPPIER_STACK_HOME_DIR: fixture.root }, stdio: ['pipe', 'pipe', 'inherit'],
    }));
    const lines = createInterface({ input: child.stdout, signal: t.signal })[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await lines.next()).value);
    const write = (socket, frame) => socket.write(JSON.stringify(frame) + '\n');
    const baseline = (socket, capacityWatchId) => write(socket, { kind: 'sample', capacityWatchId,
      capacityChanged: false, capacityWatchSequence: 0, capacityHeadSupported: true });
    const original = await initial;
    baseline(original, 'original');
    assert.equal((await next()).capacityWatchId, 'original');
    write(original, { kind: 'capacity-wait', resource: 'disk', diskGate: 'rotational-writer' });
    write(original, { kind: 'sample', capacityChanged: true, capacityReason: 'disk',
      capacityWatchId: 'original', capacityWatchSequence: 1 });
    const edge = await next();
    assert.equal(edge.kind, 'edge');
    assert.equal(edge.capacityWatchId, 'original');

    await unlink(address);
    nextBroker.listen(address);
    await once(nextBroker, 'listening', { signal: t.signal });
    original.end(JSON.stringify({ kind: 'refused', reason: 'HSTACK_INVALID_ADMISSION' }) + '\n');
    assert.deepEqual(await next(), { kind: 'unknown', code: 'worker-admission-broker-disconnected' });
    const replacement = await successor;
    baseline(replacement, 'successor');
    assert.equal((await next()).capacityWatchId, 'successor');
    replacement.end(JSON.stringify({ kind: 'refused', reason: 'HSTACK_INVALID_ADMISSION' }) + '\n');
    assert.deepEqual(await next(), { kind: 'unknown', code: 'HSTACK_INVALID_ADMISSION', terminal: true });
    child.stdin.end();
    assert.deepEqual(await closed, [0, null]);
  });

test('a scoped carrier suppresses a detached offer and rebinds a fresh native acquire on the same connection',
  { skip: process.platform !== 'linux', timeout: 10_000 }, async t => {
    const fixture = await restartFixture(t);
    const watchRequests = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()];
    const [firstWatch, successorWatch, unsupportedWatch] = watchRequests.map(({ promise }) => promise);
    const acquired = Promise.withResolvers();
    const granted = Promise.withResolvers();
    const brokerConnections = new Set();
    const acquisitions = [];
    const broker = createServer(socket => {
      brokerConnections.add(socket);
      socket.once('close', () => brokerConnections.delete(socket));
      createInterface({ input: socket }).once('line', line => {
        const request = JSON.parse(line);
        if (request.kind === 'watch' && request.capacity) {
          watchRequests.shift()?.resolve(socket);
        } else if (request.kind === 'acquire') {
          acquisitions.push(request);
          if (acquisitions.length === 1) acquired.resolve(socket);
          if (acquisitions.length === 2) granted.resolve(socket);
        }
      });
    });
    t.after(() => {
      for (const socket of brokerConnections) socket.destroy();
      broker.close();
    });
    broker.listen(brokerAddress(fixture.native.admissionRoot));
    await once(broker, 'listening', { signal: t.signal });
    const checkout = dirname(fixture.native.memoryOverridePath);
    const driver = join(checkout, 'apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs');
    await copyFile(new URL('../dev_targets/exact_admission_scope.mjs', import.meta.url), driver);
    const { child, closed } = fixture.own(spawn(process.execPath, [driver, '--scope', fixture.path('cli'), 'fixture'], {
      cwd: checkout, env: { ...buildNativeAdmissionFixtureEnv(), HAPPIER_DEV_TARGET_EXECUTION: '1',
        HAPPIER_STACK_HOME_DIR: fixture.root }, stdio: ['pipe', 'pipe', 'pipe'],
    }));
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.on('error', error => { stderr += error.message; });
    const lines = createInterface({ input: child.stdout, signal: t.signal })[Symbol.asyncIterator]();
    const next = async () => {
      for (;;) {
        const { value, done } = await lines.next();
        assert.equal(done, false, stderr);
        const { ioFullPressureAvg10, ...frame } = JSON.parse(value);
        if (ioFullPressureAvg10 !== undefined) assert.ok(ioFullPressureAvg10 >= 0 && ioFullPressureAvg10 <= 100);
        if (frame.kind !== 'stream') return frame;
        child.stdin.write(JSON.stringify({ kind: 'output-written', attemptId: frame.attemptId, stream: frame.stream }) + '\n');
      }
    };
    const send = (stream, frame) => stream.write(JSON.stringify(frame) + '\n');
    const baseline = (socket, capacityWatchId, capacityHeadSupported) =>
      send(socket, { kind: 'sample', capacityWatchId, capacityChanged: false, capacityWatchSequence: 0,
        capacityHeadSupported });
    try {
      const original = await Promise.race([firstWatch, closed.then(() => assert.fail(stderr))]);
      baseline(original, 'watch-original');
      assert.deepEqual(await next(), { kind: 'baseline', capacityWatchId: 'watch-original', capacityWatchSequence: 0 });
      original.end();
      assert.deepEqual(await next(), { kind: 'unknown', code: 'worker-admission-broker-disconnected' });
      const successor = await successorWatch;
      const admission = await admissionClient.projectExactAdmission({ repoDir: checkout, phase: 'GREEN',
        request: { resourceClass: 'focused-validation', component: '.', command: ['node', '--test'],
          tests: [], green: 'b'.repeat(40) } });
      const offer = (attemptId, capacityWatchId) => send(child.stdin, {
        kind: 'offer', attemptId, admission, arrivedAt: Date.now(), capacityWatchId,
      });
      offer('detached', 'watch-original');
      assert.deepEqual(await next(), { kind: 'settled', attemptId: 'detached', status: 75,
        code: 'worker-admission-broker-disconnected' });
      assert.deepEqual(acquisitions, []);

      baseline(successor, 'watch-successor', true);
      assert.deepEqual(await next(), { kind: 'baseline', capacityWatchId: 'watch-successor', capacityWatchSequence: 0, offerVersion: 2 });
      offer('old-epoch', 'watch-original');
      assert.deepEqual(await next(), { kind: 'settled', attemptId: 'old-epoch', status: 75,
        code: 'worker-admission-broker-disconnected' });
      assert.deepEqual(acquisitions, []);

      offer('live', 'watch-successor');
      const duringOffer = next();
      const live = await Promise.race([acquired.promise, duringOffer.then(frame => {
        assert.fail(`Scope settled before acquisition: ${JSON.stringify(frame)}`);
      })]);
      assert.equal(acquisitions.length, 1);
      assert.equal(acquisitions[0].capacityWatchId, 'watch-successor');
      send(successor, { kind: 'sample', capacityChanged: true, capacityWatchId: 'watch-original',
        capacityReason: 'disk', capacityWatchSequence: 1 });
      send(successor, { kind: 'sample', capacityChanged: true, capacityWatchId: 'watch-successor',
        capacityReason: 'memory', capacityWatchSequence: 1 });
      assert.deepEqual(await duringOffer, { kind: 'edge', capacityWatchId: 'watch-successor',
        capacityReason: 'memory', capacityWatchSequence: 1 });
      const blockingOfferSlotId = 'c0d0d356-c085-4782-a787-6fced7614c0f';
      send(successor, { kind: 'sample', capacityChanged: true, capacityWatchId: 'watch-successor',
        capacityReason: 'slot', capacityWatchSequence: 2, retiredOfferSlotId: blockingOfferSlotId });
      assert.deepEqual(await next(), { kind: 'offer-retired', capacityWatchId: 'watch-successor',
        retiredOfferSlotId: blockingOfferSlotId, capacityWatchSequence: 2 });
      live.end(JSON.stringify({ kind: 'refused', reason: 'HSTACK_MEMORY_BUSY', preGrant: true,
        capacityWatchArmed: true, capacityReason: 'memory', capacityWatchSequence: 1, blockingOfferSlotId }) + '\n');
      assert.deepEqual(await next(), { kind: 'settled', attemptId: 'live', status: 75,
        code: 'HSTACK_MEMORY_BUSY', preGrant: true, capacityWatchArmed: true, capacityReason: 'memory',
        capacityWatchSequence: 1, blockingOfferSlotId });

      offer('active', 'watch-successor');
      const active = await granted.promise;
      const activeRequests = createInterface({ input: active, signal: t.signal })[Symbol.asyncIterator]();
      const slotId = 'c0d0d356-c085-4782-a787-6fced7614c0e';
      const admittedAt = Date.now();
      send(active, { kind: 'reserved', floorKiB: acquisitions[1].floorKiB, slotAddress: fixture.path('active-slot') });
      assert.equal(JSON.parse((await activeRequests.next()).value).kind, 'ready');
      send(active, { kind: 'admitted', slotId, admittedAt });
      assert.deepEqual(await next(), { kind: 'grant', attemptId: 'active', slotId, admittedAt });
      assert.deepEqual(await next(), { kind: 'transfer', attemptId: 'active' });
      successor.end();
      assert.deepEqual(await next(), { kind: 'unknown', code: 'worker-admission-broker-disconnected' });
      baseline(await unsupportedWatch, 'pre-head-successor');
      assert.deepEqual(await next(), {
        kind: 'unknown', code: 'worker-admission-capacity-watch-unsupported', terminal: true,
      });
      offer('after-terminal', 'watch-successor');
      assert.deepEqual(await next(), { kind: 'settled', attemptId: 'after-terminal', status: 75,
        code: 'worker-admission-broker-disconnected' });
      assert.equal(acquisitions.length, 2, 'the terminal carrier cannot acquire again');
      send(child.stdin, { kind: 'payload', attemptId: 'active', launch: 'exit 23' });
      assert.deepEqual(await next(), { kind: 'settled', attemptId: 'active', status: 23 });
      t.diagnostic('The active grant returned status 23 after the terminal capacity disposition.');

      // The submitter keeps its custody pipe open. The observation owner's
      // terminal disposition must still retire this carrier after its result.
      assert.deepEqual(await Promise.race([
        closed,
        once(t.signal, 'abort').then(() => assert.fail('terminal watch left the idle carrier open')),
      ]), [0, null], stderr);
    } finally {
      child.stdin.end();
      await closed;
    }
  });

test('one scoped capacity watch preserves disk floors and ignores retained host memory policy',
  { skip: process.platform !== 'linux', timeout: 10_000 }, async t => {
    const fixture = await restartFixture(t);
    const sockets = new Set();
    const requests = [];
    const watchId = 'floor-watch';
    const refusal = 'HSTACK_MEMORY_BUSY';
    const frame = value => JSON.stringify(value) + '\n';
    const broker = createServer(socket => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      createInterface({ input: socket }).once('line', line => {
        const request = JSON.parse(line);
        if (request.kind === 'watch' && request.capacity) {
          socket.write(frame({ kind: 'sample', capacityWatchId: watchId, capacityChanged: false, capacityWatchSequence: 0,
            capacityHeadSupported: true }));
        } else if (request.kind === 'acquire') {
          requests.push(request);
          socket.end(frame({ kind: 'refused', reason: refusal, preGrant: true }));
        }
      });
    });
    t.after(() => {
      for (const socket of sockets) socket.destroy();
      broker.close();
    });
    broker.listen(brokerAddress(fixture.native.admissionRoot));
    await once(broker, 'listening', { signal: t.signal });
    const checkout = dirname(fixture.native.memoryOverridePath);
    const driver = join(checkout, 'apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs');
    await copyFile(new URL('../dev_targets/exact_admission_scope.mjs', import.meta.url), driver);
    const { child, closed } = fixture.own(spawn(process.execPath, [driver, '--scope', fixture.path('cli'), 'fixture'], {
      cwd: checkout, env: { ...buildNativeAdmissionFixtureEnv(), HAPPIER_DEV_TARGET_EXECUTION: '1',
        HAPPIER_STACK_HOME_DIR: fixture.root,
        HAPPIER_ADMISSION_AUTO_HOST_MEMORY_FLOOR_KIB: '1024', HAPPIER_ADMISSION_PINNED_HOST_MEMORY_FLOOR_KIB: '512',
        HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: '4000000000' }, stdio: ['pipe', 'pipe', 'pipe'],
    }));
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.on('error', error => { stderr += error.message; });
    const lines = createInterface({ input: child.stdout, signal: t.signal })[Symbol.asyncIterator]();
    const next = async () => {
      for (;;) {
        const { value, done } = await lines.next();
        assert.equal(done, false, stderr);
        const { ioFullPressureAvg10, ...response } = JSON.parse(value);
        if (ioFullPressureAvg10 !== undefined) assert.ok(ioFullPressureAvg10 >= 0 && ioFullPressureAvg10 <= 100);
        if (response.kind !== 'stream') return response;
        child.stdin.write(frame({ kind: 'output-written', attemptId: response.attemptId, stream: response.stream }));
      }
    };
    try {
      const baseline = await next();
      assert.equal(baseline.capacityWatchId, watchId);
      const admission = await admissionClient.projectExactAdmission({ repoDir: checkout, phase: 'GREEN',
        request: { resourceClass: 'focused-validation', component: '.', command: ['node', '--test'],
          tests: [], green: 'b'.repeat(40) } });
      const offer = (attemptId, floors) => child.stdin.write(frame({
        kind: 'offer', attemptId, admission, arrivedAt: Date.now(), capacityWatchId: watchId, ...floors,
      }));
      for (const [attemptId, floors, expectedDiskBytes] of [
        ['incumbent', undefined, 4_000_000_000],
        ['configured', { hostMemoryFloorKiB: 2048, hostDiskFloorBytes: 0 }, 0],
        ['zero-memory', { hostMemoryFloorKiB: 0 }, 4_000_000_000],
      ]) {
        offer(attemptId, floors);
        assert.deepEqual(await next(), { kind: 'settled', attemptId, status: 75, code: refusal, preGrant: true });
        const observed = requests.at(-1);
        assert.deepEqual([observed.capacityWatchId, observed.autoHostMemoryFloorKiB, observed.minimumFreeBytes],
          [watchId, undefined, expectedDiskBytes], attemptId);
      }
      assert.equal(baseline.offerVersion, 2);
      offer('malformed', { hostDiskFloorBytes: -1 });
      assert.deepEqual(await next(), {
        kind: 'settled', attemptId: 'malformed', status: 75, code: 'HSTACK_INVALID_ADMISSION',
      });
      assert.equal(requests.length, 3, 'a malformed floor cannot reach the broker');
    } finally {
      child.stdin.end();
      await closed;
    }
  });

test('Git gate client forwards its scratch floor and restores its disk charge on broker succession',
  { skip: process.platform !== 'linux', timeout: 8000 }, async t => {
    const fixture = await restartFixture(t);
    const root = fixture.native.admissionRoot;
    const scratchRoot = join(fixture.root, 'gate-scratch');
    await mkdir(scratchRoot);
    let scratchAvailableBytes = 22_528_000_000;
    // Gate scratch and the checkout are separate filesystems in this fixture.
    const observeFilesystem = path => ({
      device: path === scratchRoot ? 'gate-scratch' : 'checkout',
      availableBytes: path === scratchRoot ? scratchAvailableBytes : 40_960_000_000,
      totalBytes: 51_200_000_000,
    });
    const diskOptions = request => ({ ...request, commandClass: request.resourceClass, observeFilesystem });
    const startBroker = async () => {
      const broker = createAdmissionBroker({ root, readCpuCapacity: () => 128,
        readRotationalDisk: () => false, readIoFullPressure: () => 0,
        sampleResources: async () => ({ availableMemoryKiB: 32 * 1024 ** 2, totalMemoryKiB: 32 * 1024 ** 2 }),
        admitDisk: request => admitWorkerDiskBudget(diskOptions(request)),
        checkDisk: request => inspectWorkerDiskBudget(diskOptions(request)) });
      await broker.start();
      t.after(() => broker.close());
      return broker;
    };
    const initialBroker = await startBroker();
    const workerEnv = { ...buildNativeAdmissionFixtureEnv(), P03_COMMIT_TREE_WORK_DIR: scratchRoot,
      HAPPIER_GIT_WORKER_REQUIRE_DISK_FLOOR: '1' };
    const options = { root, className: 'gate-entry-loads', floorKiB: 1, machine: 'fixture',
      repoDir: fixture.root, cacheBaseDir: fixture.root, noWait: true };
    const gate = { ...options, env: { ...workerEnv, HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: '21000000000' } };
    const missingPayload = () => assert.fail('an invalid or disk-blocked payload entered');
    await assert.rejects(admissionClient.runAdmittedTask({ ...options, env: workerEnv }, missingPayload),
      { code: 'HSTACK_INVALID_ADMISSION' });
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const cancel = new AbortController();
    const first = admissionClient.runAdmittedTask(gate, async () => {
      entered.resolve();
      await release.promise;
    });
    let second;
    try {
      await Promise.race([entered.promise, first]);
      await assert.rejects(admissionClient.runAdmittedTask(gate, missingPayload), { code: 'HSTACK_DISK_UNAVAILABLE' });
      await initialBroker.close();
      await startBroker();
      const announced = Promise.withResolvers();
      const messages = t.mock.method(console, 'error', message => {
        if (message.includes('waiting for admission')) announced.resolve('queued');
      });
      const signal = AbortSignal.any([cancel.signal, t.signal]);
      second = admissionClient.runAdmittedTask({ ...gate, noWait: false, signal }, () => 'second entered');
      assert.equal(await Promise.race([announced.promise, second]), 'queued');
      assert.equal((await requestAdmissionSample(root)).activeCount, 1);
      assert.ok(messages.mock.calls.some(call => call.arguments[0].includes('waiting for host disk')),
        'the live client reports the offer-time disk wait');
      // Widen the observation while the first callback still owns its recovered
      // socket. An arrival triggers the next offer without releasing that slot.
      scratchAvailableBytes = 24_576_000_000;
      await admissionClient.runAdmittedTask({ ...options, className: 'focused-validation', noWait: false,
        env: buildNativeAdmissionFixtureEnv(), signal }, () => {});
      assert.equal(await second, 'second entered');
      release.resolve();
      await first;
      scratchAvailableBytes = 22_528_000_000;
      await admissionClient.runAdmittedTask({ ...options, className: 'focused-validation',
        env: buildNativeAdmissionFixtureEnv(), signal }, async () => {
        assert.equal(await admissionClient.runAdmittedTask(gate, () => 'gate entered'), 'gate entered');
      });
    } finally {
      cancel.abort();
      release.resolve();
      await Promise.allSettled([first, second]);
    }
  });

test('pinned heavyweight admission drops retained host floors, including a floor above host capacity',
  { skip: process.platform !== 'linux', timeout: 10_000 }, async t => {
    const fixture = await restartFixture(t);
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'), readCpuPressure: () => 0,
      sampleResources: async () => ({ availableMemoryKiB: 100, totalMemoryKiB: 100 }),
      readHostMemory: () => ({ hostAvailableMemoryKiB: 10_000_000_000 / 1024 + 1 }) });
    await broker.start();
    t.after(() => broker.close());
    const options = { root: fixture.native.admissionRoot, className: 'validation', floorKiB: 1,
      machine: 'fixture', repoDir: fixture.root, failureId: 'pinned-floor',
      command: process.execPath, args: ['-e', 'process.exit(42)'] };
    const env = { ...buildNativeAdmissionFixtureEnv(),
      HAPPIER_ADMISSION_PINNED_HOST_MEMORY_FLOOR_KIB: String(1024 ** 3) };
    assert.equal(await runAdmissionCommand({ ...options, env }), 42);
  });

test('admitted payloads propagate ESBUILD_WORKER_THREADS and Vitest concurrency strictly from the broker slot budget while preserving explicit --maxWorkers',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await restartFixture(t);
    const gib = 1024 * 1024;
    const broker = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      readCpuCapacity: () => 128,
      readCpuPressure: () => 0,
      sampleResources: async () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }) });
    await broker.start();
    t.after(() => broker.close());

    const probePath = join(fixture.root, 'probe-workers.json');
    const { binPath: fakeVitest } = writeFakeBin({ root: fixture.root, name: 'vitest', content: `#!/bin/sh
node -e 'require("fs").writeFileSync(process.env.PROBE_OUT, JSON.stringify({
  args: process.argv.slice(1),
  esbuild: process.env.ESBUILD_WORKER_THREADS ?? null,
  go: process.env.GOMAXPROCS ?? null,
  gov: process.env.HAPPIER_VITEST_GOVERNOR_MAX_WORKERS ?? null,
  fsModuleCache: process.env.VITEST_FS_MODULE_CACHE ?? null,
  forks: process.env.VITEST_MAX_FORKS ?? null,
  threads: process.env.VITEST_MAX_THREADS ?? null,
  admission: process.env.HAPPIER_ADMISSION_WORKERS ?? null,
}))' -- "$@"
` });

    const env = { ...buildNativeAdmissionFixtureEnv(), PROBE_OUT: probePath };
    delete env.ESBUILD_WORKER_THREADS;

    const statusCold = await runAdmissionCommand({
      root: fixture.native.admissionRoot, className: 'validation', floorKiB: 2 * gib,
      component: '.', entry: 'vitest', projects: [],
      machine: 'fixture', repoDir: fixture.root, cacheBaseDir: fixture.root,
      readJobPeakKiB: () => null,
      env: { ...env, VITEST_FS_MODULE_CACHE: '1' },
      command: fakeVitest, args: ['run', 'sample.test.ts'],
    });
    assert.equal(statusCold, 0);
    const coldObs = JSON.parse(await readFile(probePath, 'utf8'));
    assert.equal(coldObs.fsModuleCache, '0', 'routed Vitest disables the filesystem module cache');
    assert.equal(coldObs.admission, '3');
    assert.equal(coldObs.esbuild, '3', 'ESBUILD_WORKER_THREADS must equal broker slot budget');
    assert.equal(coldObs.forks, '3', 'VITEST_MAX_FORKS must equal broker slot budget when no explicit --maxWorkers is passed');
    assert.equal(coldObs.threads, '3', 'VITEST_MAX_THREADS must equal broker slot budget when no explicit --maxWorkers is passed');

    const learnedKey = JSON.stringify(['cpu-millicores/validation', '.', 'vitest', []]);
    await writeFile(join(fixture.native.admissionRoot, 'identity-kernel-peaks.json'), JSON.stringify({ [learnedKey]: [4000] }));
    await broker.close();
    const broker2 = createAdmissionBroker({ root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      readCpuCapacity: () => 128,
      readCpuPressure: () => 0,
      sampleResources: async () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }) });
    await broker2.start();
    t.after(() => broker2.close());

    const statusLearned = await runAdmissionCommand({
      root: fixture.native.admissionRoot, className: 'validation', floorKiB: 2 * gib,
      component: '.', entry: 'vitest', projects: [],
      machine: 'fixture', repoDir: fixture.root, cacheBaseDir: fixture.root,
      readJobPeakKiB: () => null,
      env,
      command: fakeVitest, args: ['run', 'sample.test.ts'],
    });
    assert.equal(statusLearned, 0);
    const learnedObs = JSON.parse(await readFile(probePath, 'utf8'));
    assert.equal(learnedObs.admission, '6');
    assert.equal(learnedObs.esbuild, '6');
    assert.equal(learnedObs.forks, '6');
    assert.equal(learnedObs.threads, '6');

    const statusExplicit = await runAdmissionCommand({
      root: fixture.native.admissionRoot, className: 'validation', floorKiB: 2 * gib,
      component: '.', entry: 'vitest', projects: [],
      machine: 'fixture', repoDir: fixture.root, cacheBaseDir: fixture.root,
      readJobPeakKiB: () => null,
      env,
      command: fakeVitest, args: ['run', 'sample.test.ts', '--maxWorkers=2'],
    });
    assert.equal(statusExplicit, 0);
    const explicitObs = JSON.parse(await readFile(probePath, 'utf8'));
    assert.deepEqual(explicitObs.args, ['run', 'sample.test.ts', '--maxWorkers=2']);
    assert.equal(explicitObs.esbuild, '6');
    assert.equal(explicitObs.forks, null, 'must not inject VITEST_MAX_FORKS over explicit --maxWorkers');
    assert.equal(explicitObs.threads, null, 'must not inject VITEST_MAX_THREADS over explicit --maxWorkers');

    const statusSmallEsbuild = await runAdmissionCommand({
      root: fixture.native.admissionRoot, className: 'validation', floorKiB: 2 * gib,
      component: '.', entry: 'vitest', projects: [],
      machine: 'fixture', repoDir: fixture.root, cacheBaseDir: fixture.root,
      readJobPeakKiB: () => null,
      env: { ...env, ESBUILD_WORKER_THREADS: '2' },
      command: fakeVitest, args: ['run', 'sample.test.ts'],
    });
    assert.equal(statusSmallEsbuild, 0);
    assert.equal(JSON.parse(await readFile(probePath, 'utf8')).esbuild, '2');

    const statusLargeEsbuild = await runAdmissionCommand({
      root: fixture.native.admissionRoot, className: 'validation', floorKiB: 2 * gib,
      component: '.', entry: 'vitest', projects: [],
      machine: 'fixture', repoDir: fixture.root, cacheBaseDir: fixture.root,
      readJobPeakKiB: () => null,
      env: { ...env, ESBUILD_WORKER_THREADS: '32' },
      command: fakeVitest, args: ['run', 'sample.test.ts'],
    });
    assert.equal(statusLargeEsbuild, 0);
    assert.equal(JSON.parse(await readFile(probePath, 'utf8')).esbuild, '6');
  });

test('worker compiler queues at live emergency and only explicit measurements cap the scope',
  { skip: process.platform !== 'linux', timeout: 10_000 }, async t => {
    const fixture = await restartFixture(t);
    const gib = 1024 * 1024;
    const measuredIdentity = { component: '.', entry: 'node scripts/workspaces/checkCommitTypeCoherence.mjs', projects: ['apps/server'] };
    const measuredKey = JSON.stringify(['gate-type-coherence', measuredIdentity.component, measuredIdentity.entry, measuredIdentity.projects]);
    const cliIdentity = { component: 'apps/cli', entry: 'pnpm exec vitest', projects: ['.'] };
    const cliKey = JSON.stringify(['compilation-cli', cliIdentity.component, cliIdentity.entry, cliIdentity.projects]);
    const warmedCliIdentity = { ...cliIdentity, entry: 'pnpm exec vitest run growthPackSocial.e2e.test.ts' };
    const warmedCliKey = JSON.stringify(['compilation-cli', warmedCliIdentity.component, warmedCliIdentity.entry, warmedCliIdentity.projects]);
    await writeFile(join(fixture.native.admissionRoot, 'identity-kernel-peaks.json'), JSON.stringify({
      [measuredKey]: [37_739_112], [cliKey]: [15 * gib - 128], [warmedCliKey]: [16.5 * gib],
    }));
    const emergencyKiB = 10_000_000_000 / 1024;
    let hostAvailable = emergencyKiB + 36 * gib - 1;
    let completedPeakBytes = null;
    let hostTotal = 128 * gib;
    let onQueued;
    const broker = createAdmissionBroker({
      root: fixture.native.admissionRoot,
      oldLockPath: join(fixture.root, 'old-admission.lock'),
      readCpuCapacity: () => 48,
      readCpuPressure: () => 0,
      // This simulated worker has a different scope from the outer test runner.
      readSlotMemoryPeakBytes: () => completedPeakBytes,
      readSlotWorkingSetKiB: () => null,
      readHostMemory: () => ({ hostAvailableMemoryKiB: hostAvailable, hostTotalMemoryKiB: hostTotal }),
      sampleResources: async ({ slots }) => {
        return readAdmissionMemorySample({
          slots,
          readProcesses: () => new Map(),
          readMemory: () => ({ availableMemoryKiB: hostAvailable, totalMemoryKiB: 128 * gib,
            hostAvailableMemoryKiB: hostAvailable, hostTotalMemoryKiB: hostTotal }),
        });
      },
    });
    await broker.start();
    t.after(() => broker.close());

    // Capture only the broker's recovery catch-up timer so hostAvailable updates trigger a real resample.
    const activeRecovery = new Map();
    const nativeSetTimeout = globalThis.setTimeout;
    const nativeClearTimeout = globalThis.clearTimeout;
    t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
      if (ms !== DEFAULT_FILE_CHANGE_CATCH_UP_MS) return nativeSetTimeout(callback, ms, ...args);
      const timer = { unref() {} };
      activeRecovery.set(timer, () => { activeRecovery.delete(timer); return callback(); });
      return timer;
    });
    t.mock.method(globalThis, 'clearTimeout', timer => {
      if (!activeRecovery.delete(timer)) nativeClearTimeout(timer);
    });

    const unit = 'happier-jobs-79-fixture.scope';
    const scope = `/user.slice/user-${process.getuid()}.slice/user@${process.getuid()}.service/happier.slice/happier-jobs.slice/${unit}`;
    const limitFile = join(fixture.root, 'compiler-memory.max');
    await writeFile(limitFile, 'max');
    writeFakeBin({
      root: fixture.root,
      name: 'systemctl',
      content: `#!/bin/sh
[ "$1 $2 $3 $4" = '--user set-property --runtime ${unit}' ] || exit 99
if [ "$DENY_MEMORY" = 1 ]; then echo "private denial for ${unit}" >&2; exit 1; fi
printf '%s' "\${5#MemoryMax=}" > "${limitFile}"
`,
    });

    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', (path, ...args) => {
      if (path === '/proc/self/cgroup') return `0::${scope}\n`;
      if (path === '/proc/meminfo') return `MemAvailable: ${hostAvailable} kB\n`;
      if (path === `/sys/fs/cgroup${scope}/memory.max`) return read(limitFile, 'utf8');
      if (path === `/sys/fs/cgroup${scope}/memory.peak`) return String(43 * gib * 1024);
      if (path === `/sys/fs/cgroup${scope}/memory.events.local`) return 'max 0\noom 0\noom_kill 0\n';
      return read(path, ...args);
    });
    syncBuiltinESMExports();

    const acquires = [];
    const admittedMessages = [];
    let beforeNextReady;
    let observeRequeuedCompiler;
    const nativeWrite = Socket.prototype.write;
    t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
      if (typeof chunk === 'string' && chunk.startsWith('{')) {
        for (const line of chunk.split('\n').filter(Boolean)) {
          try {
            const parsed = JSON.parse(line);
            if (parsed.kind === 'acquire') acquires.push(parsed);
            if (parsed.kind === 'admitted') admittedMessages.push(parsed);
            if (parsed.kind === 'ready' && beforeNextReady) {
              const beforeReady = beforeNextReady;
              beforeNextReady = undefined;
              beforeReady();
            }
            if (parsed.kind === 'queued') {
              onQueued?.();
              if (parsed.floorKiB === 36 * gib) observeRequeuedCompiler?.();
            }
          } catch {}
        }
      }
      return nativeWrite.call(this, chunk, ...args);
    });
    const stderrLines = [];
    t.mock.method(console, 'error', (...args) => { stderrLines.push(args.join(' ')); });
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

    const workerEnv = (extra = {}) => ({
      ...buildNativeAdmissionFixtureEnv(),
      HAPPIER_DEV_TARGET_EXECUTION: '1',
      PATH: `${fixture.path('bin')}:/usr/bin:/bin`,
      ...extra,
    });

    // The coherence request books its measured 36 GiB peak, without headroom,
    // and waits one KiB short of it.
    let settledStatus;
    const observed = new Promise(resolve => { onQueued = resolve; });
    const pending = runAdmissionCommand({
      signal: t.signal, root: fixture.native.admissionRoot,
      className: 'gate-type-coherence',
      floorKiB: 36 * gib,
      machine: 'fixture',
      repoDir: fixture.root,
      cacheBaseDir: fixture.root,
      failureId: 'compiler-splitbrain',
      readJobPeakKiB: () => null,
      env: workerEnv({ HAPPIER_ADMISSION_AUTO_HOST_MEMORY_FLOOR_KIB: String(25 * gib) }),
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
    }).then(status => { settledStatus = status; return status; });

    await observed;
    const snapshot = await requestAdmissionSample(fixture.native.admissionRoot);
    assert.equal(admittedMessages.length, 0,
      `broker must not grant a compiler before it fits (settled=${settledStatus}, stderr=${stderrLines.join(' | ')})`);
    assert.equal(settledStatus, undefined,
      `compiler must queue instead of failing early (exit=${settledStatus}, stderr=${stderrLines.join(' | ')})`);
    assert.equal(snapshot.waitingCount, 1, 'compiler request must wait in broker queue below required host floor');
    assert.equal(acquires[0]?.autoHostMemoryFloorKiB, undefined);
    assert.equal(acquires[0]?.compilerBudget.reserveKiB, 0);
    assert.ok(!stderrLines.some(line => line.includes('HSTACK_HOST_MEMORY_FLOOR')),
      `must wait for admission without HSTACK_HOST_MEMORY_FLOOR: ${stderrLines.join(' | ')}`);

    hostAvailable = emergencyKiB + 36 * gib;
    await Promise.all([...activeRecovery.values()].map(fn => fn()));
    assert.equal(await pending, 0, `compiler must succeed at the emergency boundary: ${stderrLines.join(' | ')}`);
    const coherenceLimit = await readFile(limitFile, 'utf8');

    // Outside pressure consumed headroom after the offer, before the launch handshake.
    const requeued = new Promise(resolve => {
      beforeNextReady = () => {
        hostAvailable = emergencyKiB + 36 * gib - 1;
        observeRequeuedCompiler = () => resolve('waiting');
      };
    });
    const launchesBeforeDip = admittedMessages.length;
    const launchAfterDip = runAdmissionCommand({
      signal: t.signal, root: fixture.native.admissionRoot,
      className: 'gate-type-coherence',
      floorKiB: 36 * gib,
      machine: 'fixture',
      repoDir: fixture.root,
      cacheBaseDir: fixture.root,
      failureId: 'compiler-pressure-dip',
      readJobPeakKiB: () => null,
      env: workerEnv({ HAPPIER_ADMISSION_AUTO_HOST_MEMORY_FLOOR_KIB: String(25 * gib) }),
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
    });
    assert.equal(await Promise.race([launchAfterDip, requeued]), 'waiting',
      'the same request should keep waiting when memory falls before launch');
    assert.equal(admittedMessages.length, launchesBeforeDip, 'a deferred offer must not be recorded as a grant');
    assert.equal((await requestAdmissionSample(fixture.native.admissionRoot)).waitingCount, 1);
    hostAvailable = emergencyKiB + 36 * gib;
    await Promise.all([...activeRecovery.values()].map(fn => fn()));
    assert.equal(await launchAfterDip, 0);
    assert.equal(acquires.length, 2, 'the second compiler kept its original acquire on the same connection');
    assert.equal(admittedMessages.length, launchesBeforeDip + 1);

    // The existing 10 GiB scope limit fits at the emergency boundary.
    await writeFile(limitFile, String(10 * gib * 1024));
    hostAvailable = emergencyKiB + 10 * gib - 1;
    let pinnedSettled;
    const pinnedObserved = new Promise(resolve => { onQueued = resolve; });
    const pinnedPending = runAdmissionCommand({
      signal: t.signal, root: fixture.native.admissionRoot,
      className: 'gate-type-coherence',
      floorKiB: 10 * gib,
      machine: 'fixture',
      repoDir: fixture.root,
      cacheBaseDir: fixture.root,
      readJobPeakKiB: () => null,
      env: workerEnv({ HAPPIER_ADMISSION_PINNED_HOST_MEMORY_FLOOR_KIB: String(25 * gib) }),
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
    }).then(status => { pinnedSettled = status; return status; });

    await pinnedObserved;
    assert.equal((await requestAdmissionSample(fixture.native.admissionRoot)).waitingCount, 1);
    assert.equal(pinnedSettled, undefined);
    assert.equal(acquires[2]?.autoHostMemoryFloorKiB, undefined);
    hostAvailable = emergencyKiB + 10 * gib;
    await Promise.all([...activeRecovery.values()].map(fn => fn()));
    assert.equal(await pinnedPending, 0);

    // Retained non-compiler host floors cannot introduce a second memory threshold.
    hostAvailable = 26 * gib;
    const validationStatus = await runAdmissionCommand({
      signal: t.signal, root: fixture.native.admissionRoot,
      className: 'validation',
      floorKiB: 2 * gib,
      machine: 'fixture',
      repoDir: fixture.root,
      cacheBaseDir: fixture.root,
      readJobPeakKiB: () => null,
      env: workerEnv({ HAPPIER_ADMISSION_AUTO_HOST_MEMORY_FLOOR_KIB: String(25 * gib) }),
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
    });
    assert.equal(validationStatus, 0);
    assert.equal(acquires[3]?.autoHostMemoryFloorKiB, undefined);

    // The failed exact run's learned peak was censored at 36 GiB. Keep the
    // measured run's whole 56 GiB budget charged even with that warm identity.
    await writeFile(limitFile, 'max');
    hostAvailable = 82 * gib;
    const measurementStatus = await runAdmissionCommand({
      signal: t.signal, root: fixture.native.admissionRoot,
      className: 'gate-type-coherence',
      floorKiB: 36 * gib,
      ...measuredIdentity,
      measureFullCoherenceMemory: true,
      machine: 'fixture',
      repoDir: fixture.root,
      cacheBaseDir: fixture.root,
      readJobPeakKiB: () => null,
      env: workerEnv({ HAPPIER_ADMISSION_AUTO_HOST_MEMORY_FLOOR_KIB: String(25 * gib) }),
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
    });
    assert.equal(measurementStatus, 0);
    assert.equal(Number(await readFile(limitFile, 'utf8')), 56 * gib * 1024, 'apply the one-run compiler cap');
    assert.equal(acquires.at(-1)?.autoHostMemoryFloorKiB, undefined);
    assert.equal(admittedMessages.at(-1)?.floorKiB, 56 * gib, 'reserve the whole compiler budget despite censored history');
    const measurementPrefix = 'HSTACK_COHERENCE_MEMORY_MEASUREMENT ';
    const measurement = JSON.parse(stderrLines.find(line => line.startsWith(measurementPrefix)).slice(measurementPrefix.length));
    assert.equal(measurement.peakBytes, 43 * gib * 1024);
    assert.deepEqual(measurement.events, { max: 0, oom: 0, oom_kill: 0 });

    await writeFile(limitFile, 'max');
    hostAvailable = 50 * gib;
    const measureCli = (override = {}) => runAdmissionCommand({
      signal: t.signal, root: fixture.native.admissionRoot,
      className: 'compilation-cli',
      floorKiB: 15 * gib,
      ...cliIdentity,
      measureCompilerMemory: true,
      machine: 'fixture',
      repoDir: fixture.root,
      cacheBaseDir: fixture.root,
      readJobPeakKiB: () => null,
      env: workerEnv({ HAPPIER_ADMISSION_AUTO_HOST_MEMORY_FLOOR_KIB: String(25 * gib), ...override }),
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
    });
    assert.equal(await measureCli(), 0);
    assert.equal(Number(await readFile(limitFile, 'utf8')), 24 * gib * 1024, 'apply the one-run CLI cap');
    assert.equal(acquires.at(-1)?.autoHostMemoryFloorKiB, undefined);
    assert.equal(admittedMessages.at(-1)?.floorKiB, 24 * gib, 'reserve the whole budget despite the censored CLI run');

    const runWarmedCli = () => runAdmissionCommand({
      signal: t.signal, root: fixture.native.admissionRoot,
      className: 'compilation-cli',
      floorKiB: 15 * gib,
      ...warmedCliIdentity,
      machine: 'fixture',
      repoDir: fixture.root,
      cacheBaseDir: fixture.root,
      readJobPeakKiB: () => null,
      env: workerEnv({ HAPPIER_ADMISSION_AUTO_HOST_MEMORY_FLOOR_KIB: String(25 * gib) }),
      command: process.execPath,
      // Simulate the kernel refusing a 21 GiB payload if dispatch capped the scope.
      args: ['-e', `const max = require('node:fs').readFileSync(process.argv[1], 'utf8');
        if (max !== 'max' && Number(max) < 21 * 1024 ** 3) process.exit(137)`, limitFile],
    });
    await writeFile(limitFile, 'max');
    hostAvailable = 46 * gib;
    assert.equal(await runWarmedCli(), 0);
    assert.equal(await readFile(limitFile, 'utf8'), 'max');
    assert.equal(admittedMessages.at(-1)?.floorKiB, 16.5 * gib, 'broker must still charge the learned price');

    // A run's peak is read when the broker retires its slot, which can follow
    // the payload's exit. Change the simulated peak only after that.
    const retired = async () => {
      while ((await requestAdmissionSample(fixture.native.admissionRoot)).activeCount) await new Promise(resolve => setImmediate(resolve));
    };
    await retired();
    await writeFile(limitFile, 'max');
    completedPeakBytes = 6 * gib * 1024;
    hostTotal = hostAvailable = 44 * gib;
    assert.equal(await runWarmedCli(), 0);
    assert.equal(await readFile(limitFile, 'utf8'), 'max');
    assert.equal(admittedMessages.at(-1)?.floorKiB, 16.5 * gib);

    await writeFile(limitFile, 'max');
    await retired();
    hostAvailable = emergencyKiB + 22 * gib;
    completedPeakBytes = 21 * gib * 1024;
    assert.equal(await runWarmedCli(), 0);
    assert.equal(admittedMessages.at(-1)?.floorKiB, 6 * gib, 'the completed kernel peak funds the next grant');
    assert.equal(await readFile(limitFile, 'utf8'), 'max');
    assert.equal(await runWarmedCli(), 0);
    assert.equal(admittedMessages.at(-1)?.floorKiB, 21 * gib, 'the larger successful peak reprices the next grant');
    assert.equal(coherenceLimit, 'max', 'coherence admission must not become a kill limit');

    hostTotal = hostAvailable = 128 * gib;
    await writeFile(limitFile, '1024');
    const beforeLimit = stderrLines.length;
    assert.equal(await measureCli(), 75);
    assert.ok(stderrLines.slice(beforeLimit).some(line => line.includes(`${24 * gib} KiB`)));

    await writeFile(limitFile, 'max');
    const beforeDenial = stderrLines.length;
    assert.equal(await measureCli({ DENY_MEMORY: '1' }), 75);
    const denial = stderrLines.slice(beforeDenial).join('\n');
    assert.match(denial, /HSTACK_COMPILER_MEMORY_LIMIT.*MemoryMax/u);
    assert.doesNotMatch(denial, /private denial|happier-jobs-79-fixture/u);
  });
