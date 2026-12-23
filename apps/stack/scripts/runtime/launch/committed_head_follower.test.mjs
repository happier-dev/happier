// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { COMMITTED_MIGRATIONS_DESCRIPTOR } from '../../build/committed_migrations.mjs';
import { resolveHeadReflogPath } from '../../build/source_revision.mjs';
import { startDevReloadCoordinator } from '../../utils/dev/devReloadCoordinator.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { sanitizeStackTestRunnerEnv } from '../../utils/test/test_env.mjs';
import { recordStackRuntimeUpdate } from '../../utils/stack/runtime_state.mjs';
import { postCommittedAdvanceRefusal, prepareCommittedStackWorktree, readCommittedHead, resolveCommittedServingRevision, startCommittedHeadFollower, startCommittedStackFollower } from './committed_head_follower.mjs';

const execFileAsync = promisify(execFile);
const quiet = { log() {}, warn() {}, error() {} };

async function createRepo(t) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-committed-head-' });
  const repoDir = fixture.root;
  const git = async (...args) => (await execFileAsync('git', ['-C', repoDir, ...args])).stdout.trim();
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.email', 'lane@example.invalid');
  await git('config', 'user.name', 'Lane');
  let count = 0;
  const commit = async () => {
    count += 1;
    await writeFile(join(repoDir, 'file.txt'), `${count}\n`);
    await git('add', 'file.txt');
    await git('commit', '-q', '-m', `change ${count}`);
    return await git('rev-parse', 'HEAD');
  };
  return { repoDir, git, commit };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function waitFor(predicate, label) {
  // fs.watch delivery is asynchronous; the follower has no timer of its own.
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await predicate()) return;
    await new Promise(done => setTimeout(done, 25));
  }
  assert.fail(`timed out waiting for ${label}`);
}

const settle = () => new Promise(done => setTimeout(done, 1_500));

test('a commit advances a committed Stack to the new HEAD once', async t => {
  const { repoDir, commit } = await createRepo(t);
  const incumbent = await commit();
  const reloads = [];
  const follower = await startCommittedHeadFollower({ repoDir, loadedRevision: incumbent, logger: quiet,
    advance: async rev => { reloads.push(rev); } });
  t.after(() => follower.close());
  await settle();
  assert.deepEqual(reloads, [], 'an unchanged HEAD reloads nothing');
  const next = await commit();
  await waitFor(() => reloads.length === 1, 'one reload');
  await settle();
  assert.deepEqual(reloads, [next]);
});

test('a burst of commits during an advance ends in one more advance, to the newest HEAD', async t => {
  const { repoDir, commit } = await createRepo(t);
  const incumbent = await commit();
  const reloads = [];
  const first = deferred();
  const follower = await startCommittedHeadFollower({ repoDir, loadedRevision: incumbent, logger: quiet,
    advance: async rev => { reloads.push(rev); if (reloads.length === 1) await first.promise; } });
  t.after(() => follower.close());
  const firstHead = await commit();
  await waitFor(() => reloads.length === 1, 'the first reload');
  const burst = [];
  for (let index = 0; index < 5; index += 1) burst.push(await commit());
  await settle();
  assert.deepEqual(reloads, [firstHead], 'no reload starts while one is in flight');
  first.resolve();
  await waitFor(() => reloads.length === 2, 'the trailing reload');
  await settle();
  assert.deepEqual(reloads, [firstHead, burst.at(-1)]);
});

