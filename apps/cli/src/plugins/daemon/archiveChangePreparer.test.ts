import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { computePluginUiArtifactFileSetSha256DigestV1 } from '@happier-dev/protocol/plugins/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTestNpmTarball } from '@/plugins/distribution/testkit/npmTarball';
import { resolveAuthoritativePackagedRuntimeCustody } from '@/packagedRuntime/resolvePackagedRuntimeEntrypoint';
import { decideUserPluginChange, describeUserPluginChangeFailure, requestUserPluginChange, resolvePluginChangeRequestClientPaths } from '@/plugins/daemon/changeClient';
import { resolveArchiveInstallSource } from '@/plugins/distribution/archive/integrity';
import { executePluginDevLoopAction } from '@/plugins/devLoop/actions';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { createPluginRegistryUpdateTracker } from '@/registries/updates/trackers/pluginUpdateTracker';
import type { PluginGenerationCustodyRetirementRemoteDependencies } from '@/plugins/store/registry/generationCustodyRetirement';
import { readPluginRegistryCommitRecord } from '@/plugins/store/registry/commitRecord';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createDaemonPluginRegistryRuntimeLifecycle } from '@/plugins/runtime/reload/registryRuntimeLifecycle';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { buildPluginProjectionV2 } from '@/plugins/projection/registry/projection/v2';
import { resolveDefaultScmBackendRegistry } from '@/scm/scmBackendCatalog';
import { createHostScmHostingProviderRuntimeServices } from '@/scm/hostingProviders/runtimeServices';

import { createDaemonArchivePluginChangePreparer } from './archiveChangePreparer';
import { createDaemonPluginChangeService } from './changeService';
import { prepareInstallationOnly } from './installationPreparation.testkit';
import { installPortableCollectionMigrationArchive } from './portableCollectionMigration.testkit';
import { resolveInstalledPluginUpdate } from './resolveInstalledUpdate';
import { inspectPluginSource } from '@/plugins/store/install/source';

const roots: string[] = [];
const archiveServers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(archiveServers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
  })));
  await Promise.all(roots.splice(0).map(async (root) => await rm(root, { recursive: true, force: true })));
});

