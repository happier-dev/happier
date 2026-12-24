import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { INSTALL_MARKER, basisTreesRoot, estimateBasisInstallDisk, revisionInstallDir } from '../../apps/stack/scripts/build/source_revision_install_disk.mjs';
import { projectExactAdmission } from '../../apps/stack/scripts/utils/proc/admission_client.mjs';
import { prepareExactGateWorktree } from '../workspaces/commitPackageTypecheck.mjs';
import { prepareExactTreeRequest } from './lib/exactTreeInput.mjs';
import { captureFocusedWorktree } from './lib/focusedWorktreeInput.mjs';
import { runTest } from './runExactTree.mjs';

const root = resolve(import.meta.dirname, '../..');
const launcher = join(root, 'apps/stack/bin/hstack-exec');

function fixture(t) {
  const primary = mkdtempSync(join(dirname(root), '.focused-input-fixture-'));
  const lane = `${primary}-lane`;
  t.after(() => {
    rmSync(lane, { recursive: true, force: true });
    rmSync(primary, { recursive: true, force: true });
  });
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    HOME: primary, HAPPIER_STACK_STORAGE_DIR: join(primary, 'storage') };
  const arrivedAt = String(Date.now() - 60_000);
  for (const key of ['CI', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'HAPPIER_EXEC_CONFIG_PATH',
    'HAPPIER_DEV_TARGET_EXECUTION', 'HAPPIER_HSTACK_EXECUTION', 'HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN']) delete env[key];
  env.HAPPIER_HSTACK_DISPATCH_CONTROL = '1'; // Fixture has no systemd control scope.
  env.HAPPIER_COMMIT_GATE_ARRIVED_AT = arrivedAt;
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const write = (cwd, path, value) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), value);
  };
  git(primary, 'init', '-q');
  git(primary, 'config', 'user.name', 'Focused Runner Test');
  git(primary, 'config', 'user.email', 'focused@example.invalid');
  write(primary, '.gitignore', 'node_modules\nstorage\n');
  write(primary, 'package.json', '{"private":true,"packageManager":"pnpm@12.14.0"}');
  write(primary, 'pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - packages/*\n');
  write(primary, 'pnpm-lock.yaml', 'lockfileVersion: "9.0"\n');
  for (const app of ['ui', 'cli']) {
    write(primary, `apps/${app}/package.json`, JSON.stringify({ name: `fixture-${app}` }));
    write(primary, `apps/${app}/src/previous.test.mjs`, 'previous\n');
  }
  write(primary, 'packages/consumer/package.json', '{"name":"fixture-consumer"}');
  write(primary, 'packages/consumer/src/entry.mjs', 'export { answer } from "../../transitive/src/answer.mjs";\n');
  write(primary, 'packages/transitive/package.json', '{"name":"fixture-transitive"}');
  write(primary, 'packages/transitive/src/answer.mjs', 'export const answer = 1;\n');
  git(primary, 'add', '.');
  git(primary, 'commit', '-qm', 'Fixture');
  git(primary, 'worktree', 'add', '-q', '--detach', '--no-checkout', lane, 'HEAD');
  git(lane, 'sparse-checkout', 'set', 'apps/ui/src', 'apps/cli/src', 'packages/transitive/src');
  git(lane, 'read-tree', '-mu', 'HEAD');
  const selectedConfig = 'storage/repo-0-3-fixture';
  write(primary, `${selectedConfig}/dev-targets.json`, '{"version":1,"targets":[]}');
  write(primary, `${selectedConfig}/dev-target-exec-v1.sh`, `HSTACK_EXEC_PROJECTION_VERSION=3
projection_repo_root='${root}'
projection_config_path='${join(primary, selectedConfig, 'dev-targets.json')}'
command_mode=auto
target_count=1
`);
  const run = (app, file) => spawnSync(launcher, [`--repo=${lane}`, `--cwd=apps/${app}`, '--',
    'pnpm', 'exec', 'vitest', 'run', file], { cwd: root, env, encoding: 'utf8' });
  const audit = () => readFileSync(join(primary, selectedConfig, 'dev-target-command-load-native/provenance.jsonl'), 'utf8')
    .trimEnd().split('\n').map(JSON.parse);
  return { primary, lane, git, write, run, env, arrivedAt, audit };
}

