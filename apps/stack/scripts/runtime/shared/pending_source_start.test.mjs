// @happier-test-preparation source
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { beginPendingSourceStart, completeSourceRestart, isSourceRestartAwaitingReadiness, registerSourceRestartRunner, releasePendingSourceSelection, readPendingSourcePreparation, emitSourcePreparationPhase, parseSourcePreparationPhaseLine, SOURCE_START_SUPERSEDED_MARKER } from './pending_source_start.mjs';
import { recordSourceSelectionRollback } from './source_selection_rollback.mjs';
import { prepareSourceComponent } from '../../utils/dev/devReloadCoordinator.mjs';
import { prepareSourceRuntimeReload } from '../launch/prepareSourceRuntimeReload.mjs';
import { prepareDependencyConsumersForRefresh } from '../../utils/proc/dependency_consumers.mjs';
import { fileURLToPath } from 'node:url';
import { sanitizeStackTestRunnerEnv } from '../../utils/test/test_env.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../../testkit/core/run_node_capture.mjs';
import { withJsonOwnerFileLock } from '../../utils/proc/jsonOwnerFileLock.mjs';
import { withDependencyRefresh } from '../../utils/proc/dependency_refresh.mjs';

test('a reload leaves host-wide reclamation to the activating start', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-selection-retention-', registerCleanup: false });
  const options = { stackBaseDir: fixture.path('stacks', 'qa'), repoDir: fixture.root };
  // A stale candidate locator is pruned by each host-wide retention pass.
  const bundles = fixture.path('stacks', 'source-bundles');
  await mkdir(bundles, { recursive: true });
  const stale = join(bundles, 'candidate-stale.json');
  await writeFile(stale, JSON.stringify({ outputName: 'runtime-gone' }));
  const preparation = await beginPendingSourceStart(options);
  let activation;
  t.after(async () => { await preparation.dispose(); await activation?.dispose(); await fixture.cleanup(); });
  const started = performance.now();
  await preparation.publishSelection(async () => {});
  await preparation.dispose();
  t.diagnostic(`Selection handoff took ${Math.round(performance.now() - started)} ms`);
  assert.equal(existsSync(stale), true,
    'selection must not sweep unrelated host products before the replacement can start');

  activation = await beginPendingSourceStart({ ...options, activation: true });
  await activation.publish(async () => {});
  await assert.rejects(readFile(stale), { code: 'ENOENT' });
});

for (const superseded of [false, true]) {
  test(`a ${superseded ? 'superseded' : 'failed'} source start reclaims its abandoned preparation`, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-abandoned-start-', registerCleanup: false });
    const stackBaseDir = fixture.path('stacks', 'qa');
    const abandoned = fixture.path('stacks', 'source-bundles', `runtime-${'a'.repeat(64)}-abandoned`);
    const retained = fixture.path('stacks', 'source-bundles', `runtime-${'b'.repeat(64)}-successor`);
    const options = { stackBaseDir, repoDir: fixture.root };
    let start;
    let successor;
    t.after(async () => { await start?.dispose(); await successor?.dispose(); await fixture.cleanup(); });
    await mkdir(abandoned, { recursive: true });
    await writeFile(join(abandoned, 'payload'), 'abandoned');
    start = await beginPendingSourceStart(options);
    await start.retainPreparation(abandoned);

    if (superseded) {
      await mkdir(retained, { recursive: true });
      await writeFile(join(retained, 'payload'), 'successor');
      successor = await beginPendingSourceStart(options);
      await successor.retainPreparation(retained);
      await assert.rejects(start.publish(() => assert.fail('superseded start published')), { code: 'ESOURCESTARTSUPERSEDED' });
    } else {
      await assert.rejects(start.publish(() => { throw new Error('startup failed'); }), /startup failed/);
    }

    await start.dispose();
    await assert.rejects(readFile(join(abandoned, 'payload')), { code: 'ENOENT' });
    if (successor) {
      assert.equal(await readFile(join(retained, 'payload'), 'utf8'), 'successor');
      assert.equal(JSON.parse(await readFile(join(stackBaseDir, 'source-runtime/start.pending.json'), 'utf8')).requestId,
        successor.requestId);
    }
  });
}

test('source preparation can register after a failed install so its producer can repair it', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-pending-install-retry-', registerCleanup: false });
  const repoDir = fixture.path('repo');
  const stackBaseDir = fixture.path('stacks', 'preparing');
  let start;
  t.after(async () => { await start?.dispose(); await fixture.cleanup(); });
  for (const project of ['cli', 'ui']) {
    await mkdir(join(repoDir, 'apps', project), { recursive: true });
    await writeFile(join(repoDir, 'apps', project, 'package.json'), JSON.stringify({ name: `@fixture/${project}` }));
  }
  await mkdir(join(repoDir, 'packages'));
  await mkdir(join(repoDir, 'node_modules'));
  const env = sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root, repoDir });
  await assert.rejects(withDependencyRefresh({ installDir: repoDir, force: true, env }, async () => {
    throw Object.assign(new Error('ERR_PNPM_OUTDATED_LOCKFILE'), { code: 'ERR_PNPM_OUTDATED_LOCKFILE' });
  }), { code: 'HAPPIER_DEPENDENCY_REFRESH_FAILED', pnpmErrorCode: 'ERR_PNPM_OUTDATED_LOCKFILE' });

  start = await beginPendingSourceStart({ stackBaseDir, repoDir, env });
  assert.deepEqual(await readPendingSourcePreparation({ stackBaseDir }), { phase: 'preparing' });
});

