// @happier-test-preparation source
import assert from 'node:assert/strict';
import { copyFile, lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { withWorkspaceBundleLock, WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE } from '../../../../../packages/cli-common/workspaceBundleLock.mjs';
import { runWorkspaceBuildAdmission, withWorkspaceBuildResources } from './workspace_build_admission.mjs';
import { resolveDependencyRefreshLockPath, withDependencyRefreshLock } from './dependency_refresh.mjs';
import * as dependencies from './dependency_refresh.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveCommandWorkspaceLocks, resolveRemoteCommandPolicy } from '../dev_targets/remote_commands.mjs';
import { spawnTestProcess } from '../../testkit/core/spawn_test_process.mjs';
import { buildNativeAdmissionFixtureEnv, installNativeAdmissionFixture } from '../../testkit/core/native_admission_fixture.mjs';
import { join } from 'node:path';
import { ensureWebUiDependencies } from '../../build/build_web_artifact.mjs';
import { once } from 'node:events';

async function dependencyReadScopeFixture(t) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-read-scope-' });
  const env = { ...buildNativeAdmissionFixtureEnv(), HAPPIER_STACK_HOME_DIR: fixture.root,
    HAPPIER_DEV_TARGET_EXECUTION: '', HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0' };
  delete env.HAPPIER_BUILD_DEPENDENCY_CUSTODY;
  await mkdir(fixture.path('node_modules'));
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true }));
  await writeFile(fixture.path('pnpm-lock.yaml'), '# installed A\n');
  return { fixture, env };
}

test('warm readiness callbacks perform zero dependency writer work', async t => {
  const { fixture, env } = await dependencyReadScopeFixture(t);
  await dependencies.withDependencyRefresh({ installDir: fixture.root, env }, async () => {});
  const lockPath = dependencies.resolveDependencyRefreshLockPath(fixture.root, env);
  const link = fs.linkSync;
  let acquisitions = 0, callbacks = 0, installations = 0;
  fs.linkSync = (source, destination) => {
    if (destination === lockPath) acquisitions++;
    return link(source, destination);
  };
  syncBuiltinESMExports();
  try {
    const options = { installDir: fixture.root, env, onDependenciesReady: async () => { callbacks++; } };
    await dependencies.withDependencyRefresh(options, async () => { installations++; });
    await dependencies.adoptDependencyInstallation(options);
  } finally { fs.linkSync = link; syncBuiltinESMExports(); }
  assert.equal(callbacks, 2);
  assert.equal(installations, 0);
  assert.equal(acquisitions, 0, 'readiness inspection does not request mutation custody');
});

test('dependency readiness observes zero waits for a writer that has not begun mutation', async t => {
  const { fixture, env } = await dependencyReadScopeFixture(t);
  await dependencies.withDependencyRefresh({ installDir: fixture.root, env }, async () => {});
  const start = Promise.withResolvers();
  const cancellation = new AbortController();
  let waits = 0;
  const read = (async () => {
    await start.promise;
    await dependencies.waitForDependencyRefresh({ installDir: fixture.root, signal: cancellation.signal,
      env: { ...env, HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS: '0' } })
      .catch(error => { if (!cancellation.signal.aborted) throw error; });
  })();
  const write = process.stderr.write;
  process.stderr.write = function (chunk, ...args) {
    if (String(chunk).includes('dependency refresh lock')) {
      waits++; cancellation.abort(new Error('readiness waited for an unmutated gate'));
    }
    return write.call(this, chunk, ...args);
  };
  try {
    await dependencies.withDependencyRefreshLock({ installDir: fixture.root, env }, async () => {
      start.resolve(); await read;
    });
  } finally { process.stderr.write = write; }
  assert.equal(waits, 0);
});

test('warm refresh preserves cancellation before readiness and before successful completion', async t => {
  const { fixture, env } = await dependencyReadScopeFixture(t);
  await dependencies.withDependencyRefresh({ installDir: fixture.root, env }, async () => {});
  let callbacks = 0;
  const cancelled = new AbortController();
  const reason = new Error('fixture readiness cancelled');
  cancelled.abort(reason);
  await assert.rejects(dependencies.withDependencyRefresh({ installDir: fixture.root, env,
    signal: cancelled.signal, onDependenciesReady: async () => { callbacks++; } }, async () => {}), error => error === reason);
  assert.equal(callbacks, 0);
  const during = new AbortController();
  await assert.rejects(dependencies.withDependencyRefresh({ installDir: fixture.root, env,
    signal: during.signal, onDependenciesReady: async () => { callbacks++; during.abort(reason); } }, async () => {}), error => error === reason);
  assert.equal(callbacks, 1);
});

