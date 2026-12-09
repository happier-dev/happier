// @happier-test-preparation source
import assert from 'node:assert/strict';
import { fork, spawn, spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile, symlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

import { retireRemovedCommandRepositories } from './command_replica_retirement.mjs';
import { resolveDevTargetMutagenRuntime } from './mutagen_runtime.mjs';
import { renderMutagenProject, resolveMutagenRepositoryKey, resolveMutagenSessionName } from './mutagen_project.mjs';
import { runDevTargetControlProcess } from './sync_project.mjs';

// The fake worker borrows tooling through a symlink; Node CLI entry guards
// need the physical path, as they have in real synchronized worker mirrors.
const workerInput = input => input?.replace(/node '([^']+command_replica_retirement\.mjs)'/,
  () => `node '${fileURLToPath(new URL('./command_replica_retirement.mjs', import.meta.url))}'`);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'hstack-command-retirement-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks'),
  };
  const executorRepoRoot = join(root, 'source/0.3');
  const stackDir = join(root, 'stack');
  await mkdir(executorRepoRoot, { recursive: true });
  await mkdir(join(root, 'source/live'));
  const workerRoot = (ssh) => join(root, ssh);
  const target = (ssh, name) => ({
    name: ssh,
    platform: 'posix',
    ssh,
    repoDir: join(workerRoot(ssh), name),
    executorRepoDir: join(workerRoot(ssh), '0.3'),
    cliHomeDir: join(root, `${ssh}-home`),
  });
  for (const name of ['gone', 'live', 'unmarked']) {
    await mkdir(join(stackDir, `commands-${name}`), { recursive: true });
    // A Stack runtime target keeps its own repository; it is never a sibling replica.
    const runtime = {
      name: 'runtime',
      platform: 'posix',
      ssh: 'runtime',
      repoDir: join(workerRoot('runtime'), '0.3'),
      executorRepoDir: join(workerRoot('runtime'), '0.3'),
      cliHomeDir: join(root, 'runtime-home'),
    };
    await writeFile(
      join(stackDir, `commands-${name}`, 'dev-targets.json'),
      JSON.stringify({
        version: 3,
        targets: [target('worker', name), target('other', name), runtime],
      }),
    );
    for (const ssh of ['worker', 'other'])
      await mkdir(join(workerRoot(ssh), name, 'node_modules'), {
        recursive: true,
      });
  }
  for (const ssh of ['worker', 'other', 'runtime'])
    {
      await mkdir(join(workerRoot(ssh), '0.3'), { recursive: true });
      await symlink(fileURLToPath(new URL('../../../../', import.meta.url)), join(workerRoot(ssh), '0.3/apps'), 'dir');
    }
  // Same owner record the worker-side replica producer writes.
  for (const ssh of ['worker', 'other']) {
    for (const name of ['gone', 'live']) {
      await mkdir(join(workerRoot(ssh), name, '.happier'));
      await writeFile(
        join(workerRoot(ssh), name, '.happier/command-replica.json'),
        `${JSON.stringify({ version: 1, repoDir: join(workerRoot(ssh), name), executorRepoDir: join(workerRoot(ssh), '0.3') })}\n`,
      );
    }
  }
  const runtime = resolveDevTargetMutagenRuntime({
    stackBaseDir: stackDir,
    env,
  });
  const projectDir = (name) =>
    join(
      runtime.mutagenDir,
      'repositories',
      resolveMutagenRepositoryKey(join(root, 'source', name)),
    );
  await mkdir(projectDir('gone'), { recursive: true });
  await writeFile(join(projectDir('gone'), 'mutagen.yml'), renderMutagenProject({
    sourceDir: join(root, 'source/gone'), targets: [target('worker', 'gone')],
  }));
  const session = (identifier, sourceDir, extra = {}) => ({
    identifier,
    name: resolveMutagenSessionName('worker', sourceDir),
    mode: 'one-way-replica',
    alpha: { protocol: 'local', path: sourceDir },
    beta: { protocol: 'ssh', host: 'worker', path: join(workerRoot('worker'), basename(sourceDir)) },
    labels: { 'io.mutagen.project': 'p' },
    ...extra,
  });
  const sessions = [
    session('gone-session', join(root, 'source/gone')),
    session('live-session', join(root, 'source/live')),
    session('primary-session', executorRepoRoot),
    session('unlabelled-session', join(root, 'source/gone'), { labels: {}, beta: { protocol: 'ssh', host: 'unrelated', path: '/unrelated' } }),
  ];
  const calls = [];
  const evidence = [];
  const runProcess =
    (unreachable = new Set(), failedSessions = new Set()) =>
    async ({ command, args, env: commandEnv, input }) => {
      calls.push([command, ...args]);
      if (command === 'mutagen' && args[1] === 'list')
        return { code: 0, out: JSON.stringify(sessions), err: '' };
      if (command === 'mutagen') {
        const session = sessions.find(entry => entry.identifier === args[2]);
        const raw = await readFile(join(stackDir, 'command-replica-retirement.manifest.jsonl'), 'utf8').catch(error => {
          if (error.code === 'ENOENT') return '';
          throw error;
        });
        evidence.push({ identifier: session.identifier, sourceDir: commandEnv.HAPPIER_STACK_SYNC_SOURCE_DIR,
          manifest: raw ? JSON.parse(raw.trim().split('\n').at(-1)) : null });
        if (failedSessions.has(args[2])) return { code: 1, out: '', err: 'termination refused' };
        const index = sessions.findIndex(
          (entry) => entry.identifier === args[2],
        );
        if (index >= 0) sessions.splice(index, 1);
        return { code: 0, out: '', err: '' };
      }
      if (unreachable.has(args.at(-2)))
        return { code: 255, out: '', err: 'ssh: connect refused' };
      // The worker boundary: execute the remote command in a real shell.
      const result = spawnSync('/bin/sh', ['-c', args.at(-1)], {
        encoding: 'utf8', input: workerInput(input),
      });
      return { code: result.status, out: result.stdout, err: result.stderr };
    };
  const retire = (unreachable, options = {}, failedSessions) =>
    retireRemovedCommandRepositories(
      { stackDir, executorRepoRoot, env, ...options },
      { runProcess: runProcess(unreachable, failedSessions) },
    );
  return { root, stackDir, executorRepoRoot, env, runProcess, target, session, sessions, workerRoot, projectDir, calls, evidence, retire };
}

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