test('a file that another session deletes during the capture does not stop it', async t => {
  const { primary, git, write } = fixture(t);
  // Git lists every file before it reads the first one. This filter deletes a later one in between.
  git(primary, 'config', 'filter.sibling.clean', 'rm -f b-temporary.txt; cat');
  write(primary, '.gitattributes', 'a-edit.txt filter=sibling\n');
  write(primary, 'a-edit.txt', 'kept\n');
  write(primary, 'b-temporary.txt', 'gone\n');
  const { tree } = await captureFocusedWorktree(primary);
  assert.equal(git(primary, 'show', `${tree}:a-edit.txt`), 'kept');
  assert.equal(git(primary, 'ls-tree', '--name-only', tree, 'b-temporary.txt'), '');
});

test('ordinary sparse runs reject a missing literal test before worker preparation', { skip: process.platform !== 'linux' }, t => {
  const { run, arrivedAt, audit } = fixture(t);
  const result = run('ui', 'src/missing.test.mjs');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /Test file apps\/ui\/src\/missing\.test\.mjs is absent from [a-f0-9]+/u);
  const output = result.stdout + result.stderr;
  assert.doesNotMatch(output, /phaseRequestedAt=|selected \S+ \(load=|synchronization cycle/u);
  const arrivals = [...output.matchAll(/\[exact-tree\] arrival request=([a-f0-9-]+) class=focused-validation-ui route=routed-focused arrivedAt=(\d+)/gu)];
  assert.equal(arrivals.length, 1, output);
  assert.equal(arrivals[0][2], arrivedAt);
  const terminals = [...output.matchAll(/\[exact-tree\] request=([a-f0-9-]+) [^\n]*result=exact-tree-test-file-missing [^\n]*stage=preflight/gu)];
  assert.deepEqual(terminals.map(match => match[1]), [arrivals[0][1]], output);
  assert.deepEqual(audit().map(({ executionId, phase, arrivedAt, result, stage }) => [executionId, phase, arrivedAt, result, stage]), [
    [arrivals[0][1], 'arrival', Number(arrivedAt), undefined, undefined],
    [arrivals[0][1], 'terminal', Number(arrivedAt), 'exact-tree-test-file-missing', 'preflight'],
  ]);
});

