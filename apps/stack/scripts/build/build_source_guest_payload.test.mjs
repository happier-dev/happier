import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { prepareCommittedSourceRuntimeComponents, prepareSourceTreeRuntimeComponents, resolveSourceTreeRevision } from './source_revision_tree.mjs';
import { resolveCliRuntimeLaunchSpec } from '../runtime/launch/resolveCliRuntimeLaunchSpec.mjs';
import { resolveServerRuntimeLaunchSpec } from '../runtime/launch/resolveServerRuntimeLaunchSpec.mjs';
import { readSourceRuntimeBundleRecord, projectRemoteGuestCliPayloadEnvironment } from '../runtime/shared/source_bundle_record.mjs';
import { chmod, copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withPatchedProcessEnv } from '../testkit/core/env_scope.mjs';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { installSourceAdmissionFixture, installSourcePreparationInputs } from '../testkit/core/source_runtime_fixture.mjs';
import { captureBuildInputFiles, mountInstalledNodeModules } from '../../../../scripts/workspaces/buildInputConvergence.mjs';
import { readWorkspaceBuildInputs } from '../utils/fs/workspaceBuildInputs.mjs';
import { readWorkspacePackages, workspaceSourcePackageClosure } from '../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { resolveInstalledRuntimePackage } from '../../../../packages/cli-common/workspaceRuntimeDependencies.mjs';
import { buildSourceRuntimeBundle, setBundleReadOnly } from './build_source_runtime.mjs';
import { pickNextFreeTcpPort } from '../utils/net/ports.mjs';
import { runCapture } from '../utils/proc/proc.mjs';
import { adoptDependencyInstallation, resolveDependencyRefreshMarkerPath } from '../utils/proc/dependency_refresh.mjs';
import cliDistBuildManifest from '../../../../packages/cli-common/cliDistBuildManifest.cjs';
import { createCliSourceLoader } from '../../../../packages/cli-common/cliSourceLoader.mjs';
import { CLI_BINARY_TARGETS, resolveCliToolsPlatformDir, resolveCurrentBinaryTarget } from '../../../../packages/cli-common/src/componentArtifacts/targets.ts';
import { buildSourceGuestPayload, readSourceGuestPayloadArchiveImports, readSourceGuestPayloadTargets, sourceGuestPayloadEnvironment } from './source_guest_payload.mjs';
import { SOURCE_GUEST_PACKAGE_WORKER, sourceGuestPackageWorkerArgs } from './source_guest_package.mjs';
import { sourceBuildNodeArgs } from '../utils/proc/sourceBuildNodeArgs.mjs';

test('retained producer archives never enable a Home whose operator left export off', () => {
  const env = sourceGuestPayloadEnvironment({ root: '/retained/guest', identity: 'captured',
    archives: [{ target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), archivePath: '/retained/guest.tar.gz' }] });
  const launch = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch: { entrypoint: '/retained/server.mjs', env } });
  for (const operatorEnv of [{}, { HAPPIER_DEV_GUEST_CLI_EXPORT: '0' }]) {
    assert.notEqual({ ...operatorEnv, ...launch.env }.HAPPIER_DEV_GUEST_CLI_EXPORT, '1');
  }
  assert.deepEqual(projectRemoteGuestCliPayloadEnvironment({ HAPPIER_DEV_GUEST_CLI_EXPORT: '1' }),
    { HAPPIER_DEV_GUEST_CLI_EXPORT: '1' }, 'an opted-in remote producer receives the setting before it has payload metadata');
});

test('source guest payload defaults to the current native target without a configured root', () => {
  const target = resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS });
  for (const env of [{}, { HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: '' },
    { HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: '   ' }]) {
    assert.deepEqual(readSourceGuestPayloadTargets(env), [{ target, relativeDir: '' }]);
  }
});

test('x64 source guest packaging refuses an ARM64 executable before staging', {
  skip: process.platform !== 'linux' || process.arch !== 'x64',
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-guest-foreign-target-' });
  const target = CLI_BINARY_TARGETS.find(candidate => candidate.os === 'linux' && candidate.arch === 'arm64');
  const outputDir = fixture.path('output');
  await assert.rejects(buildSourceGuestPayload({
    repoDir: fixture.path('missing-source'), sourceRepoDir: fixture.path('missing-source'), outputDir,
    targets: [{ target, relativeDir: 'linux-arm64' }], sourceCapture: {}, env: {},
  }), /requires a native builder.*linux-arm64.*archive/i);
  assert.equal(existsSync(outputDir), false);
});

test('registered archive for a locally rebuilt target logs why it is skipped', () => {
  const target = resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS });
  const logs = [];
  const imports = readSourceGuestPayloadArchiveImports({
    HAPPIER_DEV_GUEST_CLI_EXPORT: '1',
    HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: JSON.stringify({ archives: [{
      target: { os: target.os, arch: target.arch }, sha256: 'a'.repeat(64), archivePath: '/tmp/local-rebuild.tar.gz',
    }] }),
  }, { logger: { error: message => logs.push(message) } });
  assert.deepEqual(imports, []);
  assert.deepEqual(logs, [`[source-bundle] registered guest archive skipped for ${target.os}/${target.arch}: local producer already builds this target`]);
});

const compilerFixtureOptions = { skip: process.platform === 'win32' ? 'compiler-process fixture uses POSIX executable scripts' : false };

// The production package worker owns its captured source hooks until it exits.
async function runFixtureGuestPackage(input, env) {
  const args = sourceBuildNodeArgs({ repoDir: fileURLToPath(new URL('../../../..', import.meta.url)),
    scriptPath: SOURCE_GUEST_PACKAGE_WORKER, args: sourceGuestPackageWorkerArgs(input) });
  const stdout = await runCapture(process.execPath, args, { cwd: input.repoDir ?? input.sourceRepoDir, env });
  const prefix = 'HSTACK_GUEST_PAYLOAD ';
  const result = String(stdout).split('\n').find(line => line.startsWith(prefix));
  assert.ok(result, 'the guest package worker must publish its result');
  return JSON.parse(result.slice(prefix.length));
}

