import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  PluginAvailabilityActionHttpPathsV1,
  PluginAvailabilityUiArtifactPublishActionInputV1Schema,
} from '@happier-dev/protocol/plugins/availability';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import axios from '@/api/client/credentialAxios';
import { publishInstalledAccountExecutables } from '@/plugins/availability/accountExecutablePublication';
import { createDaemonArchivePluginChangePreparer } from '@/plugins/daemon/archiveChangePreparer';
import { createDaemonPluginChangeService } from '@/plugins/daemon/changeService';
import { prepareInstallationOnly } from '@/plugins/daemon/installationPreparation.testkit';
import { createTestNpmTarball } from '@/plugins/distribution/testkit/npmTarball';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createDaemonPluginRegistryRuntimeLifecycle } from '@/plugins/runtime/reload/registryRuntimeLifecycle';
import { createPluginRegistryStateStore } from './currentState';
import { prepareOwnedImmutablePluginGeneration, readCurrentCommittedPluginGenerations, readPreparedImmutablePluginGeneration } from './generationStore';

it('restages committed private generations at startup without changing installation authority or private plugin data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-code-root-recovery-'));
  const happyHomeDir = join(root, 'custodian', '.happier');
  vi.stubEnv('HOME', join(root, 'custodian'));
  vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', '');
  vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', '');
  const pluginId = 'acme.relocated-code';
  const manifest = createPluginManifestV2Fixture({ id: pluginId });
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir, plugins: [{
    manifest, files: { 'daemon.mjs': 'export function activate() {}' },
  }] });
  try {
    const retained = fixture.committed.generations.get(pluginId);
    if (!retained?.installation?.trust || retained.installation.trust.distribution.kind !== 'localPath') {
      throw new Error('Fixture must have a reviewed local-path installation');
    }
    const oldStore = createPluginRegistryStateStore({ happyHomeDir,
      runtimeLifecycle: createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir, reloadController: fixture.controller }) });
    const firstCatalog = await oldStore.read();
    const trust = retained.installation.trust;
    if (trust.distribution.kind !== 'localPath') throw new Error('Fixture source must be a local path');
    const prepared = await prepareOwnedImmutablePluginGeneration({ paths: oldStore.paths, pluginId,
      sourceRootPath: trust.distribution.canonicalPath, manifestRelativePath: '.happier-plugin/plugin.json',
      distribution: trust.distribution, updatePolicy: 'allowed', createdAtMs: Date.now() });
    try {
      await oldStore.install({ pluginId, catalogRecord: firstCatalog.plugins[pluginId]!, trust,
        updatePolicy: 'allowed', optionalAccess: [], approvedAuthorityManifest: PluginManifestV2Schema.parse(manifest),
        preparedGeneration: prepared });
    } finally { await prepared.cleanup(); }
    const catalog = await oldStore.read();
    const prior = (await readCurrentCommittedPluginGenerations(oldStore.paths))!.generations.get(pluginId)!;
    const committedBytes = await readFile(oldStore.paths.registryCurrentFilePath, 'utf8');
    const privateFiles = [oldStore.paths.settingsDir, oldStore.paths.storageDir, oldStore.paths.secretsDir]
      .map(path => join(path, pluginId, 'retained.json'));
    for (const path of privateFiles) {
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, 'retained private plugin data', { mode: 0o600 });
    }
    vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', join(root, 'managed-install'));
    const store = createPluginRegistryStateStore({ happyHomeDir,
      runtimeLifecycle: createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir, reloadController: fixture.controller }) });
    expect(store.paths.generationsDir).not.toBe(oldStore.paths.generationsDir);
    // The original local-path source can disappear after installation. Startup
    // must use the daemon's reviewed generation, without installing it again.
    await rm(trust.distribution.canonicalPath, { recursive: true, force: true });
    await expect(store.initialize()).resolves.toEqual(catalog);
    const current = await readCurrentCommittedPluginGenerations(store.paths);
    const restaged = current?.generations.get(pluginId);
    expect(restaged).toMatchObject({ immutableGenerationId: prior.immutableGenerationId,
      record: prior.record, installation: prior.installation });
    expect(restaged?.rootPath).toBe(join(store.paths.generationsDir, prior.immutableGenerationId));
    await expect(readFile(join(restaged!.rootPath, 'daemon.mjs'), 'utf8'))
      .resolves.toBe('export function activate() {}');
    await expect(readFile(oldStore.paths.registryCurrentFilePath, 'utf8')).resolves.toBe(committedBytes);
    await expect(readFile(join(prior.rootPath, 'daemon.mjs'), 'utf8')).resolves.toBe('export function activate() {}');
    await expect(readPreparedImmutablePluginGeneration({ paths: store.paths,
      immutableGenerationId: retained.immutableGenerationId })).resolves.toMatchObject({ record: retained.record });
    if (process.platform !== 'win32') {
      expect((await stat(restaged!.rootPath)).mode & 0o777).toBe(0o755);
      expect((await stat(join(restaged!.rootPath, 'daemon.mjs'))).mode & 0o777).toBe(0o644);
    }
    // An already-published external generation never rereads the retained root.
    await rm(prior.rootPath, { recursive: true, force: true });
    await rm(retained.rootPath, { recursive: true, force: true });
    await expect(store.initialize()).resolves.toEqual(catalog);
    await store.rollback(pluginId);
    expect((await readCurrentCommittedPluginGenerations(store.paths))?.generations.get(pluginId)?.immutableGenerationId)
      .toBe(retained.immutableGenerationId);
    for (const path of privateFiles) await expect(readFile(path, 'utf8')).resolves.toBe('retained private plugin data');
  } finally {
    await fixture.dispose();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it.each(['retained source', 'external destination'] as const)('keeps a corrupt %s rejected during startup conversion', async (location) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-code-root-corrupt-'));
  const happyHomeDir = join(root, 'custodian', '.happier');
  vi.stubEnv('HOME', join(root, 'custodian'));
  vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', '');
  vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', '');
  const pluginId = 'acme.corrupt-code';
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir, plugins: [{
    manifest: createPluginManifestV2Fixture({ id: pluginId }),
    files: { 'daemon.mjs': 'export function activate() {}' },
  }] });
  try {
    const prior = fixture.committed.generations.get(pluginId)!;
    vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', join(root, 'managed-install'));
    const failures: string[] = [];
    const store = createPluginRegistryStateStore({ happyHomeDir,
      onReconciliationPending: ({ message }) => { if (message) failures.push(message); } });
    const corruptRoot = location === 'retained source' ? prior.rootPath
      : join(store.paths.generationsDir, prior.immutableGenerationId);
    await mkdir(corruptRoot, { recursive: true });
    await writeFile(join(corruptRoot, 'plugin-generation.v1.json'), '{}');
    await store.initialize();
    const current = await readCurrentCommittedPluginGenerations(store.paths, { isolateInvalidInstalledGenerations: true });
    expect(current?.generations.has(pluginId)).toBe(false);
    expect(current?.rejectedGenerations.has(pluginId)).toBe(true);
    await expect(readFile(join(corruptRoot, 'plugin-generation.v1.json'), 'utf8')).resolves.toBe('{}');
    if (location === 'retained source') expect(failures.some(message => message.includes(pluginId))).toBe(true);
  } finally {
    await fixture.dispose();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it('publishes the installed Account executable from a relocated generation for inventory and named intent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-account-executable-recovery-'));
  const happyHomeDir = join(root, 'custodian', '.happier');
  const pluginId = 'acme.relocated-account-executable';
  vi.stubEnv('HOME', join(root, 'custodian'));
  vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', '');
  vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', '');
  const oldStore = createPluginRegistryStateStore({ happyHomeDir });
  const service = createDaemonPluginChangeService({
    prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: async () => ({ abort: async () => {}, adopt: async () => {} }) },
    })),
  });
  const binding = { serverUrl: 'https://relocation-publication.example.test',
    credentials: { token: 'relocated-executable-fixture', encryption: null } };
  const publishPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.uiArtifact.publish'];
  const listPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];
  try {
    await mkdir(happyHomeDir, { recursive: true });
    const artifactId = 'account';
    const manifest = createPluginManifestV2Fixture({
      id: pluginId,
      version: '1.0.0',
      entrypoints: {},
      contributes: { actions: [{ id: 'open', title: 'Open', scopes: ['global'], surfaces: ['cli'], dangerLevel: 'safe',
        execution: { target: 'account', account: { artifactId, exportName: 'activate' } } }] },
    });
    const relativePath = 'react-native/account/entry.cjs.bundle';
    const bytes = Buffer.from('exports.activate = () => {};');
    const generated = 'package/dist/happier-plugin-ui';
    const locator = join(root, 'portable.tgz');
    await writeFile(locator, await createTestNpmTarball([
      { name: 'package/package.json', body: JSON.stringify({ name: '@acme/relocated', version: manifest.version,
        keywords: ['happier-plugin'], files: ['.happier-plugin', 'dist'], happier: { manifest: '.happier-plugin/plugin.json' } }) },
      { name: 'package/.happier-plugin/plugin.json', body: JSON.stringify(manifest) },
      { name: generated + '/' + relativePath, body: bytes },
      { name: generated + '/ui-artifacts.json', body: JSON.stringify({ version: 2, entries: [{
        artifactId, tier: 'reactNative', entry: relativePath,
        files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
        digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes }]),
        builtWith: { bundler: 'esbuild', version: '0.27.2' },
        executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0',
      }] }) },
    ]));
    const review = await service.requestPluginChange({ kind: 'installArchive', locator });
    if (review.kind !== 'reviewRequired') throw new Error(JSON.stringify(review));
    await expect(service.decidePluginChange({
      pendingChangeId: review.pendingChangeId, decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pluginId });
    const release = (await oldStore.readAvailabilityInventory()).releasePublications[0]!.facts;
    const generation = (await readCurrentCommittedPluginGenerations(oldStore.paths))!.generations.get(pluginId)!;
    const publications: string[] = [];
    const accountReads: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      accountReads.push(url);
      if (url === binding.serverUrl + '/v1/account/encryption/currentness') {
        return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, updatedAt: 1 } };
      }
      expect(url).toBe(binding.serverUrl + '/v1/account/encryption');
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (url === binding.serverUrl + listPath) {
        expect(body).toMatchObject({ pluginIds: [pluginId] });
        return { data: { availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [], intentReads: [{ pluginId,
          response: { availabilityCursor: 1, hostingCapability: { enabled: true, maxArtifactBytes: 10000, maxAccountBytes: 10000 },
            intent: { pluginId, desiredVersion: manifest.version, enabled: true, offlineUiHosting: 'enabled',
              writableCollections: [], revision: '1' },
            release, uiArtifacts: [], packageAssets: [] },
        }] } };
      }
      expect(url).toBe(binding.serverUrl + publishPath);
      const { slot, accountArtifactId, release: ref } = PluginAvailabilityUiArtifactPublishActionInputV1Schema.parse(body);
      publications.push(slot.platform);
      const { artifactGraph: _graph, ...coordinates } = slot;
      return { data: { outcome: 'created', link: { ...coordinates, release: ref, accountArtifactId } } };
    });
    const expected = ['android', 'ios', 'web'];
    const originalSources = (await oldStore.readAvailabilityInventory()).accountExecutableSources;
    if (!originalSources) throw new Error('Expected the original Account executable inventory');
    await publishInstalledAccountExecutables(binding, originalSources);
    expect(publications.splice(0).sort(), JSON.stringify(accountReads)).toEqual(expected);

    vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', join(root, 'managed-install'));
    const store = createPluginRegistryStateStore({ happyHomeDir });
    await rm(locator);
    await store.initialize();
    await rm(generation.rootPath, { recursive: true, force: true });
    const [inventory, named] = await Promise.all([
      store.readAvailabilityInventory().then(value => value.accountExecutableSources),
      store.readAccountExecutableSources([pluginId]),
    ]);
    if (!inventory) throw new Error('Expected the recovered Account executable inventory');
    await publishInstalledAccountExecutables(binding, inventory);
    const inventoryPublications = publications.splice(0).sort();
    await publishInstalledAccountExecutables(binding, named);
    expect([inventoryPublications, publications.sort()]).toEqual([expected, expected]);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});
