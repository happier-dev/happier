import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type { DaemonMergedProjectionInputsState } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';

type CatalogOptions = Pick<Parameters<typeof getResolvedBackendCatalogEntries>[0],
    'enabledAgentIds' | 'acpCatalogSnapshot' | 'backendEnabledByTargetKey'>;

/** Only the current computer projection can contribute machine-installed Agents. */
export function resolveNewSessionAgentCatalog(
    current: DaemonMergedProjectionInputsState['inputs'] | null,
    accountCatalog: CatalogOptions,
) {
    return getResolvedBackendCatalogEntries({
        ...accountCatalog,
        collapseConfiguredBackendProviderSentinels: true,
        mergedProviderProjectionById: current?.mergedProviderProjectionById ?? null,
        mergedBackendProjectionById: current?.mergedBackendProjectionById ?? null,
        discoveredBackendIds: current?.discoveredBackendIds,
    });
}
