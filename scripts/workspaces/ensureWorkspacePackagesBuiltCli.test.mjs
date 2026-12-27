// @happier-test-preparation source
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { installWorkspaceBuildProcessFixture } from '../../apps/stack/scripts/testkit/core/build_lock_fixture.mjs';
import { captureDevTargetSyncFixture } from '../../apps/stack/scripts/testkit/core/dev_target_sync.mjs';
import { runDevTargetCommand } from '../../apps/stack/scripts/utils/dev_targets/executor.mjs';

import { ensureWorkspacePackagesBuiltByName, ensureWorkspacePackagesBuiltForComponent } from './ensureWorkspacePackagesBuilt.mjs';

import {
  parseWorkspaceBuildArgs,
  runWorkspacePackageBuild,
} from './ensureWorkspacePackagesBuiltCli.mjs';

function fixtureCompilerPackageManager(root) {
  const path = join(root, 'fixture-package-manager.mjs');
  // Package-manager execution is an OS boundary. The fixture has no external
  // dependencies; retain the real compiler child without pnpm's auto-install.
  writeFileSync(path, `import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
assert.deepEqual(process.argv.slice(2), ['run', '--silent', 'build']);
const result = spawnSync(process.execPath, ['compile.mjs'], { stdio: 'inherit' });
process.exitCode = result.status ?? 1;
`);
  return path;
}