async function createGuestPayloadFixture(t, { admission = true } = {}) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-guest-payload-', registerCleanup: false });
  t.after(async () => { await setBundleReadOnly(fixture.root, false); await fixture.cleanup(); });
  const repoDir = fixture.path('repo');
  const cliDir = join(repoDir, 'apps/cli');
  const sourceCommon = fileURLToPath(new URL('../../../../packages/cli-common/', import.meta.url));
  const common = join(repoDir, 'packages/cli-common');
  await mkdir(join(cliDir, 'src'), { recursive: true });
  await mkdir(join(cliDir, 'node_modules'));
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ private: true, workspaces: ['apps/*', 'packages/*', 'packages/plugins/*'] }));
  await writeFile(join(cliDir, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', type: 'module', exports: {}, bundledDependencies: [],
    dependencies: { 'guest-support-fixture': '1.0.0', '@happier-dev/plugins-cliproxyapi': 'workspace:*' } }));
  await mkdir(join(cliDir, 'node_modules/guest-support-fixture'));
  await writeFile(join(cliDir, 'node_modules/guest-support-fixture/package.json'), JSON.stringify({ name: 'guest-support-fixture', version: '1.0.0', main: 'index.cjs' }));
  await writeFile(join(cliDir, 'node_modules/guest-support-fixture/index.cjs'), 'exports.ready = true;');
  await writeFile(join(cliDir, 'tsconfig.json'), '{}');
  await writeFile(join(cliDir, 'tsconfig.runtime.json'), '{}');
  await writeFile(join(cliDir, 'src/index.ts'), 'export const snapshot = "captured";');
  await writeFile(join(cliDir, 'src/guest-only.ts'), 'export const guest = "one";');
  const declarationAsset = 'src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
  await mkdir(dirname(join(cliDir, declarationAsset)), { recursive: true });
  await copyFile(new URL(`../../../cli/${declarationAsset}`, import.meta.url), join(cliDir, declarationAsset));
  await symlink(dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), join(cliDir, 'node_modules/esbuild'),
    process.platform === 'win32' ? 'junction' : 'dir');
  await captureBuildInputFiles({ sourceDir: sourceCommon, captureDir: common,
    readPaths: () => readWorkspaceBuildInputs(sourceCommon) });
  // SEA compilation is an OS/compiler boundary, just like the executable
  // compiler fixtures below. Keep the real CLI graph, staging and identity owner.
  await writeFile(join(common, 'src/componentArtifacts/nodeSingleExecutable.ts'), `
    export { buildNodeSingleExecutableMain } from ${JSON.stringify(new URL('../../../../packages/cli-common/src/componentArtifacts/nodeSingleExecutable.ts', import.meta.url).href)};
    import { writeFile } from 'node:fs/promises';
    export async function compileNodeSingleExecutable({ outfile }) {
      await writeFile(outfile, 'fixture native executable');
    }
  `);
  await copyFile(new URL('../../../../.node-version', import.meta.url), join(repoDir, '.node-version'));
  await symlink(join(sourceCommon, 'node_modules'), join(common, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const sourceModules = join(sourceCommon, '../../node_modules');
  const targetModules = join(repoDir, 'node_modules');
  // The synthetic repo owns its writable installation directories. The tool
  // mount fills those directories with links to individual installed packages.
  for (const scope of await readdir(sourceModules)) {
    if (scope.startsWith('@')) await mkdir(join(targetModules, scope), { recursive: true });
  }
  // This repo has packages of its own, so it does not name the checkout that hstack-exec linked the lender's from.
  await mountInstalledNodeModules({ sourceModules, targetModules, excludedNames: ['.installed'] });
  const sourceRepoDir = join(sourceCommon, '../..');
  const sourcePackages = await readWorkspacePackages(sourceRepoDir);
  for (const name of workspaceSourcePackageClosure(sourcePackages, ['@happier-dev/cli-common'])) {
    const owner = sourcePackages.get(name);
    if (name === '@happier-dev/cli-common') continue;
    const targetRoot = join(repoDir, relative(sourceRepoDir, owner.root));
    await captureBuildInputFiles({ sourceDir: sourceRepoDir, captureDir: repoDir,
      readPaths: () => readWorkspaceBuildInputs(owner.root)
        .map(path => relative(sourceRepoDir, join(owner.root, path))) });
    await mountInstalledNodeModules({ sourceModules: join(owner.root, 'node_modules'), targetModules: join(targetRoot, 'node_modules') });
  }
  await installSourcePreparationInputs(repoDir, 'daemon');
  const bunPin = (await readFile(new URL('../provision/.bun-version', import.meta.url), 'utf8')).trim();
  await mkdir(join(repoDir, 'apps/stack/scripts/provision'), { recursive: true });
  await writeFile(join(repoDir, 'apps/stack/package.json'), JSON.stringify({ name: '@happier-dev/stack' }));
  await writeFile(join(repoDir, 'apps/stack/scripts/provision/.bun-version'), bunPin);
  const licenses = join(repoDir, 'packages/plugins/cliproxyapi/managed-runtime/licenses');
  await mkdir(licenses, { recursive: true });
  await writeFile(join(licenses, '../../package.json'), JSON.stringify({ name: '@happier-dev/plugins-cliproxyapi', files: ['managed-runtime'] }));
  await writeFile(join(licenses, 'CLIProxyAPI-LICENSE'), 'fixture license');
  await writeFile(join(licenses, 'THIRD-PARTY-NOTICES'), 'fixture notices');
  await mkdir(join(cliDir, 'native/processcustody'), { recursive: true });
  await writeFile(join(cliDir, 'native/processcustody/README.md'), 'native compiler fixture');
  await mkdir(join(cliDir, 'tools/archives'), { recursive: true });
  await writeFile(join(cliDir, 'tools/archives/.gitkeep'), 'fixture tool archive boundary');
  await mkdir(join(cliDir, 'tools/licenses'), { recursive: true });
  await writeFile(join(cliDir, 'tools/licenses/fixture-LICENSE'), 'fixture license');
  // Tool acquisition is an OS boundary. Keep capture, graph emission, support
  // staging, finalization and canonical manifest construction real.
  await writeFile(join(cliDir, 'scripts/unpack-tools.cjs'), `
    exports.unpackTools = async ({toolsDir, platformDir}) => {
      const fs = require('node:fs'); const path = require('node:path');
      fs.mkdirSync(path.join(toolsDir, 'unpacked'), {recursive:true});
      fs.copyFileSync(path.join(toolsDir, 'archives/.gitkeep'), path.join(toolsDir, 'unpacked/rg'));
      fs.writeFileSync(path.join(toolsDir, 'unpacked/.happier-tools-manifest.json'), JSON.stringify({platformDir,tools:{}}));
    };
  `);
  const native = admission && process.platform === 'linux' ? await installSourceAdmissionFixture(fixture.root) : null;
  const bin = fixture.path('compiler-bin');
  await mkdir(bin);
  // Fake only external compilers and cross-toolchain availability probes. The
  // fixture has no target-specific third-party packages to acquire or compile.
  // Cargo writes the artifact the Iroh builder copies: the addon library, or the named binary.
  await writeFile(join(bin, 'cargo'), `#!${process.execPath}
    const fs = require('node:fs'); const path = require('node:path');
    const args = process.argv.slice(2); const target = args[args.indexOf('--target') + 1];
    const name = args.includes('--bin') ? args[args.indexOf('--bin') + 1] + (target.includes('windows') ? '.exe' : '')
      : target.includes('apple') ? 'libhappier_iroh_node.dylib' : target.includes('windows') ? 'happier_iroh_node.dll' : 'libhappier_iroh_node.so';
    const output = path.join(process.env.CARGO_TARGET_DIR, target, 'release', name);
    fs.appendFileSync(path.join(__dirname, 'cargo-targets.jsonl'), JSON.stringify(process.env.CARGO_TARGET_DIR) + '\\n');
    fs.mkdirSync(path.dirname(output), {recursive:true}); fs.writeFileSync(output, 'cargo output: ' + target + ' ' + name);
  `);
  await chmod(join(bin, 'cargo'), 0o755);
  for (const name of ['bun', 'go', 'pnpm', 'npm', 'aarch64-linux-gnu-gcc', 'aarch64-linux-gnu-g++', 'make']) {
    await writeFile(join(bin, name), `#!${process.execPath}
      const fs = require('node:fs'); const path = require('node:path');
      const args = process.argv.slice(2);
      if (${JSON.stringify(name)} === 'go' && args[0] === 'version') { console.log('go version go1.24.0 linux/amd64'); process.exit(0); }
      if (args.includes('--version')) { console.log(${JSON.stringify(bunPin)}); process.exit(0); }
      const liveEdit = ${JSON.stringify(fixture.path('edit-live-source'))};
      if (fs.existsSync(liveEdit)) {
        fs.writeFileSync(${JSON.stringify(join(cliDir, 'src/index.ts'))}, 'export const snapshot = "live";');
        fs.writeFileSync(${JSON.stringify(join(cliDir, 'tools/archives/.gitkeep'))}, 'changed fixture tool archive');
        fs.unlinkSync(liveEdit);
      }
      const flag = args.includes('--outfile') ? '--outfile' : args.includes('-o') ? '-o' : '--output';
      const output = args[args.indexOf(flag) + 1];
      fs.mkdirSync(path.dirname(output), {recursive:true}); fs.writeFileSync(output, 'fixture native executable');
    `);
    await chmod(join(bin, name), 0o755);
  }
  const env = { ...process.env, ...native?.env, PATH: `${bin}${process.platform === 'win32' ? ';' : ':'}${native?.env.PATH ?? process.env.PATH}`,
    HAPPIER_BUN_PATH: join(bin, 'bun'), HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: '' };
  const target = resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS });
  return { fixture, repoDir, cliDir, sourceCommon, native, env, target };
}