test('retirement handles the observed 1147 controller states and keeps a live checkout', async t => {
  const f = await fixture(t);
  // The controller accumulated 1147 states while recursive lock acquisition
  // overflowed before reaching Mutagen. No worker replicas are needed here.
  await rm(join(f.stackDir, 'commands-gone'), { recursive: true });
  await rm(join(f.stackDir, 'commands-unmarked'), { recursive: true });
  await rm(f.projectDir('gone'), { recursive: true });
  const count = 1147;
  for (let index = 0; index < count; index++) {
    const directory = join(f.stackDir, `commands-retired-${index}`);
    await mkdir(directory);
    await writeFile(join(directory, 'dev-targets.json'), JSON.stringify({ version: 3, targets: [] }));
  }
  const result = await retireRemovedCommandRepositories({
    stackDir: f.stackDir, executorRepoRoot: f.executorRepoRoot, env: f.env,
  }, { runProcess: async request => {
    assert.equal(request.command, 'mutagen');
    return { code: 0, out: '[]', err: '' };
  } });
  assert.equal(result.retired.length, count);
  assert.equal(await exists(join(f.stackDir, 'commands-retired-0')), false);
  assert.equal(await exists(join(f.stackDir, `commands-retired-${count - 1}`)), false);
  assert.equal(await exists(join(f.stackDir, 'commands-live')), true);
});

test('retirement releases pending destinations removed from the controller configuration', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const stackConfig = join(f.stackDir, 'dev-targets.json');
  const gone = join(f.root, 'source/gone');
  const repositories = [{ sourceDir: gone }];
  const first = await f.retire(new Set(['worker', 'other']), { repositories });
  assert.deepEqual(first.pending, { worker: 1, other: 1 });
  assert.equal(await exists(join(f.stackDir, 'commands-gone')), true);

  const worker = { ...f.target('worker', 'gone'), repoDir: f.target('worker', 'gone').executorRepoDir };
  await writeFile(stackConfig, JSON.stringify({
    version: 3, targets: [worker], commandExecution: { mode: 'local' },
  }));
  f.calls.length = 0;
  const stillPending = await f.retire(new Set(['worker', 'other']), { repositories });
  assert.deepEqual(stillPending.pending, { worker: 1 });
  assert.deepEqual(f.calls.filter(call => call[0] === 'ssh').map(call => call.at(-2)), ['worker']);
  assert.equal(await exists(join(f.stackDir, 'commands-gone')), true);

  await writeFile(stackConfig, JSON.stringify({ version: 3, targets: [] }));
  f.calls.length = 0;
  const retired = await f.retire(new Set(['worker', 'other']), { repositories });
  assert.deepEqual(retired.pending, {});
  assert.deepEqual(retired.retired, ['gone']);
  assert.equal(f.calls.some(call => call[0] === 'ssh'), false);
  assert.equal(await exists(join(f.stackDir, 'commands-gone')), false);
  assert.equal(await exists(f.projectDir('gone')), false);
  assert.equal(await exists(f.target('other', 'gone').repoDir), true);
});

