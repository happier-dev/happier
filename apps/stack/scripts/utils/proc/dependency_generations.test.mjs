// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createFileChangeObserver, DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import * as dependencies from './dependency_refresh.mjs';
import { createDependencyGeneration, flipDependencyGeneration, moveInPlaceInstallationIntoGeneration, readCurrentDependencyGeneration, retargetGenerationWorkspaceLinks } from './dependency_generations.mjs';
import { execPnpm } from '../../../../../scripts/workspaces/execPnpmCommand.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { writeRunningStackState } from '../../testkit/core/running_stack_owner.mjs';
import { spawnTestProcess } from '../../testkit/core/spawn_test_process.mjs';
import { describeJsonOwnerLockOwner, readJsonOwnerLockSnapshot } from './jsonOwnerFileLock.mjs';
import { observePidLiveness } from './pids.mjs';

// The package manager is the process boundary: this fake installs like pnpm
// does in place (remove a package, then write its files one by one). Locking,
// generations, switching and retention are the real owners.
async function fakeInstall(dir, version, { pause } = {}) {
  for (const [modules, name] of [['node_modules', 'dep'], [join('packages', 'a', 'node_modules'), 'dep2']]) {
    const packageDir = join(dir, modules, name);
    await rm(packageDir, { recursive: true, force: true });
    await mkdir(packageDir, { recursive: true });
    await pause?.();
    await writeFile(join(packageDir, 'index.js'), `module.exports = ${JSON.stringify(version)};\n`);
  }
  // pnpm links workspace packages relative to the directory it installed in.
  await rm(join(dir, 'node_modules', 'a'), { force: true });
  await symlink(join('..', 'packages', 'a'), join(dir, 'node_modules', 'a'));
}

