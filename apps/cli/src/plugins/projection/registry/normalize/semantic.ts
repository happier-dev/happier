import { PLUGIN_CONTRIBUTION_CATALOG_V2 } from '@happier-dev/protocol/plugins/contributions/catalog';
import { buildQualifiedPluginContributionKey, createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import type { PluginOwnedSemanticContribution } from './registry';

/**
 * UI-only presentation contribution families that headless daemon/CLI runtime
 * consumers never read. UI projection callers (`daemonContributionRegistryProjection`,
 * `pluginUiProjectionFamily`, `projectPluginProjectionV2`) continue to use the full
 * contribution registry where these families remain populated.
 */
export const DAEMON_EXCLUDED_UI_ONLY_CONTRIBUTION_FAMILIES: ReadonlySet<string> = Object.freeze(new Set([
  'ui.views',
  'ui.renderers',
  'ui.settingsGroups',
  'ui.settingsPages',
  'ui.listExtensions',
  'ui.translations',
  'openableContentViewers',
  'searchProviders',
  'mediaSource',
  'composerControls',
  'composerRegions',
  'sessionHeaderActions',
  'transcriptActivities',
  'sessionInfoSections',
  'atmospherePictures',
  'sounds',
  'themes',
]));

export type PluginSemanticContributionSelection =
  | Readonly<{ family: 'agents' | 'providers'; keys?: ReadonlySet<string> }>
  | Readonly<{ excludeFamilies: ReadonlySet<string> }>;

export type PluginContributionCanonicalizer = (
  entry: (typeof PLUGIN_CONTRIBUTION_CATALOG_V2)[number], value: unknown, pluginId: string,
  sourceSpec?: LoadedPlugin['sourceSpec'],
) => unknown;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Select after admission, before reading or projecting unrelated declaration families. */
export function* readPluginSemanticContributions(
  plugin: LoadedPlugin,
  selection: PluginSemanticContributionSelection | undefined,
  canonicalize: PluginContributionCanonicalizer,
): Iterable<PluginOwnedSemanticContribution> {
  const selected = selection && 'family' in selection ? selection.keys : undefined;
  if (selected && ![...selected].some(key => key.startsWith(`${plugin.pluginId}/`))) return;
  for (const entry of PLUGIN_CONTRIBUTION_CATALOG_V2) {
    if (selection) {
      if ('family' in selection) {
        if (entry.manifestKey !== selection.family) continue;
      } else if (selection.excludeFamilies.has(entry.manifestKey)) {
        continue;
      }
    }
    for (const raw of entry.readEntries(plugin.manifest.contributes)) {
      if (selected && (!raw || typeof raw !== 'object' || !('id' in raw) || typeof raw.id !== 'string'
        || !selected.has(buildQualifiedPluginContributionKey(createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: raw.id }))))) continue;
      const definition = canonicalize(entry, raw, plugin.pluginId, plugin.sourceSpec);
      if (!isRecord(definition)) continue;
      const introspection = entry.projectIntrospection(definition, undefined, { admittedDeclaration: true });
      yield Object.freeze({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        ...(introspection.localId ? { identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: introspection.localId }) } : {}),
        family: entry.manifestKey,
        conflictKey: entry.conflictKey(definition),
        introspection,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
  }
}
