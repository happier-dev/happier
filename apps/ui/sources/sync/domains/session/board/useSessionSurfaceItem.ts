import * as React from 'react';
import { useScopedHomeEndpointStatus } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { useSessionSystemRecordBinding } from '@/sync/domains/sessionSystemRecords/useSessionSystemRecordBinding';
import { observeSessionSurfaceItem, readRetainedSessionSurfaceItem, type SessionSurfaceItemBinding } from './observeSessionSurfaceItem';

export function useSessionSurfaceItem(input: Readonly<{
    serverId: string | null;
    sessionId: string;
    itemId: string;
    enabled: boolean;
}>): SessionSurfaceItemBinding & Readonly<{ refresh: () => void }> {
    const observe = React.useCallback((options: Omit<Parameters<typeof observeSessionSurfaceItem>[0], 'itemId'>) => observeSessionSurfaceItem({ ...options, itemId: input.itemId }), [input.itemId]);
    const loading = React.useMemo(() => ({ status: 'ready' as const, item: { itemId: input.itemId, revision: null, state: { kind: 'loading' as const } }, freshness: 'stale' as const, reachability: 'unknown' as const, loading: 'initial' as const }), [input.itemId]);
    const read = React.useCallback((options: Omit<Parameters<typeof readRetainedSessionSurfaceItem>[0], 'itemId'>) => readRetainedSessionSurfaceItem({ ...options, itemId: input.itemId }), [input.itemId]);
    const homeOffline = useScopedHomeEndpointStatus(input.enabled ? input.serverId : null) === 'offline';
    const observed = useSessionSystemRecordBinding<Extract<SessionSurfaceItemBinding, { status: 'ready' }>>({ ...input, observe, read, loading });
    return React.useMemo(() => {
        if (homeOffline && observed.status === 'ready' && observed.reachability !== 'offline') {
            return { ...observed, reachability: 'offline' as const };
        }
        return observed;
    }, [homeOffline, observed]);
}
