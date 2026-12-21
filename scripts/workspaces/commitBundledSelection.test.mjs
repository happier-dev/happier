// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { planBundledManifestCheck, renderBundledProductOutputs } from './commitTreeEntryLoads.mjs';

function selectionRepo(t) {
  const repo = mkdtempSync(join(tmpdir(), 'happier-plugin-selection-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args,
  ], { cwd: repo, encoding: 'utf8' }).trim();
  const write = (path, contents) => {
    const file = join(repo, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  git('init', '-q');
  return { git, repo, write };
}

test('manifest capture resolves tracked roots without enumerating their descendants again', async t => {
  const { git, repo, write } = selectionRepo(t);
  const path = 'packages/plugins/one/src/manifest.ts';
  write(path, 'export const plugin = 1;');
  write('packages/plugins/one/package.json', JSON.stringify({ name: '@happier-dev/plugins-one' }));
  const nested = 'apps/stack/scripts/deep/fixture.mjs';
  write(nested, 'export {};');
  write('scripts/tool.mjs', 'export {};');
  write('package.json', '{}');
  write('patches-old/unrelated.patch', '');
  git('add', '.');
  const tree = git('write-tree');
  const reads = [];
  const plan = await planBundledManifestCheck({ repo, tree, paths: [path], git(args, input) {
    const result = execFileSync('git', args, { cwd: repo, input });
    if (args.includes('ls-tree') && result.toString().split('\0').includes(nested)) reads.push(args);
    return result;
  } });
  assert.deepEqual(plan.capturePaths, ['packages/plugins/one', 'apps/stack/scripts', 'scripts', 'package.json']);
  assert.ok(reads.length <= 1, 'only workspace discovery needs the full list of descendants');
});

test('shared manifest scripts only select readers while export changes still select dependents', async t => {
  const { git, repo, write } = selectionRepo(t);
  const path = 'packages/shared/package.json';
  const launcher = 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts';
  write(launcher, 'export const generate = () => {};');
  const manifest = { name: '@happier-dev/shared', exports: { './entry': './v1.js' } };
  const record = source => {
    write(path, source);
    git('add', '.');
    git('commit', '-qm', 'manifest fixture');
    return git('rev-parse', 'HEAD');
  };
  for (const id of ['one', 'two']) {
    write(`packages/plugins/${id}/package.json`, JSON.stringify({
      name: `@happier-dev/plugins-${id}`, devDependencies: { [manifest.name]: 'workspace:*' },
    }));
  }
  const invalid = record('{');
  const base = record(JSON.stringify(manifest));
  const scripts = { test: 'node --test' };
  const updated = record(JSON.stringify({ ...manifest, scripts }));
  const selected = async (before, tree) => [
    ...(await planBundledManifestCheck({ repo, base: before, tree, paths: [path] }))?.selected ?? [],
  ].sort();
  const both = ['plugins-one', 'plugins-two'];
  assert.deepEqual(await selected(base, updated), []);
  assert.deepEqual(await selected(undefined, updated), both);
  assert.deepEqual(await selected(invalid, updated), both);
  const redirected = record(JSON.stringify({ ...manifest, scripts, exports: { './entry': './v2.js' } }));
  assert.deepEqual(await selected(base, redirected), both);

  write('packages/plugins/one/src/manifest.ts', "export const metadata = import('../../../shared/package.json');");
  const reader = record(JSON.stringify({ ...manifest, scripts }));
  assert.deepEqual(await selected(reader, record(JSON.stringify(manifest))), ['plugins-one']);
  write(launcher, "readFileSync('packages/shared/package.json');");
  const generator = record(JSON.stringify(manifest));
  assert.deepEqual(await selected(generator, record(JSON.stringify({ ...manifest, scripts }))), both);
});

test('shared source only selects plugins whose imports reach it, including removed targets', async t => {
  const { git, repo, write } = selectionRepo(t);
  const used = 'packages/shared/src/used.ts';
  const unused = 'packages/shared/src/unused.ts';
  const global = 'packages/shared/src/generator.ts';
  const notice = 'packages/plugin-sdk/src/protocol/accountNotice.ts';
  const noticeSource = (extra, type, value, statement = '') =>
    `import { schema, ${extra}type Base } from './header.js';\nexport type Notice = ${type} & typeof schema;\n${statement}export const read = ${value};\n`;
  write('packages/plugin-sdk/package.json', '{"name":"@happier-dev/plugin-sdk","type":"module"}');
  write('packages/plugin-sdk/src/protocol/header.ts', 'export const schema = Boolean; export type Base = boolean; export type Header = object;');
  write(notice, noticeSource('', 'Base', 'true'));
  const launcher = 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts';
  const sharedSpecifier = '@happier-dev/shared';
  write('packages/shared/package.json', JSON.stringify({
    name: sharedSpecifier,
    exports: {
      './used': { 'happier-source': './src/used.ts' },
      './generator': { 'happier-source': './src/generator.ts' },
      './unused': { 'happier-source': './src/unused.ts' },
    },
  }));
  write('apps/cli/package.json', JSON.stringify({ name: '@happier-dev/cli', dependencies: { [sharedSpecifier]: 'workspace:*' } }));
  const activation = 'apps/cli/src/plugins/runtime/activation.ts';
  const daemon = 'apps/cli/src/plugins/daemon/runtimeOwner.ts';
  write(daemon, 'export const start = () => true;');
  const reader = 'apps/cli/src/plugins/runtime/reader.ts';
  write(activation, 'export const active = true;');
  write(reader, 'export const decode = Boolean;');
  write(launcher, "import '../../src/plugins/runtime/reader.js'; importCanonicalWorkspaceModule('@happier-dev/shared', 'generator');");
  write(used, 'export const value = true;');
  write(unused, 'export type UnusedAtRuntime = boolean;');
  write(global, "export { read as value } from '../../plugin-sdk/src/protocol/accountNotice.js';");
  for (const id of ['one', 'two']) {
    write(`packages/plugins/${id}/package.json`, JSON.stringify({
      name: `@happier-dev/plugins-${id}`, dependencies: { [sharedSpecifier]: 'workspace:*' },
    }));
    write(`packages/plugins/${id}/src/manifest.ts`, id === 'one'
      ? "export { value } from '@happier-dev/shared/used';" : "import type { UnusedAtRuntime } from '@happier-dev/shared/unused'; export const value: UnusedAtRuntime = false;");
  }
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const base = git('rev-parse', 'HEAD');
  const selected = async (tree, path) => [
    ...(await planBundledManifestCheck({ repo, base, tree, paths: [path] }))?.selected ?? [],
  ].sort();
  assert.deepEqual(await selected(base, used), ['plugins-one']);
  assert.deepEqual(await selected(base, unused), []);
  assert.deepEqual(await selected(base, global), ['plugins-one', 'plugins-two']);
  assert.deepEqual(await selected(base, activation), []);
  assert.deepEqual(await selected(base, daemon), []);
  write(reader, "export { start } from '../daemon/runtimeOwner.js';");
  git('commit', '-qam', 'generator now depends on daemon');
  assert.deepEqual(await selected(git('rev-parse', 'HEAD'), daemon), ['plugins-one', 'plugins-two']);
  assert.deepEqual(await selected(base, reader), ['plugins-one', 'plugins-two']);
  const plugin = 'packages/plugins/one/src/manifest.ts';
  const selectMixed = async (value, statement) => {
    write(notice, noticeSource('type Header, ', 'Base & Header', value, statement));
    write(plugin, "export { value } from '@happier-dev/shared/used'; export const label = 'updated';");
    git('commit', '-qam', 'edit plugin and SDK');
    return [...(await planBundledManifestCheck({ repo, base, tree: git('rev-parse', 'HEAD'), paths: [plugin, notice] })).selected].sort();
  };
  assert.deepEqual(await selectMixed('true'), ['plugins-one']);
  assert.deepEqual(await selectMixed('false'), ['plugins-one', 'plugins-two']);
  const effect = await selectMixed('true', 'false && schema();\n');
  // The rolling checkpoint can span a runtime edit and its reversal. A
  // retained manifest may have been produced at the intervening revision.
  write(notice, noticeSource('type Header, ', 'Base & Header', 'true'));
  git('commit', '-qam', 'return to the checkpoint runtime with a type edit');
  const rolling = await selected(git('rev-parse', 'HEAD'), notice);
  assert.deepEqual({ effect, rolling }, {
    effect: ['plugins-one', 'plugins-two'], rolling: ['plugins-one', 'plugins-two'],
  });
  git('rm', '-q', used);
  git('commit', '-qm', 'remove shared source');
  assert.deepEqual(await selected(git('rev-parse', 'HEAD'), used), ['plugins-one']);
});

test('shared source selection follows module require and eager readers of deferred modules', async t => {
  const { git, repo, write } = selectionRepo(t);
  const shared = 'packages/shared/src/';
  const descriptors = 'apps/cli/src/cli/commandDescriptors.ts';
  const lazy = "lazyCommandHandler(() => import('../../../../packages/shared/src/deferred.js'));";
  write('packages/shared/package.json', '{"name":"@happier-dev/shared"}');
  write('apps/cli/scripts/build-owned/generateBundledPluginEntries.ts', "import '../../src/cli/commandDescriptors.js';");
  write(descriptors, lazy);
  write(shared + 'deferred.ts', "export * from './leaf.js';");
  for (const leaf of ['leaf', 'required', 'shadowed']) write(shared + leaf + '.ts', 'export const value = true;');
  for (const id of ['one', 'two']) {
    write(`packages/plugins/${id}/package.json`, JSON.stringify({ name: `@happier-dev/plugins-${id}` }));
  }
  write('packages/plugins/one/src/manifest.ts', String.raw`
    export const live = \u0072equire('../../../shared/src/required.js');
    export function load(require: (path: string) => unknown) {
      return require('../../../shared/src/shadowed.js');
    }
  `);
  git('add', '.');
  git('commit', '-qm', 'reader graph');
  const base = git('rev-parse', 'HEAD');
  for (const leaf of ['leaf', 'required', 'shadowed']) write(shared + leaf + '.ts', 'export const value = false;');
  git('commit', '-qam', 'change shared values');
  const selected = async (leaf, tree = git('rev-parse', 'HEAD')) => [
    ...(await planBundledManifestCheck({ repo, base, tree, paths: [shared + leaf + '.ts'] }))?.selected ?? [],
  ].sort();
  assert.deepEqual(await selected('required'), ['plugins-one']);
  assert.deepEqual(await selected('shadowed'), []);
  assert.deepEqual(await selected('leaf'), []);

  write(descriptors, lazy + "\nimport '../../../../packages/shared/src/deferred.js';");
  git('commit', '-qam', 'also read the deferred module eagerly');
  assert.deepEqual(await selected('leaf'), ['plugins-one', 'plugins-two']);
});

test('empty bundled selection survives unrelated parent additions after the packet deletes a shared source', async t => {
  const { git, repo, write } = selectionRepo(t);
  const removed = 'packages/tests/src/testkit/oldFixture.ts';
  const plugin = 'packages/plugins/one/src/manifest.ts';
  write('apps/cli/scripts/build-owned/generateBundledPluginEntries.ts', 'export {};');
  write('packages/tests/package.json', '{"name":"@happier-dev/tests"}');
  write('packages/plugins/one/package.json', '{"name":"@happier-dev/plugins-one"}');
  write(plugin, "export * from '../../../../apps/ui/sources/deferred/fixture.js';");
  write(removed, 'export const value = true;');
  const record = message => {
    git('add', '.');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const base = record('shared fixture');
  const nextTree = () => {
    git('rm', '--cached', '-q', removed);
    const tree = git('write-tree');
    git('add', removed);
    return tree;
  };
  const render = (base, tree, previous) => renderBundledProductOutputs({
    repo, base, tree, paths: [removed], scopedOnly: true, previous,
  });
  const trace = join(repo, '.git', 'trace.jsonl');
  const saved = process.env.GIT_TRACE2_EVENT;
  const walks = async run => {
    writeFileSync(trace, '');
    process.env.GIT_TRACE2_EVENT = trace;
    try {
      const result = await run();
      const traversals = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
        .filter(row => row.event === 'start' && row.argv.includes('ls-tree') && row.argv.includes('-r')).length;
      return { result, traversals };
    } finally {
      if (saved === undefined) delete process.env.GIT_TRACE2_EVENT;
      else process.env.GIT_TRACE2_EVENT = saved;
    }
  };
  const firstTree = nextTree();
  const first = await walks(() => render(base, firstTree));
  assert.deepEqual(first.result.files, []);
  assert.ok(first.traversals > 0, 'the first packet needs a walk of both revisions');

  write('apps/ui/sources/unrelated/newFixture.ts', 'export const unrelated = true;');
  const unrelated = record('add unrelated App fixture');
  const unrelatedTree = nextTree();
  const retry = await walks(() => render(unrelated, unrelatedTree, first.result));
  assert.deepEqual(retry.result.files, []);
  assert.equal(retry.traversals, 0, 'an unrelated parent should retain both completed walks');

  // A new directory can satisfy a missing import, making the removed helper
  // reachable from an existing plugin root on the parent side of the check.
  write('apps/ui/sources/deferred/fixture.ts', "export * from '../../../../packages/tests/src/testkit/oldFixture.js';");
  const resolved = record('satisfy missing plugin dependency');
  assert.deepEqual(await render(resolved, nextTree(), retry.result), { requiresFullPreparation: true });

  // An unobserved addition inside a plugin can itself become a graph root.
  git('rm', '-q', 'apps/ui/sources/deferred/fixture.ts');
  write('packages/plugins/one/src/newRoot.ts', "export * from '../../../tests/src/testkit/oldFixture.js';");
  const newRoot = record('add standalone plugin root');
  assert.deepEqual(await render(newRoot, nextTree(), retry.result), { requiresFullPreparation: true });
});
