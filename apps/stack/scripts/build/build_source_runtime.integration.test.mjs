import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, mkdir, writeFile, symlink, rm, lstat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSourceRuntimeBundle, captureSourceWebBuildInputs } from './build_source_runtime.mjs';
import { resolveServerRuntimeLaunchSpec } from '../runtime/launch/resolveServerRuntimeLaunchSpec.mjs';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { installManualGuestPayloadEnv, installSourcePreparationInputs } from '../testkit/core/source_runtime_fixture.mjs';
import { SOURCE_CONDITION, readCliSourceEntries, readWorkspacePackages, createWorkspaceSourceResolver } from '../../../../packages/cli-common/sourceRuntimeEntries.mjs';

function resolveStagedOutputPath(runtime, file) {
  return resolve(runtime.runtimeDir, '../../workspace', file);
}

async function assertRetainedEntrySourceMap(runtime, sourcePath) {
  const javascriptPath = runtime.entrypoint.replace(/\.mjs$/, '.js');
  const javascript = await readFile(javascriptPath, 'utf8');
  const reference = /\/\/# sourceMappingURL=(.+)/.exec(javascript)?.[1];
  assert.ok(reference && !reference.startsWith('data:'), 'staged entry references an external source map');
  await readFile(new URL(reference, pathToFileURL(javascriptPath)), 'utf8');
  const metafile = JSON.parse(await readFile(join(runtime.runtimeDir, 'metafile.json'), 'utf8'));
  // Shared chunks can own all of an entry's code, leaving its own map empty.
  for (const file of Object.keys(metafile.outputs).filter(path => path.endsWith('.map'))) {
    const map = JSON.parse(await readFile(resolveStagedOutputPath(runtime, file), 'utf8'));
    const index = map.sources.findIndex(path => path.endsWith(sourcePath));
    if (index < 0) continue;
    assert.ok(map.sourcesContent[index].length > 0, 'staged map retains captured TypeScript after input retirement');
    return;
  }
  assert.fail('staged runtime graph maps the authored TypeScript entry');
}

