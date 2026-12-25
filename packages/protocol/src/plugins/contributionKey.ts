import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1 } from '../generated/agents/bundledAgentIdentitiesV1.js';
import type { PluginContributionIdentityV1 } from './contributionIdentity.js';

/**
 * Binds a declaration-local reference to its declaring plugin. Declaration
 * ingress owns validation; the contribution catalog owns reference resolution.
 */
export function qualifyPluginContributionReferenceV1(reference: string | PluginContributionIdentityV1, declaringPluginId: string): PluginContributionIdentityV1 {
  return typeof reference === 'string'
    ? { pluginId: declaringPluginId, localId: reference }
    : { pluginId: reference.pluginId, localId: reference.localId };
}

export function buildQualifiedPluginContributionKey(identity: PluginContributionIdentityV1): string {
  return `${identity.pluginId}/${identity.localId}`;
}

let bundledAgentRoutingIds: ReadonlyMap<string, string> | undefined;
function readBundledAgentRoutingIdForKey(key: string): string | undefined {
  bundledAgentRoutingIds ??= new Map(
    Object.entries(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1)
      .map(([agentId, identity]) => [buildQualifiedPluginContributionKey(identity), agentId] as const),
  );
  return bundledAgentRoutingIds.get(key);
}

/** Exact generated identity; an unrelated plugin's local id cannot select a bundled Agent. */
export function resolveBundledAgentRoutingIdForContributionIdentityV1(identity: unknown): string | null {
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) return null;
  const record = identity as Record<string, unknown>;
  if (!Object.hasOwn(record, 'pluginId') || !Object.hasOwn(record, 'localId') || Object.keys(record).length !== 2) return null;
  const { pluginId, localId } = record;
  if (typeof pluginId !== 'string' || pluginId.includes('/') || typeof localId !== 'string') return null;
  return readBundledAgentRoutingIdForKey(buildQualifiedPluginContributionKey({ pluginId, localId })) ?? null;
}

export function normalizeBundledAgentRoutingIdV1(agentId: string): string {
  return agentId.includes('/') ? readBundledAgentRoutingIdForKey(agentId) ?? agentId : agentId;
}

export function areSameAgentRoutingIdentityV1(left: string, right: string): boolean {
  return normalizeBundledAgentRoutingIdV1(left) === normalizeBundledAgentRoutingIdV1(right);
}
