// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { link, mkdtemp, mkdir, open, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { COMMIT_GATE_DISK_LOW, CONTROLLER_DISK_FLOOR_BYTES } from './commitGateDiskFloor.mjs';
import { runLaneWorktreeCommand } from './laneWorktree.mjs';
import { readyDevTargetSyncResult } from '../../apps/stack/scripts/testkit/core/dev_target_sync.mjs';
import { parseDevTargetsConfig } from '../../apps/stack/scripts/utils/dev_targets/config.mjs';
import { prepareCommandRepository } from '../../apps/stack/scripts/utils/dev_targets/native_execution_projection.mjs';
import { resolveDevTargetMutagenRuntime } from '../../apps/stack/scripts/utils/dev_targets/mutagen_runtime.mjs';
import { renderMutagenProject, resolveMutagenSessionName } from '../../apps/stack/scripts/utils/dev_targets/mutagen_project.mjs';
import { prepareDevTargetCommandSync } from '../../apps/stack/scripts/utils/dev_targets/sync_service.mjs';
import { resolveRepoStackIdentity } from '../../apps/stack/scripts/utils/stack/repo_stack_identity.mjs';
import { inspectDependencyInputs } from '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
import { createWorkspaceBundleLockPriorityScope } from './workspaceBundleLock.mjs';
import { SERVER_SCHEMA_SYNC } from '../../apps/stack/scripts/build/server_generated_clients.mjs';
import { mountInstalledNodeModules } from './buildInputConvergence.mjs';
import { flipDependencyGeneration, newDependencyGenerationName, resolveDependencyGenerationContainer } from '../../apps/stack/scripts/utils/proc/dependency_generations.mjs';
import { readWorkspacePackages, workspaceSourcePackageClosure } from '../../packages/cli-common/sourceRuntimeEntries.mjs';

async function fixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'happier-lane-worktree-test-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const repo = join(parent, 'repo');
  await mkdir(repo);
  const env = {
    PATH: process.env.PATH,
    TMPDIR: parent,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    HAPPIER_DEV_TARGET_EXECUTION: '1',
  };
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe' }).toString().trim();
  git('init', '-q');
  await writeFile(join(repo, 'source.txt'), 'base\n');
  for (const directory of ['selected', 'omitted']) {
    await mkdir(join(repo, directory));
    await writeFile(join(repo, directory, 'source.txt'), `${directory}\n`);
  }
  git('add', '--', 'source.txt', 'selected', 'omitted');
  git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'fixture');
  return { repo, env, git, availableBytes: 2 * CONTROLLER_DISK_FLOOR_BYTES - 1 };
}

function publishLaneFixture(git, message, ...paths) {
  git('add', '--', ...paths);
  git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', message);
  git('update-ref', 'refs/remotes/origin/v0.3', 'HEAD');
  return git('rev-parse', 'HEAD');
}

test('refresh advances an existing sparse lane and retains just the unpublished staged and working changes', async t => {
  const repo = await fixture(t);
  repo.git('config', 'worktree.useRelativePaths', 'true');
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const landed = 'selected/source.txt';
  const staged = 'selected/staged.txt';
  const draft = 'source.txt';
  const omitted = 'omitted/new.txt';
  const notes = 'selected/notes.txt';
  const original = 'old\n' + Array.from({ length: 10 }, (_, index) => `line ${index}\n`).join('') + 'last\n';
  const upstream = original.replace('old\n', 'published\n');
  const stagedBefore = original.replace('last\n', 'staged\n');
  const workingBefore = stagedBefore.replace('line 5\n', 'working\n');
  const stagedText = stagedBefore.replace('old\n', 'published\n');
  const workingText = workingBefore.replace('old\n', 'published\n');
  await writeFile(join(repo.repo, staged), original);
  publishLaneFixture(repo.git, 'base with staged path', staged);
  const lane = await run('create', 'LANE-REFRESH', '--sparse=selected');
  const gitLane = (...args) => repo.git('-C', lane.path, ...args);
  const sparse = gitLane('sparse-checkout', 'list');
  await writeFile(join(lane.path, landed), 'published\n');
  await writeFile(join(lane.path, staged), stagedBefore);
  gitLane('add', '--', staged);
  await writeFile(join(lane.path, staged), workingBefore);
  await writeFile(join(lane.path, draft), 'local draft\n');
  await writeFile(join(lane.path, notes), 'untracked notes\n');
  await writeFile(join(repo.repo, landed), 'published\n');
  await writeFile(join(repo.repo, staged), upstream);
  await writeFile(join(repo.repo, omitted), 'published outside lane\n');
  const target = publishLaneFixture(repo.git, 'publish overlapping edits', landed, staged, omitted);
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'primary ahead of origin');
  const primaryHead = repo.git('rev-parse', 'HEAD');
  await writeFile(join(repo.repo, draft), 'primary draft\n');

  const entrypoint = fileURLToPath(new URL('./laneWorktree.mjs', import.meta.url));
  const refreshed = JSON.parse(execFileSync(process.execPath, [entrypoint, 'refresh', lane.path], {
    cwd: repo.repo, env: repo.env, encoding: 'utf8',
  }));

  assert.deepEqual(refreshed, { ...lane, base: target });
  assert.deepEqual(await run('list'), [refreshed]);
  assert.equal(gitLane('rev-parse', 'HEAD'), target);
  assert.equal(gitLane('sparse-checkout', 'list'), sparse);
  assert.equal(gitLane('diff', '--cached', '--name-only'), staged);
  assert.equal(gitLane('show', `:${staged}`) + '\n', stagedText);
  assert.deepEqual(gitLane('diff', '--name-only', 'HEAD').split('\n'), [staged, draft]);
  assert.equal(await readFile(join(lane.path, staged), 'utf8'), workingText);
  assert.equal(await readFile(join(lane.path, notes), 'utf8'), 'untracked notes\n');
  await assert.rejects(readFile(join(lane.path, omitted)), { code: 'ENOENT' });
  assert.equal(gitLane('ls-files', '-t', '--', omitted), `S ${omitted}`);
  assert.equal(repo.git('rev-parse', 'HEAD'), primaryHead);
  assert.equal(await readFile(join(repo.repo, draft), 'utf8'), 'primary draft\n');
  assert.deepEqual(await run('refresh', lane.lane), refreshed);
});

test('refresh reports a conflicting tracked edit before mutating the lane or registry', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const lane = await run('create', 'LANE-REFRESH', '--sparse=selected');
  const gitLane = (...args) => repo.git('-C', lane.path, ...args);
  const paths = ['source.txt', 'selected/source.txt'];
  await writeFile(join(lane.path, paths[0]), 'staged local\n');
  gitLane('add', '--', paths[0]);
  await writeFile(join(lane.path, paths[1]), 'conflicting local\n');
  await writeFile(join(repo.repo, paths[1]), 'conflicting upstream\n');
  const target = publishLaneFixture(repo.git, 'conflicting publication', paths[1]);
  assert.notEqual(target, lane.base);
  const before = gitLane('status', '--porcelain');

  await assert.rejects(run('refresh', lane.lane), /conflict.*selected\/source\.txt/is);

  assert.deepEqual(await run('list'), [lane]);
  assert.equal(gitLane('rev-parse', 'HEAD'), lane.base);
  assert.equal(gitLane('status', '--porcelain'), before);
  assert.equal(gitLane('show', ':source.txt'), 'staged local');
  assert.equal(await readFile(join(lane.path, paths[1]), 'utf8'), 'conflicting local\n');
});

test('refresh refuses upstream paths occupied by untracked lane files', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const ignored = 'selected/notes.txt';
  const visible = 'selected/untracked.txt';
  await writeFile(join(repo.repo, '.gitignore'), `${ignored}\n`);
  publishLaneFixture(repo.git, 'ignore lane notes', '.gitignore');
  const lane = await run('create', 'LANE-REFRESH', '--sparse=selected');
  await writeFile(join(lane.path, ignored), 'local notes\n');
  await writeFile(join(lane.path, visible), 'untracked notes\n');
  await writeFile(join(repo.repo, '.gitignore'), '');
  await writeFile(join(repo.repo, ignored), 'upstream notes\n');
  await writeFile(join(repo.repo, 'source.txt'), 'clean upstream update\n');
  await writeFile(join(repo.repo, visible), 'upstream untracked target\n');
  publishLaneFixture(repo.git, 'track the notes paths', '.gitignore', ignored, visible, 'source.txt');

  await assert.rejects(run('refresh', lane.lane), /conflict.*selected\/notes\.txt/is);

  assert.deepEqual(await run('list'), [lane]);
  assert.equal(repo.git('-C', lane.path, 'rev-parse', 'HEAD'), lane.base);
  assert.equal(await readFile(join(lane.path, ignored), 'utf8'), 'local notes\n');
  assert.equal(await readFile(join(lane.path, visible), 'utf8'), 'untracked notes\n');
  assert.equal(await readFile(join(lane.path, 'source.txt'), 'utf8'), 'base\n');

  await rm(join(lane.path, ignored));
  await assert.rejects(run('refresh', lane.lane), /conflict.*selected\/untracked\.txt/is);
  assert.deepEqual(await run('list'), [lane]);
  assert.equal(await readFile(join(lane.path, visible), 'utf8'), 'untracked notes\n');
  assert.equal(await readFile(join(lane.path, 'source.txt'), 'utf8'), 'base\n');
});

