import { getOrganizationPolicyPluginRule } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { configuration } from '@/configuration';
import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import { projectPluginCatalogEntryIntrospection } from '@/plugins/projection/introspection/catalogEntry';
import { readRequiredPluginRefusals } from './requiredPlugins';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import type { DaemonPluginCatalogReadRequest } from './catalogProjection';
import {
  projectBundledPluginCatalogEntries,
  readInstalledPluginCatalogSnapshot,
  type PluginCatalogEntry,
} from '@/plugins/projection/catalog/installed';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { readCurrentBundledPluginEnablement } from '@/plugins/projection/registry/builtIn/snapshot';
import { arePluginEnablementsEqual } from '@/plugins/projection/registry/builtIn/enablement';
import { BUNDLED_FIRST_PARTY_PLUGIN_METADATA } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import type { ResolvedPluginEnablement } from '@/plugins/projection/registry/types';
import {
  joinInstalledCatalogRuntimeIntrospection,
  projectPluginListDisplay,
  type PluginListDisplay,
} from '@/plugins/projection/introspection/catalogSnapshot';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import {
  projectOccurrenceBoundExecutablePluginToolCatalog,
  type ProjectedPluginToolCatalogEntry,
} from '@/plugins/runtime/toolCatalog';

export type CurrentDaemonPluginCatalogSnapshot = Readonly<{
  plugins: readonly PluginCatalogEntry[];
  tools: readonly ProjectedPluginToolCatalogEntry[];
}>;

let bundledCatalog: Readonly<{
  enablementById: Readonly<Record<string, ResolvedPluginEnablement>>;
  entries: readonly PluginCatalogEntry[];
}> | undefined;

function projectCurrentDaemonPluginCatalogEntries(
  installedEntries: readonly PluginCatalogEntry[],
  pluginEnablementById: Readonly<Record<string, ResolvedPluginEnablement>>,
  currentRuntimes?: ResolvedExecutablePluginRuntimeRegistry['pluginFinalPolicyCurrentRuntimesById'],
): readonly PluginCatalogEntry[] {
  // Session runners import shared daemon services but do not read this catalog.
  // Admit bundled declarations only for an actual catalog projection; the
  // locator owner already retains the immutable process-local admission.
  if (!bundledCatalog || BUNDLED_FIRST_PARTY_PLUGIN_METADATA.some(({ pluginId }) =>
    !arePluginEnablementsEqual(bundledCatalog!.enablementById[pluginId], pluginEnablementById[pluginId]))) {
    const bundledPlugins = loadCurrentBundledPluginLocatorResult({ pluginEnablementById });
    // Reuse the declaration projection until admission changes. Disabled rows
    // come from generated metadata without acquiring their files.
    bundledCatalog = { enablementById: pluginEnablementById,
      entries: projectBundledPluginCatalogEntries({ ...bundledPlugins, pluginEnablementById,
        bundledPluginMetadata: BUNDLED_FIRST_PARTY_PLUGIN_METADATA }),
    };
  }
  const installedPluginIds = new Set(installedEntries.map((entry) => entry.pluginId));
  return Object.freeze([
    ...installedEntries.map(entry => pluginEnablementById[entry.pluginId]
      ? { ...entry, ...pluginEnablementById[entry.pluginId] }
      : entry),
    ...bundledCatalog.entries.filter((entry) => !installedPluginIds.has(entry.pluginId)).map((entry) => {
      const current = entry.manifest
        ? currentRuntimes?.get(entry.pluginId)
        : undefined;
      const desiredGeneration = current
        ? current.sourceCustody.kind === 'managed'
          ? current.sourceCustody.immutableGenerationId
          : current.occurrenceId
        : null;
      return {
        ...entry,
        ...pluginEnablementById[entry.pluginId],
        ...(!entry.manifest ? { enabled: false } : {}),
        desiredGeneration,
      };
    }),
  ].sort((a, b) => a.pluginId.localeCompare(b.pluginId)));
}

function projectRequiredPluginStatus(entries: readonly PluginCatalogEntry[], happyHomeDir: string): readonly PluginCatalogEntry[] {
  const refusals = readRequiredPluginRefusals(happyHomeDir);
  if (!refusals?.size) return entries;
  const byPluginId = new Map(entries.map(entry => [entry.pluginId, entry]));
  for (const [pluginId, refusal] of refusals) {
    const organizationPolicy = getOrganizationPolicyPluginRule(configuration.organizationPolicy, pluginId);
    const entry = byPluginId.get(pluginId);
    if (organizationPolicy?.rule !== 'required' || entry?.enabled) continue;
    const diagnostic: PluginCompatibilityDiagnostic = {
      code: 'plugin_runtime_capability_missing', message: refusal.message, details: { reason: refusal.code },
    };
    if (entry) {
      byPluginId.set(pluginId, { ...entry, diagnostics: [diagnostic, ...entry.diagnostics] });
      continue;
    }
    const source = {
      kind: 'marketplace', locator: pluginId, trustPolicy: 'prompt', installPolicy: 'managed_install',
      resolvedPath: '', manifestPath: '',
    } as const;
    byPluginId.set(pluginId, {
      pluginId, title: pluginId, organizationPolicy, description: null, version: '',
      enabled: false, desiredGeneration: null, appliedGeneration: null, admittedIntegrity: null,
      rollbackAvailability: 'unavailable', source, manifest: null, manifestPath: '',
      install: { mode: 'managed_install', manifestVersion: 'unknown', installedPath: null },
      compatibility: { status: 'load_error', diagnostics: [diagnostic] },
      diagnostics: [diagnostic],
      contributionIntrospection: projectPluginCatalogEntryIntrospection({
        pluginId, pluginVersion: 'unknown', source, manifest: null, generation: 0,
        host: 'daemon', platform: process.platform, occurredAtMs: 0, diagnostics: [diagnostic],
      }),
    });
  }
  return [...byPluginId.values()].sort((a, b) => a.pluginId.localeCompare(b.pluginId));
}

