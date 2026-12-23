import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import { withDependencyConsumption, withDependencyRefresh } from '../utils/proc/dependency_refresh.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { refreshToolingPin } from '../../bin/localToolingPackagePin.mjs';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../testkit/core/run_node_capture.mjs';
import { ENTRY_GRAPHS, loadEntryGraph } from './entry-load.mjs';

const entry = fileURLToPath(new URL('./entry-load.mjs', import.meta.url));

function graphResults(stdout) {
  return stdout.split('\n').filter(line => line.startsWith('{"graph":')).map(line => JSON.parse(line));
}

test('a symlinked entry executes every declared graph and preserves aggregate failure status', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-entry-symlink-' });
  const link = fixture.path('entry-load.mjs');
  await symlink(entry, link, 'file');
  const result = await runNodeCapture([link]);
  const graphs = graphResults(result.stdout);
  assert.deepEqual(graphs.map(graph => graph.graph), ENTRY_GRAPHS.map(graph => graph.id),
    `exit=${result.code}; graph records=${graphs.length}; ${result.stderr}`);
  assert.equal(result.code, graphs.some(graph => graph.status === 'failed') ? 1 : 0, result.stderr);
  assert.doesNotMatch(result.stderr, /Entry loads incomplete/);
});

test('a symlinked native-child entry imports its requested graph instead of passing silently', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-entry-child-' });
  const link = fixture.path('entry-load.mjs');
  await symlink(entry, link, 'file');
  await mkdir(fixture.path('apps/cli/src'), { recursive: true });
  await writeFile(fixture.path('apps/cli/src/index.ts'), "throw new Error('ENTRYGUARD_CHILD_REACHED');\n");
  const result = await runNodeCapture([link, '--child=cli', `--repo-dir=${fixture.root}`]);
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /ENTRYGUARD_CHILD_REACHED/);
  assert.equal(graphResults(result.stdout).length, 0, 'the child must not run the parent graph suite');
  assert.doesNotMatch(result.stderr, /Entry loads incomplete/);
});

test('a moving-source CLI entry resolves aliases through the worker checkout rather than its tooling pin', async t => {
  const fixture = await createTempFixture(t, { prefix: 'entry-live-package-' });
  const repo = new URL('../../../../', import.meta.url);
  const write = async (path, text) => {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await writeFile(fixture.path(path), text);
  };
  for (const path of ['apps/stack/bin/localToolingPackagePin.mjs', ...[
    'registerSourceRuntime.mjs', 'tsx-esbuild-proxy.cjs', 'sourceRuntimeEntries.mjs', 'sourceRuntimeDependencies.mjs',
    'cliRuntimeSidecars.mjs', 'packageExportMatch.cjs',
  ].map(name => `packages/cli-common/${name}`)]) {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await copyFile(new URL(path, repo), fixture.path(path));
  }
  await mkdir(fixture.path('node_modules'));
  await symlink(fileURLToPath(new URL('node_modules/tsx', repo)), fixture.path('node_modules/tsx'), 'junction');
  const manifest = 'apps/cli/package.json';
  const importer = 'apps/cli/src/probe.ts';
  const tsconfig = 'apps/cli/tsconfig.runtime.json';
  const entrypoint = 'apps/stack/scripts/fixture-entry.mjs';
  await write(manifest, JSON.stringify({ name: 'fixture-cli', type: 'module' }));
  await write(tsconfig, JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }));
  await write(importer, 'import "@/daemon/retired";\n');
  await write(entrypoint, 'await import("../../cli/src/probe.ts");\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
    { cwd: fixture.root, stdio: 'pipe' });
  git('init', '-q');
  git('add', '--', manifest, importer, tsconfig);
  git('commit', '-qm', 'Pinned worker baseline');
  await write(importer, 'import "@/daemon/active";\n');
  await write('apps/cli/src/daemon/active.ts', 'export {};\n');
  refreshToolingPin({ repoDir: fixture.root });
  await rename(fixture.path('.git'), fixture.path('controller-only-git'));

  const result = await loadEntryGraph({ id: 'daemon', entry: entrypoint, args: [], cwd: 'apps/cli', tsconfig },
    { repoDir: fixture.root, env: { ...process.env, NODE_OPTIONS: '', HAPPIER_STACK_TOOLING_PACKAGES: 'pinned' }, signal: t.signal });
  assert.equal(result.status, 'passed', JSON.stringify(result));
});

