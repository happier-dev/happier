import * as React from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams, useNavigation, useRouter, useIsFocused, useIsPresented, type Href } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet } from 'react-native-unistyles';

import { normalizeSessionMobileSurface } from '@/components/workspaceCockpit/session/sessionCockpitState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { readSessionRouteServerId } from '@/hooks/session/sessionRouteServerScope';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';

import { DiscussionDetailsView, DiscussionPhoneChrome } from '@/components/discussions/DiscussionDetailsView';
import { DiscussionsColumn } from './DiscussionsColumn';
import { DiscussionPaneHost } from './DiscussionRightSidebar';
import { readDiscussionListFailureLine } from './discussionListFailureLine';
import { useOpenDiscussion } from './useOpenDiscussion';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { UnavailableDestinationPage } from '@/components/navigation/UnavailableDestinationPage';
import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { useDiscussionActiveListSnapshot } from '@/sync/ops/discussions/useDiscussionRepositorySnapshot';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { InboxCanvasDiscussion } from './InboxCanvasDiscussion';
import { buildDiscussionRouteHref, buildDiscussionsRouteHref, readDiscussionRouteAnchor, readDiscussionRouteDraftId } from './discussionRoutes';
import { artifactViewRoute } from '@/components/artifacts/artifactBrowserModel';
import { useActiveServerAccountScopeLifetime, useSetting } from '@/sync/domains/state/storage';
import { useDeviceType } from '@/utils/platform/responsive';
import { isMobileWorkspaceCockpitEnabled } from '@/components/workspaceCockpit/mobileWorkspaceExperience';
import { normalizeDiscussionMobileSurface } from '@/components/workspaceCockpit/discussion/discussionCockpitState';
import { randomUUID } from '@/platform/randomUUID';

const NO_SERVER_IDS: readonly string[] = Object.freeze([]);

const styles = StyleSheet.create(() => ({
    root: { flex: 1 },
    // The index page's invitation sits in the middle of the page (lab T2-E).
    indexPage: { flex: 1, justifyContent: 'center' },
}));

// Every Discussion surface draws its own navigation band, the unavailable page included.
const SCREEN_OPTIONS = Object.freeze({ headerShown: false });

function readParam(value: string | string[] | undefined): string | null {
    const raw = Array.isArray(value) ? value[0] : value;
    const normalized = raw?.trim() ?? '';
    return normalized ? normalized : null;
}

