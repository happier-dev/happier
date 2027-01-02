import { Platform } from 'react-native';
import * as React from 'react';

import { useDestinationInstanceKey, useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useSessionPaneUrlState } from '@/components/sessions/panes/url/useSessionPaneUrlState';
import { useSessionPaneUrlSync } from '@/components/sessions/panes/url/useSessionPaneUrlSync';
import { useSessionCockpitSurfaceNavigation } from '@/components/workspaceCockpit/session/SessionCockpitSurfaceNavigation';

/**
 * The Session pane's URL mirror and its default-open rule. It is the one reader of the whole pane
 * scope and the destination's pane params, and renders nothing: a side-tab change re-renders this
 * leaf, not the Session view around it (P03-TAB-CONTENT-2 W4).
 */
export const SessionPaneUrlSyncHost = React.memo(function SessionPaneUrlSyncHost(props: Readonly<{
    paneScopeId: string;
    multiPaneEnabled: boolean;
    sessionsRightPaneDefaultOpen: boolean;
    deviceType: string;
    surfaceVisible: boolean;
    paneUrlSyncRouteActive: boolean;
    /** `false` for a Session presented inside another surface: no URL mirror and no default open. */
    paneEffectsEnabled: boolean;
}>) {
    const router = useDestinationRouter();
    const hosted = useDestinationInstanceKey() !== null;
    const cockpitNavigation = useSessionCockpitSurfaceNavigation();
    const pane = useAppPaneScope(props.paneScopeId);
    const urlState = useSessionPaneUrlState();
    const paneEffectsEnabled = props.paneEffectsEnabled;
    const right = pane.scopeState?.right;
    const shouldOpenDefaultRightPane = paneEffectsEnabled
        && props.sessionsRightPaneDefaultOpen
        && props.multiPaneEnabled
        && (Platform.OS === 'web' || props.deviceType === 'tablet')
        && !urlState?.rightTabId
        && right?.isOpen !== true
        && right?.activeTabId == null;

    useSessionPaneUrlSync({
        enabled: paneEffectsEnabled
            && (hosted ? props.surfaceVisible : props.paneUrlSyncRouteActive)
            && props.multiPaneEnabled
            && (Platform.OS === 'web' || (hosted && props.deviceType === 'tablet')),
        browserMirrorsEnabled: paneEffectsEnabled && !hosted && Platform.OS === 'web',
        routeParamWriteEnabled: !cockpitNavigation,
        routeParamSyncEnabled: paneEffectsEnabled && (hosted || props.paneUrlSyncRouteActive),
        defaultRightTabId: shouldOpenDefaultRightPane ? 'files' : undefined,
        scopeKey: props.paneScopeId,
        scopeState: pane.scopeState,
        urlState,
        pane,
        setParams: paneEffectsEnabled
            && (hosted || props.paneUrlSyncRouteActive)
            && typeof router.setParams === 'function'
            ? router.setParams.bind(router)
            : null,
    });

    return null;
});