test('an archived entry inherits the mounted installation reader lease', async t => {
  const fixture = await createTempFixture(t, { prefix: 'entry-borrowed-install-' });
  const owner = fixture.path('owner');
  const repoDir = fixture.path('archive');
  const dependency = 'node_modules/@entry-fixture';
  await mkdir(fixture.path('owner', dependency), { recursive: true });
  await mkdir(fixture.path('archive/node_modules'), { recursive: true });
  await symlink(fixture.path('owner', dependency), fixture.path('archive', dependency), 'junction');
  for (const dir of ['owner', 'archive']) {
    await writeFile(fixture.path(dir, 'package.json'), '{"private":true,"packageManager":"pnpm@10.15.1"}');
    await writeFile(fixture.path(dir, 'pnpm-lock.yaml'), `# ${dir} inputs\n`);
  }
  await writeFile(fixture.path('owner/node_modules/.modules.yaml'), 'installed generation\n');
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.path('home'), HAPPIER_DEV_TARGET_EXECUTION: '1',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '0', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '0', NODE_OPTIONS: '' };
  await withDependencyRefresh({ installDir: owner, env }, async () => {});
  const entrypoint = 'probe.mjs';
  const dependencyOwner = new URL('../utils/proc/dependency_refresh.mjs', import.meta.url).href;
  await writeFile(fixture.path('archive', entrypoint), `
    import { callerHoldsDependencyConsumption } from ${JSON.stringify(dependencyOwner)};
    if (!callerHoldsDependencyConsumption({ installDir: ${JSON.stringify(owner)} })) {
      throw new Error('archive child has no lender lease');
    }
  `);
  await mkdir(fixture.path('archive/packages/cli-common'), { recursive: true });
  await writeFile(fixture.path('archive/packages/cli-common/registerSourceRuntime.mjs'), 'export {};');
  const graph = { id: 'daemon', entry: entrypoint, args: [], cwd: '.' };
  const result = await withDependencyConsumption({ installDir: owner, env }, readerEnv =>
    loadEntryGraph(graph, { repoDir, dependencyInstallDir: owner, env: readerEnv, signal: t.signal }));
  assert.equal(result.status, 'passed', JSON.stringify(result));
});

test('entry harness refusal preserves the preparation exception', async t => {
  const fixture = await createTempFixture(t, { prefix: 'entry-harness-refusal-' });
  const result = await loadEntryGraph({ id: 'ui-catalog', entry: 'apps/ui/entry.ts', cwd: 'apps/ui' },
    { repoDir: fixture.root, env: { ...process.env, HAPPIER_DEV_TARGET_EXECUTION: '' }, signal: t.signal });
  assert.equal(result.status, 'failed');
  assert.equal(result.exitCode, null);
  assert.equal(result.loadError.name, 'Error');
  assert.equal(result.loadError.code, 'ERR_MODULE_NOT_FOUND');
  assert.match(result.loadError.message, /prepareSourceUiAssets\.mjs/u);
});

