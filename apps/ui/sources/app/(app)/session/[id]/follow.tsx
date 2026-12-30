import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import * as React from 'react';
import { Stack, useLocalSearchParams, useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { openFollowNotificationSettings } from '@/components/sessions/follow/openFollowNotificationSettings';
import { AccountSessionFollowControl } from '@/components/sessions/follow/AccountSessionFollowControl';
import { SessionFollowRouteAvailability } from '@/components/sessions/follow/SessionFollowRouteAvailability';
import { FollowEditorPage } from '@/components/sessions/follow/FollowEditorPage';
import { SessionInvalidLinkFallback } from '@/components/sessions/shell/SessionInvalidLinkFallback';
import { buildScopedSessionRouteHref, readSessionRouteServerId } from '@/hooks/session/sessionRouteServerScope';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';

export function SessionFollowScreen() {
    const params = useLocalSearchParams<{ id?: string | string[]; serverId?: string | string[]; archived?: string }>();
    const router = useRouter();
    const openingSettings = React.useRef(false);
    const sessionId = normalizeSessionId(params.id);
    const serverId = readSessionRouteServerId(params);
    const backToSession = React.useCallback(() => {
        if (!sessionId || !serverId) return;
        safeRouterBack({ router, fallbackHref: buildScopedSessionRouteHref({ sessionId, serverId }) as Href });
    }, [router, serverId, sessionId]);
    if (!sessionId || !serverId) return <SessionInvalidLinkFallback />;
    const address = { serverId, sessionId };
    const followingHeader = (
        <Stack.Screen options={{ headerShown: true, title: t('session.follow.editor.title') }} />
    );
    return <SessionFollowRouteAvailability serverId={serverId} onBack={backToSession} header={followingHeader}>
        <AccountSessionFollowControl
            address={address}
            archived={params.archived === '1'}
            onClose={() => {
                if (!openingSettings.current) backToSession();
            }}
            onOpenNotificationSettings={() => {
                openingSettings.current = true;
                void openFollowNotificationSettings({
                    serverId,
                    navigate: () => router.replace('/settings/notifications'),
                }).finally(() => { openingSettings.current = false; });
            }}
            // The page scrolls; Unfollow · Done stay in thumb reach under it (lab P2-Ap).
            frame={(parts) => <FollowEditorPage title={parts.title} subtitle={parts.subtitle} footer={parts.footer}
                footerTestID="session-follow-footer">{parts.body}</FollowEditorPage>}
        />
    </SessionFollowRouteAvailability>;
}

export { SessionFollowScreen as WorkspaceRouteBody };

export default function RouteEntry() { return <WorkspaceRouteEntry Body={SessionFollowScreen} />; }
