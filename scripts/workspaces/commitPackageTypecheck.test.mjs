// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs, { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, watch, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { inspectDependencyRefresh, publishDependencyRefreshMarker } from '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
import { isWorkspaceBundleLockActive, withWorkspaceBundleLock } from './workspaceBundleLock.mjs';
import { workerRowsCpuTimes } from './workerRowsProgress.mjs';
import { GIT_WORKER_TOOL_PATHS, attributeRollingRange, commitGateTypecheckPlan, runGitTypecheckWorker, workerTreeRows, treeDependencyPreparer, treeTypechecker, commitPackageTypecheckRefuses, commitTypecheckApps, commitTypecheckPackages, packageTypecheckRows, readRollingRuntimeEntryVerdict, rollingBroadReport, rollingHeadTypecheckPass, rollingRuntimeEntryLoads } from './commitPackageTypecheck.mjs';

async function extractWorkerTools(repo, target) {
  const archive = join(target, 'worker-tools.tar');
  try {
    execFileSync('git', ['archive', `--output=${archive}`, 'HEAD', '--', ...GIT_WORKER_TOOL_PATHS], { cwd: repo });
    execFileSync('tar', ['-xf', archive, '-C', target]);
  } finally {
    await rm(archive, { force: true });
  }
}

test('the exact-tree worker archive can load its verifier and preparation tooling', { skip: process.platform === 'win32' }, async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const runner = await mkdtemp(join(tmpdir(), 'happier-git-worker-tools-'));
  t.after(() => rm(runner, { recursive: true, force: true }));
  await extractWorkerTools(root, runner);

  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    await import('./scripts/workspaces/commitPackageTypecheck.mjs');
    await import('./apps/stack/scripts/utils/dev_targets/remote_commands.mjs');
    await import('./apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  `], { cwd: runner, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  // A prepared installation supplies external tools. Its workspace builds can
  // still be absent when this runner has to derive the first generated client.
  await mkdir(join(runner, 'node_modules'));
  for (const entry of await readdir(join(root, 'node_modules'))) {
    if (entry !== '@happier-dev') await symlink(join(root, 'node_modules', entry), join(runner, 'node_modules', entry));
  }
  const check = spawnSync(process.execPath, ['--input-type=module', '-e', `
    await import('./scripts/workspaces/commitImportCycles.mjs');
    await import('./apps/stack/scripts/build/source_revision.mjs');
  `], { cwd: runner, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});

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

test('a manual package replay with no eligible worker leaves the controller worktree untouched', { skip: process.platform === 'win32' }, async t => {
  const { commitPackageTypecheckMain } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const target = await commit('packages/leaf/src/index.ts', 'export const value = 2;\n');
  const state = join(repo, '.typecheck-state');
  const previousDirectory = process.cwd();
  const previousState = process.env.HAPPIER_COMMIT_TYPECHECK_DIR;
  const localAdmission = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
  syncBuiltinESMExports();
  try {
    process.chdir(repo);
    process.env.HAPPIER_COMMIT_TYPECHECK_DIR = state;
    assert.equal(await commitPackageTypecheckMain([target]), 2);
    assert.equal(existsSync(join(state, 'local-replay')), false);
    assert.equal(localAdmission.mock.callCount(), 0);
  } finally {
    localAdmission.mock.restore();
    syncBuiltinESMExports();
    process.chdir(previousDirectory);
    if (previousState === undefined) delete process.env.HAPPIER_COMMIT_TYPECHECK_DIR;
    else process.env.HAPPIER_COMMIT_TYPECHECK_DIR = previousState;
  }
});

async function manualReplayFixture(t, compiler) {
  const { repo, commit, write } = await workspace(t);
  await write('apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs', `
    import { mkdirSync, writeFileSync } from 'node:fs';
    mkdirSync('node_modules/typescript', { recursive: true });
    writeFileSync('node_modules/typescript/index.js',
      'exports.sys = {}; exports.getParsedCommandLineOfConfigFile = () => ({ options: {} });');
  `);
  const base = await commit('scripts/workspaces/runTypeScriptCli.mjs', compiler);
  const tree = await commit('packages/leaf/src/index.ts', 'export const value = 2;\n');
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, '.typecheck-state') };
  return { repo, base, tree, commit, entry, env };
}

test('native Windows manual package replay checks an uncached candidate against its parent', async t => {
  const { repo, tree, entry, env } = await manualReplayFixture(t, `
    import { readFileSync } from 'node:fs';
    if (readFileSync('src/index.ts', 'utf8').includes('value = 2')) {
      console.error('src/index.ts(1,14): error TS2322: fixture diagnostic');
      process.exitCode = 2;
    }
  `);
  const simulateWindows = process.platform === 'win32' ? '' : `
    import childProcess from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const spawn = childProcess.spawnSync;
    childProcess.spawnSync = (command, ...args) => command.endsWith('icacls.exe')
      ? { status: 0 } : spawn(command, ...args);
    syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', { value: 'win32' });
    process.env.USERNAME = 'fixture';
    process.env.SystemRoot = 'C:/Windows';
    process.env.TEMP = process.cwd();
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    ${simulateWindows}
    const { commitPackageTypecheckMain } = await import(${JSON.stringify(pathToFileURL(entry).href)});
    process.exitCode = await commitPackageTypecheckMain([${JSON.stringify(tree)}]);
  `], { cwd: repo, env, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /INCOHERENT .* new=1 incomplete=0 unavailable=0/u, result.stderr);
  assert.match(result.stdout, /packages\/leaf\/src\/index\.ts\(1,14\): TS2322/u);
});

test('an admitted manual replay with missing rows exits unavailable', async t => {
  const { repo, base, tree, entry, env } = await manualReplayFixture(t, 'process.exitCode = 9;');
  const result = spawnSync(process.execPath, [entry, '--compiler-admitted'], {
    cwd: repo, encoding: 'utf8',
    env: { ...env, HAPPIER_COMMIT_TYPECHECK_REPO: repo,
      HAPPIER_COMMIT_TYPECHECK_REQUEST: JSON.stringify([{ base, tree, label: 'missing-rows' }]) },
  });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /UNAVAILABLE missing-rows:.*unavailable=1/u);
});

test('manual replay retains diagnostics when another package has no comparison rows', async t => {
  const { repo, base, commit, entry, env } = await manualReplayFixture(t, `
    import { readFileSync } from 'node:fs';
    import { basename } from 'node:path';
    if (basename(process.cwd()) === 'codex') {
      process.exitCode = 9;
    } else if (readFileSync('src/index.ts', 'utf8').includes('value = 2')) {
      console.error('src/index.ts(1,14): error TS2322: fixture diagnostic');
      process.exitCode = 2;
    }
  `);
  const tree = await commit('packages/plugins/codex/src/index.ts', 'export const value = 2;\n');
  const result = spawnSync(process.execPath, [entry, '--compiler-admitted'], {
    cwd: repo, encoding: 'utf8',
    env: { ...env, HAPPIER_COMMIT_TYPECHECK_REPO: repo,
      HAPPIER_COMMIT_TYPECHECK_REQUEST: JSON.stringify([{ base, tree, label: 'mixed' }]) },
  });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /UNAVAILABLE mixed:.*new=1 incomplete=0 unavailable=1/u);
  assert.match(result.stdout, /packages\/leaf\/src\/index\.ts\(1,14\): TS2322/u);
});

test('named app replay reports an unavailable scope through the manual verdict', async t => {
  const { repo, tree, entry, env } = await manualReplayFixture(t, 'process.exitCode = 9;');
  const result = spawnSync(process.execPath, [entry, '--scope=apps/cli', `--tree=${tree}`], {
    cwd: repo, encoding: 'utf8',
    env: { ...env, HAPPIER_COMMIT_TYPECHECK_WORKERS: '' },
  });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /UNAVAILABLE apps\/cli:.*(?:incomplete=1|unavailable=1)/u);
});

test('retained admitted app replay reports an incomplete compiler as unavailable', async t => {
  const { repo, base, commit, entry, env } = await manualReplayFixture(t, 'process.exitCode = 9;');
  const tree = await commit('apps/cli/package.json', JSON.stringify({
    name: '@x/cli',
    scripts: { 'typecheck:source:finite': 'node ../../scripts/workspaces/runTypeScriptCli.mjs' },
  }));
  const result = spawnSync(process.execPath, [entry, '--compiler-admitted'], {
    cwd: repo, encoding: 'utf8',
    env: { ...env, HAPPIER_COMMIT_TYPECHECK_REPO: repo,
      HAPPIER_COMMIT_TYPECHECK_REQUEST: JSON.stringify([{ base, tree, scope: 'apps/cli', label: 'admitted-app' }]) },
  });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /UNAVAILABLE admitted-app:.*incomplete=1 unavailable=0/u);
  assert.match(result.stderr, /apps\/cli .*incomplete exit=9/u);
});

test('simultaneous checks of the same rolling scope never share its warm worktree', async t => {
  const { repo } = await workspace(t);
  const state = join(repo, '.rolling-state');
  await mkdir(state);
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const workers = ['nl1', 'nl3', 'linux1'];
  const selected = new Set();
  const worker = {
    repo, state, workers, activeWorkers: new Map(), log: () => {},
    env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_WORKERS: workers.join(',') },
    transport: {
      selectWorker: eligible => eligible[0],
      ssh: name => ({ alias: name, config: '/dev/null' }),
      listRefs: async () => '',
      push: async () => ({ status: 0 }),
      dispatch: (host, argv) => {
        const scope = argv.find(arg => arg.startsWith('--scope=')).slice('--scope='.length);
        selected.add(host);
        return { status: 0, stdout: 'HAPPIER_ROLLING_ROWS ' + JSON.stringify({ [tree]: { [scope]: [] } }) };
      },
    },
  };
  const scope = 'apps/ui';
  await Promise.all(workers.map(async () => {
    const rows = await workerTreeRows({ ...worker, scope })(tree, [scope], 'head');
    assert.deepEqual(rows.get(scope), []);
  }));
  assert.deepEqual(selected, new Set(workers));
  assert.equal(worker.activeWorkers.size, 0);
});

test('rolling baseline queue priority travels with exact compiler worker requests', async t => {
  const { repo } = await workspace(t);
  const state = join(repo, '.rolling-state');
  await mkdir(state);
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const priorities = [];
  const worker = {
    repo, state, workers: ['nl3'], log: () => {},
    env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl3' },
    transport: {
      ssh: name => ({ alias: name, config: '/dev/null' }),
      listRefs: () => '',
      push: () => ({ status: 0 }),
      dispatch: (_host, argv) => {
        assert.ok(argv.includes('--worker-rows'));
        assert.ok(argv.includes('--tree=' + tree));
        priorities.push(argv.includes('--queue-first'));
        return { status: 0, stdout: 'HAPPIER_ROLLING_ROWS ' + JSON.stringify({ [tree]: { 'apps/ui': [] } }) };
      },
    },
  };
  for (const queueFirst of [true, false]) {
    const rows = await workerTreeRows({ ...worker, scope: 'apps/ui', queueFirst })(tree, ['apps/ui'], 'head');
    assert.deepEqual(rows.get('apps/ui'), []);
  }
  assert.deepEqual(priorities, [true, false]);
});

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

test('a producer change selects transitive typed workspaces including plugins and non-app-lane consumers', async t => {
  const { repo, commit } = await workspace(t);
  const sha = await commit('packages/protocol/src/index.ts', 'export const value = 2;\n');
  assert.deepEqual(commitTypecheckPackages({ repo, base: `${sha}^`, tree: sha }), {
    touched: ['packages/protocol'],
    packages: ['packages/protocol', 'packages/plugins/codex', 'apps/desktop', 'packages/sdk', 'packages/ui-kit'],
  });
});

test('the package lane includes typed workspaces with no script and excludes app lanes and nested fixtures', async t => {
  const { repo, commit } = await workspace(t);
  for (const path of ['apps/cli/src/index.ts', 'packages/protocol/README.md']) {
    const sha = await commit(path, 'export const value = 3;\n');
    assert.deepEqual(commitTypecheckPackages({ repo, base: `${sha}^`, tree: sha }).packages, [], path);
  }
  const typed = await commit('packages/untyped/src/index.ts', 'export const value = 2;\n');
  assert.deepEqual(commitTypecheckPackages({ repo, base: `${typed}^`, tree: typed }).packages, ['packages/untyped']);
  const fixture = await commit('packages/sdk/examples/not-a-workspace/src/index.ts', 'export const value = 2;\n');
  const result = commitTypecheckPackages({ repo, base: `${fixture}^`, tree: fixture });
  assert.ok(!result.packages.includes('packages/sdk/examples/not-a-workspace'));
});