test('captured source daemon graph retains env-gated stack debug startup', async t => {
  const sourceRepoDir = fileURLToPath(new URL('../../../../', import.meta.url));
  const fixture = await createTempFixture(t, { prefix: 'happier-source-daemon-debug-' });
  const { repoDir } = await captureSourceWebBuildInputs({
    repoDir: sourceRepoDir, outputDir: fixture.path('inputs'), component: 'daemon',
  });
  const projectDir = join(repoDir, 'apps/cli');
  const requireFromProject = createRequire(join(projectDir, 'package.json'));
  const esbuild = requireFromProject('esbuild');
  t.after(() => esbuild.stop());
  const manifest = JSON.parse(await readFile(join(projectDir, 'package.json'), 'utf8'));
  const { entries } = await readCliSourceEntries({ repoDir, manifest, transform: esbuild.transform });
  const result = await esbuild.build({
    absWorkingDir: repoDir, entryPoints: entries, outdir: fixture.path('output'),
    bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node20',
    conditions: [SOURCE_CONDITION], tsconfig: join(projectDir, 'tsconfig.json'),
    define: { __dirname: '__sourceDirname', __filename: '__sourceFilename' },
    metafile: true, logLevel: 'silent', write: false,
    plugins: [createWorkspaceSourceResolver({
      workspacePackages: await readWorkspacePackages(repoDir), requireFromProject,
    })],
  });
  const inputs = Object.keys(result.metafile.inputs);
  assert.ok(inputs.some(path => path.endsWith('/startStackDebugDirectPeerTransferServer.ts')));
  assert.ok(inputs.some(path => path.endsWith('/transferFinalizeRecoveryFault.ts')));
  assert.equal(inputs.some(path => /(?:^|\/)testkit\//.test(path)), false);
});

test('installed source daemon bundles the real plugin, child-entry, sodium and Ink graph', async t => {
  if (spawnSync('cargo', ['--version'], { stdio: 'ignore' }).error?.code === 'ENOENT') {
    t.skip('Cargo is required to build the native runtime; cargo is missing from PATH (ENOENT)');
    return;
  }
  const repoDir = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
  const outputDir = await mkdtemp('/var/tmp/happier-source-runtime-daemon-');
  const started = performance.now();
  const runtime = await buildSourceRuntimeBundle({ repoDir, outputDir, component: 'daemon' });
  await assertRetainedEntrySourceMap(runtime, 'apps/cli/src/index.ts');
  const elapsedMs = performance.now() - started;
  const metafile = JSON.parse(await readFile(join(runtime.runtimeDir, 'metafile.json'), 'utf8'));
  assert.equal(Object.keys(metafile.inputs).some((file) => /^(apps|packages)\/.*\/dist\//.test(file)), false);
  assert.equal(Object.keys(metafile.inputs).some((file) => /node_modules\/@happier-dev\//.test(file)), false);
  const version = spawnSync(process.execPath, [runtime.entrypoint, '--version'], {
    env: { ...process.env, ...runtime.env, HAPPIER_HOME_DIR: join(outputDir, 'home') }, encoding: 'utf8',
  });
  assert.equal(version.status, 0, version.stderr);
  const plugin = await import(pathToFileURL(join(outputDir, 'packages/plugins/codex/dist/index.js')).href);
  assert.equal(typeof plugin.activate, 'function');
  const registrationOutput = Object.entries(metafile.outputs).find(([, output]) => output.exports.includes('createPluginRegistrationScope'));
  const rightsOutput = Object.entries(metafile.outputs).find(([, output]) => output.exports.includes('derivePluginDaemonContributionRegistrationRights'));
  assert.ok(registrationOutput, 'frozen SDK registration owner is present');
  assert.ok(rightsOutput, 'frozen Protocol registration rights owner is present');
  const { createPluginRegistrationScope } = await import(pathToFileURL(resolveStagedOutputPath(runtime, registrationOutput[0])).href);
  const { derivePluginDaemonContributionRegistrationRights } = await import(pathToFileURL(resolveStagedOutputPath(runtime, rightsOutput[0])).href);
  for (const agent of ['claude', 'codex']) {
    const pluginDir = join(outputDir, 'packages/plugins', agent);
    const declaration = JSON.parse(await readFile(join(pluginDir, '.happier-plugin/plugin.json'), 'utf8'));
    const executable = await import(pathToFileURL(join(pluginDir, 'dist/index.js')).href);
    const scope = createPluginRegistrationScope({
      pluginId: declaration.id,
      target: { realm: 'daemon' },
      rights: derivePluginDaemonContributionRegistrationRights(declaration.contributes),
    });
    try {
      await executable.activate(scope.api);
      const registration = scope.commit().find((entry) => entry.family === 'agents' && entry.localId === agent);
      assert.ok(registration?.value.cliAuth, `${agent} CLI auth is admitted by its frozen declaration`);
      assert.ok(registration?.value.providerBinding, `${agent} provider binding survives complete activation`);
    } finally {
      await scope.dispose();
    }
  }
  const codexDir = join(outputDir, 'packages/plugins/codex');
  const codexDeclaration = JSON.parse(await readFile(join(codexDir, '.happier-plugin/plugin.json'), 'utf8'));
  const runnerDeclaration = codexDeclaration.runtime.agentFactories.find(factory => factory.localAgentId === 'codex');
  assert.ok(runnerDeclaration, 'frozen declaration retains the authored Codex runner locator');
  const runner = await import(pathToFileURL(join(codexDir, runnerDeclaration.normalizedModulePath)).href);
  assert.equal(typeof runner[runnerDeclaration.locator.export], 'function');
  const engineOutput = Object.entries(metafile.outputs).find(([, output]) =>
    output.entryPoint?.endsWith('packages/plugins/codex/src/agent/runtime/engine.ts'));
  assert.ok(engineOutput, 'the lazy Codex engine is retained as an executable chunk');
  const engine = await import(pathToFileURL(resolveStagedOutputPath(runtime, engineOutput[0])).href);
  assert.equal(typeof engine.createCodexAgentRuntime, 'function');
  const childEnvironment = { ...process.env, ...runtime.env, HAPPIER_HOME_DIR: join(outputDir, 'home') };
  const runnerResponse = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    // The warm runner can load snapshot operations before it loads the hosted runtime.
    await import(process.argv[1]);
    await import(process.argv[2]);
    const { AgentRuntimeDaemonServiceResponseV1Schema: responseSchema } = await import(process.argv[3]);
    for (const result of [
      { kind: 'mcp.plugin.prepared', items: [] },
      { kind: 'mcp.plugin.closed' },
      { kind: 'execution_run.native_offered_model', model: { id: 'fixture', name: 'Fixture' } },
    ]) {
      const envelope = { ok: true, result };
      assert.deepEqual(responseSchema.parse(envelope), envelope);
    }
    assert.equal(responseSchema.safeParse({
      ok: true, result: { kind: 'execution_run.native_offered_model', model: { id: 'fixture' } },
    }).success, false);
  `, ...['RUNNER_EXECUTION_RUN_SNAPSHOT_RESULTS', 'runHostSessionRuntime', 'AgentRuntimeDaemonServiceResponseV1Schema'].map(name => {
    const entry = Object.entries(metafile.outputs).find(([, output]) => output.exports.includes(name));
    assert.ok(entry, `staged graph exports ${name}`);
    return pathToFileURL(resolveStagedOutputPath(runtime, entry[0])).href;
  })], { env: childEnvironment, encoding: 'utf8' });
  assert.equal(runnerResponse.status, 0, runnerResponse.stderr);
  const libraryAndVoice = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    const library = await import(${JSON.stringify(pathToFileURL(join(runtime.cliDir, 'package-dist/lib.mjs')).href)});
    assert.equal(typeof library.ApiClient, 'function');
    const voice = await import(${JSON.stringify(pathToFileURL(join(runtime.cliDir, 'package-dist/daemon/voiceInference/runtime/packagedVoiceInferenceRuntime.mjs')).href)});
    assert.equal(typeof voice.voiceInferenceRuntimeEngine.warmModel, 'function');
    await assert.rejects(voice.voiceInferenceRuntimeEngine.warmModel({signal:AbortSignal.abort()}));
  `], { env: childEnvironment, encoding: 'utf8' });
  assert.equal(libraryAndVoice.status, 0, libraryAndVoice.stderr);
  for (const path of ['package-dist/mcp/bridges/happierMcpStdioBridge.mjs', 'package-dist/mcp/launchers/stdioMcpServerLauncher.mjs']) {
    const child = spawnSync(process.execPath, [join(runtime.cliDir, path)], {
      env: { ...childEnvironment, HAPPIER_HTTP_MCP_URL: '', HAPPIER_MCP_STDIO_LAUNCHER_CONFIG_FILE: '' }, encoding: 'utf8',
    });
    assert.equal(child.status, 2, child.stderr);
    assert.match(child.stderr, /Missing/);
  }
  const subprocessOwnerOutput = Object.entries(metafile.outputs).find(([, output]) => output.exports.includes('buildHappyCliSubprocessInvocation'));
  assert.ok(subprocessOwnerOutput, 'canonical subprocess selector is present in frozen split graph');
  // Runs use the existing in-process owner, not a separate CLI subcommand.
  const runOwnerOutput = Object.entries(metafile.outputs).find(([, output]) => !output.entryPoint
    && Object.keys(output.inputs).some((path) => path.endsWith('/agent/runtime/bridges/executionRun/runtime/create.ts')));
  assert.ok(runOwnerOutput, 'canonical Run runtime is embedded in the frozen split graph');
  const subprocessSelector = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    const owner = await import(${JSON.stringify(pathToFileURL(resolveStagedOutputPath(runtime, subprocessOwnerOutput[0])).href)});
    await import(${JSON.stringify(pathToFileURL(resolveStagedOutputPath(runtime, runOwnerOutput[0])).href)});
    for (const args of [['codex', '--started-by', 'daemon'], ['daemon', 'voice-inference-worker']]) {
      const selected = owner.buildHappyCliSubprocessInvocation(args);
      assert.equal(selected.runtime, 'node');
      assert.ok(selected.argv.includes(${JSON.stringify(runtime.entrypoint)}));
      assert.deepEqual(selected.argv.slice(-args.length), args);
      assert.equal(selected.argv.includes('--import'), false);
    }
  `], { env: { ...childEnvironment, HAPPIER_CLI_SUBPROCESS_RUNTIME: 'node' }, encoding: 'utf8' });
  assert.equal(subprocessSelector.status, 0, subprocessSelector.stderr);
  process.stdout.write(JSON.stringify({ component: 'daemon', outputDir, identity: runtime.identity, elapsedMs, inputs: Object.keys(metafile.inputs).length, version: version.stdout.trim() }) + '\n');
});

test('installed source server bundles without workspace dist preparation', async () => {
  const repoDir = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
  const outputDir = await mkdtemp('/var/tmp/happier-source-runtime-server-');
  const started = performance.now();
  const runtime = await buildSourceRuntimeBundle({ repoDir, outputDir, component: 'server', serverComponent: 'happier-server-light', dbProvider: 'sqlite' });
  await assertRetainedEntrySourceMap(runtime, 'apps/server/sources/main.light.ts');
  const metafile = JSON.parse(await readFile(join(runtime.runtimeDir, 'metafile.json'), 'utf8'));
  assert.equal(Object.keys(metafile.inputs).some((file) => /^(apps|packages)\/.*\/dist\//.test(file)), false);
  for (const output of Object.keys(metafile.outputs).filter((file) => file.endsWith('.js'))) {
    const code = await readFile(resolveStagedOutputPath(runtime, output), 'utf8');
    assert.equal(/=\s*__esm\(/.test(code), false, `unexpected __esm wrapper in source server output ${output}`);
  }
  const launch = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch: runtime, migrationsEnabled: false });
  const probe = spawnSync(launch.command, [...launch.args, '--probe-runtime-capabilities'], {
    env: { ...process.env, ...runtime.env }, encoding: 'utf8',
  });
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(JSON.parse(probe.stdout).component, 'happier-server-light');
  const importProbe = spawnSync(launch.command, [...launch.args, '--probe-runtime-import'], {
    cwd: outputDir,
    env: { ...process.env, ...runtime.env, DOTENV_CONFIG_PATH: join(outputDir, 'absent.env') }, encoding: 'utf8',
  });
  assert.equal(importProbe.status, 0, importProbe.stderr);
  // Unlike the capability fast path, this traverses normal startup module
  // loading and fails its canonical argument admission before any DB opens.
  const startup = spawnSync(launch.command, [...launch.args, '--materialize-iroh-endpoint-descriptor'], {
    cwd: outputDir,
    env: { ...process.env, ...runtime.env, DOTENV_CONFIG_PATH: join(outputDir, 'absent.env') }, encoding: 'utf8',
  });
  assert.equal(startup.status, 1, startup.stderr);
  assert.match(startup.stderr, /requires a positive --source-descriptor-revision/);
  process.stdout.write(JSON.stringify({ component: 'server', outputDir, identity: runtime.identity, elapsedMs: performance.now() - started, inputs: Object.keys(metafile.inputs).length }) + '\n');
});

test('full source server includes each provider migration JS sidecar and frozen schema', async () => {
  const repoDir = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
  for (const dbProvider of ['postgres', 'mysql', 'pglite', 'sqlite']) {
    const outputDir = await mkdtemp('/var/tmp/happier-source-runtime-full-');
    const runtime = await buildSourceRuntimeBundle({ repoDir, outputDir, component: 'server', serverComponent: 'happier-server', dbProvider });
    assert.equal(runtime.migration?.mode, 'external');
    assert.equal(runtime.migration.command, join(runtime.serverDir, 'scripts/migrate.mjs'));
    assert.ok((await readFile(runtime.migration.command)).length > 0);
    assert.ok((await readFile(join(runtime.serverDir, 'prisma/schema.prisma'))).length > 0);
    assert.equal((await lstat(join(runtime.serverDir, 'prisma'))).isSymbolicLink(), false);
  }
});

test('frozen source crypto executes the real Argon2id golden vector beside Ink async ESM', async (context) => {
  const repoDir = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
  const fixture = await mkdtemp('/var/tmp/happier-source-runtime-kdf-');
  context.after(() => rm(fixture, { recursive: true, force: true }));
  const cliDir = join(fixture, 'apps/cli');
  await mkdir(join(cliDir, 'src'), { recursive: true });
  for (const name of ['node_modules', 'packages']) await symlink(join(repoDir, name), join(fixture, name), process.platform === 'win32' ? 'junction' : 'dir');
  await symlink(join(repoDir, 'apps/cli/node_modules'), join(cliDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const { dependencies } = JSON.parse(await readFile(join(repoDir, 'apps/cli/package.json'), 'utf8'));
  await writeFile(join(cliDir, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', type: 'module', dependencies: {
    '@happier-dev/protocol': dependencies['@happier-dev/protocol'],
    '@happier-dev/transfers': dependencies['@happier-dev/transfers'],
  } }));
  await writeFile(join(cliDir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '@/*': [join(repoDir, 'apps/cli/src/*')] } } }));
  await installSourcePreparationInputs(fixture, 'daemon');
  await writeFile(join(cliDir, 'src/index.ts'), `import {deriveNativeEmailPasswordKeys} from ${JSON.stringify(join(repoDir, 'apps/cli/src/auth/nativeEmailPasswordCrypto.ts'))};\nimport {render} from 'ink';\nexport async function probe() { const keys = await deriveNativeEmailPasswordKeys({password:'a password with spaces 🗝',kdf:{algorithm:'argon2id13',salt:'AAAAAAAAAAAAAAAAAAAAAA',opsLimit:3,memLimitBytes:67108864,outputBytes:32}}); try { return [Buffer.from(keys.authKey).toString('base64url'), typeof render]; } finally { keys.authKey.fill(0);keys.wrapKey.fill(0); } }\n`);
  const runtime = await buildSourceRuntimeBundle({ repoDir: fixture, outputDir: join(fixture, 'runtime'), component: 'daemon',
    env: { ...process.env, ...await installManualGuestPayloadEnv(fixture) } });
  const compiled = await import(pathToFileURL(runtime.entrypoint).href);
  assert.deepEqual(await compiled.probe(), ['7VQv5bMjwJVCy2xKgDSf4iZBHCsrd3O2eJY12_UWhZE', 'function']);
});