test('guest payload vendors the outer capture’s borrowed install and respects a pinned install', compilerFixtureOptions, async t => {
  const { fixture, repoDir, cliDir, env, target } = await createGuestPayloadFixture(t, { admission: false });
  const sourceRepoDir = fixture.path('outer');
  const lender = fixture.path('install');
  const installed = join(lender, 'apps/cli/node_modules');
  const borrowed = join(sourceRepoDir, 'apps/cli/node_modules');
  await mkdir(installed, { recursive: true });
  await rename(join(cliDir, 'node_modules/guest-support-fixture'), join(installed, 'guest-support-fixture'));
  await mountInstalledNodeModules({ sourceModules: installed, targetModules: borrowed });
  await mountInstalledNodeModules({ sourceModules: borrowed, targetModules: join(cliDir, 'node_modules') });
  const buildEnv = { ...env, HAPPIER_STACK_REPO_DIR: sourceRepoDir,
    HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR: lender };
  delete buildEnv.HAPPIER_STACK_RUNTIME_IDENTITY_REPO_DIR;
  const build = async (dependencyRootDir, buildRepoDir = sourceRepoDir) => (await runFixtureGuestPackage({
    repoDir, sourceRepoDir, dependencyRootDir, outputDir: fixture.path('output'), targets: [{ target, relativeDir: '' }],
  }, { ...buildEnv, HAPPIER_STACK_REPO_DIR: buildRepoDir })).payload;
  const payload = await build();
  assert.equal(await readFile(join(payload.root, 'node_modules/guest-support-fixture/index.cjs'), 'utf8'), 'exports.ready = true;');
  await assert.rejects(build(sourceRepoDir), /outside the caller-approved root/);
  await assert.rejects(build(undefined, fixture.root), /outside the caller-approved root/);
});

test('guest payload builds from a pin that predates consumed-source reporting', compilerFixtureOptions, async t => {
  const { fixture, repoDir, env, target } = await createGuestPayloadFixture(t, { admission: false });
  const payloadModule = join(repoDir, 'packages/cli-common/src/componentArtifacts/buildCliBinaryArtifactPayload.ts');
  // Model the older pin's export surface while exercising the real payload builder.
  const source = await readFile(payloadModule, 'utf8');
  await writeFile(payloadModule, source.replace('export async function stageCliBinaryArtifactCodePayload',
    'async function stageCliBinaryArtifactCodePayload'));
  const outputDir = fixture.path('output');
  await mkdir(outputDir);
  const { payload } = await runFixtureGuestPackage({
    repoDir, sourceRepoDir: repoDir, dependencyRootDir: repoDir, outputDir, targets: [{ target, relativeDir: '' }],
    retention: { baseDir: fixture.path('trees/pinned-base'), supportFingerprint: 'fixture-support' },
  }, { ...env, HAPPIER_DEV_GUEST_CLI_EXPORT: '0' });

  assert.equal(payload.root, join(outputDir, 'guest-payload'));
  assert.match(payload.identity, /^[a-f0-9]{64}$/);
  assert.equal((await import(pathToFileURL(join(payload.root, 'package-dist/index.mjs')))).snapshot, 'captured');
});

test('retained guest payloads skip CLI code preparation on warm flat and target-directory requests', compilerFixtureOptions, async t => {
  const { fixture, repoDir, cliDir, env, target } = await createGuestPayloadFixture(t, { admission: false });
  const projection = join(cliDir, 'scripts/build-owned/generateBundledPluginEntries.ts');
  const calls = fixture.path('guest-code-preparations');
  await writeFile(calls, '');
  // The actual CLI build runs this generator in a child before emitting code.
  await writeFile(projection, `${await readFile(projection, 'utf8')}
    import {appendFileSync as recordPreparation} from 'node:fs';
    recordPreparation(${JSON.stringify(calls)}, 'build\\n');
  `);
  for (const relativeDir of ['', `${target.os}-${target.arch}`]) await t.test(relativeDir || 'flat layout', async () => {
    const layout = relativeDir || 'flat';
    const build = async name => {
      const outputDir = fixture.path('output', name);
      await mkdir(outputDir, { recursive: true });
      const { payload } = await runFixtureGuestPackage({ repoDir, sourceRepoDir: repoDir, dependencyRootDir: repoDir,
        outputDir, targets: [{ target, relativeDir }],
        retention: { baseDir: fixture.path('trees', createHash('sha256').update(name).digest('hex')), supportFingerprint: 'fixture-support' },
      }, { ...env, HAPPIER_DEV_GUEST_CLI_EXPORT: '1' });
      return payload;
    };
    const first = await build(`${layout}-cold`);
    const prepared = await readFile(calls, 'utf8');
    assert.ok(prepared, 'the cold request crosses the real code preparation boundary');
    await writeFile(join(cliDir, 'src/guest-only.ts'), `export const guest = "${layout} unused";`);
    const warm = await build(`${layout}-warm`);
    assert.equal(await readFile(calls, 'utf8'), prepared, 'warm reuse does zero CLI code preparation');
    assert.equal(warm.identity, first.identity);
    assert.deepEqual(warm.targetIdentities, first.targetIdentities);
    const tarPath = createRequire(join(repoDir, 'packages/cli-common/package.json')).resolve('tar');
    const { list } = await import(pathToFileURL(tarPath));
    const [archive] = warm.archives;
    assert.equal(archive.sha256, first.archives[0].sha256);
    const entries = [];
    await list({ file: archive.archivePath, onReadEntry: entry => entries.push(entry.path) });
    assert.ok(entries.includes(`${relativeDir || 'guest-payload'}/package-dist/index.mjs`));
    assert.equal((await import(pathToFileURL(join(warm.root, relativeDir, 'package-dist/index.mjs')))).snapshot, 'captured');
    if (!relativeDir) {
      const index = join(cliDir, 'src/index.ts');
      await writeFile(index, 'export const snapshot = "new captured CLI entry";');
      try {
        const changed = await build('single-changed-entry');
        assert.notEqual(changed.identity, warm.identity);
        assert.equal((await import(pathToFileURL(join(changed.root, 'package-dist/index.mjs')))).snapshot, 'new captured CLI entry');
      } finally {
        await writeFile(index, 'export const snapshot = "captured";');
      }
    }
  });
});

test('a direct Home package reuses its sealed archive and publishes the capture after a checkout edit', compilerFixtureOptions, async t => {
  const { fixture, repoDir, env } = await createGuestPayloadFixture(t, { admission: false });
  if (process.platform !== 'win32') {
    // A seat service can capture under a different umask from its checkout.
    await chmod(join(repoDir, 'apps/cli/tools/archives'), (0o777 & ~process.umask()) ^ 0o040);
  }
  const build = async () => {
    const started = performance.now();
    const result = await runFixtureGuestPackage({ sourceRepoDir: repoDir, directStackBaseDir: fixture.path('stack') },
      { ...env, HAPPIER_DEV_GUEST_CLI_EXPORT: '1' });
    t.diagnostic(`direct guest package took ${((performance.now() - started) / 1000).toFixed(2)}s: ${result.timings.map(item => item.phase).join(', ')}`);
    return result.payload;
  };
  const first = await build();
  const next = await build();
  assert.deepEqual(next.archives, first.archives);
  assert.equal(next.identity, first.identity);
  assert.equal((await readFile(next.archives[0].archivePath)).length > 0, true);

  // The compiler process changes live source while the package uses its private copy.
  await writeFile(join(repoDir, 'apps/cli/src/index.ts'), 'export const snapshot = "changed";');
  await writeFile(fixture.path('edit-live-source'), '');
  const captured = await build();
  assert.notEqual(captured.identity, first.identity);
  assert.equal((await import(pathToFileURL(join(captured.root, 'package-dist/index.mjs')))).snapshot, 'changed');
  assert.equal(await readFile(join(captured.root, 'tools/unpacked/rg'), 'utf8'), 'fixture tool archive boundary');
  assert.ok((await readFile(captured.archives[0].archivePath)).length);
  const changed = await build();
  assert.notEqual(changed.identity, captured.identity);
  assert.equal((await import(pathToFileURL(join(changed.root, 'package-dist/index.mjs')))).snapshot, 'live');
  assert.equal(await readFile(join(changed.root, 'tools/unpacked/rg'), 'utf8'), 'changed fixture tool archive');
});