test('root workspace preparation forwards its environment and reuses current shared outputs across components', async (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'happier-preparation-cli-environment-'));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ private: true }));
  writeFileSync(join(repoRoot, 'pnpm-lock.yaml'), '# fixture\n');
  writeFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n');
  const packageDir = join(repoRoot, 'packages/example');
  mkdirSync(join(packageDir, 'src'), { recursive: true });
  writeFileSync(join(packageDir, 'src/index.ts'), 'export const value = "source";\n');
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({
    name: '@happier-dev/example', type: 'module', main: './dist/index.js',
    scripts: { build: 'node compile.mjs' },
  }));
  // The fixture compiler is a genuine child process. Admission, fingerprints,
  // package copying and the root preparation adapter execute their real paths.
  writeFileSync(join(packageDir, 'compile.mjs'), `import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
const output = process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR;
mkdirSync(output, {recursive: true});
writeFileSync(join(output, 'index.js'), 'export const value = ' + JSON.stringify(process.env.FIXTURE_PREPARATION_VALUE ?? 'missing') + ';\\n');
`);
  for (const app of ['cli', 'ui', 'server']) {
    const dir = join(repoRoot, 'apps', app);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@fixture/${app}`,
      dependencies: { '@happier-dev/example': '0.0.0' }, bundledDependencies: ['@happier-dev/example'] }));
  }
  const native = await installWorkspaceBuildProcessFixture(t, repoRoot);
  const env = { ...native.env, npm_execpath: fixtureCompilerPackageManager(repoRoot),
    HAPPIER_STACK_CANONICAL_HOME_DIR: join(repoRoot, '.fixture-home'),
    FIXTURE_PREPARATION_VALUE: 'from-root-preparation' };
  const options = { repoRoot, env, componentDirs: ['apps/cli', 'apps/server', 'apps/cli'] };
  const first = await runWorkspacePackageBuild(options);
  assert.deepEqual(first.built, ['@happier-dev/example']);
  for (const app of ['cli', 'server']) {
    assert.equal(readFileSync(join(repoRoot, 'apps', app, 'node_modules/@happier-dev/example/dist/index.js'), 'utf8'),
      'export const value = "from-root-preparation";\n');
  }
  assert.deepEqual((await runWorkspacePackageBuild(options)).built, [], 'a repeated preparation must reuse current outputs');

  // Named preparation must still tell publication about each current workspace,
  // without scanning its source again just to deliver the result.
  const fs = createRequire(import.meta.url)('node:fs');
  const readDir = fs.readdirSync;
  let sourceWalks = 0;
  let cancelDuringInspection;
  t.mock.method(fs, 'readdirSync', (path, ...args) => {
    if (path === join(packageDir, 'src')) {
      sourceWalks++;
      cancelDuringInspection?.abort();
    }
    return readDir(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const results = [];
  const warm = await runWorkspacePackageBuild({
    repoRoot, env, packageNames: ['@happier-dev/example'],
    onPackageBuildResult: ({ packageName, reason }) => results.push({ packageName, reason }),
  });
  assert.deepEqual(warm.built, []);
  assert.deepEqual(results, [{ packageName: '@happier-dev/example', reason: 'already-built' }]);
  assert.equal(sourceWalks, 1, 'one source inventory per current package');

  const sourceOnly = join(repoRoot, 'packages/source-only');
  mkdirSync(sourceOnly);
  writeFileSync(join(sourceOnly, 'package.json'), JSON.stringify({ name: '@fixture/source-only' }));
  const observed = [];
  const failure = new Error('observer failed');
  await assert.rejects(ensureWorkspacePackagesBuiltByName(repoRoot, ['@happier-dev/example', '@fixture/source-only'], {
    env,
    async onPackageBuildResult({ reason }) {
      observed.push(reason);
      if (observed.length === 1) throw failure;
    },
  }), error => error === failure);
  assert.deepEqual(observed.sort(), ['already-built', 'no-expected-files'], 'independent results settle on observer failure');

  // Source authors pass a signal without a progress observer. Abort while
  // inspecting the last package, after the batch has begun.
  if (process.platform === 'linux') {
    cancelDuringInspection = new AbortController();
    const { signal } = cancelDuringInspection;
    await assert.rejects(ensureWorkspacePackagesBuiltByName(repoRoot, ['@happier-dev/example'], {
      env, signal,
    }), error => signal.aborted && error === signal.reason);
  }
});

test('a configured workspace build refreshes controller and reachable target dist even with a disconnected mirror', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-target-workspace-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const native = await installWorkspaceBuildProcessFixture(t, root);
  const env = { ...native.env, npm_execpath: fixtureCompilerPackageManager(root) };
  const controller = join(root, 'controller');
  const replicas = ['command-worker', 'runtime-only-worker'].map(name => join(root, name));
  const packageName = '@happier-dev/example';
  for (const repo of [controller, ...replicas]) {
    mkdirSync(join(repo, 'packages/example/src'), { recursive: true });
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    writeFileSync(join(repo, 'pnpm-lock.yaml'), '# fixture\n');
    writeFileSync(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n');
    for (const app of ['cli', 'ui', 'server']) {
      mkdirSync(join(repo, 'apps', app), { recursive: true });
      writeFileSync(join(repo, 'apps', app, 'package.json'), JSON.stringify({ name: `@fixture/${app}` }));
    }
    writeFileSync(join(repo, 'packages/example/package.json'), JSON.stringify({ name: packageName,
      type: 'module', main: './dist/index.js', scripts: { build: 'node compile.mjs' } }));
    writeFileSync(join(repo, 'packages/example/src/index.ts'), 'export const initial = 1;\n');
    // Compiler and SSH transport are genuine process boundaries. Both invoke
    // child processes; graph, currentness, capture and publication stay real.
    writeFileSync(join(repo, 'packages/example/compile.mjs'), `import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync(process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR + '/index.js', readFileSync('src/index.ts'));
`);
    await runWorkspacePackageBuild({ repoRoot: repo, env, packageNames: [packageName] });
  }
  for (const repo of [controller, ...replicas]) writeFileSync(join(repo, 'packages/example/src/index.ts'),
    'export const initial = 1;\nexport const newlyAdded = 2;\n');
  const configPath = join(root, 'dev-targets.json');
  writeFileSync(configPath, JSON.stringify({ version: 3,
    targets: [...replicas, join(root, 'offline-worker'), join(root, 'ssh-timeout-worker')].map((repoDir, index) => ({
      name: ['command-worker', 'runtime-only-worker', 'offline-worker', 'ssh-timeout-worker'][index],
      ssh: 'fixture-worker', platform: 'posix', repoDir, cliHomeDir: join(root, 'worker-home'),
    })),
    commandExecution: { mode: 'prefer-target', target: 'command-worker', fallback: 'local' } }));
  const cli = fileURLToPath(new URL('./ensureWorkspacePackagesBuiltCli.mjs', import.meta.url));
  const skips = t.mock.method(console, 'warn', () => {});
  const options = { repoRoot: controller, env: { ...env, HAPPIER_EXEC_CONFIG_PATH: configPath },
    packageNames: [packageName], prepareConfiguredTargets: true,
    async runDevTargetCommandImpl(request) {
      const { target, commandArgs } = request;
      if (target.name === 'offline-worker') {
        return await runDevTargetCommand(request, {
          runCaptureResult({ args }) {
            const name = args[args.indexOf('list') + 1];
            return { ok: true, out: JSON.stringify([{ name, paused: false, status: 'connecting-beta' }]) };
          },
          spawnProcess() {
            assert.fail('an unsynchronized target must never start SSH');
          },
        });
      }
      if (target.name === 'ssh-timeout-worker') {
        return await runDevTargetCommand(request, {
          runCaptureResult: ({ command, args }) => captureDevTargetSyncFixture(command, args),
          spawnProcess({ onLine }) {
            onLine({ stream: 'stderr', line: 'ssh: connect to host fixture-worker port 22: Connection timed out' });
            return { completion: Promise.resolve({ code: 255, signal: null }) };
          },
        });
      }
      // Installing the target's dependencies runs over the same SSH boundary.
      if (commandArgs[1].endsWith('/remote_dependency_bootstrap.mjs')) return { code: 0, signal: null };
      const child = spawnSync(process.execPath, [cli, ...commandArgs.slice(2)], {
        cwd: target.repoDir, env: { ...env, HAPPIER_DEV_TARGET_EXECUTION: '1' }, encoding: 'utf8',
      });
      assert.equal(child.status, 0, child.stderr);
      return { code: child.status, signal: child.signal };
    },
  };
  const prepared = await runWorkspacePackageBuild(options);
  assert.equal(prepared.ok, true);
  assert.deepEqual(prepared.preparedTargets, ['command-worker', 'runtime-only-worker']);
  const warnings = skips.mock.calls.map(({ arguments: [line] }) => line);
  assert.equal(warnings.length, 2);
  assert.ok(warnings.some(line => /skipping target offline-worker.*synchronizing/.test(line)));
  assert.ok(warnings.some(line => /skipping target ssh-timeout-worker.*ssh-connect-timeout/.test(line)));
  for (const replica of [controller, ...replicas]) {
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval',
      `import { newlyAdded } from ${JSON.stringify(pathToFileURL(join(replica, 'packages/example/dist/index.js')).href)}; process.stdout.write(String(newlyAdded));`],
    { env: { ...process.env, NODE_OPTIONS: '' }, encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, '2');
  }
  assert.deepEqual((await runWorkspacePackageBuild(options)).built, [], 'unchanged controller output must be reused');
  writeFileSync(join(controller, 'packages/example/src/index.ts'),
    'export const initial = 1;\nexport const newlyAdded = 2;\nexport const afterReplicaFailure = 3;\n');
  await assert.rejects(runWorkspacePackageBuild({ ...options,
    runDevTargetCommandImpl: async () => ({ code: 255, signal: null }),
  }), /command-worker/);
  // A failed replica still fails the invocation, but never withholds the
  // controller's own publication from local consumers.
  assert.match(readFileSync(join(controller, 'packages/example/dist/index.js'), 'utf8'), /afterReplicaFailure/);
});
test('root preparation publishes missing plugin artifacts from current dist before component copies', async (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'happier-root-plugin-publication-'));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  writeFileSync(join(repoRoot, 'pnpm-lock.yaml'), '# fixture\n');
  writeFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/plugins/*\n');
  const packageName = '@happier-dev/plugins-selected';
  const packageDir = join(repoRoot, 'packages/plugins/selected');
  mkdirSync(join(packageDir, 'src'), { recursive: true });
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({
    name: packageName, version: '0.0.0', type: 'module', main: './dist/index.js',
    files: ['dist', '.happier-plugin'], scripts: { build: 'node compile.mjs' },
  }));
  writeFileSync(join(packageDir, 'tsconfig.json'), '{}');
  const manifest = {
    id: 'happier.selected',
    entrypoints: { daemon: './.happier-plugin/daemon.js' },
    contributes: { resources: [] },
  };
  writeFileSync(join(packageDir, 'src/manifest.ts'), `export const PLUGIN_MANIFEST = ${JSON.stringify(manifest)};\n`);
  writeFileSync(join(packageDir, 'compile.mjs'), `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
writeFileSync(join(process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR, 'index.js'), 'export function activate() {}\\n');
`);
  for (const app of ['ui', 'cli', 'server']) {
    const dir = join(repoRoot, 'apps', app);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@fixture/${app}`,
      ...(app === 'ui' ? {} : { dependencies: { [packageName]: '0.0.0' }, bundledDependencies: [packageName] }),
    }));
  }
  mkdirSync(join(repoRoot, 'apps/cli/scripts/build-owned'), { recursive: true });
  // Supply the publisher child at its process boundary. Root admission,
  // publisher selection and the component copies are real.
  writeFileSync(join(repoRoot, 'apps/cli/scripts/withNodeHeapLimit.mjs'), `import { spawnSync } from 'node:child_process';
const [command, ...args] = process.argv.slice(2);
process.exitCode = spawnSync(command, args, { stdio: 'inherit' }).status ?? 1;
`);
  writeFileSync(join(repoRoot, 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts'), `import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
assert.equal(args[args.indexOf('--workspace') + 1], 'plugins-selected');
assert.ok(args.includes('--package-artifacts'));
for (const component of ['cli', 'server']) {
  assert.equal(existsSync('apps/' + component + '/node_modules/${packageName}'), false);
}
const packageDir = 'packages/plugins/selected';
mkdirSync(packageDir + '/.happier-plugin');
copyFileSync(packageDir + '/dist/index.js', packageDir + '/.happier-plugin/daemon.js');
writeFileSync(packageDir + '/.happier-plugin/plugin.json', ${JSON.stringify(JSON.stringify(manifest))});
`);
  const native = await installWorkspaceBuildProcessFixture(t, repoRoot);
  const env = { ...native.env, npm_execpath: fixtureCompilerPackageManager(repoRoot),
    HAPPIER_STACK_CANONICAL_HOME_DIR: join(repoRoot, '.fixture-home') };
  assert.deepEqual((await ensureWorkspacePackagesBuiltByName(repoRoot, [packageName], { env })).built, [packageName]);
  assert.equal(existsSync(join(packageDir, '.happier-plugin')), false);

  const result = await runWorkspacePackageBuild({ repoRoot, env, componentDirs: ['apps/cli', 'apps/server'] });
  assert.equal(result.ok, true);
  assert.deepEqual(result.built, []);
  for (const app of ['cli', 'server']) {
    const installed = join(repoRoot, 'apps', app, 'node_modules', packageName, '.happier-plugin');
    assert.deepEqual(JSON.parse(readFileSync(join(installed, 'plugin.json'), 'utf8')), manifest);
    const runtime = await import(pathToFileURL(join(installed, 'daemon.js')).href);
    assert.equal(typeof runtime.activate, 'function');
  }
});

test('a cold plugin UI compile consumes its captured manifest even when a peer manifest is missing', async (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-plugin-ui-'));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  writeFileSync(join(repoRoot, 'pnpm-lock.yaml'), '# fixture\n');
  writeFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/plugins/*\n');
  for (const app of ['ui', 'cli', 'server']) {
    const dir = join(repoRoot, 'apps', app);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@fixture/${app}` }));
  }
  const packageName = '@happier-dev/plugins-selected';
  const packageDir = join(repoRoot, 'packages/plugins/selected');
  const peerDir = join(repoRoot, 'packages/plugins/peer');
  mkdirSync(join(packageDir, 'src'), { recursive: true });
  mkdirSync(peerDir);
  const runtimeDir = join(repoRoot, 'packages/cli-common');
  mkdirSync(runtimeDir);
  const preload = new URL('../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href;
  writeFileSync(join(runtimeDir, 'registerSourceRuntime.mjs'), `import ${JSON.stringify(preload)};\n`);
  symlinkSync(fileURLToPath(new URL('../../packages/protocol/', import.meta.url)), join(repoRoot, 'packages/protocol'), 'junction');
  writeFileSync(join(peerDir, 'package.json'), JSON.stringify({ name: '@happier-dev/plugins-peer', private: true }));
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({
    name: packageName, version: '0.0.0', private: true, type: 'module', main: './dist/index.js',
    scripts: { build: 'node compile.mjs', 'build:ui': 'fixture-ui-compiler' },
  }));
  const manifestPath = join(packageDir, 'src/manifest.ts');
  writeFileSync(manifestPath, `export const PLUGIN_MANIFEST = ${JSON.stringify({
    schemaVersion: 2, id: 'happier.selected', version: '0.0.0', displayName: 'Captured declaration',
    runtime: { apiVersion: 1 }, contributes: {},
  })};\n`);
  writeFileSync(join(packageDir, 'compile.mjs'), `import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
assert.notEqual(process.cwd(), ${JSON.stringify(packageDir)});
const manifest = JSON.parse(readFileSync('.happier-plugin/plugin.json', 'utf8'));
const output = process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR;
writeFileSync(join(output, 'index.js'), 'export default ' + JSON.stringify(manifest.displayName) + ';');
mkdirSync(join(output, 'happier-plugin-ui'), { recursive: true });
writeFileSync(join(output, 'happier-plugin-ui/ui-artifacts.json'), '{"version":1,"entries":[]}');
`);
  const native = await installWorkspaceBuildProcessFixture(t, repoRoot);
  const env = { ...native.env, npm_execpath: fixtureCompilerPackageManager(repoRoot),
    HAPPIER_STACK_CANONICAL_HOME_DIR: join(repoRoot, '.fixture-home') };
  const prepare = () => ensureWorkspacePackagesBuiltByName(repoRoot, [packageName], { env });
  assert.deepEqual((await prepare()).built, [packageName]);
  assert.equal(readFileSync(join(packageDir, 'dist/index.js'), 'utf8'), 'export default "Captured declaration";');
  assert.equal(existsSync(join(packageDir, '.happier-plugin')), false);
  assert.deepEqual((await prepare()).built, []);
  unlinkSync(manifestPath);
  await assert.rejects(prepare(), /Missing required plugin manifest for shippable plugin package selected:/);
});