async function createArchiveFixture(params?: Readonly<{
  packageName?: string;
  packageVersion?: string;
  manifestVersion?: string;
  optionalSessions?: boolean;
  optionalSessionsAccess?: readonly string[];
  action?: boolean;
  speech?: boolean;
  scm?: boolean;
  hostedWeb?: boolean;
  contributes?: Readonly<Record<string, unknown>>;
}>): Promise<Readonly<{
  archivePath: string;
  archiveDigestSha256: `sha256:${string}`;
  integrity: string;
  root: string;
  hostedWebArtifactDigest: `sha256:${string}`;
}>> {
  const root = await mkdtemp(join(tmpdir(), 'happier-archive-change-source-'));
  roots.push(root);
  const packageName = params?.packageName ?? '@acme/archive-candidate';
  const packageVersion = params?.packageVersion ?? '1.2.3';
  const archivePath = join(root, 'candidate.tgz');
  const hostedWebEntryPath = 'hosted-web/panel-web/index.html';
  const hostedWebBytes = Buffer.from('<!doctype html><title>Archive panel</title>\n');
  const hostedWebArtifactDigest = computePluginUiArtifactFileSetSha256DigestV1([{
    relativePath: hostedWebEntryPath,
    bytes: hostedWebBytes,
  }]);
  const bytes = await createTestNpmTarball([
    {
      name: 'package/package.json',
      body: JSON.stringify({
        name: packageName,
        version: packageVersion,
        keywords: ['happier-plugin'],
        happier: { manifest: '.happier-plugin/plugin.json' },
        files: ['.happier-plugin', 'dist', 'payload.txt'],
        scripts: { preinstall: `touch ${join(root, 'lifecycle-script-ran')}` },
      }),
    },
    {
      name: 'package/.happier-plugin/plugin.json',
      body: JSON.stringify({
        schemaVersion: 2,
        id: 'acme.archive-candidate',
        version: params?.manifestVersion ?? packageVersion,
        displayName: 'Acme archive candidate',
        engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
        entrypoints: { daemon: './dist/daemon.mjs' },
        hostAccess: {
          required: [],
          optional: params?.optionalSessions ? [{
            id: 'project-sessions',
            capability: 'sessions',
            reason: 'Read project sessions',
            scope: { access: [...(params.optionalSessionsAccess ?? ['read'])], projectIds: ['project-a'] },
          }] : [],
        },
        contributes: params?.contributes ?? (params?.action || params?.hostedWeb ? {
          ...(params?.action ? {
            actions: [{
              id: 'roundtrip',
              title: 'Roundtrip',
              scopes: ['global'],
              surfaces: ['cli'],
              execution: { target: 'daemon' },
              placementBindings: ['commandPalette'],
              dangerLevel: 'safe',
            }],
          } : {}),
          ...(params?.hostedWeb ? {
            ui: {
              renderers: [{
                id: 'panel',
                kind: 'hostedWeb',
                source: { kind: 'artifact', artifact: 'panel-web' },
              }],
            },
          } : {}),
        } : params?.speech ? {
          voiceProviders: [{
            id: 'speech',
            title: 'Speech',
            kind: 'speech',
            roles: ['dictation_stt', 'conversation_stt', 'conversation_tts'],
            platforms: ['web', 'ios', 'android'],
            settings: {
              schemaVersion: 2,
              fields: [
                {
                  id: 'model',
                  title: 'Model',
                  schema: { type: 'string', minLength: 1, maxLength: 512 },
                  default: 'packed-stt-model',
                  presentation: { control: 'text' },
                },
                {
                  id: 'voice',
                  title: 'Voice',
                  schema: { type: 'string', minLength: 1, maxLength: 512 },
                  default: 'voice',
                  presentation: { control: 'select' },
                },
                {
                  id: 'format',
                  title: 'Format',
                  schema: { type: 'string', enum: ['wav'] },
                  default: 'wav',
                  presentation: { control: 'select', options: [{ value: 'wav', title: 'WAV' }] },
                },
              ],
            },
            catalogs: [{ kind: 'voices', settingFieldId: 'voice', allowCustom: false }],
          }],
        } : params?.scm ? {
          scmBackends: [{
            id: 'stacked',
            title: 'Packed Stacked SCM',
            description: 'Packed external stacked-change backend',
            kind: 'packed-stacked',
            capabilities: ['detect', 'status'],
          }],
          scmHostingProviders: [{
            id: 'forge',
            title: 'Packed Forge',
            description: 'Packed external forge provider',
            kind: 'packed-forge',
            capabilities: ['detect'],
          }],
        } : {}),
      }),
    },
    {
      name: 'package/dist/daemon.mjs',
      body: params?.action
        ? [
            'export function activate(api) {',
            "  api.actions.register('roundtrip', async (_input, context) => {",
            "    await context.services.storage.daemon.set('value', 'archive-adopted');",
            "    return { value: await context.services.storage.daemon.get('value') };",
            '  });',
            '}',
            '',
          ].join('\n')
        : params?.speech
          ? [
              'const runtime = Object.freeze({',
              '  kind: "speech",',
              '  catalog: { async list(_request, { signal }) {',
              '    if (signal.aborted) throw new Error("aborted");',
              '    return [{ id: "voice", name: "Packed Voice", metadata: {} }];',
              '  } },',
              '  async transcribe(request, { signal }) { if (signal.aborted) throw new Error("aborted"); return { requestId: request.requestId, text: `bytes:${request.bytes.byteLength}` }; },',
              '  async synthesize(request, { signal }) { if (signal.aborted) throw new Error("aborted"); return { requestId: request.requestId, bytes: new Uint8Array([1, 2, 3]), mimeType: "audio/wav" }; },',
              '});',
              'export function activate(api) { api.voiceProviders.register("speech", runtime); }',
              '',
            ].join('\n')
          : params?.scm
            ? [
                'const unsupported = { support: "unsupported", reason: "not_implemented" };',
                'const supported = { support: "supported" };',
                'export function activate(api) {',
                '  api.scm.registerHostingProvider("forge", { adapter: { routing: {',
                '    detectRemote() { return { id: "forge", kind: "packed-forge", displayName: "Packed Forge", baseUrl: "https://forge.example", repositoryWebUrl: "https://forge.example/acme/repo" }; },',
                '    buildCompareUrl() { return null; },',
                '  } } });',
                '  api.scm.registerBackend("stacked", {',
                '    runtime: { repoModes: [".git"], capabilities: {',
                '      detection: { repository: supported, repoIdentity: unsupported },',
                '      read: { status: supported, diffFile: unsupported, diffCommit: unsupported, log: unsupported },',
                '      changeSet: { model: "working-copy", diffAreas: ["pending"] },',
                '      commit: {}, remote: {}, branch: {}, worktree: {}, lifecycle: {}, hosting: {}, checkpoints: {}, workspaceIntegration: {}, tooling: {}, freshness: {},',
                '    }, commands: [] },',
                '    handlers: { detection: { detectRepo({ cwd }) { return { isRepo: true, rootPath: cwd, mode: ".git" }; } }, read: { statusSnapshot() { return { success: true, branch: "packed/main", entries: [] }; } } },',
                '  });',
                '}',
                '',
              ].join('\n')
            : 'export async function activate() {}\n',
    },
    ...(params?.hostedWeb ? [{
      name: 'package/dist/happier-plugin-ui/ui-artifacts.json',
      body: JSON.stringify({
        version: 2,
        entries: [{
          artifactId: 'panel-web',
          tier: 'hostedWeb',
          entry: hostedWebEntryPath,
          files: [{
            relativePath: hostedWebEntryPath,
            digest: `sha256:${createHash('sha256').update(hostedWebBytes).digest('hex')}`,
            byteSize: hostedWebBytes.byteLength,
          }],
          digest: hostedWebArtifactDigest,
          builtWith: { staging: 'staticDirectory' },
          hostUiApiRange: '^1.0.0',
        }],
      }),
    }, {
      name: `package/dist/happier-plugin-ui/${hostedWebEntryPath}`,
      body: hostedWebBytes,
    }] : []),
    { name: 'package/payload.txt', body: 'reviewed archive bytes' },
  ]);
  await writeFile(archivePath, bytes);
  return {
    archivePath,
    archiveDigestSha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    integrity: `sha256-${createHash('sha256').update(bytes).digest('base64')}`,
    root,
    hostedWebArtifactDigest,
  };
}

async function candidateRoots(happyHomeDir: string): Promise<readonly string[]> {
  const cacheDir = resolvePluginStorePaths({ happyHomeDir }).cacheDir;
  try {
    return (await readdir(cacheDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('plugin-archive-candidate-'))
      .map((entry) => join(cacheDir, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return [];
    throw error;
  }
}

async function preparedGenerationRoots(happyHomeDir: string): Promise<readonly string[]> {
  const generationsDir = resolvePluginStorePaths({ happyHomeDir }).generationsDir;
  try {
    return (await readdir(generationsDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(generationsDir, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return [];
    throw error;
  }
}

async function findFile(rootPath: string, fileName: string): Promise<string> {
  const pending = [rootPath];
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile() && entry.name === fileName) return path;
    }
  }
  throw new Error(`Could not find ${fileName} below archive candidate root`);
}

/**
 * Remote archive acquisition owns a destination-assessed, DNS-pinned connection
 * of its own, so the substitutable boundary is a real HTTP origin. Loopback is
 * the caller's own network intent, the one destination the policy admits as
 * private.
 */
async function startArchiveServer(bytes: Buffer | (() => Buffer), expectedPath?: string): Promise<Readonly<{
  port: number;
  observedUrls: readonly string[];
}>> {
  const observedUrls: string[] = [];
  const server = createServer((request, response) => {
    observedUrls.push(request.url ?? '');
    if (expectedPath !== undefined && request.url !== expectedPath) {
      response.writeHead(404);
      response.end();
      return;
    }
    const body = typeof bytes === 'function' ? bytes() : bytes;
    response.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': String(body.byteLength),
    });
    response.end(body);
  });
  archiveServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, observedUrls };
}

