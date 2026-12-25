// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { commitTreeEntryLoads, selectCommitTreeEntryGraphs } from './commitTreeEntryLoads.mjs';

// A miniature shared checkout: this repository's HEAD objects (alternates, no copy), a full working
// tree of HEAD with the installation mounted the way captured trees mount it, and uncommitted edits
// on top. Entry loads of that working tree are what the gate used to judge.
// The repository that owns the installation (through apps/, so a scratch copy of this file resolves it too).
const real = path.dirname(fs.realpathSync(fileURLToPath(new URL('../../apps', import.meta.url))));
const ENTRY = 'packages/protocol/src/actions/specs/projectServicePlacement.ts';
const PRODUCER = 'packages/protocol/src/actions/specs/projectWorkersActionIdsV1.ts';
const BROKEN = 'packages/protocol/src/machines/managed/credentialDeliveryV1.ts';

test('the catalog entry prepares ignored UI assets from the captured source before importing native leaves', async t => {
  const c = await sharedCheckout(t);
  const { ENTRY_GRAPHS, loadEntryGraph } = await import('../../apps/stack/scripts/perf/entry-load.mjs');
  const graph = ENTRY_GRAPHS.find(graph => graph.id === 'ui-catalog');
  assert.ok(graph);
  // Match the exact-tree harness's existing Protocol input preparation.
  const { writeEmbeddedFeaturePolicies } = await import(path.join(c.dir,
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs'));
  await writeEmbeddedFeaturePolicies({ repoRoot: c.dir });
  assert.equal(fs.existsSync(path.join(c.dir,
    'apps/ui/sources/components/atmosphere/backdropWorkletCore.generated.js')), false);
  // Voice has its own registry assertions; this regression exercises the catalog import graph.
  const result = await loadEntryGraph({ ...graph, testFiles: ['sources/agents/catalog/catalog.test.ts'] },
    { repoDir: c.dir, signal: t.signal });
  assert.equal(result.status, 'passed', JSON.stringify(result));
});

async function sharedCheckout(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-tree-checkout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.GIT_INDEX_FILE;
  const git = (args, input) => execFileSync('git', args, { cwd: dir, env, input, encoding: 'utf8', maxBuffer: 2 ** 30 });
  git(['init', '-q']);
  const objects = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: real, encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(dir, '.git/objects/info/alternates'), `${path.join(objects, 'objects')}\n`);
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: real, encoding: 'utf8' }).trim();
  git(['update-ref', 'HEAD', head]);
  git(['read-tree', head]);
  const { extractRevision } = await import('../../apps/stack/scripts/build/source_revision_install.mjs');
  const { mountCapturedWorkspaceDependencies } = await import('./buildInputConvergence.mjs');
  const { readWorkspacePackages } = await import('../../packages/cli-common/sourceRuntimeEntries.mjs');
  await extractRevision({ repoDir: dir, revision: head, outputDir: dir });
  const workspaceDirs = [...(await readWorkspacePackages(dir)).values()].map(w => path.relative(dir, w.root)).filter(Boolean);
  await mountCapturedWorkspaceDependencies({ sourceDir: real, captureDir: dir, workspaceDirs });
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), value);
  // A lane's packet: its own working-tree edits, committed from HEAD in a private index (no worktree).
  const packet = (files, from = head) => {
    for (const [name, value] of Object.entries(files)) write(name, value);
    const index = path.join(dir, '.git', `packet-${process.hrtime.bigint()}`);
    const penv = { ...env, GIT_INDEX_FILE: index };
    execFileSync('git', ['read-tree', from], { cwd: dir, env: penv });
    for (const [name, value] of Object.entries(files)) {
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: value, encoding: 'utf8' }).trim();
      execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${name}`], { cwd: dir, env: penv });
    }
    const tree = execFileSync('git', ['write-tree'], { cwd: dir, env: penv, encoding: 'utf8' }).trim();
    fs.rmSync(index, { force: true });
    return tree;
  };
  return { dir, head, git, read, write, packet };
}

test('refuses a packet that needs a producer existing only as an uncommitted edit in the shared checkout', { timeout: 900_000 }, async (t) => {
  const c = await sharedCheckout(t);
  // The uncommitted producer edit (the 1f986f64d8a shape: a consumer reads a registration only the
  // checkout has). A namespace read is invisible to the textual producer-closure check.
  c.write(PRODUCER, `${c.read(PRODUCER)}\nexport const GATE_TREE_PRODUCER = 'uncommitted';\n`);
  const tree = c.packet({ [ENTRY]: `${c.read(ENTRY)}