test('a refused advance keeps the loaded revision, reports once on the board, and retries on the next commit', async t => {
  const { repoDir, commit } = await createRepo(t);
  const incumbent = await commit();
  const board = join(repoDir, 'BOARD.md');
  await writeFile(board, '# Board\n\n');
  const refused = await commit();
  // The lane that posted this commit's SHA is named on the refusal.
  await writeFile(board, `# Board\n\n### 2026-11-16 21:00 UTC — LANE-X → P03 ORCH — RESULT — committed ${refused.slice(0, 11)}\nbody\n`);
  const states = [];
  const reloads = [];
  let failNext = 2;
  const follower = await startCommittedHeadFollower({ repoDir, loadedRevision: incumbent, logger: quiet,
    stackName: 'repo-dev-sample',
    onState: async state => { states.push({ phase: state.phase, loaded: state.loaded, head: state.head }); },
    report: refusal => postCommittedAdvanceRefusal({ repoDir, board, stackName: 'repo-dev-sample', ...refusal }),
    advance: async rev => {
      reloads.push(rev);
      if (failNext > 0) {
        failNext -= 1;
        throw Object.assign(new Error('[reload] replacement refused; incumbent retained: server smoke failed'), { code: 'source_reload_refused' });
      }
    } });
  t.after(() => follower.close());
  await waitFor(() => states.some(state => state.phase === 'refused'), 'the refusal');
  const second = await commit();
  await waitFor(() => states.filter(state => state.phase === 'refused').length === 2, 'the second refusal');
  const third = await commit();
  await waitFor(() => states.some(state => state.phase === 'following'), 'recovery');
  await settle();
  assert.deepEqual(reloads, [refused, second, third]);
  assert.deepEqual(states.filter(state => state.phase !== 'advancing'), [
    { phase: 'refused', loaded: incumbent, head: refused },
    { phase: 'refused', loaded: incumbent, head: second },
    { phase: 'following', loaded: third, head: third },
  ], 'the incumbent stays loaded until a reload succeeds');
  const text = await readFile(board, 'utf8');
  const posts = text.match(/^### .*$/gm);
  assert.equal(posts.length, 2, 'one refusal post while refusals continue, beside the lane post');
  assert.match(posts[0], /repo-dev-sample.*→ Systemic, LANE-X — URGENT — /);
  assert.match(text, new RegExp(incumbent.slice(0, 11)));
  assert.match(text, /source_reload_refused/);
});

test('readCommittedHead names the checkout HEAD', async t => {
  const { repoDir, commit } = await createRepo(t);
  const head = await commit();
  assert.equal(await readCommittedHead(repoDir), head);
});

test('a local serving ref move reloads only the two runtime roles while Metro follows origin', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const incumbent = await commit();
  const metroRef = 'refs/remotes/origin/v0.3';
  const servingRef = 'refs/happier/repo-dev-serving';
  const stackName = 'repo-dev-0123456789';
  assert.equal(await resolveCommittedServingRevision({ repoDir, stackName: 'another-stack' }), null);
  await assert.rejects(resolveCommittedServingRevision({ repoDir, stackName }), { code: 'EREPODEVSERVINGREFUNAVAILABLE' });
  await git('update-ref', '--create-reflog', metroRef, incumbent);
  await git('update-ref', '--create-reflog', servingRef, incumbent);
  const generatedRef = 'refs/p03/generated-current';
  await git('update-ref', '--create-reflog', generatedRef, incumbent);
  const warnings = [];
  const { rev, descriptor } = await resolveCommittedServingRevision({ repoDir, stackName,
    logger: { warn(message) { warnings.push(message); } } });
  assert.deepEqual(warnings, []);
  const changes = [];
  const runtime = startDevReloadCoordinator({
    observeChanges: false,
    descriptors: [{ id: 'source-producer:revision', target: 'source-runtime',
      paths: [await resolveHeadReflogPath(repoDir, metroRef)], readSignatureAsync: () => readCommittedHead(repoDir, metroRef) }],
    servingRevision: { descriptor, initial: { server: rev, daemon: rev } },
    readSourceRevision: async () => ({ rev: await readCommittedHead(repoDir, metroRef) }),
    executors: ['source-runtime', 'server', 'daemon', 'expo'].map(target => ({
      target, async restart({ sourceRevision }) { changes.push([target, sourceRevision.rev]); },
    })),
    logger: quiet,
  });
  t.after(() => runtime.close());
  const metro = await startCommittedHeadFollower({ repoDir, ref: metroRef, loadedRevision: incumbent,
    async advance(next) {
      changes.push(['metro-checkout', next]);
      runtime.requestReconcile();
    }, logger: quiet });
  t.after(() => metro.close());
  await runtime.requestReload('source-runtime');
  changes.length = 0;
  const uiCommit = await commit();
  await git('update-ref', metroRef, uiCommit);
  await git('update-ref', generatedRef, uiCommit);
  await waitFor(() => changes.length >= 2, 'Metro follows origin and the optional producer reconciles');
  assert.deepEqual(changes, [['metro-checkout', uiCommit], ['source-runtime', uiCommit]]);
  const servingCommit = await commit();
  await git('update-ref', servingRef, servingCommit);
  await waitFor(() => changes.length >= 4, 'Server and daemon follow the serving ref');
  await settle();
  assert.deepEqual(changes, [
    ['metro-checkout', uiCommit], ['source-runtime', uiCommit], ['server', servingCommit], ['daemon', servingCommit],
  ]);
  assert.equal(warnings.length, 1, 'a newer serving pin is accepted with one warning');
  assert.ok(warnings[0].includes(generatedRef) && warnings[0].includes(servingCommit.slice(0, 10)));
});

