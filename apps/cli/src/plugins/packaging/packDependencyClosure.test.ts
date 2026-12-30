import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createTestNpmTarball, sriSha512 } from '../distribution/testkit/npmTarball';
import * as tar from 'tar';
import { createDaemonArchivePluginChangePreparer } from '../daemon/archiveChangePreparer';
import { createDaemonPluginChangeService } from '../daemon/changeService';
import { prepareInstallationOnly } from '../daemon/installationPreparation.testkit';
import { createPluginReloadController } from '../runtime/reload/controller';
import { createDaemonPluginRegistryRuntimeLifecycle } from '../runtime/reload/registryRuntimeLifecycle';
import { resolveExecutablePluginRuntimeRegistry } from '../runtime/resolveExecutablePluginRuntimeRegistry';
import { createPluginRegistryStateStore } from '../store/registry/currentState';
import { packLocalPlugin } from './pack';
import { selectDeferredOptionalDependency } from '../distribution/npm/deferredOptionalDependencies';

const execFileAsync = promisify(execFile);

// Registry distribution is the boundary: dependency installation, source
// evaluation, bundling and archive admission all run through production owners.
async function createRegistry() {
  const packages = [
    { name: '@happier-dev/plugin-sdk', bin: { 'happier-plugin-build-ui': './build-ui.js' }, dependencies: { '@noble/hashes': '0.0.0' },
      exports: { '.': './index.js' }, files: {
        'build-ui.js': '// This fixture declares no UI artifacts.\n',
        'index.js': "import { sha256 } from '@noble/hashes/sha2.js'; import { bytesToHex } from '@noble/hashes/utils.js'; export const marker = bytesToHex(sha256());",
      } },
    { name: '@happier-dev/triage-protocol', dependencies: { '@happier-dev/channels-protocol': '0.0.0' },
      exports: { './ci/v1': './index.js' }, files: {
        'index.js': "export { marker } from '@happier-dev/channels-protocol/v1';",
      } },
    { name: '@happier-dev/channels-protocol', dependencies: {},
      exports: { './v1': './index.js' }, files: { 'index.js': "export const marker = 'channels-transitive';" } },
    { name: '@noble/hashes', dependencies: {},
      exports: { './sha2.js': './sha2.js', './utils.js': './utils.js' }, files: {
        'sha2.js': "export const sha256 = () => 'sha2-transitive';",
        'utils.js': "export const bytesToHex = value => 'utils:' + value;",
      } },
  ];
  const tarballs = new Map<string, Buffer>();
  for (const pkg of packages) {
    tarballs.set(pkg.name, await createTestNpmTarball([
      { name: 'package/package.json', body: JSON.stringify({
        name: pkg.name, version: '0.0.0', type: 'module', exports: pkg.exports, dependencies: pkg.dependencies, bin: pkg.bin,
      }) },
      ...Object.entries(pkg.files).map(([name, body]) => ({ name: `package/${name}`, body })),
    ]));
  }
  let origin = '';
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '');
    const isTarball = path.startsWith('/tarballs/');
    const name = path.slice(isTarball ? '/tarballs/'.length : 1);
    const bytes = tarballs.get(name);
    if (!bytes) { response.writeHead(404).end(); return; }
    if (isTarball) { response.end(bytes); return; }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ name, 'dist-tags': { latest: '0.0.0' }, versions: {
      '0.0.0': { ...packages.find(pkg => pkg.name === name), version: '0.0.0',
        dist: { tarball: `${origin}/tarballs/${encodeURIComponent(name)}`, integrity: sriSha512(bytes) } },
    } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}

async function writeAuthorPackage(root: string): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'happier-plugin-pack-closure-fixture', version: '1.0.0', type: 'module',
    keywords: ['happier-plugin'], happier: { manifest: '.happier-plugin/plugin.json' },
    files: ['index.ts'], dependencies: { '@happier-dev/plugin-sdk': '0.0.0', '@happier-dev/triage-protocol': '0.0.0' },
  }));
  await writeFile(join(root, 'index.ts'), [
    'export const manifest = {',
    "  schemaVersion: 2, id: 'acme.pack-closure', version: '1.0.0', displayName: 'Pack closure',",
    "  engines: { happier: '>=0.0.0' }, runtime: { apiVersion: 1 },",
    "  entrypoints: { daemon: './dist/index.js' }, hostAccess: { required: [], optional: [] }, contributes: {},",
    '};',
    'export function activate() {}',
    "import { marker as sdkMarker } from '@happier-dev/plugin-sdk';",
    "import { marker as triageMarker } from '@happier-dev/triage-protocol/ci/v1';",
    'export function dependencyProbe() { return { sdkMarker, triageMarker }; }',
  ].join('\n'));
}