import * as gateTreeProducer from './projectWorkersActionIdsV1.js';
if (!('GATE_TREE_PRODUCER' in gateTreeProducer)) throw new Error('GATE_TREE_PRODUCER is not committed');
` });
  const result = await commitTreeEntryLoads({ repo: c.dir, base: c.head, tree, installDir: c.dir, graphIds: ['protocol-service-placement-actions'] });
  assert.deepEqual(result.selected, ['protocol-service-placement-actions']);
  assert.equal(result.findings.length, 1, JSON.stringify(result));
  assert.match(result.findings[0], /^protocol-service-placement-actions: .*GATE_TREE_PRODUCER is not committed/);
});

test('accepts a packet unrelated to a broken uncommitted edit elsewhere in the shared checkout', { timeout: 900_000 }, async (t) => {
  const c = await sharedCheckout(t);
  c.write(BROKEN, `${c.read(BROKEN)}\nexport const = ;\n`);
  const tree = c.packet({ [ENTRY]: `${c.read(ENTRY)}\n// An unrelated packet.\n` });
  const result = await commitTreeEntryLoads({ repo: c.dir, base: c.head, tree, installDir: c.dir,
    graphIds: ['protocol-managed-credential-delivery', 'protocol-service-placement-actions'] });
  assert.deepEqual(result.findings, [], JSON.stringify(result));
  assert.deepEqual(result.results.map(r => r.status), ['passed', 'passed']);
});

test('does not blame a packet for an entry graph its base already fails', { timeout: 900_000 }, async (t) => {
  const c = await sharedCheckout(t);
  const brokenBase = c.git(['commit-tree', c.packet({ [BROKEN]: `${c.read(BROKEN)}\nexport const = ;\n` }), '-p', c.head, '-m', 'broken base']).trim();
  const tree = c.packet({ [ENTRY]: `${c.read(ENTRY)}\n// An unrelated packet on a broken HEAD.\n` }, brokenBase);
  const result = await commitTreeEntryLoads({ repo: c.dir, base: brokenBase, tree, installDir: c.dir, graphIds: ['protocol-managed-credential-delivery'] });
  assert.deepEqual(result.findings, [], JSON.stringify(result));
  assert.equal(result.preexisting.length, 1, JSON.stringify(result));
  assert.match(result.preexisting[0], /^protocol-managed-credential-delivery: /);
});

test('readies the real server routes with an isolated Home database', { timeout: 900_000 }, async () => {
  const result = await commitTreeEntryLoads({ repo: real, base: 'HEAD', tree: 'HEAD', graphIds: ['server-routes'] });
  assert.deepEqual(result.findings, [], JSON.stringify(result));
  assert.deepEqual(result.results.map(({ graph, status }) => ({ graph, status })), [
    { graph: 'server-routes', status: 'passed' },
  ], JSON.stringify(result));
});

test('reports a new missing route Action when the base fails server readiness', { timeout: 900_000 }, async t => {
  const c = await sharedCheckout(t);
  const route = 'apps/server/sources/app/reviews/readRoutes.ts';
  const source = c.read(route);
  const binding = "homeDomainActionPathForMethod('review.get', 'POST')";
  assert.ok(source.includes(binding));
  const tree = c.packet({ [route]: source.replace(binding, "homeDomainActionPathForMethod('fixture.missingReview', 'POST')") });
  const options = { repo: c.dir, base: c.head, tree };
  const selection = await selectCommitTreeEntryGraphs({ ...options, phase: 'commit' });
  assert.ok(selection.selected.includes('server-routes'), JSON.stringify(selection));
  const request = { ...options, graphIds: ['server-routes'] };
  const env = {
    ...process.env,
    HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0',
    HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '0',
    HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '0',
    HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: '0',
    AUTH_SIGNUP_PROVIDERS: '',
  };
  const result = await commitTreeEntryLoads({ ...request, env });
  assert.equal(result.findings.length, 1, JSON.stringify(result));
  assert.match(result.findings[0], /^server-routes: .*phase=registration Unknown action spec: fixture\.missingReview/u);
  assert.deepEqual(result.preexisting, [], JSON.stringify(result));
});