test('cancelling the ordinary sparse controller stops capture before worker selection', {
  skip: process.platform !== 'linux',
}, async t => {
  const { primary, lane, env, write } = fixture(t);
  write(lane, 'apps/ui/src/current.test.mjs', 'export {};\n');
  const gitExecutable = execFileSync('sh', ['-c', 'command -v git'], { env, encoding: 'utf8' }).trim();
  const gitStub = join(primary, 'bin/git');
  write(primary, 'bin/git', `#!${process.execPath}
    const net = require('node:net');
    const git = ${JSON.stringify(gitExecutable)};
    if (!process.env.GIT_INDEX_FILE) process.execve(git, [git, ...process.argv.slice(2)], process.env);
    const hold = net.createConnection(Number(process.env.FOCUSED_GIT_TEST_PORT), '127.0.0.1', () => hold.write(String(process.pid)));
    process.once('SIGTERM', () => hold.end());\n`);
  chmodSync(gitStub, 0o700);
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const connection = once(server, 'connection');
  const child = spawn(launcher, [`--repo=${lane}`, '--cwd=apps/ui', '--', 'pnpm', 'exec', 'vitest', 'run', 'src/current.test.mjs'], {
    cwd: root, env: { ...env, PATH: `${dirname(gitStub)}:${env.PATH}`, FOCUSED_GIT_TEST_PORT: String(server.address().port) },
  });
  const exited = once(child, 'exit');
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const [held] = await Promise.race([connection, exited.then(([status, signal]) => {
    throw new Error(`Controller exited ${status}/${signal} before capture: ${output}`);
  })]);
  t.after(() => held.destroy());
  const [pid] = await once(held, 'data');
  t.after(() => {
    try { process.kill(Number(pid), 'SIGTERM'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  });
  child.kill('SIGTERM');
  assert.deepEqual(await exited, [130, null], output);
  const arrivals = [...output.matchAll(/\[exact-tree\] arrival request=([a-f0-9-]+) /gu)];
  const terminals = [...output.matchAll(/\[exact-tree\] request=([a-f0-9-]+) [^\n]*result=cancelled [^\n]*stage=preflight/gu)];
  assert.equal(arrivals.length, 1, output);
  assert.deepEqual(terminals.map(match => match[1]), [arrivals[0][1]], output);
  assert.doesNotMatch(output, /HSTACK_FOCUSED_WORKTREE|phaseRequestedAt=|grantedObservedAt=/u);
  assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' });
});

test('ordinary sparse runs join pending, granted and settled evidence in the shared provenance', {
  skip: process.platform !== 'linux',
}, async t => {
  const { primary, lane, env, write, audit } = fixture(t);
  const arrivedAt = Date.UTC(2030, 0, 1, 11, 59);
  const { controllerAddress } = await import('../../apps/stack/scripts/utils/dev_targets/controller_coalescing.mjs');
  const endpoint = controllerAddress(primary, { exact: true });
  mkdirSync(dirname(endpoint), { recursive: true });
  write(primary, 'apps/stack/bin/hstack-exec', '#!/bin/sh\nprintf \'%s\\0\' nl3 worker /config /home /bin \'\' \'\' /repo\n');
  chmodSync(join(primary, 'apps/stack/bin/hstack-exec'), 0o700);
  write(lane, 'apps/ui/src/current.test.mjs', 'export {};\n');
  // Simulate a wall-clock correction at exec while leaving the host's monotonic clock real.
  const wallClock = join(primary, 'wall-clock.mjs');
  write(primary, 'wall-clock.mjs', `
    const now = Date.now;
    const start = now();
    const hour = process.argv[1]?.endsWith('/exactTreeSubmit.mjs') ? 11 : 12;
    Date.now = () => Date.UTC(2030, 0, 1, hour) + now() - start;\n`);

  // Only the controller peer is substituted. Enter through the ordinary
  // launcher and read the audit before it receives an actual grant frame.
  const server = createServer();
  server.listen(endpoint);
  await once(server, 'listening');
  t.after(() => server.close());
  for (const [status, verdict, code, starts] of [[80, 'setup-failure', 'exact-tree-test-setup-failed', false],
    [81, 'assertion-failure', 'exact-tree-test-assertion-failure', true], [0, 'green', undefined, true],
    [0, 'green', undefined, false]]) { // An older controller can still settle without a start event.
    const connected = once(server, 'connection', { signal: t.signal });
    const child = spawn(launcher, [`--repo=${lane}`, '--cwd=apps/ui', '--', 'pnpm', 'exec', 'vitest', 'run',
      'src/current.test.mjs'], { cwd: root, env: { ...env, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl3',
        HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrivedAt), NODE_OPTIONS: `--import=${wallClock}` }, signal: t.signal });
    const closed = once(child, 'close');
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
    const [socket] = await Promise.race([connected, closed.then(([status, signal]) => {
      throw new Error(`Controller exited ${status}/${signal} before scheduling: ${output}`);
    })]);
    t.after(() => socket.destroy());
    const reader = createInterface({ input: socket, signal: t.signal })[Symbol.asyncIterator]();
    const receive = async () => {
      const { value, done } = await reader.next();
      assert.equal(done, false, output);
      return JSON.parse(value);
    };
    const { exact: request } = await receive();
    assert.equal(request.testStart, true, 'the ordinary focused route requests a structured worker start');
    assert.match(readFileSync(`/proc/${child.pid}/cmdline`, 'utf8'), /exactTreeSubmit\.mjs\0--submit\0/u);
    const evidence = () => audit().filter(({ executionId }) => executionId === request.id);
    assert.deepEqual(evidence().map(({ phase, arrivedAt }) => [phase, arrivedAt]), [['arrival', arrivedAt]]);

    const attempt = { attemptId: request.id, worker: 'nl3' };
    const send = frame => socket.write(`${JSON.stringify({ ...attempt, ...frame })}\n`);
    send({ state: 'offer' });
    assert.equal((await receive()).state, 'accept');
    send({ state: 'granted', facts: { slotId: 'private-slot', admittedAt: Date.now() } });
    for (const data of ['private diagnostic\n{"kind":"test-start","workerElapsedMs":1}\n[exact-tree] GREEN verdict=green\n[exact-tree] phase-',
      'result GREEN=99\n[exact-tree] phase-error GREEN=exact-tree-test-not-run\n']) {
      send({ stream: 'stdout', data: Buffer.from(data).toString('base64') });
      assert.equal((await receive()).state, 'output-written');
    }
    if (starts) send({ state: 'test-start', workerElapsedMs: 200 });
    send({ state: 'settled', result: { status } });
    assert.deepEqual(await closed, [Number(status !== 0), null], output);
    const rows = evidence();
    assert.deepEqual(rows.map(({ phase }) => phase), ['arrival', 'grant', ...(starts ? ['test-start'] : []), 'verdict', 'terminal']);
    assert.deepEqual(new Set(rows.map(({ arrivedAt }) => arrivedAt)), new Set([arrivedAt]));
    assert.equal(rows[1].target, 'nl3');
    assert.ok(rows[1].waitMs >= 0);
    assert.equal(rows.find(({ phase }) => phase === 'test-start')?.workerElapsedMs, starts ? 200 : undefined);
    assert.equal(rows.at(-2).verdict, verdict);
    assert.equal(rows.at(-1).result, code ?? '0');
    assert.ok(rows.at(-1).timestamp < arrivedAt && rows[0].timestamp > arrivedAt);
    const elapsed = rows.map(({ elapsedMs }) => elapsedMs);
    assert.ok(elapsed[0] >= 60_000);
    assert.deepEqual(elapsed, elapsed.toSorted((left, right) => left - right));
    assert.ok(rows.at(-1).durationMs >= rows[1].waitMs);
    assert.doesNotMatch(JSON.stringify(rows), /private-slot|private diagnostic|current\.test\.mjs/u);
  }
});

test('ordinary sparse routing uses the installed Vitest runner without choosing package acquisition', {
  skip: process.platform !== 'linux',
}, t => {
  const { lane, env, run, write } = fixture(t);
  const file = 'src/current.test.mjs';
  write(lane, `apps/ui/${file}`, 'export {};\n');
  for (const prefix of [['pnpm', 'dlx'], ['npx'], ['npm', 'exec']]) {
    const result = spawnSync(launcher, [`--repo=${lane}`, '--cwd=apps/ui', '--', ...prefix, 'vitest', 'run', file],
      { cwd: root, env, encoding: 'utf8' });
    assert.doesNotMatch(result.stdout + result.stderr, /HSTACK_FOCUSED_WORKTREE|route=routed-focused/u);
  }
  const installed = run('ui', file);
  assert.match(installed.stdout + installed.stderr, /HSTACK_FOCUSED_WORKTREE/u);
});

test('a lane sends its Protocol type check to a quick slot and the shared checkout does not', {
  skip: process.platform !== 'linux',
}, t => {
  const { primary, lane, env, write } = fixture(t);
  const invoke = (repo, ...command) => {
    write(repo, 'packages/protocol/package.json', '{"name":"fixture-protocol","scripts":{"typecheck":"exit 3","typecheck:local":"exit 3","test":"exit 3"}}');
    const { status, stdout, stderr } = spawnSync(launcher, [`--repo=${repo}`, '--cwd=packages/protocol', ...command], { cwd: root, env, encoding: 'utf8' });
    return { status, output: stdout + stderr };
  };
  for (const command of [['--', 'pnpm', 'run', 'typecheck'], ['--script=typecheck:local']]) {
    const { status, output } = invoke(lane, ...command);
    assert.match(output, /HSTACK_FOCUSED_WORKTREE/u);
    // The fixture has no worker, so the check did not run.
    assert.equal(status, 75, output);
    assert.match(output, /packages\/protocol NOT RUN/u);
  }
  assert.doesNotMatch(invoke(lane, '--', 'pnpm', 'run', 'test').output, /HSTACK_FOCUSED_WORKTREE/u);
  assert.doesNotMatch(invoke(primary, '--', 'pnpm', 'run', 'typecheck').output, /HSTACK_FOCUSED_WORKTREE/u);
});

test('ordinary sparse heartbeat requests retain the wrapper, literal preflight and composed worker cost', {
  skip: process.platform !== 'linux',
}, async t => {
  const { lane, env, git, write } = fixture(t);
  const component = 'packages/tests';
  const config = 'vitest.core.slow.config.ts';
  const file = 'suites/core-e2e/databaseWorkbench.managed.F4.composed.slow.e2e.test.ts';
  write(lane, 'apps/cli/package.json', '{"name":"fixture-cli","happierSourceTestTools":["go"]}');
  git(lane, 'sparse-checkout', 'add', component);
  write(lane, `${component}/package.json`, '{"name":"fixture-tests"}');
  write(lane, `${component}/${config}`, 'export default {};');
  const command = path => ['node', 'scripts/run-vitest-with-heartbeat.mjs', '--config', config, path, '-t', 'F4 selects'];
  const run = path => spawnSync(launcher, [`--repo=${lane}`, `--cwd=${component}`, '--', ...command(path)],
    { cwd: root, env, encoding: 'utf8' });

  const missing = run(file);
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stderr, /result=exact-tree-test-file-missing [^\n]*stage=preflight/u);
  assert.doesNotMatch(missing.stdout + missing.stderr, /phaseRequestedAt=|worker-unavailable|synchronization cycle/u);

  write(lane, `${component}/${file}`, '// @happier-test-required-tools docker\nexport {};\n');
  const submitted = run(file);
  const output = submitted.stdout + submitted.stderr;
  const tree = /HSTACK_FOCUSED_WORKTREE base=[a-f0-9]+ tree=([a-f0-9]+)/u.exec(output)?.[1];
  assert.ok(tree, output);
  assert.match(output, /class=validation .*result=worker-unavailable/u);
  const request = await prepareExactTreeRequest(lane, ['--base', tree, '--component', component, '--', ...command(file)]);
  assert.deepEqual(request.command, command(file));
  assert.deepEqual(request.literalTests, [file]);
  assert.equal(request.preparationScope, 'host-native');
  const admission = await projectExactAdmission({ repoDir: lane, request, phase: 'GREEN' });
  assert.equal(admission.className, 'validation');
  assert.deepEqual(new Set(admission.requiredTools.split(',')), new Set(['docker', 'go']));
  assert.equal(admission.finiteDirectVitest, false, 'the wrapper retains its writer until global setup finishes');
  assert.equal(admission.focusedPair, undefined);
});