test('refresh preserves ignored descendants and symlink ancestors of incoming paths', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const directory = 'selected/local-directory';
  const linkPath = 'selected/local-link';
  const descendant = `${directory}/ignored.txt`;
  await writeFile(join(repo.repo, '.gitignore'), `${descendant}\n${linkPath}\n`);
  publishLaneFixture(repo.git, 'base ignores lane data', '.gitignore');
  const lane = await run('create', 'LANE-REFRESH', '--sparse=selected');
  await mkdir(join(lane.path, directory));
  await writeFile(join(lane.path, descendant), 'ignored draft\n');
  const outside = join(dirname(repo.repo), 'outside');
  await mkdir(outside);
  await symlink(outside, join(lane.path, linkPath), 'dir');
  await writeFile(join(repo.repo, directory), 'upstream file\n');
  await mkdir(join(repo.repo, linkPath));
  await writeFile(join(repo.repo, linkPath, 'new.txt'), 'upstream nested file\n');
  await writeFile(join(repo.repo, '.gitignore'), '');
  publishLaneFixture(repo.git, 'publish paths occupied by local data', '.gitignore', directory, linkPath);

  await assert.rejects(run('refresh', lane.lane), /conflict.*local-directory\/ignored\.txt/is);
  assert.equal(await readFile(join(lane.path, descendant), 'utf8'), 'ignored draft\n');
  await rm(join(lane.path, descendant));
  await assert.rejects(run('refresh', lane.lane), /conflict.*local-link/is);
  assert.equal(await readlink(join(lane.path, linkPath)), outside);
  assert.deepEqual(await run('list'), [lane]);
});

test('refresh and release preserve an unpublished edit when a required checkout filter fails', async t => {
  const repo = await fixture(t);
  const env = { ...repo.env, LANE_CHECKOUT_FILTER_MARKER: join(dirname(repo.repo), 'filter-called') };
  const messages = [];
  const run = (...args) => runLaneWorktreeCommand({ ...repo, env, args, isInUse: async () => false, write: message => messages.push(message) });
  const filtered = 'selected/filtered.txt';
  const baseText = 'first\n' + Array.from({ length: 10 }, (_, index) => `line ${index}\n`).join('') + 'last\n';
  const workingText = baseText.replace('last\n', 'unique unpublished draft\n');
  await writeFile(join(repo.repo, filtered), baseText);
  await writeFile(join(repo.repo, '.gitattributes'), '');
  publishLaneFixture(repo.git, 'base with filtered path', filtered, '.gitattributes');
  const lane = await run('create', 'LANE-REFRESH', '--sparse=selected');
  await writeFile(join(lane.path, filtered), workingText);
  await writeFile(join(repo.repo, 'source.txt'), 'upstream\n');
  await writeFile(join(repo.repo, filtered), baseText.replace('first\n', 'upstream\n'));
  await writeFile(join(repo.repo, '.gitattributes'), `${filtered} filter=fail\n`);
  publishLaneFixture(repo.git, 'publish with a required filter in the target', 'source.txt', filtered, '.gitattributes');
  repo.git('config', 'filter.fail.clean', 'cat');
  repo.git('config', 'filter.fail.smudge', 'false');
  repo.git('config', 'filter.fail.required', 'true');

  await assert.rejects(run('refresh', lane.lane), /could not apply the target checkout conversions/);

  assert.deepEqual(await run('list'), [lane]);
  assert.equal(repo.git('-C', lane.path, 'rev-parse', 'HEAD'), lane.base);
  assert.equal(await readFile(join(lane.path, filtered), 'utf8'), workingText);
  assert.equal(await readFile(join(lane.path, 'source.txt'), 'utf8'), 'base\n');

  // Pass the preview and fail during Git's real checkout.
  repo.git('config', 'filter.fail.smudge', 'test ! -e "$LANE_CHECKOUT_FILTER_MARKER" && touch "$LANE_CHECKOUT_FILTER_MARKER" && cat');
  let retained;
  await assert.rejects(run('refresh', lane.lane), error => {
    retained = /retained in (.+) \(Git tree ([0-9a-f]+)\)/u.exec(error.message);
    return retained !== null;
  });
  const [, recoveryPath, recoveryTree] = retained;
  await assert.rejects(readFile(join(lane.path, filtered)), { code: 'ENOENT' });

  const released = await run('release', lane.lane);

  assert.ok(released.releasedAt);
  assert.equal(released.archive, undefined);
  assert.ok(messages.some(message => message.includes(recoveryPath)));
  assert.deepEqual(await run('list'), [released]);
  assert.equal(execFileSync('git', ['show', `${recoveryTree}:${filtered}`], {
    cwd: repo.repo,
    env: { ...env, GIT_OBJECT_DIRECTORY: join(recoveryPath, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: join(repo.repo, '.git', 'objects') },
    encoding: 'utf8',
  }), workingText);
});

test('refresh refuses a registered path pointing at a different Git worktree', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const lane = await run('create', 'LANE-REFRESH', '--sparse=selected');
  const other = await run('create', 'LANE-OTHER', '--sparse=selected');
  await writeFile(join(lane.path, '.git'), await readFile(join(other.path, '.git')));
  await writeFile(join(repo.repo, 'source.txt'), 'upstream\n');
  publishLaneFixture(repo.git, 'start refresh', 'source.txt');

  await assert.rejects(run('refresh', lane.lane), /location does not match its Git worktree/);

  assert.deepEqual(await run('list'), [lane, other]);
  assert.equal(repo.git('-C', other.path, 'rev-parse', 'HEAD'), other.base);
  assert.equal(await readFile(join(other.path, 'source.txt'), 'utf8'), 'base\n');
});

test('refresh leaves the lane untouched when Git rejects the prepared HEAD update', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const lane = await run('create', 'LANE-REFRESH', '--sparse=selected');
  await writeFile(join(lane.path, 'source.txt'), 'working draft\n');
  await writeFile(join(repo.repo, 'selected/source.txt'), 'upstream\n');
  publishLaneFixture(repo.git, 'start refresh', 'selected/source.txt');
  const hook = join(repo.repo, '.git', 'hooks', 'reference-transaction');
  await writeFile(hook, '#!/bin/sh\n[ "$1" != prepared ]\n', { mode: 0o755 });

  await assert.rejects(run('refresh', lane.lane), /ref updates aborted by hook/);

  assert.deepEqual(await run('list'), [lane]);
  assert.equal(repo.git('-C', lane.path, 'rev-parse', 'HEAD'), lane.base);
  assert.equal(await readFile(join(lane.path, 'source.txt'), 'utf8'), 'working draft\n');
  assert.equal(await readFile(join(lane.path, 'selected/source.txt'), 'utf8'), 'selected\n');
});

test('refresh refuses an ignored obstruction created by the prepared HEAD hook', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const directory = 'selected/local-directory';
  const draft = `${directory}/draft.txt`;
  await writeFile(join(repo.repo, '.gitignore'), `${draft}\n`);
  publishLaneFixture(repo.git, 'base ignores lane data', '.gitignore');
  const lane = await run('create', 'LANE-REFRESH', '--sparse=selected');
  await writeFile(join(repo.repo, 'source.txt'), 'upstream\n');
  await writeFile(join(repo.repo, directory), 'upstream file\n');
  publishLaneFixture(repo.git, 'publish file at the obstructed directory path', 'source.txt', directory);
  const hook = join(repo.repo, '.git', 'hooks', 'reference-transaction');
  await writeFile(hook, `#!/bin/sh
[ "$1" = prepared ] || exit 0
mkdir -p ${directory} || exit
printf '%s\\n' 'hook draft' > ${draft}
`, { mode: 0o755 });

  await assert.rejects(run('refresh', lane.lane), /conflict.*local-directory\/draft\.txt/is);

  assert.equal(await readFile(join(lane.path, draft), 'utf8'), 'hook draft\n');
  assert.equal(await readFile(join(lane.path, 'source.txt'), 'utf8'), 'base\n');
  assert.equal(repo.git('-C', lane.path, 'rev-parse', 'HEAD'), lane.base);
  assert.deepEqual(await run('list'), [lane]);
});