test('selects server route composition for the 1f986f64d8a incident', async t => {
  const request = { repo: real, base: '1f986f64d8a~1', tree: '1f986f64d8a' };
  const refs = [request.base, request.tree].map(ref => `${ref}^{tree}`);
  const types = execFileSync('git', ['cat-file', '--batch-check=%(objecttype)'], {
    cwd: real, encoding: 'utf8', input: `${refs.join('\n')}\n`,
  }).trim().split('\n');
  if (types.some((type, i) => type === `${refs[i]} missing`)) {
    t.skip('this checkout does not contain the historical incident trees');
    return;
  }
  assert.deepEqual(types, ['tree', 'tree']);
  const selection = await selectCommitTreeEntryGraphs(request);
  assert.ok(selection.selected.includes('server-routes'), JSON.stringify(selection));
});

test('selects only the entry graphs whose workspace closure owns a changed path', async () => {
  const git = (...args) => execFileSync('git', args, { cwd: real, encoding: 'utf8' }).trim();
  const head = git('rev-parse', 'HEAD');
  const unchanged = await selectCommitTreeEntryGraphs({ repo: real, base: head, tree: head });
  assert.deepEqual(unchanged.selected, []);
  // A changed UI file reaches the UI graphs, never the server or the Protocol entries.
  const ui = await selectCommitTreeEntryGraphs({ repo: real, base: head, tree: (() => {
    const index = path.join(os.tmpdir(), `select-index-${process.pid}`);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    execFileSync('git', ['read-tree', head], { cwd: real, env });
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: real, input: '// ui\n', encoding: 'utf8' }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},apps/ui/sources/gateTreeSelection.ts`], { cwd: real, env });
    const tree = execFileSync('git', ['write-tree'], { cwd: real, env, encoding: 'utf8' }).trim();
    fs.rmSync(index, { force: true });
    return tree;
  })() });
  assert.ok(ui.selected.includes('ui-catalog'), JSON.stringify(ui));
  assert.ok(!ui.selected.includes('server'), JSON.stringify(ui));
  assert.ok(!ui.selected.includes('server-routes'), JSON.stringify(ui));
  assert.ok(!ui.selected.includes('protocol-service-placement-actions'), JSON.stringify(ui));
});

function miniatureRevision(t, files, { initialBranch } = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-revision-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const env = { ...process.env };
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE']) delete env[name];
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  const write = (name, bytes) => {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), bytes);
  };
  git('init', '-q', ...(initialBranch ? ['-b', initialBranch] : []));
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  write('package.json', '{"private":true,"type":"module"}');
  write('.gitignore', 'node_modules/\ndist/\n');
  write('pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n  - "packages/*"\n  - "packages/plugins/*"\n');
  for (const [name, bytes] of Object.entries(files)) write(name, bytes);
  git('add', '.');
  git('commit', '-qm', 'selected revision');
  return { repo, tree: git('rev-parse', 'HEAD'), write, git };
}

test('entry graph generation and workspace resolution stay inside the judged tree', async t => {
  const entry = 'packages/protocol/src/probe.mjs';
  const { repo, tree, write } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [
      { id: 'isolated', entry: '${entry}', cwd: '.', args: [] }
    ];`,
    'apps/stack/scripts/build/source_revision.mjs': `
      import { writeFile } from 'node:fs/promises';
      import { join } from 'node:path';
      import { selected } from '@happier-dev/protocol';
      export async function deriveRevisionGeneratedInputs({ captureDir }) {
        await writeFile(join(captureDir, 'generated-by-tree'), selected);
      }
    `,
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol","type":"module","exports":"./src/index.mjs"}',
    'packages/protocol/src/index.mjs': "export const selected = 'judged';",
    [entry]: `
      import assert from 'node:assert/strict';
      import { readFile } from 'node:fs/promises';
      import { selected } from '@happier-dev/protocol';
      assert.equal(selected, 'judged');
      assert.equal(await readFile('generated-by-tree', 'utf8'), 'judged');
      await assert.rejects(import('@happier-dev/primary-only'), { code: 'ERR_MODULE_NOT_FOUND' });
    `,
  });
  write('node_modules/@happier-dev/primary-only/package.json', '{"type":"module","exports":"./index.mjs"}');
  write('node_modules/@happier-dev/primary-only/index.mjs', "export const selected = 'primary';");
  write('packages/protocol/src/index.mjs', "export const selected = 'primary';");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-isolated-load-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await commitTreeEntryLoads({ repo, base: tree, tree, graphIds: ['isolated'], root });
  assert.deepEqual(result.results.map(row => row.status), ['passed'], JSON.stringify(result));
});

