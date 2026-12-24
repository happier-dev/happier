// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync, fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runExactTreeValidation, stageExactTreePhase } from './commitPackageTypecheck.mjs';

test('retiring independent exact turns leaves only shared tooling advertised for the next transfer',
  { skip: process.platform !== 'linux', timeout: 10_000 }, async t => {
    const repo = await mkdtemp(join(tmpdir(), 'happier-exact-transfer-'));
    const { HOME, PATH, TMPDIR } = process.env;
    t.after(async () => {
      Object.assign(process.env, { HOME, PATH });
      if (TMPDIR === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = TMPDIR;
      await rm(repo, { recursive: true, force: true });
    });
    // Replace SSH only. The real sender and bare receiver negotiate each pack.
    await writeFile(join(repo, 'ssh'), '#!/bin/bash\ncd -- "$HOME"\necho ssh >> connections\nexec /bin/bash -c "${!#}"\n', { mode: 0o700 });
    const connections = join(repo, 'connections');
    process.env.HOME = repo;
    process.env.TMPDIR = repo;
    process.env.PATH = `${repo}:${PATH}`;
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '--quiet');
    const tree = async value => {
      await writeFile(join(repo, 'value'), value);
      git('add', 'value');
      return git('write-tree');
    };
    const launcher = join(repo, 'scripts/testing/runExactTree.mjs');
    await mkdir(join(repo, 'scripts/testing'), { recursive: true });
    await writeFile(launcher, 'const policy = await resolvePackageCommandPolicy(argv, { repoRoot: source, cwd });');
    git('add', 'scripts/testing/runExactTree.mjs');
    const queuedTooling = await tree('launcher with a dependency self-wait');
    await writeFile(launcher, 'const policy = await resolveExactCheckoutPolicy({ source, cwd, argv });');
    git('add', 'scripts/testing/runExactTree.mjs');
    const toolingTree = await tree('fixed launcher');
    git('-c', 'user.name=Worker Transfer Test', '-c', 'user.email=transfer@example.invalid',
      'commit', '--quiet', '-m', 'repair the worker while validation waits');
    const remote = join(repo, '.happier-stack/cache/commit-typecheck-worker/controller-state/repo.git');
    const advertised = () => new Set(git('--git-dir', remote, 'log', '--all', '--format=%T').split('\n').filter(Boolean));
    const request = (green, red) => ({ green, red, tests: ['value.test.ts'], component: 'apps/ui', preparationComponent: 'apps/ui', resourceClass: 'focused-validation-ui' });
    const submittedAt = Date.now() - 8754700;
    const submission = (green, red, runner) => ({
      repo, selection: { repo: remote }, toolingRoot: repo, toolingTree: runner, id: green, submittedAt, request: request(green, red),
    });
    const connection = { alias: 'fixture', config: '/dev/null', cliHomeDir: repo };
    const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'controller-state') };
    const stage = (green, red, runner = queuedTooling) => stageExactTreePhase(submission(green, red, runner),
      { phase: 'GREEN', worker: 'linux1', connection, signal: t.signal, env });
    const first = await tree('candidate one');
    const second = await tree('candidate two');
    const a = await stage(first);
    assert.equal(await readFile(connections, 'utf8'), 'ssh\nssh\n', 'cold publication only connects for ref discovery and push');
    assert.deepEqual(advertised(), new Set([first, toolingTree]));
    await a.cleanup({ status: 1 });
    assert.deepEqual(advertised(), new Set([toolingTree]));
    git('--git-dir', remote, 'config', 'receive.denyNonFastForwards', 'true');
    await writeFile(connections, '');
    const b = await stage(second);
    assert.equal(await readFile(connections, 'utf8'), 'ssh\nssh\n', 'config repair shares the push connection');
    assert.equal(git('--git-dir', remote, 'config', '--get', 'receive.denyNonFastForwards'), 'false');
    assert.deepEqual(advertised(), new Set([second, toolingTree]));
    await b.cleanup({ status: 1 });
    assert.deepEqual(advertised(), new Set([toolingTree]));
    // The real stage entry must be able to retain the retry while its main
    // module is still evaluating. An in-process call cannot expose that wait.
    const child = fork(fileURLToPath(new URL('../testing/lib/exactTreeSubmit.mjs', import.meta.url)), ['--stage'],
      { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const exited = once(child, 'exit');
    let response;
    try {
      const reply = once(child, 'message', { signal: t.signal });
      child.send({ submission: { ...submission(second, first, queuedTooling), arrivedAt: submittedAt - 60_000 },
        phase: 'GREEN', worker: 'linux1', connection });
      response = await Promise.race([reply.then(([message]) => message), exited.then(() => null)]);
    } finally {
      if (!response && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
    assert.equal(response?.error?.code, 'stale-launcher', 'the stage child returns a refusal so the controller can release the grant');
    assert.match(response.error.message, /--retry-stale=/);
    const { takeStaleArrival } = await import('../testing/lib/exactTreeInput.mjs');
    const original = { ...request(second, first), revisionInstalls: { [second]: { nodeAbi: '137' } } };
    assert.throws(() => takeStaleArrival(second, repo, { ...original, green: first }), /identical/);
    assert.throws(() => takeStaleArrival(second, repo, { ...original, command: ['vitest', 'run', 'other.test.ts'] }), /identical/);
    assert.equal(takeStaleArrival(second, repo, original), submittedAt - 60_000);
    assert.throws(() => takeStaleArrival(second, repo, original), { code: 'ENOENT' });
    await assert.rejects(stage(first, second, null), { code: 'stale-launcher' });
    assert.equal(takeStaleArrival(first, repo, request(first, second)), submittedAt);
    assert.deepEqual(advertised(), new Set([toolingTree]), 'no candidate transferred before refusing a stale launcher');
    await tree('a later launcher');
    git('-c', 'user.name=Worker Transfer Test', '-c', 'user.email=transfer@example.invalid',
      'commit', '--quiet', '-m', 'advance after RED');
    const pair = await stage(second, first, toolingTree);
    assert.ok(pair.launch.includes(toolingTree), 'the paired GREEN must use the same runner as RED');
    await pair.cleanup({ status: 1 });
  });

test('exact source transfers serialize per worker and release before dispatch completes', { timeout: 10_000 }, async t => {
  const repo = await mkdtemp(join(tmpdir(), 'happier-worker-transfer-'));
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const waitKey = 'HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED';
  const originalEnv = new Map([homeKey, waitKey].map(key => [key, process.env[key]]));
  process.env[homeKey] = repo;
  // This fixture simulates a controller launching transfers before worker admission.
  delete process.env[waitKey];
  t.after(async () => {
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(repo, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('-c', 'user.name=Worker Transfer Test', '-c', 'user.email=transfer@example.invalid',
    'commit', '--quiet', '--allow-empty', '-m', 'fixture');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const firstPush = Promise.withResolvers();
  const releaseFirstPush = Promise.withResolvers();
  const otherWorkerPush = Promise.withResolvers();
  const secondDispatch = Promise.withResolvers();
  let activeOnNl1 = 0;
  let peakOnNl1 = 0;
  let workerPushes = 0;
  let workerDispatches = 0;
  let otherWorkerOverlapped = false;
  const transport = {
    ssh: alias => ({ alias }),
    listRefs: async () => '',
    push: async ({ alias }) => {
      if (alias === 'windows1-linux') {
        otherWorkerOverlapped = activeOnNl1 > 0;
        otherWorkerPush.resolve();
        return { status: 0 };
      }
      workerPushes += 1;
      activeOnNl1 += 1;
      peakOnNl1 = Math.max(peakOnNl1, activeOnNl1);
      firstPush.resolve();
      await releaseFirstPush.promise;
      activeOnNl1 -= 1;
      return { status: 0 };
    },
    dispatch: async worker => {
      if (worker === 'nl1' && ++workerDispatches === 1) await secondDispatch.promise;
      else if (worker === 'nl1') secondDispatch.resolve();
      return { status: 0 };
    },
  };
  const submit = (worker, state, signal = t.signal) => runExactTreeValidation({
    repo, workers: [worker], transport, request: { green: tree, resourceClass: 'focused-validation' },
    env: { HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, state) }, signal,
  });

  const first = submit('nl1', 'state');
  await firstPush.promise;
  const queued = submit('nl1', 'other-state');
  const controller = new AbortController();
  const cancelled = assert.rejects(submit('nl1', 'cancelled-state', controller.signal), { name: 'AbortError' });
  const independent = submit('windows1-linux', 'state');
  await Promise.race([independent, otherWorkerPush.promise]);
  controller.abort();
  releaseFirstPush.resolve();

  const results = await Promise.all([first, queued, independent]);
  await cancelled;
  for (const result of results) assert.equal(result.status, 0, JSON.stringify(result));
  assert.equal(peakOnNl1, 1, 'same-worker Git pushes must not overlap');
  assert.equal(workerPushes, 2, 'cancelled waiters must not start a Git push');
  assert.equal(workerDispatches, 2);
  assert.equal(otherWorkerOverlapped, true);
});

test('a direct focused run holds the SSH lifeline, enters slot custody and reports its grant', async () => {
  const { PassThrough } = await import('node:stream');
  const { EventEmitter, once } = await import('node:events');
  const { runGitTypecheckWorker } = await import('./commitPackageTypecheck.mjs');
  const request = { green: 'a'.repeat(40), literalTests: ['src/calc.test.ts'] };
  let granted = 0;
  let slotAnswers;
  const spawnWorker = (_command, args, options) => {
    const script = args.at(-1);
    // The host's own floor plus what one run writes; no second, higher floor.
    assert.match(script, /focused_slot\.mjs \S+ 10950000000 8 -- /);
    assert.match(script, /remote_execution_custody\.sh/);
    assert.match(script, /HAPPIER_REMOTE_EXEC_OWN_JOB_SCOPE=1/);
    assert.match(script, /--direct-focused/);
    assert.equal(options.stdio[0], 'pipe');
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stdin.once('data', async bytes => {
      assert.deepEqual(JSON.parse(bytes), request);
      assert.equal(child.stdin.writableEnded, false);
      const answer = slotAnswers.shift();
      child.stdout.end(`${answer}\n`);
      await once(child.stdout, 'close');
      child.emit('close', answer ? 0 : 76, null);
    });
    return child;
  };
  const run = () => runGitTypecheckWorker({ ssh: { alias: 'fixture', config: '/dev/null', cliHomeDir: '/fixture/.happier', focusedSlots: 8, hostDiskFloorBytes: 8_600_000_000 },
    remoteRepo: 'store/repo.git', controllerTree: 'b'.repeat(40), entry: 'scripts/testing/runExactTree.mjs',
    args: ['--worker', '--phase=GREEN', '--direct-focused'], cwd: process.cwd(), env: {}, request,
    streamOutput: true, directFocused: { onGranted() { granted += 1; } }, spawnWorker });
  slotAnswers = ['[focused-slot] granted', ''];
  assert.equal((await run()).status, 0);
  assert.equal(granted, 1);
  assert.equal((await run()).status, 76);
  assert.equal(granted, 1, 'a refusal before the grant leaves the scheduled route available');
});

test('a quick run tries the host with free slots first, then the shortest line, and skips a silent host', async () => {
  const { rankFocusedSlotWorkers } = await import('./commitPackageTypecheck.mjs');
  const hosts = [['large', 16], ['small', 4], ['down', 8]].map(([name, focusedSlots]) => ({ name, connection: { focusedSlots } }));
  const order = async loads => (await rankFocusedSlotWorkers(hosts, async ({ name }) => loads[name])).map(({ name }) => name);
  assert.deepEqual(await order({ large: '0 3\n', small: '1 0\n', down: '' }), ['small', 'large']);
  assert.deepEqual(await order({ large: '0 4\n', small: '0 3\n', down: '' }), ['large', 'small']);
});

test('quick runs send their source side by side instead of behind one lock per host', { timeout: 10_000 }, async t => {
  const { runDirectFocusedValidation } = await import('./commitPackageTypecheck.mjs');
  const repo = await mkdtemp(join(tmpdir(), 'happier-quick-transfer-'));
  const originalHome = process.env.HOME;
  process.env.HOME = repo;
  t.after(async () => { process.env.HOME = originalHome; await rm(repo, { recursive: true, force: true }); });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('-c', 'user.name=Quick Transfer Test', '-c', 'user.email=quick@example.invalid',
    'commit', '--quiet', '--allow-empty', '-m', 'fixture');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const bothSending = Promise.withResolvers();
  const runnerRefs = new Set();
  let sending = 0;
  const transport = {
    ssh: alias => ({ alias }),
    listRefs: async () => '',
    push: async (_ssh, _commit, _target, _signal, runnerRefspec) => {
      runnerRefs.add(runnerRefspec.split(':')[1]);
      if ((sending += 1) === 2) bothSending.resolve();
      await bothSending.promise;
      return { status: 0 };
    },
    dispatch: async (_worker, _args, _ssh, _tree, _signal, { directFocused }) => {
      directFocused.onGranted();
      return { status: 0 };
    },
  };
  const send = id => runDirectFocusedValidation({ repo, toolingTree: tree, id, transport, signal: t.signal,
    workers: [{ name: 'nl2', connection: { focusedSlots: 16 } }], env: { HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, id) },
    request: { green: tree, resourceClass: 'focused-validation-ui' } });
  const results = await Promise.all([send('00-first'), send('01-second')]);
  for (const result of results) assert.equal(result.status, 0, JSON.stringify(result));
  // Git refuses the second of two simultaneous updates to one ref.
  assert.equal(runnerRefs.size, 2, 'runs that send at the same time publish the runner under different refs');
});

test('a worker keeps the source of the last quick run, so the next one sends only what changed', { timeout: 10_000 }, async t => {
  const { runDirectFocusedValidation } = await import('./commitPackageTypecheck.mjs');
  const repo = await mkdtemp(join(tmpdir(), 'happier-quick-source-'));
  const originalHome = process.env.HOME;
  process.env.HOME = repo;
  t.after(async () => { process.env.HOME = originalHome; await rm(repo, { recursive: true, force: true }); });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const worker = join(repo, 'worker.git');
  git('init', '--quiet');
  git('init', '--quiet', '--bare', worker);
  git('-c', 'user.name=Quick Source Test', '-c', 'user.email=quick@example.invalid',
    'commit', '--quiet', '--allow-empty', '-m', 'fixture');
  const toolingTree = git('rev-parse', 'HEAD^{tree}');
  await writeFile(join(repo, 'uncommitted'), 'work in progress');
  git('add', 'uncommitted');
  const green = git('write-tree');
  let turn;
  const packs = [];
  const transport = {
    ssh: alias => ({ alias }),
    listRefs: async (_ssh, refs) => git('ls-remote', worker, ...refs),
    push: async (_ssh, commit, target, _signal, ...durable) => {
      turn = target;
      const { stderr } = spawnSync('git', ['push', '--force', '--progress', worker, `${commit}:${target}`, ...durable], { cwd: repo, encoding: 'utf8' });
      packs.push(Number(/Total (\d+)/u.exec(stderr)?.[1]));
      return { status: 0 };
    },
    dispatch: async (_worker, _args, _ssh, _tree, _signal, { directFocused }) => {
      directFocused.onGranted();
      return { status: 0 };
    },
  };
  const run = async source => {
    const result = await runDirectFocusedValidation({ repo, toolingTree, id: '00-quick', transport, signal: t.signal,
      workers: [{ name: 'nl2', connection: { focusedSlots: 16 } }], env: { HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'state') },
      request: { green: source, resourceClass: 'focused-validation-ui' } });
    assert.equal(result.status, 0, JSON.stringify(result));
    git('--git-dir', worker, 'update-ref', '-d', turn); // The finished run retires its private ref.
  };
  await run(green);
  await writeFile(join(repo, 'later'), 'one more edit');
  git('add', 'later');
  const later = git('write-tree');
  await run(later);
  // One new file, its tree and the two commits. The unchanged file stays home.
  assert.equal(packs[1], 4, `objects sent: ${packs}`);
  const kept = (...refs) => git('--git-dir', worker, 'log', '--format=%T', ...refs).split('\n');
  assert.ok(!kept('--glob=refs/heads/rolling-exact-tooling*').includes(green), 'uncommitted source never joins the runner history');
  assert.ok(!kept('--all').includes(green), 'a replaced source leaves the worker');
});
