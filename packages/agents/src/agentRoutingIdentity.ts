import {
  buildQualifiedPluginContributionKey,
  parseQualifiedPluginContributionKey,
  type PluginContributionIdentityV1,
} from '@happier-dev/protocol/plugins/contribution-identity';
import {
  AGENT_IDS,
  BUNDLED_AGENT_CONTRIBUTION_IDENTITIES,
  isBundledAgentId,
  type BundledAgentId,
} from './generated/agentIds.js';

const BUNDLED_AGENT_ID_BY_CONTRIBUTION_KEY: ReadonlyMap<string, BundledAgentId> = new Map(
  AGENT_IDS.map((agentId) => {
    const bundled = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId];
    return [`${bundled.pluginId}\0${bundled.localId}`, agentId] as const;
  }),
);

/** Exact generated identity; a coincident local id never selects a bundled Agent. */
export function resolveBundledAgentIdFromContributionIdentity(identity: unknown): BundledAgentId | null {
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) return null;
  const record = identity as Record<string, unknown>;
  if (!Object.hasOwn(record, 'pluginId') || !Object.hasOwn(record, 'localId')) return null;
  const { pluginId, localId } = record;
  if (typeof pluginId !== 'string' || typeof localId !== 'string') return null;
  const matched = BUNDLED_AGENT_ID_BY_CONTRIBUTION_KEY.get(`${pluginId}\0${localId}`);
  if (!matched) return null;
  // Preserve PluginContributionIdentityV1Schema closed-object contract without re-running Zod on every lookup.
  return Object.keys(record).length === 2 ? matched : null;
}

/** Normalize the qualified spelling of a bundled Agent for comparison with its host routing id. */
export function normalizeBundledAgentRoutingId(agentId: string): string {
  if (!agentId.includes('/')) return agentId;
  return resolveBundledAgentIdFromContributionIdentity(parseQualifiedPluginContributionKey(agentId)) ?? agentId;
}

export function areSameAgentRoutingIdentity(left: string, right: string): boolean {
  return normalizeBundledAgentRoutingId(left) === normalizeBundledAgentRoutingId(right);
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
