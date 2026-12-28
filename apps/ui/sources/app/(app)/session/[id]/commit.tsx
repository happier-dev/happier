import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import * as React from 'react';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Platform, View } from 'react-native';
import { SessionCommitDetailsView } from '@/components/sessions/files/views/SessionCommitDetailsView';
import { useDeviceType } from '@/utils/platform/responsive';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { shouldRedirectDetailsRouteToPanes } from '@/components/ui/panels/shouldRedirectDetailsRouteToPanes';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { serializeSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { createSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';
import { SessionInvalidLinkFallback } from '@/components/sessions/shell/SessionInvalidLinkFallback';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { useHydrateSessionForRoute } from '@/hooks/session/useHydrateSessionForRoute';
import { isSessionRouteHydrationAvailable, isSessionRouteHydrationMissing } from '@/sync/domains/session/sessionRouteHydrationState';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useDestinationPaneScopeId, useDestinationPageTitle } from '@/components/appShell/workspace/DestinationInstanceHost';

function decodeSha(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

const NO_PANE_SUBSCRIPTION = () => null;

export function CommitScreen() {
    const router = useRouter();
    const params = useLocalSearchParams<{ id: string; serverId?: string }>();
    const routeScope = React.useMemo(() => createSessionRouteServerScope(params), [params]);
    const { id: sessionIdParam } = params;
    const sessionId = normalizeSessionId(sessionIdParam);
    const routeHydrationState = useHydrateSessionForRoute(
        sessionId,
        'SessionCommitRoute.ensureSessionVisible',
        routeScope.hydrationOptions,
    );
    const sessionHydrated = isSessionRouteHydrationAvailable(routeHydrationState);
    const { sha: shaParam } = useLocalSearchParams<{ sha: string }>();
    // Commit refs cannot contain whitespace; accept accidental "oneline" strings by taking the first token.
    const shaRaw = decodeSha(shaParam || '').trim();
    const sha = shaRaw.split(/\s+/)[0] ?? '';
    useDestinationPageTitle(sha.slice(0, 7));

    const multiPaneEnabled = useLocalSetting('uiMultiPanePanelsEnabled');
    const arrangement = useLocalSetting('paneArrangement');
    const deviceType = useDeviceType();
    const containerWidthPx = useWindowWidth();
    const shouldRedirect =
        Boolean(sessionId)
        && Boolean(sha)
        && sessionHydrated
        && shouldRedirectDetailsRouteToPanes({ containerWidthPx, deviceType, multiPaneEnabled, arrangement });

    const { openDetailsTab } = useAppPaneScope(
        useDestinationPaneScopeId(createSessionPaneScopeId(sessionId, routeScope.serverId)),
        NO_PANE_SUBSCRIPTION,
    );
    const shouldUseDetailsScreen = Platform.OS !== 'web';
    const hasRedirectedToDetailsRef = React.useRef(false);

    React.useEffect(() => {
        hasRedirectedToDetailsRef.current = false;
    }, [sessionId, sha]);

    React.useEffect(() => {
        if (!shouldRedirect) return;
        if (shouldUseDetailsScreen) {
            openDetailsTab({
                key: `commit:${sha}`,
                kind: 'commit',
                title: sha.slice(0, 7),
                resource: { kind: 'commit', commitHash: sha },
            }, { intent: 'preview' });
        }
        router.redirect({
            pathname: '/session/[id]',
            params: routeScope.withParams({
                id: sessionId,
                ...(!shouldUseDetailsScreen ? serializeSessionPaneUrlState({ details: { kind: 'commit', sha } }) : {}),
            }),
        });
    }, [openDetailsTab, routeScope, router, sessionId, sha, shouldRedirect, shouldUseDetailsScreen]);

    React.useEffect(() => {
        if (shouldRedirect) return;
        if (!shouldUseDetailsScreen) return;
        if (hasRedirectedToDetailsRef.current) return;
        if (!sessionId) return;
        if (!sha) return;
        if (!sessionHydrated) return;
        hasRedirectedToDetailsRef.current = true;
        openDetailsTab(
            {
                key: `commit:${sha}`,
                kind: 'commit',
                title: sha.slice(0, 7),
                resource: { kind: 'commit', commitHash: sha },
            },
            { intent: 'preview' },
        );
        router.redirect({
            pathname: '/session/[id]/details',
            params: routeScope.withParams({
                id: sessionId,
                ...serializeSessionPaneUrlState({ details: { kind: 'commit', sha } }),
            }),
        } as any);
    }, [openDetailsTab, routeScope, router, sessionHydrated, sessionId, sha, shouldRedirect, shouldUseDetailsScreen]);

    if (!sessionId || !sha || isSessionRouteHydrationMissing(routeHydrationState)) {
        return <SessionInvalidLinkFallback hydration={routeHydrationState} />;
    }
    if (!sessionHydrated) {
        return (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                <ActivitySpinner size="small" />
            </View>
        );
    }
    if (shouldRedirect) return null;
    if (shouldUseDetailsScreen) return null;
    return <SessionCommitDetailsView sessionId={sessionId} serverId={routeScope.serverId} sha={sha} onBack={() => router.back()} />;
}

export { CommitScreen as WorkspaceRouteBody };

export default function RouteEntry() { return <WorkspaceRouteEntry Body={CommitScreen} />; }
