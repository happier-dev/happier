import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { createTempFixture } from '../../apps/stack/scripts/testkit/core/temp_fixture.mjs';
import { buildRunEnv } from '../../apps/stack/scripts/testkit/core/build_lock_fixture.mjs';
import { prepareWorkspaceTypecheckDeclarations } from './prepareReferencedTypecheckDeclarations.mjs';
import { packageDeclarationsDirectory } from './workspaceSourceTypecheck.mjs';

test('a type check reads declarations made from the sources, without building a package', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-declarations-' });
  const write = (path, value) => {
    mkdirSync(dirname(fixture.path(path)), { recursive: true });
    writeFileSync(fixture.path(path), typeof value === 'string' ? value : JSON.stringify(value));
  };
  write('package.json', { private: true });
  write('pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - packages/*\n');
  for (const app of ['cli', 'server', 'ui']) write(`apps/${app}/package.json`, { name: `@fixture/${app}` });
  for (const [name, dependency] of Object.entries({ base: undefined, middle: 'base', other: undefined })) {
    write(`packages/${name}/package.json`, { name: `@fixture/${name}`, type: 'module',
      scripts: { build: 'node -e "process.exit(9)"' }, // nobody may run it
      ...(dependency ? { dependencies: { [`@fixture/${dependency}`]: 'workspace:*' } } : {}),
      exports: { '.': { 'happier-source': './src/index.ts', types: './dist/index.d.ts' } } });
    write(`packages/${name}/tsconfig.json`, { compilerOptions: { rootDir: 'src', outDir: 'dist', declaration: true,
      module: 'esnext', moduleResolution: 'bundler', types: [] }, include: ['src/**/*.ts'] });
  }
  mkdirSync(fixture.path('packages/middle/node_modules/@fixture'), { recursive: true });
  symlinkSync(fixture.path('packages/base'), fixture.path('packages/middle/node_modules/@fixture/base'), 'junction');
  write('packages/base/src/index.ts', 'export const value = "first";\n');
  write('packages/base/src/retired.ts', 'export const retired = true;\n');
  write('packages/base/src/index.test.ts', 'export const tested = true;\n');
  write('packages/middle/src/index.ts', "import { value } from '@fixture/base';\nexport const passed = { value };\n");
  write('packages/other/src/index.ts', 'export const other = 1;\n');

  const made = (name, file) => join(packageDeclarationsDirectory(fixture.path('packages', name)), 'packages', name, 'src', file);
  const prepare = (name = 'middle') => prepareWorkspaceTypecheckDeclarations(fixture.root, new Set([`@fixture/${name}`]),
    { env: buildRunEnv(), signal: t.signal });

  assert.deepEqual(await prepare(), { ok: true });
  assert.match(readFileSync(made('base', 'index.d.ts'), 'utf8'), /value = "first"/u);
  assert.match(readFileSync(made('middle', 'index.d.ts'), 'utf8'), /value: string/u);
  assert.ok(existsSync(made('base', 'retired.d.ts')));
  assert.ok(!existsSync(made('base', 'index.test.d.ts')), 'no other package reads tests');
  assert.ok(!existsSync(made('other', 'index.d.ts')), 'a package nobody asked for is left alone');
  assert.ok(!existsSync(fixture.path('packages/base/dist')), 'running programs read dist');

  const before = statSync(made('middle', 'index.d.ts')).mtimeMs;
  assert.deepEqual(await prepare(), { ok: true });
  assert.equal(statSync(made('middle', 'index.d.ts')).mtimeMs, before, 'what did not change is not made again');

  write('packages/base/src/index.ts', 'export const value = 5;\n');
  rmSync(fixture.path('packages/base/src/retired.ts'));
  assert.deepEqual(await prepare(), { ok: true });
  assert.match(readFileSync(made('middle', 'index.d.ts'), 'utf8'), /value: number/u, 'a change reaches the packages that use it');
  assert.ok(!existsSync(made('base', 'retired.d.ts')), 'an import of a deleted file must fail');

  // The next run on a worker starts in a folder without them.
  write('.git/declarations', fixture.path('kept.tar.gz'));
  const forget = () => ['base', 'middle', 'other'].forEach(name =>
    rmSync(packageDeclarationsDirectory(fixture.path('packages', name)), { recursive: true, force: true }));
  forget();
  for (const name of ['base', 'middle']) assert.deepEqual(await prepare(name), { ok: true });
  forget();
  utimesSync(fixture.path('packages/base/src/index.ts'), 1e9, 1e9);
  const built = Date.now();
  assert.deepEqual(await prepare(), { ok: true });
  for (const name of ['base', 'middle']) assert.ok(statSync(made(name, 'index.d.ts')).mtimeMs < built, `${name} comes from the run before`);

  write('packages/base/src/index.ts', 'export const value = new class { private hidden = true; }();\n');
  const { ok, failure } = await prepare();
  assert.equal(ok, false);
  assert.equal(failure.step, 'declaration-emission');
  assert.deepEqual([failure.diagnostics[0].file, failure.diagnostics[0].code], ['packages/base/src/index.ts', 4094]);
});