test('dependency readiness waits for real marked mutation and reads only completed installed bytes', async t => {
  const { fixture, env } = await dependencyReadScopeFixture(t);
  await dependencies.withDependencyRefresh({ installDir: fixture.root, env }, async () => {});
  const output = fixture.path('node_modules', 'installed-output');
  const start = Promise.withResolvers(), leave = Promise.withResolvers();
  let waits = 0, observations = 0;
  const reader = (async () => {
    await start.promise;
    await dependencies.waitForDependencyRefresh({ installDir: fixture.root,
      env: { ...env, HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS: '0' } });
    observations++;
    assert.equal(await readFile(output, 'utf8'), 'complete');
  })();
  const write = process.stderr.write;
  process.stderr.write = function (chunk, ...args) {
    if (String(chunk).includes('dependency refresh lock')) { waits++; leave.resolve(); }
    return write.call(this, chunk, ...args);
  };
  try {
    await dependencies.withDependencyRefreshLock({ installDir: fixture.root, env }, async () => {
      await dependencies.markDependencyMutation({ installDir: fixture.root, env });
      await writeFile(output, 'partial');
      start.resolve(); await leave.promise;
      assert.equal(observations, 0);
      await writeFile(output, 'complete');
    });
    await reader;
  } finally { process.stderr.write = write; }
  assert.equal(waits, 1);
  assert.equal(observations, 1);
});

test('predecessor Yarn readiness waits for its unmarked installation writer', async t => {
  const { fixture, env } = await dependencyReadScopeFixture(t);
  // ../0.2 at 7a014178: dependency_refresh.mjs:210-263 takes this owner-file
  // gate for installation but publishes neither a mutation generation nor a
  // marker until installation finishes. Preserve that observed cold state.
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true, packageManager: 'yarn@1.22.22' }));
  const output = fixture.path('node_modules', 'installed-output');
  const start = Promise.withResolvers(), waiting = Promise.withResolvers();
  let waits = 0, observations = 0;
  const reader = (async () => {
    await start.promise;
    await dependencies.waitForDependencyRefresh({ installDir: fixture.root,
      env: { ...env, HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS: '0' } });
    observations++;
    return await readFile(output, 'utf8');
  })();
  const write = process.stderr.write;
  process.stderr.write = function (chunk, ...args) {
    if (String(chunk).includes('dependency refresh lock')) { waits++; waiting.resolve('waiting'); }
    return write.call(this, chunk, ...args);
  };
  try {
    await dependencies.withDependencyRefreshLock({ installDir: fixture.root, env }, async () => {
      await writeFile(output, 'partial');
      start.resolve();
      assert.equal(await Promise.race([waiting.promise, reader.then(() => 'completed')]), 'waiting');
      assert.equal(observations, 0);
      await writeFile(output, 'complete');
    });
    assert.equal(await reader, 'complete');
  } finally { process.stderr.write = write; }
  assert.equal(waits, 1);
  assert.equal(observations, 1);
});

