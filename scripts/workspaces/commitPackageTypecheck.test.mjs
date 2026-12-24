// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs, { existsSync, readFileSync } from 'node:fs';
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, watch, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { inspectDependencyRefresh, publishDependencyRefreshMarker } from '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
import { isWorkspaceBundleLockActive, withWorkspaceBundleLock } from './workspaceBundleLock.mjs';
import { runCommitGate } from './commitGate.mjs';
import { BOARD_PATH } from '../board/postBoardEntry.mjs';
import { resolveTypeScriptCliInvocation } from './resolveTypeScriptCliInvocation.mjs';
import { workerRowsCpuTimes } from './workerRowsProgress.mjs';
import { kickRollingHeadTypecheck, GIT_WORKER_TOOL_PATHS, attributeRollingRange, commitGateTypecheck, commitGateTypecheckPlan, retireCommitGateReports, queueCommitGateReport, runGitTypecheckWorker, workerTreeRows, treeDependencyPreparer, treeTypechecker, commitPackageTypecheckRefuses, nextRollingScope, runRollingVerdictRound, commitTypecheckApps, commitTypecheckPackages, packageTypecheckRows, readRollingRuntimeEntryVerdict, rollingBroadReport, rollingHeadTypecheckPass, rollingRuntimeEntryLoads } from './commitPackageTypecheck.mjs';

async function extractWorkerTools(repo, target) {
  const archive = join(target, 'worker-tools.tar');
  try {
    execFileSync('git', ['archive', `--output=${archive}`, 'HEAD', '--', ...GIT_WORKER_TOOL_PATHS], { cwd: repo });
    execFileSync('tar', ['-xf', archive, '-C', target]);
  } finally {
    await rm(archive, { force: true });
  }
}

