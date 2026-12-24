// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { mkdir, readFile, writeFile, symlink, chmod, readdir, lstat, utimes, rename } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { startRunningStackOwner } from '../testkit/core/running_stack_owner.mjs';
import { installSourceAdmissionFixture, installSourcePreparationInputs } from '../testkit/core/source_runtime_fixture.mjs';
import { installServerGeneratorFixture } from '../testkit/core/server_generator_fixture.mjs';
import { markDependencyMutation, withDependencyRefreshLock } from '../utils/proc/dependency_refresh.mjs';
import { existsSync, watch } from 'node:fs';
import { beginPendingSourceStart } from '../runtime/shared/pending_source_start.mjs';
import { withWorkspaceBundleLock } from '../../../../packages/cli-common/workspaceBundleLock.mjs';
import { parseSourceReloadRefusalLine } from '../runtime/shared/source_reload_refusal.mjs';
import { parseArgs } from '../utils/cli/args.mjs';
import { isDevStartupSourceDrift } from '../utils/dev/devReloadCoordinator.mjs';
import { Writable } from 'node:stream';
import { prepareDevDaemonSourceRuntime, startDevDaemon } from '../utils/dev/daemon.mjs';
import { sanitizeStackTestRunnerEnv } from '../utils/test/test_env.mjs';
import { resolveRepoStackIdentity } from '../utils/stack/repo_stack_identity.mjs';
import { brokerAddress, HOST_ADMISSION_ROOT } from '../utils/proc/admission_socket.mjs';

test('reload defaults to last-green adoption and preserves an explicit fix boundary', async () => {
  const { resolveSourceRuntimeReloadArguments } = await import('../runtime/launch/prepareSourceRuntimeReload.mjs');
  const requestStartedAt = Date.parse('2026-11-09T12:00:00.000Z');
  const past = '2026-11-09T11:00:00.000Z';
  const future = '2026-11-09T13:00:00.000Z';
  for (const { args, expected } of [
    { args: ['--no-ui'], expected: undefined },
    { args: [`--source-after=${past}`], expected: Date.parse(past) },
    { args: [`--source-after=${future}`], expected: Date.parse(future) },
    { args: ['--allow-older-source'], expected: undefined },
    { args: ['--allow-older-source', `--source-after=${past}`], expected: Date.parse(past) },
  ]) {
    const request = resolveSourceRuntimeReloadArguments({ args, requestStartedAt });
    assert.equal(request.sourceCapturedAfter, expected);
    assert.equal(parseArgs(request.args).kv.get('--source-after'), expected == null ? undefined : new Date(expected).toISOString());
  }
  const controller = resolveSourceRuntimeReloadArguments({ args: ['--no-ui'], requestStartedAt });
  const worker = resolveSourceRuntimeReloadArguments({ args: controller.args, requestStartedAt: Date.parse(future) });
  assert.equal(worker.sourceCapturedAfter, controller.sourceCapturedAfter, 'a later worker clock must preserve the controller boundary');
  const fix = resolveSourceRuntimeReloadArguments({ args: [`--source-after=${past}`], requestStartedAt });
  assert.equal(resolveSourceRuntimeReloadArguments({ args: fix.args, requestStartedAt: Date.parse(future) }).sourceCapturedAfter,
    Date.parse(past), 'an explicit fix boundary also survives dispatch to a later worker');
});

async function writable(path) {
  const info = await lstat(path);
  if (info.isSymbolicLink()) return;
  await chmod(path, info.isDirectory() ? 0o755 : 0o644);
  if (info.isDirectory()) for (const name of await readdir(path)) await writable(join(path, name));
}

async function createProducerFixture(t) {
  const fixture = await createTempFixture(t, { prefix: 'source-producer-', registerCleanup: false });
  t.after(async () => { await writable(fixture.root); await fixture.cleanup(); });
  const native = await installSourceAdmissionFixture(fixture.root);
  const repoDir = fixture.path('repo');
  const cliDir = join(repoDir, 'apps/cli');
  const locators = join(cliDir, 'src/plugins/projection/registry/sources');
  await mkdir(locators, { recursive: true });
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ private: true, workspaces: ['apps/*'] }));
  await mkdir(join(cliDir, 'node_modules'));
  await writeFile(join(cliDir, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', type: 'module', exports: {} }));
  await writeFile(join(cliDir, 'tsconfig.json'), '{}');
  await symlink(dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), join(cliDir, 'node_modules/esbuild'), 'dir');
  const entry = join(cliDir, 'src/index.ts');
  const compilers = fixture.path('compilers');
  await writeFile(entry, 'export const value = 1;');
  await writeFile(join(locators, 'generatedBundledPluginManifests.ts'), `import {appendFileSync} from 'node:fs'; appendFileSync(${JSON.stringify(compilers)},process.env.HAPPIER_STACK_STACK+'\\n'); export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS=[];`);
  await installSourcePreparationInputs(repoDir, 'daemon');
  const env = { ...native.env, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'), HAPPIER_STACK_REPO_DIR: repoDir,
    HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'repo-producer' };
  const stacks = ['qa-one', 'qa-two'].map(name => fixture.path(`stacks/${name}`));
  return { fixture, native, repoDir, cliDir, entry, compilers, env, stacks };
}

test('an admitted source producer rechecks disk space before allocating a runtime',
  { skip: process.platform !== 'linux' }, async t => {
    const { fixture, native, repoDir, entry, env } = await createProducerFixture(t);
    const stackBaseDir = fixture.path('stacks/repo-producer');
    const options = { repoDir, stackBaseDir, env, component: 'daemon', signal: t.signal };
    const incumbent = await native.build(options);
    const bundleRoot = fixture.path('stacks/source-bundles');
    const runtimeNames = async () => (await readdir(bundleRoot)).filter(name => name.startsWith('runtime-')).sort();
    const before = await runtimeNames();
    await writeFile(entry, 'export const value = 2;');
    const preload = fixture.path('disk-after-admission.mjs');
    await writeFile(preload, `
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      if (process.argv[1] === ${JSON.stringify(native.runtimePath)}) {
        process.env.HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES = '1024';
        const spawnSync = childProcess.spawnSync;
        childProcess.spawnSync = (command, args, options) => command === 'df'
          ? { status: 0, stdout: 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nfixture 100 100 0 100% /\\n' }
          : spawnSync(command, args, options);
        syncBuiltinESMExports();
      }
    `);
    await assert.rejects(native.build({ ...options, env: { ...env,
      NODE_OPTIONS: `${env.NODE_OPTIONS} --import=${pathToFileURL(preload)}` } }),
      { code: 'WORKER_DISK_FLOOR_NOT_MET' });
    assert.deepEqual(await runtimeNames(), before);
    assert.ok(existsSync(incumbent.entrypoint));
  });