test('failed source preparation releases refresh while its input watcher remains ready to retry', { timeout: 15000 }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-failed-source-preparation-' });
  const repoDir = fixture.path('repo');
  const stackBaseDir = fixture.path('stacks', 'preparing');
  for (const project of ['cli', 'ui']) {
    await mkdir(join(repoDir, 'apps', project, 'scripts'), { recursive: true });
    await writeFile(join(repoDir, 'apps', project, 'package.json'), JSON.stringify({ name: `@fixture/${project}` }));
  }
  await mkdir(join(repoDir, 'packages'));
  await mkdir(join(repoDir, 'node_modules'));
  const source = join(repoDir, 'apps/cli/scripts/input.mjs');
  await writeFile(source, 'export const ready = ;');
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.root,
    HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'), HAPPIER_STACK_ENV_FILE: '',
    HAPPIER_STACK_PM_CACHE_BASE_DIR: fixture.path('cache'), HAPPIER_STACK_REPO_DIR: repoDir };
  const start = await beginPendingSourceStart({ stackBaseDir, repoDir, env });
  const abort = new AbortController();
  let completion;
  t.after(async () => { abort.abort(); await completion; await start.dispose(); });
  await writeFile(join(stackBaseDir, 'env'), `HAPPIER_STACK_REPO_DIR=${repoDir}\n`);
  await assert.doesNotReject(prepareDependencyConsumersForRefresh({ installDir: repoDir, env }),
    'pending preparation remains observable without excluding dependency writers');
  let failed;
  const failure = new Promise(resolve => { failed = resolve; });
  let attempts = 0;
  completion = prepareSourceComponent({ repoDir, target: 'daemon', preparation: start, env, signal: abort.signal,
    logger: { log() {}, warn() {}, error() { failed(); } },
    async prepare() {
      attempts++;
      await start.setPhase({ phase: 'queued', component: 'daemon' });
      const result = await runNodeCapture(['--check', source]);
      if (result.code) throw Object.assign(new Error(result.stderr), { code: result.code });
      return { ready: true };
    },
  }).then(result => ({ result }), error => ({ error }));
  assert.equal(await Promise.race([failure.then(() => 'waiting-for-input'), completion]), 'waiting-for-input');
  assert.equal(await readPendingSourcePreparation({ stackBaseDir }), null);
  assert.equal(attempts, 1, 'a settled failure does not hot-retry');
  let installs = 0;
  const refresh = await withDependencyRefresh({ installDir: repoDir, force: true, env }, async () => { installs++; });
  assert.equal(refresh.refreshed, true);
  assert.equal(installs, 1, 'one refresh proceeds without waiting for an input correction');
  await writeFile(source, 'export const ready = true;');
  assert.deepEqual(await completion, { result: { ready: true } });
  assert.equal(start.signal.aborted, false, 'failure does not retire or supersede the request');
  assert.ok(attempts >= 2, 'the existing input watcher retries the same request, including dependency-input changes');
});

test('remote failed preparation is observable but not pending, and another active target still gates', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-remote-failed-preparation-' });
  const start = await beginPendingSourceStart({ stackBaseDir: fixture.root });
  t.after(() => start.dispose());
  await start.setPhase({ phase: 'queued', component: 'daemon' }, 'daemon-host');
  let line;
  const stdout = t.mock.method(process.stdout, 'write', value => { line = value; return true; });
  try { emitSourcePreparationPhase({ phase: 'failed', component: 'daemon' }); }
  finally { stdout.mock.restore(); }
  const failure = parseSourcePreparationPhaseLine(line.trimEnd());
  assert.deepEqual(failure, { phase: 'failed', component: 'daemon' });
  await start.setPhase(failure, 'daemon-host');
  assert.equal(await readPendingSourcePreparation({ stackBaseDir: fixture.root }), null);
  await start.setPhase({ phase: 'building', component: 'server' }, 'server-host');
  assert.deepEqual((await readPendingSourcePreparation({ stackBaseDir: fixture.root })).targets,
    { 'server-host': { phase: 'building', component: 'server' } });
  await start.setPhase({ phase: 'queued', component: 'daemon' }, 'daemon-host');
  assert.equal((await readPendingSourcePreparation({ stackBaseDir: fixture.root })).targets['daemon-host'].phase, 'queued');
  await start.setPhase({ phase: 'failed', component: 'daemon' });
  assert.equal((await readPendingSourcePreparation({ stackBaseDir: fixture.root })).targets['server-host'].phase, 'building',
    'a local failure cannot hide another target that is still building');
  await start.setPhase({ phase: 'failed', component: 'server' }, 'server-host');
  await start.setPhase(failure, 'daemon-host');
  assert.equal(await readPendingSourcePreparation({ stackBaseDir: fixture.root }), null);
  await start.setPhase({ phase: 'preparing', component: 'daemon' });
  assert.deepEqual(await readPendingSourcePreparation({ stackBaseDir: fixture.root }), { phase: 'preparing', component: 'daemon' },
    'a new local attempt is pending even while completed target failures remain recorded');
});