async function setup(t) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dependency-generations-' });
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.root, HAPPIER_DEV_TARGET_EXECUTION: '',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0' };
  delete env.HAPPIER_BUILD_DEPENDENCY_CUSTODY;
  const installDir = fixture.path('repo');
  await mkdir(join(installDir, 'packages', 'a', 'src'), { recursive: true });
  await writeFile(join(installDir, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
  await writeFile(join(installDir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v1\n');
  await writeFile(join(installDir, 'packages', 'a', 'package.json'), JSON.stringify({ name: 'a', version: '1.0.0' }));
  await dependencies.withDependencyRefresh({ installDir, env }, () => fakeInstall(installDir, 'v1'));
  return { fixture, env, installDir };
}

const readInstalled = installDir => [
  readFileSync(join(installDir, 'node_modules', 'dep', 'index.js'), 'utf8'),
  readFileSync(join(installDir, 'packages', 'a', 'node_modules', 'dep2', 'index.js'), 'utf8'),
];

test('a frozen pnpm install can publish workspace links from a dependency generation', {
  skip: process.platform === 'win32',
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-generation-pnpm-' });
  const root = fixture.path('repo');
  const project = join(root, 'packages', 'a');
  await mkdir(project, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ private: true, dependencies: { '@fixture/a': 'workspace:^' } }));
  await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\nnodeLinker: hoisted\nlinkWorkspacePackages: true\n');
  await writeFile(join(project, 'package.json'), JSON.stringify({ name: '@fixture/a', version: '1.0.0' }));

  const install = (cwd, lockfileFlag) => execPnpm([
    'install', '--offline', '--ignore-scripts', '--store-dir', fixture.path('store'), lockfileFlag,
  ], { cwd, preferPath: true });
  install(root, '--lockfile-only');
  install(root, '--frozen-lockfile');

  const generation = await createDependencyGeneration(root);
  install(generation.genRoot, '--frozen-lockfile');
  await retargetGenerationWorkspaceLinks(root, generation);
  await flipDependencyGeneration(root, generation);

  assert.equal(await realpath(join(root, 'node_modules', '@fixture', 'a')), await realpath(project));
  assert.equal(readCurrentDependencyGeneration(root), generation.name);
});

test('readers keep resolving, without waiting, while a generation-managed tree installs and switches', async t => {
  const { env, installDir } = await setup(t);
  await moveInPlaceInstallationIntoGeneration(installDir);
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v2\n');
  let installing = true;
  const failures = [];
  let custodyReads = 0;
  let plainReads = 0;
  // A long process that loads lazily holds no custody at all.
  const plainReader = (async () => {
    while (installing) {
      try { readInstalled(installDir); plainReads += 1; } catch (error) { failures.push(`plain ${error.code}`); }
      await delay(1);
    }
  })();
  // Short readers take custody only while resolving.
  const custodyReader = (async () => {
    while (installing) {
      try {
        await dependencies.withDependencyConsumption({ installDir, env }, async () => { readInstalled(installDir); });
        if (installing) custodyReads += 1;
      } catch (error) { failures.push(`custody ${error.code ?? error.message}`); }
      await delay(1);
    }
  })();
  const result = await dependencies.withDependencyRefresh({ installDir, env, generationInstall: true },
    async ({ installCwd = installDir, publishInstallation }) => {
      await fakeInstall(installCwd, 'v2', { pause: () => delay(200) });
      await publishInstallation?.();
    });
  installing = false;
  await Promise.all([plainReader, custodyReader]);
  assert.equal(result.refreshed, true);
  assert.deepEqual(failures, [], 'no read may miss an installed file');
  assert.ok(plainReads > 0);
  assert.ok(custodyReads > 0, 'a custody reader must not wait for the installer');
  assert.deepEqual(readInstalled(installDir), ['module.exports = "v2";\n', 'module.exports = "v2";\n']);
  assert.equal((await dependencies.inspectDependencyRefresh({ installDir, env })).required, false);
  // Workspace links reach the real project, including files created after the install.
  await mkdir(join(installDir, 'packages', 'a', 'dist'));
  await writeFile(join(installDir, 'packages', 'a', 'dist', 'later.js'), '');
  assert.equal(await realpath(join(installDir, 'node_modules', 'a', 'dist', 'later.js')),
    await realpath(join(installDir, 'packages', 'a', 'dist', 'later.js')));
});

test('the replaced generation stays while a reader that entered before the switch holds it, then goes', async t => {
  const { env, installDir } = await setup(t);
  const first = (await moveInPlaceInstallationIntoGeneration(installDir)).name;
  const container = join(installDir, '.happier', 'deps', 'node_modules');
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v2\n');
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let entered;
  const inside = new Promise(resolve => { entered = resolve; });
  const reader = dependencies.withDependencyConsumption({ installDir, env }, async () => { entered(); await held; });
  await inside;
  await dependencies.withDependencyRefresh({ installDir, env, generationInstall: true },
    async ({ installCwd = installDir, publishInstallation }) => { await fakeInstall(installCwd, 'v2'); await publishInstallation?.(); });
  const second = readCurrentDependencyGeneration(installDir);
  assert.notEqual(second, first);
  assert.deepEqual((await readdir(container)).sort(), [first, second].sort(), 'the reader still holds the first generation');
  release();
  await reader;
  assert.deepEqual(await readdir(container), [second], 'its last reader removes the replaced generation');
});

test('a failed generation install leaves the live tree and its admission untouched', async t => {
  const { env, installDir } = await setup(t);
  const first = (await moveInPlaceInstallationIntoGeneration(installDir)).name;
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v2\n');
  await assert.rejects(dependencies.withDependencyRefresh({ installDir, env, generationInstall: true },
    async ({ installCwd = installDir }) => {
      await fakeInstall(installCwd, 'broken');
      throw Object.assign(new Error('ERR_PNPM_OUTDATED_LOCKFILE'), { code: 'ERR_PNPM_OUTDATED_LOCKFILE' });
    }), { code: 'HAPPIER_DEPENDENCY_REFRESH_FAILED' });
  assert.equal(readCurrentDependencyGeneration(installDir), first);
  assert.deepEqual(readInstalled(installDir), ['module.exports = "v1";\n', 'module.exports = "v1";\n']);
  assert.deepEqual(await readdir(join(installDir, '.happier', 'deps', 'node_modules')), [first]);
  // Readers still enter; consumers do not retry the same failed inputs.
  await dependencies.withDependencyConsumption({ installDir, env }, async () => { readInstalled(installDir); });
  const readiness = await dependencies.inspectDependencyRefresh({ installDir, env });
  assert.equal(readiness.failedInstallIdentity, readiness.installIdentity);
  assert.equal(existsSync(join(installDir, 'node_modules')), true);
});

test('a reader leaving while a generation installs never removes the installing generation', async t => {
  const { env, installDir } = await setup(t);
  await moveInPlaceInstallationIntoGeneration(installDir);
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v2\n');
  // 2026-11-18 14:49Z: a reader exiting mid-install pruned the generation being
  // installed (neither current nor recorded), and the switch then published it empty.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let entered;
  const inside = new Promise(resolve => { entered = resolve; });
  const reader = dependencies.withDependencyConsumption({ installDir, env }, async () => { entered(); await held; });
  await inside;
  await dependencies.withDependencyRefresh({ installDir, env, generationInstall: true },
    async ({ installCwd = installDir, publishInstallation }) => {
      await fakeInstall(installCwd, 'v2');
      release();
      await reader;
      await publishInstallation?.();
    });
  assert.deepEqual(readInstalled(installDir), ['module.exports = "v2";\n', 'module.exports = "v2";\n']);
});

test('an installation whose generation lost its tree midway never switches, and the previous generation stays live', async t => {
  const { env, installDir } = await setup(t);
  const first = (await moveInPlaceInstallationIntoGeneration(installDir)).name;
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v2\n');
  // The installer reports success, but its tree is gone (ENOSPC, a removal):
  // publishing must refuse before any live path changes.
  await assert.rejects(dependencies.withDependencyRefresh({ installDir, env, generationInstall: true },
    async ({ installCwd = installDir, publishInstallation }) => {
      await fakeInstall(installCwd, 'v2');
      await rm(installCwd, { recursive: true, force: true });
      await publishInstallation?.();
    }), { code: 'HAPPIER_DEPENDENCY_REFRESH_FAILED' });
  assert.equal(readCurrentDependencyGeneration(installDir), first);
  assert.deepEqual(readInstalled(installDir), ['module.exports = "v1";\n', 'module.exports = "v1";\n']);
  assert.deepEqual(await readdir(join(installDir, '.happier', 'deps', 'node_modules')), [first]);
  await dependencies.withDependencyConsumption({ installDir, env }, async () => { readInstalled(installDir); });
  assert.equal((await dependencies.inspectDependencyRefresh({ installDir, env })).failedInstallIdentity !== null, true);
});

test('a Stack running on the checkout keeps the replaced generation until it exits', async t => {
  const { fixture, env: baseEnv, installDir } = await setup(t);
  const first = (await moveInPlaceInstallationIntoGeneration(installDir)).name;
  const container = join(installDir, '.happier', 'deps', 'node_modules');
  // A running Stack on this checkout (a server or daemon that loads lazily) holds no
  // dependency custody; its process is the boundary, so a real idle child launched
  // with the Stack's identity stands in.
  const stacks = fixture.path('stacks');
  const { ownerPid } = await writeRunningStackState(t, join(stacks, 'dev'));
  await writeFile(join(stacks, 'dev', 'env'), `HAPPIER_STACK_REPO_DIR=${installDir}\n`);
  const env = { ...baseEnv, HAPPIER_STACK_STORAGE_DIR: stacks, HAPPIER_STACK_ENV_FILE: '', HAPPIER_STACK_STACK: '' };
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v2\n');
  await dependencies.withDependencyRefresh({ installDir, env, generationInstall: true },
    async ({ installCwd = installDir, publishInstallation }) => { await fakeInstall(installCwd, 'v2'); await publishInstallation?.(); });
  const second = readCurrentDependencyGeneration(installDir);
  assert.deepEqual((await readdir(container)).sort(), [first, second].sort(), 'the running Stack still holds the first generation');
  process.kill(ownerPid, 'SIGKILL');
  while (observePidLiveness(ownerPid).status !== 'dead') await delay(10);
  // The next reader to finish releases what nothing holds any more.
  await dependencies.withDependencyConsumption({ installDir, env }, async () => { readInstalled(installDir); });
  assert.deepEqual(await readdir(container), [second]);
});

test('a long-running Stack pins only the generation it runs on, not every generation replaced while it runs', async t => {
  // P03-INFRA-SWEEP-5 (2026-11-18): each switch retained the replaced generation for every
  // running Stack, and pruning kept everything newer than the oldest record, so a 45 h
  // Stack supervisor pinned all 18 dependency generations (22.6 GiB) on the controller.
  const { fixture, env: baseEnv, installDir } = await setup(t);
  const first = (await moveInPlaceInstallationIntoGeneration(installDir)).name;
  const container = join(installDir, '.happier', 'deps', 'node_modules');
  const stacks = fixture.path('stacks');
  await writeRunningStackState(t, join(stacks, 'dev'));
  await writeFile(join(stacks, 'dev', 'env'), `HAPPIER_STACK_REPO_DIR=${installDir}\n`);
  const env = { ...baseEnv, HAPPIER_STACK_STORAGE_DIR: stacks, HAPPIER_STACK_ENV_FILE: '', HAPPIER_STACK_STACK: '' };
  const switchTo = async version => {
    await writeFile(join(installDir, 'pnpm-lock.yaml'), `# ${version}\n`);
    await dependencies.withDependencyRefresh({ installDir, env, generationInstall: true },
      async ({ installCwd = installDir, publishInstallation }) => { await fakeInstall(installCwd, version); await publishInstallation?.(); });
    return readCurrentDependencyGeneration(installDir);
  };
  await switchTo('v2');
  const third = await switchTo('v3');
  await dependencies.withDependencyConsumption({ installDir, env }, async () => { readInstalled(installDir); });
  assert.deepEqual((await readdir(container)).sort(), [first, third].sort(),
    'the Stack keeps the generation it runs on; the intermediate one nothing uses is collected');
});

test('a lock-only writer on a generation-managed tree runs beside a long-lived reader; new readers wait only from its mutation', async t => {
  const { env, installDir } = await setup(t);
  await moveInPlaceInstallationIntoGeneration(installDir);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let entered;
  const inside = new Promise(resolve => { entered = resolve; });
  const server = dependencies.withDependencyConsumption({ installDir, env }, async () => { entered(); await held; });
  t.after(() => release());
  await inside;
  let mutate, marked, finish;
  const mutation = new Promise(resolve => { mutate = resolve; });
  const markedNow = new Promise(resolve => { marked = resolve; });
  const finished = new Promise(resolve => { finish = resolve; });
  // The UI output repair's shape: inspect under the writer lock, then mark and write outputs.
  const writer = dependencies.withDependencyRefreshLock({ installDir, env }, async () => {
    await mutation;
    await dependencies.markDependencyMutation({ installDir, env, output: 'ui-dependency-outputs' });
    marked();
    await finished;
  });
  const before = await Promise.race([
    dependencies.withDependencyConsumption({ installDir, env }, async () => 'entered'),
    delay(5000).then(() => 'blocked'),
  ]);
  assert.equal(before, 'entered', 'consumers keep entering while the writer has not mutated anything');
  mutate();
  await markedNow;
  const during = await dependencies.withDependencyConsumption({ installDir, env, wait: false }, async () => 'entered')
    .catch(error => error.code);
  assert.notEqual(during, 'entered', 'a new consumer does not enter during the mutation');
  finish();
  assert.equal(await Promise.race([writer.then(() => 'done'), delay(5000).then(() => 'waiting')]), 'done',
    'the writer never waits for the long-lived reader');
  assert.equal(await dependencies.withDependencyConsumption({ installDir, env }, async () => 'entered'), 'entered');
  release();
  await server;
});

test('ordinary readers enter and the queued writer sees the checkout build delaying publication', { timeout: 25_000 }, async t => {
  const { env, installDir } = await setup(t);
  await moveInPlaceInstallationIntoGeneration(installDir);
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v2\n');
  const options = { installDir, env: { ...env, HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS: '0' }, signal: t.signal };
  const lockPath = dependencies.resolveDependencyRefreshLockPath(installDir, env);
  const dependencyRefreshModule = JSON.stringify(new URL('./dependency_refresh.mjs', import.meta.url).href);
  const reader = spawnTestProcess(process.execPath, ['--input-type=module', '-e', `
    import { once } from 'node:events';
    import { withDependencyConsumption } from ${dependencyRefreshModule};
    await withDependencyConsumption({ installDir: process.argv[1], stableCheckout: true }, async () => {
      process.stdout.write('reading');
      process.stdin.resume();
      await once(process.stdin, 'end');
    });`, installDir], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const readerExited = once(reader, 'exit');
  const waitingAtPublication = Promise.withResolvers();
  const publishedByWriter = Promise.withResolvers();
  const finishWriter = Promise.withResolvers();
  let refresh, followerExited;
  const writeStderr = process.stderr.write;
  const notice = t.mock.method(process.stderr, 'write', function (chunk, ...args) {
    if (String(chunk).includes('waiting for dependency consumers lock')) {
      waitingAtPublication.resolve(readJsonOwnerLockSnapshot(lockPath).owner.updatedAtMs);
    }
    return writeStderr.call(this, chunk, ...args);
  });
  const observer = createFileChangeObserver([dirname(lockPath)]);
  const readHeartbeat = () => readJsonOwnerLockSnapshot(lockPath).owner?.updatedAtMs;
  const waitForNextHeartbeat = async previous => {
    while (readHeartbeat() === previous) {
      await observer.wait({ snapshot: previous, readSnapshot: readHeartbeat,
        maxWaitMs: DEFAULT_FILE_CHANGE_CATCH_UP_MS, signal: t.signal });
    }
  };
  try {
    const [ready] = await Promise.race([
      once(reader.stdout, 'data', { signal: t.signal }),
      readerExited.then(() => assert.fail('checkout build exited before it acquired custody')),
    ]);
    assert.equal(String(ready), 'reading');
    refresh = dependencies.withDependencyRefresh({ ...options, generationInstall: true }, async ({ installCwd, publishInstallation }) => {
      await fakeInstall(installCwd, 'v2');
      await publishInstallation();
      publishedByWriter.resolve();
      await finishWriter.promise;
    });
    const beforeDrainHeartbeat = await Promise.race([
      waitingAtPublication.promise,
      refresh.then(() => assert.fail('released the writer before the checkout build finished')),
    ]);
    const published = await dependencies.withDependencyConsumption({ ...options, wait: false }, () => readInstalled(installDir));
    assert.ok(published.every(content => content.includes('v1')), 'ordinary readers use the complete old generation');
    await assert.rejects(dependencies.withDependencyConsumption({ ...options, stableCheckout: true, wait: false },
      () => assert.fail('a second checkout build extended the writer wait')), { code: 'EJSONOWNERFILELOCKBUSY' });
    await waitForNextHeartbeat(beforeDrainHeartbeat);
    const follower = spawnTestProcess(process.execPath, ['--input-type=module', '-e', `
      import { withDependencyRefreshLock } from ${dependencyRefreshModule};
      await withDependencyRefreshLock({ installDir: process.argv[1] }, () => {});`, installDir],
    { env: options.env, stdio: ['ignore', 'ignore', 'pipe'] });
    followerExited = once(follower, 'exit');
    const [diagnostic] = await Promise.race([
      once(follower.stderr, 'data', { signal: t.signal }),
      followerExited.then(() => assert.fail('a second writer acquired before the checkout build finished')),
    ]);
    follower.stderr.resume();
    assert.match(String(diagnostic), /waiting for dependency refresh lock/u);
    assert.match(String(diagnostic), new RegExp(`\\bpid=${process.pid}\\b`, 'u'));
    assert.match(String(diagnostic), new RegExp(`\\bwaitingForPid=${reader.pid}\\b`, 'u'));
    assert.doesNotMatch(describeJsonOwnerLockOwner(readJsonOwnerLockSnapshot(lockPath).owner, Date.now() + 60_000),
      /waitingForPid=/u, 'an old heartbeat cannot identify the current blocker');

    reader.stdin.end();
    await Promise.race([publishedByWriter.promise, refresh]);
    await waitForNextHeartbeat(readHeartbeat());
    const owner = readJsonOwnerLockSnapshot(lockPath).owner;
    assert.equal(owner?.pid, process.pid, 'the writer still holds the lock');
    assert.equal(owner.waitingForPid, undefined, 'the settled reader no longer appears in later heartbeats');
  } finally {
    notice.mock.restore();
    observer.close();
    reader.stdin.end();
    finishWriter.resolve();
    await Promise.all([readerExited, refresh, followerExited]);
  }
  assert.deepEqual(await readerExited, [0, null], 'the checkout reader released its custody');
  assert.deepEqual(await followerExited, [0, null], 'the queued writer acquired after publication');
  assert.ok(readInstalled(installDir).every(content => content.includes('v2')));
});

test('a routed payload keeps the generation it started on through a switch, and it goes once the payload exits', async t => {
  const { env, installDir } = await setup(t);
  const first = (await moveInPlaceInstallationIntoGeneration(installDir)).name;
  const container = join(installDir, '.happier', 'deps', 'node_modules');
  // A long typecheck: a process with no dependency custody that keeps reading the tree it resolved.
  const payload = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => payload.kill());
  // The custody wrapper registers the payload's process before it runs (the CLI is the process boundary).
  const cli = new URL('./retain_dependency_generation.mjs', import.meta.url).pathname;
  const registered = spawnSync(process.execPath, [cli, installDir, String(payload.pid)], { env, encoding: 'utf8' });
  assert.equal(registered.status, 0, registered.stderr);
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v2\n');
  await dependencies.withDependencyRefresh({ installDir, env, generationInstall: true },
    async ({ installCwd = installDir, publishInstallation }) => { await fakeInstall(installCwd, 'v2'); await publishInstallation?.(); });
  const second = readCurrentDependencyGeneration(installDir);
  assert.deepEqual((await readdir(container)).sort(), [first, second].sort(), 'the running payload still holds its generation');
  payload.kill();
  await once(payload, 'exit');
  await dependencies.withDependencyConsumption({ installDir, env }, async () => {});
  assert.deepEqual(await readdir(container), [second]);
});

test('a finite test payload resolves one generation from start to end; the switch waits for it', { timeout: 20_000 }, async t => {
  // 2026-12-14 mac-host: a Vitest run resolved checkout imports through links a
  // switch replaced mid-run, so its mocks and later imports named two generations.
  const { env, installDir } = await setup(t);
  await moveInPlaceInstallationIntoGeneration(installDir);
  const { resolveCommandWorkspaceLocks } = await import('../dev_targets/remote_commands.mjs');
  const { withWorkspaceBuildResources } = await import('./workspace_build_admission.mjs');
  const locks = resolveCommandWorkspaceLocks({ validation: '1', bootstrap: '1', selfPublisher: '0', workspaceLock: '',
    commandClass: 'targeted-validation' }, installDir, env);
  let release, started, waiting;
  const held = new Promise(resolve => { release = resolve; });
  const firstRead = new Promise(resolve => { started = resolve; });
  const writerWaits = new Promise(resolve => { waiting = resolve; });
  const reads = [];
  const payload = withWorkspaceBuildResources({ locks, env, signal: t.signal }, async () => {
    reads.push(readInstalled(installDir));
    started();
    await held;
    reads.push(readInstalled(installDir));
  });
  await firstRead;
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v2\n');
  const writeStderr = process.stderr.write;
  const notice = t.mock.method(process.stderr, 'write', function (chunk, ...args) {
    if (String(chunk).includes('waiting for dependency consumers lock')) waiting();
    return writeStderr.call(this, chunk, ...args);
  });
  const refresh = dependencies.withDependencyRefresh({ installDir, signal: t.signal, generationInstall: true,
    env: { ...env, HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS: '0' } }, async ({ installCwd, publishInstallation }) => {
    await fakeInstall(installCwd, 'v2');
    await publishInstallation();
  });
  try {
    await Promise.race([writerWaits, refresh]);
  } finally {
    notice.mock.restore();
    release();
    await Promise.all([payload, refresh]);
  }
  assert.deepEqual(reads, [['module.exports = "v1";\n', 'module.exports = "v1";\n'],
    ['module.exports = "v1";\n', 'module.exports = "v1";\n']], 'the payload saw one generation');
  assert.ok(readInstalled(installDir).every(content => content.includes('v2')), 'the switch landed after the payload');
});

test('a Stack process started on the checkout keeps the generation it started on, even when it starts after a switch inventory', async t => {
  const { fixture, env, installDir } = await setup(t);
  const first = (await moveInPlaceInstallationIntoGeneration(installDir)).name;
  const container = join(installDir, '.happier', 'deps', 'node_modules');
  // The Stack runtime owner records its processes; the process is the boundary.
  const server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => server.kill());
  const stackDir = fixture.path('stacks', 'qa');
  await mkdir(stackDir, { recursive: true });
  await writeFile(join(stackDir, 'env'), `HAPPIER_STACK_REPO_DIR=${installDir}\n`);
  const { writeStackRuntimeStateFile } = await import('../stack/runtime_state.mjs');
  // The Stack owner runs with its own environment (here, the fixture's stack home).
  const savedHome = process.env.HAPPIER_STACK_HOME_DIR;
  process.env.HAPPIER_STACK_HOME_DIR = env.HAPPIER_STACK_HOME_DIR;
  t.after(() => { if (savedHome === undefined) delete process.env.HAPPIER_STACK_HOME_DIR; else process.env.HAPPIER_STACK_HOME_DIR = savedHome; });
  await writeStackRuntimeStateFile(join(stackDir, 'stack.runtime.json'), { version: 1, stackName: 'qa', ownerPid: server.pid });
  await writeFile(join(installDir, 'pnpm-lock.yaml'), '# v2\n');
  // No Stack inventory at the switch (the storage root is elsewhere): only the start registration can retain it.
  await dependencies.withDependencyRefresh({ installDir, env, generationInstall: true },
    async ({ installCwd = installDir, publishInstallation }) => { await fakeInstall(installCwd, 'v2'); await publishInstallation?.(); });
  assert.deepEqual((await readdir(container)).length, 2, 'the Stack process still holds its generation');
  assert.ok((await readdir(container)).includes(first));
  server.kill();
  await once(server, 'exit');
  await dependencies.withDependencyConsumption({ installDir, env }, async () => {});
  assert.deepEqual((await readdir(container)).length, 1);
});


