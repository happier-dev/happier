import * as React from 'react';
import { View } from 'react-native';
import { isStoredContentPublicShareActiveV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';

import { presentShareSheet, type ShareSheetAnchor } from '@/components/sharing/presentShareSheet';
import type { SessionAccessEditor } from '@/components/sessions/access/SessionAccessEditor';
import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { useLiveSessionAccessEditorController } from '@/components/sessions/access/useLiveSessionAccessEditorController';
import { useExternalSessionSharingAvailability } from '@/components/sessions/external/sharing/useExternalSessionSharingAvailability';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSessionCollaborationAvailabilityState } from '@/hooks/session/useSessionCollaborationAvailability';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { restoreFocusToBestTarget } from '@/keyboard/focusReturn';
import type { CustomModalInjectedProps } from '@/modal/types';
import { readSessionMetadataLayoutVersion } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { storage } from '@/sync/domains/state/storage';
import { useSessionListRowSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { getSessionName, readSessionNameOnceRead, readSessionOwnTitle } from '@/utils/sessions/sessionUtils';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useHomeDisplayName } from '@/components/settings/server/homeDisplayName';

import { SessionExternalSharingAvailabilitySection } from './SessionExternalSharingAvailabilitySection';
import { SessionPublicLinkSection, useSessionCollaborationPublicLink } from './SessionPublicLinkSection';
import { useExactSessionSnapshot } from './useExactSessionSnapshot';

const LazySessionAccessEditor = retryableLazy(async () => ({
    default: (await import('@/components/sessions/access/SessionAccessEditor')).SessionAccessEditor,
}));

type SessionShareRequest = Readonly<{
    target: SessionAddress;
    query?: string;
    focusTarget?: 'access' | 'publicLink';
    openDirectoryRequest?: 'team';
}>;

/** What the sheet calls the Session until its own exact read arrives: the name its list row already shows. */
function readRowSessionName(row: SessionListRenderableSession | null): string {
    return row ? readSessionNameOnceRead(row, row.serverId) : t('session.untitled');
}

function readRowSessionTitle(row: SessionListRenderableSession | null): string | null {
    return row && isSessionContentReadable(readSessionContentAvailability(row)) ? readSessionOwnTitle(row) : null;
}

/** Every full Session Share entry uses the same responsive modal and exact-Home body. */
export function showSessionShareSheet(request: SessionShareRequest & Readonly<{ anchor?: ShareSheetAnchor; onDismiss?: () => void }>): string {
    const { anchor, onDismiss, ...props } = request;
    const row = readSessionListRowForServerId(storage.getState().sessionListRowsByServerId, props.target.serverId, props.target.sessionId);
    return presentShareSheet({
        component: SessionShareModal,
        props,
        title: t('shareSheet.documents.shareTitle', { name: readRowSessionName(row) }),
        subtitle: t('session.sharing.session'),
        testID: 'session-share-modal',
        ...(anchor ? { anchor } : {}),
        ...(onDismiss ? { onDismissRequest: () => { onDismiss(); return true; } } : {}),
    });
}

function SessionShareModal(props: CustomModalInjectedProps & SessionShareRequest): React.ReactElement {
    const resolution = useServerCredentialAccountScopeResolution(props.target.serverId);
    return resolution.kind === 'bound'
        ? <SessionShareAccountContent key={`${serverAccountScopeKeySuffix(resolution.scope)}:${props.target.sessionId}`}
            {...props} scope={resolution.scope} />
        : <UnboundSessionHomeScopeCard resolution={resolution} serverId={props.target.serverId} testIDPrefix="session-collaboration" />;
}