function fixtureGitWorker({ primary, git, write, env }) {
  const workerState = join(primary, '.happier-stack/cache/commit-typecheck-worker/focused-fixture');
  const remote = join(workerState, 'repo.git');
  git(primary, 'init', '-q', '--bare', remote);
  git(primary, 'push', '-q', remote, 'HEAD:refs/heads/rolling');
  const toolingObjects = git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'objects');
  for (const objects of [join(remote, 'objects'), join(primary, '.git/objects')]) {
    write(objects, 'info/alternates', `${toolingObjects}\n`);
  }
  git(primary, `--git-dir=${remote}`, 'update-ref', 'refs/heads/rolling-exact-tooling', git(root, 'rev-parse', 'HEAD'));
  write(primary, 'bin/ssh', `#!/bin/bash\ncd -- "$HOME"\nexec /bin/bash -c "\${!#}"\n`);
  chmodSync(join(primary, 'bin/ssh'), 0o700);
  const workerGit = (...args) => git(primary, `--git-dir=${remote}`, ...args);
  const fixtureEnvironment = { ...env, PATH: `${join(primary, 'bin')}:${env.PATH}`,
    HAPPIER_COMMIT_TYPECHECK_DIR: join(primary, 'focused-fixture') };
  const stage = (repo, request) => {
    const program = `import { stageExactTreePhase } from ${JSON.stringify(new URL('../workspaces/commitPackageTypecheck.mjs', import.meta.url).href)};
      const input = JSON.parse(process.argv[1]);
      await stageExactTreePhase(input, { phase: 'GREEN', worker: 'linux1',
        connection: { alias: 'fixture', config: '/dev/null', cliHomeDir: process.env.HOME, hostDiskFloorBytes: 0 } });`;
    const staged = spawnSync(process.execPath, ['--input-type=module', '-e', program, JSON.stringify({
      repo, request, id: 'focused-fixture', submittedAt: Date.now(),
    })], { cwd: root, env: fixtureEnvironment, encoding: 'utf8' });
    assert.equal(staged.status, 0, staged.stdout + staged.stderr);
    return staged.stderr;
  };
  return { workerState, remote, workerGit, fixtureEnvironment, stage };
}