test('the root package-build adapter delegates one package set to the canonical currentness owner', async () => {
  const calls = [];
  const result = await runWorkspacePackageBuild({
    repoRoot: '/repo',
    packageNames: ['alpha', 'beta', 'alpha'],
    ensureWorkspacePackagesBuiltByNameImpl: async (repoRoot, packageNames, { env, onPackageBuildResult, ...options }) => {
      assert.equal(env, process.env);
      assert.equal(typeof onPackageBuildResult, 'function');
      calls.push({ repoRoot, packageNames, options });
      return { ok: true, built: ['beta'], skipped: [] };
    },
    publishBundledPluginArtifactsAfterWorkspaceBuildImpl: async () => false,
  });

  assert.deepEqual(calls, [{
    repoRoot: '/repo',
    packageNames: ['alpha', 'beta'],
    options: { publicationMode: 'live' },
  }]);
  assert.deepEqual(result, { ok: true, built: ['beta'], skipped: [] });
});

test('the root package-build adapter rejects an empty package selection', async () => {
  await assert.rejects(
    runWorkspacePackageBuild({ repoRoot: '/repo', packageNames: [] }),
    /requires at least one workspace package name/,
  );
});

test('the root package-build adapter prepares component dependency closures through the canonical owner', async () => {
  const calls = [];
  const result = await runWorkspacePackageBuild({
    repoRoot: '/repo',
    componentDirs: ['apps/cli', 'apps/server', 'apps/cli'],
    ensureWorkspacePackagesBuiltForComponentImpl: async (componentDir, { env, onPackageBuildResult, ...options }) => {
      assert.equal(env, process.env);
      assert.equal(typeof onPackageBuildResult, 'function');
      calls.push({ componentDir, options });
      return { ok: true, built: [componentDir.split('/').at(-1)], skipped: [] };
    },
    publishBundledPluginArtifactsAfterWorkspaceBuildImpl: async () => false,
  });

  assert.deepEqual(calls, [
    { componentDir: '/repo/apps/cli', options: { publicationMode: 'live', deferBundledWorkspaceSync: true } },
    { componentDir: '/repo/apps/server', options: { publicationMode: 'live', deferBundledWorkspaceSync: true } },
  ]);
  assert.deepEqual(result, { ok: true, built: ['cli', 'server'], skipped: [] });
});