test('concurrent source preparation reports active local work until every unfinished component is waiting', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-concurrent-source-preparation-' });
  const start = await beginPendingSourceStart({ stackBaseDir: fixture.root });
  t.after(() => start.dispose());
  await start.setPhase({ phase: 'building', component: 'server' });
  await start.setPhase({ phase: 'building', component: 'daemon' });
  await start.setPhase({ phase: 'failed', component: 'daemon' });
  assert.deepEqual(await readPendingSourcePreparation({ stackBaseDir: fixture.root }),
    { phase: 'building', component: 'server' }, 'one failure cannot hide a sibling that still needs dependency custody');
  await start.setPhase({ phase: 'prepared', component: 'server' });
  assert.equal(await readPendingSourcePreparation({ stackBaseDir: fixture.root }), null,
    'an immutable completed sibling must not turn a failed input wait back into active preparation');
  await start.setPhase({ phase: 'preparing', component: 'daemon' });
  assert.deepEqual(await readPendingSourcePreparation({ stackBaseDir: fixture.root }),
    { phase: 'preparing', component: 'daemon' });
  await start.setPhase({ phase: 'prepared', component: 'daemon' });
  assert.equal((await readPendingSourcePreparation({ stackBaseDir: fixture.root })).phase, 'prepared');
});

test('concurrent source preparation does not count completed local or remote siblings as active after failure', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-concurrent-remote-preparation-' });
  const start = await beginPendingSourceStart({ stackBaseDir: fixture.root });
  t.after(() => start.dispose());
  await start.setPhase({ phase: 'building', component: 'server' });
  await start.setPhase({ phase: 'failed', component: 'daemon' }, 'remote');
  assert.equal((await readPendingSourcePreparation({ stackBaseDir: fixture.root })).phase, 'building');
  await start.setPhase({ phase: 'prepared', component: 'server' });
  assert.equal(await readPendingSourcePreparation({ stackBaseDir: fixture.root }), null);
  await start.setPhase({ phase: 'failed', component: 'server' });
  await start.setPhase({ phase: 'prepared', component: 'daemon' }, 'remote');
  assert.equal(await readPendingSourcePreparation({ stackBaseDir: fixture.root }), null);
  await start.setPhase({ phase: 'checking' });
  assert.equal((await readPendingSourcePreparation({ stackBaseDir: fixture.root })).phase, 'checking',
    'the composed smoke phase is active after components are ready');
});

test('failed source preparation cannot leave a competing preparing reload diagnostic', { timeout: 10000 }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-reload-preparation-diagnostic-' });
  await mkdir(fixture.path('apps/stack/scripts'), { recursive: true });
  await writeFile(fixture.path('apps/stack/scripts/stack.mjs'), 'export {};');
  let prepared;
  const ready = new Promise(resolve => { prepared = resolve; });
  let activate;
  const activation = new Promise(resolve => { activate = resolve; });
  // No services are requested: exercise the real reload/marker composition
  // while holding only its existing caller-controlled activation boundary.
  const reloading = prepareSourceRuntimeReload({ stackName: 'diagnostic', stackBaseDir: fixture.root,
    repoDir: fixture.root, args: ['--no-dev-targets', '--no-daemon', '--no-ui', '--server-url=http://127.0.0.1:1'],
    env: { ...process.env, HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light' },
    activation, onPrepared: prepared }).then(result => ({ result }), error => ({ error }));
  try {
    await Promise.race([ready, reloading.then(result => { throw result.error ?? new Error('reload exited before activation'); })]);
    const diagnostic = JSON.parse(await readFile(fixture.path('source-runtime/reload.json'), 'utf8'));
    assert.equal(typeof diagnostic.logPath, 'string');
    assert.equal(diagnostic.status, undefined, 'the live marker alone owns preparation status');
  } finally {
    activate(false);
    await reloading;
  }
  const { error } = await reloading;
  assert.match(error.message, /cancelled before selection/);
  const { logPath } = JSON.parse(await readFile(fixture.path('source-runtime/reload.json'), 'utf8'));
  const log = await readFile(logPath, 'utf8');
  for (const phase of ['setup', 'component-preparation', 'web-selection', 'replacement-checks', 'activation-wait', 'total']) {
    assert.match(log, new RegExp(`\\[source-reload\\] phase=${phase} elapsedMs=\\d+`));
  }
});