export function DiscussionRouteScreen(props: Readonly<{
    kind: 'list' | 'new' | 'discussion' | 'conversation';
}>): React.ReactElement {
    const router = useRouter();
    const navigation = useNavigation();
    const params = useLocalSearchParams<{
        serverId?: string | string[];
        discussionId?: string | string[];
        messageId?: string | string[];
        sourceSurface?: string | string[];
        anchor?: string | string[];
        anchorSessionId?: string | string[];
        anchorMessageId?: string | string[];
        returnArtifactId?: string | string[];
        canvasArtifactId?: string | string[];
        draftId?: string | string[];
        mobileSurface?: string | string[];
    }>();
    const explicitServerId = readSessionRouteServerId(params);
    // An unqualified Home launcher captures its destination once. Changing the
    // selected Home cannot retarget a retained draft or in-flight operation. A cold
    // launch mounts before the Account is admitted: the capture waits for its scope.
    const activeServerId = useActiveServerAccountScopeLifetime(explicitServerId === null || params.canvasArtifactId !== undefined)?.scope.serverId ?? null;
    const [capturedServerId, setCapturedServerId] = React.useState(() => explicitServerId ?? activeServerId);
    if (capturedServerId === null && activeServerId !== null) setCapturedServerId(activeServerId);
    const requestedServerId = explicitServerId ?? capturedServerId;
    const requestedServerIds = React.useMemo(
        () => requestedServerId ? [requestedServerId] : NO_SERVER_IDS,
        [requestedServerId],
    );
    const bindings = useServerCredentialAccountScopeBindings(requestedServerIds);
    const binding = React.useMemo(() => [...bindings.values()][0] ?? null, [bindings]);
    const serverId = binding?.scope.serverId ?? requestedServerId;
    const address = React.useMemo(() => serverId ? { serverId } : null, [serverId]);
    const discussionId = readParam(params.discussionId);
    const kind = props.kind === 'conversation' ? discussionId ? 'discussion' : 'new' : props.kind;
    const messageId = readParam(params.messageId);
    const canvasArtifactId = readParam(params.canvasArtifactId);
    const routeDraftId = readDiscussionRouteDraftId(params.draftId);
    const [entryDraftId] = React.useState(randomUUID);
    const draftId = kind === 'new' && routeDraftId === undefined ? entryDraftId : routeDraftId;
    const anchorSessionId = readParam(params.anchorSessionId);
    const anchorMessageId = readParam(params.anchorMessageId);
    const anchorParam = readParam(params.anchor);
    const anchor = React.useMemo(() => readDiscussionRouteAnchor({ serverId,
        anchor: anchorParam, anchorSessionId, anchorMessageId }), [anchorMessageId, anchorParam, anchorSessionId, serverId]);
    const routeFocused = useIsFocused();
    const presented = useIsPresented();
    const sourceSurface = normalizeSessionMobileSurface(readParam(params.sourceSurface)) ?? 'discussions';
    // Opened from a passage in a Doc: Back returns to that Doc (lab K1-Ap).
    const returnArtifactId = readParam(params.returnArtifactId);
    const fallbackHref = returnArtifactId ? artifactViewRoute(returnArtifactId, { serverId: serverId ?? undefined })
        : serverId ? buildDiscussionsRouteHref({ serverId }) : '/';
    React.useEffect(() => {
        // Covered by a page opened above it, this screen no longer decides the address.
        if (!routeFocused || explicitServerId && (kind !== 'new' || params.draftId !== undefined)
            || !address || anchor === null || kind === 'new' && draftId === null) return;
        const href = kind === 'list'
            ? buildDiscussionsRouteHref(address)
            : kind === 'new'
                ? buildDiscussionRouteHref({ target: { kind: 'new', address, ...(draftId ? { draftId } : {}), ...(anchor ? { anchor } : {}) }, sourceSurface,
                    ...(returnArtifactId ? { returnArtifactId } : {}) })
                : discussionId
                    ? buildDiscussionRouteHref({ target: { kind: 'discussion', address, discussionId, ...(messageId ? { messageId } : {}) }, sourceSurface, ...(returnArtifactId ? { returnArtifactId } : {}) })
                    : null;
        if (href) router.redirect(href as Href);
    }, [address, anchor, discussionId, draftId, messageId, explicitServerId, params.draftId, kind, returnArtifactId, routeFocused, router, sourceSurface]);
    const onBack = React.useCallback(() => safeRouterBack({
        router,
        navigation,
        fallbackHref: fallbackHref as Href,
    }), [fallbackHref, navigation, router]);
    const columnVisible = useAppShellColumn().columnVisible;
    // The mounted Discussion lends this presentation to both phone chrome presenters.
    const deviceType = useDeviceType();
    const mobileWorkspaceExperience = useSetting('mobileWorkspaceExperienceV1');
    const phoneSurfaces = !columnVisible && isMobileWorkspaceCockpitEnabled({ deviceType, mobileWorkspaceExperience });
    const mobileSurface = normalizeDiscussionMobileSurface(readParam(params.mobileSurface)) ?? 'chat';
    // No Discussion surface can mount for this link; on a phone its page keeps Back.
    const unopenable = !address || (kind === 'new' && (anchor === null || draftId === null)) || (kind === 'discussion' && !discussionId);

    const canvasDiscussion = kind === 'discussion' && discussionId && messageId && canvasArtifactId
        && binding && binding.scope.serverId === activeServerId
        ? { scope: binding.scope, artifactId: canvasArtifactId, discussionId, messageId } : null;
    const discussion = (
        <DiscussionPaneHost discussionId={kind === 'discussion' ? discussionId! : undefined} draftId={draftId} scope={binding?.scope ?? null}
            // A draft keeps the same rail (draft panels), so its first send does not shift the layout (F11).
            paneEnabled={deviceType !== 'phone' && (kind === 'discussion' || kind === 'new')}
            phoneSurface={phoneSurfaces && kind === 'discussion' ? mobileSurface : null}
            onSurfaceChange={surface => router.setParams({ mobileSurface: surface === 'chat' ? undefined : surface })}
            onBackToThread={() => router.setParams({ mobileSurface: undefined })}
            main={address && <DiscussionDetailsView
                target={kind === 'new'
                    ? { kind: 'new', address, ...(draftId ? { draftId } : {}), ...(anchor ? { anchor } : {}) }
                    : { kind: 'discussion', address, discussionId: discussionId!, ...(messageId ? { messageId } : {}) }}
                active={presented} standaloneSurface onClose={onBack}
                onCreated={(discussion, passageRoot) => router.replace(buildDiscussionRouteHref({
                    target: { kind: 'discussion', address, discussionId: discussion.id,
                        ...(passageRoot ? { messageId: passageRoot.messageId } : {}) },
                    sourceSurface, ...(returnArtifactId ? { returnArtifactId } : {}),
                }) as Href)}
            />} />
    );
    return (
        <View style={styles.root}>
            <Stack.Screen options={SCREEN_OPTIONS} />
            <SurfaceStateSizeProvider size={deviceType === 'phone' ? 'phone' : 'page'}>
            {unopenable ? (
                columnVisible
                    ? <SurfaceStateCard kind="unavailable" title={t('common.unavailable')} />
                    : <UnavailableDestinationPage testID="discussion-unavailable" title={t('common.unavailable')} fallbackHref={fallbackHref as Href} />
            ) : kind === 'list' ? (
                !columnVisible
                    ? <DiscussionsColumn surface="page" />
                    : binding
                        ? <DiscussionsIndexPage address={address} binding={binding} />
                        : <SurfaceStateCard kind="unavailable" title={t('sessionConversation.discussion.unavailableTitle')} />
            ) : canvasDiscussion ? (
                <InboxCanvasDiscussion key={JSON.stringify([activeServerId, discussionId, messageId, canvasArtifactId])}
                    {...canvasDiscussion} focused={routeFocused} fallback={discussion}
                    loading={<DiscussionPhoneChrome enabled={deviceType === 'phone'} onBack={onBack}>
                        <SurfaceStateCard testID="inbox-canvas-discussion-loading" kind="loading"
                            title={t('sessionConversation.discussion.loadingTitle')} accessibilitySemantics="status" />
                    </DiscussionPhoneChrome>} />
            ) : discussion}
            </SurfaceStateSizeProvider>
        </View>
    );
}

