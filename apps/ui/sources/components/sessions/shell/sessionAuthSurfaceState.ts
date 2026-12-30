import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { selectSyncErrorForServer } from '@/sync/runtime/connectivity/syncErrorScope';
import { createNotAuthenticatedError } from '@/sync/runtime/connectivity/authErrors';
import type { SessionRouteHydrationState } from '@/sync/domains/session/sessionRouteHydrationState';

export type SessionAuthSurfaceState = Readonly<{
    message: string;
}>;

export function resolveSessionAuthSurfaceState(params: Readonly<{
    activeServerId: string | null | undefined;
    targetServerId: string | null | undefined;
    endpointStatus: unknown;
    routeHydrationState?: SessionRouteHydrationState | null;
    syncError: {
        message: string;
        kind: 'auth' | 'config' | 'network' | 'server' | 'unknown';
        serverId?: string | null;
    } | null;
}>): SessionAuthSurfaceState | null {
    const syncError = selectSyncErrorForServer(params.syncError, params.targetServerId);
    if (syncError?.kind === 'auth') {
        return { message: syncError.message };
    }
    const activeServerId = params.activeServerId?.trim() || null;
    const targetServerId = params.targetServerId?.trim() || null;
    const endpointAuthFailed = params.endpointStatus === 'auth_failed'
        && (targetServerId === activeServerId || areServerProfileIdentifiersEquivalent(targetServerId, activeServerId));
    if (endpointAuthFailed || (
        params.routeHydrationState?.kind === 'missing'
        && (params.routeHydrationState.cause === 'unauthorized'
            || params.routeHydrationState.cause === 'auth_unavailable')
    )) {
        return { message: createNotAuthenticatedError().message };
    }
    return null;
}