test('a linked checkout reaches the ranked gate and rolling app workers through their distinct resource classes', { skip: process.platform === 'win32' }, async t => {
  const { workerCommitTypeCoherence, prepareExactTreeSubmission, runExactTreeValidation, COMMIT_GATE_TYPECHECK_ENTRY } = await import('./commitPackageTypecheck.mjs');
  const root = await mkdtemp(join(tmpdir(), 'happier-linked-gate-worker-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, 'primary');
  const linked = join(root, 'linked');
  const bin = join(root, 'bin');
  const sshAttempts = join(root, 'ssh-attempts');
  await Promise.all([mkdir(repo), mkdir(bin)]);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Gate fixture');
  git('config', 'user.email', 'gate@example.invalid');
  git('commit', '--allow-empty', '-qm', 'basis');
  git('worktree', 'add', '--detach', linked, 'HEAD');
  const launcher = join(repo, 'apps/stack/bin/hstack-exec');
  const commandPolicy = 'apps/stack/scripts/utils/dev_targets/remote_commands.mjs';
  await mkdir(dirname(join(repo, commandPolicy)), { recursive: true });
  await symlink(fileURLToPath(new URL('../../' + commandPolicy, import.meta.url)), join(repo, commandPolicy));
  await mkdir(dirname(launcher), { recursive: true });
  await writeFile(launcher, `#!/bin/sh
case "$1" in
  --execution-workers-with-resource-floors=runtime-build)
    printf '%s\\000' nl1 fixture-exact /dev/null /tmp /usr/bin 0 0 ;;
  --execution-workers-with-memory-floor=gate-type-coherence)
    printf '%s\\000' nl3 fixture-worker-a /dev/null /tmp /usr/bin 0 nl1 fixture-worker-b /dev/null /tmp /usr/bin 0 ;;
  --execution-workers-with-memory-floor=compilation)
    printf '%s\\000' mac-host fixture-unranked /dev/null /tmp /usr/bin 0 linux1 fixture-generic /dev/null /tmp /usr/bin 0 ;;
  --execution-workers-with-memory-floor=gate-package-typecheck)
    printf '%s\\000' mac-host fixture-unranked /dev/null /tmp /usr/bin 0 nl1 fixture-gate /dev/null /tmp /usr/bin 0 ;;
  --execution-workers-with-memory-floor=compilation-cli|--execution-workers-with-memory-floor=compilation-server)
    printf '%s\\000' mac-host fixture-unranked /dev/null /tmp /usr/bin 0 windows2-linux fixture-app /dev/null /tmp /usr/bin 0 ;;
  --execution-worker-endpoints=focused-validation|--execution-worker-endpoints=focused-validation-ui|--execution-worker-endpoints=focused-validation-cli)
    [ "$PWD" = "$HAPPIER_GATE_TEST_PRIMARY" ] || exit 1
    case "\${HAPPIER_GATE_TEST_ENDPOINT_FAILURE-}" in
      unknown-option)
        printf '[preferred-execution] unknown executor option: %s; command arguments belong after --\\n' "$1" >&2
        exit 64 ;;
      control-stdin)
        printf '%s\\n' '[preferred-execution] runtime build dispatch requires --control-stdin' >&2
        exit 64 ;;
      configuration) exit 1 ;;
    esac
    printf '%s\\000' nl3 fixture-other /dev/null /tmp /usr/bin 0 0 /other/runner nl4 fixture-scoped /dev/null /tmp /usr/bin 0 '' /deployed/runner nl2 fixture-nl2 /dev/null /tmp /usr/bin 0 20000000000 /nl2/runner ;;
  --select-git-worker)
    case "$*" in
      *'--class=compilation-cli --identity-cwd=. --projects=apps/cli --identity-arg=node --identity-arg=scripts/workspaces/checkCommitTypeCoherence.mjs '*|*'--class=compilation-server --identity-cwd=. --projects=apps/server --identity-arg=node --identity-arg=scripts/workspaces/checkCommitTypeCoherence.mjs '*)
        printf 'windows2-linux\\n'; exit 0 ;;
      *'--class=compilation --identity-cwd=. --projects=packages/protocol --identity-arg=node --identity-arg=scripts/workspaces/checkCommitTypeCoherence.mjs '*)
        printf 'linux1\\n'; exit 0 ;;
      *'--class=compilation-cli --identity-cwd=. --projects=apps/cli --identity-arg=node --identity-arg=scripts/workspaces/commitPackageTypecheck.mjs '*|*'--class=compilation-server --identity-cwd=. --projects=apps/server --identity-arg=node --identity-arg=scripts/workspaces/commitPackageTypecheck.mjs '*)
        printf 'windows2-linux\\n'; exit 0 ;;
      *'--class=compilation --identity-cwd=. --projects=packages/a
packages/b --identity-arg=node --identity-arg=scripts/workspaces/commitPackageTypecheck.mjs '*)
        printf 'linux1\\n'; exit 0 ;;
      *'--class=gate-package-typecheck --identity-cwd=. --projects=packages/a
packages/b --identity-arg=node --identity-arg=scripts/workspaces/commitGateTypecheck.mjs '*)
        printf 'nl1\\n'; exit 0 ;;
      '--select-git-worker --cwd=apps/cli -- pnpm run typecheck'|'--select-git-worker --cwd=apps/server -- pnpm run typecheck')
        printf 'windows2-linux\\n'; exit 0 ;;
    esac
    for arg do [ "$arg" != '--class=gate-type-coherence' ] || { printf 'nl1\\n'; exit 0; }; done
    exit 64 ;;
esac
`, { mode: 0o755 });
  // Stop at the real SSH process boundary, after worker selection.
  await writeFile(join(bin, 'ssh'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HAPPIER_GATE_TEST_SSH_ATTEMPTS"\nexit 1\n', { mode: 0o755 });
  const searchPath = process.env.PATH;
  const originalAttempts = process.env.HAPPIER_GATE_TEST_SSH_ATTEMPTS;
  process.env.PATH = `${bin}:${searchPath}`;
  process.env.HAPPIER_GATE_TEST_SSH_ATTEMPTS = sshAttempts;
  t.after(() => {
    process.env.PATH = searchPath;
    if (originalAttempts === undefined) delete process.env.HAPPIER_GATE_TEST_SSH_ATTEMPTS;
    else process.env.HAPPIER_GATE_TEST_SSH_ATTEMPTS = originalAttempts;
  });
  const tree = git('rev-parse', 'HEAD^{tree}');
  const input = {
    repo: linked, toolingTree: tree,
    request: { component: '.', resourceClass: 'focused-validation', command: ['node', '--test'], tests: [], green: tree },
  };
  const submissionEnv = { ...process.env, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl4',
    HAPPIER_GATE_TEST_PRIMARY: repo };
  const exactSubmission = failure => prepareExactTreeSubmission({
    ...input, env: { ...submissionEnv, HAPPIER_GATE_TEST_ENDPOINT_FAILURE: failure },
  });
  await t.test('a primary without scoped inventory refuses before an offer or transfer', async () => {
    assert.deepEqual(await exactSubmission('unknown-option'), { code: 'worker-unavailable' });
    assert.equal(existsSync(sshAttempts), false);
  });
  await t.test('an endpoint query failure other than unsupported remains visible', async () => {
    await assert.rejects(() => exactSubmission('configuration'), { status: 1 });
    assert.equal(existsSync(sshAttempts), false);
  });
  await t.test('a usage error with status 64 still reports its original diagnostic', async () => {
    await assert.rejects(() => exactSubmission('control-stdin'), {
      status: 64, stderr: '[preferred-execution] runtime build dispatch requires --control-stdin\n',
    });
    assert.equal(existsSync(sshAttempts), false);
  });
  await t.test('scoped exact refuses an excluded pin and reports the projected alternatives', async t => {
    const logs = [];
    t.mock.method(console, 'error', message => logs.push(message));
    const result = await prepareExactTreeSubmission({
      ...input, env: { ...submissionEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'linux1 fixture-token' },
    });
    assert.deepEqual(result, { code: 'worker-unavailable' });
    const output = logs.join('\n');
    assert.match(output, /class=focused-validation\b/u);
    assert.match(output, /requested=linux1/u);
    assert.match(output, /eligible=nl3,nl4,nl2/u);
    assert.doesNotMatch(output, /fixture-token|fixture-scoped|\/deployed|\/dev\/null/u);
    assert.equal(existsSync(sshAttempts), false);
  });
  await t.test('legacy runtime-build exact reports an excluded worker before Git transfer', async t => {
    const logs = [];
    // The exported runner captures the current console callback as its log sink.
    t.mock.method(console, 'error', message => logs.push(message));
    const result = await runExactTreeValidation({
      ...input, request: { ...input.request, resourceClass: 'runtime-build' }, env: submissionEnv,
    });
    assert.equal(result.code, 'worker-unavailable');
    const output = logs.join('\n');
    assert.match(output, /class=runtime-build\b/u);
    assert.match(output, /requested=nl4\b/u);
    assert.match(output, /eligible=nl1\b/u);
    assert.equal(existsSync(sshAttempts), false);
  });
  await t.test('the configured nl2 worker can take a scoped exact-tree submission', async () => {
    const submission = await prepareExactTreeSubmission({
      ...input, env: { ...submissionEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl2' },
    });
    assert.deepEqual(submission.selection?.workers.map(worker => worker.name), ['nl2']);
  });
  await t.test('a source CLI offer names its worker store only for a committed claim-aware runner', async () => {
    const { CLI_SOURCE_ONLY_PREPARATION } = await import('../../apps/cli/scripts/vitestPreparation.mjs');
    const cli = { ...input.request, component: 'apps/cli', resourceClass: 'focused-validation-cli',
      command: ['pnpm', 'exec', 'vitest', 'run', 'src/unit.test.ts'], literalTests: ['src/unit.test.ts'],
      focusedWorktree: true, cliTestPreparations: { [tree]: { scope: CLI_SOURCE_ONLY_PREPARATION } } };
    const submit = async request => (await prepareExactTreeSubmission({ repo: linked, request, toolingRoot: repo,
      env: { ...submissionEnv, HAPPIER_COMMIT_TYPECHECK_DIR: join(root, 'fixture-store') } })).phaseRequests.GREEN;
    assert.equal((await submit(cli)).focusedSourceRepo, undefined);
    await mkdir(join(repo, 'scripts/testing'), { recursive: true });
    const seedRequest = { ...cli, seedFocusedCheckout: true };
    const seedInput = { repo: linked, request: seedRequest, toolingRoot: repo,
      env: { ...submissionEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl2' } };
    for (const change of [{ red: tree }, { cliTestPreparations: undefined }, { focusedWorktree: undefined }]) {
      assert.deepEqual(await prepareExactTreeSubmission({ ...seedInput, request: { ...seedRequest, ...change } }),
        { code: 'exact-tree-test-not-run' });
    }
    await writeFile(join(repo, 'scripts/testing/runExactTree.mjs'), 'delete process.env.HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED;');
    git('add', 'scripts/testing/runExactTree.mjs');
    git('commit', '-qm', 'support waiver only');
    assert.deepEqual(await prepareExactTreeSubmission(seedInput), { code: 'stale-launcher' });
    assert.equal(existsSync(sshAttempts), false);
    await cp(new URL('../testing/runExactTree.mjs', import.meta.url), join(repo, 'scripts/testing/runExactTree.mjs'));
    git('add', 'scripts/testing/runExactTree.mjs');
    git('commit', '-qm', 'support claimed checkouts');
    assert.match((await submit(cli)).focusedSourceRepo, /\/fixture-store\/repo\.git$/u);
    const seed = await prepareExactTreeSubmission(seedInput);
    assert.equal(seed.toolingTree, git('rev-parse', 'HEAD^{tree}'));
    assert.equal(seed.phaseRequests.GREEN.focusedSourceRepo, undefined, 'a seed must acquire the ordinary disk writer');
    assert.equal(seed.request.seedFocusedCheckout, true);
    assert.deepEqual(seed.selection.workers.map(worker => worker.name), ['nl2']);
    assert.equal(cli.seedFocusedCheckout, undefined);
    assert.equal((await submit({ ...cli, focusedWorktree: undefined })).focusedSourceRepo, undefined);
    assert.equal((await submit({ ...cli, cliTestPreparations: { [tree]: { scope: 'host-native' } } })).focusedSourceRepo, undefined);
  });
  await t.test('a UI pair with the same dependency layout offers each phase to the eligible worker pool', async () => {
    const submission = await prepareExactTreeSubmission({
      ...input,
      request: { ...input.request, component: 'apps/ui', preparationComponent: 'apps/ui', resourceClass: 'focused-validation-ui',
        red: tree, uiPairLayoutChanged: false },
      env: { ...submissionEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl3 nl4' },
    });
    assert.deepEqual(submission?.selection.workers.map(worker => worker.name), ['nl3', 'nl4']);
    assert.deepEqual(Object.keys(submission.phaseRequests), ['RED', 'GREEN']);
    assert.equal(existsSync(sshAttempts), false);
  });
  await t.test('scoped inventory reaches the primary launcher from linked tooling without an installation', async () => {
    // The test process has workspace packages and a source loader. A sparse
    // submitter has neither, including while decoding the worker endpoints.
    const source = fileURLToPath(new URL('../../', import.meta.url));
    await extractWorkerTools(source, linked);
    for (const path of [commandPolicy, 'apps/stack/scripts/utils/proc/admission_memory.mjs']) {
      await cp(join(source, path), join(linked, path));
    }
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
      const { prepareExactTreeSubmission } = await import('./scripts/workspaces/commitPackageTypecheck.mjs');
      const submission = await prepareExactTreeSubmission(JSON.parse(process.argv[1]));
      console.log(JSON.stringify(submission.selection));
    `, JSON.stringify(input)], { cwd: linked, encoding: 'utf8', env: { ...submissionEnv, NODE_OPTIONS: '' } });
    const selection = JSON.parse(output);
    assert.equal(selection.repo, repo);
    assert.deepEqual(selection.workers, [{
      name: 'nl4', connection: {
        alias: 'fixture-scoped', config: '/dev/null', cliHomeDir: '/tmp', remotePath: ['/usr/bin'],
        executorRepoDir: '/deployed/runner',
      },
    }]);
    assert.equal(existsSync(sshAttempts), false);
  });
  const coherence = { repo: linked, state: join(root, 'state') };
  const compare = workerCommitTypeCoherence({ ...coherence,
    env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_WORKERS: undefined } });
  for (const [projects, target] of [
    [[], 'fixture-worker-b'], [['.'], 'fixture-worker-b'], [['apps/cli', 'apps/server'], 'fixture-worker-b'],
    [['apps/cli'], 'fixture-app'], [['apps/server'], 'fixture-app'], [['packages/protocol'], 'fixture-generic'],
  ]) {
    await writeFile(sshAttempts, '');
    await assert.rejects(() => compare({ base: 'HEAD', tree, projects }), /worker-git-push-failed/u);
    assert.ok((await readFile(sshAttempts, 'utf8')).includes(target), projects.join(','));
  }
  const restrictedCompare = workerCommitTypeCoherence({ ...coherence,
    env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl3' } });
  await writeFile(sshAttempts, '');
  await assert.rejects(() => restrictedCompare({ base: 'HEAD', tree, projects: ['apps/cli'] }), /worker-unavailable/u);
  assert.equal(await readFile(sshAttempts, 'utf8'), '');
  for (const [scope, lane, expected, entry] of [
    ['apps/cli', '', 'fixture-app'],
    ['apps/server', '', 'fixture-app'],
    ['apps/cli', 'replay', 'fixture-app'],
    ['apps/server', 'attribution', 'fixture-app'],
    ['packages', 'replay', 'fixture-generic'],
    ['packages', 'gate', 'fixture-gate', COMMIT_GATE_TYPECHECK_ENTRY],
  ]) {
    await writeFile(sshAttempts, '');
    const readRows = workerTreeRows({ repo: linked, state: join(root, 'state'), scope, lane, entry, log: () => {},
      env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'mac-host linux1 windows2-linux nl1' } });
    await readRows(tree, scope === 'packages' ? ['packages/a', 'packages/b'] : [scope], 'head');
    const attempts = await readFile(sshAttempts, 'utf8');
    assert.doesNotMatch(attempts, /fixture-unranked/u, lane || scope);
    assert.match(attempts, new RegExp(expected), lane || scope);
  }
  await t.test('CLI replay refuses excluded pins using the effective compiler class', async () => {
    await writeFile(sshAttempts, '');
    const logs = [];
    const readRows = workerTreeRows({ repo: linked, state: join(root, 'state'), scope: 'apps/cli', lane: 'replay',
      env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'linux1 mac3-linux fixture-token' },
      log: message => logs.push(message),
    });
    const rows = await readRows(tree, ['apps/cli'], 'replay');
    assert.equal(rows.failures.get('apps/cli'), 'worker-unavailable');
    const output = logs.join('\n');
    assert.match(output, /class=compilation-cli\b/u);
    assert.match(output, /requested=linux1,mac3-linux/u);
    assert.match(output, /eligible=[^\n]*windows2-linux/u);
    assert.doesNotMatch(output, /fixture-token|fixture-app|\/dev\/null/u);
    assert.equal(await readFile(sshAttempts, 'utf8'), '');
  });
  await writeFile(sshAttempts, '');
  const restricted = workerTreeRows({ repo: linked, state: join(root, 'state'), scope: 'apps/cli', lane: 'replay',
    workers: ['mac-host'], log: () => {} });
  const rows = await restricted(tree, ['apps/cli'], 'head');
  assert.equal(rows.get('apps/cli'), undefined);
  assert.equal(await readFile(sshAttempts, 'utf8'), '');
  await t.test('a primary without a launcher still returns worker-unavailable', async t => {
    await rm(launcher);
    const logs = [];
    t.mock.method(console, 'error', message => logs.push(message));
    const env = { ...submissionEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: undefined,
      HAPPIER_COMMIT_TYPECHECK_DIR: join(root, 'state') };
    assert.deepEqual(await prepareExactTreeSubmission({ ...input, env }), { code: 'worker-unavailable' });
    const legacy = await runExactTreeValidation({
      ...input, request: { ...input.request, resourceClass: 'runtime-build' }, env,
    });
    assert.equal(legacy.code, 'worker-unavailable');
    assert.equal(logs.filter(line => line.includes('requested=auto eligible=none')).length, 2);
    assert.equal(await readFile(sshAttempts, 'utf8'), '');
  });
  await t.test('legacy exact refuses a checkout without a primary projection', async () => {
    // Substitute the Git process response for the absent primary.
    await writeFile(join(bin, 'git'), '#!/bin/sh\n[ "$*" = "worktree list --porcelain -z" ] || exit 97\n', { mode: 0o755 });
    const result = await runExactTreeValidation({
      ...input, request: { ...input.request, resourceClass: 'runtime-build' },
      env: { ...submissionEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: undefined,
        HAPPIER_COMMIT_TYPECHECK_DIR: join(root, 'state') },
    });
    assert.equal(result.code, 'worker-unavailable');
    assert.equal(await readFile(sshAttempts, 'utf8'), '');
  });
});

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

test('rolling CLI keeps one verifier owner without blocking manual worker replay', { skip: process.platform === 'win32' }, async t => {
  const { repo, commit } = await workspace(t);
  const head = await commit('packages/leaf/src/index.ts', 'export const value = 2;\n');
  const state = join(repo, 'state');
  const scratch = join(repo, 'scratch');
  const calls = join(state, 'worker-calls');
  const launcher = join(repo, 'apps/stack/bin/hstack-exec');
  const board = join(repo, 'scripts/board/postBoardEntry.mjs');
  await Promise.all([mkdir(state), mkdir(scratch), mkdir(dirname(launcher), { recursive: true }), mkdir(dirname(board), { recursive: true })]);
  // The worker-discovery boundary advertises no reachable worker. No other
  // invocation of the executor is needed or permitted to obtain a verdict.
  await writeFile(launcher, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$FIXTURE_WORKER_CALLS"\ncase "$1" in --execution-workers-with-memory-floor=*) exit 0 ;; *) exit 99 ;; esac\n`, { mode: 0o700 });
  await writeFile(board, '');
  for (const scope of ['apps__server', 'apps__cli', 'apps__ui', 'broad']) {
    await writeFile(join(state, `rolling-head-${scope}`), head + '\n');
  }
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state, P03_COMMIT_TREE_WORK_DIR: scratch, FIXTURE_WORKER_CALLS: calls };
  const run = (...args) => spawnSync(process.execPath, [entry, ...args], { cwd: repo, env, encoding: 'utf8' });
  await t.test('a legacy manual replay cannot block rolling startup', async () => {
    await withWorkspaceBundleLock(() => {
      const result = run('--rolling');
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /batch starting/u);
      assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), new RegExp(`ROLLING-HEAD status=INCOMPLETE .*head=${head} .*worker-`));
      assert.ok(readFileSync(calls, 'utf8').trim().split('\n').every(arg => arg === '--execution-workers-with-memory-floor=compilation'));
      assert.equal(existsSync(join(state, 'worktree')), false);
    }, { lockPath: join(state, 'worktree.lock') });
  });

  await t.test('a second rolling runner defers to a live legacy scope owner', async () => {
    await withWorkspaceBundleLock(() => {
      const result = run('--rolling');
      assert.equal(result.status, 75, result.stdout + result.stderr);
      assert.match(result.stderr, /a legacy rolling scope is still active/u);
    }, { lockPath: join(state, 'rolling-packages.lock') });
  });

  await t.test('a second rolling runner cannot enter after the first owns its singleton', async () => {
    await withWorkspaceBundleLock(() => {
      const result = run('--rolling');
      assert.equal(result.status, 75, result.stdout + result.stderr);
      assert.match(result.stderr, /rolling did not start/u);
    }, { lockPath: join(state, 'rolling.lock') });
  });

  await t.test('an up-to-date verifier explains its successful exit', async () => {
    await appendFile(join(state, 'verdicts.log'), `${new Date().toISOString()} ROLLING-HEAD status=GREEN base=${head} head=${head}\n`);
    execFileSync('git', ['update-ref', 'refs/happier/verified/v0.3', head], { cwd: repo });
    const before = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
    const result = run('--rolling');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, new RegExp(`up to date at ${head}`, 'u'));
    assert.equal(existsSync(calls) ? readFileSync(calls, 'utf8') : '', before, 'a current verifier need not query the worker pool');
  });

  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const baseTree = git('rev-parse', 'HEAD^^{tree}');
  const path = join(state, 'results', baseTree, 'packages__leaf.prepared-declarations.json');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ tree: baseTree, package: 'packages/leaf', rows: [], ms: 0 }));
  await writeFile(calls, '');
  await withWorkspaceBundleLock(() => {
    const replay = spawnSync(process.execPath, [entry, head], { cwd: repo, env, encoding: 'utf8', timeout: 5000 });
    assert.match(readFileSync(calls, 'utf8'), /^--execution-workers-with-memory-floor=compilation$/m);
    assert.equal(replay.status, 2, replay.error?.message ?? replay.stderr);
    assert.match(replay.stdout, /^UNAVAILABLE .* unavailable=1 /m);
    assert.equal(existsSync(join(state, 'local-replay')), false);
  }, { lockPath: join(state, 'rolling.lock') });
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

// P03-TYPECHECK-DEBT 2026-11-17: packages attribution waited ~1 h behind the apps/ui baseline compile. With HEAD moving
// during every pass, packages runs before each app pass, and the app scopes take turns so none is starved.
test('the rolling loop runs packages before every app pass and rotates the app scopes', () => {
  const order = [];
  let lastApp, lastScope;
  for (let pass = 0; pass < 8; pass++) {
    // HEAD moved during the previous pass, so every scope is behind again.
    const scope = nextRollingScope({ pending: ['packages', 'apps/server', 'apps/cli', 'apps/ui'], lastScope, lastApp });
    order.push(scope);
    lastScope = scope;
    if (scope !== 'packages') lastApp = scope;
  }
  assert.deepEqual(order, ['packages', 'apps/server', 'packages', 'apps/cli', 'packages', 'apps/ui', 'packages', 'apps/server']);
  assert.equal(nextRollingScope({ pending: ['apps/ui', 'apps/server'], lastScope: 'packages', lastApp: 'apps/server' }), 'apps/ui');
  assert.equal(nextRollingScope({ pending: ['packages'], lastScope: 'packages' }), 'packages');
  assert.equal(nextRollingScope({ pending: [], lastApp: 'apps/ui' }), undefined);
});

test('a failed app pass yields the next app turn even as HEAD keeps moving', async () => {
  const scopes = ['packages', 'apps/server', 'apps/cli', 'apps/ui'];
  const checkpoints = new Map();
  const order = [];
  const stalled = [];
  let revision = 0;
  await runRollingVerdictRound({
    scopes, head: () => String(revision), recorded: scope => checkpoints.get(scope),
    log: () => {}, onStalled: event => stalled.push(event),
    run: (scope, _before, head) => {
      order.push(scope);
      if (order.length === 6) for (const dir of scopes) checkpoints.set(dir, head);
      else {
        if (scope === 'packages') checkpoints.set(scope, head);
        revision += 1;
      }
      return scope === 'packages' ? 0 : 2;
    },
  });
  assert.deepEqual(stalled.slice(0, 3).map(event => event.scope), ['apps/server', 'apps/cli', 'apps/ui']);
  assert.deepEqual(order.slice(0, 4), ['packages', 'apps/server', 'apps/cli', 'apps/ui'], 'a moving HEAD cannot restart the rotation');
});

test('a temporary broad refusal retries after other pending scopes without moving HEAD', async () => {
  const calls = [];
  const stalled = [];
  const checkpoints = new Map([['broad', 'base'], ['apps/server', 'base']]);
  await runRollingVerdictRound({
    scopes: ['broad', 'apps/server'], head: () => 'head', recorded: scope => checkpoints.get(scope),
    log: () => {}, onStalled: event => stalled.push(event),
    run: (scope, base, current) => {
      calls.push([scope, base, current]);
      if (calls.length === 2) return 75;
      checkpoints.set(scope, current);
      return 0;
    },
  });
  assert.deepEqual(calls, [
    ['apps/server', 'base', 'head'], ['broad', 'base', 'head'], ['broad', 'base', 'head'],
  ]);
  assert.deepEqual(stalled, []);
});

test('an incomplete packages pass retries the same HEAD when the worker recovers', async () => {
  let checkpoint = 'base';
  const attempts = [];
  const stalls = [];
  await runRollingVerdictRound({
    scopes: ['packages'], head: () => 'target', recorded: () => checkpoint,
    log: () => {}, onStalled: stall => stalls.push(stall),
    run: async (scope, base, current) => {
      attempts.push([scope, base, current]);
      if (attempts.length === 1) return 2;
      checkpoint = current;
      return 0;
    },
  });
  assert.deepEqual(attempts, [['packages', 'base', 'target'], ['packages', 'base', 'target']]);
  assert.equal(checkpoint, 'target');
  assert.deepEqual(stalls, [{ scope: 'packages', head: 'target', status: 2 }]);
});

test('a deterministic failure stalls without consuming the temporary-recovery turn', async () => {
  const calls = [];
  const stalled = [];
  const stopped = await runRollingVerdictRound({
    scopes: ['packages'], head: () => 'target', recorded: () => 'base', log: () => {},
    onStalled: stall => stalled.push(stall),
    run: async (_scope, _base, head) => {
      calls.push(head);
      return { status: 2, retryable: false };
    },
  });
  assert.equal(stopped, 'target');
  assert.deepEqual(calls, ['target']);
  assert.deepEqual(stalled, [{ scope: 'packages', head: 'target', status: 2 }]);
});

test('packages and broad settle their recovery turns even while HEAD advances', async () => {
  const scopes = ['packages', 'apps/server', 'broad'];
  const checkpoints = new Map(scopes.map(scope => [scope, 'base']));
  const attempts = [];
  const stalled = [];
  let revision = 1;
  await runRollingVerdictRound({
    scopes, head: () => String(revision), recorded: scope => checkpoints.get(scope),
    log: () => {}, onStalled: event => stalled.push(event),
    run: (scope, _base, head) => {
      attempts.push([scope, head]);
      if (attempts.length === 9) {
        for (const dir of scopes) checkpoints.set(dir, head);
        return 0;
      }
      revision++;
      if (scope === 'apps/server') checkpoints.set(scope, head);
      return scope === 'packages' ? 2 : scope === 'broad' ? 75 : 0;
    },
  });
  assert.deepEqual(attempts.map(([scope]) => scope).slice(0, 6), [
    'packages', 'apps/server', 'broad', 'packages', 'apps/server', 'broad',
  ]);
  assert.deepEqual(stalled.map(({ scope, status }) => [scope, status]), [
    ['packages', 2], ['packages', 2], ['broad', 75],
  ]);
});

test('a persistent broad refusal preserves the last verdict and yields after recovery', async () => {
  const calls = [];
  const stalled = [];
  const stoppedAt = await runRollingVerdictRound({
    scopes: ['broad'], head: () => 'head', recorded: () => 'base', log: () => {},
    onStalled: event => stalled.push(event),
    run: (scope, base, head) => {
      calls.push({ scope, base, head });
      return calls.length < 3 ? 75 : 2;
    },
  });
  assert.equal(stoppedAt, 'head');
  assert.equal(calls.length, 2);
  assert.deepEqual(stalled, [{ scope: 'broad', head: 'head', status: 75 }]);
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

test('a rolling UI range surfaces and attributes a real TS2304 while another scope is stalled', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git', 'typecheck-state');
  const scope = 'apps/ui';
  const file = 'apps/ui/sources/actionAccountContext.ts';
  const checkpoint = join(state, 'rolling-head-apps__ui');
  const pending = join(state, 'attribution-pending-apps__ui.json');
  const old = 'export const old = unrelatedBaselineName;\n';
  await commit('apps/ui/package.json', '{"name":"@x/ui","scripts":{"typecheck":"tsc"}}');
  await commit('apps/ui/tsconfig.json', '{"compilerOptions":{"strict":true,"types":[]},"include":["sources"]}');
  const legacyBase = await commit(file, old);
  const base = await commit('docs/old.md', 'previous exact verdict');
  const posts = [];
  const logs = [];
  const compiled = [];
  const options = { repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, scope,
    bootstrap: () => {}, remote: null, post: entry => posts.push(entry), log: message => logs.push(message),
    compile: (worktree, dir) => {
      const cwd = join(worktree, dir);
      const args = ['--project', 'tsconfig.json', '--noEmit', '--pretty', 'false'];
      const { compilerPath } = resolveTypeScriptCliInvocation({ args, workspaceDir: cwd,
        env: { ...process.env, HAPPIER_TYPESCRIPT_COMPILER: 'microsoft' } });
      compiled.push(execFileSync('git', ['write-tree'], { cwd: worktree, encoding: 'utf8' }).trim());
      const result = spawnSync(process.execPath, [compilerPath, ...args], { cwd, encoding: 'utf8' });
      const rows = packageTypecheckRows(result, cwd, worktree);
      assert.ok(rows, result.stderr);
      return { rows, ms: 0 };
    } };
  await rollingHeadTypecheckPass(options);
  await writeFile(pending, JSON.stringify({ base: legacyBase, head: base }));
  const culprit = await commit(file, `${old}export const action = isDemoRuntimeInstalled();\n`);
  await commit('docs/a.md', 'more work');
  await commit('docs/b.md', 'more work');
  const head = await commit('docs/c.md', 'more work');
  let firstVerdict;
  const attributed = [];
  const stopped = await runRollingVerdictRound({
    scopes: ['broad', scope], head: () => head,
    recorded: dir => dir === scope ? readFileSync(checkpoint, 'utf8').trim() : base,
    log: options.log,
    run: async dir => {
      if (dir === 'broad') return 75;
      firstVerdict = await rollingHeadTypecheckPass({ ...options, attribute: false });
      return 0;
    },
  });
  for (;;) {
    const before = compiled.length;
    const result = await attributeRollingRange({ ...options, oneProbe: true });
    assert.ok(compiled.length - before <= 1, 'one worker probe per attribution turn');
    if (!result || (!result.deferred && !result.completed)) break;
    attributed.push(...result.attributions);
  }
  assert.equal(firstVerdict.fresh, 1, 'an earlier baseline TS2304 stays out of the delta');
  assert.equal(stopped, head, 'the unrelated broad scope still has a typed stall');
  assert.match(logs.join('\n'), new RegExp(`range ${base}\\.\\.${head}.*TS2304.*isDemoRuntimeInstalled`, 'u'));
  assert.ok(!logs.some(line => line.includes('unrelatedBaselineName')));
  assert.deepEqual(attributed.map(({ commit, rows }) => [commit, rows.map(row => [row.file, row.code])]),
    [[culprit, [[file, 2304]]]]);
  assert.match(logs.join('\n'), new RegExp(`attributed commit=${culprit}.*TS2304.*isDemoRuntimeInstalled`, 'u'));
  assert.match(posts[0], /apps\/ui type errors.*attribution pending/u);
  assert.match(posts[1], new RegExp(`new type errors from ${culprit.slice(0, 11)}`, 'u'));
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

test('app freshness alerts once until the oldest unchecked commit is fresh again', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git');
  const scope = 'apps/cli';
  const posts = [];
  const { syncRollingFreshness } = await import('./commitPackageTypecheck.mjs');
  const basis = await commit('doc-a', 'a');
  const first = await commit('doc-b', 'b');
  const next = await commit('doc-c', 'c');
  const committedAt = Number(execFileSync('git', ['show', '-s', '--format=%ct', first], { cwd: repo })) * 1000;
  const staleAt = committedAt + 2 * 60 * 60 * 1000;
  const sample = (checkpoint, head, now) => syncRollingFreshness({
    repo, state, scope, checkpoint, head, now, post: (...args) => posts.push(args),
  });
  assert.equal(sample(basis, first, staleAt - 1), 1);
  sample(basis, first, staleAt);
  sample(first, next, staleAt + 1000);
  assert.equal(posts.length, 1, 'a moving checkpoint can remain in the same stale episode');
  sample(next, next, staleAt + 1000);
  const after = await commit('doc-d', 'd');
  sample(next, after, staleAt + 5000);
  assert.equal(posts.length, 2, 'catching up permits a later episode to alert');
});

test('generated freshness alerts before the expanded writer has a checkpoint', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git');
  const { syncRollingFreshness } = await import('./commitPackageTypecheck.mjs');
  const basis = await commit('doc-a', 'a');
  const head = await commit('doc-b', 'b');
  await writeFile(join(state, 'rolling-head-generated'), basis);
  const committedAt = Number(execFileSync('git', ['show', '-s', '--format=%ct', head], { cwd: repo })) * 1000;
  const posts = [];
  syncRollingFreshness({ repo, state, scope: 'generated-outputs', head, now: committedAt + 2 * 60 * 60 * 1000,
    post: (...args) => posts.push(args) });
  assert.equal(posts.length, 1);
  assert.match(posts[0][3], new RegExp(basis, 'u'));
});

test('a pending runtime attribution cannot hold the UI verdict for a newer HEAD', async t => {
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'rolling-state') };
  const parent = await commit('README.md', 'base');
  const failed = await commit('apps/cli/src/index.ts', 'throw new Error("unknown route");');
  const newer = await commit('docs/new-head.md', 'next HEAD');
  const { promise: blocked, resolve: release } = Promise.withResolvers();
  const { promise: started, resolve: attributionStarted } = Promise.withResolvers();
  let head = failed;
  const posts = [];
  const attribution = rollingRuntimeEntryLoads({
    repo, env, head: failed, log: () => {}, post: entry => posts.push(entry), isCurrent: () => head === failed,
    probe: async (_base, revision) => {
      if (revision === parent) {
        attributionStarted();
        await blocked;
        return { findings: [], results: [{ graph: 'cli', status: 'passed' }] };
      }
      return { findings: ['cli: unknown route'], results: [{ graph: 'cli', status: 'failed' }] };
    },
  });
  await started;
  const checkpoints = new Map();
  const compiler = runRollingVerdictRound({
    scopes: ['packages', 'entry-loads', 'apps/ui'],
    head: () => head, recorded: scope => checkpoints.get(scope), log: () => {},
    run: async (scope, _before, current) => {
      if (scope === 'entry-loads') return await attribution;
      checkpoints.set(scope, current);
      head = newer;
      return 0;
    },
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checkpoints.get('apps/ui'), newer, 'UI must publish while first-parent attribution is pending');
    assert.deepEqual(readRollingRuntimeEntryVerdict({ repo, env }), {
      revision: failed, base: parent, status: 'RED',
    }, 'the exact runtime verdict must also publish before attribution finishes');
  } finally {
    release();
    await Promise.all([compiler, attribution]);
  }
  assert.equal(readRollingRuntimeEntryVerdict({ repo, env }).culprit, undefined);
  assert.deepEqual(posts, [], 'superseded attribution cannot page the old author');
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

test('the commit gate refuses only diagnostics the packet adds over its parent; base errors are never blamed and an unjudged worker never refuses', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-commit-gate-typecheck-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  // The worker boundary (tree push + the worker's compile) returns rows per package for a tree; here a table per tree.
  const rowsByTree = new Map();
  const requests = [];
  let reachable = true;
  // Several trees travel in one request: the answer is then keyed by tree.
  const remote = (treeIds, dirs) => {
    requests.push(treeIds);
    return new Map(treeIds.map(treeId => [treeId, new Map(dirs.map(dir => [dir, reachable ? rowsByTree.get(treeId) ?? [] : undefined]))]));
  };
  const known = { file: 'packages/plugins/codex/src/index.ts', line: 1, column: 1, code: 2339, text: 'known at the base' };
  const base = await commit('packages/plugins/codex/src/index.ts', 'export const value = 11;\n');
  rowsByTree.set(git('rev-parse', `${base}^{tree}`), [known]);
  const broken = await commit('packages/plugins/codex/src/index.ts', 'export const value = 11;\nexport const broken: string = 1;\n');
  rowsByTree.set(git('rev-parse', `${broken}^{tree}`), [known, { file: 'packages/plugins/codex/src/index.ts', line: 2, column: 14, code: 2322, text: "Type 'number' is not assignable to type 'string'." }]);
  const refused = await commitGateTypecheck({ repo, base: `${broken}^`, tree: broken, env, remote, log: () => {} });
  assert.equal(commitPackageTypecheckRefuses(refused), true);
  assert.deepEqual(refused.fresh.map(row => `${row.file}:${row.line}:TS${row.code}`), ['packages/plugins/codex/src/index.ts:2:TS2322'], 'the known base error is not blamed');
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), /GATE-REFUSED .*packages=packages\/plugins\/codex new=1 /u);
  // A packet that only moves the known error is accepted.
  const moved = await commit('packages/plugins/codex/src/index.ts', '// moved\nexport const value = 11;\n');
  rowsByTree.set(git('rev-parse', `${moved}^{tree}`), [{ ...known, line: 2 }]);
  assert.equal(commitPackageTypecheckRefuses(await commitGateTypecheck({ repo, base: `${moved}^`, tree: moved, env, remote, log: () => {} })), false);
  // The parent's rows come from the result cache when this host judged that tree before.
  assert.ok(requests.every(trees => trees.length >= 1), 'one worker request per check');
  assert.deepEqual(requests[0].length, 2, 'base and head travel in one request');
  assert.equal(requests.flat().filter(tree => tree === git('rev-parse', `${broken}^{tree}`)).length, 1, 'a tree is fetched from the worker once');
  // No worker could judge: unavailable, printed, not refused (the rolling owner still covers it).
  reachable = false;
  const later = await commit('packages/plugins/codex/src/index.ts', '// moved\nexport const value = 12;\n');
  const unjudged = await commitGateTypecheck({ repo, base: `${later}^`, tree: later, env, remote, log: () => {} });
  assert.deepEqual(unjudged.unavailable, ['packages/plugins/codex']);
  assert.equal(commitPackageTypecheckRefuses(unjudged), false);
  const lastVerdict = readFileSync(join(state, 'verdicts.log'), 'utf8').trimEnd().split('\n').at(-1);
  assert.match(lastVerdict, /comparison unavailable, publication allowed, rolling pending/u);
  assert.doesNotMatch(lastVerdict, /GATE-ok/u);
});

test('a failed declaration preparation keeps the gate compiler verdict unavailable', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-report-preparation-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const sha = await commit('packages/leaf/src/index.ts', 'export const value = 42;');
  const failed = {
    status: 2, stdout: "src/index.ts(2,1): error TS2307: Cannot find module '@happier-dev/forge-ci/runtime'.",
    stderr: '[typecheck-declaration-failure] {"step":"declaration-emission","status":2}\n',
  };
  const remote = ([base, head]) => new Map([
    [base, new Map([['packages/leaf', []]])],
    [head, new Map([['packages/leaf', packageTypecheckRows(failed, join(repo, 'packages/leaf'), repo)]])],
  ]);
  const result = await commitGateTypecheck({ repo, env, base: `${sha}^`, tree: sha, remote, log: () => {} });
  assert.deepEqual(result.fresh, []);
  assert.deepEqual(result.incomplete, ['packages/leaf']);
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), /GATE-REFUSED .*new=0 incomplete=packages\/leaf/u);
  assert.equal(packageTypecheckRows({ ...failed, stderr: '' }, join(repo, 'packages/leaf'), repo)[0].code, 2307);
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

