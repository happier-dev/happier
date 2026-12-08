import { sessionUiActionClientRpcMethod } from '@happier-dev/protocol/actions/clientDispatchV1';
import { getDesktopAppWindowMountedSurfaces } from '@/desktop/window/appWindowSurface';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getVisibleSessionSurfaces } from './sessionSurfaceVisibility';

/** Sessions this app can address locally or through its mounted desktop windows. */
export function readSessionUiSocketMembership(serverId: string, accountId: string): string[] {
    const canonicalServerId = resolveServerProfileScopeIdForIdentifier(serverId);
    const sessionMethod = sessionUiActionClientRpcMethod();
    return [...new Set([
        ...getVisibleSessionSurfaces().filter(address => address.serverId === canonicalServerId)
            .map(address => address.sessionId),
        ...getDesktopAppWindowMountedSurfaces().flatMap(surface => (
            resolveServerProfileScopeIdForIdentifier(surface.homeId) === canonicalServerId
            && surface.accountId === accountId && surface.sessionId
            && surface.methods?.includes(sessionMethod)
                ? [surface.sessionId] : []
        )),
    ])].sort();
}
