import type {
  ExternalSessionsAgentId,
  PluginContributionIdentityV1,
} from '@happier-dev/protocol';

import {
  indexAgentRoutingIdsByContributionIdentity,
  readAgentRoutingIdForContributionIdentity,
} from '@/plugins/projection/registry/agentRoutingIdentity';
import type { ResolvedAgentContribution, ResolvedContributionRegistry, ResolvedPluginEnablement, UnavailableAgentPlugin } from '@/plugins/projection/registry/types';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';

import type { CurrentExternalSessionAgentIdentity } from './qualifiedLinkIdentity';

export function readCurrentExternalSessionAgentIdentity(
  agent: ResolvedAgentContribution | undefined,
): CurrentExternalSessionAgentIdentity | null {
  if (!agent?.identity) return null;
  return {
    identity: agent.identity,
    sourceKinds: agent.richDefinition?.definition.surfaces?.externalSession?.sources.map(
      (source) => source.sourceKind,
    ) ?? [],
  };
}

/** Reads the installed manifest catalog only. Runtime generation remains invocation-owned. */
export async function resolveCurrentExternalSessionAgentIdentity(
  agentId: ExternalSessionsAgentId,
): Promise<CurrentExternalSessionAgentIdentity | null> {
  const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
  try {
    return readCurrentExternalSessionAgentIdentity(
      lease.registry.contributes.agentDefinitionsById.get(agentId),
    );
  } finally {
    await lease.release();
  }
}

/**
 * Resolves the host routing id that currently addresses one durable
 * `{pluginId, localId}` Agent identity — the exact inverse of
 * `resolveCurrentExternalSessionAgentIdentity`.
 *
 * Durable External Sessions records persist the identity, while every host
 * lookup — execution surfaces, runtime leases, source-key owners, retired-link
 * tombstones — is keyed by the routing id the registry assigned. Only the
 * registry relates the two: an installed Agent is routed by its qualified key
 * while a bundled one keeps its unqualified released id, so comparing a
 * routing id against a bare `localId` silently only ever matches bundled
 * Agents. An identity the current catalog no longer contributes stays
 * unresolved rather than manufacturing a routing id.
 */
export async function resolveCurrentExternalSessionAgentRoutingId(
  identity: PluginContributionIdentityV1,
  registry?: ResolvedContributionRegistry,
): Promise<ExternalSessionsAgentId | null> {
  const resolution = registry ? readAgentRouting(identity, registry) : await resolveCurrentAgentRouting(identity);
  return resolution.kind === 'available' ? resolution.routingId : null;
}

type AgentRoutingResolution = Readonly<
  | { kind: 'available'; routingId: ExternalSessionsAgentId }
  | { kind: 'unavailable'; code: UnavailableAgentPlugin['code']; enablement: ResolvedPluginEnablement }
  | { kind: 'missing' }
>;

function readAgentRouting(identity: PluginContributionIdentityV1, registry: ResolvedContributionRegistry): AgentRoutingResolution {
  const enablement = registry.pluginEnablementById?.[identity.pluginId];
  if (enablement?.enabled === false) {
    return { kind: 'unavailable', code: enablement.unavailableCode ?? 'plugin_disabled', enablement };
  }
  const routingId = readAgentRoutingIdForContributionIdentity(
    indexAgentRoutingIdsByContributionIdentity([...registry.agentDefinitionsById.values()]),
    identity,
  );
  return routingId ? { kind: 'available', routingId } : { kind: 'missing' };
}

/** Keeps the effective admission refusal beside the identity lookup that consumes it. */
export async function resolveCurrentAgentRouting(identity: PluginContributionIdentityV1): Promise<AgentRoutingResolution> {
  const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
  try {
    return readAgentRouting(identity, lease.registry.contributes);
  } finally {
    await lease.release();
  }
}