test('an early successful process exit fails explicitly for zero or partial graph results', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-entry-incomplete-' });
  for (const completed of [0, 2]) {
    await t.test(`${completed} completed graphs`, async () => {
      const preload = fixture.path(`exit-after-${completed}.mjs`);
      // Process creation and filesystem allocation are OS boundaries. Keep the
      // real graph loop, result aggregation and exit handling under test.
      await writeFile(preload, `
      import childProcess from 'node:child_process';
      import fs from 'node:fs/promises';
      import { EventEmitter } from 'node:events';
      import { PassThrough } from 'node:stream';
      import { syncBuiltinESMExports } from 'node:module';
      const mkdtemp = fs.mkdtemp;
      let started = 0;
      fs.mkdtemp = async (...args) => {
        if (String(args[0]).includes('hstack-entry-load-') && started++ === ${completed}) process.exit(0);
        return mkdtemp(...args);
      };
      childProcess.spawn = () => {
        const child = new EventEmitter();
        child.stderr = new PassThrough();
        process.nextTick(() => child.emit('close', 0, null));
        return child;
      };
      syncBuiltinESMExports();
      `);
      const result = await runNodeCapture(['--import', pathToFileURL(preload).href, entry]);
      assert.equal(graphResults(result.stdout).length, completed, result.stderr);
      assert.equal(result.code, 1, `exit after ${completed} results must fail: ${result.stderr}`);
      assert.match(result.stderr, new RegExp(`Entry loads incomplete: ${completed}/${ENTRY_GRAPHS.length} graph results`));
      for (const graph of ENTRY_GRAPHS.slice(completed)) assert.ok(result.stderr.includes(graph.id), `missing graph ${graph.id} must be named`);
    });
  }
});

// Fresh processes preserve each failing cycle root: the Stack browser wrapper,
// plugin UI producer, service placement and managed credential delivery.
test('browser-start preflight and cyclic Protocol schema maps load from their real roots', async t => {
  for (const id of ['source-plugin-ui-producer', 'stack-browser-start', 'protocol-service-placement', 'protocol-service-placement-actions', 'protocol-managed-credential-delivery']) {
    await t.test(id, async () => {
      const graph = ENTRY_GRAPHS.find(graph => graph.id === id);
      assert.ok(graph, `missing startup graph: ${id}`);
      const result = await loadEntryGraph(graph, { signal: t.signal });
      assert.equal(result.status, 'passed', JSON.stringify(result));
    });
  }
});

test('entry loads enforce the Protocol evaluation-cycle baseline', async t => {
  const graph = ENTRY_GRAPHS.find(graph => graph.id === 'protocol-import-cycles');
  assert.ok(graph, 'missing Protocol cycle guard in entry loads');
  const result = await loadEntryGraph(graph, { signal: t.signal });
  assert.equal(result.status, 'passed', JSON.stringify(result));
});

// Fork C 2026-11-18 01:53Z: the bundled manifest check failed 13/14 for every
// lane and printed no cause. The generator's diagnostic is the evidence the
// manifest owner acts on. The generator process is replaced by a fixture.
test('a failing bundled manifest check prints the generator diagnostic', async t => {
  const { BUNDLED_MANIFEST_GRAPH } = await import('./entry-graphs.mjs');
  const fixture = await createTempFixture(t, { prefix: 'entry-manifest-diagnostic-' });
  const repoDir = fileURLToPath(new URL('../../../../', import.meta.url));
  for (const [name, thrown, expected] of [
    ['drift', 'generated output differs: /fixture/plugin.json at byte 12 (actual="\\"databaseEngines\\": [", expected="\\"id\\"")',
      { module: '/fixture/plugin.json', message: /generated output differs: \/fixture\/plugin\.json at byte 12 .*databaseEngines/u }],
    ['source', 'definePlugin input contains unknown field \'skills\'',
      { module: null, message: /definePlugin input contains unknown field 'skills'/u }],
  ]) {
    const generator = fixture.path(`${name}.mjs`);
    await writeFile(generator, `throw new Error(${JSON.stringify(thrown)});\n`);
    const result = await loadEntryGraph({ ...BUNDLED_MANIFEST_GRAPH, entry: relative(repoDir, generator), args: [] },
      { signal: t.signal });
    assert.equal(result.status, 'failed', name);
    assert.match(result.loadError.message, expected.message, name);
    if (expected.module) assert.equal(result.firstFailingModule, expected.module, name);
  }
});
