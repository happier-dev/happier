import * as React from 'react';

import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useOptionalAppPaneScopeLayout, type AppPaneScopeLayoutState } from '@/components/appShell/panes/hooks/useAppPaneScopeLayout';
import { useDestinationPathname, useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { parseSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useSessionCockpitSurfaceNavigation } from '@/components/workspaceCockpit/session/SessionCockpitSurfaceNavigation';
import { resolveSessionRoutePathForSurface } from '@/components/workspaceCockpit/session/sessionCockpitState';

/** The full page of a Session's Details: nothing of the Session stands beside it. */
function isSessionDetailsPage(pathname: string, sessionId: string): boolean {
    return pathname === `/session/${encodeURIComponent(sessionId)}/details`;
}

function isReadingDockedBesideChat(layout: AppPaneScopeLayoutState | null): boolean {
    return layout !== null && layout.effectiveDetailsOpen
        && !layout.mainHidden && layout.layout.main === 'docked' && layout.layout.details === 'docked';
}

/** Whether the Session's chat is visible beside the reading in its Details, so that the reading needn't repeat it. */
export function useSessionChatStandsBeside(sessionId: string): boolean {
    const pathname = useDestinationPathname();
    return isReadingDockedBesideChat(useOptionalAppPaneScopeLayout()) && !isSessionDetailsPage(pathname, sessionId);
}

/** Only the pane's commands are used, so a change inside the pane draws nothing here again. */
const selectNoPaneState = () => null;

/**
 * Brings a Session's chat in front of the person, from whatever covers it: a phone switches to the chat
 * surface, a Details drawer or overlay side pane over the Session closes, and a full-page reading gives way
 * to the Session. A reading docked beside the visible Session stays where it is. Pane state (open tabs,
 * their scroll) is retained either way.
 */
export function useSessionChatReveal(scopeId: string): () => void {
    const { closeDetails, closeRight } = useAppPaneScope(scopeId, selectNoPaneState);
    const cockpitNavigation = useSessionCockpitSurfaceNavigation();
    const pathname = useDestinationPathname();
    const router = useDestinationRouter();
    // Read at call time: the decision follows the layout the person sees when they ask.
    const layout = useOptionalAppPaneScopeLayout();
    const layoutRef = React.useRef(layout);
    layoutRef.current = layout;
    return React.useCallback(() => {
        const session = parseSessionPaneScopeId(scopeId);
        const fullPageReading = !cockpitNavigation && session !== null
            && isSessionDetailsPage(pathname, session.sessionId);
        const current = layoutRef.current;
        const readingDockedBesideSession = !fullPageReading && isReadingDockedBesideChat(current);
        if (!readingDockedBesideSession) closeDetails();
        // The side pane closes only when it covers the Session (an overlay, or main hidden behind it); docked
        // beside the visible Session it stays. Without a measured layout (a full page) it gives way too.
        const rightCoversSession = current == null || current.mainHidden || current.layout.right === 'overlay';
        if (rightCoversSession) closeRight();
        cockpitNavigation?.switchSurface('chat');
        if (fullPageReading && session) {
            router.replace(resolveSessionRoutePathForSurface(session.sessionId, 'chat', { serverId: session.address?.serverId }));
        }
    }, [closeDetails, closeRight, cockpitNavigation, pathname, router, scopeId]);
}
