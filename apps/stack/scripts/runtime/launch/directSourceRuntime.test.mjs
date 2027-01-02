import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import fs, { mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { delimiter, join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  directSourceEditsReach, isDirectSourceRuntimeMode, prepareDirectSourceDaemonLaunch, prepareDirectSourceServerDatabase,
  resolveDirectSourceRuntimeLaunch,
} from './directSourceRuntime.mjs';
import { resolveCliRuntimeLaunchSpec } from './resolveCliRuntimeLaunchSpec.mjs';
import { resolveServerRuntimeLaunchSpec } from './resolveServerRuntimeLaunchSpec.mjs';
import { resolveStackRuntimeLaunchContext } from './resolveStackRuntimeLaunchContext.mjs';
import { createHappyCliReloadExecutor, prepareDevDaemonSourceRuntime } from '../../utils/dev/daemon.mjs';
import { createDevServerReloadExecutor, preflightDevServerRestart } from '../../utils/dev/server.mjs';
import { resolveDaemonCommandSpec } from '../../daemon.mjs';
import { pickNextFreeTcpPort } from '../../utils/net/ports.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { resolveSourceRevisionCliRuntimeFlags } from '../../../../../packages/cli-common/sourceRuntimeDependencies.mjs';

const repoDir = '/work/checkout';
const loaderArgs = ['--conditions=happier-source', '--import',
  pathToFileURL(join(repoDir, 'packages/cli-common/registerSourceRuntime.mjs')).href];

/** A committed checkout whose source loader is a no-op, so plain .mjs files load as written. */
async function createCheckout(t, prefix) {
  const fixture = await createTempFixture(t, { prefix });
  for (const dir of ['packages/cli-common', 'packages/shared/src', 'apps/cli/src', 'apps/server/sources/app']) {
    await mkdir(fixture.path(dir), { recursive: true });
  }
  await writeFile(fixture.path('packages/cli-common/registerSourceRuntime.mjs'), '');
  await writeFile(fixture.path('packages/shared/src/committed.mjs'), 'export const committed = 1;\n');
  const git = (...args) => execFileSync('git', ['-C', fixture.root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'base');
  return fixture;
}

test('only HAPPIER_STACK_RUNTIME_MODE=direct selects direct checkout source', () => {
  assert.equal(isDirectSourceRuntimeMode({ HAPPIER_STACK_RUNTIME_MODE: 'direct' }), true);
  for (const mode of [undefined, 'source', 'live', 'committed', 'source-snapshot']) {
    assert.equal(isDirectSourceRuntimeMode({ HAPPIER_STACK_RUNTIME_MODE: mode }), false, String(mode));
  }
});

test('a direct daemon runs the checkout CLI entry through the source loader', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-direct-cli-' });
  await mkdir(fixture.path('packages/cli-common'), { recursive: true });
  await mkdir(fixture.path('apps/cli/src'), { recursive: true });
  await writeFile(fixture.path('packages/cli-common/registerSourceRuntime.mjs'), '');
  await writeFile(fixture.path('apps/cli/src/index.ts'), '');
  const { launch } = resolveDirectSourceRuntimeLaunch({ repoDir: fixture.root, component: 'daemon' });
  const spec = await resolveCliRuntimeLaunchSpec({ sourceRuntimeLaunch: launch });
  assert.equal(spec.command, process.execPath);
  const fixtureLoaderArgs = ['--conditions=happier-source', '--import',
    pathToFileURL(fixture.path('packages/cli-common/registerSourceRuntime.mjs')).href];
  assert.deepEqual(spec.args, [...fixtureLoaderArgs, fixture.path('apps/cli/src/index.ts')]);
  assert.equal(spec.cliDir, fixture.path('apps/cli'));
  // The CLI's own detached relaunch reads the same flags owner.
  assert.deepEqual(resolveSourceRevisionCliRuntimeFlags(fixture.path('apps/cli/src/index.ts')), fixtureLoaderArgs);
  assert.deepEqual(resolveSourceRevisionCliRuntimeFlags(join(repoDir, 'apps/cli/src/index.ts')), [],
    'without a checkout loader there is nothing to preload');
});

test('stack daemon commands that carry only the CLI entry still preload the checkout source loader', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-direct-cli-command-' });
  await mkdir(fixture.path('packages/cli-common'), { recursive: true });
  await mkdir(fixture.path('apps/cli/src'), { recursive: true });
  await writeFile(fixture.path('packages/cli-common/registerSourceRuntime.mjs'), '');
  const entry = fixture.path('apps/cli/src/index.ts');
  await writeFile(entry, '');
  const loader = ['--conditions=happier-source', '--import',
    pathToFileURL(fixture.path('packages/cli-common/registerSourceRuntime.mjs')).href];
  for (const launch of [{ cliEntrypoint: entry }, { cliNodeEntrypoint: entry }]) {
    const spec = resolveDaemonCommandSpec({ cliBin: fixture.path('apps/cli/bin/happier.mjs'), ...launch,
      env: {} });
    assert.deepEqual(spec.argsPrefix.slice(-4), [...loader, entry], JSON.stringify(launch));
  }
});

test('a direct Home runs the checkout server entry through the source loader with a retained transform cache', async t => {
  const stackBaseDir = (await createTempFixture(t, { prefix: 'hstack-direct-server-' })).root;
  const { launch } = resolveDirectSourceRuntimeLaunch({ repoDir, component: 'server', stackBaseDir,
    serverComponent: 'happier-server-light', dbProvider: 'sqlite' });
  const spec = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch: launch, env: {} });
  assert.equal(spec.command, process.execPath);
  assert.deepEqual(spec.args, [...loaderArgs, join(repoDir, 'apps/server/sources/main.light.ts')]);
  assert.equal(spec.serverDir, join(repoDir, 'apps/server'));
  assert.deepEqual(spec.migration, { mode: 'in-process' });
  assert.equal(spec.env.HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR, join(stackBaseDir, 'cache', 'direct-source-tsx'));
  const full = resolveDirectSourceRuntimeLaunch({ repoDir, component: 'server', stackBaseDir,
    serverComponent: 'happier-server', dbProvider: 'postgres' });
  assert.equal(full.launch.entrypoint, join(repoDir, 'apps/server/sources/main.ts'));
});