test('web export mutates under exclusion only for changed canonical postinstall inputs or outputs', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-web-read-scope-' });
  await installNativeAdmissionFixture({ root: fixture.root });
  const root = fixture.path('native-owner');
  const uiDir = join(root, 'apps', 'ui');
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  for (const name of ['ui', 'cli', 'server']) {
    await mkdir(join(root, 'apps', name), { recursive: true });
    await writeFile(join(root, 'apps', name, 'package.json'), '{}');
  }
  await writeFile(join(uiDir, 'package.json'), JSON.stringify({ private: true, name: '@happier-dev/app',
    happier: { installFreshnessInputs: ['tools/atmosphere'] },
    scripts: { 'postinstall:real': 'node postinstall.mjs' } }));
  await mkdir(join(uiDir, 'tools/atmosphere'), { recursive: true });
  await copyFile(new URL('../../../../ui/tools/resolveUiPostinstallTasks.mjs', import.meta.url),
    join(uiDir, 'tools/resolveUiPostinstallTasks.mjs'));
  const sourceInput = join(uiDir, 'tools/atmosphere/input.js');
  await writeFile(sourceInput, 'first input');
  const output = join(root, 'node_modules/react-native-enriched-markdown/lib/module/web/streamingReveal.js');
  const observed = join(root, 'postinstall-observation.json');
  const refreshOwner = new URL('./dependency_refresh.mjs', import.meta.url).href;
  await writeFile(join(root, 'postinstall.mjs'), `
    import { readFile, mkdir, writeFile } from 'node:fs/promises';
    import { dirname } from 'node:path';
    import { readDependencyPublicationState, withDependencyConsumption } from ${JSON.stringify(refreshOwner)};
    const prior = await readFile(${JSON.stringify(observed)}, 'utf8').then(JSON.parse).catch(() => ({ writes: 0 }));
    const state = await readDependencyPublicationState({ installDir: process.cwd(), env: process.env });
    let consumerEntries = 0;
    await withDependencyConsumption({ installDir: process.cwd(), wait: false,
      env: { ...process.env, HAPPIER_BUILD_DEPENDENCY_CUSTODY: '' } }, () => { consumerEntries++; })
      .catch(error => { if (error.code !== 'EJSONOWNERFILELOCKBUSY') throw error; });
    await mkdir(dirname(${JSON.stringify(output)}), { recursive: true });
    await writeFile(${JSON.stringify(output)}, 'complete output');
    await writeFile(${JSON.stringify(observed)}, JSON.stringify({ writes: prior.writes + 1,
      writerActive: state.writerActive, consumerEntries }));
  `);
  // Only the package-manager executable is replaced. The real web entry,
  // dependency owner, task selector, freshness digests and locks all execute.
  await writeFile(join(root, '.fixture-pnpm/bin/pnpm'), `#!${process.execPath}
if (process.argv.includes('--version')) { console.log(${JSON.stringify(/^pnpm@([^+]+)/u.exec(manifest.packageManager)[1])}); process.exit(0); }
if (!process.argv.includes('postinstall:real')) process.exit(97);
require('node:child_process').execFileSync(process.execPath, [${JSON.stringify(join(root, 'postinstall.mjs'))}], { stdio: 'inherit' });
`);
  const env = { ...buildNativeAdmissionFixtureEnv(), HAPPIER_STACK_HOME_DIR: fixture.root,
    HAPPIER_DEV_TARGET_EXECUTION: '', HAPPIER_UI_VENDOR_WEB_ASSETS: '0',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0',
    PATH: `${join(root, '.fixture-pnpm/bin')}:${process.env.PATH}` };
  await dependencies.withDependencyRefresh({ installDir: root, env }, async () => {});
  await ensureWebUiDependencies({ uiDir, env });
  assert.deepEqual(JSON.parse(await readFile(observed, 'utf8')), { writes: 1, writerActive: true, consumerEntries: 0 });
  const publication = await dependencies.readDependencyPublicationState({ installDir: root, env });
  await ensureWebUiDependencies({ uiDir, env });
  assert.equal(JSON.parse(await readFile(observed, 'utf8')).writes, 1, 'unchanged web preparation performs no write');
  assert.deepEqual(await dependencies.readDependencyPublicationState({ installDir: root, env }), publication);
  await writeFile(sourceInput, 'changed full-postinstall source input');
  await ensureWebUiDependencies({ uiDir, env });
  assert.deepEqual(JSON.parse(await readFile(observed, 'utf8')), { writes: 2, writerActive: true, consumerEntries: 0 });
  await unlink(output);
  await ensureWebUiDependencies({ uiDir, env });
  assert.deepEqual(JSON.parse(await readFile(observed, 'utf8')), { writes: 3, writerActive: true, consumerEntries: 0 },
    'a matching input record cannot hide a missing required output');
});

test('unchanged input refresh performs zero writer work or waits behind a writer draining local readers', async t => {
  const { fixture, env } = await dependencyReadScopeFixture(t);
  await dependencies.withDependencyRefresh({ installDir: fixture.root, env }, async () => {});
  const lockPath = dependencies.resolveDependencyRefreshLockPath(fixture.root, env);
  const consuming = Promise.withResolvers(), release = Promise.withResolvers(), acquired = Promise.withResolvers();
  const reader = dependencies.withDependencyConsumption({ installDir: fixture.root, env }, async () => {
    consuming.resolve(); await release.promise;
  });
  await consuming.promise;
  const link = fs.linkSync;
  fs.linkSync = (source, destination) => {
    const result = link(source, destination);
    if (destination === lockPath) acquired.resolve();
    return result;
  };
  syncBuiltinESMExports();
  const writer = dependencies.withDependencyRefreshLock({ installDir: fixture.root, env }, async () => {});
  await acquired.promise;
  let writerAcquisitions = 0, installs = 0, waits = 0;
  const cancellation = new AbortController();
  const write = process.stderr.write;
  process.stderr.write = function (chunk, ...args) {
    if (String(chunk).includes(lockPath) && String(chunk).includes('dependency refresh lock')) {
      waits++;
      cancellation.abort(new Error('unchanged refresh requested a dependency wait'));
    }
    return write.call(this, chunk, ...args);
  };
  fs.linkSync = (source, destination) => {
    if (destination === lockPath) writerAcquisitions++;
    return link(source, destination);
  };
  syncBuiltinESMExports();
  try {
    await dependencies.withDependencyRefresh({ installDir: fixture.root, signal: cancellation.signal,
      env: { ...env, HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS: '0' } }, async () => { installs++; })
      .catch(error => { if (!cancellation.signal.aborted) throw error; });
  } finally {
    process.stderr.write = write;
    fs.linkSync = link; syncBuiltinESMExports();
    release.resolve(); await reader; await writer;
  }
  assert.equal(waits, 0, 'unchanged canonical inputs do not wait for an unmutated writer gate');
  assert.equal(writerAcquisitions, 0);
  assert.equal(installs, 0);
});