describe('plugin pack dependency closure', () => {
  it('packs SDK and triage-protocol transitive dependencies into an executable archive', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'happier-transitive-pack-'));
    const root = join(parent, 'plugin');
    const archivePath = join(parent, 'closure.tgz');
    const registry = await createRegistry();
    try {
      await writeAuthorPackage(root);
      await writeFile(join(root, '.npmrc'), `registry=${registry.origin}\n`);
      const result = await packLocalPlugin({ locator: root, outPath: archivePath, sdkRegistryOrigin: registry.origin });
      expect(result, result.ok ? '' : JSON.stringify(result.diagnostics)).toMatchObject({ ok: true });
      if (!result.ok) return;
      const extractedRoot = join(parent, 'extracted');
      await mkdir(extractedRoot);
      await tar.x({ file: archivePath, cwd: extractedRoot });
      const runtimePath = join(extractedRoot, 'package', result.manifest.entrypoints!.daemon!);
      const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e',
        `const runtime = await import(${JSON.stringify(pathToFileURL(runtimePath).href)}); console.log(JSON.stringify(runtime.dependencyProbe()));`,
      ], { env: { ...process.env, NODE_OPTIONS: '' } });
      expect(JSON.parse(stdout)).toEqual({
        sdkMarker: 'utils:sha2-transitive',
        triageMarker: 'channels-transitive',
      });
    } finally {
      await registry.close();
      await rm(parent, { recursive: true, force: true });
    }
  }, 120_000);

  it('installs only this Machine’s DuckDB binding and opens the database from the adopted archive', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'happier-native-pack-'));
    const root = join(parent, 'author');
    const happyHomeDir = join(parent, 'home');
    const archivePath = join(parent, 'native.tgz');
    const databasePath = join(parent, 'disposable.duckdb');
    const registry = await createRegistry();
    const reloadController = createPluginReloadController({ happyHomeDir });
    const runtimeLifecycle = createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir, reloadController });
    const stateStore = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({ happyHomeDir, runtimeLifecycle })),
    });

    try {
      await mkdir(root);
      const duckDbPackage = JSON.parse(await readFile(new URL(
        '../../../../../packages/plugins/database-duckdb/package.json', import.meta.url,
      ), 'utf8'));
      const dependencies = duckDbPackage.happier.deferredOptionalDependencies;
      await writeFile(join(root, 'package.json'), JSON.stringify({
        name: 'happier-plugin-pack-native-fixture', version: '1.0.0', type: 'module',
        bundleDependencies: ['@duckdb/node-api'],
        keywords: ['happier-plugin'], happier: {
          manifest: '.happier-plugin/plugin.json', deferredOptionalDependencies: dependencies,
        },
        files: ['index.ts'],
        dependencies: { '@happier-dev/plugin-sdk': '0.0.0', '@duckdb/node-api': '2.0.1-r.1' },
      }));
      await writeFile(join(root, '.npmrc'), '@happier-dev:registry=' + registry.origin + '\n@noble:registry=' + registry.origin + '\n');
      await writeFile(join(root, 'index.ts'), [
        'export const manifest = {',
        "  schemaVersion: 2, id: 'acme.pack-native', version: '1.0.0', displayName: 'Pack native',",
        "  engines: { happier: '>=0.0.0' }, runtime: { apiVersion: 1 },",
        "  entrypoints: { daemon: './dist/index.js' }, hostAccess: { required: [], optional: [] },",
        "  contributes: { actions: [{ id: 'open', title: 'Open DuckDB', scopes: ['global'],",
        "    surfaces: ['cli'], execution: { target: 'daemon' }, dangerLevel: 'safe',",
        "    inputSchema: { type: 'object', required: ['path'], properties: { path: { type: 'string' } },",
        "      additionalProperties: false } }] },",
        '};',
        'export function activate(api) {',
        "  api.actions.register('open', async ({ path }) => {",
        "    const native = await import('@duckdb/node-api');",
        '    const database = await native.DuckDBInstance.create(path);',
        '    try {',
        '      const connection = await database.connect();',
        '      try {',
        '        await connection.run("CREATE TABLE sample AS SELECT 9007199254740993 AS value");',
        '        const result = await connection.runAndReadAll("SELECT value FROM sample");',
        '        return { version: native.version(), value: String(result.getRows()[0][0]) };',
        '      } finally { connection.closeSync(); }',
        '    } finally { database.closeSync(); }',
        '  });',
        '}',
      ].join('\n'));

      const packed = await packLocalPlugin({ locator: root, outPath: archivePath, sdkRegistryOrigin: registry.origin });
      expect(packed, packed.ok ? '' : JSON.stringify(packed.diagnostics)).toMatchObject({ ok: true });
      if (!packed.ok) throw new Error('Expected the native author fixture to pack');
      const packedFiles: string[] = [];
      await tar.t({ file: packed.archivePath, onReadEntry: entry => { packedFiles.push(entry.path); } });
      expect(packedFiles.filter(path => path.endsWith('/duckdb.node'))).toEqual([]);
      await rm(root, { recursive: true, force: true });
      await stateStore.initialize();
      const initial = await reloadController.acquireRuntimeRegistry({
        resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ happyHomeDir }),
      });
      await initial.release();
      const requested = await service.requestPluginChange({
        kind: 'installArchive', locator: packed.archivePath, expectedIntegrity: packed.archiveIntegrity,
      });
      expect(requested).toMatchObject({ kind: 'reviewRequired', reviewKind: 'installation' });
      if (requested.kind !== 'reviewRequired') throw new Error('Expected install review');
      await expect(service.decidePluginChange({
        pendingChangeId: requested.pendingChangeId, decision: 'installAndTrust',
      })).resolves.toMatchObject({ kind: 'committed', pluginId: 'acme.pack-native' });
      const installedRoot = (await stateStore.read()).plugins['acme.pack-native']?.install.installedPath;
      if (!installedRoot) throw new Error('Expected the adopted plugin generation');
      const installedBindings = (await readdir(join(installedRoot, 'node_modules', '@duckdb')))
        .filter(name => name.startsWith('node-bindings-'));
      expect(installedBindings).toHaveLength(1);
      expect(installedBindings[0]).toMatch(new RegExp(`^node-bindings-${process.platform}-${process.arch}(?:-musl)?$`));
      const installed = await reloadController.acquireRuntimeRegistry();
      try {
        await expect(installed.registry.targetActionInvocations?.invoke({
          pluginId: 'acme.pack-native', localId: 'open', input: { path: databasePath }, surface: 'cli',
        })).resolves.toEqual({
          status: 'executed', value: { version: 'v2.0.1', value: '9007199254740993' },
        });
      } finally {
        await installed.release();
      }

      // Each foreign system selects its own pinned artifact. The adopted local
      // generation cannot resolve any of those artifacts.
      const daemonModule = join(installedRoot, 'dist', 'index.js');
      for (const [platform, arch, musl] of [
        ['darwin', 'arm64', false], ['darwin', 'x64', false], ['win32', 'arm64', false], ['win32', 'x64', false],
        ['linux', 'arm64', false], ['linux', 'arm64', true], ['linux', 'x64', false], ['linux', 'x64', true],
      ] as const) {
        const binding = `node-bindings-${platform}-${arch}${musl ? '-musl' : ''}`;
        expect(selectDeferredOptionalDependency(dependencies, { platform, arch, musl })?.name).toBe(`@duckdb/${binding}`);
        if (binding === installedBindings[0] || platform === 'linux') continue;
        const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', `
          import { createRequire } from 'node:module';
          import { relative, sep } from 'node:path';
          const [modulePath, rootPath, platform, arch] = process.argv.slice(1);
          const pluginRequire = createRequire(modulePath);
          const duckdbRequire = createRequire(pluginRequire.resolve('@duckdb/node-api'));
          Object.defineProperty(process, 'platform', { value: platform });
          Object.defineProperty(process, 'arch', { value: arch });
          process.dlopen = (_, filename) => console.log(relative(rootPath, filename).split(sep).join('/'));
          try {
            duckdbRequire('@duckdb/node-bindings');
          } catch (error) {
            if (error.code !== 'MODULE_NOT_FOUND') throw error;
            console.log(error.message.split('\\n')[0]);
          }
        `, '--', daemonModule, installedRoot, platform, arch], { env: { ...process.env, NODE_OPTIONS: '' } });
        expect(stdout.trim()).toContain(`Cannot find module '@duckdb/${binding}`);
      }
    } finally {
      await service.shutdown();
      await reloadController.shutdown();
      await registry.close();
      await rm(parent, { recursive: true, force: true });
    }
  }, 120_000);

});