test('an archived gate runner launches capped entry loads using the exact worktree',
  { skip: process.platform !== 'linux' }, async t => {
    const { GIT_WORKER_TOOL_PATHS } = await import('./commitPackageTypecheck.mjs');
    const runner = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-archived-entry-runner-'));
    t.after(() => fs.rmSync(runner, { recursive: true, force: true }));
    for (const relativePath of GIT_WORKER_TOOL_PATHS) {
      const destination = path.join(runner, relativePath);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.cpSync(path.join(real, relativePath), destination, { recursive: true, filter: source => path.basename(source) !== 'node_modules' });
    }
    fs.symlinkSync(path.join(real, 'node_modules'), path.join(runner, 'node_modules'), 'junction');
    const { commitTreeEntryLoads } = await import(pathToFileURL(path.join(runner, 'scripts/workspaces/commitTreeEntryLoads.mjs')).href);
    const entry = 'packages/sample/src/index.mjs';
    const { repo, tree, write } = miniatureRevision(t, {
      'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [
        { id: 'archive', entry: '${entry}', cwd: 'packages/sample', args: [] }
      ];`,
      'apps/stack/scripts/build/source_revision.mjs': 'export async function deriveRevisionGeneratedInputs() {}',
      'packages/cli-common/registerSourceRuntime.mjs': '',
      'packages/sample/package.json': '{"name":"@fixture/sample"}',
      [entry]: 'export const value = "exact";',
    });
    write(entry, 'throw new Error("executed the editable checkout");');
    const result = await commitTreeEntryLoads({ repo, base: tree, tree, graphIds: ['archive'], installDir: real });
    assert.deepEqual(result.results.map(({ graph, status }) => [graph, status]), [['archive', 'passed']], JSON.stringify(result));
  });

test('a signalled runtime entry does not produce a code verdict', { skip: process.platform === 'win32' }, async t => {
  const entry = 'packages/sample/src/index.mjs';
  const { repo, tree } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [
      { id: 'fixture', entry: '${entry}', cwd: 'packages/sample', args: [] }
    ];`,
    'apps/stack/scripts/build/source_revision.mjs': 'export async function deriveRevisionGeneratedInputs() {}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/sample/package.json': '{"name":"@fixture/sample"}',
    [entry]: "process.kill(process.pid, 'SIGTERM');",
  });
  await assert.rejects(commitTreeEntryLoads({ repo, base: tree, tree, graphIds: ['fixture'] }),
    /entry-load admission did not return a verdict \(exit 75\)/u);
});