function SessionShareAccountContent(props: CustomModalInjectedProps & SessionShareRequest & Readonly<{ scope: ServerAccountScope }>) {
    const availability = useSessionCollaborationAvailabilityState(props.scope.serverId);
    const homeName = useHomeDisplayName(getServerProfileById(props.scope.serverId)) ?? t('common.home');
    const snapshot = useExactSessionSnapshot(props.scope, props.target.sessionId);
    const externalAvailability = useExternalSessionSharingAvailability({
        serverId: props.scope.serverId,
        sessionId: props.target.sessionId,
        session: snapshot.session,
        accountScopeKey: serverAccountScopeKeySuffix(props.scope),
    });
    const link = useSessionCollaborationPublicLink({
        scope: props.scope,
        sessionId: props.target.sessionId,
        session: snapshot.session,
        availability: externalAvailability,
        authorityCurrent: snapshot.kind === 'ready',
    });
    const { setChrome } = props;
    const rowName = useSessionListRowSelector(props.scope.serverId, props.target.sessionId, readRowSessionName);
    const rowTitle = useSessionListRowSelector(props.scope.serverId, props.target.sessionId, readRowSessionTitle);
    const title = t('shareSheet.documents.shareTitle', {
        name: snapshot.session
            ? getSessionName(snapshot.session, props.scope.serverId, { snapshotOnly: true, fallbackTitle: rowTitle })
            : rowName,
    });
    React.useEffect(() => { setChrome?.({ kind: 'card', title }); }, [setChrome, title]);
    const publishHeaderActions = React.useCallback((actions: React.ReactNode) => {
        setChrome?.({ kind: 'card', actions, actionsFit: 'icons' });
    }, [setChrome]);
    const publicLinkAnchor = React.useCallback((node: React.ElementRef<typeof View> | null) => {
        if (node && props.focusTarget === 'publicLink') restoreFocusToBestTarget({ current: node });
    }, [props.focusTarget]);
    const [openRowRequest] = React.useState(() => props.focusTarget === 'publicLink' ? { key: 'public-link' } : undefined);
    const expiredLink = link.publicShare !== null && !isStoredContentPublicShareActiveV1(link.publicShare, Date.now());
    const publicLink: React.ComponentProps<typeof SessionAccessEditor>['publicLink'] = link.enabled && (link.canManage ? externalAvailability.sharingPresentation.shareable : snapshot.session !== null) ? {
        stateLabel: !link.canManage ? t('common.unavailable')
            : expiredLink ? t('approvals.status.expired') : link.publicShare !== null ? t('common.on')
                : link.hasLoaded ? t('common.off') : t('common.loading'),
        ...(link.canManage && expiredLink ? { tabDetail: t('approvals.status.expired') } : {}),
        renderContent: context => <View ref={publicLinkAnchor} tabIndex={-1} testID="session-collaboration-public-link-anchor">
            <SessionPublicLinkSection link={link} hasSession={snapshot.session !== null}
                shareable={externalAvailability.sharingPresentation.shareable} presentation="inline" publishCommit={context.publishCommit} />
        </View>,
    } : undefined;
    const sharingAvailability = <SessionExternalSharingAvailabilitySection snapshot={snapshot}
        availability={snapshot.kind === 'ready' ? externalAvailability : null} />;
    return <>
        {availability === 'available' ? null : sharingAvailability}
        {availability === 'loading' ? <SurfaceStateCard testID="session-collaboration-admission-loading" kind="loading" title={t('common.loading')} />
            : availability === 'available' ? <SessionShareAccessContent scope={props.scope} sessionId={props.target.sessionId}
                snapshot={snapshot} sharingAvailability={sharingAvailability} query={props.query} publicLink={publicLink} openRowRequest={openRowRequest}
                openDirectoryRequest={props.openDirectoryRequest} onRequestClose={props.onClose}
                publishHeaderActions={setChrome ? publishHeaderActions : undefined} />
                : <>
                    <SurfaceStateCard testID="session-collaboration-sharing-off" kind="unavailable" iconName="users"
                        title={t('session.collaboration.pane.sharingOffTitle', { home: homeName })}
                        reason={t(link.enabled && link.canManage ? 'session.collaboration.pane.sharingOffBody' : 'session.collaboration.pane.sharingOffPrivateBody')} />
                    <SessionPublicLinkSection link={link} hasSession={snapshot.session !== null} shareable={externalAvailability.sharingPresentation.shareable} />
                </>}
    </>;
}

function SessionShareAccessContent(props: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    snapshot: ReturnType<typeof useExactSessionSnapshot>;
    sharingAvailability: React.ReactElement;
    query?: string;
    publicLink?: React.ComponentProps<typeof SessionAccessEditor>['publicLink'];
    openRowRequest?: Readonly<{ key: string }>;
    openDirectoryRequest?: SessionShareRequest['openDirectoryRequest'];
    onRequestClose: () => void;
    publishHeaderActions?: (actions: React.ReactNode) => void;
}>) {
    const { snapshot } = props;
    const access = useLiveSessionAccessEditorController({
        scope: props.scope,
        sessionId: props.sessionId,
        metadataLayoutVersion: snapshot.session ? readSessionMetadataLayoutVersion(snapshot.session.metadataLayoutVersion) : null,
        shareStatement: snapshot.session?.metadata ? snapshot.session.metadata.teamShareStatementV1 ?? null : undefined,
    });
    const responsibleAccountId = useSessionListRowSelector(props.scope.serverId, props.sessionId, (row) => row?.responsibleAccountId);
    const setQuery = access.actions.setQuery;
    React.useEffect(() => { if (props.query !== undefined) setQuery(props.query); }, [props.query, setQuery]);
    // One outage fails both reads of this sheet: the access list says it, and its Retry asks for both again.
    const sharedOutage = snapshot.kind === 'unavailable' && access.model.content.phase === 'error'
        && access.model.content.issue?.retryable === true;
    const retryBoth = () => { snapshot.retry(); access.actions.retryContent(); };
    return <>{sharedOutage ? null : props.sharingAvailability}<React.Suspense fallback={<SurfaceStateCard testID="session-collaboration-admission-loading" kind="loading" title={t('common.loading')} />}>
        <LazySessionAccessEditor {...access}
        actions={sharedOutage ? { ...access.actions, retryContent: retryBoth } : access.actions} presentation="full" responsibleAccountId={responsibleAccountId ?? null}
        templateSource={snapshot.session ? { session: snapshot.session, serverId: props.scope.serverId } : undefined}
        publicLink={props.publicLink} openRowRequest={props.openRowRequest}
        openDirectoryRequest={props.openDirectoryRequest} onRequestClose={props.onRequestClose}
        publishHeaderActions={props.publishHeaderActions} linkServerId={props.scope.serverId} linkPath={buildScopedSessionRouteHref({ sessionId: props.sessionId, serverId: props.scope.serverId })}
        testID="session-access-editor:collaboration" />
    </React.Suspense></>;
}
