import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import type { CatalogAgentLookupId } from '@/agent/catalog/ids';

import type { PreflightSessionControlsProbeAdapter } from './preflightSessionControlsProbeAdapterTypes';

export async function resolvePreflightSessionControlsProbeAdapter(
  agentId: CatalogAgentLookupId,
  catalogEntry?: AgentCatalogEntry | null,
): Promise<PreflightSessionControlsProbeAdapter | null> {
  return catalogEntry === undefined
    ? await readCurrentCatalogHook(agentId, (entry) => entry.getPreflightSessionControlsProbeAdapter?.() ?? null)
    : await catalogEntry?.getPreflightSessionControlsProbeAdapter?.() ?? null;
}
