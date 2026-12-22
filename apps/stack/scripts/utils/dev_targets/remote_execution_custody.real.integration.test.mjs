// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { access, copyFile, lstat, mkdir, open, readFile, readlink, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareExactGateWorktree } from '../../../../../scripts/workspaces/commitPackageTypecheck.mjs';
import { focusedSourceDirectory, focusedSourceIndexFile, focusedSourceScopeFile, publishFocusedWorktree } from './focused_worktree_pool.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { processCensusEnv } from '../../testkit/core/native_admission_fixture.mjs';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';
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


test('terminal scope custody retains an ordinary focused checkout only after its descendants exit', {
  skip: process.platform !== 'linux' || process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const { root } = await createTempFixture(t, { prefix: 'focused-scope-retirement-' });
  const env = await processCensusEnv(root, [process.pid]);
  const scratch = join(root, 'hstack-focused');
  const idle = join(root, `happier-focused-checkout-${process.getuid()}`);
  const repo = join(root, 'git-store-source');
  const install = join(root, 'compatible-install');
  await mkdir(repo);
  await mkdir(install);
  await writeFile(join(install, 'published'), 'shared dependency payload');
  const git = (cwd, ...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (message) => git(repo, '-c', 'user.name=Focused Fixture', '-c', 'user.email=focused@example.invalid', 'commit', '-qm', message);
  git(repo, 'init', '-q');
  await writeFile(join(repo, 'value'), 'authored source');
  await writeFile(join(repo, 'unchanged'), 'authored baseline');
  await writeFile(join(repo, '.gitignore'), 'node_modules\nignored\n');
  await writeFile(join(repo, '.gitattributes'), 'value text eol=lf\n');
  await mkdir(join(repo, 'nested'));
  await writeFile(join(repo, 'nested', 'value'), 'authored nested bytes\n');
  git(repo, 'add', '.');
  commit('first judged revision');
  const first = git(repo, 'rev-parse', 'HEAD');
  await writeFile(join(repo, 'value'), 'new tracked payload\n');
  await symlink('value', join(repo, 'authored-link'));
  await writeFile(join(repo, 'new-untracked-input'), 'captured in the second exact tree');
  git(repo, 'add', '.');
  commit('second judged revision');
  const second = git(repo, 'rev-parse', 'HEAD');
  await writeFile(join(repo, '.gitattributes'), 'value text eol=crlf\n');
  git(repo, 'add', '.gitattributes');
  commit('same blob with different checkout attributes');
  const third = git(repo, 'rev-parse', 'HEAD');
  writeFakeBin({ root, name: 'mktemp', content: `#!/bin/bash
if [[ "$*" == '-d /var/tmp/hstack-XXXXXX' ]]; then
  mkdir -m 700 -- ${JSON.stringify(scratch)} || exit
  printf '%s\n' ${JSON.stringify(scratch)}
else
  exec /usr/bin/mktemp "$@"
fi
` });
  const child = spawn('systemd-run', ['--user', '--scope', '--quiet', '--slice=happier-critical.slice', 'env',
    'HAPPIER_REMOTE_EXEC_LIFELINE=1', 'HAPPIER_REMOTE_EXEC_OWN_JOB_SCOPE=1', '/bin/bash', custody, 'run',
    join(root, 'remote-exec/reuse.pid'), 'scope-reuse', process.execPath, '-e', `
      const { copyFileSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, unlinkSync } = require('node:fs');
      const { execFileSync, spawn } = require('node:child_process');
      const { join } = require('node:path');
      const root = process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP;
      const source = join(root, 'focused-source');
      const scope = readFileSync('/proc/self/cgroup', 'utf8').trim().split('/').at(-1);
      const repo = ${JSON.stringify(repo)};
      execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', repo, source]);
      execFileSync('git', ['checkout', '-q', '--detach', ${JSON.stringify(first)}], { cwd: source });
      copyFileSync(join(source, '.git/index'), join(root, 'focused-source.index'));
      execFileSync('git', ['config', 'core.symlinks', 'false'], { cwd: source });
      writeFileSync(join(source, '.git/info/attributes'), 'value text eol=crlf\\n');
      writeFileSync(join(source, 'value'), 'staged payload from earlier test');
      execFileSync('git', ['add', '--', 'value'], { cwd: source });
      unlinkSync(join(source, 'value'));
      mkdirSync(join(source, 'value'));
      symlinkSync(${JSON.stringify(install)}, join(source, 'value', 'install'));
      symlinkSync(${JSON.stringify(install)}, join(source, 'node_modules'));
      writeFileSync(join(source, 'untracked-output'), 'from the earlier test');
      writeFileSync(join(source, 'ignored'), 'from the earlier test');
      writeFileSync(join(source, 'unchanged'), 'overwritten');
      writeFileSync(join(root, 'focused-source.scope'), scope + '\\n');
      const holder = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); process.send(process.pid); setInterval(() => {}, 1e4);'],
        { detached: true, cwd: source, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      holder.once('message', pid => { console.log('HOLDER=' + pid); process.exitCode = 81; holder.disconnect(); holder.unref(); });
    `], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const done = once(child, 'close');
  t.after(() => child.stdin.end());
  let output = '', error = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { error += chunk; });
  assert.deepEqual(await done, [81, null], output + error);
  const holder = /^HOLDER=(\d+)$/mu.exec(output);
  assert.ok(holder, output + error);
  assert.equal(Boolean(running(Number(holder[1]))), false, 'custody must retire the old detached cwd holder');
  const retained = await lstat(idle).catch(failure => assert.fail(output + error + failure.message));
  assert.ok(retained.isDirectory(), output + error);
  await assert.rejects(access(scratch), { code: 'ENOENT' });

  await mkdir(scratch, { mode: 0o700 });
  const source = focusedSourceDirectory(scratch);
  const target = git(repo, 'rev-parse', `${second}^{tree}`);
  const prepare = async (label, state, focusedScratch, ref = second) => {
    const written = async () => Number(/^write_bytes: (\d+)$/mu.exec(await readFile('/proc/self/io', 'utf8'))[1]);
    const before = await written();
    const tree = git(repo, 'rev-parse', `${ref}^{tree}`);
    const result = await prepareExactGateWorktree({ repo: join(repo, '.git'), state, ref, tree, focusedScratch });
    t.diagnostic(JSON.stringify({ label, ...result, physicalWriteBytes: await written() - before }));
    return result;
  };
  const prepared = await prepare('warm', source, scratch);
  assert.equal(prepared.reused, true);
  assert.equal((await lstat(source)).ino, retained.ino);
  assert.equal(git(source, 'rev-parse', 'HEAD^{tree}'), target);
  assert.equal(git(source, 'status', '--porcelain', '--untracked-files=all', '--ignored'), '');
  assert.equal(await readFile(join(source, 'value'), 'utf8'), 'new tracked payload\n');
  assert.equal(await readlink(join(source, 'authored-link')), 'value');
  assert.equal(await readFile(join(source, 'unchanged'), 'utf8'), 'authored baseline');
  assert.equal(await readFile(join(source, 'new-untracked-input'), 'utf8'), 'captured in the second exact tree');
  assert.equal(await readFile(join(install, 'published'), 'utf8'), 'shared dependency payload');

  const completedScope = 'happier-jobs-1-2.scope';
  const saveIndex = () => copyFile(join(source, '.git/index'), focusedSourceIndexFile(scratch));
  const complete = async () => {
    await writeFile(focusedSourceScopeFile(scratch), `${completedScope}\n`);
    assert.equal(publishFocusedWorktree(scratch, completedScope), true);
  };
  // A previous command may have materialized the requested tree with its
  // own attributes. Git's stat cache would mark the converted bytes clean.
  await saveIndex();
  const unchanged = await open(join(source, 'unchanged'));
  t.after(() => unchanged.close());
  await writeFile(join(source, '.git/info/attributes'), 'value text eol=crlf\n');
  await unlink(join(source, 'value'));
  git(source, 'checkout', '--', 'value');
  assert.equal(await readFile(join(source, 'value'), 'utf8'), 'new tracked payload\r\n');
  git(source, 'update-index', '--refresh');
  await complete();
  assert.equal((await prepare('same tree after attribute drift', source, scratch)).reused, true);
  assert.equal(await readFile(join(source, 'value'), 'utf8'), 'new tracked payload\n');
  assert.equal((await lstat(join(source, 'unchanged'))).ino, (await unchanged.stat()).ino);

  // Model another completed command whose test changed Git's sparse flags.
  // Git checkout --force alone would preserve the overwritten skipped file.
  await saveIndex();
  git(source, 'update-index', '--skip-worktree', 'unchanged');
  await writeFile(join(source, 'unchanged'), 'incorrect carried-forward bytes');
  await complete();
  const repaired = await prepare('same tree after index mutation', source, scratch);
  assert.equal(repaired.reused, true);
  assert.equal(await readFile(join(source, 'unchanged'), 'utf8'), 'authored baseline');

  // Checkout can fall back to worktree attributes missing from its index.
  await saveIndex();
  await writeFile(join(source, 'nested', '.gitattributes'), 'value text eol=crlf\n');
  await writeFile(join(source, 'nested', 'value'), 'previous test output');
  await complete();
  assert.equal((await prepare('same tree after untracked attributes', source, scratch)).reused, true);
  assert.equal(await readFile(join(source, 'nested', 'value'), 'utf8'), 'authored nested bytes\n');

  const coldSource = join(scratch, 'cold-comparison');
  assert.equal((await prepare('cold', coldSource)).reused, false);
  assert.equal(await readFile(join(coldSource, 'value'), 'utf8'), 'new tracked payload\n');

  // The target may change only the conversion rules for an unchanged blob.
  // Match the exact bytes that the cold materialization would expose.
  await saveIndex();
  await complete();
  const conversion = await prepare('authored conversion change', source, scratch, third);
  const coldNext = join(scratch, 'cold-conversion-comparison');
  await prepare('cold authored conversion change', coldNext, undefined, third);
  assert.equal(await readFile(join(coldNext, 'value'), 'utf8'), 'new tracked payload\r\n');
  assert.equal(await readFile(join(source, 'value'), 'utf8'), await readFile(join(coldNext, 'value'), 'utf8'));
  assert.equal(conversion.reused, false);
});
