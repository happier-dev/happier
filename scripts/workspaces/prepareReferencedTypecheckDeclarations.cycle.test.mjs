// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createTempFixture } from '../../apps/stack/scripts/testkit/core/temp_fixture.mjs';
import { buildNativeAdmissionFixtureEnv } from '../../apps/stack/scripts/testkit/core/native_admission_fixture.mjs';
import { withDependencyRefresh } from '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
import { ensureWorkspacePackagesBuiltByName, isWorkspacePackageOutputCurrent } from './ensureWorkspacePackagesBuilt.mjs';
import { prepareWorkspaceTypecheckDeclarations } from './prepareReferencedTypecheckDeclarations.mjs';
import { publishWorkspaceSourceTypecheckProjects } from './workspaceSourceTypecheck.mjs';

const buildScript = `node ${JSON.stringify(fileURLToPath(new URL('./buildTypeScriptPackageDist.mjs', import.meta.url)))} -p tsconfig.json`;

// Real workspace packages form dependency cycles (plugin-sdk -> triage-protocol
// -> channels-protocol -> plugin-sdk). Consumers enter such a cycle at different
// members, so a declaration key that chains only the dependencies visited
// earlier differs by entry point: every consumer of one typecheck then re-emits
// the whole cycle (observed 12-16 emissions of the same packages per CLI run).
for (const dependent of ['alpha', 'beta']) test(`consumers entering a declaration dependency cycle at different members reuse one emission (${dependent})`, async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-declaration-cycle-' });
  const root = fixture.root;
  mkdirSync(fixture.path('node_modules'), { recursive: true });
  writeFileSync(fixture.path('package.json'), '{"private":true}');
  writeFileSync(fixture.path('pnpm-lock.yaml'), "lockfileVersion: '9.0'\nimporters: {}\n");
  writeFileSync(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - "packages/*"\n');
  const entries = { cli: '@happier-dev/alpha', server: '@happier-dev/beta', ui: null };
  for (const [name, dependency] of Object.entries(entries)) {
    mkdirSync(fixture.path('apps', name), { recursive: true });
    writeFileSync(fixture.path('apps', name, 'package.json'), JSON.stringify({ name: `@fixture/${name}`,
      ...(dependency ? { dependencies: { [dependency]: 'workspace:*' } } : {}) }));
  }
  const packages = { alpha: 'beta', beta: 'alpha' };
  mkdirSync(fixture.path('node_modules/@happier-dev'));
  for (const [name, peer] of Object.entries(packages)) {
    const dir = fixture.path('packages', name);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@happier-dev/${name}`, types: './dist/index.d.ts', scripts: { build: buildScript },
      dependencies: { [`@happier-dev/${peer}`]: 'workspace:*' } }));
    symlinkSync(dir, fixture.path('node_modules/@happier-dev', name), 'junction');
    writeFileSync(join(dir, 'src/index.ts'), name === dependent
      ? `import { ${peer} } from '@happier-dev/${peer}'; export const ${name} = ${peer};\n`
      : `export const ${name} = ${JSON.stringify(name)};\n`);
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { declaration: true, rootDir: 'src',
      outDir: 'dist', module: 'esnext', moduleResolution: 'bundler', types: [] }, include: ['src/**/*.ts'] }));
  }
  const env = { ...buildNativeAdmissionFixtureEnv(), CI: '1', HAPPIER_DEV_TARGET_EXECUTION: '',
    HAPPIER_HSTACK_LOCAL_ADMISSION_REQUIRED: '', HAPPIER_STACK_HOME_DIR: root, HAPPIER_STACK_CANONICAL_HOME_DIR: root, HAPPIER_STACK_ENV_FILE: '',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '' };
  await withDependencyRefresh({ installDir: root, env }, async () => {});
  const prepare = async component => await prepareWorkspaceTypecheckDeclarations(fixture.path('apps', component),
    { env, withinTypecheckAdmission: true, signal: t.signal, workspaceImports: new Set(Object.values(entries).filter(Boolean)) });

  const independent = packages[dependent];
  const declaration = () => readFileSync(fixture.path(`packages/${dependent}/dist/index.d.ts`), 'utf8');
  const cold = await prepare(dependent === 'alpha' ? 'cli' : 'server');
  assert.equal(cold.ok, true);
  assert.deepEqual([...cold.declarations].sort(), ['@happier-dev/alpha', '@happier-dev/beta']);
  assert.match(declaration(), new RegExp(`${dependent} = "${independent}"`));
  const otherConsumer = dependent === 'alpha' ? 'server' : 'cli';
  assert.deepEqual((await prepare(otherConsumer)).declarations, [], 'a consumer entering the cycle at another member emits nothing');
  const runtime = await ensureWorkspacePackagesBuiltByName(root, [`@happier-dev/${independent}`],
    { env, buildMode: 'source-dev', signal: t.signal });
  assert.deepEqual(runtime.built, [], 'a runtime request entering the warm cycle at its other member reuses both receipts');

  writeFileSync(fixture.path(`packages/${independent}/src/index.ts`), `export const ${independent} = "changed";\n`);
  assert.deepEqual([...(await prepare(dependent === 'alpha' ? 'cli' : 'server')).declarations].sort(), ['@happier-dev/alpha', '@happier-dev/beta'],
    'an edit inside the cycle invalidates its consumer');
  assert.match(declaration(), new RegExp(`${dependent} = "changed"`));
  assert.deepEqual((await prepare('server')).declarations, []);
});


test('typechecks and runtime preparation share the canonical mapped declaration publication', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-declaration-reuse-' });
  const write = (path, value) => {
    mkdirSync(join(fixture.path(path), '..'), { recursive: true });
    writeFileSync(fixture.path(path), typeof value === 'string' ? value : JSON.stringify(value));
  };
  const name = '@happier-dev/example';
  write('package.json', { private: true });
  write('pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - packages/*\n');
  write('pnpm-lock.yaml', "lockfileVersion: '9.0'\nimporters: {}\n");
  for (const app of ['cli', 'server', 'ui']) {
    write(`apps/${app}/package.json`, { name: `@fixture/${app}`, dependencies: { [name]: 'workspace:*' } });
  }
  write('packages/example/package.json', { name, type: 'module', types: './dist/index.d.ts', main: './dist/index.js',
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' },
      './*': { types: './dist/*.d.ts', default: './dist/*.js' } },
    scripts: { build: buildScript } });
  write('packages/example/tsconfig.json', { compilerOptions: { rootDir: 'src', outDir: 'dist',
    declaration: true, declarationMap: true, module: 'esnext', moduleResolution: 'bundler', types: [] }, include: ['src/**/*.ts'] });
  write('packages/example/src/index.ts', 'export const value = "original";\n');
  write('packages/example/src/retired.ts', 'export const retired = true;\n');
  const env = { ...buildNativeAdmissionFixtureEnv(), CI: '1', HAPPIER_DEV_TARGET_EXECUTION: '',
    HAPPIER_HSTACK_LOCAL_ADMISSION_REQUIRED: '', HAPPIER_STACK_HOME_DIR: fixture.root, HAPPIER_STACK_CANONICAL_HOME_DIR: fixture.root, HAPPIER_STACK_ENV_FILE: '',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '' };
  mkdirSync(fixture.path('node_modules'));
  await withDependencyRefresh({ installDir: fixture.root, env }, async () => {});
  const packageDir = fixture.path('packages/example');
  const declaration = () => readFileSync(join(packageDir, 'dist/index.d.ts'), 'utf8');
  const runtime = () => ensureWorkspacePackagesBuiltByName(fixture.root, [name], { env, buildMode: 'source-dev', signal: t.signal });
  const typecheck = () => prepareWorkspaceTypecheckDeclarations(fixture.path('apps/cli'),
    { env, withinTypecheckAdmission: true, signal: t.signal, workspaceImports: new Set([name]) });

  assert.deepEqual((await runtime()).built, [name]);
  assert.match(declaration(), /sourceMappingURL=index\.d\.ts\.map/);
  const original = declaration();
  assert.equal((await typecheck()).ok, true);
  assert.equal(declaration(), original, 'typecheck preserves the existing mapped declaration');
  assert.ok(isWorkspacePackageOutputCurrent(packageDir, { env }));
  assert.deepEqual((await runtime()).built, [], 'unchanged typechecks do not force another package emission');

  // One run of the CLI's types covers a hundred projects that import the same few packages.
  let reads = 0;
  for (const method of ['readFileSync', 'readFile', 'openSync']) {
    const real = fs[method];
    t.mock.method(fs, method, (path, ...rest) => { if (String(path).startsWith(packageDir)) reads++; return real(path, ...rest); });
  }
  syncBuiltinESMExports();
  const readsFor = async apps => {
    reads = 0;
    assert.deepEqual(await publishWorkspaceSourceTypecheckProjects({ preparedProjects: new Map(), declarationImports: new Map(apps.map(app =>
      [fixture.path('apps', app), { workspaceImports: new Set([name]), importsFromProjectRoots: new Set() }])) }, { signal: t.signal }), []);
    return reads;
  };
  const once = await readsFor(['cli']);
  assert.ok(once > 0);
  const manifests = await readsFor(['cli', 'server', 'ui']) - once;
  t.mock.restoreAll();
  syncBuiltinESMExports();
  assert.ok(manifests < once, `three importing projects inspect a package once, not again each time (${once} reads, ${manifests} more)`);

  assert.ok(existsSync(join(packageDir, 'dist/retired.d.ts')));
  unlinkSync(join(packageDir, 'src/retired.ts'));
  write('packages/example/src/index.ts', 'export const value = "changed";\n');
  assert.equal((await typecheck()).ok, true);
  assert.match(declaration(), /"changed"/);
  assert.equal(existsSync(join(packageDir, 'dist/retired.d.ts')), false, 'retired wildcard imports must stop typechecking');
  assert.ok(existsSync(join(packageDir, 'dist/retired.js')), 'running consumers can still load their prior runtime graph');
  assert.match(declaration(), /sourceMappingURL=index\.d\.ts\.map/);
  assert.deepEqual((await runtime()).built, [], 'typecheck publishes the current package through the same owner');

  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  manifest.scripts.build = 'node src/refuse.mjs';
  write('packages/example/package.json', manifest);
  write('packages/example/src/refuse.mjs', `
console.error("generated.ts(1,1): error TS6305: missing declaration");
console.error("src/index.ts(1,14): error TS7056: First real emit diagnostic");
console.error("src/index.ts(2,14): error TS7056: Second real emit diagnostic");
process.exitCode = 1;
`);
  const failed = await typecheck();
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.failure.diagnostics, [{
    file: 'packages/example/src/index.ts', line: 1, column: 14, code: 7056, text: 'First real emit diagnostic',
  }]);
});