test('report retirement keeps unavailable evidence and adjudicates off-chain requests once', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const base = git('rev-parse', 'HEAD');
  const offChain = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-p', base, '-m', 'Withdrawn packet');
  const covered = await commit('packages/plugins/codex/src/index.ts', 'export const value = 22;');
  const pending = await commit('apps/cli/src/index.ts', 'export const value = 51;');
  const newer = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-p', pending, '-m', 'Published after this checkout');
  git('update-ref', 'refs/remotes/origin/v0.3', newer);
  const queuePath = join(state, 'gate-report-queue');
  const verdictPath = join(state, 'verdicts.log');
  const unavailable = `2026-12-15T00:00:00Z ROLLING-HEAD status=INCOMPLETE base=${base} head=${pending} failures=["apps/cli:compiler-unavailable"]\n`;
  const options = { repo, env, log: () => {} };
  for (const sha of [covered, pending, offChain, newer]) await queueCommitGateReport({ repo, env, commit: sha });
  await writeFile(verdictPath,
    `2026-12-15T00:00:00Z ROLLING-ok scope=packages base=${base} head=${covered} packages=packages/plugins/codex new=0 1.0s\n`
    + unavailable);

  await retireCommitGateReports(options);
  assert.equal(await readFile(queuePath, 'utf8'), `exact ${pending}\nexact ${newer}\n`);
  const once = await readFile(verdictPath, 'utf8');
  assert.match(once, new RegExp(`GATE-REPORT-subsumed commit=${covered}`, 'u'));
  assert.match(once, new RegExp(`GATE-REPORT-adjudicated commit=${offChain} reason=off-first-parent`, 'u'));
  assert.ok(once.includes(unavailable));

  await queueCommitGateReport({ repo, env, commit: offChain });
  await retireCommitGateReports(options);
  assert.equal(await readFile(queuePath, 'utf8'), `exact ${pending}\nexact ${newer}\n`);
  assert.equal(await readFile(verdictPath, 'utf8'), once, 'adjudication is recorded once');

  await appendFile(verdictPath, `2026-12-15T00:01:00Z ROLLING-HEAD status=RED base=${base} head=${pending} diagnosticBase=${base}\n`);
  await retireCommitGateReports(options);
  assert.equal(await readFile(queuePath, 'utf8'), `exact ${pending}\nexact ${newer}\n`, 'broad HEAD is still unjudged');

  await writeFile(join(state, 'rolling-head-broad'), pending);
  await retireCommitGateReports(options);
  assert.equal(await readFile(queuePath, 'utf8'), `exact ${newer}\n`);
  const after = await readFile(verdictPath, 'utf8');
  assert.ok(after.startsWith(once), 'previous unavailable and adjudication evidence is preserved');
  assert.match(after, new RegExp(`GATE-REPORT-subsumed commit=${pending}`, 'u'));
  assert.equal(git('rev-parse', 'HEAD'), pending);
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

test('a later judged-green workspace subsumes older exact reports even before its comparison base', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const requested = await commit('packages/leaf/src/index.ts', 'export const value = 2;');
  const base = await commit('README.md', 'later comparison baseline');
  const head = await commit('packages/leaf/src/index.ts', 'export const value = 3;');
  await writeFile(join(state, 'verdicts.log'),
    `2026-12-05T00:00:00Z ROLLING-ok scope=packages base=${base} head=${head} packages=packages/leaf new=0 1.0s\n`);
  await queueCommitGateReport({ repo, env, commit: requested });
  await retireCommitGateReports({ repo, env, log: () => {} });
  assert.equal(await readFile(join(state, 'gate-report-queue'), 'utf8'), '');
  assert.match(await readFile(join(state, 'verdicts.log'), 'utf8'), /GATE-REPORT-subsumed/u);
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

test('the rolling broad report replaces the legacy backlog with one HEAD range on green', { skip: process.platform === 'win32' }, async t => {
  const { repo, commit } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const base = git('rev-parse', 'HEAD');
  const file = 'packages/plugins/codex/src/index.ts';
  const first = await commit(file, 'export const value = 21;');
  const last = await commit(file, 'export const value = 22;');
  const head = await commit(file, 'export const value = 23;');
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  await writeFile(join(state, 'gate-report-queue'), `${first}\n${last}\n`);
  const runner = join(repo, 'scripts/workspaces/runCommitPostChecks.sh');
  await mkdir(dirname(runner), { recursive: true });
  await writeFile(runner, 'printf "%s %s\\n" "$1" "$2" >> replayed\nexit 0\n');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  await writeFile(join(state, 'verdicts.log'), `2026-12-05T00:00:00Z ROLLING-ok scope=packages base=${base} head=${head} packages=packages/plugins/codex new=0\n`);
  await queueCommitGateReport({ repo, env, commit: last });
  assert.equal(await rollingBroadReport({ repo, env, head, log: () => {} }), 0);
  assert.equal(readFileSync(join(repo, 'replayed'), 'utf8'), `${base} ${head}\n`);
  assert.equal(readFileSync(join(state, 'gate-report-queue'), 'utf8'), '');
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

test('a replaced app HEAD does not page on an old verdict and the next turn judges the latest HEAD', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-age-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const scope = 'apps/cli';
  const checkpoint = join(state, 'rolling-head-apps__cli');
  const posts = [];
  const attempts = [];
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const compile = async (_tree, _dirs, _side) => new Map([[scope, []]]);
  await commit('apps/cli/src/index.ts', 'export const value = 0;');
  await rollingHeadTypecheckPass({ repo, env, scope, remote: compile, attribute: false });
  await commit('apps/cli/src/index.ts', 'export const value = 2;');
  const date = new Date(Date.now() - 31 * 60 * 1000).toISOString();
  execFileSync('git', ['commit', '--amend', '--no-edit', '--quiet'], {
    cwd: repo, env: { ...process.env, GIT_COMMITTER_DATE: date },
  });
  const old = git('rev-parse', 'HEAD');
  const oldTree = git('rev-parse', 'HEAD^{tree}');
  const remote = async tree => {
    if (tree !== oldTree) return new Map([[scope, []]]);
    await commit('apps/cli/src/index.ts', 'export const value = 3;');
    return new Map([[scope, [{ file: 'apps/cli/src/index.ts', line: 1, column: 14, code: 2322, text: 'fixture red' }]]]);
  };
  await runRollingVerdictRound({
    scopes: [scope], head: () => git('rev-parse', 'HEAD'), recorded: () => readFileSync(checkpoint, 'utf8').trim(),
    log: () => {}, run: async (_scope, _base, revision) => {
      attempts.push(revision);
      await rollingHeadTypecheckPass({ repo, env, scope, remote, revision, attribute: false, post: text => posts.push(text), log: () => {} });
      return 0;
    },
  });
  assert.deepEqual(attempts, [old, git('rev-parse', 'HEAD')]);
  assert.match(posts[0], /— INFO — apps\/cli type errors/u);
  assert.doesNotMatch(posts[0], /— URGENT —/u);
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

test('repeated unavailable app rounds alert the typecheck owner until a judged comparison', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-alert-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  await commit('apps/ui/package.json', '{"name":"@x/ui"}');
  const posts = [];
  const round = async (version, mode) => {
    const revision = await commit('apps/ui/src/index.ts', 'export const value = ' + version + ';');
    const remoteForScope = scope => async (_tree, dirs, side) => {
      if (scope === 'apps/ui' && mode === 'worker') throw new Error('worker disconnected');
      return new Map(dirs.map(dir => [dir, dir !== 'apps/ui' || mode === 'good' ? []
        : mode === 'baseline' && side === 'head'
          ? [{ file: 'apps/ui/src/index.ts', line: 1, column: 1, code: 2322, text: 'worker row' }] : null]));
    };
    const status = await runRollingHeadBatches({ repo, env, remoteForScope, post: text => posts.push(text), log: () => {} });
    assert.equal(status, mode === 'good' ? 0 : 2);
    return posts.filter(text => text.includes('— URGENT —') && text.includes(revision));
  };
  assert.deepEqual(await round(1, 'baseline'), []);
  assert.ok(posts.some(text => text.includes('apps/ui: baseline-compiler-incomplete')));
  const second = await round(2, 'worker');
  assert.equal(second.length, 1);
  assert.match(second[0], /→ [\w-]+ — URGENT —[\s\S]*apps\/ui: worker-execution-failed/u);
  assert.equal((await round(3, 'missing')).length, 1);
  assert.deepEqual(await round(4, 'good'), []);
  await appendFile(join(state, 'verdicts.log'), '2026-12-14T20:01:00Z ROLLING-HEAD status=INCOMPLETE failures=["apps/cli: worker-compile-incomplete"] dependencies=["apps/ui: 1 installed dependency diagnostic(s)"]\n');
  assert.deepEqual(await round(5, 'missing'), []);
  const quoted = ['apps/cli: declaration failed at "apps/ui: ready"'];
  await appendFile(join(state, 'verdicts.log'), `2026-12-14T20:02:00Z ROLLING-HEAD status=INCOMPLETE failures=${JSON.stringify(quoted)}\n`);
  assert.deepEqual(await round(6, 'missing'), []);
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
  if (!verifyCompiler) {
    await write('scripts/workspaces/rollingChangedTestsRunner.mjs', readFileSync(join(source, 'scripts/workspaces/rollingChangedTestsRunner.mjs')));
  }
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
  [ "$2" = scripts/workspaces/commitGateTypecheck.mjs ] || [ "$2" = scripts/workspaces/commitPackageTypecheck.mjs ] || { printf 'unstable admission entry: %s\\n' "$2" >&2; exit 95; }
  if [ "$3" = --changed-tests-admitted ] && [ -n "\${FIXTURE_CHANGED_TEST_WORKER_RESULT-}" ]; then
    exec "$1" "$FIXTURE_CHANGED_TEST_WORKER_RESULT"
  fi
  exec "$@"
fi
printf 'attempted mirror dispatch\\n' >> ${JSON.stringify(mirrorLog)}
exit 98
`, 0o755);
  await write('scripts/workspaces/commitGateTypecheck.mjs', readFileSync(join(source, 'scripts/workspaces/commitGateTypecheck.mjs')));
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
  await write('scripts/workspaces/commitGateTypecheck.mjs', 'process.exit(96);\n');
  const script = `
    import { workerTreeRows } from ${JSON.stringify(new URL('./commitPackageTypecheck.mjs', import.meta.url).href)};
    const rows = await workerTreeRows({ repo: process.cwd(), state: ${JSON.stringify(state)}, lane: 'gate',
      entry: 'scripts/workspaces/commitGateTypecheck.mjs' })(${JSON.stringify(treeId)}, ['packages/protocol'], 'head');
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

test('a live rolling follower completes its worker turn and then batches the latest HEAD', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, bin, write, git } = await exactTreeWorkerFixture(t, { verifyCompiler: false, worker: 'nl1' });
  const resolvePackage = createRequire(import.meta.url).resolve;
  for (const name of ['typescript', '@typescript/native', 'tsrs']) {
    const target = join(repo, 'node_modules', name);
    await mkdir(dirname(target), { recursive: true });
    await symlink(dirname(resolvePackage(`${name}/package.json`)), target, 'dir');
  }
  for (const app of ['ui', 'server', 'cli']) {
    const path = `apps/${app}/package.json`;
    const manifest = app === 'cli' ? JSON.parse(await readFile(join(repo, path), 'utf8')) : { name: `@x/${app}` };
    const typecheck = 'node ../../scripts/workspaces/runTypeScriptCli.mjs --noEmit -p tsconfig.json';
    await write(path, JSON.stringify({ ...manifest, scripts: { ...manifest.scripts, typecheck } }), 0o644);
    git('add', '--', path);
  }
  git('commit', '--quiet', '-m', 'fixture app workspaces');
  const sha = git('rev-parse', 'HEAD');
  const treeId = git('rev-parse', 'HEAD^{tree}');
  await write(BOARD_PATH, '# Rolling test board\n\n', 0o644);
  const ready = join(repo, '.git/old-worker-ready');
  const scratch = join(repo, '.git/scratch');
  await mkdir(scratch);
  const outcome = join(repo, '.git/old-worker-outcome');
  await write('bin/fixture-ssh', await readFile(join(bin, 'ssh')), 0o755);
  await write('bin/ssh', `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const argv = process.argv.slice(2);
const command = argv.at(-1);
const trees = /--tree=([0-9a-f,]+)/.exec(command)?.[1].split(',');
if (!command.includes('--worker-rows') || !trees) {
  const run = spawnSync(${JSON.stringify(join(bin, 'fixture-ssh'))}, argv, { stdio: 'inherit' });
  process.exit(run.status ?? 1);
}
const dirs = /--packages=([a-z0-9/,.-]+)/.exec(command)[1].split(',');
const rows = Object.fromEntries(trees.map(tree => [tree, Object.fromEntries(dirs.map(dir => [dir, []]))]));
const reply = () => console.log('HAPPIER_ROLLING_ROWS ' + JSON.stringify(rows));
if (!trees.includes(${JSON.stringify(treeId)}) || !command.includes('--scope=packages')) reply();
else {
  writeFileSync(${JSON.stringify(ready)}, '');
  const fallback = setTimeout(() => {
    writeFileSync(${JSON.stringify(outcome)}, 'finished');
    process.stdin.destroy();
    reply();
  }, 3500);
  process.stdin.resume();
  process.stdin.on('end', () => {
    clearTimeout(fallback);
    writeFileSync(${JSON.stringify(outcome)}, 'released');
    reply();
  });
}
`, 0o755);
  for (const scope of ['apps__server', 'apps__cli', 'apps__ui']) {
    await writeFile(join(state, `rolling-head-${scope}`), sha + '\n');
  }
  const watched = watch(dirname(ready), { signal: AbortSignal.timeout(20000) });
  const oldWorkerReady = (async () => {
    for await (const event of watched) if (event.filename === 'old-worker-ready') return;
  })();
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  // The controller runs outside worker admission and owns its own transfer locks.
  const child = spawn(process.execPath, [entry, '--rolling'], {
    cwd: repo, env: { HOME: join(repo, '.git'), GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}`,
      HAPPIER_COMMIT_TYPECHECK_DIR: state, P03_COMMIT_TREE_WORK_DIR: scratch },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const done = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  try {
    await Promise.race([oldWorkerReady, done.then(() => assert.fail(stderr))]);
    const marker = 'packages/leaf/src/index.ts';
    const landed = [];
    for (const value of [2, 3]) {
      await write(marker, `export const value = ${value};\n`);
      git('add', '--', marker);
      git('commit', '--quiet', '-m', `leaf ${value}`);
      landed.push(git('rev-parse', 'HEAD'));
    }
    const latest = git('rev-parse', 'HEAD');
    assert.equal((await done)[0], 0, stderr);
    assert.equal((await readFile(outcome, 'utf8')), 'finished', stderr);
    const ledger = await readFile(join(state, 'verdicts.log'), 'utf8');
    const rounds = ledger.split('\n').filter(line => line.includes(' ROLLING-HEAD status=GREEN '));
    assert.deepEqual(rounds.map(line => /head=(\w+)/u.exec(line)?.[1]), [sha, latest], stderr);
    assert.ok(rounds[1].includes(`base=${sha} head=${latest}`));
    assert.ok(!rounds.some(line => line.includes(landed[0])));
    assert.equal(git('rev-parse', 'refs/happier/verified/v0.3'), latest);
  } finally {
    await watched.return();
    await done;
  }
});

test('rolling changed tests keep flock fixtures off Mac and retry the unchanged range on Linux', { skip: process.platform !== 'linux' }, async t => {
  const { repo, state, bin, write, git } = await exactTreeWorkerFixture(t, {
    verifyCompiler: false, focusedWorkers: ['mac-host', 'linux1'],
  });
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const run = workers => spawnSync(process.execPath, [entry, '--rolling-changed-tests'], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}`,
      HAPPIER_COMMIT_TYPECHECK_DIR: state, HAPPIER_COMMIT_TYPECHECK_WORKERS: workers },
  });
  const add = async file => {
    await write(file, "import test from 'node:test'; test('worker ran', () => {});\n");
    git('add', '--', file);
    git('commit', '-qm', 'change ' + file);
    return git('rev-parse', 'HEAD');
  };
  const ledger = () => readFileSync(join(state, 'verdicts.log'), 'utf8');
  const portable = await add('scripts/workspaces/portable.test.mjs');
  const first = run('mac-host');
  assert.equal(first.status, 0, first.stderr);
  assert.match(ledger(), /CHANGED-TESTS-GREEN .*worker=mac-host/u);

  await add('scripts/workspaces/another.test.mjs');
  const head = await add('apps/stack/scripts/preferred_execution_launcher.test.mjs');
  const refused = run('mac-host');
  assert.equal(refused.status, 75, refused.stderr);
  assert.match(ledger(), /CHANGED-TESTS-INCOMPLETE .*not run/u);
  assert.equal(readFileSync(join(state, 'rolling-head-changed-tests'), 'utf8'), portable);
  const retried = run('mac-host linux1');
  assert.equal(retried.status, 0, retried.stderr);
  assert.match(ledger(), new RegExp(`CHANGED-TESTS-GREEN .*head=${head} base=${portable} .*worker=linux1 .*coalesced=true`, 'u'));

  // Concurrent CLI publications also need flock when this is the only changed suite.
  const publication = await add('scripts/git/commitFromPrivateIndex.test.mjs');
  const macOnly = run('mac-host');
  assert.equal(macOnly.status, 75, macOnly.stderr);
  assert.equal(readFileSync(join(state, 'rolling-head-changed-tests'), 'utf8'), head);
  const single = run('mac-host linux1');
  assert.equal(single.status, 0, single.stderr);
  assert.match(ledger(), new RegExp(`CHANGED-TESTS-GREEN .*head=${publication} base=${head} .*worker=linux1 .*coalesced=false`, 'u'));
});

test('rolling changed tests judge committed source even when the dirty checkout passes', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, bin, sha, write, git } = await exactTreeWorkerFixture(t, { verifyCompiler: false });
  const testPath = 'scripts/workspaces/changedAssertion.test.mjs';
  await write(testPath, `import assert from 'node:assert/strict';
import test from 'node:test';
import { value } from './implementation.mjs';
test('changed test needs the missing hunk', () => assert.equal(value, true));
`);
  const implementation = 'scripts/workspaces/implementation.mjs';
  await write(implementation, 'export const value = false;\n');
  git('add', '--', testPath, implementation);
  git('commit', '-qm', 'Add test that needs the uncommitted hunk\n\nLane: FIXTURE-OWNER');
  const red = git('rev-parse', 'HEAD');
  await write(implementation, 'export const value = true;\n');
  const env = { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}`, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  delete env.NODE_TEST_CONTEXT;
  const dirty = spawnSync(process.execPath, ['--test', '--test-reporter=tap', testPath], { cwd: repo, env, encoding: 'utf8' });
  assert.equal(dirty.status, 0);
  assert.match(dirty.stdout, /# pass 1/u);
  await write(BOARD_PATH, '# Fixture board\n');

  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [entry, '--rolling-changed-tests'], { cwd: repo, env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /not ok 1 - changed test needs the missing hunk/u);
  const ledger = readFileSync(join(state, 'verdicts.log'), 'utf8');
  assert.match(ledger, new RegExp(`CHANGED-TESTS-RED .*head=${red}.*base=${sha}`, 'u'));
  assert.match(ledger, /changedAssertion\.test\.mjs/u);
  const board = readFileSync(join(repo, BOARD_PATH), 'utf8');
  assert.match(board, new RegExp(`FIXTURE-OWNER — URGENT — Changed tests RED at ${red.slice(0, 11)}`, 'u'));
  assert.equal(readFileSync(join(repo, implementation), 'utf8'), 'export const value = true;\n');

  const secondPath = 'scripts/workspaces/anotherAssertion.test.mjs';
  await write(testPath, (await readFile(join(repo, testPath), 'utf8')).replace('needs the missing hunk', 'is fixed at the newest HEAD'));
  git('add', '--', testPath);
  git('commit', '-qm', 'Revise the original test');
  await write(secondPath, await readFile(join(repo, testPath), 'utf8'));
  git('add', '--', secondPath);
  git('commit', '-qm', 'Add another test');
  git('add', '--', implementation);
  git('commit', '-qm', 'Land the implementation hunk');
  const latest = git('rev-parse', 'HEAD');
  const trace = join(state, 'git-trace.jsonl');
  const replay = spawnSync(process.execPath, [entry, '--rolling-changed-tests'], {
    cwd: repo, env: { ...env, GIT_TRACE2_EVENT: trace }, encoding: 'utf8',
  });
  assert.equal(replay.status, 0, replay.stderr);
  const verdicts = readFileSync(join(state, 'verdicts.log'), 'utf8').trim().split('\n');
  assert.equal(verdicts.length, 2, 'the coalesced worker returns one verdict for both test edits');
  assert.match(verdicts[1], new RegExp(`CHANGED-TESTS-GREEN .*head=${latest}.*coalesced=true`, 'u'));
  assert.match(verdicts[1], /anotherAssertion\.test\.mjs/u);
  assert.match(verdicts[1], /changedAssertion\.test\.mjs/u);
  assert.equal(readFileSync(join(state, 'rolling-head-changed-tests'), 'utf8'), latest);
  const diffs = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(event => event.event === 'start' && event.argv[1] === 'diff-tree');
  assert.ok(diffs.length <= 2, `expected at most one history diff and one net diff, got ${diffs.length}`);
});

test('rolling changed tests deliver a 2013-file replay across the process boundary', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, bin, write, git } = await exactTreeWorkerFixture(t, { verifyCompiler: false });
  const dir = 'scripts/workspaces/replay-file-selection-with-long-relative-paths';
  const files = Array.from({ length: 2013 }, (_, index) => `${dir}/${String(index).padStart(4, '0')}.test.mjs`);
  for (const file of files) await write(file, 'export {};');
  git('add', '--', dir);
  git('commit', '-qm', 'Add the full changed-tests selection');
  const checked = git('rev-parse', 'HEAD');
  const worker = 'large-worker-result.mjs';
  await write(worker, `
import { readFileSync } from 'node:fs';
const { tree, selectionFile } = JSON.parse(readFileSync(process.env.HAPPIER_ROLLING_TEST_REQUEST_FILE, 'utf8'));
const files = JSON.parse(readFileSync(selectionFile, 'utf8'));
console.log('HAPPIER_ROLLING_CHANGED_TESTS ' + JSON.stringify({
  tree, rows: files.map(file => ({ file, status: 'pass' })),
}));
`);
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const env = { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}`, HAPPIER_COMMIT_TYPECHECK_DIR: state,
    FIXTURE_CHANGED_TEST_WORKER_RESULT: join(repo, worker) };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [entry, '--rolling-changed-tests'], { cwd: repo, env, encoding: 'utf8' });
  const ledger = readFileSync(join(state, 'verdicts.log'), 'utf8');
  assert.equal(run.status, 0, run.stderr + ledger);
  assert.match(ledger, new RegExp(`CHANGED-TESTS-GREEN .*head=${checked}`, 'u'));
  const rows = JSON.parse(ledger.slice(ledger.indexOf(' [{') + 1));
  assert.deepEqual(rows.map(row => row.file), files);
});