test('committed startup prepares Protocol policy before service launch and refreshes it on advance', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const sandbox = await createTempFixture(t, { prefix: 'hstack-committed-policy-' });
  const generator = 'packages/protocol/scripts/generate-embedded-feature-policies.mjs';
  const output = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';
  const policyPath = '.github/feature-policy/preview.json';
  const writePolicy = feature => writeFile(join(repoDir, policyPath), JSON.stringify({ buildPolicy: { allow: [feature] } }));
  await mkdir(join(repoDir, 'packages/protocol/scripts'), { recursive: true });
  await mkdir(join(repoDir, '.github/feature-policy'), { recursive: true });
  await copyFile(new URL(`../../../../../${generator}`, import.meta.url), join(repoDir, generator));
  await writeFile(join(repoDir, '.gitignore'), `/${output}\n/${COMMITTED_MIGRATIONS_DESCRIPTOR}\n`);
  await writePolicy('committed.initial');
  await writeFile(join(repoDir, '.github/feature-policy/production.json'), '{}');
  await git('add', '.gitignore', '.github', generator);
  const initial = await commit();
  const worktreeDir = sandbox.path('committed');
  await git('worktree', 'add', '--detach', '-q', worktreeDir, initial);
  const generated = join(worktreeDir, output);
  await assert.rejects(readFile(generated), { code: 'ENOENT' });
  await writePolicy('uncommitted.primary');

  let policyAtReadiness;
  const server = createServer(async (_request, response) => {
    policyAtReadiness ??= await readFile(generated, 'utf8').catch(error => error.code);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ service: 'happier-server', status: 'ok' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const runtimeStatePath = sandbox.path('runtime.json');
  const child = spawn(process.execPath, [
    fileURLToPath(new URL('../../dev.mjs', import.meta.url)),
    '--no-server', `--server-url=http://127.0.0.1:${server.address().port}`, '--no-ui', '--no-daemon',
    '--no-dev-targets', '--no-browser', '--watch',
  ], {
    cwd: sandbox.root,
    env: {
      ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: sandbox.root, repoDir: worktreeDir }),
      HAPPIER_STACK_STACK: 'committed-policy-fixture',
      HAPPIER_STACK_RUNTIME_STATE_PATH: runtimeStatePath,
      HAPPIER_STACK_RUNTIME_MODE: 'committed',
      HAPPIER_STACK_MANAGED_INFRA: '0',
      HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
      HAPPIER_REQUIRE_FEATURE_POLICY: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let diagnostics = '';
  child.stdout.on('data', chunk => { diagnostics += chunk; });
  child.stderr.on('data', chunk => { diagnostics += chunk; });
  const closed = once(child, 'close');
  const waitForHead = (revision, phase = 'following') => waitFor(async () => {
    assert.equal(child.exitCode, null, diagnostics);
    const state = await readFile(runtimeStatePath, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '{}';
      throw error;
    });
    const head = JSON.parse(state).committedHead;
    return head?.phase === phase && head.head === revision;
  }, `${phase} ${revision.slice(0, 11)}`).catch(error => {
    t.diagnostic(diagnostics);
    throw error;
  });
  try {
    await waitForHead(initial);
    assert.match(await readFile(generated, 'utf8'), /allowRaw: "committed.initial"/);
    assert.match(policyAtReadiness, /allowRaw: "committed.initial"/);
    await assert.rejects(readFile(join(repoDir, output)), { code: 'ENOENT' });

    const written = await stat(generated);
    const samePolicy = await commit();
    await waitForHead(samePolicy);
    assert.equal((await stat(generated)).mtimeMs, written.mtimeMs);

    await writeFile(join(repoDir, policyPath), '{invalid');
    await git('add', policyPath);
    const refused = await commit();
    await waitForHead(refused, 'refused');
    assert.equal(await readCommittedHead(worktreeDir), samePolicy);
    assert.match(await readFile(generated, 'utf8'), /allowRaw: "committed.initial"/);

    await writePolicy('committed.updated');
    await git('add', policyPath);
    const updated = await commit();
    await waitForHead(updated);
    assert.match(await readFile(generated, 'utf8'), /allowRaw: "committed.updated"/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
});

test('committed mode fast-forwards its own worktree to the primary checkout\'s newest HEAD and never runs the primary', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const start = await commit();
  const worktreeDir = `${repoDir}-committed`;
  await git('worktree', 'add', '--detach', '-q', worktreeDir, 'HEAD');
  t.after(() => execFileAsync('git', ['-C', repoDir, 'worktree', 'remove', '--force', worktreeDir]).catch(() => {}));
  const runtimeStatePath = join(repoDir, '..', `${worktreeDir.split('/').pop()}.runtime.json`);
  await writeFile(runtimeStatePath, '{}');
  t.after(() => execFileAsync('rm', ['-f', runtimeStatePath]));
  await assert.rejects(prepareCommittedStackWorktree({ worktreeDir: repoDir, logger: quiet }),
    { code: 'committed_checkout_not_worktree' });
  const worktree = await prepareCommittedStackWorktree({ worktreeDir, logger: quiet });
  const follower = await startCommittedStackFollower({ worktree, stackName: 's', runtimeStatePath, logger: quiet });
  t.after(() => follower.close());
  const worktreeHead = async () => (await execFileAsync('git', ['-C', worktreeDir, 'rev-parse', 'HEAD'])).stdout.trim();
  assert.equal(await worktreeHead(), start);
  const burst = [];
  for (let index = 0; index < 3; index += 1) burst.push(await commit());
  await waitFor(async () => await worktreeHead() === burst.at(-1), 'the worktree at the newest HEAD');
  assert.equal(await readFile(join(worktreeDir, 'file.txt'), 'utf8'), await readFile(join(repoDir, 'file.txt'), 'utf8'));
  await waitFor(async () => JSON.parse(await readFile(runtimeStatePath, 'utf8')).committedHead?.loaded === burst.at(-1), 'the status');
  assert.equal(JSON.parse(await readFile(runtimeStatePath, 'utf8')).committedHead.phase, 'following');
  // A local edit in the committed worktree that the next commit would overwrite refuses; the loaded revision stays.
  await writeFile(join(worktreeDir, 'file.txt'), 'local edit\n');
  const blocked = await commit();
  await waitFor(async () => JSON.parse(await readFile(runtimeStatePath, 'utf8')).committedHead?.phase === 'refused', 'the refusal');
  const status = JSON.parse(await readFile(runtimeStatePath, 'utf8')).committedHead;
  assert.deepEqual([status.loaded, status.head, status.refusal.code], [burst.at(-1), blocked, 'committed_checkout_refused']);
  assert.equal(await worktreeHead(), burst.at(-1));
});

test('repo-dev Metro follows the generated ref when it appears and falls back to origin when it is missing', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const sandbox = await createTempFixture(t, { prefix: 'hstack-repo-dev-follow-origin-' });
  const worktreeDir = sandbox.path('committed');
  const tracked = 'refs/remotes/origin/v0.3';
  const start = await commit();
  await git('update-ref', '--create-reflog', tracked, start);
  await git('worktree', 'add', '--detach', '-q', worktreeDir, start);
  t.after(() => git('worktree', 'remove', '--force', worktreeDir).catch(() => {}));
  const worktree = await prepareCommittedStackWorktree({ worktreeDir, logger: quiet });
  const follower = await startCommittedStackFollower({ worktree, stackName: 'repo-dev-a1cc5e0671', logger: quiet });
  t.after(() => follower.close());
  const unpublished = await commit();
  await settle();
  assert.equal(await readCommittedHead(worktreeDir), start, 'a private local commit cannot enter the serving worktree');
  await writeFile(join(repoDir, 'file.txt'), 'uncommitted draft\n');
  await git('update-ref', tracked, unpublished, start);
  await waitFor(async () => await readCommittedHead(worktreeDir) === unpublished, 'the published commit');
  assert.equal(await readFile(join(worktreeDir, 'file.txt'), 'utf8'), '2\n');

  const verified = await commit();
  const unrendered = await commit();
  await git('update-ref', '--create-reflog', 'refs/p03/generated-current', verified);
  await git('update-ref', tracked, unrendered, unpublished);
  await waitFor(async () => await readCommittedHead(worktreeDir) === verified, 'the first generated publication');
  const newest = await commit();
  await git('update-ref', tracked, newest, unrendered);
  await settle();
  assert.equal(await readCommittedHead(worktreeDir), verified, 'origin alone cannot advance Metro beyond generated source');
  await git('update-ref', 'refs/p03/generated-current', newest, verified);
  await waitFor(async () => await readCommittedHead(worktreeDir) === newest, 'the next generated publication');

  const fallback = await commit();
  await git('update-ref', tracked, fallback, newest);
  await git('update-ref', '-d', 'refs/p03/generated-current');
  await waitFor(async () => await readCommittedHead(worktreeDir) === fallback, 'origin fallback after ref removal');
});

test('a restart moves a clean serving worktree to the newest published commit before anything builds', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const sandbox = await createTempFixture(t, { prefix: 'hstack-repo-dev-restart-' });
  const worktreeDir = sandbox.path('committed');
  const tracked = 'refs/remotes/origin/v0.3';
  const incumbent = await commit();
  const published = await commit();
  await git('update-ref', '--create-reflog', tracked, published);
  const unpublished = await commit();
  await git('worktree', 'add', '--detach', '-q', worktreeDir, incumbent);
  t.after(() => git('worktree', 'remove', '--force', worktreeDir).catch(() => {}));
  const prepare = options => prepareCommittedStackWorktree({ worktreeDir, stackName: 'repo-dev-a1cc5e0671', logger: quiet, ...options });

  assert.equal((await prepare()).loadedRevision, incumbent, 'an ordinary start keeps the selected revision');
  // No commit arrives here: the restart itself is the request to advance.
  assert.equal((await prepare({ advance: true })).loadedRevision, published);
  assert.equal(await readCommittedHead(worktreeDir), published);
  assert.notEqual(published, unpublished);

  await git('update-ref', tracked, unpublished, published);
  await writeFile(join(worktreeDir, 'file.txt'), 'worktree edit\n');
  await assert.rejects(prepare({ advance: true }), { code: 'committed_checkout_refused' });
  assert.equal(await readCommittedHead(worktreeDir), published);
  assert.equal(await readFile(join(worktreeDir, 'file.txt'), 'utf8'), 'worktree edit\n');
});