test('compiler output parses located and global errors; a failed compile without diagnostics is incomplete', () => {
  const root = '/repo';
  const cwd = '/repo/packages/sdk';
  const rows = packageTypecheckRows({ status: 2, signal: null, stdout: [
    "src/host.ts(1497,30): error TS2339: Property 'requestId' does not exist on type 'Options'.",
    '../protocol/src/a.ts(3,1): error TS2322: Type mismatch.',
    'error TS5083: Cannot read file \'/repo/tsconfig.base.json\'.',
    '  continuation line',
  ].join('\n'), stderr: '' }, cwd, root);
  assert.deepEqual(rows.map(row => `${row.file}:${row.line}:TS${row.code}`), [
    'packages/sdk/src/host.ts:1497:TS2339', 'packages/protocol/src/a.ts:3:TS2322', '<global>:0:TS5083']);
  assert.deepEqual(packageTypecheckRows({ status: 0, signal: null, stdout: '', stderr: '' }, cwd, root), []);
  assert.equal(packageTypecheckRows({ status: 1, signal: null, stdout: '', stderr: '[typecheck-failure] spawn' }, cwd, root), null);
  assert.equal(packageTypecheckRows({ status: 1, signal: null,
    stdout: 'src/host.ts(1,1): error TS2339: Property is missing.',
    stderr: '[typecheck-failure] compiler: exit=1 signal=none reason=partition-not-checked project=tsconfig.test.json',
  }, cwd, root), null, 'earlier diagnostics cannot certify a partial compiler run');
  assert.equal(packageTypecheckRows({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' }, cwd, root), null);
});

test('only new diagnostics or an incomplete candidate refuse; an unavailable check and a skip do not', () => {
  const base = { skipped: false, fresh: [], incomplete: [], unavailable: [] };
  assert.equal(commitPackageTypecheckRefuses({ ...base }), false);
  assert.equal(commitPackageTypecheckRefuses({ ...base, fresh: [{ file: 'a.ts' }] }), true);
  assert.equal(commitPackageTypecheckRefuses({ ...base, incomplete: ['packages/sdk'] }), true);
  assert.equal(commitPackageTypecheckRefuses({ ...base, unavailable: ['packages/sdk'] }), false);
  assert.equal(commitPackageTypecheckRefuses({ skipped: true }), false);
});

// The compiler is a process boundary: the fake reads the diagnostics a tree declares in
// `<package>/errors.txt` (`line:code:text` per row) from the warm worktree it was moved to.
const fakeCompiler = compiled => (worktree, dir) => {
  let label = 'base';
  try { label = readFileSync(join(worktree, '.tree-marker'), 'utf8').trim(); } catch {}
  compiled.push(label);
  let text = '';
  try { text = readFileSync(join(worktree, dir, 'errors.txt'), 'utf8'); } catch {}
  const rows = text.split('\n').filter(Boolean).map(entry => {
    const [line, code, ...message] = entry.split(':');
    return { file: `${dir}/src/index.ts`, line: Number(line), column: 1, code: Number(code), text: message.join(':') };
  });
  return { rows, ms: 0 };
};

test('the rolling HEAD typecheck coalesces commits, bisects only when red, and attributes a new error to the commit that introduced it', async t => {
  const { repo } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  // Each tree marks itself so the fake compiler records which tree it compiled.
  const step = async (label, files) => {
    for (const [path, content] of Object.entries(files)) await writeFile(join(repo, path), content);
    await writeFile(join(repo, '.tree-marker'), `${label}\n`);
    git('add', '-A');
    git('commit', '--quiet', '-m', label === 'c2' ? 'c2\n\nLane: LANE-TRAILER' : label);
    return git('rev-parse', 'HEAD');
  };
  const c0 = await step('c0', { 'packages/leaf/src/index.ts': 'export const value = 0;\n' });
  const compiled = [];
  const posts = [];
  const board = join(state, 'board.md');
  const options = { repo, env, compile: fakeCompiler(compiled), bootstrap: () => {}, remote: null, post: entry => posts.push(entry), boardPaths: [board], log: () => {} };
  // First pass: no recorded HEAD yet, so it checks the latest commit against its parent and records it.
  const first = await rollingHeadTypecheckPass(options);
  assert.equal(first.head, c0);
  assert.equal(posts.length, 0);
  const c1 = await step('c1', { 'packages/leaf/src/index.ts': 'export const value = 1;\n' });
  const c2 = await step('c2', { 'packages/leaf/src/index.ts': 'export const value: string = 2;\n', 'packages/leaf/errors.txt': '1:2322:Type number is not assignable to type string.\n' });
  const c3 = await step('c3', { 'packages/leaf/src/index.ts': '// moved\nexport const value: string = 2;\n', 'packages/leaf/errors.txt': '2:2322:Type number is not assignable to type string.\n' });
  const c4 = await step('c4', { 'packages/leaf/src/index.ts': '// moved again\n// moved\nexport const value: string = 2;\n', 'packages/leaf/errors.txt': '3:2322:Type number is not assignable to type string.\n' });
  await writeFile(board, `### 2026-11-16 08:00 UTC — LANE-OTHER → P03 ORCH — RESULT — x\n- committed ${c1.slice(0, 11)}\n### 2026-11-16 07:59 UTC — LANE-TWO → P03 ORCH — RESULT — y\n- SHA ${c2.slice(0, 11)} landed\n`);
  compiled.length = 0;
  const red = await rollingHeadTypecheckPass(options);
  assert.equal(red.base, c0);
  assert.equal(red.head, c4);
  assert.deepEqual(red.attributions.map(entry => [entry.commit, entry.rows.map(row => `${row.file}:${row.line}:TS${row.code}`)]),
    [[c2, ['packages/leaf/src/index.ts:3:TS2322']]]);
  assert.equal(posts.length, 1, 'one URGENT for the introducing commit');
  assert.match(posts[0], /^### \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC — P03-COMMIT-CHECKS → LANE-TRAILER — URGENT — /mu);
  assert.match(posts[0], new RegExp(c2.slice(0, 11)));
  assert.match(posts[0], /Rolling typecheck.*packages\/leaf\/src\/index\.ts/u);
  assert.match(posts[0], /TS2322 Type number is not assignable to type string\./u);
  // The native bisect checks both endpoints and only the necessary interior commits.
  assert.deepEqual(compiled, ['c4', 'c4', 'c0', 'c2', 'c1']);
  // HEAD did not move: nothing to compile, nothing to post; the known error is the new baseline.
  compiled.length = 0;
  const idle = await rollingHeadTypecheckPass(options);
  assert.equal(idle.head, c4);
  assert.deepEqual(compiled, []);
  assert.equal(posts.length, 1);
  // A green move compiles the new HEAD only and posts nothing.
  const c5 = await step('c5', { 'packages/leaf/src/index.ts': '// moved again\n// moved\nexport const value: string = 2;\nexport const other = 1;\n' });
  const green = await rollingHeadTypecheckPass(options);
  assert.equal(green.head, c5);
  assert.deepEqual(green.attributions, []);
  assert.deepEqual(compiled, ['c5']);
  assert.equal(posts.length, 1);
});

test('a red rolling pass bisects only the packages that carry a new error', async t => {
  // 2026-11-16 18:50Z-22:15Z: one packages pass spent 3.5 h recompiling all 23 packages at every
  // bisection probe (packages/tests alone 8-14 min each), so apps/* scopes were never reached.
  const { repo } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const step = async (label, files) => {
    for (const [path, content] of Object.entries(files)) await writeFile(join(repo, path), content);
    await writeFile(join(repo, '.tree-marker'), `${label}\n`);
    git('add', '-A');
    git('commit', '--quiet', '-m', label);
    return git('rev-parse', 'HEAD');
  };
  const compiled = [];
  const record = fakeCompiler([]);
  const compile = (worktree, dir, compileEnv) => {
    let label = 'base';
    try { label = readFileSync(join(worktree, '.tree-marker'), 'utf8').trim(); } catch {}
    compiled.push(`${label}:${dir}`);
    return record(worktree, dir, compileEnv);
  };
  const options = { repo, env, compile, bootstrap: () => {}, remote: null, post: () => {}, boardPaths: [], log: () => {} };
  await step('c0', { 'packages/protocol/src/index.ts': 'export const value = 0;\n' });
  await rollingHeadTypecheckPass(options);
  await step('c1', { 'packages/protocol/src/index.ts': 'export const value = 1;\n' });
  const c2 = await step('c2', { 'packages/leaf/src/index.ts': 'export const value: string = 2;\n', 'packages/leaf/errors.txt': '1:2322:Type number is not assignable to type string.\n' });
  await step('c3', { 'packages/protocol/src/index.ts': 'export const value = 3;\n' });
  await step('c4', { 'packages/protocol/src/index.ts': 'export const value = 4;\n' });
  compiled.length = 0;
  const red = await rollingHeadTypecheckPass(options);
  assert.deepEqual(red.attributions.map(entry => entry.commit), [c2]);
  assert.ok(red.packages.length > 1, `range selects several packages: ${red.packages}`);
  const probes = compiled.filter(entry => !/^c[04]:/u.test(entry));
  assert.ok(probes.length > 0, 'the pass bisected');
  assert.deepEqual(probes.filter(entry => !entry.endsWith(':packages/leaf')), [], `bisection recompiled green packages: ${probes}`);
});

test('a red range records its verdict before attribution compiles any intermediate commit', async t => {
  // 2026-11-16 09:33Z-11-17 01:25Z: no verdict for 16 h. Each loop restart spent hours bisecting the
  // packages range (packages/tests 8-25 min per probe) before recording anything, and apps/* waited.
  const { repo } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const step = async (label, files) => {
    for (const [path, content] of Object.entries(files)) await writeFile(join(repo, path), content);
    await writeFile(join(repo, '.tree-marker'), `${label}\n`);
    git('add', '-A');
    git('commit', '--quiet', '-m', label);
    return git('rev-parse', 'HEAD');
  };
  const compiled = [];
  const posts = [];
  const options = { repo, env, compile: fakeCompiler(compiled), bootstrap: () => {}, remote: null, post: entry => posts.push(entry), boardPaths: [], log: () => {} };
  await step('c0', { 'packages/leaf/src/index.ts': 'export const value = 0;\n' });
  await rollingHeadTypecheckPass({ ...options, attribute: false });
  await step('c1', { 'packages/leaf/src/index.ts': 'export const value = 1;\n' });
  const c2 = await step('c2', { 'packages/leaf/src/index.ts': 'export const value: string = 2;\n', 'packages/leaf/errors.txt': '1:2322:Type number is not assignable to type string.\n' });
  await step('c3', { 'packages/leaf/src/index.ts': '// a\nexport const value: string = 2;\n', 'packages/leaf/errors.txt': '2:2322:Type number is not assignable to type string.\n' });
  const c4 = await step('c4', { 'packages/leaf/src/index.ts': '// b\n// a\nexport const value: string = 2;\n', 'packages/leaf/errors.txt': '3:2322:Type number is not assignable to type string.\n' });
  compiled.length = 0;
  const verdict = await rollingHeadTypecheckPass({ ...options, attribute: false });
  assert.deepEqual(compiled, ['c4'], 'the verdict compiles only the new HEAD');
  assert.equal(readFileSync(join(state, 'rolling-head'), 'utf8').trim(), c4);
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), new RegExp(`ROLLING-RED scope=packages base=\\w+ head=${c4} .* new=1 `, 'u'));
  assert.deepEqual(verdict.attributions, []);
  assert.equal(posts.length, 1, 'alert on the checked range before any attribution compile');
  assert.match(posts[0], new RegExp(c4.slice(0, 11), 'u'));
  assert.match(posts[0], /packages\/leaf.*TS2322/u);
  assert.match(posts[0], /attribution pending/iu);
  assert.doesNotMatch(posts[0], new RegExp(c2.slice(0, 11), 'u'));
  await rollingHeadTypecheckPass({ ...options, attribute: false });
  assert.equal(posts.length, 1, 'the same checked range does not alert again');
  const attributed = await attributeRollingRange(options);
  assert.deepEqual(attributed.attributions.map(entry => entry.commit), [c2]);
  assert.equal(posts.length, 2);
  assert.equal(await attributeRollingRange(options), null, 'an attributed range is cleared');
});

test('a judged HEAD fix prunes a pending range without probing history', async t => {
  const { repo, commit } = await workspace(t);
  const scope = 'apps/cli';
  const state = join(repo, '.git/typecheck-state');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const file = 'apps/cli/src/index.ts';
  const base = await commit(file, 'export const value = 0;');
  await commit(file, 'export const value = 1;');
  const red = await commit(file, 'export const value: string = 2;');
  const redTree = git('rev-parse', red + '^{tree}');
  const calls = [];
  const options = { repo, env, scope, attribute: false, post: () => {}, log: () => {},
    remote: (tree, dirs) => {
      calls.push(tree);
      return new Map(dirs.map(dir => [dir, tree === redTree
        ? [{ file, line: 1, column: 14, code: 2322, text: 'number is not a string' }] : []]));
    },
  };
  await commit(file, 'export const value = 3;');
  await mkdir(state);
  await writeFile(join(state, 'rolling-head-apps__cli'), base);
  const pending = join(state, 'attribution-pending-apps__cli.json');
  await writeFile(pending, JSON.stringify([{ base, head: red }]));
  await rollingHeadTypecheckPass(options);
  calls.length = 0;
  assert.equal(await attributeRollingRange(options), null);
  assert.deepEqual(calls, [], 'the currently judged zero rows are sufficient');
  assert.equal(existsSync(pending), false);
});

test('a red range of a single commit is attributed after native endpoint confirmation', async t => {
  const { repo } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const step = async (label, files) => {
    for (const [path, content] of Object.entries(files)) await writeFile(join(repo, path), content);
    await writeFile(join(repo, '.tree-marker'), `${label}\n`);
    git('add', '-A');
    git('commit', '--quiet', '-m', label);
    return git('rev-parse', 'HEAD');
  };
  const compiled = [];
  const posts = [];
  const options = { repo, env, scope: 'apps/cli', compile: fakeCompiler(compiled), bootstrap: () => {}, remote: null, post: entry => posts.push(entry), boardPaths: [], log: () => {} };
  await step('c0', { 'apps/cli/src/index.ts': 'export const a = 0;\n', 'apps/cli/errors.txt': '10:2322:old a\n' });
  await rollingHeadTypecheckPass({ ...options, attribute: false });
  const c1 = await step('c1', { 'apps/cli/src/index.ts': 'export const a = 1;\n', 'apps/cli/errors.txt': '10:2322:old a\n20:2322:new b\n' });
  compiled.length = 0;
  const verdict = await rollingHeadTypecheckPass({ ...options, attribute: false });
  assert.deepEqual(compiled, ['c1'], 'only the verdict compile');
  assert.deepEqual(verdict.attributions, []);
  assert.equal(verdict.fresh, 1);
  assert.equal(posts.length, 1);
  assert.match(posts[0], /attribution pending/u);
  const attributed = await attributeRollingRange(options);
  assert.deepEqual(attributed.attributions.map(entry => entry.commit), [c1]);
  assert.deepEqual(compiled, ['c1', 'c1', 'c0'], 'native confirmation checks the exact pair');
  assert.match(posts[1], new RegExp(`URGENT — new type errors from ${c1.slice(0, 11)}`, 'u'));
});

test('a scope without a recorded baseline compiles its whole scope instead of recording an unchecked skip', async t => {
  // 2026-11-17 08:33Z: apps/server's first rolling pass compared HEAD^..HEAD, which didn't touch the app,
  // and recorded ROLLING-skipped as its baseline without ever compiling apps/server.
  const { repo, commit } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  await commit('docs/notes.md', 'unrelated\n');
  const compiled = [];
  const record = fakeCompiler([]);
  const compile = (worktree, dir, compileEnv) => { compiled.push(dir); return record(worktree, dir, compileEnv); };
  const result = await rollingHeadTypecheckPass({ repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, scope: 'apps/cli',
    compile, bootstrap: () => {}, remote: null, post: () => {}, boardPaths: [], log: () => {} });
  assert.deepEqual(result.packages, ['apps/cli']);
  // The baseline is HEAD itself: with nothing recorded, comparing against HEAD^ costs a second full
  // compile (apps/cli 66 min on 2026-11-17) and can't attribute anything older anyway.
  assert.deepEqual(compiled, ['apps/cli']);
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), /ROLLING-BASELINE scope=apps\/cli /u);
});

test('an unavailable rolling app comparison preserves its last checked checkpoint', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const checkpoint = join(state, 'rolling-head-apps__cli');
  await commit('apps/cli/src/index.ts', 'export const value = 2;');
  let available = true;
  const sides = [];
  const options = { repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state },
    scope: 'apps/cli', remote: async (_tree, _dirs, side) => {
      sides.push(side);
      return new Map([['apps/cli', available ? [] : null]]);
    }, log: () => {} };
  await rollingHeadTypecheckPass(options);
  await commit('docs/notes.md', 'unrelated');
  await rollingHeadTypecheckPass(options);
  const base = await commit('docs/notes.md', 'still unrelated');
  await rollingHeadTypecheckPass(options);
  const head = await commit('apps/cli/src/index.ts', 'export const value = 3;');
  sides.length = 0;
  available = false;
  const failed = await rollingHeadTypecheckPass(options);
  assert.deepEqual(failed.unavailable, ['apps/cli']);
  assert.deepEqual(sides, ['head'], 'an unjudged HEAD needs no historical compile');
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), /ROLLING-INCOMPLETE scope=apps\/cli .*failure=head:apps\/cli:worker-compile-incomplete/u);
  assert.equal(readFileSync(checkpoint, 'utf8').trim(), base);
  available = true;
  const recovered = await rollingHeadTypecheckPass(options);
  assert.deepEqual(recovered.unavailable, []);
  assert.equal(readFileSync(checkpoint, 'utf8').trim(), head);
  const verdict = readFileSync(join(state, 'verdicts.log'), 'utf8').trimEnd().split('\n').at(-1);
  assert.match(verdict, /ROLLING-ok .*headTree=[0-9a-f]+ diagnostics=0/u);
  assert.doesNotMatch(verdict, /unavailable=/u);
});

test('compiler capture setup closes partial output and retires scratch on ENOSPC', async t => {
  for (const scope of ['apps/cli', 'packages/leaf']) {
    await t.test(scope, async t => {
      const { repo, commit } = await workspace(t);
      const head = await commit('apps/cli/package.json', JSON.stringify({ name: '@x/cli', scripts: {
        'typecheck:source:finite': 'node ../../scripts/workspaces/runTypeScriptCli.mjs --noEmit',
      } }));
      const scratch = join(repo, '.scratch');
      await mkdir(scratch);
      const open = fs.openSync;
      const spaceFailure = Object.assign(new Error('worker disk full'), { code: 'ENOSPC' });
      let stdout;
      t.mock.method(fs, 'openSync', (file, ...args) => {
        if (typeof file === 'string' && file.startsWith(join(scratch, 'happier-commit-typecheck-'))) {
          if (file === join(dirname(file), 'stderr')) throw spaceFailure;
          stdout = open(file, ...args);
          return stdout;
        }
        return open(file, ...args);
      });
      syncBuiltinESMExports();
      t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      });

      const checker = treeTypechecker({ repo, state: join(repo, '.state'), capturedWorktree: repo,
        env: { ...process.env, TMPDIR: scratch }, log: () => {} });
      assert.throws(() => checker.rowsAt(head, [scope]), error => error === spaceFailure);
      assert.equal(typeof stdout, 'number');
      assert.deepEqual(await readdir(scratch), []);
      assert.throws(() => fs.fstatSync(stdout), { code: 'EBADF' });
    });
  }
});

test('an exit-2 app compiler records the failed partition and its report diagnostics while keeping the checkpoint', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(repo, '.git', 'typecheck-state-'));
  const base = await commit('apps/cli/package.json', JSON.stringify({ name: '@x/cli', scripts: {
    'typecheck:source:finite': 'node ../../scripts/workspaces/runTypeScriptCli.mjs --project tsconfig.test.json',
  } }));
  await commit('scripts/workspaces/runTypeScriptCli.mjs', `
    import { join } from 'node:path';
    import { writeFileSync } from 'node:fs';
    writeFileSync(join(process.env.HAPPIER_TYPECHECK_REPORT_DIR, 'test.json'), JSON.stringify({
      project: 'tsconfig.test.json', status: 2, signal: null,
      stdout: 'src/index.ts(1,1): error TS2322: Report-only mismatch.',
      stderr: 'Compiler stderr for this partition.',
    }));
    console.error('[typecheck-declaration-failure] {"producer":"packages/protocol"}');
    console.error('[typecheck-failure] compiler: exit=2 signal=none reason=compiler-exit project=tsconfig.test.json');
    console.error('[typecheck-inputs] {"changed":[]}');
    console.error('[typecheck-delta] summary');
    process.exitCode = 2;
  `);
  await commit('apps/cli/src/index.ts', 'export const value = 2;\n');
  const checkpoint = join(state, 'rolling-head-apps__cli');
  await writeFile(checkpoint, base);
  const logs = [];
  const result = await rollingHeadTypecheckPass({ repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state },
    scope: 'apps/cli', bootstrap: () => {}, remote: null, post: () => {}, log: message => logs.push(message) });

  assert.deepEqual(result.unavailable, ['apps/cli']);
  assert.equal(readFileSync(checkpoint, 'utf8'), base);
  const verdict = readFileSync(join(state, 'verdicts.log'), 'utf8');
  assert.match(verdict, /ROLLING-INCOMPLETE .*tsconfig\.test\.json/u);
  assert.match(verdict, /TS2322: Report-only mismatch/u);
  assert.match(verdict, /typecheck-declaration-failure/u);
  assert.match(logs.join('\n'), /Compiler stderr for this partition/u);
});

test('a legacy false green is replaced only by an exact compiler baseline', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const scope = 'apps/cli';
  const checkpoint = join(state, 'rolling-head-apps__cli');
  const base = await commit('apps/cli/src/index.ts', 'export const value = 2;');
  await writeFile(checkpoint, base);
  const log = join(state, 'verdicts.log');
  await writeFile(log, `2026-11-23T10:47:28.490Z ROLLING-ok scope=${scope} base=- head=${base} packages=${scope} new=0 incomplete=- unavailable=${scope} 13742.2s\n`);
  const head = await commit('apps/cli/src/index.ts', 'export const value = 3;');
  const dirs = [];
  let available = false;
  const row = { file: 'apps/cli/src/index.ts', line: 1, column: 1, code: 2322, text: 'worker diagnostic' };
  const options = { repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, scope, log: () => {},
    remote: (_tree, _dirs, side) => {
      dirs.push(side);
      return new Map([[scope, available && side === 'head' ? [row] : null]]);
    } };
  await rollingHeadTypecheckPass(options);
  assert.equal(readFileSync(checkpoint, 'utf8'), base, 'a second unavailable attempt does not replace the old pointer');
  available = true;
  await rollingHeadTypecheckPass(options);
  assert.deepEqual(dirs, ['head', 'head'], 'the unjudged historical tree cannot be used as a baseline');
  assert.equal(readFileSync(checkpoint, 'utf8'), head);
  assert.match(readFileSync(log, 'utf8'), new RegExp(`ROLLING-BASELINE .*invalidatedBaseline=${base} headTree=[0-9a-f]+ diagnostics=1`, 'u'));
});

test('a clean package HEAD is green without historical baseline rows', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const checkpoint = join(state, 'rolling-head');
  const base = await commit('packages/leaf/src/index.ts', 'export const value = 2;');
  await writeFile(checkpoint, base);
  const head = await commit('packages/leaf/src/index.ts', 'export const value = 3;');
  const sides = [];
  const options = {
    repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, log: () => {},
    remote: async (_tree, _dirs, side) => {
      sides.push(side);
      return new Map([['packages/leaf', []]]);
    },
  };
  const result = await rollingHeadTypecheckPass(options);
  assert.deepEqual(sides, ['head']);
  assert.deepEqual(result.unavailable, []);
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), /ROLLING-ok .*greenPackages=packages\/leaf/u);
  assert.equal(readFileSync(checkpoint, 'utf8').trim(), head);
  await commit('packages/leaf/src/index.ts', 'export const value = 4;');
  assert.deepEqual((await rollingHeadTypecheckPass(options)).unavailable, []);
  assert.deepEqual(sides, ['head', 'head']);
});

test('a clean app HEAD is green without historical baseline rows', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const scope = 'apps/cli';
  const base = await commit('apps/cli/src/index.ts', 'export const value = 2;');
  await writeFile(join(state, 'rolling-head-apps__cli'), base);
  await commit('apps/cli/src/index.ts', 'export const value = 3;');
  const options = {
    repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, scope, log: () => {},
    remote: async () => new Map([[scope, []]]),
  };
  assert.deepEqual((await rollingHeadTypecheckPass(options)).unavailable, []);
  await commit('apps/cli/src/index.ts', 'export const value = 4;');
  assert.deepEqual((await rollingHeadTypecheckPass(options)).unavailable, []);
  const verdict = readFileSync(join(state, 'verdicts.log'), 'utf8').trimEnd().split('\n').at(-1);
  assert.match(verdict, /ROLLING-ok scope=apps\/cli /u);
});

test('apps/server, apps/cli and apps/ui are selected when the range touches the app or a package it depends on', async t => {
  const { repo, commit } = await workspace(t);
  const appSha = await commit('apps/cli/src/index.ts', 'export const value = 4;\n');
  assert.deepEqual(commitTypecheckApps({ repo, base: `${appSha}^`, tree: appSha }), ['apps/cli']);
  const producerSha = await commit('packages/protocol/src/index.ts', 'export const value = 5;\n');
  assert.deepEqual(commitTypecheckApps({ repo, base: `${producerSha}^`, tree: producerSha }), ['apps/cli'], 'apps/cli depends on @x/protocol');
  const unrelatedSha = await commit('packages/leaf/src/index.ts', 'export const value = 6;\n');
  assert.deepEqual(commitTypecheckApps({ repo, base: `${unrelatedSha}^`, tree: unrelatedSha }), []);
});

test('a rolling app follows a changed producer through a workspace without its own compiler', async t => {
  const { repo, commit, write } = await workspace(t);
  await write('packages/bridge/package.json', JSON.stringify({
    name: '@x/bridge', dependencies: { '@x/leaf': 'workspace:*' },
  }));
  const base = await commit('apps/cli/package.json', JSON.stringify({
    name: '@x/cli', dependencies: { '@x/bridge': 'workspace:*' },
  }));
  const tree = await commit('packages/leaf/src/index.ts', 'export const value = 2;\n');
  assert.deepEqual(commitTypecheckApps({ repo, base, tree }), ['apps/cli']);
  assert.deepEqual(commitTypecheckPackages({ repo, base, tree }).packages, ['packages/leaf']);
});