test('overlaps the daemon and CLI probes only when admission covers both', async t => {
  const { HEAVYWEIGHT_COMMAND_RESOURCES } = await import('../../apps/stack/scripts/utils/dev_targets/command_resources.mjs');
  const { memoryKiB } = HEAVYWEIGHT_COMMAND_RESOURCES['gate-entry-loads'];
  const entry = 'apps/cli/src/index.mjs';
  const graphIds = ['daemon', 'cli', 'fixture-other'];
  const { repo, tree } = miniatureRevision(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'apps/stack/bin/hstack-exec': '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n',
    'apps/stack/scripts/build/source_revision.mjs': 'export async function deriveRevisionGeneratedInputs() {}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = ${JSON.stringify(
      graphIds.map(id => ({ id, entry, cwd: 'apps/cli', args: [id] })))};
    `,
    [entry]: `
      import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
      import { watch } from 'node:fs/promises';
      import { join } from 'node:path';
      const id = process.argv[2];
      const dir = process.env.ENTRY_FIXTURE_RECORDS;
      const events = join(dir, 'events');
      appendFileSync(events, id + ' start ' + process.env.GOMAXPROCS + '\\n');
      if (process.env.EXPECT_CORE_GRAPH_OVERLAP === '1' && id !== 'fixture-other') {
        const peer = join(dir, id === 'cli' ? 'daemon' : 'cli');
        const changes = watch(dir, { signal: AbortSignal.timeout(10_000) });
        // Subscribe first so a peer starting during the check cannot be missed.
        const next = changes.next();
        writeFileSync(join(dir, id), '');
        if (!existsSync(peer)) {
          await next;
          while (!existsSync(peer)) await changes.next();
        }
        await changes.return();
      }
      appendFileSync(events, id + ' finish\\n');
    `,
  });
  fs.chmodSync(path.join(repo, 'apps/stack/bin/hstack-exec'), 0o755);
  for (const [workers, floor, overlap] of [[2, memoryKiB, true], [1, memoryKiB, false], [2, memoryKiB - 1, false]]) {
    const records = fs.mkdtempSync(path.join(repo, 'probe-records-'));
    const env = { ...process.env, GOMAXPROCS: '2', HAPPIER_ADMISSION_WORKERS: String(workers),
      HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB: String(floor), ENTRY_FIXTURE_RECORDS: records,
      EXPECT_CORE_GRAPH_OVERLAP: overlap ? '1' : '0' };
    const result = await commitTreeEntryLoads({ repo, base: tree, tree, graphIds, env, root: path.join(repo, '.git') });
    assert.deepEqual(result.results.map(({ graph, status }) => [graph, status]),
      graphIds.map(id => [id, 'passed']), JSON.stringify(result));
    const events = fs.readFileSync(path.join(records, 'events'), 'utf8').trim().split('\n');
    if (overlap) {
      assert.deepEqual(events.slice(0, 2).sort(), ['cli start 1', 'daemon start 1']);
      assert.deepEqual(events.slice(2, 4).sort(), ['cli finish', 'daemon finish']);
      assert.deepEqual(events.slice(4), ['fixture-other start 2', 'fixture-other finish']);
    } else {
      assert.deepEqual(events, graphIds.flatMap(id => [`${id} start 2`, `${id} finish`]));
    }
  }
});

test('the synchronous scope ignores a UI-only packet for CLI and daemon and keeps both for a CLI input', async t => {
  const registry = [
    { id: 'cli', entry: 'apps/cli/src/index.ts' },
    { id: 'daemon', entry: 'apps/cli/src/daemon/startDaemon.ts' },
    { id: 'ui-catalog', entry: 'apps/ui/sources/catalog.test.ts', testFiles: ['sources/catalog.test.ts'] },
  ];
  const { repo, tree, write } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = ${JSON.stringify(registry)};`,
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'apps/ui/package.json': '{"name":"@fixture/ui"}',
    'apps/cli/src/index.ts': 'export {};\n',
    'apps/cli/src/daemon/startDaemon.ts': 'export {};\n',
    'apps/ui/sources/catalog.test.ts': 'export {};\n',
  });
  const commit = (path, value) => {
    write(path, value);
    execFileSync('git', ['add', '--', path], { cwd: repo });
    execFileSync('git', ['commit', '-qm', path], { cwd: repo });
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  };
  const ui = commit('apps/ui/sources/ui.ts', 'export {};\n');
  assert.deepEqual((await selectCommitTreeEntryGraphs({ repo, base: tree, tree: ui, phase: 'commit' })).selected, []);
  const cli = commit('apps/cli/src/index.ts', 'export const cli = 1;\n');
  assert.deepEqual((await selectCommitTreeEntryGraphs({ repo, base: ui, tree: cli, phase: 'commit' })).selected, ['cli', 'daemon']);
});

