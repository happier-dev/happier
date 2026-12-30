import * as React from 'react';

import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { PlanChangePage } from '@/components/sessions/plans/PlanChangePage';
import { readPlanChangeSource } from '@/components/sessions/plans/planChangeRoute';
import { SessionInvalidLinkFallback } from '@/components/sessions/shell/SessionInvalidLinkFallback';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { createSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';
import { useHydrateSessionForRoute } from '@/hooks/session/useHydrateSessionForRoute';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { isSessionRouteHydrationAvailable, isSessionRouteHydrationMissing } from '@/sync/domains/session/sessionRouteHydrationState';

export function WorkspaceRouteBody() {
    const params = useLocalSearchParams<{ id: string; serverId?: string; from?: string; plan?: string }>();
    const routeScope = React.useMemo(() => createSessionRouteServerScope(params), [params]);
    const sessionId = normalizeSessionId(params.id);
    const { from, plan } = params;
    const source = React.useMemo(() => readPlanChangeSource({ from, plan }), [from, plan]);
    const hydration = useHydrateSessionForRoute(sessionId, 'PlanChangeRoute.ensureSessionVisible', { ...routeScope.hydrationOptions, hydrateMessages: false });
    if (!sessionId || !source || isSessionRouteHydrationMissing(hydration)) return <SessionInvalidLinkFallback hydration={hydration} />;
    if (!isSessionRouteHydrationAvailable(hydration)) return <ActivitySpinner size="small" />;
    return <PlanChangePage key={`${source.kind}:${source.id}`} sessionId={sessionId} serverId={hydration.serverId ?? routeScope.serverId} source={source} />;
}

export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