test('real source runner keeps its pending marker through server spawn and cleans up failed readiness', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-start-readiness-' });
  const stackName = 'readiness';
  const stackBaseDir = fixture.path('stacks', stackName);
  const fakeRepo = fixture.path('repo');
  const bundle = fixture.path('stacks', 'source-bundles', 'retained');
  const serverDir = join(bundle, 'apps', 'server');
  const entrypoint = join(serverDir, 'src', 'index.mjs');
  const pendingPath = join(stackBaseDir, 'source-runtime', 'start.pending.json');
  const observation = fixture.path('spawn-observation.json');
  await mkdir(join(stackBaseDir, 'source-runtime'), { recursive: true });
  await mkdir(join(serverDir, 'src'), { recursive: true });
  await mkdir(join(fakeRepo, 'node_modules'), { recursive: true });
  for (const name of ['server', 'cli', 'ui']) {
    await mkdir(join(fakeRepo, 'apps', name), { recursive: true });
    await writeFile(join(fakeRepo, 'apps', name, 'package.json'), JSON.stringify({ name, private: true }));
  }
  await writeFile(join(fakeRepo, 'package.json'), JSON.stringify({ private: true }));
  await writeFile(join(fakeRepo, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  await writeFile(join(serverDir, 'package.json'), JSON.stringify({ type: 'module' }));
  // Only the server executable is replaced. The real runner, pending owner,
  // runtime publication, spawn and child-bound readiness remain composed.
  await writeFile(entrypoint, `import { existsSync, writeFileSync } from 'node:fs';
    import { withDependencyRefreshLock } from ${JSON.stringify(new URL('../../utils/proc/dependency_refresh.mjs', import.meta.url).href)};
    import { prepareDependencyConsumersForRefresh } from ${JSON.stringify(new URL('../../utils/proc/dependency_consumers.mjs', import.meta.url).href)};
    let refreshCode = null;
    try {
      await withDependencyRefreshLock({ installDir: ${JSON.stringify(fakeRepo)}, env: process.env },
        () => prepareDependencyConsumersForRefresh({ installDir: ${JSON.stringify(fakeRepo)}, env: process.env }));
    } catch (error) { refreshCode = error.code; }
    writeFileSync(${JSON.stringify(observation)}, JSON.stringify({ pending: existsSync(${JSON.stringify(pendingPath)}), refreshCode }));
    process.exit(9);
  `);
  await writeFile(join(bundle, 'source-bundle.json'), JSON.stringify({ identity: 'retained',
    entrypoint, serverDir, serverComponent: 'happier-server-light', dbProvider: 'sqlite', env: {}, args: [] }));
  await writeFile(join(stackBaseDir, 'source-runtime', 'selected-server.json'), JSON.stringify({ entrypoint }));
  const envPath = join(stackBaseDir, 'env');
  await writeFile(envPath, `HAPPIER_STACK_REPO_DIR=${fakeRepo}\n`);
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const result = await runNodeCapture([fileURLToPath(new URL('../../run.mjs', import.meta.url)),
    '--runtime=source', '--reuse-source-runtime', '--no-dev-targets', '--no-daemon', '--no-ui', '--no-browser'], {
    env: { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root, repoDir: fakeRepo }),
      HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'), HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_ENV_FILE: envPath, HAPPIER_STACK_RUNTIME_STATE_PATH: join(stackBaseDir, 'stack.runtime.json'),
      HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light', HAPPIER_DB_PROVIDER: 'sqlite',
      HAPPIER_STACK_SERVER_PORT: String(port), HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
      HAPPIER_STACK_PRISMA_MIGRATE: '0', HAPPIER_STACK_AUTO_AUTH_SEED: '0',
      HAPPIER_STACK_MIGRATE_CREDENTIALS: '0', HAPPIER_STACK_TAILSCALE_SERVE: '0',
      HAPPIER_DEV_TARGET_EXECUTION: '1', CI: '1' },
  });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr + result.stdout, /exited before becoming ready/i);
  await assert.rejects(readFile(pendingPath), { code: 'ENOENT' });
  // Once startup cleanup retires the marker, live runtime membership is
  // advisory. Exercise the real dependency writer at that lifecycle seam.
  await writeFile(join(stackBaseDir, 'stack.runtime.json'), JSON.stringify({ stackName, ownerPid: process.pid }));
  const outcome = await withDependencyRefresh({ installDir: fakeRepo, force: true,
    env: { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.root,
      HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'), HAPPIER_STACK_ENV_FILE: '',
      HAPPIER_STACK_PM_CACHE_BASE_DIR: fixture.path('cache'), HAPPIER_STACK_REPO_DIR: fakeRepo } }, async () => {})
    .then(refreshed => ({ refreshed: refreshed.refreshed, stacksNeedingRestart: refreshed.stacksNeedingRestart }),
      error => ({ code: error.code }));
  assert.deepEqual({ atSpawn: JSON.parse(await readFile(observation, 'utf8')), afterStartup: outcome }, {
    atSpawn: { pending: true, refreshCode: null },
    afterStartup: { refreshed: true, stacksNeedingRestart: [stackName] },
  });
});

test('real source runner emits canonical supersession and exits before starting services', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-superseded-runner-' });
  const stackName = 'fixture-superseded-runner';
  const stackBaseDir = fixture.path(stackName);
  const successor = await beginPendingSourceStart({ stackBaseDir });
  t.after(() => successor.dispose());
  const envPath = fixture.path(stackName, 'env');
  await writeFile(envPath, '');
  const before = await readFile(fixture.path(stackName, 'source-runtime/start.pending.json'), 'utf8');
  const repoDir = fileURLToPath(new URL('../../../../../', import.meta.url));
  const result = await runNodeCapture([fileURLToPath(new URL('../../run.mjs', import.meta.url)),
    '--runtime=source', '--source-start-request-id=older-request'], {
    env: { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root, repoDir }),
      HAPPIER_STACK_STORAGE_DIR: fixture.root, HAPPIER_STACK_HOME_DIR: fixture.root,
      HAPPIER_STACK_STACK: stackName, HAPPIER_STACK_ENV_FILE: envPath },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.split('\n').includes(SOURCE_START_SUPERSEDED_MARKER));
  assert.equal(await readFile(fixture.path(stackName, 'source-runtime/start.pending.json'), 'utf8'), before);
  await assert.rejects(readFile(fixture.path(stackName, 'stack.runtime.json')), { code: 'ENOENT' });
});