test('exact Git transfer separates lock wait from publication including repository repair', {
  skip: process.platform !== 'linux',
}, async t => {
  const scenario = fixture(t);
  const { lane, git } = scenario;
  const { workerGit, stage } = fixtureGitWorker(scenario);
  workerGit('config', 'receive.denyNonFastForwards', 'true');
  const tree = git(lane, 'rev-parse', 'HEAD^{tree}');
  const request = await prepareExactTreeRequest(lane, ['--base', tree, '--component', 'apps/ui',
    '--', process.execPath, '-e', 'process.exitCode = 0']);
  const output = stage(lane, request);
  assert.equal(workerGit('config', 'receive.denyNonFastForwards'), 'false');
  const timing = /\[exact-tree\] worker=linux1 transfer=([0-9.]+)s request=focused-fixture phase=GREEN transferLockWait=([0-9.]+)s$/mu.exec(output);
  assert.ok(timing, output);
  assert.ok(Number(timing[1]) > 0 && Number(timing[2]) >= 0, output);
  t.diagnostic(timing[0]);
});

const vitest = join(root, 'node_modules/.bin/vitest');

test('ordinary sparse routing leaves authored source writes and foreign Vitest programs on their existing route', {
  skip: process.platform !== 'linux',
}, t => {
  const { lane, env, write } = fixture(t);
  const file = 'src/current.test.mjs';
  write(lane, `apps/ui/${file}`, 'export {};\n');
  const installed = ['node', '../../node_modules/vitest/vitest.mjs', 'run', file];
  const invoke = args => {
    const { stdout, stderr } = spawnSync(launcher, [`--repo=${lane}`, '--cwd=apps/ui', '--', ...args],
      { cwd: root, env, encoding: 'utf8' });
    return stdout + stderr;
  };
  assert.doesNotMatch(invoke(['env', 'UPDATE_AUTOMATION_VERB_MATRIX=1', ...installed]), /route=routed-focused/u);
  assert.doesNotMatch(invoke(['node', './vitest.mjs', 'run', file]), /route=routed-focused/u);
  assert.doesNotMatch(invoke(['node', '/controller/foreign/vitest.mjs', 'run', file]), /route=routed-focused/u);
  assert.doesNotMatch(invoke(['./vitest', 'run', file]), /route=routed-focused/u);
  assert.match(invoke(['env', 'FIXTURE_MODE=authored', ...installed]), /route=routed-focused/u);
});

