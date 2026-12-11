import type { AgentToolsDelivery } from '@happier-dev/protocol';

import type { ResolvedCatalogEntry, ResolvedContributionRegistry } from '@/plugins/projection/registry/types';

export type { AgentToolsDelivery } from '@happier-dev/protocol';

/**
 * The caller supplies its resolved catalog or the entry accepted at admission.
 */
export function resolveAgentToolsDelivery(
  agentId: string,
  source: Pick<ResolvedContributionRegistry, 'catalogEntriesById'> | ResolvedCatalogEntry | null,
): AgentToolsDelivery {
  const entry = source && 'catalogEntriesById' in source ? source.catalogEntriesById[agentId] : source;
  return entry?.toolDelivery ?? 'unsupported';
}
