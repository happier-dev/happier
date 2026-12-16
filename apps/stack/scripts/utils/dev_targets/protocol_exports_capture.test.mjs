// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { buildNativeAdmissionFixtureEnv } from '../../testkit/core/native_admission_fixture.mjs';

test('Protocol authoring publishes exports and strict consumers verify without repair', {
  skip: process.platform === 'win32',
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'protocol-exports-capture-' });
  const packageRoot = fixture.path('packages/protocol');
  await mkdir(join(packageRoot, 'src'), { recursive: true });
  await mkdir(join(packageRoot, 'scripts'));
  const manifestPath = join(packageRoot, 'package.json');
  const original = JSON.stringify({ name: '@happier-dev/protocol', exports: {} });
  await writeFile(manifestPath, original);
  await writeFile(join(packageRoot, 'tsconfig.json'), JSON.stringify({ include: ['src/**/*.ts'] }));
  await writeFile(join(packageRoot, 'export-aliases.json'), '{}');
  await writeFile(join(packageRoot, 'src/added.ts'), 'export const value = 1;');
  // Keep the real generator's module closure: copying only its entrypoint
  // strands its TypeScript and workspace imports outside their owning package.
  const generator = new URL('../../../../../packages/protocol/scripts/generate-exports.mjs', import.meta.url).href;
  await writeFile(join(packageRoot, 'scripts/generate-exports.mjs'),
    `export { prepareProtocolExports } from ${JSON.stringify(generator)};`);
  await assert.rejects(stat(fixture.path('node_modules')), { code: 'ENOENT' });
  const projection = fileURLToPath(new URL('./native_execution_projection.mjs', import.meta.url));
  const prepare = (context = {}, ...args) => spawnSync(process.execPath,
    [projection, '--prepare-protocol-exports', fixture.root, ...args], {
      env: { ...buildNativeAdmissionFixtureEnv(), CI: '', npm_lifecycle_event: '',
        HAPPIER_DEV_TARGET_EXECUTION: '', ...context }, encoding: 'utf8',
    });
  let result = prepare();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(await readFile(manifestPath, 'utf8')).exports['./*'].default, './dist/*.js');
  const marker = new Date('2020-01-01T00:00:00Z');
  await utimes(manifestPath, marker, marker);
  result = prepare();
  assert.equal(result.status, 0, result.stderr);
  assert.equal((await stat(manifestPath)).mtimeMs, marker.getTime(), 'unchanged preparation publishes no manifest');
  await writeFile(manifestPath, original);
  for (const context of [{ CI: 'true' }, { npm_lifecycle_event: 'prepack' }, { HAPPIER_DEV_TARGET_EXECUTION: '1' }, {}]) {
    const args = Object.keys(context).length ? [] : ['--artifact'];
    const strict = prepare(context, ...args);
    assert.notEqual(strict.status, 0);
    assert.match(strict.stderr, /Protocol exports are stale/);
    assert.equal(await readFile(manifestPath, 'utf8'), original);
  }
});

test('warm Protocol capture follows a dependency export change from both the SDK and the host', async t => {
  const { deriveHostProvidedProtocolModules, HOST_PROVIDED_SUBPATHS_FILE } = await import('../../../../../packages/protocol/scripts/hostProvidedModules.mjs');
  const fixture = await createTempFixture(t, { prefix: 'protocol-resolution-' });
  const packageRoot = fixture.path('packages/protocol');
  const sdk = fixture.path('packages/plugin-sdk');
  const sdkDependency = fixture.path('node_modules/@happier-dev/sdk-contracts');
  const hostDependency = fixture.path('node_modules/@happier-dev/host-contracts');
  for (const root of [packageRoot, sdk, sdkDependency, hostDependency]) {
    await mkdir(join(root, 'src'), { recursive: true });
  }
  await writeFile(join(sdk, 'package.json'), JSON.stringify({ exports: { '.': './src/index.ts' } }));
  await writeFile(join(sdk, 'src/index.ts'), "export * from '@happier-dev/sdk-contracts';");
  await writeFile(join(packageRoot, 'src/consumer.ts'), "export * from '@happier-dev/host-contracts';");
  const select = (root, name) => writeFile(join(root, 'package.json'),
    JSON.stringify({ exports: { '.': { 'happier-source': './src/' + name + '.ts' } } }));
  for (const dependency of [sdkDependency, hostDependency]) {
    await writeFile(join(dependency, 'src/valid.ts'), 'export const value = 1;');
    await select(dependency, 'valid');
  }
  await writeFile(join(sdkDependency, 'src/invalid.ts'), "export * from '@happier-dev/protocol/missing';");
  await writeFile(join(hostDependency, 'src/native.ts'), "export * from 'node:fs';");
  const capture = () => deriveHostProvidedProtocolModules({ packageRoot, publicSources: new Set(['consumer']), exports: {} });
  await capture();
  await select(sdkDependency, 'invalid');
  await assert.rejects(capture(), /@happier-dev\/protocol\/missing/);
  await select(sdkDependency, 'valid');
  const restored = await capture();
  const subpaths = restored.files.find(file => file.path === join(packageRoot, HOST_PROVIDED_SUBPATHS_FILE));
  await mkdir(join(packageRoot, 'src/plugins/ui'), { recursive: true });
  await writeFile(subpaths.path, subpaths.next);
  await select(hostDependency, 'native');
  await assert.rejects(capture(), /@happier-dev\/protocol\/consumer/);
});
