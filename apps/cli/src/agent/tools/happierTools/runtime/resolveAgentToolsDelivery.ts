import type { AgentToolsDelivery } from '@happier-dev/protocol';

import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import type { ResolvedCatalogEntry, ResolvedContributionRegistry } from '@/plugins/projection/registry/types';

export type { AgentToolsDelivery } from '@happier-dev/protocol';

/**
 * The resolved Agent catalog is the single current projection for bundled and
 * installed Agent facts. A retained runtime supplies the entry it was admitted
 * with, including null when the Agent has no entry.
 */
export function resolveAgentToolsDelivery(
  agentId: string,
  source: Pick<ResolvedContributionRegistry, 'catalogEntriesById'> | ResolvedCatalogEntry | null = readAgentCatalogSnapshot({ agentId }),
): AgentToolsDelivery {
  const entry = source && 'catalogEntriesById' in source ? source.catalogEntriesById[agentId] : source;
  return entry?.toolDelivery ?? 'unsupported';
}
