// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdir, readFile, readlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { createAdmissionBroker, readAdmissionMemorySample } from './admission_broker.mjs';
import { requestAdmissionSample, runAdmittedTask } from './admission_client.mjs';
import { brokerAddress } from './admission_socket.mjs';
import { HEAVYWEIGHT_COMMAND_RESOURCES } from '../dev_targets/command_resources.mjs';

const exec = promisify(execFile);
const real = process.platform === 'linux' && process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS === '1';
const custody = fileURLToPath(new URL('../dev_targets/remote_execution_custody.sh', import.meta.url));
const jobPriority = fileURLToPath(new URL('./native_process_priority.sh', import.meta.url));
const processIdentity = fileURLToPath(new URL('./native_process_identity.sh', import.meta.url));
const clientModule = JSON.stringify(new URL('./admission_client.mjs', import.meta.url).href);
const cgroup = async pid => (await readFile(`/proc/${pid}/cgroup`, 'utf8')).trim();

test('a detached App Seat startup builds within its launcher reservation', {
  skip: !real, timeout: 15000,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'broker-seat-', parentDir: '/tmp' });
  const root = fixture.path('admission');
  await mkdir(root, { mode: 0o700 });
  const unit = `app-seat-test-${randomUUID().slice(0, 12)}-server.service`;
  const floorKiB = HEAVYWEIGHT_COMMAND_RESOURCES['runtime-build'].memoryKiB;
  const memory = () => ({ availableMemoryKiB: floorKiB, totalMemoryKiB: floorKiB });
  const startBroker = () => createAdmissionBroker({ root, sampleResources: ({ slots }) => readAdmissionMemorySample({
    slots, readMemory: memory, readProcesses: () => new Map(),
  }), readHostMemory: memory, readCpuCapacity: () => 16, readSlotWorkingSetKiB: () => null }).start();
  let broker = await startBroker();
  t.after(() => broker.close());
  await writeFile(fixture.path('build.mjs'), `
    import { runAdmittedTask, requestAdmissionSample } from ${clientModule};
    import { readFileSync } from 'node:fs';
    const root = process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT;
    const machine = process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE;
    try {
      for (const [className, floorKiB, requiredAdditionalBytes] of [
        ['source-bundle', 12582912, undefined], ['validation', 2097152, 1],
      ]) {
        await runAdmittedTask({ root, machine, className, floorKiB, requiredAdditionalBytes,
          cacheBaseDir: process.cwd(), noWait: true }, async env => {
          const sample = await requestAdmissionSample(root);
          console.log(JSON.stringify({ className, slot: env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT,
            group: readFileSync('/proc/self/cgroup', 'utf8').trim(),
            reserved: sample.reservedMemoryKiB, waiting: sample.waitingCount }));
        });
      }
    } catch (error) {
      console.log(JSON.stringify({ refusal: error.code }));
    }
  `);
  const buildInUnit = async (label, env) => {
    const { stdout } = await exec('systemd-run', [
      '--user', '--quiet', '--collect', '--wait', '--pipe', '--expand-environment=no',
      '--slice=happier-qa.slice', `--unit=${label}`, `--working-directory=${fixture.root}`,
      `--setenv=HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT=${env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT}`,
      `--setenv=HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE=${env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE}`,
      '--', '/bin/bash', '-c', '. "$1"; . "$2"; shift 2; (exec_in_jobs_scope "$@"); exit $?',
      'app-seat-home', processIdentity, jobPriority, process.execPath, fixture.path('build.mjs'),
    ], { signal: t.signal });
    return stdout.trim().split('\n').map(line => JSON.parse(line));
  };
  await runAdmittedTask({ root, machine: 'fixture', className: 'runtime-build', floorKiB,
    cacheBaseDir: fixture.root, requiredAdditionalBytes: 1, repoDir: fixture.root, env: {},
    appSeatUnit: unit, signal: t.signal }, async env => {
    assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, floorKiB);
    const differentUnit = unit.replace('-server.service', '-metro.service');
    assert.deepEqual(await buildInUnit(differentUnit, env), [{ refusal: 'HSTACK_MEMORY_BUSY' }]);
    for (const afterSuccession of [false, true]) {
      if (afterSuccession) {
        await broker.close();
        broker = await startBroker();
      }
      const builds = await buildInUnit(unit, env);
      assert.deepEqual(builds.map(result => result.className ?? result.refusal), ['source-bundle', 'validation']);
      for (const build of builds) {
        assert.match(build.group, /\/happier-jobs\.slice\/happier-jobs-\d+-\d+\.scope$/u);
        assert.equal(build.slot, env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT);
        assert.equal(build.reserved, floorKiB);
        assert.equal(build.waiting, 0);
      }
    }
  });
});