test('guest payload retains host and target holders and includes native support in its identity', compilerFixtureOptions, async t => {
  const { fixture, repoDir, cliDir, env, target } = await createGuestPayloadFixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 4) });
  const loader = await createCliSourceLoader('source-guest-payload-identity');
  t.after(() => loader.unregister());
  const { buildCliBinaryArtifactPayload } = await loader.import(
    '../../../../packages/cli-common/src/componentArtifacts/buildCliBinaryArtifactPayload.ts', import.meta.url);
  const custody = fixture.path('prebuilt-custody');
  const proxy = fixture.path('prebuilt-proxy');
  await writeFile(custody, 'native support one');
  await writeFile(proxy, 'native proxy fixture');
  const payloadDir = fixture.path('identity-payload');
  const producerOptions = { repoRoot: repoDir, payloadDir, target, bundleDevelopmentTools: true,
    processCustodyRuntimeExecutablePath: custody, cliProxyApiManagedRuntimeExecutablePath: proxy,
    commandProbe: () => true,
    runCommand: (command, args, options) => runCapture(command, args, { ...options, env: { ...env, ...options?.env, PATH: env.PATH } }),
    compileBinary: async ({ outfile }) => { await writeFile(outfile, 'fixed compiler executable'); } };
  // Cargo and rustup are OS boundaries; the real addon builder, payload staging
  // and target finalization must build and keep every required holder.
  const iroh = join(repoDir, 'packages/iroh-native');
  const irohManifest = JSON.parse(await readFile(new URL('../../../../packages/iroh-native/package.json', import.meta.url), 'utf8'));
  await mkdir(join(iroh, 'native/targets'), { recursive: true });
  await mkdir(join(iroh, 'scripts'), { recursive: true });
  await mkdir(join(iroh, 'rust/happier-session-holder/src'), { recursive: true });
  await writeFile(join(iroh, 'package.json'), JSON.stringify({ ...irohManifest, dependencies: {} }));
  await writeFile(join(iroh, 'scripts/build-node-addon.mjs'),
    await readFile(new URL('../../../../packages/iroh-native/scripts/build-node-addon.mjs', import.meta.url)));
  await writeFile(join(iroh, 'scripts/ensure-rust-toolchain.mjs'), ['export function prepareRustToolchain() {}',
    'export function readPinnedRustChannel() { return "fixture"; }', 'export function resolveRustCargoBinDir() { return "/nonexistent"; }'].join('\n'));
  await writeFile(join(iroh, 'rust-toolchain.toml'), '[toolchain]\nchannel = "fixture"\n');
  await writeFile(join(iroh, 'rust/Cargo.toml'), '[workspace]\n');
  await writeFile(join(iroh, 'rust/Cargo.lock'), '');
  await writeFile(join(iroh, 'rust/happier-session-holder/src/main.rs'), 'fn main() {}\n');
  const hostManifest = JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8'));
  await writeFile(join(cliDir, 'package.json'), JSON.stringify({ ...hostManifest,
    bundledDependencies: [...hostManifest.bundledDependencies, irohManifest.name],
    dependencies: { ...hostManifest.dependencies, [irohManifest.name]: 'workspace:*' } }));
  const platform = target.os === 'windows' ? 'win32' : target.os;
  const holder = `happier-session-holder.${platform}-${target.arch}${target.exeExt}`;
  const nativeFiles = [holder, `happier-iroh-native-lifecycle.${platform}-${target.arch}.node`,
    ...['x64', 'arm64'].map(arch => `targets/happier-session-holder.linux-${arch}-musl`)];
  // Checkout outputs from older sources are never shipped.
  for (const name of nativeFiles) await writeFile(join(iroh, 'native', name), `stale checkout output: ${name}`);
  const first = await buildCliBinaryArtifactPayload(producerOptions);
  for (const name of nativeFiles) assert.match(await readFile(join(payloadDir,
    'node_modules/@happier-dev/iroh-native/native', name), 'utf8'), /^cargo output: /);
  assert.match(first.identity ?? '', /^[a-f0-9]{64}$/, 'the complete payload exposes its canonical byte identity');
  const codeIdentity = cliDistBuildManifest.readCliDistBuildManifest(join(payloadDir, 'package-dist/index.mjs')).manifest.fingerprint;
  const repeated = await buildCliBinaryArtifactPayload(producerOptions);
  assert.equal(repeated.identity, first.identity, 'fixed compiler bytes and metadata produce the same payload identity');
  await writeFile(custody, 'native support two');
  const changed = await buildCliBinaryArtifactPayload(producerOptions);
  assert.equal(cliDistBuildManifest.readCliDistBuildManifest(join(payloadDir, 'package-dist/index.mjs')).manifest.fingerprint,
    codeIdentity, 'support-only changes leave the authored CLI graph unchanged');
  assert.notEqual(changed.identity, first.identity, 'payload identity must include changed native support bytes');
  // The guest package takes the native programs that its Home build made from
  // the same captured crates: each of them is compiled once.
  await mkdir(join(iroh, 'src'), { recursive: true });
  await writeFile(join(iroh, 'src/nodeNative.ts'), 'export const marker = import.meta.url;');
  await writeFile(join(cliDir, 'src/index.ts'), "export { marker } from '../../../packages/iroh-native/src/nodeNative';");
  const targets = fixture.path('compiler-bin/cargo-targets.jsonl');
  await writeFile(targets, '');
  const runtime = await buildSourceRuntimeBundle({ repoDir, outputDir: fixture.path('runtime'), component: 'daemon', env });
  assert.ok(runtime.guestPayload);
  const dirs = (await readFile(targets, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(dirs.length, nativeFiles.length, 'the guest must not compile a program again that its Home build made');
  assert.deepEqual([...new Set(dirs)], [dirs[0]], 'one Cargo target serves the same captured sources');
  await writeFile(join(cliDir, 'package.json'), JSON.stringify(hostManifest));
});

