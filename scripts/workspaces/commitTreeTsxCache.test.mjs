import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as scratch from '../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';

function fixtureRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'happier-transform-cache-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('the controller cache cap evicts older transforms and preserves IPC and foreign files', { skip: process.platform !== 'linux' }, async t => {
  const root = fixtureRoot(t);
  const cache = join(root, `tsx-${process.geteuid()}`);
  mkdirSync(cache);
  const transform = (id, seconds) => {
    const file = join(cache, `20000-${id.repeat(40)}`);
    writeFileSync(file, 'fixture');
    utimesSync(file, seconds, seconds);
    return file;
  };
  const oldest = transform('a', 1);
  const warmer = transform('b', 2);
  const newest = transform('c', 3);
  const alias = join(cache, `20000-${'d'.repeat(40)}`);
  symlinkSync(newest, alias);
  const foreign = join(cache, 'foreign-file');
  writeFileSync(foreign, 'other');
  const socket = join(cache, '123.pipe');
  const server = createServer().listen(socket);
  await once(server, 'listening');
  t.after(() => server.close());
  const allocated = statSync(newest).blocks * 512;

  scratch.trimTsxTransformCache(root, { maxEntries: 2, maxBytes: 3 * allocated });
  assert.equal(existsSync(oldest), false);
  assert.equal(existsSync(warmer), true);
  scratch.trimTsxTransformCache(root, { maxEntries: 2, maxBytes: allocated });
  assert.equal(existsSync(warmer), false);
  for (const file of [newest, alias, foreign, socket]) assert.equal(existsSync(file), true, file);
});

test('cache trim bounds each pass and converges on the newest transforms', { skip: process.platform !== 'linux' }, t => {
  const root = fixtureRoot(t);
  const cache = join(root, `tsx-${process.geteuid()}`);
  mkdirSync(cache);
  const names = Array.from({ length: 9 }, (_, i) => `20000-${String(i).repeat(40)}`);
  for (const [i, name] of names.entries()) {
    const file = join(cache, name);
    writeFileSync(file, 'fixture');
    utimesSync(file, i + 1, i + 1);
  }
  const trim = () => scratch.trimTsxTransformCache(root, { maxEntries: 2 });
  const first = trim();
  assert.equal(first.partial, true);
  assert.equal(first.removed, 2);
  assert.equal(readdirSync(cache).length, 7);
  for (let i = 0; i < 3; i++) trim();
  assert.deepEqual(readdirSync(cache).sort(), names.slice(-2));
  assert.equal(trim().removed, 0);
});

test('a trim protects transforms written or read in the last two hours even above both caps', { skip: process.platform !== 'linux' }, t => {
  const root = fixtureRoot(t);
  const cache = join(root, `tsx-${process.geteuid()}`);
  mkdirSync(cache);
  const now = Date.now() / 1000;
  const recent = now - 119 * 60;
  const old = now - 121 * 60;
  for (const [id, atime, mtime] of [['a', old, old], ['b', recent, old], ['c', old, recent]]) {
    const file = join(cache, `20000-${id.repeat(40)}`);
    writeFileSync(file, 'fixture');
    utimesSync(file, atime, mtime);
  }
  const trim = () => scratch.trimTsxTransformCache(root, { maxEntries: 2, maxBytes: 0 });
  assert.equal(trim().removed, 1);
  assert.equal(trim().removed, 0);
  assert.deepEqual(readdirSync(cache).sort(), ['b', 'c'].map(id => `20000-${id.repeat(40)}`));
});

test('recent transforms at the start of the directory do not hide old transforms from every trim', { skip: process.platform !== 'linux' }, t => {
  const root = fixtureRoot(t);
  const cache = join(root, `tsx-${process.geteuid()}`);
  mkdirSync(cache);
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) {
    writeFileSync(join(cache, `20000-${id.repeat(40)}`), 'fixture');
  }
  const [first, second, third, fourth, ...expired] = readdirSync(cache);
  const recent = [first, second, third, fourth];
  for (const file of expired) utimesSync(join(cache, file), 1, 1);
  scratch.trimTsxTransformCache(root, { maxEntries: 2 });
  assert.deepEqual(readdirSync(cache).sort(), recent.sort());
});