test('an app reports a new diagnostic when the same commit fixes another error with the same code', async t => {
  const { repo } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-app-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const step = async (label, source) => {
    const lines = source.trim().split('\n');
    const diagnostics = lines.flatMap((line, index) => {
      const match = /\/\/ TS(\d+) (.+)$/u.exec(line);
      return match ? [(index + 1) + ':' + match[1] + ':' + match[2]] : [];
    });
    await writeFile(join(repo, 'apps/cli/src/index.ts'), lines.join('\n') + '\n');
    await writeFile(join(repo, 'apps/cli/errors.txt'), diagnostics.join('\n') + '\n');
    await writeFile(join(repo, '.tree-marker'), label + '\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', label);
    return git('rev-parse', 'HEAD');
  };
  const source = [
    'export const a: number = "a"; // TS2322 old a',
    'export const b: number = "b"; // TS2322 old b',
    'export const c = a.missing; // TS2339 old c',
  ].join('\n');
  const c0 = await step('c0', source);
  const compiled = [];
  const posts = [];
  const options = { repo, env, scope: 'apps/cli', compile: fakeCompiler(compiled), bootstrap: () => {}, remote: null, post: entry => posts.push(entry), boardPaths: [], log: () => {} };
  await rollingHeadTypecheckPass(options);
  assert.equal(posts.length, 0, 'existing app errors are the baseline');
  const shifted = '// A comment moves the existing errors.\n' + source;
  await step('c1', shifted);
  const replaced = shifted.replace('export const b: number = "b"; // TS2322 old b', 'export const b = 0;')
    + '\nexport const d: number = "d"; // TS2322 new d';
  const c2 = await step('c2', replaced);
  await step('c3', '// The new error survives another line shift.\n' + replaced);
  const red = await rollingHeadTypecheckPass(options);
  assert.equal(red.base, c0);
  assert.deepEqual(red.attributions.map(entry => [entry.commit, entry.rows.map(row => row.text)]), [[c2, ['new d']]]);
  assert.equal(posts.length, 1);
  assert.match(posts[0], new RegExp(c2.slice(0, 11)));
  assert.equal(existsSync(join(state, 'rolling-head')), false);
});

// P03-INFRA-SWEEP 2026-11-17: the rolling packages compile held ~16.4 GiB and a core for 38 min on the controller
// (the agent host) while it was at load 1,500. The rolling owner gets its rows from a worker; it never compiles locally.
test('the rolling pass takes its rows from a worker and never compiles on the controller; an unreachable worker is INCOMPLETE', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-remote-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const local = [];
  const requests = [];
  let reachable = true;
  // The worker boundary (SSH transport + the worker's own compile) returns rows per package, or null when it could not.
  const remote = (treeId, dirs) => {
    requests.push({ treeId, dirs });
    return new Map(dirs.map(dir => [dir, reachable ? [{ file: `${dir}/src/index.ts`, line: 1, column: 1, code: 2322, text: 'worker row' }] : null]));
  };
  const options = { repo, env, compile: fakeCompiler(local), bootstrap: () => {}, remote, post: () => {}, boardPaths: [], log: () => {} };
  await commit('packages/leaf/src/index.ts', 'export const value = 2;\n');
  const baseline = await rollingHeadTypecheckPass(options);
  assert.deepEqual(local, [], 'zero controller compiles');
  assert.ok(requests.length >= 1, 'the worker supplied the rows');
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), /ROLLING-BASELINE scope=packages/u);
  assert.equal(existsSync(join(state, 'worktree')), false, 'no controller worktree for a rolling pass');
  void baseline;
  reachable = false;
  await commit('packages/leaf/src/index.ts', 'export const value = 3;\n');
  await rollingHeadTypecheckPass(options);
  assert.deepEqual(local, [], 'an unreachable worker never falls back to a controller compile');
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8').trim().split('\n').at(-1), /ROLLING-INCOMPLETE scope=packages .*failure=head:packages\/leaf:worker-compile-incomplete/u);
});

test('a git index lock left in the warm worktree by a killed check does not stop later passes', async t => {
  const { repo } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-typecheck-lock-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const step = async (label, path) => {
    await writeFile(join(repo, path), `export const value = '${label}';\n`);
    git('add', '-A');
    git('commit', '--quiet', '-m', label);
    return git('rev-parse', 'HEAD');
  };
  const options = { repo, env, compile: fakeCompiler([]), bootstrap: () => {}, remote: null, post: () => {}, boardPaths: [], log: () => {} };
  await step('c0', 'packages/leaf/src/index.ts');
  await rollingHeadTypecheckPass(options);
  // 2026-11-16 ~12:59Z: a check killed inside `git read-tree` left the worktree's index.lock behind, and
  // every later pass exited 2 for hours. Only the worktree-lock holder runs git there, so it is stale.
  const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: join(state, 'worktree'), encoding: 'utf8' }).trim();
  await writeFile(join(gitDir, 'index.lock'), '');
  const c1 = await step('c1', 'packages/leaf/src/index.ts');
  const next = await rollingHeadTypecheckPass(options);
  assert.equal(next.head, c1);
  assert.equal(readFileSync(join(state, 'rolling-head'), 'utf8').trim(), c1);
});

test('a range with no package compiler inputs advances the package verdict without compiling', async t => {
  const { repo, commit } = await workspace(t);
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const head = await commit('apps/cli/src/index.ts', 'export const value = 2;');
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  await writeFile(join(state, 'rolling-head'), base);
  const result = await rollingHeadTypecheckPass({
    repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, remote: null,
    compile: () => assert.fail('an unaffected package was compiled'),
  });
  assert.deepEqual(result.packages, []);
  assert.equal(readFileSync(join(state, 'rolling-head'), 'utf8').trim(), head);
});

test('historical attribution pages only for diagnostics surviving the newest judged revision', async t => {
  const { repo, commit } = await workspace(t);
  const scope = 'apps/cli';
  const file = 'apps/cli/src/index.ts';
  const state = join(repo, '.git', 'typecheck-state');
  const posts = [];
  const options = { repo, scope, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, log: () => {},
    post: entry => posts.push(entry), remote: null, bootstrap: () => {},
    compile: worktree => ({
      ms: 0,
      rows: readFileSync(join(worktree, file), 'utf8').trimEnd().split('\n').flatMap((text, index) =>
        text.startsWith('missing') ? [{ file, line: index + 1, column: 1, code: 2304, text }] : []),
    }),
  };
  await commit(file, 'export {};\n');
  await rollingHeadTypecheckPass(options);
  const culprit = await commit(file, 'missingOne;\nmissingTwo;\n');
  await rollingHeadTypecheckPass({ ...options, attribute: false });
  // This verdict retains one diagnostic, moved by an inserted line.
  const newer = await commit(file, '// additional context\n\nmissingTwo;\n');
  await rollingHeadTypecheckPass({ ...options, attribute: false });
  posts.length = 0;
  const result = await attributeRollingRange(options);
  assert.equal(result.completed, true);
  assert.equal(result.attributions[0].commit, culprit);
  assert.equal(result.attributions[0].rows.length, 2, 'historical evidence is kept');
  assert.equal(posts.length, 1);
  assert.match(posts[0], /missingTwo/u);
  assert.doesNotMatch(posts[0], /missingOne/u);
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), new RegExp(`fixedAt=${newer}.*missingOne`, 'u'));
});

// P03-GATE-TC 2026-11-18: 5f6edbb072d (Protocol TS4104) and e3f191e6bc4 (scm-gitlab TS2322) passed the commit gate and
// broke their package's build for 3-4 h; the rolling HEAD typecheck never follows packages/plugins/* and reached
// Protocol hours later. The gate checks the touched workspaces themselves, plugins included, before the commit lands.
test('the commit gate checks every touched packages/* and packages/plugins/* workspace, without dependents; touched apps go after the commit lands', async t => {
  const { repo, commit } = await workspace(t);
  const plugin = await commit('packages/plugins/codex/src/index.ts', 'export const value = 7;\n');
  assert.deepEqual(commitGateTypecheckPlan({ repo, base: `${plugin}^`, tree: plugin }), { blocking: ['packages/plugins/codex'], detached: [] });
  const producer = await commit('packages/protocol/src/index.ts', 'export const value = 8;\n');
  assert.deepEqual(commitGateTypecheckPlan({ repo, base: `${producer}^`, tree: producer }), { blocking: ['packages/protocol'], detached: [] },
    'dependents (sdk, ui-kit, the codex plugin, apps/cli) stay with the rolling HEAD typecheck');
  const app = await commit('apps/cli/src/index.ts', 'export const value = 9;\n');
  assert.deepEqual(commitGateTypecheckPlan({ repo, base: `${app}^`, tree: app }), { blocking: [], detached: ['apps/cli'] });
  const untyped = await commit('packages/untyped/src/index.ts', 'export const value = 10;\n');
  assert.deepEqual(commitGateTypecheckPlan({ repo, base: `${untyped}^`, tree: untyped }), { blocking: [], detached: [] });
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

test('compiler worktree custody does not block declaration waits or hide a real package writer', async t => {
  const { withWorkspaceBuildResources } =
    await import('../../apps/stack/scripts/utils/proc/workspace_build_admission.mjs');
  const { isWorkspaceBundleLockActive, WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE } = await import('./workspaceBundleLock.mjs');
  const { repo } = await workspace(t);
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  for (const writer of [false, true]) {
    const state = join(repo, writer ? '.writer' : '.rolling');
    const lock = join(state, 'worktree.lock');
    const locks = [{ path: lock }];
    if (writer) locks.push({ path: join(state, 'package.lock') });
    await withWorkspaceBuildResources({ locks, env: {} }, async env => {
      let compiler;
      const { rowsAt } = treeTypechecker({ repo, state, env, log: () => {}, bootstrap: () => {},
        compile(worktree, dir, childEnv) {
          compiler = childEnv;
          return fakeCompiler([])(worktree, dir);
        } });
      assert.deepEqual(rowsAt(tree, ['packages/leaf'], 'head').get('packages/leaf'), []);
      const output = join(state, 'shared-output.lock');
      const waiting = Promise.withResolvers();
      const stderr = t.mock.method(console, 'error', message => {
        if (String(message).includes(output)) waiting.resolve();
      });
      let declaration;
      await withWorkspaceBundleLock(async () => {
        declaration = withWorkspaceBuildResources({ locks: [{ path: output }], env: compiler,
          admittedResourceWait: true, signal: t.signal }, (_, { waited }) => waited);
        await Promise.race([waiting.promise, declaration.catch(() => {})]);
        assert.ok(isWorkspaceBundleLockActive(lock), 'the parent still excludes another worktree user');
      }, { lockPath: output });
      stderr.mock.restore();
      if (writer) await assert.rejects(declaration, { code: WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE });
      else assert.equal(await declaration, true, 'the compiler resumes when the shared output becomes available');
    });
  }
});

test('only an explicitly mounted compiler capture inherits the borrowed publication', async t => {
  const { repo } = await workspace(t);
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const env = { ...process.env, HAPPIER_STACK_REPO_DIR: repo, HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR: repo,
    HAPPIER_ROUTED_VALIDATION_BORROWED: '1', HAPPIER_STACK_SKIP_REFRESH_DEPS: '1' };
  for (const capturedWorktree of [undefined, repo]) {
    const state = join(repo, capturedWorktree ? '.capture' : '.private');
    const checker = treeTypechecker({ repo, state, env, capturedWorktree, log: () => {}, bootstrap: () => {},
      compile(worktree, dir, childEnv) {
        assert.equal(childEnv.HAPPIER_STACK_REPO_DIR, worktree);
        assert.equal(childEnv.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR, capturedWorktree);
        assert.equal(childEnv.HAPPIER_ROUTED_VALIDATION_BORROWED, capturedWorktree ? '1' : undefined);
        assert.equal(childEnv.HAPPIER_STACK_SKIP_REFRESH_DEPS, '1');
        return fakeCompiler([])(worktree, dir);
      } });
    assert.deepEqual(checker.rowsAt(tree, ['packages/leaf'], 'head').get('packages/leaf'), []);
  }
});

test('dependencies are prepared once per dependency generation, outside the compile', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-commit-typecheck-deps-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  const installs = [];
  const bootstrap = () => { installs.push(readFileSync(join(state, 'worktree', 'packages/leaf/package.json'), 'utf8')); execFileSync('mkdir', ['-p', join(state, 'worktree', 'node_modules')]); };
  const compiled = [];
  const options = { repo, state, env: process.env, log: () => {}, compile: fakeCompiler(compiled), bootstrap };
  const first = await commit('packages/leaf/src/index.ts', 'export const value = 101;\n');
  const prepare = treeDependencyPreparer(options);
  const tree = rev => git('rev-parse', `${rev}^{tree}`);
  assert.equal(prepare(tree(first)), true, 'a new generation installs');
  assert.equal(prepare(tree(first)), false, 'the same generation does not');
  const sourceOnly = await commit('packages/leaf/src/index.ts', 'export const value = 102;\n');
  assert.equal(prepare(tree(sourceOnly)), false, 'a source change is the same dependency generation');
  const { rowsAt } = treeTypechecker(options);
  rowsAt(tree(sourceOnly), ['packages/leaf'], 'head');
  assert.equal(installs.length, 1, 'the compile step never installs a prepared generation');
  const manifest = await commit('packages/leaf/package.json', JSON.stringify({ name: '@x/leaf', scripts: { typecheck: 'tsc' }, version: '2.0.0' }));
  assert.equal(prepare(tree(manifest)), true, 'a manifest change is a new generation');
  assert.equal(installs.length, 2);

  const schema = await commit('apps/server/prisma/schema.prisma', 'model BillingRevenueEntry {}\n');
  assert.equal(prepare(tree(schema)), true, 'a schema-only change refreshes the generated Prisma declarations');
  assert.equal(prepare(tree(schema)), false, 'the same prepared schema is reused');
  assert.equal(prepare(tree(manifest)), true, 'moving back restores the predecessor Prisma declarations');
});

function prepareWorkerFixture(repo, state) {
  const worktree = join(state, 'worktree');
  execFileSync('git', ['init', '--quiet', '--bare', repo]);
  const tree = execFileSync('git', ['--git-dir', repo, 'mktree'], { input: '', encoding: 'utf8' }).trim();
  const revision = execFileSync('git', ['--git-dir', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    'commit-tree', tree, '-m', 'fixture'], { encoding: 'utf8' }).trim();
  treeDependencyPreparer({ repo, state, worktreeRev: revision, bootstrap: () => fs.mkdirSync(join(worktree, 'node_modules')) })(tree);
  return { tree, worktree };
}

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

test('warm exact-tree compilation pins declaration imports to the selected tree', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-commit-typecheck-pin-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const input = 'packages/leaf/src/toolingInput.mjs';
  const first = await commit(input, "export default 'old';\n");
  const pinModule = new URL('../../apps/stack/bin/localToolingPackagePin.mjs', import.meta.url).href;
  const observed = [];
  const env = { ...process.env, HAPPIER_STACK_TOOLING_PACKAGES: 'pinned' };
  const { rowsAt } = treeTypechecker({ repo, state, env, log: () => {}, bootstrap: () => {},
    compile: worktree => {
      const pinned = execFileSync(process.execPath, ['--input-type=module', '-e', `
        const { registerToolingPackagePin } = await import(process.argv[1]);
        registerToolingPackagePin({ repoDir: process.cwd() });
        console.log((await import(process.argv[2])).default);
      `, pinModule, pathToFileURL(join(worktree, input)).href], { cwd: worktree, env, encoding: 'utf8' }).trim();
      observed.push(pinned);
      return { rows: [], ms: 0 };
    },
  });
  rowsAt(git(repo, 'rev-parse', `${first}^{tree}`), ['packages/leaf'], 'base');

  // A packet can supply a tree before it has a commit.
  await writeFile(join(repo, input), "export default 'selected';\n");
  git(repo, 'add', '--', input);
  const candidate = git(repo, 'write-tree');
  rowsAt(candidate, ['packages/leaf'], 'head');
  assert.deepEqual(observed, ['old', 'selected']);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), first);
});

// Exact-tree worktrees do not inherit the normal command replica's ignored source inputs.
// The compiler boundary imports the real generated module; no TypeScript compiler is needed.
test('each selected tree prepares its own embedded policy before declaration imports', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-commit-typecheck-policy-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  const generator = 'packages/protocol/scripts/generate-embedded-feature-policies.mjs';
  const generated = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';
  const write = async (path, content) => {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  };
  await write(generator, readFileSync(new URL('../../packages/protocol/scripts/generate-embedded-feature-policies.mjs', import.meta.url)));
  await write('.gitignore', `${generated}\nnode_modules/\n`);
  await write('.github/feature-policy/preview.json', JSON.stringify({ buildPolicy: { allow: ['first-policy'] } }));
  await write('.github/feature-policy/production.json', JSON.stringify({ buildPolicy: { deny: ['production-policy'] } }));
  const env = { ...process.env, HAPPIER_REQUIRE_FEATURE_POLICY: '1', HAPPIER_EMBEDDED_POLICY_ENV: 'preview' };
  const policyAt = worktree => JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e',
    'const module = await import(process.argv[1]); process.stdout.write(JSON.stringify(module.EMBEDDED_FEATURE_BUILD_POLICY_RAW));',
    pathToFileURL(join(worktree, generated)).href], { cwd: worktree, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  // Known-good source generation/import proves that a missing-input RED is not fixture setup.
  execFileSync(process.execPath, [join(repo, generator)], { cwd: repo, env });
  assert.equal(policyAt(repo).preview.allowRaw, 'first-policy');
  const first = await commit('packages/sdk/src/index.ts', 'export const value = 2;\n');
  let installs = 0;
  const observed = [];
  const messages = [];
  const { rowsAt } = treeTypechecker({ repo, state, env, log: message => messages.push(message),
    bootstrap: () => { installs += 1; execFileSync(process.execPath, ['-e', 'require("node:fs").mkdirSync("node_modules")'], { cwd: join(state, 'worktree') }); },
    // The compiler process boundary reads the source input that declaration preparation imports.
    compile: (worktree, dir) => { observed.push({ dir, policy: policyAt(worktree) }); return { rows: [], ms: 0 }; },
  });
  const tree = rev => git('rev-parse', `${rev}^{tree}`);
  rowsAt(tree(first), ['packages/sdk'], 'base');
  assert.equal(observed[0].policy.preview.allowRaw, 'first-policy');
  const second = await commit('.github/feature-policy/preview.json', JSON.stringify({ buildPolicy: { allow: ['second-policy'] } }));
  rowsAt(tree(second), ['apps/cli'], 'head');
  assert.equal(observed[1].policy.preview.allowRaw, 'second-policy', 'a policy-only tree move replaces the previous ignored input');
  assert.equal(observed[1].policy.production.denyRaw, 'production-policy');
  assert.equal(installs, 1, 'source policy preparation does not reinstall unchanged dependencies');
  const malformed = await commit('.github/feature-policy/preview.json', '{');
  assert.equal(rowsAt(tree(malformed), ['packages/sdk'], 'invalid').get('packages/sdk'), null);
  assert.ok(messages.some(line => line.includes('incomplete generated-input-preparation')));
  assert.equal(observed.length, 2, 'failed generation never reaches the compiler');
});