test('source Home registers native archives alongside its own payload without cross-building', compilerFixtureOptions, async t => {
  const { fixture, repoDir, native, env, target } = await createGuestPayloadFixture(t);
  if (target.os !== 'linux') return t.skip('Linux Home registration of a Mac-native archive');
  const build = native?.build ?? buildSourceRuntimeBundle;
  const options = { repoDir, stackBaseDir: fixture.path('stacks/guest'), component: 'daemon',
    env: { ...env, HAPPIER_DEV_GUEST_CLI_EXPORT: '1' } };
  const ordinary = await build(options);
  assert.deepEqual(ordinary.guestPayload.archives.map(archive => archive.target), [{ os: target.os, arch: target.arch }]);
  const licenses = join(ordinary.guestPayload.root, 'tools/licenses');
  assert.ok((await lstat(licenses)).isDirectory(), 'the payload holds the licenses themselves, not a link into the checkout');
  assert.equal(await readFile(join(licenses, 'fixture-LICENSE'), 'utf8'), 'fixture license');
  // Bytes received from the native Mac compiler/archive process are an external
  // build boundary. Linux capture, payload production, registration and retention stay real.
  const archivePath = fixture.path('mac-host/darwin-arm64.tar.gz');
  await mkdir(dirname(archivePath), { recursive: true });
  const bytes = Buffer.from('archive emitted by the native Mac compiler boundary');
  await writeFile(archivePath, bytes);
  const mac = { target: { os: 'darwin', arch: 'arm64' },
    sha256: createHash('sha256').update(bytes).digest('hex'), archivePath };
  const archives = [mac];
  if (target.arch === 'x64') {
    const armArchive = fixture.path('linux-arm64.tar.gz');
    const armBytes = Buffer.from('archive emitted by the native Linux ARM64 compiler boundary');
    await writeFile(armArchive, armBytes);
    archives.push({ target: { os: 'linux', arch: 'arm64' },
      sha256: createHash('sha256').update(armBytes).digest('hex'), archivePath: armArchive });
  }
  const registeredEnv = { ...options.env,
    HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: JSON.stringify({ archives }) };
  assert.deepEqual(projectRemoteGuestCliPayloadEnvironment(registeredEnv), {
    HAPPIER_DEV_GUEST_CLI_EXPORT: '1', HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: registeredEnv.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA,
  }, 'remote reload forwards the archive registration even without an unpacked-root override');
  const registered = await build({ ...options, stackBaseDir: fixture.path('stacks/export-consumer'),
    env: { ...registeredEnv, HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'guest' } });
  for (const imported of archives) {
    const retained = registered.guestPayload.archives.find(archive =>
      archive.target.os === imported.target.os && archive.target.arch === imported.target.arch);
    assert.ok(retained, 'Linux preparation must retain the registered native archive');
    assert.notEqual(retained.archivePath, imported.archivePath);
    assert.equal(retained.sha256, imported.sha256);
    assert.deepEqual(await readFile(retained.archivePath), await readFile(imported.archivePath));
  }
  assert.deepEqual(JSON.parse(registered.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA).archives, registered.guestPayload.archives);
  assert.equal(registered.guestPayload.archives.some(archive => archive.target.os === 'darwin' && archive.target.arch === 'x64'), false);
  const retainedMac = registered.guestPayload.archives.find(archive => archive.target.os === 'darwin' && archive.target.arch === 'arm64');
  await writeFile(archivePath, 'changed transfer bytes');
  assert.deepEqual(await readFile(retainedMac.archivePath), bytes, 'retention owns a copy independent of the imported file');
  const removed = await build({ ...options, stackBaseDir: fixture.path('stacks/export-consumer'),
    env: { ...options.env, HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'guest' } });
  assert.equal(removed.guestPayload.archives.some(archive => archive.target.os === 'darwin'), false,
    'completed-producer adoption must also honour a removed registration');
  await assert.rejects(build({ ...options, stackBaseDir: fixture.path('stacks/bad-import'), env: { ...registeredEnv,
    HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: JSON.stringify({ archives: [{ ...mac, sha256: '0'.repeat(64) }] }) } }),
    { code: 'source_runtime_producer_failed', phase: 'source-producer' }, 'changed transfer bytes cannot be published with the old pin');
  const disabled = await build({ ...options, env: { ...registeredEnv, HAPPIER_DEV_GUEST_CLI_EXPORT: '0' } });
  assert.equal(disabled.guestPayload.archives, undefined);
});

test('guest payload and daemon retain the same captured source after live edits and guest-only changes invalidate reuse', compilerFixtureOptions, async t => {
  const { fixture, repoDir, cliDir, sourceCommon, native, env, target } = await createGuestPayloadFixture(t);
  const pluginRoot = join(repoDir, 'packages/plugins/fixture-ui');
  await mkdir(join(pluginRoot, 'src'), { recursive: true });
  const cliManifest = JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8'));
  await writeFile(join(cliDir, 'package.json'), JSON.stringify({ ...cliManifest,
    dependencies: { ...cliManifest.dependencies, '@happier-dev/plugins-fixture-ui': 'workspace:*' } }));
  await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/plugins-fixture-ui', type: 'module',
    exports: { '.': { 'happier-source': './src/index.ts', default: './dist/index.mjs' } } }));
  await writeFile(join(pluginRoot, 'src/index.ts'), 'export const plugin = "ui-fixture";');
  const locators = join(cliDir, 'src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts');
  await mkdir(dirname(locators), { recursive: true });
  await writeFile(locators, `export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS = ${JSON.stringify([
    { sourceSpec: { locator: '@happier-dev/plugins-fixture-ui' },
      manifest: { schemaVersion: 2, id: 'fixture.ui', version: '0.0.0', displayName: 'Fixture', runtime: { apiVersion: 1 },
        hostAccess: { required: [], optional: [] }, contributes: {} } },
  ])};`);
  // The UI compiler is a genuine process boundary. Require its actual stdin
  // request and leave capture, source entry selection and payload staging real.
  await writeFile(join(repoDir, 'apps/ui/scripts/prepareSourcePluginUiArtifacts.mjs'), `
    import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
    import {join,dirname} from 'node:path';
    const request = JSON.parse(readFileSync(0, 'utf8'));
    if (request.plugins[0]?.manifest.id !== 'fixture.ui') throw new Error('UI compiler request is missing plugin input');
    const inventory = request.outputPath ?? join(request.outputDir, 'inventory.js');
    mkdirSync(dirname(inventory), {recursive:true}); writeFileSync(inventory, 'export const fixture = true;');
    for (const output of Object.values(request.artifactOutputDirs)) {
      mkdirSync(output, {recursive:true}); writeFileSync(join(output, 'fixture.js'), 'export const capturedUi = true;');
    }
  `);
  const build = native?.build ?? buildSourceRuntimeBundle;
  const options = { repoDir, stackBaseDir: fixture.path('stacks/guest'), component: 'daemon', env: { ...env, HAPPIER_DEV_GUEST_CLI_EXPORT: '1' } };
  const unexported = await build({ ...options, env });
  assert.equal(unexported.guestPayload.archives, undefined);
  const ordinary = await build({ ...options, stackBaseDir: fixture.path('stacks/export-consumer'),
    env: { ...options.env, HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'guest' } });
  assert.ok(ordinary.guestPayload, 'an unconfigured source runtime produces its native guest payload');
  assert.equal(ordinary.guestPayload.archives?.length, 1, 'opted-in producer retains one archive per actual target');
  const archive = ordinary.guestPayload.archives[0];
  assert.deepEqual(archive.target, { os: target.os, arch: target.arch });
  assert.equal(archive.sha256, createHash('sha256').update(await readFile(archive.archivePath)).digest('hex'));
  assert.equal((await import(pathToFileURL(join(ordinary.guestPayload.root, 'package-dist/index.mjs')))).snapshot, 'captured');
  assert.equal(ordinary.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT, ordinary.guestPayload.root);
  assert.deepEqual(JSON.parse(ordinary.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA), {
    root: ordinary.guestPayload.root, identity: ordinary.guestPayload.identity, archives: ordinary.guestPayload.archives,
  });
  const configuredPayload = fixture.path('configured-payload');
  await mkdir(join(configuredPayload, 'tools/unpacked'), { recursive: true });
  await writeFile(join(configuredPayload, 'tools/unpacked/.happier-tools-manifest.json'), JSON.stringify({platformDir:resolveCliToolsPlatformDir(target),tools:{}}));
  const optedEnv = { ...env, HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: configuredPayload };
  // Force a fresh producer capture and edit live source at the compiler process
  // boundary, after capture. The public producer owns its capture inputs.
  await writeFile(join(cliDir, 'src/guest-only.ts'), 'export const guest = "during-build";');
  await writeFile(fixture.path('edit-live-source'), 'armed');
  const built = await build({ ...options, env: optedEnv });
  assert.equal(await readFile(join(cliDir, 'src/index.ts'), 'utf8'), 'export const snapshot = "live";');
  assert.ok(built.guestPayload, 'a configured native root retains a source-built payload');
  assert.equal(built.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT, built.guestPayload.root);
  assert.notEqual(built.guestPayload.root, optedEnv.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT);
  assert.deepEqual(built.guestPayload.sourceCapture, built.sourceCapture);
  assert.equal(existsSync(join(dirname(dirname(built.runtimeDir)), 'workspace')), false);
  const guestEntry = join(built.guestPayload.root, 'package-dist/index.mjs');
  assert.equal((await import(pathToFileURL(built.entrypoint))).snapshot, 'captured');
  assert.equal((await import(pathToFileURL(guestEntry))).snapshot, 'captured');
  assert.equal(await readFile(join(built.guestPayload.root,
    'node_modules/@happier-dev/plugins-fixture-ui/dist/happier-plugin-ui/fixture.js'), 'utf8'),
  'export const capturedUi = true;', 'the full guest compiler receives its plugin request over stdin');
  const manifest = cliDistBuildManifest.readCliDistBuildManifest(guestEntry);
  assert.equal(manifest.ok, true);
  assert.match(built.guestPayload.identity, /^[a-f0-9]{64}$/);
  await writeFile(join(cliDir, 'src/index.ts'), 'export const snapshot = "captured";');
  const warm = await build({ ...options, env: optedEnv });
  assert.equal(warm.guestPayload.root, built.guestPayload.root);
  await writeFile(join(cliDir, 'src/guest-only.ts'), 'export const guest = "two";');
  const changed = await build({ ...options, env: optedEnv });
  assert.notEqual(changed.guestPayload.root, built.guestPayload.root, 'guest capture inputs outside the daemon graph must invalidate payload reuse');
  const collection = fixture.path('configured-collection');
  const targetId = `${target.os}-${target.arch}`;
  await mkdir(join(collection, targetId), { recursive: true });
  const collectionEnv = { ...env, HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: collection };
  const collectionBuilt = await build({ ...options, env: collectionEnv });
  assert.match(collectionBuilt.guestPayload.targetIdentities[targetId], /^[a-f0-9]{64}$/);
  assert.deepEqual(JSON.parse(collectionBuilt.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA), {
    root: collectionBuilt.guestPayload.root, identity: collectionBuilt.guestPayload.identity, targetIdentities: collectionBuilt.guestPayload.targetIdentities,
  });
  assert.equal((await import(pathToFileURL(join(collectionBuilt.guestPayload.root, targetId, 'package-dist/index.mjs')))).snapshot, 'captured');
  if (process.platform === 'linux' && process.arch === 'x64') {
    const crossTarget = CLI_BINARY_TARGETS.find(candidate => candidate.os === 'linux' && candidate.arch === 'arm64');
    const crossId = `${crossTarget.os}-${crossTarget.arch}`;
    const mixedRoot = fixture.path('configured-mixed-native');
    await mkdir(join(mixedRoot, 'tools/unpacked'), { recursive: true });
    await writeFile(join(mixedRoot, 'tools/unpacked/.happier-tools-manifest.json'),
      JSON.stringify({ platformDir: resolveCliToolsPlatformDir(target), tools: {} }));
    await mkdir(join(mixedRoot, crossId));
    await assert.rejects(build({ ...options, env: { ...env, HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: mixedRoot } }),
      { code: 'source_runtime_producer_failed', phase: 'source-producer' },
      'a mixed root may not silently publish just its native target');
  }
  const foreign = CLI_BINARY_TARGETS.find(candidate => candidate.os !== target.os);
  await mkdir(join(collection, `${foreign.os}-${foreign.arch}`));
  await assert.rejects(build({ ...options, env: collectionEnv }), { code: 'source_runtime_producer_failed', phase: 'source-producer' },
    'a configured foreign target must use the canonical target producer instead of silently publishing host-only output');
  const escaped = fixture.path('outside-installed-owner');
  await writeFile(escaped, 'not an installed dependency input');
  const escapeLink = join(cliDir, 'node_modules/guest-support-fixture/escape');
  await symlink(escaped, escapeLink);
  await writeFile(join(cliDir, 'src/guest-only.ts'), 'export const guest = "escape-check";');
  await assert.rejects(build({ ...options, env: optedEnv }), { code: 'source_runtime_producer_failed', phase: 'source-producer' },
    'captured dependency mounts must retain the installed owner containment boundary');
  await rm(escapeLink);
  const manualRoot = fixture.path('manual-payload');
  await mkdir(manualRoot);
  await writeFile(join(manualRoot, 'happier'), '#!/bin/sh\nexit 0\n');
  await chmod(join(manualRoot, 'happier'), 0o755);
  const manualEnv = { ...env, HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: manualRoot };
  const manual = await build({ ...options, env: manualEnv });
  assert.equal(manual.guestPayload, undefined);
  assert.equal({ ...manualEnv, ...manual.env }.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT, manualRoot,
    'manual interpreter payloads retain their override without source attestation');
  const defaulted = await build(options);
  assert.ok(defaulted.guestPayload, 'source reloads without an override still produce their native payload');
  assert.equal(defaulted.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT, defaulted.guestPayload.root);
  assert.notEqual(defaulted.guestPayload.root, manualRoot, 'a previous manual override is not inherited');
});