test('malformed readers do not retain all generations and dead holders release their generation', async t => {
  const { fixture, installDir } = await setup(t);
  const { pruneDependencyGenerations, retainDependencyGeneration } = await import('./dependency_generations.mjs');
  await moveInPlaceInstallationIntoGeneration(installDir);
  const readersDir = fixture.path('readers');
  await mkdir(readersDir);
  const live = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  t.after(() => live.kill());
  const pinned = await createDependencyGeneration(installDir);
  retainDependencyGeneration(readersDir, pinned.name, [live.pid]);
  await writeFile(join(readersDir, `reader-${process.pid}-empty.json`), '');
  await writeFile(join(readersDir, `reader-${process.pid}-null.json`), 'null');
  await writeFile(join(readersDir, `reader-${process.pid}-old.json`), JSON.stringify({ pid: process.pid }));
  const stale = await createDependencyGeneration(installDir);
  assert.deepEqual(await pruneDependencyGenerations(installDir, { readersDir, dryRun: true }), [stale.name]);
  assert.equal(existsSync(stale.genRoot), true, 'dry-run leaves the obsolete generation intact');
  assert.deepEqual(await pruneDependencyGenerations(installDir, { readersDir }), [stale.name]);
  assert.equal(existsSync(pinned.genRoot), true);
  const exited = once(live, 'exit');
  live.kill();
  await exited;
  assert.deepEqual(await pruneDependencyGenerations(installDir, { readersDir }), [pinned.name]);
});