test('rolling includes changed plugins and checks the newest tree of a green range once', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-plugin-head-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const file = 'packages/plugins/codex/src/index.ts';
  const requests = [];
  const remote = (tree, dirs) => {
    requests.push([tree, dirs]);
    return new Map(dirs.map(dir => [dir, []]));
  };
  const options = { repo, env, remote, log: () => {}, post: () => assert.fail('green range posted an alert') };
  await commit('README.md', 'The initial rolling checkpoint.\n');
  await rollingHeadTypecheckPass(options);
  requests.length = 0;
  await commit(file, 'export const value = 21;');
  await commit(file, 'export const value = 22;');
  const head = await commit(file, 'export const value = 23;');
  const result = await rollingHeadTypecheckPass(options);
  assert.deepEqual(requests, [[git('rev-parse', `${head}^{tree}`), ['packages/plugins/codex', 'apps/desktop']]]);
  assert.deepEqual(result.unavailable, []);
  assert.deepEqual(result.attributions, []);
});

test('a clean newest HEAD judges a newly selected plugin without compiling historical baseline rows', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const base = await commit('README.md', 'previous checkpoint without the plugin rows');
  await writeFile(join(state, 'rolling-head'), base);
  await commit('packages/plugins/codex/src/index.ts', 'export const value = 2;');
  const head = await commit('packages/plugins/codex/src/index.ts', 'export const value = 3;');
  const headTree = execFileSync('git', ['rev-parse', `${head}^{tree}`], { cwd: repo, encoding: 'utf8' }).trim();
  const compiled = [];
  const remote = (tree, dirs) => {
    compiled.push(tree);
    return new Map(dirs.map(dir => [dir, []]));
  };
  const result = await rollingHeadTypecheckPass({ repo, env, remote, attribute: false, log: () => {} });
  assert.deepEqual(compiled, [headTree]);
  assert.deepEqual(result.failures, []);
  assert.equal(await readFile(join(state, 'rolling-head'), 'utf8'), head);
  assert.match(await readFile(join(state, 'verdicts.log'), 'utf8'), /ROLLING-ok.*greenPackages=packages\/plugins\/codex,apps\/desktop/u);
});

test('a partial packages verdict retries gaps and checks only new source at a newer HEAD', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const base = await commit('README.md', 'last complete checkpoint');
  await writeFile(join(state, 'rolling-head'), base);
  await commit('packages/leaf/src/index.ts', 'export const value = 2;');
  const partial = await commit('packages/sdk/src/index.ts', 'export const value = 3;');
  const calls = [];
  const remote = (_tree, dirs) => {
    calls.push(dirs);
    return new Map(dirs.map(dir => [dir, dir === 'packages/sdk' && calls.length === 1 ? null : []]));
  };
  const options = { repo, env, remote, attribute: false, log: () => {} };
  const first = await rollingHeadTypecheckPass(options);
  assert.deepEqual(first.unavailable, ['packages/sdk']);
  assert.equal(first.head, partial);
  assert.equal(await readFile(join(state, 'rolling-head'), 'utf8'), base);

  const head = await commit('packages/ui-kit/src/index.ts', 'export const value = 4;');
  await rollingHeadTypecheckPass(options);
  assert.deepEqual(calls, [
    ['packages/leaf', 'packages/sdk', 'packages/ui-kit'],
    ['packages/sdk', 'packages/ui-kit'],
  ]);
  assert.equal(await readFile(join(state, 'rolling-head'), 'utf8'), head);
});

test('a red workspace with no cached green stays red after the freshness checkpoint advances', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const file = 'packages/leaf/src/index.ts';
  const base = await commit(file, 'export const value = 2;');
  await writeFile(join(state, 'rolling-head'), base);
  const red = await commit(file, 'export const value: string = 3;');
  const options = { repo, env, attribute: false, post: () => {}, log: () => {},
    remote: (_tree, dirs) => new Map(dirs.map(dir => [dir, [{ file, line: 1, column: 14, code: 2322, text: 'number is not a string' }]])),
  };
  await rollingHeadTypecheckPass(options);
  const head = await commit(file, 'export const value: string = 4;');
  await rollingHeadTypecheckPass(options);
  assert.equal(await readFile(join(state, 'rolling-head'), 'utf8'), head);
  const verdicts = await readFile(join(state, 'verdicts.log'), 'utf8');
  assert.match(verdicts, new RegExp(`ROLLING-RED scope=packages base=${red} head=${head}.*greenPackages=-`, 'u'));
  const pending = JSON.parse(await readFile(join(state, 'attribution-pending-packages.json'), 'utf8'));
  assert.deepEqual(pending, [{ base, head: red, packages: ['packages/leaf'] }]);
});

test('rolling Action drift reports the generator and the first closure touch in its window', {
  skip: process.platform === 'win32',
}, async t => {
  const { repo, commit } = await workspace(t);
  const base = await commit('packages/plugin-sdk/package.json', '{"name":"@x/plugin-sdk","dependencies":{"@x/protocol":"workspace:*","@x/leaf":"workspace:*"}}');
  const unrelated = await commit('apps/desktop/src/index.ts', 'export const value = 2;');
  const firstTouch = await commit('packages/leaf/src/index.ts', 'export const value = 2;');
  const culprit = await commit('packages/protocol/src/index.ts', 'export const value = 2;');
  const head = await commit('apps/desktop/src/index.ts', 'export const value = 3;');
  const state = join(repo, '.git/typecheck-state');
  const runner = join(repo, 'scripts/workspaces/runCommitPostChecks.sh');
  const output = 'packages/plugin-sdk/src/actions/dtos/pluginActionDtoSupport.generated.ts';
  await mkdir(state);
  await mkdir(dirname(runner), { recursive: true });
  await writeFile(runner, [
    'case "$2" in',
    `${culprit}|${head})`,
    `  printf 'HAPPIER_POST_COMMIT_FAILURE\\tEntry load (plugin-sdk-action-type-map)\\t%s\\t%s\\n' ${output} ${output}`,
    '  exit 10;;',
    'esac',
  ].join('\n'));
  const posts = [];
  const run = () => rollingBroadReport({ repo, recorded: base, head,
    env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, post: entry => posts.push(entry) });
  assert.equal(await run(), 10);
  assert.equal(posts.length, 1);
  assert.ok(posts[0].includes(`First Action generator input change in this window was \`${firstTouch}\``));
  assert.ok(posts[0].includes('pnpm --filter @happier-dev/plugin-sdk generate:action-type-map'));
  assert.ok(posts[0].includes(`The exact commit ${culprit} adds`));
  assert.ok(!posts[0].includes(unrelated));

  // If historical replay cannot attribute the drift, preserve the current RED
  // with the repair command and the independently known first input touch.
  await writeFile(runner, [
    `if [ "$2" != ${head} ]; then exit 75; fi`,
    `printf 'HAPPIER_POST_COMMIT_FAILURE\\tgenerated output freshness\\t%s\\t%s\\n' ${output} ${output}`,
    'exit 10',
  ].join('\n'));
  posts.length = 0;
  assert.equal(await run(), 10);
  assert.equal(posts.length, 1);
  assert.ok(posts[0].includes('could not establish the introducing commit'));
  assert.ok(posts[0].includes(`First Action generator input change in this window was \`${firstTouch}\``));
  assert.ok(posts[0].includes('pnpm --filter @happier-dev/plugin-sdk generate:action-type-map'));
});

test('rolling website output drift reports its writer and earliest input change', { skip: process.platform === 'win32' }, async t => {
  const { repo, commit } = await workspace(t);
  const base = await commit('apps/website/package.json', '{"name":"@happier-dev/website"}');
  const unrelated = await commit('apps/desktop/src/index.ts', 'export const value = 2;');
  const first = await commit('apps/website/scripts/writeChangedFile.mjs', 'export const value = 3;');
  const output = 'apps/website/src/r11/generated/actions-catalog.js';
  const head = await commit(output, 'export const value = 4;');
  const state = join(repo, '.git/typecheck-state');
  const runner = join(repo, 'scripts/workspaces/runCommitPostChecks.sh');
  await mkdir(state);
  await mkdir(dirname(runner), { recursive: true });
  await writeFile(runner, [
    `if [ "$2" != ${head} ]; then exit 75; fi`,
    `printf 'HAPPIER_POST_COMMIT_FAILURE\\tgenerated output freshness\\t%s\\t%s\\n' ${output} ${output}`,
    'exit 10',
  ].join('\n'));
  const posts = [];
  assert.equal(await rollingBroadReport({ repo, recorded: base, head,
    env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, post: entry => posts.push(entry) }), 10);
  assert.equal(posts.length, 1);
  assert.ok(posts[0].includes('pnpm --filter @happier-dev/website generate:actions'), posts[0]);
  assert.ok(posts[0].includes(`First generator input change in this window was \`${first}\``), posts[0]);
  assert.ok(!posts[0].includes(unrelated));
});

test('a broad HEAD RED survives a historical attribution refusal', { skip: process.platform === 'win32' }, async t => {
  const { repo, commit } = await workspace(t);
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const file = 'packages/plugins/codex/src/index.ts';
  const probe = await commit(file, 'export const value = 21;');
  const head = await commit(file, 'export const value = 22;');
  const state = join(repo, '.git/typecheck-state');
  const runner = join(repo, 'scripts/workspaces/runCommitPostChecks.sh');
  await mkdir(state);
  await mkdir(dirname(runner), { recursive: true });
  await writeFile(runner, `if [ "$2" = ${head} ]; then
  printf 'HAPPIER_POST_COMMIT_FAILURE\\tFixture check\\t%s\\tdrift\\n' ${file}
  exit 10
fi
cat "${join(state, 'rolling-head-broad')}" > probe-checkpoint 2>/dev/null
exit 75
`);
  const posts = [];
  const status = await rollingBroadReport({
    repo, recorded: base, head, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state },
    post: entry => posts.push(entry), log: () => {},
  });
  assert.equal(status, 10);
  assert.equal(readFileSync(join(state, 'rolling-head-broad'), 'utf8').trim(), head);
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), new RegExp(`BROAD-PROBE-incomplete commit=${probe} exit=75`, 'u'));
  assert.equal(readFileSync(join(repo, 'probe-checkpoint'), 'utf8').trim(), head);
  assert.equal(posts.length, 1);
  assert.match(posts[0], /Fixture check failed.*could not establish the introducing commit/u);
});

test('a broad rolling failure bisects the range and verifies the introducing commit against its parent', { skip: process.platform === 'win32' }, async t => {
  const { repo, commit } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const base = git('rev-parse', 'HEAD');
  const file = 'packages/leaf/src/index.ts';
  const green = await commit(file, 'export const value = 21;');
  const firstRed = await commit(file, 'export const value = 22;');
  await commit(file, 'export const value = 23;');
  const head = await commit(file, 'export const value = 24;');
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const runner = join(repo, 'scripts/workspaces/runCommitPostChecks.sh');
  await mkdir(dirname(runner), { recursive: true });
  await writeFile(runner, `printf "%s %s\\n" "$1" "$2" >> replayed
if [ "$2" = "${green}" ]; then exit 0; fi
printf "HAPPIER_POST_COMMIT_FAILURE\\tExport scan\\t${file}\\tmissingExport\\n"
exit 10
`);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const posts = [];
  assert.equal(await rollingBroadReport({ repo, env, recorded: base, head, post: text => posts.push(text) }), 10);
  assert.deepEqual(readFileSync(join(repo, 'replayed'), 'utf8').trim().split('\n'),
    [`${base} ${head}`, `${base} ${firstRed}`, `${base} ${green}`, `${green} ${firstRed}`]);
  assert.equal(posts.length, 1);
  assert.ok(posts[0].includes(`exact commit ${firstRed} adds`));
  assert.equal(readFileSync(join(state, 'rolling-head-broad'), 'utf8'), head);
});

test('S1b rolling CLI honors the worker ranking while a different scope is active', async t => {
  const { repo } = await workspace(t);
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-placement-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const activeWorkers = new Map();
  const uiStarted = Promise.withResolvers();
  const finishUi = Promise.withResolvers();
  const cliStarted = Promise.withResolvers();
  const finishCli = Promise.withResolvers();
  const dispatched = [];
  let ranked = ['nl1', 'windows2-linux'];
  const transport = {
    selectWorker: eligible => ranked.find(worker => eligible.includes(worker)),
    ssh: worker => ({ alias: worker, config: '/dev/null' }),
    push: () => ({ status: 0 }),
    listRefs: () => '',
    async dispatch(worker, args) {
      const scope = args.find(arg => arg.startsWith('--scope=')).slice(8);
      dispatched.push([scope, worker]);
      if (scope === 'apps/ui') {
        uiStarted.resolve();
        await finishUi.promise;
      } else if (scope === 'apps/cli' && worker === 'windows2-linux' && ranked[0] === 'mac-host') {
        cliStarted.resolve();
        await finishCli.promise;
      }
      const dir = args.find(arg => arg.startsWith('--packages=')).slice(11);
      return { status: 0, stdout: `HAPPIER_ROLLING_ROWS ${JSON.stringify({ [tree]: { [dir]: [] } })}\n` };
    },
  };
  const run = (scope, dir = scope) => workerTreeRows({
    repo, state, scope, workers: ['nl1', 'windows2-linux', 'mac-host'], transport, activeWorkers, log: () => {},
  })(tree, [dir], 'head');
  const ui = run('apps/ui');
  let cli;
  try {
    await uiStarted.promise;
    assert.deepEqual((await run('apps/cli')).get('apps/cli'), []);
    assert.deepEqual(dispatched, [['apps/ui', 'nl1'], ['apps/cli', 'nl1']]);
    ranked = ['mac-host', 'windows2-linux', 'nl1'];
    cli = run('apps/cli');
    const outcome = await Promise.race([cliStarted.promise.then(() => 'running'), cli.then(() => 'finished')]);
    assert.equal(outcome, 'running', 'CLI must select the other Linux worker, even with Darwin ranked first');
    ranked = ['windows2-linux'];
    const packages = await run('packages', 'packages/protocol');
    assert.deepEqual(packages.get('packages/protocol'), []);
    assert.deepEqual(dispatched, [['apps/ui', 'nl1'], ['apps/cli', 'nl1'], ['apps/cli', 'windows2-linux'],
      ['packages', 'windows2-linux']]);
  } finally {
    finishUi.resolve();
    finishCli.resolve();
    assert.deepEqual((await ui).get('apps/ui'), []);
    if (cli) assert.deepEqual((await cli).get('apps/cli'), []);
  }
  assert.deepEqual((await run('packages', 'packages/protocol')).get('packages/protocol'), []);
});

test('different compiler scopes keep separate worktree locks for rolling and replay', async t => {
  const state = await mkdtemp(join(tmpdir(), 'happier-worker-scope-slots-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const { workerRowsWorktreeState } = await import('./commitPackageTypecheck.mjs');
  for (const lane of ['', 'replay']) {
    const lock = scope => join(workerRowsWorktreeState(state, lane, scope), 'worktree.lock');
    await mkdir(dirname(lock('apps/cli')), { recursive: true });
    await mkdir(dirname(lock('apps/server')), { recursive: true });
    await withWorkspaceBundleLock(async () => {
      await assert.rejects(withWorkspaceBundleLock(() => assert.fail('same scope ran concurrently'), {
        lockPath: lock('apps/cli'), wait: false,
      }), { code: 'EWORKSPACEBUNDLELOCKBUSY' });
      await withWorkspaceBundleLock(() => {}, { lockPath: lock('apps/server'), wait: false });
    }, { lockPath: lock('apps/cli') });
  }
});

test('rolling scopes use executor ranking rather than dedicated hosts', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-placement-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  await commit('apps/cli/src/index.ts', 'export const value = 2;');
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const workers = ['mac-host', 'linux1', 'nl1', 'nl3'];
  const dispatched = [];
  const transport = {
    selectWorker: eligible => ['nl3', 'mac-host', 'linux1', 'nl1'].find(worker => eligible.includes(worker)),
    ssh: worker => ({ alias: worker, config: '/dev/null' }),
    push: () => ({ status: 0 }),
    listRefs: () => '',
    dispatch: (worker, args) => {
      const scope = args.find(arg => arg.startsWith('--scope=')).slice(8);
      const dir = args.find(arg => arg.startsWith('--packages=')).slice(11);
      dispatched.push([scope, worker]);
      if (worker === 'nl3') return { status: 75, stdout: '' };
      return { status: 0, stdout: `HAPPIER_ROLLING_ROWS ${JSON.stringify({ [tree]: { [dir]: [] } })}\n` };
    },
  };
  const scopes = ['apps/ui', 'apps/cli', 'apps/server', 'packages'];
  for (const scope of scopes) {
    const dir = scope === 'packages' ? 'packages/protocol' : scope;
    const remote = workerTreeRows({ repo, state, scope, workers, transport, log: () => {} });
    const rows = await remote(tree, [dir], 'head');
    assert.deepEqual(rows.get(dir), []);
  }
  assert.deepEqual(dispatched, scopes.flatMap(scope => [[scope, 'nl3'], [scope, 'mac-host']]));
});

test('rolling transport failures try the next executor-ranked worker', async t => {
  const { repo } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-push-fallback-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const workers = ['mac-host', 'linux1', 'nl1', 'nl3'];
  const scope = 'apps/cli';

  async function run(stderr, alternateFails = false) {
    const pushed = [];
    const dispatched = [];
    const logs = [];
    const transport = {
      selectWorker: eligible => ['linux1', 'nl3'].find(worker => eligible.includes(worker)),
      ssh: worker => ({ alias: worker, config: '/dev/null' }),
      listRefs: () => '',
      push: ({ alias }) => {
        pushed.push(alias);
        if (alias === 'linux1') return { status: 255, stderr };
        return alternateFails ? { status: 128, stderr: 'error: failed to push refs' } : { status: 0 };
      },
      dispatch: worker => {
        dispatched.push(worker);
        return { status: 0, stdout: `HAPPIER_ROLLING_ROWS ${JSON.stringify({ [tree]: { [scope]: [] } })}\n` };
      },
    };
    const remote = workerTreeRows({ repo, state, scope, workers, transport, log: line => logs.push(line) });
    return { rows: await remote(tree, [scope], 'head'), pushed, dispatched, logs };
  }

  const timeout = 'Connection to UNKNOWN port 65535 timed out';
  const fallback = await run(timeout);
  assert.deepEqual(fallback.rows.get(scope), []);
  assert.deepEqual(fallback.pushed, ['linux1', 'nl3']);
  assert.deepEqual(fallback.dispatched, ['nl3']);
  assert.ok(fallback.logs.some(line => line.includes(timeout)));
  const exhausted = await run(timeout, true);
  assert.deepEqual(exhausted.pushed, ['linux1', 'nl3']);
  assert.equal(exhausted.rows.failures.get(scope), 'worker-git-push-failed');
  const rejected = await run('remote: write access denied');
  assert.deepEqual(rejected.pushed, ['linux1', 'nl3']);
  assert.deepEqual(rejected.rows.get(scope), []);
});

test('a manual replay skips rolling worker commits whose trees are missing locally', async t => {
  const { repo, commit } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const fallback = git('rev-parse', 'HEAD');
  await commit('apps/ui/src/index.ts', 'export const value = 2;\n');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const missingTree = execFileSync('git', ['hash-object', '-t', 'tree', '--stdin'], {
    cwd: repo, encoding: 'utf8', input: Buffer.concat([
      Buffer.from('100644 unavailable\0'), Buffer.from(tree, 'hex'),
    ]),
  }).trim();
  const broken = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
    cwd: repo, encoding: 'utf8',
    input: `tree ${missingTree}\nauthor Test <test@example.invalid> 1 +0000\ncommitter Test <test@example.invalid> 1 +0000\n\nrolling hint\n`,
  }).trim();
  assert.equal(git('cat-file', '-t', broken), 'commit');
  assert.notEqual(spawnSync('git', ['cat-file', '-e', `${broken}^{tree}`], { cwd: repo }).status, 0);

  const state = join(repo, 'state');
  await mkdir(state);
  await writeFile(join(state, 'worker-nl1-rolling-replay-ui.tip'), broken);
  const scope = 'apps/ui';
  const pushed = [];
  const transport = {
    ssh: alias => ({ alias, config: '/dev/null' }),
    listRefs: () => `${broken}\trefs/heads/rolling-replay-ui\n${fallback}\trefs/heads/rolling\n`,
    push: (_ssh, revision) => {
      pushed.push(git('rev-parse', `${revision}^`));
      return { status: 0 };
    },
    dispatch: () => ({ status: 0, stdout: `HAPPIER_ROLLING_ROWS ${JSON.stringify({ [tree]: { [scope]: [] } })}\n` }),
  };
  const replay = workerTreeRows({ repo, state, scope, lane: 'replay', workers: ['nl1'], env: {}, transport, log: () => {} });
  const rows = await replay(tree, [scope], 'replay');
  assert.deepEqual(pushed, [fallback]);
  assert.deepEqual(rows.get(scope), []);
});