test('warm worker Git transport applies the lane delta before mounted UI and CLI assertions', {
  skip: process.platform !== 'linux' || !existsSync(vitest) || !existsSync(join(root, 'node_modules/jsdom/package.json')),
}, async t => {
  const scenario = fixture(t);
  const { primary, lane, git, write, run } = scenario;
  const { workerState, remote, workerGit, fixtureEnvironment, stage: stageTransfer } = fixtureGitWorker(scenario);
  for (let index = 0; index < 25; index++) {
    write(primary, `packages/consumer/src/control/${index}.mjs`, `export default ${index};\n`);
  }
  git(primary, 'add', 'packages/consumer');
  git(primary, 'commit', '-qm', 'More worker-only source');
  git(primary, 'push', '-q', remote, 'HEAD:refs/heads/rolling');
  // The lane's earlier base is still valid. The worker's later committed
  // files and the coordinating checkout's dirty files are both ineligible.
  write(primary, 'packages/consumer/src/entry.mjs', 'throw new Error("foreign dirty source");');
  write(lane, 'apps/ui/src/current.test.mjs', `// @vitest-environment jsdom
    import { test, expect } from 'vitest';
    import { act, createElement } from 'react';
    import { createRoot } from 'react-dom/client';
    import { answer } from '../../../packages/consumer/src/entry.mjs';
    test('mounts the value read through the omitted package', async () => {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      const container = document.createElement('div');
      const root = createRoot(container);
      await act(() => root.render(createElement('output', null, answer)));
      try { expect(container.textContent).toBe('3'); }
      finally { await act(() => root.unmount()); }
    });\n`);
  write(lane, 'apps/cli/src/entry.mjs', `import { answer } from '../../../packages/consumer/src/entry.mjs';
    console.log(answer);\n`);
  write(lane, 'apps/cli/src/current.test.mjs', `import { execFileSync } from 'node:child_process';
    import { test, expect } from 'vitest';
    test('reads the same transitive source through the CLI process', () => {
      expect(execFileSync(process.execPath, ['src/entry.mjs'], { encoding: 'utf8' }).trim()).toBe('3');
    });\n`);

  const stage = async app => {
    const outcome = run(app, 'src/current.test.mjs');
    const tree = /HSTACK_FOCUSED_WORKTREE base=[a-f0-9]+ tree=([a-f0-9]+)/u.exec(outcome.stdout + outcome.stderr)?.[1];
    assert.ok(tree, outcome.stdout + outcome.stderr);
    const command = [process.execPath, realpathSync(vitest), 'run', 'src/current.test.mjs'];
    const request = await prepareExactTreeRequest(lane, ['--base', tree, '--component', `apps/${app}`, '--', ...command]);
    stageTransfer(lane, request);
    const ref = workerGit('for-each-ref', '--format=%(refname)', 'refs/heads/rolling-exact-tests-turn');
    assert.match(ref, /^refs\/heads\/rolling-exact-tests-turn\/[0-9a-f-]+$/u);
    const revision = new Map(workerGit('log', '-2', '--format=%T %H', ref).split('\n').map(line => line.split(' '))).get(tree);
    assert.ok(revision, 'the worker received the selected tree');
    const state = join(workerState, 'source');
    await prepareExactGateWorktree({ repo: remote, state, ref: revision, tree, signal: t.signal });
    assert.equal(existsSync(join(state, 'packages/consumer/src/control/0.mjs')), false);
    symlinkSync(realpathSync(join(root, 'node_modules')), join(state, 'node_modules'), 'dir');
    const workerResult = () => runTest({ phase: 'GREEN', expected: 0, cwd: join(state, request.component),
      scratch: primary, tests: request.tests, command, component: request.component, env: fixtureEnvironment,
      signal: t.signal, literalTests: request.literalTests });
    return { workerResult, release: () => { rmSync(state, { recursive: true }); workerGit('update-ref', '-d', ref); } };
  };
  const objects = () => {
    const observed = workerGit('count-objects', '-v');
    return Number(/^count: (\d+)/mu.exec(observed)[1]) + Number(/^in-pack: (\d+)/mu.exec(observed)[1]);
  };
  const before = objects();
  const red = await stage('ui');
  const delta = objects() - before;
  assert.ok(delta > 0 && delta < before, 'warm transfer sends fewer objects than the existing checkout');
  t.diagnostic(`Warm worker Git object store grew by ${delta} objects from ${before}`);
  await assert.rejects(red.workerResult, { code: 'exact-tree-test-assertion-failure' });
  red.release();
  write(lane, 'packages/transitive/src/answer.mjs', 'export const answer = 3;\n');
  for (const app of ['ui', 'cli']) {
    const green = await stage(app);
    await green.workerResult();
    green.release();
  }
});

