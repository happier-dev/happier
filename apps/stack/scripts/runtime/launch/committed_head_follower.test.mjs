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
import { resolveStackBaseDir } from '../../utils/paths/paths.mjs';
import { readSourceSelectionRollbackFailure, recordSourceSelectionRollback, restoreSourceSelectionRollback } from '../shared/source_selection_rollback.mjs';
import { describeWayBack, postCommittedAdvanceRefusal, prepareCommittedStackWorktree, publishAnsweringHomeRevision, readCommittedHead, resolveCommittedServingRevision, startCommittedHeadFollower, startCommittedStackFollower } from './committed_head_follower.mjs';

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
    report: refusal => postCommittedAdvanceRefusal({ repoDir, board, stackName: 'repo-dev-sample', env: { HAPPIER_STACK_OPERATOR: 'OPERATOR' }, ...refusal }),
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
  assert.match(posts[0], /repo-dev-sample.*→ OPERATOR, LANE-X — URGENT — /);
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

test('after a fallback repo-dev says so, leaves the failed version alone and takes the next move of its ref', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const [incumbent, failed, refused, next] = [await commit(), await commit(), await commit(), await commit()];
  const stackName = 'repo-dev-0123456789';
  const servingRef = 'refs/happier/repo-dev-serving';
  await git('update-ref', '--create-reflog', servingRef, failed);
  const sandbox = await createTempFixture(t, { prefix: 'hstack-repo-dev-fallback-' });
  const worktreeDir = sandbox.path('committed');
  const env = { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: sandbox.root, repoDir: worktreeDir }), HAPPIER_STACK_STACK: stackName };
  const { baseDir: stackBaseDir } = resolveStackBaseDir(stackName, env);
  await git('worktree', 'add', '--detach', '-q', worktreeDir, incumbent);
  const board = sandbox.path('board.md');
  const note = sandbox.path('NOW.md');
  for (const file of [board, note]) await writeFile(file, '# Board\n');
  const runtimeStatePath = sandbox.path('runtime.json');
  const readCommitted = async () => {
    const { at, ...shown } = JSON.parse(await readFile(runtimeStatePath, 'utf8')).committedHead;
    return shown;
  };

  // The replacement was selected, did not start, and the incumbent's selection came back.
  const select = async revision => {
    const entrypoint = sandbox.path(`${revision}.mjs`);
    await writeFile(entrypoint, '');
    await mkdir(join(stackBaseDir, 'source-runtime'), { recursive: true });
    for (const component of ['server', 'daemon']) await writeFile(join(stackBaseDir, 'source-runtime', `selected-${component}.json`),
      JSON.stringify({ entrypoint, sourceCapture: { revision } }));
  };
  await select(incumbent);
  await recordSourceSelectionRollback({ stackBaseDir });
  await select(failed);
  await restoreSourceSelectionRollback({ stackBaseDir,
    error: Object.assign(new Error('port 3050 could not be checked\nmore'), { code: 'ESERVERTOPOLOGYINCONCLUSIVE' }) });
  const failure = await readSourceSelectionRollbackFailure({ stackBaseDir });
  assert.deepEqual(failure, { revision: failed, code: 'ESERVERTOPOLOGYINCONCLUSIVE', message: 'port 3050 could not be checked' });

  const follower = await startCommittedStackFollower({ worktree: await prepareCommittedStackWorktree({ worktreeDir, logger: quiet }),
    stackName, runtimeStatePath, env: { HAPPIER_STACK_BOARD: board, HAPPIER_STACK_NOTE: note, HAPPIER_STACK_OPERATOR: 'OPERATOR' }, logger: quiet });
  t.after(() => follower.close());
  const { descriptor } = await resolveCommittedServingRevision({ repoDir, stackName, logger: quiet });
  const prepared = [];
  const taken = [];
  const runtime = startDevReloadCoordinator({
    observeChanges: false, descriptors: [], debounceMs: 50, logger: quiet,
    servingRevision: { descriptor, initial: { server: incumbent, daemon: incumbent }, refused: failure.revision,
      onServerActivated: () => follower.tellServing(null), onRefused: follower.tellServing },
    executors: ['server', 'daemon'].map(target => ({ target,
      async build({ sourceRevision: { rev } }) {
        prepared.push(rev);
        if (rev === refused) throw Object.assign(new Error('node failed (code=1)'), { code: 'EBUILD', serverError: 'the Server did not build' });
      },
      async restart({ sourceRevision: { rev } }) { taken.push([target, rev]); } })),
  });
  t.after(() => runtime.close());
  await follower.tellServing({ loaded: incumbent, head: failure.revision, error: failure });
  runtime.requestReconcile();
  await settle();
  assert.deepEqual(prepared, [], 'the failed version is not tried again');
  assert.deepEqual(await readCommitted(), { phase: 'refused', loaded: incumbent, head: failed,
    refusal: { code: 'ESERVERTOPOLOGYINCONCLUSIVE', reason: 'port 3050 could not be checked' } });

  assert.match(await readFile(note, 'utf8'), new RegExp(`^# Board\\n- \\d\\d:\\d\\dZ ${stackName} .*FALLBACK since .* runs ${incumbent.slice(0, 11)}, ${failed.slice(0, 11)} failed \\(ESERVERTOPOLOGYINCONCLUSIVE: port 3050 could not be checked\\)\\. OPERATOR repairs it\\.`));

  await git('update-ref', servingRef, refused);
  await waitFor(async () => (await readCommitted()).head === refused, 'the refused move');
  assert.deepEqual([taken, (await readCommitted()).refusal], [[], { code: 'EBUILD', reason: 'the Server did not build' }]);
  await git('update-ref', servingRef, next);
  await waitFor(() => taken.length === 2, 'the next move');
  await waitFor(async () => (await readCommitted()).phase === 'following', 'the end of the refusal');
  assert.deepEqual(taken, [['server', next], ['daemon', next]]);
  await waitFor(async () => await readFile(note, 'utf8') === '# Board\n', 'the end of the line in the note');
  const posts = (await readFile(board, 'utf8')).split('\n### ').slice(1).reverse();
  assert.equal(posts.length, 2, 'said once each');
  for (const [i, [head, reason]] of [[failed, 'port 3050 could not be checked'], [refused, 'the Server did not build']].entries()) {
    for (const part of [head.slice(0, 11), incumbent.slice(0, 11), reason, 'the next move of the ref or a restart']) assert.ok(posts[i].includes(part), `${part} in ${posts[i]}`);
  }

  // The entry point itself, as the restart owner starts it again: it says so before anything moves.
  await git('update-ref', '--create-reflog', 'refs/happier/repo-dev-app', incumbent);
  const server = createServer((_request, response) => response.end(JSON.stringify({ service: 'happier-server', status: 'ok' })));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../dev.mjs', import.meta.url)), '--no-server',
    `--server-url=http://127.0.0.1:${server.address().port}`, '--no-ui', '--no-daemon', '--no-dev-targets', '--no-browser', '--restart'], {
    cwd: sandbox.root, stdio: 'ignore', env: { ...env, HAPPIER_STACK_RUNTIME_STATE_PATH: runtimeStatePath,
      HAPPIER_STACK_RUNTIME_MODE: 'committed', HAPPIER_STACK_MANAGED_INFRA: '0', HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
      HAPPIER_STACK_SOURCE_SELECTION_ROLLBACK: '1' } });
  const closed = once(child, 'close');
  try {
    await waitFor(async () => (await readCommitted().catch(() => null))?.head === failed, 'the entry point to say what failed');
  } finally {
    child.kill();
    await closed;
  }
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

