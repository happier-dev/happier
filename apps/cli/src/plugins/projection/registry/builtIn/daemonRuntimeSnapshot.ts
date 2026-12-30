import { getAllAgentDefinitionContracts } from '@happier-dev/agents/definitions';
import { createResolvedContributionRegistry } from '../createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '../resolveBuiltInContributions';
import type { ResolvedContributionRegistry, ResolvedPluginEnablement, UnavailableAgentPlugin } from '../types';
import { resolveBundledPluginEnablement } from './enablement';
import { applyMachineRoleAdmission } from './machineRoles';
import { BUNDLED_FIRST_PARTY_PLUGIN_METADATA } from '../sources/generatedBundledPluginManifests';
import { BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS } from '../sources/generatedBundledPlugins';
import { readAdmittedPluginRegistryStateSync, resolveBundledPluginMachineEnablement } from '@/plugins/store/registry/admittedState';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { readPackagedContributionRegistry, type ProcessRoleContributions } from './packagedRegistry';

let daemonRuntimeContributionRegistry: ResolvedContributionRegistry | null = null;
let daemonRuntimePluginEnablement: Readonly<Record<string, ResolvedPluginEnablement>> | undefined;
const daemonRuntimeRegistriesByPluginId = new Map<string, ResolvedContributionRegistry>();
let lastDaemonRuntimeDeclarations: Readonly<{ key: string; declarations: ResolvedContributionRegistry }> | null = null;

function readDaemonRuntimePluginEnablement(): Readonly<Record<string, ResolvedPluginEnablement>> {
  if (daemonRuntimePluginEnablement) return daemonRuntimePluginEnablement;
  const current = readAdmittedPluginRegistryStateSync(resolvePluginStorePaths());
  const machineEnabledById = current ? resolveBundledPluginMachineEnablement({
    state: current.catalog,
    bundledPluginEnabledById: current.revision.bundledPluginEnabledById,
  }) : undefined;
  return daemonRuntimePluginEnablement = resolveBundledPluginEnablement({
    pluginIds: BUNDLED_FIRST_PARTY_PLUGIN_METADATA.map(plugin => plugin.pluginId),
    machineEnabledById,
  });
}

function resolveUnavailableAgentPlugins(
  pluginEnablementById: Readonly<Record<string, ResolvedPluginEnablement>>,
): Readonly<Record<string, UnavailableAgentPlugin>> {
  const unavailableAgentPluginsByBackendId: Record<string, UnavailableAgentPlugin> = {};
  const definitions = new Map(getAllAgentDefinitionContracts().map(definition => [definition.id, definition]));
  for (const binding of BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS) {
    const pluginId = binding.identity.pluginId;
    const fact = pluginEnablementById[pluginId];
    if (!fact || fact.enabled) continue;
    const unavailable = Object.freeze({ ...fact, pluginId, code: fact.unavailableCode ?? 'plugin_disabled' as const });
    const definition = definitions.get(binding.implementationOwnerId);
    for (const backendId of new Set([binding.implementationOwnerId, ...(definition?.ownedBackendIds ?? [])])) {
      unavailableAgentPluginsByBackendId[backendId] = unavailable;
    }
  }
  return Object.freeze(unavailableAgentPluginsByBackendId);
}

function applyDaemonRuntimeAdmission(
  declarations: ResolvedContributionRegistry,
  enablement: Readonly<Record<string, ResolvedPluginEnablement>>,
): ResolvedContributionRegistry {
  const pluginEnablementById = applyMachineRoleAdmission({
    pluginEnablementById: enablement,
    machineRoles: declarations.machineRoles ?? [],
  });
  return Object.freeze({
    ...declarations,
    pluginEnablementById,
    unavailableAgentPluginsByBackendId: resolveUnavailableAgentPlugins(enablement),
  });
}

