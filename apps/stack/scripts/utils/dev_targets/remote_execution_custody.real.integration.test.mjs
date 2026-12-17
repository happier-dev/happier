import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { createAdmissionBroker } from '../proc/admission_broker.mjs';
import { requestAdmissionSample } from '../proc/admission_client.mjs';
const custody = new URL('./remote_execution_custody.sh', import.meta.url).pathname;
function running(pid) {
  const result = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  return result.status === 0 && result.stdout.trim() && !result.stdout.trim().startsWith('Z');
}
async function waitFor(predicate, message) {
  // Match the existing custody integration observation window.
  for (let attempt = 0; attempt < 250; attempt++) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(typeof message === 'function' ? message() : message);
}

// Requires the real systemd scope boundary: a detached worker remains in its
// cgroup even after its launcher process group has terminated. A dead SSH
// dispatcher also takes sshd's stdout/stderr readers with it, so custody's own
// teardown diagnostics must not end custody before it stops the scope.
for (const [admitted, cause] of [
  [false, 'lifeline EOF'], [true, 'lifeline EOF'],
  [false, 'dispatcher death'], [true, 'dispatcher death'],
  [true, 'explicit cancellation'],
]) test(`${cause} ends ${cause === 'explicit cancellation' ? 'a detached worker in the shared jobs slice and releases admission' : admitted ? 'the owned scope including a detached worker' : 'a queued job without running its payload'}`, {
  skip: process.platform !== 'linux' || process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const { root } = await createTempFixture(t, { prefix: 'custody-scope-' });
  const admissionRoot = join(root, 'admission');
  await mkdir(admissionRoot, { mode: 0o700 });
  // Only the OS resource sample is constructed; admission and slot sockets
  // are real and isolated from other lanes' host broker.
  const broker = createAdmissionBroker({ root: admissionRoot,
    oldLockPath: join(root, 'old.lock'),
    sampleResources: async () => ({ availableMemoryKiB: admitted ? 100 : 0, totalMemoryKiB: 100 }) });
  await broker.start();
  t.after(() => broker.close());
  const worker = join(root, 'worker.mjs');
  await writeFile(worker, `import { spawn } from 'node:child_process';
import { runAdmittedTask } from ${JSON.stringify(new URL('../proc/admission_client.mjs', import.meta.url).href)};
console.log('CLIENT ' + process.pid);
await runAdmittedTask({ root: ${JSON.stringify(admissionRoot)}, className: 'validation', floorKiB: 1,
  machine: 'fixture', repoDir: ${JSON.stringify(root)}, env: {} }, async (_env, signal) => {
  const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' });
  console.log('READY ' + child.pid);
  await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
});
`);
  const parentSlice = cause === 'explicit cancellation' ? 'happier-jobs' : 'happier-critical';
  const child = spawn('systemd-run', ['--user', '--scope', '--quiet', `--slice=${parentSlice}.slice`,
    'env', 'HAPPIER_REMOTE_EXEC_LIFELINE=1', '/bin/bash', custody, 'run',
    join(root, 'remote-exec', 'scope.pid'), 'native-scope-regression', process.execPath, worker], {
    env: { ...process.env, TMPDIR: root }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const completion = once(child, 'close');
  let output = '', error = '', workerPid;
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { error += chunk; });
  t.after(async () => {
    child.stdin.end();
    if (workerPid) { try { process.kill(workerPid, 'SIGKILL'); } catch {} }
    if (child.exitCode === null) child.kill('SIGTERM');
    await completion;
  });
  const ready = admitted ? /READY (\d+)/u : /CLIENT (\d+)/u;
  await waitFor(() => ready.test(output) || child.exitCode !== null, () => error);
  assert.match(output, ready, error);
  workerPid = Number(output.match(ready)[1]);
  await waitFor(async () => {
    const sample = await requestAdmissionSample(admissionRoot);
    return admitted ? sample.activeCount === 1 : sample.waitingCount === 1;
  }, 'job never reached its admission state');
  if (!admitted) assert.ok(!output.includes('READY'), 'queued payload ran before admission');
  const cgroup = (await readFile(`/proc/${workerPid}/cgroup`, 'utf8')).trim().split('/').at(-1);
  if (cause === 'explicit cancellation') assert.doesNotMatch(cgroup, /^happier-jobs-.*\.scope$/u);
  else assert.match(cgroup, /^happier-jobs-.*\.scope$/u);
  assert.equal((await requestAdmissionSample(admissionRoot)).activeCount, admitted ? 1 : 0);
  if (cause === 'explicit cancellation') {
    const cancel = spawn('/bin/bash', [custody, 'cancel', join(root, 'remote-exec', 'scope.pid'), 'native-scope-regression'],
      { env: { ...process.env, TMPDIR: root }, stdio: ['ignore', 'ignore', 'pipe'] });
    let cancelError = '';
    cancel.stderr.on('data', chunk => { cancelError += chunk; });
    assert.deepEqual(await once(cancel, 'close'), [0, null], cancelError);
  } else {
    if (cause === 'dispatcher death') { child.stdout.destroy(); child.stderr.destroy(); }
    child.stdin.end();
  }
  await completion;
  await waitFor(async () => {
    const sample = await requestAdmissionSample(admissionRoot);
    return sample.activeCount === 0 && sample.waitingCount === 0;
  }, 'broker slot or queued request survived cancellation');
  await waitFor(() => !running(workerPid), 'detached worker survived cancellation after broker slot release');
  const scope = spawnSync('systemctl', ['--user', 'show', cgroup, '--property=ActiveState', '--value'], { encoding: 'utf8' });
  assert.notEqual(scope.stdout.trim(), 'active', 'job scope survived cancellation');
  if (cause === 'lifeline EOF') assert.match(error, /"target_kind":"scope"/u);
});

for (const status of [0, 1]) test(`ordinary exit ${status} retires its owned scope and preserves the payload result`, {
  skip: process.platform !== 'linux' || process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const { root } = await createTempFixture(t, { prefix: 'custody-completion-' });
  const pidFile = join(root, 'remote-exec', 'completion.pid');
  const child = spawn('systemd-run', ['--user', '--scope', '--quiet', '--slice=happier-critical.slice',
    'env', 'HAPPIER_REMOTE_EXEC_LIFELINE=1', '/bin/bash', custody, 'run',
    pidFile, 'scope-completion', process.execPath, '-e', `
      const { spawn } = require('node:child_process');
      const { readFileSync } = require('node:fs');
      const [owner, , token] = readFileSync(${JSON.stringify(pidFile)}, 'utf8').split('\\n');
      console.log('SCOPE happier-jobs-' + owner + '-' + token + '.scope');
      const child = spawn(process.execPath, ['-e', \`
        const { readFileSync } = require('node:fs');
        process.on('SIGTERM', () => {});
        console.log('DETACHED ' + JSON.stringify({ pid: process.pid,
          stat: readFileSync('/proc/self/stat', 'utf8').trim(),
          scope: readFileSync('/proc/self/cgroup', 'utf8').trim().split('/').at(-1) }));
        setInterval(() => {}, 1000);
      \`], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
      child.stdout.once('data', chunk => process.stdout.write(chunk, () => process.exit(${status})));
    `], { env: { ...process.env, TMPDIR: root }, stdio: ['pipe', 'pipe', 'pipe'] });
  const completion = once(child, 'close');
  let output = '', error = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { error += chunk; });
  const detached = /^DETACHED (.+)$/mu;
  const startTime = stat => stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  t.after(async () => {
    child.stdin.end();
    await completion;
    const match = detached.exec(output);
    if (!match) return;
    const { pid, stat: original } = JSON.parse(match[1]);
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    if (stat && startTime(stat) === startTime(original) && running(pid)) {
      try { process.kill(pid, 'SIGKILL'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
  });
  assert.deepEqual(await completion, [status, null], error);
  const expectedScope = /^SCOPE (happier-jobs-\d+-\d+\.scope)$/mu.exec(output)?.[1];
  assert.ok(expectedScope, output + error);
  assert.match(output, detached, error);
  const { pid, scope } = JSON.parse(detached.exec(output)[1]);
  assert.equal(scope, expectedScope, 'fixture must create a scope owned by this wrapper');
  assert.equal(Boolean(running(pid)), false,
    'the detached scope member must be gone when custody returns the command result');
  const active = spawnSync('systemctl', ['--user', 'show', scope, '--property=ActiveState', '--value'], { encoding: 'utf8' });
  assert.notEqual(active.stdout.trim(), 'active', 'the owned scope must be retired');
  const events = error.split('\n').flatMap(line => {
    const prefix = '[preferred-execution] custody_signal ';
    return line.startsWith(prefix) ? [JSON.parse(line.slice(prefix.length))] : [];
  }).filter(event => event.target_kind === 'scope');
  assert.deepEqual(events.map(event => [event.reason, event.signal, event.target_id]),
    [['completed', 'TERM', scope], ['completed', 'KILL', scope]]);
  assert.ok(events.every(event => Number.isInteger(event.syscall_result)), error);
  if (status === 1) {
    const signals = new URL('./native_execution_signals.sh', import.meta.url).pathname;
    const retired = spawnSync('/bin/bash', ['-c', `
      . "$1"
      native_execution_signal scope-fixture scope-fixture completed KILL scope "$2" ''
      exit "$native_signal_result"
    `, 'retired-scope', signals, scope], { encoding: 'utf8' });
    assert.ok(retired.status > 0, retired.stderr);
    const event = JSON.parse(retired.stderr.trim().slice('[preferred-execution] custody_signal '.length));
    assert.equal(event.target_id, scope);
    assert.equal(event.syscall_result, retired.status);
  }
});