// The website reads the Design plugin's sources. Publishing that plugin for the app builds every package
// around it, so an error in one of those stopped website deploys (2026-12-25).
test('a component that only reads plugin sources is prepared without publishing the plugins', async () => {
  const selection = parseWorkspaceBuildArgs(['--for-component=apps/website', '--skip-plugin-publication']);
  let published = false;
  const result = await runWorkspacePackageBuild({
    ...selection,
    repoRoot: '/repo',
    ensureWorkspacePackagesBuiltForComponentImpl: async () => ({
      ok: true, built: ['@happier-dev/plugins-design'], skipped: [],
    }),
    publishBundledPluginArtifactsAfterWorkspaceBuildImpl: async () => { published = true; return false; },
  });
  assert.equal(published, false);
  assert.deepEqual(result, { ok: true, built: ['@happier-dev/plugins-design'], skipped: [] });
});

test('the root package-build adapter publishes the deduplicated rebuilt union once after every build', async () => {
  const events = [];
  const env = { HAPPIER_DEV_TARGET_EXECUTION: '1' };
  const result = await runWorkspacePackageBuild({
    repoRoot: '/repo',
    env,
    componentDirs: ['apps/ui', 'apps/cli'],
    ensureWorkspacePackagesBuiltForComponentImpl: async (componentDir) => {
      events.push(`build:${componentDir}`);
      return componentDir.endsWith('/ui')
        ? {
            ok: true,
            built: ['@happier-dev/plugins-inspector', '@happier-dev/plugin-ui'],
            skipped: [],
          }
        : {
            ok: true,
            built: ['@happier-dev/plugins-inspector', '@happier-dev/plugins-triage'],
            skipped: [],
          };
    },
    publishBundledPluginArtifactsAfterWorkspaceBuildImpl: async (options) => {
      events.push(['publish', options]);
      return true;
    },
    rebuildWorkspacesInvalidatedByBundledPluginPublicationImpl: async (options) => {
      events.push(['rebuild-generated', options]);
      return [];
    },
  });

  assert.deepEqual(events, [
    'build:/repo/apps/ui',
    'build:/repo/apps/cli',
    ['publish', {
      repoRoot: '/repo',
      workspaceNames: [
        '@happier-dev/plugins-inspector',
        '@happier-dev/plugin-ui',
        '@happier-dev/plugins-triage',
      ],
      env,
      pluginFailures: [],
      bundledPluginArtifactPublication: { mode: 'write', targetOwnedOnly: true },
    }],
    ['rebuild-generated', {
      repoRoot: '/repo',
      workspaceNames: [
        '@happier-dev/plugins-inspector',
        '@happier-dev/plugin-ui',
        '@happier-dev/plugins-triage',
      ],
      env,
    }],
  ]);
  assert.deepEqual(result, {
    ok: true,
    built: [
      '@happier-dev/plugins-inspector',
      '@happier-dev/plugin-ui',
      '@happier-dev/plugins-triage',
    ],
    skipped: [],
  });
});

test('the authoritative root package-build adapter retains full publication', async () => {
  const publications = [];
  await runWorkspacePackageBuild({
    repoRoot: '/repo',
    env: {},
    packageNames: ['@happier-dev/plugins-inspector'],
    ensureWorkspacePackagesBuiltByNameImpl: async () => ({
      ok: true,
      built: ['@happier-dev/plugins-inspector'],
      skipped: [],
    }),
    publishBundledPluginArtifactsAfterWorkspaceBuildImpl: async (options) => {
      publications.push(options);
      return false;
    },
  });

  assert.deepEqual(publications, [{
    repoRoot: '/repo',
    workspaceNames: ['@happier-dev/plugins-inspector'],
    env: {},
    pluginFailures: [],
    bundledPluginArtifactPublication: { mode: 'write' },
  }]);
});

test('the root package-build CLI separates package names from component preparation paths', () => {
  assert.deepEqual(parseWorkspaceBuildArgs([
    '@happier-dev/protocol',
    '--for-component=apps/cli',
    '--for-component=apps/server',
  ]), {
    packageNames: ['@happier-dev/protocol'],
    componentDirs: ['apps/cli', 'apps/server'],
  });
});
