import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  COMMIT_COHERENCE_RESULT,
  kickRollingHeadTypecheck,
  queueCommitGateReport,
  rollingBroadReport,
  runRollingHeadBatches,
  treeDependencyPreparer,
  treeTypechecker,
  workerCommitTypeCoherence,
} from './commitPackageTypecheck.mjs';

async function createGateFixtureRepo(t) {
  const repo = await mkdtemp(join(tmpdir(), 'happier-w79-gate-opt-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.name', 'W79 Gate Opt Test');
  git('config', 'user.email', 'w79-gate-opt@example.invalid');
  const write = async (path, content) => {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  };
  const pkg = async (dir, name, dependencies = {}, extra = {}) => {
    await write(`${dir}/package.json`, JSON.stringify({
      name,
      scripts: { typecheck: 'tsc' },
      dependencies,
      ...extra,
    }, null, 2));
    await write(`${dir}/tsconfig.json`, '{}');
    await write(`${dir}/src/index.ts`, `export const ${name.replace(/[^a-z0-9]/giu, '_')} = 1;\n`);
  };
  await write('package.json', JSON.stringify({ name: 'monorepo', private: true, scripts: { test: 'vitest' } }, null, 2));
  await write('pnpm-lock.yaml', 'lockfileVersion: 9.0\n');
  await write('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n  - "apps/*"\n');
  await pkg('packages/protocol', '@x/protocol');
  await pkg('packages/shared', '@x/shared', { '@x/protocol': 'workspace:*' });
  await pkg('packages/unrelated', '@x/unrelated');
  await pkg('apps/cli', '@x/cli', { '@x/shared': 'workspace:*' });
  await pkg('apps/ui', '@x/ui');
  git('add', '-A');
  git('commit', '-qm', 'initial fixture');
  const commit = async (path, content, message = `update ${path}`) => {
    await write(path, content);
    git('add', '--', path);
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const writeCandidateTree = async (path, content) => {
    const tempIndex = join(repo, '.git', `w79-index-${process.pid}-${Math.random().toString(16).slice(2)}`);
    const env = { ...process.env, GIT_INDEX_FILE: tempIndex };
    try {
      execFileSync('git', ['read-tree', 'HEAD'], { cwd: repo, env });
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: content, encoding: 'utf8' }).trim();
      execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], { cwd: repo, env });
      return execFileSync('git', ['write-tree'], { cwd: repo, env, encoding: 'utf8' }).trim();
    } finally {
      rmSync(tempIndex, { force: true });
    }
  };
  return { repo, git, write, commit, writeCandidateTree };
}

function makePausedCoherenceTransport(expectedBaseTree, expectedTree, onStart) {
  let dispatchCount = 0;
  return {
    get dispatchCount() { return dispatchCount; },
    ssh: worker => ({ alias: worker, config: '/dev/null' }),
    listRefs: () => '',
    push: () => ({ status: 0 }),
    dispatch: async (_worker, _args, _ssh, _tooling, signal) => {
      dispatchCount += 1;
      await onStart(signal);
      if (signal?.aborted) {
        throw signal.reason ?? new Error('aborted');
      }
      const verdict = {
        base: expectedBaseTree,
        tree: expectedTree,
        changed: 1,
        roots: 1,
        ms: 5,
        fresh: [],
        resolved: [],
        unowned: [],
      };
      return { status: 0, stdout: `${COMMIT_COHERENCE_RESULT}${JSON.stringify(verdict)}\n` };
    },
  };
}

// --- B1 / Prompt-A4: Project-scoped invalidation for workerCommitTypeCoherence ---

