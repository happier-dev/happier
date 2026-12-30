import { useEndpointConnectivity } from '@/sync/domains/state/storage';
import { useReportedHomeServerId } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { isHomeEndpointRestarting } from '@/components/navigation/connectionStatus/resolveConnectionHealth';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

/**
 * The Home connection is down: retained memory stays readable, but nothing can be saved or searched.
 * The page says so once, instead of each degraded part (counts, search) blaming a Machine for it.
 */
export function useMemoryOffline(serverId: string) {
    const { status, reason, lastDisconnectedAt } = useEndpointConnectivity();
    const reportedServerId = useReportedHomeServerId();
    const matchesHome = reportedServerId !== null && areServerProfileIdentifiersEquivalent(serverId, reportedServerId);
    const notice = !matchesHome ? null
        : isHomeEndpointRestarting(status, reason) ? 'homeGovernance.runtime.waitingForHome'
        : status === 'offline' ? 'memoryContext.memory.offlineHeld'
        : null;
    return { offline: notice !== null, since: lastDisconnectedAt, notice } as const;
}