test('repo-dev refuses to load a worktree edit outside the incoming commit diff', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const sandbox = await createTempFixture(t, { prefix: 'hstack-repo-dev-dirty-' });
  const worktreeDir = sandbox.path('committed');
  const statePath = sandbox.path('runtime.json');
  const tracked = 'refs/remotes/origin/v0.3';
  await writeFile(join(repoDir, 'service.mjs'), 'export const marker = "committed";\n');
  await git('add', 'service.mjs');
  const incumbent = await commit();
  await git('update-ref', '--create-reflog', tracked, incumbent);
  await git('worktree', 'add', '--detach', '-q', worktreeDir, incumbent);
  const worktree = await prepareCommittedStackWorktree({ worktreeDir, logger: quiet });
  const loaded = [];
  const follower = await startCommittedStackFollower({ worktree, stackName: 'repo-dev-a1cc5e0671',
    runtimeStatePath: statePath, logger: quiet,
    requestRuntimeReconcile() { loaded.push(true); },
  });
  t.after(() => follower.close());

  const edit = 'export const marker = "worktree edit";\n';
  await writeFile(join(worktreeDir, 'service.mjs'), edit);
  const next = await commit();
  await git('update-ref', tracked, next, incumbent);
  const observed = async () => JSON.parse(await readFile(statePath, 'utf8')).committedHead;
  await waitFor(async () => (await observed()).head === next && (await observed()).phase !== 'advancing', 'terminal advance');
  assert.equal((await observed()).phase, 'refused');
  assert.equal(await readCommittedHead(worktreeDir), incumbent);
  assert.deepEqual(loaded, []);
  assert.equal(await readFile(join(worktreeDir, 'service.mjs'), 'utf8'), edit);
});