test('a delegated process shares its parent start without superseding or retiring it', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-pending-source-delegated-', registerCleanup: false });
  const parent = await beginPendingSourceStart({ stackBaseDir: fixture.root });
  let successor;
  t.after(async () => { await parent.dispose(); await successor?.dispose(); await fixture.cleanup(); });
  await parent.retainPreparation(fixture.path('prepared'));
  const markerPath = fixture.path('source-runtime/start.pending.json');
  const markerBefore = JSON.parse(await readFile(markerPath, 'utf8'));
  const moduleUrl = new URL('./pending_source_start.mjs', import.meta.url).href;
  const delegated = await runNodeCapture(['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { beginPendingSourceStart } from ${JSON.stringify(moduleUrl)};
    const start = await beginPendingSourceStart({ stackBaseDir: ${JSON.stringify(fixture.root)},
      requestId: ${JSON.stringify(parent.requestId)} });
    try {
      assert.equal(start.requestId, ${JSON.stringify(parent.requestId)});
      await start.publish(async () => {});
    } finally { await start.dispose(); }
  `]);
  assert.equal(delegated.code, 0, delegated.stderr);
  assert.deepEqual(JSON.parse(await readFile(markerPath, 'utf8')), markerBefore,
    'delegated publication and cleanup retain the parent marker and preparation');
  await parent.publishPreparation(async () => writeFile(fixture.path('adopted'), 'yes'));
  assert.equal(parent.signal.aborted, false);
  successor = await beginPendingSourceStart({ stackBaseDir: fixture.root, requestId: 'next-parent', replacePending: true });
  await assert.rejects(beginPendingSourceStart({ stackBaseDir: fixture.root, requestId: parent.requestId }),
    { code: 'ESOURCESTARTSUPERSEDED' }, 'a stale delegated half cannot overwrite a genuine successor');
  await assert.rejects(parent.publish(async () => {}), { code: 'ESOURCESTARTSUPERSEDED' });
  await successor.publish(async () => {});
});

test('a newer reload preparation refuses, never cancels, a live activation of the previous reload', async (t) => {
  // 2026-11-17 agent-qa-usage-insights: reload 202's preparation superseded reload 201's
  // activation a minute after its replacement server began serving; the Stack had no server.
  const fixture = await createTempFixture(t, { prefix: 'hstack-pending-source-activation-', registerCleanup: false });
  const activation = await beginPendingSourceStart({ stackBaseDir: fixture.root, activation: true });
  const started = [];
  t.after(async () => {
    await activation.dispose();
    for (const start of started) await start.dispose();
    await fixture.cleanup();
  });
  const begin = async options => { const start = await beginPendingSourceStart(options); started.push(start); return start; };
  // Execution-host preparation (inherited request) and controller preparation (fresh request).
  await assert.rejects(begin({ stackBaseDir: fixture.root, requestId: 'next-reload', replacePending: true }),
    { code: 'ESOURCEACTIVATIONINPROGRESS' });
  await assert.rejects(begin({ stackBaseDir: fixture.root }), { code: 'ESOURCEACTIVATIONINPROGRESS' });
  assert.equal(activation.signal.aborted, false, 'the activating replacement keeps starting');
  await activation.publish(async () => {});
  const next = await begin({ stackBaseDir: fixture.root });
  await next.publish(async () => writeFile(fixture.path('next-published'), 'yes'));
  assert.equal(await readFile(fixture.path('next-published'), 'utf8'), 'yes');
  // An activation whose owner died retired nothing it still serves: preparation proceeds.
  await writeFile(fixture.path('source-runtime/start.pending.json'),
    JSON.stringify({ requestId: 'dead-activation', pid: 2 ** 22 + 7, phase: 'preparing', activation: true }));
  const afterDead = await begin({ stackBaseDir: fixture.root });
  await afterDead.publish(async () => {});
});

test('a delegated remote start replaces abandoned preparation and keeps its retry in the same request', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-pending-source-abandoned-', registerCleanup: false });
  const moduleUrl = new URL('./pending_source_start.mjs', import.meta.url).href;
  let current;
  let retry;
  t.after(async () => { await retry?.dispose(); await current?.dispose(); await fixture.cleanup(); });
  const abandoned = await runNodeCapture(['--input-type=module', '-e', `
    import { beginPendingSourceStart } from ${JSON.stringify(moduleUrl)};
    const start = await beginPendingSourceStart({ stackBaseDir: ${JSON.stringify(fixture.root)},
      requestId: 'previous-controller' });
    await start.setPhase({ phase: 'queued', component: 'server' });
    // Exiting the process without cleanup models a lost remote worker.
  `]);
  assert.equal(abandoned.code, 0, abandoned.stderr);
  current = await beginPendingSourceStart({ stackBaseDir: fixture.root, requestId: 'current-controller' });
  await current.retainPreparation(fixture.path('current-prepared'));
  retry = await beginPendingSourceStart({ stackBaseDir: fixture.root, requestId: current.requestId });
  await retry.publish(async () => writeFile(fixture.path('retry-published'), 'yes'));
  await retry.dispose();
  assert.equal(current.signal.aborted, false);
  assert.equal(JSON.parse(await readFile(fixture.path('source-runtime/start.pending.json'), 'utf8')).requestId,
    current.requestId, 'retry publication must retain the current owner claim');
  await assert.rejects(beginPendingSourceStart({ stackBaseDir: fixture.root, requestId: 'previous-controller' }),
    { code: 'ESOURCESTARTSUPERSEDED' }, 'an old worker must not overwrite a live successor');
  await current.publish(async () => writeFile(fixture.path('current-published'), 'yes'));
  assert.equal(await readFile(fixture.path('current-published'), 'utf8'), 'yes');
});

test('a same-request retry reclaims a dead child owner and preserves its pending preparations', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-pending-source-same-request-', registerCleanup: false });
  const moduleUrl = new URL('./pending_source_start.mjs', import.meta.url).href;
  const preparationDir = fixture.path('prepared');
  let retry;
  t.after(async () => { await retry?.dispose(); await fixture.cleanup(); });
  const abandoned = await runNodeCapture(['--input-type=module', '-e', `
    import { beginPendingSourceStart } from ${JSON.stringify(moduleUrl)};
    const start = await beginPendingSourceStart({ stackBaseDir: ${JSON.stringify(fixture.root)}, requestId: 'controller' });
    await start.retainPreparation(${JSON.stringify(preparationDir)});
    await start.setPhase({ phase: 'queued', component: 'server' });
    // The real child exits without disposing its pending start.
  `]);
  assert.equal(abandoned.code, 0, abandoned.stderr);
  assert.equal(await readPendingSourcePreparation({ stackBaseDir: fixture.root }), null,
    'a dead child cannot publish active preparation');
  retry = await beginPendingSourceStart({ stackBaseDir: fixture.root, requestId: 'controller' });
  const markerPath = fixture.path('source-runtime/start.pending.json');
  const marker = JSON.parse(await readFile(markerPath, 'utf8'));
  assert.equal(marker.pid, process.pid, 'the retry must own the marker with its live PID');
  assert.equal(marker.requestId, 'controller');
  assert.deepEqual(marker.preparationDirs, [preparationDir], 'completed preparations remain pinned for the same request');
  await retry.setPhase({ phase: 'building', component: 'server' });
  assert.deepEqual(await readPendingSourcePreparation({ stackBaseDir: fixture.root }), { phase: 'building', component: 'server' });
  await retry.publish(async () => writeFile(fixture.path('selected'), 'retry'));
  assert.equal(await readFile(fixture.path('selected'), 'utf8'), 'retry');
  await assert.rejects(readFile(markerPath), { code: 'ENOENT' }, 'successful retry removes its marker');
});

test('a delegated start cannot replace a marker when its owner liveness is inconclusive', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-pending-source-unknown-', registerCleanup: false });
  const owner = await beginPendingSourceStart({ stackBaseDir: fixture.root });
  t.after(async () => { await owner.dispose(); await fixture.cleanup(); });
  const markerPath = fixture.path('source-runtime/start.pending.json');
  const marker = { requestId: owner.requestId, pid: 12345, phase: 'queued' };
  await writeFile(markerPath, JSON.stringify(marker));
  const realKill = process.kill.bind(process);
  // The OS signal probe is the external boundary; keep claim/lock logic real.
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid === marker.pid) throw Object.assign(new Error('probe unavailable'), { code: 'EIO' });
    return realKill(pid, signal);
  });
  await assert.rejects(beginPendingSourceStart({ stackBaseDir: fixture.root, requestId: 'contender' }),
    { code: 'ESOURCESTARTSUPERSEDED' });
  await assert.rejects(beginPendingSourceStart({ stackBaseDir: fixture.root, requestId: owner.requestId }),
    { code: 'ESOURCESTARTSUPERSEDED' }, 'same-request delegation also requires conclusive live custody');
  assert.deepEqual(JSON.parse(await readFile(markerPath, 'utf8')), marker);
});

test('a newer process cancels only its stack pending start and prevents stale publication', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-pending-source-start-', registerCleanup: false });
  const first = await beginPendingSourceStart({ stackBaseDir: fixture.path('same-stack') });
  const other = await beginPendingSourceStart({ stackBaseDir: fixture.path('other-stack') });
  const lockPath = fixture.path('shared-bundle.lock');
  let releaseBuild;
  let buildEntered;
  const buildReady = new Promise(resolve => { buildEntered = resolve; });
  const buildHeld = new Promise(resolve => { releaseBuild = resolve; });
  const build = withJsonOwnerFileLock(async () => { buildEntered(); await buildHeld; }, { lockPath });
  await buildReady;
  let waiterEntered;
  const waiterReady = new Promise(resolve => { waiterEntered = resolve; });
  const waiting = withJsonOwnerFileLock(async () => 'acquired', {
    lockPath, signal: first.signal, onWait: waiterEntered,
  }).then(value => value, error => error.name);
  t.after(async () => {
    releaseBuild();
    await Promise.allSettled([build, waiting]);
    await first.dispose();
    await other.dispose();
    await fixture.cleanup();
  });
  await waiterReady;
  const moduleUrl = new URL('./pending_source_start.mjs', import.meta.url).href;
  const replacement = await runNodeCapture(['--input-type=module', '-e', `
    import { beginPendingSourceStart } from ${JSON.stringify(moduleUrl)};
    const start = await beginPendingSourceStart({ stackBaseDir: ${JSON.stringify(fixture.path('same-stack'))} });
    await start.publish(async () => {});
    await start.dispose();
  `]);
  assert.equal(replacement.code, 0, replacement.stderr);
  const abortObserved = first.signal.aborted || await Promise.race([
    new Promise(resolve => first.signal.addEventListener('abort', () => resolve(true), { once: true })),
    delay(1_000).then(() => false),
  ]);
  assert.equal(abortObserved, true, 'the earlier stack start must self-cancel');
  assert.equal(await waiting, 'AbortError', 'the superseded start leaves its pre-build wait');
  assert.equal(JSON.parse(await readFile(lockPath, 'utf8')).pid, process.pid, 'the shared builder keeps ownership');
  assert.equal(other.signal.aborted, false, 'a different stack remains pending');
  let stalePublished = false;
  await assert.rejects(first.publish(async () => { stalePublished = true; }), { code: 'ESOURCESTARTSUPERSEDED' });
  await assert.rejects(first.publishPreparation(async () => { stalePublished = true; }), { code: 'ESOURCESTARTSUPERSEDED' });
  await assert.rejects(first.setPhase({ phase: 'building', component: 'daemon' }), { code: 'ESOURCESTARTSUPERSEDED' });
  assert.equal(stalePublished, false);
  await other.retainPreparation(fixture.path('other-preparation'));
  await other.setPhase({ phase: 'building', component: 'server' }, 'server-host');
  await other.setPhase({ phase: 'queued', component: 'daemon' }, 'daemon-host');
  await other.publishPreparation(async () => writeFile(fixture.path('other-prepared'), 'ready'));
  await other.retainPreparation(fixture.path('other-ui'));
  const retained = JSON.parse(await readFile(fixture.path('other-stack/source-runtime/start.pending.json'), 'utf8'));
  assert.deepEqual(retained.preparationDirs, [fixture.path('other-preparation'), fixture.path('other-ui')]);
  assert.deepEqual(retained.targets, { 'server-host': { phase: 'building', component: 'server' },
    'daemon-host': { phase: 'queued', component: 'daemon' } });
  assert.equal(retained.preparationDir, fixture.path('other-preparation'),
    'older loaded retainers keep the primary reload graph while a web product is pinned separately');
  await other.publish(async () => writeFile(fixture.path('other-published'), 'yes'));
  assert.equal(await readFile(fixture.path('other-published'), 'utf8'), 'yes');
});

test('completed starts stop observing successors and old cleanup preserves the current pending start', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-pending-source-start-retire-', registerCleanup: false });
  const first = await beginPendingSourceStart({ stackBaseDir: fixture.root });
  await first.publish(async () => {});
  const second = await beginPendingSourceStart({ stackBaseDir: fixture.root });
  t.after(async () => { await first.dispose(); await second.dispose(); await fixture.cleanup(); });
  await first.dispose();
  await second.publish(async () => writeFile(fixture.path('current-published'), 'yes'));
  assert.equal(first.signal.aborted, false, 'an active start must not be cancelled');
  assert.equal(await readFile(fixture.path('current-published'), 'utf8'), 'yes');
});

test('publication checks the marker even before a supersession event is observed', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-pending-source-start-publish-', registerCleanup: false });
  const first = await beginPendingSourceStart({ stackBaseDir: fixture.root });
  const current = await beginPendingSourceStart({ stackBaseDir: fixture.root });
  t.after(async () => { await first.dispose(); await current.dispose(); await fixture.cleanup(); });
  let published = false;
  await assert.rejects(first.publish(async () => { published = true; }), { code: 'ESOURCESTARTSUPERSEDED' });
  assert.equal(published, false);
  await first.dispose();
  await current.publish(async () => writeFile(fixture.path('selected'), 'current'));
  assert.equal(await readFile(fixture.path('selected'), 'utf8'), 'current');
});


test('source reload stays queued on dirty install inputs and selects after the cut is clean', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-reload-pnpm-wait-' });
  const repoDir = fixture.path('repo');
  const stackBaseDir = fixture.path('stack');
  await mkdir(join(repoDir, 'apps/stack/scripts'), { recursive: true });
  await writeFile(join(repoDir, 'apps/stack/scripts/stack.mjs'), 'export {};');
  const lockfile = join(repoDir, 'pnpm-lock.yaml');
  const basis = 'lockfileVersion: 9.0\n';
  await writeFile(lockfile, basis);
  await writeFile(join(repoDir, 'pnpm-workspace.yaml'), 'packages: []\n');
  const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { stdio: 'pipe' });
  git('init', '--quiet');
  git('add', '-A');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'cut');
  await writeFile(lockfile, `${basis}importers: {}\n`);
  const queued = Promise.withResolvers();
  const phases = [];
  const reloading = prepareSourceRuntimeReload({ stackName: 'waiting', stackBaseDir, repoDir,
    args: ['--rev=HEAD', '--no-dev-targets', '--no-daemon', '--no-ui', '--server-url=http://127.0.0.1:1'],
    env: { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root }),
      HAPPIER_STACK_SOURCE_TREES: '0', HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light' },
    onPhase: phase => { phases.push(phase.phase); if (phase.phase === 'queued') queued.resolve(); },
  });
  try {
    await Promise.race([queued.promise, reloading.then(() => assert.fail('reload selected while the lockfile was dirty'))]);
    assert.equal(phases.includes('prepared'), false);
    assert.equal((await readPendingSourcePreparation({ stackBaseDir })).phase, 'queued');
  } finally { await writeFile(lockfile, basis); }
  await reloading;
  assert.equal(phases.includes('prepared'), true);
  assert.equal(JSON.parse(await readFile(join(stackBaseDir, 'source-runtime/reload.json'), 'utf8')).status, 'ready');
});


test('terminal stop revokes a queued source reload through its pending request', async t => {
  const fixture = await createTempFixture(t);
  const start = await beginPendingSourceStart({ stackBaseDir: fixture.root, repoDir: fixture.root });
  t.after(() => start.dispose());
  await start.setPhase({ phase: 'queued' });
  await releasePendingSourceSelection({ stackBaseDir: fixture.root });
  assert.equal(await readPendingSourcePreparation({ stackBaseDir: fixture.root }), null);
  if (!start.signal.aborted) await new Promise(resolve => start.signal.addEventListener('abort', resolve, { once: true }));
  assert.equal(start.signal.reason.code, 'ESOURCESTARTSUPERSEDED');
});

// SYSTEMIC-1115 2026-12-23 05:19Z: launcher B recorded its rollback and retired
// foreground launcher A's ready child; A then restored B's record over B's selection.
test('a foreground restart releases its rollback at readiness and its later exit never rolls back a successor', async t => {
  const fixture = await createTempFixture(t);
  const stackBaseDir = fixture.root;
  const sourceRoot = join(stackBaseDir, 'source-runtime');
  const rollbackPath = join(sourceRoot, 'rollback.json');
  const selectServer = entrypoint => writeFile(join(sourceRoot, 'selected-server.json'), JSON.stringify({ entrypoint }));
  const selectedServer = async () => JSON.parse(await readFile(join(sourceRoot, 'selected-server.json'), 'utf8')).entrypoint;
  const a = await beginPendingSourceStart({ stackBaseDir, repoDir: fixture.root });
  t.after(() => a.dispose());
  await selectServer('incumbent');
  await registerSourceRestartRunner({ stackBaseDir, requestId: a.requestId, runnerPid: 4242, settlesRollback: true });
  await a.publishPreparation(() => recordSourceSelectionRollback({ stackBaseDir }));
  await a.publishSelection(() => selectServer('a'));
  // A child exit before readiness is a failed replacement: the incumbent comes back.
  assert.equal(await isSourceRestartAwaitingReadiness({ stackBaseDir, requestId: a.requestId }), true);

  await completeSourceRestart({ stackBaseDir, runnerPid: 4242 });
  assert.equal(existsSync(rollbackPath), false, 'a ready foreground replacement releases its incumbent pin');
  assert.equal(await isSourceRestartAwaitingReadiness({ stackBaseDir, requestId: a.requestId }), false);

  const b = await beginPendingSourceStart({ stackBaseDir, repoDir: fixture.root });
  t.after(() => b.dispose());
  await b.publishPreparation(() => recordSourceSelectionRollback({ stackBaseDir }));
  await b.publishSelection(() => selectServer('b'));
  // B now retires A's child. A's controller consults the same marker and must not restore.
  assert.equal(await isSourceRestartAwaitingReadiness({ stackBaseDir, requestId: a.requestId }), false);
  assert.equal(await selectedServer(), 'b');
  assert.equal(JSON.parse(await readFile(rollbackPath, 'utf8')).selections.server.entrypoint, 'a', 'B keeps its own pin');
});

test('a background restart keeps its rollback through Expo readiness for its controller\'s full readiness decision', async t => {
  const fixture = await createTempFixture(t);
  const stackBaseDir = fixture.root;
  const start = await beginPendingSourceStart({ stackBaseDir, repoDir: fixture.root });
  t.after(() => start.dispose());
  await mkdir(join(stackBaseDir, 'source-runtime'), { recursive: true });
  await writeFile(join(stackBaseDir, 'source-runtime', 'selected-server.json'), JSON.stringify({ entrypoint: 'incumbent' }));
  await registerSourceRestartRunner({ stackBaseDir, requestId: start.requestId, runnerPid: 4343 });
  await start.publishPreparation(() => recordSourceSelectionRollback({ stackBaseDir }));
  await completeSourceRestart({ stackBaseDir, runnerPid: 4343 });
  assert.equal(existsSync(join(stackBaseDir, 'source-runtime', 'rollback.json')), true);
});