test('rolling changed tests publish worker setup faults separately from confirmed failures', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, bin, write, git } = await exactTreeWorkerFixture(t, { verifyCompiler: false });
  const realFailure = 'scripts/workspaces/realFailure.test.mjs';
  const missingInput = 'scripts/workspaces/missingInput.test.mjs';
  await write(realFailure, 'export {};');
  await write(missingInput, 'export {};');
  git('add', '--', realFailure, missingInput);
  git('commit', '-qm', 'Add changed tests\n\nLane: FIXTURE-OWNER');
  const checked = git('rev-parse', 'HEAD');
  await write(BOARD_PATH, '# Fixture board\n');
  // Substitute the admitted worker process; the controller still uses real Git transfer and parses its envelope.
  const output = 'worker-result.mjs';
  await write(output, `
import { readFileSync } from 'node:fs';
const { tree, selectionFile } = JSON.parse(readFileSync(process.env.HAPPIER_ROLLING_TEST_REQUEST_FILE, 'utf8'));
const files = JSON.parse(readFileSync(selectionFile, 'utf8'));
const rows = files.map(file => file === ${JSON.stringify(realFailure)}
  ? { file, status: 'fail', detail: 'Assertion failed' }
  : { file, status: 'unavailable', detail: 'Generated client missing' });
console.log('HAPPIER_ROLLING_CHANGED_TESTS ' + JSON.stringify({ tree, rows }));
`);
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const env = { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}`, HAPPIER_COMMIT_TYPECHECK_DIR: state,
    FIXTURE_CHANGED_TEST_WORKER_RESULT: join(repo, output) };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [entry, '--rolling-changed-tests'], { cwd: repo, env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const ledger = readFileSync(join(state, 'verdicts.log'), 'utf8');
  const red = ledger.split('\n').find(line => line.includes(' CHANGED-TESTS-RED '));
  const incomplete = ledger.split('\n').find(line => line.includes(' CHANGED-TESTS-INCOMPLETE '));
  assert.match(red ?? '', new RegExp(`head=${checked}.*realFailure`, 'u'));
  assert.doesNotMatch(red, /missingInput/u);
  assert.match(incomplete ?? '', /worker=test-worker.*missingInput.*Generated client missing/u);
  const posts = readFileSync(join(repo, BOARD_PATH), 'utf8').split(/(?=^### )/mu);
  assert.match(posts.find(post => post.includes('Changed tests RED')) ?? '', /FIXTURE-OWNER[^\n]*RED[\s\S]*realFailure/u);
  const fault = posts.find(post => post.includes('Changed tests INCOMPLETE')) ?? '';
  assert.match(fault, /P03 ORCH — HOLD[^\n]*INCOMPLETE[\s\S]*test-worker[\s\S]*Generated client missing/u);
  assert.doesNotMatch(fault, /FIXTURE-OWNER|realFailure/u);
});

test('rolling changed tests finish admitted attribution then check newer HEAD before more history', { skip: process.platform !== 'linux' }, async t => {
  const { repo, state, bin, write, git } = await exactTreeWorkerFixture(t, { verifyCompiler: false });
  await writeFile(join(state, 'rolling-head-changed-tests'), git('rev-parse', 'HEAD'));
  const files = ['first', 'second', 'third', 'newest'].map(name => `scripts/workspaces/${name}.test.mjs`);
  const trees = [];
  for (const [index, file] of files.entries()) {
    await write(file, 'export {};');
    git('add', '--', file);
    if (index === 3) break;
    git('commit', '-qm', `Add test\n\nLane: FIXTURE-${index}`);
    trees.push(git('rev-parse', 'HEAD^{tree}'));
  }
  await write(BOARD_PATH, '# Fixture board\n');
  // The admitted worker is the process boundary. A real commit arrives during the first historical probe.
  const log = join(repo, 'checked-trees');
  const output = 'moving-worker.mjs';
  await write(output, `
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
const { tree, selectionFile } = JSON.parse(readFileSync(process.env.HAPPIER_ROLLING_TEST_REQUEST_FILE, 'utf8'));
const files = JSON.parse(readFileSync(selectionFile, 'utf8'));
appendFileSync(${JSON.stringify(log)}, tree + '\\n');
if (tree === ${JSON.stringify(trees[0])}) {
  execFileSync('git', ['commit', '-qm', 'Newest test'], { cwd: ${JSON.stringify(repo)} });
}
const rows = files.map(file => ({ file, status: file.endsWith('newest.test.mjs') ? 'pass' : 'fail' }));
console.log('HAPPIER_ROLLING_CHANGED_TESTS ' + JSON.stringify({ tree, rows }));
`);
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const env = { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}`, HAPPIER_COMMIT_TYPECHECK_DIR: state,
    FIXTURE_CHANGED_TEST_WORKER_RESULT: join(repo, output) };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [entry, '--rolling-changed-tests'], { cwd: repo, env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const newest = git('rev-parse', 'HEAD^{tree}');
  assert.notEqual(newest, trees[2]);
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [trees[2], trees[0], newest]);
  assert.equal(readFileSync(join(state, 'rolling-head-changed-tests'), 'utf8'), git('rev-parse', 'HEAD'));
  const board = readFileSync(join(repo, BOARD_PATH), 'utf8');
  assert.match(board, /FIXTURE-0/u);
  assert.match(board, /FIXTURE-2/u);
  assert.match(board, /second\.test\.mjs/u);
  assert.doesNotMatch(board, /FIXTURE-1/u);
});

test('rolling changed tests retry a busy host but preserve a failed process on its first worker', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, bin, write, git, admissionLog } = await exactTreeWorkerFixture(t, {
    verifyCompiler: false, focusedWorkers: ['nl1', 'nl3'],
  });
  const file = 'scripts/workspaces/affected.test.mjs';
  await write(file, 'export {};\n');
  git('add', '--', file);
  git('commit', '-qm', 'Change an affected test');
  const checkpoint = join(state, 'rolling-head-changed-tests');
  const base = git('rev-parse', 'HEAD^');
  await writeFile(checkpoint, base);
  const worker = 'worker-exit.mjs';
  const env = { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}`, HAPPIER_COMMIT_TYPECHECK_DIR: state,
    HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl1 nl3', FIXTURE_CHANGED_TEST_WORKER_RESULT: join(repo, worker) };
  delete env.NODE_TEST_CONTEXT;
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url)), '--rolling-changed-tests'],
    { cwd: repo, env, encoding: 'utf8' });
  for (const [failure, attempts] of [
    ["console.error('[preferred-execution] heavyweight admission refused (HSTACK_MEMORY_BUSY)'); process.exitCode = 75;", 2],
    ["console.error('Connection timed out during banner exchange'); process.exitCode = 255;", 2],
    [`import { execFileSync } from 'node:child_process';
      const cwd = ${JSON.stringify(repo)};
      if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim() === ${JSON.stringify(git('rev-parse', 'HEAD'))}) {
        execFileSync('git', ['commit', '-qm', 'Unrelated edit', '--allow-empty'], { cwd });
      }
      console.error('fixture setup failed'); process.exitCode = 1;`, 1],
  ]) {
    await write(worker, failure);
    await writeFile(admissionLog, '');
    const result = run();
    assert.equal(result.status, 75, result.stderr);
    assert.equal(readFileSync(admissionLog, 'utf8').split('admit focused-validation').length - 1, attempts, result.stderr);
    assert.equal(readFileSync(checkpoint, 'utf8'), base);
  }
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), /CHANGED-TESTS-INCOMPLETE .*nl1.*\(1\)/u);
  // A corrected runner landing under the same lock must still get its turn.
  await write('scripts/workspaces/fixture-runner.mjs', 'export {};');
  git('add', '--', 'scripts/workspaces/fixture-runner.mjs');
  await write(worker, `
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
const cwd = ${JSON.stringify(repo)};
if (!existsSync('scripts/workspaces/fixture-runner.mjs')) {
  execFileSync('git', ['commit', '-qm', 'Correct runner'], { cwd });
  process.exitCode = 1;
} else {
  const { tree } = JSON.parse(readFileSync(process.env.HAPPIER_ROLLING_TEST_REQUEST_FILE, 'utf8'));
  console.log('HAPPIER_ROLLING_CHANGED_TESTS ' + JSON.stringify({ tree, rows: [{ file: ${JSON.stringify(file)}, status: 'pass' }] }));
}
`);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(checkpoint, 'utf8'), git('rev-parse', 'HEAD'));
});

test('rolling changed tests publish one INFO for each historical worker refusal and never call it RED', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, bin, write, git } = await exactTreeWorkerFixture(t, { verifyCompiler: false });
  const file = 'scripts/workspaces/affected.test.mjs';
  await write(file, 'export {};\n');
  git('add', '--', file);
  const old = new Date(Date.now() - 31 * 60_000).toISOString();
  execFileSync('git', ['commit', '-qm', 'Commit an affected test'], {
    cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old },
  });
  const checked = git('rev-parse', 'HEAD');
  await write(BOARD_PATH, '# Fixture board\n');
  const worker = 'refused-worker.mjs';
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const env = { ...process.env, GIT_SSH_VARIANT: 'ssh', PATH: `${bin}:${process.env.PATH}`, HAPPIER_COMMIT_TYPECHECK_DIR: state,
    FIXTURE_CHANGED_TEST_WORKER_RESULT: join(repo, worker) };
  delete env.NODE_TEST_CONTEXT;
  for (const [message, status] of [
    ['COMMIT_GATE_DISK_LOW: /var/tmp/fixture has 1 bytes available; requires 2', 0],
    ['[preferred-execution] heavyweight admission refused (HSTACK_ADMISSION_UNAVAILABLE)', 76],
    ['ssh: connect to host test-worker: Connection refused', 255],
  ]) {
    await write(worker, `
import { readFileSync } from 'node:fs';
const { tree, selectionFile } = JSON.parse(readFileSync(process.env.HAPPIER_ROLLING_TEST_REQUEST_FILE, 'utf8'));
const files = JSON.parse(readFileSync(selectionFile, 'utf8'));
console.error(${JSON.stringify(message)});
if (${status} === 0) console.log('HAPPIER_ROLLING_CHANGED_TESTS ' + JSON.stringify({
  tree, rows: files.map(file => ({ file, status: 'fail', detail: 'Vitest failed in vitest.integration.config.ts.' })),
}));
process.exitCode = ${status};
`);
    for (let attempt = 0; attempt < 2; attempt++) {
      const run = spawnSync(process.execPath, [entry, '--rolling-changed-tests'], { cwd: repo, env, encoding: 'utf8' });
      assert.equal(run.status, 75, run.stderr);
    }
  }
  const board = readFileSync(join(repo, BOARD_PATH), 'utf8');
  assert.equal(board.split('— INFO — Changed tests INCOMPLETE').length - 1, 3);
  assert.equal(board.split('→ P03 ORCH — INFO').length - 1, 3);
  assert.ok(board.includes(checked));
  assert.match(board, /test-worker[^\n]*not run/u);
  assert.doesNotMatch(board, /Changed tests RED|→ P03 ORCH \(act\)/u);
});

test('an exact-tree worker reads the Git payload even when the source mirror cannot flush', { skip: process.platform === 'win32' }, async t => {
  const { repo, state, workerHome, bin, sha, treeId, write, git, source, admissionLog } = await exactTreeWorkerFixture(t);
  // Keep the authored sources fixed and change their dependency generation between two jobs.
  await write('scripts/workspaces/commitGateTypecheck.mjs', readFileSync(join(source, 'scripts/workspaces/commitGateTypecheck.mjs')));
  await write('packages/protocol/src/index.ts', 'export const value = 41;\n');
  await write('packages/protocol/package.json', JSON.stringify({ name: '@x/protocol', version: '2.0.0', scripts: { typecheck: 'tsc' } }));
  git('add', '--', 'packages/protocol');
  git('commit', '--quiet', '-m', 'different dependency generation');
  const nextTree = git('rev-parse', 'HEAD^{tree}');
  await writeFile(admissionLog, '');
  const multiScript = `
    import { workerTreeRows } from ${JSON.stringify(new URL('./commitPackageTypecheck.mjs', import.meta.url).href)};
    const rows = await workerTreeRows({ repo: process.cwd(), state: ${JSON.stringify(state)}, lane: 'gate',
      entry: 'scripts/workspaces/commitGateTypecheck.mjs' })(${JSON.stringify([treeId, nextTree])},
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
        scope: ${JSON.stringify(scope)}, entry: 'scripts/workspaces/commitGateTypecheck.mjs' })(${JSON.stringify(selected)}, [${JSON.stringify(scope)}], 'head');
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

