import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { unexpectedProjectNativeAdapterResolution } from "@/plugins/testkit/unexpectedProjectNativeAdapterResolution";
import { unexpectedCaptureSourceResolution } from "@/plugins/testkit/unexpectedCaptureSourceResolution";
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PluginInstallReviewPrincipalDigestSchema,
  PluginInstallReviewPrincipalPresentationV1Schema,
  PluginManifestV2Schema,
  normalizePluginReleaseFactsV1,
} from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { resolvePredecessorPluginStorePaths } from '../state.testkit';
import { PluginStateFileV1Schema } from '../state';
import {
  createArchivePluginDistributionIdentity,
  createLocalPathPluginDistributionIdentity,
  createNpmPluginDistributionIdentity,
  createPluginTrustRecord,
} from '../install/trustIdentity';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { readInstalledPluginCatalog, readInstalledPluginCatalogEntry } from '@/plugins/projection/catalog/installed';
import { readPluginRegistryCommitRecord } from './commitRecord';
import { PREDECESSOR_PLUGIN_REGISTRY_COMMIT_RECORD_BYTES } from './currentState.testkit';
import {
  createPluginRegistryStateStore,
  readCurrentPluginRegistryEnablement,
  type CommitPluginRegistryInstallationInput,
  type PreparedPluginRegistryRuntime,
  type PluginRegistryRuntimeLifecycle,
} from './currentState';
import {
  persistInstallationStateRevision,
  prepareOwnedImmutablePluginGeneration,
  readInstallationStateRevision,
} from './generationStore';
import { derivePluginInstallReviewPrincipalDigest } from '../../daemon/installReviewPrincipal';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, readFile: vi.fn(fs.readFile) };
});

const TEST_RUNTIME_LIFECYCLE: PluginRegistryRuntimeLifecycle = Object.freeze({
  prepare: async () => Object.freeze({
    abort: async () => undefined,
    adopt: async () => undefined,
  }),
});


const INSTALL_REVIEW_PRESENTATION_A = PluginInstallReviewPrincipalPresentationV1Schema.parse({
  v: 1,
  packageIdentity: { pluginId: 'acme.registry.plugin', packageName: null },
  distributionIdentity: { kind: 'path', development: false },
});
const INSTALL_REVIEW_PRESENTATION_B = PluginInstallReviewPrincipalPresentationV1Schema.parse({
  ...INSTALL_REVIEW_PRESENTATION_A,
  distributionIdentity: { kind: 'path', development: true },
});
const INSTALL_REVIEW_PRINCIPAL_A = derivePluginInstallReviewPrincipalDigest(
  INSTALL_REVIEW_PRESENTATION_A,
);
const INSTALL_REVIEW_PRINCIPAL_B = derivePluginInstallReviewPrincipalDigest(
  INSTALL_REVIEW_PRESENTATION_B,
);

type TestPluginRegistryInstallationInput = Omit<
  CommitPluginRegistryInstallationInput,
  'preparedGeneration' | 'approvedAuthorityManifest'
> & Readonly<{
  sourceRootPath: string;
  manifestRelativePath: string;
  createdAtMs?: number;
}>;

async function installPreparedCandidate(
  store: ReturnType<typeof createPluginRegistryStateStore>,
  input: TestPluginRegistryInstallationInput,
) {
  const { sourceRootPath, manifestRelativePath, createdAtMs, ...installation } = input;
  const preparedGeneration = await prepareOwnedImmutablePluginGeneration({
    paths: store.paths,
    pluginId: input.pluginId,
    sourceRootPath,
    manifestRelativePath,
    distribution: input.trust.distribution,
    updatePolicy: input.updatePolicy,
    createdAtMs: createdAtMs ?? Date.now(),
  });
  try {
    return await store.install({
      ...installation,
      approvedAuthorityManifest: PluginManifestV2Schema.parse(createPluginManifestV2Fixture({
        id: input.pluginId,
        version: input.catalogRecord.install.manifestVersion,
      })),
      preparedGeneration,
    });
  } finally {
    await preparedGeneration.cleanup();
  }
}

async function createRevisionTaggedRuntimeRegistry(): Promise<ResolvedExecutablePluginRuntimeRegistry> {
  return {
        ...await resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}), pluginIds: [] }),
    claimReleaseLessDeclarations: async () => undefined,
    contributes: createResolvedContributionRegistry({}),
    hookHandlersByHookId: new Map(),
    agentRuntimesByAgentId: new Map(),
    scmHostingProvidersById: new Map(),
    pluginDiagnosticsByPluginId: Object.freeze({}),
    activatedPluginIds: new Set(),
    activateContributionsOnDemand: async () => [],
    resolveCaptureSource: unexpectedCaptureSourceResolution,
    resolveProjectNativeAdapter: unexpectedProjectNativeAdapterResolution,
    resolvePromptAssetBlocks: async () => [],
    addRuntimeDisposable: (_pluginId, disposable) => disposable,
    createAgentInvocationServices: async () => createUnavailablePluginServices(),
    retireConsumers: () => undefined,
    dispose: async () => undefined,
  };
}