test('keeps bundled manifest reports available after the rolling writer takes ownership', async t => {
  const graphId = 'bundled-plugin-manifests';
  const protocolInput = 'packages/protocol/src/usage/usageAnalyticsContracts.ts';
  const pluginInput = 'packages/plugins/telemetry/src/manifest.ts';
  const output = 'apps/cli/src/plugins/projection/registry/sources/generatedBundledActionCliHelp.ts';
  const registry = 'apps/stack/scripts/perf/entry-graphs.mjs';
  const { repo, tree: base, write } = miniatureRevision(t, {
    [registry]: fs.readFileSync(path.join(real, registry)),
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'apps/cli/src/index.ts': 'export {};\n',
    'apps/cli/src/daemon/startDaemon.ts': 'export {};\n',
    'packages/protocol/package.json': '{"name":"@fixture/protocol","dependencies":{"@fixture/schema":"workspace:*"}}',
    'packages/schema/package.json': '{"name":"@fixture/schema"}',
  });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const selected = async file => {
    const tree = git('rev-parse', 'HEAD');
    write(file, '// fixture input\n');
    git('add', '--', file);
    git('commit', '-qm', file);
    return (await selectCommitTreeEntryGraphs({ repo, base: tree, tree: 'HEAD', phase: 'commit' })).selected;
  };

  for (const file of [protocolInput, pluginInput, output, 'packages/schema/src/result.ts']) {
    assert.ok((await selected(file)).includes(graphId), file);
  }
  const rolling = await selectCommitTreeEntryGraphs({ repo, base, tree: 'HEAD', phase: 'commit',
    rollingOwnsOutputs: true });
  assert.ok(rolling.graphs.includes(graphId), 'explicit exact-graph checks remain available');
  assert.ok(!rolling.selected.includes(graphId), 'the automatic runtime verifier leaves freshness to the writer');
  assert.ok(!(await selected('apps/cli/src/daemon/other.ts')).includes(graphId));
  assert.ok(!(await selected('apps/ui/sources/other.ts')).includes(graphId));
  assert.ok(!(await selected('packages/plugins/telemetry/src/manifest.test.ts')).includes(graphId));
  assert.ok(!(await selectCommitTreeEntryGraphs({ repo, base, tree: 'HEAD', phase: 'deferred' })).selected.includes(graphId));
});