async function controllerDeclarationFixture(t, { lockfile } = {}) {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/controller-typecheck');
  const tsDir = dirname(createRequire(import.meta.url).resolve('typescript/package.json'));
  const write = async (name, contents, mode) => {
    const path = join(repo, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents, { mode });
  };
  await write('package.json', JSON.stringify({ name: 'fixture', workspaces: ['packages/*'] }));
  await write('apps/stack/scripts/perf/entry-graphs.mjs',
    "export const ENTRY_GRAPHS = [{ id: 'cli', entry: 'apps/cli/src/index.ts' }];\n");
  await write('packages/protocol/tsconfig.json', JSON.stringify({ compilerOptions: { declaration: true } }));
  await write('packages/protocol/unchanged.txt', 'tracked comparison input\n');
  if (lockfile) {
    await write('pnpm-workspace.yaml', 'packages:\n  - packages/*\n');
    await write('pnpm-lock.yaml', lockfile);
  }
  const entry = fileURLToPath(new URL('./commitGateTypecheck.mjs', import.meta.url));
  await write('apps/stack/bin/hstack-exec', `#!/bin/sh
case "$1" in --execution-workers*) exit 0;; esac
[ "$1" = --heavyweight-admission ] && [ "$2" = --class=gate-declaration-comparison ] || exit 95
printf '%s\n' "$@" > "${repo}/admissions"
while [ "$1" != -- ]; do shift; done
shift
[ "$2" = scripts/workspaces/commitGateTypecheck.mjs ] || exit 96
shift 2
exec "${process.execPath}" "${entry}" "$@"
`, 0o755);
  await write('scripts/workspaces/runTypeScriptCli.mjs', `
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { shouldRouteTypeScriptCliThroughHstack } from ${JSON.stringify(new URL('./resolveTypeScriptCliInvocation.mjs', import.meta.url).href)};
if (shouldRouteTypeScriptCliThroughHstack({ args: process.argv.slice(2), env: process.env })) process.exit(98);
const source = readFileSync('src/index.ts', 'utf8');
if (process.env.TEST_DECLARATION_COMPILER === 'fail') process.exit(99);
if (process.env.TEST_DECLARATION_COMPILER === 'wait') {
  writeFileSync(process.env.TEST_DECLARATION_READY, String(process.pid));
  await new Promise(done => setTimeout(done, 8000));
}
const comparison = resolve(process.cwd(), '../../../..');
if (readdirSync(comparison).length !== 1) throw new Error('parent and candidate trees occupy disk at the same time');
if (process.env.TEST_DECLARATION_REUSE) {
  const inode = String(statSync('unchanged.txt').ino);
  if (!source.includes('= 41')) {
    writeFileSync(process.env.TEST_DECLARATION_REUSE, inode);
    writeFileSync('compiler-scratch.txt', 'one side only');
  } else if (readFileSync(process.env.TEST_DECLARATION_REUSE, 'utf8') !== inode || existsSync('compiler-scratch.txt')) {
    throw new Error('the comparison must reuse unchanged files and remove generated files between sides');
  }
}
if (source.includes('= 99')) process.exit(97);
if (source.includes('from-new-workspace')) {
  const selected = readFileSync('node_modules/@happier-dev/new-package/src/index.ts', 'utf8');
  if (!selected.includes('= 41')) process.exit(94);
}
if (source.includes('= 41') && process.argv[process.argv.indexOf('-p') + 1] !== 'tsconfig.json') {
  console.log('src/index.ts(1,14): error TS9007: Fixture declaration diagnostic');
  process.exitCode = 2;
}
`);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('add', '-A');
  git('commit', '-qm', 'fixture toolchain');
  const candidate = await commit('packages/protocol/src/index.ts', 'export const value = 41;\n');
  await write('packages/protocol/src/index.ts', 'export const value = 99;\n');
  await mkdir(join(repo, 'node_modules'));
  await symlink(tsDir, join(repo, 'node_modules/typescript'), 'dir');
  if (lockfile) await write('node_modules/.pnpm/lock.yaml', lockfile);
  const { installIdentity } = await inspectDependencyRefresh({ installDir: repo });
  await publishDependencyRefreshMarker({ installDir: repo, identity: installIdentity });
  const scratch = join(repo, 'comparison-scratch');
  await mkdir(scratch);
  const env = { ...process.env, TMPDIR: scratch, P03_GATE_CACHE: join(repo, '.git', 'gate'),
    HAPPIER_COMMIT_TYPECHECK_DIR: state, HAPPIER_COMMIT_TYPECHECK_WORKERS: ' ' };
  // This gate starts directly, outside the routed test runner's placement.
  for (const marker of ['HAPPIER_HSTACK_EXECUTION', 'HAPPIER_DEV_TARGET_EXECUTION', 'HAPPIER_TYPECHECK_DISPATCHED', 'HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN']) delete env[marker];
  const request = {
    repo, trees: [git('rev-parse', `${candidate}^^{tree}`), git('rev-parse', `${candidate}^{tree}`)],
    packages: ['packages/protocol'], sides: ['base', 'head'],
  };
  const remainingScratch = async () => {
    const remaining = await readdir(scratch, { withFileTypes: true });
    return (await Promise.all(remaining.map(entry => (entry.isDirectory() && /^happier-\d+$/.test(entry.name))
      ? readdir(join(scratch, entry.name)) : [entry.name]))).flat();
  };
  return { repo, candidate, scratch, env, git, write, request, remainingScratch };
}

test('the controller declaration gate admits and judges both Git trees with its installed toolchain', { skip: process.platform === 'win32' }, async t => {
  const { repo, candidate, env, request, remainingScratch } = await controllerDeclarationFixture(t);
  env.TEST_DECLARATION_REUSE = join(repo, 'comparison-inode');
  const result = await commitGateTypecheck({ repo, base: `${candidate}^`, tree: candidate,
    env, packages: request.packages });
  assert.deepEqual([result.incomplete, result.unavailable], [[], []]);
  assert.deepEqual(result.fresh.map(row => [row.package, row.code]), [['packages/protocol', 9007]]);
  assert.ok(readFileSync(join(repo, 'admissions'), 'utf8').includes(`--judged-trees=${request.trees.join(',')}`));
  assert.deepEqual(await remainingScratch(), []);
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

test('the synchronous gate lands a candidate without any runtime probe admission', { skip: process.platform === 'win32' }, async t => {
  const { repo, candidate, scratch, env } = await controllerDeclarationFixture(t);
  const checked = [];
  const result = await runCommitGate({ repo, base: `${candidate}^`, tree: candidate, env, label: 'commit-partial',
    // Stub the admitted entry-load process. The real gate selects it from the candidate registry.
    compareAdmittedEntryLoads: async ({ selected }) => {
      checked.push(...selected);
      return { findings: [], preexisting: [], results: selected.map(graph => ({ graph, status: 'passed' })), timings: {} };
    },
  });
  assert.equal(result.verdict, 'pass', JSON.stringify(result));
  assert.deepEqual(checked, []);
  assert.equal(existsSync(join(repo, 'admissions')), false);
  assert.deepEqual(await readdir(scratch), []);
});

test('the declaration gate links a newly added workspace and counts its diagnostics against an empty parent', { skip: process.platform === 'win32' }, async t => {
  const lock = "lockfileVersion: '9.0'\nimporters:\n  .: {}\n";
  const { candidate: base, repo, env, git, write } = await controllerDeclarationFixture(t, { lockfile: lock });
  await write('pnpm-workspace.yaml', 'packages:\n  - packages/*\n  - packages/new-package\n');
  await write('pnpm-lock.yaml', lock + "  packages/protocol:\n    dependencies:\n      '@happier-dev/new-package':\n        specifier: workspace:*\n        version: link:../new-package\n  packages/new-package: {}\n");
  await write('packages/protocol/package.json', JSON.stringify({
    name: '@x/protocol', scripts: { typecheck: 'tsc' }, dependencies: { '@happier-dev/new-package': 'workspace:*' },
  }));
  await write('packages/protocol/src/index.ts', 'export const probe = "from-new-workspace";\n');
  await write('packages/new-package/package.json', JSON.stringify({ name: '@happier-dev/new-package', scripts: { typecheck: 'tsc' } }));
  await write('packages/new-package/tsconfig.json', JSON.stringify({ compilerOptions: { declaration: true } }));
  await write('packages/new-package/src/index.ts', 'export const added = 41;\n');
  git('add', '-A');
  git('commit', '-qm', 'add workspace');
  const tree = git('rev-parse', 'HEAD');
  await write('packages/new-package/src/index.ts', 'export const added = 99;\n');
  const result = await commitGateTypecheck({ repo, base, tree, env, packages: ['packages/protocol', 'packages/new-package'] });
  assert.deepEqual(result.incomplete, []);
  assert.deepEqual(result.unavailable, []);
  assert.deepEqual(result.fresh.map(row => [row.package, row.code]), [['packages/new-package', 9007]]);
});

test('the declaration gate reuses only the published external dependency closure', { skip: process.platform === 'win32' }, async t => {
  const lock = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      probe:
        specifier: 1.0.0
        version: 1.0.0
packages:
  probe@1.0.0:
    resolution: {integrity: fixture-probe}
  child@1.0.0:
    resolution: {integrity: fixture-child}
  unrelated@1.0.0:
    resolution: {integrity: fixture-unrelated}
snapshots:
  probe@1.0.0:
    dependencies:
      child: 1.0.0
  child@1.0.0: {}
  unrelated@1.0.0: {}
`;
  const { candidate: base, repo, env, git, write } = await controllerDeclarationFixture(t, { lockfile: lock });
  await write('pnpm-lock.yaml', lock.replace('fixture-unrelated', 'changed-unrelated'));
  git('add', 'pnpm-lock.yaml');
  git('commit', '-qm', 'unrelated resolution');
  const unrelatedTree = git('rev-parse', 'HEAD');
  const unaffected = await commitGateTypecheck({ repo, base, tree: unrelatedTree, env, packages: ['packages/protocol'] });
  assert.deepEqual([unaffected.incomplete, unaffected.unavailable], [[], []]);
  assert.deepEqual(unaffected.fresh, []);

  await write('pnpm-lock.yaml', lock.replace('fixture-child', 'changed-child'));
  git('add', 'pnpm-lock.yaml');
  git('commit', '-qm', 'changed transitive resolution');
  const changedTree = git('rev-parse', 'HEAD');
  const changed = await commitGateTypecheck({ repo, base, tree: changedTree, env, packages: ['packages/protocol'] });
  assert.deepEqual(changed.unavailable, ['packages/protocol']);
});

test('controller declaration scratch is removed on failure and after cancellation', { skip: process.platform === 'win32', timeout: 20_000 }, async t => {
  const { repo, candidate, env, request, remainingScratch } = await controllerDeclarationFixture(t);
  const command = ['--input-type=module', '-e', `
    import { commitGateTypecheck } from ${JSON.stringify(new URL('./commitPackageTypecheck.mjs', import.meta.url).href)};
    await commitGateTypecheck(${JSON.stringify({ repo, base: `${candidate}^`, tree: candidate, packages: request.packages })});
  `];
  const failed = spawnSync(process.execPath, command, { cwd: repo, encoding: 'utf8', timeout: 8_000,
    env: { ...env, TEST_DECLARATION_COMPILER: 'fail' } });
  assert.match(failed.stderr, /controller comparison incomplete/u);
  assert.deepEqual(await remainingScratch(), []);

  const ready = join(repo, 'comparison-started');
  const events = watch(repo, { signal: t.signal });
  const started = (async () => {
    for await (const event of events) {
      if (event.filename === 'comparison-started' && existsSync(ready)) return;
    }
  })();
  const child = spawn(process.execPath, command, { cwd: repo, stdio: 'ignore',
    env: { ...env, TEST_DECLARATION_COMPILER: 'wait', TEST_DECLARATION_READY: ready } });
  const ended = once(child, 'close');
  t.after(() => child.kill());
  try {
    const running = await Promise.race([started.then(() => true), ended.then(() => false)]);
    assert(running && existsSync(ready), 'the compiler reached an active exact scratch tree');
    child.kill('SIGTERM');
    await ended;
    assert.deepEqual(await remainingScratch(), [], 'cancelled comparison removed its exact-tree scratch before returning');
  } finally {
    await events.return();
    // Also retire the fixture leaf when this test runs against the pre-fix process owner.
    if (existsSync(ready)) {
      try { process.kill(Number(readFileSync(ready, 'utf8')), 'SIGTERM'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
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


test('Protocol and SDK declaration diagnostics remain available without blocking publication', async t => {
  const { repo, commit } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('rm', '-r', '--quiet', '--', 'apps/cli');
  git('commit', '--quiet', '-m', 'remove fixture CLI for declaration-only check');
  const state = join(repo, '.git/typecheck-state');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state,
    HAPPIER_COMMIT_TYPECHECK_GATE: 'block', HAPPIER_COMMIT_TYPECHECK_WORKERS: ' ' };
  await commit('packages/plugin-sdk/package.json', JSON.stringify({ name: '@x/plugin-sdk', scripts: { typecheck: 'tsc' } }));
  await commit('packages/plugin-sdk/src/index.ts', 'export function api(): number { return 0; }\n');
  for (const dir of ['packages/protocol', 'packages/plugin-sdk']) {
    await commit(`${dir}/tsconfig.json`, JSON.stringify({ compilerOptions: { declaration: true, isolatedDeclarations: true } }));
    // A package-owned declaration input outside the product's generated projections.
    const file = `${dir}/api.ts`;
    const base = await commit(file, 'export function api(): number { return 1; }\n');
    const tree = await commit(file, 'export function api() { return 1; }\n');
    const diagnostic = { file, line: 1, column: 17, code: 9007, text: 'Function must have an explicit return type annotation.' };
    for (const [rev, rows] of [[base, []], [tree, [diagnostic]]]) {
      const resultDir = join(state, 'results', git('rev-parse', `${rev}^{tree}`));
      await mkdir(resultDir, { recursive: true });
      await writeFile(join(resultDir, `${dir.replaceAll('/', '__')}.prepared-declarations.json`), JSON.stringify({ rows }));
    }
    await writeFile(join(state, 'verdicts.log'), `2026-11-21T00:00:00.000Z ROLLING-ok scope=packages base=${base} head=${tree} packages=${dir} new=0 incomplete=- unavailable=- 1.0s\n`, { flag: 'a' });
    const verdict = await runCommitGate({ repo, base, tree, env, label: 'commit-partial' });
    assert.equal(verdict.verdict, 'pass', dir);
    const comparison = await commitGateTypecheck({ repo, base, tree, env });
    assert.equal(comparison.fresh[0]?.code, 9007, dir);
    assert.equal(git('rev-parse', 'HEAD'), tree);
  }
});

test('the gate reports missing published workspace declarations as incomplete instead of attributing them', async t => {
  const { repo, commit } = await workspace(t);
  await commit('packages/protocol/package.json', JSON.stringify({ name: '@x/protocol', scripts: { typecheck: 'tsc' },
    exports: { './*': { 'happier-source': './src/*.ts', types: './dist/*.d.ts', default: './dist/*.js' } } }));
  const base = await commit('packages/sdk/src/index.ts', 'export const value = 2;\n');
  const tree = await commit('packages/sdk/src/index.ts', 'export const value = 3;\n');
  const head = execFileSync('git', ['rev-parse', `${tree}^{tree}`], { cwd: repo, encoding: 'utf8' }).trim();
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'declaration-cache') };
  const row = { file: 'packages/sdk/src/index.ts', line: 1, column: 1, code: 7016,
    text: "Could not find a declaration file for module '@x/protocol/index'. '/worker/packages/protocol/dist/index.js' implicitly has an 'any' type." };
  const compare = (text = row.text) => commitGateTypecheck({ repo, base, tree, env, record: false,
    remote: (revisions, dirs) => new Map(revisions.map(id => [id,
      new Map(dirs.map(dir => [dir, id === head ? [{ ...row, text }] : []]))])) });
  const incomplete = await compare();
  assert.deepEqual(incomplete.incomplete, ['packages/sdk']);
  assert.deepEqual(incomplete.fresh, []);
  const sourceError = await compare(row.text.replace('@x/protocol/index', '@x/protocol/missing'));
  assert.equal(sourceError.fresh[0]?.code, 7016, 'an export whose TypeScript source is absent can still be a real regression');
});

test('a declared workspace TS2307 with a missing build output is an environment verdict', async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.fixture-state');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  await commit('packages/protocol/package.json', JSON.stringify({ name: '@x/protocol',
    exports: { '.': { 'happier-source': './src/index.ts', types: './dist/index.d.ts' } } }));
  const sha = await commit('packages/sdk/src/index.ts', "import { value } from '@x/protocol';\nexport { value };\n");
  const head = execFileSync('git', ['rev-parse', `${sha}^{tree}`], { cwd: repo, encoding: 'utf8' }).trim();
  const row = specifier => ({ file: 'packages/sdk/src/index.ts', line: 1, column: 23, code: 2307,
    text: `Cannot find module '${specifier}' or its corresponding type declarations.` });
  const check = async specifier => {
    // The compiler is the system boundary. The exact trees, publication files,
    // cache and report are handled by their owners.
    const checker = treeTypechecker({ repo, state, env, capturedWorktree: repo, log: () => {},
      compile: () => ({ rows: [row(specifier)], ms: 0 }) });
    return commitGateTypecheck({ repo, base: `${sha}^`, tree: sha, env, log: () => {},
      remote: trees => new Map(trees.map(tree => [tree,
        tree === head ? checker.rowsAt(tree, ['packages/sdk']) : new Map([['packages/sdk', []]])])) });
  };

  const result = await check('@x/protocol');
  assert.deepEqual(result.fresh, []);
  assert.deepEqual(result.unavailable, ['packages/sdk']);
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), /GATE-unavailable .*environment: missing workspace build output/u);
  const output = join(repo, 'packages', 'protocol', 'dist');
  await mkdir(output);
  await writeFile(join(output, 'index.d.ts'), 'export declare const value: number;\n');
  assert.equal((await check('@x/protocol')).fresh[0]?.code, 2307, 'a present export requires investigation');
});

test('the gate withholds a verdict when the worker cannot load a declared ambient dependency', async t => {
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-report-ambient-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  await commit('packages/leaf/package.json', JSON.stringify({ name: '@x/leaf', scripts: { typecheck: 'tsc' },
    devDependencies: { '@types/node': '24.0.0' } }));
  const sha = await commit('packages/leaf/src/index.ts', 'export const value = 42;');
  const source = { file: 'packages/leaf/src/index.ts', line: 1, column: 1, code: 2741,
    text: "Property 'NODE_ENV' is missing in type 'Record<string, string>' but required in type 'ProcessEnv'." };
  const missing = { file: '<global>', line: 0, column: 0, code: 2688,
    text: "Cannot find type definition file for 'node'." };
  const options = { repo, env, base: `${sha}^`, tree: sha, log: () => {} };
  const head = execFileSync('git', ['rev-parse', `${sha}^{tree}`], { cwd: repo, encoding: 'utf8' }).trim();
  const compare = diagnose => commitGateTypecheck({ ...options,
    remote: trees => new Map(trees.map(tree => [tree, new Map([['packages/leaf', tree === head ? [source, diagnose] : []]])])) });
  const partial = await compare(missing);
  assert.deepEqual(partial.fresh, []);
  assert.deepEqual(partial.incomplete, ['packages/leaf']);
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), /GATE-REFUSED .*new=0 incomplete=packages\/leaf/u);
  const authored = await compare({ ...missing, text: missing.text.replace('node', 'typo') });
  assert.ok(authored.fresh.some(row => row.code === 2688));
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

test('a transient publisher can exit before the rolling generated checkpoint advances', {
  skip: process.platform !== 'linux' || process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1', timeout: 15_000,
}, async t => {
  const repo = await mkdtemp(join(tmpdir(), 'rolling-service-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-qb', 'v0.3');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'base');
  await mkdir(join(repo, 'scripts/workspaces'), { recursive: true });
  const gate = 'scripts/workspaces/commitGate.mjs';
  await writeFile(join(repo, gate), 'export const supportsRollingGeneratedOutputs = true;');
  git('add', '--', gate);
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  const state = join(repo, '.git/state');
  await mkdir(state);
  const events = watch(state, { signal: t.signal });
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const submit = spawn('systemd-run', ['--user', '--wait', '--pipe', '--quiet', '--collect', '--expand-environment=no',
    '--property=KillMode=control-group', '--working-directory=' + repo, '--setenv=HAPPIER_COMMIT_TYPECHECK_DIR=' + state,
    '--', process.execPath, entry, '--kick'], { stdio: 'inherit', signal: t.signal });
  assert.deepEqual(await once(submit, 'close'), [0, null]);
  const checkpoints = ['generated-outputs', 'changed-tests'].map(lane => join(state, 'rolling-head-' + lane));
  try {
    while (!checkpoints.every(path => existsSync(path))) await events.next();
    for (const path of checkpoints) assert.equal(await readFile(path, 'utf8'), git('rev-parse', 'HEAD'));
  } finally {
    await events.return();
  }
});

test('kick releases the generated writer from a publishing service that reaps its child processes', {
  skip: process.platform !== 'linux',
}, async t => {
  const { repo, commit } = await workspace(t);
  const head = await commit('scripts/workspaces/commitGate.mjs', 'export const supportsRollingGeneratedOutputs = true;');
  execFileSync('git', ['update-ref', 'refs/heads/v0.3', head], { cwd: repo });
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/v0.3'], { cwd: repo });
  const previous = process.env.INVOCATION_ID;
  process.env.INVOCATION_ID = 'fixture';
  const read = fs.readFileSync;
  const exec = childProcess.execFileSync;
  const cgroup = t.mock.method(fs, 'readFileSync', (file, ...args) => file === '/proc/self/cgroup'
    ? '0::/user.slice/user-1000.slice/user@1000.service/app.slice/publish.service\n' : read(file, ...args));
  const manager = t.mock.method(childProcess, 'execFileSync', (command, ...args) => command === 'systemctl'
    ? 'Transient=yes\nExitType=main\nKillMode=control-group\n' : exec(command, ...args));
  const released = [];
  const start = t.mock.method(childProcess, 'spawn', (command, args) => {
    if (command === 'systemd-run' && args.includes('--user') && args.includes('--scope')) released.push(args.at(-1));
    return { unref() {} };
  });
  syncBuiltinESMExports();
  try {
    kickRollingHeadTypecheck({ repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, '.git/state') } });
    assert.ok(released.includes('--rolling-generated'), 'the writer would die with its submitting service');
  } finally {
    if (previous === undefined) delete process.env.INVOCATION_ID;
    else process.env.INVOCATION_ID = previous;
    for (const mock of [start, manager, cgroup]) mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('kick leaves a busy HEAD follower in charge and wakes it again after release', async t => {
  const { repo } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const detached = [];
  const spawn = t.mock.method(childProcess, 'spawn', (_program, args) => {
    detached.push(args.at(-1));
    return { unref() {} };
  });
  syncBuiltinESMExports();
  try {
    await withWorkspaceBundleLock(() => kickRollingHeadTypecheck({ repo, env }),
      { lockPath: join(state, 'runtime-entry-loads.lock') });
    assert.ok(detached.includes('--rolling-reports'));
    assert.ok(detached.includes('--rolling-changed-tests'));
    assert.ok(!detached.includes('--rolling-entry-loads'), JSON.stringify(detached));
    detached.length = 0;
    kickRollingHeadTypecheck({ repo, env });
    assert.ok(detached.includes('--rolling-entry-loads'));
  } finally {
    spawn.mock.restore();
    syncBuiltinESMExports();
  }
});


test('rolling types reports a landed type error to its lane and never passes an unfinished comparison', async t => {
  const { rollingTypesPass } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state, HAPPIER_COMMIT_GATE_ARRIVED_AT: '1' };
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const checkpoint = join(state, 'rolling-head-types');
  await writeFile(checkpoint, base);
  const file = 'packages/protocol/src/index.ts';
  const importer = 'packages/sdk/src/index.ts';
  const broken = await commit(file, 'export const value: string = 1;', 'fix: break protocol\n\nLane: LANE-A');
  const head = await commit('packages/leaf/src/index.ts', 'export const value = 2;', 'fix: unrelated\n\nLane: LANE-B');
  const posts = [];
  const requests = [];
  const run = compare => rollingTypesPass({ repo, env, head, post: entry => posts.push(entry), log: () => {},
    compare: async request => { requests.push(request); return compare(); } });
  const verdicts = () => readFile(join(state, 'verdicts.log'), 'utf8');
  const row = path => ({ file: path, line: 1, column: 14, code: 2322, text: 'Type number is not assignable to type string.' });

  assert.equal(await run(() => { throw new Error('worker unavailable'); }), 75);
  assert.equal(await run(() => ({ fresh: [{ ...row('<global>'), line: 0 }], unowned: [], roots: 1 })), 75);
  assert.equal(await readFile(checkpoint, 'utf8'), base, 'an unfinished comparison keeps its range');
  assert.doesNotMatch(await verdicts(), /status=(?:GREEN|RED)/u);
  assert.equal(posts.length, 0);

  assert.equal(await run(() => ({ fresh: [row(file), row(importer)], unowned: [], roots: 2 })), 10);
  assert.deepEqual([requests.at(-1).base, requests.at(-1).tree], [base, head]);
  assert.notEqual(requests.at(-1).env.HAPPIER_COMMIT_GATE_ARRIVED_AT, '1');
  assert.ok(!requests.at(-1).queueFirst, 'the automatic check waits its turn');
  assert.match(await verdicts(), new RegExp(`ROLLING-TYPES status=RED base=${base} head=${head} new=2 `, 'u'));
  assert.equal(posts.length, 2);
  const [owned, inherited] = posts;
  assert.match(owned, / → LANE-A — URGENT — /u);
  assert.ok(owned.includes(head) && owned.includes(broken.slice(0, 11)) && owned.includes(`${file}:1:14 TS2322`), owned);
  assert.match(inherited, / → P03 ORCH — URGENT — /u);
  assert.ok(inherited.includes(`${importer}:1:14 TS2322`) && inherited.includes('No commit in that range changed these files'), inherited);
  assert.equal(await readFile(checkpoint, 'utf8'), head);
});

test('rolling types gives an error in an unchanged file to the lane that changed its import', async t => {
  const { rollingTypesPass } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const importer = 'packages/leaf/src/consumer.ts';
  await commit(importer, "import { shape } from './shape/index.js';\nexport const value = shape;", 'chore: importer\n\nLane: LANE-OLD');
  await writeFile(join(state, 'rolling-head-types'), execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim());
  await commit('packages/leaf/src/shape/index.ts', 'export const shape = 2;', 'fix: shape\n\nLane: LANE-SHAPE');
  const head = await commit('packages/protocol/src/index.ts', 'export const value = 9;', 'fix: other\n\nLane: LANE-OTHER');
  const posts = [];
  assert.equal(await rollingTypesPass({ repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, head, log: () => {},
    post: entry => posts.push(entry),
    compare: async () => ({ fresh: [{ file: importer, line: 2, column: 1, code: 2322, text: 'wrong' }], unowned: [], roots: 1 }) }), 10);
  assert.equal(posts.length, 1);
  assert.match(posts[0], / → LANE-SHAPE — URGENT — /u);
});

test('rolling types posts the other errors when one post fails, and keeps its range open', async t => {
  const { rollingTypesPass } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  await writeFile(join(state, 'rolling-head-types'), execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim());
  const files = ['packages/protocol/src/index.ts', 'packages/leaf/src/index.ts'];
  await commit(files[0], 'export const value = 5;', 'fix: one\n\nLane: LANE-ENDED');
  const head = await commit(files[1], 'export const value = 6;', 'fix: two\n\nLane: LANE-B');
  const posts = [];
  const run = post => rollingTypesPass({ repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, head, log: () => {}, post,
    compare: async () => ({ fresh: files.map(file => ({ file, line: 1, column: 1, code: 2322, text: 'wrong' })), unowned: [], roots: 2 }) });
  assert.equal(await run(entry => {
    if (entry.includes(' → LANE-ENDED — ')) throw new Error('Refusing a post whose addressees have all ended');
    posts.push(entry);
  }), 75);
  assert.equal(posts.length, 1);
  assert.match(posts[0], / → LANE-B — URGENT — /u);
  assert.notEqual(await readFile(join(state, 'rolling-head-types'), 'utf8'), head);
});

test('rolling types names the uncommitted file a landed caller depends on', async t => {
  const { rollingTypesPass } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const owner = 'packages/protocol/src/index.ts';
  const caller = 'packages/sdk/src/index.ts';
  await commit(owner, 'export const known = 1;\nexport const value = 1;', 'chore: owner');
  await writeFile(join(state, 'rolling-head-types'), execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim());
  const head = await commit(caller, 'export const value = 2;', 'fix: call the option\n\nLane: LANE-A');
  await writeFile(join(repo, owner), 'export const known = 1; // known\nexport const value = 1;\nexport const spare = 2;\n');
  const posts = [];
  const row = (name, line) => ({ file: caller, line, column: 1, code: 2353,
    text: `Object literal may only specify known properties, and '${name}' does not exist in type 'Options'.` });
  assert.equal(await rollingTypesPass({ repo, env, head, post: entry => posts.push(entry), log: () => {},
    compare: async () => ({ fresh: [row('spare', 4), row('known', 5), row('absent', 6)], unowned: [], roots: 1 }) }), 10);
  assert.equal(posts.length, 1);
  assert.match(posts[0], / → LANE-A — URGENT — .*spare/u);
  assert.ok(posts[0].includes(`\`${caller}:4\``) && posts[0].includes(`uncommitted change in \`${owner}\``), posts[0]);
  assert.equal(posts[0].match(/uncommitted change in/gu).length, 1, 'a name already on v0.3, or found nowhere, is an ordinary error');
});

