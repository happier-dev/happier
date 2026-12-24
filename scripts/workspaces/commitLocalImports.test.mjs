import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runCommitGate } from './commitGate.mjs';
import { commitLocalImportClosure, commitProducerClosure, createRevisionViewReader, rootsDependingOnSources } from './commitProducerClosure.mjs';

async function fixture(t) {
  const repo = await mkdtemp(join(tmpdir(), 'happier-local-imports-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const write = async (path, content) => {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  };
  const commit = (...paths) => {
    git('add', '--', ...paths);
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  git('config', 'user.name', 'Local import fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await write('apps/ui/tsconfig.json', JSON.stringify({ compilerOptions: {
    module: 'esnext', moduleResolution: 'bundler', paths: { '@/*': ['./sources/*'] },
  } }));
  return { repo, write, commit };
}

const hook = 'apps/ui/sources/useMachinePresets.ts';
const presets = 'apps/ui/sources/machinePresetsResource.ts';
const query = 'apps/ui/sources/usageQueryResource.ts';
const failure = 'apps/ui/sources/usageReadFailure.ts';

test('a default export removal checks module spellings without scanning constructor calls', async t => {
  const { repo, write, commit } = await fixture(t);
  const dir = 'apps/ui/sources';
  await write('apps/ui/tsconfig.json', JSON.stringify({ compilerOptions: {
    module: 'esnext', moduleResolution: 'bundler', paths: { route: ['./sources/new'], 'page-*-view': ['./sources/*'] },
  } }));
  await write(dir + '/new.ts', 'export default 1;');
  await write(query, 'export const entries = new Map();');
  const specifiers = ['./new', './new.js', 'route', 'page-new-view'];
  for (const [i, specifier] of specifiers.entries())
    await write(dir + '/consumer' + i + '.ts', `import Page from '${specifier}';`);
  const base = commit('apps/ui');
  await write(dir + '/new.ts', 'export const replacement = 1;');
  const tree = commit(dir + '/new.ts');
  const observe = { files: new Set(), missingDirectories: new Set(), workingSources: new Map(), reverseTerms: new Set() };
  const { findings } = commitLocalImportClosure({ repo, base, tree, observe });
  assert.deepEqual(findings, specifiers.map((specifier, i) =>
    `missing export: ${dir}/consumer${i}.ts imports { default } from ${specifier}`));
  assert.equal(observe.files.has(query), false, 'a constructor call is not a potential module reference');
});

test('generator and plugin walks share runtime imports but follow different edges on the same tree', async t => {
  const { repo, write, commit } = await fixture(t);
  await write(hook, "import './machinePresetsResource.js';\n");
  await write(presets, "import './usageQueryResource.js';\n");
  await write(query, "import './usageReadFailure.js';\n");
  await write(failure, 'export const value = true;\n');
  const files = new Set();
  const read = createRevisionViewReader(repo, { trackedOnly: true, observe: { files, missingDirectories: new Set() } });
  const view = read(commit('apps/ui'));
  const options = { view, changed: [failure], runtimeOnly: true };
  assert.deepEqual(rootsDependingOnSources({ ...options, roots: [hook], follow: path => path !== query }), []);
  assert.ok(files.has(presets));
  files.clear();
  assert.deepEqual(rootsDependingOnSources({ ...options, roots: [presets] }), [presets]);
  assert.ok(files.has(failure));
  assert.equal(files.has(presets), false, 'already resolved shared source was read again');
  await write(presets, 'export const value = true;\n');
  assert.deepEqual(rootsDependingOnSources({ ...options, roots: [presets], view: read(commit(presets)) }), []);
});

test('post-commit producer closure can scan more source than fits as simultaneous ASTs', async t => {
  const { repo, write, commit } = await fixture(t);
  const base = commit('apps/ui');
  await write('apps/ui/sources/shared.ts', 'export const shared = 1;\n');
  const sources = Array.from({ length: 72 }, (_, i) => write(`apps/ui/sources/shard${i}.ts`, [
    "import { shared } from './shared.js';",
    `export const shard = ${i};`,
    ...Array.from({ length: 1400 }, (_, row) => `const row${row} = { left: shared + ${row}, right: [${row}, shared] };`),
  ].join('\n')));
  await Promise.all(sources);
  const tree = commit('apps/ui');
  // A small child heap exercises the retained ASTs without a multi-GiB unit test.
  const owner = new URL('./commitProducerClosure.mjs', import.meta.url).href;
  const script = `import { commitProducerClosure } from ${JSON.stringify(owner)};
    console.log(JSON.stringify(commitProducerClosure(${JSON.stringify({ repo, base, tree })}).findings));`;
  const result = spawnSync(process.execPath, ['--max-old-space-size=96', '--input-type=module', '-e', script],
    { cwd: repo, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), []);
});