test('direct mode prepares the dev daemon without building a source bundle', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-dev-daemon-');
  const prepared = await prepareDevDaemonSourceRuntime({ sourceRuntimeOptions: { repoDir: fixture.root, stackBaseDir: fixture.path('stack') },
    env: { HAPPIER_STACK_RUNTIME_MODE: 'direct' } }, {
    buildSourceRuntimeBundleImpl: async () => assert.fail('direct mode must not build a bundle'),
    logger: { log() {} },
  });
  assert.equal(prepared.launch.entrypoint, join(fixture.root, 'apps/cli/src/index.ts'));
});

test('direct mode prepares a Home restart from the checkout without building a source bundle', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-home-');
  // The database preparation has its own test below; this one covers the launch.
  const serverEnv = { HAPPIER_STACK_RUNTIME_MODE: 'direct', HAPPIER_DB_PROVIDER: 'sqlite', RUN_MIGRATIONS: '0' };
  const prepared = await preflightDevServerRestart({ serverDir: join(fixture.root, 'apps/server'),
    serverComponentName: 'happier-server-light', serverEnv,
    sourceRuntimeOptions: { repoDir: fixture.root, stackBaseDir: fixture.path('stack'), logger: { log() {} } } });
  assert.equal(prepared.sourceRuntimeLaunchSpec.entrypoint, join(fixture.root, 'apps/server/sources/main.light.ts'));
  assert.equal(prepared.sourceRuntimeLaunchSpec.args.at(-1), join(fixture.root, 'apps/server/sources/main.light.ts'));
  assert.notEqual(prepared.sourceRuntimeLaunchSpec.identity,
    (await preflightDevServerRestart({ serverDir: join(fixture.root, 'apps/server'), serverComponentName: 'happier-server-light',
      serverEnv: { ...serverEnv }, sourceRuntimeOptions: { repoDir: fixture.root, stackBaseDir: fixture.path('stack'),
        logger: { log() {} } } })).sourceRuntimeLaunchSpec.identity,
    'each preparation is a new generation, so the reload owner never skips a changed checkout');
});

test('a direct daemon gets plugin manifests of its own while the stored ones do not fit the source, and a Home does not wait', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-manifests-');
  const stackBaseDir = fixture.path('stack');
  const tools = 'apps/cli/scripts/build-owned';
  await mkdir(fixture.path(tools, 'bundledPlugins'), { recursive: true });
  const write = (path, text) => writeFile(fixture.path(path), text);
  await write(`${tools}/bundledPlugins/actionSurfaceParity.ts`, `import { readFileSync } from 'node:fs';
    export const readBundledManifestFindings = root => JSON.parse(readFileSync(root + '/findings', 'utf8'));`);
  const generator = after => write(`${tools}/generateBundledPluginEntries.ts`, `import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
    appendFileSync(${JSON.stringify(fixture.path('made'))}, 'x');
    const root = process.argv[process.argv.indexOf('--daemon-output-root') + 1] + '/apps/cli';
    mkdirSync(root, { recursive: true });
    writeFileSync(root + '/findings', '[]');
    ${after}`);
  await generator('');
  await mkdir(fixture.path('apps/cli/assets/bundled-plugin-manifests'), { recursive: true });
  await write('apps/cli/assets/bundled-plugin-manifests/design.json', '{}');
  const env = { HAPPIER_STACK_RUNTIME_MODE: 'direct', HAPPIER_DB_PROVIDER: 'sqlite', RUN_MIGRATIONS: '0' };
  const said = [];
  const logger = { log: line => said.push(line), warn: line => said.push(line) };
  const root = async options => (await prepareDevDaemonSourceRuntime({ sourceRuntimeOptions: { repoDir: fixture.root, stackBaseDir, ...options }, env }, { logger }))
    .launch.env.HAPPIER_SOURCE_RUNTIME_PLUGIN_MANIFEST_ROOT;
  const made = () => readFile(fixture.path('made'), 'utf8').catch(() => '');
  const checkout = fixture.path('apps/cli');
  const own = join(stackBaseDir, 'cache/direct-plugin-manifests/apps/cli');

  await write('apps/cli/findings', '[]');
  assert.equal(await root(), checkout);
  await write('apps/cli/findings', '["deploy target: missing field"]');
  await preflightDevServerRestart({ serverDir: fixture.path('apps/server'), serverComponentName: 'happier-server-light', serverEnv: { ...env },
    sourceRuntimeOptions: { repoDir: fixture.root, stackBaseDir, logger } });
  assert.equal(await made(), '');
  assert.equal(await root(), own);
  assert.match(said.join('\n'), /deploy target: missing field\); writing this Stack's own/u);
  assert.equal(await root(), own);
  assert.equal(await made(), 'x', 'those of the last start still fit');

  await writeFile(join(own, 'findings'), '["another field"]');
  assert.equal(await root(), own);
  assert.equal(await made(), 'xx');

  await write('apps/cli/assets/bundled-plugin-manifests/design.json', '{"one":"more Action"}');
  // The start counts in whole milliseconds and rightly writes them again for a file changed within its own.
  const changedAt = new Date();
  await fs.utimes(fixture.path('apps/cli/assets/bundled-plugin-manifests/design.json'), changedAt, changedAt);
  assert.equal(await root(), own);
  assert.equal(await made(), 'xxx', 'an older copy that loads lacks what the checkout got since');
  assert.equal(await root(), own);
  assert.equal(await made(), 'xxx');

  await writeFile(join(own, 'findings'), '["another field"]');
  await generator("throw new Error('cannot generate');");
  assert.equal(await root(), checkout, 'a daemon with some refused plugins is better than none');
  assert.match(said.at(-1), /could not prepare plugin manifests/u);
  await generator('setInterval(() => {}, 1000);');
  await assert.rejects(root({ signal: AbortSignal.timeout(3_000) }));
  assert.deepEqual((await fs.readdir(join(stackBaseDir, 'cache'))).filter(name => name.startsWith('direct-plugin')), ['direct-plugin-manifests']);
});

