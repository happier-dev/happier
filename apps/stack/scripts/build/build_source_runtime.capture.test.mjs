// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access, chmod, cp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { installSourceAdmissionFixture } from '../testkit/core/source_runtime_fixture.mjs';
import { readSourceRuntimeCompletionMetadata } from '../runtime/shared/source_bundle_record.mjs';
import { sourceBuildNodeArgs } from '../utils/proc/runSourceBuildCommand.mjs';
import { resolveRuntimeComponentSourcePaths } from './runtime_artifact_identity.mjs';
import { buildSourceRuntimeBundle, captureSourceRuntimeSharedInputs, captureSourceWebBuildInputs, setBundleReadOnly } from './build_source_runtime.mjs';
import { resolveSourceRevision } from './source_revision.mjs';
import { generateServerClients, installServerGeneratorFixture, readGeneratedClientFields, writeServerSchemas, FIXTURE_MACHINE_SCHEMA } from '../testkit/core/server_generator_fixture.mjs';

test('web generator inventory includes authoring imports without scanning unrelated CLI source', async t => {
  const fixture = await createTempFixture(t, { prefix: 'web-generator-inputs-' });
  const repoDir = fixture.path('repo');
  const cli = join(repoDir, 'apps/cli');
  for (const dir of ['apps/ui', 'apps/cli/scripts/build-owned', 'apps/cli/src/plugins/manifest', 'apps/cli/src/unrelated']) {
    await mkdir(join(repoDir, dir), { recursive: true });
  }
  await writeFile(join(repoDir, 'apps/ui/package.json'), JSON.stringify({ name: '@happier-dev/ui' }));
  await writeFile(join(cli, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', exports: './src/unrelated/index.ts' }));
  await writeFile(join(cli, 'src/unrelated/index.ts'), 'export const unused = true;');
  const generator = join(cli, 'scripts/build-owned/generateBundledPluginEntries.ts');
  await writeFile(generator, 'export {};');
  await writeFile(join(cli, 'src/plugins/manifest/serialize.ts'), 'import "./format";');
  const dependency = join(cli, 'src/plugins/manifest/format.ts');
  await writeFile(dependency, 'export {};');
  const reads = t.mock.method(fs, 'readFileSync');
  syncBuiltinESMExports();
  t.after(() => { reads.mock.restore(); syncBuiltinESMExports(); });
  const paths = resolveRuntimeComponentSourcePaths({ component: 'web', sourceMetadata: { repoDir } });
  assert.ok(paths.includes(generator));
  assert.ok(paths.includes(dependency));
  assert.equal(reads.mock.calls.filter(({ arguments: [path] }) => path === join(cli, 'src/unrelated/index.ts')).length, 0);
});

test('source capture includes new undeclared workspace imports and excludes unrelated and ignored sources', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-untracked-import-', registerCleanup: false });
  t.after(async () => { await setBundleReadOnly(fixture.root, false); await fixture.cleanup(); });
  const repoDir = fixture.path('repo');
  await mkdir(repoDir);
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*', 'packages/*'] }));
  await promisify(execFile)('git', ['init', '--quiet', repoDir]);
  for (const [directory, name] of [
    ['apps/server', '@happier-dev/server'],
    ['packages/added', '@happier-dev/added'],
    ['packages/transitive', '@happier-dev/transitive'],
    ['packages/unrelated', '@happier-dev/unrelated'],
  ]) {
    await mkdir(join(repoDir, directory, 'src'), { recursive: true });
    await writeFile(join(repoDir, directory, 'package.json'), JSON.stringify({ name, type: 'module',
      exports: { '.': { 'happier-source': './src/index.ts', default: './dist/index.js' } } }));
  }
  const server = join(repoDir, 'apps/server');
  await mkdir(join(server, 'sources'));
  await mkdir(join(server, 'scripts'));
  await mkdir(join(server, 'node_modules'));
  await writeFile(join(server, 'tsconfig.json'), '{}');
  await writeFile(join(server, 'scripts/migrate.sqlite.deploy.ts'), 'export async function runSqliteMigrationDeploy() {}');
  await symlink(dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), join(server, 'node_modules/esbuild'),
    process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(server, 'sources/main.light.ts'), 'export { marker } from "@happier-dev/added";');
  const added = 'packages/added/src/index.ts';
  await writeFile(join(repoDir, added), 'export { marker } from "@happier-dev/transitive";', { mode: 0o600 });
  await writeFile(join(repoDir, 'packages/transitive/src/index.ts'), 'export const marker = "new-source";');
  await writeFile(join(repoDir, 'packages/unrelated/src/index.ts'), 'export const unrelated = true;');
  await writeFile(join(repoDir, 'packages/added/src/ignored.test.ts'), 'import "@happier-dev/unrelated";');
  const status = await promisify(execFile)('git', ['-C', repoDir, 'status', '--porcelain', '--untracked-files=all', '--', added]);
  assert.match(status.stdout, /^\?\? packages\/added\/src\/index\.ts/m);
  const sharedSourceInputs = await captureSourceRuntimeSharedInputs({ repoDir, outputDir: fixture.path('shared') });
  for (const shared of [undefined, sharedSourceInputs]) {
    const captured = await captureSourceWebBuildInputs({ repoDir, component: 'server',
      outputDir: fixture.path(shared ? 'shared-consumer' : 'standalone'), sharedSourceInputs: shared });
    assert.ok(captured.files.includes(added), 'new untracked imports must be admitted before the consumed-inputs loader runs');
    assert.equal(captured.files.filter(path => path === added).length, 1);
    assert.equal(captured.files.includes('packages/unrelated/src/index.ts'), false);
    assert.equal(captured.files.includes('packages/added/src/ignored.test.ts'), false);
    assert.equal(await readFile(join(captured.repoDir, added), 'utf8'), 'export { marker } from "@happier-dev/transitive";');
  }
  const native = process.platform === 'linux' ? await installSourceAdmissionFixture(fixture.root) : null;
  const built = await (native?.build ?? buildSourceRuntimeBundle)({ repoDir, outputDir: fixture.path('runtime'),
    component: 'server', serverComponent: 'happier-server-light', dbProvider: 'sqlite', sharedSourceInputs,
    env: native?.env ?? process.env });
  assert.equal((await import(pathToFileURL(built.entrypoint))).marker, 'new-source');

  await t.test('revision includes workspace sources after the checkout drops their imports', async () => {
    const gitIn = (...args) => promisify(execFile)('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n');
    const cli = join(repoDir, 'apps/cli');
    await mkdir(join(cli, 'src'), { recursive: true });
    await writeFile(join(cli, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', type: 'module' }));
    await writeFile(join(cli, 'src/index.ts'), 'export { marker } from "@happier-dev/added";');
    await gitIn('add', '-A');
    await gitIn('commit', '--quiet', '-m', 'server uses the workspace');
    await writeFile(join(server, 'sources/main.light.ts'), 'export const marker = "checkout";');
    await rm(join(repoDir, 'packages/transitive/src/index.ts'));
    const revision = await resolveSourceRevision({ repoDir, outputDir: fixture.path('revisions') });
    const sharedSourceInputs = await captureSourceRuntimeSharedInputs({ repoDir, outputDir: fixture.path('revision-shared'), revision });
    const built = await (native?.build ?? buildSourceRuntimeBundle)({ repoDir, outputDir: fixture.path('revision-runtime'),
      component: 'server', serverComponent: 'happier-server-light', dbProvider: 'sqlite', sharedSourceInputs,
      env: native?.env ?? process.env });
    assert.equal((await import(pathToFileURL(built.entrypoint))).marker, 'new-source');
    assert.equal(built.sourceCapture.revision, revision.revision);
    const direct = await captureSourceWebBuildInputs({ repoDir, component: 'server',
      outputDir: fixture.path('revision-direct'), revision });
    assert.equal(await readFile(join(direct.repoDir, 'packages/transitive/src/index.ts'), 'utf8'), 'export const marker = "new-source";');
  });
});

test('pinned daemon capture keeps its selected component inputs across a UI-only commit', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-daemon-revision-ui-inputs-' });
  const repoDir = fixture.path('repo');
  await mkdir(repoDir);
  const gitIn = (...args) => promisify(execFile)('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  await gitIn('init', '--quiet');
  const appSource = 'apps/ui/sources/expoOnly.ts';
  const compiler = 'apps/ui/scripts/prepareSourcePluginUiArtifacts.mjs';
  const input = 'apps/ui/sources/compilerInput.json';
  for (const [path, content] of Object.entries({
    'package.json': JSON.stringify({ workspaces: ['apps/*'] }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    'apps/cli/package.json': JSON.stringify({ name: '@happier-dev/cli' }),
    'apps/cli/src/index.ts': 'export {};',
    'apps/server/package.json': JSON.stringify({ name: '@happier-dev/server' }),
    'apps/server/sources/main.light.ts': 'export {};',
    'apps/ui/package.json': JSON.stringify({ name: '@happier-dev/ui' }),
    [appSource]: 'export const version = 1;',
    [compiler]: 'export { default } from "../sources/compilerInput.json" with { type: "json" };',
    [input]: '{"version":1}',
  })) {
    await mkdir(dirname(join(repoDir, path)), { recursive: true });
    await writeFile(join(repoDir, path), content);
  }
  const capture = async (label, shared) => {
    const revision = await resolveSourceRevision({ repoDir, outputDir: fixture.path(`descriptor-${label}`) });
    const outputDir = fixture.path(`daemon-${label}`);
    const args = { repoDir, component: 'daemon', outputDir };
    if (!shared) return await captureSourceWebBuildInputs({ ...args, revision });
    const sharedSourceInputs = await captureSourceRuntimeSharedInputs({ repoDir, outputDir: fixture.path(`shared-${label}`), revision });
    return await captureSourceWebBuildInputs({ ...args, sharedSourceInputs });
  };
  await gitIn('add', '-A');
  await gitIn('commit', '--quiet', '-m', 'Initial source');
  const before = await capture('initial', true);
  await writeFile(join(repoDir, appSource), 'export const version = 2;');
  await gitIn('commit', '-a', '--quiet', '-m', 'Update only Expo');
  const after = await capture('changed', true);
  assert.equal(after.inputIdentity, before.inputIdentity, 'an Expo app edit leaves the selected daemon unchanged');
  const direct = await capture('changed-direct', false);
  for (const captured of [after, direct]) {
    assert.equal(captured.files.includes(appSource), false);
    await assert.rejects(access(join(captured.repoDir, appSource)), { code: 'ENOENT' });
    assert.equal(await readFile(join(captured.repoDir, input), 'utf8'), '{"version":1}');
  }
});

test('server source capture retains matching default and generated provider clients after live regeneration', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-provider-capture-', registerCleanup: false });
  t.after(async () => { await setBundleReadOnly(fixture.root, false); await fixture.cleanup(); });
  const repoDir = fixture.path('repo');
  const server = join(repoDir, 'apps/server');
  for (const directory of ['sources', 'scripts', 'node_modules', 'generated/sqlite-client']) {
    await mkdir(join(server, directory), { recursive: true });
  }
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
  await writeFile(join(server, 'package.json'), JSON.stringify({ name: '@happier-dev/server', type: 'module' }));
  await writeFile(join(server, 'tsconfig.json'), '{}');
  await writeFile(join(server, 'scripts/migrate.sqlite.deploy.ts'), 'export async function runSqliteMigrationDeploy() {}');
  await symlink(dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), join(server, 'node_modules/esbuild'),
    process.platform === 'win32' ? 'junction' : 'dir');
  // Generated third-party artifacts are the boundary: keep their real CommonJS
  // package lookup and runtime file lifetimes, without recreating Prisma logic.
  const wrapper = join(repoDir, 'apps/server/node_modules/@prisma/client');
  const generated = join(repoDir, 'apps/server/node_modules/.prisma/client');
  await mkdir(wrapper, { recursive: true });
  await mkdir(generated, { recursive: true });
  await writeFile(join(wrapper, 'package.json'), JSON.stringify({ name: '@prisma/client', main: './index.cjs' }));
  await writeFile(join(wrapper, 'index.cjs'), 'module.exports = require(".prisma/client/index.cjs");');
  const sqlite = join(server, 'generated/sqlite-client/index.js');
  await writeFile(join(server, 'generated/sqlite-client/package.json'), JSON.stringify({ type: 'commonjs' }));
  const engineBytes = new Uint8Array([0, 255, 128, 0, 10]);
  await writeFile(join(server, 'generated/sqlite-client/engine.bin'), engineBytes, { mode: 0o755 });
  const engineExecuteBits = (await stat(join(server, 'generated/sqlite-client/engine.bin'))).mode & 0o111;
  const source = join(server, 'sources/main.light.ts');
  await writeFile(join(generated, 'index.cjs'), 'exports.schemaMarker = "captured";');
  await writeFile(sqlite, 'exports.schemaMarker = "captured";');
  await writeFile(source, `import { createRequire } from 'node:module';
    export const sourceMarker = 'captured';
    export const defaultMarker = createRequire(import.meta.url)('@prisma/client').schemaMarker;
    export async function sqliteMarker() { return (await import('../generated/sqlite-client/index.js')).schemaMarker; }
  `);
  const sharedSourceInputs = await captureSourceRuntimeSharedInputs({ repoDir, outputDir: fixture.path('shared') });
  await writeFile(join(generated, 'index.cjs'), 'exports.schemaMarker = "regenerated";');
  await writeFile(sqlite, 'exports.schemaMarker = "regenerated";');
  await writeFile(source, 'export const sourceMarker = "regenerated";');
  const native = process.platform === 'linux' ? await installSourceAdmissionFixture(fixture.root) : null;
  const built = await (native?.build ?? buildSourceRuntimeBundle)({ repoDir, outputDir: fixture.path('output'),
    component: 'server', sharedSourceInputs, env: native?.env ?? process.env });
  const loaded = await import(pathToFileURL(built.entrypoint));
  assert.equal(loaded.sourceMarker, 'captured');
  assert.equal(loaded.defaultMarker, loaded.sourceMarker);
  assert.equal(await loaded.sqliteMarker(), loaded.sourceMarker);
  assert.deepEqual([...await readFile(join(built.runtimeDir, 'generated/sqlite-client/engine.bin'))], [...engineBytes]);
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(built.runtimeDir, 'generated/sqlite-client/engine.bin'))).mode & 0o111, engineExecuteBits);
  }
  await writeFile(join(generated, 'index.cjs'), 'exports.schemaMarker = "next-regeneration";');
  await writeFile(sqlite, 'exports.schemaMarker = "next-regeneration";');
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    const loaded = await import(${JSON.stringify(pathToFileURL(built.entrypoint).href)});
    assert.equal(loaded.defaultMarker, loaded.sourceMarker);
    assert.equal(await loaded.sqliteMarker(), loaded.sourceMarker);
  `]);
});

async function prepareServerFixtureBuild(fixture, repoDir) {
  await symlink(dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), join(repoDir, 'apps/server/node_modules/esbuild'),
    process.platform === 'win32' ? 'junction' : 'dir');
  const native = process.platform === 'linux' ? await installSourceAdmissionFixture(fixture.root) : null;
  const stackBaseDir = fixture.path('stacks/producer');
  const options = { repoDir, stackBaseDir, component: 'server',
    env: { ...native?.env, HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'producer' } };
  const build = (overrides = {}) => (native?.build ?? buildSourceRuntimeBundle)({ ...options, ...overrides });
  return { stackBaseDir, build };
}

async function buildServerWithLazyPackage(t) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-server-lazy-package-', registerCleanup: false });
  t.after(async () => { await setBundleReadOnly(fixture.root, false); await fixture.cleanup(); });
  const repoDir = fixture.path('producer-checkout');
  const server = join(repoDir, 'apps/server');
  const dependency = join(server, 'node_modules/lazy-server-package');
  const nested = join(dependency, 'node_modules/nested-server-package');
  // The installed wrapper can resolve its sibling from a projected generation
  // rather than from apps/server/node_modules.
  const generation = join(repoDir, '.install/node_modules');
  const prisma = join(generation, '@prisma/client');
  const generated = join(generation, '.prisma/client');
  for (const directory of ['sources', 'scripts', nested, prisma, generated]) {
    await mkdir(resolve(server, directory), { recursive: true });
  }
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
  await writeFile(join(server, 'package.json'), JSON.stringify({
    name: '@happier-dev/server', type: 'module',
    dependencies: { 'lazy-server-package': '1.0.0', '@prisma/client': '1.0.0' },
  }));
  await writeFile(join(server, 'tsconfig.json'), '{}');
  await writeFile(join(server, 'scripts/migrate.sqlite.deploy.ts'), 'export async function runSqliteMigrationDeploy() {}');
  await writeFile(join(server, 'sources/main.light.ts'), `
    import { createRequire } from 'node:module';
    export async function loadPackage() { return (await import('lazy-server-package')).default; }
    export function loadGenerated() { return createRequire(import.meta.url)('@prisma/client'); }
    export function loadBunSqlite() { return import('bun:sqlite'); }
  `);
  await writeFile(join(dependency, 'package.json'), JSON.stringify({
    name: 'lazy-server-package', main: './index.cjs', dependencies: { 'nested-server-package': '1.0.0' },
  }));
  await writeFile(join(dependency, 'index.cjs'), 'module.exports = require("nested-server-package");');
  await writeFile(join(nested, 'package.json'), JSON.stringify({ name: 'nested-server-package', main: './index.cjs' }));
  await writeFile(join(nested, 'index.cjs'), 'module.exports = "lazy package loaded";');
  await writeFile(join(prisma, 'package.json'), JSON.stringify({ name: '@prisma/client', main: './index.cjs' }));
  await writeFile(join(prisma, 'index.cjs'), 'module.exports = require(".prisma/client/index.cjs");');
  await writeFile(join(generated, 'package.json'), JSON.stringify({ name: 'generated-prisma-client', main: './index.cjs' }));
  await writeFile(join(generated, 'index.cjs'), 'module.exports = "generated client loaded";');
  await symlink(generation, join(repoDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const { stackBaseDir, build } = await prepareServerFixtureBuild(fixture, repoDir);
  const bundle = await build();
  const loadPackage = async built => JSON.parse((await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
    const runtime = await import(${JSON.stringify(pathToFileURL(built.entrypoint).href)});
    console.log(JSON.stringify([await runtime.loadPackage(), runtime.loadGenerated()]));
  `])).stdout);
  return { repoDir, stackBaseDir, build, bundle, loadPackage };
}

test('a published Server can load a lazy package after its producer checkout is removed', async t => {
  const { repoDir, bundle, loadPackage } = await buildServerWithLazyPackage(t);
  assert.deepEqual(await loadPackage(bundle), ['lazy package loaded', 'generated client loaded']);
  await rm(repoDir, { recursive: true });
  assert.deepEqual(await loadPackage(bundle), ['lazy package loaded', 'generated client loaded']);
});

// 2026-12-23: each client below loads its own copy of the Prisma runtime. That
// runtime's package was only reachable from inside the captured @prisma/client,
// so a new Home stopped at its first migration.
test('a published Server loads its generated Prisma clients after its producer checkout is removed', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-server-prisma-clients-', registerCleanup: false });
  t.after(async () => { await setBundleReadOnly(fixture.root, false); await fixture.cleanup(); });
  const repoDir = fixture.path('producer-checkout');
  const server = join(repoDir, 'apps/server');
  const fromServer = createRequire(new URL('../../../server/package.json', import.meta.url));
  const installedClient = dirname(fromServer.resolve('@prisma/client/package.json'));
  const installedRuntime = join(dirname(createRequire(join(installedClient, 'package.json'))
    .resolve('@prisma/client-runtime-utils')), '..');
  for (const directory of ['sources', 'scripts', 'prisma', 'node_modules/@prisma']) {
    await mkdir(join(server, directory), { recursive: true });
  }
  for (const [name, source] of [['client', installedClient], ['client-runtime-utils', installedRuntime]]) {
    await cp(await realpath(source), join(server, 'node_modules/@prisma', name), { recursive: true });
  }
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
  await writeFile(join(server, 'package.json'), JSON.stringify({
    name: '@happier-dev/server', type: 'module', dependencies: { '@prisma/client': '*' },
  }));
  await writeFile(join(server, 'tsconfig.json'), '{}');
  await writeFile(join(server, 'scripts/migrate.sqlite.deploy.ts'), 'export async function runSqliteMigrationDeploy() {}');
  const prismaCli = join(dirname(fromServer.resolve('prisma/package.json')), 'build/index.js');
  for (const [client, provider] of [['default', 'postgresql'], ['sqlite', 'sqlite'], ['mysql', 'mysql']]) {
    const schema = join(server, `prisma/${client}.prisma`);
    await writeFile(schema, `generator client {
      provider = "prisma-client-js"
      output = "../generated/${client}-client"
    }
    datasource db {
      provider = "${provider}"
    }
    model Machine {
      id String @id
    }`);
    await promisify(execFile)(process.execPath, [prismaCli, 'generate', '--schema', schema], { cwd: server });
  }
  await writeFile(join(server, 'sources/main.light.ts'), `
    import { createRequire } from 'node:module';
    export async function loadClients() {
      const clients = [
        createRequire(import.meta.url)('@prisma/client'),
        await import('../generated/sqlite-client/index.js'),
        await import('../generated/mysql-client/index.js'),
      ];
      return clients.map(client => client.Prisma.ModelName.Machine);
    }
  `);
  const { build } = await prepareServerFixtureBuild(fixture, repoDir);
  const bundle = await build();
  await rm(repoDir, { recursive: true });
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
    const runtime = await import(${JSON.stringify(pathToFileURL(bundle.entrypoint).href)});
    console.log(JSON.stringify(await runtime.loadClients()));
  `]);
  assert.deepEqual(JSON.parse(stdout), ['Machine', 'Machine', 'Machine']);
});

test('a published Server with a dangling package link is refused and rebuilt', async t => {
  const { stackBaseDir, build, bundle, loadPackage } = await buildServerWithLazyPackage(t);
  assert.equal((await build()).entrypoint, bundle.entrypoint, 'a complete publication is reusable');
  const packageDir = dirname(createRequire(bundle.entrypoint).resolve('lazy-server-package/package.json'));
  const logical = createRequire(bundle.entrypoint).resolve.paths('lazy-server-package')
    .map(root => join(root, 'lazy-server-package'));
  const link = logical.find(path => fs.existsSync(path) && fs.realpathSync(path) === packageDir);
  await chmod(dirname(link), 0o755);
  await rm(link, { recursive: true });
  await symlink(join(dirname(link), 'missing-package'), link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(build({ reuseSelected: true }), { code: 'source_bundle_unavailable' });
  const metadata = await readSourceRuntimeCompletionMetadata({ stackBaseDir, component: 'server', identity: bundle.identity });
  assert.equal(metadata?.sourceCapture?.inputIdentity, bundle.sourceCapture.inputIdentity);
  const replacement = await build();
  assert.notEqual(replacement.entrypoint, bundle.entrypoint);
  assert.deepEqual(await loadPackage(replacement), ['lazy package loaded', 'generated client loaded']);
});

test('shared source capture bundles component imports from the same capture before a new Protocol file', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-shared-membership-' });
  const repoDir = fixture.path('repo');
  await mkdir(repoDir);
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*', 'packages/*'] }));
  for (const [directory, name, dependencies] of [
    ['apps/cli', '@happier-dev/cli', { '@happier-dev/plugin-sdk': 'workspace:*' }],
    ['apps/server', '@happier-dev/server', { '@happier-dev/plugin-sdk': 'workspace:*' }],
    ['packages/plugin-sdk', '@happier-dev/plugin-sdk', { '@happier-dev/protocol': 'workspace:*' }],
    ['packages/protocol', '@happier-dev/protocol', {}],
  ]) {
    await mkdir(join(repoDir, directory, 'src'), { recursive: true });
    await writeFile(join(repoDir, directory, 'package.json'), JSON.stringify({ name, type: 'module', dependencies }));
  }
  await mkdir(join(repoDir, 'apps/server/sources'));
  for (const entry of ['apps/cli/src/index.ts', 'apps/server/sources/main.light.ts']) {
    await writeFile(join(repoDir, entry), 'export { version } from "../../../packages/plugin-sdk/src/bridge";');
  }
  await writeFile(join(repoDir, 'packages/protocol/src/shared.ts'), 'export const version = "shared-capture";');
  const bridge = join(repoDir, 'packages/plugin-sdk/src/bridge.ts');
  await writeFile(bridge, 'export { version } from "../../protocol/src/shared";');
  const sharedSourceInputs = await captureSourceRuntimeSharedInputs({ repoDir, outputDir: fixture.path('shared') });
  // The later consumer capture models a producer that waited for admission.
  await writeFile(join(repoDir, 'packages/protocol/src/added.ts'), 'export const version = "later-capture";');
  await writeFile(bridge, 'export { version } from "../../protocol/src/added";');
  const esbuild = createRequire(import.meta.url)('esbuild');
  t.after(() => esbuild.stop());
  for (const component of ['server', 'daemon']) {
    const captured = await captureSourceWebBuildInputs({ repoDir, component,
      outputDir: fixture.path(component), sharedSourceInputs });
    const entry = component === 'daemon' ? 'apps/cli/src/index.ts' : 'apps/server/sources/main.light.ts';
    const output = fixture.path(`${component}.mjs`);
    await esbuild.build({ entryPoints: [join(captured.repoDir, entry)], outfile: output,
      bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
    assert.equal((await import(pathToFileURL(output))).version, 'shared-capture');
    assert.equal(captured.files.includes('packages/protocol/src/added.ts'), false);
  }
  const fresh = await captureSourceRuntimeSharedInputs({ repoDir, outputDir: fixture.path('next-shared') });
  const next = await captureSourceWebBuildInputs({ repoDir, component: 'daemon', outputDir: fixture.path('next'),
    sharedSourceInputs: fresh });
  assert.equal(await readFile(join(next.repoDir, 'packages/protocol/src/added.ts'), 'utf8'),
    'export const version = "later-capture";');
});

test('daemon source capture derives complete manifests through an alias while the published set is absent', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-capture-alias-' });
  const parent = fixture.path('physical');
  await mkdir(parent);
  const alias = fixture.path('alias');
  await symlink(parent, alias, process.platform === 'win32' ? 'junction' : 'dir');
  // macOS /var/folders aliases /private/var/folders. Exercise the real capture
  // and generator through that filesystem relationship on every platform.
  const repoDir = fileURLToPath(new URL('../../../../', import.meta.url));
  const publishedSet = resolve(repoDir, 'apps/cli/assets/bundled-plugin-manifests');
  const readdirSync = fs.readdirSync;
  // A remote mirror can expose no published files during a rename transition.
  // Model that OS listing boundary; keep inventory, capture and derivation real.
  t.mock.method(fs, 'readdirSync', (path, ...args) => resolve(String(path)) === publishedSet
    ? [] : readdirSync(path, ...args));
  syncBuiltinESMExports();
  let captured;
  try {
    captured = await captureSourceWebBuildInputs({ repoDir,
      outputDir: join(alias, 'workspace'), component: 'daemon' });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(captured.files.some(path => path.startsWith('apps/cli/assets/bundled-plugin-manifests/')), false);
  const output = fixture.path('projections');
  await promisify(execFile)(process.execPath, sourceBuildNodeArgs({
    repoDir: captured.repoDir,
    scriptPath: join(captured.repoDir, 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts'),
    args: ['--daemon-projections', '--daemon-output-root', output],
  }), { cwd: captured.repoDir });
  const locatorPath = join(output, 'apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts');
  await access(locatorPath);
  const { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS: locators } = await import(pathToFileURL(locatorPath));
  assert.ok(locators.length > 0);
  for (const locator of locators) {
    const manifest = JSON.parse(await readFile(join(output, 'apps/cli', locator.manifestRelativePath), 'utf8'));
    assert.equal(manifest.id, locator.pluginId);
  }
});

test('revision capture takes committed bytes plus only the declared overlay, never other checkout edits', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-revision-capture-' });
  const repoDir = fixture.path('repo');
  await mkdir(repoDir);
  const gitIn = (...args) => promisify(execFile)('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  await gitIn('init', '--quiet');
  await writeFile(join(repoDir, '.gitignore'), 'generated/\n');
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*', 'packages/*'] }));
  for (const [directory, name, dependencies] of [
    ['apps/cli', '@happier-dev/cli', { '@happier-dev/protocol': 'workspace:*' }],
    ['apps/server', '@happier-dev/server', { '@happier-dev/protocol': 'workspace:*' }],
    ['packages/protocol', '@happier-dev/protocol', {}],
  ]) {
    await mkdir(join(repoDir, directory, 'src'), { recursive: true });
    await writeFile(join(repoDir, directory, 'package.json'), JSON.stringify({ name, type: 'module', dependencies }));
  }
  await mkdir(join(repoDir, 'apps/server/sources'));
  const committed = {
    'apps/cli/src/index.ts': 'export { version } from "../../../packages/protocol/src/shared";',
    'apps/server/sources/main.light.ts': 'export { version } from "../../../packages/protocol/src/shared";',
    'packages/protocol/src/shared.ts': 'export const version = "committed";',
    'packages/protocol/src/kept.ts': 'export const kept = "committed";',
    'packages/protocol/src/late-edit.ts': 'export const late = "committed";',
    'packages/protocol/src/late-delete.ts': 'export const deleted = "committed";',
    'apps/cli/assets/bundled-plugin-manifests/example.json': '{"version":"committed"}',
  };
  for (const [path, text] of Object.entries(committed)) {
    await mkdir(dirname(join(repoDir, path)), { recursive: true });
    await writeFile(join(repoDir, path), text);
  }
  await gitIn('add', '-A');
  await gitIn('commit', '--quiet', '-m', 'rev');
  // Another lane's half edits in the shared checkout: a modified, an untracked and a deleted source.
  await writeFile(join(repoDir, 'packages/protocol/src/shared.ts'), 'export const version = "other-lane";');
  await writeFile(join(repoDir, 'packages/protocol/src/other-lane.ts'), 'export const other = "other-lane";');
  await rm(join(repoDir, 'packages/protocol/src/kept.ts'));
  // This Stack's own declared edit, and an ignored file no producer declares.
  const overlayPath = 'apps/server/sources/main.light.ts';
  const overlayText = 'export const version = "my-overlay";';
  await writeFile(join(repoDir, overlayPath), overlayText);
  await mkdir(join(repoDir, 'packages/protocol/src/generated'));
  await writeFile(join(repoDir, 'packages/protocol/src/generated/out.ts'), 'export const generated = true;');
  // Another lane's new, untracked workspace package, already wired into the checkout's CLI manifest.
  await mkdir(join(repoDir, 'packages/other-lane-pkg/src'), { recursive: true });
  await writeFile(join(repoDir, 'packages/other-lane-pkg/package.json'), JSON.stringify({ name: '@happier-dev/other-lane-pkg', type: 'module' }));
  await writeFile(join(repoDir, 'packages/other-lane-pkg/src/index.ts'), 'export const other = true;');
  await writeFile(join(repoDir, 'apps/cli/package.json'), JSON.stringify({ name: '@happier-dev/cli', type: 'module',
    dependencies: { '@happier-dev/protocol': 'workspace:*', '@happier-dev/other-lane-pkg': 'workspace:*' } }));
  const addedOverlay = 'packages/protocol/src/selected-new.ts';
  const addedOverlayText = 'export const selected = true;';
  await writeFile(join(repoDir, addedOverlay), addedOverlayText);
  const revision = await resolveSourceRevision({ repoDir, overlay: [overlayPath, addedOverlay], outputDir: fixture.path('revisions') });
  await rm(join(repoDir, addedOverlay));
  // These paths were clean when described, then changed before either host captured.
  await writeFile(join(repoDir, 'packages/protocol/src/late-edit.ts'), 'export const late = "other-lane";');
  await rm(join(repoDir, 'packages/protocol/src/late-delete.ts'));
  await writeFile(join(repoDir, 'apps/cli/assets/bundled-plugin-manifests/example.json'), '{"version":"other-lane"}');
  const shared = await captureSourceRuntimeSharedInputs({ repoDir, outputDir: fixture.path('shared'), revision });
  const expected = { ...committed, [overlayPath]: overlayText, [addedOverlay]: addedOverlayText, 'packages/protocol/src/other-lane.ts': null,
    'packages/protocol/src/generated/out.ts': null };
  for (const component of ['server', 'daemon']) {
    const captured = await captureSourceWebBuildInputs({ repoDir, component, outputDir: fixture.path(component), sharedSourceInputs: shared });
    const leaks = [];
    for (const [path, text] of Object.entries(expected)) {
      if (path === (component === 'daemon' ? overlayPath : 'apps/cli/src/index.ts')) continue;
      if (component === 'server' && path.startsWith('apps/cli/assets/')) continue;
      const actual = await readFile(join(captured.repoDir, path), 'utf8').catch(() => null);
      if (actual !== text || captured.files.includes(path) !== (text !== null)) leaks.push(path);
    }
    assert.deepEqual(leaks, [], `${component}: capture must equal the revision plus the declared overlay`);
    assert.equal(captured.revision?.revision, revision.revision);
    assert.equal(captured.revision?.overlayDigest, revision.overlayDigest);
  }
  // Direct captures (including mirror hosts without Git) use the same descriptor.
  const direct = await captureSourceWebBuildInputs({ repoDir, component: 'daemon',
    outputDir: fixture.path('direct'), revision });
  assert.equal(await readFile(join(direct.repoDir, 'packages/protocol/src/late-edit.ts'), 'utf8'),
    committed['packages/protocol/src/late-edit.ts']);
  assert.equal(await stat(join(direct.repoDir, 'packages/other-lane-pkg/package.json')).catch(() => null), null,
    'a workspace the revision does not contain is not part of its capture');
  // A delayed second capture keeps the selected overlay bytes, independent of the moving checkout.
  await writeFile(join(repoDir, overlayPath), 'export const version = "changed-overlay";');
  const later = await captureSourceRuntimeSharedInputs({ repoDir,
    outputDir: fixture.path('overlay-drift'), revision });
  assert.equal(await readFile(join(later.repoDir, overlayPath), 'utf8'), overlayText);
});

// 2026-11-15: a bundle labelled with a clean revision ran clients generated from
// another lane's uncommitted schema (Machine.*Bytes, P2022 on /v1/machines).
test('revision capture derives generated server clients from the revision schema, and reuses matching checkout clients', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-revision-generated-' });
  const repoDir = fixture.path('repo');
  await mkdir(repoDir);
  const gitIn = (...args) => promisify(execFile)('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  await gitIn('init', '--quiet');
  await writeFile(join(repoDir, '.gitignore'), 'node_modules/\napps/server/generated/\n');
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
  await mkdir(join(repoDir, 'apps/server/sources'), { recursive: true });
  await writeFile(join(repoDir, 'apps/server/package.json'), JSON.stringify({ name: '@happier-dev/server', type: 'module' }));
  await writeFile(join(repoDir, 'apps/server/sources/main.light.ts'), 'export const main = true;');
  await installServerGeneratorFixture(repoDir);
  await gitIn('add', '-A');
  await gitIn('commit', '--quiet', '-m', 'rev');
  // Another lane's uncommitted schema edit, generated into the shared checkout.
  await writeServerSchemas(repoDir, FIXTURE_MACHINE_SCHEMA.replace('  id String\n', '  id String\n  metadataBytes Bytes\n'));
  await generateServerClients(repoDir);
  assert.deepEqual((await readGeneratedClientFields(repoDir)).default, ['id', 'metadataBytes']);
  const log = fixture.path('generator.log');
  const env = { ...process.env, HSTACK_TEST_GENERATOR_LOG: log };
  const generatorRuns = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
  const capture = async name => {
    const revision = await resolveSourceRevision({ repoDir, outputDir: fixture.path(`revisions-${name}`) });
    const shared = await captureSourceRuntimeSharedInputs({ repoDir, outputDir: fixture.path(`shared-${name}`), revision, env });
    return await captureSourceWebBuildInputs({ repoDir, component: 'server', outputDir: fixture.path(`server-${name}`), sharedSourceInputs: shared });
  };
  const dirty = await capture('dirty');
  assert.deepEqual(await readGeneratedClientFields(dirty.repoDir), { default: ['id'], sqlite: ['id'], mysql: ['id'] },
    'every generated client matches the revision schema');
  assert.equal(await generatorRuns(), 1, 'the capture regenerates once');
  assert.deepEqual((await readGeneratedClientFields(repoDir)).default, ['id', 'metadataBytes'], 'the checkout keeps its own clients');
  // Warm path: checkout clients generated from the revision's schema are reused, never regenerated.
  await writeServerSchemas(repoDir, FIXTURE_MACHINE_SCHEMA);
  await generateServerClients(repoDir);
  const clean = await capture('clean');
  assert.deepEqual(await readGeneratedClientFields(clean.repoDir), { default: ['id'], sqlite: ['id'], mysql: ['id'] });
  assert.equal(await generatorRuns(), 1, 'matching checkout clients add no generation');
});

// Same class as the Prisma clients: protocol's embedded feature-policy module is
// generated from tracked .github/feature-policy files and git-ignored.
test('revision capture derives the embedded feature-policy module from the revision policy files', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-revision-policy-' });
  const repoDir = fixture.path('repo');
  await mkdir(repoDir);
  const gitIn = (...args) => promisify(execFile)('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  await gitIn('init', '--quiet');
  const generated = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';
  await writeFile(join(repoDir, '.gitignore'), `node_modules/\n${generated}\n`);
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*', 'packages/*'] }));
  for (const [directory, name, dependencies] of [['apps/server', '@happier-dev/server', { '@happier-dev/protocol': 'workspace:*' }],
    ['apps/cli', '@happier-dev/cli', { '@happier-dev/protocol': 'workspace:*' }],
    ['packages/protocol', '@happier-dev/protocol', {}]]) {
    await mkdir(join(repoDir, directory), { recursive: true });
    await writeFile(join(repoDir, directory, 'package.json'), JSON.stringify({ name, type: 'module', dependencies }));
  }
  await mkdir(join(repoDir, 'apps/server/sources'), { recursive: true });
  await writeFile(join(repoDir, 'apps/server/sources/main.light.ts'), 'export { EMBEDDED_FEATURE_BUILD_POLICY_RAW } from "../../../packages/protocol/src/features/embeddedFeaturePolicies.generated";');
  // The real generator, as committed at the revision.
  const generator = 'packages/protocol/scripts/generate-embedded-feature-policies.mjs';
  await mkdir(join(repoDir, 'packages/protocol/scripts'), { recursive: true });
  await writeFile(join(repoDir, generator), await readFile(fileURLToPath(new URL(`../../../../${generator}`, import.meta.url))));
  const policy = allow => JSON.stringify({ buildPolicy: { allow, deny: [] } });
  await mkdir(join(repoDir, '.github/feature-policy'), { recursive: true });
  await writeFile(join(repoDir, '.github/feature-policy/preview.json'), policy(['committed.feature']));
  await writeFile(join(repoDir, '.github/feature-policy/production.json'), policy([]));
  await gitIn('add', '-A');
  await gitIn('commit', '--quiet', '-m', 'rev');
  // Another lane's uncommitted policy edit, generated into the shared checkout.
  await writeFile(join(repoDir, '.github/feature-policy/preview.json'), policy(['other-lane.feature']));
  await promisify(execFile)(process.execPath, [join(repoDir, generator)], { env: { ...process.env, HAPPIER_EMBEDDED_POLICY_ENV: '' } });
  assert.match(await readFile(join(repoDir, generated), 'utf8'), /other-lane\.feature/);
  const revision = await resolveSourceRevision({ repoDir, outputDir: fixture.path('revisions') });
  // The fixture packages have no external dependencies. Exercise capture with
  // its selected dependency root, without a nested install admission.
  const exact = { repoDir, revision, dependencyRootDir: repoDir };
  const shared = await captureSourceRuntimeSharedInputs({ ...exact, outputDir: fixture.path('shared') });
  const captured = await captureSourceWebBuildInputs({ repoDir, component: 'server', outputDir: fixture.path('server'), sharedSourceInputs: shared });
  const text = await readFile(join(captured.repoDir, generated), 'utf8');
  assert.match(text, /committed\.feature/);
  assert.doesNotMatch(text, /other-lane/);
  assert.match(await readFile(join(repoDir, generated), 'utf8'), /other-lane\.feature/, 'the checkout keeps its own module');

  await rm(join(repoDir, generated));
  const coldShared = await captureSourceRuntimeSharedInputs({ ...exact, outputDir: fixture.path('cold-shared') });
  for (const component of ['server', 'daemon']) {
    const cold = await captureSourceWebBuildInputs({ repoDir, component, outputDir: fixture.path(`cold-${component}`), sharedSourceInputs: coldShared });
    assert.ok(cold.files.includes(generated), `${component} capture includes the generated policy`);
    assert.match(await readFile(join(cold.repoDir, generated), 'utf8'), /committed\.feature/);
  }
  const direct = await captureSourceWebBuildInputs({ ...exact, component: 'server', outputDir: fixture.path('cold-direct') });
  assert.ok(direct.files.includes(generated));
  assert.match(await readFile(join(direct.repoDir, generated), 'utf8'), /committed\.feature/);
  await assert.rejects(access(join(repoDir, generated)), { code: 'ENOENT' });
});

// Stray ignored files (AppleDouble resource forks, temporary configs) are not
// build inputs: a revision capture and its fingerprint keep only tracked files,
// the declared overlay and the build's declared generated inputs.
test('revision capture drops stray ignored files and keeps declared generated inputs', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-source-revision-strays-' });
  const repoDir = fixture.path('repo');
  await mkdir(repoDir);
  const gitIn = (...args) => promisify(execFile)('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  await gitIn('init', '--quiet');
  await writeFile(join(repoDir, '.gitignore'), 'node_modules/\napps/server/generated/\n._*\n*.tmp.json\n');
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
  await mkdir(join(repoDir, 'apps/server/sources'), { recursive: true });
  await writeFile(join(repoDir, 'apps/server/package.json'), JSON.stringify({ name: '@happier-dev/server', type: 'module' }));
  await writeFile(join(repoDir, 'apps/server/sources/main.light.ts'), 'export const main = true;');
  await installServerGeneratorFixture(repoDir);
  await gitIn('add', '-A');
  await gitIn('commit', '--quiet', '-m', 'rev');
  await generateServerClients(repoDir);
  const capture = async name => {
    const revision = await resolveSourceRevision({ repoDir, outputDir: fixture.path(`revisions-${name}`) });
    const shared = await captureSourceRuntimeSharedInputs({ repoDir, outputDir: fixture.path(`shared-${name}`), revision });
    return await captureSourceWebBuildInputs({ repoDir, component: 'server', outputDir: fixture.path(`server-${name}`), sharedSourceInputs: shared });
  };
  const before = await capture('before');
  const strays = ['apps/server/sources/._main.light.ts', 'apps/server/tsconfig.lane.tmp.json'];
  await writeFile(join(repoDir, strays[0]), Buffer.from([0, 5, 22, 7]));
  await writeFile(join(repoDir, strays[1]), '{}');
  const after = await capture('after');
  assert.deepEqual(strays.filter(path => after.files.includes(path)), [], 'stray ignored files are not captured');
  assert.ok(after.files.includes('apps/server/node_modules/.prisma/client/index.js'), 'declared generated inputs stay');
  assert.ok(after.files.includes('apps/server/generated/sqlite-client/index.js'));
  assert.equal(after.inputIdentity, before.inputIdentity, 'stray ignored files do not change the build identity');
});

test('daemon capture retains the real Iroh Cargo workspace independently of npm shipped files', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-real-cargo-capture-' });
  const repoDir = fixture.path('repo');
  const iroh = join(repoDir, 'packages/iroh-native');
  const actual = fileURLToPath(new URL('../../../../packages/iroh-native/', import.meta.url));
  await mkdir(join(repoDir, 'apps/cli/src'), { recursive: true });
  await mkdir(iroh, { recursive: true });
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*', 'packages/*'] }));
  await writeFile(join(repoDir, 'apps/cli/package.json'), JSON.stringify({ name: '@happier-dev/cli',
    dependencies: { '@happier-dev/iroh-native': 'workspace:*' } }));
  await writeFile(join(repoDir, 'apps/cli/src/index.ts'), 'export {};');
  const manifest = JSON.parse(await readFile(join(actual, 'package.json'), 'utf8'));
  // Cargo owns its build closure; npm publication membership must not be a
  // second, manually synchronized declaration of the workspace's crates.
  await writeFile(join(iroh, 'package.json'), JSON.stringify({ ...manifest,
    files: manifest.files.filter(path => path !== 'rust/happier-session-holder') }));
  await cp(join(actual, 'rust'), join(iroh, 'rust'), { recursive: true,
    filter: path => !path.split(/[/\\]/).includes('target') });
  const captured = await captureSourceWebBuildInputs({ repoDir, component: 'daemon', outputDir: fixture.path('guest-workspace') });
  const rust = join(captured.repoDir, 'packages/iroh-native/rust');
  // Cargo itself resolves the REAL workspace members and their local targets.
  // No network, compiler, dependency resolution or fake Cargo layout is involved.
  const { stdout } = await promisify(execFile)('cargo', ['metadata', '--offline', '--no-deps', '--format-version=1',
    '--manifest-path', join(rust, 'Cargo.toml')], { env: { ...process.env, CARGO_TARGET_DIR: fixture.path('cargo-target') } });
  const metadata = JSON.parse(stdout);
  assert.ok(metadata.workspace_members.length > 0);
  for (const pkg of metadata.packages) {
    assert.equal(await readFile(pkg.manifest_path, 'utf8'), await readFile(join(actual, 'rust',
      ...pkg.manifest_path.slice(rust.length + 1).split(/[/\\]/)), 'utf8'));
    for (const target of pkg.targets) await access(target.src_path);
  }
  assert.equal(captured.files.some(path => path.includes('/target/')), false);
  const added = join(iroh, 'rust/capture-added-member');
  await mkdir(join(added, 'src'), { recursive: true });
  await writeFile(join(added, 'Cargo.toml'), '[package]\nname = "capture-added-member"\nversion = "0.1.0"\nedition = "2021"\n');
  await writeFile(join(added, 'src/lib.rs'), 'pub const CAPTURED: bool = true;');
  const workspaceManifest = join(iroh, 'rust/Cargo.toml');
  await writeFile(workspaceManifest, (await readFile(workspaceManifest, 'utf8')).replace('members = [', 'members = ["capture-added-member", '));
  const next = await captureSourceWebBuildInputs({ repoDir, component: 'daemon', outputDir: fixture.path('next-guest-workspace') });
  const nextMetadata = JSON.parse((await promisify(execFile)('cargo', ['metadata', '--offline', '--no-deps', '--format-version=1',
    '--manifest-path', join(next.repoDir, 'packages/iroh-native/rust/Cargo.toml')],
  { env: { ...process.env, CARGO_TARGET_DIR: fixture.path('cargo-target') } })).stdout);
  assert.ok(nextMetadata.packages.some(pkg => pkg.name === 'capture-added-member'));
  assert.equal(await readFile(join(next.repoDir, 'packages/iroh-native/rust/capture-added-member/src/lib.rs'), 'utf8'),
    'pub const CAPTURED: bool = true;', 'new Cargo members enter the capture without an npm files edit');
});