test('refresh preserves both layers of local edits when the final registry rename fails', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const lane = await run('create', 'LANE-REFRESH', '--sparse=selected');
  const gitLane = (...args) => repo.git('-C', lane.path, ...args);
  await writeFile(join(lane.path, 'source.txt'), 'staged draft\n');
  gitLane('add', '--', 'source.txt');
  await writeFile(join(lane.path, 'source.txt'), 'working draft\n');
  await writeFile(join(repo.repo, 'selected/source.txt'), 'upstream\n');
  const target = publishLaneFixture(repo.git, 'start refresh', 'selected/source.txt');
  const entrypoint = new URL('./laneWorktree.mjs', import.meta.url);
  // Fail just the registry's filesystem rename in the real CLI process.
  const filesystem = `
    export * from 'node:fs/promises';
    import { rename as move } from 'node:fs/promises';
    export async function rename(source, destination) {
      if (destination.endsWith('p03-lane-worktrees.json')) throw new Error('injected registry rename failure');
      return await move(source, destination);
    }
  `;
  const preload = `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === 'node:fs/promises' && context.parentURL === ${JSON.stringify(entrypoint.href)}) {
        return { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(filesystem)}`)}, shortCircuit: true };
      }
      return next(specifier, context);
    } });
  `;
  const invocation = ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, fileURLToPath(entrypoint), 'refresh', lane.lane];

  assert.throws(() => execFileSync(process.execPath, invocation, { cwd: repo.repo, env: repo.env, stdio: 'pipe' }),
    error => error.status === 1 && /registry could not record the base: injected registry rename failure/.test(error.stderr.toString()));

  assert.deepEqual(await run('list'), [lane]);
  assert.equal(gitLane('rev-parse', 'HEAD'), target);
  assert.equal(gitLane('show', ':source.txt'), 'staged draft');
  assert.equal(await readFile(join(lane.path, 'source.txt'), 'utf8'), 'working draft\n');
});

test('refresh and release reclaim a lane whose updated base is retained only by origin/v0.3', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, isInUse: async () => false, write() {} });
  const lane = await run('create', 'LANE-REFRESH', '--sparse=selected');
  await writeFile(join(repo.repo, 'selected/source.txt'), 'upstream\n');
  repo.git('add', '--', 'selected/source.txt');
  const tree = repo.git('write-tree');
  const target = repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid',
    'commit-tree', tree, '-p', lane.base, '-m', 'commit referenced only by origin');
  repo.git('update-ref', 'refs/remotes/origin/v0.3', target);
  assert.equal(repo.git('for-each-ref', `--contains=${target}`, 'refs/heads', 'refs/tags'), '');
  assert.equal((await run('refresh', lane.lane)).base, target);

  const released = await run('release', lane.lane);

  assert.ok(released.archive);
  assert.equal(await readFile(join(released.archive, 'HEAD'), 'utf8'), `${target}\n`);
  await assert.rejects(readFile(join(lane.path, 'selected/source.txt')), { code: 'ENOENT' });
  assert.equal(repo.git('rev-parse', 'HEAD'), lane.base);
  assert.deepEqual(await run('list'), []);
});

test('release retires an idle command replica session while a held checkout remains', async t => {
  const f = await fixture(t);
  const stores = await mkdtemp(join(tmpdir(), 'lane-sync-'));
  t.after(() => rm(stores, { recursive: true, force: true }));
  const bin = join(stores, 'bin');
  await mkdir(bin);
  const inventory = join(stores, 'sessions.json');
  const env = {
    ...f.env,
    HAPPIER_STACK_STORAGE_DIR: stores,
    DBUS_SESSION_BUS_ADDRESS: '',
    PATH: [bin, f.env.PATH].join(delimiter),
    FIXTURE_MUTAGEN_INVENTORY: inventory,
    FIXTURE_SSH_USED: join(stores, 'ssh-used'),
  };
  const messages = [];
  const run = (...args) => runLaneWorktreeCommand({
    ...f, env, args, isInUse: async () => true, write: message => messages.push(message),
  });
  const lane = await run('create', 'LANE-REPLICA', '--sparse=selected');
  await writeFile(join(lane.path, '.env'), 'protected fixture\n');
  const { stackBaseDir } = resolveRepoStackIdentity({ repoRoot: f.repo, stacksStorageRoot: stores });
  const stateDir = join(stackBaseDir, 'commands-' + basename(lane.path));
  const loadDir = join(stateDir, 'dev-target-command-load-native');
  await mkdir(loadDir, { recursive: true });
  const target = {
    name: 'worker',
    platform: 'posix',
    ssh: 'build@worker',
    repoDir: join(stores, 'worker', basename(lane.path)),
    executorRepoDir: join(stores, 'worker', 'repo'),
    cliHomeDir: join(stores, 'worker-cli'),
  };
  const config = parseDevTargetsConfig({ version: 3, targets: [target] });
  await writeFile(join(stateDir, 'dev-targets.json'), JSON.stringify(config));
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir, sourceDir: lane.path, env });
  await mkdir(dirname(runtime.projectFile), { recursive: true });
  await writeFile(runtime.projectFile, renderMutagenProject({ sourceDir: lane.path, targets: [target], config }));
  await writeFile(runtime.projectFile + '.lock', 'command-project\n');
  await writeFile(runtime.syncServiceStateFile, JSON.stringify({
    version: 1, state: 'ready', targets: { worker: { state: 'ready' } },
  }));
  const paused = {
    identifier: 'idle-command',
    name: resolveMutagenSessionName(target.name, lane.path),
    mode: 'one-way-replica',
    paused: true,
    alpha: { protocol: 'local', path: lane.path },
    beta: { protocol: 'ssh', host: 'worker', path: target.repoDir },
    labels: { 'io.mutagen.project': 'command-project' },
  };
  const mirror = { ...paused, identifier: 'worker-mirror', name: resolveMutagenSessionName(target.name, f.repo),
    alpha: { protocol: 'local', path: f.repo },
    beta: { protocol: 'ssh', host: 'worker', path: target.executorRepoDir },
    labels: { 'io.mutagen.project': 'primary-project' } };
  const peer = { ...paused, identifier: 'unknown-peer', paused: false, name: 'unknown-peer' };
  await writeFile(inventory, JSON.stringify([paused, mirror]));
  await mkdir(target.repoDir, { recursive: true });
  await writeFile(join(target.repoDir, 'kept.txt'), 'worker content\n');
  await writeFile(join(bin, 'ssh'), '#!/bin/sh\ntouch "$FIXTURE_SSH_USED"\n', { mode: 0o700 });
  // Only the Mutagen and SSH process boundaries are substituted. The real
  // controller preparation must choose whether to reopen the project.
  await writeFile(join(bin, 'mutagen'), `#!${process.execPath}