const brokerProcess = async pid => {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return fields[0] === 'Z' ? undefined : fields[19];
};

async function brokerPid(root) {
  // Read kernel credentials on this fixture's socket without booting a
  // replacement on failure, or inspecting any other process's arguments.
  const { stdout } = await exec('python3', ['-c', `
import socket, struct, sys
with socket.socket(socket.AF_UNIX) as peer:
  peer.connect(sys.argv[1])
  print(struct.unpack('3i', peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))[0])
`, brokerAddress(root)]);
  return Number(stdout);
}

for (const caller of ['remote job', 'transient service']) test(`a cold admission broker survives cancelling its ${caller} launcher`, {
  skip: !real, timeout: 15000,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'broker-launch-', parentDir: '/tmp' });
  const unit = `hstack-test-broker-caller-${randomUUID()}.${caller === 'remote job' ? 'scope' : 'service'}`;
  const admissionRoot = fixture.path('admission');
  await mkdir(admissionRoot, { mode: 0o700 });
  await writeFile(fixture.path('client.mjs'), `
    import { requestAdmissionSample } from ${clientModule};
    const kinds = await Promise.all(Array.from({ length: Number(process.argv[3]) }, async () =>
      (await requestAdmissionSample(process.argv[2])).kind));
    console.log(JSON.stringify({ kinds, pid: process.pid }));
    setInterval(() => {}, 1000);
  `);
  const remote = caller === 'remote job';
  const requestCount = remote ? 1 : 2;
  const client = [process.execPath, fixture.path('client.mjs'), admissionRoot, String(requestCount)];
  const command = caller === 'remote job'
    ? ['--scope', '--', 'env', 'HAPPIER_REMOTE_EXEC_LIFELINE=1', '/bin/bash', custody, 'run',
      fixture.path('remote-exec', 'scope.pid'), 'broker-lifetime-fixture', ...client]
    : ['--pipe', '--wait', '--', 'env', '-u', 'XDG_RUNTIME_DIR', '-u', 'DBUS_SESSION_BUS_ADDRESS', ...client];
  const child = spawn('systemd-run', ['--user', '--quiet', '--collect', '--expand-environment=no',
    `--unit=${unit}`, ...command], { cwd: fixture.root, stdio: ['pipe', 'pipe', 'pipe'] });
  const completion = once(child, 'close');
  let stderr = '';
  let originalBroker;
  let originalProcess;
  child.stderr.on('data', chunk => { stderr += chunk; });
  const stop = () => exec('systemctl', ['--user', 'stop', unit]);
  t.after(async () => {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) await stop();
    await completion;
    if (originalProcess === undefined) return;
    // The test root cleanup also ends the broker's socket lineage. Allow the
    // same test-only liveness window as the real custody fixture.
    for (let attempt = 0; attempt < 250; attempt++) {
      if (await brokerProcess(originalBroker) !== originalProcess) return;
      await delay(20);
    }
    assert.fail(`fixture broker ${originalBroker} outlived its removed root`);
  });
  const output = createInterface({ input: child.stdout });
  const line = await Promise.race([
    once(output, 'line', { signal: t.signal }).then(([line]) => line),
    completion.then(result => assert.fail(`caller exited before sampling admission: ${result} ${stderr}`)),
  ]);
  originalBroker = await brokerPid(admissionRoot);
  originalProcess = await brokerProcess(originalBroker);
  const { kinds, pid: callerPid } = JSON.parse(line);
  assert.deepEqual(kinds, Array(requestCount).fill('sample'));
  const callerGroup = await cgroup(callerPid);
  if (caller === 'remote job') assert.match(callerGroup, /\/happier-jobs\.slice\/happier-jobs-\d+-\d+\.scope$/u);
  else assert.ok(callerGroup.endsWith(`/${unit}`));
  assert.ok(originalBroker > 1);
  const originalSocket = await lstat(brokerAddress(admissionRoot), { bigint: true });

  if (caller === 'remote job') child.stdin.end();
  else await stop();
  await completion;
  if (caller === 'remote job') assert.match(stderr, /stopping owned job scope/u);
  const stopped = await exec('systemctl', ['--user', 'show', callerGroup.split('/').at(-1), '--property=ActiveState', '--value']);
  assert.notEqual(stopped.stdout.trim(), 'active', 'the original job unit is still active');
  assert.equal(await brokerPid(admissionRoot).catch(() => null), originalBroker,
    'cancellation killed the original admission broker');
  const brokerGroup = await cgroup(originalBroker);
  assert.doesNotMatch(brokerGroup, /\/happier-jobs\.slice\//u);
  assert.notEqual(brokerGroup, callerGroup);
  const { stdout: servicePid } = await exec('systemctl', ['--user', 'show', brokerGroup.split('/').at(-1), '--property=MainPID', '--value']);
  assert.equal(Number(servicePid), originalBroker);
  assert.equal(await readlink(`/proc/${originalBroker}/cwd`), admissionRoot);
  assert.equal((await requestAdmissionSample(admissionRoot)).kind, 'sample');
  const currentSocket = await lstat(brokerAddress(admissionRoot), { bigint: true });
  assert.equal(currentSocket.ino, originalSocket.ino, 'sampling launched a replacement broker');
  assert.equal(currentSocket.ctimeNs, originalSocket.ctimeNs);
});