test('retirement evidence retains the latest attempt and projects target identity only', async t => {
  const f = await fixture(t);
  const manifest = join(f.stackDir, 'command-replica-retirement.manifest.jsonl');
  const unreachable = new Set(['worker', 'other']);
  await f.retire(unreachable, {}, new Set(['gone-session']));
  await f.retire(unreachable, {}, new Set(['gone-session']));
  const attempts = (await readFile(manifest, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(attempts.length, 1);
  const latest = attempts[0];
  const gone = latest.repositories.find(row => row.sourceDir === join(f.root, 'source/gone'));
  assert.deepEqual(gone.targets, [
    { name: 'worker', repoDir: join(f.workerRoot('worker'), 'gone') },
    { name: 'other', repoDir: join(f.workerRoot('other'), 'gone') },
  ]);
  assert.deepEqual(latest.sessions.map(row => row.identifier), ['gone-session']);
});

test('bulk retirement streams the removal body through the control transport with one connection per worker', { skip: process.platform !== 'linux' }, async t => {
  const f = await fixture(t);
  const repositories = [];
  // The affected controller retained 229 command states. Scale this fixture
  // past Linux's 128 KiB argument boundary even with compact JSON transport.
  for (let index = 0; index < 512; index += 1) {
    const name = `retired-${index}-${'review-basis-'.repeat(8)}`;
    const target = f.target('worker', name);
    await mkdir(join(target.repoDir, '.happier'), { recursive: true });
    await writeFile(join(target.repoDir, '.happier/command-replica.json'), JSON.stringify({
      version: 1, repoDir: target.repoDir, executorRepoDir: target.executorRepoDir,
    }));
    repositories.push({ sourceDir: join(f.root, 'source', name), targets: [target] });
  }
  const captures = [];
  const result = await retireRemovedCommandRepositories({
    stackDir: f.stackDir, executorRepoRoot: f.executorRepoRoot, env: f.env, repositories,
  }, { runProcess: request => {
    if (request.command === 'mutagen') return { code: 0, out: '[]' };
    return runDevTargetControlProcess(request, { capture: async (_command, args, options) => {
      // OS boundary: execute the remote shell locally while preserving the
      // production control transport's argv and stdin handling.
      const script = args.at(-1);
      const child = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8', input: workerInput(options.input) });
      captures.push({ argumentBytes: Buffer.byteLength(script), inputBytes: Buffer.byteLength(options.input ?? ''),
        error: child.error?.code });
      return { exitCode: child.status, out: child.stdout ?? '', err: child.stderr ?? '', error: child.error };
    } });
  } });
  assert.equal(captures.length, 1, 'one SSH connection retires the worker corpus');
  assert.ok(captures[0].argumentBytes + captures[0].inputBytes > 128 * 1024, 'fixture reaches the OS argument boundary');
  t.diagnostic(JSON.stringify({ replicas: repositories.length, ...captures[0] }));
  assert.equal(captures[0].error, undefined, 'retirement must not fail with E2BIG before reaching the worker');
  assert.deepEqual(result.pending, {});
  assert.equal(result.retired.length, repositories.length);
  for (const repository of repositories) assert.equal(await exists(repository.targets[0].repoDir), false);
  assert.equal(await exists(join(f.workerRoot('worker'), 'live')), true);
  assert.equal(await exists(join(f.workerRoot('worker'), 'unmarked')), true);
  assert.equal(await exists(join(f.workerRoot('worker'), '0.3')), true);
});

test('dry run lists exactly recorded worker replicas and leaves all owners in place', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const goneSource = join(f.root, 'source/gone');
  const owned = f.target('worker', 'gone');
  const wrongOwner = f.target('other', 'gone');
  await writeFile(join(wrongOwner.repoDir, '.happier/command-replica.json'), JSON.stringify({
    version: 1, repoDir: wrongOwner.repoDir, executorRepoDir: f.target('worker', 'gone').executorRepoDir,
  }));
  const marker = join(owned.repoDir, 'fixture-bytes');
  await writeFile(marker, Buffer.alloc(4096));

  const result = await f.retire(undefined, { dryRun: true });

  assert.deepEqual(result.candidates, [{ target: 'worker', repoDir: owned.repoDir }]);
  assert.deepEqual(result.sessions, ['gone-session']);
  assert.deepEqual(result.pending, { other: 2, worker: 1 });
  assert.equal((await readFile(marker)).length, 4096);
  assert.ok(f.sessions.some(session => session.identifier === 'gone-session'));
  assert.equal(await exists(wrongOwner.repoDir), true);
  assert.equal(await exists(f.projectDir('gone')), true);
  assert.equal(await exists(join(f.stackDir, 'commands-gone')), true);
  assert.equal(await exists(join(f.stackDir, 'command-replica-retirement.manifest.jsonl')), false);

  const applied = await f.retire(undefined, { repositories: [{ sourceDir: goneSource }] });
  assert.equal(await exists(marker), false);
  assert.equal(await exists(wrongOwner.repoDir), true);
  assert.deepEqual(applied.pending, { other: 1 });
  t.diagnostic('4096 fixture payload bytes eligible and retired after the separate listing');
});

test('session termination uses its own source environment and a previously written manifest', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  await f.retire();
  assert.equal(f.evidence.length, 1);
  assert.equal(f.evidence[0].sourceDir, join(f.root, 'source/gone'));
  assert.ok(f.evidence[0].manifest?.sessions.some(session => session.identifier === 'gone-session'));
});

