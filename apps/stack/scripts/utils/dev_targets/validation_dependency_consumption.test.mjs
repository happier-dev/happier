// @happier-test-preparation source
import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import {
  assertDependenciesReady,
  resolveDependencyRefreshLockPath,
  withDependencyConsumption,
  withDependencyRefresh,
  withDependencyRefreshLock,
} from '../proc/dependency_refresh.mjs';
import { inspectUiPostinstallOutputs } from '../proc/ui_postinstall.mjs';
import { prepareRemoteValidationWorkspace } from './remote_validation_preparation.mjs';

test('validation preparation waits for an active dependency refresh before loading its build owner', async t => {
  const fixture = await createTempFixture(t, { prefix: 'validation-dependency-consumption-' });
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true, workspaces: ['apps/*'] }));
  await writeFile(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  for (const app of ['ui', 'cli', 'server']) {
    await mkdir(fixture.path('apps', app), { recursive: true });
    await writeFile(fixture.path('apps', app, 'package.json'), JSON.stringify({ name: `@fixture/${app}` }));
  }
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.root };
  let releaseWriter, writerStarted;
  const held = new Promise(resolve => { releaseWriter = resolve; });
  const started = new Promise(resolve => { writerStarted = resolve; });
  const writer = withDependencyRefreshLock({ installDir: fixture.root, env }, async () => {
    writerStarted();
    await held;
  });
  await started;
  let settled = false;
  const preparation = prepareRemoteValidationWorkspace({ repoDir: fixture.root,
    componentRelativeDir: 'apps/server', validationKind: 'runtime', env });
  preparation.then(() => { settled = true; }, () => { settled = true; });
  try {
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(settled, false, 'preparation must wait while the installed tree is being refreshed');
  } finally {
    releaseWriter();
    await writer;
    await preparation;
  }
});

test('UI readiness can abort behind a draining writer while inspection still waits for complete outputs', async t => {
  const fixture = await createTempFixture(t, { prefix: 'ui-dependency-consumption-' });
  const ui = fixture.path('apps/ui');
  const manifest = fixture.path('apps/ui/package.json');
  const uiPackage = { name: '@happier-dev/app', scripts: { 'postinstall:real': 'fixture' } };
  await mkdir(fixture.path('apps/ui/tools'), { recursive: true });
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true, workspaces: ['apps/*'] }));
  await writeFile(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  await writeFile(fixture.path('pnpm-lock.yaml'), '# installed inputs\n');
  await writeFile(manifest, JSON.stringify(uiPackage));
  await copyFile(new URL('../../../../ui/tools/resolveUiPostinstallTasks.mjs', import.meta.url),
    fixture.path('apps/ui/tools/resolveUiPostinstallTasks.mjs'));
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.root, HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS: '0',
    HAPPIER_DEV_TARGET_EXECUTION: '', HAPPIER_STACK_SKIP_REFRESH_DEPS: '', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '' };
  const options = { installDir: fixture.root, env };
  await withDependencyRefresh(options, async () => mkdir(fixture.path('node_modules')));
  const lockPath = resolveDependencyRefreshLockPath(fixture.root, env);
  const earlierReaderStarted = Promise.withResolvers();
  const releaseEarlierReader = Promise.withResolvers();
  const earlierReader = withDependencyConsumption(options, async () => {
    earlierReaderStarted.resolve();
    await releaseEarlierReader.promise;
  });
  await earlierReaderStarted.promise;

  const draining = Promise.withResolvers();
  let waiting = Promise.withResolvers();
  const write = process.stderr.write;
  t.mock.method(process.stderr, 'write', function (chunk, ...args) {
    const message = String(chunk);
    if (message.includes(lockPath) && message.includes('dependency consumers lock')) draining.resolve();
    if (message.includes(lockPath) && message.includes('dependency refresh lock')) waiting.resolve();
    return write.call(this, chunk, ...args);
  });
  const output = fixture.path('node_modules/react-native-enriched-markdown/lib/module/web');
  const streamingFile = join(output, 'streamingReveal.js');
  const writer = withDependencyRefreshLock(options, async () => {
    await mkdir(output, { recursive: true });
    await writeFile(streamingFile, 'export {};');
  });
  let readiness, inspection;
  try {
    await Promise.race([draining.promise, writer.then(() => assert.fail('writer did not drain the existing reader'))]);
    const cancellation = new AbortController();
    const cancellationReason = new Error('cancel UI readiness while waiting');
    let installedReady = false;
    readiness = assertDependenciesReady({ ...options, componentDir: ui, signal: cancellation.signal,
      onInstalledDependenciesReady: () => { installedReady = true; } })
      .then(() => null, error => error);
    await Promise.race([waiting.promise, readiness.then(() => assert.fail('readiness did not wait for the UI reader'))]);
    assert.equal(installedReady, true, 'the canceled wait must be after installed dependency readiness');
    cancellation.abort(cancellationReason);
    // Let a broken cancellation settle during cleanup rather than deadlocking the suite.
    const outcome = await Promise.race([readiness, delay(2_000, 'writer still draining', { ref: false })]);
    assert.equal(outcome, cancellationReason, 'readiness must reject with the caller’s reason before the writer can proceed');

    waiting = Promise.withResolvers();
    inspection = inspectUiPostinstallOutputs(ui, fixture.root, { env });
    await Promise.race([waiting.promise, inspection.then(() => assert.fail('inspection read the partially installed tree'))]);
    // A source edit can add requirements while this genuine reader is queued.
    await writeFile(manifest, JSON.stringify({ ...uiPackage,
      happier: { installFreshnessInputs: ['tools/resolveUiPostinstallTasks.mjs'] } }));
  } finally {
    releaseEarlierReader.resolve();
    await earlierReader;
    await writer;
    await readiness;
    await inspection;
  }
  const failures = await inspection;
  assert.ok(failures.length > 0, 'inspection must use the authored freshness inputs present after admission');
  assert.equal(failures.includes(streamingFile), false, 'inspection must observe the completed streaming output');
});
