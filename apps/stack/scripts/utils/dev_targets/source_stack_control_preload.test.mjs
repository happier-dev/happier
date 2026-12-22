// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { buildRemoteExecCommand, resolveRemoteCommandPolicy } from './remote_commands.mjs';
import * as stackControl from './source_stack_control.mjs';
import { defaultSpawnProcess } from './executor.mjs';
import { inspectDependencyInputs } from '../proc/dependency_refresh.mjs';
import { resolvePnpmCommandInvocation } from '../../../../../scripts/workspaces/execPnpmCommand.mjs';
import { REVISION_DEPENDENCIES_MISMATCH_CODE } from '../../build/source_revision_install.mjs';

const execFileAsync = promisify(execFile);

test('live observation reads legacy source selections through the repository source loader', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-legacy-source-observation-' });
  const { buildRemoteRuntimeSnapshotProbeCommand, resolveRemoteStackStatePaths } = await import('./remote_commands.mjs');
  const target = { name: 'loopback', platform: 'posix', repoDir: fixture.path('mirror'), cliHomeDir: fixture.path('home') };
  const options = { stackName: 'disposable', runtimeMode: 'source-snapshot', services: { daemon: true }, observeLive: true };
  const paths = resolveRemoteStackStatePaths(target, options);
  const identity = { selected: 'incumbent-daemon', loaded: 'incumbent-daemon' };
  const write = async (path, contents) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  };
  await write(join(paths.stackBaseDir, 'stack.runtime.json'), '{}');
  await write(join(target.repoDir, 'packages/cli-common/registerSourceRuntime.mjs'),
    `import ${JSON.stringify(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href)};`);
  const infoDir = join(target.repoDir, 'apps/stack/scripts/stack');
  await write(join(infoDir, 'package.json'), '{"type":"module"}');
  await write(join(infoDir, 'identity.ts'), `export const identity = ${JSON.stringify(identity)};`);
  await write(join(infoDir, 'stack_info_snapshot.mjs'), `
    import { identity } from './identity.js';
    export function readStackInfoSnapshot() {
      return { runtime: { sourceRuntimeIdentities: { daemon: identity }, components: { daemon: { running: true } } } };
    }
  `);
  const observed = await execFileAsync('bash', ['-c', buildRemoteRuntimeSnapshotProbeCommand(target, options)],
    { env: { ...process.env, NODE_OPTIONS: '' } });
  assert.deepEqual(JSON.parse(observed.stdout), { sourceRuntimeIdentities: { daemon: identity }, serviceStatus: { daemon: 'running' } });
});