test('a changed input refresh waits for a live local consumer and installs exactly once after it leaves', async t => {
  const { fixture, env } = await dependencyReadScopeFixture(t);
  await dependencies.withDependencyRefresh({ installDir: fixture.root, env }, async () => {});
  const lockPath = dependencies.resolveDependencyRefreshLockPath(fixture.root, env);
  const consuming = Promise.withResolvers(), release = Promise.withResolvers(), waiting = Promise.withResolvers(), start = Promise.withResolvers();
  let installs = 0;
  const writer = (async () => {
    await start.promise;
    await dependencies.withDependencyRefresh({ installDir: fixture.root,
      env: { ...env, HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS: '0' } }, async () => { installs++; });
  })();
  const reader = dependencies.withDependencyConsumption({ installDir: fixture.root, env }, async () => {
    consuming.resolve(); await release.promise;
  });
  await consuming.promise;
  await writeFile(fixture.path('pnpm-lock.yaml'), '# changed input\n');
  const write = process.stderr.write;
  process.stderr.write = function (chunk, ...args) {
    if (String(chunk).includes(lockPath) && String(chunk).includes('dependency consumers lock')) waiting.resolve('waiting');
    return write.call(this, chunk, ...args);
  };
  try {
    start.resolve();
    assert.equal(await Promise.race([waiting.promise, writer.then(() => 'completed')]), 'waiting');
    assert.equal(installs, 0, 'a writer may not mutate beneath a live local consumer');
  } finally {
    process.stderr.write = write;
    release.resolve(); await reader; await writer;
  }
  assert.equal(installs, 1);
});
// Ordinary commands can release custody after an explicit import. Finite tests
// have a separate contract because they resolve imports throughout the run.
test('an idle ordinary payload retains zero dependency readers after its dependency read finishes', async t => {
  const { fixture, env } = await dependencyReadScopeFixture(t);
  const dependency = fixture.path('node_modules', 'initial-load.cjs');
  const lateDependency = fixture.path('node_modules', 'late-load.cjs');
  await writeFile(dependency, 'module.exports = "complete";');
  await writeFile(lateDependency, 'module.exports = "late";');
  const locks = resolveCommandWorkspaceLocks(resolveRemoteCommandPolicy(['node', 'load.mjs'],
    { repoRoot: fixture.root }), fixture.root, env);
  const loaded = Promise.withResolvers(), finish = Promise.withResolvers();
  const payload = withWorkspaceBuildResources({ locks, env, signal: t.signal }, async () => {
    const result = await dependencies.withDependencyConsumption({ installDir: fixture.root, env },
      async () => (await import(pathToFileURL(dependency).href)).default);
    loaded.resolve(result);
    await finish.promise;
    return await import(pathToFileURL(lateDependency).href);
  });
  const outcome = payload.then(result => ({ result }), error => ({ error }));
  assert.equal(await loaded.promise, 'complete');
  let writers = 0;
  try {
    const readers = await fs.promises.readdir(`${dependencies.resolveDependencyRefreshLockPath(fixture.root, env)}.readers`)
      .catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    await withDependencyRefreshLock({ installDir: fixture.root, env, wait: false }, async () => {
      writers++;
      await unlink(lateDependency);
    }).catch(error => { if (error.code !== 'EJSONOWNERFILELOCKBUSY') throw error; });
    assert.equal(readers.length, 0, 'the completed dependency import must not retain custody for an idle payload');
    assert.equal(writers, 1);
  } finally {
    finish.resolve();
    await outcome;
  }
  const { error } = await outcome;
  assert.equal(error?.code, 'ERR_MODULE_NOT_FOUND', 'late-load failures propagate to the requester');
  assert.match(error.message, /late-load\.cjs/);
});

test('a refresh cannot remove a dependency during an explicit actual-import scope', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-refresh-consumption-' });
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.root,
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0' };
  await mkdir(fixture.path('node_modules'));
  await writeFile(fixture.path('package.json'), '{"private":true}');
  const dependency = fixture.path('node_modules', 'late-load.cjs');
  await writeFile(dependency, 'module.exports = "old-complete";');
  const consuming = Promise.withResolvers(), resumeLoad = Promise.withResolvers();
  const reader = dependencies.withDependencyConsumption({ installDir: fixture.root, env, signal: t.signal }, async () => {
    consuming.resolve();
    await resumeLoad.promise;
    return (await import(pathToFileURL(dependency).href)).default;
  });
  await consuming.promise;
  try {
    // A missing lease exposes the half-install window at a real module load.
    await withDependencyRefreshLock({ installDir: fixture.root, env, wait: false }, async () => {
      await unlink(dependency);
    }).catch(error => {
      if (error.code !== 'EJSONOWNERFILELOCKBUSY') throw error;
    });
  } finally { resumeLoad.resolve(); }
  assert.equal(await reader, 'old-complete');
  await withDependencyRefreshLock({ installDir: fixture.root, env, wait: false }, async () => {
    await writeFile(dependency, 'module.exports = "new-complete";');
  });
  assert.equal(await readFile(dependency, 'utf8'), 'module.exports = "new-complete";');
});