test('sparse UI and CLI requests carry the full base, current lane edits and the selected dependency identity', { skip: process.platform !== 'linux' }, async t => {
  const { primary, lane, git, write, run, env, arrivedAt } = fixture(t);
  write(primary, 'packages/consumer/src/entry.mjs', 'throw new Error("foreign dirty source");');
  write(lane, 'packages/transitive/src/answer.mjs', 'export const answer = 2;\n');
  git(lane, 'add', 'packages/transitive/src/answer.mjs');
  write(lane, 'packages/transitive/src/answer.mjs', 'export const answer = 3;\n');
  for (const app of ['ui', 'cli']) {
    write(lane, `apps/${app}/src/current.test.mjs`, 'import "../../../packages/consumer/src/entry.mjs";\n');
    rmSync(join(lane, `apps/${app}/src/previous.test.mjs`));
  }
  const index = git(lane, 'rev-parse', '--path-format=absolute', '--git-path', 'index');
  const before = readFileSync(index);
  const base = git(lane, 'rev-parse', 'HEAD');
  assert.equal(existsSync(join(lane, 'packages/consumer/src/entry.mjs')), false);

  const request = async app => {
    const result = run(app, 'src/current.test.mjs');
    const output = result.stdout + result.stderr;
    const tree = /HSTACK_FOCUSED_WORKTREE base=([a-f0-9]+) tree=([a-f0-9]+)/u.exec(output);
    assert.ok(tree, output);
    assert.equal(tree[1], base);
    const arrival = new RegExp(`\\[exact-tree\\] arrival request=([a-f0-9-]+) class=focused-validation-${app} route=routed-focused arrivedAt=(\\d+)`, 'u')
      .exec(output);
    assert.ok(arrival, output);
    assert.equal(arrival[2], arrivedAt);
    const started = /\[exact-tree\] base=[^\n]* request=([a-f0-9-]+) [^\n]*route=routed-focused arrivedAt=(\d+)/u.exec(output);
    assert.deepEqual(started?.slice(1), arrival.slice(1), output);
    const settled = /\[exact-tree\] request=([a-f0-9-]+) [^\n]*result=worker-unavailable [^\n]*route=routed-focused arrivedAt=(\d+)/u.exec(output);
    assert.deepEqual(settled?.slice(1), arrival.slice(1), output);
    assert.doesNotMatch(output, /grantedObservedAt=/u);
    return prepareExactTreeRequest(lane, ['--base', tree[2], '--component', `apps/${app}`, '--',
      'pnpm', 'exec', 'vitest', 'run', 'src/current.test.mjs']);
  };
  const ui = await request('ui');
  const cli = await request('cli');
  assert.equal(ui.green, cli.green);
  assert.equal(git(lane, 'show', `${ui.green}:packages/consumer/src/entry.mjs`), 'export { answer } from "../../transitive/src/answer.mjs";');
  assert.equal(git(lane, 'show', `${ui.green}:packages/transitive/src/answer.mjs`), 'export const answer = 3;');
  assert.equal(git(lane, 'ls-tree', '-r', ui.green, '--', 'apps/ui/src/previous.test.mjs'), '');
  assert.match(git(lane, 'show', `${cli.green}:apps/cli/src/current.test.mjs`), /packages\/consumer/u);
  assert.equal(existsSync(join(lane, 'packages/consumer/src/entry.mjs')), false);
  assert.deepEqual(readFileSync(index), before);

  const warm = ui.revisionInstalls[ui.green];
  const installIdentity = warm[process.arch];
  const install = revisionInstallDir(basisTreesRoot(env), installIdentity);
  mkdirSync(join(install, 'node_modules'), { recursive: true });
  write(install, INSTALL_MARKER, JSON.stringify({ installIdentity, binPaths: [] }));
  assert.equal(await estimateBasisInstallDisk(warm, env), undefined);
  write(lane, 'packages/transitive/package.json', '{"name":"fixture-transitive","dependencies":{"example":"2"}}');
  const changed = await request('ui');
  assert.ok(await estimateBasisInstallDisk(changed.revisionInstalls[changed.green], env),
    'the existing worker reservation treats a different dependency identity as cold');
});