test('the rolling types command records a verdict line for its exact HEAD', { skip: process.platform !== 'linux' }, async t => {
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  await mkdir(state);
  await writeFile(join(state, 'rolling-head-types'), execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim());
  const head = await commit('packages/leaf/src/index.ts', 'export const value: string = 1;');
  const entry = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));
  const run = childProcess.spawnSync(process.execPath, [entry, '--rolling-types'], { cwd: repo, encoding: 'utf8',
    env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state } });
  // The fixture has no board, so the error cannot be delivered and its range must stay open. A host
  // without compiler capacity reports an unfinished comparison. Neither may pass.
  assert.equal(run.status, 75, run.stderr);
  assert.match(await readFile(join(state, 'verdicts.log'), 'utf8'), new RegExp(`ROLLING-TYPES status=(?:RED|INCOMPLETE) .*head=${head} `, 'u'));
  assert.notEqual(await readFile(join(state, 'rolling-head-types'), 'utf8'), head);
});

test('rolling types starts a new process for commits that landed during its comparison', async t => {
  const { rollingTypes } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const started = [];
  const spawned = t.mock.method(childProcess, 'spawn', (_program, args) => {
    started.push(args.at(-1));
    return { unref() {} };
  });
  syncBuiltinESMExports();
  try {
    const checked = [];
    const pass = async ({ head }) => { checked.push(head); return 0; };
    await rollingTypes(repo, { env, pass });
    assert.deepEqual(started, []);
    let head;
    await rollingTypes(repo, { env, pass: async request => {
      kickRollingHeadTypecheck({ repo, env });
      assert.ok(!started.includes('--rolling-types'), 'one comparison runs at a time');
      started.length = 0;
      head = await commit('packages/leaf/src/index.ts', 'export const value = 2;');
      return pass(request);
    } });
    assert.deepEqual(started, ['--rolling-types']);
    await rollingTypes(repo, { env, pass });
    assert.equal(checked.at(-1), head);
  } finally {
    spawned.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a rolling follower with outdated tooling stops between batches', { timeout: 60_000 }, async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, '.git/rolling-state') };
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  let outdated = false;
  const batches = [];
  await runRollingHeadBatches({ repo, env, follow: true, post: () => {}, toolingChanged: () => outdated,
    remoteForScope: () => async (_tree, dirs) => {
      if (!outdated) {
        outdated = true;
        await commit('packages/leaf/src/index.ts', 'export const value = 2;');
      }
      return new Map(dirs.map(dir => [dir, []]));
    },
    log: entry => { if (entry.includes('batch starting')) batches.push(entry); } });
  assert.equal(batches.length, 1);
  assert.ok(batches[0].includes(`head=${head}`));
});

test('a rolling follower with outdated tooling keeps checking the CLI until its long check ends, then hands over before old comparisons', { timeout: 60_000 }, async t => {
  // 2026-12-23 20:08 to 04:21 UTC: a packages check held the hand-over for eight hours and no CLI check started.
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/rolling-state');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const tree = revision => execFileSync('git', ['rev-parse', `${revision}^{tree}`], { cwd: repo, encoding: 'utf8' }).trim();
  const clean = dirs => new Map(dirs.map(dir => [dir, []]));
  const options = { repo, env, log: () => {}, post: () => {} };
  assert.equal(await runRollingHeadBatches({ ...options, remoteForScope: () => async (_tree, dirs) => clean(dirs) }), 0);
  await rm(join(state, 'results', tree('HEAD'), 'packages__leaf.prepared-declarations.json'));
  const cli = 'apps/cli/src/index.ts';
  const leaf = 'packages/leaf/src/index.ts';
  const gate = () => Promise.withResolvers();
  const [cliStarted, finishCli, packagesStarted, finishPackages, secondCli, thirdCli, historyStarted, finishHistory, handedOver] = Array.from({ length: 9 }, gate);
  const first = await commit(cli, 'export const value = 2;');
  let outdated = false;
  let second;
  let third;
  const running = runRollingHeadBatches({ ...options, follow: true, toolingChanged: () => outdated,
    handOver: () => handedOver.resolve(isWorkspaceBundleLockActive(join(state, 'rolling.lock'))),
    remoteForScope: scope => async (requested, dirs, side) => {
      if (side === 'base') {
        historyStarted.resolve();
        await finishHistory.promise;
        return clean(dirs);
      }
      if (scope === 'packages') {
        packagesStarted.resolve();
        await finishPackages.promise;
        return new Map(dirs.map(dir => [dir, [{ file: leaf, line: 1, column: 14, code: 2322, text: 'new' }]]));
      }
      if (requested === tree(first)) {
        cliStarted.resolve();
        await finishCli.promise;
      }
      if (second && requested === tree(second)) secondCli.resolve('checked');
      if (third && requested === tree(third)) thirdCli.resolve('checked');
      return clean(dirs);
    } });
  const within = promise => {
    let timer;
    return Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, 10_000, 'nothing'); })]).finally(() => clearTimeout(timer));
  };
  try {
    await cliStarted.promise;
    await commit(leaf, 'export const value: number = "wrong";');
    await packagesStarted.promise;
    outdated = true;
    second = await commit(cli, 'export const value = 3;');
    finishCli.resolve();
    assert.equal(await within(secondCli.promise), 'checked');
    third = await commit(cli, 'export const value = 4;');
    assert.equal(await within(thirdCli.promise), 'checked', 'the CLI check follows new commits while the packages check runs');
    finishPackages.resolve();
    await historyStarted.promise;
    assert.equal(await within(handedOver.promise), false, 'the successor starts on a free lock while an old comparison still runs');
  } finally {
    for (const { resolve } of [finishCli, finishPackages, finishHistory]) resolve();
    await running;
  }
});

test('kick recognizes a live rolling follower after its other scopes finish', async t => {
  const { repo } = await workspace(t);
  const state = join(repo, '.git/typecheck-state');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const detached = [];
  const spawned = t.mock.method(childProcess, 'spawn', (_program, args) => {
    detached.push(args.slice(1));
    return { unref() {} };
  });
  syncBuiltinESMExports();
  try {
    const path = join(state, 'rolling-packages.lock');
    await withWorkspaceBundleLock(() => kickRollingHeadTypecheck({ repo, env }), { lockPath: path });
    assert.ok(!detached.some(args => args.includes('--rolling')), JSON.stringify(detached));
    await writeFile(path, JSON.stringify({ pid: 2147483647, createdAtMs: 1, updatedAtMs: 1 }));
    kickRollingHeadTypecheck({ repo, env });
    assert.ok(detached.some(args => args.includes('--rolling') && args.includes('--follow')),
      'the replacement must keep the coordinator timer active while HEAD is idle');
  } finally {
    spawned.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a rolling app round pins all app verdicts and reports their combined diagnostics once', async t => {
  const { rollingAppTypecheckRound } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-app-round-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  await commit('apps/ui/package.json', '{"name":"@x/ui","scripts":{"typecheck":"tsc"}}');
  await commit('apps/server/package.json', '{"name":"@x/server","scripts":{"typecheck":"tsc"}}');
  const revision = git('rev-parse', 'HEAD');
  const pinnedTree = git('rev-parse', 'HEAD^{tree}');
  const calls = [];
  const posts = [];
  const root = { file: 'apps/ui/src/index.ts', line: 2, column: 7, code: 2322, text: 'upstream type mismatch',
    declarationOutputs: ['ui-core'] };
  const cascade = { file: 'apps/cli/src/index.ts', line: 1, column: 7, code: 6305, missingDeclaration: 'ui-core/index.d.ts',
    text: "Output file '/work/ui-core/index.d.ts' has not been built from source file '/work/apps/ui/src/index.ts'." };
  let moveHead;
  const moved = new Promise(resolve => { moveHead = resolve; });

  await rollingAppTypecheckRound({
    repo, env, revision, post: text => posts.push(text), log: () => {},
    remoteForScope: scope => async (tree, dirs) => {
      calls.push([scope, tree]);
      if (scope === 'apps/ui') {
        await commit('apps/cli/src/index.ts', 'export const value = 2;');
        moveHead();
      }
      await moved;
      return new Map([[dirs[0], scope === 'apps/server' ? [] : [root, cascade, { ...cascade, line: 2 }]]]);
    },
  });
  assert.notEqual(git('rev-parse', 'HEAD'), revision);
  assert.deepEqual(calls.map(([, tree]) => tree), [pinnedTree, pinnedTree, pinnedTree]);
  assert.deepEqual(calls.map(([scope]) => scope).sort(), ['apps/cli', 'apps/server', 'apps/ui']);
  assert.equal(posts.length, 1);
  assert.match(posts[0], new RegExp(revision));
  assert.match(posts[0], /RED/u);
  assert.equal(posts[0].match(/TS2322/g)?.length, 1);
  assert.doesNotMatch(posts[0], /TS6305/u);

  const firstDiagnostic = { file: 'packages/protocol/src/discussions/actions.ts', line: 411, column: 14,
    code: 7056, text: 'Inferred type cannot be serialized' };
  await rollingAppTypecheckRound({
    repo, env, revision: git('rev-parse', 'HEAD'), post: text => posts.push(text), log: () => {},
    remoteForScope: () => async (_tree, [dir]) => {
      const rows = new Map([[dir, null]]);
      rows.failures = new Map([[dir, 'compiler-input-incomplete']]);
      rows.failureDetails = new Map([[dir, `[typecheck-declaration-failure] ${JSON.stringify({ diagnostics: [firstDiagnostic] })}`]]);
      return rows;
    },
  });
  assert.match(posts[1], /INCOMPLETE/u);
  assert.equal(posts[1].match(/TS7056/g)?.length, 1);
  assert.match(posts[1], /packages\/protocol\/src\/discussions\/actions\.ts:411/u);
});

test('rolling HEAD publishes only complete green batches and catches up to the newest landed tree', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-head-batch-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const verified = () => git('for-each-ref', '--format=%(objectname)', 'refs/happier/verified/v0.3');
  const first = await commit('packages/leaf/src/index.ts', 'export const value = 2;');
  const treeOf = sha => git('rev-parse', sha + '^{tree}');
  let middle;
  let newest;
  const seen = new Map();
  const posts = [];
  const run = (remoteForScope, options) => runRollingHeadBatches({
    repo, env, remoteForScope, post: text => posts.push(text), log: () => {}, ...options,
  });
  const incomplete = () => async (_tree, dirs) => new Map(dirs.map(dir => [dir, null]));

  assert.equal(await run(incomplete), 2);
  assert.equal(verified(), '');
  const overdue = { now: () => Date.now() + 31 * 60 * 1000 };
  assert.equal(await run(incomplete, overdue), 2);
  assert.equal(await run(incomplete, overdue), 2);
  assert.equal(posts.filter(text => text.includes('30 minutes without a verdict')).length, 1);

  // Give the retry a new, unambiguous exact tree.
  const retry = await commit('packages/leaf/src/index.ts', 'export const value = 3;');
  assert.equal(await run(scope => async (tree, dirs) => {
    if (scope === 'packages' && tree === treeOf(retry)) {
      middle = await commit('packages/leaf/src/index.ts', 'export const value = 4;');
      newest = await commit('apps/cli/src/index.ts', 'export const value = 5;');
    }
    const selected = seen.get(tree) ?? [];
    selected.push(...dirs);
    seen.set(tree, selected);
    return new Map(dirs.map(dir => [dir, []]));
  }), 0);
  assert.equal(verified(), newest);
  assert.ok(seen.get(treeOf(newest)).includes('packages/leaf'));
  assert.ok(seen.get(treeOf(newest)).includes('apps/cli'));
  assert.ok(!seen.has(treeOf(middle)));
  assert.match(await readFile(join(state, 'verdicts.log'), 'utf8'), new RegExp(`ROLLING-HEAD status=GREEN base=${retry} head=${newest}`, 'u'));
  assert.ok(posts.some(text => text.includes(first) && text.includes('INCOMPLETE')));
});

