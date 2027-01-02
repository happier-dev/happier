import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES, isBundledAgentId } from '@happier-dev/agents/agent-ids';
import { getDaemonRuntimeContributionRegistry, getDaemonRuntimeContributionRegistryForPlugin,
  getDaemonRuntimeContributionRegistryForPlugins, getDaemonRuntimeProcessRoleContributions } from '@/plugins/projection/registry/builtIn/daemonRuntimeSnapshot';
import { BUNDLED_FIRST_PARTY_SYSTEM_TOOL_LAUNCH_PLUGIN_IDS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';

export function readAdmittedContributions(): ResolvedContributionRegistry | undefined {
  const activeRegistry = pluginReloadController.getState().activeRegistry;
  if (activeRegistry && pluginReloadController.isRuntimeRegistryCurrent(activeRegistry)) {
    return activeRegistry.contributes;
  }
  return undefined;
}

/**
 * The one active-first reader for the current contribution registry.
 *
 * The built-in snapshot from `getResolvedContributionRegistry()` is immutable
 * and never reflects an installed plugin or a reload. The plugin reload
 * controller's active registry is the merged built-in + external projection,
 * so it answers first whenever it is current; otherwise this falls back to the
 * built-in snapshot. Readers must not reach into either source directly: the
 * cold snapshot alone makes an externally contributed contribution invisible,
 * and a retained active registry can outlive its generation.
 */
export function readCurrentContributionRegistry(pluginId?: string): ResolvedContributionRegistry {
  return readAdmittedContributions()
    ?? (pluginId === undefined ? getDaemonRuntimeContributionRegistry() : getDaemonRuntimeContributionRegistryForPlugin(pluginId));
}

/** Executable classification uses the same active registry as the Agent catalogue. */
export function readCurrentProcessRoleContributions() {
  return readAdmittedContributions() ?? getDaemonRuntimeProcessRoleContributions();
}

/**
 * Canonical reader for "which Agents are installed right now".
 *
 * `executionRunProfiles` travels with the same projection because the profile
 * that declares an Agent a review engine is contributed by the same plugin as
 * the Agent, and splitting the two readers would let an installed Agent and its
 * profiles come from different registry generations.
 * An exact selection limits the bundled fallback. An admitted runtime registry
 * remains authoritative for all callers.
 */
export function readAgentCatalogSnapshot(selection?: Readonly<{ agentId: string } | { pluginId: string }>): Pick<
  ResolvedContributionRegistry,
  'agentDefinitionsById' | 'catalogEntriesById' | 'executionRunProfiles' | 'pluginEnablementById' | 'systemToolsById'
> {
  const pluginId = selection && ('pluginId' in selection ? selection.pluginId : readBundledAgentPluginId(selection.agentId));
  return readCurrentContributionRegistry(pluginId);
}

function readBundledAgentPluginId(agentId: string): string | undefined {
  return isBundledAgentId(agentId) ? BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId].pluginId : undefined;
}

/**
 * CLI launch defaults need the selected Agent and tool purposes, including
 * tools provided by a different plugin. An admitted registry still answers
 * first, since it can include tool purposes from installed plugins.
 */
export function readCurrentLaunchPurposeContributions(agentId: string): Pick<ResolvedContributionRegistry, 'agentDefinitionsById' | 'catalogEntriesById' | 'systemTools'> {
  const active = readAdmittedContributions();
  if (active) return active;
  const pluginId = readBundledAgentPluginId(agentId);
  return pluginId === undefined ? getDaemonRuntimeContributionRegistry()
    : getDaemonRuntimeContributionRegistryForPlugins([pluginId, ...BUNDLED_FIRST_PARTY_SYSTEM_TOOL_LAUNCH_PLUGIN_IDS]);
}

/** Read the daemon's admitted catalog for a new request. */
export async function readAdmittedAgentCatalogSnapshotForRequest(
  selection?: Readonly<{ pluginId: string; signal?: AbortSignal }>,
): Promise<ResolvedContributionRegistry | undefined> {
  if (selection) {
    await pluginReloadController.recoverFailedAccountCensus(selection.signal, selection.pluginId);
  }
  return readAdmittedContributions();
}
