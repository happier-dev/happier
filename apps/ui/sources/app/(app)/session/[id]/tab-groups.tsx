import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';

import { BrowserTabGroupsPage } from '@/components/browser/tabGroups/BrowserTabGroupsPage';
import { useSessionMachineControlTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { SessionInvalidLinkFallback } from '@/components/sessions/shell/SessionInvalidLinkFallback';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { usePhoneDestinationBack } from '@/components/ui/layout/usePageBackControl';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { buildScopedSessionRouteHref, createSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';
import { useHydrateSessionForRoute } from '@/hooks/session/useHydrateSessionForRoute';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { isSessionRouteHydrationAvailable, isSessionRouteHydrationMissing } from '@/sync/domains/session/sessionRouteHydrationState';
import { useSession } from '@/sync/domains/state/storage';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { t } from '@/text';

/** `/session/[id]/tab-groups`: the tab groups of the person's Chrome on the Machine this Session runs on. */
export function SessionTabGroupsRoute() {
    const params = useLocalSearchParams<{ id: string; serverId?: string | string[] }>();
    const routeScope = React.useMemo(() => createSessionRouteServerScope(params as Record<string, unknown>), [params]);
    const sessionId = normalizeSessionId(params.id);
    const inheritedBack = useNavigationBackControl();
    // A phone opened straight on this page goes back to its Session.
    const phoneBack = usePhoneDestinationBack('session-tab-groups:back',
        buildScopedSessionRouteHref({ sessionId: sessionId ?? '', serverId: routeScope.serverId }));
    const hydration = useHydrateSessionForRoute(sessionId, 'SessionTabGroupsRoute.ensureSessionVisible', { ...routeScope.hydrationOptions, hydrateMessages: false });
    const session = useSession(sessionId, routeScope.serverId ?? undefined);
    const serverId = routeScope.serverId ?? session?.serverId ?? null;
    const machineId = useSessionMachineControlTarget(sessionId, serverId)?.machineId ?? null;
    const machineIds = React.useMemo(() => machineId ? [machineId] : [], [machineId]);
    const machineName = useMachineDisplayNamesById(machineIds, serverId ? { serverId } : undefined)[machineId ?? ''] ?? t('common.machine');

    if (!sessionId || isSessionRouteHydrationMissing(hydration)) return <SessionInvalidLinkFallback hydration={hydration} />;
    if (!isSessionRouteHydrationAvailable(hydration)) return <ActivitySpinner size="small" />;
    return <NavigationBackChromeProvider control={phoneBack ?? inheritedBack}>
        <BrowserTabGroupsPage sessionId={sessionId} serverId={serverId} machineId={machineId} machineName={machineName} />
    </NavigationBackChromeProvider>;
}

export { SessionTabGroupsRoute as WorkspaceRouteBody };

export default function RouteEntry() { return <WorkspaceRouteEntry Body={SessionTabGroupsRoute} />; }
