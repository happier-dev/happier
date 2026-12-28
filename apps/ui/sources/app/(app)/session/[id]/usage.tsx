import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import * as React from 'react';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { UsageWidgetPage } from '@/components/settings/usage/UsageWidgetPage';
import { buildUsageRouteParams, resolveUsagePageInitialFilters } from '@/components/settings/usage/usageRouteParams';
import { SessionInvalidLinkFallback } from '@/components/sessions/shell/SessionInvalidLinkFallback';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { createSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';
import { SessionRouteHydrationPublication, useReadSessionRouteHydration } from '@/hooks/session/useHydrateSessionForRoute';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { isSessionRouteHydrationAvailable, isSessionRouteHydrationMissing } from '@/sync/domains/session/sessionRouteHydrationState';

export function SessionUsageScreenRoute() {
    const params = useLocalSearchParams<{ id: string; serverId?: string | string[] }>();
    const router = useRouter();
    const initialFilters = React.useMemo(() => resolveUsagePageInitialFilters(params), [params]);
    const handleFiltersChange = React.useCallback((filters: Parameters<typeof buildUsageRouteParams>[0]) => {
        const { layoutId: _layoutId, ...owned } = buildUsageRouteParams(filters);
        router.setParams(owned);
    }, [router]);
    const routeScope = React.useMemo(() => createSessionRouteServerScope(params as Record<string, unknown>), [params]);
    const sessionId = normalizeSessionId(params.id);
    const routeHydrationState = useReadSessionRouteHydration(
        sessionId,
        'SessionUsageRoute.ensureSessionVisible',
        routeScope.hydrationOptions,
    );

    // The destination supplies this exact Home's binding when hosted. A standalone
    // deep link resolves the same credential owner after route hydration admits the Home.
    const { binding: authority } = useServerCredentialAccountScopeBinding(
        routeHydrationState.kind === 'available' ? routeHydrationState.serverId : undefined,
    );

    if (!sessionId || !isSessionRouteHydrationAvailable(routeHydrationState)) {
        const missing = !sessionId || isSessionRouteHydrationMissing(routeHydrationState);
        return <>
            <SessionRouteHydrationPublication hydration={routeHydrationState} />
            {missing ? <SessionInvalidLinkFallback hydration={routeHydrationState} /> : <ActivitySpinner size="small" />}
        </>;
    }

    // The loaded page publishes hydration and Usage commands in the same current context record.
    return <UsageWidgetPage sessionId={sessionId} sessionRouteHydration={routeHydrationState} authority={authority}
        initialFilters={initialFilters} onFiltersChange={handleFiltersChange} />;
}

export { SessionUsageScreenRoute as WorkspaceRouteBody };

export default function RouteEntry() { return <WorkspaceRouteEntry Body={SessionUsageScreenRoute} />; }