describe('PluginRegistryStateStore', () => {
  it('reuses unchanged committed catalog data and observes the current bundled enablement', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-current-enablement-'));
    const store = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle: TEST_RUNTIME_LIFECYCLE });
    const read = () => readCurrentPluginRegistryEnablement(store.paths);
    const pluginId = 'happier.scm.forge.github';
    try {
      expect(await read()).toBeNull();
      await store.setEnabledWithResult(pluginId, false);
      const disabled = await read();
      expect(disabled?.bundledPluginEnabledById[pluginId]).toBe(false);
      expect((await read())?.state).toBe(disabled?.state);

      await store.setEnabledWithResult(pluginId, true);
      expect((await read())?.bundledPluginEnabledById[pluginId]).toBeUndefined();
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('ignores retired health keys without retaining a dynamic migration reader or rewriting the retained revision', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-empty-bootstrap-migration-'));
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      owner: { pid: 42, instanceId: 'daemon-migration' },
      nowMs: () => 10,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
    });
    const predecessorRevisionId = 'state-predecessor-empty';
    const predecessorRevisionPath = join(
      store.paths.stateRevisionsDir,
      predecessorRevisionId,
      'plugin-installations.v1.json',
    );
    const predecessorRevision = {
      t: 'happier_plugin_installations_v1',
      schemaVersion: 1,
      revisionId: predecessorRevisionId,
      createdAtMs: 1,
      plugins: {},
      health: {},
      rollbackRetention: [],
      healthTombstones: [],
      runtimeCatalog: {
        t: 'happier_plugin_state_v1',
        schemaVersion: 1,
        plugins: {},
      },
      retainedRuntimeCatalog: {},
    };
    await mkdir(join(store.paths.stateRevisionsDir, predecessorRevisionId), { recursive: true });
    await mkdir(store.paths.stateDir, { recursive: true });
    await writeFile(predecessorRevisionPath, JSON.stringify(predecessorRevision), 'utf8');
    await writeFile(store.paths.registryCurrentFilePath, JSON.stringify({
      t: 'happier_plugin_registry_commit_v1',
      schemaVersion: 1,
      revision: 0,
      transactionId: 'predecessor-bootstrap',
      baseRevision: null,
      installationState: { revisionId: predecessorRevisionId },
      pluginOccurrenceIds: {},
      createdAtMs: 1,
      creator: { pid: 7, instanceId: 'daemon-predecessor' },
    }), 'utf8');

    await expect(store.initialize()).resolves.toEqual(predecessorRevision.runtimeCatalog);

    // Once startup surfaces have reconciled, initialization needs only the
    // current snapshot. Reconciliation must follow a newly observed commit.
    const pointerReads = () => vi.mocked(readFile).mock.calls
      .filter(([path]) => path === store.paths.registryCurrentFilePath).length;
    const previousReads = pointerReads();
    await expect(store.initialize()).resolves.toEqual(predecessorRevision.runtimeCatalog);
    expect(pointerReads() - previousReads).toBe(1);

    const current = await readPluginRegistryCommitRecord(store.paths);
    expect(current).toMatchObject({
      revision: 0,
      baseRevision: null,
      pluginOccurrenceIds: {},
    });
    expect(current?.installationState.revisionId).toBe(predecessorRevisionId);
    await expect(readFile(predecessorRevisionPath, 'utf8')).resolves.toBe(
      JSON.stringify(predecessorRevision),
    );
  });

  it('reads an empty predecessor catalog without reconciling it as installation authority', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-predecessor-state-zero-'));
    const apply = vi.fn(async () => {});
    const onReconciliationPending = vi.fn();
    const store = createPluginRegistryStateStore({ happyHomeDir, onReconciliationPending,
      reconciliationSurfaces: [{ name: 'predecessor-test', apply }] });
    const runtimeCatalog = PluginStateFileV1Schema.parse({ t: 'happier_plugin_state_v1', schemaVersion: 1, plugins: {} });
    try {
      const installationState = await persistInstallationStateRevision({ paths: store.paths, state: {
        t: 'happier_plugin_installations_v1', schemaVersion: 1, revisionId: 'state-0', createdAtMs: 1,
        plugins: {}, rollbackRetention: [], runtimeCatalog,
      } });
      await mkdir(store.paths.stateDir, { recursive: true });
      await writeFile(store.paths.registryCurrentFilePath, JSON.stringify({
        t: 'happier_plugin_registry_commit_v1', schemaVersion: 1, revision: 0,
        transactionId: 'predecessor-state-zero', baseRevision: null, installationState,
        pluginOccurrenceIds: {}, createdAtMs: 1, creator: { pid: 7, instanceId: 'daemon-predecessor' },
      }));

      await expect(store.initialize()).resolves.toEqual(runtimeCatalog);
      expect(apply).not.toHaveBeenCalled();
      expect(onReconciliationPending).toHaveBeenCalledWith(expect.objectContaining({
        operation: 'startup', pendingSurfaces: ['reconciliation'],
      }));
    } finally {
      await rm(happyHomeDir, { recursive: true });
    }
  });

  it('adopts the supplied immutable candidate and never re-materializes the reviewed source', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-owned-candidate-'));
    const pluginId = 'acme.owned-candidate';
    const pluginRoot = join(happyHomeDir, 'author-plugin');
    const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export const candidate = "reviewed";\n', 'utf8');
    await writeFile(manifestPath, JSON.stringify({ id: pluginId, version: '1.0.0' }), 'utf8');
    const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
    const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
    const catalogRecord = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        [pluginId]: {
          source: {
            kind: 'path',
            locator: pluginRoot,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
            resolvedPath: pluginRoot,
            manifestPath,
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
          state: { enabled: true },
        },
      },
    }).plugins[pluginId]!;
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
    });
    const preparedGeneration = await prepareOwnedImmutablePluginGeneration({
      paths: store.paths,
      pluginId,
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      distribution,
      updatePolicy: 'allowed',
      createdAtMs: 1,
    });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export const candidate = "later";\n', 'utf8');

    await expect(store.install({
      pluginId,
      catalogRecord,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
      approvedAuthorityManifest: PluginManifestV2Schema.parse(createPluginManifestV2Fixture({ id: pluginId })),
      admittedIntegrity: `sha256-${Buffer.alloc(32, 1).toString('base64')}`,
      preparedGeneration,
    })).rejects.toThrow(/local path.*acquisition integrity/i);

    await expect(store.install({
      pluginId,
      catalogRecord,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
      approvedAuthorityManifest: PluginManifestV2Schema.parse(createPluginManifestV2Fixture({ id: pluginId })),
      preparedGeneration,
    })).resolves.toMatchObject({
      status: 'committed',
      record: {
        pluginOccurrenceIds: {
          [pluginId]: preparedGeneration.reference,
        },
      },
    });
    await preparedGeneration.cleanup();

    await expect(readFile(join(preparedGeneration.rootPath, 'daemon.mjs'), 'utf8'))
      .resolves.toContain('"reviewed"');
    await expect(store.read()).resolves.toMatchObject({
      plugins: {
        [pluginId]: {
          source: { resolvedPath: preparedGeneration.rootPath },
        },
      },
    });
    await expect(store.readSnapshot()).resolves.toMatchObject({
      admittedIntegrityByPluginId: {},
    });
  });

  it('persists verified npm acquisition integrity in the same committed snapshot as its generation', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-admitted-integrity-'));
    const pluginId = 'acme.npm-integrity';
    const pluginRoot = join(happyHomeDir, 'npm-plugin');
    const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
    const admittedIntegrity = `sha512-${Buffer.alloc(64, 7).toString('base64')}`;
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n', 'utf8');
    const normalizedManifest = createPluginManifestV2Fixture({ id: pluginId, version: '1.0.0' });
    await writeFile(manifestPath, JSON.stringify(normalizedManifest), 'utf8');

    const distribution = createNpmPluginDistributionIdentity({
      registryOrigin: 'https://registry.npmjs.org',
      packageName: '@acme/npm-integrity',
    });
    const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
    const catalogRecord = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        [pluginId]: {
          source: {
            kind: 'package',
            locator: '@acme/npm-integrity',
            trustPolicy: 'prompt',
            installPolicy: 'managed_install',
            resolvedVersion: '1.0.0',
            resolvedPath: pluginRoot,
            manifestPath,
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'managed_install', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
          state: { enabled: true },
        },
      },
    }).plugins[pluginId]!;
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
    });
    const archiveDigestSha256 = `sha256:${'a'.repeat(64)}` as const;
    const availability = {
      sourceClass: 'registryPackage' as const,
      portableRelease: true,
      release: normalizePluginReleaseFactsV1({
        ref: { pluginId, version: '1.0.0' },
        archiveDigestSha256,
        normalizedManifest,
        collectionContracts: [],
        uiSlots: [{
          contributionId: 'panel',
          artifactId: 'panel-bundle',
          tier: 'reactNative',
          platform: 'ios',
          artifactDigest: `sha256:${'b'.repeat(64)}`,
          hostUiApiRange: '^1.0.0',
        }],
        packageAssetArchive: {
          archiveDigestSha256: `sha256:${'d'.repeat(64)}`,
          resources: [],
        },
      }),
    } satisfies NonNullable<TestPluginRegistryInstallationInput['availability']>;

    await expect(installPreparedCandidate(store, {
      pluginId,
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
      admittedIntegrity,
      availability,
    })).resolves.toMatchObject({ status: 'committed' });

    await expect(store.readSnapshot()).resolves.toMatchObject({
      revision: 1,
      state: { plugins: { [pluginId]: expect.anything() } },
      pluginOccurrenceIds: {
        [pluginId]: { immutableGenerationId: expect.any(String) },
      },
      admittedIntegrityByPluginId: {
        [pluginId]: admittedIntegrity,
      },
    });
    await expect(readInstalledPluginCatalog({ happyHomeDir })).resolves.toEqual([
      expect.objectContaining({
        pluginId,
        admittedIntegrity,
      }),
    ]);
    const availabilityInventory = await store.readAvailabilityInventory();
    expect(availabilityInventory.materializations[0]).not.toHaveProperty('releaseFacts');
    expect(availabilityInventory).toMatchObject({
      revision: 1,
      releasePublications: [{
        sourceClass: 'registryPackage',
        facts: {
          ref: { pluginId, version: '1.0.0' },
          archiveDigestSha256,
        },
      }],
      materializations: [{
        materializationId: expect.stringMatching(/^materialization-/u),
        pluginId,
        version: '1.0.0',
        sourceClass: 'registryPackage',
        portableRelease: true,
        archiveDigestSha256,
        uiArtifacts: [{
          contributionId: 'panel',
          artifactId: 'panel-bundle',
          tier: 'reactNative',
          platform: 'ios',
          artifactDigest: `sha256:${'b'.repeat(64)}`,
        }],
        enabled: true,
        trustState: 'trusted',
        observedAt: expect.any(Number),
      }],
    });
    const publishedRelease = availabilityInventory.releasePublications[0]?.facts;
    if (!publishedRelease) throw new Error('Expected a portable release publication.');
    const publishedEngines = publishedRelease.normalizedManifest.engines;
    if (!publishedEngines) throw new Error('Expected a normalized manifest engines declaration.');
    expect(Object.isFrozen(publishedRelease)).toBe(true);
    expect(Object.isFrozen(publishedRelease.normalizedManifest)).toBe(true);
    expect(Object.isFrozen(publishedEngines)).toBe(true);
    expect(Object.isFrozen(publishedRelease.packageAssetArchive)).toBe(true);
    expect(() => Object.assign(publishedEngines, {
      happier: '^99.0.0',
    })).toThrow(TypeError);
    const firstCommit = await readPluginRegistryCommitRecord(store.paths);
    if (!firstCommit) throw new Error('Expected the first committed availability revision');
    await expect(store.readAvailabilityInventoryForCommit(firstCommit)).resolves.toMatchObject({
      revision: 1,
      materializations: [{ enabled: true }],
    });
    // The next commit replaces it; its files are swept then (5c4554425d7).
    await store.setEnabled(pluginId, false);
    await expect(store.readAvailabilityInventory()).resolves.toMatchObject({
      revision: 2,
      materializations: [{ enabled: false }],
    });
  });

  it('commits an allowed npm installation from the trusted npm channel alone', async () => {
    // Curation is discovery and recommendation. There is no curated source
    // binding to require, and withdrawing one could never have disabled this
    // installed code.
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-update-allowed-'));
    const pluginId = 'acme.curated-auto';
    const pluginRoot = join(happyHomeDir, 'npm-plugin');
    const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n', 'utf8');
    await writeFile(
      manifestPath,
      JSON.stringify(createPluginManifestV2Fixture({ id: pluginId, version: '1.0.0' })),
      'utf8',
    );

    const distribution = createNpmPluginDistributionIdentity({
      registryOrigin: 'https://registry.npmjs.org',
      packageName: '@acme/curated-auto',
    });
    const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
    const catalogRecord = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        [pluginId]: {
          source: {
            kind: 'package',
            locator: '@acme/curated-auto',
            trustPolicy: 'prompt',
            installPolicy: 'managed_install',
            resolvedVersion: '1.0.0',
            resolvedPath: pluginRoot,
            manifestPath,
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'managed_install', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
          state: { enabled: true },
        },
      },
    }).plugins[pluginId]!;
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
    });
    const input = {
      pluginId,
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord,
      trust,
      updatePolicy: 'allowed' as const,
      optionalAccess: [],
    };

    await expect(installPreparedCandidate(store, input)).resolves.toMatchObject({ status: 'committed' });
    await expect(store.read()).resolves.toMatchObject({
      plugins: {
        [pluginId]: { install: { updatePolicy: 'allowed', trust } },
      },
    });
  });

  it('publishes a hard running-Session disposition after durable commit even when runtime adoption fails', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-hard-adoption-failure-'));
    const pluginId = 'acme.hard-adoption-failure';
    const pluginRoot = join(happyHomeDir, pluginId);
    const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n', 'utf8');
    await writeFile(manifestPath, JSON.stringify(createPluginManifestV2Fixture({
      id: pluginId,
      entrypoints: { daemon: './daemon.mjs' },
    })), 'utf8');
    const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
    const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
    const catalogRecord = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        [pluginId]: {
          source: {
            kind: 'path',
            locator: pluginRoot,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
            resolvedPath: pluginRoot,
            manifestPath,
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
          state: { enabled: true },
        },
      },
    }).plugins[pluginId]!;
    const events: string[] = [];
    const runtimeLifecycle: PluginRegistryRuntimeLifecycle = {
      async prepare(candidate): Promise<PreparedPluginRegistryRuntime> {
        const prepared: PreparedPluginRegistryRuntime & Readonly<{
          notifyDurableRunningSessionDisposition(record: Readonly<{ revision: number }>): void;
        }> = Object.freeze({
          abort: async () => undefined,
          notifyDurableRunningSessionDisposition(record) {
            events.push(`notify:${record.revision}:${candidate.runningSessionDisposition}`);
          },
          async adopt(record) {
            events.push(`adopt:${record.revision}:${candidate.runningSessionDisposition}`);
            if (candidate.runningSessionDisposition === 'revokeRunningSessions') {
              throw new Error('fixture adoption unavailable');
            }
          },
        });
        return prepared;
      },
    };
    const onApplied = vi.fn();
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle,
      onApplied,
    });
    await installPreparedCandidate(store, {
      pluginId,
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
    });
    events.length = 0;
    onApplied.mockClear();

    await expect(store.uninstallWithResult(pluginId)).resolves.toMatchObject({
      transaction: {
        status: 'outcomeUnknown',
        phase: 'adoption',
      },
    });
    expect(events).toEqual([
      'notify:2:revokeRunningSessions',
      'adopt:2:revokeRunningSessions',
    ]);
    expect(onApplied).not.toHaveBeenCalled();
    await expect(readPluginRegistryCommitRecord(store.paths)).resolves.toMatchObject({ revision: 2 });
  });

  it('lets running Sessions finish when the user disables their own plugin, and new Sessions see it disabled', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-disable-retains-'));
    const pluginId = 'acme.disable-retains';
    const pluginRoot = join(happyHomeDir, pluginId);
    const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n', 'utf8');
    await writeFile(manifestPath, JSON.stringify(createPluginManifestV2Fixture({
      id: pluginId,
      entrypoints: { daemon: './daemon.mjs' },
    })), 'utf8');
    const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
    const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
    const catalogRecord = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        [pluginId]: {
          source: {
            kind: 'path',
            locator: pluginRoot,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
            resolvedPath: pluginRoot,
            manifestPath,
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
          state: { enabled: true },
        },
      },
    }).plugins[pluginId]!;
    const events: string[] = [];
    const runtimeLifecycle: PluginRegistryRuntimeLifecycle = {
      async prepare(candidate): Promise<PreparedPluginRegistryRuntime> {
        const prepared: PreparedPluginRegistryRuntime & Readonly<{
          notifyDurableRunningSessionDisposition(record: Readonly<{ revision: number }>): void;
        }> = Object.freeze({
          abort: async () => undefined,
          notifyDurableRunningSessionDisposition(record) {
            events.push(`notify:${record.revision}:${candidate.runningSessionDisposition}`);
          },
          async adopt(record) {
            events.push(`adopt:${record.revision}:${candidate.runningSessionDisposition}`);
            if (candidate.runningSessionDisposition === 'revokeRunningSessions') {
              throw new Error('fixture adoption unavailable');
            }
          },
        });
        return prepared;
      },
    };
    const onApplied = vi.fn();
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle,
      onApplied,
    });
    await installPreparedCandidate(store, {
      pluginId,
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
    });
    events.length = 0;
    onApplied.mockClear();
    const before = await readPluginRegistryCommitRecord(store.paths);
    if (!before) throw new Error('Expected installed commit');
    const fenceBefore = (await readInstallationStateRevision({
      paths: store.paths, reference: before.installationState, commit: before,
    })).hardRevocationRevisions?.[pluginId];

    await expect(store.setEnabledWithResult(pluginId, false)).resolves.toMatchObject({
      transaction: { status: 'committed' },
    });
    // Running Sessions keep their admitted plugin generation: no revoke, no fence advance.
    expect(events).toEqual([
      'notify:2:retainRunningSessions',
      'adopt:2:retainRunningSessions',
    ]);
    const after = await readPluginRegistryCommitRecord(store.paths);
    if (!after) throw new Error('Expected disable commit');
    const afterState = await readInstallationStateRevision({
      paths: store.paths, reference: after.installationState, commit: after,
    });
    expect(afterState.hardRevocationRevisions?.[pluginId]).toBe(fenceBefore);
    // New Sessions are admitted from this catalog, where the plugin is now disabled.
    await expect(store.read()).resolves.toMatchObject({
      plugins: { [pluginId]: { state: { enabled: false } } },
    });
  });

  it('advances the hard-revocation fence across repeated integrity failures without resetting it on replacement', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-hard-revocation-fence-'));
    const pluginId = 'acme.hard-revocation-fence';
    const pluginRoot = join(happyHomeDir, pluginId);
    const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n', 'utf8');
    await writeFile(manifestPath, JSON.stringify(createPluginManifestV2Fixture({
      id: pluginId,
      entrypoints: { daemon: './daemon.mjs' },
    })), 'utf8');
    const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
    const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
    const catalogRecord = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        [pluginId]: {
          source: {
            kind: 'path',
            locator: pluginRoot,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
            resolvedPath: pluginRoot,
            manifestPath,
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
          state: { enabled: true },
        },
      },
    }).plugins[pluginId]!;
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
      runHardRevocationCurrentnessChange: async (_pluginId, change) => {
        await change({ onApplied: () => undefined });
      },
    });

    await installPreparedCandidate(store, {
      pluginId,
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
    });
    const firstInstallCommit = await readPluginRegistryCommitRecord(store.paths);
    if (!firstInstallCommit) throw new Error('Expected first plugin installation commit');
    const generationG = firstInstallCommit.pluginOccurrenceIds[pluginId]?.immutableGenerationId;
    if (!generationG) throw new Error('Expected first immutable generation');

    await store.hardRevokeRunningSessionsForGenerationIntegrityFailure({
      pluginId,
      immutableGenerationId: generationG,
    });
    const firstHardRevocationCommit = await readPluginRegistryCommitRecord(store.paths);
    if (!firstHardRevocationCommit) throw new Error('Expected first hard-revocation commit');
    const firstHardRevocationState = await readInstallationStateRevision({
      paths: store.paths,
      reference: firstHardRevocationCommit.installationState,
      commit: firstHardRevocationCommit,
    });
    expect(firstHardRevocationState.hardRevocationRevisions?.[pluginId])
      .toBe(firstHardRevocationCommit.revision);

    await store.hardRevokeRunningSessionsForGenerationIntegrityFailure({
      pluginId,
      immutableGenerationId: generationG,
    });
    const repeatedHardRevocationCommit = await readPluginRegistryCommitRecord(store.paths);
    if (!repeatedHardRevocationCommit) throw new Error('Expected repeated hard-revocation commit');
    const repeatedHardRevocationState = await readInstallationStateRevision({
      paths: store.paths,
      reference: repeatedHardRevocationCommit.installationState,
      commit: repeatedHardRevocationCommit,
    });
    expect(repeatedHardRevocationCommit.revision)
      .toBeGreaterThan(firstHardRevocationCommit.revision);
    expect(repeatedHardRevocationState.hardRevocationRevisions?.[pluginId])
      .toBe(repeatedHardRevocationCommit.revision);

    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() { return "replacement"; }\n', 'utf8');
    await installPreparedCandidate(store, {
      pluginId,
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
    });
    const replacementCommit = await readPluginRegistryCommitRecord(store.paths);
    if (!replacementCommit) throw new Error('Expected replacement plugin installation commit');
    const replacementState = await readInstallationStateRevision({
      paths: store.paths,
      reference: replacementCommit.installationState,
      commit: replacementCommit,
    });
    expect(replacementState.hardRevocationRevisions?.[pluginId])
      .toBe(repeatedHardRevocationCommit.revision);
    const generationH = replacementCommit.pluginOccurrenceIds[pluginId]?.immutableGenerationId;
    if (!generationH) throw new Error('Expected replacement immutable generation');
    expect(generationH).not.toBe(generationG);

    await store.hardRevokeRunningSessionsForGenerationIntegrityFailure({
      pluginId,
      immutableGenerationId: generationH,
    });
    const secondHardRevocationCommit = await readPluginRegistryCommitRecord(store.paths);
    if (!secondHardRevocationCommit) throw new Error('Expected second hard-revocation commit');
    const secondHardRevocationState = await readInstallationStateRevision({
      paths: store.paths,
      reference: secondHardRevocationCommit.installationState,
      commit: secondHardRevocationCommit,
    });
    expect(secondHardRevocationState.hardRevocationRevisions?.[pluginId])
      .toBe(secondHardRevocationCommit.revision);
  });

  it('does not let a delayed older commit replace the runtime registry adopted for a newer desired revision', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-adoption-order-'));
    const reloadController = createPluginReloadController();
    let releaseOlderAdoption!: () => void;
    const olderAdoptionBlocked = new Promise<void>((resolve) => {
      releaseOlderAdoption = resolve;
    });
    let signalOlderCommit!: () => void;
    const olderCommitReachedAdoption = new Promise<void>((resolve) => {
      signalOlderCommit = resolve;
    });
    const registriesByRevision = new Map<number, ResolvedExecutablePluginRuntimeRegistry>();
    const runtimeLifecycle: PluginRegistryRuntimeLifecycle = {
      async prepare(candidate) {
        const registry = (await createRevisionTaggedRuntimeRegistry());
        return {
          abort: async () => undefined,
          async adopt(record) {
            registriesByRevision.set(record.revision, registry);
            if (record.revision === 1) {
              signalOlderCommit();
              await olderAdoptionBlocked;
            }
            await reloadController.adoptPreparedRuntimeRegistry({
              registry,
              changedPluginIds: candidate.changedPluginIds,
              durableRevision: record.revision,
              runningSessionDisposition: candidate.runningSessionDisposition,
            });
          },
        };
      },
    };
    const firstStore = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    const secondStore = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    await firstStore.initialize();
    const createInstallInput = async (pluginId: string) => {
      const pluginRoot = join(happyHomeDir, pluginId);
      await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
      await writeFile(
        join(pluginRoot, '.happier-plugin', 'plugin.json'),
        JSON.stringify({ id: pluginId, version: '1.0.0' }),
        'utf8',
      );
      const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
      const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
      const catalogRecord = PluginStateFileV1Schema.parse({
        t: 'happier_plugin_state_v1',
        schemaVersion: 1,
        plugins: {
          [pluginId]: {
            source: {
              kind: 'path',
              locator: pluginRoot,
              trustPolicy: 'local_trusted',
              installPolicy: 'link',
              resolvedPath: pluginRoot,
              manifestPath: join(pluginRoot, '.happier-plugin', 'plugin.json'),
            },
            compatibility: { status: 'compatible', diagnostics: [] },
            install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
            state: { enabled: true },
          },
        },
      }).plugins[pluginId]!;
      return {
        pluginId,
        sourceRootPath: pluginRoot,
        manifestRelativePath: '.happier-plugin/plugin.json',
        catalogRecord,
        trust,
        updatePolicy: 'allowed' as const,
        optionalAccess: Object.freeze([]),
      };
    };
    const [firstInstall, secondInstall] = await Promise.all([
      createInstallInput('acme.first'),
      createInstallInput('acme.second'),
    ]);

    const olderChange = installPreparedCandidate(firstStore, firstInstall);
    await olderCommitReachedAdoption;

    const newerChange = await installPreparedCandidate(secondStore, secondInstall);
    expect(newerChange).toMatchObject({ status: 'committed', record: { revision: 2 } });
    expect(reloadController.getState().activeRegistry).toBe(registriesByRevision.get(2));

    releaseOlderAdoption();
    await expect(olderChange).resolves.toMatchObject({
      status: 'outcomeUnknown',
      record: { revision: 1 },
      phase: 'adoption',
    });

    await expect(readPluginRegistryCommitRecord(firstStore.paths)).resolves.toMatchObject({
      revision: 2,
    });
    expect(reloadController.getState().activeRegistry).toBe(registriesByRevision.get(2));
  });

  it('allows pure reads but rejects explicit mutations without a runtime lifecycle', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-runtime-required-'));
    const store = createPluginRegistryStateStore({ happyHomeDir });

    const current = await store.read();
    expect(current.plugins).toEqual({});
    await expect(store.update(() => current)).rejects.toThrow(/runtime lifecycle/i);
    await expect(store.write(current)).rejects.toThrow(/runtime lifecycle/i);
    await expect(store.rollback('acme.missing')).rejects.toThrow(/runtime lifecycle/i);
    await expect(store.uninstall('acme.missing')).rejects.toThrow(/runtime lifecycle/i);
    await expect(store.readSnapshot()).resolves.toMatchObject({ revision: -1, state: current });
    await expect(readPluginRegistryCommitRecord(store.paths)).resolves.toBeNull();
  });

  it('preserves a typed daemon runtime preparation failure without publishing the install', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-runtime-prepare-reject-'));
    const pluginRoot = join(happyHomeDir, 'rejected-plugin');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export const activate = () => undefined;\n', 'utf8');
    await writeFile(
      join(pluginRoot, '.happier-plugin', 'plugin.json'),
      JSON.stringify({ id: 'acme.rejected.plugin', version: '1.0.0' }),
      'utf8',
    );

    const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
    const trust = createPluginTrustRecord({
      pluginId: 'acme.rejected.plugin',
      distribution,
      approvedAtMs: 1,
    });
    const record = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        'acme.rejected.plugin': {
          source: {
            kind: 'path',
            locator: pluginRoot,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
            resolvedPath: pluginRoot,
            manifestPath: join(pluginRoot, '.happier-plugin', 'plugin.json'),
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
          state: { enabled: true },
        },
      },
    }).plugins['acme.rejected.plugin']!;
    let preparedCandidates = 0;
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle: {
        prepare: async (candidate) => {
          preparedCandidates += 1;
          expect(candidate.changedPluginIds).toEqual(['acme.rejected.plugin']);
          await readFile(join(pluginRoot, 'missing-runtime-output.mjs'));
          throw new Error('Expected the missing runtime output read to fail');
        },
      },
    });

    await expect(installPreparedCandidate(store, {
      pluginId: 'acme.rejected.plugin',
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord: record,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
    })).rejects.toMatchObject({ code: 'ENOENT' });

    expect(preparedCandidates).toBe(1);
    await expect(readPluginRegistryCommitRecord(store.paths)).resolves.toMatchObject({
      revision: 0,
      pluginOccurrenceIds: {},
    });
  });

  it('aborts a retained activation once when a different-plugin conflict cannot rebase', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-rebase-reject-'));
    const createInstallInput = async (pluginId: string) => {
      const pluginRoot = join(happyHomeDir, pluginId);
      await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
      await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n', 'utf8');
      await writeFile(
        join(pluginRoot, '.happier-plugin', 'plugin.json'),
        JSON.stringify(createPluginManifestV2Fixture({
          schemaVersion: 2,
          id: pluginId,
          version: '1.0.0',
          displayName: pluginId,
          description: 'Rebase rejection fixture',
          engines: { happier: '^0.3.0' },
          runtime: { apiVersion: 1 },
          entrypoints: { daemon: './daemon.mjs' },
          hostAccess: { required: [], optional: [] },
          contributes: {},
        })),
        'utf8',
      );
      const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
      const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
      const catalogRecord = PluginStateFileV1Schema.parse({
        t: 'happier_plugin_state_v1',
        schemaVersion: 1,
        plugins: {
          [pluginId]: {
            source: {
              kind: 'path',
              locator: pluginRoot,
              trustPolicy: 'prompt',
              installPolicy: 'link',
              resolvedPath: pluginRoot,
              manifestPath: join(pluginRoot, '.happier-plugin', 'plugin.json'),
            },
            compatibility: { status: 'compatible', diagnostics: [] },
            install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
            state: { enabled: true },
          },
        },
      }).plugins[pluginId]!;
      return {
        pluginId,
        sourceRootPath: pluginRoot,
        manifestRelativePath: '.happier-plugin/plugin.json',
        catalogRecord,
        trust,
        updatePolicy: 'allowed' as const,
        optionalAccess: Object.freeze([]),
      };
    };
    const [first, second] = await Promise.all([
      createInstallInput('acme.rebase.first'),
      createInstallInput('acme.rebase.second'),
    ]);
    let preparationCount = 0;
    let releaseInitialPreparations!: () => void;
    const initialPreparationsReady = new Promise<void>((resolve) => {
      releaseInitialPreparations = resolve;
    });
    const abortsByPluginId = new Map<string, number>();
    const runtimeLifecycle: PluginRegistryRuntimeLifecycle = {
      async prepare(candidate) {
        preparationCount += 1;
        if (preparationCount <= 2) {
          if (preparationCount === 2) releaseInitialPreparations();
          await initialPreparationsReady;
        }
        const pluginId = candidate.changedPluginIds[0]!;
        return {
          async abort() {
            abortsByPluginId.set(pluginId, (abortsByPluginId.get(pluginId) ?? 0) + 1);
          },
          async adopt() {},
          async rebase() {
            throw new Error(`rebase rejected for ${pluginId}`);
          },
        };
      },
    };
    const firstStore = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    const secondStore = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    await firstStore.initialize();

    const results = await Promise.allSettled([
      installPreparedCandidate(firstStore, first),
      installPreparedCandidate(secondStore, second),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(rejected?.reason).toEqual(expect.objectContaining({
      message: expect.stringMatching(/rebase rejected/i),
    }));
    expect([...abortsByPluginId.values()]).toEqual([1]);
    await expect(readPluginRegistryCommitRecord(firstStore.paths)).resolves.toMatchObject({
      revision: 1,
    });
  });

  it('initializes an empty canonical registry without importing the unpublished predecessor file', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-state-cutover-'));
    const paths = resolvePredecessorPluginStorePaths({ happyHomeDir });
    const pluginRoot = join(happyHomeDir, 'verified-predecessor-plugin');
    const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export const imported = true;\n', 'utf8');
    await writeFile(manifestPath, JSON.stringify(createPluginManifestV2Fixture({
      schemaVersion: 2,
      id: 'acme.imported.plugin',
      version: '1.0.0',
      displayName: 'Imported plugin',
      description: 'Verified predecessor import fixture',
      engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
      entrypoints: { daemon: './daemon.mjs' },
      hostAccess: { required: [], optional: [] },
      contributes: {},
    })), 'utf8');
    const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
    const trust = createPluginTrustRecord({ pluginId: 'acme.imported.plugin', distribution, approvedAtMs: 1 });
    const verifiedRecord = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        'acme.imported.plugin': {
          source: {
            kind: 'path',
            locator: pluginRoot,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
            resolvedPath: pluginRoot,
            manifestPath,
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
          state: { enabled: true },
        },
      },
    }).plugins['acme.imported.plugin']!;
    const predecessor = {
      t: 'happier_plugin_state_v1' as const,
      schemaVersion: 1 as const,
      plugins: {
        'acme.imported.plugin': verifiedRecord,
        'acme.malformed.plugin': { state: { enabled: true } },
      },
    };
    await mkdir(paths.stateDir, { recursive: true });
    await writeFile(paths.stateFilePath, JSON.stringify(predecessor), { encoding: 'utf8', flag: 'wx' });

    const store = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
    });
    const imported = await store.initialize();
    expect(imported.plugins).toEqual({});
    const importCommit = await readPluginRegistryCommitRecord(paths);
    expect(importCommit).toMatchObject({
      revision: 0,
      pluginOccurrenceIds: {},
    });

    await expect(readFile(paths.stateFilePath, 'utf8')).resolves.toBe(JSON.stringify(predecessor));
    await expect(store.read()).resolves.toEqual(imported);
  });

  it.each([false, true])('persists source-in-place development authority without retaining portable release facts (replaces archive=%s)', async (replacesArchive) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-development-authority-'));
    const pluginRoot = join(happyHomeDir, 'author-plugin');
    const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    const pluginId = 'acme.development-authority';
    const manifest = PluginManifestV2Schema.parse(createPluginManifestV2Fixture({
      id: pluginId,
      version: '1.0.0',
    }));
    await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
    const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
    const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 10 });
    const presentation = PluginInstallReviewPrincipalPresentationV1Schema.parse({
      v: 1,
      packageIdentity: { pluginId, packageName: null },
      distributionIdentity: { kind: 'path', development: true },
    });
    const principal = derivePluginInstallReviewPrincipalDigest(presentation);
    const catalogRecord = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        [pluginId]: {
          source: {
            kind: 'path',
            locator: pluginRoot,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
            resolvedPath: pluginRoot,
            manifestPath,
            resolvedVersion: manifest.version,
            installedAt: 10,
            devWatch: true,
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'link', manifestVersion: manifest.version, installedPath: null },
          state: { enabled: true, lastLoadedAtMs: 10, lastError: null },
        },
      },
    }).plugins[pluginId]!;
    const initialApproval = {
      pluginId,
      expectedRevision: 0,
      approvedAuthorityManifest: manifest,
      optionalAccess: [],
      installReviewPrincipalDigest: principal,
      installReviewPrincipalPresentation: presentation,
      catalogRecord,
      trust,
      updatePolicy: 'allowed' as const,
    };
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      nowMs: () => 10,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
    });
    if (replacesArchive) {
      const archiveDistribution = await createArchivePluginDistributionIdentity({
        source: { kind: 'remoteUrl', url: 'https://example.test/development-authority.tgz' },
        integrity: `sha256-${Buffer.alloc(32, 7).toString('base64')}`,
      });
      const archiveTrust = createPluginTrustRecord({ pluginId, distribution: archiveDistribution, approvedAtMs: 1 });
      await installPreparedCandidate(store, {
        pluginId,
        sourceRootPath: pluginRoot,
        manifestRelativePath: '.happier-plugin/plugin.json',
        catalogRecord,
        trust: archiveTrust,
        updatePolicy: 'allowed',
        optionalAccess: [],
        availability: {
          sourceClass: 'versionedArchive',
          portableRelease: true,
          release: normalizePluginReleaseFactsV1({
            ref: { pluginId, version: manifest.version },
            archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
            normalizedManifest: manifest,
            collectionContracts: [],
            uiSlots: [],
            packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] },
          }),
        },
      });
    }

    await expect(store.approveDevelopmentAuthorityWithResult({
      ...initialApproval,
      expectedRevision: replacesArchive ? 1 : 0,
    }))
      .resolves.toMatchObject({ transaction: { status: 'committed' } });

    await expect(store.readAvailabilityInventory()).resolves.toMatchObject({
      releasePublications: [],
      materializations: [{ pluginId, sourceClass: 'localPath', portableRelease: false }],
    });
    expect((await store.readSnapshot()).pluginOccurrenceIds).toEqual({});

    const restarted = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
    });
    await expect(restarted.readSnapshot()).resolves.toMatchObject({
      revision: replacesArchive ? 2 : 1,
      pluginOccurrenceIds: {},
      state: {
        plugins: {
          [pluginId]: expect.objectContaining({
            source: expect.objectContaining({ devWatch: true }),
            install: expect.objectContaining({
              trust,
              updatePolicy: 'allowed',
              optionalAccess: [],
            }),
          }),
        },
      },
      approvedAuthorityManifestsByPluginId: { [pluginId]: manifest },
      installReviewPrincipalDigestsByPluginId: { [pluginId]: principal },
    });
    await expect(restarted.setEnabledWithResult(pluginId, false))
      .resolves.toMatchObject({ transaction: { status: 'committed' } });
    await expect(restarted.approveDevelopmentAuthorityWithResult({
      ...initialApproval,
      expectedRevision: (await restarted.readSnapshot()).revision,
    })).resolves.toMatchObject({ transaction: { status: 'committed' } });
    await expect(restarted.readAvailabilityInventory()).resolves.toMatchObject({
      releasePublications: [],
      materializations: [{ pluginId, enabled: false, sourceClass: 'localPath', portableRelease: false }],
    });
    await expect(restarted.setEnabledWithResult(pluginId, true))
      .resolves.toMatchObject({ transaction: { status: 'committed' } });
    const archiveDistribution = await createArchivePluginDistributionIdentity({
      source: { kind: 'remoteUrl', url: 'https://example.test/development-authority.tgz' },
      integrity: `sha256-${Buffer.alloc(32, 7).toString('base64')}`,
    });
    const release = normalizePluginReleaseFactsV1({
      ref: { pluginId, version: manifest.version },
      archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
      normalizedManifest: manifest,
      collectionContracts: [],
      uiSlots: [],
      packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] },
    });
    await installPreparedCandidate(restarted, {
      pluginId, sourceRootPath: pluginRoot, manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord: { ...catalogRecord, source: { ...catalogRecord.source, devWatch: false } },
      trust: createPluginTrustRecord({ pluginId, distribution: archiveDistribution, approvedAtMs: 20 }),
      updatePolicy: 'allowed', optionalAccess: [],
      availability: { sourceClass: 'versionedArchive', portableRelease: true, release },
    });
    await expect(restarted.readAvailabilityInventory()).resolves.toMatchObject({
      releasePublications: [{ facts: release, sourceClass: 'versionedArchive' }],
      materializations: [{ pluginId, sourceClass: 'versionedArchive', portableRelease: true }],
    });
    await expect(restarted.uninstallWithResult(pluginId))
      .resolves.toMatchObject({ transaction: { status: 'committed' } });
    await expect(restarted.readSnapshot()).resolves.toMatchObject({
      pluginOccurrenceIds: {},
      state: { plugins: {} },
      approvedAuthorityManifestsByPluginId: {},
    });
  });

  it('publishes install, update, rollback, and uninstall while recovering generation retirement after authentication and response loss', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-install-lifecycle-'));
    const pluginRoot = join(happyHomeDir, 'author-plugin');
    const manifestDir = join(pluginRoot, '.happier-plugin');
    await mkdir(manifestDir, { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export const version = 1;\n', 'utf8');
    await writeFile(join(manifestDir, 'plugin.json'), JSON.stringify({ id: 'acme.registry.plugin', version: '1.0.0' }), 'utf8');

    const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
    const trust = createPluginTrustRecord({ pluginId: 'acme.registry.plugin', distribution, approvedAtMs: 1 });
    let authenticated = true;
    const readCredentials = vi.fn(async () => authenticated ? ({
      token: 'account-token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) },
    }) : null);
    const retireGeneration = vi.fn(async (_retirement: Readonly<{
      token: string;
      pluginId: string;
      immutableGenerationId: string;
      sourceCustody: import('@happier-dev/protocol').ManagedPluginSourceCustodyV1;
    }>) => undefined);
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      nowMs: () => 10,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
      generationCustodyRetirement: { readCredentials, retireGeneration },
    });
    const record = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        'acme.registry.plugin': {
          source: {
            kind: 'path',
            locator: pluginRoot,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
            resolvedPath: pluginRoot,
            manifestPath: join(manifestDir, 'plugin.json'),
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
          state: { enabled: true },
        },
      },
    }).plugins['acme.registry.plugin']!;

    await expect(installPreparedCandidate(store, {
      pluginId: 'acme.registry.plugin',
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord: record,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
      installReviewPrincipalDigest: PluginInstallReviewPrincipalDigestSchema.parse('a'.repeat(64)),
      installReviewPrincipalPresentation: INSTALL_REVIEW_PRESENTATION_A,
    })).rejects.toThrow(/install-review principal.*digest|digest.*install-review principal/i);

    await installPreparedCandidate(store, {
      pluginId: 'acme.registry.plugin',
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord: record,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
      installReviewPrincipalDigest: INSTALL_REVIEW_PRINCIPAL_A,
      installReviewPrincipalPresentation: INSTALL_REVIEW_PRESENTATION_A,
    });
    const firstCommit = (await readPluginRegistryCommitRecord(store.paths))!;
    const firstGenerationId = firstCommit.pluginOccurrenceIds['acme.registry.plugin']!.immutableGenerationId;
    const firstState = await readInstallationStateRevision({
      paths: store.paths,
      reference: firstCommit.installationState,
    });
    const firstMaterializationId = firstState.plugins['acme.registry.plugin']?.materializationId;
    expect(firstCommit.revision).toBe(1);
    expect(firstCommit.pluginOccurrenceIds['acme.registry.plugin']).toBeDefined();
    expect(firstMaterializationId).toEqual(expect.stringMatching(/^materialization-/u));
    expect(firstState.plugins['acme.registry.plugin']).toMatchObject({
      availability: { sourceClass: 'localPath', portableRelease: false },
    });
    expect((await store.read()).plugins['acme.registry.plugin']?.install.installedPath).toContain('/generations/');

    const developmentBaseline = PluginManifestV2Schema.parse(createPluginManifestV2Fixture({
      id: 'acme.registry.plugin',
      version: '1.0.0',
      hostAccess: {
        required: [{
          id: 'api',
          capability: 'network',
          reason: 'Call the approved API',
          scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://api.example.test' }] },
        }],
        optional: [],
      },
    }));
    await expect(store.approveDevelopmentAuthorityWithResult({
      pluginId: 'acme.registry.plugin',
      expectedRevision: firstCommit.revision,
      approvedAuthorityManifest: developmentBaseline,
      catalogRecord: record,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
      installReviewPrincipalDigest: INSTALL_REVIEW_PRINCIPAL_A,
      installReviewPrincipalPresentation: INSTALL_REVIEW_PRESENTATION_A,
    })).resolves.toMatchObject({ transaction: { status: 'committed' } });
    await expect(createPluginRegistryStateStore({ happyHomeDir }).readSnapshot())
      .resolves.toMatchObject({
        approvedAuthorityManifestsByPluginId: {
          'acme.registry.plugin': developmentBaseline,
        },
      });

    const storagePath = join(store.paths.storageDir, 'acme.registry.plugin', 'local.v1.json');
    await mkdir(join(store.paths.storageDir, 'acme.registry.plugin'), { recursive: true });
    await writeFile(storagePath, '{"preserved":true}', 'utf8');
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export const version = 2;\n', 'utf8');
    const secondRecord = {
      ...record,
      install: { ...record.install, manifestVersion: '2.0.0' },
    };
    await installPreparedCandidate(store, {
      pluginId: 'acme.registry.plugin',
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord: secondRecord,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
      installReviewPrincipalDigest: INSTALL_REVIEW_PRINCIPAL_B,
      installReviewPrincipalPresentation: INSTALL_REVIEW_PRESENTATION_B,
    });
    const secondCommit = (await readPluginRegistryCommitRecord(store.paths))!;
    const secondGenerationId = secondCommit.pluginOccurrenceIds['acme.registry.plugin']!.immutableGenerationId;
    const secondState = await readInstallationStateRevision({ paths: store.paths, reference: secondCommit.installationState });
    expect(secondCommit.revision).toBe(3);
    expect(secondState.rollbackRetention).toHaveLength(1);
    expect(secondState.rollbackRetention[0]?.installReviewPrincipalDigest)
      .toBe(INSTALL_REVIEW_PRINCIPAL_A);
    expect(secondState.rollbackRetention[0]?.installReviewPrincipalPresentation)
      .toEqual(INSTALL_REVIEW_PRESENTATION_A);
    expect(secondState.rollbackRetention[0]?.approvedAuthorityManifest?.version).toBe('1.0.0');
    expect(secondState.plugins['acme.registry.plugin']?.approvedAuthorityManifest?.version).toBe('2.0.0');
    expect(secondState.plugins['acme.registry.plugin']?.materializationId)
      .toBe(firstMaterializationId);
    expect((await store.read()).plugins['acme.registry.plugin']?.state.enabled).toBe(true);
    await expect(store.setEnabledWithResult('acme.registry.plugin', false))
      .resolves.toMatchObject({ transaction: { status: 'committed' } });

    const rollbackRecord = join(store.paths.generationsDir, firstGenerationId, 'plugin-generation.v1.json');
    const firstRead = vi.mocked(readFile).mock.calls.length;
    expect(await loadInstalledPlugins({ happyHomeDir })).toMatchObject({
      loadedPlugins: [],
      materializationIdsByPluginId: { 'acme.registry.plugin': firstMaterializationId },
    });
    expect(await readInstalledPluginCatalogEntry({ happyHomeDir, pluginId: 'acme.missing.plugin' })).toBeNull();
    expect(vi.mocked(readFile).mock.calls.slice(firstRead).filter(([path]) => path === rollbackRecord)).toHaveLength(0);

    const selectedRead = vi.mocked(readFile).mock.calls.length;
    expect(await readInstalledPluginCatalogEntry({ happyHomeDir, pluginId: 'acme.registry.plugin' }))
      .toMatchObject({ pluginId: 'acme.registry.plugin', rollbackAvailability: 'available' });
    expect(vi.mocked(readFile).mock.calls.slice(selectedRead).filter(([path]) => path === rollbackRecord)).toHaveLength(1);

    await store.rollback('acme.registry.plugin');
    expect((await store.read()).plugins['acme.registry.plugin']).toMatchObject({
      install: { manifestVersion: '1.0.0' },
      state: { enabled: false },
    });
    await expect(loadInstalledPlugins({ happyHomeDir })).resolves.toMatchObject({ loadedPlugins: [] });
    await expect(store.readSnapshot()).resolves.toMatchObject({
      admittedIntegrityByPluginId: {},
      installReviewPrincipalDigestsByPluginId: {
        'acme.registry.plugin': INSTALL_REVIEW_PRINCIPAL_A,
      },
      installReviewPrincipalPresentationsByPluginId: {
        'acme.registry.plugin': INSTALL_REVIEW_PRESENTATION_A,
      },
      approvedAuthorityManifestsByPluginId: {
        'acme.registry.plugin': expect.objectContaining({ version: '1.0.0' }),
      },
    });

    const unrelatedGenerationStatePath = join(store.paths.generationsDir, '.unrelated-state', 'keep.txt');
    await mkdir(join(store.paths.generationsDir, '.unrelated-state'), { recursive: true });
    await writeFile(unrelatedGenerationStatePath, 'preserve exactly', 'utf8');
    authenticated = false;
    await expect(store.uninstallWithResult('acme.registry.plugin')).resolves.toMatchObject({
      transaction: { status: 'committed', pendingSurfaces: ['reconciliation'] },
    });
    expect((await store.read()).plugins).toEqual({});
    expect(readCredentials).toHaveBeenCalled();
    expect(retireGeneration).not.toHaveBeenCalled();
    for (const immutableGenerationId of [firstGenerationId, secondGenerationId]) {
      await expect(readFile(join(store.paths.generationsDir, immutableGenerationId, 'daemon.mjs')))
        .rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(join(store.paths.generationsDir, `.retiring-${immutableGenerationId}`, 'daemon.mjs')))
        .resolves.toBeInstanceOf(Buffer);
    }

    authenticated = true;
    retireGeneration.mockRejectedValueOnce(new Error('response lost'));
    const onReconciliationPending = vi.fn();
    const restartedStore = createPluginRegistryStateStore({
      happyHomeDir,
      generationCustodyRetirement: { readCredentials, retireGeneration },
      onReconciliationPending,
    });
    await expect(restartedStore.initialize()).resolves.toMatchObject({ plugins: {} });
    expect(onReconciliationPending).toHaveBeenLastCalledWith({
      operation: 'startup',
      pendingSurfaces: ['reconciliation'],
      message: expect.stringContaining('generationCleanup'),
    });
    const pendingGenerationId = retireGeneration.mock.calls[0]![0].immutableGenerationId;
    await expect(readFile(join(store.paths.generationsDir, `.retiring-${pendingGenerationId}`, 'daemon.mjs')))
      .resolves.toBeInstanceOf(Buffer);

    onReconciliationPending.mockClear();
    await expect(createPluginRegistryStateStore({
      happyHomeDir,
      generationCustodyRetirement: { readCredentials, retireGeneration },
      onReconciliationPending,
    }).initialize()).resolves.toMatchObject({ plugins: {} });
    expect(onReconciliationPending).not.toHaveBeenCalled();
    for (const immutableGenerationId of [firstGenerationId, secondGenerationId]) {
      await expect(readFile(join(store.paths.generationsDir, `.retiring-${immutableGenerationId}`, 'daemon.mjs')))
        .rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(join(store.paths.generationsDir, `.retired-${immutableGenerationId}.v1.json`), 'utf8'))
        .resolves.toBeTruthy();
    }
    expect([...new Map(retireGeneration.mock.calls.map(([retirement]) => [
      retirement.immutableGenerationId,
      retirement,
    ])).values()]
      .sort((left, right) => left.immutableGenerationId.localeCompare(right.immutableGenerationId))).toEqual(
      [firstGenerationId, secondGenerationId]
        .sort()
        .map((immutableGenerationId) => ({
          token: 'account-token',
          pluginId: 'acme.registry.plugin',
          immutableGenerationId,
          sourceCustody: {
            kind: 'managed',
            immutableGenerationId,
            installSource: 'localPath',
          },
        })),
    );
    await expect(readFile(storagePath, 'utf8')).resolves.toBe('{"preserved":true}');
    await expect(readFile(unrelatedGenerationStatePath, 'utf8')).resolves.toBe('preserve exactly');

    await installPreparedCandidate(store, {
      pluginId: 'acme.registry.plugin',
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord: secondRecord,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
      installReviewPrincipalDigest: INSTALL_REVIEW_PRINCIPAL_B,
      installReviewPrincipalPresentation: INSTALL_REVIEW_PRESENTATION_B,
    });
    const reinstalledCommit = (await readPluginRegistryCommitRecord(store.paths))!;
    const reinstalledState = await readInstallationStateRevision({
      paths: store.paths,
      reference: reinstalledCommit.installationState,
    });
    expect(reinstalledState.plugins['acme.registry.plugin']?.materializationId)
      .toEqual(expect.stringMatching(/^materialization-/u));
    expect(reinstalledState.plugins['acme.registry.plugin']?.materializationId)
      .not.toBe(firstMaterializationId);
  });

  it('does not retain or roll back bytes from a superseded distribution identity', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-source-substitution-'));
    const firstRoot = join(happyHomeDir, 'first-source');
    const secondRoot = join(happyHomeDir, 'second-source');
    for (const [root, version] of [[firstRoot, '1.0.0'], [secondRoot, '2.0.0']] as const) {
      await mkdir(join(root, '.happier-plugin'), { recursive: true });
      await writeFile(join(root, 'daemon.mjs'), `export const version = ${JSON.stringify(version)};\n`, 'utf8');
      await writeFile(
        join(root, '.happier-plugin', 'plugin.json'),
        JSON.stringify({ id: 'acme.source-substitution', version }),
        'utf8',
      );
    }

    const store = createPluginRegistryStateStore({
      happyHomeDir,
      nowMs: () => 10,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
    });
    const installFrom = async (root: string, version: string) => {
      const distribution = await createLocalPathPluginDistributionIdentity(root);
      const trust = createPluginTrustRecord({
        pluginId: 'acme.source-substitution',
        distribution,
        approvedAtMs: 1,
      });
      const record = PluginStateFileV1Schema.parse({
        t: 'happier_plugin_state_v1',
        schemaVersion: 1,
        plugins: {
          'acme.source-substitution': {
            source: {
              kind: 'path',
              locator: root,
              trustPolicy: 'local_trusted',
              installPolicy: 'link',
              resolvedPath: root,
              manifestPath: join(root, '.happier-plugin', 'plugin.json'),
            },
            compatibility: { status: 'compatible', diagnostics: [] },
            install: { mode: 'link', manifestVersion: version, trust, updatePolicy: 'allowed' },
            state: { enabled: true },
          },
        },
      }).plugins['acme.source-substitution']!;
      await installPreparedCandidate(store, {
        pluginId: 'acme.source-substitution',
        sourceRootPath: root,
        manifestRelativePath: '.happier-plugin/plugin.json',
        catalogRecord: record,
        trust,
        updatePolicy: 'allowed',
        optionalAccess: [],
      });
    };

    await installFrom(firstRoot, '1.0.0');
    await installFrom(secondRoot, '2.0.0');

    const commit = (await readPluginRegistryCommitRecord(store.paths))!;
    const revision = await readInstallationStateRevision({ paths: store.paths, reference: commit.installationState });
    expect(revision.rollbackRetention).toEqual([]);
    await expect(store.rollback('acme.source-substitution')).rejects.toThrow(/no available rollback generation/i);
  });

  it('retains a newly reviewed archive replacement from the same source for explicit rollback only', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-archive-rollback-'));
    const pluginRoot = join(happyHomeDir, 'archive-plugin');
    const archivePath = join(happyHomeDir, 'acme-archive-plugin.tgz');
    const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(archivePath, 'reviewed archive source', 'utf8');

    const store = createPluginRegistryStateStore({
      happyHomeDir,
      nowMs: () => 10,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
    });
    const install = async (version: string, integrityByte: number) => {
      await writeFile(join(pluginRoot, 'daemon.mjs'), `export const version = ${JSON.stringify(version)};\n`, 'utf8');
      await writeFile(manifestPath, JSON.stringify({ id: 'acme.archive.rollback', version }), 'utf8');
      const admittedIntegrity = `sha256-${Buffer.alloc(32, integrityByte).toString('base64')}`;
      const distribution = await createArchivePluginDistributionIdentity({
        source: { kind: 'localFile', path: archivePath },
        integrity: admittedIntegrity,
      });
      const trust = createPluginTrustRecord({
        pluginId: 'acme.archive.rollback',
        distribution,
        approvedAtMs: integrityByte,
      });
      const record = PluginStateFileV1Schema.parse({
        t: 'happier_plugin_state_v1',
        schemaVersion: 1,
        plugins: {
          'acme.archive.rollback': {
            source: {
              kind: 'archive',
              locator: archivePath,
              trustPolicy: 'prompt',
              installPolicy: 'managed_install',
              resolvedPath: pluginRoot,
              manifestPath,
            },
            compatibility: { status: 'compatible', diagnostics: [] },
            install: { mode: 'managed_install', manifestVersion: version, trust, updatePolicy: 'allowed' },
            state: { enabled: true },
          },
        },
      }).plugins['acme.archive.rollback']!;
      await installPreparedCandidate(store, {
        pluginId: 'acme.archive.rollback',
        sourceRootPath: pluginRoot,
        manifestRelativePath: '.happier-plugin/plugin.json',
        catalogRecord: record,
        trust,
        updatePolicy: 'allowed',
        optionalAccess: [],
        admittedIntegrity,
      });
      return { distribution, admittedIntegrity };
    };

    const first = await install('1.0.0', 1);
    const firstGenerationId = (await readPluginRegistryCommitRecord(store.paths))!
      .pluginOccurrenceIds['acme.archive.rollback']!.immutableGenerationId;
    const second = await install('2.0.0', 2);
    const afterUpdateCommit = (await readPluginRegistryCommitRecord(store.paths))!;
    const afterUpdateState = await readInstallationStateRevision({
      paths: store.paths,
      reference: afterUpdateCommit.installationState,
    });

    expect(first.distribution).not.toEqual(second.distribution);
    expect(afterUpdateState.rollbackRetention).toEqual([
      expect.objectContaining({
        pluginId: 'acme.archive.rollback',
        immutableGenerationId: firstGenerationId,
        distribution: first.distribution,
        admittedIntegrity: first.admittedIntegrity,
      }),
    ]);

    await store.rollback('acme.archive.rollback');
    const rolledBackCommit = (await readPluginRegistryCommitRecord(store.paths))!;
    const rolledBackState = await readInstallationStateRevision({
      paths: store.paths,
      reference: rolledBackCommit.installationState,
    });
    expect(rolledBackCommit.pluginOccurrenceIds['acme.archive.rollback']?.immutableGenerationId).toBe(firstGenerationId);
    expect(rolledBackState.plugins['acme.archive.rollback']).toMatchObject({
      trust: { distribution: first.distribution },
      source: {
        distribution: first.distribution,
        admittedIntegrity: first.admittedIntegrity,
      },
    });
    expect(rolledBackState.rollbackRetention).toContainEqual(expect.objectContaining({
      distribution: second.distribution,
      admittedIntegrity: second.admittedIntegrity,
    }));
  });

  it('keeps a committed install authoritative when a derived surface is pending and retries reconciliation on startup', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-post-commit-reconcile-'));
    const pluginRoot = join(happyHomeDir, 'reviewed-plugin');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export const version = 1;\n', 'utf8');
    await writeFile(
      join(pluginRoot, '.happier-plugin', 'plugin.json'),
      JSON.stringify({ id: 'acme.reconcile-pending', version: '1.0.0' }),
      'utf8',
    );

    const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
    const trust = createPluginTrustRecord({
      pluginId: 'acme.reconcile-pending',
      distribution,
      approvedAtMs: 1,
    });
    const record = PluginStateFileV1Schema.parse({
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {
        'acme.reconcile-pending': {
          source: {
            kind: 'path',
            locator: pluginRoot,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
            resolvedPath: pluginRoot,
            manifestPath: join(pluginRoot, '.happier-plugin', 'plugin.json'),
          },
          compatibility: { status: 'compatible', diagnostics: [] },
          install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
          state: { enabled: true },
        },
      },
    }).plugins['acme.reconcile-pending']!;
    let runtimeUnavailable = true;
    const appliedRevisions: number[] = [];
    const onReconciliationPending = vi.fn();
    const store = createPluginRegistryStateStore({
      happyHomeDir,
      runtimeLifecycle: TEST_RUNTIME_LIFECYCLE,
      onReconciliationPending,
      reconciliationSurfaces: [{
        name: 'runtime',
        apply: async ({ commit }) => {
          if (runtimeUnavailable) {
            throw new Error(
              'runtime reload unavailable with client_secret=reconciliation-secret '
              + 'at /Users/alice/private/plugin-runtime.json',
            );
          }
          appliedRevisions.push(commit.revision);
        },
      }],
    });

    const result = await installPreparedCandidate(store, {
      pluginId: 'acme.reconcile-pending',
      sourceRootPath: pluginRoot,
      manifestRelativePath: '.happier-plugin/plugin.json',
      catalogRecord: record,
      trust,
      updatePolicy: 'allowed',
      optionalAccess: [],
    });

    expect(result).toMatchObject({
      status: 'committed',
      pendingSurfaces: ['reconciliation'],
      record: { revision: 1 },
      message: expect.stringContaining('runtime reload unavailable'),
    });
    if (result.status !== 'committed') throw new Error('Expected committed registry transaction');
    expect(result.message).not.toContain('reconciliation-secret');
    expect(result.message).not.toContain('/Users/alice/private/plugin-runtime.json');
    await expect(readPluginRegistryCommitRecord(store.paths)).resolves.toMatchObject({
      revision: 1,
      pluginOccurrenceIds: { 'acme.reconcile-pending': expect.any(Object) },
    });

    onReconciliationPending.mockClear();
    await expect(store.initialize()).resolves.toMatchObject({
      plugins: { 'acme.reconcile-pending': expect.any(Object) },
    });
    expect(onReconciliationPending).toHaveBeenLastCalledWith({
      operation: 'startup',
      pendingSurfaces: ['reconciliation'],
      message: expect.stringContaining('runtime: runtime reload unavailable'),
    });

    runtimeUnavailable = false;
    await expect(store.initialize()).resolves.toMatchObject({
      plugins: { 'acme.reconcile-pending': expect.any(Object) },
    });
    expect(appliedRevisions).toEqual([1]);

    await mkdir(join(store.paths.generationsDir, 'generation-invalid-obsolete'));
    const cleanupPending = await store.setEnabledWithResult('acme.reconcile-pending', false);
    expect(cleanupPending?.transaction).toMatchObject({
      status: 'committed',
      pendingSurfaces: ['reconciliation'],
      message: expect.stringContaining('generationCleanup'),
    });
  });

  it('fails a normal start closed but recovers a plugin-recovery start from an unreadable current record', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-unreadable-'));
    const paths = resolvePredecessorPluginStorePaths({ happyHomeDir });
    const invalidRecord = JSON.parse(PREDECESSOR_PLUGIN_REGISTRY_COMMIT_RECORD_BYTES);
    invalidRecord.installationState.revisionId = '';
    const invalidRecordBytes = JSON.stringify(invalidRecord);
    await mkdir(paths.stateDir, { recursive: true });
    await writeFile(
      paths.registryCurrentFilePath,
      invalidRecordBytes,
      'utf8',
    );

    // A normal start must still refuse to discard durable plugin state, but its
    // refusal has to name the file and the exact rejected field.
    const normalStart = await createPluginRegistryStateStore({ happyHomeDir })
      .initialize()
      .then(() => null, (reason: unknown) => reason);
    expect((normalStart as Error).message).toContain(paths.registryCurrentFilePath);
    expect((normalStart as Error).message).toContain('installationState');
    expect((normalStart as Error).message).toContain('revisionId');
    await expect(readFile(paths.registryCurrentFilePath, 'utf8'))
      .resolves.toBe(invalidRecordBytes);

    const quarantined: string[] = [];
    const recovered = await createPluginRegistryStateStore({
      happyHomeDir,
      pluginRecovery: true,
      onCommitRecordQuarantined: (info) => {
        quarantined.push(info.quarantinePath);
      },
    }).initialize();

    expect(recovered.plugins).toEqual({});
    expect(quarantined).toHaveLength(1);
    // The unreadable record is preserved, never deleted.
    await expect(readFile(quarantined[0]!, 'utf8'))
      .resolves.toBe(invalidRecordBytes);
    await expect(readPluginRegistryCommitRecord(paths)).resolves.toMatchObject({
      revision: 0,
      pluginOccurrenceIds: {},
    });
  });
});
