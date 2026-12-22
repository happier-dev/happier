// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { access, copyFile, lstat, mkdir, open, readFile, readlink, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { prepareExactGateWorktree } from '../../../../../scripts/workspaces/commitPackageTypecheck.mjs';
import { claimFocusedWorktree, focusedIdleDirectories, focusedSourceDirectory, focusedSourceIndexFile, focusedSourceScopeFile, publishFocusedWorktree } from './focused_worktree_pool.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { buildNativeAdmissionFixtureEnv, processCensusEnv } from '../../testkit/core/native_admission_fixture.mjs';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';
import { createAdmissionBroker } from '../proc/admission_broker.mjs';
import { requestAdmissionSample } from '../proc/admission_client.mjs';
import { inspectWorkerDiskBudget } from './worker_disk_budget.mjs';
import { revisionInstallDir } from '../../build/source_revision_install_disk.mjs';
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
  const idle = focusedIdleDirectories(root);
  assert.equal(idle.length, 1, output + error);
  const retained = await lstat(idle[0]).catch(failure => assert.fail(output + error + failure.message));
  assert.ok(retained.isDirectory(), output + error);
  await assert.rejects(access(scratch), { code: 'ENOENT' });

  await mkdir(scratch, { mode: 0o700 });
  const source = focusedSourceDirectory(scratch);
  const target = git(repo, 'rev-parse', `${second}^{tree}`);
  const prepare = async (label, state, focusedScratch, ref = second, focusedSourceClaimed = false) => {
    const written = async () => Number(/^write_bytes: (\d+)$/mu.exec(await readFile('/proc/self/io', 'utf8'))[1]);
    const before = await written();
    const tree = git(repo, 'rev-parse', `${ref}^{tree}`);
    const result = await prepareExactGateWorktree({ repo: join(repo, '.git'), state, ref, tree, focusedScratch, focusedSourceClaimed });
    t.diagnostic(JSON.stringify({ label, ...result, physicalWriteBytes: await written() - before }));
    return result;
  };
  assert.equal(claimFocusedWorktree(scratch, join(repo, '.git')), true);
  const prepared = await prepare('warm', source, scratch, second, true);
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
  await saveIndex();
  await complete();
  assert.equal(claimFocusedWorktree(scratch, join(repo, '.git')), true);
  await assert.rejects(prepare('claimed conversion', source, scratch, second, true),
    { code: 'HSTACK_DISK_UNAVAILABLE' });
  assert.equal(await readFile(join(source, 'value'), 'utf8'), 'new tracked payload\r\n');
});