test('an exporting direct Home serves while its guest package failure is logged', { timeout: 15_000 }, async t => {
  const fixture = await createCheckout(t, 'hstack-direct-guest-');
  const port = await pickNextFreeTcpPort(42_000);
  await writeFile(fixture.path('apps/server/sources/main.light.ts'), `
    import { createServer } from 'node:http';
    createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ status: 'ok', service: 'happier-server' }));
    }).listen(Number(process.env.PORT), '127.0.0.1', () => console.error('fixture listening'));
  `);
  const serverEnv = { ...process.env, PORT: String(port), HAPPIER_STACK_RUNTIME_MODE: 'direct',
    HAPPIER_DEV_GUEST_CLI_EXPORT: '1', RUN_MIGRATIONS: '0' };
  const { sourceRuntimeLaunchSpec: spec } = await preflightDevServerRestart({
    serverDir: fixture.path('apps/server'), serverComponentName: 'happier-server-light', serverEnv,
    sourceRuntimeOptions: { repoDir: fixture.root, stackBaseDir: fixture.path('stack'), logger: { log() {} } },
  });
  const home = spawn(spec.command, spec.args, { env: { ...serverEnv, ...spec.env }, stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = once(home, 'exit');
  t.after(async () => { home.kill(); await exited; });
  const lines = createInterface({ input: home.stderr });
  const failures = [];
  for await (const line of lines) {
    if (line === 'fixture listening') {
      assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    }
    if (line.startsWith('[guest-package] failed')) { failures.push(line); break; }
    if (line === 'fixture listening' && !spec.env.HAPPIER_STACK_SOURCE_GUEST_PACKAGE) break;
  }
  assert.match(failures.join(''), /failed;.*missing its tool archives/u);
  assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
});

test('stack daemon start in direct mode launches the checkout CLI instead of a selected or rebuilt bundle', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-daemon-start-');
  const env = { HAPPIER_STACK_STACK: 'direct-live', HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
    HAPPIER_STACK_REPO_DIR: fixture.root, HAPPIER_STACK_RUNTIME_MODE: 'direct' };
  // A Stack that previously ran bundles keeps its loaded-identity record; the declaration still wins.
  const activeRuntimeState = { sourceRuntimeIdentities: { daemon: { selected: 'old-bundle', loaded: 'old-bundle' } } };
  const context = await resolveStackRuntimeLaunchContext({ env, purpose: 'daemon-start', activeRuntimeState });
  assert.equal(context.cliLaunchSpec.entrypoint, join(fixture.root, 'apps/cli/src/index.ts'));
  assert.equal(context.sourceRuntimeLaunchUpdate.launch.entrypoint, join(fixture.root, 'apps/cli/src/index.ts'));
  const loadedFiles = context.cliLaunchSpec.env.HAPPIER_SOURCE_RUNTIME_LOADED_FILES;
  assert.ok(loadedFiles, 'a direct Stack computer must record the files it loads');
  assert.equal(loadedFiles, context.sourceRuntimeLaunchUpdate.launch.loadedSource.path);
});

test('direct daemon launch publishes screens, admits screen-only refreshes and survives a broken screen', async t => {
  const { renderIndexedBundledDeclaration } = await import(
    '../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs');
  const fixture = await createCheckout(t, 'hstack-direct-daemon-screens-');
  const write = async (path, content) => {
    await mkdir(fixture.path(path, '..'), { recursive: true });
    await writeFile(fixture.path(path), content);
  };
  const manifest = { schemaVersion: 2, id: 'happier.example', version: '0.0.0', displayName: 'Example',
    runtime: { apiVersion: 1 }, contributes: { ui: {
      renderers: [{ id: 'panel', kind: 'reactNative', artifact: 'panel' }],
      views: [{ id: 'panel', container: 'appPage', target: { kind: 'app' }, renderer: 'panel', title: 'Example' }],
    } } };
  const current = 'packages/plugins/example/src/panel.ts';
  const neighbor = 'packages/shared/src/label.ts';
  const output = 'packages/plugins/example/dist/happier-plugin-ui/react-native/panel/entry.cjs.bundle';
  await write('pnpm-workspace.yaml', "packages: ['packages/*', 'packages/plugins/*']");
  await write('apps/cli/package.json', '{"name":"@happier-dev/cli"}');
  await write('apps/ui/package.json', '{"name":"@happier-dev/app"}');
  await write('node_modules/.modules.yaml', 'packageManager: pnpm'.trimEnd());
  await write('packages/shared/package.json', JSON.stringify({ name: '@fixture/shared',
    exports: { '.': { 'happier-source': './src/label.ts' } } }));
  await write(neighbor, 'export const label = "screen-first";');
  await write('packages/plugins/example/package.json', JSON.stringify({ name: '@happier-dev/plugins-example',
    version: manifest.version, exports: { './happier-plugin-ui/panel': { 'happier-source': './src/panel.ts' } } }));
  await write(current,
    'import { label } from "@fixture/shared"; export function renderSurface() { return label; }');
  await write('apps/cli/assets/bundled-plugin-manifests/example.json', renderIndexedBundledDeclaration({
    summary: { v: 1, manifest, inputHintsByActionId: {}, declarationDigest: 'example', canonicalDeclarationDigest: 'example' }, inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  }));

  const otherOutput = output.replace('/example/', '/another/');
  await write('packages/plugins/another/package.json', JSON.stringify({ name: '@happier-dev/plugins-another',
    version: manifest.version, exports: { './happier-plugin-ui/panel': { 'happier-source': './src/panel.ts' } } }));
  await write('packages/plugins/another/src/panel.ts', 'export function renderSurface() { return "other-screen"; }');
  await write('apps/cli/assets/bundled-plugin-manifests/another.json', renderIndexedBundledDeclaration({
    summary: { v: 1, manifest: { ...manifest, id: 'happier.another' }, inputHintsByActionId: {},
      declarationDigest: 'another', canonicalDeclarationDigest: 'another' },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  }));

  const env = { HAPPIER_STACK_STACK: 'direct-screens', HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
    HAPPIER_STACK_REPO_DIR: fixture.root, HAPPIER_STACK_RUNTIME_MODE: 'direct' };
  const start = () => resolveStackRuntimeLaunchContext({ env, purpose: 'daemon-start' });
  const first = await start();
  assert.match(await readFile(fixture.path(output), 'utf8'), /screen-first/);
  const { launch } = first.sourceRuntimeLaunchUpdate;
  const loaded = launch.loadedSource.path;
  await writeFile(loaded, fixture.path('apps/cli/src/index.ts') + '\n');
  const stackBaseDir = fixture.path('stacks', 'direct-screens');
  const reaches = changed => directSourceEditsReach(launch, async () => [fixture.path(changed)], fixture.root);
  for (const changed of [current, neighbor, 'apps/cli/native/processcustody/main.go',
    'packages/iroh-native/rust/happier-session-holder/src/main.rs']) {
    assert.equal(await reaches(changed), true, changed);
  }
  assert.equal(await reaches('apps/server/sources/main.light.ts'), false);

  const inventory = fixture.path('.project/tmp/source-cli-plugin-ui/inventory.js');
  const firstInode = (await stat(fixture.path(output))).ino;
  const otherInode = (await stat(fixture.path(otherOutput))).ino;
  const sourceLoader = new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url);
  // Worker runs share compiler inodes. Linking or unlinking another run changes
  // their ctimes, while this fixture controls edits only under its own checkout.
  function fixtureLstat(lstat, toolingRoot, fixtureRoot) {
    return async (path, ...args) => {
      const entry = await lstat(path, ...args);
      if (args.length === 0 && typeof path === 'string' && path.startsWith(toolingRoot)
        && !path.startsWith(fixtureRoot) && entry.isFile()) {
        entry.ctimeMs = entry.mtimeMs;
      }
      return entry;
    };
  }
  const statRoots = [fileURLToPath(new URL('../../', sourceLoader)), fixture.root + sep];
  const lstat = t.mock.method(fs, 'lstat', fixtureLstat(fs.lstat, ...statRoots));
  syncBuiltinESMExports();
  t.after(() => {
    lstat.mock.restore();
    syncBuiltinESMExports();
  });
  const freshProcessStart = () => execFileSync(process.execPath, [
    '--conditions=happier-source', '--import', sourceLoader.href, '--input-type=module', '-e', `
    import fs from 'node:fs/promises';
    import { registerHooks, syncBuiltinESMExports } from 'node:module';
    fs.lstat = (${fixtureLstat})(fs.lstat, ...${JSON.stringify(statRoots)});
    syncBuiltinESMExports();
    registerHooks({ load(url, context, next) {
      if (/apps[/]ui[/]scripts[/](prepareSourcePluginUiArtifacts|generateBundledPluginUiArtifacts)[.]mjs$/.test(url)) {
        console.log(url);
      }
      return next(url, context);
    } });
    const { prepareSourceCliPluginUiArtifacts } = await import(${JSON.stringify(new URL('../../../../cli/scripts/prepareSourcePluginUiArtifacts.mjs', import.meta.url).href)});
    await prepareSourceCliPluginUiArtifacts({ repoRoot: ${JSON.stringify(fixture.root)}, changedOnly: true });
  `], { encoding: 'utf8' });
  assert.doesNotMatch(freshProcessStart(), /apps[/]ui[/]scripts[/].*PluginUiArtifacts/, 'an unchanged process loads neither compiler nor publisher');
  assert.equal((await stat(fixture.path(output))).ino, firstInode);

  // The work of that process, called here so that its files and lines can be watched.
  const { prepareSourceCliPluginUiArtifacts } = await import('../../../../cli/scripts/prepareSourcePluginUiArtifacts.mjs');
  const { sourceRevisionTreesRoot, withSourcePluginUiInputCache } = await import('../../build/source_revision_install.mjs');
  const prepare = () => withSourcePluginUiInputCache(sourceRevisionTreesRoot(stackBaseDir), inputCacheDir =>
    prepareSourceCliPluginUiArtifacts({ repoRoot: fixture.root, inputCacheDir, changedOnly: true }));
  const visits = [];
  let duringCheck;
  const diagnostics = t.mock.method(console, 'error', (...args) => {
    const visit = /phase=plugin-ui-input-reuse visited=(\d+) compiled=(\d+) reused=(\d+)/u.exec(args.join(' '));
    if (visit) {
      visits.push(visit.slice(1).map(Number));
      duringCheck?.();
    }
  });
  const record = fixture.path('packages/plugins/example/dist/happier-plugin-ui/.happier-build-inputs.json');
  const touchSource = async () => {
    const old = new Date((await stat(record)).mtimeMs - 1000);
    await utimes(fixture.path(neighbor), old, old);
    assert.ok((await stat(fixture.path(neighbor))).ctimeMs > (await stat(record)).mtimeMs);
  };

  await touchSource();
  await prepare();
  assert.deepEqual(visits.splice(0), [[1, 0, 1]], 'unchanged bytes with a newer ctime are checked once');
  await prepare();
  assert.deepEqual(visits.splice(0), [], 'an accepted date-only change is remembered');

  await touchSource();
  duringCheck = () => writeFileSync(fixture.path(neighbor), 'export const label = "screen-second";');
  await prepare();
  duringCheck = undefined;
  assert.deepEqual(visits.splice(0), [[1, 0, 1]]);
  const readPublishedFile = fs.readFile;
  const guard = t.mock.method(fs, 'readFile', async (path, ...args) => {
    assert.notEqual(path, fixture.path(otherOutput), 'partial publication reuses the unselected graph without reading its bundle');
    return await readPublishedFile(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    await prepare();
  } finally {
    guard.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(visits.splice(0), [[1, 1, 0]], 'the next start sees an edit made during the prior check');
  assert.match(await readFile(fixture.path(output), 'utf8'), /screen-second/);
  const { readBundledPluginUiArtifactsRetainedInventory } = await import('../../../../ui/scripts/generateBundledPluginUiArtifacts.mjs');
  const { roots } = readBundledPluginUiArtifactsRetainedInventory(inventory);
  assert.equal(roots.get('happier.another'), fixture.path('packages/plugins/another/dist/happier-plugin-ui'),
    'partial publication retains the other screen in the inventory');
  assert.equal((await stat(fixture.path(otherOutput))).ino, otherInode);
  assert.match(await readFile(fixture.path(otherOutput), 'utf8'), /other-screen/);

  // The Stack's supervisor runs for days. What it once loaded of Protocol must not judge today's manifests.
  await write(neighbor, 'export const label = "screen-third";');
  const oldSupervisor = spawnSync(process.execPath, [
    '--conditions=happier-source', '--import', sourceLoader.href, '--input-type=module', '-e', `
    import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, next) {
      if (!/packages[/]protocol[/]src[/]plugins[/]manifest[/]v2[.]ts$/.test(url)) return next(url, context);
      return { format: 'module', shortCircuit: true, source: 'export * from ' + JSON.stringify(url + '?current') + ';'
        + 'const refuse = () => { throw new Error("refused by an old generation"); };'
        + 'export const PluginManifestV2Schema = { parse: refuse, safeParse: refuse };' };
    } });
    const { resolveStackRuntimeLaunchContext } = await import(${JSON.stringify(new URL('./resolveStackRuntimeLaunchContext.mjs', import.meta.url).href)});
    await resolveStackRuntimeLaunchContext({ env: ${JSON.stringify(env)}, purpose: 'daemon-start' });
  `], { encoding: 'utf8' });
  assert.equal(oldSupervisor.status, 0, oldSupervisor.stderr);
  assert.doesNotMatch(oldSupervisor.stderr, /plugin_ui_artifact_invalid|old generation/);
  assert.match(await readFile(fixture.path(output), 'utf8'), /screen-third/);

  await write(current, 'export function renderSurface() {');
  const beforeFailure = (await stat(record)).mtimeMs;
  await prepare();
  const broken = await start();
  assert.equal(broken.cliLaunchSpec.entrypoint, fixture.path('apps/cli/src/index.ts'));
  assert.ok(diagnostics.mock.calls.some(call => call.arguments.join(' ').includes('happier.example')));
  assert.equal((await stat(record)).mtimeMs, beforeFailure, 'a failed plugin retains its previous check time');
  assert.match(await readFile(fixture.path(output), 'utf8'), /screen-third/);
});

test('a direct daemon prepares missing and stale native custody before launch', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await createCheckout(t, 'hstack-direct-daemon-native-');
  const goSource = fixture.path('apps/cli/native/processcustody/main.go');
  const rustSource = fixture.path('packages/iroh-native/rust/happier-session-holder/src/main.rs');
  const addonSource = fixture.path('packages/iroh-native/rust/happier-iroh-node/src/lib.rs');
  for (const dir of ['bin', 'apps/cli/native/processcustody', 'packages/iroh-native/rust/happier-session-holder/src',
    'packages/iroh-native/rust/happier-iroh-node/src']) {
    await mkdir(fixture.path(dir), { recursive: true });
  }
  await writeFile(fixture.path('apps/cli/native/processcustody/go.mod'), 'module fixture\n');
  await writeFile(goSource, 'go-v1');
  await writeFile(rustSource, 'rust-v1');
  await writeFile(addonSource, 'addon-v1');
  await writeFile(fixture.path('packages/iroh-native/rust/Cargo.toml'), '[workspace]\nmembers = ["happier-iroh-node", "happier-session-holder"]\n');
  await writeFile(fixture.path('bin/go'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'env') console.log('{}');
else fs.copyFileSync('main.go', args[args.indexOf('-o') + 1]);
`, { mode: 0o755 });
  await writeFile(fixture.path('bin/cargo'), `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const target = args[args.indexOf('--target') + 1];
if (target.endsWith('-linux-musl') && process.env.FAKE_MUSL_UNAVAILABLE) {
  console.error('fixture musl toolchain unavailable');
  process.exit(1);
}
if (process.env.FAKE_CARGO_FAIL) {
  console.error('fixture compiler refused source');
  process.exit(1);
}
const output = path.join(process.env.CARGO_TARGET_DIR, target, 'release');
fs.mkdirSync(output, { recursive: true });
if (args.some(arg => arg.includes('happier-iroh-node'))) fs.copyFileSync('rust/happier-iroh-node/src/lib.rs', path.join(output, 'libhappier_iroh_node.so'));
else fs.copyFileSync('rust/happier-session-holder/src/main.rs', path.join(output, 'happier-session-holder'));
`, { mode: 0o755 });
  const env = { ...process.env, PATH: [fixture.path('bin'), process.env.PATH].join(delimiter),
    HAPPIER_STACK_STACK: 'direct-native', HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
    HAPPIER_STACK_REPO_DIR: fixture.root, HAPPIER_STACK_RUNTIME_MODE: 'direct', HAPPIER_DEV_GUEST_CLI_EXPORT: undefined };
  const prepare = overrides => resolveStackRuntimeLaunchContext({ env: { ...env, ...overrides }, purpose: 'daemon-start' });
  const custody = fixture.path('apps/cli/tools/unpacked/happier-process-custody');
  const holder = fixture.path(`packages/iroh-native/native/happier-session-holder.linux-${process.arch}`);
  const addon = fixture.path(`packages/iroh-native/native/happier-iroh-native-lifecycle.linux-${process.arch}.node`);

  await prepare();
  assert.equal(await readFile(custody, 'utf8'), 'go-v1');
  assert.equal(await readFile(holder, 'utf8'), 'rust-v1');
  assert.equal(await readFile(addon, 'utf8'), 'addon-v1', 'a fresh checkout gets the addon its daemon loads');
  const initial = await stat(holder);
  const initialAddon = await stat(addon);
  await prepare({ FAKE_CARGO_FAIL: '1' });
  assert.equal((await stat(addon)).ino, initialAddon.ino, 'a current addon is not built again');
  assert.equal((await stat(holder)).ino, initial.ino, 'current parts are not republished');
  await writeFile(goSource, 'go-v2');
  await writeFile(rustSource, 'rust-v2');
  await assert.rejects(prepare({ FAKE_CARGO_FAIL: '1' }), /session-holder.*fixture compiler refused source/i);
  assert.equal(await readFile(holder, 'utf8'), 'rust-v1', 'a compiler failure preserves the previous executable');
  await prepare();
  assert.equal(await readFile(custody, 'utf8'), 'go-v2');
  assert.equal(await readFile(holder, 'utf8'), 'rust-v2');
  assert.notEqual((await stat(holder)).ino, initial.ino, 'publication replaces the old inode');
  await writeFile(addonSource, 'addon-v2');
  const diagnostics = t.mock.method(console, 'error', () => {});
  await prepare({ FAKE_CARGO_FAIL: '1' });
  assert.equal(await readFile(addon, 'utf8'), 'addon-v1', 'the daemon still starts, with the previous addon');
  assert.ok(diagnostics.mock.calls.some(call => /iroh-node-addon.*fixture compiler refused source/i.test(call.arguments.join(' '))));
  await prepare();
  assert.equal(await readFile(addon, 'utf8'), 'addon-v2');

  const arches = ['x64', 'arm64'];
  const targets = arches.map(arch =>
    fixture.path(`packages/iroh-native/native/targets/happier-session-holder.linux-${arch}-musl`));
  const targetHelpers = arches.map(arch =>
    fixture.path(`apps/cli/tools/unpacked/targets/happier-process-custody.linux-${arch}`));
  await prepare({ HAPPIER_DEV_GUEST_CLI_EXPORT: 'true' });
  for (const target of [...targets, ...targetHelpers]) await assert.rejects(stat(target), { code: 'ENOENT' });

  const withGuestExport = { HAPPIER_DEV_GUEST_CLI_EXPORT: '1' };
  await t.test('missing musl tools are logged without refusing the daemon start', async () => {
    diagnostics.mock.resetCalls();
    const context = await prepare({ ...withGuestExport, FAKE_MUSL_UNAVAILABLE: '1' });
    assert.equal(context.cliLaunchSpec.entrypoint, fixture.path('apps/cli/src/index.ts'));
    assert.ok(diagnostics.mock.calls.some(call =>
      /session-holder target linux-.*-musl.*fixture musl toolchain unavailable/i.test(call.arguments.join(' '))),
    'the optional target failure is logged with the compiler diagnostic');
  });

  await t.test('guest export prepares both Session target holders', async () => {
    await prepare(withGuestExport);
    for (const target of targets) assert.equal(await readFile(target, 'utf8'), 'rust-v2');
  });

  await t.test('guest export prepares both Session target custody helpers', async () => {
    await prepare(withGuestExport);
    for (const helper of targetHelpers) assert.equal(await readFile(helper, 'utf8'), 'go-v2');
  });

  await t.test('an aborted start still refuses launch with current native artifacts', async () => {
    const reason = new Error('test daemon start aborted');
    await assert.rejects(prepareDirectSourceDaemonLaunch({
      repoDir: fixture.root, stackBaseDir: fixture.path('stacks/direct-native'),
      env: { ...env, ...withGuestExport }, signal: AbortSignal.abort(reason),
    }), error => error === reason);
  });
});

test('direct commands select the checkout even when the previous daemon came from a retained selection', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-previous-selection-');
  const stackBaseDir = fixture.path('stacks/direct-live');
  const entrypoint = join(stackBaseDir, 'source-runtime/old/index.mjs');
  await mkdir(join(stackBaseDir, 'source-runtime/old'), { recursive: true });
  await writeFile(entrypoint, 'export {}');
  await writeFile(join(stackBaseDir, 'source-runtime/selected-daemon.json'), JSON.stringify({ entrypoint }));
  const env = { HAPPIER_STACK_STACK: 'direct-live', HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
    HAPPIER_STACK_REPO_DIR: fixture.root, HAPPIER_STACK_RUNTIME_MODE: 'direct' };
  const activeRuntimeState = { sourceRuntimeLaunch: { entrypoint, cliDir: join(stackBaseDir, 'source-runtime/old') },
    sourceRuntimeIdentities: { daemon: { loaded: 'old', selected: 'old' } } };
  const expected = fixture.path('apps/cli/src/index.ts');
  for (const purpose of ['cli', 'sign-in', 'status', 'stop', 'daemon-start']) {
    assert.equal((await resolveStackRuntimeLaunchContext({ env, activeRuntimeState, purpose })).cliLaunchSpec?.entrypoint,
      expected, purpose);
  }
  assert.equal((await resolveStackRuntimeLaunchContext({ argv: ['--runtime'], env, activeRuntimeState,
    purpose: 'daemon-start' })).cliLaunchSpec?.entrypoint, expected, 'bare runtime follows direct');
});

test('a direct Home start deploys committed SQLite migrations and refreshes the Prisma clients when they change', async t => {
  // Observed 2026-12-24 on main-live: direct mode never deployed 20261223220000_pool_preset_members,
  // and Pools answered 500 until the migration and the client were applied by hand.
  const fixture = await createCheckout(t, 'hstack-direct-db-');
  const catalog = 'apps/server/prisma/sqlite/migrations';
  await mkdir(fixture.path(`${catalog}/20260101000000_base`), { recursive: true });
  await writeFile(fixture.path(`${catalog}/20260101000000_base/migration.sql`), 'CREATE TABLE "A" ("id" TEXT);\n');
  await writeFile(fixture.path(`${catalog}/migration_lock.toml`), 'provider = "sqlite"\n');
  await writeFile(fixture.path('apps/server/prisma/schema.prisma'), 'model A { id String @id }\n');
  const git = (...args) => execFileSync('git', ['-C', fixture.root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  git('add', '-A');
  git('commit', '-qm', 'migrations');
  // Another lane's unfinished migration must not reach the retained database.
  await mkdir(fixture.path(`${catalog}/20260102000000_unfinished`), { recursive: true });
  await writeFile(fixture.path(`${catalog}/20260102000000_unfinished/migration.sql`), 'CREATE TABLE "B" ("id" TEXT);\n');

  const deployed = [];
  const generated = [];
  const order = [];
  const boundaries = {
    async deployMigrations({ serverDir, env }) {
      assert.equal(serverDir, fixture.path('apps/server'));
      order.push('migrations');
      const { readdir } = await import('node:fs/promises');
      deployed.push((await readdir(env.HAPPIER_SQLITE_MIGRATIONS_DIR)).sort());
    },
    async generateClients(serverDir) { order.push('clients'); generated.push(serverDir); },
  };
  const prepare = () => prepareDirectSourceServerDatabase({ repoDir: fixture.root, serverDir: fixture.path('apps/server'),
    dbProvider: 'sqlite', env: {} }, boundaries);

  await prepare();
  assert.deepEqual(deployed, [['20260101000000_base', 'migration_lock.toml']], 'an empty database needs the lock file too');
  assert.deepEqual(generated, [fixture.path('apps/server')]);
  assert.deepEqual(order, ['clients', 'migrations'], 'the deploy of a fresh checkout runs with the generated client');

  await prepare();
  assert.equal(deployed.length, 1, 'an unchanged migration set and schema need no deploy on restart');
  assert.equal(generated.length, 1);

  // Observed 2026-12-31 on main-live: the client of an open schema edit asked for a column the database lacked.
  await writeFile(fixture.path('apps/server/prisma/schema.prisma'), 'model A { id String @id }\nmodel Open { id String @id }\n');
  await assert.rejects(prepare(), error => error.code === 'direct_source_schema_uncommitted'
    && error.message.includes('apps/server/prisma/schema.prisma') && error.message.includes('+model Open { id String @id }'));
  assert.deepEqual([deployed.length, generated.length], [1, 1], 'nothing is made from the open schema');
  await writeFile(fixture.path('apps/server/prisma/schema.prisma'), 'model A { id String @id }\n');
  await prepare();
  assert.equal(generated.length, 2, 'the client is refreshed once the edit is gone');

  await mkdir(fixture.path(`${catalog}/20260103000000_pools`), { recursive: true });
  await writeFile(fixture.path(`${catalog}/20260103000000_pools/migration.sql`), 'CREATE TABLE "C" ("id" TEXT);\n');
  await writeFile(fixture.path('apps/server/prisma/schema.prisma'), 'model A { id String @id }\nmodel C { id String @id }\n');
  git('add', `${catalog}/20260103000000_pools`, 'apps/server/prisma/schema.prisma');
  git('commit', '-qm', 'pools');
  await prepare();
  assert.deepEqual(deployed.at(-1), ['20260101000000_base', '20260103000000_pools', 'migration_lock.toml']);
  assert.equal(generated.length, 3);
});

test('only an edit to a file the running process loaded, or to a file no loader names, reaches it', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-loaded-');
  const { launch } = resolveDirectSourceRuntimeLaunch({ repoDir: fixture.root, component: 'server',
    stackBaseDir: fixture.path('stack'), serverComponent: 'happier-server-light', dbProvider: 'sqlite' });
  const loaded = fixture.path('packages/shared/src/committed.mjs');
  const other = fixture.path('packages/shared/src/daemonOnly.ts');
  const reaches = (...changed) => directSourceEditsReach(launch, async since => {
    assert.equal(since, launch.loadedSource.preparedAtMs);
    return changed;
  });
  assert.equal(await reaches(other), true, 'a process that has not reported its files is restarted');
  await writeFile(launch.env.HAPPIER_SOURCE_RUNTIME_LOADED_FILES, `${loaded}\n`);
  assert.equal(await reaches(other), false);
  assert.equal(await reaches(other, loaded), true);
  assert.equal(await reaches(fixture.path('packages/shared/manifest.json')), true, 'read through the file system, so not in the list');
  assert.equal(await directSourceEditsReach(launch, async () => null), true, 'unknown changes restart');
});

// Observed three times on 2026-12-31 on main-live: an open edit lost an import, and saving failed for everybody.
test('a serving direct Home is not replaced by source that uses a name nobody defines', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-undefined-');
  const checkout = fileURLToPath(new URL('../../../../../', import.meta.url));
  await fs.symlink(join(checkout, 'node_modules'), fixture.path('node_modules'));
  await fs.copyFile(join(checkout, 'apps/server/undefinedNames.oxlintrc.json'), fixture.path('apps/server/undefinedNames.oxlintrc.json'));
  await mkdir(fixture.path('apps/server/sources/app/api/routes/share'), { recursive: true });
  await writeFile(fixture.path('apps/server/sources/app/api/routes/share/publicShareViewer.ts'), 'export const here = () => location.href;\n');
  await writeFile(fixture.path('apps/server/sources/app/page.test.ts'), 'document.title;\n');
  const edited = fixture.path('apps/server/sources/app/save.ts');
  const note = fixture.path('NOTE.md');
  await writeFile(note, '# Note\n- a line of somebody else\n');
  const serverProcRef = { current: { pid: process.pid, exitCode: null } };
  let preflights = 0;
  const home = createDevServerReloadExecutor({ enabled: true, stackMode: true, serverComponentName: 'happier-server-light',
    serverDir: fixture.path('apps/server'), serverPort: 4101, stackName: 'shared', children: [], serverProcRef,
    serverEnv: { HAPPIER_STACK_RUNTIME_MODE: 'direct', HAPPIER_STACK_NOTE: 'NOTE.md' }, isShuttingDown: () => false,
    sourceRuntimeOptions: { repoDir: fixture.root, stackBaseDir: fixture.path('stack') } }, {
    preflightDevServerRestartImpl: async () => { preflights += 1; return {}; }, logger: { log() {}, warn() {}, error() {} } });
  const build = () => home.build({ generation: 1, forced: true, changedDescriptors: [] });

  await writeFile(edited, 'export const save = () => encodeRow(1);\n');
  await assert.rejects(build(), error => error.code === 'direct_source_undefined_names'
    && /apps\/server\/sources\/app\/save\.ts:1:\d+: 'encodeRow' is not defined/u.test(error.message));
  assert.equal(preflights, 0, 'the running Home stays');
  assert.match(await readFile(note, 'utf8'), /shared \(writes this line itself\):.*save\.ts:1:\d+: 'encodeRow' is not defined/u);

  serverProcRef.current = { pid: process.pid, exitCode: 1 };
  assert.equal((await build()).ok, true, 'a stopped Home starts all the same');
  serverProcRef.current = { pid: process.pid, exitCode: null };

  await writeFile(edited, "import { encodeRow } from './rows';\nexport const save = () => encodeRow(1);\n");
  assert.equal((await build()).ok, true);
  assert.equal(preflights, 2);
  assert.equal(await readFile(note, 'utf8'), '# Note\n- a line of somebody else\n');
});

test('a direct reload leaves the Home and the daemon alone when neither runs the edited file', async t => {
  const fixture = await createCheckout(t, 'hstack-direct-skip-');
  const sourceRuntimeOptions = { repoDir: fixture.root, stackBaseDir: fixture.path('stack'), logger: { log() {} } };
  const edited = fixture.path('packages/shared/src/committed.mjs');
  const other = fixture.path('packages/shared/src/other.ts');
  const server = resolveDirectSourceRuntimeLaunch({ repoDir: fixture.root, component: 'server',
    stackBaseDir: fixture.path('stack'), serverComponent: 'happier-server-light', dbProvider: 'sqlite' }).launch;
  await writeFile(server.env.HAPPIER_SOURCE_RUNTIME_LOADED_FILES, `${edited}\n`);
  const serverProcRef = { current: { pid: process.pid, exitCode: null } };
  const preflights = [];
  const home = createDevServerReloadExecutor({ enabled: true, stackMode: true, serverComponentName: 'happier-server-light',
    serverDir: fixture.path('apps/server'), serverPort: 4101, serverEnv: {}, stackName: 'direct', children: [],
    serverProcRef, isShuttingDown: () => false, sourceRuntimeOptions, sourceRuntimeLaunchSpec: server }, {
    preflightDevServerRestartImpl: async () => { preflights.push(1); return {}; }, logger: { log() {}, error() {} } });
  const context = (changed, more = {}) => ({ generation: 1, changedDescriptors: ['shared:shared'],
    readChangedFiles: async () => changed, ...more });
  assert.equal((await home.build(context([other]))).reason, 'server-does-not-run-changed-source');
  assert.equal(preflights.length, 0);
  for (const wanted of [context([edited]), context([other], { forced: true }),
    context([other], { changedDescriptors: ['server:prisma'] })]) {
    assert.notEqual((await home.build(wanted)).skipped, true);
  }
  serverProcRef.current = { pid: process.pid, exitCode: 1 };
  assert.notEqual((await home.build(context([other]))).skipped, true, 'a stopped Home always starts again');

  let ping = { ok: true };
  const launches = [];
  const daemon = createHappyCliReloadExecutor({ startDaemon: true, cliBin: 'happier', cliHomeDir: fixture.path('cli-home'),
    internalServerUrl: 'http://127.0.0.1:4101', publicServerUrl: 'http://localhost:4101', stackName: 'direct',
    isShuttingDown: () => false, env: { HAPPIER_STACK_RUNTIME_MODE: 'direct' }, sourceRuntimeOptions }, {
    pingDaemonImpl: async () => ping, startLocalDaemonWithAuthImpl: async args => { launches.push(args); },
    logger: { log() {}, warn() {} } });
  assert.notEqual((await daemon.build(context([other]))).skipped, true, 'the files of a daemon started elsewhere are unknown');
  await daemon.restart();
  const list = launches[0].sourceRuntimeLaunchUpdate.launch.env.HAPPIER_SOURCE_RUNTIME_LOADED_FILES;
  await writeFile(list, `${edited}\n`);
  assert.equal((await daemon.build(context([other]))).reason, 'daemon-does-not-run-changed-source');
  assert.notEqual((await daemon.build(context([edited]))).skipped, true);
  ping = { ok: false, reason: 'daemon_not_running' };
  assert.notEqual((await daemon.build(context([other]))).skipped, true, 'an absent daemon is started');
});