test('repo-dev shows the App of the Home that answers, also an older one, and stays when it knows none', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const sandbox = await createTempFixture(t, { prefix: 'hstack-repo-dev-app-' });
  const worktreeDir = sandbox.path('committed');
  const stackName = 'repo-dev-a1cc5e0671';
  const start = await commit();
  await git('worktree', 'add', '--detach', '-q', worktreeDir, start);
  t.after(() => git('worktree', 'remove', '--force', worktreeDir).catch(() => {}));
  const worktree = await prepareCommittedStackWorktree({ worktreeDir, logger: quiet });
  const next = await commit();
  for (const ref of ['refs/remotes/origin/v0.3', 'refs/p03/generated-current', 'refs/happier/repo-dev-serving']) {
    await git('update-ref', '--create-reflog', ref, next);
  }
  const lines = [];
  const logger = { ...quiet, log(line) { lines.push(line); }, warn(line) { lines.push(line); } };
  const unknown = await startCommittedStackFollower({ worktree, stackName, logger });
  await unknown.close();
  assert.ok(lines.some(line => line.includes('refs/happier/repo-dev-app') && line.includes(start.slice(0, 11))));

  const answers = revision => publishAnsweringHomeRevision({ repoDir: worktreeDir, stackName, revision, logger });
  await answers(start);
  const follower = await startCommittedStackFollower({ worktree, stackName, logger });
  t.after(() => follower.close());
  await settle();
  assert.equal(await readCommittedHead(worktreeDir), start, 'newer published source waits for the Home');
  await answers(next);
  await waitFor(async () => await readCommittedHead(worktreeDir) === next, 'the App of the new Home');
  await answers(start);
  await waitFor(async () => await readCommittedHead(worktreeDir) === start, 'the App of the older Home');
  await publishAnsweringHomeRevision({ repoDir: worktreeDir, stackName, revision: 'missing-commit', logger });
  assert.equal(await readCommittedHead(repoDir, 'refs/happier/repo-dev-app'), start);
});