/**
 * `/discussions` beside the column (lab T2-E): with none yet, the page invites the first one; otherwise
 * it asks which to open. It never opens one by itself, because opening a Discussion reads it. A list that
 * could not be read says so: with nothing known, neither sentence is true.
 */
function DiscussionsIndexPage(props: Readonly<{ address: Readonly<{ serverId: string }>; binding: ServerCredentialAccountScopeBinding }>) {
    const { scope } = props.binding;
    const client = React.useMemo(() => createDiscussionClient({ scope, availability: 'available' }), [scope]);
    const repository = React.useMemo(() => getDiscussionRepository({
        scope, address: props.address, client, accountLifetime: props.binding,
    }), [client, props.address, props.binding, scope]);
    const active = useDiscussionActiveListSnapshot(repository);
    // The column may show another list (a link or Back to this page leaves it on My work), so the page asks itself.
    React.useEffect(() => {
        const unmount = repository.mount();
        if (repository.getListSnapshot().lists.active.status === 'idle') void repository.refreshList('active');
        return unmount;
    }, [repository]);
    const { openNewDiscussion } = useOpenDiscussion({ address: props.address, sourceSurface: 'discussions', observeActiveKey: false });
    if (active.items.length === 0 && (active.status === 'idle' || active.status === 'loading')) return null;
    const none = active.items.length === 0;
    if (none && active.status !== 'ready') return (
        <SurfaceStateCard testID="discussions-index-error" kind="error" title={readDiscussionListFailureLine(active.status, active.errorCode)}
            action={{ label: t('session.collaboration.discussion.retry'), testID: 'discussions-index-error-action',
                onPress: () => { void repository.refreshList('active'); } }} />
    );
    return (
        <View style={styles.indexPage}>
        <EmptyState
            testID={none ? 'discussions-index-invite' : 'discussions-index-idle'}
            layout="centered"
            scene="invitePeople"
            title={none ? t('session.collaboration.discussion.home.inviteTitle') : t('session.collaboration.discussion.home.idleTitle')}
            subtitle={none ? t('session.collaboration.discussion.home.inviteBody') : t('session.collaboration.discussion.home.idleBody')}
            primaryAction={{ label: t('session.collaboration.discussion.newDiscussion'), onPress: openNewDiscussion }}
        />
        </View>
    );
}
