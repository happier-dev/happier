import * as React from 'react';

import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { PlanChangePage } from '@/components/sessions/plans/PlanChangePage';
import { readPlanChangeSource } from '@/components/sessions/plans/planChangeRoute';
import { SessionSurfacePresenceProvider } from '@/components/sessions/shell/sessionSurfacePresence';
import { SessionInvalidLinkFallback } from '@/components/sessions/shell/SessionInvalidLinkFallback';
import { ExternalTranscriptLoadIssueBanner } from '@/components/sessions/shell/view/ExternalTranscriptLoadIssueBanner';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { createSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';
import { useHydrateSessionForRoute } from '@/hooks/session/useHydrateSessionForRoute';
import { sync } from '@/sync/sync';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { isSessionRouteHydrationAvailable, isSessionRouteHydrationMissing } from '@/sync/domains/session/sessionRouteHydrationState';

export function WorkspaceRouteBody() {
    const params = useLocalSearchParams<{ id: string; serverId?: string; from?: string; plan?: string }>();
    const routeScope = React.useMemo(() => createSessionRouteServerScope(params), [params]);
    const sessionId = normalizeSessionId(params.id);
    const { from, plan } = params;
    const source = React.useMemo(() => readPlanChangeSource({ from, plan }), [from, plan]);
    const fromSession = source !== null && source.kind !== 'plan_run';
    const hydration = useHydrateSessionForRoute(sessionId, 'PlanChangeRoute.ensureSessionVisible', { ...routeScope.hydrationOptions, hydrateMessages: false });
    const available = isSessionRouteHydrationAvailable(hydration);
    const serverId = hydration.serverId ?? routeScope.serverId;
    React.useEffect(() => {
        if (available && fromSession) sync.onSessionOpenRequested(sessionId, serverId ?? undefined);
    }, [available, fromSession, serverId, sessionId]);
    if (!sessionId || !source || isSessionRouteHydrationMissing(hydration)) return <SessionInvalidLinkFallback hydration={hydration} />;
    if (hydration.kind === 'retrying') return <ExternalTranscriptLoadIssueBanner retrySessionDetails={hydration.retry} />;
    if (!available) return <ActivitySpinner size="small" />;
    const page = <PlanChangePage key={`${source.kind}:${source.id}`} sessionId={sessionId} serverId={serverId} source={source} />;
    return fromSession
        ? <SessionSurfacePresenceProvider sessionId={sessionId} focusedOverride={null} visibleOverride={null}
            sceneActive={null} routeAnchorOverride={null} presentedWhileVisible={false}>{page}</SessionSurfacePresenceProvider>
        : page;
}

export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