test('tree reload publishes a native guest payload from the selected revision in its completed record', compilerFixtureOptions, async t => {
  const { fixture, repoDir, cliDir, native, env } = await createGuestPayloadFixture(t);
  const prepareTree = native?.prepareTreeRuntime ?? prepareSourceTreeRuntimeComponents;
  const supportLoader = await createCliSourceLoader('source-tree-guest-support-fixture');
  try {
    const { CLI_RUNTIME_EXTERNAL_PACKAGES } = await supportLoader.import(
      new URL('../../../../packages/cli-common/src/componentArtifacts/buildCliBinaryArtifactPayload.ts', import.meta.url).href,
      import.meta.url);
    const manifest = JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8'));
    // Installed third-party packages are a system boundary; keep the real
    // support identity, dependency staging and native compiler orchestration.
    for (const name of CLI_RUNTIME_EXTERNAL_PACKAGES) {
      manifest.dependencies[name] = '1.0.0';
      const packageDir = join(cliDir, 'node_modules', name);
      const installed = resolveInstalledRuntimePackage({ packageName: name,
        resolveFromPackageJsonPath: fileURLToPath(new URL('../../../../apps/cli/package.json', import.meta.url)) });
      const optionalNames = Object.keys(installed.packageJson.optionalDependencies ?? {});
      await mkdir(packageDir, { recursive: true });
      await writeFile(join(packageDir, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.cjs',
        optionalDependencies: Object.fromEntries(optionalNames.map(name => [name, '1.0.0'])) }));
      await writeFile(join(packageDir, 'index.cjs'), 'module.exports = {};');
      for (const optionalName of optionalNames) {
        const optionalDir = join(cliDir, 'node_modules', optionalName);
        await mkdir(optionalDir, { recursive: true });
        await writeFile(join(optionalDir, 'package.json'), JSON.stringify({ name: optionalName, version: '1.0.0', main: 'index.cjs' }));
        await writeFile(join(optionalDir, 'index.cjs'), 'module.exports = {};');
      }
    }
    // Source trees stage only native workspace support. The fixture package
    // supplies a declared native resource without replacing the support owner.
    const pluginName = '@happier-dev/plugins-cliproxyapi';
    const pluginDir = join(repoDir, 'packages/plugins/cliproxyapi');
    const plugin = JSON.parse(await readFile(join(pluginDir, 'package.json'), 'utf8'));
    await mkdir(join(pluginDir, 'native'), { recursive: true });
    await writeFile(join(pluginDir, 'native/fixture.txt'), 'native workspace resource');
    await writeFile(join(pluginDir, 'package.json'), JSON.stringify({ ...plugin, files: [...plugin.files, 'native'] }));
    manifest.bundledDependencies.push(pluginName);
    await writeFile(join(cliDir, 'package.json'), JSON.stringify(manifest));
  } finally { await supportLoader.unregister(); }
  await mkdir(join(repoDir, 'apps/server/sources'), { recursive: true });
  await mkdir(join(repoDir, 'apps/server/scripts'), { recursive: true });
  await writeFile(join(repoDir, 'apps/server/package.json'), JSON.stringify({ name: '@happier-dev/server',
    dependencies: { '@happier-dev/cli-common': 'workspace:*' } }));
  // The Home answers from a frozen copy of its startup environment, like the real Server.
  await mkdir(join(repoDir, 'apps/server/sources/app/home/settings'), { recursive: true });
  await writeFile(join(repoDir, 'apps/server/sources/app/home/settings/startupHomeEnv.ts'), `
    let base: NodeJS.ProcessEnv | null = null;
    export const readRuntimeHomeBaseEnv = () => base;
    export const freezeRuntimeHomeBaseEnv = (env: NodeJS.ProcessEnv) => (base = Object.freeze({ ...env }));
  `);
  await writeFile(join(repoDir, 'apps/server/sources/main.light.ts'), `
    import { createServer } from 'node:http';
    import { freezeRuntimeHomeBaseEnv, readRuntimeHomeBaseEnv } from './app/home/settings/startupHomeEnv';
    freezeRuntimeHomeBaseEnv(process.env);
    createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(request.url === '/guest'
        ? JSON.stringify([process.env, readRuntimeHomeBaseEnv()!].map(env => JSON.parse(env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA!)))
        : JSON.stringify({ status: 'ok', service: 'happier-server' }));
    }).listen(Number(process.env.PORT), '127.0.0.1', () => console.log('API ready'));
  `);
  await writeFile(join(repoDir, 'apps/server/scripts/migrate.sqlite.deploy.ts'), 'export const migration = true;');
  // Resolve the real support owner; only the compiler processes above are fixtures.
  await writeFile(join(repoDir, 'apps/stack/scripts/build/build_daemon_artifact.mjs'), `
    export { ensureDaemonSupportArtifact } from ${JSON.stringify(new URL('./build_daemon_artifact.mjs', import.meta.url).href)};
  `);
  await writeFile(join(cliDir, 'scripts/prepareSourcePluginUiArtifacts.mjs'), `
    export { prepareSourceCliPluginUiArtifacts } from ${JSON.stringify(new URL('../../../cli/scripts/prepareSourcePluginUiArtifacts.mjs', import.meta.url).href)};
  `);
  const pluginLocators = join(cliDir, 'src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts');
  await mkdir(dirname(pluginLocators), { recursive: true });
  await writeFile(pluginLocators, `
    export const BUNDLED_FIRST_PARTY_PLUGIN_PACKAGE_NAMES = ['@happier-dev/plugins-cliproxyapi'];
    export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS = [];
  `);
  // A published fixture install owns its scope directories, as in a checkout.
  const rootModules = join(repoDir, 'node_modules');
  for (const entry of await readdir(rootModules, { withFileTypes: true })) {
    if (!entry.name.startsWith('@') || !entry.isSymbolicLink()) continue;
    const scope = join(rootModules, entry.name);
    const installedScope = await realpath(scope);
    await rm(scope);
    await mountInstalledNodeModules({ sourceModules: installedScope, targetModules: scope });
  }
  const commonModules = join(repoDir, 'packages/cli-common/node_modules');
  await rm(commonModules);
  await mountInstalledNodeModules({ sourceModules: new URL('../../../../packages/cli-common/node_modules', import.meta.url).pathname, targetModules: commonModules });
  const git = (...args) => promisify(execFile)('git', ['-C', repoDir, ...args]);
  await writeFile(join(repoDir, '.gitignore'), 'node_modules\n');
  await git('init', '--quiet');
  await git('config', 'user.name', 'test');
  await git('config', 'user.email', 'test@example.invalid');
  await git('add', '.');
  await git('commit', '--quiet', '-m', 'guest source fixture');
  // Borrowed packages do not carry the donor checkout's installation admission.
  await rm(resolveDependencyRefreshMarkerPath(repoDir), { force: true });
  await adoptDependencyInstallation({ installDir: repoDir, componentDir: cliDir, env });
  const revision = await resolveSourceTreeRevision({ repoDir, treesRoot: fixture.path('trees'),
    outputDir: fixture.path('descriptors') });
  await writeFile(join(cliDir, 'src/index.ts'), 'export const snapshot = "foreign dirty edit";');
  await t.test('a daemon without guest demand performs no guest preparation', async () => {
    const diagnostics = [];
    const { daemon: nonGuest } = await prepareTree({
      repoDir, stackBaseDir: fixture.path('stacks/tree-no-guest'), descriptorPath: revision.descriptorPath,
      components: [{ component: 'daemon', requiresManagedGuest: false }], env,
      logger: { error(message) { diagnostics.push(message); } },
    });
    assert.equal(nonGuest.guestPayload, undefined, 'an ordinary daemon reload does not produce a guest payload');
    assert.equal(diagnostics.some(message => message.includes('phase=guest-')), false);
  });
  const initialDiagnostics = [];
  const { daemon } = await prepareTree({ repoDir, stackBaseDir: fixture.path('stacks/tree-guest'),
    descriptorPath: revision.descriptorPath, components: [{ component: 'daemon', requiresManagedGuest: true }], env,
    logger: { error(message) { initialDiagnostics.push(message); } } });
  assert.ok(daemon.guestPayload, 'tree reload must produce a payload without an operator root');
  assert.equal(initialDiagnostics.filter(message => message.includes('phase=guest-input-capture')).length, 0,
    'the selected tree is the compiler workspace, with zero second captures');
  const record = await readSourceRuntimeBundleRecord(daemon.entrypoint);
  assert.deepEqual(record.guestPayload, daemon.guestPayload);
  const launch = await resolveCliRuntimeLaunchSpec({ sourceRuntimeLaunch: record });
  assert.equal(launch.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT, record.guestPayload.root);
  assert.deepEqual(record.guestPayload.sourceCapture, record.sourceCapture);
  assert.equal(record.sourceCapture.revision, revision.revision);
  assert.deepEqual(projectRemoteGuestCliPayloadEnvironment(record.env), {
    HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: record.guestPayload.root,
    HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: JSON.stringify({ root: record.guestPayload.root, identity: record.guestPayload.identity }),
  });
  assert.equal((await import(pathToFileURL(join(record.guestPayload.root, 'package-dist/index.mjs')))).snapshot, 'captured',
    'guest payload uses the selected tree, never the moving checkout');
  assert.equal(daemon.guestPayload.archives, undefined, 'default-off source preparation does not export archives');
  const repeatDiagnostics = [];
  const repeatStarted = performance.now();
  const { daemon: repeated } = await prepareTree({ repoDir,
    stackBaseDir: fixture.path('stacks/tree-guest-repeat'), descriptorPath: revision.descriptorPath,
    components: [{ component: 'daemon', requiresManagedGuest: true }], env, logger: { error(message) { repeatDiagnostics.push(message); } } });
  t.diagnostic(`same-cut warm component preparation: ${Math.round(performance.now() - repeatStarted)} ms`);
  assert.equal(repeatDiagnostics.filter(message => message.includes('phase=guest-native-payload')).length, 0,
    'a second Stack on the same cut performs zero native payload builds');
  assert.equal(repeated.guestPayload.identity, daemon.guestPayload.identity);
  assert.equal(repeated.guestPayload.root, daemon.guestPayload.root, 'both Stacks read one completed payload tree');
  assert.deepEqual(repeated.guestPayload.sourceCapture, repeated.sourceCapture);
  assert.equal((await import(pathToFileURL(join(repeated.guestPayload.root, 'package-dist/index.mjs')))).snapshot, 'captured');

  await writeFile(join(cliDir, 'src/guest-only.ts'), 'export const guest = "two";');
  await git('add', 'apps/cli/src/guest-only.ts');
  await git('commit', '--quiet', '-m', 'change CLI source outside the guest import closure');
  const nextRevision = await resolveSourceTreeRevision({ repoDir, treesRoot: fixture.path('trees'),
    outputDir: fixture.path('changed-descriptors') });
  assert.notEqual(nextRevision.base, revision.base, 'this commit starts from a separate revision base');
  const nextDiagnostics = [];
  const { daemon: next } = await prepareTree({ repoDir, stackBaseDir: fixture.path('stacks/tree-guest-next'),
    descriptorPath: nextRevision.descriptorPath, components: [{ component: 'daemon', requiresManagedGuest: true }], env,
    logger: { error(message) { nextDiagnostics.push(message); } } });
  assert.equal(next.sourceCapture.revision, nextRevision.revision);
  assert.deepEqual(next.guestPayload.sourceCapture, next.sourceCapture);
  await t.test('an unimported source change reuses the native payload across revision bases', () => {
    assert.equal(nextDiagnostics.filter(message => message.includes('phase=guest-native-payload')).length, 0);
    assert.equal(next.guestPayload.identity, daemon.guestPayload.identity);
  });

  await t.test('a source change in the CLI entry rebuilds the native payload', async () => {
    await writeFile(join(cliDir, 'src/index.ts'), 'export const snapshot = "new captured CLI entry";');
    await git('add', 'apps/cli/src/index.ts');
    await git('commit', '--quiet', '-m', 'change the CLI entry used by the guest');
    const changedRevision = await resolveSourceTreeRevision({ repoDir, treesRoot: fixture.path('trees'),
      outputDir: fixture.path('descriptor-changed') });
    const diagnostics = [];
    const { daemon: changed } = await prepareTree({
      repoDir, stackBaseDir: fixture.path('stacks/tree-guest-changed'), descriptorPath: changedRevision.descriptorPath,
      components: [{ component: 'daemon', requiresManagedGuest: true }], env,
      logger: { error(message) { diagnostics.push(message); } },
    });
    assert.equal(diagnostics.filter(message => message.includes('phase=guest-native-payload')).length, 1);
    assert.notEqual(changed.guestPayload.identity, daemon.guestPayload.identity);
  });

  await t.test('a Home that exports guest packages starts first and publishes this version afterwards', async t => {
    const diagnostics = [];
    const homeEnv = { ...env, HAPPIER_DEV_GUEST_CLI_EXPORT: '1' };
    const prepared = await prepareCommittedSourceRuntimeComponents({ repoDir, stackBaseDir: fixture.path('stacks/tree-home'),
      sourceRevision: { rev: revision.revision }, components: [{ component: 'daemon' }, { component: 'server' }], env: homeEnv,
      logger: { error(message) { diagnostics.push(message); } } });
    assert.deepEqual(diagnostics.filter(message => message.includes('phase=guest-')), [], 'a reload performs no guest package work');
    assert.equal(prepared.daemon.guestPayload, undefined, 'the daemon installs the archive its Home serves');

    const launch = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch: prepared.server });
    const port = await pickNextFreeTcpPort(41_000);
    const home = spawn(launch.command, launch.args, { cwd: prepared.server.serverDir, stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...homeEnv, ...launch.env, PORT: String(port) } });
    t.after(async () => { if (home.exitCode === null) { home.kill('SIGKILL'); await once(home, 'exit'); } });
    const lines = createInterface({ input: home.stdout });
    let withheld;
    let published;
    for await (const line of lines) {
      if (line.startsWith('API ready')) withheld = await (await fetch(`http://127.0.0.1:${port}/guest`)).json();
      if (line.startsWith('[guest-package]') && line.includes('failed')) assert.fail(line);
      if (line.startsWith('[guest-package] ready')) {
        published = await (await fetch(`http://127.0.0.1:${port}/guest`)).json();
        break;
      }
    }
    assert.deepEqual(withheld, [null, null], 'no package is offered before this version has one');
    const [live, answered] = published;
    assert.deepEqual(answered, live, 'the Home answers with the published package without a restart');
    assert.equal(live.identity, daemon.guestPayload.identity, 'the package comes from the selected revision');
    const [archive] = live.archives;
    assert.equal(archive.sha256, createHash('sha256').update(await readFile(archive.archivePath)).digest('hex'));
    assert.equal((await import(pathToFileURL(join(live.root, 'package-dist/index.mjs')))).snapshot, 'captured',
      'Home exports its selected source revision');
  });
});

