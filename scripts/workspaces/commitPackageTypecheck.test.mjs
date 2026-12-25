// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs, { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { isWorkspaceBundleLockActive, withWorkspaceBundleLock } from './workspaceBundleLock.mjs';
import { runGitTypecheckWorker, treeDependencyPreparer } from './commitPackageTypecheck.mjs';

async function workspace(t) {
  const repo = await mkdtemp(join(tmpdir(), 'happier-commit-package-typecheck-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.name', 'Package Typecheck Test');
  git('config', 'user.email', 'package-typecheck@example.invalid');
  const write = async (path, content) => {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  };
  const pkg = async (dir, name, dependencies = {}, scripts = { typecheck: 'tsc' }) => {
    await write(`${dir}/package.json`, JSON.stringify({ name, scripts, dependencies }));
    await write(`${dir}/tsconfig.json`, '{}');
    await write(`${dir}/src/index.ts`, 'export const value = 1;\n');
  };
  await pkg('packages/protocol', '@x/protocol');
  await pkg('packages/sdk', '@x/sdk', { '@x/protocol': 'workspace:*' });
  await pkg('packages/ui-kit', '@x/ui-kit', { '@x/sdk': 'workspace:*' });
  await pkg('packages/leaf', '@x/leaf');
  await pkg('packages/untyped', '@x/untyped', {}, {});
  await pkg('packages/plugins/codex', '@x/plugin-codex', { '@x/protocol': 'workspace:*' });
  await pkg('apps/cli', '@x/cli', { '@x/protocol': 'workspace:*' });
  await pkg('apps/desktop', '@x/desktop', { '@x/plugin-codex': 'workspace:*' });
  await pkg('packages/sdk/examples/not-a-workspace', '@x/example');
  await write('pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - packages/*\n  - packages/plugins/[a-z]*\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'base');
  const commit = async (path, content, message = `change ${path}`) => {
    await write(path, content);
    git('add', '-A');
    git('commit', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  return { repo, commit, write };
}

test('coherence queue priority reaches the worker that prepares the exact tree', async t => {
  const { COMMIT_COHERENCE_RESULT, workerCommitTypeCoherence } = await import('./commitPackageTypecheck.mjs');
  const { repo } = await workspace(t);
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const verdict = { base: tree, tree, fresh: [], resolved: [], unowned: [], changed: 0, roots: 0, ms: 0 };
  const priorities = [];
  const compare = workerCommitTypeCoherence({
    repo, state: join(repo, '.gate-state'), workers: ['nl4'], log: () => {},
    env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl4' },
    transport: {
      ssh: worker => ({ alias: worker, config: '/dev/null' }),
      listRefs: () => '',
      push: () => ({ status: 0 }),
      dispatch: (_worker, argv) => {
        assert.ok(argv.includes('--worker-coherence'));
        priorities.push(argv.includes('--queue-first'));
        return { status: 0, stdout: COMMIT_COHERENCE_RESULT + JSON.stringify(verdict) };
      },
    },
  });
  assert.deepEqual(await compare({ base: tree, tree, queueFirst: true }), verdict);
  assert.deepEqual(await compare({ base: tree, tree }), verdict);
  assert.deepEqual(priorities, [true, false]);
});

// P03 ORCH 2026-11-18: the worker's dependency install ran inside the admitted compile, so the gate identity recorded a
// 15.26 GiB kernel peak for a 1-6 GiB compile. The install is its own step, once per dependency generation.
test('a borrowed replica cannot certify an empty private compiler worktree', async t => {
  const { repo, commit, write } = await workspace(t);
  const state = join(repo, '.typecheck-state');
  const bootstrap = 'apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs';
  await write('package.json', JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
  await write('pnpm-lock.yaml', '# installed inputs\n');
  // Keep the real bootstrap and its refresh policy. Stop at package installation.
  await commit(bootstrap, `
    import { bootstrapRemoteDependencies } from ${JSON.stringify(new URL('../../' + bootstrap, import.meta.url).href)};
    try {
      await bootstrapRemoteDependencies({ validationKind: 'typecheck', componentRelativeDir: '',
        installInitialDependencies: async () => { process.exit(42); } });
    } catch (error) {
      if (error.code !== 'HAPPIER_DEPENDENCIES_NEED_REFRESH') throw error;
      process.exitCode = 43;
    }
  `);
  await write('node_modules/@fixture/tool.cjs', 'module.exports = 42;');
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: join(repo, '.home'), HAPPIER_STACK_REPO_DIR: repo,
    HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR: repo, HAPPIER_ROUTED_VALIDATION_BORROWED: '1',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '' };
  const prepare = treeDependencyPreparer({ repo, state, env });
  assert.throws(() => prepare(tree), { status: 43 }, 'a cold private tree respects the no-refresh policy');
  assert.equal(existsSync(join(state, 'dependencies-generation')), false);
  env.HAPPIER_STACK_SKIP_REFRESH_DEPS = '';
  assert.throws(() => prepare(tree), { status: 42 }, 'refresh-enabled preparation reaches the private installer');
});

for (const registration of ['unregistered', 'locked']) {
  test(`dependency preparation preserves interrupted ${registration} worktree files and reuses the replacement`, async t => {
    const { repo } = await workspace(t);
    const state = join(repo, 'lane-replay');
    // Git reports the physical worktree path even when the pool uses an alias (e.g. /var on macOS).
    await mkdir(join(repo, 'pool'));
    await symlink(join(repo, 'pool'), state, 'junction');
    const worktree = join(state, 'worktree');
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const tree = git(repo, 'rev-parse', 'HEAD^{tree}');
    const prepare = treeDependencyPreparer({ repo, state, bootstrap: () => fs.mkdirSync(join(worktree, 'node_modules')) });
    if (registration === 'locked') {
      assert.equal(prepare(tree), true);
      await rm(join(worktree, '.git')); // The dependency stamp and installed modules survive.
    } else {
      await mkdir(worktree, { recursive: true });
    }
    await writeFile(join(worktree, 'leftover'), 'keep');
    assert.equal(prepare(tree), true);
    assert.equal(fs.realpathSync(git(worktree, 'rev-parse', '--show-toplevel')), fs.realpathSync(worktree));
    assert.equal(git(worktree, 'rev-parse', 'HEAD^{tree}'), tree);
    const preserved = (await readdir(state)).find(name => name !== 'worktree' && existsSync(join(state, name, 'leftover')));
    assert.ok(preserved);
    assert.equal(await readFile(join(state, preserved, 'leftover'), 'utf8'), 'keep');
    assert.equal(prepare(tree), false);
  });
}

test('dependency preparation leaves another owner’s locked checkout in place when its Git link is missing', async t => {
  const { repo } = await workspace(t);
  const state = join(repo, 'lane-replay');
  const worktree = join(state, 'worktree');
  execFileSync('git', ['worktree', 'add', '--detach', '--lock', '--reason', 'other owner', worktree, 'HEAD'], { cwd: repo });
  await rm(join(worktree, '.git'));
  await writeFile(join(worktree, 'leftover'), 'keep');
  const prepare = treeDependencyPreparer({ repo, state, bootstrap: () => {} });
  assert.throws(() => prepare('HEAD'), { status: 128 });
  assert.equal(await readFile(join(worktree, 'leftover'), 'utf8'), 'keep');
});

test('dependency preparation recovers an evicted locked rolling worktree', async t => {
  const { repo } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-commit-typecheck-evicted-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const worktree = join(state, 'worktree');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const tree = git('rev-parse', 'HEAD^{tree}');
  const prepare = treeDependencyPreparer({ repo, state, bootstrap: () => {} });
  assert.equal(prepare(tree), true);
  await rm(worktree, { recursive: true });
  assert.match(git('worktree', 'list', '--porcelain'), /locked commit package typecheck/u);
  assert.equal(prepare(tree), true);
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: worktree, encoding: 'utf8' }).trim(), tree);
});

test('an exact worker request reaches SSH stdin and returns its terminal output', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const request = { head: 'a'.repeat(40), files: ['quoted name', 'line\nfeed'] };
  const writes = [];
  child.stdin.on('data', chunk => writes.push(chunk.toString()));
  const { promise: started, resolve: start } = Promise.withResolvers();
  const result = runGitTypecheckWorker({
    ssh: { alias: 'fixture', config: '/dev/null', cliHomeDir: '/fixture', hostMemoryFloorKiB: 0 },
    remoteRepo: 'fixture/repo.git', controllerTree: 'fixture', entry: 'scripts/workspaces/commitPackageTypecheck.mjs',
    args: ['--worker-changed-tests'], env: {}, request,
    spawnWorker: () => { start(); return child; },
  });
  await started;
  const output = '{"checked":1}\n';
  try {
    assert.equal(writes.join(''), JSON.stringify(request) + '\n');
    assert.equal(child.stdin.writableEnded, false);
  } finally {
    child.stdout.end(output);
    child.emit('close', 0, null);
  }
  assert.equal((await result).stdout, output);
});