test('independent consumers share the tree and nested consumption preserves explicit environment overrides', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-shared-consumption-' });
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.root,
    HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED: '0' };
  await writeFile(fixture.path('package.json'), '{"private":true}');
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const first = dependencies.withDependencyConsumption({ installDir: fixture.root, env, signal: t.signal }, async () => {
    entered.resolve(); await release.promise;
  });
  await entered.promise;
  try {
    await dependencies.withDependencyConsumption({ installDir: fixture.root, env, signal: t.signal }, async readerEnv => {
      await dependencies.withDependencyConsumption({ installDir: fixture.root,
        env: { ...readerEnv, HAPPIER_TEST_CONSUMER_VALUE: 'inner' } }, nestedEnv => {
        assert.equal(nestedEnv.HAPPIER_TEST_CONSUMER_VALUE, 'inner');
      });
    });
    await assert.rejects(withDependencyRefreshLock({ installDir: fixture.root, env, wait: false },
      () => assert.fail('refresh entered while an independent reader was live')), { code: 'EJSONOWNERFILELOCKBUSY' });
  } finally { release.resolve(); await first; }
  await withDependencyRefreshLock({ installDir: fixture.root, env, wait: false }, () => {});
});

test('an installer can load and repair prerequisites in a child without waiting on its own reader exclusion', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-writer-child-consumption-' });
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.root,
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0' };
  await mkdir(fixture.path('node_modules'));
  await writeFile(fixture.path('package.json'), '{"private":true}');
  const modulePath = fixture.path('node_modules', 'prerequisite.cjs');
  const childSource = `
    import assert from 'node:assert/strict';
    import { writeFile } from 'node:fs/promises';
    import { withDependencyConsumption, withDependencyRefreshLock } from ${JSON.stringify(new URL('./dependency_refresh.mjs', import.meta.url).href)};
    await withDependencyConsumption({ installDir: ${JSON.stringify(fixture.root)} }, async () => {
      assert.equal((await import(${JSON.stringify(pathToFileURL(modulePath).href)})).default, 'complete');
    });
    await withDependencyRefreshLock({ installDir: ${JSON.stringify(fixture.root)} }, async () => {
      await writeFile(${JSON.stringify(fixture.path('child-prepared'))}, 'ready');
    });
  `;
  await dependencies.withDependencyRefresh({ installDir: fixture.root, env, force: true }, async ({ env: writerEnv }) => {
    await writeFile(modulePath, 'module.exports = "complete";');
    await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', childSource],
      { env: writerEnv, signal: t.signal });
  });
  assert.equal(await readFile(fixture.path('child-prepared'), 'utf8'), 'ready');
  assert.equal((await dependencies.inspectDependencyRefresh({ installDir: fixture.root, env })).required, false);
});

// Coordination 2026-10-30 20:16 and docs/testing.md: finite execution keeps
// publication custody, while completed imports do not exclude refresh.
test('finite payloads retain publication custody and permit dependency refresh after imports', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-legacy-admission-' });
  const lockPath = fixture.path('publisher.lock');
  const leaseOwner = new URL('../../../../../packages/cli-common/workspaceBundleLock.mjs', import.meta.url).href;
  const dependencyOwner = new URL('./dependency_refresh.mjs', import.meta.url).href;
  const env = { ...buildNativeAdmissionFixtureEnv(), HAPPIER_STACK_HOME_DIR: fixture.root,
    CI: '1', HAPPIER_DEV_TARGET_EXECUTION: '', HAPPIER_HSTACK_LOCAL_ADMISSION_REQUIRED: '' };
  const result = await runWorkspaceBuildAdmission({
    command: process.execPath,
    args: ['--input-type=module', '-e', `import {callerHoldsWorkspaceBundleLock} from ${JSON.stringify(leaseOwner)};
      if(!callerHoldsWorkspaceBundleLock(${JSON.stringify(lockPath)},process.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD)) process.exit(81);
      const assert=(await import('node:assert/strict')).default;
      const {withDependencyRefreshLock}=await import(${JSON.stringify(dependencyOwner)});
      let writers=0;
      await withDependencyRefreshLock({installDir:${JSON.stringify(fixture.root)},
        env:{...process.env,HAPPIER_BUILD_DEPENDENCY_CUSTODY:''},wait:false},async()=>{writers++;});
      assert.equal(writers,1);
      process.stdout.write('published');`],
    locks: [{ kind: 'workspace', path: lockPath }],
    env,
    signal: t.signal, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'published');
  await assert.rejects(lstat(lockPath), { code: 'ENOENT' });
  await withDependencyRefreshLock({ installDir: fixture.root, env, wait: false }, () => {});
});