test('each regeneration records why it ran: the install inputs and toolchain identity that changed', async t => {
  // 2026-12-14 mac-host regenerated four times with no visible manifest change and left no cause.
  const { env, installDir } = await setup(t);
  await moveInPlaceInstallationIntoGeneration(installDir);
  const install = runtimeIdentity => dependencies.withDependencyRefresh({ installDir, env, generationInstall: true, runtimeIdentity },
    async ({ installCwd, publishInstallation }) => { await fakeInstall(installCwd, 'next'); await publishInstallation(); });
  await writeFile(join(installDir, 'packages', 'a', 'package.json'), JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { dep: '2' } }));
  await install();
  const toolchain = { packageManager: 'pnpm@12.14.0', nodeAbi: '999', platform: process.platform, architecture: process.arch };
  await install(toolchain);
  const history = readFileSync(`${dependencies.resolveDependencyRefreshLockPath(installDir, env)}.history`, 'utf8')
    .trim().split('\n').map(line => JSON.parse(line));
  assert.equal(history.length, 3, 'one line per regeneration, including the fixture\'s first install');
  assert.equal(history[0].reason, 'no-admitted-publication');
  assert.equal(history[0].changedInputs, null, 'nothing recorded before the first install');
  assert.equal(history[1].reason, 'inputs-changed');
  assert.deepEqual(history[1].changedInputs, ['install:packages/a/package.json']);
  assert.deepEqual(history[1].changedIdentity, {});
  assert.deepEqual(history[2].changedInputs, []);
  assert.deepEqual(history[2].changedIdentity, { nodeAbi: { from: process.versions.modules, to: '999' } });
});