test('a queued coherence compiler repairs a different lockfile in the last worktree under its original grant', {
  skip: process.platform === 'win32', timeout: 15_000,
}, async t => {
  const { commitPackageTypecheckMain } = await import('./commitPackageTypecheck.mjs');
  const { isWorkspaceBundleLockActive } = await import('./workspaceBundleLock.mjs');
  const { tryWorkspaceBuildResources } = await import('../../apps/stack/scripts/utils/proc/workspace_build_admission.mjs');
  const { repo, write, commit } = await workspace(t);
  await write('apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs', `
    import { mkdirSync, copyFileSync } from 'node:fs';
    mkdirSync('node_modules', { recursive: true });
    copyFileSync('pnpm-lock.yaml', 'node_modules/installed-lock.yaml');
  `);
  await write('pnpm-lock.yaml', 'generation: first\n');
  const first = await commit('source.txt', 'first\n');
  await write('pnpm-lock.yaml', 'generation: second\n');
  const second = await commit('source.txt', 'second\n');
  const home = await mkdtemp(join(tmpdir(), 'coherence-pool-admission-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const slugState = join(home, '.happier-stack/cache/commit-typecheck-worker/fixture');
  const pool = join(slugState, 'lane-coherence');
  const bare = join(slugState, 'repo.git');
  const lastSlot = join(pool, 'worktree-4.lock');
  const compiles = join(home, 'compiles');
  await mkdir(pool, { recursive: true });
  execFileSync('git', ['clone', '--quiet', '--bare', repo, bare]);
  execFileSync('git', ['-C', bare, 'update-ref', 'refs/heads/rolling-coherence', second]);
  const tree = rev => execFileSync('git', ['-C', bare, 'rev-parse', rev + '^{tree}'], { encoding: 'utf8' }).trim();
  const firstTree = tree(first);
  const secondTree = tree(second);
  treeDependencyPreparer({ repo: bare, state: join(pool, 'slot-4') })(firstTree);
  const makeRunner = async name => {
    const scripts = join(home, name, 'scripts/workspaces');
    await mkdir(scripts, { recursive: true });
    const entry = join(scripts, 'commitPackageTypecheck.mjs');
    await writeFile(entry, `
      import { commitPackageTypecheckMain } from ${JSON.stringify(new URL('./commitPackageTypecheck.mjs', import.meta.url).href)};
      process.exitCode = await commitPackageTypecheckMain(process.argv.slice(2), process.argv[1]);
    `);
    await writeFile(join(scripts, 'checkCommitTypeCoherence.mjs'), `
      import { appendFileSync, readFileSync } from 'node:fs';
      import assert from 'node:assert/strict';
      import { execFileSync } from 'node:child_process';
      const head = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
      assert.ok(process.argv.includes('--tree=' + head));
      assert.equal(readFileSync('node_modules/installed-lock.yaml', 'utf8'), readFileSync('pnpm-lock.yaml', 'utf8'));
      appendFileSync(process.env.COHERENCE_FIXTURE_COMPILERS, readFileSync('source.txt', 'utf8'));
    `);
    return entry;
  };
  const [firstRunner, secondRunner] = await Promise.all(['first', 'second'].map(makeRunner));
  const queued = Promise.withResolvers();
  const release = Promise.withResolvers();
  const compilerGrants = [];
  const originalSpawn = childProcess.spawn;
  const admission = t.mock.method(childProcess, 'spawn', (launcher, args, options) => {
    if (!launcher.endsWith('/hstack-exec') || !args.includes('--heavyweight-admission')) return originalSpawn(launcher, args, options);
    const child = new EventEmitter();
    const [executable, ...argv] = args.slice(args.indexOf('--') + 1);
    const compiling = argv.includes('--worker-coherence-slot=execute');
    if (compiling) compilerGrants.push(args.find(arg => arg.startsWith('--class=')));
    const locks = JSON.parse(args.find(arg => arg.startsWith('--workspace-locks='))?.slice('--workspace-locks='.length) ?? '[]');
    void (async () => {
      if (compiling && argv.includes(`--tree=${firstTree}`)) {
        queued.resolve();
        await release.promise;
      }
      const resources = await tryWorkspaceBuildResources({ locks, env: options.env });
      assert.equal(resources.acquired, true);
      try {
        const payload = originalSpawn(executable, argv, { ...options, env: resources.env });
        return (await once(payload, 'close'))[0];
      } finally {
        await resources.release();
      }
    })().then(status => child.emit('close', status), error => child.emit('error', error));
    return child;
  });
  syncBuiltinESMExports();
  const env = { HOME: home, HAPPIER_DEV_TARGET_EXECUTION: '1', COHERENCE_FIXTURE_COMPILERS: compiles };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const run = (tree, runner, ...admission) => commitPackageTypecheckMain(['--worker-coherence', '--slug=fixture',
    '--ref=rolling-coherence', `--base=${firstTree}`, `--tree=${tree}`, ...admission], runner);
  const occupy = (slot, observe) => slot === 4 ? observe() : withWorkspaceBundleLock(() => occupy(slot + 1, observe), {
    lockPath: join(pool, slot === 1 ? 'worktree.lock' : `worktree-${slot}.lock`), wait: false,
  });
  try {
    await occupy(1, async () => {
      const firstJob = run(firstTree, firstRunner, '--projects=apps/cli', '--compiler-admission-class=compilation-cli');
      try {
        assert.equal(await Promise.race([queued.promise.then(() => true), firstJob.then(() => false)]), true);
        assert.equal(isWorkspaceBundleLockActive(lastSlot), false, 'a capacity waiter owns the last coherence worktree');
        assert.equal(existsSync(compiles), false);
        assert.equal(await run(secondTree, secondRunner), 0);
        assert.equal(await readFile(compiles, 'utf8'), 'second\n');
        release.resolve();
        assert.equal(await firstJob, 0);
        assert.equal(await readFile(compiles, 'utf8'), 'second\nfirst\n');
        assert.deepEqual(compilerGrants, ['--class=compilation-cli', '--class=gate-type-coherence']);
      } finally {
        release.resolve();
        await firstJob;
      }
    });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    admission.mock.restore();
    syncBuiltinESMExports();
  }
});