test('Action routing uses current catalog bindings without retaining tsx transforms', { skip: process.platform !== 'linux' }, t => {
  const root = fixtureRoot(t);
  const cache = join(root, `tsx-${process.geteuid()}`);
  mkdirSync(cache);
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'src/actions'), { recursive: true });
  const dependency = join(root, 'node_modules', 'fixture-routing-dependency');
  mkdirSync(dependency, { recursive: true });
  writeFileSync(join(dependency, 'package.json'), '{"type":"module","exports":"./binding.js"}');
  const writeDependency = method => writeFileSync(join(dependency, 'binding.js'),
    `export const rpcMethod = ${JSON.stringify(method)};`);
  for (const name of ['esbuild', 'tsx', 'typescript']) {
    symlinkSync(fileURLToPath(new URL('../../node_modules/' + name, import.meta.url)), join(root, 'node_modules', name));
  }
  cpSync(new URL('../../packages/protocol/scripts/generateActionSpecFamilies.mjs', import.meta.url),
    join(root, 'scripts/generateActionSpecFamilies.mjs'));
  const family = join(root, 'src/actions/family.ts');
  const writeBinding = name => writeFileSync(family, `
    import { rpcMethod } from 'fixture-routing-dependency';
    export const rows = [
      { id: 'fixture', surfaces: { ui: true, rpc: true }, placements: ['command_palette'],
        bindings: { mcpToolName: '${name}', rpcMethod } },
      { id: 'unbound', surfaces: {}, bindings: { mcpToolName: '   ' } },
    ];
  `);
  writeFileSync(join(root, 'src/actions/actionSurfaceAvailability.ts'), `
    export const getDefaultActionToolExposureMode = (spec, surface) =>
      spec.id === 'fixture' && surface === 'mcp' ? 'direct' : 'meta';
  `);
  writeFileSync(join(root, 'src/actions/actionSpecs.ts'), `
    import { rows } from './family.js';
    const lazyActionSpecArray = create => create();
    const ACTION_SPECS_WITHOUT_APPROVAL = lazyActionSpecArray(() => [...rows]);
    export const listActionSpecs = () => ACTION_SPECS_WITHOUT_APPROVAL;
    export const listActionSpecBindingDeclarations = listActionSpecs;
  `);
  const render = () => new Map(JSON.parse(execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import { renderCatalogOutputs } from './scripts/generateActionSpecFamilies.mjs';
    console.log(JSON.stringify([...renderCatalogOutputs()]));
  `], { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', TMPDIR: root, TSX_DISABLE_CACHE: '' } })));
  const output = name => join(root, 'src/actions', name + '.generated.ts');
  const routing = output('actionSpecFamilies');
  const asyncRouting = output('actionSpecFamiliesAsync');
  const rpc = output('actionRpcRegistrations');
  writeDependency('fixture.call');
  writeBinding('fixture_tool');
  const before = render();
  assert.match(before.get(routing), /\["fixture_tool",\s*"fixture"\]/u);
  assert.doesNotMatch(before.get(routing), /\["   ",\s*"unbound"\]/u);
  assert.match(before.get(rpc), /"mcpToolName":"fixture_tool","rpcMethod":"fixture\.call"/u);
  assert.match(before.get(asyncRouting), /\["fixture",\s*"unbound"\]/u);
  writeDependency('fixture.updated');
  writeBinding('renamed_tool');
  const after = render();
  assert.match(after.get(routing), /\["renamed_tool",\s*"fixture"\]/u);
  assert.doesNotMatch(after.get(routing), /fixture_tool/u);
  assert.match(after.get(rpc), /"mcpToolName":"renamed_tool","rpcMethod":"fixture\.updated"/u);
  assert.equal(after.get(asyncRouting), before.get(asyncRouting));
  assert.deepEqual(readdirSync(cache), []);
});

test('disposable publication CLI transforms do not index or populate the host cache', { skip: process.platform !== 'linux' }, t => {
  const root = fixtureRoot(t);
  const tsxRoot = join(root, `tsx-${process.geteuid()}`);
  const common = join(root, 'packages/cli-common');
  const cli = join(root, 'apps/cli/src');
  mkdirSync(common, { recursive: true });
  mkdirSync(join(cli, 'cli'), { recursive: true });
  mkdirSync(tsxRoot);
  symlinkSync(fileURLToPath(new URL('../../node_modules', import.meta.url)), join(root, 'node_modules'));
  for (const name of ['registerSourceRuntime.mjs', 'tsx-esbuild-proxy.cjs', 'sourceRuntimeEntries.mjs', 'sourceRuntimeDependencies.mjs',
    'packageExportMatch.cjs', 'cliRuntimeSidecars.mjs']) {
    cpSync(new URL('../../packages/cli-common/' + name, import.meta.url), join(common, name));
  }
  cpSync(new URL('../../apps/cli/src/cli/readStartedByArg.mjs', import.meta.url), join(cli, 'cli/readStartedByArg.mjs'));
  const entry = join(cli, 'index.mjs');
  writeFileSync(entry, "console.log((await import('./value.mts')).Value.answer);");
  writeFileSync(join(cli, 'value.mts'), 'export enum Value { answer = 42 }');
  const run = (oneShot, extra = {}) => execFileSync(process.execPath, ['--import', join(common, 'registerSourceRuntime.mjs'), entry], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '', TMPDIR: root, HAPPIER_SOURCE_RUNTIME_ONE_SHOT: oneShot, ...extra },
  });
  assert.equal(run('1').trim(), '42');
  assert.deepEqual(readdirSync(tsxRoot), []);
  // Isolated plugin inspectors reuse the same source inside one publication.
  const scoped = join(root, 'publication');
  mkdirSync(scoped);
  const published = { HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR: scoped };
  assert.equal(run('1', published).trim(), '42');
  const cache = join(scoped, `tsx-${process.geteuid()}`);
  assert.ok(existsSync(cache) && readdirSync(cache).length, 'first inspector did not seed the private cache');
  const writes = () => readdirSync(cache).sort().map(name => [name, statSync(join(cache, name)).mtimeMs]);
  const first = writes();
  assert.equal(run('1', published).trim(), '42');
  assert.deepEqual(writes(), first, 'second inspector rewrote unchanged transforms');
  writeFileSync(join(cli, 'value.mts'), 'export enum Value { answer = 43 }');
  assert.equal(run('1', published).trim(), '43');
  assert.deepEqual(readdirSync(tsxRoot), []);
  assert.equal(run('').trim(), '43');
  assert.ok(readdirSync(tsxRoot).length > 0, 'ordinary finite CLI calls still create reusable transforms');
});