test(
  'a removed sibling worktree retires its controller state, Mutagen sessions and owned worker replicas',
  { skip: process.platform === 'win32' },
  async (t) => {
    const f = await fixture(t);
    const result = await f.retire();
    // The owner must retain cleanup evidence for unowned worker directories.
    assert.deepEqual(result.retired, ['gone']);
    assert.deepEqual(result.pending, { other: 1, worker: 1 });
    const terminated = f.calls
      .filter((call) => call[0] === 'mutagen' && call[2] === 'terminate')
      .map((call) => call[3]);
    assert.deepEqual(terminated, ['gone-session']);
    // One connection per worker; a Stack runtime target is never contacted.
    assert.deepEqual(
      f.calls
        .filter((call) => call[0] === 'ssh')
        .map((call) => call.at(-2))
        .sort(),
      ['other', 'worker'],
    );
    // Only owned replicas of the removed checkout are deleted on the workers.
    for (const ssh of ['worker', 'other']) {
      assert.equal(await exists(join(f.workerRoot(ssh), 'gone')), false, ssh);
      for (const kept of ['live', 'unmarked', '0.3'])
        assert.equal(
          await exists(join(f.workerRoot(ssh), kept)),
          true,
          `${ssh}/${kept}`,
        );
    }
    assert.equal(await exists(join(f.workerRoot('runtime'), '0.3')), true);
    assert.equal(await exists(join(f.stackDir, 'commands-gone')), false);
    assert.equal(await exists(f.projectDir('gone')), false);
    assert.equal(await exists(join(f.stackDir, 'commands-live')), true);
    assert.equal(await exists(join(f.stackDir, 'commands-unmarked')), true);
    // Pending unowned replicas remain observable, while gone is not retried.
    f.calls.length = 0;
    await f.retire();
    assert.equal(f.calls.filter(call => call[0] === 'mutagen' && call[2] === 'terminate').length, 0);
    assert.ok(f.calls.filter(call => call[0] === 'ssh').every(call => !call.at(-1).includes('/gone')));
  },
);

test('an absent legacy alpha is retired even when command state was lost', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  await rm(join(f.stackDir, 'commands-gone'), { recursive: true });
  const result = await f.retire();
  assert.ok(result.retired.includes('gone'));
  assert.deepEqual(result.terminated, ['gone-session']);
  assert.equal(await exists(f.projectDir('gone')), false);
  // Lost controller target evidence cannot authorize worker deletion.
  assert.equal(await exists(join(f.workerRoot('worker'), 'gone')), true);
});