test('a managed admission caller reports a user manager startup failure', { skip: !real, timeout: 15000 }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'broker-launch-', parentDir: '/tmp' });
  const root = fixture.path('admission');
  await mkdir(root, { mode: 0o700 });
  await writeFile(fixture.path('client.mjs'), `
    import { requestAdmissionSample } from ${clientModule};
    try { await requestAdmissionSample(process.argv[2]); }
    catch (error) { console.log(error.code); }
  `);
  const { stdout } = await exec('systemd-run', ['--user', '--quiet', '--collect', '--wait', '--pipe', '--expand-environment=no', '--',
    'env', `XDG_RUNTIME_DIR=${fixture.path('missing-runtime')}`, `DBUS_SESSION_BUS_ADDRESS=unix:path=${fixture.path('missing-bus')}`,
    process.execPath, fixture.path('client.mjs'), root], { signal: t.signal });
  assert.equal(stdout.trim(), 'HSTACK_ADMISSION_BROKER_STARTUP');
  await assert.rejects(lstat(brokerAddress(root)), { code: 'ENOENT' });
});

for (const linger of ['no', 'yes', 'unknown']) test(`cold broker reports user-manager lifetime without refusing admission (linger=${linger})`, {
  skip: process.platform !== 'linux',
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'broker-linger-', parentDir: '/tmp' });
  const root = fixture.path('broker');
  await mkdir(root, { mode: 0o700 });
  await writeFile(fixture.path('loginctl'), `#!/bin/sh
[ "$*" = "show-user $(id -u) -p Linger --value" ] || exit 2
${linger === 'unknown' ? 'exit 1' : 'echo ' + linger}
`, { mode: 0o755 });
  const child = spawn(process.execPath, [fileURLToPath(new URL('./admission_broker.mjs', import.meta.url)), '--serve',
    root, `--old-lock-path=${fixture.path('old.lock')}`], {
    env: { ...process.env, PATH: `${fixture.path()}:${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
  const lines = createInterface({ input: child.stdout });
  assert.equal(await Promise.race([once(lines, 'line').then(([line]) => line), closed.then(() => diagnostics)]), 'ready');
  assert.equal((await requestAdmissionSample(root)).kind, 'sample');
  // Let the real socket watcher retire the broker, including diagnostics
  // intentionally independent of the readiness path.
  await unlink(brokerAddress(root));
  assert.deepEqual(await closed, [0, null]);
  const warnings = diagnostics.split('\n').filter(line => line.includes('HSTACK_ADMISSION_BROKER_LINGER'));
  assert.deepEqual(warnings.map(line => JSON.parse(line).linger), linger === 'yes' ? [] : [linger]);
});