test('a checkout that names workers gets its guest payload from one, open changes included, and never builds it itself', compilerFixtureOptions, async t => {
  const { fixture, repoDir, env, target } = await createGuestPayloadFixture(t, { admission: false });
  withPatchedProcessEnv(t, { PATH: env.PATH });
  const sourceRepoDir = fixture.path('checkout');
  const input = 'apps/cli/src/index.ts';
  const files = {
    [input]: 'committed',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    // Stands in for the connection to a worker: the commit with its patch in a folder of its own.
    'apps/stack/bin/hstack-exec': `#!/bin/sh
      set -e; run=$(mktemp -d)
      while [ "$1" != -- ]; do case "$1" in --repo=*) repo=\${1#*=} ;; --base=*) base=\${1#*=} ;; --patch=*) patch=\${1#*=} ;; --arch=${process.arch}) typed=1 ;; esac; shift; done; shift
      [ -n "$typed" ] || { echo 'any type of computer would do' >&2; exit 1; }
      git -C "$repo" archive "$base" | tar -x -C "$run"; cd "$run"
      [ -z "$patch" ] || git apply "$patch"
      "$@"`,
    // Stands in for the commit's package build: the source file is the package.
    'apps/stack/scripts/build/source_guest_package.mjs': `
      import { execFileSync } from 'node:child_process';
      import { createHash } from 'node:crypto';
      import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
      const { repoDir, targets: [{ target }], retention } = JSON.parse(process.argv[3]);
      const text = readFileSync(repoDir + '/${input}', 'utf8');
      if (text === 'broken') throw new Error('compiler says no');
      console.log('noise on stdout');
      const home = retention.baseDir + '.guest-payload/abc';
      const archive = home + '/guest-payload-archives/' + target.os + '-' + target.arch + '.tar.gz';
      mkdirSync(home + '/guest-payload', { recursive: true }); mkdirSync(home + '/guest-payload-archives');
      writeFileSync(home + '/guest-payload/cli', text);
      execFileSync('tar', ['-czf', archive, '-C', home, 'guest-payload']);
      const sha256 = createHash('sha256').update(text === 'damaged' ? '' : readFileSync(archive)).digest('hex');
      writeFileSync(archive + '.json', JSON.stringify(sha256));
      writeFileSync(home + '/payload.json', JSON.stringify({ targetIdentities: { [target.os + '-' + target.arch]: 'from the worker' }, codeInputFiles: ['${input}'] }));`,
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(sourceRepoDir, path)), { recursive: true });
    await writeFile(join(sourceRepoDir, path), text);
  }
  await chmod(join(sourceRepoDir, 'apps/stack/bin/hstack-exec'), 0o755);
  const git = (...args) => runCapture('git', ['-C', sourceRepoDir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args]);
  await git('init', '-q'); await git('add', '-A'); await git('commit', '-qm', 'one');
  await git('config', 'happier.workerConfig', '/workers.json');
  const revision = (await git('rev-parse', 'HEAD')).trim();
  // The checkout still has the launcher of an earlier commit; the tree that is served has that of its own.
  const launcher = 'apps/stack/bin/hstack-exec';
  await mkdir(dirname(join(repoDir, launcher)), { recursive: true });
  await writeFile(join(repoDir, launcher), files[launcher], { mode: 0o755 });
  await writeFile(join(sourceRepoDir, launcher), '#!/bin/sh\necho earlier launcher >&2; exit 1\n');
  const retained = fixture.path('trees/base');
  const build = async text => {
    await writeFile(join(repoDir, input), text);
    return await buildSourceGuestPayload({ repoDir, sourceRepoDir, dependencyRootDir: repoDir, outputDir: fixture.path('output'),
      targets: [{ target, relativeDir: '' }], env: { ...env, HAPPIER_DEV_GUEST_CLI_EXPORT: '1' },
      commit: { revision, overlayPaths: [input] }, retention: { baseDir: retained, supportFingerprint: 'fixture-support' } });
  };
  await assert.rejects(build('broken'), /on a worker failed, and this computer does not build it instead: [^]*compiler says no/u);
  await assert.rejects(build('damaged'), /checksum mismatch/u);
  assert.deepEqual(await readdir(`${retained}.guest-payload`), [], 'nothing is published after a failure');
  const payload = await build('open change');
  assert.equal(await readFile(join(payload.root, 'cli'), 'utf8'), 'open change');
  assert.equal(payload.identity, 'from the worker');
  assert.equal(payload.archives.length, 1);
});