describe('createDaemonArchivePluginChangePreparer', () => {
  it('reviews a caller-relative archive against the same sidecar and bytes as an absolute archive', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-client-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture();
    const relativeLocator = basename(fixture.archivePath);
    await writeFile(`${fixture.archivePath}.sha256`, `${fixture.archiveDigestSha256}  ${relativeLocator}\n`);
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
        happyHomeDir, runtimeLifecycle: { prepare: async () => { throw new Error('Review must precede publication'); } },
      })),
    });
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(fixture.root);
    try {
      const source = { locator: fixture.archivePath, expectedIntegrity: fixture.integrity };
      await expect(resolveArchiveInstallSource({ locator: fixture.archivePath })).resolves.toEqual(source);
      await expect(resolveArchiveInstallSource({ locator: relativeLocator })).resolves.toEqual(source);
      const remote = { kind: 'installArchive', locator: 'https://example.test/fixture.tgz?download=1' } as const;
      const npm = { kind: 'installNpm', packageName: '@acme/candidate' } as const;
      expect(resolvePluginChangeRequestClientPaths(remote)).toEqual(remote);
      expect(resolvePluginChangeRequestClientPaths(npm)).toEqual(npm);
      await expect(requestUserPluginChange({
        request: { kind: 'installArchive', locator: relativeLocator, expectedIntegrity: fixture.integrity }, approval: 'none',
      }, {
        ensureDaemon: async () => {},
        requestChange: async request => {
          cwd.mockRestore();
          return await service.requestPluginChange(request);
        },
      })).resolves.toMatchObject({ kind: 'reviewRequired', reviewKind: 'installation',
        review: { pluginId: 'acme.archive-candidate', updateChannel: { kind: 'archive', locator: fixture.archivePath } } });
    } finally {
      cwd.mockRestore();
      await service.shutdown();
    }
  });

  it.each(['intact install', 'missing runtime file'] as const)('preserves rollback on identical archive reinstall (%s)', async (installedState) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-identical-home-'));
    roots.push(happyHomeDir);
    const first = await createArchiveFixture({ packageVersion: '1.2.3' });
    const second = await createArchiveFixture({ packageVersion: '1.2.4' });
    const locator = join(happyHomeDir, 'plugin.tgz');
    const pluginId = 'acme.archive-candidate';
    const runtimeLifecycle = { prepare: async () => ({ abort: async () => {}, adopt: async () => {} }) };
    const store = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    const prepare = createDaemonArchivePluginChangePreparer({ happyHomeDir, runtimeLifecycle });
    const service = createDaemonPluginChangeService({ prepare: prepareInstallationOnly(prepare) });
    async function install() {
      const result = await service.requestPluginChange({ kind: 'installArchive', locator });
      if (result.kind === 'reviewRequired') {
        await expect(service.decidePluginChange({
          pendingChangeId: result.pendingChangeId, decision: 'installAndTrust',
        })).resolves.toMatchObject({ kind: 'committed', pluginId });
      } else {
        expect(result).toMatchObject({ kind: 'committed', pluginId });
      }
    }
    try {
      await writeFile(locator, await readFile(first.archivePath));
      await install();
      await writeFile(locator, await readFile(second.archivePath));
      await install();
      const installedPath = (await store.read()).plugins[pluginId]?.install.installedPath;
      if (!installedPath) throw new Error('Expected installed plugin path');
      const installedFile = join(installedPath, 'dist', 'daemon.mjs');
      const original = await readFile(installedFile);
      if (installedState === 'missing runtime file') await rm(installedFile);

      await install();

      const reinstalledPath = (await store.read()).plugins[pluginId]?.install.installedPath;
      if (!reinstalledPath) throw new Error('Expected reinstalled plugin path');
      await expect(readFile(join(reinstalledPath, 'dist', 'daemon.mjs'))).resolves.toEqual(original);
      expect(reinstalledPath).not.toBe(installedPath);
      expect((await store.rollbackWithResult(pluginId)).catalog.plugins[pluginId].install.manifestVersion).toBe('1.2.3');
    } finally {
      await service.shutdown();
    }
  });

  it('reports changed archive bytes with the same version as an update', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-same-version-home-'));
    roots.push(happyHomeDir);
    const installed = await createArchiveFixture();
    const changed = await createArchiveFixture();
    const locator = join(happyHomeDir, 'plugin.tgz');
    const pluginId = 'acme.archive-candidate';
    expect(changed.integrity).not.toBe(installed.integrity);
    const runtimeLifecycle = { prepare: async () => ({ abort: async () => {}, adopt: async () => {} }) };
    const prepare = createDaemonArchivePluginChangePreparer({ happyHomeDir, runtimeLifecycle });
    const service = createDaemonPluginChangeService({ prepare: prepareInstallationOnly(prepare) });
    try {
      await writeFile(locator, await readFile(installed.archivePath));
      const review = await service.requestPluginChange({ kind: 'installArchive', locator });
      if (review.kind !== 'reviewRequired') throw new Error(`Expected review, received ${review.kind}`);
      await expect(service.decidePluginChange({
        pendingChangeId: review.pendingChangeId, decision: 'installAndTrust',
      })).resolves.toMatchObject({ kind: 'committed', pluginId });

      const tracker = createPluginRegistryUpdateTracker({ happyHomeDir });
      expect((await tracker.check!(await tracker.list([pluginId]))).get(pluginId)).toMatchObject({ state: 'current' });
      await writeFile(locator, await readFile(changed.archivePath));
      expect((await tracker.check!(await tracker.list([pluginId]))).get(pluginId)).toMatchObject({
        state: 'update_available', latest: { kind: 'version', version: '1.2.3' },
      });
    } finally {
      await service.shutdown();
    }
  });

  it('isolates invalid Settings during archive admission and still requires installation review', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-settings-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture({ contributes: { settings: [{
      id: 'preferences', title: 'Preferences', scope: 'daemon', target: { kind: 'plugin' },
      fields: [{ id: 'enabled', title: 'Enabled', schema: { type: 'boolean' }, default: 'private-settings-value' }],
    }] } });
    const service = createDaemonPluginChangeService({ prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
      happyHomeDir, runtimeLifecycle: { prepare: async () => { throw new Error('Invalid candidate must not publish'); } },
    })) });
    try {
      const result = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });
      expect(result).toMatchObject({ kind: 'reviewRequired', reviewKind: 'installation',
        review: { pluginId: 'acme.archive-candidate', contributions: [] } });
      expect(JSON.stringify(result)).not.toContain('private-settings-value');
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins).toEqual({});
    } finally { await service.shutdown(); }
  });
  it('reads the manifest of an archive that is not installed yet', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-inspect-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture();
    expect(await inspectPluginSource({ happyHomeDir, locator: fixture.archivePath })).toMatchObject({
      ok: true, alreadyInstalled: false, manifest: { id: 'acme.archive-candidate', displayName: 'Acme archive candidate' },
    });
  });
  it('omits the retained archive query from failed acquisition diagnostics', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-query-failure-home-'));
    roots.push(happyHomeDir);
    const origin = await startArchiveServer(Buffer.from('unused'), '/available');
    const locator = `http://127.0.0.1:${origin.port}/missing.tgz?token=private-secret&opaqueGrant=opaque-secret`;
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
      })),
    });
    const result = await service.requestPluginChange({ kind: 'installArchive', locator });
    expect(result).toMatchObject({ kind: 'failed', code: 'plugin_change_preparation_failed' });
    const inspection = await inspectPluginSource({ happyHomeDir, locator });
    expect(inspection).toMatchObject({ ok: false, errorCode: 'plugin_install_failed' });
    const rejectedRemote = await service.requestPluginChange({ kind: 'installArchive', locator: `${locator}#fragment` });
    expect(rejectedRemote).toMatchObject({ kind: 'failed', code: 'plugin_change_preparation_failed' });
    const rejectedInspection = await inspectPluginSource({ happyHomeDir, locator: `${locator}#fragment` });
    expect(rejectedInspection).toMatchObject({ ok: false, errorCode: 'plugin_install_failed' });
    const malformedInspection = await inspectPluginSource({
      happyHomeDir,
      locator: 'http://[invalid]/missing.tgz?opaqueGrant=opaque-secret',
    });
    const extensionlessInspection = await inspectPluginSource({
      happyHomeDir,
      locator: `http://127.0.0.1:${origin.port}/missing?opaqueGrant=opaque-secret`,
    });
    const normalizedSchemeInspection = await inspectPluginSource({
      happyHomeDir,
      locator: `ht\ntp://127.0.0.1:${origin.port}/missing.tgz?opaqueGrant=opaque-secret`,
    });
    for (const diagnostic of [result, inspection, rejectedRemote, rejectedInspection, malformedInspection, extensionlessInspection, normalizedSchemeInspection]) {
      expect(JSON.stringify(diagnostic)).not.toContain('private-secret');
      expect(JSON.stringify(diagnostic)).not.toContain('opaque-secret');
    }
    expect(malformedInspection).toMatchObject({ ok: false, errorCode: 'plugin_install_failed' });
    expect(extensionlessInspection).toMatchObject({ ok: false, errorCode: 'plugin_install_failed' });
    expect(normalizedSchemeInspection).toMatchObject({ ok: false, errorCode: 'plugin_install_failed' });
    await service.shutdown();
  });

  it('updates a remote archive through the exact reviewed query-selected resource', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-query-update-home-'));
    roots.push(happyHomeDir);
    const initial = await createArchiveFixture({ optionalSessions: true });
    const update = await createArchiveFixture({ packageVersion: '1.2.4', optionalSessions: true });
    const widened = await createArchiveFixture({
      packageVersion: '1.2.5',
      optionalSessions: true,
      optionalSessionsAccess: ['read', 'write'],
    });
    let servedBytes = await readFile(initial.archivePath);
    // Query parameters select the user's resource and are retained verbatim for trust and
    // updates. What is shown leaves them out: a signed address carries its own permission.
    const pathAndQuery = '/download?project=acme%20tools&asset=plugin.tgz&asset=portable'
      + '&opaqueGrant=opaque-private-secret&token=private-archive-secret';
    const origin = await startArchiveServer(() => servedBytes, pathAndQuery);
    const locator = `http://127.0.0.1:${origin.port}${pathAndQuery}`;
    const shownLocator = `http://127.0.0.1:${origin.port}/download`;
    const reloadController = createPluginReloadController({ happyHomeDir });
    const runtimeLifecycle = createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir, reloadController });
    const store = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    await store.initialize();
    const initialLease = await reloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
        happyHomeDir,
        generation: reloadController.getState().generation + 1,
      }),
    });
    await initialLease.release();
    const prepareArchive = createDaemonArchivePluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle,
    });
    let isInstalledUpdate = false;
    const service = createDaemonPluginChangeService({
      prepare: async (request) => await prepareArchive(
        request,
        isInstalledUpdate
          ? { installedUpdate: { pluginId: 'acme.archive-candidate' } }
          : undefined,
      ),
    });
    const begun = await service.requestPluginChange({ kind: 'installArchive', locator });
    expect(begun).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall',
      review: {
        source: { kind: 'archive', locator: shownLocator, integrity: initial.integrity },
        updateChannel: { kind: 'archive', locator: shownLocator },
      },
    });
    expect(JSON.stringify(begun)).not.toContain('private');
    if (begun.kind !== 'reviewRequired') throw new Error('Expected initial archive review');
    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
      optionalSelections: [{ accessId: 'project-sessions', selected: true }],
    })).resolves.toMatchObject({ kind: 'committed' });

    servedBytes = await readFile(update.archivePath);
    isInstalledUpdate = true;
    const resolution = resolveInstalledPluginUpdate('acme.archive-candidate', (await store.read()).plugins['acme.archive-candidate']);
    const next = await service.requestPluginChange(resolution.request);
    expect(origin.observedUrls).toEqual([pathAndQuery, pathAndQuery]);
    expect(next).toMatchObject({
      kind: 'committed',
    });
    expect((await store.read()).plugins['acme.archive-candidate']).toMatchObject({
      source: { locator },
      install: {
        manifestVersion: '1.2.4',
        trust: { distribution: { source: { canonicalUrl: locator }, integrity: update.integrity } },
      },
    });
    await expect(store.readSnapshot()).resolves.toMatchObject({
      admittedIntegrityByPluginId: { 'acme.archive-candidate': update.integrity },
    });
    servedBytes = await readFile(widened.archivePath);
    await expect(service.requestPluginChange(resolution.request)).resolves.toMatchObject({
      kind: 'reviewRequired',
      reason: 'authorityExpansion',
      authorityExpansion: expect.arrayContaining(['selectedOptionalHostAccess']),
    });
    await service.shutdown();
    await reloadController.shutdown();
  });

  it('uses supplied generation-custody retirement dependencies for the archive registry mutation', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-retirement-dependencies-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture();
    const readRunnerRetainedGenerationIds = vi.fn(async () => new Set<string>());
    const generationCustodyRetirement: PluginGenerationCustodyRetirementRemoteDependencies = {
      readRunnerRetainedGenerationIds,
    };
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
        generationCustodyRetirement,
      })),
    });

    const begun = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });
    if (begun.kind !== 'reviewRequired') throw new Error('Expected archive installation review');
    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pluginId: 'acme.archive-candidate' });

    expect(readRunnerRetainedGenerationIds).toHaveBeenCalled();
  });

  it('adopts packed SCM backend and hosting runtimes through canonical owners and removes them when disabled', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-scm-runtime-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture({ scm: true });
    const reloadController = createPluginReloadController({ happyHomeDir });
    const runtimeLifecycle = createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir, reloadController });
    const store = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    await store.initialize();
    const initialLease = await reloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
        happyHomeDir,
        generation: reloadController.getState().generation + 1,
      }),
    });
    await initialLease.release();
    const prepare = createDaemonArchivePluginChangePreparer({ happyHomeDir, runtimeLifecycle });
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(prepare),
      createPendingChangeId: () => 'pending-archive-scm',
    });
    const begun = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });
    expect(begun).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: {
        packageIdentity: { name: '@acme/archive-candidate', version: '1.2.3' },
        publisherIdentity: { status: 'unavailable' },
        updateChannel: { kind: 'archive' },
        signature: { status: 'notProvided' },
        provenance: { status: 'notProvided' },
        curation: { status: 'notApplicable' },
        contributions: [
          { family: 'scmHostingProviders', count: 1 },
          { family: 'scmBackends', count: 1 },
        ],
        uiArtifacts: { status: 'none', contributionIds: [] },
        compatibility: { happier: '^0.3.0', runtimeApiVersion: 1 },
        updatePolicy: 'allowed',
      },
    });
    if (begun.kind !== 'reviewRequired') {
      throw new Error(`Expected archive installation review, received ${JSON.stringify(begun)}`);
    }
    expect(begun.review).not.toHaveProperty('integrity');
    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pendingSurfaces: [] });

    const activeLease = await reloadController.acquireRuntimeRegistry();
    const activeGeneration = activeLease.registry.generation;
    if (activeGeneration === undefined) throw new Error('Expected active plugin runtime generation');
    const scmRegistry = await resolveDefaultScmBackendRegistry({ pluginRuntimeRegistry: activeLease.registry });
    expect(
      [...(activeLease.registry.scmBackendsById?.keys() ?? [])],
      JSON.stringify(activeLease.registry.pluginDiagnosticsByPluginId['acme.archive-candidate'] ?? []),
    ).toContain('acme.archive-candidate/stacked');
    const selected = await scmRegistry.selectBackend({
      cwd: '/workspace',
      workingDirectory: '/workspace',
      backendPreference: { kind: 'prefer', backendId: 'acme.archive-candidate/stacked' },
    });
    expect(selected?.backend.id).toBe('acme.archive-candidate/stacked');
    if (!selected?.backend.statusSnapshot) throw new Error('Expected packed SCM status operation');
    const invokeStatus = async () => await selected.backend.statusSnapshot!({
      context: {
        cwd: '/workspace',
        projectKey: 'packed:/workspace',
        detection: { isRepo: true, rootPath: '/workspace', mode: '.git' },
      },
      request: { cwd: '/workspace' },
    });
    await expect(invokeStatus()).resolves.toMatchObject({ success: true, branch: 'packed/main' });

    const hostingServices = createHostScmHostingProviderRuntimeServices({
      contributes: activeLease.registry.contributes,
      scmHostingProvidersById: activeLease.registry.scmHostingProvidersById,
      envAllowedNamesByPluginId: activeLease.registry.envAllowedNamesByPluginId,
      managedDependencies: activeLease.registry.managedDependencies,
    });
    const hostingRegistry = await hostingServices.resolveScmHostingProviderRegistry?.();
    expect(hostingRegistry?.detectRemote({
      remoteName: 'origin',
      remoteUrl: 'https://forge.example/acme/repo',
    })).toMatchObject({ kind: 'resolved', providerId: 'acme.archive-candidate/forge' });

    const projection = buildPluginProjectionV2({
      registry: activeLease.registry.contributes,
      generation: activeGeneration,
    });
    expect(projection.familiesById.scmBackends?.entriesById['acme.archive-candidate/stacked'])
      .toMatchObject({ displayName: 'Packed Stacked SCM', operations: ['detect', 'status'] });
    expect(projection.familiesById.scmHostingProviders?.entriesById['acme.archive-candidate/forge'])
      .toMatchObject({ displayName: 'Packed Forge', operations: ['detect'] });
    await activeLease.release();

    await store.setEnabled('acme.archive-candidate', false);
    const disabledLease = await reloadController.acquireRuntimeRegistry();
    const disabledGeneration = disabledLease.registry.generation;
    if (disabledGeneration === undefined) throw new Error('Expected disabled plugin runtime generation');
    const disabledProjection = buildPluginProjectionV2({
      registry: disabledLease.registry.contributes,
      generation: disabledGeneration,
    });
    expect(disabledProjection.familiesById.scmBackends?.entriesById['acme.archive-candidate/stacked'])
      .toBeUndefined();
    expect(disabledProjection.familiesById.scmHostingProviders?.entriesById['acme.archive-candidate/forge'])
      .toBeUndefined();
    await expect(invokeStatus()).rejects.toThrow(/no longer active/);
    await disabledLease.release();
    await service.shutdown();
    await reloadController.shutdown();
  });

  it('adopts a packed public speech registration and removes it when the plugin is disabled', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-speech-runtime-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture({ speech: true });
    const reloadController = createPluginReloadController({ happyHomeDir });
    const runtimeLifecycle = createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir, reloadController });
    const store = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    await store.initialize();
    const initialLease = await reloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
        happyHomeDir,
        generation: reloadController.getState().generation + 1,
      }),
    });
    await initialLease.release();
    const prepare = createDaemonArchivePluginChangePreparer({ happyHomeDir, runtimeLifecycle });
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(prepare),
      createPendingChangeId: () => 'pending-archive-speech',
    });
    const begun = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });
    if (begun.kind !== 'reviewRequired') {
      throw new Error(`Expected archive installation review, received ${JSON.stringify(begun)}`);
    }
    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pendingSurfaces: [] });

    const activeLease = await reloadController.acquireRuntimeRegistry();
    const speech = activeLease.registry.voiceSpeechProviders?.read({
      pluginId: 'acme.archive-candidate',
      localId: 'speech',
    });
    expect(speech?.isCurrent()).toBe(true);
    if (!speech) throw new Error('Expected installed speech runtime');
    const signal = new AbortController().signal;
    await expect(speech.runtime.catalog?.list(
      { catalog: 'voices' },
      {
        credentials: { phase: 'speech', mediated: null, raw: null },
        settings: Object.freeze({ model: 'packed-stt-model', voice: 'voice', format: 'wav' }),
        http: speech.createHttp(signal),
        signal,
      },
    )).resolves.toEqual([{ id: 'voice', name: 'Packed Voice', metadata: {} }]);
    await activeLease.release();

    await store.setEnabled('acme.archive-candidate', false);
    const disabledLease = await reloadController.acquireRuntimeRegistry();
    expect(disabledLease.registry.voiceSpeechProviders?.read({
      pluginId: 'acme.archive-candidate',
      localId: 'speech',
    })).toBeNull();
    await disabledLease.release();
    await service.shutdown();
    await reloadController.shutdown();
  });

  it('keeps the adopted archive runtime current after temporary candidate cleanup', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-change-runtime-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture({ action: true });
    const reloadController = createPluginReloadController({ happyHomeDir });
    const runtimeLifecycle = createDaemonPluginRegistryRuntimeLifecycle({
      happyHomeDir,
      reloadController,
    });
    const stateStore = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle,
    });
    await stateStore.initialize();
    const initialLease = await reloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
        happyHomeDir,
        generation: reloadController.getState().generation + 1,
      }),
    });
    await initialLease.release();
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle,
      })),
      createPendingChangeId: () => 'pending-archive-runtime',
    });
    const priorCommit = await readPluginRegistryCommitRecord(resolvePluginStorePaths({ happyHomeDir }));

    const begun = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });
    if (begun.kind !== 'reviewRequired') throw new Error('Expected archive installation review');
    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pendingSurfaces: [] });
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
    expect((await readPluginRegistryCommitRecord(resolvePluginStorePaths({ happyHomeDir })))?.revision)
      .toBeGreaterThan(priorCommit?.revision ?? 0);
    const lease = await reloadController.acquireRuntimeRegistry();
    try {
      await expect(lease.registry.targetActionInvocations?.invoke({
        pluginId: 'acme.archive-candidate',
        localId: 'roundtrip',
        input: {},
        surface: 'cli',
      })).resolves.toEqual({ status: 'executed', value: { value: 'archive-adopted' } });
    } finally {
      await lease.release();
      await reloadController.shutdown();
    }
  });

  it('reviews exact local archive bytes before committing through the supplied daemon runtime lifecycle', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture({ hostedWeb: true });
    const canonicalArchivePath = await realpath(fixture.archivePath);
    const adopt = vi.fn(async () => undefined);
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt }));
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: prepareRuntime },
      })),
      createPendingChangeId: () => 'pending-archive-candidate',
    });

    const begun = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });

    expect(begun).toEqual(expect.objectContaining({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: expect.objectContaining({
        pluginId: 'acme.archive-candidate',
        version: '1.2.3',
        source: {
          kind: 'archive',
          locator: canonicalArchivePath,
          integrity: fixture.integrity,
          integrityBasis: 'observed',
        },
        executableRealms: ['daemon', 'hostedWeb'],
      }),
    }));
    expect(prepareRuntime).not.toHaveBeenCalled();
    await expect(readFile(join(fixture.root, 'lifecycle-script-ran'))).rejects.toMatchObject({ code: 'ENOENT' });
    if (begun.kind !== 'reviewRequired') throw new Error('Expected archive installation review');

    const committed = await service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    });

    expect(committed).toEqual(expect.objectContaining({
      kind: 'committed',
      pluginId: 'acme.archive-candidate',
      desiredGeneration: expect.any(String),
      appliedGeneration: null,
      pendingSurfaces: [],
    }));
    if (committed.kind !== 'committed') throw new Error('Expected archive candidate commit');
    expect(prepareRuntime).toHaveBeenCalledTimes(1);
    expect(adopt).toHaveBeenCalledTimes(1);
    expect(await candidateRoots(happyHomeDir)).toEqual([]);

    const installed = (await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins['acme.archive-candidate'];
    expect(installed).toMatchObject({
      source: {
        kind: 'archive',
        locator: canonicalArchivePath,
        resolvedVersion: '1.2.3',
      },
      install: {
        mode: 'managed_install',
        trust: {
          distribution: {
            kind: 'archive',
            source: { kind: 'localFile', canonicalPath: canonicalArchivePath },
            integrity: fixture.integrity,
          },
        },
      },
    });
    await expect(createPluginRegistryStateStore({ happyHomeDir }).readAvailabilityInventory())
      .resolves.toMatchObject({
        releasePublications: [{
          sourceClass: 'versionedArchive',
          facts: {
            ref: { pluginId: 'acme.archive-candidate', version: '1.2.3' },
            archiveDigestSha256: fixture.archiveDigestSha256,
            uiSlots: [{
              contributionId: 'panel',
              tier: 'hostedWeb',
              platform: 'web',
              artifactDigest: fixture.hostedWebArtifactDigest,
            }],
          },
        }],
        materializations: [{
          pluginId: 'acme.archive-candidate',
          version: '1.2.3',
          sourceClass: 'versionedArchive',
          portableRelease: true,
          archiveDigestSha256: fixture.archiveDigestSha256,
          uiArtifacts: [{
            contributionId: 'panel',
            tier: 'hostedWeb',
            platform: 'web',
            artifactDigest: fixture.hostedWebArtifactDigest,
          }],
          enabled: true,
          trustState: 'trusted',
        }],
      });
  });

  it('publishes the installed Collection migration bundle as a portable release and an Account-hosted source', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-collection-home-'));
    roots.push(happyHomeDir);
    const { inventory, collectionId, graph } = await installPortableCollectionMigrationArchive(happyHomeDir);
    const publication = inventory.releasePublications[0];
    expect(publication?.sourceClass).toBe('versionedArchive');
    expect(publication?.facts.collectionContracts).toMatchObject([{ collectionId, schemaVersion: 2 }]);
    const expectedSlots = ['android', 'ios', 'web'].map(platform => ({
      contributionId: collectionId,
      artifactId: graph.artifactId,
      tier: 'reactNative',
      artifactDigest: graph.digest,
      hostUiApiRange: graph.hostUiApiRange,
      artifactGraph: graph,
      platform,
    }));
    expect.soft(publication?.facts.uiSlots).toEqual(expectedSlots);
    expect(inventory.accountExecutableSources).toMatchObject([{ artifacts: [{ graph, slots: expectedSlots }] }]);
  });

  it('rejects a caller-pinned archive digest mismatch before review or runtime preparation', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-pin-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture();
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt: async () => undefined }));
    const prepare = createDaemonArchivePluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: prepareRuntime },
    });

    await expect(prepare({
      kind: 'installArchive',
      locator: fixture.archivePath,
      expectedIntegrity: `sha256-${Buffer.alloc(32, 9).toString('base64')}`,
    })).rejects.toThrow(/integrity/i);
    expect(prepareRuntime).not.toHaveBeenCalled();
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });

  it('accepts a matching caller-pinned archive digest and retains the normal Install and trust review', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-pin-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture();
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
        },
      })),
    });

    const begun = await service.requestPluginChange({
      kind: 'installArchive',
      locator: fixture.archivePath,
      expectedIntegrity: fixture.integrity,
    });

    expect(begun).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: {
        pluginId: 'acme.archive-candidate',
        source: { integrity: fixture.integrity },
      },
    });
    await service.shutdown();
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
    expect(await preparedGenerationRoots(happyHomeDir)).toEqual([]);
  });

  it('installs the daemon-custodied reviewed archive candidate when staging bytes change after review', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture();
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt: async () => undefined }));
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: prepareRuntime },
      })),
      createPendingChangeId: () => 'pending-archive-tamper',
    });
    const begun = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });
    if (begun.kind !== 'reviewRequired') throw new Error('Expected archive installation review');
    const rootsBeforeDecision = await candidateRoots(happyHomeDir);
    expect(rootsBeforeDecision).toHaveLength(1);
    await writeFile(await findFile(rootsBeforeDecision[0]!, 'payload.txt'), 'substituted bytes');

    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pluginId: 'acme.archive-candidate' });

    expect(prepareRuntime).toHaveBeenCalledOnce();
    const installed = (await createPluginRegistryStateStore({ happyHomeDir }).read())
      .plugins['acme.archive-candidate'];
    expect(installed).toBeDefined();
    await expect(readFile(join(installed!.source.resolvedPath, 'payload.txt'), 'utf8'))
      .resolves.toBe('reviewed archive bytes');
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
    expect(await preparedGenerationRoots(happyHomeDir)).toHaveLength(1);
  });

  it('preserves the missing-generation filesystem cause when approving an archive', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture();
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: { prepare: async () => { throw new Error('A missing generation cannot activate'); } },
      })),
    });
    const review = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });
    if (review.kind !== 'reviewRequired') throw new Error('Expected archive installation review');
    const [generation] = await preparedGenerationRoots(happyHomeDir);
    await rm(join(generation!, 'plugin-generation.v1.json'));

    const result = await service.decidePluginChange({
      pendingChangeId: review.pendingChangeId,
      decision: 'installAndTrust',
    });
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') throw new Error('Expected archive installation failure');
    expect(describeUserPluginChangeFailure(result)).toMatchObject({
      code: 'plugin_install_failed',
      failureCause: { phase: 'plugins.change.apply', errorCode: 'ENOENT' },
    });
    expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins).toEqual({});
  });

  it('returns a rejected packaged runtime identity to the person approving an archive', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture();
    const unboundRuntime = join(fixture.root, 'package-dist');
    await mkdir(unboundRuntime);
    const entrypoint = join(unboundRuntime, 'index.mjs');
    await writeFile(entrypoint, 'export {};');
    const prepareArchiveChange = createDaemonArchivePluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: {
        prepare: async () => {
          resolveAuthoritativePackagedRuntimeCustody({
            moduleUrl: pathToFileURL(entrypoint).href,
            argv: [process.execPath, entrypoint],
            processEnv: { HAPPIER_HOME_DIR: happyHomeDir },
          });
          return { abort: async () => undefined, adopt: async () => undefined };
        },
      },
    });
    const service = createDaemonPluginChangeService({ prepare: request => prepareArchiveChange(request) });
    const review = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });
    if (review.kind !== 'reviewRequired') throw new Error('Expected archive installation review');

    const result = await service.decidePluginChange({
      pendingChangeId: review.pendingChangeId,
      decision: 'installAndTrust',
    });
    if (result.kind !== 'failed') throw new Error('Expected archive installation failure');
    expect(describeUserPluginChangeFailure(result)).toMatchObject({
      code: 'FIRST_PARTY_VERSION_ROOT_OUTSIDE_LAYOUT',
      failureCause: { phase: 'plugins.change.apply', errorCode: 'FIRST_PARTY_VERSION_ROOT_OUTSIDE_LAYOUT' },
    });
    expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins).toEqual({});
  });

  it('rejects when the same installed plugin changes after archive review', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture();
    const runtimeLifecycle = {
      prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }),
    };
    const prepare = createDaemonArchivePluginChangePreparer({ happyHomeDir, runtimeLifecycle });
    const service = createDaemonPluginChangeService({ prepare: prepareInstallationOnly(prepare) });
    const initial = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });
    if (initial.kind !== 'reviewRequired') throw new Error('Expected initial archive review');
    await service.decidePluginChange({
      pendingChangeId: initial.pendingChangeId,
      decision: 'installAndTrust',
    });

    const prepared = await prepare({ kind: 'installArchive', locator: fixture.archivePath });
    const takeoverStore = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    await takeoverStore.update((state) => ({
      ...state,
      plugins: {
        ...state.plugins,
        'acme.archive-candidate': {
          ...state.plugins['acme.archive-candidate']!,
          state: { ...state.plugins['acme.archive-candidate']!.state, enabled: false },
        },
      },
    }));

    await expect(prepared.apply({
      optionalSelections: [],
    })).resolves.toEqual({ kind: 'conflict', pluginId: 'acme.archive-candidate' });
    await prepared.cleanup();
  });

  it('persists selected host resources and reports transaction adoption ambiguity as outcomeUnknown', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture({ optionalSessions: true });
    const service = createDaemonPluginChangeService({
      prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
        happyHomeDir,
        runtimeLifecycle: {
          prepare: async () => ({
            abort: async () => undefined,
            adopt: async () => { throw new Error('adoption failed'); },
          }),
        },
        // The decision carries no timestamp, so a persisted selection time can
        // only have come from this daemon-owned clock.
        nowMs: () => 13,
      })),
      createPendingChangeId: () => 'pending-archive-adoption',
    });
    const begun = await service.requestPluginChange({ kind: 'installArchive', locator: fixture.archivePath });
    expect(begun).toMatchObject({
      kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: { optionalHostAccess: [{ id: 'project-sessions', capability: 'sessions' }] },
    });
    if (begun.kind !== 'reviewRequired') throw new Error('Expected archive installation review');

    await expect(service.decidePluginChange({
      pendingChangeId: begun.pendingChangeId,
      decision: 'installAndTrust',
      optionalSelections: [{ accessId: 'project-sessions', selected: true }],
    })).resolves.toMatchObject({
      kind: 'outcomeUnknown',
      pluginId: 'acme.archive-candidate',
      expectedCandidate: expect.any(String),
    });
    await expect(executePluginDevLoopAction({
      actionId: 'plugins.install',
      input: { path: fixture.archivePath, kind: 'archive' },
      happyHomeDir,
    }, {
      approvedInstallReview: begun,
      installEffectAdmitted: true,
      decideUserPluginChange: (input) => decideUserPluginChange(input, {
        ensureDaemon: async () => undefined,
        readStatus: service.statusPluginChange,
        decideChange: (decision, options) => service.decidePluginChange(decision, options?.signal),
      }),
    })).resolves.toMatchObject({
      ok: false,
      errorCode: 'outcome_unknown',
      failureCause: { phase: 'plugins.change.adoption' },
      change: { kind: 'outcomeUnknown', pluginId: 'acme.archive-candidate', expectedCandidate: expect.any(String) },
    });
    expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins['acme.archive-candidate'])
      .toMatchObject({
        install: {
          optionalAccess: [{
            accessId: 'project-sessions',
            capability: 'sessions',
            selectedAtMs: 13,
          }],
        },
      });
  });

  it('rejects a package/manifest version mismatch through the canonical archive validator and cleans temporary bytes', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-archive-change-home-'));
    roots.push(happyHomeDir);
    const fixture = await createArchiveFixture({ manifestVersion: '9.9.9' });
    const prepareRuntime = vi.fn(async () => ({ abort: async () => undefined, adopt: async () => undefined }));
    const prepare = createDaemonArchivePluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: prepareRuntime },
    });

    await expect(prepare({ kind: 'installArchive', locator: fixture.archivePath }))
      .rejects.toThrow(/manifest_identity_mismatch/);
    expect(prepareRuntime).not.toHaveBeenCalled();
    expect(await candidateRoots(happyHomeDir)).toEqual([]);
  });
});