test('a restart moves a clean serving worktree to the serving commit before anything builds', async t => {
  const { repoDir, git, commit } = await createRepo(t);
  const sandbox = await createTempFixture(t, { prefix: 'hstack-repo-dev-restart-' });
  const worktreeDir = sandbox.path('committed');
  const tracked = 'refs/happier/repo-dev-serving';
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

  // The published revision did not start: its checkout goes back with the Home before anything runs from it.
  const wayBack = () => describeWayBack({ repoDir: worktreeDir, stackName: 'repo-dev-a1cc5e0671' });
  assert.equal((await prepare({ goBack: true })).loadedRevision, published, 'no Home has answered yet');
  assert.equal(await wayBack(), null);
  await git('update-ref', '--create-reflog', 'refs/happier/repo-dev-app', incumbent);
  assert.equal((await prepare({ goBack: true })).loadedRevision, incumbent);
  // Without a Home to go back to, a person needs one command; it must do what it says.
  const command = (await wayBack()).split('\n').at(-1).trim();
  const [moveRef, start] = command.split(' && ');
  assert.match(start, /stack dev repo-dev-a1cc5e0671 --restart$/);
  await execFileAsync('bash', ['-c', moveRef]);
  assert.equal(await git('rev-parse', tracked), incumbent);
  assert.equal(await wayBack(), null, 'the ordered revision is the one that answered');
  await git('update-ref', tracked, published);
  assert.equal((await prepare({ advance: true })).loadedRevision, published);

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
  const tracked = 'refs/happier/repo-dev-app';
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
  const ref = 'refs/happier/repo-dev-app';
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
  const ref = 'refs/happier/repo-dev-app';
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
    requestRuntimeReconcile: reloadWatcher.requestReconcile, logger: quiet });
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
    await waitFor(async () => await readCommittedHead(worktreeDir) === middle, 'the checkout to move on');
    await git('update-ref', ref, latest, middle);
    await waitFor(async () => await readCommittedHead(worktreeDir) === latest, 'checkout to reach latest HEAD while the first build waits');
    assert.equal(active, incumbent);
    assert.deepEqual(builds, [first], 'one runtime build can be in flight');
    held.resolve();
    await waitFor(() => active === latest, 'trailing activation after a typed build refusal');
    await waitFor(async () => (await readRefresh()) === null, 'active refresh to clear after settlement');
    assert.deepEqual(builds, [first, latest]);
    assert.equal(await readBoard(), '# Board\n', 'a refresh under way is nothing to report');
    assert.ok(failures.some(message => message.includes('code="HSTACK_DISK_UNAVAILABLE"')));
  } finally {
    held.resolve();
    await follower.close();
    await reloadWatcher.close();
  }
});