test('producer closure checks a JSON-backed runtime module even when it has a declaration sidecar', async t => {
  const { repo, write, commit } = await fixture(t);
  const dir = 'apps/ui/sources';
  await write(`${dir}/definitions.json`, '{"available": true}\n');
  await write(`${dir}/usage.mjs`, 'export const buildUsageJourney = () => true;\n');
  const base = commit('apps/ui');
  await write(`${dir}/usage.d.mts`, [
    'export interface UsageOptions { enabled: boolean }',
    'export declare const declarationOnly: () => boolean;',
  ].join('\n'));
  await write(`${dir}/registry.mjs`, [
    "import definitions from './definitions.json' with { type: 'json' };",
    "import { buildUsageJourney } from './usage.mjs';",
    'export const results = [definitions.available, buildUsageJourney()];',
  ].join('\n'));
  await write(`${dir}/consumer.ts`, "export type { UsageOptions } from './usage.mjs';\n");
  const tree = commit('apps/ui');
  assert.deepEqual(commitProducerClosure({ repo, base, tree }).findings, []);

  await write(`${dir}/registry.mjs`, "export { declarationOnly } from './usage.mjs';\n");
  const broken = await runCommitGate({ repo, base: tree, tree: commit('apps/ui'), phase: 'post-commit' });
  assert.equal(broken.check, 'producer closure');
  assert.deepEqual(broken.findings, [`missing export: ${dir}/registry.mjs imports { declarationOnly } from ./usage.mjs`]);
});