function projectCurrentDaemonPluginTools(
  registry: Parameters<typeof projectOccurrenceBoundExecutablePluginToolCatalog>[0],
): readonly ProjectedPluginToolCatalogEntry[] {
  return projectOccurrenceBoundExecutablePluginToolCatalog(registry);
}

/**
 * Reads the daemon's one current plugin catalog. Durable desired identity for
 * external plugins comes from the registry snapshot; data-only generated
 * locators supply bundled entries. Applied identity and runtime introspection
 * come from the one active runtime-registry lease.
 */
export async function readCurrentDaemonPluginCatalog(params: Readonly<{
  reloadController: PluginReloadController;
  happyHomeDir?: string;
  includeRequiredRefusals?: true;
}>): Promise<readonly PluginCatalogEntry[]> {
  return (await readCurrentDaemonPluginCatalogSnapshot({ ...params, includeTools: false })).plugins;
}

export async function readCurrentDaemonPluginList(params: Readonly<{
  reloadController: PluginReloadController;
  happyHomeDir?: string;
  display: PluginListDisplay;
}>) {
  await params.reloadController.recoverFailedAccountCensus();
  return projectPluginListDisplay(await readCurrentDaemonPluginCatalog(params), params.display);
}

export async function readCurrentDaemonPluginCatalogSnapshot(params: Readonly<{
  reloadController: PluginReloadController;
  happyHomeDir?: string;
  selection?: DaemonPluginCatalogReadRequest['selection'];
  includeTools?: false;
  includeRequiredRefusals?: true;
}>): Promise<CurrentDaemonPluginCatalogSnapshot> {
  const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease({ controller: params.reloadController });
  try {
    if (params.selection === 'tools') {
      // The controller observes durable adoption before serving publication,
      // including failures. Passive reads join that fact to their exact lease
      // without reopening installation and rollback metadata from disk.
      return {
        plugins: Object.freeze([]),
        tools: lease && lease.durableRevision === params.reloadController.readCurrentDurableRevision()
          ? projectCurrentDaemonPluginTools(lease.registry)
          : Object.freeze([]),
      };
    }

    const catalog = await readInstalledPluginCatalogSnapshot({ happyHomeDir: params.happyHomeDir });
    const withRequiredRefusals = (entries: readonly PluginCatalogEntry[]) => params.includeRequiredRefusals
      ? projectRequiredPluginStatus(entries, params.happyHomeDir ?? configuration.happyHomeDir)
      : entries;
    // A durable commit can lead publication of its derived serving lease. Do
    // not combine snapshots from different revisions: until a later read
    // acquires a matching lease, expose the durable catalog without runtime
    // diagnostics or tools.
    if (!lease || lease.durableRevision !== catalog.revision) {
      const pluginEnablementById = await readCurrentBundledPluginEnablement({
        happyHomeDir: params.happyHomeDir,
        machineEnabledById: catalog.bundledPluginEnabledById,
      });
      return {
        plugins: withRequiredRefusals(joinInstalledCatalogRuntimeIntrospection(
          projectCurrentDaemonPluginCatalogEntries(catalog.entries, pluginEnablementById),
          undefined,
        )),
        tools: Object.freeze([]),
      };
    }

    // These registry getters derive whole-registry facts. Read them once for
    // this synchronous projection, never once per catalog row. The next read
    // still observes the live activation owner rather than a retained cache.
    const runtimeSnapshot = {
      generation: lease.registry.generation,
      targetActivationFacts: lease.registry.targetActivationFacts,
      pluginDiagnosticsByPluginId: lease.registry.pluginDiagnosticsByPluginId,
      pluginFinalPolicyCurrentRuntimesById: lease.registry.pluginFinalPolicyCurrentRuntimesById,
    };
    const currentEntries = projectCurrentDaemonPluginCatalogEntries(
      catalog.entries,
      lease.registry.contributes.pluginEnablementById ?? await readCurrentBundledPluginEnablement({
        happyHomeDir: params.happyHomeDir,
        machineEnabledById: catalog.bundledPluginEnabledById,
      }),
      runtimeSnapshot.pluginFinalPolicyCurrentRuntimesById,
    );

    return {
      plugins: withRequiredRefusals(joinInstalledCatalogRuntimeIntrospection(currentEntries, runtimeSnapshot)),
      tools: params.includeTools === false ? Object.freeze([]) : projectCurrentDaemonPluginTools(lease.registry),
    };
  } finally {
    await lease?.release();
  }
}