test('batch resource closure covers transitive publishers and detects graph changes', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-batch-resource-closure-' });
  for (const app of ['ui', 'cli', 'server']) {
    await mkdir(fixture.path('apps', app), { recursive: true });
    await writeFile(fixture.path('apps', app, 'package.json'), JSON.stringify({ name: `@happier-dev/fixture-${app}`,
      ...(app === 'cli' ? { dependencies: { '@happier-dev/alpha': 'workspace:*' } } : {}) }));
  }
  await writeFile(fixture.path('package.json'), JSON.stringify({ private: true }));
  await writeFile(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - "packages/*"\n');
  for (const name of ['alpha', 'beta', 'unrelated']) {
    await mkdir(fixture.path('packages', name), { recursive: true });
    await writeFile(fixture.path('packages', name, 'package.json'), JSON.stringify({ name: `@happier-dev/${name}`,
      ...(name === 'alpha' ? { main: './dist/index.js', scripts: { build: 'node scripts/build.mjs' },
        dependencies: { '@happier-dev/beta': 'workspace:*', '@happier-dev/fixture-cli': 'workspace:*' } } : {}) }));
  }
  const { collectWorkspaceBuildBatchResources, ensureWorkspacePackagesBuiltByName } = await import('../../../../../scripts/workspaces/ensureWorkspacePackagesBuilt.mjs');
  const selected = [fixture.path('apps', 'cli'), fixture.path('apps', 'ui'), fixture.path('packages', 'beta')];
  const before = await collectWorkspaceBuildBatchResources(selected);
  assert.deepEqual(before.packageNames, ['@happier-dev/alpha', '@happier-dev/beta']);
  assert.deepEqual(await collectWorkspaceBuildBatchResources([...selected].reverse()), before);
  assert.deepEqual(before.consumerOnlyPackageNames, ['@happier-dev/fixture-cli', '@happier-dev/fixture-ui']);
  let compilerCalls = 0;
  await withWorkspaceBuildResources({ env: buildNativeAdmissionFixtureEnv(), signal: t.signal }, async env => {
    const result = await ensureWorkspacePackagesBuiltByName(fixture.root, before.packageNames, {
      env, buildMode: 'strict', inheritedAdmission: true, visitedNames: before.consumerOnlyPackageNames,
      signal: t.signal, workspaceBuildBoundary: {
        prepareEnv: async (_dir, value) => value,
        // The compiler process is the system boundary; graph traversal,
        // fingerprinting, mounted publication and custody remain real.
        runPackageBuild: async (_dir, { env }) => {
          compilerCalls++;
          await mkdir(env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR, { recursive: true });
          await writeFile(join(env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR, 'index.js'), 'export const ready = true;\n');
        },
      },
    });
    assert.deepEqual(result.built, ['@happier-dev/alpha']);
  });
  assert.equal(compilerCalls, 1, 'consumer self-cycle is skipped without requesting its absent publication lease');
  await writeFile(fixture.path('packages', 'beta', 'package.json'), JSON.stringify({ name: '@happier-dev/beta',
    dependencies: { '@happier-dev/unrelated': 'workspace:*' } }));
  const after = await collectWorkspaceBuildBatchResources(selected);
  assert.notEqual(after.identity, before.identity);
  assert.deepEqual(after.packageNames, ['@happier-dev/alpha', '@happier-dev/beta', '@happier-dev/unrelated']);
});