const { readFileSync, rmSync, writeFileSync } = require('node:fs');
const [kind, operation, ...args] = process.argv.slice(2);
if (kind === 'version') {
  console.log('0.18.1');
  process.exit();
}
const file = process.env.FIXTURE_MUTAGEN_INVENTORY;
const sessions = JSON.parse(readFileSync(file, 'utf8'));
if (kind === 'project') {
  const lock = args[args.indexOf('--project-file') + 1] + '.lock';
  if (operation === 'terminate') rmSync(lock, { force: true });
  if (operation === 'start') {
    const restored = ${JSON.stringify({ ...paused, identifier: 'reopened-command', paused: false,
      labels: { 'io.mutagen.project': 'reopened-project' } })};
    writeFileSync(file, JSON.stringify([...sessions, restored]));
    writeFileSync(lock, 'reopened-project\\n');
  }
  process.exit();
}
if (kind !== 'sync') process.exit(2);
if (operation === 'list') {
  if (args.at(-1) === '{{json .}}') console.log(JSON.stringify(sessions));
  else if (sessions.some(session => session.name === args[0])) {
    process.stdout.write(args[0] + ${JSON.stringify(readyDevTargetSyncResult('', { native: true }).out)});
  } else process.exit(3);
}
else if (operation === 'terminate') {
  if (process.env.MUTAGEN_DISABLE_AUTOSTART !== '1' || process.env.FIXTURE_TERMINATE_FAILED) process.exit(9);
  if (args.some(id => !sessions.some(session => session.identifier === id))) process.exit(3);
  writeFileSync(file, JSON.stringify(sessions.filter(session => !args.includes(session.identifier))));
} else if (!['resume', 'flush'].includes(operation)) process.exit(4);
`, { mode: 0o700 });
  const observed = async () => JSON.parse(await readFile(inventory, 'utf8')).map(session => session.identifier);

  await writeFile(join(loadDir, 'worker.active.fixture'), '');
  await run('release', lane.path);
  assert.deepEqual(await observed(), ['idle-command', 'worker-mirror']);
  await rm(join(loadDir, 'worker.active.fixture'));
  await writeFile(inventory, JSON.stringify([paused, mirror, { ...peer, labels: { 'io.mutagen.project': 'previous-project' } }]));
  await run('release', lane.path);
  assert.deepEqual(await observed(), ['idle-command', 'worker-mirror', 'unknown-peer']);
  await writeFile(inventory, JSON.stringify([paused, mirror, peer]));
  await run('release', lane.path);
  assert.deepEqual(await observed(), ['idle-command', 'worker-mirror', 'unknown-peer']);
  await writeFile(inventory, JSON.stringify([paused, { ...mirror, name: paused.identifier }]));
  await run('release', lane.path);
  assert.deepEqual(await observed(), ['idle-command', 'worker-mirror']);
  await writeFile(inventory, JSON.stringify([paused, mirror]));
  env.FIXTURE_TERMINATE_FAILED = '1';
  const released = await run('release', lane.path);
  assert.ok(released.releasedAt);
  assert.ok(messages.some(message => message.includes('command replica session termination failed')));
  assert.deepEqual(await observed(), ['idle-command', 'worker-mirror']);
  delete env.FIXTURE_TERMINATE_FAILED;
  // A command project can still be watching after the lane has released it.
  await writeFile(inventory, JSON.stringify([{ ...paused, paused: false }, mirror]));
  await run('release', lane.path);

  assert.deepEqual(await observed(), ['worker-mirror'], messages.join('\n'));
  assert.equal(await readFile(join(lane.path, '.env'), 'utf8'), 'protected fixture\n');
  assert.equal(await readFile(join(target.repoDir, 'kept.txt'), 'utf8'), 'worker content\n');
  await assert.rejects(readFile(env.FIXTURE_SSH_USED), { code: 'ENOENT' });
  await assert.rejects(readFile(runtime.syncServiceStateFile), { code: 'ENOENT' });
  await prepareDevTargetCommandSync({ stackBaseDir: stateDir, sourceDir: lane.path, targets: [target], env });
  assert.deepEqual(await observed(), ['worker-mirror', 'reopened-command']);
  const prepared = JSON.parse(await readFile(runtime.syncServiceStateFile, 'utf8'));
  assert.equal(prepared.targets.worker.state, 'ready');
});

test('create checks free space without measuring other lanes and sweep reports their allocations', async (t) => {
  const repo = await fixture(t);
  const before = repo.git('rev-parse', 'HEAD');
  const log = [];
  const measured = [];
  let observations = 0;
  let availableBytes = 2 * CONTROLLER_DISK_FLOOR_BYTES;
  const run = (...args) => runLaneWorktreeCommand({
    ...repo, args, write: message => log.push(message),
    observe: () => {
      observations++;
      return { availableBytes };
    },
    measure: async path => {
      measured.push(path);
      return 4096;
    },
  });
  const first = await run('create', 'LANE-ONE');
  assert.equal(first.base, before);
  assert.equal(first.path, join(dirname(repo.repo), '.lane-one'));
  assert.equal(await readFile(join(first.path, 'source.txt'), 'utf8'), 'base\n');

  assert.deepEqual((await run('list')).map(({ lane }) => lane), ['LANE-ONE']);
  await assert.rejects(run('create', 'lane-one'), /already exists/u);
  const second = await run('create', 'LANE-TWO', '--sparse=selected');
  assert.ok(!log.some(message => message.includes('WARNING')), log.join('\n'));
  availableBytes = repo.availableBytes;
  await run('create', 'LANE-THREE', '--sparse=selected');
  assert.equal(observations, 4);
  assert.deepEqual(measured, []);
  assert.ok(log.some(message => /2 registered lane worktree/u.test(message)), log.join('\n'));
  assert.ok(log.some(message => message.includes('WARNING') && message.includes(`${availableBytes} bytes`)
    && message.includes(`${2 * CONTROLLER_DISK_FLOOR_BYTES} bytes`)), log.join('\n'));
  const { inventory } = await run('sweep');
  assert.equal(measured.length, 3);
  assert.deepEqual(inventory.map(({ lane, bytes }) => [lane, bytes]),
    [[first.lane, 4096], [second.lane, 4096], ['LANE-THREE', 4096]]);
  assert.ok(log.some(message => /3 registered lane worktree.*12288 bytes/u.test(message)), log.join('\n'));
  assert.equal(repo.git('rev-parse', 'HEAD'), before);
});

test('controller lane creator requires a reason and disk headroom for a full checkout', async (t) => {
  const repo = await fixture(t);
  const env = { ...repo.env };
  delete env.HAPPIER_DEV_TARGET_EXECUTION;
  const messages = [];
  let availableBytes = CONTROLLER_DISK_FLOOR_BYTES - 1;
  const run = (...args) => runLaneWorktreeCommand({
    ...repo, env, args, observe: () => ({ availableBytes }), write: message => messages.push(message),
  });
  await assert.rejects(run('create', 'LANE-INSTALLED', '--with-install'), /--allow-full-reason/u);
  await assert.rejects(run('create', 'LANE-EMPTY', '--allow-full-reason=   '), /--allow-full-reason/u);
  const exception = ['create', 'LANE-EXCEPTION', '--allow-full-reason=need every workspace for fixture'];
  await assert.rejects(run(...exception), {
    code: COMMIT_GATE_DISK_LOW, availableBytes, floorBytes: CONTROLLER_DISK_FLOOR_BYTES,
  });
  assert.deepEqual(await run('list'), []);
  assert.equal(repo.git('worktree', 'list', '--porcelain').match(/^worktree /gmu).length, 1);
  const sparse = await run('create', 'LANE-SPARSE', '--sparse=selected');
  await assert.rejects(readFile(join(sparse.path, 'omitted', 'source.txt')), { code: 'ENOENT' });
  availableBytes = CONTROLLER_DISK_FLOOR_BYTES;
  const full = await run(...exception);
  assert.equal(await readFile(join(full.path, 'omitted', 'source.txt'), 'utf8'), 'omitted\n');
  assert.ok(messages.some(message => message.includes('need every workspace for fixture')));
});

test('controller sparse creation rejects whole application and package roots before reserving a lane', async t => {
  const repo = await fixture(t);
  const env = { ...repo.env };
  delete env.HAPPIER_DEV_TARGET_EXECUTION;
  const run = (...args) => runLaneWorktreeCommand({ ...repo, env, args, write() {} });
  for (const root of ['apps/ui', 'apps/cli', 'apps/server', 'packages', './apps//ui/', 'packages/', './apps/']) {
    await assert.rejects(run('create', 'LANE-ROOT', '--sparse=selected', '--sparse=' + root), /leaf.*exact-tree/u);
  }
  assert.deepEqual(await run('list'), []);
  const lane = await run('create', 'LANE-ROOT', '--sparse=selected', '--sparse=apps/ui/sources/components/sessions/export',
    '--sparse=apps/cli/src/providers', '--sparse=apps/server/sources/app', '--sparse=packages/protocol/src/actions');
  assert.equal(await readFile(join(lane.path, 'selected/source.txt'), 'utf8'), 'selected\n');
  await runLaneWorktreeCommand({ ...repo, args: ['create', 'LANE-WORKER', '--sparse=apps/ui', '--sparse=packages'], write() {} });
});

test('lane creator refuses destination traversal', async (t) => {
  const repo = await fixture(t);
  await assert.rejects(runLaneWorktreeCommand({
    ...repo, args: ['create', '../source'], write() {},
  }), /invalid lane name/u);
  assert.equal(repo.git('worktree', 'list', '--porcelain').match(/^worktree /gmu).length, 1);
});

test('explicit broad worker lanes skip historical artwork while sparse lanes can request it', async (t) => {
  const repo = await fixture(t);
  const capture = '.happier/design-lab/lane12-final/live/capture.png';
  const retained = '.happier/design-lab/_shared/product-tokens.css';
  for (const file of [capture, retained, '.github/header-release.png', '.github/workflows/tests.yml']) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    await writeFile(join(repo.repo, file), 'fixture\n');
  }
  repo.git('add', '--', '.github', '.happier');
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'artwork');
  const run = (...args) => runLaneWorktreeCommand({
    ...repo, args, observe: () => ({ availableBytes: CONTROLLER_DISK_FLOOR_BYTES - 1 }), write() {},
  });
  const broad = await run('create', 'LANE-BROAD', '--allow-full-reason=package test needs all workspaces');
  for (const file of [capture, '.github/header-release.png']) {
    await assert.rejects(readFile(join(broad.path, file)), { code: 'ENOENT' });
  }
  for (const file of [retained, '.github/workflows/tests.yml']) {
    assert.equal(await readFile(join(broad.path, file), 'utf8'), 'fixture\n');
  }
  const evidence = await run('create', 'LANE-EVIDENCE', '--sparse=.happier/design-lab/lane12-final/live');
  assert.equal(await readFile(join(evidence.path, capture), 'utf8'), 'fixture\n');
  assert.equal(await readFile(join(repo.repo, capture), 'utf8'), 'fixture\n');
});

test('sparse lanes carry the tracked install inputs alongside selected source', async (t) => {
  const repo = await fixture(t);
  const installInputs = [
    'patches/vendor.patch',
    'scripts/pipeline/expo/eas-postinstall.mjs',
    'scripts/workspaces/execPnpmCommand.mjs',
    'packages/cli-common/windowsCommandInvocation.mjs',
  ];
  for (const file of installInputs) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    await writeFile(join(repo.repo, file), 'committed install input\n');
  }
  repo.git('add', '--', ...installInputs);
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'install inputs');
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const arbitrary = join(repo.repo, 'arbitrary-checkout');
  repo.git('worktree', 'add', '--detach', '--', arbitrary);
  const lane = await run('create', 'LANE-ONE', '--sparse=selected');
  assert.equal(await readFile(join(lane.path, 'selected', 'source.txt'), 'utf8'), 'selected\n');
  for (const file of installInputs) {
    assert.equal(await readFile(join(lane.path, file), 'utf8'), 'committed install input\n', file);
  }
  await assert.rejects(readFile(join(lane.path, 'omitted', 'source.txt')), { code: 'ENOENT' });
  assert.deepEqual(await run('list'), [lane]);
  assert.equal(await readFile(join(arbitrary, 'source.txt'), 'utf8'), 'base\n');
});

test('disjoint sparse lanes share the full dependency identity without checking out sibling sources', async t => {
  const repo = await fixture(t);
  const inputs = {
    'package.json': '{"packageManager":"pnpm@12.0.0"}',
    'pnpm-workspace.yaml': 'packages:\n  - packages/first\n  - packages/plugins/[a-z]*\n',
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'packages/first/package.json': '{"name":"first"}',
    'packages/plugins/second/package.json': '{"name":"second"}',
    'packages/plugins/second/src/index.ts': 'export {};',
  };
  for (const [file, contents] of Object.entries(inputs)) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    await writeFile(join(repo.repo, file), contents);
  }
  repo.git('add', '--', ...Object.keys(inputs));
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'workspace inputs');
  const identity = async installDir => (await inspectDependencyInputs({ installDir })).installIdentity;
  const expected = await identity(repo.repo);
  await writeFile(join(repo.repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/first\n');
  const lane = await runLaneWorktreeCommand({ ...repo, args: ['create', 'LANE-ONE', '--sparse=packages/first'], write() {} });
  assert.equal(await identity(lane.path), expected);
  await assert.rejects(readFile(join(lane.path, 'packages/plugins/second/src/index.ts')), { code: 'ENOENT' });
  await writeFile(join(lane.path, 'packages/first/package.json'), '{"name":"first","dependencies":{"second":"workspace:*"}}');
  assert.notEqual(await identity(lane.path), expected);
});

test('a sparse server replica carries the source for its unscoped frozen workspace link', async t => {
  const repo = await fixture(t);
  const files = {
    'apps/server/package.json': JSON.stringify({ name: 'server', dependencies: { 'privacy-kit': '^0.0.25' } }),
    'packages/privacy-kit/package.json': JSON.stringify({ name: 'privacy-kit', version: '0.0.25' }),
    'packages/privacy-kit/src/index.ts': 'export const present = true;',
  };
  for (const [file, contents] of Object.entries(files)) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    await writeFile(join(repo.repo, file), contents);
  }
  repo.git('add', '--', ...Object.keys(files));
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'server dependency');
  const lane = await runLaneWorktreeCommand({ ...repo, args: ['create', 'LANE-SERVER', '--sparse=apps/server'], write() {} });
  const packages = await readWorkspacePackages(lane.path);
  assert.ok(workspaceSourcePackageClosure(packages, ['server']).has('privacy-kit'));
  assert.equal(await readFile(join(packages.get('privacy-kit').root, 'src/index.ts'), 'utf8'), files['packages/privacy-kit/src/index.ts']);
});

test('default and explicit exact-testing lanes include cross-app tools without expanding other app sources', async t => {
  const repo = await fixture(t);
  const tooling = [
    'apps/server/scripts/prismaInstallLayout.mjs',
    'apps/ui/scripts/sourceUiAssetPaths.mjs',
    'apps/cli/scripts/buildPublication.mjs',
    'packages/tests/src/testkit/process/providerSourcePreparation.mjs',
    'scripts/board/postBoardEntry.mjs',
  ];
  const otherSource = 'apps/server/sources/app/unrelated/server.ts';
  const files = [...tooling, otherSource, 'scripts/testing/runExactTree.mjs', 'apps/stack/bin/hstack-exec'];
  for (const file of files) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    await writeFile(join(repo.repo, file), 'fixture\n');
  }
  repo.git('add', '--', ...files);
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'exact tools');
  for (const [label, worker, selection] of [
    ['default-controller', false, []],
    ['default-worker', true, []],
    ...['scripts/testing', 'scripts', './scripts/testing/'].map((directory, index) => [
      `explicit-${index}`, false, ['--sparse=selected', `--sparse=${directory}`, '--sparse=apps/stack'],
    ]),
  ]) {
    await t.test(label, async () => {
      const env = { ...repo.env };
      if (!worker) delete env.HAPPIER_DEV_TARGET_EXECUTION;
      const args = ['create', `LANE-${label}`, ...selection];
      const lane = await runLaneWorktreeCommand({
        ...repo, env, args, observe: () => ({ availableBytes: CONTROLLER_DISK_FLOOR_BYTES - 1 }), write() {},
      });
      for (const file of files.filter(file => file !== otherSource)) {
        assert.equal(await readFile(join(lane.path, file), 'utf8'), 'fixture\n', file);
      }
      await assert.rejects(readFile(join(lane.path, otherSource)), { code: 'ENOENT' });
      if (selection.length) assert.equal(await readFile(join(lane.path, 'selected/source.txt'), 'utf8'), 'selected\n');
    });
  }
});

test('routed UI and CLI checks can load their preparation tools from a sparse lane', async t => {
  const repo = await fixture(t);
  const uiPreparation = 'apps/ui/scripts/generateArtifactReadOnlyViewerLoaders.mjs';
  const cliPreparation = 'apps/cli/scripts/build-owned/bundledPluginMembership.ts';
  const files = [
    uiPreparation,
    'apps/ui/scripts/sourceUiAssetPaths.mjs',
    'apps/ui/scripts/localeAssetPaths.cjs',
    cliPreparation,
    'scripts/workspaces/collectBundledArtifactViewers.mjs',
    'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs',
    'scripts/plugins/publishable.mjs',
  ];
  const uiSource = 'apps/ui/sources/feature/component.ts';
  const cliSource = 'apps/cli/src/feature/command.ts';
  const fixtureFiles = [...files, uiSource, cliSource];
  for (const file of fixtureFiles) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    const source = files.includes(file) ? await readFile(new URL('../../' + file, import.meta.url)) : 'export {};\n';
    await writeFile(join(repo.repo, file), source);
  }
  repo.git('add', '--', ...fixtureFiles);
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'routed tools');
  for (const [component, prep, omitted, entry] of [
    ['ui', uiPreparation, cliSource, 'generateArtifactReadOnlyViewerLoaders'],
    ['cli', cliPreparation, uiSource, 'readBundledPluginPackageNames'],
  ]) {
    await t.test(component, async () => {
      const lane = await runLaneWorktreeCommand({
        ...repo, args: ['create', 'LANE-' + component, '--sparse=' + dirname(component === 'ui' ? uiSource : cliSource),
          '--sparse=scripts/testing', '--sparse=apps/stack'], write() {},
      });
      const preparation = await import(pathToFileURL(join(lane.path, prep)).href);
      assert.equal(typeof preparation[entry], 'function');
      await assert.rejects(readFile(join(lane.path, omitted)), { code: 'ENOENT' });
    });
  }
});

test('sparse Protocol source supplies both embedded policies when preparing a sibling test command', async t => {
  const repo = await fixture(t);
  const generator = 'packages/protocol/scripts/generate-embedded-feature-policies.mjs';
  const files = {
    'package.json': '{"private":true,"packageManager":"pnpm@12.14.0"}',
    'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol","type":"module"}',
    'packages/protocol/src/features/embeddedFeaturePolicy.ts': await readFile(new URL('../../packages/protocol/src/features/embeddedFeaturePolicy.ts', import.meta.url)),
    'packages/protocol/src/features/catalog/index.ts': 'export {};',
    'packages/protocol/src/featuresOther/index.ts': 'export {};',
    'packages/protocol/scripts/tools/index.mjs': 'export {};',
    [generator]: await readFile(new URL('../../' + generator, import.meta.url)),
    '.github/feature-policy/preview.json': JSON.stringify({ buildPolicy: { allow: ['preview-only'] } }),
    '.github/feature-policy/production.json': JSON.stringify({ buildPolicy: { deny: ['production-only'] } }),
  };
  for (const [file, contents] of Object.entries(files)) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    await writeFile(join(repo.repo, file), contents);
  }
  repo.git('add', '--', ...Object.keys(files));
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'Protocol test inputs');
  const configPath = join(repo.env.TMPDIR, 'dev-targets.json');
  await writeFile(configPath, JSON.stringify({ version: 3, targets: [
    { name: 'worker', platform: 'posix', ssh: 'worker', repoDir: '/worker/0.3', cliHomeDir: '/home/worker' },
  ] }));
  const create = (name, selection) => runLaneWorktreeCommand({
    ...repo, args: ['create', name, '--sparse=packages/protocol/' + selection], write() {},
  });
  for (const [index, selection] of ['src', 'src/features', 'src/features/catalog', 'scripts/tools'].entries()) {
    await t.test(selection, async () => {
      const lane = await create('LANE-POLICIES-' + index, selection);
      await prepareCommandRepository({ configPath, executorRepoRoot: repo.repo, repoRoot: lane.path, synchronize: false,
        env: { ...repo.env, HAPPIER_STACK_STORAGE_DIR: join(repo.env.TMPDIR, 'stacks') } });
      const output = join(lane.path, 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts');
      const { EMBEDDED_FEATURE_BUILD_POLICY_RAW } = await import(pathToFileURL(output).href);
      assert.equal(EMBEDDED_FEATURE_BUILD_POLICY_RAW.preview.allowRaw, 'preview-only');
      assert.equal(EMBEDDED_FEATURE_BUILD_POLICY_RAW.production.denyRaw, 'production-only');
    });
  }
  const unrelated = await create('LANE-OTHER', 'src/featuresOther');
  await assert.rejects(readFile(join(unrelated.path, generator)), { code: 'ENOENT' });
});

test('sparse lanes exposing Server can check Prisma schemas without pulling migration history', async t => {
  const repo = await fixture(t);
  const generator = [SERVER_SCHEMA_SYNC.entry, ...SERVER_SCHEMA_SYNC.inputs, ...SERVER_SCHEMA_SYNC.outputs,
    'apps/server/package.json'];
  const migration = 'apps/server/prisma/migrations/fixture/migration.sql';
  for (const file of generator) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    await writeFile(join(repo.repo, file), await readFile(new URL('../../' + file, import.meta.url)));
  }
  await mkdir(dirname(join(repo.repo, migration)), { recursive: true });
  await writeFile(join(repo.repo, migration), 'fixture');
  repo.git('add', '--', ...generator, migration);
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'server generator');
  for (const [index, selection] of ['scripts/testing', 'apps/server/sources/feature', 'selected'].entries()) {
    const args = ['create', `LANE-PRISMA-${index}`, `--sparse=${selection}`];
    const lane = await runLaneWorktreeCommand({ ...repo, args, write() {} });
    await assert.rejects(readFile(join(lane.path, migration)), { code: 'ENOENT' });
    if (selection === 'selected') {
      await assert.rejects(readFile(join(lane.path, 'apps/server/package.json')), { code: 'ENOENT' });
      continue;
    }
    execFileSync(process.execPath, ['--import', 'tsx', join(lane.path, SERVER_SCHEMA_SYNC.entry), '--check'], { stdio: 'pipe' });
  }
});

test('sparse validation loads the CLI postinstall without staging release archives', async t => {
  const repo = await fixture(t);
  const files = ['apps/cli/scripts/unpack-tools.cjs', 'apps/cli/package.json', 'scripts/postinstall/shouldRunPostinstall.cjs'];
  for (const file of files) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    await writeFile(join(repo.repo, file), await readFile(new URL('../../' + file, import.meta.url)));
  }
  const archive = 'apps/cli/tools/archives/difftastic-x64-linux.tar.gz';
  await mkdir(dirname(join(repo.repo, archive)), { recursive: true });
  await writeFile(join(repo.repo, archive), 'excluded by sparse checkout');
  repo.git('add', '--', ...files, archive);
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'CLI install inputs');
  const lane = await runLaneWorktreeCommand({ ...repo, args: ['create', 'LANE-CLI', '--sparse=scripts/testing'], write() {} });
  const cwd = join(lane.path, 'apps/cli');
  const manifest = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
  const env = { ...repo.env, HAPPIER_INSTALL_SCOPE: 'cli',
    HAPPIER_ROUTED_VALIDATION_BORROWED: '0', npm_lifecycle_event: 'postinstall', HAPPIER_REMOTE_EXEC_COMMAND_TEMP: repo.env.TMPDIR };
  const install = (overrides = {}) => execFileSync(manifest.scripts.postinstall, {
    cwd, env: { ...env, ...overrides }, shell: true, stdio: 'pipe',
  });
  assert.throws(() => install({ HAPPIER_ROUTED_VALIDATION_BORROWED: undefined }), /Archive not found/u);
  assert.throws(() => install({ HAPPIER_ROUTED_VALIDATION_BORROWED: '1' }), /Archive not found/u);
  assert.throws(() => execFileSync(process.execPath, ['scripts/unpack-tools.cjs'], {
    cwd, env: { ...env, npm_lifecycle_event: '' }, stdio: 'pipe',
  }), /Archive not found/u);
  install();
  await mkdir(join(cwd, 'tools/archives'), { recursive: true });
  assert.throws(install, /Archive not found/u, 'partial archives must still fail');
});

test('sparse lanes exposing the UI manifest can load its dependency-only postinstall inputs', async t => {
  const repo = await fixture(t);
  const files = {
    'apps/ui/package.json': JSON.stringify({ scripts: { 'postinstall:real': 'node ./tools/postinstall.mjs' } }),
    'apps/ui/tools/postinstall.mjs': `
      import '../scripts/sourceUiAssetPaths.mjs';
      import './postinstall/verify.mjs';
      import { readFile } from 'node:fs/promises';
      export default await readFile(new URL('./react-native-enriched-markdown/md4c.esm.single-file.js', import.meta.url), 'utf8');
    `,
    'apps/ui/tools/postinstall/verify.mjs': `
      import { access } from 'node:fs/promises';
      await access(new URL('../../../../patches/vendor.patch', import.meta.url));
    `,
    'apps/ui/tools/react-native-enriched-markdown/md4c.esm.single-file.js': 'vendored wasm',
    'apps/ui/scripts/sourceUiAssetPaths.mjs': '',
    'apps/ui/sources/feature/index.ts': '',
    'apps/ui/sources/other/index.ts': '',
    'patches/vendor.patch': '',
    'scripts/testing/runExactTree.mjs': '',
  };
  for (const [file, contents] of Object.entries(files)) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    await writeFile(join(repo.repo, file), contents);
  }
  repo.git('add', '--', ...Object.keys(files));
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'UI install inputs');
  for (const [index, selection] of ['scripts/testing', 'apps/ui/sources/feature', 'selected'].entries()) {
    const args = ['create', `LANE-UI-${index}`, `--sparse=${selection}`];
    const lane = await runLaneWorktreeCommand({ ...repo, args, write() {} });
    const ui = join(lane.path, 'apps/ui');
    await assert.rejects(readFile(join(ui, 'sources/other/index.ts')), { code: 'ENOENT' });
    const manifest = readFile(join(ui, 'package.json'), 'utf8');
    if (selection === 'selected') {
      await assert.rejects(manifest, { code: 'ENOENT' });
      continue;
    }
    const [, entry] = JSON.parse(await manifest).scripts['postinstall:real'].split(' ');
    assert.equal((await import(pathToFileURL(join(ui, entry)).href)).default, 'vendored wasm');
  }
});

test('lane creator opts into an offline hard-link install in the registered checkout only', async t => {
  const repo = await fixture(t);
  const bin = join(dirname(repo.repo), 'bin');
  const cache = join(dirname(repo.repo), 'host-cache');
  await mkdir(bin);
  await mkdir(join(cache, 'pnpm-store'), { recursive: true });
  // The package manager is the process boundary. Record its request before returning.
  await writeFile(join(bin, 'pnpm'), '#!/bin/sh\nprintf "%s\\n" "$PWD" "$pnpm_config_store_dir" "$@" > install-request.txt\n',
    { mode: 0o755 });
  const env = { ...repo.env, PATH: `${bin}:${repo.env.PATH}`, HAPPIER_STACK_CANONICAL_HOME_DIR: cache };
  const run = (...args) => runLaneWorktreeCommand({ ...repo, env, args, write() {} });
  const bare = await run('create', 'LANE-BARE');
  await assert.rejects(readFile(join(bare.path, 'install-request.txt')), { code: 'ENOENT' });
  const installed = await run('create', 'LANE-INSTALLED', '--with-install');
  const [cwd, store, command, ...flags] = (await readFile(join(installed.path, 'install-request.txt'), 'utf8')).trim().split('\n');
  assert.equal(cwd, installed.path);
  assert.equal(store, join(cache, 'pnpm-store'));
  assert.equal(command, 'install');
  for (const flag of ['--offline', '--frozen-lockfile', '--ignore-scripts', '--package-import-method=hardlink']) {
    assert.ok(flags.includes(flag));
  }
  assert.deepEqual(await run('list'), [bare, installed]);
  await assert.rejects(readFile(join(repo.repo, 'install-request.txt')), { code: 'ENOENT' });
  await assert.rejects(run('create', 'LANE-SPARSE', '--sparse=selected', '--with-install'), /full checkout/u);
  await writeFile(join(bin, 'pnpm'), '#!/bin/sh\nexit 1\n');
  await assert.rejects(run('create', 'LANE-INCOMPLETE', '--with-install'), /installation failed for registered lane/u);
  assert.deepEqual((await run('list')).map(({ lane }) => lane), ['LANE-BARE', 'LANE-INSTALLED', 'LANE-INCOMPLETE']);
});

test('sweep reports old idle unregistered worktrees without closing them', async (t) => {
  const repo = await fixture(t);
  const old = join(dirname(repo.repo), 'old-unregistered');
  const held = join(dirname(repo.repo), 'held-unregistered');
  for (const path of [old, held]) repo.git('worktree', 'add', '--detach', '--', path);
  const heldFile = await open(join(held, 'source.txt'), 'r');
  t.after(() => heldFile.close());
  const reports = [];
  let at = new Date();
  const run = (...args) => runLaneWorktreeCommand({
    ...repo, args, write() {},
    now: () => at,
    measure: async () => 4096,
    postUnregistered: async ({ candidates }) => reports.push(candidates),
  });
  const registered = await run('create', 'LANE-REGISTERED');
  assert.deepEqual((await run('sweep')).unregistered, []);
  at = new Date(at.valueOf() + 4 * 3_600_000);
  const sweep = await run('sweep');
  assert.deepEqual(sweep.unregistered, [{ path: old, ageHours: 4, bytes: 4096 }]);
  assert.deepEqual(sweep.removed, []);
  assert.deepEqual(reports, [[], sweep.unregistered]);
  for (const path of [old, held, registered.path]) {
    assert.equal(await readFile(join(path, 'source.txt'), 'utf8'), 'base\n');
  }
});

test('a waiting lane gets the registry before the sweep inspects another released tree', async t => {
  const repo = await fixture(t);
  const lockPath = join(repo.repo, '.git', 'p03-lane-worktrees.json.lock');
  const waiter = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
  t.after(() => waiter.dispose());
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => true });
  for (const lane of ['first', 'second']) {
    await run('create', lane);
    await run('release', lane);
  }
  const inspected = [];
  await runLaneWorktreeCommand({ ...repo, args: ['sweep'], write() {}, isInUse: async path => {
    inspected.push(path);
    waiter.activate();
    return true;
  } });
  assert.equal(inspected.length, 1, 'a pending foreground operation must interrupt the batch');
  waiter.dispose();
  const checks = [];
  const sweep = () => runLaneWorktreeCommand({ ...repo, args: ['sweep'], write() {}, isInUse: async path => {
    const locked = await readFile(lockPath).then(() => true, error => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    });
    checks.push(locked);
    return locked && path.endsWith('first');
  } });
  const raced = await sweep();
  assert.deepEqual(checks, [false, true, false, true], 'only the final open-handle check needs the registry lock');
  assert.deepEqual(raced.removed.map(item => item.lane), ['second']);
  assert.deepEqual(raced.held.map(item => item.lane), ['first']);
  const next = await runLaneWorktreeCommand({ ...repo, args: ['sweep'], write() {}, isInUse: async () => false });
  assert.deepEqual(next.removed.map(item => item.lane), ['first']);
});

test('release closes an idle registered worktree immediately and preserves unregistered trees', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const item = await run('create', 'LANE-RELEASE-NOW');
  const arbitrary = join(dirname(repo.repo), 'unregistered');
  repo.git('worktree', 'add', '--detach', '--', arbitrary);
  const released = await run('release', item.path);
  await assert.rejects(readFile(join(item.path, 'source.txt')), { code: 'ENOENT' });
  assert.equal(await readFile(join(released.archive, 'HEAD'), 'utf8'), `${item.base}\n`);
  assert.deepEqual(await run('list'), []);
  assert.equal(await readFile(join(arbitrary, 'source.txt'), 'utf8'), 'base\n');
});

test('release observes outside the registry lock and retains a newly active worktree on the locked recheck', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const item = await run('create', 'LANE-RECHECK');
  const lockPath = join(repo.repo, '.git', 'p03-lane-worktrees.json.lock');
  const checks = [];
  const retained = await runLaneWorktreeCommand({ ...repo, args: ['release', item.path], write() {}, isInUse: async () => {
    checks.push(await readFile(lockPath).then(() => true, error => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    }));
    return checks.length === 2;
  } });
  assert.deepEqual(checks, [false, true]);
  assert.ok(retained.releasedAt);
  assert.equal(await readFile(join(item.path, 'source.txt'), 'utf8'), 'base\n');
  assert.deepEqual(await run('list'), [retained]);
});

test('release preserves a replacement registered while handle observation is outside the lock', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const original = await run('create', 'LANE-REUSED');
  const lockPath = join(repo.repo, '.git', 'p03-lane-worktrees.json.lock');
  let replacement;
  await runLaneWorktreeCommand({ ...repo, args: ['release', original.path], write() {}, isInUse: async () => {
    await assert.rejects(readFile(lockPath), { code: 'ENOENT' });
    await run('remove', original.path);
    replacement = await runLaneWorktreeCommand({ ...repo, args: ['create', original.lane], write() {},
      now: () => new Date(Date.parse(original.createdAt) + 1_000),
    });
    return false;
  } });
  assert.ok(replacement);
  assert.equal(replacement.path, original.path);
  assert.deepEqual(await run('list'), [replacement]);
  assert.equal(await readFile(join(replacement.path, 'source.txt'), 'utf8'), 'base\n');
});

test('a pressure sweep only archives and removes a tree released by its lane', async (t) => {
  const repo = await fixture(t);
  let blockedPath;
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {},
    isInUse: async path => path === blockedPath,
  });
  const released = await run('create', 'LANE-RELEASED');
  const live = await run('create', 'LANE-LIVE');
  const arbitrary = join(repo.repo, 'arbitrary-checkout');
  repo.git('worktree', 'add', '--detach', '--', arbitrary);
  await writeFile(join(released.path, 'source.txt'), 'staged\n');
  repo.git('-C', released.path, 'add', '--', 'source.txt');
  await writeFile(join(released.path, 'source.txt'), 'changed\n');
  await mkdir(join(released.path, '.project', 'tmp'), { recursive: true });
  await writeFile(join(released.path, '.project', 'tmp', 'notes.md'), 'recoverable scratch\n');

  assert.deepEqual((await run('sweep')).removed, []);
  await assert.rejects(run('release', arbitrary), /not a registered lane worktree/u);
  blockedPath = released.path;
  await run('release', released.path);
  assert.deepEqual((await run('sweep')).removed, []);
  blockedPath = undefined;
  const { removed: [result] } = await run('sweep');
  assert.equal(result.lane, released.lane);
  assert.equal(await readFile(join(result.archive, 'HEAD'), 'utf8'), `${released.base}\n`);
  assert.match(await readFile(join(result.archive, 'tracked.patch'), 'utf8'), /^\+changed$/mu);
  assert.match(await readFile(join(result.archive, 'staged.patch'), 'utf8'), /^\+staged$/mu);
  assert.equal(await readFile(join(result.archive, 'scratch', 'notes.md'), 'utf8'), 'recoverable scratch\n');
  await assert.rejects(readFile(join(released.path, 'source.txt')), { code: 'ENOENT' });
  assert.deepEqual(await run('list'), [live]);
  assert.equal(await readFile(join(arbitrary, 'source.txt'), 'utf8'), 'base\n');
});

test('full checkout closeout accepts clean tracked fixtures and ignored build outputs', async (t) => {
  const repo = await fixture(t);
  await writeFile(join(repo.repo, 'instrumentation.log'), 'tracked fixture only\n');
  const rustRelease = 'packages/iroh-native/rust/target/x86_64-unknown-linux-gnu/release';
  const embeddedPolicies = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';
  await writeFile(join(repo.repo, '.gitignore'), [
    'node_modules/', 'dist/', 'unknown.bin', '*.sqlite', 'packages/iroh-native/rust/target/', embeddedPolicies, '',
  ].join('\n'));
  repo.git('add', '-f', '--', 'instrumentation.log', '.gitignore');
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'closeout fixture');
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const item = await run('create', 'LANE-FULL', '--allow-full-reason=exercise broad checkout closeout');
  for (const [file, contents] of [
    ['node_modules/example/index.js', 'dependency'],
    ['dist/index.js', 'compiled output'],
    [`${rustRelease}/happier-session-holder.d`, 'Cargo dependency output'],
    [`${rustRelease}/deps/happier_session_holder-9ba2f6ff861e66f6`, 'Cargo binary'],
    [`${rustRelease}/.fingerprint/happier-session-holder-9ba2f6ff861e66f6/output-bin-happier-session-holder`, 'Cargo diagnostics'],
    [`${rustRelease}/.fingerprint/happier-session-holder-9ba2f6ff861e66f6/session-transcript.jsonl`, 'protected session transcript'],
    [embeddedPolicies, 'generated policy input'],
    ['dist/session.sqlite', 'protected ignored database'],
    ['unknown.bin', 'unclassified ignored content'],
  ]) {
    const target = join(item.path, file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
  await assert.rejects(run('remove', item.path), /protected or unclassified content/u);
  await rm(join(item.path, 'unknown.bin'));
  await assert.rejects(run('remove', item.path), /protected or unclassified content/u);
  await rm(join(item.path, 'dist/session.sqlite'));
  await assert.rejects(run('remove', item.path), /protected or unclassified content/u);
  await rm(join(item.path, rustRelease, '.fingerprint/happier-session-holder-9ba2f6ff861e66f6/session-transcript.jsonl'));
  const protectedFile = join(item.path, 'instrumentation.log');
  await writeFile(protectedFile, 'local protected data\n');
  await assert.rejects(run('remove', item.path), /protected or unclassified content/u);
  await writeFile(protectedFile, 'tracked fixture only\n');
  assert.equal((await run('remove', item.path)).lane, item.lane);
  assert.deepEqual(await run('list'), []);
});

test('closeout accepts shared dependency fixtures and generated task state but holds private data', async (t) => {
  const repo = await fixture(t);
  await writeFile(join(repo.repo, '.gitignore'), 'node_modules/\n');
  repo.git('add', '--', '.gitignore');
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'dependency fixture');
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const item = await run('create', 'LANE-DEPENDENCIES');
  const sharedFixture = 'node_modules/.pnpm/example@1.0.0/node_modules/example/sample.key';
  await mkdir(dirname(join(repo.repo, sharedFixture)), { recursive: true });
  await mkdir(dirname(join(item.path, sharedFixture)), { recursive: true });
  await writeFile(join(repo.repo, sharedFixture), 'dependency fixture\n');
  await link(join(repo.repo, sharedFixture), join(item.path, sharedFixture));
  const taskState = join(item.path, 'node_modules', '.pnpm-task-run-state-v1');
  await mkdir(taskState);
  await writeFile(join(taskState, `${'a'.repeat(64)}.a1-123-0.jsonl`), '{}\n');
  const privateData = join(taskState, 'session.jsonl');
  await writeFile(privateData, '{}\n');
  await assert.rejects(run('remove', item.path), /protected or unclassified content/u);
  await rm(privateData);
  assert.equal((await run('remove', item.path)).lane, item.lane);
  assert.equal(await readFile(join(repo.repo, sharedFixture), 'utf8'), 'dependency fixture\n');
});

test('release unlinks a borrowed root only while it names the primary installation', async t => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const primary = join(repo.repo, 'node_modules');
  await mkdir(primary);
  await writeFile(join(primary, 'sample.key'), 'retained');
  const borrowed = await run('create', 'LANE-BORROWED');
  await symlink('../repo/node_modules', join(borrowed.path, 'node_modules'), 'dir');
  await writeFile(join(borrowed.path, 'source.txt'), 'tracked edit\n');
  const released = await run('release', borrowed.path);
  assert.deepEqual(await run('list'), []);
  assert.match(await readFile(join(released.archive, 'tracked.patch'), 'utf8'), /tracked edit/u);
  assert.equal(await readFile(join(primary, 'sample.key'), 'utf8'), 'retained');

  const item = await run('create', 'LANE-ROOT');
  const modules = join(item.path, 'node_modules');
  await symlink(repo.repo, modules, 'dir');
  await assert.rejects(run('remove', item.path), /protected or unclassified/u);
  await rm(modules);
  await symlink(primary, modules, 'dir');
  await runLaneWorktreeCommand({ ...repo, args: ['release', item.path], write() {}, isInUse: async () => false,
    measure: async () => {
      await rm(modules);
      await mkdir(modules);
      await writeFile(join(modules, 'sample.key'), 'private');
      return 0;
    },
  });
  assert.equal(await readFile(join(modules, 'sample.key'), 'utf8'), 'private');
});

test('release distinguishes borrowed log package links from protected data and escaped targets', async t => {
  const repo = await fixture(t);
  await writeFile(join(repo.repo, '.gitignore'), 'node_modules/\n');
  repo.git('add', '.gitignore');
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'ignored dependencies');
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const item = await run('create', 'LANE-PACKAGES');
  const genRoot = join(resolveDependencyGenerationContainer(repo.repo), newDependencyGenerationName());
  const sourceModules = join(genRoot, 'node_modules');
  const targetModules = join(item.path, 'node_modules');
  const installed = join(sourceModules, 'log-symbols');
  await mkdir(installed, { recursive: true });
  await mkdir(join(sourceModules, 'proc-log'));
  await writeFile(join(installed, 'package.json'), '{"name":"log-symbols"}');
  await writeFile(join(sourceModules, 'proc-log', 'package.json'), '{"name":"proc-log"}');
  await writeFile(join(installed, 'index.js'), 'retained');
  await flipDependencyGeneration(repo.repo, { genRoot, projects: [] });
  await mountInstalledNodeModules({ sourceModules, targetModules, excludedNames: ['proc-log'] });
  const procLog = join(targetModules, 'proc-log');
  const primary = join(repo.repo, 'node_modules', 'proc-log');
  await symlink(primary, procLog, 'dir');
  await rm(primary);
  await symlink(dirname(repo.repo), primary, 'dir');
  await assert.rejects(run('remove', item.path), /protected or unclassified/u);
  await rm(primary);
  await symlink(join(sourceModules, 'proc-log'), primary, 'dir');
  await rm(procLog);
  await symlink(installed, procLog, 'dir');
  await assert.rejects(run('remove', item.path), /protected or unclassified/u);
  await rm(procLog);
  await symlink(primary, procLog, 'dir');
  const local = join(targetModules, 'session.jsonl');
  await writeFile(local, 'private');
  await assert.rejects(run('remove', item.path), /protected or unclassified/u);
  await rm(local);
  await run('release', item.path);
  assert.deepEqual(await run('list'), []);
  assert.equal(await readFile(join(installed, 'index.js'), 'utf8'), 'retained');
});

test('release removes what the launcher borrowed and still reports files that somebody put there', async t => {
  const repo = await fixture(t);
  await writeFile(join(repo.repo, '.gitignore'), 'node_modules/\ntools/\n');
  repo.git('add', '.gitignore');
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'ignored dependencies');
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const item = await run('create', 'LANE-BORROWED-LINKS');
  const main = join(repo.repo, 'node_modules');
  const lane = join(item.path, 'node_modules');
  for (const folder of [join(main, 'proc-log'), join(main, '.bin'), join(repo.repo, 'tools'),
    join(lane, '@happier-dev'), join(lane, '.bin'), join(item.path, 'tools')]) await mkdir(folder, { recursive: true });
  await writeFile(join(main, '.bin', 'session-tool'), 'tool');
  await writeFile(join(repo.repo, 'tools', 'session-holder'), 'built');
  await symlink(join(main, 'proc-log'), join(lane, 'proc-log'));
  await symlink('../../selected', join(lane, '@happier-dev', 'session-core'));
  await writeFile(join(lane, '.bin', 'session-tool'), 'tool');
  await symlink(join(repo.repo, 'tools', 'session-holder'), join(item.path, 'tools', 'session-holder'));
  await assert.rejects(run('remove', item.path), /protected or unclassified/u);
  await writeFile(join(lane, '.borrowed'), '');

  for (const [file, text] of [['node_modules/session.jsonl', 'private'], ['tools/session-notes', 'private'],
    ['node_modules/.bin/session-tool', 'changed']]) {
    await writeFile(join(item.path, file), text);
    await assert.rejects(run('remove', item.path), /protected or unclassified/u, file);
    if (file.endsWith('session-tool')) await writeFile(join(item.path, file), 'tool');
    else await rm(join(item.path, file));
  }
  await run('release', item.path);
  assert.deepEqual(await run('list'), []);
  assert.equal(await readFile(join(repo.repo, 'tools', 'session-holder'), 'utf8'), 'built');
});

test('list and sweep reconcile lanes already closed outside the registry', async (t) => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const removed = await run('create', 'LANE-CLOSED');
  const live = await run('create', 'LANE-LIVE');
  repo.git('worktree', 'remove', '--', removed.path);

  assert.deepEqual(await run('list'), [live]);
  assert.deepEqual((await run('sweep')).held, []);
  assert.deepEqual(JSON.parse(await readFile(join(repo.repo, '.git', 'p03-lane-worktrees.json'), 'utf8')), [live]);
});

test('explicit closeout holds a protected file in place without archiving it', async (t) => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const item = await run('create', 'LANE-PROTECTED');
  const db = join(item.path, '.project', 'tmp', 'data', 'cache.sqlite');
  await mkdir(join(item.path, '.project', 'tmp', 'data'), { recursive: true });
  await writeFile(db, 'fixture only');
  await assert.rejects(run('remove', item.path), /protected or unclassified content/u);
  assert.deepEqual((await run('list')).map(({ lane }) => lane), [item.lane]);
  assert.equal(await readFile(db, 'utf8'), 'fixture only');
});

test('a transcript-like name overrides the scratch evidence extension', async (t) => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const item = await run('create', 'LANE-TRANSCRIPT');
  const scratch = join(item.path, '.project', 'tmp');
  await mkdir(scratch, { recursive: true });
  await writeFile(join(scratch, 'agent-transcript.md'), 'synthetic fixture only\n');
  await assert.rejects(run('remove', item.path), /protected or unclassified content/u);
  assert.deepEqual((await run('list')).map(({ lane }) => lane), [item.lane]);
});

test('a removed tracked protected pathname blocks archiving its historical contents', async (t) => {
  const repo = await fixture(t);
  await writeFile(join(repo.repo, 'instrumentation.log'), 'ordinary test text\n');
  repo.git('add', '--', 'instrumentation.log');
  repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'log path fixture');
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const item = await run('create', 'LANE-TRACKED');
  repo.git('-C', item.path, 'rm', '--', 'instrumentation.log');
  await assert.rejects(run('remove', item.path), /protected or unclassified content/u);
  await assert.rejects(readFile(join(repo.repo, '.git', 'p03-lane-archives')), { code: 'ENOENT' });
});

test('a real descriptor keeps a released worktree until its holder closes it', { skip: process.platform !== 'linux' }, async (t) => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
  const item = await run('create', 'LANE-HELD');
  const descriptor = await open(join(item.path, 'source.txt'));
  try {
    await run('release', item.path);
    await assert.rejects(run('remove', item.path), /registered lane worktree is in use/u);
  } finally {
    await descriptor.close();
  }
  assert.equal((await run('remove', item.path)).lane, item.lane);
});

test('a hard-linked dependency used outside a released worktree does not hold it open',
  { skip: process.platform !== 'linux' }, async (t) => {
    const repo = await fixture(t);
    await writeFile(join(repo.repo, '.gitignore'), 'node_modules/\n');
    repo.git('add', '.gitignore');
    repo.git('-c', 'user.name=Lane Fixture', '-c', 'user.email=lane-fixture@example.invalid', 'commit', '-qm', 'ignored dependencies');
    const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {} });
    const item = await run('create', 'LANE-DEPENDENCIES');
    const dependency = join(repo.repo, 'node_modules', 'package', 'script.js');
    await mkdir(dirname(dependency), { recursive: true });
    await writeFile(dependency, 'module.exports = true;\n');
    const linked = join(item.path, 'node_modules', 'package', 'script.js');
    await mkdir(dirname(linked), { recursive: true });
    await link(dependency, linked);
    const descriptor = await open(dependency);
    try {
      const laneDescriptor = await open(linked);
      try {
        await run('release', item.path);
        await assert.rejects(run('remove', item.path), /registered lane worktree is in use/u);
      }
      finally { await laneDescriptor.close(); }
      assert.equal((await run('remove', item.path)).lane, item.lane);
      assert.equal(await descriptor.readFile('utf8'), 'module.exports = true;\n');
    } finally { await descriptor.close(); }
  });

test('a nested worktree from the previous release remains registered for closeout', async (t) => {
  const repo = await fixture(t);
  const run = (...args) => runLaneWorktreeCommand({ ...repo, args, write() {}, isInUse: async () => false });
  const path = join(repo.repo, '.worktrees', 'p03-lanes', 'LANE-LEGACY');
  await mkdir(dirname(path), { recursive: true });
  repo.git('worktree', 'add', '--detach', '--', path);
  const record = { lane: 'LANE-LEGACY', path, base: repo.git('rev-parse', 'HEAD'), createdAt: new Date().toISOString() };
  await writeFile(join(repo.repo, '.git', 'p03-lane-worktrees.json'), JSON.stringify([record]));
  assert.deepEqual(await run('list'), [record]);
  await assert.rejects(run('create', 'lane-legacy'), /already exists/u);
  assert.equal((await run('remove', path)).path, path);
  await assert.rejects(readFile(join(path, 'source.txt')), { code: 'ENOENT' });
  assert.equal((await run('create', 'LANE-LEGACY')).path, join(dirname(repo.repo), '.lane-legacy'));
});