function resolveDaemonRuntimeDeclarations(
  pluginEnablementById: Readonly<Record<string, ResolvedPluginEnablement>>,
): ResolvedContributionRegistry {
  const key = JSON.stringify(Object.keys(pluginEnablementById).sort().map(pluginId => [pluginId, pluginEnablementById[pluginId]]));
  if (lastDaemonRuntimeDeclarations?.key === key) return lastDaemonRuntimeDeclarations.declarations;
  const declarations = createResolvedContributionRegistry(
    resolveBuiltInContributions({ contributionDomain: 'daemonRuntime', pluginEnablementById }),
  );
  lastDaemonRuntimeDeclarations = { key, declarations };
  return declarations;
}

/**
 * Headless daemon/CLI runtime contribution snapshot.
 *
 * Excludes proven UI-only presentation contribution families (`ui.views`,
 * `ui.renderers`, `ui.settingsGroups`, `ui.settingsPages`, `ui.listExtensions`,
 * `ui.translations`, `openableContentViewers`, `searchProviders`, `mediaSource`,
 * `composerControls`, `composerRegions`, `sessionHeaderActions`,
 * `transcriptActivities`, `sessionInfoSections`, `atmospherePictures`, `sounds`,
 * `themes`) while retaining 100% of executable daemon, agent, provider, action,
 * resource, MCP, hook, settings, and CLI declarations.
 */
export function getDaemonRuntimeContributionRegistry(params?: Readonly<{
  pluginEnablementById: Readonly<Record<string, ResolvedPluginEnablement>>;
}>): ResolvedContributionRegistry {
  if (!params) {
    if (daemonRuntimeContributionRegistry) return daemonRuntimeContributionRegistry;
    daemonRuntimeContributionRegistry = getDaemonRuntimeContributionRegistry({
      pluginEnablementById: readDaemonRuntimePluginEnablement(),
    });
    daemonRuntimeRegistriesByPluginId.clear();
    return daemonRuntimeContributionRegistry;
  }
  const declarations = resolveDaemonRuntimeDeclarations(params.pluginEnablementById);
  return applyDaemonRuntimeAdmission(declarations, params.pluginEnablementById);
}

/** Narrow single-plugin daemon runtime contribution snapshot without UI-only declarations. */
export function getDaemonRuntimeContributionRegistryForPlugin(pluginId: string): ResolvedContributionRegistry {
  if (daemonRuntimeContributionRegistry) return daemonRuntimeContributionRegistry;
  const retained = daemonRuntimeRegistriesByPluginId.get(pluginId);
  if (retained) return retained;
  const registry = getDaemonRuntimeContributionRegistryForPlugins([pluginId]);
  if (Object.hasOwn(registry.pluginEnablementById ?? {}, pluginId)) daemonRuntimeRegistriesByPluginId.set(pluginId, registry);
  return registry;
}

/** Project exact bundled owners against their enabled declaration reference closure. */
export function getDaemonRuntimeContributionRegistryForPlugins(pluginIds: readonly string[]): ResolvedContributionRegistry {
  if (daemonRuntimeContributionRegistry) return daemonRuntimeContributionRegistry;
  const pluginEnablementById = readDaemonRuntimePluginEnablement();
  const declarations = createResolvedContributionRegistry(
    resolveBuiltInContributions({ pluginIds, contributionDomain: 'daemonRuntime', pluginEnablementById }),
  );
  return applyDaemonRuntimeAdmission(declarations, pluginEnablementById);
}

/** The classifier consumes only these daemon families, which also exist in the full packaged projection. */
export function getDaemonRuntimeProcessRoleContributions(): ProcessRoleContributions {
  if (daemonRuntimeContributionRegistry) return daemonRuntimeContributionRegistry;
  const enablement = readDaemonRuntimePluginEnablement();
  const packaged = Object.values(enablement).every(fact => fact.enabled) ? readPackagedContributionRegistry() : undefined;
  return packaged ?? getDaemonRuntimeContributionRegistry();
}