test('extant source evidence makes a quiet retirement pass perform no Mutagen or worker operations', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  await mkdir(join(f.root, 'source/gone'));
  await mkdir(join(f.root, 'source/unmarked'));
  const result = await f.retire();
  assert.deepEqual(result.retired, []);
  assert.deepEqual(f.calls, []);
});

test('one-off cleanup uses the same marker-owned removal after session termination', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  await rm(join(f.stackDir, 'commands-gone'), { recursive: true });
  const result = await f.retire(undefined, {
    repositories: [{ sourceDir: join(f.root, 'source/gone'),
      targets: [f.target('worker', 'gone'), { ...f.target('other', 'gone'), repoDir: join(f.workerRoot('other'), '0.3') }] }],
  });
  assert.deepEqual(result.retired, ['gone']);
  assert.equal(await exists(join(f.workerRoot('worker'), 'gone')), false);
  assert.equal(await exists(join(f.workerRoot('other'), 'gone')), true);
  assert.equal(await exists(join(f.workerRoot('other'), '0.3')), true);
  assert.ok(f.calls.findIndex(call => call[2] === 'terminate') < f.calls.findIndex(call => call[0] === 'ssh'));
});

test('session-only retirement preserves live peers, worker replicas and project/controller state', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const sourceDir = join(f.root, 'source/live');
  f.sessions.push(f.session('live-peer', sourceDir));
  const result = await f.retire(undefined, { repositories: [{ sourceDir, sessionIds: ['live-session'] }] });
  assert.deepEqual(result.terminated, ['live-session']);
  assert.deepEqual(result.retired, []);
  assert.ok(f.sessions.some(session => session.identifier === 'live-peer'));
  assert.equal(await exists(join(f.workerRoot('worker'), 'live')), true);
  assert.equal(await exists(join(f.stackDir, 'commands-live')), true);
  assert.equal(f.calls.filter(call => call[0] === 'ssh').length, 0);
});

test('one-off cleanup without controller state reports a partially unreachable worker and can be retried', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  await rm(join(f.stackDir, 'commands-gone'), { recursive: true });
  const selection = { repositories: [{ sourceDir: join(f.root, 'source/gone'),
    targets: [f.target('worker', 'gone'), f.target('other', 'gone')] }] };
  const first = await f.retire(new Set(['worker']), selection);
  assert.deepEqual(first.pending, { worker: 1 });
  assert.deepEqual(first.retired, []);
  assert.equal(await exists(join(f.workerRoot('other'), 'gone')), false);
  assert.equal(await exists(join(f.workerRoot('worker'), 'gone')), true);
  const next = await f.retire(undefined, selection);
  assert.deepEqual(next.retired, ['gone']);
  assert.equal(await exists(join(f.workerRoot('worker'), 'gone')), false);
});

test('failed session termination preserves its worker replica and controller recovery state', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const result = await f.retire(undefined, {}, new Set(['gone-session']));
  assert.ok(!result.retired.includes('gone'));
  assert.equal(await exists(join(f.workerRoot('worker'), 'gone')), true);
  assert.deepEqual(result.terminated, []);
  assert.equal(result.pending['sync:gone'], 1);
  assert.equal(await exists(join(f.stackDir, 'commands-gone')), true);
  assert.equal(await exists(f.projectDir('gone')), true);
});

test('a pending removed-source selection keeps a restored and recently used checkout', async t => {
  const f = await fixture(t);
  const result = await f.retire(new Set(['worker', 'other']), {
    repositories: [{ sourceDir: join(f.root, 'source/live') }],
  });
  assert.deepEqual(result, { retired: [], pending: {}, terminated: [] });
  assert.equal(f.calls.length, 0);
  assert.equal(await exists(join(f.stackDir, 'commands-live')), true);
  assert.equal(await exists(f.target('worker', 'live').repoDir), true);
  await assert.rejects(f.retire(undefined, { repositories: [{ sourceDir: f.executorRepoRoot }] }), /executor/);
});

test('absent nested scratch sources are discovered from generated projects', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const sourceDir = join(f.executorRepoRoot, '.project/tmp/finished/basis');
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: f.stackDir, env: f.env });
  const projectDir = join(runtime.mutagenDir, 'repositories', resolveMutagenRepositoryKey(sourceDir));
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'mutagen.yml'), renderMutagenProject({ sourceDir, targets: [f.target('worker', 'basis')] }));
  f.sessions.push(f.session('nested-session', sourceDir));
  const result = await f.retire();
  assert.equal(await exists(projectDir), false);
  assert.ok(result.terminated.includes('nested-session'));
});

