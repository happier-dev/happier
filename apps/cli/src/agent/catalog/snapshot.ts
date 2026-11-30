import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES, isBundledAgentId } from '@happier-dev/agents/agent-ids';
import { getResolvedContributionRegistry, getResolvedContributionRegistryForPlugin } from '@/plugins/projection/registry/builtIn/snapshot';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';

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
  const activeRegistry = pluginReloadController.getState().activeRegistry;
  if (activeRegistry && pluginReloadController.isRuntimeRegistryCurrent(activeRegistry)) {
    return activeRegistry.contributes;
  }
  return pluginId === undefined ? getResolvedContributionRegistry() : getResolvedContributionRegistryForPlugin(pluginId);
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
  'agentDefinitionsById' | 'catalogEntriesById' | 'executionRunProfiles' | 'pluginEnablementById'
> {
  const pluginId = selection && ('pluginId' in selection ? selection.pluginId
    : isBundledAgentId(selection.agentId) ? BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[selection.agentId].pluginId : undefined);
  return readCurrentContributionRegistry(pluginId);
}

/** Read the daemon's admitted catalog for a new request. */
export async function readAdmittedAgentCatalogSnapshotForRequest(): Promise<ResolvedContributionRegistry | undefined> {
  const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
  try {
    return lease?.registry.contributes;
  } finally { await lease?.release(); }
}