test('B1/A4 RED guard: workerCommitTypeCoherence still aborts when HEAD touches an affected project, transitive dependency, or root config', { skip: process.platform === 'win32' }, async t => {
  for (const [label, headPath, headContent, projects] of [
    ['direct project source', 'apps/cli/src/other.ts', 'export const other = 2;\n', ['apps/cli']],
    ['transitive workspace dependency source', 'packages/protocol/src/types.ts', 'export type Token = string;\n', ['apps/cli']],
    ['root lockfile', 'pnpm-lock.yaml', 'lockfileVersion: 9.0\n# updated\n', ['apps/cli']],
    ['empty projects fails closed on any broad path', 'apps/ui/src/screen.ts', 'export const screen = 2;\n', []],
  ]) {
    const { repo, git, commit, writeCandidateTree } = await createGateFixtureRepo(t);
    const state = await mkdtemp(join(tmpdir(), 'happier-w79-b1-abort-'));
    t.after(() => rm(state, { recursive: true, force: true }));
    const base = git('rev-parse', 'HEAD');
    const baseTree = git('rev-parse', `${base}^{tree}`);
    const candidateTree = await writeCandidateTree('apps/cli/src/index.ts', 'export const _x_cli = 42;\n');
    const transport = makePausedCoherenceTransport(baseTree, candidateTree, async signal => {
      await commit(headPath, headContent, `concurrent ${label}`);
      // Wait briefly for followRollingRef watcher to fire abort.
      await new Promise(resolve => {
        if (signal?.aborted) return resolve();
        const timer = setTimeout(resolve, 400);
        signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    });
    const compare = workerCommitTypeCoherence({ repo, state, workers: ['nl3'], transport, log: () => {} });
    await assert.rejects(
      () => compare({ base, tree: candidateTree, projects, followHead: true }),
      /Full coherence superseded by compiler inputs at HEAD/u,
      `expected abort for ${label}`,
    );
  }
});

test('B1/A4 GREEN: workerCommitTypeCoherence does NOT abort on disjoint workspace or test-only HEAD commits', { skip: process.platform === 'win32' }, async t => {
  for (const [label, headPath, headContent] of [
    ['disjoint workspace source', 'apps/ui/src/screen.ts', 'export const screen = 99;\n'],
    ['disjoint test-only file', 'packages/unrelated/src/unrelated.test.ts', 'export const testOnly = 1;\n'],
    ['unrelated test-only file in same workspace', 'apps/cli/src/unrelated.test.ts', 'export const testOnly = 2;\n'],
  ]) {
    const { repo, git, commit, writeCandidateTree } = await createGateFixtureRepo(t);
    const state = await mkdtemp(join(tmpdir(), 'happier-w79-b1-keep-'));
    t.after(() => rm(state, { recursive: true, force: true }));
    const base = git('rev-parse', 'HEAD');
    const baseTree = git('rev-parse', `${base}^{tree}`);
    const candidateTree = await writeCandidateTree('apps/cli/src/index.ts', 'export const _x_cli = 42;\n');
    const transport = makePausedCoherenceTransport(baseTree, candidateTree, async signal => {
      await commit(headPath, headContent, `concurrent ${label}`);
      // Allow fs watcher events to flush and verify no abort occurs.
      await new Promise(resolve => {
        if (signal?.aborted) return resolve();
        const timer = setTimeout(resolve, 250);
        signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    });
    const compare = workerCommitTypeCoherence({ repo, state, workers: ['nl3'], transport, log: () => {} });
    const result = await compare({ base, tree: candidateTree, projects: ['apps/cli'], followHead: true });
    assert.equal(result.tree, candidateTree, `expected completion without abort for ${label}`);
    assert.deepEqual(result.fresh, []);
    assert.equal(transport.dispatchCount, 1);
  }
});

test('a named comparison of HEAD\'s tree keeps its verdict when HEAD changes its compiler inputs', { skip: process.platform === 'win32' }, async t => {
  // Lanes judge a fixed pair; only the publication gate follows HEAD (12-15: two queue-first
  // security typechecks ended exit 75 at admission #3 and #4 after a landing).
  const { repo, git, commit, writeCandidateTree } = await createGateFixtureRepo(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-w79-fixed-pair-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const base = git('rev-parse', 'HEAD');
  const baseTree = git('rev-parse', `${base}^{tree}`);
  const candidateTree = await writeCandidateTree('apps/cli/src/index.ts', 'export const _x_cli = 42;\n');
  const transport = makePausedCoherenceTransport(baseTree, candidateTree, async signal => {
    await commit('apps/cli/src/other.ts', 'export const other = 2;\n', 'concurrent project source');
    await new Promise(resolve => {
      if (signal?.aborted) return resolve();
      const timer = setTimeout(resolve, 400);
      signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  });
  const compare = workerCommitTypeCoherence({ repo, state, workers: ['nl3'], transport, log: () => {} });
  const result = await compare({ base, tree: candidateTree, projects: ['apps/cli'] });
  assert.equal(result.tree, candidateTree);
  assert.equal(result.base, base);
  assert.equal(transport.dispatchCount, 1);
});

// --- A4 / Prompt-A5: rollingBroadReport stops retrying byte-identical exit=75, retries on ANY changed input ---

test('A4/A5: rollingBroadReport skips byte-identical exit=75 retries and retries when any input changes', { skip: process.platform === 'win32' }, async t => {
  const { repo, git, write, commit } = await createGateFixtureRepo(t);
  const base = git('rev-parse', 'HEAD');
  const first = await commit('packages/protocol/src/index.ts', 'export const v = 2;\n');
  const state = await mkdtemp(join(tmpdir(), 'happier-w79-a5-broad-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const countFile = join(state, 'replay-count');
  const runner = 'scripts/workspaces/runCommitPostChecks.sh';
  await write(runner, `printf '1\\n' >> "${countFile}"\nexit 75\n`);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const logs = [];
  const replayCount = () => existsSync(countFile) ? readFileSync(countFile, 'utf8').trim().split('\n').filter(Boolean).length : 0;

  // 1st attempt: executes and records terminal exit=75 for (base, first).
  assert.equal(await rollingBroadReport({ repo, env, recorded: base, head: first, log: msg => logs.push(msg) }), 75);
  assert.equal(replayCount(), 1);

  // 2nd & 3rd attempts with byte-identical inputs: MUST NOT re-spawn runCommitPostChecks.sh!
  assert.equal(await rollingBroadReport({ repo, env, recorded: base, head: first, log: msg => logs.push(msg) }), 75);
  assert.equal(await rollingBroadReport({ repo, env, recorded: base, head: first, log: msg => logs.push(msg) }), 75);
  assert.equal(replayCount(), 1, 'byte-identical failing inputs must not trigger a retry storm');
  const incompleteLines = readFileSync(join(state, 'verdicts.log'), 'utf8')
    .split('\n').filter(line => line.includes('BROAD-REPORT-incomplete'));
  assert.equal(incompleteLines.length, 1, 'must not spam duplicate BROAD-REPORT-incomplete lines');

  // Changed input #1: new commit at head -> MUST retry!
  const second = await commit('packages/protocol/src/index.ts', 'export const v = 3;\n');
  assert.equal(await rollingBroadReport({ repo, env, recorded: base, head: second, log: msg => logs.push(msg) }), 75);
  assert.equal(replayCount(), 2, 'changed head commit must retry');

  // Changed input #2: different recorded base -> MUST retry!
  assert.equal(await rollingBroadReport({ repo, env, recorded: first, head: second, log: msg => logs.push(msg) }), 75);
  assert.equal(replayCount(), 3, 'changed base commit must retry');

  // Changed input #3: runCommitPostChecks.sh modified on disk -> MUST retry and clear marker on success!
  await write(runner, `printf '1\\n' >> "${countFile}"\nexit 0\n`);
  assert.equal(await rollingBroadReport({ repo, env, recorded: first, head: second, log: msg => logs.push(msg) }), 0);
  assert.equal(replayCount(), 4, 'changed replay script must retry');
  assert.equal(readFileSync(join(state, 'rolling-head-broad'), 'utf8').trim(), second);
});

// --- W77 A5 (clean half): prepareExactTreeFeaturePolicies skips redundant Node spawn ---

test('W77 A5: treeTypechecker skips redundant feature-policy child spawns when policy inputs and generated output are unchanged', async t => {
  const { repo, git, write, commit } = await createGateFixtureRepo(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-w79-a5-policy-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  const runsFile = join(state, 'policy-runs');
  await write('.github/feature-policy/preview.json', JSON.stringify({ buildPolicy: { allow: ['a'], deny: [] } }));
  await write('.github/feature-policy/production.json', JSON.stringify({ buildPolicy: { allow: ['b'], deny: [] } }));
  await write('packages/protocol/scripts/generate-embedded-feature-policies.mjs', `
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
appendFileSync(${JSON.stringify(runsFile)}, 'run\\n');
const preview = readFileSync('.github/feature-policy/preview.json', 'utf8');
const out = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, '// generated: ' + preview + '\\n');
`);
  git('add', '-A');
  git('commit', '-qm', 'add feature policy fixture');

  const c1 = await commit('packages/protocol/src/index.ts', 'export const v = 10;\n');
  const c2 = await commit('packages/protocol/src/index.ts', 'export const v = 11;\n');
  const tree = rev => git('rev-parse', `${rev}^{tree}`);
  const runCount = () => existsSync(runsFile) ? readFileSync(runsFile, 'utf8').trim().split('\n').filter(Boolean).length : 0;

  const { rowsAt } = treeTypechecker({
    repo, state, env: process.env, log: () => {},
    bootstrap: () => { execFileSync('mkdir', ['-p', join(state, 'worktree', 'node_modules')]); },
    compile: () => ({ rows: [], ms: 1 }),
  });

  // 1st compile: generates policy file (count = 1).
  rowsAt(tree(c1), ['packages/protocol'], 'first');
  assert.equal(runCount(), 1);

  // 2nd compile on different source tree with identical policy inputs & existing output: skips spawn (count stays 1)!
  rowsAt(tree(c2), ['packages/protocol'], 'second');
  assert.equal(runCount(), 1, 'unchanged policy inputs must skip redundant node child spawn');

  // Policy file changes: MUST re-run generator (count = 2)!
  const c3 = await commit('.github/feature-policy/preview.json', JSON.stringify({ buildPolicy: { allow: ['a', 'c'], deny: [] } }));
  rowsAt(tree(c3), ['packages/protocol'], 'policy-changed');
  assert.equal(runCount(), 2, 'changed feature policy must re-run generator');

  // Output deleted from worktree: MUST re-run generator (count = 3)!
  const c4 = await commit('packages/protocol/src/index.ts', 'export const v = 12;\n');
  rmSync(join(state, 'worktree', 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts'), { force: true });
  rowsAt(tree(c4), ['packages/protocol'], 'output-deleted');
  assert.equal(runCount(), 3, 'missing generated output must re-run generator');
});

// --- W77 B3: treeDependencyPreparer scopes package.json hash to install-relevant fields ---

test('W77 B3: treeDependencyPreparer skips reinstall on non-install package.json edits and still reinstalls on dependency/lifecycle/version/lockfile/schema changes', async t => {
  const { repo, git, commit } = await createGateFixtureRepo(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-w79-b3-deps-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  t.after(() => { try { git('worktree', 'unlock', join(state, 'worktree')); git('worktree', 'remove', '--force', join(state, 'worktree')); } catch {} });
  let installs = 0;
  const bootstrap = () => {
    installs += 1;
    execFileSync('mkdir', ['-p', join(state, 'worktree', 'node_modules')]);
  };
  const prepare = treeDependencyPreparer({ repo, state, env: process.env, log: () => {}, bootstrap });
  const tree = rev => git('rev-parse', `${rev}^{tree}`);

  const t0 = git('rev-parse', 'HEAD');
  assert.equal(prepare(tree(t0)), true);
  assert.equal(installs, 1);

  // Non-install package.json edit (exports, description, scripts.lint, main, types) -> NO reinstall!
  const nonInstall = await commit('packages/protocol/package.json', JSON.stringify({
    name: '@x/protocol',
    description: 'updated docs metadata',
    main: './dist/index.js',
    types: './dist/index.d.ts',
    exports: { '.': './dist/index.js', './extra': './dist/extra.js' },
    scripts: { typecheck: 'tsc', lint: 'oxlint', test: 'vitest' },
    dependencies: {},
  }, null, 2));
  assert.equal(prepare(tree(nonInstall)), false, 'non-install package.json edits must not trigger reinstall');
  assert.equal(installs, 1);

  // Install-relevant changes MUST still trigger reinstall:
  const depChange = await commit('packages/protocol/package.json', JSON.stringify({
    name: '@x/protocol',
    scripts: { typecheck: 'tsc', lint: 'oxlint' },
    dependencies: { zod: '^3.24.0' },
  }, null, 2));
  assert.equal(prepare(tree(depChange)), true, 'dependency change must reinstall');
  assert.equal(installs, 2);

  const postinstallChange = await commit('packages/protocol/package.json', JSON.stringify({
    name: '@x/protocol',
    scripts: { typecheck: 'tsc', postinstall: 'node setup.mjs' },
    dependencies: { zod: '^3.24.0' },
  }, null, 2));
  assert.equal(prepare(tree(postinstallChange)), true, 'postinstall script change must reinstall');
  assert.equal(installs, 3);

  const versionChange = await commit('packages/protocol/package.json', JSON.stringify({
    name: '@x/protocol',
    version: '2.0.0',
    scripts: { typecheck: 'tsc', postinstall: 'node setup.mjs' },
    dependencies: { zod: '^3.24.0' },
  }, null, 2));
  assert.equal(prepare(tree(versionChange)), true, 'version change must reinstall');
  assert.equal(installs, 4);

  const schemaChange = await commit('apps/server/prisma/schema.prisma', 'model Example { id Int @id }\n');
  assert.equal(prepare(tree(schemaChange)), true, 'Prisma schema change must reinstall');
  assert.equal(installs, 5);

  const malformed = await commit('packages/protocol/package.json', '{ invalid json');
  assert.equal(prepare(tree(malformed)), true, 'malformed package.json must fail closed and reinstall');
  assert.equal(installs, 6);
});

// --- W77 C3: kickRollingHeadTypecheck does not spawn --rolling-prune-reports; green rolling prunes in-process ---

test('W77 C3: kickRollingHeadTypecheck omits redundant --rolling-prune-reports spawn and green rolling batch prunes covered exact queue entries in-process', async t => {
  const { repo, git, commit } = await createGateFixtureRepo(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-w79-c3-prune-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };

  const detached = [];
  const spawnMock = t.mock.method(childProcess, 'spawn', (_program, args) => {
    detached.push(args.slice(1));
    return { unref() {} };
  });
  syncBuiltinESMExports();
  try {
    kickRollingHeadTypecheck({ repo, env });
    assert.ok(detached.some(args => args[0] === '--rolling' && args.includes('--follow')));
    assert.ok(detached.some(args => args[0] === '--rolling-reports'));
    assert.ok(!detached.some(args => args[0] === '--rolling-prune-reports'),
      `expected --rolling-prune-reports not to be spawned on kick, got: ${JSON.stringify(detached)}`);
  } finally {
    spawnMock.mock.restore();
    syncBuiltinESMExports();
  }

  // Only the real batch may provide coverage. An earlier RED must leave the request pending.
  const dirty = await commit('packages/unrelated/src/index.ts', 'export const v: number = "broken";\n');
  await queueCommitGateReport({ repo, env, commit: dirty });
  const head = await commit('packages/protocol/src/index.ts', 'export const v = 99;\n');
  await queueCommitGateReport({ repo, env, commit: head });
  const tree = git('rev-parse', 'HEAD^{tree}');
  const remoteForScope = () => async (treeId, dirs) => new Map(dirs.map(dir => [dir,
    dir === 'packages/unrelated' || (treeId === tree && dir === 'packages/protocol')
      ? [{ file: `${dir}/src/index.ts`, line: 1, column: 14, code: 2322, text: 'invalid assignment' }] : []]));
  const options = { repo, env, log: () => {}, post: () => {}, follow: false, remoteForScope };
  const red = await runRollingHeadBatches(options);
  assert.equal(red, 10);
  assert.equal(readFileSync(join(state, 'gate-report-queue'), 'utf8'), `exact ${dirty}\nexact ${head}\n`);
  await commit('packages/protocol/src/index.ts', 'export const v = 100;\n');
  const status = await runRollingHeadBatches(options);
  assert.equal(status, 0);
  assert.equal(readFileSync(join(state, 'gate-report-queue'), 'utf8'), `exact ${dirty}\n`,
    'a relative green batch covers only workspaces without existing diagnostics');
});