test('a pinned preparation worker loads the committed entry and preload before reading the moving product checkout', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-control-' });
  const entry = './apps/stack/scripts/runtime/launch/prepareSourceRuntimeReload.mjs';
  const bootstrap = 'apps/stack/bin/localSourceRuntimeBootstrap.mjs';
  const mirror = fixture.path('mirror');
  const toolingRoot = fixture.path('committed');
  const paths = [
    ['mirror', bootstrap, 'const = movingBootstrap;\n'],
    ['mirror', entry, 'const = movingWorker;\n'],
    ['committed', bootstrap, 'globalThis.loadedCommittedPreload = true;\n'],
    ['committed', entry, `
      import assert from 'node:assert/strict';
      import { fileURLToPath } from 'node:url';
      assert.equal(process.argv[1], fileURLToPath(import.meta.url));
      assert.equal(process.argv[2], '--worker');
      assert.equal(globalThis.loadedCommittedPreload, true);
      console.log(JSON.parse(process.argv[3]).repoDir);
    `],
  ];
  for (const [tree, relative, contents] of paths) {
    const path = fixture.path(tree, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
  for (const tree of [mirror, toolingRoot]) {
    for (const source of ['remote_execution_custody.sh', 'native_execution_signals.sh',
      '../proc/native_process_identity.sh', '../proc/native_process_priority.sh']) {
      const path = resolve(tree, 'apps/stack/scripts/utils/dev_targets', source);
      await mkdir(dirname(path), { recursive: true });
      await copyFile(new URL(source, import.meta.url), path);
    }
  }
  const target = { name: 'local', platform: 'linux', repoDir: mirror, cliHomeDir: fixture.path('home') };
  const commandArgs = [process.execPath, '--conditions=happier-source',
    `--import=./${bootstrap}`, entry, '--worker', JSON.stringify({ repoDir: mirror })];
  const commandPolicy = resolveRemoteCommandPolicy(commandArgs, { cwd: mirror, repoRoot: mirror });
  const command = buildRemoteExecCommand(target, { executionId: 'pinned-prepare-test', toolingRepoDir: toolingRoot,
    commandArgs, commandPolicy });
  const launched = await execFileAsync('bash', ['-c', command], { env: { ...process.env, NODE_OPTIONS: '' } });
  assert.equal(launched.stdout.trim(), mirror);
});

test('placed tooling refusal keeps the dependency error ahead of the Node footer', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-control-refusal-' });
  const git = (...args) => execFileAsync('git', args, { cwd: fixture.root });
  await git('init', '--quiet');
  await git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet',
    '--allow-empty', '-m', 'fixture');
  const revision = (await git('rev-parse', 'HEAD')).stdout.trim();
  const target = { name: 'loopback', platform: 'posix', ssh: 'loopback', repoDir: fixture.path('mirror'),
    cliHomeDir: fixture.path('state') };
  const secret = 'fixture-secret-value';
  const env = { ...process.env, HAPPIER_FIXTURE_TOKEN: secret };
  const preparation = stackControl.createRemoteStackControlPreparation({
    repoDir: fixture.root, stackBaseDir: fixture.path('controller'), stackName: 'disposable', revision, env,
    signal: new AbortController().signal,
  }, {
    async runProcess() { return { code: 0 }; },
    async transferFile() {},
    spawnProcess(options) {
      return defaultSpawnProcess({
        ...options,
        command: process.execPath,
        args: ['--eval', `throw Object.assign(new Error(
          '[local] dependencies need refresh (unfinished-installation) ' + process.env.HAPPIER_FIXTURE_TOKEN
        ), { code: 'HAPPIER_DEPENDENCIES_NEED_REFRESH' });`],
        persistOutput: false,
      });
    },
  });
  t.after(() => preparation.close());
  await assert.rejects(preparation.forTarget(target), error => {
    assert.match(error.message, /Error: \[local\] dependencies need refresh \(unfinished-installation\)/);
    assert.ok(!error.message.includes(secret));
    return true;
  });
});

