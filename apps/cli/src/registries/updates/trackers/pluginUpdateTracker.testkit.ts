import { persistInstallationStateRevision } from '@/plugins/store/registry/generationStore';
import { readPluginRegistryCommitRecord, replacePluginRegistryCommitRecord } from '@/plugins/store/registry/commitRecord';
import type { PluginStateFileV1, PluginStateRecord } from '@/plugins/store/state';
import type { PluginDistributionIdentity } from '@/plugins/store/install/trustIdentity';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';

export async function seedPluginUpdateChannels(happyHomeDir: string, channels: readonly Readonly<{
  pluginId: string;
  version?: string;
  distribution?: Exclude<PluginDistributionIdentity, { kind: 'localPath' }>;
}>[]) {
  const store = createPluginRegistryStateStore({ happyHomeDir });
  await store.initialize();
  const entries = channels.map(({ pluginId, version = '1.0.0', distribution = {
    kind: 'npm', packageName: pluginId, registryOrigin: 'https://registry.npmjs.org',
  } }) => {
    const trust = { pluginId, state: 'trusted', approvedAtMs: 1, distribution } as const;
    const sourceKind = distribution.kind === 'npm' ? 'package' : distribution.kind;
    const locator = distribution.kind === 'git' ? distribution.locator
      : distribution.kind === 'npm' ? distribution.packageName
        : distribution.source.kind === 'localFile' ? distribution.source.canonicalPath : distribution.source.canonicalUrl;
    const record = {
      source: { kind: sourceKind, locator, trustPolicy: 'prompt', installPolicy: 'managed_install',
        resolvedPath: '/installed', manifestPath: '/installed/plugin.json' },
      install: { mode: 'managed_install', manifestVersion: version, updatePolicy: 'allowed', trust },
      state: { enabled: true }, compatibility: { status: 'compatible', diagnostics: [] },
    } satisfies PluginStateRecord;
    return { pluginId, record, trust };
  });
  const catalog: PluginStateFileV1 = { t: 'happier_plugin_state_v1', schemaVersion: 1,
    plugins: Object.fromEntries(entries.map(({ pluginId, record }) => [pluginId, record])) };
  const current = await readPluginRegistryCommitRecord(store.paths);
  if (!current) throw new Error('Expected initialized plugin registry');
  const installationState = await persistInstallationStateRevision({ paths: store.paths, state: {
    t: 'happier_plugin_installations_v1', schemaVersion: 1, revisionId: 'tracker-fixture', createdAtMs: 1, rollbackRetention: [],
    runtimeCatalog: catalog, plugins: Object.fromEntries(entries.map(({ pluginId, trust }) => [pluginId, {
      enabled: true, trust, source: { distribution: trust.distribution }, updatePolicy: 'allowed', optionalAccess: [],
    }])),
  } });
  await replacePluginRegistryCommitRecord({ paths: store.paths, expectedCurrent: current, next: { ...current,
    revision: current.revision + 1, baseRevision: current.revision, installationState,
  } });
  return store;
}

export function pluginUpdateNpmMetadata(url: string) {
  const pluginId = decodeURIComponent(new URL(url).pathname.slice(1));
  return { name: pluginId, versions: { '1.1.0': { name: pluginId, version: '1.1.0',
    happier: { compatibilityProjection: { version: 1, manifest: { schemaVersion: 2, id: pluginId, version: '1.1.0', displayName: pluginId,
      engines: { happier: '>=0.0.0' }, runtime: { apiVersion: 1 }, contributes: {} }, uiArtifacts: { version: 2, entries: [] } } },
    dist: { integrity: `sha512-${Buffer.alloc(64).toString('base64')}`, tarball: 'https://registry.npmjs.org/plugin.tgz' } } } };
}