test('exact-tree entry loads and their descendants run in a capped Linux scope',
  { skip: process.platform !== 'linux' || process.env.HAPPIER_TEST_USER_SYSTEMD !== '1' }, async t => {
    const entry = 'packages/sample/src/index.mjs';
    const { repo, tree } = miniatureRevision(t, {
      'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [
        { id: 'sample', entry: '${entry}', cwd: 'packages/sample', args: [] }
      ];`,
      [entry]: `
        import assert from 'node:assert/strict';
        import { readFileSync } from 'node:fs';
        const location = readFileSync('/proc/self/cgroup', 'utf8').trim().split('::')[1];
        const cap = readFileSync('/sys/fs/cgroup' + location + '/memory.max', 'utf8').trim();
        assert.equal(Number(cap), 6 * 1024 ** 3, 'descendant memory.max in ' + location);
      `,
      'apps/stack/scripts/build/source_revision.mjs': 'export function deriveRevisionGeneratedInputs() {}',
      'packages/cli-common/registerSourceRuntime.mjs': '',
      'packages/sample/package.json': '{"name":"@fixture/sample"}',
    });
    const result = await commitTreeEntryLoads({
      repo, base: tree, tree, graphIds: ['sample'], phase: 'commit', root: path.join(repo, '.git'),
    });
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.results.map(({ graph, status }) => [graph, status]), [['sample', 'passed']], JSON.stringify(result));
  });

test('reports the exact entry graph when its Linux memory cap kills a child',
  { skip: process.platform !== 'linux' || process.env.HAPPIER_TEST_USER_SYSTEMD !== '1' }, async t => {
    const entry = 'packages/sample/src/index.mjs';
    const graphIds = ['before-memory-sample', 'memory-sample', 'after-memory-sample'];
    const testCgroup = fs.readFileSync('/proc/self/cgroup', 'utf8').trim();
    const scopePrefix = `happier-jobs-${process.pid}-`;
    const { repo, tree } = miniatureRevision(t, {
      'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = ${JSON.stringify(
        graphIds.map(id => ({ id, entry, cwd: 'packages/sample', args: [id] })))};`,
      [entry]: `
        import assert from 'node:assert/strict';
        import { readFileSync, writeFileSync } from 'node:fs';
        import { execFileSync } from 'node:child_process';
        import { basename } from 'node:path';
        if (process.argv[2] === 'memory-sample') {
          const membership = readFileSync('/proc/self/cgroup', 'utf8').trim();
          assert.notEqual(membership, ${JSON.stringify(testCgroup)}, 'fixture must have a separate scope');
          const location = membership.split('::')[1];
          const unit = basename(location);
          assert.ok(unit.startsWith(${JSON.stringify(scopePrefix)}) && /^[a-f0-9-]{36}\\.scope$/.test(unit.slice(${scopePrefix.length})),
            'expected a gate scope created by the test process');
          assert.ok(location.endsWith('/happier-jobs.slice/' + unit));
          const controlGroup = execFileSync('systemctl', ['--user', 'show', '--property=ControlGroup', '--value', unit], { encoding: 'utf8' });
          assert.equal(controlGroup.trim(), location);
          execFileSync('systemctl', ['--user', 'set-property', '--runtime', unit, 'MemoryMax=192M', 'MemorySwapMax=0'], { stdio: 'pipe' });
          const cgroup = '/sys/fs/cgroup' + location;
          const memoryMax = Number(readFileSync(cgroup + '/memory.max', 'utf8').trim());
          const memorySwapMax = readFileSync(cgroup + '/memory.swap.max', 'utf8').trim();
          assert.equal(memoryMax, 192 * 1024 ** 2);
          assert.equal(memorySwapMax, '0');
          const record = process.env.HAPPIER_TEST_ENTRY_OOM_RECORD;
          const startedAt = Date.now();
          const localEvents = () => readFileSync(cgroup + '/memory.events.local', 'utf8').trim();
          const before = localEvents();
          writeFileSync(record, JSON.stringify({ unit, memoryMax, memorySwapMax, startedAt, before }));
          try {
            execFileSync(process.execPath, ['-e', 'Buffer.alloc(256 * 1024 ** 2, 5);'], { stdio: 'pipe' });
          } finally {
            writeFileSync(record, JSON.stringify({ unit, memoryMax, memorySwapMax, startedAt, before,
              elapsedMs: Date.now() - startedAt, after: localEvents() }));
          }
        }
      `,
      'apps/stack/scripts/build/source_revision.mjs': 'export function deriveRevisionGeneratedInputs() {}',
      'packages/cli-common/registerSourceRuntime.mjs': '',
      'packages/sample/package.json': '{"name":"@fixture/sample"}',
    });
    const record = path.join(repo, 'scope-oom.json');
    try {
      await assert.rejects(commitTreeEntryLoads({
        repo, base: tree, tree, graphIds, phase: 'commit', root: path.join(repo, '.git'),
        env: { ...process.env, HAPPIER_TEST_ENTRY_OOM_RECORD: record },
      }), { message: 'entry-load memory limit exceeded while checking memory-sample' });
    } finally {
      if (fs.existsSync(record)) t.diagnostic(fs.readFileSync(record, 'utf8'));
    }
  });