test('a manual replay does not record a rolling tip for a tree available only through a temporary object store', async t => {
  const { repo } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const objects = join(repo, 'temporary-objects');
  await mkdir(objects);
  const blob = git('rev-parse', 'HEAD:pnpm-workspace.yaml');
  const tree = execFileSync('git', ['hash-object', '-t', 'tree', '-w', '--stdin'], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_OBJECT_DIRECTORY: objects },
    input: Buffer.concat([Buffer.from('100644 pnpm-workspace.yaml\0'), Buffer.from(blob, 'hex')]),
  }).trim();
  assert.notEqual(spawnSync('git', ['cat-file', '-e', tree], { cwd: repo }).status, 0);

  const state = join(repo, 'state');
  await mkdir(state);
  const scope = 'apps/ui';
  const pushed = [];
  const transport = {
    ssh: alias => ({ alias, config: '/dev/null' }),
    listRefs: () => '',
    push: (_ssh, revision) => {
      pushed.push(git('rev-parse', `${revision}^{tree}`));
      return { status: 0 };
    },
    dispatch: () => ({ status: 0, stdout: `HAPPIER_ROLLING_ROWS ${JSON.stringify({ [tree]: { [scope]: [] } })}\n` }),
  };
  const replay = workerTreeRows({ repo, state, scope, lane: 'replay', workers: ['nl1'], env: {}, transport, log: () => {} });
  const previousAlternates = process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  try {
    process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects;
    const rows = await replay(tree, [scope], 'replay');
    assert.deepEqual(rows.get(scope), []);
  } finally {
    if (previousAlternates === undefined) delete process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
    else process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = previousAlternates;
  }
  assert.deepEqual(pushed, [tree]);
  assert.equal(existsSync(join(state, 'worker-nl1-rolling-replay-ui.tip')), false);
});

test('a manual replay changes workers only for a refused connection before compiler dispatch', async t => {
  const { repo } = await workspace(t);
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const state = join(repo, 'state');
  await mkdir(state);
  const scope = 'apps/ui';
  const reset = 'kex_exchange_identification: read: Connection reset by peer\r\n';
  const closed = 'Connection closed by 192.0.2.1 port 22';
  const run = async (before, after) => {
    const pushed = [];
    const dispatched = [];
    const transport = {
      ssh: alias => ({ alias, config: '/dev/null' }),
      listRefs: () => '',
      push: ({ alias }) => {
        pushed.push(alias);
        return alias === 'mac-host' && before ? before : { status: 0 };
      },
      dispatch: worker => {
        dispatched.push(worker);
        return after ?? { status: 0, stdout: `HAPPIER_ROLLING_ROWS ${JSON.stringify({ [tree]: { [scope]: [] } })}\n` };
      },
    };
    const replay = workerTreeRows({ repo, state, scope, lane: 'replay', workers: ['mac-host', 'nl3'],
      env: {}, transport, log: () => {} });
    const rows = await replay(tree, [scope], 'replay');
    return { pushed, dispatched, result: rows.get(scope) ?? rows.failures.get(scope) };
  };
  for (const refusal of [{ status: 255, stderr: reset }, { status: 128, stderr: closed + '\nfatal: Could not read from remote repository.' }]) {
    assert.deepEqual(await run(refusal), { pushed: ['mac-host', 'nl3'], dispatched: ['nl3'], result: [] });
  }
  for (const stderr of ['Permission denied (publickey).', 'remote: write access denied', 'unexpected disconnect']) {
    assert.deepEqual(await run({ status: 255, stderr }), { pushed: ['mac-host'], dispatched: [], result: 'worker-git-push-failed' });
  }
  assert.deepEqual(await run(null, { status: 255, stderr: reset }), {
    pushed: ['mac-host'], dispatched: ['mac-host'], result: 'worker-no-rows',
  });
});

for (const [failure, refused] of [
  ['SIGPIPE drops the row envelope', { status: 141, signal: null, stdout: '' }],
  ['the warm compiler worktree wait stalls', { status: 0, stdout: '',
    failure: { code: 'worker-progress-stalled', message: 'waiting for the rolling worktree' } }],
]) {
  test(`a rolling attempt uses another worker after ${failure}`, async t => {
    const { repo, commit } = await workspace(t);
    const state = await mkdtemp(join(tmpdir(), 'happier-commit-gate-fallback-'));
    t.after(() => rm(state, { recursive: true, force: true }));
    await commit('apps/cli/src/index.ts', 'export const value = 41;\n');
    const dispatched = [];
    // The SSH/process boundary: tree push and the routed worker command.
    const transport = {
      ssh: worker => ({ alias: worker, config: '/dev/null' }),
      push: () => ({ status: 0, stderr: '' }),
      listRefs: () => '',
      dispatch: (worker, args) => {
        dispatched.push(worker);
        if (worker === 'nl3') return refused;
        const tree = args.find(arg => arg.startsWith('--tree=')).slice(7);
        return { status: 0, signal: null, stdout: `HAPPIER_ROLLING_ROWS ${JSON.stringify({ [tree]: { 'apps/cli': [] } })}\n` };
      },
    };
    const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
    const scope = 'apps/cli';
    const remote = workerTreeRows({ repo, state, env, scope, workers: ['nl3', 'nl1'], transport, log: () => {} });
    await rollingHeadTypecheckPass({ repo, env, scope, remote, log: () => {} });
    assert.deepEqual(dispatched, ['nl3', 'nl1']);
    assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), /ROLLING-BASELINE .*diagnostics=0/u);
  });
}

test('an unavailable rolling comparison never reports zero new diagnostics', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-missing-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  await commit('apps/ui/package.json', '{"name":"@x/ui"}');
  const run = remote => rollingHeadTypecheckPass({ repo, env, scope: 'apps/ui', remote, log: () => {} });
  await run(async () => new Map([['apps/ui', []]]));
  await commit('apps/ui/src/index.ts', 'export const value = 2;');
  const missing = await run(async () => new Map([['apps/ui', null]]));
  assert.deepEqual(missing.unavailable, ['apps/ui']);
  const ledger = readFileSync(join(state, 'verdicts.log'), 'utf8');
  assert.match(ledger, /ROLLING-INCOMPLETE scope=apps\/ui .* new=unavailable .*unavailable=apps\/ui/u);
});

test('a rolling worker declaration failure retains its typed stage in the verdict', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-commit-typed-failure-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  await commit('apps/cli/src/index.ts', 'export const value = 41;');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const transport = {
    ssh: worker => ({ alias: worker, config: '/dev/null' }),
    push: () => ({ status: 0 }),
    listRefs: () => '',
    dispatch: (_worker, args) => {
      const tree = args.find(arg => arg.startsWith('--tree=')).slice(7);
      const envelope = { [tree]: { 'apps/cli': { failure: 'declaration-preparation:UNKNOWN', detail: 'tsconfig.test.json: TS2322 worker evidence' } } };
      return { status: 0, stdout: `HAPPIER_ROLLING_ROWS ${JSON.stringify(envelope)}\n` };
    },
  };
  const scope = 'apps/cli';
  const remote = workerTreeRows({ repo, state, env, scope, workers: ['nl1'], transport, log: () => {} });
  await rollingHeadTypecheckPass({ repo, env, scope, remote, log: () => {} });
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'),
    /ROLLING-INCOMPLETE .*failure=head:apps\/cli:declaration-preparation:UNKNOWN stalePackages=apps\/cli.*tsconfig\.test\.json: TS2322 worker evidence/u);
});

async function exactTreeWorkerFixture(t, { verifyCompiler = true, worker = 'test-worker', focusedWorkers = [worker] } = {}) {
  const { repo, commit } = await workspace(t);
  const source = fileURLToPath(new URL('../../', import.meta.url));
  const workerHome = join(repo, 'worker-home');
  const state = join(repo, '.git/typecheck-state');
  const bin = join(repo, 'bin');
  const config = join(repo, 'ssh.conf');
  const mirrorLog = join(repo, 'mirror.log');
  const admissionLog = join(repo, 'worker-admission.log');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  await Promise.all([mkdir(workerHome), mkdir(state), mkdir(bin)]);
  const write = async (name, contents, mode) => {
    const path = join(repo, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents, { mode });
  };
  await write('ssh.conf', '');
  await write('bin/ssh', `#!/bin/sh
while [ "$#" -gt 2 ]; do
  case "$1" in -F|-o) shift 2;; -T) shift;; *) exit 91;; esac
done
[ "$1" = configured-worker ] || exit 90
export HOME=${JSON.stringify(workerHome)}
unset HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED
unset HAPPIER_COMMIT_GATE_ARRIVED_AT HAPPIER_ADMISSION_AUTO_HOST_MEMORY_FLOOR_KIB
cd "$HOME" || exit
exec /bin/bash -c "$2"
`, 0o755);
  await extractWorkerTools(source, repo);
  await cp(join(source, 'scripts/board'), join(repo, 'scripts/board'), { recursive: true });
  await write('scripts/workspaces/commitPackageTypecheck.mjs', readFileSync(join(source, 'scripts/workspaces/commitPackageTypecheck.mjs')));
  await write('scripts/testing/lib/testFileNames.mjs', readFileSync(join(source, 'scripts/testing/lib/testFileNames.mjs')));
  await write('apps/stack/bin/hstack-exec', `#!/bin/sh
if [ -n "\${FIXTURE_REPLAY_LOG-}" ]; then
  case "$1" in
    --select-git-worker|--heavyweight-admission)
      priority=ordinary
      for arg do
        [ "$arg" != -- ] || break
        if [ "$arg" = --queue-first ]; then priority=first; fi
      done
      printf '%s %s %s\\n' "$1" "$priority" "\${HAPPIER_COMMIT_GATE_ARRIVED_AT-}" >> "$FIXTURE_REPLAY_LOG" ;;
  esac
fi
if [ "$1" = --execution-workers-with-memory-floor=gate-entry-loads ]; then
  printf '%s\\0' nl3 configured-worker ${JSON.stringify(config)} ${JSON.stringify(workerHome)} '' 31457280
  exit 0
fi
if [ "$1" = --execution-workers-with-memory-floor=focused-validation ]; then
  for name in ${focusedWorkers.join(' ')}; do
    printf '%s\\0' "$name" configured-worker ${JSON.stringify(config)} ${JSON.stringify(workerHome)} '' 31457280
  done
  exit 0
fi
if [ "$1" = --execution-workers-with-memory-floor=gate-package-typecheck ] || [ "$1" = --execution-workers-with-memory-floor=compilation ]; then
  printf '%s\\0' ${worker} configured-worker ${JSON.stringify(config)} ${JSON.stringify(workerHome)} '' 31457280
  exit 0
fi
case "$1" in
  --execution-workers-with-memory-floor=compilation-*)
    printf '%s\\0' ${worker} configured-worker ${JSON.stringify(config)} ${JSON.stringify(workerHome)} '' 31457280
    exit 0 ;;
  --select-git-worker) printf '%s\\n' ${worker}; exit 0 ;;
esac
if [ "$1" = --heavyweight-admission ]; then
  [ -z "\${HAPPIER_ADMISSION_AUTO_HOST_MEMORY_FLOOR_KIB+x}" ] || exit 93
  case "$2" in --class=dependency-install|--class=gate-package-typecheck|--class=compilation|--class=compilation-ui-tsrs|--class=compilation-ui|--class=compilation-cli|--class=compilation-server|--class=focused-validation) ;; *) exit 94;; esac
  export FIXTURE_WORKER_CLASS="\${2#--class=}"
  printf 'admit %s\\n' "$FIXTURE_WORKER_CLASS" >> ${JSON.stringify(admissionLog)}
  while [ "$1" != -- ]; do shift; done
  shift
  [ "$2" = scripts/workspaces/commitPackageTypecheck.mjs ] || { printf 'unstable admission entry: %s\\n' "$2" >&2; exit 95; }
  exec "$@"
fi
printf 'attempted mirror dispatch\\n' >> ${JSON.stringify(mirrorLog)}
exit 98
`, 0o755);
  await write('apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs', `
import { appendFileSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
appendFileSync(${JSON.stringify(admissionLog)}, 'prepare ' + process.env.FIXTURE_WORKER_CLASS + '\\n');
mkdirSync('node_modules', { recursive: true });
if (!existsSync('node_modules/typescript')) symlinkSync(${JSON.stringify(dirname(createRequire(import.meta.url).resolve('typescript/package.json')))}, 'node_modules/typescript', 'dir');
`);
  // The compiler executable is the external boundary. Its declaration run
  // yields a diagnostic only when checking the committed source.
  await write('scripts/workspaces/runTypeScriptCli.mjs', `
import { readFileSync } from 'node:fs';
const project = process.argv[process.argv.indexOf('-p') + 1];
if (!readFileSync('src/index.ts', 'utf8').includes('= 41')) process.exit(97);
if (project !== 'tsconfig.json') {
  console.log('src/index.ts(1,14): error TS9007: Fixture declaration diagnostic');
  process.exitCode = 2;
}
`);
  await write('packages/protocol/tsconfig.json', JSON.stringify({ compilerOptions: { declaration: true } }));
  git('add', '--', ...GIT_WORKER_TOOL_PATHS);
  git('commit', '--quiet', '-m', 'trusted launch scripts');
  const sha = await commit('packages/protocol/src/index.ts', 'export const value = 41;\n');
  const treeId = git('rev-parse', `${sha}^{tree}`);
  if (!verifyCompiler) return { repo, state, workerHome, bin, sha, treeId, write, git, source, admissionLog };
  await write('packages/protocol/src/index.ts', 'export const value = 99;\n');
  await write('scripts/workspaces/commitPackageTypecheck.mjs', 'process.exit(96);\n');
  const script = `
    import { workerTreeRows } from ${JSON.stringify(new URL('./commitPackageTypecheck.mjs', import.meta.url).href)};
    const rows = await workerTreeRows({ repo: process.cwd(), state: ${JSON.stringify(state)}, lane: 'gate' })(${JSON.stringify(treeId)}, ['packages/protocol'], 'head');
    console.log(JSON.stringify([...rows]));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [['packages/protocol', [{
    file: 'packages/protocol/src/index.ts', line: 1, column: 14, code: 9007, text: 'Fixture declaration diagnostic',
  }]]], result.stderr);
  assert.equal(existsSync(mirrorLog), false);

  return { repo, state, workerHome, bin, sha, treeId, write, git, source, admissionLog, script, result };
}

async function replayWorkerFixture(t) {
  const fixture = await exactTreeWorkerFixture(t, { verifyCompiler: false });
  const { write, git, source } = fixture;
  await write('pnpm-lock.yaml', "lockfileVersion: '9.0'\nimporters: {'.': {}, 'apps/cli': {}, 'packages/leaf': {}}\n");
  git('add', '--', 'pnpm-lock.yaml');
  await write('pnpm-workspace.yaml', 'packages:\n  - apps/cli\n  - packages/leaf\n');
  await write('apps/cli/package.json', JSON.stringify({ name: '@fixture/cli', scripts: {
    'typecheck:source:finite': 'node ../../scripts/workspaces/runTypeScriptCli.mjs -p tsconfig.json',
  } }));
  await write('apps/cli/src/index.ts', 'export const value = 41;');
  await write('scripts/workspaces/runTypeScriptCli.mjs', 'process.exitCode = 0;');
  await write('apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs', `
    import { copyFileSync, mkdirSync, symlinkSync } from 'node:fs';
    mkdirSync('node_modules/.pnpm', { recursive: true });
    copyFileSync('pnpm-lock.yaml', 'node_modules/.pnpm/lock.yaml');
    for (const name of ['yaml', 'typescript', '@typescript', 'tsrs']) {
      symlinkSync(${JSON.stringify(join(source, 'node_modules'))} + '/' + name, 'node_modules/' + name, 'dir');
    }
  `);
  git('commit', '-qam', 'prepare app and package compiler fixture');
  await write('packages/leaf/src/index.ts', 'export const value = 42;');
  git('commit', '-qam', 'change leaf');
  return fixture;
}

test('concurrent manual replays keep each tree reachable until its own dispatch finishes', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, bin, workerHome, git } = await replayWorkerFixture(t);
  const scope = 'apps/cli';
  const firstTree = git('rev-parse', 'HEAD^^{tree}');
  const nextTree = git('rev-parse', 'HEAD^{tree}');
  const workerRepo = join(workerHome, '.happier-stack/cache/commit-typecheck-worker/typecheck-state/repo.git');
  const refs = () => git('--git-dir', workerRepo, 'for-each-ref', '--format=%(refname:short) %(tree)', 'refs/heads');
  const searchPath = process.env.PATH;
  process.env.PATH = `${bin}:${searchPath}`;
  t.after(() => { process.env.PATH = searchPath; });
  const run = (tree, lane = 'replay') => workerTreeRows({ repo, state, scope, lane })(tree, [scope], 'head');

  // Stall the first SSH dispatch after the real push. A second controller
  // can now publish to the same worker before the first opens its worktree.
  const held = Promise.withResolvers();
  const launch = childProcess.spawn;
  let hold = true;
  let disconnect = false;
  const ssh = t.mock.method(childProcess, 'spawn', (file, args, options) => {
    if (file === 'ssh' && args.at(-1).includes('--worker-rows')) {
      if (disconnect) return launch('sh', ['-c', 'exit 255'], options);
      if (hold) {
        hold = false;
        const child = launch('sh', ['-c', 'read -r go && exec ssh "$@"', 'sh', ...args], options);
        held.resolve(child.stdin);
        return child;
      }
    }
    return launch(file, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { ssh.mock.restore(); syncBuiltinESMExports(); });
  const first = run(firstTree);
  const pipe = await Promise.race([held.promise, first.then(() => assert.fail('first replay did not reach SSH dispatch'))]);
  try {
    const active = refs();
    assert.ok(active.endsWith(firstTree), active);
    assert.deepEqual((await run(nextTree)).get(scope), []);
    assert.equal(refs(), active, 'completed replay displaced the live replay');
    disconnect = true;
    assert.equal((await run(nextTree)).failures.get(scope), 'worker-no-rows');
    assert.equal(refs(), active, 'lost SSH dispatch left a ref or retired its peer');
  } finally {
    pipe.write('go\n');
    await first;
  }
  assert.deepEqual((await first).get(scope), []);
  assert.equal(refs(), '');
  disconnect = false;
  assert.deepEqual((await run(nextTree, '')).get(scope), []);
  assert.equal(refs(), `rolling-cli ${nextTree}`);
});

test('manual replay preserves priority and arrival through selection, dependency preparation and each compiler', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, bin, source, admissionLog } = await replayWorkerFixture(t);
  const log = join(state, 'replay.log');
  const entry = join(source, 'scripts/workspaces/commitPackageTypecheck.mjs');
  const replay = (args, name, arrival) => {
    fs.writeFileSync(log, '');
    fs.writeFileSync(admissionLog, '');
    const env = { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}`,
      HAPPIER_COMMIT_TYPECHECK_DIR: join(state, name), FIXTURE_REPLAY_LOG: log };
    if (arrival) env.HAPPIER_COMMIT_GATE_ARRIVED_AT = arrival;
    else delete env.HAPPIER_COMMIT_GATE_ARRIVED_AT;
    const result = spawnSync(process.execPath, [entry, ...args], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return { trace: readFileSync(log, 'utf8').trimEnd().split('\n'), stages: readFileSync(admissionLog, 'utf8').trim().split('\n') };
  };
  const app = replay(['--scope=apps/cli', '--tree=HEAD', '--queue-first'], 'app', '1797334308994');
  const pair = replay(['--base=HEAD^', '--tree=HEAD', '--queue-first'], 'pair', '1797334329238');
  const ordinary = replay(['HEAD'], 'ordinary');
  assert.deepEqual(app.stages, ['admit dependency-install', 'admit compilation-cli']);
  assert.deepEqual(pair.stages, ['admit dependency-install', 'admit compilation', 'admit compilation']);
  assert.deepEqual(ordinary.stages, pair.stages);
  const expected = (run, priority, age) => [`--select-git-worker ${priority} ${age}`,
    ...run.stages.map(() => `--heavyweight-admission ${priority} ${age}`)];
  const fresh = ordinary.trace.at(-1).split(' ')[2];
  assert.ok(Number(fresh) > 0);
  assert.deepEqual([app.trace, pair.trace, ordinary.trace], [
    expected(app, 'first', '1797334308994'), expected(pair, 'first', '1797334329238'), expected(ordinary, 'ordinary', fresh),
  ]);
});