test('repo-dev refreshes runtime inputs after each clean advance with file watching disabled', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const sandbox = await createTempFixture(t, { prefix: 'hstack-repo-dev-runtime-' });
  const worktreeDir = sandbox.path('committed');
  const runtimeStatePath = sandbox.path('runtime.json');
  const ref = 'refs/remotes/origin/v0.3';
  const incumbent = await commit();
  await git('update-ref', '--create-reflog', ref, incumbent);
  await git('worktree', 'add', '--detach', '-q', worktreeDir, incumbent);
  const worktree = await prepareCommittedStackWorktree({ worktreeDir, logger: quiet });

  const refreshed = [];
  const input = join(worktreeDir, 'file.txt');
  const reloadWatcher = startDevReloadCoordinator({
    observeChanges: false,
    descriptors: [
      { id: 'source-producer:revision', target: 'source-runtime', paths: [await resolveHeadReflogPath(worktreeDir)] },
      { id: 'server:app', target: 'server', paths: [input] },
      { id: 'daemon:app', target: 'daemon', paths: [input] },
    ],
    executors: ['source-runtime', 'server', 'daemon'].map(target => ({
      target,
      async build() {
        refreshed.push([target, await readCommittedHead(worktreeDir), await readFile(input, 'utf8')]);
      },
    })),
    logger: quiet,
  });
  t.after(() => reloadWatcher.close());
  await reloadWatcher.requestReload('source-runtime');
  assert.deepEqual(refreshed, [['source-runtime', incumbent, '1\n']], 'startup can refresh the incumbent');

  const follower = await startCommittedStackFollower({ worktree, stackName: 'repo-dev-a1cc5e0671',
    requestRuntimeReconcile: reloadWatcher.requestReconcile, runtimeStatePath, logger: quiet });
  t.after(() => follower.close());
  const observed = async () => JSON.parse(await readFile(runtimeStatePath, 'utf8')).committedHead;
  const waitForHead = (revision, phase) => waitFor(async () => {
    const head = await observed();
    return head?.head === revision && head.phase === phase;
  }, phase + ' ' + revision);

  const ordinary = await commit();
  await git('update-ref', ref, ordinary, incumbent);
  await waitForHead(ordinary, 'following');
  await waitFor(() => refreshed.some(([target, rev]) => target === 'daemon' && rev === ordinary), 'ordinary runtime refresh');
  const afterOrdinary = refreshed.slice();

  const dirtyFile = join(worktreeDir, 'untracked.txt');
  await writeFile(dirtyFile, 'local edit');
  const refused = await commit();
  await git('update-ref', ref, refused, ordinary);
  await waitForHead(refused, 'refused');
  const afterRefusal = refreshed.slice();
  assert.equal((await observed()).refusal.code, 'committed_checkout_refused');
  assert.equal(await readCommittedHead(worktreeDir), ordinary);

  await unlink(dirtyFile);
  const recovered = await commit();
  await git('update-ref', ref, recovered, refused);
  await waitForHead(recovered, 'following');
  await waitFor(() => refreshed.some(([target, rev]) => target === 'daemon' && rev === recovered), 'recovered runtime refresh');

  const expectedOrdinary = [
    ['source-runtime', incumbent, '1\n'],
    ...['source-runtime', 'server', 'daemon'].map(target => [target, ordinary, '2\n']),
  ];
  assert.deepEqual(afterOrdinary, expectedOrdinary, 'an ordinary advance refreshes each target once');
  assert.deepEqual(afterRefusal, expectedOrdinary, 'a refusal refreshes nothing');
  assert.deepEqual(refreshed, [
    ...expectedOrdinary,
    ...['source-runtime', 'server', 'daemon'].map(target => [target, recovered, '4\n']),
  ], 'the next clean advance refreshes each target once');
});