for (const component of ['daemon', 'server']) {
  test(`a producer exit after ${component} allocation reclaims the abandoned graph and preserves the retained daemon`,
    { skip: process.platform !== 'linux' }, async t => {
      const { fixture, native, repoDir, entry, env } = await createProducerFixture(t);
      const stackBaseDir = fixture.path('stacks/repo-producer');
      const options = { repoDir, stackBaseDir, env, signal: t.signal };
      const retained = await native.build({ ...options, component: 'daemon' });
      await writeFile(entry, 'export const value = 2;');
      if (component === 'server') {
        const serverDir = join(repoDir, 'apps/server');
        await mkdir(join(serverDir, 'sources'), { recursive: true });
        await mkdir(join(serverDir, 'node_modules'));
        await symlink(dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), join(serverDir, 'node_modules/esbuild'), 'dir');
        await writeFile(join(serverDir, 'package.json'), JSON.stringify({ name: '@happier-dev/server', type: 'module' }));
        await writeFile(join(serverDir, 'sources/main.light.ts'), 'export const ready = true;');
      }
      const witness = fixture.path('interrupted-allocation');
      const preload = fixture.path('interrupt-producer.mjs');
      // End the actual worker at the filesystem boundary, before its JS cleanup.
      await writeFile(preload, `
        import fs, { writeFileSync } from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        if (process.argv[1] === ${JSON.stringify(native.runtimePath)}) {
          const mkdtemp = fs.promises.mkdtemp;
          fs.promises.mkdtemp = async (...args) => {
            const output = await mkdtemp(...args);
            if (output.includes('/source-bundles/runtime-')) {
              writeFileSync(${JSON.stringify(witness)}, output);
              process.exit(130);
            }
            return output;
          };
          syncBuiltinESMExports();
        }
      `);
      await assert.rejects(native.build({ ...options, component, env: {
        ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`,
      } }), { code: 'source_runtime_producer_failed', message: /producer exited with 130/ });
      assert.equal(existsSync(await readFile(witness, 'utf8')), false, 'the producer allocation was retired after the worker exited');
      assert.ok(existsSync(retained.entrypoint));
    });
}

for (const recover of [false, true]) {
  test(recover ? 'dev daemon recovery launches the selected source across checkout edits without building a replacement'
    : 'a failed daemon launch reclaims the old bundle after the runtime launch pin moves',
  { skip: process.platform !== 'linux' }, async t => {
    const { fixture, native, repoDir, entry, env: producerEnv } = await createProducerFixture(t);
    const env = {
      ...sanitizeStackTestRunnerEnv(producerEnv, { isolatedStackRoot: fixture.root, repoDir }),
      HAPPIER_STACK_MIGRATE_CREDENTIALS: '0',
      HAPPIER_STACK_AUTO_AUTH_SEED: '0',
    };
    const stackBaseDir = fixture.path('stacks/repo-producer');
    const runtimeStatePath = join(stackBaseDir, 'stack.runtime.json');
    const sourceRuntimeOptions = { repoDir, stackBaseDir, signal: t.signal };
    const witness = fixture.path('daemon-launch');
    const daemon = generation => `
      import { writeFileSync } from 'node:fs';
      if (process.argv[2] === 'daemon' && process.argv[3] === 'start') {
        writeFileSync(${JSON.stringify(witness)}, ${JSON.stringify(generation)});
        process.exit(1);
      }
    `;
    await writeFile(entry, daemon('prior'));
    const prior = await native.build({ ...sourceRuntimeOptions, component: 'daemon', env });
    await writeFile(runtimeStatePath, JSON.stringify({ ...await startRunningStackOwner(t, stackBaseDir),
      sourceRuntimeLaunch: { entrypoint: prior.entrypoint, cliDir: prior.cliDir } }));
    await writeFile(entry, daemon('current'));
    const result = await startDevDaemon({ startDaemon: true, restart: !recover, preserveExistingRunning: recover,
      stackName: 'repo-producer', cliHomeDir: join(stackBaseDir, 'cli'), internalServerUrl: 'http://127.0.0.1:1',
      runtimeStatePath, env, sourceRuntimeOptions }, {
      prepareDevDaemonSourceRuntimeImpl: options => prepareDevDaemonSourceRuntime(options, { buildSourceRuntimeBundleImpl: native.build }),
    });
    assert.deepEqual(result, { started: false, reason: 'daemon-start-failed' });
    assert.equal(await readFile(witness, 'utf8'), recover ? 'prior' : 'current');
    const { sourceRuntimeLaunch } = JSON.parse(await readFile(runtimeStatePath, 'utf8'));
    assert.ok(existsSync(sourceRuntimeLaunch.entrypoint), 'the selected graph is available to recovery');
    assert.equal(existsSync(prior.entrypoint), recover, 'only a superseded graph is retired at settlement');
    assert.equal((await readdir(fixture.path('stacks/source-bundles'))).filter(name => name.startsWith('runtime-')).length, 1);
  });
}

test('source runtime results survive child writes to inherited stdout through both build paths', { skip: process.platform !== 'linux' }, async t => {
  for (const producer of [true, false]) await t.test(producer ? 'producer admission' : 'standalone build', async context => {
    const { fixture, native, repoDir, env, stacks } = await createProducerFixture(context);
    const childMarker = fixture.path('stdout-child-ran');
    const child = `process.stdout.write('native-child-output\\n'); require('node:fs').writeFileSync(${JSON.stringify(childMarker)}, 'ran');`;
    // Inject only the OS child boundary into the copied genuine worker. A
    // preload can also run in loader threads, whose fd 1 is not this channel.
    const worker = await readFile(native.runtimePath, 'utf8');
    await writeFile(native.runtimePath, `import { execFileSync } from 'node:child_process';\n` + worker.replace(
      'options = JSON.parse(process.argv[2]);',
      `execFileSync(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'inherit' }); options = JSON.parse(process.argv[2]);`));
    let diagnostics = '';
    const stderrStream = new Writable({ write(chunk, _encoding, done) { diagnostics += chunk; done(); } });
    const built = await native.build({ repoDir, component: 'daemon', env, signal: context.signal, stderrStream,
      ...(producer ? { stackBaseDir: stacks[0] } : { outputDir: fixture.path('standalone-output') }) });
    assert.equal(await readFile(childMarker, 'utf8'), 'ran', 'the real nested child wrote to inherited fd 1');
    assert.match(diagnostics, /native-child-output/, 'inherited child diagnostics reach stderr without corrupting the result');
    assert.equal((await import(pathToFileURL(built.entrypoint))).value, 1);
  });
});

test('QA requests adopt one producer capture across source movement and join an explicit newer request', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, entry, compilers, env, stacks } = await createProducerFixture(t);
  const options = { repoDir, component: 'daemon', env, waitForSourceChanges: false };
  const first = await Promise.all(stacks.map(stackBaseDir => native.build({ ...options, stackBaseDir })));
  assert.equal(first[0].entrypoint, first[1].entrypoint);
  assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer'], 'only the repository producer may compile, once for concurrent consumers');
  const unchangedFreshnessRequest = await native.build({ ...options, stackBaseDir: stacks[0], sourceCapturedAfter: Date.now() });
  assert.equal(unchangedFreshnessRequest.entrypoint, first[0].entrypoint,
    'an unchanged authored input identity reuses the completed product across a reload freshness boundary');
  assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer'],
    'unchanged daemon reloads launch no additional producer compiler');
  await writeFile(entry, 'export const value = 2;');
  const adopted = await native.build({ ...options, stackBaseDir: stacks[0] });
  assert.equal(adopted.entrypoint, first[0].entrypoint, 'moving authored source does not force QA compilation');
  const sourceCapturedAfter = Date.now();
  const newer = await Promise.all(stacks.map(stackBaseDir => native.build({ ...options, stackBaseDir, sourceCapturedAfter })));
  assert.equal(newer[0].entrypoint, newer[1].entrypoint);
  assert.notEqual(newer[0].entrypoint, first[0].entrypoint);
  assert.ok(Date.parse(newer[0].sourceCapture.capturedAt) >= sourceCapturedAfter);
  assert.equal((await import(pathToFileURL(newer[0].entrypoint))).value, 2);
  assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer', 'repo-producer']);
  const publication = newer[0].dependencyPublication;
  // Exercise the installed-tree publication owner, not manifest-only drift.
  await withDependencyRefreshLock({ installDir: repoDir, env }, async () => {
    await markDependencyMutation({ installDir: repoDir, env });
    await mkdir(dirname(publication.markerPath), { recursive: true });
    await writeFile(publication.markerPath, JSON.stringify({ identity: 'changed-installed-dependencies' }));
  });
  const dependencyChanged = await native.build({ ...options, stackBaseDir: stacks[0] });
  assert.notEqual(dependencyChanged.entrypoint, newer[0].entrypoint, 'changed installed dependencies cannot adopt the previous capture');
  assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer', 'repo-producer', 'repo-producer']);
  let captureDiagnostics = '';
  const captureStderr = new Writable({ write(chunk, _encoding, done) { captureDiagnostics += chunk; done(); } });
  await assert.rejects(native.build({ ...options, stackBaseDir: stacks[0], sourceCapturedAfter: '2999-01-01T00:00:00.000Z', stderrStream: captureStderr }),
    { code: 'source_runtime_producer_failed', reason: 'source_runtime_producer_capture_unavailable', sourceStack: 'repo-producer', retryable: false });
  const refusals = captureDiagnostics.split('\n').map(line => parseSourceReloadRefusalLine(line)).filter(Boolean);
  assert.ok(refusals.length > 0, 'the real producer child must publish its refusal');
  for (const refusal of refusals) {
    assert.equal(refusal.retryable, false, 'the first child refusal must already be terminal');
    assert.match(refusal.nextAction, /--source-after/);
  }
  assert.equal(JSON.parse(await readFile(join(stacks[0], 'source-runtime/selected-daemon.json'), 'utf8')).entrypoint, dependencyChanged.entrypoint,
    'an unavailable future capture must preserve the incumbent');
  await writeFile(entry, 'this is invalid syntax !');
  await assert.rejects(native.build({ ...options, stackBaseDir: stacks[0], sourceCapturedAfter: Date.now() }), { code: 'source_runtime_producer_failed', sourceStack: 'repo-producer', phase: 'source-producer' });
  assert.equal(JSON.parse(await readFile(join(stacks[0], 'source-runtime/selected-daemon.json'), 'utf8')).entrypoint, dependencyChanged.entrypoint);
});


test('fresh controlled start replaces a retained daemon after dependency refresh', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, cliDir, entry, env, stacks } = await createProducerFixture(t);
  const identityOwner = join(repoDir, 'apps/stack/scripts/build/source_author_inputs.mjs');
  await mkdir(dirname(identityOwner), { recursive: true });
  await symlink(fileURLToPath(new URL('./source_author_inputs.mjs', import.meta.url)), identityOwner);
  const dependency = join(cliDir, 'node_modules/start-input');
  await mkdir(dependency);
  await writeFile(join(dependency, 'package.json'), JSON.stringify({ name: 'start-input', main: 'index.cjs' }));
  await writeFile(join(dependency, 'index.cjs'), 'module.exports = 1;');
  await writeFile(entry, 'export { default as value } from "start-input";');
  const options = { repoDir, component: 'daemon', env, stackBaseDir: stacks[0] };
  const first = await native.build(options);
  await withDependencyRefreshLock({ installDir: repoDir, env }, async () => {
    await markDependencyMutation({ installDir: repoDir, env });
    await writeFile(join(dependency, 'index.cjs'), 'module.exports = 2;');
    await mkdir(dirname(first.dependencyPublication.markerPath), { recursive: true });
    await writeFile(first.dependencyPublication.markerPath, JSON.stringify({ identity: 'refreshed-start-input' }));
  });
  // runControlledRemoteStack prepares its controller daemon through this path:
  // startup admission plus a preparation handle, with an explicit fix boundary.
  const replacement = await native.build({ ...options, devStartup: true, preparation: {}, sourceCapturedAfter: Date.now() });
  assert.notEqual(replacement.entrypoint, first.entrypoint);
  assert.equal((await import(pathToFileURL(replacement.entrypoint))).value, 2);
  assert.equal(JSON.parse(await readFile(join(stacks[0], 'source-runtime/selected-daemon.json'), 'utf8')).entrypoint,
    replacement.entrypoint);
});

test('completed adoption bypasses busy producer and fingerprint leases', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, compilers, env, stacks } = await createProducerFixture(t);
  const options = { repoDir, component: 'daemon', env, stackBaseDir: stacks[0], waitForSourceChanges: false };
  const first = await native.build(options);
  const record = JSON.parse(await readFile(resolve(first.runtimeDir, '../../source-bundle.json'), 'utf8'));
  const bundleRoot = join(dirname(stacks[0]), 'source-bundles');
  // Prior development producers wrote these exact three locator fields.
  // The current context locator still proves the successful whole producer.
  for (const name of await readdir(bundleRoot)) {
    if (!name.startsWith('candidate-') || !name.endsWith('.json')) continue;
    const path = join(bundleRoot, name);
    const { outputName, inputIdentity, reuseFingerprint } = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ outputName, inputIdentity, reuseFingerprint }));
  }
  const { sourceBundleBuildLockPath, sourceRuntimeProducerBuildLockPath } = await import(pathToFileURL(native.runtimePath));
  await withWorkspaceBundleLock(() => withWorkspaceBundleLock(async () => {
    const adopted = await native.build({ ...options, requireLastGreen: true, env: { ...env, HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED: '0' } });
    assert.equal(adopted.entrypoint, first.entrypoint);
    assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer'],
      'a completed capture needs no new producer allocation');
  }, { lockPath: sourceBundleBuildLockPath(join(dirname(stacks[0]), 'source-bundles'), record.reuseFingerprint), env, signal: t.signal }),
  { lockPath: sourceRuntimeProducerBuildLockPath(stacks[0]), env, signal: t.signal });
});

// Owner ruling 11-17 retired the load sentinel; nothing writes its PASSes any more, so
// gating on them refused every plain checkout reload (P03-SPLIT-AUDIT-A P1-2). The reload's
// own readiness checks prove the load; the last green is the newest completed producer run.
test('last-green reload selection adopts the newest completed producer capture without a sentinel verdict', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, entry, compilers, env, stacks } = await createProducerFixture(t);
  const { prepareSourceRuntimeProducer } = await import(pathToFileURL(native.runtimePath));
  const options = { repoDir, stackBaseDir: stacks[0], components: [{ component: 'daemon' }], env, signal: t.signal };
  const first = (await prepareSourceRuntimeProducer(options)).daemon;
  assert.equal((await prepareSourceRuntimeProducer({ ...options, requireLastGreen: true })).daemon.entrypoint, first.entrypoint,
    'a completed producer capture is adoptable with no sentinel history');
  await writeFile(entry, 'export const value = 2;');
  const second = (await prepareSourceRuntimeProducer({ ...options, sourceCapturedAfter: Date.now() })).daemon;
  assert.notEqual(second.entrypoint, first.entrypoint);
  assert.equal((await prepareSourceRuntimeProducer({ ...options, requireLastGreen: true })).daemon.entrypoint, second.entrypoint,
    'the newest completed producer capture is the last green');
  assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer', 'repo-producer']);
  // Ordinary remote starts carry no sentinel facts to the worker.
  const { buildRemoteStackCommand } = await import('../utils/dev_targets/remote_commands.mjs');
  const { command } = buildRemoteStackCommand({ name: 'worker', platform: 'posix', ssh: 'worker',
    repoDir: '/remote/repo', cliHomeDir: '/remote/home' }, {
    services: { daemon: true }, serverUrl: 'http://127.0.0.1:43005', stackName: 'qa', runtimeMode: 'source-snapshot', env: {},
  });
  assert.equal(command.includes('sentinel'), false);
});

test('an explicit daemon-only reload boundary adopts an unchanged capture without compiling', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, compilers, env, stacks } = await createProducerFixture(t);
  const first = await native.build({ repoDir, stackBaseDir: stacks[1], component: 'daemon', env });
  const sourceCapturedAfter = Date.now();
  let capture;
  await native.prepareReload({ repoDir, stackName: 'qa-one', stackBaseDir: stacks[0], onHost: true,
    args: ['--no-ui', '--no-server', `--source-after=${new Date(sourceCapturedAfter).toISOString()}`],
    env: { ...env, HAPPIER_STACK_DAEMON: '1', HAPPIER_SERVER_URL: 'http://127.0.0.1:45454' },
    onPrepared({ sourceCaptures }) { capture = sourceCaptures.daemon; } });
  // Identical consumed input identity means identical bytes: the boundary is already satisfied (Systemic 12:43Z ruling).
  assert.equal(capture.capturedAt, first.sourceCapture.capturedAt,
    'an explicit reload boundary adopts the completed capture whose consumed inputs are unchanged');
  assert.equal(JSON.parse(await readFile(join(stacks[0], 'source-runtime/selected-daemon.json'), 'utf8')).entrypoint, first.entrypoint);
  assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer'], 'an unchanged daemon reload compiles nothing');
});

test('an explicit-cutoff remote server start prepares without a last-green capture', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, env, stacks } = await createProducerFixture(t);
  const serverDir = join(repoDir, 'apps/server');
  for (const path of ['sources', 'scripts', 'node_modules']) await mkdir(join(serverDir, path), { recursive: true });
  await writeFile(join(serverDir, 'package.json'), JSON.stringify({ name: '@happier-dev/server', type: 'module' }));
  await writeFile(join(serverDir, 'tsconfig.json'), '{}');
  await writeFile(join(serverDir, 'sources/main.light.ts'), `
    import { createServer } from 'node:http';
    createServer((request,response) => { response.setHeader('content-type','application/json'); response.end(JSON.stringify({status:'ok',service:'happier-server'})); }).listen(Number(process.env.PORT), process.env.HOST, () => {
      console.log('API ready on port http://localhost:' + process.env.PORT);
    });
  `);
  await writeFile(join(serverDir, 'scripts/migrate.sqlite.deploy.ts'), 'export async function runSqliteMigrationDeploy() {}');
  await symlink(dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), join(serverDir, 'node_modules/esbuild'), 'dir');
  const { buildRemoteStackCommand, resolveRemoteServerRuntimeConfig } = await import('../utils/dev_targets/remote_commands.mjs');
  const sourceCapturedAfter = new Date().toISOString();
  const { command } = buildRemoteStackCommand({ name: 'fixture', platform: 'posix', repoDir, cliHomeDir: join(stacks[0], 'cli') }, {
    stackName: 'qa-one', runtimeMode: 'source-snapshot', sourceCapturedAfter, sourceUi: 'disabled',
    services: { server: true, daemon: false, expo: false }, remoteServerPort: 45454,
    publicServerUrl: 'http://happier-qa-one.localhost:45454',
    remoteServerRuntimeConfig: resolveRemoteServerRuntimeConfig({ serverComponentName: 'happier-server-light', env: {} }),
    env: { HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'repo-producer' },
  });
  // Read only the preparation flags from the real remote command. The SSH/OS
  // boundary is omitted; no Stack lifecycle is started by this regression.
  const script = execFileSync('/bin/bash', ['-c', `printf '%s' ${command.slice('exec bash -lc '.length)}`], { encoding: 'utf8' });
  const startArgs = script.split(' stack start ')[1].split(';')[0];
  const args = execFileSync('/bin/bash', ['-c', `set -- ${startArgs}; printf '%s\\n' "$@"`], { encoding: 'utf8' }).trim().split('\n');
  let capture;
  await native.prepareReload({ repoDir, stackName: 'qa-one', stackBaseDir: stacks[0], onHost: true, args,
    env: { ...env, HAPPIER_STACK_DAEMON: '0', HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light' },
    onPrepared({ sourceCaptures }) { capture = sourceCaptures.server; } });
  assert.ok(Date.parse(capture.capturedAt) >= Date.parse(sourceCapturedAfter));
});

async function installProducerServer(repoDir) {
  const serverDir = join(repoDir, 'apps/server');
  for (const path of ['sources', 'scripts', 'node_modules']) await mkdir(join(serverDir, path), { recursive: true });
  await writeFile(join(serverDir, 'package.json'), JSON.stringify({ name: '@happier-dev/server', type: 'module' }));
  await writeFile(join(serverDir, 'tsconfig.json'), '{}');
  await writeFile(join(serverDir, 'sources/main.light.ts'), `
    import { createServer } from 'node:http';
    createServer((request,response) => { response.setHeader('content-type','application/json'); response.end(JSON.stringify({status:'ok',service:'happier-server'})); }).listen(Number(process.env.PORT), process.env.HOST, () => {
      console.log('API ready on port http://localhost:' + process.env.PORT);
    });
  `);
  await writeFile(join(serverDir, 'scripts/migrate.sqlite.deploy.ts'), 'export async function runSqliteMigrationDeploy() {}');
  await symlink(dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), join(serverDir, 'node_modules/esbuild'), 'dir');
}

for (const [changed, retained] of [['server', 'daemon'], ['daemon', 'server']]) {
  test(`a paired revision emits only the changed ${changed} and keeps the captured checkout ${retained}`, { skip: process.platform !== 'linux' }, async t => {
    const { native, repoDir, entry, compilers, env, stacks } = await createProducerFixture(t);
    await installProducerServer(repoDir);
    const { prepareSourceRuntimeProducer } = await import(pathToFileURL(native.runtimePath));
    const options = { repoDir, components: [
      { component: 'server', serverComponent: 'happier-server-light', dbProvider: 'sqlite' }, { component: 'daemon' },
    ], env: { ...env, HAPPIER_STACK_RUNTIME_MODE: 'source-snapshot' }, signal: t.signal };
    const checkout = await prepareSourceRuntimeProducer({ ...options, stackBaseDir: join(dirname(stacks[0]), 'repo-producer') });

    const gitIn = (...args) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    gitIn('init', '--quiet');
    await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n');
    await writeFile(changed === 'daemon' ? entry : join(repoDir, 'apps/server/sources/main.light.ts'), 'console.log(42);', { flag: 'a' });
    gitIn('add', '-A');
    gitIn('commit', '--quiet', '-m', `${changed} change`);
    const rev = gitIn('rev-parse', 'HEAD').toString().trim();
    const exact = { ...options, stackBaseDir: stacks[0], sourceRevision: { rev }, sourceCapturedAfter: Date.now() };
    const pair = await prepareSourceRuntimeProducer(exact);
    assert.notEqual(pair[changed].entrypoint, checkout[changed].entrypoint);
    assert.equal(pair[retained].entrypoint, checkout[retained].entrypoint, `unchanged ${retained} should retain its published graph`);
    assert.equal(pair.daemon.sourceCapture.revision, rev);
    assert.equal(pair.server.sourceCapture.revision, rev);
    const replay = await prepareSourceRuntimeProducer({ ...exact, stackBaseDir: stacks[1] });
    assert.equal(replay[retained].entrypoint, checkout[retained].entrypoint);
    assert.equal(replay[retained].sourceCapture.revision, rev);
    const latest = await prepareSourceRuntimeProducer({ ...options, stackBaseDir: stacks[1] });
    assert.equal(latest[retained].entrypoint, checkout[retained].entrypoint);
    assert.equal(latest[retained].sourceCapture.revision, rev);

    assert.equal((await readFile(compilers, 'utf8')).trim().split('\n').length, changed === 'daemon' ? 2 : 1);
    const { readGreenSourceRuntimeCandidateGroups } = await import('./source_runtime_last_green.mjs');
    const groups = await readGreenSourceRuntimeCandidateGroups({ bundleRoot: join(dirname(stacks[0]), 'source-bundles') });
    const outputNames = bundle => Object.values(bundle).map(built => basename(resolve(built.runtimeDir, '../..'))).sort();
    const completed = groups.filter(group => group.candidates.size === 2)
      .map(group => [...group.candidates.values()].map(candidate => candidate.outputName).sort());
    assert.deepEqual(completed, [outputNames(pair), outputNames(checkout)],
      'the previous completed pair remains available for rollback');

  });
}

test('real source reload adopts a coherent producer pair and waits for activation before selection', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, entry, compilers, env, stacks } = await createProducerFixture(t);
  await installProducerServer(repoDir);
  const { prepareSourceRuntimeProducer } = await import(pathToFileURL(native.runtimePath));
  await prepareSourceRuntimeProducer({ repoDir, stackBaseDir: stacks[1], components: [
    { component: 'server', serverComponent: 'happier-server-light', dbProvider: 'sqlite' }, { component: 'daemon' },
  ], env, sourceCapturedAfter: Date.now(), signal: t.signal });
  const bundleRoot = join(dirname(stacks[0]), 'source-bundles');
  const legacyCompletedAt = Date.now() - 1000;
  let locatorIndex = 0;
  for (const name of (await readdir(bundleRoot)).filter(name => name.startsWith('candidate-'))) {
    const locatorPath = join(bundleRoot, name);
    const { outputName, inputIdentity, reuseFingerprint } = JSON.parse(await readFile(locatorPath, 'utf8'));
    await writeFile(locatorPath, JSON.stringify({ outputName, inputIdentity, reuseFingerprint }));
    const pointerTime = new Date(legacyCompletedAt + locatorIndex++);
    await utimes(locatorPath, pointerTime, pointerTime);
  }
  let activate;
  const activation = new Promise(resolve => { activate = resolve; });
  let capture;
  await native.prepareReload({ repoDir, stackName: 'qa-one', stackBaseDir: stacks[0], args: ['--no-ui'], onHost: true,
    env: { ...env, HAPPIER_STACK_DAEMON: '1', HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light' }, activation,
    async onPrepared({ sourceCaptures }) {
      capture = sourceCaptures;
      for (const component of ['server', 'daemon']) await assert.rejects(readFile(join(stacks[0], `source-runtime/selected-${component}.json`)), { code: 'ENOENT' });
      activate(true);
    } });
  assert.equal(capture.server.capturedAt, capture.daemon.capturedAt, 'server and daemon must consume one completed producer capture');
  const records = await Promise.all(['server', 'daemon'].map(async component => {
    const selected = JSON.parse(await readFile(join(stacks[0], `source-runtime/selected-${component}.json`), 'utf8'));
    return JSON.parse(await readFile(resolve(dirname(selected.entrypoint), '../../../source-bundle.json'), 'utf8'));
  }));
  assert.deepEqual(records.map(record => record.sourceCapture.capturedAt), [capture.server.capturedAt, capture.server.capturedAt]);
  assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer']);
  const newerUnverifiedPair = await prepareSourceRuntimeProducer({ repoDir, stackBaseDir: stacks[1], components: [
    { component: 'server', serverComponent: 'happier-server-light', dbProvider: 'sqlite' }, { component: 'daemon' },
  ], env, sourceCapturedAfter: Date.now(), signal: t.signal });
  for (const component of ['server', 'daemon']) assert.equal(newerUnverifiedPair[component].sourceCapture.capturedAt, capture[component].capturedAt,
    `a paired boundary request adopts the unchanged ${component} capture`);
  assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer'], 'an unchanged pair compiles nothing');
  await native.prepareReload({ repoDir, stackName: 'qa-one', stackBaseDir: stacks[0], args: ['--no-ui'], onHost: true,
    env: { ...env, HAPPIER_STACK_DAEMON: '1', HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light' },
    onPrepared({ sourceCaptures }) {
      for (const component of ['server', 'daemon']) assert.equal(sourceCaptures[component].capturedAt, capture[component].capturedAt,
        'a newer unverified pair with unchanged inputs must retain the prior coherent green pair');
    } });
  const reloadRequestedAt = Date.now();
  await writeFile(entry, 'export const value = 2;');
  await native.prepareReload({ repoDir, stackName: 'qa-one', stackBaseDir: stacks[0], args: ['--no-ui'], onHost: true,
    env: { ...env, HAPPIER_STACK_DAEMON: '1', HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light' },
    onPrepared({ sourceCaptures }) {
      for (const component of ['server', 'daemon']) assert.equal(sourceCaptures[component].capturedAt, capture[component].capturedAt,
        `plain reload adopts the last-green ${component} capture across authored source movement`);
    } });
  assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer']);
  await native.prepareReload({ repoDir, stackName: 'qa-one', stackBaseDir: stacks[0],
    args: ['--no-ui', `--source-after=${new Date(reloadRequestedAt).toISOString()}`], onHost: true,
    env: { ...env, HAPPIER_STACK_DAEMON: '1', HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light' } });
  const daemonSelection = JSON.parse(await readFile(join(stacks[0], 'source-runtime/selected-daemon.json'), 'utf8'));
  assert.equal((await import(pathToFileURL(daemonSelection.entrypoint))).value, 2);
  const completed = JSON.parse(await readFile(resolve(dirname(daemonSelection.entrypoint), '../../../source-bundle.json'), 'utf8'));
  const compilerCount = (await readFile(compilers, 'utf8')).trim().split('\n').length;
  await writeFile(entry, 'export const value = 3;');
  await native.prepareReload({ repoDir, stackName: 'qa-one', stackBaseDir: stacks[0],
    args: ['--no-ui', '--no-dev-targets', `--source-after=${completed.sourceCapture.capturedAt}`],
    env: { ...env, HAPPIER_STACK_DAEMON: '1', HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light' } });
  assert.equal((await readFile(compilers, 'utf8')).trim().split('\n').length, compilerCount,
    'an explicit fix time adopts the finished producer pair with zero compiler work');
  assert.equal(JSON.parse(await readFile(join(stacks[0], 'source-runtime/selected-daemon.json'), 'utf8')).entrypoint,
    daemonSelection.entrypoint, 'fast adoption keeps the eligible finished capture');
  const selectedBeforeFailure = await Promise.all(['server', 'daemon'].map(component =>
    readFile(join(stacks[0], `source-runtime/selected-${component}.json`), 'utf8')));
  await writeFile(entry, 'this is invalid syntax !');
  await assert.rejects(native.prepareReload({ repoDir, stackName: 'qa-one', stackBaseDir: stacks[0],
    args: ['--no-ui', `--source-after=${new Date().toISOString()}`], onHost: true,
    env: { ...env, HAPPIER_STACK_DAEMON: '1', HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light' } }),
  { code: 'source_runtime_producer_failed', sourceStack: 'repo-producer' });
  assert.deepEqual(await Promise.all(['server', 'daemon'].map(component =>
    readFile(join(stacks[0], `source-runtime/selected-${component}.json`), 'utf8'))), selectedBeforeFailure);
});

test('a cold source CLI bootstrap adopts a selection activated during its producer request', { skip: process.platform !== 'linux' }, async t => {
  const command = await createProducerFixture(t);
  const startup = await createProducerFixture(t);
  const stackBaseDir = command.stacks[0];
  const pending = await beginPendingSourceStart({ stackBaseDir });
  t.after(() => pending.dispose());
  const prepared = await startup.native.build({ repoDir: startup.repoDir, stackBaseDir, component: 'daemon',
    env: command.env, pending });
  const { admitSourceRuntimeReload } = await import(pathToFileURL(command.native.runtimePath));
  const admission = await admitSourceRuntimeReload({ stackBaseDir, components: { daemon: prepared }, pending, env: command.env });
  const started = command.fixture.path('started');
  const release = command.fixture.path('release');
  const watcher = watch(command.fixture.root);
  t.after(() => watcher.close());
  const active = new Promise((resolve, reject) => {
    watcher.on('error', reject);
    watcher.on('change', (_event, name) => { if (name === 'started') resolve(); });
  });
  await writeFile(join(command.cliDir, 'src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts'),
    `import {writeFileSync,existsSync} from 'node:fs'; writeFileSync(${JSON.stringify(started)},'ready'); while(!existsSync(${JSON.stringify(release)})) await new Promise(resolve=>setTimeout(resolve,10)); export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS=[];`);
  const controller = new AbortController();
  const request = command.native.build({ repoDir: command.repoDir, stackBaseDir, component: 'daemon', env: command.env,
    reuseSelected: 'if-available', signal: AbortSignal.any([controller.signal, t.signal]) });
  const completion = request.then(built => ({ built }), error => ({ error }));
  t.after(async () => { controller.abort(); await completion; });
  await active;
  await admission.activate();
  await writeFile(release, 'release');
  const outcome = await completion;
  if (outcome.error) throw outcome.error;
  assert.equal(outcome.built.entrypoint, prepared.entrypoint);
  assert.equal(JSON.parse(await readFile(join(stackBaseDir, 'source-runtime/selected-daemon.json'), 'utf8')).entrypoint, prepared.entrypoint);
});

test('a queued component worker from before the producer cutover translates to the canonical producer', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, compilers, env, stacks } = await createProducerFixture(t);
  const { runWorkspaceBuildAdmission } = await import(new URL('../utils/proc/workspace_build_admission.mjs', pathToFileURL(native.runtimePath)));
  const { sourceBundleBuildLockPath, sourceRuntimeProducerBuildLockPath } = await import(pathToFileURL(native.runtimePath));
  const fingerprint = 'queued-before-producer-cutover';
  const invoke = () => runWorkspaceBuildAdmission({ repoDir,
    launcherPath: resolve(dirname(native.runtimePath), '../../bin/hstack-exec'), command: process.execPath,
    args: [native.runtimePath, JSON.stringify({ repoDir, stackBaseDir: stacks[0], component: 'daemon', fingerprint })],
    locks: [{ path: sourceBundleBuildLockPath(join(dirname(stacks[0]), 'source-bundles'), fingerprint), kind: 'workspace', timeoutMs: null }],
    cwd: repoDir, env: { ...env, HAPPIER_STACK_STACK: 'qa-one' }, devStartup: true,
    signal: t.signal, admissionClass: 'source-bundle', stdio: ['ignore', 'pipe', 'pipe'],
    onStderr: chunk => process.stderr.write(chunk) });
  await withWorkspaceBundleLock(async () => {
    const refused = await invoke();
    assert.equal(refused.status, 1);
    const refusal = refused.stderr.split('\n').map(line => parseSourceReloadRefusalLine(line, env)).find(Boolean);
    assert.equal(refusal.code, 'source_runtime_producer_unavailable');
    assert.equal(refusal.reason, 'HSTACK_WORKSPACE_RESOURCE_BUSY',
      'inherited fingerprint custody must settle instead of waiting for a busy producer lock');
    assert.equal(refusal.sourceStack, 'repo-producer');
    assert.equal(isDevStartupSourceDrift({ code: refused.status, message: refused.stderr }, 'daemon'), false,
      'a legacy parent must surface producer contention instead of waiting for a source edit');
    await assert.rejects(readFile(compilers), { code: 'ENOENT' });
  }, { lockPath: sourceRuntimeProducerBuildLockPath(stacks[0]), env, signal: t.signal });
  const result = await invoke();
  assert.equal(result.status, 0, result.stderr);
  const built = JSON.parse(result.stdout);
  assert.equal((await import(pathToFileURL(built.entrypoint))).value, 1, 'the old single-component response shape remains loadable');
  assert.deepEqual((await readFile(compilers, 'utf8')).trim().split('\n'), ['repo-producer']);
  assert.equal(JSON.parse(await readFile(join(stacks[0], 'source-runtime/selected-daemon.json'), 'utf8')).entrypoint, built.entrypoint);
});

test('finite producer publishes with an existing revision install store', { skip: process.platform !== 'linux' }, async t => {
  const { fixture, native, repoDir, env, stacks } = await createProducerFixture(t);
  const installsRoot = fixture.path('stacks/source-revision-trees/installs');
  const installs = ['a', 'b', 'c'].map(letter => letter.repeat(64));
  for (const [index, identity] of installs.entries()) {
    const directory = join(installsRoot, identity);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, '.happier-revision-tree.json'), '{}');
    await utimes(directory, index + 1, index + 1);
  }

  // Use the real entry URL so every import in the worker sees the same module graph.
  const scriptPath = fileURLToPath(new URL('./build_source_runtime.mjs', import.meta.url));
  const resultPath = fixture.path('published.json');
  await native.runSourceCommand({ repoDir, scriptPath, env, signal: t.signal, captureStderr: true,
    args: [JSON.stringify({ repoDir, stackBaseDir: stacks[0], consumerStackBaseDir: stacks[0],
      producerComponents: [{ component: 'daemon' }], select: false, resultPath })] });
  const result = JSON.parse(await readFile(resultPath, 'utf8'));
  assert.equal((await import(pathToFileURL(result.daemon.entrypoint))).value, 1);
  assert.deepEqual((await readdir(installsRoot)).filter(name => installs.includes(name)).sort(), installs.slice(1));
});

// RELOAD-RETRY-1110: the real producer reads captured bytes while the author fixes live source.
test('producer JSON entry keeps in-process console diagnostics off stdout', { skip: process.platform !== 'linux' }, async t => {
  const { fixture, native, repoDir, env } = await createProducerFixture(t);
  const diagnostic = '[local] refreshing fixture dependencies';
  const preload = fixture.path('diagnostic.mjs');
  // An OS process exit listener supplies an in-process writer without replacing
  // any producer logic or requiring a mutation of the shared dependency tree.
  await writeFile(preload, `if (process.argv[1] === ${JSON.stringify(native.runtimePath)}) process.on('exit', () => console.log(${JSON.stringify(diagnostic)}));`);
  const stdout = await native.runSourceCommand({ repoDir, scriptPath: native.runtimePath,
    args: [JSON.stringify({ repoDir, outputDir: fixture.path('output'), component: 'daemon', resultPath: fixture.path('worker-result.json') })],
    env: { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}` }, captureStderr: true });
  assert.equal(stdout, '', 'worker stdout is diagnostic-only and empty for console diagnostics');
  const built = JSON.parse(await readFile(fixture.path('worker-result.json'), 'utf8'));
  assert.equal((await import(pathToFileURL(built.entrypoint))).value, 1);
});