test('an exact-tree worker reads the Git payload even when the source mirror cannot flush', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, workerHome, bin, sha, treeId, write, git, source, admissionLog } = await exactTreeWorkerFixture(t);
  // Keep the authored sources fixed and change their dependency generation between two jobs.
  await write('packages/protocol/src/index.ts', 'export const value = 41;\n');
  await write('packages/protocol/package.json', JSON.stringify({ name: '@x/protocol', version: '2.0.0', scripts: { typecheck: 'tsc' } }));
  git('add', '--', 'packages/protocol');
  git('commit', '--quiet', '-m', 'different dependency generation');
  const nextTree = git('rev-parse', 'HEAD^{tree}');
  await writeFile(admissionLog, '');
  const multiScript = `
    import { workerTreeRows } from ${JSON.stringify(new URL('./commitPackageTypecheck.mjs', import.meta.url).href)};
    const rows = await workerTreeRows({ repo: process.cwd(), state: ${JSON.stringify(state)}, lane: 'gate',
      entry: 'scripts/workspaces/commitPackageTypecheck.mjs' })(${JSON.stringify([treeId, nextTree])},
      ['packages/protocol'], ['base', 'head']);
    console.log(JSON.stringify([...rows].map(([tree, byPackage]) => [tree, byPackage.get('packages/protocol')])));
  `;
  const multi = spawnSync(process.execPath, ['--input-type=module', '-e', multiScript], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(multi.status, 0, multi.stderr);
  assert.deepEqual(JSON.parse(multi.stdout).map(([tree, rows]) => [tree, rows?.map(row => row.code)]),
    [[treeId, [9007]], [nextTree, [9007]]], multi.stderr);
  assert.deepEqual(readFileSync(admissionLog, 'utf8').trim().split('\n'), [
    'admit gate-package-typecheck',
    'admit dependency-install',
    'prepare dependency-install',
    'admit gate-package-typecheck',
  ]);
});

test('an incomplete package retains the declaration producer diagnostic ahead of the consumer summary', async t => {
  const { repo, commit } = await workspace(t);
  const producer = { file: 'packages/protocol/src/index.ts', line: 1, column: 8, code: 4094, text: 'Private property in exported class.' };
  await commit('scripts/workspaces/runTypeScriptCli.mjs', `
    console.error('[typecheck-declaration-failure] ' + JSON.stringify({ diagnostics: [${JSON.stringify(producer)}] }));
    console.log('src/index.ts(1,1): error TS2307: Upstream declaration unavailable.');
    console.error('[typecheck-failure] compiler: exit=2 signal=none reason=compiler-exit project=tsconfig.json');
    console.error('[typecheck-inputs] {"changed":[]}');
    console.error('[typecheck-delta] packages/sdk: 1 diagnostic');
    process.exitCode = 2;
  `);
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const { rowsAt } = treeTypechecker({ repo, state: join(repo, '.git/typecheck-state'),
    capturedWorktree: repo, env: process.env, log: () => {} });
  const rows = await rowsAt(tree, ['packages/sdk'], 'head');
  assert.equal(rows.get('packages/sdk'), null);
  const detail = rows.failureDetails?.get('packages/sdk') ?? '';
  assert.match(detail, /\[typecheck-declaration-failure\]/u);
  assert.ok(detail.includes(JSON.stringify(producer)), detail);
});

test('one out-of-tree diagnostic leaves other package declarations judged', async t => {
  const { repo, commit } = await workspace(t);
  const tsDir = dirname(createRequire(import.meta.url).resolve('typescript/package.json'));
  const protocol = 'packages/protocol';
  const audio = 'packages/leaf';
  await commit(`${audio}/tsconfig.json`, JSON.stringify({ compilerOptions: { declaration: true } }));
  await commit('scripts/workspaces/runTypeScriptCli.mjs', `
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
const project = process.argv[process.argv.indexOf('-p') + 1];
if (project !== 'tsconfig.json' && basename(process.cwd()) === 'leaf') {
  const { compilerOptions } = JSON.parse(readFileSync(project, 'utf8'));
  if (compilerOptions.rootDir !== process.cwd()) {
    console.log(project + '(1,1): error TS5011: The rootDir setting must be explicitly set.');
    process.exitCode = 2;
  }
} else if (project === 'tsconfig.json' && basename(process.cwd()) === 'protocol') {
  console.log(process.cwd() + '/../../../fixture-private-root/packages/external.ts(12,3): error TS6059: External diagnostic');
  process.exitCode = 2;
}
`);
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const worktree = join(repo, 'judged');
  execFileSync('git', ['worktree', 'add', '--quiet', '--detach', worktree, 'HEAD'], { cwd: repo });
  await mkdir(join(worktree, 'node_modules'));
  await symlink(tsDir, join(worktree, 'node_modules/typescript'), 'junction');
  const { rowsAt } = treeTypechecker({ repo, state: join(repo, '.git/typecheck-state', 'fixture'),
    capturedWorktree: worktree, env: process.env, log: () => {} });
  const rows = rowsAt(tree, [protocol, audio], 'head');
  assert.deepEqual([...rows], [[protocol, null], [audio, []]]);
  assert.deepEqual([...rows.failures], [[protocol, 'compiler-diagnostic-outside-repository']]);
  const detail = rows.failureDetails.get(protocol);
  assert.match(detail, /TS6059/u);
  assert.match(detail, /external\.ts:12:3/u);
  assert.doesNotMatch(detail, /fixture-private-root|External diagnostic/u);
});

test('dependency-free archived app workers use prepared compiler admission classes while gates retain their class', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, bin, write, git, admissionLog } = await exactTreeWorkerFixture(t);
  assert.match(readFileSync(admissionLog, 'utf8'), /admit gate-package-typecheck/u);
  // Ship the real selector and its relative module closure. Dependencies exist
  // only in the prepared judged worktree, never in the archived tooling root.
  const source = fileURLToPath(new URL('../../', import.meta.url));
  const { preProcessFile } = createRequire(import.meta.url)('typescript');
  const copied = new Set();
  const copyModule = async path => {
    if (copied.has(path)) return;
    copied.add(path);
    const contents = readFileSync(join(source, path), 'utf8');
    await write(path, contents);
    for (const { fileName } of preProcessFile(contents).importedFiles) {
      if (fileName.startsWith('.') && existsSync(join(source, dirname(path), fileName))) {
        await copyModule(join(dirname(path), fileName));
      }
    }
  };
  await copyModule('scripts/workspaces/resolveTypeScriptCliInvocation.mjs');
  await write('apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs', `
import { symlinkSync } from 'node:fs';
symlinkSync(${JSON.stringify(join(source, 'node_modules'))}, 'node_modules', 'dir');
`);
  git('add', '--', ...copied, 'apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs');
  for (const app of ['ui', 'cli', 'server']) {
    await write(`apps/${app}/package.json`, JSON.stringify({ name: `@fixture/${app}`, scripts: {
      'typecheck:source:finite': 'node ../../scripts/workspaces/runTypeScriptCli.mjs -p tsconfig.json',
    } }));
    await write(`apps/${app}/tsconfig.json`, JSON.stringify({ compilerOptions: { noEmit: true } }));
    await write(`apps/${app}/src/index.ts`, 'export const value = 41;');
  }
  git('add', '--', 'apps', 'scripts/workspaces/resolveTypeScriptCliInvocation.mjs');
  git('commit', '--quiet', '-m', 'app compiler inputs');
  const tree = git('rev-parse', 'HEAD^{tree}');
  await write('apps/ui/src/index.ts', 'export const value = 42;');
  await write('scripts/workspaces/runTypeScriptCli.mjs', `
import { readFileSync } from 'node:fs';
if (!readFileSync('src/index.ts', 'utf8').includes('= 42')) process.exit(97);
`);
  git('commit', '--quiet', '-m', 'change UI source without changing dependencies', '--',
    'apps/ui/src/index.ts', 'scripts/workspaces/runTypeScriptCli.mjs');
  const next = git('rev-parse', 'HEAD^{tree}');
  const trace = join(repo, 'git.trace');
  for (const [scope, compiler, expected, selected = tree] of [
    ['apps/ui', 'tsrs', 'compilation-ui-tsrs'],
    ['apps/ui', 'microsoft', 'compilation-ui', next],
    ['apps/cli', 'tsrs', 'compilation-cli'],
    ['apps/server', 'tsrs', 'compilation-server'],
  ]) {
    await writeFile(admissionLog, '');
    const script = `
      import { workerTreeRows } from ${JSON.stringify(new URL('./commitPackageTypecheck.mjs', import.meta.url).href)};
      const rows = await workerTreeRows({ repo: process.cwd(), state: ${JSON.stringify(state)}, lane: 'attribution',
        scope: ${JSON.stringify(scope)}, entry: 'scripts/workspaces/commitPackageTypecheck.mjs' })(${JSON.stringify(selected)}, [${JSON.stringify(scope)}], 'head');
      console.log(JSON.stringify([...rows]));
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}`,
        HAPPIER_TYPESCRIPT_COMPILER: compiler, ...(selected === next ? { GIT_TRACE: trace } : {}) },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [[scope, []]], result.stderr);
    const admissions = readFileSync(admissionLog, 'utf8').trim().split('\n').filter(line => line.startsWith('admit ') && line !== 'admit dependency-install');
    assert.deepEqual(admissions, [`admit ${expected}`], `${scope} ${compiler}`);
    if (selected === next) {
      assert.doesNotMatch(readFileSync(admissionLog, 'utf8'), /admit dependency-install/u);
      const calls = await readFile(trace, 'utf8');
      assert.equal(calls.split(`built-in: git read-tree --reset -u ${next}`).length - 1, 1,
        'a warm app miss moves the worktree once across compiler admission');
    }
  }
});

test('a one-shot exact-tree worker retires its outputs after returning rows', { skip: process.platform === 'win32' }, async t => {
  const { repo, workerHome, bin, script, result } = await exactTreeWorkerFixture(t);
  const ephemeralScript = script.replace("lane: 'gate'", "lane: 'adhoc'");
  const ephemeral = spawnSync(process.execPath, ['--input-type=module', '-e', ephemeralScript], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(ephemeral.status, 0, ephemeral.stderr);
  assert.deepEqual(JSON.parse(ephemeral.stdout), JSON.parse(result.stdout));
  const workerState = join(workerHome, '.happier-stack/cache/commit-typecheck-worker/typecheck-state');
  for (const name of ['worktree', 'declarations', 'results']) {
    assert.equal(existsSync(join(workerState, 'lane-adhoc', name)), false, name);
  }
  assert.equal(existsSync(join(workerState, 'lane-gate', 'worktree')), true);
});

test('rolling runtime loads publish one stall and recovery across newer HEADs', async t => {
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'rolling-state') };
  const anchor = await commit('README.md', 'judged');
  await commit('README.md', 'pending');
  const first = await commit('README.md', 'first failed attempt');
  const second = await commit('README.md', 'second failed attempt');
  const recovered = await commit('README.md', 'worker back');
  const nextStall = await commit('README.md', 'next incident');
  const posted = [];
  const logged = [];
  const run = (head, reason) => rollingRuntimeEntryLoads({ repo, head, env, log: line => logged.push(line),
    post: entry => posted.push(entry),
    probe: async () => {
      if (reason) throw new Error(reason);
      return { findings: [], results: [] };
    },
  });

  assert.equal(await run(anchor), 0);
  assert.equal(await run(first, 'worker lost its connection'), 75);
  assert.equal(await run(second, 'worker lost its connection'), 75);
  assert.ok(logged.includes(`[rolling-entry-loads] not run ${first}: worker lost its connection`));
  assert.equal(logged.some(line => line.includes(' RED ')), false);
  assert.equal(posted.length, 1);
  assert.match(posted[0], /P03 ORCH — HOLD — Runtime entry-load verdict stalled/u);
  assert.ok(posted[0].includes(first));
  assert.match(posted[0], /Backlog at onset: 2 commits/u);
  assert.equal(readRollingRuntimeEntryVerdict({ repo, env }).revision, anchor);

  assert.equal(await run(recovered), 0);
  assert.equal(await run(recovered), 0);
  assert.equal(posted.length, 2);
  assert.match(posted[1], /CLAIM — Runtime entry-load verdict recovered/u);
  assert.ok(posted[1].includes(first) && posted[1].includes(recovered));
  assert.equal(await run(nextStall, 'worker lost its connection'), 75);
  assert.equal(posted.length, 3);
  assert.ok(posted[2].includes(nextStall));
});

test('rolling runtime loads report admission refusal and try the next eligible Linux worker', async t => {
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'rolling-state'),
    HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl3 windows2-linux linux1',
    HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS: '' };
  const base = await commit('apps/stack/scripts/perf/entry-graphs.mjs',
    "export const ENTRY_GRAPHS = [{ id: 'cli', entry: 'apps/cli/src/index.ts' }];");
  const recovered = await commit('apps/cli/src/index.ts', 'export const value = 2;');
  const whileOnHold = await commit('apps/cli/src/index.ts', 'export const value = 3;');
  const called = [];
  const posted = [];
  let alternatesAvailable = false;
  const transport = {
    ssh: worker => worker === 'nl3' || alternatesAvailable ? { alias: worker } : null,
    listRefs: () => '',
    push: () => ({ status: 0 }),
    dispatch: async (worker, args) => {
      called.push(worker);
      assert.ok(args.includes('--graphs=["cli"]'));
      const admissionBlocked = 'COMMIT_GATE_DISK_LOW: worker scratch is below the allocation floor';
      return worker === 'nl3'
        ? { status: 75, stdout: 'HAPPIER_ROLLING_ENTRY_LOAD_RESULT ' + JSON.stringify({ admissionBlocked }) }
        : { status: 0, stdout: 'HAPPIER_ROLLING_ENTRY_LOAD_RESULT ' + JSON.stringify({
          findings: [], results: [{ graph: 'cli', status: 'passed' }],
        }) };
    },
  };
  const run = (head, executionEnv) => rollingRuntimeEntryLoads({ repo, head, env: executionEnv, transport,
    log: () => {}, post: entry => posted.push(entry) });
  assert.equal(await run(base, env), 75);
  assert.deepEqual(called, ['nl3']);
  assert.match(posted[0], /blocked on worker admission\/HOLD/u);
  assert.match(posted[0], /nl3: COMMIT_GATE_DISK_LOW/u);

  alternatesAvailable = true;
  assert.equal(await run(recovered, env), 0);
  assert.deepEqual(called, ['nl3', 'nl3', 'windows2-linux']);
  assert.equal(posted.length, 2);
  assert.match(posted[1], /verdict recovered/u);
  assert.equal(readRollingRuntimeEntryVerdict({ repo, env }).revision, recovered);

  assert.equal(await run(whileOnHold, { ...env, HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS: 'nl3 windows2-linux' }), 0);
  assert.deepEqual(called, ['nl3', 'nl3', 'windows2-linux', 'linux1']);
  assert.equal(posted.length, 2);
  assert.equal(readRollingRuntimeEntryVerdict({ repo, env }).revision, whileOnHold);
});

test('rolling runtime loads confirm the introducing commit, notify its lane once and allow a green fix forward', async t => {
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'rolling-state') };
  const green = await commit('README.md', 'green');
  const red = await commit('apps/cli/src/index.ts', 'throw new Error("unknown route");', 'bad registration\n\nLane: Fixture Lane');
  const next = await commit('README.md', 'still red');
  const fix = await commit('apps/cli/src/index.ts', 'export const value = 2;');
  const checked = [];
  const posted = [];
  const logged = [];
  const redRevisions = new Set([red, next]);
  const probe = async (base, revision) => {
    checked.push([base, revision]);
    const failed = redRevisions.has(revision);
    return { findings: failed ? ['cli: unknown route'] : [],
      results: [{ graph: 'cli', status: failed ? 'failed' : 'passed' }] };
  };
  const run = head => rollingRuntimeEntryLoads({ repo, head, env, probe, log: line => logged.push(line), post: text => posted.push(text) });
  assert.equal(await run(green), 0);
  assert.equal(await run(next), 10);
  assert.ok(logged.includes(`[rolling-entry-loads] RED ${next}: cli: unknown route`));
  assert.ok(logged.includes(`[rolling-entry-loads] RED ${next} introduced by ${red}: cli: unknown route`));
  assert.deepEqual(checked.slice(1), [[green, next], [red, red], [green, green]]);
  assert.match(posted[0], /Fixture Lane — URGENT/u);
  assert.ok(posted[0].includes(red));
  assert.deepEqual(readRollingRuntimeEntryVerdict({ repo, env }), { revision: next, base: green, status: 'RED', culprit: red });
  assert.equal(await run(next), 10);
  assert.equal(posted.length, 1);
  assert.equal(await run(fix), 0);
  assert.deepEqual(readRollingRuntimeEntryVerdict({ repo, env }), { revision: fix, base: green, status: 'GREEN' });
});

test('the first rolling probe attributes an inherited runtime failure to its actual introducing commit', async t => {
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'rolling-state') };
  const green = await commit('README.md', 'base');
  const red = await commit('apps/cli/src/index.ts', 'throw new Error("unknown route");', 'registration\n\nLane: Registration Lane');
  const parent = await commit('docs/parent.md', 'first unchecked documentation change');
  const head = await commit('docs/head.md', 'second unchecked documentation change', 'documentation\n\nLane: Documentation Lane');
  const posted = [];
  const probe = async (base, revision, graphs) => {
    if (graphs === undefined && revision !== red) return { findings: [], results: [] };
    const failed = revision !== green;
    return { findings: failed ? ['cli: unknown route'] : [],
      results: [{ graph: 'cli', status: failed ? 'failed' : 'passed' }] };
  };
  const status = await rollingRuntimeEntryLoads({ repo, head, env, probe, log: () => {}, post: entry => posted.push(entry) });
  assert.equal(status, 10);
  assert.equal(readRollingRuntimeEntryVerdict({ repo, env }).culprit, red);
  assert.match(posted[0], /Registration Lane — URGENT/u);
  assert.equal(posted[0].includes(parent), false);
});

