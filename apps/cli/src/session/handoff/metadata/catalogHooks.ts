import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { resolveCatalogAgentId } from '@/agent/catalog/resolution';
import type { CatalogAgentId } from '@/agent/catalog/types';

/**
 * Where the Agent named by `agentId` would keep its own log for `vendorResumeId`
 * on this machine, when it derives that path rather than persisting it.
 *
 * The answer is a CANDIDATE: the Agent knows the naming and layout rule, not
 * whether the file survived. The caller stat-verifies before naming it to
 * anyone, exactly as it does for a persisted proof path. An Agent that declares
 * no derivation answers `null`, which is the same "no log" the host already
 * handles.
 */
export async function resolveAgentNativeSessionLogPathForAgent(
  agentId: CatalogAgentId | null | undefined,
  input: Readonly<{ vendorResumeId: string }>,
): Promise<string | null> {
  const catalogId = resolveCatalogAgentId(agentId);
  return catalogId
    ? await readCurrentCatalogHook(catalogId, (entry) => entry.resolveAgentNativeSessionLogPath?.(input) ?? null)
    : null;
}