test('Turbo preserves authenticated build transport context without forwarding unrelated environment', async t => {
  const require = createRequire(import.meta.url);
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const arch = process.arch === 'x64' ? '64' : process.arch;
  const extension = process.platform === 'win32' ? '.exe' : '';
  let turbo;
  for (const name of [`@turbo/${platform}-${arch}`, `turbo-${platform}-${arch}`]) {
    try { turbo = require.resolve(`${name}/bin/turbo${extension}`); break; }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
  assert.ok(turbo, 'the installed native Turbo binary is required; the probe never installs dependencies');
  const turboPackage = JSON.parse(await readFile(require.resolve('turbo/package.json'), 'utf8'));
  t.diagnostic(`installed Turbo ${turboPackage.version}`);

  const fixture = await createTempFixture(t, { prefix: 'happier-turbo-build-context-' });
  const packageDir = fixture.path('packages', 'probe');
  await mkdir(packageDir, { recursive: true });
  const contextKeys = [
    'HAPPIER_BUILD_DEPENDENCY_CUSTODY',
    'HAPPIER_DEV_TARGET_EXECUTION',
    'HAPPIER_HSTACK_EXECUTION',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB',
    'HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD',
    'HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES',
    'HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED',
  ];
  const unrelatedKey = 'HAPPIER_UNRELATED_TURBO_CONTEXT_PROBE';
  const config = JSON.parse(await readFile(new URL('../../../../../turbo.json', import.meta.url), 'utf8'));
  const transportConfig = Object.fromEntries(['envMode', 'globalEnv', 'globalPassThroughEnv']
    .filter(key => config[key] !== undefined).map(key => [key, config[key]]));
  await Promise.all([
    writeFile(fixture.path('package.json'), JSON.stringify({ name: 'build-context-probe', private: true,
      packageManager: JSON.parse(await readFile(new URL('../../../../../package.json', import.meta.url), 'utf8')).packageManager })),
    writeFile(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - packages/*\n'),
    writeFile(fixture.path('pnpm-lock.yaml'), "lockfileVersion: '9.0'\nimporters:\n  .: {}\n  packages/probe: {}\n"),
    writeFile(fixture.path('turbo.json'), JSON.stringify({ ...transportConfig,
      tasks: { 'context-probe': { cache: false } } })),
    writeFile(join(packageDir, 'package.json'), JSON.stringify({ name: '@happier-test/build-context-probe',
      version: '1.0.0', scripts: { 'context-probe': 'node probe.cjs' } })),
    // Only harmless sentinels reach this OS boundary. It neither authenticates
    // tokens nor takes locks; the existing admission tests own those checks.
    writeFile(join(packageDir, 'probe.cjs'), `require('node:fs').writeFileSync('context.json', JSON.stringify(
      Object.fromEntries(${JSON.stringify([...contextKeys, unrelatedKey])}.map(key => [key, process.env[key] ?? null]))));`),
  ]);
  const sentinels = Object.fromEntries(contextKeys.map(key => [key, `sentinel:${key}`]));
  const env = { ...process.env, ...sentinels, [unrelatedKey]: 'must-not-be-forwarded',
    TURBO_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' };
  delete env.TURBO_ENV_MODE;
  const child = spawnTestProcess(turbo, ['run', 'context-probe', '--filter=@happier-test/build-context-probe',
    '--cache=local:', '--output-logs=errors-only'], { cwd: fixture.root, env, signal: t.signal,
    stdio: ['ignore', 'pipe', 'pipe'] });
  let diagnostics = '';
  child.stdout.on('data', chunk => { diagnostics += chunk; });
  child.stderr.on('data', chunk => { diagnostics += chunk; });
  const status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  assert.equal(status, 0, diagnostics);
  const received = JSON.parse(await readFile(join(packageDir, 'context.json'), 'utf8'));
  assert.equal(received[unrelatedKey], null, 'Turbo must retain strict filtering for unrelated environment');
  assert.deepEqual(received, { ...sentinels, [unrelatedKey]: null },
    'finite descendants must retain placement, native admission and authenticated resource-custody transport');
});

test('a build that already holds an output does not wait for a second one', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-declaration-writer-order-' });
  const owned = fixture.path('owned.lock');
  const foreign = fixture.path('foreign.lock');
  await withWorkspaceBundleLock(async ({ heldLockValue }) => {
    const env = { ...buildNativeAdmissionFixtureEnv(), HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: heldLockValue,
      HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED: '0' };
    await withWorkspaceBundleLock(async () => {
      await assert.rejects(withWorkspaceBuildResources({ locks: [{ path: foreign }], env }, () => assert.fail('foreign writer must not be acquired')), {
        code: WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE,
      });
    }, { lockPath: foreign, signal: t.signal });
  }, { lockPath: owned, signal: t.signal });
});

for (const cancelled of [false, true]) test(`standalone workspace admission releases earlier resources ${cancelled ? 'when cancelled while queued' : 'before waiting for a later publisher'}`, async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-standalone-workspace-order-' });
  const first = fixture.path('first.lock');
  const second = fixture.path('second.lock');
  const env = { ...buildNativeAdmissionFixtureEnv(), CI: '1', HAPPIER_DEV_TARGET_EXECUTION: '',
    HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: '', HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES: '[]',
    HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN: '', HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED: '' };
  let notifyWaiting;
  const waiting = new Promise(resolve => { notifyWaiting = resolve; });
  const cancellation = new AbortController();
  let build, failure;
  await withWorkspaceBundleLock(async () => {
    build = runWorkspaceBuildAdmission({ command: process.execPath, args: ['-e', 'process.stdout.write("published")'],
      locks: [{ path: first }, { path: second }], cwd: fixture.root, env, signal: cancellation.signal, stdio: ['ignore', 'pipe', 'pipe'],
      onStderr: chunk => { if (String(chunk).includes(second)) notifyWaiting(); } });
    await Promise.race([waiting, build.then(result => assert.fail(`publisher exited without waiting: ${result.stderr}`))]);
    try {
      await assert.rejects(lstat(first), { code: 'ENOENT' }, 'a queued multi-resource publisher must release its earlier lease');
      await withWorkspaceBundleLock(() => {}, { lockPath: first, wait: false });
    } catch (error) { failure = error; }
    if (cancelled) {
      cancellation.abort();
      assert.equal((await build).error?.name, 'AbortError');
    }
  }, { lockPath: second });
  const result = await build;
  if (!cancelled) assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, cancelled ? '' : 'published');
  await assert.rejects(lstat(first), { code: 'ENOENT' });
  if (failure) throw failure;
});

test('workspace resource contention never retries an entered publisher', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-workspace-publisher-error-' });
  const lockPath = fixture.path('publisher.lock');
  let entries = 0;
  const failure = new Error('nested publisher is unavailable');
  failure.code = WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE;
  await assert.rejects(withWorkspaceBuildResources({ locks: [{ path: lockPath }] }, async () => {
    entries++;
    throw failure;
  }), error => error === failure);
  assert.equal(entries, 1, 'a writer error must not replay publication');
  await assert.rejects(lstat(lockPath), { code: 'ENOENT' });
});

test('a build outside a run waits for its turn without holding an output, then runs with the memory limit of a build', {
  skip: process.platform !== 'linux',
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-build-turn-' });
  await mkdir(fixture.path('apps/stack/bin'), { recursive: true });
  await mkdir(fixture.path('.git/direct-tests'), { recursive: true });
  const launcherPath = fixture.path('apps/stack/bin/hstack-exec');
  await copyFile(new URL('../../../bin/hstack-exec', import.meta.url), launcherPath);
  const git = promisify(execFile);
  await git('git', ['init', '-q', fixture.root]);
  await git('git', ['-C', fixture.root, 'config', 'happier.directTests', 'true']);
  await git('git', ['-C', fixture.root, 'config', 'happier.directTestFreeMemory', '0']);
  const lockPath = fixture.path('output.lock');
  const env = { ...process.env, HSTACK_RUNNING: '', CI: '', HAPPIER_DEV_TARGET_EXECUTION: '', HAPPIER_HSTACK_EXECUTION: '' };
  const ahead = spawnTestProcess('flock', [fixture.path('.git/direct-tests/turn'), 'cat'], { stdio: ['pipe', 'pipe', 'inherit'] });
  ahead.stdin.write('holds the turn');
  await once(ahead.stdout, 'data');
  let waiting;
  const waits = new Promise(resolve => { waiting = resolve; });
  const build = runWorkspaceBuildAdmission({ command: 'sh', args: ['-c',
    'echo "$HSTACK_RUNNING"; cat "/sys/fs/cgroup$(sed -n "s/^0:://p" /proc/self/cgroup)/memory.max"; ls "$1"', 'sh', lockPath],
    locks: [{ path: lockPath }], launcherPath, cwd: fixture.root, env, signal: t.signal, stdio: ['ignore', 'pipe', 'pipe'],
    onStderr: value => { if (String(value).includes('waiting for the runs before you')) waiting(); } });
  await Promise.race([waits, build.then(result => assert.fail(`the build did not wait: ${result.stderr}`))]);
  await assert.rejects(lstat(lockPath), { code: 'ENOENT' });
  ahead.stdin.end();
  const result = await build;
  assert.equal(result.status, 0, result.stderr);
  const [running, limit, held] = result.stdout.split('\n');
  assert.equal(running, 'here');
  assert.equal(limit, String(16 * 1024 ** 3));
  assert.equal(held, lockPath);
  await assert.rejects(lstat(lockPath), { code: 'ENOENT' });
});

// Goes together with hstack-exec-exact.
test('a Stack started before this file changed can still build with the old arguments', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-build-old-arguments-' });
  const lockPath = fixture.path('output.lock');
  const { HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: _, ...env } = { ...process.env, HSTACK_RUNNING: '' };
  for (const mode of ['--dev-startup', '--standalone', '--inherited-resources']) {
    const failure = await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL('./workspace_build_admission.mjs', import.meta.url)), mode, JSON.stringify([{ path: lockPath }]),
      '/old/launcher', 'package-dist', '--', process.execPath, '-e',
      'console.log(process.env.HSTACK_RUNNING, require("fs").existsSync(process.argv[1])); process.exit(7)', lockPath,
    ], { env }).catch(error => error);
    assert.equal(failure.code, 7, failure.stderr);
    assert.equal(failure.stdout, 'here true\n', mode);
  }
});