test('placed tooling publishes a missing dependency identity once and retains the prepared control',
  { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-control-install-' });
  const repoDir = fixture.path('repository');
  const source = fileURLToPath(new URL('../../../../../', import.meta.url));
  const dependencies = 'node_modules/tooling-fixture/index.mjs';
  const write = async (path, contents) => {
    const file = join(repoDir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
  };
  const installLog = fixture.path('installs.log');
  await write('package.json', JSON.stringify({
    name: 'control-fixture', private: true,
    dependencies: { 'tooling-fixture': 'file:./tooling-fixture' },
    scripts: { postinstall: 'node ./record-install.cjs' },
  }));
  await write('pnpm-workspace.yaml', 'packages: []\nnodeLinker: hoisted\n');
  await write('record-install.cjs', `require('node:fs').appendFileSync(${JSON.stringify(installLog)}, 'installed\\n');`);
  await write('.gitignore', 'node_modules\n');
  await write('tooling-fixture/package.json', '{"name":"tooling-fixture","version":"1.0.0"}');
  await write('tooling-fixture/index.mjs', 'export const witness = "installed";\n');
  const pnpm = resolvePnpmCommandInvocation(['install', '--lockfile-only', '--offline', '--ignore-scripts'], { preferPath: true });
  await execFileAsync(pnpm.command, pnpm.args, { cwd: repoDir });
  for (const path of ['apps/stack/scripts/build', 'apps/stack/scripts/utils', 'packages/cli-common',
    'scripts/workspaces', 'apps/server/scripts/prismaInstallLayout.mjs',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs', '.github/feature-policy']) {
    await cp(join(source, path), join(repoDir, path), { recursive: true,
      filter: file => !/[/\\](?:node_modules|dist|\.git)(?:[/\\]|$)|\.test\./.test(file) });
  }
  const git = (...args) => execFileAsync('git', ['-C', repoDir, ...args]);
  await git('init', '--quiet');
  await git('add', '.');
  await git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture');
  const revision = (await git('rev-parse', 'HEAD')).stdout.trim();
  const target = { name: 'loopback', platform: 'posix', ssh: 'loopback', repoDir, cliHomeDir: fixture.path('state') };
  const env = { ...process.env, NODE_OPTIONS: '' };
  const controlInput = { repoDir, stackBaseDir: fixture.path('controller'),
    stackName: 'disposable', revision, env, signal: new AbortController().signal };
  const transport = {
    async runProcess({ args }) {
      await execFileAsync('bash', ['-c', args.at(-1)], { cwd: fixture.root, env });
      return { code: 0 };
    },
    spawnProcess(options) {
      return defaultSpawnProcess({ ...options, command: 'bash', args: ['-c', options.args.at(-1)], persistOutput: false });
    },
    async transferFile({ localPath, remotePath }) { await copyFile(localPath, remotePath); },
  };
  const start = () => stackControl.createRemoteStackControlPreparation(controlInput, transport);
  const identity = (await inspectDependencyInputs({ installDir: repoDir })).installIdentity;
  const wrongIdentity = '0'.repeat(64);
  await assert.rejects(stackControl.publishRemoteStackControlDependencies({ ...controlInput, target,
    dependencyIdentity: wrongIdentity }, transport), { code: REVISION_DEPENDENCIES_MISMATCH_CODE, dependencyIdentity: identity });
  const preparation = start();
  const { resolveRemoteStackStatePaths } = await import('./remote_commands.mjs');
  const { retainPlacedStackControl, activatePreparedSourceRuntimeSelection, reclaimSourceBundles } = await import('../../build/build_source_runtime.mjs');
  const { beginPendingSourceStart, releasePendingSourceSelection } = await import('../../runtime/shared/pending_source_start.mjs');
  const { readPlacedStackControl, recordSourceSelectionRollback, restoreSourceSelectionRollback,
    settleSourceSelectionRollback } = await import('../../runtime/shared/source_selection_rollback.mjs');
  const { stackBaseDir } = resolveRemoteStackStatePaths(target, { stackName: 'disposable', runtimeMode: 'source-snapshot' });
  const installDir = fixture.path('state/stack-state/source-revision-trees/installs', identity);
  assert.equal(existsSync(installDir), false, 'the worker starts without this identity');
  const competingPreparation = start();
  const pending = await beginPendingSourceStart({ stackBaseDir });
  let retained;
  try {
    const [control, second, competing] = await Promise.all([
      preparation.forTarget(target), preparation.forTarget(target), competingPreparation.forTarget(target),
    ]);
    assert.equal(control, second);
    assert.equal(competing.dependencyRootDir, installDir);
    assert.equal(await readFile(installLog, 'utf8'), 'installed\n');
    assert.equal(await stackControl.publishRemoteStackControlDependencies({ ...controlInput, target,
      dependencyIdentity: identity }, transport), installDir);
    assert.equal(await readFile(installLog, 'utf8'), 'installed\n');
    const { root } = control;
    assert.match(await readFile(join(root, dependencies), 'utf8'), /installed/);
    assert.equal(control.dependencyRootDir, installDir);
    assert.ok((await readdir(`${installDir}.refs`)).length > 0);
    assert.match(await readFile(join(root, 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts'), 'utf8'),
      /EMBEDDED_FEATURE_BUILD_POLICY_RAW/);
    retained = await retainPlacedStackControl({ stackBaseDir, stackControl: control, pending });
    const generated = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';
    assert.equal((await stat(join(retained.root, generated))).ino, (await stat(join(root, generated))).ino);
    const productRoot = fixture.path('runtime-product');
    const runtimeDir = join(productRoot, 'apps', 'cli');
    const entrypoint = join(runtimeDir, 'index.mjs');
    const productIdentity = 'fixture-daemon-runtime';
    await mkdir(runtimeDir, { recursive: true });
    await writeFile(entrypoint, '');
    await writeFile(join(productRoot, 'source-bundle.json'), JSON.stringify({ identity: productIdentity, entrypoint }));
    await activatePreparedSourceRuntimeSelection({ stackBaseDir, pending, components: { daemon: { identity: productIdentity, entrypoint, runtimeDir } },
      stackControl: retained });
    const selection = JSON.parse(await readFile(join(stackBaseDir, 'source-runtime', 'selected-daemon.json'), 'utf8'));
    assert.deepEqual(selection.stackControl, retained);
  } finally {
    await pending.dispose();
    await Promise.all([preparation.close(), competingPreparation.close()]);
  }
  assert.equal((await readdir(fixture.path('state/stack-state'))).some(path => path.startsWith('source-tooling-')), false);
  assert.match(await readFile(join(retained.root, dependencies), 'utf8'), /installed/);
  if (process.platform === 'linux') {
    const reclaim = dryRun => reclaimSourceBundles({ stacksRoot: dirname(stackBaseDir), repoDir, dryRun });
    assert.ok(!(await reclaim(true)).sharedRoots.includes(retained.root));
    await recordSourceSelectionRollback({ stackBaseDir });
    await rm(join(stackBaseDir, 'source-runtime', 'selected-daemon.json'));
    assert.ok(!(await reclaim(true)).sharedRoots.includes(retained.root));
    await restoreSourceSelectionRollback({ stackBaseDir });
    await settleSourceSelectionRollback({ stackBaseDir, reclaim: false });
    await releasePendingSourceSelection({ stackBaseDir, reclaim: false });
    assert.ok((await reclaim(false)).sharedRoots.includes(retained.root));
    await assert.rejects(stat(retained.root), { code: 'ENOENT' });
    assert.equal(readPlacedStackControl({ sourceRoot: join(stackBaseDir, 'source-runtime'), component: 'daemon' },
      { readFileSync, existsSync, join }), null);
  }
});

test('placed activation, rollback and named daemon commands use the runtime’s committed control entry', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-control-lifecycle-' });
  const target = { name: 'loopback', platform: 'linux', ssh: 'loopback', repoDir: fixture.path('mirror'), cliHomeDir: fixture.path('home') };
  const options = { stackName: 'disposable', runtimeMode: 'source-snapshot', services: { server: false, expo: false, daemon: true },
    serverUrl: 'http://127.0.0.1:12345', remoteServerPort: 12345, reuseSourceRuntime: true, preparedSourceReload: true, env: {} };
  const { buildRemoteStackCommand, buildRemoteStackDatabaseIdentityCommand, buildRemoteStackOperationCommand,
    resolveRemoteStackStatePaths } = await import('./remote_commands.mjs');
  const { recordSourceSelectionRollback, restoreSourceSelectionRollback } = await import('../../runtime/shared/source_selection_rollback.mjs');
  const { stackBaseDir, stackEnvPath } = resolveRemoteStackStatePaths(target, options);
  const sourceRoot = join(stackBaseDir, 'source-runtime');
  await mkdir(sourceRoot, { recursive: true });
  await writeFile(stackEnvPath, `HAPPIER_STACK_REPO_DIR=${target.repoDir}\nHAPPIER_STACK_COMMITTED_TOOLING_REPO=${fixture.path('old-worker-tooling')}\n`);
  const controllerEnv = fixture.path('controller.env');
  await writeFile(controllerEnv, `HAPPIER_STACK_COMMITTED_TOOLING_REPO=${fixture.path('controller-tooling')}\n`);
  options.env.HAPPIER_STACK_ENV_FILE = controllerEnv;
  async function control(root, witness) {
    const launcher = join(root, 'apps/stack/bin/hstack.mjs');
    const observer = join(root, 'apps/stack/scripts/utils/dev_targets/runtime_observer.mjs');
    const sourceBootstrap = join(root, 'packages/cli-common/registerSourceRuntime.mjs');
    const database = join(root, 'apps/stack/scripts/stack/stack_database_identity.mjs');
    const dotenv = join(root, 'apps/stack/scripts/utils/env/dotenv.mjs');
    await mkdir(dirname(launcher), { recursive: true });
    for (const name of ['localSourceRuntimeBootstrap.mjs', 'localToolingPackagePin.mjs']) {
      await copyFile(new URL(`../../../bin/${name}`, import.meta.url), join(dirname(launcher), name));
    }
    await mkdir(dirname(observer), { recursive: true });
    await writeFile(launcher, witness === 'moving' ? 'const = malformedStack;\n' : `
      import assert from 'node:assert/strict';
      assert.equal(process.env.HAPPIER_STACK_COMMITTED_TOOLING_REPO, process.cwd());
      if (process.argv[3] === 'start') {
        await import(${JSON.stringify(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href)});
        const { withStackEnv } = await import(${JSON.stringify(new URL('../../stack/stack_environment.mjs', import.meta.url).href)});
        const { spawnSync } = await import('node:child_process');
        await withStackEnv({ stackName: process.argv[4], reconcileDaemonRuntimeState: false, fn: async ({ env }) => {
          const runner = spawnSync(process.execPath, ['-p', 'process.env.HAPPIER_STACK_COMMITTED_TOOLING_REPO'],
            { env, encoding: 'utf8' });
          assert.equal(runner.status, 0, runner.stderr);
          assert.equal(runner.stdout.trim(), process.cwd(), 'named runner must inherit the worker-selected tooling');
        } });
      }
      if (process.argv[3] === 'auth') {
        const { outputSource } = await import('@happier-dev/cli-common/output');
        assert.equal(globalThis.fixtureControlSourceLoaded, true);
        console.log(outputSource + ' ' + process.argv.slice(3).join(' '));
      }
      if (['start','daemon'].includes(process.argv[3])) console.log(${JSON.stringify(witness)} + ' ' + process.argv.slice(3).join(' '));
    `);
    await writeFile(observer, '');
    await mkdir(dirname(sourceBootstrap), { recursive: true });
    await mkdir(dirname(database), { recursive: true });
    await mkdir(dirname(dotenv), { recursive: true });
    await writeFile(sourceBootstrap, 'globalThis.fixtureControlSourceLoaded = true;');
    // Model the worker's workspace link without emitting the default export.
    const outputPackage = join(root, 'node_modules/@happier-dev/cli-common');
    await mkdir(join(outputPackage, 'src'), { recursive: true });
    await writeFile(join(outputPackage, 'package.json'), JSON.stringify({ type: 'module', exports: {
      './output': { 'happier-source': './src/output.js', import: './dist/output.js' },
    } }));
    await writeFile(join(outputPackage, 'src/output.js'), `export const outputSource = ${JSON.stringify(witness)};`);
    await writeFile(dotenv, 'export const parseEnvToObject = () => ({});');
    await writeFile(join(dirname(dotenv), 'env_file.mjs'),
      `export { ensureEnvFileMutated } from ${JSON.stringify(new URL('../env/env_file.mjs', import.meta.url).href)};\n`);
    await writeFile(database, `
      if (!globalThis.fixtureControlSourceLoaded) throw new Error('source registration missing');
      export const readLocalStackDatabaseIdentity = () => ({ witness: ${JSON.stringify(witness)} });
    `);
  }
  await control(target.repoDir, 'moving');
  const selectionFile = join(sourceRoot, 'selected-daemon.json');
  async function select(witness) {
    const root = join(sourceRoot, `tooling-${witness}`);
    await control(root, witness);
    const entrypoint = join(sourceRoot, `daemon-${witness}.js`);
    await writeFile(entrypoint, '');
    await writeFile(selectionFile, JSON.stringify({ entrypoint, stackControl: { root, dependencyRootDir: fixture.path('install'), revision: witness } }));
  }
  await select('incumbent');
  await recordSourceSelectionRollback({ stackBaseDir });
  await select('replacement');
  const run = invocation => {
    const result = execFileAsync('bash', ['-c', invocation.command ?? invocation], { env: { ...process.env,
      HAPPIER_STACK_REPO_DIR: fixture.path('inherited-source'),
      NODE_OPTIONS: `--import=${join(target.repoDir, 'apps/stack/bin/hstack.mjs')}` } });
    if (invocation.input) result.child.stdin.end(invocation.input);
    return result;
  };
  assert.match((await run(buildRemoteStackCommand(target, options))).stdout, /replacement start disposable/);
  assert.match((await run(buildRemoteStackCommand(target, { ...options, sourceSelectionRollback: true }))).stdout, /incumbent start disposable/);
  await restoreSourceSelectionRollback({ stackBaseDir });
  assert.match((await run(buildRemoteStackOperationCommand(target, { ...options, operation: 'auth',
    passthrough: ['login', '--identity=owner'] }))).stdout, /incumbent auth disposable login --identity=owner/);
  assert.match((await run(buildRemoteStackOperationCommand(target, { ...options, operation: 'daemon',
    passthrough: ['start', '--identity=participant'] }))).stdout, /incumbent daemon disposable start --identity=participant/);
  assert.deepEqual(JSON.parse((await run(buildRemoteStackDatabaseIdentityCommand(target, options))).stdout),
    { witness: 'incumbent' });
});