test('a generation an install outside the owner changed is not admitted, and the next refresh replaces it', async t => {
  // 2026-12-14 mac-host: a scratch's `pnpm exec` auto-installed through its linked
  // node_modules into the current generation (default store, pruned to one
  // project) and the unchanged marker kept admitting the damaged tree.
  const { env, installDir } = await setup(t);
  await moveInPlaceInstallationIntoGeneration(installDir);
  const install = (version, options = {}) => dependencies.withDependencyRefresh({ installDir, env, generationInstall: true, ...options },
    async ({ installCwd, publishInstallation }) => {
      await fakeInstall(installCwd, version);
      // pnpm records the install it ran in the tree it installed.
      await writeFile(join(installCwd, 'node_modules', '.modules.yaml'), `storeDir: /happier/store\nversion: ${version}\n`);
      await publishInstallation();
    });
  await install('v2', { force: true });
  assert.equal((await dependencies.inspectDependencyRefresh({ installDir, env })).admitted, true);

  const generation = join(installDir, 'node_modules', '.happier-dependency-generation');
  await writeFile(join(generation, '.modules.yaml'), 'storeDir: /default/store\nversion: stray\n');
  const damaged = await dependencies.inspectDependencyRefresh({ installDir, env });
  assert.deepEqual({ admitted: damaged.admitted, required: damaged.required, changed: damaged.modulesChangedOutsideOwner },
    { admitted: false, required: true, changed: true });

  const logs = [];
  t.mock.method(console, 'error', line => logs.push(String(line)));
  const repaired = await install('v3');
  assert.equal(repaired.refreshed, true, 'an ordinary refresh repairs it without force');
  const history = readFileSync(`${dependencies.resolveDependencyRefreshLockPath(installDir, env)}.history`, 'utf8')
    .trim().split('\n').map(line => JSON.parse(line));
  assert.equal(history.at(-1).reason, 'installed-modules-changed-outside-owner');
  const logged = logs.find(line => line.startsWith('[dependency-refresh] refreshed '));
  assert.deepEqual(JSON.parse(logged.slice('[dependency-refresh] refreshed '.length)), history.at(-1));
  assert.equal((await dependencies.inspectDependencyRefresh({ installDir, env })).admitted, true);
  assert.equal(readInstalled(installDir)[0], 'module.exports = "v3";\n');
});