test('runtime attribution reuses an already judged Git tree across identical first parents', async t => {
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'rolling-state') };
  const green = await commit('README.md', 'base');
  const red = await commit('apps/cli/src/index.ts', 'throw new Error("unknown route");', 'registration');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('commit', '--allow-empty', '-qm', 'same failed tree');
  const same = git('rev-parse', 'HEAD');
  const head = await commit('docs/new-head.md', 'next HEAD');
  const checked = [];
  const status = await rollingRuntimeEntryLoads({
    repo, env, head, log: () => {}, post: () => {},
    probe: async (_base, revision) => {
      checked.push(revision);
      const failed = revision !== green;
      return { findings: failed ? ['cli: unknown route'] : [],
        results: [{ graph: 'cli', status: failed ? 'failed' : 'passed' }] };
    },
  });
  assert.equal(status, 10);
  assert.deepEqual(checked, [head, same, green]);
  assert.equal(readRollingRuntimeEntryVerdict({ repo, env }).culprit, red);
});

test('entry-load worker executes in its admitted exact slot', { skip: process.platform === 'win32' }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'entry-load-slots-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const worker = join(home, '.happier-stack/cache/commit-typecheck-worker/fixture');
  const state = join(worker, 'lane-entryloads');
  const slot = join(state, 'slot-2');
  const { tree, worktree } = prepareWorkerFixture(join(worker, 'repo.git'), slot);
  await mkdir(join(worktree, 'scripts/workspaces'), { recursive: true });
  await writeFile(join(worktree, 'scripts/workspaces/commitTreeEntryLoads.mjs'), 'console.log("entry-load slot reached");\n');
  await withWorkspaceBundleLock(async ({ heldLockValue }) => {
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url)), '--worker-runtime-entry-loads',
      '--worker-entry-load-slot=execute', '--slug=fixture', '--ref=rolling-entryloads', `--base=${tree}`, `--tree=${tree}`,
      `--tooling-tree=${tree}`, '--graphs=[]',
    ], { env: { ...process.env, HOME: home, HAPPIER_DEV_TARGET_EXECUTION: '1',
      HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES: JSON.stringify([heldLockValue]) }, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.match(result.stdout, /entry-load slot reached/u);
  }, { lockPath: join(state, 'worktree-2.lock') });
});

test('a worker dispatch carries one run arrival to every admission of that run', async () => {
  // nl1 2026-12-14 19:41 UTC: without a carried arrival, a compile run queued once for
  // its dependency install and again for the compile after it.
  const { runGitTypecheckWorker } = await import('./commitPackageTypecheck.mjs');
  for (const supplied of [undefined, '1797232500000']) {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    let script;
    const result = runGitTypecheckWorker({
      ssh: { alias: 'fixture', config: '/dev/null', cliHomeDir: '/fixture', hostMemoryFloorKiB: 0 },
      remoteRepo: 'fixture/repo.git', controllerTree: 'fixture', entry: 'scripts/workspaces/commitPackageTypecheck.mjs',
      args: ['--worker-rows'], env: supplied ? { HAPPIER_COMMIT_GATE_ARRIVED_AT: supplied } : {},
      spawnWorker: (_file, args) => {
        script = args.at(-1);
        setImmediate(() => { child.stdout.end(); child.stderr.end(); child.emit('close', 0, null); });
        return child;
      },
    });
    await result;
    // The remote script is shell-quoted inside the SSH argument.
    const arrival = /export HAPPIER_COMMIT_GATE_ARRIVED_AT=\D{0,8}(\d+)/u.exec(script)?.[1];
    assert.match(arrival ?? '', /^\d+$/u, 'the dispatch names the run arrival');
    if (supplied) assert.equal(arrival, supplied);
  }
});