test('rolling HEAD alerts once when an individual compiler verdict is stale despite another scope completing', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = join(repo, 'rolling-state');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  await commit('apps/cli/src/index.ts', 'export const value = 2;');
  const now = join(repo, '.project/tmp/P03-ASSESS-1223/NOW.md');
  await mkdir(dirname(now), { recursive: true });
  await writeFile(now, '# Now\n- somebody else\n');
  let time = Date.now();
  const posts = [];
  const run = cliComplete => runRollingHeadBatches({
    repo, env, now: () => time, post: text => posts.push(text), log: () => {},
    remoteForScope: () => async (_tree, dirs) =>
      new Map(dirs.map(dir => [dir, dir === 'apps/cli' && !cliComplete ? null : []])),
  });

  assert.equal(await run(true), 0);
  await commit('apps/cli/src/index.ts', 'export const value = 3;');
  time += 179 * 60 * 1000;
  assert.equal(await run(false), 2);
  assert.ok(!posts.some(post => post.includes('3 hours without a completed package typecheck')));
  time += 60 * 1000;
  assert.equal(await run(false), 2);
  assert.equal(await run(false), 2);
  const alerts = posts.filter(post => post.includes('3 hours without a completed package typecheck'));
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /apps\/cli/u);
  assert.match(await readFile(now, 'utf8'), /^# Now\n- somebody else\n- \*\*Full type check[^\n]*apps\/cli[^\n]*\n$/u);
  assert.equal(await run(true), 0);
  assert.equal(await readFile(now, 'utf8'), '# Now\n- somebody else\n');
});

test('rolling HEAD publishes CLI and Server results while UI is still running', { timeout: 5000 }, async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  for (const app of ['cli', 'server', 'ui']) {
    if (app !== 'cli') {
      await commit(`apps/${app}/package.json`, JSON.stringify({ name: `@x/${app}` }));
      await commit(`apps/${app}/tsconfig.json`, '{}');
    }
    await commit(`apps/${app}/src/index.ts`, 'export const value = 2;');
  }
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const state = join(repo, 'rolling-state');
  const posts = [];
  let releaseUi;
  const ui = new Promise(resolve => { releaseUi = resolve; });
  let roundsFinished = 0;
  const timeout = setTimeout(releaseUi, 1000);
  try {
    const status = await runRollingHeadBatches({
      repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, post: () => {},
      log: text => {
        posts.push(text);
        if (/Rolling (?:apps\/cli|apps\/server) CLEAN/u.test(text) && ++roundsFinished === 2) releaseUi();
      },
      remoteForScope: scope => async (_tree, dirs) => {
        if (scope === 'apps/ui') {
          await ui;
          assert.equal(roundsFinished, 2);
          assert.doesNotMatch(await readFile(join(state, 'verdicts.log'), 'utf8'), /ROLLING-HEAD status=GREEN/u);
        }
        return new Map(dirs.map(dir => [dir, []]));
      },
    });
    assert.equal(status, 0);
    assert.ok(posts.filter(text => text.includes(head)).some(text => /Rolling apps\/ui CLEAN/u.test(text)));
  } finally {
    clearTimeout(timeout);
  }
});

test('a free rolling scope names a new diagnostic before an older sibling finishes', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/rolling-state');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const treeOf = revision => git('rev-parse', `${revision}^{tree}`);
  const verified = () => git('for-each-ref', '--format=%(objectname)', 'refs/happier/verified/v0.3');
  const run = options => runRollingHeadBatches({
    repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, log: () => {}, post: () => {}, ...options,
  });
  const clean = dirs => new Map(dirs.map(dir => [dir, []]));
  assert.equal(await run({ remoteForScope: () => async (_tree, dirs) => clean(dirs) }), 0);
  const initial = verified();

  const older = await commit('packages/protocol/src/index.ts', 'export const value = 2;');
  const file = 'apps/cli/src/index.ts';
  const olderTree = treeOf(older);
  const olderPackagesStarted = Promise.withResolvers();
  const releaseOlderPackages = Promise.withResolvers();
  const olderCliComplete = Promise.withResolvers();
  const firstReport = Promise.withResolvers();
  const nextReport = Promise.withResolvers();
  const cliRows = new Map();
  const cliChecks = [];
  const running = run({
    log: entry => {
      if (entry.includes('Rolling apps/cli CLEAN') && entry.includes(older)) olderCliComplete.resolve();
    },
    post: entry => {
      if (!entry.includes('Rolling new diagnostics for apps/cli')) return;
      if (entry.includes(file + ':1:14 TS2322')) firstReport.resolve(entry);
      if (entry.includes(file + ':1:14 TS2345')) nextReport.resolve(entry);
    },
    remoteForScope: scope => async (tree, dirs, side) => {
      if (tree === olderTree && scope === 'packages') {
        olderPackagesStarted.resolve();
        await releaseOlderPackages.promise;
      }
      if (scope === 'apps/cli' && cliRows.has(tree)) {
        cliChecks.push([tree, side]);
        return new Map([[scope, cliRows.get(tree).map(row => ({ file, line: 1, column: 14, ...row }))]]);
      }
      return clean(dirs);
    },
  });
  let newer;
  let newest;
  const reportWhileHeld = async (report, revision) => {
    let timeout;
    try {
      const early = await Promise.race([
        report.promise,
        new Promise(resolve => { timeout = setTimeout(() => resolve(null), 3000); }),
      ]);
      assert.ok(early, 'the free CLI scope should report fresh rows while the older packages scope is held');
      assert.match(early, new RegExp(revision, 'u'));
      assert.equal(verified(), initial);
      const ledger = await readFile(join(state, 'verdicts.log'), 'utf8');
      assert.doesNotMatch(ledger, new RegExp(`ROLLING-HEAD status=(?:GREEN|RED).*head=${revision}`, 'u'));
      return early;
    } finally {
      clearTimeout(timeout);
    }
  };
  try {
    await Promise.all([olderPackagesStarted.promise, olderCliComplete.promise]);
    newer = await commit(file, 'export const value: number = "wrong";');
    const inherited = { code: 2322, text: 'wrong assignment' };
    const cascade = { code: 6305, text: 'Missing declaration', missingDeclaration: 'cli/index.d.ts' };
    cliRows.set(treeOf(newer), [{ ...inherited, declarationOutputs: ['cli'] }, cascade]);
    const first = await reportWhileHeld(firstReport, newer);
    assert.doesNotMatch(first, /TS6305/u);
    assert.match(first, /1 declaration cascade/u);
    const inserted = Array.from({ length: 6 }, (_, index) => ({
      line: index + 1, code: 2345, text: 'wrong argument',
    }));
    newest = await commit(file, [...inserted.map(() => 'acceptNumber("wrong");'), 'export const value: number = "wrong";'].join('\n'));
    cliRows.set(treeOf(newest), [{ ...inherited, line: inserted.length + 1 }, ...inserted]);
    const report = await reportWhileHeld(nextReport, newest);
    assert.match(report, /\*\*6\*\* in 1 file/u);
    const list = await readFile(join(repo, `.project/tmp/rolling-types/apps-cli-${newest.slice(0, 11)}.md`), 'utf8');
    assert.deepEqual([...list.matchAll(/:(\d+):14 TS(\d+)/gu)].map(match => [Number(match[1]), Number(match[2])]),
      inserted.map(row => [row.line, row.code]), 'name every new location and omit the unchanged error moved by the insertion');
  } finally {
    releaseOlderPackages.resolve();
    await running;
  }
  assert.equal(await running, 10);
  assert.equal(verified(), older);
  const ledger = await readFile(join(state, 'verdicts.log'), 'utf8');
  assert.equal(ledger.split('\n').filter(line => line.includes(`ROLLING-PACKAGE-COMPLETE head=${newest} packages=apps/cli`)).length, 1);
  assert.deepEqual(cliChecks, [[treeOf(newer), 'head'], [treeOf(newest), 'head']],
    'the exact verdict reuses the reported scope rows without replaying the intermediate cut');
});

test('rolling CLI publishes the newest current diagnostics while its historical comparison waits', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = join(repo, '.git/rolling-state');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const tree = revision => git('rev-parse', revision + '^{tree}');
  const baseline = git('rev-parse', 'HEAD');
  const clean = dirs => new Map(dirs.map(dir => [dir, []]));
  const options = { repo, env, log: () => {}, post: () => {} };
  assert.equal(await runRollingHeadBatches({ ...options, remoteForScope: () => async (_tree, dirs) => clean(dirs) }), 0);
  await rm(join(state, 'results', tree(baseline), 'apps__cli.with-build.json'));
  const file = 'apps/cli/src/index.ts';
  const older = await commit(file, 'export const value: number = "first";');
  const historyStarted = Promise.withResolvers();
  const resumeHistory = Promise.withResolvers();
  const latestReceipt = Promise.withResolvers();
  const checked = [];
  let latest;
  let historyRequests = 0;
  let timer;
  const running = runRollingHeadBatches({
    ...options,
    log: entry => {
      if (latest && entry.includes('Rolling apps/cli RED') && entry.includes(latest)) latestReceipt.resolve(entry);
    },
    remoteForScope: scope => async (requested, dirs, side) => {
      if (scope !== 'apps/cli') return clean(dirs);
      if (side === 'base') {
        historyRequests++;
        historyStarted.resolve();
        await resumeHistory.promise;
        return clean(dirs);
      }
      checked.push(requested);
      const olderHead = requested === tree(older);
      return new Map([[scope, [{ file, line: 1, column: 14, code: olderHead ? 2322 : 2345,
        text: olderHead ? 'first current diagnostic' : 'latest current diagnostic' }]]]);
    },
  });
  try {
    await Promise.race([historyStarted.promise, running]);
    latest = await commit(file, 'export const value: number = "latest";');
    const receipt = await Promise.race([
      latestReceipt.promise,
      new Promise(resolve => { timer = setTimeout(resolve, 3000); }),
    ]);
    assert.ok(receipt, 'the latest current CLI receipt should arrive while historical attribution is waiting');
    assert.match(receipt, /latest current diagnostic/u);
    assert.deepEqual(checked, [tree(older), tree(latest)]);
    assert.equal(historyRequests, 1);
    assert.equal(git('rev-parse', 'refs/happier/verified/v0.3'), baseline);
  } finally {
    clearTimeout(timer);
    resumeHistory.resolve();
    await running;
  }
  assert.equal(await running, 10);
  assert.equal(historyRequests, 1);
});

test('rolling follower reports a diagnostic again after its scope reverts to the verified tree', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, '.git/rolling-state') };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const file = 'apps/cli/src/index.ts';
  const original = git('show', 'HEAD:' + file) + '\n';
  const broken = 'export const value: number = "wrong";';
  const clean = () => async (_tree, dirs) => new Map(dirs.map(dir => [dir, []]));
  const options = { repo, env, post: () => {}, log: () => {} };
  assert.equal(await runRollingHeadBatches({ ...options, remoteForScope: clean }), 0);
  const first = await commit(file, broken);
  const reports = [];
  const leaf = 'packages/leaf/src/index.ts';
  const cliStarted = Promise.withResolvers();
  const packagesAdvanced = Promise.withResolvers();
  const releaseCli = Promise.withResolvers();
  let unrelated;
  let fixed;
  let again;
  const running = runRollingHeadBatches({
    ...options,
    remoteForScope: scope => async (tree, dirs, side) => {
      if (scope === 'packages' && fixed && tree === git('rev-parse', fixed + '^{tree}')) packagesAdvanced.resolve();
      if (side === 'base' || scope !== 'apps/cli') return new Map(dirs.map(dir => [dir, []]));
      if (unrelated && tree === git('rev-parse', unrelated + '^{tree}')) {
        cliStarted.resolve();
        await releaseCli.promise;
      }
      return new Map([[scope, [{ file, line: 1, column: 14, code: 2322, text: 'wrong assignment' }]]]);
    },
    post: entry => {
      if (entry.includes('Rolling new diagnostics for apps/cli')) reports.push(entry);
    },
    log: entry => {
      if (!unrelated && entry.includes('ROLLING-HEAD status=RED') && entry.includes(first)) {
        fs.writeFileSync(join(repo, leaf), 'export const value = 2;');
        git('commit', '--quiet', '-m', 'unrelated package change', '--', leaf);
        unrelated = git('rev-parse', 'HEAD');
      }
      if (!again && entry.includes('ROLLING-HEAD status=GREEN') && entry.includes(fixed)) {
        fs.writeFileSync(join(repo, file), broken);
        git('commit', '--quiet', '-m', 'reintroduce error', '--', file);
        again = git('rev-parse', 'HEAD');
      }
    },
  });
  let timeout;
  try {
    await Promise.race([cliStarted.promise, running]);
    fs.writeFileSync(join(repo, leaf), 'export const value = 3;');
    fixed = await commit(file, original);
    await Promise.race([
      packagesAdvanced.promise,
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('packages did not advance')), 3000); }),
    ]);
  } finally {
    clearTimeout(timeout);
    releaseCli.resolve();
    await running;
  }
  const status = await running;
  assert.equal(status, 10);
  assert.equal(git('rev-parse', 'refs/happier/verified/v0.3'), fixed);
  assert.deepEqual(reports.map(entry => entry.match(/Exact revision: ([a-f0-9]+)/u)?.[1]), [first, again]);
});

for (const reverted of [true, false]) {
  test(reverted
    ? 'rolling HEAD publishes an empty exact comparison while an obsolete package turn runs'
    : 'rolling HEAD skips a superseded waiting package turn when the worker frees', async t => {
    const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
    const { repo, commit } = await workspace(t);
    const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, '.git/rolling-state') };
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const tree = revision => git('rev-parse', revision + '^{tree}');
    const clean = dirs => new Map(dirs.map(dir => [dir, []]));
    const options = { repo, env, post: () => {}, log: () => {} };
    assert.equal(await runRollingHeadBatches({ ...options, remoteForScope: () => async (_tree, dirs) => clean(dirs) }), 0);
    const leaf = 'packages/leaf/src/index.ts';
    const older = await commit('apps/cli/src/index.ts', 'export const value = 2;');
    const cliStarted = Promise.withResolvers();
    const releaseCli = Promise.withResolvers();
    const packagesStarted = Promise.withResolvers();
    const releasePackages = Promise.withResolvers();
    const observed = Promise.withResolvers();
    const checked = [];
    let pending;
    let latest;
    const running = runRollingHeadBatches({
      ...options,
      log: line => {
        if (!reverted && pending && line.includes('batch starting') && line.includes(pending)) observed.resolve();
        if (reverted && pending && line.includes('ROLLING-HEAD status=GREEN') && line.includes(pending)) observed.resolve();
      },
      remoteForScope: scope => async (requested, dirs) => {
        if (scope === 'apps/cli' && requested === tree(older)) {
          cliStarted.resolve();
          await releaseCli.promise;
        }
        if (scope === 'packages') {
          checked.push(requested);
          packagesStarted.resolve();
          await releasePackages.promise;
        }
        return clean(dirs);
      },
    });
    let speculative;
    let timeout;
    try {
      await cliStarted.promise;
      speculative = await commit(leaf, 'export const value = 3;');
      await packagesStarted.promise;
      pending = await commit(leaf, reverted ? 'export const value = 1;\n' : 'export const value = 4;');
      releaseCli.resolve();
      await Promise.race([
        observed.promise,
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('exact comparison blocked by obsolete work')), 3000); }),
      ]);
      if (reverted) assert.equal(git('rev-parse', 'refs/happier/verified/v0.3'), pending);
      else latest = await commit(leaf, 'export const value = 5;');
    } finally {
      clearTimeout(timeout);
      releaseCli.resolve();
      releasePackages.resolve();
      await running;
    }
    assert.equal(await running, 0);
    assert.deepEqual(checked, reverted ? [tree(speculative)] : [tree(speculative), tree(latest)]);
    assert.equal(git('rev-parse', 'refs/happier/verified/v0.3'), latest ?? pending);
    if (!reverted) {
      const ledger = await readFile(join(env.HAPPIER_COMMIT_TYPECHECK_DIR, 'verdicts.log'), 'utf8');
      assert.ok(!ledger.split('\n').some(line => line.includes('ROLLING-HEAD status=') && line.includes('head=' + pending)));
    }
  });
}

test('rolling HEAD publishes the newest CLI result while packages still block the next exact cut', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, write, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, '.git/rolling-state') };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const tree = revision => git('rev-parse', revision + '^{tree}');
  const clean = dirs => new Map(dirs.map(dir => [dir, []]));
  const options = { repo, env, post: () => {}, log: () => {} };
  await write('apps/ui/package.json', JSON.stringify({ name: '@x/ui' }));
  await write('apps/ui/tsconfig.json', '{}');
  await commit('apps/ui/src/index.ts', 'export const value = 1;');
  assert.equal(await runRollingHeadBatches({ ...options, remoteForScope: () => async (_tree, dirs) => clean(dirs) }), 0);

  const cli = 'apps/cli/src/index.ts';
  const leaf = 'packages/leaf/src/index.ts';
  const older = await commit('apps/ui/src/index.ts', 'export const value = 2;');
  const ui = Promise.withResolvers();
  const firstCli = Promise.withResolvers();
  const packages = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  const published = Promise.withResolvers();
  const starts = new Map(['apps/ui', 'apps/cli', 'packages'].map(scope => [scope, Promise.withResolvers()]));
  const checked = [];
  let pending;
  let latest;
  const running = runRollingHeadBatches({
    ...options,
    log: line => {
      if (pending && line.includes('batch starting') && line.includes(pending)) waiting.resolve();
      if (latest && line.includes('Rolling apps/cli CLEAN') && line.includes(latest)) published.resolve();
    },
    remoteForScope: scope => async (requested, dirs) => {
      starts.get(scope).resolve();
      if (scope === 'apps/ui') await ui.promise;
      if (scope === 'packages') await packages.promise;
      if (scope === 'apps/cli') {
        checked.push(requested);
        await firstCli.promise;
      }
      return clean(dirs);
    },
  });
  let timeout;
  try {
    await starts.get('apps/ui').promise;
    await write(leaf, 'export const value = 2;');
    const speculative = await commit(cli, 'export const value = 2;');
    await Promise.all([starts.get('apps/cli').promise, starts.get('packages').promise]);
    await write(leaf, 'export const value = 3;');
    pending = await commit(cli, 'export const value = 3;');
    ui.resolve();
    await waiting.promise;
    latest = await commit(cli, 'export const value = 4;');
    firstCli.resolve();
    await Promise.race([
      published.promise,
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('CLI blocked by packages between exact cuts')), 3000); }),
    ]);
    assert.deepEqual(checked, [tree(speculative), tree(latest)]);
    assert.equal(git('rev-parse', 'refs/happier/verified/v0.3'), older);
  } finally {
    clearTimeout(timeout);
    ui.resolve();
    firstCli.resolve();
    packages.resolve();
    await running;
  }
  assert.equal(await running, 0);
  assert.equal(git('rev-parse', 'refs/happier/verified/v0.3'), latest);
});

