import {
  buildQualifiedPluginContributionKey,
  parseQualifiedPluginContributionKey,
  normalizeBundledAgentRoutingIdV1 as normalizeBundledAgentRoutingId,
  resolveBundledAgentRoutingIdForContributionIdentityV1,
  type PluginContributionIdentityV1,
} from '@happier-dev/protocol/plugins/contribution-identity';
import {
  BUNDLED_AGENT_CONTRIBUTION_IDENTITIES,
  isBundledAgentId,
  type BundledAgentId,
} from './generated/agentIds.js';

export { normalizeBundledAgentRoutingId };
export { areSameAgentRoutingIdentityV1 as areSameAgentRoutingIdentity } from '@happier-dev/protocol/plugins/contribution-identity';

export function resolveBundledAgentIdFromContributionIdentity(identity: unknown): BundledAgentId | null {
  const agentId = resolveBundledAgentRoutingIdForContributionIdentityV1(identity);
  return agentId && isBundledAgentId(agentId) ? agentId : null;
}

const HOME_CLOUD_BUNDLED_AGENT_IDS = ['cursor', 'devin', 'droid'] as const satisfies readonly BundledAgentId[];
export type HomeCloudBundledAgentId = (typeof HOME_CLOUD_BUNDLED_AGENT_IDS)[number];

/** Bundled vendor API runtimes that the Home publisher can load without an enrolled Machine. */
export function resolveHomeCloudBundledAgentId(identity: unknown): HomeCloudBundledAgentId | null {
  const agentId = resolveBundledAgentIdFromContributionIdentity(identity);
  return HOME_CLOUD_BUNDLED_AGENT_IDS.find(candidate => candidate === agentId) ?? null;
}

/** Storage filters must also match rows written with the other bundled spelling. */
export function expandAgentRoutingIdAliases(agentIds: readonly string[]): string[] {
  if (agentIds.length === 0) return [];
  const aliases = new Set<string>();
  for (const agentId of agentIds) {
    const canonical = normalizeBundledAgentRoutingId(agentId);
    aliases.add(canonical);
    if (isBundledAgentId(canonical)) {
      aliases.add(buildQualifiedPluginContributionKey(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[canonical]));
    }
  }
  return [...aliases];
}

export type AgentRoutingIdentityEntry = Readonly<{
  id: string;
  identity?: PluginContributionIdentityV1 | null;
  pluginId?: string;
}>;

/** Index the routing ids assigned by the host, without deriving ids from local names. */
export function indexAgentRoutingIdsByContributionIdentity(
  agents: Iterable<AgentRoutingIdentityEntry>,
): ReadonlyMap<string, string> {
  const routingIdsByIdentityKey = new Map<string, string>();
  for (const agent of agents) {
    const pluginId = agent.identity?.pluginId ?? agent.pluginId;
    if (!pluginId) continue;
    routingIdsByIdentityKey.set(buildQualifiedPluginContributionKey({
      pluginId,
      localId: agent.identity?.localId ?? agent.id,
    }), agent.id);
  }
  return routingIdsByIdentityKey;
}

/** Read the routing id the supplied catalog assigned to this exact durable identity. */
export function readAgentRoutingIdForContributionIdentity(
  routingIdsByIdentityKey: ReadonlyMap<string, string>,
  identity: PluginContributionIdentityV1,
): string | null {
  return routingIdsByIdentityKey.get(buildQualifiedPluginContributionKey(identity)) ?? null;
}

/**
 * Resolve either a catalog routing id or an exact qualified contribution address.
 * The supplied catalog owns routing: bundled ids can remain bare, installed ids
 * remain qualified, and another plugin's coincident local id never becomes an alias.
 */
export function resolveAgentRoutingId(
  agentId: string,
  agents: Iterable<AgentRoutingIdentityEntry>,
): string | null {
  const entries = [...agents];
  const exact = entries.find(entry => entry.id === agentId);
  if (exact) return exact.id;
  const identity = parseQualifiedPluginContributionKey(agentId);
  return identity
    ? readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(entries), identity)
    : null;
}

/**
 * Resolves the qualified Plugin contribution key for one contributed Agent:
 * the always-qualified `"<pluginId>/agents/<localId>"` spelling carried by activation
 * and managed-service authority bindings (`qualifiedAgentId`,
 * `contributionQualifiedId`).
 *
 * This is a distinct fact from {@link resolveContributedAgentRoutingId}: the
 * routing id is how the host addresses the Agent (unqualified for bundled
 * first-party Agents), while the qualified contribution key always carries the
 * owning Plugin id. Runner bindings carry both facts plus the structured
 * `{pluginId, localId}` identity fields; no spelling maps one onto the other.
 */
export function resolveAgentContributionQualifiedId(params: Readonly<{
    pluginId: string;
    localId: string;
}>): string {
    return `${params.pluginId}/agents/${encodeURIComponent(params.localId)}`;
}