test('cold entry-load preparation preserves the execution request arrival', async t => {
  const home = await mkdtemp(join(tmpdir(), 'entry-load-arrival-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const probe = `
    import childProcess from 'node:child_process';
    import { EventEmitter } from 'node:events';
    import { syncBuiltinESMExports } from 'node:module';
    import { pathToFileURL } from 'node:url';
    const statuses = [76, 0, 0];
    childProcess.spawn = (_path, args, options) => {
      const row = {
        className: args.find(arg => arg.startsWith('--class=')).slice(8),
        arrival: options.env?.HAPPIER_COMMIT_GATE_ARRIVED_AT,
      };
      console.log(JSON.stringify(row));
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('close', statuses.shift()));
      return child;
    };
    syncBuiltinESMExports();
    await import(pathToFileURL(process.argv[1]));
  `;
  const tree = 'd'.repeat(40);
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const env = { ...process.env, HOME: home, HAPPIER_DEV_TARGET_EXECUTION: '1' };
  delete env.HAPPIER_GIT_WORKER_REQUIRE_DISK_FLOOR;
  for (const supplied of [undefined, '1797232500000']) {
    if (supplied) env.HAPPIER_COMMIT_GATE_ARRIVED_AT = supplied;
    else delete env.HAPPIER_COMMIT_GATE_ARRIVED_AT;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe, entry, '--worker-runtime-entry-loads',
      '--slug=fixture', '--ref=rolling-entryloads', `--base=${tree}`, `--tree=${tree}`,
      `--tooling-tree=${tree}`, '--graphs=[]',
    ], { env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const rows = run.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.map(row => row.className), ['gate-entry-loads', 'dependency-install', 'gate-entry-loads']);
    const [first, , next] = rows;
    assert.match(first.arrival ?? '', /^\d+$/u);
    assert.equal(next.arrival, first.arrival);
    if (supplied) assert.equal(first.arrival, supplied);
  }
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

test('a Git runtime entry worker exports the ranked host disk floor', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  let command;
  const result = await runGitTypecheckWorker({
    ssh: { alias: 'fixture', config: '/dev/null', cliHomeDir: '/fixture', hostMemoryFloorKiB: 0,
      hostDiskFloorBytes: 25_000_000_000 },
    remoteRepo: 'fixture/repo.git', controllerTree: 'fixture', entry: 'scripts/workspaces/commitPackageTypecheck.mjs',
    args: ['--worker-runtime-entry-loads'], env: {},
    spawnWorker: (_file, args) => {
      command = args.at(-1);
      queueMicrotask(() => {
        child.stderr.end();
        child.stdout.end();
        child.emit('close', 0, null);
      });
      return child;
    },
  });
  assert.equal(result.status, 0);
  assert.match(command, /export HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES=25000000000\b/u);
  assert.match(command, /export HAPPIER_GIT_WORKER_REQUIRE_DISK_FLOOR=1\b/u);
});

test('an incomplete runtime entry worker preserves its process diagnostic', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const result = await runGitTypecheckWorker({
    ssh: { alias: 'fixture', config: '/dev/null', cliHomeDir: '/fixture', hostMemoryFloorKiB: 0 },
    remoteRepo: 'fixture/repo.git', controllerTree: 'fixture', entry: 'scripts/workspaces/commitPackageTypecheck.mjs',
    args: ['--worker-runtime-entry-loads'], env: {},
    spawnWorker: () => {
      queueMicrotask(() => {
        child.stderr.end('commit tree entry loads unavailable: Error: runtime probe interrupted (SIGTERM)\n');
        child.stdout.end();
        child.emit('close', 75, null);
      });
      return child;
    },
  });
  assert.equal(result.status, 75);
  assert.match(result.diagnostic ?? '', /runtime probe interrupted \(SIGTERM\)/u);
});

test('remote worker rows give an active turn time and close only the stalled turn lifeline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const idleWindow = 30 * 60 * 1000;
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill: () => assert.fail('an acknowledged lifeline close needs no SSH signal'),
  });
  const { promise: started, resolve: start } = Promise.withResolvers();
  const logs = [];
  const result = runGitTypecheckWorker({
    ssh: { alias: 'fixture', config: '/dev/null', cliHomeDir: '/fixture', hostMemoryFloorKiB: 0 },
    remoteRepo: 'fixture/repo.git', controllerTree: 'fixture', entry: 'scripts/workspaces/commitPackageTypecheck.mjs',
    args: ['--worker-rows'], env: {}, log: message => logs.push(message),
    spawnWorker: () => { start(); return child; },
  });
  await started;
  try {
    child.stderr.write('HAPPIER_WORKER_ROWS_PROGRESS\twaiting for the rolling worktree\n');
    t.mock.timers.tick(idleWindow + 1);
    assert.equal(child.stdin.writableEnded, false, 'waiting for a worktree is not a compiler stall');
    child.stderr.write('HAPPIER_WORKER_ROWS_PROGRESS\trequesting compilation-ui-tsrs admission\n');
    t.mock.timers.tick(idleWindow + 1);
    assert.equal(child.stdin.writableEnded, false, 'waiting for compiler admission is not a compiler stall');
    assert.match(logs.join('\n'), /waiting for the rolling worktree/u);
    child.stderr.write('HAPPIER_WORKER_ROWS_PROGRESS\tcompiling head apps/ui\n');
    t.mock.timers.tick(idleWindow / 2);
    child.stderr.write('HAPPIER_WORKER_ROWS_PROGRESS\tworker CPU +55.36s\n');
    t.mock.timers.tick(idleWindow / 2);
    assert.equal(child.stdin.writableEnded, false, 'a progressing package can run longer than the idle window');
    t.mock.timers.tick(idleWindow / 2);
    assert.equal(child.stdin.writableEnded, true, 'an idle turn closes the remote custody lifeline');
    assert.match(logs.join('\n'), /worker-progress-stalled.*worker CPU \+55.36s/u);
  } finally {
    child.stderr.end();
    child.stdout.end();
    child.emit('close', 0, null);
  }
  assert.equal((await result).failure?.code, 'worker-progress-stalled');
});

test('worker progress reads only the turn descendants in macOS and Linux process output', () => {
  const table = [
    ' 9491 9415 0:00.00',
    ' 9502 9491 0:00.13',
    '14614  9502 0:00.51',
    '71387 14614 0:28.02',
    '63887 71387 0:00.03',
    '63888 63887 5:04.85',
    '63889 63888 00:01:03',
    '71400  9415 1-01:49:09',
  ].join('\n');
  assert.deepEqual(workerRowsCpuTimes(table, 9502), new Map([
    [14614, 510_000], [71387, 28_020_000], [63887, 30_000], [63888, 304_850_000], [63889, 63_000_000],
  ]));
});

test('a pinned app round cancels the older ordinary turn on its worker', { timeout: 10_000 }, async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const treeOf = sha => execFileSync('git', ['rev-parse', sha + '^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const older = treeOf(await commit('apps/cli/src/index.ts', 'export const value = 1;'));
  const pinned = treeOf(await commit('apps/cli/src/index.ts', 'export const value = 2;'));
  const predecessorStarted = Promise.withResolvers();
  const predecessorStopped = Promise.withResolvers();
  const run = (scope, worker, options = {}) => workerTreeRows({
    repo, state, scope, workers: [worker], log: () => {}, ...options,
  });
  const result = (tree, scope) => ({
    status: 0, stdout: 'HAPPIER_ROLLING_ROWS ' + JSON.stringify({ [tree]: { [scope]: [] } }),
  });
  const transport = {
    ssh: worker => ({ alias: worker, config: '/dev/null' }),
    listRefs: () => '',
    push: () => ({ status: 0 }),
    async dispatch(worker, args, _ssh, _toolingTree, signal) {
      const tree = args.find(arg => arg.startsWith('--tree=')).slice('--tree='.length);
      const scope = args.find(arg => arg.startsWith('--scope=')).slice('--scope='.length);
      if (worker === 'nl1' && scope === 'apps/ui') {
        if (tree === older) {
          predecessorStarted.resolve();
          const cancel = () => predecessorStopped.resolve();
          if (signal?.aborted) cancel();
          else signal?.addEventListener('abort', cancel, { once: true });
          await predecessorStopped.promise;
          return { status: 1, stdout: '' };
        }
        // Model the worker process boundary: the pinned compile can report only
        // after the ordinary request releases the same worktree.
        const released = await Promise.race([
          predecessorStopped.promise.then(() => true),
          new Promise(resolve => setTimeout(() => resolve(false), 1_000).unref()),
        ]);
        if (!released) return { status: 2, stdout: '' };
      }
      return result(tree, scope);
    },
  };
  const predecessor = run('apps/ui', 'nl1', { transport })(older, ['apps/ui'], 'head');
  try {
    await predecessorStarted.promise;
    const rows = await run('apps/ui', 'nl1', { transport, pinned: true })(pinned, ['apps/ui'], 'head');
    assert.deepEqual(rows.get('apps/ui'), [], 'the pinned check completes when the older check releases its worktree');
    const oldRows = await predecessor;
    assert.equal(oldRows.failures.get('apps/ui'), 'worker-round-superseded');
  } finally {
    predecessorStopped.resolve();
    await predecessor;
  }
});

test('base attribution falls back on a disconnected transport and reports a worker exit once', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const sha = await commit('packages/leaf/src/index.ts', 'export const value = 42;');
  const tree = execFileSync('git', ['rev-parse', `${sha}^{tree}`], { cwd: repo, encoding: 'utf8' }).trim();
  const attempts = [];
  const logs = [];
  const cause = 'Error [ERR_MODULE_NOT_FOUND]: Cannot find module localeAssetPaths.cjs';
  const transport = {
    ssh: alias => ({ alias, config: '/dev/null', cliHomeDir: '/tmp/happier-test' }),
    listRefs: () => '',
    push: () => ({ status: 0 }),
    dispatch(worker, args, ssh) {
      attempts.push(worker);
      return runGitTypecheckWorker({ ssh, args, worker, remoteRepo: 'repo.git', controllerTree: tree,
        entry: 'scripts/workspaces/commitPackageTypecheck.mjs', cwd: repo, env: {}, log: line => logs.push(line),
        spawnWorker: () => {
          const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
          queueMicrotask(() => {
            child.stderr.end(worker === 'nl1' ? 'ssh: Connection reset by peer\n' : `${cause}\n`);
            child.stdout.end();
            child.emit('close', worker === 'nl1' ? 255 : 1, null);
          });
          return child;
        } });
    },
  };
  const remote = workerTreeRows({ repo, state, env: {}, workers: ['nl1', 'nl3', 'mac-host'], lane: 'attribution',
    transport, log: line => logs.push(line) });
  const rows = await remote(tree, ['packages/leaf'], 'base');
  assert.deepEqual(attempts, ['nl1', 'nl3']);
  assert.equal(rows.failures.get('packages/leaf'), 'worker-no-rows');
  assert.match(rows.failureDetails.get('packages/leaf'), /nl3.*ERR_MODULE_NOT_FOUND.*localeAssetPaths\.cjs/u);
  assert.equal(logs.filter(line => line.includes('worker nl3 returned no rows')).length, 1);
});

test('a worker admission refusal survives a missing typecheck row envelope', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const project = 'packages/leaf';
  const sha = await commit(`${project}/src/index.ts`, 'export const value = 42;');
  const tree = execFileSync('git', ['rev-parse', `${sha}^{tree}`], { cwd: repo, encoding: 'utf8' }).trim();
  const refusal = '[preferred-execution] heavyweight admission refused (HSTACK_DISK_UNAVAILABLE: EIO)';
  const transport = {
    ssh: alias => ({ alias, config: '/dev/null', cliHomeDir: '/tmp/happier-test' }),
    listRefs: () => '',
    push: () => ({ status: 0 }),
    dispatch: (worker, args, ssh) => runGitTypecheckWorker({ ssh, args, worker,
      remoteRepo: 'repo.git', controllerTree: tree, entry: 'scripts/workspaces/commitPackageTypecheck.mjs', cwd: repo, env: {}, log: () => {},
      spawnWorker: () => {
        const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
        queueMicrotask(() => {
          child.stderr.end(`${refusal}\n`);
          child.stdout.end();
          child.emit('close', 75, null);
        });
        return child;
      } }),
  };
  const remote = workerTreeRows({ repo, state, env: {}, workers: ['nl1'], lane: 'attribution', transport, log: () => {} });
  const rows = await remote(tree, [project], 'base');
  assert.equal(rows.failures.get(project), 'HSTACK_DISK_UNAVAILABLE');
  assert.equal(rows.failureDetails.get(project), refusal);
});

test('an excluded fallback worker is never contacted for Git preparation', { skip: process.platform === 'win32' }, async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const sha = await commit('packages/protocol/src/index.ts', 'export const value = 19;\n');
  const treeId = execFileSync('git', ['rev-parse', `${sha}^{tree}`], { cwd: repo, encoding: 'utf8' }).trim();
  const preparation = [];
  const transport = {
    ssh: worker => ({ alias: worker, config: '/dev/null' }),
    listRefs: ssh => { preparation.push(ssh.alias); return ''; },
    push: () => ({ status: 0, stderr: '' }),
    dispatch: () => ({ status: 255, stdout: '' }),
  };
  const env = { ...process.env, HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS: 'nl3' };
  const rows = await workerTreeRows({ repo, state, env, workers: ['nl1', 'nl3'], lane: 'gate', transport, log: () => {} })(
    treeId, ['packages/protocol'], 'head');
  assert.deepEqual(preparation, ['nl1']);
  assert.equal(rows.get('packages/protocol'), undefined);
});

test('a historical probe that cannot judge the current broad failure preserves the HEAD verdict', { skip: process.platform === 'win32' }, async t => {
  const { repo, commit } = await workspace(t);
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const file = 'packages/leaf/src/index.ts';
  await commit(file, 'export const value = 21;');
  const historical = await commit(file, 'export const value = 22;');
  const head = await commit(file, 'export const value = 23;');
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const runner = join(repo, 'scripts/workspaces/runCommitPostChecks.sh');
  await mkdir(dirname(runner), { recursive: true });
  await writeFile(runner, 'if [ "$2" = "' + historical + '" ]; then\n'
    + '  printf "HAPPIER_POST_COMMIT_FAILURE\\tproducer closure\\told-test.ts\\n"\n'
    + 'else\n'
    + '  printf "HAPPIER_POST_COMMIT_FAILURE\\tEntry load (action map)\\tcurrent-generator.mjs\\n"\n'
    + 'fi\nexit 10\n');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const posts = [];
  assert.equal(await rollingBroadReport({ repo, env, recorded: base, head, post: text => posts.push(text) }), 10);
  const verdicts = readFileSync(join(state, 'verdicts.log'), 'utf8');
  assert.ok(verdicts.includes('BROAD-REPORT-RED commit=' + head));
  assert.ok(verdicts.includes('BROAD-PROBE-RED commit=' + historical));
  assert.ok(!verdicts.includes('BROAD-REPORT-RED commit=' + historical));
  assert.equal(readFileSync(join(state, 'rolling-head-broad'), 'utf8'), head);
  assert.equal(posts.length, 1);
  assert.ok(posts[0].includes(head));
  assert.ok(posts[0].includes('Entry load (action map)'));
  assert.ok(!posts[0].includes('old-test.ts'));
});

test('identical broad findings share evidence while each exact HEAD keeps its verdict', { skip: process.platform === 'win32' }, async t => {
  const { repo, commit } = await workspace(t);
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const first = await commit('apps/cli/src/index.ts', 'export const value = 2;');
  const second = await commit('apps/cli/src/index.ts', 'export const value = 3;');
  const state = join(repo, '.git/typecheck-state');
  const runner = join(repo, 'scripts/workspaces/runCommitPostChecks.sh');
  const exportKey = 'same-export-finding-'.repeat(100);
  await mkdir(dirname(runner), { recursive: true });
  await mkdir(state);
  await writeFile(runner, `printf 'HAPPIER_POST_COMMIT_CHECK\\tExport scan\\t%s\\n' '${exportKey}'\n`);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  assert.equal(await rollingBroadReport({ repo, env, recorded: base, head: first }), 0);
  assert.equal(await rollingBroadReport({ repo, env, recorded: first, head: second }), 0);
  const ledger = readFileSync(join(state, 'verdicts.log'), 'utf8');
  const rows = ledger.split('\n').filter(line => line.includes(' BROAD-REPORT-ok '));
  assert.equal(rows.length, 2);
  assert.ok(rows[0].includes(first) && rows[1].includes(second));
  assert.ok(ledger.length < exportKey.length, 'the high-volume findings belong outside the ledger');
  const evidence = await readdir(join(state, 'broad-checks'));
  assert.equal(evidence.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(state, 'broad-checks', evidence[0]), 'utf8')), [['Export scan', [exportKey]]]);
});

test('rolling attribution names a commit only for diagnostics confirmed by Microsoft', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-native-confirmation-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const base = git('rev-parse', 'HEAD');
  const file = 'packages/leaf/src/index.ts';
  const head = await commit(file, 'export const one: number = "wrong";\nexport const two = "valid";\n',
    'introduce a type error\n\nLane: LEAF-OWNER');
  const headTree = git('rev-parse', head + '^{tree}');
  const confirmed = { file, line: 1, column: 14, code: 2322, text: 'wrong assignment' };
  const rustOnly = { ...confirmed, line: 2, text: 'Rust-only row' };
  const post = [];
  const remote = async (tree, dirs, _side, selection) => new Map(dirs.map(dir =>
    [dir, tree !== headTree ? [] : selection?.compiler === 'microsoft' ? [confirmed] : [confirmed, rustOnly]]));
  const result = await rollingHeadTypecheckPass({ repo, env, remote, log: () => {},
    post: entry => post.push(entry), pending: { base, head, packages: ['packages/leaf'], batch: true } });
  assert.equal(result.fresh, 1);
  assert.deepEqual(result.attributions, [{ commit: head, rows: [{ ...confirmed, package: 'packages/leaf' }] }]);
  assert.match(post.join('\n'), /ROLLING-VERIFIER-1208 → LEAF-OWNER — ASK/u);
  assert.doesNotMatch(post.join('\n'), /Rust-only row/u);
});

test('runtime attribution bisects from the last green tree and verifies the introducing parent', async t => {
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'rolling-state') };
  const green = await commit('README.md', 'green');
  const revisions = [];
  for (let index = 0; index < 32; index++) {
    revisions.push(await commit('README.md', 'revision ' + index,
      index === 16 ? 'introduced failure\n\nLane: Fixture Lane' : undefined));
  }
  const bad = new Set(revisions.slice(16));
  const checked = [];
  const posts = [];
  const probe = async (_base, revision) => {
    checked.push(revision);
    const failed = bad.has(revision);
    return { findings: failed ? ['cli: unknown route'] : [],
      results: [{ graph: 'cli', status: failed ? 'failed' : 'passed' }] };
  };
  const run = head => rollingRuntimeEntryLoads({ repo, head, env, probe, log: () => {}, post: text => posts.push(text) });
  assert.equal(await run(green), 0);
  checked.length = 0;
  assert.equal(await run(revisions.at(-1)), 10);
  assert.ok(checked.length < 10, 'attribution should bisect instead of walking the failing tail');
  assert.ok(checked.includes(revisions[15]));
  assert.equal(readRollingRuntimeEntryVerdict({ repo, env }).culprit, revisions[16]);
  assert.match(posts[0], /Fixture Lane/);
});

test('gate compiler waits for its occupied worktree before preparing the requested tree', {
  skip: process.platform === 'win32', timeout: 15_000,
}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'gate-compiler-lock-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const state = join(home, '.happier-stack/cache/commit-typecheck-worker/fixture/lane-gate');
  const lockPath = join(state, 'worktree.lock');
  prepareWorkerFixture(join(state, '..', 'repo.git'), state);
  // Model a worker before admission, without inheriting the test runner's charged payload.
  const env = { PATH: process.env.PATH, HOME: home, HAPPIER_DEV_TARGET_EXECUTION: '1' };
  const events = watch(state, { signal: t.signal });
  let child;
  let closed;
  let stderr = '';
  try {
    await withWorkspaceBundleLock(async () => {
      child = spawn(process.execPath, [
        fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url)), '--worker-rows',
        '--slug=fixture', '--lane=gate', '--tree=missing-tree', '--packages=packages/fixture',
      ], { env, stdio: ['ignore', 'ignore', 'pipe'], signal: t.signal });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      closed = once(child, 'close');
      const waiting = (async () => {
        for await (const event of events) {
          if (event.filename === 'worktree.lock.priority-claim') return true;
        }
      })();
      assert.equal(await Promise.race([waiting, closed.then(() => false)]), true, stderr);
    }, { lockPath });
    assert.equal((await closed)[0], 2, stderr);
    assert.match(stderr, /Not a valid object name missing-tree/u);
  } finally {
    child?.kill();
    await closed;
    await events.return();
  }
});

for (const retirement of ['busy', 'failed']) test(`replay returns completed rows when worktree retirement is ${retirement}`, {
  skip: process.platform === 'win32', timeout: 15_000,
}, async t => {
  const { commitPackageTypecheckMain } = await import('./commitPackageTypecheck.mjs');
  const home = await mkdtemp(join(tmpdir(), 'replay-retirement-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const state = join(home, '.happier-stack/cache/commit-typecheck-worker/fixture/lane-replay');
  const repo = join(state, '..', 'repo.git');
  const { tree, worktree } = prepareWorkerFixture(repo, state);
  const lockPath = join(state, 'worktree.lock');
  const rows = { [tree]: { 'packages/fixture': [{ file: 'src/index.ts', line: 1, column: 1, code: 2304, text: 'Missing name' }] } };
  // Hold the admitted process's close event until the successor owns the real lease.
  const admitted = Promise.withResolvers();
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  const admission = t.mock.method(childProcess, 'spawn', (launcher, args) => {
    assert.ok(launcher.endsWith('/hstack-exec') && args.includes('--compiler-admitted'));
    admitted.resolve();
    return child;
  });
  syncBuiltinESMExports();
  const previous = { ...process.env };
  Object.assign(process.env, { HOME: home, HAPPIER_DEV_TARGET_EXECUTION: '1' });
  delete process.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED;
  t.after(() => {
    for (const key of ['HOME', 'HAPPIER_DEV_TARGET_EXECUTION', 'HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    admission.mock.restore();
    syncBuiltinESMExports();
  });
  let output = '';
  let diagnostic = '';
  t.mock.method(process.stdout, 'write', chunk => { output += chunk; return true; });
  t.mock.method(process.stderr, 'write', chunk => { diagnostic += chunk; return true; });
  const run = commitPackageTypecheckMain(['--worker-rows', '--slug=fixture', '--lane=replay',
    '--packages=packages/fixture', '--tree=' + tree, '--side=replay']);
  await Promise.race([admitted.promise, run.then(() => assert.fail('compiler did not start'))]);
  const finish = () => {
    child.stdout.end('HAPPIER_ROLLING_ROWS ' + JSON.stringify(rows) + '\n');
    child.emit('close', 0);
  };
  if (retirement === 'busy') {
    const events = watch(state, { signal: t.signal });
    try {
      await withWorkspaceBundleLock(async () => {
        const waiting = (async () => {
          for await (const event of events) if (event.filename === 'worktree.lock.priority-claim') return 'queued';
        })();
        finish();
        assert.equal(await Promise.race([waiting, run]), 0, 'retirement queued behind the successor');
        assert.ok(existsSync(join(worktree, '.git')));
        assert.ok(existsSync(join(state, 'dependencies-generation')));
      }, { lockPath });
    } finally {
      await events.return();
      await run;
    }
  } else {
    // The Git store disappears after compilation but before worktree removal.
    fs.renameSync(repo, repo + '.unavailable');
    finish();
    assert.equal(await run, 0);
    assert.match(diagnostic, /retir.*(?:fail|error)/iu);
  }
  assert.deepEqual(JSON.parse(output.slice('HAPPIER_ROLLING_ROWS '.length)), rows);
});

async function exerciseRollingPublishedInstall(t, { withdraw = false, packageDir = 'packages/protocol', useOwnInstall = false } = {}) {
  const { prepareRevisionInstall } = await import('../../apps/stack/scripts/build/source_revision_install.mjs');
  const { basisTreesRoot, INSTALL_MARKER } = await import('../../apps/stack/scripts/build/source_revision_install_disk.mjs');
  const { readWorkspacePackages } = await import('../../packages/cli-common/sourceRuntimeEntries.mjs');
  const scratch = await mkdtemp('/var/tmp/hstack-');
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const { repo, write, commit } = await workspace(t);
  const workerEnv = {
    HOME: scratch, HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch,
    HAPPIER_STACK_STORAGE_DIR: join(scratch, 'stack-state'),
  };
  await write('package.json', JSON.stringify({ private: true, packageManager: 'pnpm@12.14.0' }));
  const prepareDependencies = withdraw || useOwnInstall;
  const lockfile = 'lockfileVersion: "9.0"\nimporters: {}\n';
  const typeScriptApi = 'exports.getParsedCommandLineOfConfigFile = () => ({ options: { noEmit: true } });';
  const yamlDir = dirname(createRequire(import.meta.url).resolve('yaml/package.json'));
  await write('pnpm-lock.yaml', lockfile);
  await write('apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs', prepareDependencies ? `
    import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
    mkdirSync('node_modules/.pnpm', { recursive: true });
    mkdirSync('node_modules/typescript');
    symlinkSync(${JSON.stringify(yamlDir)}, 'node_modules/yaml', 'dir');
    writeFileSync('node_modules/.pnpm/lock.yaml', ${JSON.stringify(lockfile)});
    writeFileSync('node_modules/typescript/index.js', ${JSON.stringify(typeScriptApi)});
    writeFileSync('node_modules/compile-witness.txt', 'compiled from prepared bytes');
  ` : 'process.exitCode = 89;');
  await write('scripts/workspaces/runTypeScriptCli.mjs', `
    import { readFileSync } from 'node:fs';
    const witness = readFileSync('../../node_modules/compile-witness.txt', 'utf8');
    console.log('src/index.ts(1,1): error TS2322: ' + witness);
    process.exitCode = 2;
  `);
  await write(packageDir + '/package.json', JSON.stringify({ name: '@x/' + packageDir.slice('packages/'.length) }));
  await write(packageDir + '/tsconfig.json', '{}');
  const revision = await commit(packageDir + '/src/index.ts', 'export const value = 2;\n');
  const slugState = join(scratch, '.happier-stack/cache/commit-typecheck-worker/fixture');
  const bare = join(slugState, 'repo.git');
  await mkdir(slugState, { recursive: true });
  execFileSync('git', ['clone', '--quiet', '--bare', repo, bare]);
  const tree = execFileSync('git', ['-C', bare, 'rev-parse', revision + '^{tree}'], { encoding: 'utf8' }).trim();
  await write('node_modules/compile-witness.txt', 'compiled from published bytes');
  await write('node_modules/typescript/index.js', typeScriptApi);
  await write('node_modules/.pnpm/lock.yaml', lockfile);
  await symlink(yamlDir, join(repo, 'node_modules/yaml'), 'dir');
  const publicationEnv = { ...process.env, ...workerEnv, HAPPIER_DEV_TARGET_EXECUTION: '0' };
  const { installIdentity } = await inspectDependencyRefresh({ installDir: repo, env: publicationEnv });
  await publishDependencyRefreshMarker({ installDir: repo, identity: installIdentity });
  const workspaceDirs = [...(await readWorkspacePackages(repo)).values()].map(({ root }) => root.slice(repo.length + 1));
  const publication = await prepareRevisionInstall({
    repoDir: repo, baseDir: repo, treesRoot: basisTreesRoot(publicationEnv), workspaceDirs,
    env: publicationEnv, snapshotOnly: true,
  });
  assert.equal(publication.identity, installIdentity);
  const grantLog = join(scratch, 'grants.log');
  const broker = join(scratch, 'fixture-broker.mjs');
  await writeFile(broker, `
    import childProcess from 'node:child_process';
    import { appendFileSync, existsSync, renameSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const originalSpawn = childProcess.spawn;
    childProcess.spawn = (launcher, args, options) => {
      if (!launcher.endsWith('/hstack-exec') || !args.includes('--heavyweight-admission')) return originalSpawn(launcher, args, options);
      const log = ${JSON.stringify(grantLog)};
      if (${withdraw} && !existsSync(log)) {
        // Retire this publication after the offer, before the child can pin it.
        renameSync(${JSON.stringify(join(publication.dir, INSTALL_MARKER))}, ${JSON.stringify(join(scratch, 'withdrawn-install.json'))});
      }
      appendFileSync(log, args.find(arg => arg.startsWith('--class=')) + '\\n');
      const [executable, ...argv] = args.slice(args.indexOf('--') + 1);
      return originalSpawn(executable, argv, options);
    };
    syncBuiltinESMExports();
  `);
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--import', broker, entry, '--worker-rows', '--slug=fixture', '--lane=attribution',
    '--packages=' + packageDir, '--tree=' + tree, '--side=reader', '--ref=HEAD', '--verify-installed-lockfile'],
  { env: { ...process.env, ...workerEnv }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const expectedGrants = withdraw ? ['--class=compilation', '--class=dependency-install', '--class=compilation']
    : useOwnInstall ? ['--class=dependency-install', '--class=compilation'] : ['--class=compilation'];
  assert.deepEqual((await readFile(grantLog, 'utf8')).trim().split('\n'), expectedGrants);
  const witness = prepareDependencies ? 'compiled from prepared bytes' : 'compiled from published bytes';
  const rows = JSON.parse(result.stdout.trim().slice('HAPPIER_ROLLING_ROWS '.length));
  assert.deepEqual(rows[tree][packageDir], [
    { file: packageDir + '/src/index.ts', line: 1, column: 1, code: 2322, text: witness },
  ]);
  assert.equal(existsSync(join(slugState, 'lane-attribution/worktree/node_modules')), prepareDependencies);
  assert.equal(await readFile(join(publication.dir, 'node_modules/compile-witness.txt'), 'utf8'), 'compiled from published bytes');
}

test('a cold rolling worker compiles using the matching published install without install admission', {
  skip: process.platform !== 'linux',
  timeout: 15_000,
}, t => exerciseRollingPublishedInstall(t));

test('a rolling worker uses normal installation if its published dependency offer disappears before admission', {
  skip: process.platform !== 'linux',
  timeout: 15_000,
}, t => exerciseRollingPublishedInstall(t, { withdraw: true }));

test('a rolling package test consumer retains ordinary dependency preparation despite a published install', {
  skip: process.platform !== 'linux',
  timeout: 15_000,
}, t => exerciseRollingPublishedInstall(t, { packageDir: 'packages/tests', useOwnInstall: true }));

test('a queued replay compiler repairs a different lockfile under its original grant', {
  skip: process.platform === 'win32', timeout: 15_000,
}, async t => {
  const { commitPackageTypecheckMain } = await import('./commitPackageTypecheck.mjs');
  const { isWorkspaceBundleLockActive } = await import('./workspaceBundleLock.mjs');
  const { tryWorkspaceBuildResources } = await import('../../apps/stack/scripts/utils/proc/workspace_build_admission.mjs');
  const { repo, write, commit } = await workspace(t);
  const scope = 'apps/server';
  await write(scope + '/package.json', JSON.stringify({
    name: '@x/server', scripts: { 'typecheck:source:finite': 'node ../../scripts/workspaces/runTypeScriptCli.mjs' },
  }));
  await write('scripts/workspaces/resolveTypeScriptCliInvocation.mjs',
    'export const resolveTypeScriptCliInvocation = () => ({ admissionClass: "compilation-server" });');
  await write('apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs', `
    import { mkdirSync, copyFileSync } from 'node:fs';
    mkdirSync('node_modules', { recursive: true });
    copyFileSync('pnpm-lock.yaml', 'node_modules/installed-lock.yaml');
  `);
  await write('scripts/workspaces/runTypeScriptCli.mjs', `
    import { appendFileSync, readFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    assert.equal(readFileSync('../../node_modules/installed-lock.yaml', 'utf8'),
      readFileSync('../../pnpm-lock.yaml', 'utf8'));
    appendFileSync(process.env.REPLAY_FIXTURE_COMPILES, readFileSync('source.txt', 'utf8'));
  `);
  await write('pnpm-lock.yaml', 'generation: first\n');
  const first = await commit(scope + '/source.txt', 'first\n');
  await write('pnpm-lock.yaml', 'generation: second\n');
  const second = await commit(scope + '/source.txt', 'second\n');
  const home = await mkdtemp(join(tmpdir(), 'replay-admission-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const slugState = join(home, '.happier-stack/cache/commit-typecheck-worker/fixture');
  const state = join(slugState, 'lane-replay-server');
  const bare = join(slugState, 'repo.git');
  const lockPath = join(state, 'worktree.lock');
  const compiles = join(home, 'compiles');
  await mkdir(state, { recursive: true });
  execFileSync('git', ['clone', '--quiet', '--bare', repo, bare]);
  const tree = rev => execFileSync('git', ['-C', bare, 'rev-parse', rev + '^{tree}'], { encoding: 'utf8' }).trim();
  const firstTree = tree(first);
  const secondTree = tree(second);
  treeDependencyPreparer({ repo: bare, state })(firstTree);
  const pending = Promise.withResolvers();
  const grant = Promise.withResolvers();
  const firstGrants = [];
  const originalSpawn = childProcess.spawn;
  const admission = t.mock.method(childProcess, 'spawn', (launcher, args, options) => {
    if (!launcher.endsWith('/hstack-exec') || !args.includes('--heavyweight-admission')) return originalSpawn(launcher, args, options);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    const [executable, ...argv] = args.slice(args.indexOf('--') + 1);
    const request = JSON.parse(options.env.HAPPIER_COMMIT_TYPECHECK_WORKER_REQUEST);
    if (request.trees[0] === firstTree) firstGrants.push(args.find(arg => arg.startsWith('--class=')));
    const locks = JSON.parse(args.find(arg => arg.startsWith('--workspace-locks='))?.split('=')[1] ?? '[]');
    void (async () => {
      if (request.trees[0] === firstTree && args.includes('--class=compilation-server')) {
        pending.resolve();
        await grant.promise;
      }
      const resources = await tryWorkspaceBuildResources({ locks, env: options.env });
      assert.equal(resources.acquired, true);
      try {
        const payload = originalSpawn(executable, argv, { ...options, env: resources.env });
        payload.stdout?.pipe(child.stdout);
        return (await once(payload, 'close'))[0];
      } finally {
        await resources.release();
      }
    })().then(status => child.emit('close', status), error => child.emit('error', error));
    return child;
  });
  syncBuiltinESMExports();
  const env = { HOME: home, HAPPIER_DEV_TARGET_EXECUTION: '1', REPLAY_FIXTURE_COMPILES: compiles };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const run = rev => commitPackageTypecheckMain(['--worker-rows', '--slug=fixture', '--lane=replay',
    '--scope=' + scope, '--packages=' + scope, '--tree=' + rev, '--side=reader', '--ref=HEAD']);
  const queued = run(firstTree);
  try {
    assert.equal(await Promise.race([pending.promise.then(() => true), queued.then(() => false)]), true);
    assert.equal(isWorkspaceBundleLockActive(lockPath), false, 'a capacity waiter still owns the replay worktree');
    assert.equal(await run(secondTree), 0);
    assert.equal(await readFile(compiles, 'utf8'), 'second\n');
    grant.resolve();
    assert.equal(await queued, 0);
    assert.equal(await readFile(compiles, 'utf8'), 'second\nfirst\n');
    assert.deepEqual(firstGrants, ['--class=compilation-server']);
  } finally {
    grant.resolve();
    try { await queued; } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      admission.mock.restore();
      syncBuiltinESMExports();
    }
  }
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