test('two completed focused checkouts survive for overlapping reuse after separate admissions', {
  skip: process.platform !== 'linux' || process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const { root } = await createTempFixture(t, { prefix: 'fp-cap-' });
  const admissionRoot = join(root, 'admission');
  const cacheBaseDir = join(root, 'cache');
  const repo = join(root, 'repo');
  await Promise.all([admissionRoot, cacheBaseDir, repo].map(path => mkdir(path, { mode: 0o700 })));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  const revisions = [];
  for (const body of ['first judged source', 'second judged source']) {
    await writeFile(join(repo, 'authored.txt'), body);
    git('add', 'authored.txt');
    git('-c', 'user.name=Pool Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', body);
    revisions.push({ body, ref: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}') });
  }
  const fixtureBytes = 32 * 1024 ** 3;
  const availableMemoryKiB = 24 * 1024 ** 2;
  const diskDemands = [];
  const disk = async request => {
    const result = await inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'fixture-mount', availableBytes: fixtureBytes, totalBytes: fixtureBytes }) });
    diskDemands.push(result.requiredAdditionalBytes);
    return result;
  };
  const brokerFor = rotational => createAdmissionBroker({ root: admissionRoot, oldLockPath: join(root, 'legacy.lock'),
    sampleResources: async () => ({ availableMemoryKiB, totalMemoryKiB: availableMemoryKiB }),
    readCpuCapacity: () => 8, readCpuPressure: () => 0, readHostLoad: () => 0, readRotationalDisk: () => rotational,
    readAdmittedCpuCores: () => 0, readIoFullPressure: () => 0, checkDisk: disk, admitDisk: disk });
  const broker = brokerFor(false);
  await broker.start();
  t.after(() => broker.close());

  const tokens = new Map();
  const server = createServer(socket => {
    const lines = createInterface({ input: socket });
    lines.once('line', line => {
      const fact = JSON.parse(line);
      tokens.get(fact.label).resolve({ ...fact, socket });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const worker = join(root, 'worker.mjs');
  const installIdentity = 'e'.repeat(64);
  const install = revisionInstallDir(join(root, 'source-revision-trees'), installIdentity);
  await mkdir(join(install, 'node_modules'), { recursive: true });
  await writeFile(join(install, '.happier-revision-tree.json'), JSON.stringify({ installIdentity, binPaths: [] }));
  await writeFile(worker, `
    import { copyFile, lstat, readFile, writeFile } from 'node:fs/promises';
    import { once } from 'node:events';
    import { createConnection } from 'node:net';
    import { runAdmittedTask } from ${JSON.stringify(new URL('../proc/admission_client.mjs', import.meta.url).href)};
    import { prepareExactGateWorktree } from ${JSON.stringify(new URL('../../../../../scripts/workspaces/commitPackageTypecheck.mjs', import.meta.url).href)};
    import { focusedSourceDirectory, focusedSourceIndexFile, focusedSourceScopeFile } from ${JSON.stringify(new URL('./focused_worktree_pool.mjs', import.meta.url).href)};
    const [label, jobRoot, ref, tree] = process.argv.slice(2);
    const scratch = process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP;
    if (scratch !== jobRoot) throw new Error('fixture escaped command scratch');
    process.env.TMPDIR = scratch;
    const source = focusedSourceDirectory(scratch);
    const scope = (await readFile('/proc/self/cgroup', 'utf8')).trim().split('/').at(-1);
    await runAdmittedTask({ root: ${JSON.stringify(admissionRoot)}, className: 'focused-validation-cli', floorKiB: 2 * 1024 ** 2,
      machine: 'isolated-capacity-fixture', repoDir: ${JSON.stringify(repo)}, cacheBaseDir: ${JSON.stringify(cacheBaseDir)},
      ...(label === 'D' && { noWait: true, focusedWorktree: true, component: 'apps/cli', entry: 'vitest',
        exactAdmission: { focusedSourceRepo: 'repo/.git',
          revisionInstall: { nodeAbi: process.versions.modules, [process.arch]: ${JSON.stringify(installIdentity)} } } }),
      env: { ...process.env, HOME: ${JSON.stringify(root)}, HAPPIER_STACK_STORAGE_DIR: ${JSON.stringify(root)} } }, async (env, signal) => {
      const focusedSourceClaimed = env.HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED === ${JSON.stringify(installIdentity)};
      const { reused } = await prepareExactGateWorktree({ repo: ${JSON.stringify(join(repo, '.git'))}, state: source,
        ref, tree, focusedScratch: scratch, signal, focusedSourceClaimed, seedFocusedCheckout: label === 'E' });
      await copyFile(source + '/.git/index', focusedSourceIndexFile(scratch));
      const { ino } = await lstat(source);
      const body = await readFile(source + '/authored.txt', 'utf8');
      const held = createConnection(${port}, '127.0.0.1');
      held.once('connect', () => held.write(JSON.stringify({ label, scope, focusedSourceClaimed, reused, ino, body }) + '\\n'));
      try { await once(held, 'end', { signal }); } finally { held.destroy(); }
      await writeFile(focusedSourceScopeFile(scratch), scope + '\\n');
    });
  `);
  const env = processCensusEnv(root, [process.pid], buildNativeAdmissionFixtureEnv());
  writeFakeBin({ root, name: 'mktemp', content: `#!/bin/bash
if [[ "$1" = -d && "$2" = /var/tmp/hstack-XXXXXX ]]; then
  mkdir -m 700 -- "$POOL_FIXTURE_SCRATCH" || exit
  printf '%s\\n' "$POOL_FIXTURE_SCRATCH"
else
  exec /usr/bin/mktemp "$@"
fi
` });
  const start = (label, { ref, tree }) => {
    const scratch = join(root, 'hstack-' + label);
    const child = spawn('systemd-run', ['--user', '--scope', '--quiet', '--slice=happier-critical.slice', 'env',
      'HAPPIER_REMOTE_EXEC_LIFELINE=1', 'HAPPIER_REMOTE_EXEC_OWN_JOB_SCOPE=1', '/bin/bash',
      custody, 'run', join(root, 'remote-exec', label + '.pid'),
      'pool-fixture-' + label, process.execPath, '--conditions=happier-source', worker, label, scratch, ref, tree],
    { env: { ...env, TMPDIR: root, POOL_FIXTURE_SCRATCH: scratch }, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const result = once(child, 'close');
    const handshake = Promise.withResolvers();
    tokens.set(label, handshake);
    result.then(() => handshake.reject(new Error(label + ' exited before checkout was ready\n' + output)));
    t.after(async () => { child.stdin.end(); await result; });
    return { scratch, facts: handshake.promise, async finish() {
      (await handshake.promise).socket.end();
      assert.deepEqual(await result, [0, null], output);
      await assert.rejects(access(scratch), { code: 'ENOENT' });
      t.diagnostic(label + ' terminal: ' + output.trim());
    } };
  };

  assert.deepEqual(focusedIdleDirectories(root), []);
  const [a, b] = [start('A', revisions[0]), start('B', revisions[1])];
  const [first, second] = await Promise.all([a.facts, b.facts]);
  assert.notEqual(first.scope, second.scope);
  assert.notEqual(first.ino, second.ino);
  assert.equal(first.reused, false);
  assert.equal(second.reused, false);
  assert.equal((await requestAdmissionSample(admissionRoot)).activeCount, 2);
  assert.ok(diskDemands.includes(2_352_234_496));

  await a.finish();
  assert.equal(focusedIdleDirectories(root).length, 1);
  await b.finish();
  const published = await Promise.all(focusedIdleDirectories(root).map(path => lstat(path)));
  assert.deepEqual(new Set(published.map(info => info.ino)), new Set([first.ino, second.ino]));

  // Repeat on a rotational worker. C holds its ordinary writer. Only D can
  // consume the other retained checkout with a compatible installation.
  await broker.close();
  const rotational = brokerFor(true);
  await rotational.start();
  t.after(() => rotational.close());
  const c = start('C', revisions[1]);
  const next = await c.facts;
  assert.equal(focusedIdleDirectories(root).length, 1);
  const d = start('D', revisions[0]);
  const parallel = await d.facts;
  assert.equal(next.focusedSourceClaimed, false);
  assert.equal(parallel.focusedSourceClaimed, true);
  const activeCount = (await requestAdmissionSample(admissionRoot)).activeCount;
  t.diagnostic(`Retained inodes ${first.ino}, ${second.ino}; claimed ${next.ino}, ${parallel.ino} with ${activeCount} live grants`);
  assert.deepEqual(focusedIdleDirectories(root), []);
  assert.equal(activeCount, 2);
  await c.finish();

  // A checkout left by the old worker is still eligible. Race two claimers
  // for its inode while D still owns the other checkout.
  const [soleIdle] = focusedIdleDirectories(root);
  const legacy = join(root, `happier-focused-checkout-${process.getuid()}`);
  await rename(soleIdle, legacy);
  const attempts = await Promise.all(['one', 'two'].map(async name => {
    const scratch = join(root, `hstack-race-${name}`);
    await mkdir(scratch, { mode: 0o700 });
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { claimFocusedWorktree } from ${JSON.stringify(new URL('./focused_worktree_pool.mjs', import.meta.url).href)};
      for await (const _chunk of process.stdin) {}
      process.exitCode = claimFocusedWorktree(process.argv[1], process.argv[2]) ? 0 : 1;
    `, scratch, join(repo, '.git')]);
    const completion = once(child, 'close');
    return { scratch, release: () => child.stdin.end(), completion };
  }));
  for (const attempt of attempts) attempt.release();
  const claimed = [];
  for (const attempt of attempts) {
    const [code, signal] = await attempt.completion;
    assert.equal(signal, null);
    const source = focusedSourceDirectory(attempt.scratch);
    if (code === 0) claimed.push((await lstat(source)).ino);
    else {
      assert.equal(code, 1);
      await assert.rejects(access(source), { code: 'ENOENT' });
    }
  }
  assert.deepEqual(claimed, [next.ino]);
  await assert.rejects(access(legacy), { code: 'ENOENT' });
  assert.deepEqual(focusedIdleDirectories(root), []);
  await d.finish();

  assert.equal(next.body, revisions[1].body);
  assert.equal(parallel.body, revisions[0].body);
  assert.equal(next.reused, true);
  assert.equal(parallel.reused, true);
  assert.deepEqual(new Set([next.ino, parallel.ino]), new Set([first.ino, second.ino]));

  // A sequential seed must leave the existing idle checkout untouched even
  // on a rotational worker, where cold writers cannot overlap.
  const e = start('E', revisions[1]);
  const seed = await e.facts;
  await e.finish();
  assert.equal(seed.reused, false);
  assert.notEqual(seed.ino, parallel.ino);
  const pooled = await Promise.all(focusedIdleDirectories(root).map(path => lstat(path)));
  assert.deepEqual(new Set(pooled.map(info => info.ino)), new Set([parallel.ino, seed.ino]));
});