test('recorded-done replicas are re-evaluated with one batch per worker when a directory reappears', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  await f.retire(new Set(['worker']));
  const restored = join(f.workerRoot('other'), 'gone');
  await mkdir(join(restored, '.happier'), { recursive: true });
  await writeFile(join(restored, '.happier/command-replica.json'), JSON.stringify({ version: 1, repoDir: restored, executorRepoDir: f.target('other', 'gone').executorRepoDir }));
  f.calls.length = 0;
  const result = await f.retire();
  assert.equal(await exists(restored), false);
  assert.deepEqual(result.retired, ['gone']);
  assert.deepEqual(f.calls.filter(call => call[0] === 'ssh').map(call => call.at(-2)).sort(), ['other', 'worker']);
});

test('a successful removal process that leaves the directory cannot retain a done checkpoint', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const stateFile = join(f.stackDir, 'commands-gone/retirement.v1.json');
  await writeFile(stateFile, JSON.stringify({ version: 1, doneTargets: ['worker', 'other'] }));
  const bin = join(f.root, 'bin');
  await mkdir(bin);
  // OS boundary: simulate rm returning success without applying its effect.
  await writeFile(join(bin, 'rm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const runProcess = f.runProcess();
  const result = await retireRemovedCommandRepositories({
    stackDir: f.stackDir, executorRepoRoot: f.executorRepoRoot, env: f.env,
    repositories: [{ sourceDir: join(f.root, 'source/gone') }],
  }, { runProcess: async request => {
    if (request.command !== 'ssh') return runProcess(request);
    f.calls.push([request.command, ...request.args]);
    const child = spawnSync('/bin/sh', ['-c', request.args.at(-1)], {
      encoding: 'utf8', input: request.input, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    return { code: child.status, out: child.stdout, err: child.stderr };
  } });
  assert.deepEqual(result.retired, []);
  assert.deepEqual(result.pending, { worker: 1, other: 1 });
  assert.equal(await exists(join(f.workerRoot('worker'), 'gone')), true);
  assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')).doneTargets, []);
  assert.equal(f.calls.filter(call => call[0] === 'ssh').length, 2);
});

test(
  'an unreachable worker stays pending, and a later pass verifies every share',
  { skip: process.platform === 'win32' },
  async (t) => {
    const f = await fixture(t);
    const first = await f.retire(new Set(['worker']));
    assert.deepEqual(first.retired, []);
    assert.deepEqual(first.pending, { worker: 2, other: 1 });
    assert.equal(await exists(join(f.workerRoot('other'), 'gone')), false);
    assert.equal(await exists(join(f.workerRoot('worker'), 'gone')), true);
    assert.equal(await exists(join(f.stackDir, 'commands-gone')), true);
    f.calls.length = 0;
    const retried = await f.retire();
    assert.deepEqual(
      f.calls.filter((call) => call[0] === 'ssh').map((call) => call.at(-2)),
      ['worker', 'other'],
    );
    assert.deepEqual(retried.retired, ['gone']);
    assert.deepEqual(retried.pending, { worker: 1, other: 1 });
    assert.equal(await exists(join(f.workerRoot('worker'), 'gone')), false);
    assert.equal(await exists(join(f.stackDir, 'commands-gone')), false);
  },
);

test('removed source never reclaims a replica used by a running command', async t => {
  const f = await fixture(t);
  const replica = f.target('worker', 'gone').repoDir;
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: replica });
  await once(child, 'spawn');
  t.after(async () => { child.kill(); await once(child, 'exit'); });
  const result = await f.retire(new Set());
  assert.equal(await exists(replica), true);
  assert.ok(result.pending.worker >= 1);
});

test('idle source replicas retire after the existing one-day run recovery window', async t => {
  const f = await fixture(t);
  const old = new Date(Date.now() - 25 * 3600000);
  await utimes(join(f.stackDir, 'commands-live/dev-targets.json'), old, old);
  for (const worker of ['worker', 'other']) {
    await utimes(join(f.target(worker, 'live').repoDir, '.happier/command-replica.json'), old, old);
  }
  const result = await f.retire(new Set());
  assert.ok(result.retired.includes('live'));
  assert.equal(await exists(f.target('worker', 'live').repoDir), false);
  assert.equal(await exists(join(f.root, 'source/live')), true);
});

test('a recent completed run keeps a replica despite old controller admission state', async t => {
  const f = await fixture(t);
  const old = new Date(Date.now() - 25 * 3600000);
  await utimes(join(f.stackDir, 'commands-live/dev-targets.json'), old, old);
  const result = await f.retire(new Set());
  assert.equal(result.retired.includes('live'), false);
  assert.equal(await exists(f.target('worker', 'live').repoDir), true);
});

test('a refreshed admission retains a previously selected idle replica and its synchronization', async t => {
  const { retireWorkerCommandReplicas } = await import('./command_replica_retirement.mjs');
  const f = await fixture(t);
  const state = join(f.stackDir, 'commands-live/dev-targets.json');
  const old = new Date(Date.now() - 25 * 3600000);
  await utimes(state, old, old);
  for (const worker of ['worker', 'other']) {
    await utimes(join(f.target(worker, 'live').repoDir, '.happier/command-replica.json'), old, old);
  }
  // Selection can precede another admission while an earlier worker is offline.
  // A replay of that selection must consume current admission activity.
  const admittedAt = new Date();
  await utimes(state, admittedAt, admittedAt);
  const procRoot = join(f.root, 'idle-worker-proc');
  await mkdir(procRoot);
  const runBoundary = f.runProcess();
  const result = await retireRemovedCommandRepositories({
    stackDir: f.stackDir, executorRepoRoot: f.executorRepoRoot, env: f.env,
    repositories: [{ sourceDir: join(f.root, 'source/live'), idle: true }],
  }, { runProcess: async request => {
    if (request.command === 'ssh') {
      const targets = JSON.parse(request.input.split('\n')[1]);
      return { code: 0, out: (await retireWorkerCommandReplicas(targets, { procRoot })).join('\n') + '\n' };
    }
    return await runBoundary(request);
  } });
  assert.equal(await exists(f.target('worker', 'live').repoDir), true);
  assert.equal(await exists(state), true);
  assert.equal(result.terminated.includes('live-session'), false);
});

test('a new admission waits for its own replica retirement then republishes its source', async t => {
  const { retireWorkerCommandReplicas } = await import('./command_replica_retirement.mjs');
  const f = await fixture(t);
  const source = join(f.root, 'source/live');
  const state = join(f.stackDir, 'commands-live/dev-targets.json');
  const parentConfig = join(f.stackDir, 'dev-targets.json');
  await writeFile(parentConfig, JSON.stringify({ version: 3,
    targets: ['worker', 'other'].map(worker => f.target(worker, '0.3')) }));
  await writeFile(join(source, 'package.json'), '{"private":true,"packageManager":"pnpm@12.14.0"}');
  await writeFile(join(source, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  await writeFile(join(source, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  const old = new Date(Date.now() - 25 * 3600000);
  await utimes(state, old, old);
  for (const worker of ['worker', 'other']) {
    await utimes(join(f.target(worker, 'live').repoDir, '.happier/command-replica.json'), old, old);
  }
  const procRoot = join(f.root, 'retiring-worker-proc');
  await mkdir(procRoot);
  const reachedWorker = Promise.withResolvers();
  const releaseWorker = Promise.withResolvers();
  const runBoundary = f.runProcess();
  const retirement = retireRemovedCommandRepositories({
    stackDir: f.stackDir, executorRepoRoot: f.executorRepoRoot, env: f.env,
    repositories: [{ sourceDir: source, idle: true }],
  }, { runProcess: async request => {
    if (request.command !== 'ssh') return await runBoundary(request);
    reachedWorker.resolve();
    await releaseWorker.promise;
    const targets = JSON.parse(request.input.split('\n')[1]);
    return { code: 0, out: (await retireWorkerCommandReplicas(targets, { procRoot })).join('\n') + '\n' };
  } });
  await reachedWorker.promise;
  const admissionEntry = join(f.root, 'admission.mjs');
  const projection = new URL('./native_execution_projection.mjs', import.meta.url).href;
  // Observe the real exclusive-create syscall without replacing lock logic.
  // Its IPC event lets the test release SSH when admission actually waits.
  await writeFile(admissionEntry, `
import { createRequire, syncBuiltinESMExports } from 'node:module';
const fs = createRequire(import.meta.url)('node:fs');
const link = fs.linkSync;
let reported = false;
fs.linkSync = (source, target, ...rest) => {
  if (!reported && String(target).endsWith('.command-replica.lock')) {
    reported = true; process.send({ kind: 'lock-attempt' });
  }
  return link(source, target, ...rest);
};
syncBuiltinESMExports();
const { prepareCommandRepository } = await import(${JSON.stringify(projection)});
await prepareCommandRepository({ ...${JSON.stringify({ configPath: parentConfig, repoRoot: source,
    executorRepoRoot: f.executorRepoRoot, synchronize: false })}, env: process.env });
process.send({ kind: 'prepared' });
`);
  const child = fork(admissionEntry, [], { cwd: f.root, env: f.env,
    execArgv: ['--conditions=happier-source', '--import',
      fileURLToPath(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url))],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const firstSignal = Promise.withResolvers();
  child.once('message', firstSignal.resolve);
  child.once('error', firstSignal.reject);
  child.once('exit', (code, signal) => firstSignal.reject(new Error(`admission exited before a signal: ${code}/${signal}: ${output}`)));
  const completed = once(child, 'exit');
  let exit;
  try {
    assert.equal((await firstSignal.promise).kind, 'lock-attempt', 'admission must wait while its replica is being retired');
  } finally {
    releaseWorker.resolve();
    await retirement;
    exit = await completed;
  }
  assert.equal(exit[0], 0, output);
  assert.equal(await exists(state), true, 'admission republishes after retirement removes its old state');
  assert.equal(await exists(join(source, '.project')), true);
});

test('an offline-worker checkpoint does not reset idle admission age', async t => {
  const f = await fixture(t);
  const old = new Date(Date.now() - 25 * 3600000);
  await utimes(join(f.stackDir, 'commands-live/dev-targets.json'), old, old);
  for (const worker of ['worker', 'other']) {
    await utimes(join(f.target(worker, 'live').repoDir, '.happier/command-replica.json'), old, old);
  }
  await f.retire(new Set(['worker']));
  const result = await f.retire(new Set());
  assert.ok(result.retired.includes('live'));
});

test('a command that changed directory retains its execution repository binding', async t => {
  const { retireWorkerCommandReplicas } = await import('./command_replica_retirement.mjs');
  const f = await fixture(t);
  const replica = f.target('worker', 'gone').repoDir;
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    cwd: f.root, env: { ...process.env, HAPPIER_STACK_REPO_DIR: replica },
  });
  await once(child, 'spawn');
  t.after(async () => { child.kill(); await once(child, 'exit'); });
  const procRoot = join(f.root, 'proc');
  await mkdir(procRoot);
  await symlink(`/proc/${child.pid}`, join(procRoot, String(child.pid)), 'dir');
  const result = await retireWorkerCommandReplicas([f.target('worker', 'gone')], { procRoot });
  assert.deepEqual(result, [`retained ${replica}`]);
  assert.equal(await exists(replica), true);
});

test('retirement uses the configured worker runtime path', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const bin = join(f.root, 'configured-worker-bin');
  await mkdir(bin);
  await symlink(process.execPath, join(bin, 'node'));
  const target = { ...f.target('worker', 'gone'), remotePath: [bin] };
  const result = await retireRemovedCommandRepositories({
    stackDir: f.stackDir, executorRepoRoot: f.executorRepoRoot, env: f.env,
    repositories: [{ sourceDir: join(f.root, 'source/gone'), targets: [target] }],
  }, { runProcess: async request => {
    if (request.command === 'mutagen') return { code: 0, out: '[]', err: '' };
    assert.equal(request.args.at(-1), 'sh -s');
    const child = spawnSync('/bin/sh', ['-s'], {
      encoding: 'utf8', input: workerInput(request.input),
      env: { ...process.env, PATH: join(f.root, 'empty-path') },
    });
    return { code: child.status, out: child.stdout, err: child.stderr };
  } });
  assert.deepEqual(result.pending, {});
  assert.deepEqual(result.retired, ['gone']);
  assert.equal(await exists(target.repoDir), false);
  assert.equal(await exists(join(f.stackDir, 'commands-gone')), false);
  assert.equal(await exists(join(f.stackDir, 'commands-live')), true);
});