test('post-commit entry loads attribute only newly failed entries and retain actionable diagnostics', async t => {
  const entry = 'packages/protocol/src/index.mjs';
  const state = 'packages/protocol/fixture-state';
  const stale = 'apps/cli/assets/bundled-plugin-manifests/database-workbench.json';
  const { repo, tree: base, write, git } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = ${JSON.stringify([
      { id: 'bundled-manifests', entry, cwd: '.', args: ['bundled-manifests'] },
      { id: 'other-entry', entry, cwd: '.', args: ['other-entry'] },
    ])};`,
    [entry]: `
      import { readFileSync } from 'node:fs';
      const revised = readFileSync('${state}', 'utf8') === 'candidate';
      if (revised) {
        console.error('bundled-plugins: phase=generation-and-publication');
        console.error('worker resourceUsage={"pid":' + process.pid + '}');
      }
      if (process.argv[2] === 'bundled-manifests') throw new Error('generated output differs: ${stale}');
      if (revised) throw new Error('unrelated entry cannot load');
    `,
    'apps/stack/scripts/build/source_revision.mjs': 'export function deriveRevisionGeneratedInputs() {}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/protocol/package.json': '{"name":"@fixture/protocol"}',
    [state]: 'base',
  });
  write(state, 'candidate');
  git('add', '--', state);
  git('commit', '-qm', 'candidate');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-stable-entry-failure-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await commitTreeEntryLoads({ repo, base, tree: git('rev-parse', 'HEAD'), phase: 'deferred', root });
  assert.deepEqual(result.findings, [`other-entry: ${entry}: unrelated entry cannot load`]);
  assert.deepEqual(result.preexisting, [`bundled-manifests: ${entry}: generated output differs: ${stale}`]);
});

test('route composition subsumes standalone server startup and defers preparation probes', async t => {
  const server = 'apps/server/sources/flavors/light/main.ts';
  const routes = 'apps/server/sources/app/api/api.ts';
  const producer = 'apps/server/scripts/prepare.mjs';
  const registry = [
    { id: 'server', entry: server },
    { id: 'prepare-fixture', entry: producer, preparationComponent: 'apps/server' },
  ];
  const { repo, tree: base, write } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = ${JSON.stringify(registry)};`,
    'apps/server/package.json': '{"name":"@fixture/server"}',
    [server]: 'export {};\n',
    [routes]: 'export {};\n',
    [producer]: 'export {};\n',
  });
  write(routes, 'export const routes = 1;\n');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('add', '--', routes);
  git('commit', '-qm', 'candidate');
  const tree = git('rev-parse', 'HEAD');
  assert.deepEqual((await selectCommitTreeEntryGraphs({ repo, base, tree, phase: 'commit' })).selected, ['server-routes']);
  assert.deepEqual((await selectCommitTreeEntryGraphs({ repo, base: tree, tree, phase: 'commit', fullCommitScope: true })).selected, ['server-routes']);
  assert.deepEqual((await selectCommitTreeEntryGraphs({ repo, base, tree, phase: 'deferred' })).selected, ['prepare-fixture']);
});

test('verified graph inputs skip repeat probes across unrelated commits and invalidate when an input changes', async t => {
  const entry = 'packages/protocol/src/index.mjs';
  const unrelated = 'packages/unrelated/src/index.mjs';
  const graph = 'fixture';
  const { repo, tree: initial, write } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [{ id: '${graph}', entry: '${entry}' }];`,
    'packages/protocol/package.json': '{"name":"@fixture/protocol"}',
    'packages/unrelated/package.json': '{"name":"@fixture/unrelated"}',
    [entry]: 'export const value = 1;',
    [unrelated]: 'export const other = 1;',
  });
  const { publishDependencyRefreshMarker } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  await publishDependencyRefreshMarker({ installDir: repo, identity: 'fixture installed dependency generation' });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-entry-reuse-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  let probes = 0;
  const run = async (base, tree) => commitTreeEntryLoads({ repo, base, tree, graphIds: [graph], phase: 'commit', root,
    compareAdmittedEntryLoads: async ({ selected }) => {
      probes += selected.length;
      return { findings: [], preexisting: [], results: selected.map(graph => ({ graph, status: 'passed', elapsedMs: 10 })), timings: {} };
    },
  });
  const commit = (name, value) => {
    write(name, value);
    git('add', '--', name);
    git('commit', '-qm', name);
    return git('rev-parse', 'HEAD');
  };
  await run(initial, initial);
  const unrelatedTree = commit(unrelated, 'export const other = 2;');
  assert.equal((await run(initial, unrelatedTree)).results[0]?.status, 'passed');
  assert.equal(probes, 1);
  const changed = commit(entry, 'export const value = 2;');
  await run(unrelatedTree, changed);
  assert.equal(probes, 2);
  await publishDependencyRefreshMarker({ installDir: repo, identity: 'refreshed dependency generation' });
  await run(unrelatedTree, changed);
  assert.equal(probes, 3);
});