test('three consumers share the dirty producer probe behind star and named re-exports', async t => {
  const { repo, write, commit } = await fixture(t);
  const producers = Array.from({ length: 24 }, (_, i) => `./leaf${i}.js`);
  await Promise.all(producers.map((name, i) => write(`apps/ui/sources/${name.slice(2, -3)}.ts`,
    `export const value${i} = { old: ${i} };\n`)));
  await write('apps/ui/sources/barrel.ts', producers.map((name, i) => i < 12
    ? `export * from '${name}';` : `export { value${i} as alias${i} } from '${name}';`).join('\n'));
  const base = commit('apps/ui');
  const consumers = [hook, presets, query];
  await Promise.all(consumers.map(file => write(file,
    "import { value11, alias22, alias23 } from './barrel.js';\nexport const used = value11.old + alias22.old + alias23.added;\n")));
  const tree = commit(...consumers);
  await write('apps/ui/sources/leaf23.ts', 'export const value23 = { old: 23, added: true };\n');
  const trace = join(repo, 'git.trace');
  const moduleUrl = new URL('./commitProducerClosure.mjs', import.meta.url);
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { createRequire } from 'node:module';
    import { isAbsolute } from 'node:path';
    const require = createRequire(${JSON.stringify(moduleUrl.href)});
    const tsPath = require.resolve('typescript');
    const ts = require(tsPath);
    let eagerParentWalks = 0;
    let unchangedLeafParses = 0;
    // The closed member programs parse absolute paths in their compiler host.
    // Observe redundant parser walks while keeping the real binder and checker.
    require.cache[tsPath].exports = Object.create(ts, { createSourceFile: { value(...args) {
      if (isAbsolute(args[0]) && args[3]) eagerParentWalks++;
      if (isAbsolute(args[0]) && args[0].endsWith('leaf22.ts')) unchangedLeafParses++;
      return ts.createSourceFile(...args);
    } } });
    const { commitLocalImportClosure } = await import(${JSON.stringify(moduleUrl.href)});
    ts.performance.enable();
    const started = performance.now();
    const { findings } = commitLocalImportClosure({ repo: process.cwd(), base: process.argv[1], tree: process.argv[2] });
    console.log(JSON.stringify({ findings, eagerParentWalks, unchangedLeafParses, programs: ts.performance.getCount('beforeProgram'),
      programMs: ts.performance.getDuration('Program'), totalMs: performance.now() - started }));
  `, base, tree], { cwd: repo, env: { ...process.env, GIT_TRACE: trace }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const { findings, eagerParentWalks, unchangedLeafParses, programs, programMs, totalMs } = JSON.parse(result.stdout);
  assert.deepEqual(findings, consumers.sort().map(file => `uncommitted producer member: ${file} uses added from apps/ui/sources/leaf23.ts`));
  t.diagnostic(`three changed consumers: ${programs} compiler programs, ${Math.round(programMs)} ms construction, ${Math.round(totalMs)} ms total`);
  assert.equal(programs, 2, 'both revision probes share one program across consumers');
  assert.equal(unchangedLeafParses, 1, 'unchanged producers are parsed once across committed and checkout probes');
  assert.equal(eagerParentWalks, 0, 'the compiler binder owns parent links for these source files');
  const calls = await readFile(trace, 'utf8');
  assert.equal((calls.match(/built-in: git cat-file blob /gu) ?? []).length, 0,
    'read the barrel and its leaves in batches before probing members');
});

test('shared producer syntax keeps each consumer’s closed type resolution separate', async t => {
  const { repo, write, commit } = await fixture(t);
  await write(presets, "import type { Value } from './usageReadFailure'; export declare const item: Value;");
  await write(failure, 'export type Value = { old: string };');
  const base = commit('apps/ui');
  const read = "import { item } from './machinePresetsResource'; export const used = item.added;";
  await write(hook, read);
  await write(query, "import type { Value } from './usageReadFailure'; " + read);
  const tree = commit(hook, query);
  await write(failure, 'export type Value = { old: string; added: string };');
  await write(presets, "import type { Value } from './usageReadFailure'; export declare const item: Value; export const addedCount = 1;");
  assert.deepEqual(commitLocalImportClosure({ repo, base, tree }).findings,
    [`uncommitted producer member: ${query} uses added from ${failure}`]);
});

test('a moving parent rechecks only affected dirty member probes and still catches checkout-only fields', async t => {
  const { repo, write, commit } = await fixture(t);
  const ts = (await import('typescript')).default;
  const replay = {};
  const producer = 'export const value = { old: 1 };';
  const overlay = 'export const value = { old: 1, other: 2 };';
  const check = async changed => {
    await write(presets, producer);
    await write(failure, changed);
    await write(hook, 'export {};');
    await write(query, 'export {};');
    const base = commit('apps/ui');
    await write(hook, "import { value } from './machinePresetsResource'; export const used = value.old;");
    await write(query, "import { value } from './usageReadFailure'; export const used = value.old;");
    const tree = commit(hook, query);
    await write(presets, overlay);
    await write(failure, overlay);
    return { repo, base, tree, syntaxBase: tree, replay };
  };
  const first = await check(producer);
  assert.equal((await runCommitGate(first)).verdict, 'pass');
  const next = await check('export const value = { other: 2 };');
  ts.performance.enable();
  try {
    const result = await runCommitGate(next);
    assert.deepEqual(result.findings, [`uncommitted producer member: ${query} uses old from ${failure}`]);
    assert.equal(ts.performance.getCount('beforeProgram'), 2, 'only changed producer needs committed and checkout programs');
  } finally { ts.performance.disable(); }
  await write(presets, 'export const value = { old: 3 };');
  await write(failure, 'export const value = { other: 2 };');
  assert.equal((await runCommitGate(next)).verdict, 'pass');
});

test('a retry rechecks only the imports that later landings can affect', async t => {
  const dir = 'apps/ui/sources';
  const file = name => `${dir}/${name}.ts`;
  const rounds = {
    'an export added to a module that no import reads': [{ extra: 'export const extra = 1; export const more = 2;' }],
    'an edited body behind a barrel': [{ leaf: 'export const kept = 2; export const added = 1;' }],
    'a deleted importer of a removed name': [{ old: undefined }],
    'a deleted imported module': [{ direct: undefined }, `missing module: ${file('reader')} -> ./direct`],
    'a removed export behind a barrel': [{ leaf: 'export const renamed = 1;' },
      `missing export: ${file('reader')} imports { kept } from ./barrel`],
    'a removed direct export': [{ direct: 'export const renamed = 1;' },
      `missing export: ${file('reader')} imports { direct } from ./direct`],
    'a new importer of a removed name': [{ late: "import { gone } from './producer'; export const late = gone;" },
      `missing export: ${file('late')} imports { gone } from ./producer`],
    'an old importer that loses its fallback': [{ fallback: 'export {};' },
      `missing export: ${file('old')} imports { gone } from ./either`],
  };
  const reused = new Set(Object.keys(rounds).slice(0, 2));
  for (const [name, [landing, finding]] of Object.entries(rounds)) await t.test(name, async t => {
    const { repo, write, commit } = await fixture(t);
    const files = {
      leaf: 'export const kept = 1;', barrel: "export * from './leaf'; export * from './extra';",
      extra: 'export const extra = 1;', direct: 'export const direct = 1;',
      fallback: 'export const gone = 1;', either: "export * from './producer'; export * from './fallback';",
      old: "import { gone } from './either'; export const old = gone;",
      reader: 'export {};', producer: 'export const gone = 1; export const own = 1;', late: 'export {};',
    };
    const packet = {
      reader: "import { kept } from './barrel'; import { direct } from './direct'; export const read = [kept, direct];",
      producer: 'export const own = 1;',
    };
    const replay = {};
    const check = async change => {
      Object.assign(files, change);
      for (const [name, text] of Object.entries(files)) {
        if (text === undefined) await rm(join(repo, file(name)), { force: true });
        else await write(file(name), text);
      }
      const base = commit('apps/ui');
      for (const [name, text] of Object.entries(packet)) await write(file(name), text);
      const tree = commit(dir);
      const checks = [];
      const result = await runCommitGate({ repo, base, tree, syntaxBase: tree, replay,
        onCheck: check => check.includes('import closure') && checks.push(check) });
      return { checks, findings: result.findings ?? [] };
    };
    assert.deepEqual(await check({}), { checks: ['local import closure'], findings: [] });
    // The records have to survive a retry that passes.
    assert.deepEqual(await check({ leaf: 'export const kept = 3; export const added = 1;' }),
      { checks: ['local import closure (moved files)'], findings: [] });
    assert.deepEqual(await check(landing),
      { checks: [reused.has(name) ? 'reused local import closure' : 'local import closure (moved files)'], findings: finding ? [finding] : [] });
  });
});

test('verified loader tables check module existence without depending on dirty module bodies', async t => {
  const { repo, write, commit } = await fixture(t);
  await write(presets, 'export const value = {};');
  const base = commit('apps/ui');
  await write(hook, [
    'export const loaders = Object.freeze({',
    "  preset: () => import('./machinePresetsResource.js'),",
    "  absent: () => require('./absent.js'),",
    '});',
  ].join('\n'));
  const tree = commit(hook);
  await write(presets, 'export const value = { added: true, freeze: 1 };');
  const observe = { files: new Set(), missingDirectories: new Set(), workingSources: new Map(), reverseTerms: new Set() };
  const result = commitLocalImportClosure({ repo, base, tree, observe, generatedModuleTables: new Set([hook]) });
  assert.deepEqual(result.findings, [`missing module: ${hook} -> ./absent.js`]);
  assert.equal(observe.workingSources.has(presets), false);

  await write(hook, "import { value } from './machinePresetsResource.js'; export const used = value.added;");
  const authored = commitLocalImportClosure({ repo, base, tree: commit(hook) });
  assert.deepEqual(authored.findings, [`uncommitted producer member: ${hook} uses added from ${presets}`]);
});

test('wide dirty member probes fit one revision at a time and retain every stranded consumer', async t => {
  const { repo, write, commit } = await fixture(t);
  const dir = 'apps/ui/sources';
  const leaves = Array.from({ length: 28 }, (_, i) => `./memberLeaf${i}.js`);
  const producer = i => [
    `export const value${i} = {`,
    ...Array.from({ length: 540 }, (_, row) => `  row${row}: { text: 'row${row}', index: ${row}, enabled: true },`),
    '};',
  ].join('\n');
  await Promise.all(leaves.map((leaf, i) => write(`${dir}/${leaf.slice(2, -3)}.ts`, producer(i))));
  await write(`${dir}/barrel.ts`, leaves.map(leaf => `export * from '${leaf}';`).join('\n'));
  const base = commit('apps/ui');
  const consumers = [hook, presets, query];
  await Promise.all(consumers.map(file => write(file, [
    `import { ${leaves.map((_, i) => `value${i}`).join(', ')} } from './barrel.js';`,
    'export const used = [value0.added, value1.row539.text];',
  ].join('\n'))));
  const tree = commit(...consumers);
  const dirtyLeaf = `${dir}/memberLeaf0.ts`;
  await write(dirtyLeaf, producer(0).replace('};', '  added: true,\n};'));

  const owner = new URL('./commitProducerClosure.mjs', import.meta.url).href;
  const script = `import { commitLocalImportClosure } from ${JSON.stringify(owner)};
    console.log(JSON.stringify(commitLocalImportClosure(${JSON.stringify({ repo, base, tree })}).findings));`;
  const result = spawnSync(process.execPath, ['--max-old-space-size=96', '--input-type=module', '-e', script],
    { cwd: repo, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), consumers.sort().map(file => `uncommitted producer member: ${file} uses added from ${dirtyLeaf}`));
});

test('repeated binding and member demand scans each dirty producer once and retains every stranded consumer', async t => {
  const { repo, write, commit } = await fixture(t);
  await write(presets, 'export const value = { existing: 1, child: { existing: 1 } };\n');
  const base = commit('apps/ui');
  const consumers = [hook, query];
  await write(failure, "import { value } from './machinePresetsResource.js'; export const absent = value.notInEither;");
  await Promise.all(consumers.map(file => write(file, [
    "import { value } from './machinePresetsResource.js';",
    "export const used = [value.added, value['added'], value.existing, value.unknown, value.late, added(), added()];",
    "export const nested = { existing: value.child.nested };",
  ].join('\n'))));
  const tree = commit(...consumers, failure);
  const overlay = 'export const value = { existing: 1, added: 2, late: 3, child: { existing: 1, nested: true } };\nexport function added() {}\n';
  await write(presets, overlay);

  // Count reads of the actual dirty producer rather than using a host-dependent timer.
  const includes = String.prototype.includes;
  let scans = 0;
  let healthyScans = 0;
  let result;
  String.prototype.includes = function(needle, ...args) {
    if (String(this) === overlay && needle === 'added') scans++;
    if (String(this) === overlay && needle === 'existing') healthyScans++;
    return includes.call(this, needle, ...args);
  };
  try { result = commitLocalImportClosure({ repo, base, tree }); }
  finally { String.prototype.includes = includes; }

  assert.deepEqual(result.findings, consumers.flatMap(file => [
    `uncommitted producer export: ${file} calls added from ${presets}`,
    `uncommitted producer member: ${file} uses added from ${presets}`,
    `uncommitted producer member: ${file} uses late from ${presets}`,
    `uncommitted producer member: ${file} uses nested from ${presets}`,
  ]).sort());
  assert.equal(scans, 1);
  assert.equal(healthyScans, 0, 'a committed member after the first hit needs no dirty source scan');
});

test('c456ebb6c75: a new call cannot rely on an import only in the checkout', async t => {
  const { repo, write, commit } = await fixture(t);
  const imports = "import { readMachinePresetRevisionsSnapshot } from '@/machinePresetsResource';\n";
  const countImport = "import { readMachinePresetCountSnapshot } from '@/machinePresetsResource';\n";
  const existing = 'export const readMachinePresetRevisionsSnapshot = () => [];\n';
  const call = 'export const useCount = () => readMachinePresetCountSnapshot();\n';
  await write(hook, imports + 'export const useCount = () => readMachinePresetRevisionsSnapshot().length;\n');
  await write(presets, existing);
  const base = commit('apps/ui');
  await write(hook, imports + call);
  await write(presets, existing + 'export const readMachinePresetCountSnapshot = () => 0;\n');
  const broken = commit(hook, presets);
  await write(hook, countImport + imports + call);
  const rejected = await runCommitGate({ repo, base, tree: broken });
  assert.equal(rejected.verdict, 'refused');
  assert.match(rejected.findings.join('\n'), /missing binding: .*readMachinePresetCountSnapshot.*@\/machinePresetsResource/u);
  assert.equal((await runCommitGate({ repo, base, tree: commit(hook) })).verdict, 'pass');
});

test('d808cd39052: an alias and a relative import cannot resolve a checkout-only file', async t => {
  const { repo, write, commit } = await fixture(t);
  await write(query, 'export const canRetry = () => false;\n');
  await write('apps/ui/sources/assets/logo.png', 'tracked image');
  const base = commit('apps/ui');
  await write(query, [
    "import { canRetryUsageCoverageFailure } from '@/usageReadFailure';",
    "export { needsNewerServer } from './usageReadFailure';",
    "export const logo = require('@/assets/logo.png');",
    'export const canRetry = canRetryUsageCoverageFailure;', '',
  ].join('\n'));
  const broken = commit(query);
  await write(failure, 'export const canRetryUsageCoverageFailure = () => true;\n');
  const rejected = await runCommitGate({ repo, base, tree: broken });
  assert.equal(rejected.verdict, 'refused');
  assert.deepEqual(rejected.findings, [
    `missing module: ${query} -> ./usageReadFailure`,
    `missing module: ${query} -> @/usageReadFailure`,
  ]);
  const missingNamedExport = await runCommitGate({ repo, base, tree: commit(failure) });
  assert.deepEqual(missingNamedExport.findings, [`missing export: ${query} imports { needsNewerServer } from ./usageReadFailure`]);
  await write(failure, 'export const canRetryUsageCoverageFailure = () => true;\nexport const needsNewerServer = () => false;\n');
  assert.equal((await runCommitGate({ repo, base, tree: commit(failure) })).verdict, 'pass');
});

test('publication refuses new runtime imports of unexported workspace subpaths', async t => {
  const { repo, write, commit } = await fixture(t);
  const cli = 'apps/cli/src/agentRuntime.ts';
  const subpath = '@happier-dev/agents/runtime/identity/agent';
  const badSubpath = '@happier-dev/agents/agent';
  await write('packages/agents/package.json', JSON.stringify({
    name: '@happier-dev/agents',
    exports: {
      './runtime/identity/*': { 'happier-source': './src/identity/*.ts' },
      './generated': { default: './dist/generated.js' },
    },
  }));
  await write('packages/agents/src/identity/agent.ts', 'export function agent() { return 1; }');
  await write(cli, 'export const original = 1;');
  const base = commit('apps', 'packages');
  await write(cli, `import { agent } from '${badSubpath}'; export const started = agent();`);
  const broken = await runCommitGate({ repo, base, tree: commit(cli) });
  assert.equal(broken.verdict, 'refused');
  assert.deepEqual(broken.findings, [`missing module: ${cli} -> ${badSubpath}`]);

  await write(cli, `export { agent } from '${subpath}'; export * from '@happier-dev/agents/generated';`);
  assert.equal((await runCommitGate({ repo, base, tree: commit(cli) })).verdict, 'pass');
});

test('the commit gate checks erased imports against workspace source exports', async t => {
  const { repo, write, commit } = await fixture(t);
  const known = 'packages/protocol/src/roles/artifact.ts';
  const cli = 'apps/cli/src/workflowSessionStartup.ts';
  const deployments = 'packages/deployments/src/detachTargets.ts';
  await write('packages/protocol/package.json', JSON.stringify({
    name: '@happier-dev/protocol',
    exports: {
      './roles/*': { 'happier-source': './src/roles/*.ts', types: './dist/roles/*.d.ts' },
      './generated': { types: './dist/generated.d.ts', default: './dist/generated.js' },
    },
  }));
  await write(known, 'export type RoleEngine = { id: string };\nexport const existing = 1;\n');
  await write(cli, 'export type Startup = string;\n');
  await write(deployments, 'export type Target = string;\n');
  const base = commit('apps', 'packages');
  await write(cli, "import type { RoleEngine } from '@happier-dev/protocol/roles/roleEngine';\nexport type Startup = RoleEngine;\n");
  await write(deployments, "import { existing, type Missing } from '@happier-dev/protocol/roles/artifact';\nexport const source = existing;\nexport type Target = Missing;\n");
  const broken = commit(cli, deployments);
  const verdict = await runCommitGate({ repo, base, tree: broken });
  assert.equal(verdict.verdict, 'refused');
  assert.deepEqual(verdict.findings, [
    `missing export: ${deployments} imports { Missing } from @happier-dev/protocol/roles/artifact`,
    `missing module: ${cli} -> @happier-dev/protocol/roles/roleEngine`,
  ]);

  await write(cli, "import type { RoleEngine } from '@happier-dev/protocol/roles/artifact';\nexport type Startup = RoleEngine;\n");
  await write(deployments, "export type { Generated } from '@happier-dev/protocol/generated';\n");
  assert.equal((await runCommitGate({ repo, base, tree: commit(cli, deployments) })).verdict, 'pass');
});

test('one broken consumer does not pull healthy consumers’ old dependencies into the baseline', async t => {
  const { repo, write, commit } = await fixture(t);
  await write(presets, 'export const present = true;\n');
  await write(hook, "import { present } from './machinePresetsResource.js'; export const value = present;\n");
  await write(query, "import './old.js';\n");
  const base = commit('apps/ui');
  await write(hook, 'export const value = true;\n');
  await write(query, "import './old.js'; import './new.js';\n");
  const tree = commit(hook, query);
  for (const check of [commitLocalImportClosure, commitProducerClosure]) {
    const files = new Set();
    const previous = createRevisionViewReader(repo, {
      observe: { files, missingDirectories: new Set(), workingSources: new Map() },
    });
    const current = createRevisionViewReader(repo);
    const readView = rev => rev === base ? previous(rev) : current(rev);
    const result = check({ repo, base, tree, readView });
    assert.deepEqual(result.findings, [`missing module: ${query} -> ./new.js`]);
    assert.equal(files.has(presets), false, check.name);
  }
});

test('revision export lookups reuse the complete result of recurring names across star barrels', async t => {
  const { repo, write, commit } = await fixture(t);
  const dir = 'apps/ui/sources';
  const root = dir + '/root.ts';
  const branch = dir + '/branch.ts';
  const leaf = dir + '/leaf.ts';
  await write(root, "export * from './branch.js';\nexport * from './leaf.js';\n");
  await write(branch, "export * from './root.js';\nexport * from 'unknown-exports';\n");
  await write(leaf, 'export const present = 1;\n');
  const tree = commit('apps/ui');
  // Count actual Git blob reads across both views, including batched manifests.
  const reads = [];
  const run = childProcess.execFileSync;
  const probe = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    if (command === 'git' && args[0] === 'cat-file') {
      if (args[1] === '--batch') reads.push(...options.input.toString().trim().split('\n'));
      if (args[1] === 'blob') reads.push(args[2]);
    }
    return run(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { probe.mock.restore(); syncBuiltinESMExports(); });
  const tracked = new Set();
  const readRevision = createRevisionViewReader(repo, { trackedOnly: true, observe: { files: tracked } });
  const view = readRevision(tree);

  assert.equal(view.exportsName(root, 'present'), true);
  assert.equal(view.exportsName(branch, 'present'), true, 'the nested lookup used a different cycle boundary');
  assert.equal(view.exportsName(root, 'unknown'), undefined);
  const clean = view.exportsName(leaf, 'absent');
  assert.equal(clean, false);
  assert.ok(tracked.has(leaf));

  tracked.clear();
  assert.equal(view.exportsName(root, 'present'), true);
  assert.equal(view.exportsName(root, 'unknown'), undefined);
  assert.equal(view.exportsName(leaf, 'absent'), false);
  assert.equal(tracked.size, 0, 'completed queries must not revisit immutable producer source');

  await write(leaf, 'export const replacement = 2;\n');
  const moved = readRevision(commit(leaf));
  assert.equal(moved.exportsName(root, 'replacement'), true);
  assert.equal(moved.exportsName(leaf, 'present'), false);
  assert.ok(tracked.has(leaf), 'a changed tree must resolve the name from its own blob');
  assert.equal(view.exportsName(leaf, 'present'), true);
  assert.equal(reads.length, new Set(reads).size, 'one Git read per distinct blob across parent and candidate');
});

test('a missing batch object stays unreadable until it arrives, unlike an empty blob', async t => {
  const { repo } = await fixture(t);
  const git = (input, ...args) => execFileSync('git', args, { cwd: repo, input, encoding: 'utf8' }).trim();
  const text = 'export const present = true;\n';
  const pending = git(text, 'hash-object', '--stdin');
  const empty = git('', 'hash-object', '-w', '--stdin');
  const files = `100644 blob ${pending}\tpending.ts\n100644 blob ${empty}\tempty.ts\n`;
  const readRevision = createRevisionViewReader(repo);
  const before = readRevision(git(files, 'mktree', '--missing'));
  before.prefetch(['pending.ts', 'empty.ts']);
  assert.equal(before.read('empty.ts'), '');
  assert.throws(() => before.read('pending.ts'), { status: 128 });

  git(text, 'hash-object', '-w', '--stdin');
  const after = readRevision(git(files + `100644 blob ${empty}\tother.ts\n`, 'mktree'));
  assert.equal(after.read('pending.ts'), text);
});

test('a revision view lists every tracked blob for import-cycle environment hashing', async t => {
  const { repo, write, commit } = await fixture(t);
  await write('apps/ui/sources/a.ts', 'export const a = 1;\n');
  const tree = commit('apps/ui');
  const view = createRevisionViewReader(repo, { trackedOnly: true })(tree);
  const listed = execFileSync('git', ['ls-tree', '-r', tree], { cwd: repo, encoding: 'utf8' })
    .trim().split('\n').map(line => [line.split('\t')[1], line.split('\t')[0].split(' ')[2]]);

  assert.deepEqual([...view.blobs].sort(), listed.sort());
  assert.deepEqual([...view.blobs.keys()].sort(), listed.map(([path]) => path).sort());
});

test('a shadowed or locally declared call does not search the producer barrel', async t => {
  const { repo, write, commit } = await fixture(t);
  const dir = 'apps/ui/sources';
  const source = dir + '/consumer.ts';
  const barrel = dir + '/producer.ts';
  const leaf = dir + '/export.ts';
  await write(source, [
    "import * as producer from './producer.js';",
    'const local = () => producer;',
    'export function read(shadowed: () => void) { shadowed(); return local(); }',
  ].join('\n'));
  await write(barrel, "export * from './export.js';\n");
  await write(leaf, 'export const local = () => 1, shadowed = () => 2;\n');
  const tree = commit('apps/ui');
  const files = new Set();
  const view = createRevisionViewReader(repo, { trackedOnly: true, observe: { files } })(tree);

  assert.deepEqual([...view.findings([source], { localOnly: true, changed: new Set([barrel]) })], []);
  assert.equal(files.has(leaf), false);
});

test('commit gate rejects only missing names introduced by the packet', async t => {
  const { repo, write, commit } = await fixture(t);
  const existing = 'apps/ui/sources/existing.ts';
  const added = 'apps/ui/sources/new viewer.tsx';
  await write(existing, 'export const value = oldMissing();\n');
  const base = commit('apps/ui');

  await write(existing, 'export const extra = oldMissing();\nexport const value = oldMissing();\nexport const next = newMissing();\n');
  await write(added, 'export const view = <div>{missingView()}</div>;\n');
  const broken = commit(existing, added);
  // A working copy with both missing names defined must not mask a broken packet.
  await write(existing, 'export const value = 1;\nexport const next = 2;\n');
  await write(added, 'export const view = <div />;\n');
  const rejected = await runCommitGate({ repo, base, tree: broken });
  assert.equal(rejected.check, 'missing names');
  assert.deepEqual(rejected.findings, [
    `${existing}:1: 'oldMissing' is not defined.`,
    `${existing}:3: 'newMissing' is not defined.`,
    `${added}:1: 'missingView' is not defined.`,
  ]);

  await write(existing, '\nexport const value = oldMissing();\nexport const next = process.cwd();\n');
  const fixed = commit(existing, added);
  assert.equal((await runCommitGate({ repo, base, tree: fixed })).verdict, 'pass');
});

test('publication refuses new workspace runtime exports present only in the checkout', async t => {
  const { repo, write, commit } = await fixture(t);
  const consumer = 'apps/cli/src/withheldRequesterAccountSettings.ts';
  const producer = 'packages/protocol/src/actions/approvalProfiles.ts';
  const specifier = '@happier-dev/protocol/actions/approvalProfiles';
  const expected = ['READ_ONLY_APPROVAL_PROFILE_ID', 'resolveApprovalProfileActionDefaultV1'];
  await write('packages/protocol/package.json', JSON.stringify({
    name: '@happier-dev/protocol',
    exports: {
      './*': { 'happier-source': './src/*.ts', types: './dist/*.d.ts', default: './dist/*.js' },
    },
  }));
  await write(producer, 'export const original = 1;\n');
  await write(consumer, 'export const entry = 1;\n');
  const base = commit('apps', 'packages');
  await write(consumer, `export { ${expected.join(', ')} } from '${specifier}';\n`);
  const tree = commit(consumer);
  await write(producer, `export const original = 1;\n${expected.map(name => `export const ${name} = 1;`).join('\n')}\n`);

  const verdict = await runCommitGate({ repo, base, tree });
  assert.equal(verdict.verdict, 'refused');
  const findings = expected.map(name => `missing export: ${consumer} imports { ${name} } from ${specifier}`);
  assert.deepEqual(verdict.findings, findings);
  assert.deepEqual(commitLocalImportClosure({ repo, base, tree, checkUncommitted: false }).findings, findings);

  assert.equal((await runCommitGate({ repo, base, tree: commit(producer) })).verdict, 'pass');
});