test('rolling HEAD completes exact cuts while commits keep arriving between package turns', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, '.git/rolling-state') };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const tree = revision => git('rev-parse', revision + '^{tree}');
  const clean = dirs => new Map(dirs.map(dir => [dir, []]));
  const options = { repo, env, post: () => {}, log: () => {} };
  assert.equal(await runRollingHeadBatches({ ...options, remoteForScope: () => async (_tree, dirs) => clean(dirs) }), 0);
  const leaf = 'packages/leaf/src/index.ts';
  const land = (file, value) => {
    fs.writeFileSync(join(repo, file), value);
    git('add', '--', file);
    git('commit', '--quiet', '-m', value);
    return git('rev-parse', 'HEAD');
  };
  const older = await commit('apps/cli/src/index.ts', 'export const value = 2;');
  const cliStarted = Promise.withResolvers();
  const releaseCli = Promise.withResolvers();
  const packagesStarted = Promise.withResolvers();
  const releasePackages = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  const checked = [];
  const green = [];
  const waves = [];
  let pending;
  const running = runRollingHeadBatches({
    ...options,
    log: line => {
      if (pending && line.includes('batch starting') && line.includes(pending)) waiting.resolve();
      if (line.includes('ROLLING-HEAD status=GREEN')) green.push(git('rev-parse', 'refs/happier/verified/v0.3'));
    },
    remoteForScope: scope => async (requested, dirs) => {
      if (scope === 'apps/cli' && requested === tree(older)) {
        cliStarted.resolve();
        await releaseCli.promise;
      }
      if (scope === 'packages') {
        checked.push(requested);
        if (checked.length === 1) {
          packagesStarted.resolve();
          await releasePackages.promise;
        } else if (waves.length < 3) {
          // A docs landing moves HEAD between dispatch and the next aggregate
          // selection. Another package edit lands while that compiler runs.
          land('README.md', 'docs ' + waves.length);
          await new Promise(resolve => setImmediate(resolve));
          waves.push(land(leaf, 'export const value = ' + (5 + waves.length) + ';'));
        }
      }
      return clean(dirs);
    },
  });
  let speculative;
  try {
    await cliStarted.promise;
    speculative = await commit(leaf, 'export const value = 3;');
    await packagesStarted.promise;
    pending = await commit(leaf, 'export const value = 4;');
    releaseCli.resolve();
    await waiting.promise;
    waves.push(await commit(leaf, 'export const value = 5;'));
  } finally {
    releaseCli.resolve();
    releasePackages.resolve();
    await running;
  }
  assert.equal(await running, 0);
  assert.deepEqual(checked, [speculative, ...waves].map(tree), 'skip the superseded turn and avoid redundant compiler requests');
  assert.equal(green[0], older);
  assert.equal(green.at(-1), waves.at(-1));
  assert.ok(waves.slice(0, -1).some(revision => green.includes(revision)),
    'an exact comparison must finish before the stream stops');
});

for (const missing of ['head', 'base']) {
  test(`rolling packages report each new diagnostic once with a sibling's ${missing} unavailable`, async t => {
    const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
    const { repo, commit } = await workspace(t);
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const state = join(repo, '.git/rolling-state');
    const file = 'packages/leaf/src/index.ts';
    const broken = 'export const value: number = "wrong";\n';
    const first = await commit(file, broken);
    const firstTree = git('rev-parse', 'HEAD^{tree}');
    const reports = [];
    let second;
    const status = await runRollingHeadBatches({
      repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, log: () => {},
      remoteForScope: () => async (tree, dirs, side) => new Map(dirs.map(dir => {
        if (dir === 'packages/sdk' && side === missing) return [dir, null];
        if (side === 'base' || !['packages/leaf', 'packages/sdk'].includes(dir)) return [dir, []];
        const rows = [{ file: dir + '/src/index.ts', line: 1, column: 14, code: 2322, text: 'wrong assignment' }];
        if (dir === 'packages/leaf' && tree !== firstTree) rows.push({ ...rows[0], line: 2, code: 2345, text: 'wrong argument' });
        return [dir, rows];
      })),
      post: entry => {
        if (entry.includes('Rolling new diagnostics for packages')) reports.push(entry);
        if (entry.includes('Rolling HEAD INCOMPLETE') && !second) {
          fs.writeFileSync(join(repo, file), broken + 'acceptNumber("wrong");\n');
          git('commit', '--quiet', '-m', 'another error', '--', file);
          second = git('rev-parse', 'HEAD');
        }
      },
    });
    assert.equal(status, 2);
    assert.equal(git('for-each-ref', '--format=%(objectname)', 'refs/happier/verified/v0.3'), '');
    const ledger = await readFile(join(state, 'verdicts.log'), 'utf8');
    assert.deepEqual([...ledger.matchAll(/ROLLING-HEAD status=INCOMPLETE .*?head=(\w+)/gu)].map(match => match[1]), [first, second]);
    assert.deepEqual(reports.map(entry => [...entry.matchAll(/(packages\/\S+:\d+:\d+ TS\d+)/gu)].map(match => match[1])),
      [[file + ':1:14 TS2322'], [file + ':2:14 TS2345']]);
    for (const entry of reports) assert.match(entry, /→ P03 ORCH — CLAIM — Rolling new diagnostics for packages/u);
  });
}

test('rolling HEAD boots and advances the QA cut with inherited diagnostics', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const verified = () => git('for-each-ref', '--format=%(objectname)', 'refs/happier/verified/v0.3');
  const diagnostic = { file: 'packages/leaf/src/index.ts', line: 1, column: 7, code: 2322, text: 'inherited diagnostic' };
  const next = await commit('packages/leaf/src/index.ts', '\nexport const value = 1;');
  const parentTree = git('rev-parse', `${next}^^{tree}`);
  const run = () => runRollingHeadBatches({
    repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'rolling-state') },
    post: () => {}, log: () => {},
    remoteForScope: () => async (tree, dirs) => new Map(dirs.map(dir => [
      dir, dir === 'packages/leaf' ? [{ ...diagnostic, line: tree === parentTree ? 1 : 2 }] : [],
    ])),
  });
  assert.equal(await run(), 0);
  assert.equal(verified(), next);
  const later = await commit('packages/leaf/src/index.ts', '\nexport const value = 1;\nexport const other = 3;');
  assert.equal(await run(), 0);
  assert.equal(verified(), later);
});

test('rolling HEAD retries only the incomplete workspace on both sides of a global compiler failure', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const state = join(repo, '.git/typecheck-state');
  const dir = 'apps/cli';
  const file = 'apps/cli/src/index.ts';
  const head = await commit('README.md', 'same compiler inputs');
  const baseTree = git('rev-parse', 'HEAD^^{tree}');
  const inherited = { file, line: 1, column: 7, code: 2322, text: 'Inherited diagnostic' };
  const missing = { file: '<global>', line: 0, column: 0, code: 6053, text: 'Missing generated declaration' };
  // A prior worker cached an incomplete comparison alongside its located rows.
  const old = join(state, 'results', baseTree, 'apps__cli.with-build.json');
  await mkdir(dirname(old), { recursive: true });
  await writeFile(old, JSON.stringify({ tree: baseTree, package: dir, rows: [missing, inherited] }));
  const requests = [];
  const run = failedSide => runRollingHeadBatches({
    repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, post: () => {}, log: () => {},
    remoteForScope: () => async (_tree, dirs, side) => {
      requests.push([side, ...dirs]);
      return new Map(dirs.map(pkg => [pkg, pkg !== dir ? [] : side === failedSide ? [missing, inherited] : [inherited]]));
    },
  });
  const verified = () => git('for-each-ref', '--format=%(objectname)', 'refs/happier/verified/v0.3');
  const ledger = () => readFileSync(join(state, 'verdicts.log'), 'utf8');
  assert.equal(await run('head'), 2);
  assert.match(ledger(), /apps\/cli: compiler-global-diagnostic/u);
  assert.equal(verified(), '');
  requests.length = 0;
  assert.equal(await run('base'), 2);
  assert.deepEqual(requests, [['head', dir], ['base', dir]]);
  assert.match(ledger(), /apps\/cli: baseline-compiler-incomplete/u);
  assert.equal(verified(), '');
  requests.length = 0;
  assert.equal(await run(), 0);
  assert.deepEqual(requests, [['base', dir]]);
  assert.equal(verified(), head);
});

test('rolling HEAD refuses to publish a verdict citing a file absent from the batch tree', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-mismatched-tree-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const head = await commit('apps/cli/src/index.ts', 'export const value = 2;');
  const file = 'packages/leaf/src/foreign.ts';
  await writeFile(join(repo, file), 'export {};');
  assert.equal(spawnSync('git', ['cat-file', '-e', `${head}:${file}`], { cwd: repo }).status, 128);
  const posts = [];
  const logs = [];
  const run = remoteForScope => runRollingHeadBatches({
    repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, remoteForScope,
    post: entry => posts.push(entry), log: entry => logs.push(entry),
  });
  const diagnostic = { file, line: 1, column: 7, code: 2322, text: 'wrong source tree' };
  const status = await run(() => async (_tree, dirs) => {
    const rows = new Map(dirs.map(dir => [dir, dir === 'apps/cli' ? null : []]));
    rows.failureDetails = new Map([['apps/cli',
      `[typecheck-declaration-failure] ${JSON.stringify({ diagnostics: [diagnostic] })}`]]);
    return rows;
  });
  assert.equal(status, 2);
  assert.ok(!posts.some(post => post.includes('Rolling HEAD INCOMPLETE')));
  assert.doesNotMatch(await readFile(join(state, 'verdicts.log'), 'utf8'), /ROLLING-HEAD status=/u);
  assert.ok(logs.some(log => log.includes(file) && log.includes(head)));

  assert.equal(await run(() => async (_tree, dirs) =>
    new Map(dirs.map(dir => [dir, dir === 'apps/cli' ? [diagnostic] : []]))), 2);
  assert.doesNotMatch(await readFile(join(state, 'verdicts.log'), 'utf8'), /ROLLING-HEAD status=/u);

  // The rejection is retryable on the same SHA.
  assert.equal(await run(() => async (_tree, dirs) => new Map(dirs.map(dir => [dir, []]))), 0);
  assert.ok(logs.some(log => log.includes('ROLLING-HEAD status=GREEN') && log.includes(head)));
});

test('a restarted rolling follower posts only the causes added since its last completed check', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, '.git/rolling-state') };
  const file = 'apps/cli/src/index.ts';
  const old = { file, line: 1, column: 1, code: 2322, text: 'an error reported before' };
  const uses = Array.from({ length: 40 }, (_, index) => ({ file, line: 1, column: index + 2, code: 2353,
    text: `Object literal may only specify known properties, and 'spare' does not exist in type 'Options${index}'.` }));
  const others = Array.from({ length: 20 }, (_, index) => ({ file, line: 1, column: index + 50, code: 2339,
    text: `Property 'missing${index}' does not exist on type 'Owner'.` }));
  let posts = [];
  const pass = rows => runRollingHeadBatches({ repo, env, log: () => {}, post: entry => {
    posts.push(entry);
  }, remoteForScope: () => async (_tree, dirs) => new Map(dirs.map(dir => [dir, dir === 'apps/cli' ? rows : []])) });
  const reports = () => posts.filter(entry => entry.includes('Rolling new diagnostics for apps/cli'));
  await pass([]);
  await commit(file, 'export const value = 2;', 'fix: first\n\nLane: LANE-A');
  await pass([old]);
  assert.match(reports()[0], / → LANE-A — CLAIM — /u);

  posts = [];
  const other = 'apps/cli/src/other.ts';
  await commit(other, 'export const other = 1;', 'fix: other\n\nLane: LANE-C');
  const head = await commit(file, 'export const value = 3;', 'fix: second\n\nLane: LANE-B');
  await pass([old, ...uses, ...others, { ...uses[0], file: other, text: "Cannot find name 'gone'." }, { ...uses[0], file: other, line: 2, text: "Cannot find name 'gone'." }]);
  assert.equal(reports().length, 2, 'one post for each lane');
  const report = reports().find(entry => entry.includes('→ LANE-B —'));
  const second = reports().find(entry => entry.includes('→ LANE-C —'));
  assert.ok(second.includes("'gone'") && !second.includes("'spare'"), second);
  const keys = reports().map(entry => /rolling-verdict:(\w+)/u.exec(entry)[1]);
  assert.notEqual(keys[0], keys[1], 'the board must not drop one as a repeat of the other');
  assert.ok(report.trimEnd().split('\n').length <= 15, report);
  assert.match(report, /62 new error\(s\) from 22 cause\(s\)/u);
  assert.match(report, /\*\*40\*\* in 1 file\(s\): unknown name 'spare'/u);
  assert.doesNotMatch(report, /an error reported before/u);
  const list = await readFile(join(repo, `.project/tmp/rolling-types/apps-cli-${head.slice(0, 11)}.md`), 'utf8');
  assert.equal(list.match(/^- /gmu).length, 62);
});

test('the first finished rolling check of a package is a starting point, not a list of new errors', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('update-ref', 'refs/happier/verified/v0.3', 'HEAD');
  const file = 'apps/cli/src/index.ts';
  const row = text => ({ file, line: 1, column: 1, code: 2322, text });
  const posts = [];
  const pass = rows => runRollingHeadBatches({ repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, '.git/rolling-state') },
    log: () => {}, post: entry => posts.push(entry),
    remoteForScope: () => async (_tree, dirs, side) => new Map(dirs.map(dir => [dir, dir === 'apps/cli' && side !== 'base' ? rows : []])) });
  const dated = async (source, subject, date) => {
    process.env.GIT_COMMITTER_DATE = date;
    try { return await commit(file, source, subject); } finally { delete process.env.GIT_COMMITTER_DATE; }
  };
  const later = Math.floor(Date.now() / 1000) + 86400;
  await dated('export const value = 2;', 'fix: first\n\nLane: LANE-A', `${later} +0000`);
  await pass([row('old one'), row('old two')]);
  const cli = () => posts.filter(entry => entry.includes('apps/cli') && / — CLAIM — /u.test(entry));
  assert.equal(cli().length, 1, posts.join('\n'));
  assert.match(cli()[0], / → P03 ORCH \(info\) — CLAIM — First finished apps\/cli check at .*2 error\(s\) as the starting point/u);
  assert.doesNotMatch(cli()[0], /LANE-A/u);

  const head = await dated('export const value = 3;', 'fix: second\n\nLane: LANE-B', `${later + 60} +0000`);
  await pass([row('old one'), row('old two'), row('added')]);
  assert.equal(cli().length, 2);
  assert.match(cli()[1], / → LANE-B — CLAIM — Rolling new diagnostics for apps\/cli/u);
  assert.ok(cli()[1].includes(head) && cli()[1].includes('1 new error(s)'), cli()[1]);
});

test('rolling HEAD counts installed diagnostics only for the selected lockfile', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const lockCommit = await commit('pnpm-lock.yaml', 'lockfileVersion: "9.0"\n');
  const head = await commit('apps/cli/src/index.ts', 'export const value = 2;');
  const headTree = execFileSync('git', ['rev-parse', `${head}^{tree}`], { cwd: repo, encoding: 'utf8' }).trim();
  const lockfile = execFileSync('git', ['rev-parse', `${lockCommit}:pnpm-lock.yaml`], { cwd: repo, encoding: 'utf8' }).trim();
  const file = 'apps/cli/node_modules/@noble/curves/esm/abstract/curve.d.ts';
  const diagnostic = { file, line: 1, column: 7, code: 2322, text: 'Dependency type error' };

  async function run(installedLockfile) {
    const state = await mkdtemp(join(tmpdir(), 'happier-rolling-dependency-diagnostic-'));
    t.after(() => rm(state, { recursive: true, force: true }));
    const posts = [];
    const status = await runRollingHeadBatches({
      repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state },
      post: entry => posts.push(entry), log: () => {},
      remoteForScope: () => async (tree, dirs) => new Map(dirs.map(dir =>
        [dir, dir === 'apps/cli' && tree === headTree ? [{ ...diagnostic, installedLockfile }] : []])),
    });
    return { status, posts: posts.join('\n'), ledger: await readFile(join(state, 'verdicts.log'), 'utf8') };
  }

  const matched = await run(lockfile);
  assert.equal(matched.status, 10);
  assert.match(matched.ledger, new RegExp(`installed dependency.*${lockfile}`, 'u'));
  assert.ok(matched.posts.includes(file));
  assert.match(matched.ledger, new RegExp(`ROLLING-HEAD status=RED .*head=${head}`, 'u'));

  const mismatched = await run('0'.repeat(lockfile.length));
  assert.equal(mismatched.status, 2);
  assert.match(mismatched.ledger, new RegExp(`ROLLING-HEAD status=INCOMPLETE .*head=${head}`, 'u'));
  assert.match(mismatched.posts, /installed-lockfile-mismatch/u);
  assert.ok(!mismatched.posts.includes(file));
});

test('rolling HEAD records a red batch before bounded attribution and leaves the verified ref at green', async t => {
  const { runRollingHeadBatches, attributeRollingRange } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-red-batch-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const baseline = git('rev-parse', 'HEAD');
  const posts = [];
  const post = text => posts.push(text);
  const log = () => {};
  const green = async (_tree, dirs) => new Map(dirs.map(dir => [dir, []]));
  assert.equal(await runRollingHeadBatches({ repo, env, post, log, remoteForScope: () => green }), 0);

  const first = await commit('README.md', 'First batch member');
  const culprit = await commit('packages/leaf/src/index.ts', 'export const value = "red";', 'own leaf regression\n\nLane: LEAF-OWNER');
  const head = await commit('README.md', 'Third batch member');
  const treeOf = sha => git('rev-parse', sha + '^{tree}');
  const calls = [];
  const leaf = { file: 'packages/leaf/src/index.ts', line: 1, column: 7, code: 2322, text: 'wrong leaf type' };
  const remote = async (tree, dirs, _side, selection) => {
    calls.push({ tree, compiler: selection?.compiler });
    return new Map(dirs.map(dir => [dir, dir === 'packages/leaf' && [head, culprit].map(treeOf).includes(tree) ? [leaf] : []]));
  };
  assert.equal(await runRollingHeadBatches({ repo, env, post, log, remoteForScope: () => remote }), 10);
  assert.deepEqual(calls, [{ tree: treeOf(head), compiler: undefined }]);
  assert.equal(git('rev-parse', 'refs/happier/verified/v0.3'), baseline);
  assert.match(await readFile(join(state, 'verdicts.log'), 'utf8'), new RegExp(`ROLLING-HEAD status=RED base=${baseline} head=${head}`, 'u'));
  assert.ok(posts.some(text => text.includes('→ LEAF-OWNER — CLAIM')), 'the lane that last changed the file hears of it before attribution');

  // An incomplete probe cannot be cached to make progress on the next turn.
  const unavailable = await attributeRollingRange({ repo, env, post, log, oneProbe: true,
    remote: async (_tree, dirs) => new Map(dirs.map(dir => [dir, [
      { file: '<global>', line: 0, column: 0, code: 6053, text: 'Missing generated declaration' },
    ]])) });
  assert.deepEqual(unavailable.failures, [{ side: 'head', dir: 'packages/leaf', code: 'compiler-global-diagnostic' }]);
  assert.equal(unavailable.completed, false);

  await attributeRollingRange({ repo, env, post, log, remote });
  assert.deepEqual(new Set(calls.slice(1).map(call => call.tree)), new Set([baseline, first, culprit, head].map(treeOf)));
  assert.ok(calls.slice(1).every(call => call.compiler === 'microsoft'));
  assert.ok(posts.some(text => /→ LEAF-OWNER — ASK — .*fix forward/iu.test(text)));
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

test('the first combined rolling verdict covers the outstanding legacy package and app batches', async t => {
  const { runRollingHeadBatches } = await import('./commitPackageTypecheck.mjs');
  const { repo, commit } = await workspace(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-rolling-legacy-batch-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const packages = await commit('README.md', 'Last completed package pass');
  const apps = await commit('README.md', 'Last completed app pass');
  const head = await commit('packages/leaf/src/index.ts', 'export const value = 2;');
  const ledger = join(state, 'verdicts.log');
  await writeFile(ledger, [
    `2026-12-08T03:12:11.219Z ROLLING-RED scope=packages base=${git('rev-parse', `${packages}^`)} head=${packages} packages=packages/leaf`,
    `2026-12-08T06:44:06.139Z ROLLING-APP-ROUND head=${apps} status=RED`,
    `2026-12-08T15:20:12.737Z ROLLING-INCOMPLETE scope=packages base=${packages} head=${head} packages=packages/leaf`,
    `2026-12-08T15:28:43.609Z ROLLING-APP-ROUND head=${head} status=INCOMPLETE`,
    '',
  ].join('\n'));
  const remote = async (_tree, dirs) => new Map(dirs.map(dir => [dir, []]));

  assert.equal(await runRollingHeadBatches({ repo, env, post: () => {}, log: () => {}, remoteForScope: () => remote }), 0);
  assert.match(await readFile(ledger, 'utf8'), new RegExp(`ROLLING-HEAD status=GREEN base=${packages} head=${head}`, 'u'));
  assert.equal(git('rev-parse', 'refs/happier/verified/v0.3'), head);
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