test('repo-dev follows published commits during a pending runtime build and coalesces the trailing generation', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const sandbox = await createTempFixture(t, { prefix: 'hstack-repo-dev-pending-' });
  const worktreeDir = sandbox.path('committed');
  const ref = 'refs/remotes/origin/v0.3';
  const incumbent = await commit();
  const first = await commit();
  const middle = await commit();
  const latest = await commit();
  await git('update-ref', '--create-reflog', ref, incumbent);
  await git('worktree', 'add', '--detach', '-q', worktreeDir, incumbent);
  const worktree = await prepareCommittedStackWorktree({ worktreeDir, logger: quiet });
  const runtimeStatePath = sandbox.path('runtime.json');
  const board = sandbox.path('board.md');
  await writeFile(board, '# Board\n');
  const held = deferred();
  const builds = [];
  let active = incumbent;
  let prepared;
  const failures = [];
  const reloadWatcher = startDevReloadCoordinator({
    observeChanges: false,
    readSourceRevision: async () => ({ rev: await readCommittedHead(worktreeDir) }),
    onActiveRefresh: activeRefresh => recordStackRuntimeUpdate(runtimeStatePath, { activeRefresh }),
    descriptors: [{ id: 'source-producer:revision', target: 'server', paths: [await resolveHeadReflogPath(worktreeDir)] }],
    executors: [{ target: 'server',
      async build() {
        prepared = await readCommittedHead(worktreeDir);
        builds.push(prepared);
        if (prepared === first) {
          await held.promise;
          throw Object.assign(new Error('producer disk refused the build'), { code: 'HSTACK_DISK_UNAVAILABLE' });
        }
      },
      async restart() { active = prepared; },
    }],
    logger: { ...quiet, error(message) { failures.push(message); } },
  });
  const follower = await startCommittedStackFollower({ worktree, stackName: 'repo-dev-a1cc5e0671',
    runtimeStatePath, env: { HAPPIER_STACK_BOARD: board },
    readActiveRefresh: reloadWatcher.readActiveRefresh, requestRuntimeReconcile: reloadWatcher.requestReconcile, logger: quiet });
  const readRefresh = async () => JSON.parse(await readFile(runtimeStatePath, 'utf8')).activeRefresh;
  const readBoard = () => readFile(board, 'utf8');
  try {
    await git('update-ref', ref, first, incumbent);
    await waitFor(() => builds.includes(first), 'first runtime build');
    const refresh = await readRefresh();
    assert.deepEqual({ ...refresh, since: undefined }, {
      revision: first, generation: 1, component: 'server', phase: 'preparing', since: undefined,
    });
    assert.ok(Number.isFinite(Date.parse(refresh.since)));
    await git('update-ref', ref, middle, first);
    await waitFor(async () => (await readBoard()).includes('refresh is behind HEAD'), 'board notice of the pending refresh');
    await git('update-ref', ref, latest, middle);
    await waitFor(async () => await readCommittedHead(worktreeDir) === latest, 'checkout to reach latest HEAD while the first build waits');
    assert.equal(active, incumbent);
    assert.deepEqual(builds, [first], 'one runtime build can be in flight');
    held.resolve();
    await waitFor(() => active === latest, 'trailing activation after a typed build refusal');
    await waitFor(async () => (await readRefresh()) === null, 'active refresh to clear after settlement');
    assert.deepEqual(builds, [first, latest]);
    assert.equal((await readBoard()).match(/refresh is behind HEAD/g)?.length, 1, 'one board notice for both later checkout moves');
    assert.ok(failures.some(message => message.includes('code="HSTACK_DISK_UNAVAILABLE"')));
  } finally {
    held.resolve();
    await follower.close();
    await reloadWatcher.close();
  }
});
