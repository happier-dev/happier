import * as React from 'react';

import { clearPendingNavigationLanding, setPendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import { useDestinationFocus } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { SessionQuestionHandoverRoute } from '@/hooks/session/sessionRouteServerScope';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';

export const SessionQuestionHandoverRouteContext = React.createContext<SessionQuestionHandoverRoute | null>(null);

export function SessionQuestionHandoverLanding({ route }: Readonly<{ route: SessionQuestionHandoverRoute }>) {
    const focused = useDestinationFocus();
    const resolution = useServerCredentialAccountScopeResolution(route.serverId);
    const accountId = resolution.kind === 'bound' ? resolution.scope.accountId : null;
    React.useLayoutEffect(() => {
        if (!focused || !accountId) return;
        const { sessionId, serverId, requestId, turnId, requestCreatedAt } = route;
        const address = { sessionId, serverId };
        const landing = setPendingNavigationLanding(address, requestId, 'pending', 'prompt', undefined,
            { ...address, requestId, turnId, requestCreatedAt, accountId });
        return () => clearPendingNavigationLanding(landing);
    }, [accountId, focused, route]);
    return null;
}