for (const mode of ['fixed', 'old', 'still-broken']) {
  test(`producer capture retry: ${mode}`, { skip: process.platform !== 'linux' }, async t => {
    const { native, repoDir, cliDir, entry, compilers, env, stacks } = await createProducerFixture(t);
    await writeFile(entry, 'this is invalid syntax !');
    const locator = join(cliDir, 'src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts');
    const repair = mode === 'old' ? '' : `writeFileSync(${JSON.stringify(entry)}, ${JSON.stringify(mode === 'fixed' ? 'export const value = 42;' : 'this is invalid syntax !')});`;
    await writeFile(locator, `import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
      const attempts = ${JSON.stringify(compilers)};
      const previous = existsSync(attempts) ? JSON.parse(readFileSync(attempts, 'utf8').trim()).slot : null;
      const slot = Number(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT);
      const previousOwnerAlive = previous !== null && existsSync('/proc/' + previous);
      appendFileSync(attempts, JSON.stringify({slot, previousOwnerAlive}) + '\\n');
      ${repair} export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS=[];`);
    let diagnostics = '';
    const stderrStream = new Writable({ write(chunk, _encoding, done) { diagnostics += chunk; done(); } });
    const options = { repoDir, component: 'daemon', env, stackBaseDir: stacks[0], waitForSourceChanges: false, stderrStream };
    if (mode === 'fixed') {
      const built = await native.build(options);
      assert.equal((await import(pathToFileURL(built.entrypoint))).value, 42);
      const attempts = (await readFile(compilers, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      assert.equal(attempts.length, 2, 'the trailing capture must start a fresh admitted producer worker');
      const [first, second] = attempts;
      assert.ok(first.slot > 0 && second.slot > 0, 'both attempts must run under real native admission');
      assert.notEqual(first.slot, second.slot, 'the trailing capture must obtain its own producer admission');
      assert.equal(second.previousOwnerAlive, false, 'the original grant owner must exit before the second compile');
    } else {
      await assert.rejects(native.build(options), { code: 'source_runtime_producer_failed' });
    }
    assert.equal((diagnostics.match(/phase=input-capture /g) ?? []).length, mode === 'old' ? 1 : 2,
      'only a post-capture edit permits exactly one new producer capture');
    assert.equal((diagnostics.match(/\[source-capture\] retry file="apps\/cli\/src\/index.ts" capturedAt=\S+ fileMtime=\S+/g) ?? []).length,
      mode === 'old' ? 0 : 1, 'one retry diagnostic names the failing source and both timestamps');
  });
}

test('recovering dependency drift does not publish a refusal before the producer settles', { skip: process.platform !== 'linux' }, async t => {
  const { fixture, native, repoDir, entry, env, stacks } = await createProducerFixture(t);
  const { resolveDependencyRefreshLockPath } = await import('../utils/proc/dependency_refresh.mjs');
  const generationPath = `${resolveDependencyRefreshLockPath(repoDir, env)}.generation`;
  await mkdir(dirname(generationPath), { recursive: true });
  await writeFile(generationPath, JSON.stringify({ generation: 'initial', completedGeneration: 'initial' }));
  const witness = fixture.path('drift-once');
  await writeFile(entry, `import {existsSync,writeFileSync} from 'node:fs';
    if (!existsSync(${JSON.stringify(witness)})) {
      writeFileSync(${JSON.stringify(witness)}, 'drifted');
      writeFileSync(${JSON.stringify(generationPath)}, JSON.stringify({generation:'new',completedGeneration:'new'}));
    }
    export const value = 42;`);
  let diagnostics = '';
  const stderrStream = new Writable({ write(chunk, _encoding, done) { diagnostics += chunk; done(); } });
  const built = await native.build({ repoDir, component: 'daemon', env, stackBaseDir: stacks[0], stderrStream });
  assert.equal((await import(pathToFileURL(built.entrypoint))).value, 42);
  assert.doesNotMatch(diagnostics, /^HSTACK_SOURCE_RELOAD_REFUSAL=/m,
    'a worker with a trailing pass available cannot publish a terminal reload refusal');
});


test('repo-dev daemon finishes one captured build while source edits and dependency refresh arrive', { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
  const { fixture, native, repoDir, cliDir, entry, env } = await createProducerFixture(t);
  const stackName = 'repo-dev-a1cc5e0671';
  const stackBaseDir = fixture.path(`stacks/${stackName}`);
  const stackEnv = { ...env, HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: stackName };
  await writeFile(join(repoDir, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  const { createDependencyGeneration, flipDependencyGeneration } = await import('../utils/proc/dependency_generations.mjs');
  const install = async () => {
    const generation = await createDependencyGeneration(repoDir);
    for (const dir of ['', 'apps/cli']) await mkdir(join(generation.genRoot, dir, 'node_modules'), { recursive: true });
    await symlink(dirname(createRequire(import.meta.url).resolve('esbuild/package.json')),
      join(generation.genRoot, 'apps/cli/node_modules/esbuild'), 'dir');
    return generation;
  };
  await flipDependencyGeneration(repoDir, await install());
  const { resolveDependencyRefreshLockPath } = await import('../utils/proc/dependency_refresh.mjs');
  const generationPath = `${resolveDependencyRefreshLockPath(repoDir, stackEnv)}.generation`;
  await mkdir(dirname(generationPath), { recursive: true });
  await writeFile(generationPath, JSON.stringify({ generation: 'initial', completedGeneration: 'initial' }));

  const started = fixture.path('started');
  const release = fixture.path('release');
  const watcher = watch(fixture.root);
  t.after(() => watcher.close());
  const captured = new Promise((resolve, reject) => {
    watcher.on('error', reject);
    watcher.on('change', (_event, name) => { if (name === 'started') resolve(); });
  });
  await writeFile(join(cliDir, 'src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts'),
    `import {writeFileSync,existsSync} from 'node:fs'; writeFileSync(${JSON.stringify(started)},'captured'); while(!existsSync(${JSON.stringify(release)})) await new Promise(resolve=>setTimeout(resolve,10)); export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS=[];`);

  const refresh = wait => withDependencyRefreshLock({ installDir: repoDir, env: stackEnv, wait }, async () => {
    await markDependencyMutation({ installDir: repoDir, env: stackEnv });
    await flipDependencyGeneration(repoDir, await install());
  });
  const options = { repoDir, component: 'daemon', env: stackEnv, stackBaseDir, devStartup: true, signal: t.signal };
  const build = native.build(options);
  const firstCapture = await Promise.race([captured.then(() => true), build.then(() => false)]);
  assert.equal(firstCapture, true);
  let refreshRefusal;
  try {
    await writeFile(entry, 'export const value = 2;');
    await refresh(false).catch(error => { refreshRefusal = error; });
  } finally {
    await writeFile(release, 'release');
  }
  const first = await build;
  assert.equal((await import(pathToFileURL(first.entrypoint))).value, 1, 'the admitted build publishes its captured source');
  assert.match(refreshRefusal?.message ?? '', /busy with consumer/, 'the dependency owner protects the captured inputs until publication');
  assert.equal(first.runtimeDependencyClosure?.captured, true, 'the resulting daemon can start after the writer is admitted');

  await refresh(true);
  assert.equal((await import(`${pathToFileURL(first.entrypoint).href}?after-refresh`)).value, 1);
  const second = await native.build(options);
  assert.equal((await import(pathToFileURL(second.entrypoint))).value, 2, 'the next reload consumes the newer inputs');
  assert.notEqual(second.entrypoint, first.entrypoint);
  assert.equal(JSON.parse(await readFile(join(stackBaseDir, 'source-runtime/selected-daemon.json'), 'utf8')).entrypoint, second.entrypoint);
});

test('a same-source daemon restart joins the producer already building for the superseded start',
  { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
    const { fixture, native, repoDir, cliDir, compilers, env } = await createProducerFixture(t);
    const stackName = 'repo-dev-a1cc5e0671';
    const stackBaseDir = fixture.path(`stacks/${stackName}`);
    const options = { repoDir, stackBaseDir, component: 'daemon', devStartup: true,
      env: { ...env, HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: stackName } };
    const release = fixture.path('release-compiler');
    await writeFile(join(cliDir, 'src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts'), `
      import { appendFileSync, existsSync } from 'node:fs';
      import { watch } from 'node:fs/promises';
      appendFileSync(${JSON.stringify(compilers)}, 'daemon\\n');
      if (!existsSync(${JSON.stringify(release)})) for await (const event of watch(${JSON.stringify(fixture.root)})) {
        if (event.filename === 'release-compiler' || existsSync(${JSON.stringify(release)})) break;
      }
      export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS = [];
    `);
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const watcher = watch(fixture.root, (_event, name) => { if (name === 'compilers') entered(); });
    t.after(() => watcher.close());
    const first = await beginPendingSourceStart({ stackBaseDir, repoDir, env: options.env });
    t.after(() => first.dispose());
    const predecessor = native.build({ ...options, pending: first });
    void predecessor.catch(() => {});
    let successor;
    try {
      await Promise.race([started, predecessor.then(() => assert.fail('producer completed before the compiler gate'))]);
      const superseded = new Promise(resolve => first.signal.addEventListener('abort', resolve, { once: true }));
      const replacement = await beginPendingSourceStart({ stackBaseDir, repoDir, env: options.env });
      t.after(() => replacement.dispose());
      successor = native.build({ ...options, pending: replacement });
      void successor.catch(() => {});
      await superseded;
    } finally {
      await writeFile(release, 'ready');
    }
    const built = await successor;
    await assert.rejects(predecessor, { code: 'ESOURCESTARTSUPERSEDED' });
    assert.ok(existsSync(built.entrypoint));
    assert.equal(await readFile(compilers, 'utf8'), 'daemon\n', 'the replacement must adopt the running build');
  });

test('a source producer releases its CPU slot before payload sharing and keeps publication custody',
  { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
    const { fixture, native, repoDir, entry, env } = await createProducerFixture(t);
    const options = { repoDir, stackBaseDir: fixture.path('stacks/repo-producer'), component: 'daemon', env };
    await native.build(options);
    await writeFile(entry, 'export const value = 2;');
    const started = fixture.path('sharing-started');
    const release = fixture.path('sharing-release');
    const preload = fixture.path('hold-sharing.mjs');
    await writeFile(preload, `
      import fs, { existsSync, writeFileSync } from 'node:fs';
      import { watch } from 'node:fs/promises';
      import { syncBuiltinESMExports } from 'node:module';
      if (process.argv[1] === ${JSON.stringify(native.runtimePath)}) {
        const mkdtemp = fs.promises.mkdtemp;
        fs.promises.mkdtemp = async (prefix, ...args) => {
          if (prefix.endsWith('/.immutable-payload-')) {
            writeFileSync(${JSON.stringify(started)}, 'sharing');
            if (!existsSync(${JSON.stringify(release)})) for await (const event of watch(${JSON.stringify(fixture.root)})) {
              if (event.filename === 'sharing-release' || existsSync(${JSON.stringify(release)})) break;
            }
          }
          return await mkdtemp(prefix, ...args);
        };
        syncBuiltinESMExports();
      }
    `);
    let entered;
    const sharing = new Promise(resolve => { entered = resolve; });
    const watcher = watch(fixture.root, (_event, name) => { if (name === 'sharing-started') entered(); });
    t.after(() => watcher.close());
    const replacement = native.build({ ...options, env: { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS} --import=${pathToFileURL(preload)}` } });
    try {
      await Promise.race([sharing, replacement.then(() => assert.fail('producer published before the sharing gate'))]);
      assert.equal((await native.brokerStatus()).reservedCpuCores, 0, 'payload sharing must leave the CPU exemption available');
      assert.ok(existsSync(fixture.path('stacks/source-bundles/build-producer.lock')), 'the producer lease covers publication');
    } finally {
      await writeFile(release, 'ready');
      await replacement;
    }
  });

test('repo-dev default daemon startup enters the existing reload preparation tier', { skip: process.platform !== 'linux' }, async t => {
  const childProcess = (await import('node:child_process')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { prepareDevDaemonSourceRuntime } = await import('../utils/dev/daemon.mjs');
  const { buildSourceRuntimeBundle } = await import('./build_source_runtime.mjs');
  const files = await createTempFixture(t, { prefix: 'repo-dev-daemon-admission-' });
  const repoDir = files.path('repo');
  await mkdir(repoDir, { recursive: true });
  await writeFile(join(repoDir, 'package.json'), '{}');
  const stackName = 'repo-dev-a1cc5e0671';
  const stackBaseDir = files.path('stacks/' + stackName);
  const env = { HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: stackName };
  const admissions = [];
  const captureAdmission = (args, options) => {
    const startup = args.indexOf('--dev-startup');
    if (startup === -1) return;
    admissions.push({
      className: args[startup + 3],
      preparesClass: options.env.HAPPIER_ADMISSION_PREPARES_CLASS,
    });
    throw Object.assign(new Error('captured producer admission'), { code: 'EPROBEADMISSION' });
  };
  const { fork, spawn } = childProcess;
  t.mock.method(childProcess, 'fork', (entry, args, options) => {
    if (args[0] === '--happier-foreground-custody') captureAdmission(JSON.parse(args[1]).args, options);
    return fork(entry, args, options);
  });
  t.mock.method(childProcess, 'spawn', (command, args, options) => {
    captureAdmission(args, options);
    return spawn(command, args, options);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(prepareDevDaemonSourceRuntime({ sourceRuntimeOptions: { repoDir, stackBaseDir }, env },
      { logger: { log() {} } }), error => error.reason === 'EPROBEADMISSION');
    await assert.rejects(buildSourceRuntimeBundle({ repoDir, stackBaseDir, component: 'daemon', env }),
      error => error.reason === 'EPROBEADMISSION');
    assert.deepEqual(admissions, [
      { className: 'source-bundle', preparesClass: 'source-reload' },
      { className: 'source-bundle', preparesClass: undefined },
    ]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('shared database preflight refuses missing migrations before producer build admission', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const childProcess = (await import('node:child_process')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { prepareSourceRuntimeProducer } = await import('./build_source_runtime.mjs');
  const files = await createTempFixture(t, { prefix: 'reload-shared-preflight-' });
  const repoDir = files.path('repo');
  const migration = '20261113180000_pending';
  const catalog = join(repoDir, 'apps/server/prisma/sqlite/migrations', migration);
  await mkdir(catalog, { recursive: true });
  await writeFile(join(catalog, 'migration.sql'), 'SELECT 1;');
  await writeFile(join(repoDir, 'package.json'), '{}');
  const databasePath = files.path('source.sqlite');
  const database = new DatabaseSync(databasePath);
  database.exec('CREATE TABLE _prisma_migrations (migration_name TEXT, checksum TEXT, finished_at TEXT, rolled_back_at TEXT)');
  database.close();
  // A mirror may contain another lane's untracked migration after HEAD was
  // described. Only the selected revision's catalog belongs to this reload.
  const git = (...args) => execFileSync('git', ['-C', repoDir, ...args]);
  git('init', '--quiet');
  await writeFile(join(repoDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  git('add', 'package.json', 'pnpm-lock.yaml');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'base');
  const { resolveSourceRevision } = await import('./source_revision.mjs');
  const sourceRevision = await resolveSourceRevision({ repoDir, rev: 'HEAD', overlay: ['pnpm-lock.yaml'],
    fullTree: true, outputDir: files.path('revisions') });
  let admissions = 0;
  for (const method of ['spawn', 'fork']) t.mock.method(childProcess, method, () => {
    admissions += 1;
    throw Object.assign(new Error('producer admission reached'), { code: 'EPROBEADMISSION' });
  });
  syncBuiltinESMExports();
  try {
    const request = { repoDir, stackBaseDir: files.path('stacks/qa'),
      components: [{ component: 'server', dbProvider: 'sqlite' }],
      env: { HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'repo-producer', HAPPIER_STACK_SOURCE_MIRROR: '1',
        HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'source-owner', HAPPIER_DB_PROVIDER: 'sqlite',
        DATABASE_URL: `file:${databasePath}` } };
    await assert.rejects(prepareSourceRuntimeProducer(request), error =>
      error.code === 'ESHAREDDBMIGRATIONSMISSING' && error.missingMigrations.includes(migration));
    assert.equal(admissions, 0, 'a known missing migration queues no producer work');
    await assert.rejects(prepareSourceRuntimeProducer({ ...request, sourceRevision }), error =>
      error.reason === 'EPROBEADMISSION');
    assert.equal(admissions, 1, 'an untracked checkout migration cannot refuse a revision plus overlay before capture');
    const applied = new DatabaseSync(databasePath);
    applied.prepare('INSERT INTO _prisma_migrations VALUES (?, ?, ?, ?)').run(migration, '', 'done', null);
    applied.close();
    await assert.rejects(prepareSourceRuntimeProducer(request), error => error.reason === 'EPROBEADMISSION');
    assert.equal(admissions, 2, 'an applied catalog permits the real build admission');
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('a daemon-only revision publishes the committed entry without generating Home Prisma clients',
  { skip: process.platform !== 'linux' }, async t => {
    const { fixture, native, repoDir, entry, env, stacks } = await createProducerFixture(t);
    await mkdir(join(repoDir, 'apps/server/sources'), { recursive: true });
    await writeFile(join(repoDir, 'apps/server/package.json'), JSON.stringify({ name: '@happier-dev/server', type: 'module' }));
    await writeFile(join(repoDir, 'apps/server/sources/main.light.ts'), 'export const ready = true;');
    await installServerGeneratorFixture(repoDir);
    const gitIn = (...args) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    gitIn('init', '--quiet');
    await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n');
    gitIn('add', '-A');
    gitIn('commit', '--quiet', '-m', 'fixture revision');
    const revision = gitIn('rev-parse', 'HEAD').toString().trim();
    await writeFile(entry, 'export const value = 2;');
    const generatorLog = fixture.path('home-client-generator');

    const daemon = await native.build({ repoDir, stackBaseDir: stacks[0], component: 'daemon',
      sourceRevision: { rev: revision }, dependencyRootDir: repoDir,
      env: { ...env, HSTACK_TEST_GENERATOR_LOG: generatorLog }, signal: t.signal });

    assert.equal(daemon.sourceCapture.revision, revision);
    assert.equal((await import(pathToFileURL(daemon.entrypoint))).value, 1);
    assert.equal(existsSync(generatorLog), false, 'the daemon does not run the Home schema generator');
  });

test('a pinned producer fingerprints and builds with the admitted compiler when the mirror has no compiler', { skip: process.platform !== 'linux' }, async t => {
  const { fixture, native, repoDir, cliDir, entry, env, stacks } = await createProducerFixture(t);
  const gitIn = (...args) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  gitIn('init', '--quiet');
  await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n');
  gitIn('add', '-A');
  gitIn('commit', '--quiet', '-m', 'fixture revision');
  const revision = gitIn('rev-parse', 'HEAD').toString().trim();
  const dependencyRootDir = fixture.path('admitted-install');
  await mkdir(join(dependencyRootDir, 'apps/cli/node_modules'), { recursive: true });
  await writeFile(join(dependencyRootDir, 'package.json'), await readFile(join(repoDir, 'package.json')));
  await rename(join(cliDir, 'node_modules/esbuild'), join(dependencyRootDir, 'apps/cli/node_modules/esbuild'));
  await writeFile(entry, 'const = movingMirror;');
  const { prepareSourceRuntimeProducer } = await import(pathToFileURL(native.runtimePath));
  const { daemon } = await prepareSourceRuntimeProducer({ repoDir, stackBaseDir: stacks[0],
    components: [{ component: 'daemon' }], sourceRevision: { rev: revision }, dependencyRootDir, env, signal: t.signal });
  assert.equal(daemon.sourceCapture.revision, revision);
  assert.equal((await import(pathToFileURL(daemon.entrypoint))).value, 1);
});

test('QA stacks run the committed revision plus only their declared overlay, building each revision once', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, entry, compilers, env, stacks } = await createProducerFixture(t);
  const gitIn = (...args) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  gitIn('init', '--quiet');
  await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n');
  gitIn('add', '-A');
  gitIn('commit', '--quiet', '-m', 'one');
  const head = gitIn('rev-parse', 'HEAD').toString().trim();
  const compiles = async () => (await readFile(compilers, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).length;
  // Another lane's half edit in the shared checkout.
  await writeFile(entry, 'export const value = "other-lane";');
  const options = { repoDir, component: 'daemon', env, waitForSourceChanges: false };
  const { sourceRuntimeProducerBuildLockPath } = await import(pathToFileURL(native.runtimePath));
  const hostBroker = brokerAddress(HOST_ADMISSION_ROOT);
  const connect = Socket.prototype.connect;
  t.mock.method(Socket.prototype, 'connect', function (...args) {
    const [destination] = Array.isArray(args[0]) ? args[0] : args;
    assert.notEqual(destination?.path ?? destination, hostBroker, 'the source fixture must use its private broker');
    return connect.apply(this, args);
  });
  const { promise: queued, resolve: reportQueued } = Promise.withResolvers();
  const writeStderr = process.stderr.write;
  t.mock.method(process.stderr, 'write', function (chunk, ...args) {
    if (chunk.toString().includes('waiting for admission (class=source-bundle')) reportQueued('queued');
    return writeStderr.call(this, chunk, ...args);
  });
  let replacement;
  await withWorkspaceBundleLock(async () => {
    // Simulate the incumbent producer's custody through final retirement.
    replacement = native.build({
      ...options, stackBaseDir: stacks[0], sourceRevision: { rev: head }, signal: t.signal,
    });
    const outcome = await Promise.race([queued, replacement.then(() => 'built')]);
    assert.equal(outcome, 'queued', 'a committed candidate must wait for the incumbent producer to finish');
    assert.equal((await native.brokerStatus()).waitingCount, 1, 'the candidate is queued on the private broker');
    assert.equal(await compiles(), 0, 'waiting revision builds no payload');
  }, { lockPath: sourceRuntimeProducerBuildLockPath(stacks[0]), env, signal: t.signal });
  const [first, peer] = await Promise.all([replacement, native.build({
    ...options, stackBaseDir: stacks[1], sourceRevision: { rev: head }, signal: t.signal,
  })]);
  assert.equal(peer.entrypoint, first.entrypoint, 'equal concurrent revision inputs adopt one build');
  assert.equal((await import(pathToFileURL(first.entrypoint))).value, 1, 'other lanes’ uncommitted bytes never enter a QA build');
  assert.equal(first.sourceCapture.revision, head);
  assert.equal(await compiles(), 1);
  const second = await native.build({ ...options, stackBaseDir: stacks[1], sourceRevision: { rev: head } });
  assert.equal(second.entrypoint, first.entrypoint, 'an already built revision is adopted');
  assert.equal(await compiles(), 1, 'adopting a built revision compiles nothing');
  // This Stack declares its own uncommitted file: only it is layered on the revision.
  const overlay = { overlay: ['apps/cli/src/index.ts'] };
  const layered = await native.build({ ...options, stackBaseDir: stacks[0], sourceRevision: overlay });
  assert.equal((await import(pathToFileURL(layered.entrypoint))).value, 'other-lane');
  assert.equal(layered.sourceCapture.revision, head);
  assert.match(layered.sourceCapture.overlayDigest, /^[a-f0-9]{64}$/);
  assert.equal(await compiles(), 2);
  assert.equal((await native.build({ ...options, stackBaseDir: stacks[1], sourceRevision: overlay })).entrypoint, layered.entrypoint);
  assert.equal(await compiles(), 2, 'the same revision and overlay build once');
  const latest = await native.build({ ...options, stackBaseDir: stacks[1] });
  assert.equal(latest.entrypoint, first.entrypoint, 'an overlay build never becomes the latest built revision');
  assert.equal(await compiles(), 2);
  // The producer's own source-dev Stack stays on the live checkout (Systemic 08:48Z boundary).
  const producerStack = join(dirname(stacks[0]), 'repo-producer');
  await writeFile(entry, 'export const value = "live-edit";');
  const live = await native.build({ ...options, stackBaseDir: producerStack });
  assert.equal((await import(pathToFileURL(live.entrypoint))).value, 'live-edit');
  assert.equal(live.sourceCapture.revision, undefined, 'a source-dev Stack never takes the revision path');
  const selection = await readFile(join(producerStack, 'source-runtime/selected-daemon.json'), 'utf8');
  const rolling = await native.build({ ...options, stackBaseDir: producerStack, sourceRevision: { rev: head } });
  assert.equal(rolling.entrypoint, first.entrypoint, 'the rolling producer adopts the built revision for consumers');
  assert.equal(await readFile(join(producerStack, 'source-runtime/selected-daemon.json'), 'utf8'), selection,
    'a revision built for consumers is never selected into the source-dev Stack');
});

test('an exact daemon revision adopts the identical checkout capture', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, entry, compilers, env, stacks } = await createProducerFixture(t);
  const gitIn = (...args) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  gitIn('init', '--quiet');
  await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n');
  const unused = join(dirname(entry), 'unused.ts');
  await writeFile(unused, 'export const unused = 1;');
  gitIn('add', '-A');
  gitIn('commit', '--quiet', '-m', 'one');
  const rev = gitIn('rev-parse', 'HEAD').toString().trim();
  const options = { repoDir, component: 'daemon', env: { ...env, HAPPIER_STACK_RUNTIME_MODE: 'source-snapshot' } };
  // The full capture locator differs, but the revision consumes the same bytes.
  await writeFile(unused, 'export const unused = 2;');
  const checkout = await native.build({ ...options, stackBaseDir: join(dirname(stacks[0]), 'repo-producer') });
  assert.equal(checkout.sourceCapture.revision, undefined);

  const exact = { ...options, stackBaseDir: stacks[0], sourceRevision: { rev } };
  const adopted = await native.build(exact);
  assert.equal(adopted.entrypoint, checkout.entrypoint, 'the revision does not emit another daemon');
  assert.equal(adopted.sourceCapture.revision, rev);
  assert.equal((await readFile(compilers, 'utf8')).trim().split('\n').length, 1);

  const { readLatestBuiltSourceRevision } = await import('./build_source_runtime.mjs');
  assert.equal(await readLatestBuiltSourceRevision({ repoDir, stackBaseDir: stacks[0] }), rev);
  await writeFile(entry, 'export const value = 2;');
  const repeated = await native.build(exact);
  assert.equal(repeated.entrypoint, checkout.entrypoint);
  assert.equal(repeated.sourceCapture.revision, rev);
});

test('a plain reload adopts the latest built revision after HEAD moves; --rev=HEAD builds the new commit once', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, entry, compilers, env, stacks } = await createProducerFixture(t);
  const gitIn = (...args) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  gitIn('init', '--quiet');
  await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n');
  gitIn('add', '-A');
  gitIn('commit', '--quiet', '-m', 'one');
  const first = gitIn('rev-parse', 'HEAD').toString().trim();
  const compiles = async () => (await readFile(compilers, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).length;
  await native.build({ repoDir, component: 'daemon', env, stackBaseDir: stacks[1], sourceRevision: { rev: first } });
  await writeFile(entry, 'export const value = 2;');
  gitIn('commit', '--quiet', '-am', 'two');
  const second = gitIn('rev-parse', 'HEAD').toString().trim();
  const reload = async args => {
    let capture;
    await native.prepareReload({ repoDir, stackName: 'qa-one', stackBaseDir: stacks[0], onHost: true,
      args: ['--no-ui', '--no-server', ...args], env: { ...env, HAPPIER_STACK_DAEMON: '1', HAPPIER_SERVER_URL: 'http://127.0.0.1:45454' },
      onPrepared({ sourceCaptures }) { capture = sourceCaptures.daemon; } });
    return capture;
  };
  assert.equal((await reload([])).revision, first, 'the default is the latest built revision');
  assert.equal(await compiles(), 1, 'a plain reload after HEAD moved compiles nothing');
  assert.equal((await reload(['--rev=HEAD'])).revision, second);
  assert.equal(await compiles(), 2);
  assert.equal((await reload([])).revision, second, 'the new build is now the latest built revision');
  assert.equal(await compiles(), 2);
});

test('a QA reload selects the newest built revision, else HEAD, whatever an old green record says', { skip: process.platform !== 'linux' }, async t => {
  const { native, repoDir, entry, env, stacks, fixture } = await createProducerFixture(t);
  const gitIn = (...args) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  gitIn('init', '--quiet');
  await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n');
  gitIn('add', '-A');
  gitIn('commit', '--quiet', '-m', 'old');
  const old = gitIn('rev-parse', 'HEAD').toString().trim();
  // Left behind by the removed green check.
  const greenDir = join(resolveRepoStackIdentity({ repoRoot: repoDir, stacksStorageRoot: dirname(stacks[0]) }).stackBaseDir, 'qa-green');
  await mkdir(greenDir, { recursive: true });
  await writeFile(join(greenDir, 'green.json'), JSON.stringify({ revision: old, checkedAt: '2026-12-06T00:00:00Z' }));
  await writeFile(entry, 'export const value = 2;');
  gitIn('commit', '--quiet', '-am', 'new');
  const head = gitIn('rev-parse', 'HEAD').toString().trim();
  const reload = async (args = [], extraEnv = {}) => {
    let capture;
    await native.prepareReload({ repoDir, stackName: 'qa-one', stackBaseDir: stacks[0], onHost: true,
      args: ['--no-ui', '--no-server', ...args],
      env: { ...env, HAPPIER_STACK_QA_DAEMON_TARGETS: 'worker', HAPPIER_STACK_SOURCE_TREES: '0', HAPPIER_STACK_DAEMON: '1', HAPPIER_SERVER_URL: 'http://127.0.0.1:45454', ...extraEnv },
      onPrepared({ sourceCaptures }) { capture = sourceCaptures.daemon; } });
    return capture;
  };
  assert.equal((await reload()).revision, head, 'nothing is built yet, so HEAD');
  gitIn('commit', '--quiet', '--allow-empty', '-m', 'newer');
  const newer = gitIn('rev-parse', 'HEAD').toString().trim();
  assert.equal((await reload()).revision, head, 'the newest built revision');
  assert.equal((await reload([`--rev=${old}`])).revision, old);
  assert.equal((await reload(['--overlay='])).revision, newer, 'an explicit empty overlay still selects source explicitly');
  await writeFile(entry, 'export const value = 3;');
  const overlay = await reload(['--overlay=apps/cli/src/index.ts']);
  assert.equal(overlay.revision, newer);
  assert.ok(overlay.overlayDigest, 'the explicit overlay remains part of the selected descriptor');
  assert.equal((await reload([], { HAPPIER_STACK_SOURCE_OVERLAY: 'apps/cli/src/index.ts' })).overlayDigest, overlay.overlayDigest);
  const { resolveSourceRevisionIdentity, writeSourceRevisionDescriptor } = await import('./source_revision.mjs');
  const descriptor = await writeSourceRevisionDescriptor({ repoDir,
    identity: await resolveSourceRevisionIdentity({ repoDir, rev: head, overlay: [] }), outputDir: fixture.path('descriptor') });
  assert.equal((await reload([`--source-revision=${descriptor}`])).revision, head, 'a recorded controller descriptor wins');
  const live = await native.build({ repoDir, component: 'daemon', env,
    stackBaseDir: join(dirname(stacks[0]), 'repo-producer') });
  assert.equal(live.sourceCapture.revision, undefined, 'source-dev retains checkout capture');
  assert.equal((await import(pathToFileURL(live.entrypoint))).value, 3);
});
