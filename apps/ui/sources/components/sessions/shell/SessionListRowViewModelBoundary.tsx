import type { SessionTagLabelMode } from '@/sync/ops/sessionOrganization/setSessionTagLabels';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAudiencePresentation } from '@/sync/domains/session/presentation/sessionContextPresentation';
import type { SessionListRowViewport } from './sessionListRowViewport';
import { useActiveGatedExternalStore } from '@/utils/react/activeGatedExternalStore';
import { resolveSessionListRowStoreScopeKey } from './row/sessionListVisibleRowStoreScopes';
import type { SessionListHomeObservation } from '@/sync/domains/session/listing/sessionListHomeObservation';
import * as React from 'react';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { readSessionListLatestMessage, subscribeSessionListLatestMessage } from '@/sync/runtime/sessionListLatestMessage';

import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import {
    useSessionListRowRenderablesForItems,
} from '@/sync/domains/state/storage';
import { buildSessionListServerScopedRowKey } from '@/sync/domains/session/listing/sessionListKeyNormalization';
import type { TreeDropOverlaySharedValues } from '@/components/ui/treeDragDrop';

import { SessionListSessionItem } from './sessionListSessionItem';
import { useSessionListSurfaceDataActiveSignal } from './surface/sessionListSurfaceDataActive';
import {
    buildSessionListRowViewModel,
    readSessionListRowRefreshAtMs,
    readSessionListScmFacts,
    type SessionReachableDisplay,
    type SessionListRowViewModel,
    type SessionListRowOrganizationFacts,
    type SessionListSelectedRowContextInput,
} from './sessionListRowViewModels';
import {
    useSessionListRuntimeDeadlineNowMs,
} from '@/hooks/session/sessionListRuntimeClock';
import type {
    UseSessionInlineDragStart,
    UseSessionInlineDragCancelEvent,
    UseSessionInlineDragDropResultEvent,
    UseSessionInlineDragResolveDropResultEvent,
    UseSessionInlineDragResolvedDrop,
} from './useSessionInlineDrag';
import type {
    RegisterSessionListTreeRowBounds,
    UnregisterSessionListTreeRowBounds,
} from './SessionListHeaderFrame';
import { deleteExistingSessionDraft } from '@/components/sessions/drafts/deleteExistingSessionDraft';
import { useSessionFollowRuleUnread } from '@/components/sessions/follow/useSessionFollowRuleMatches';
import { useSessionListRowExistingDraft } from './useSessionListRowExistingDraft';
import type { SessionItemProps } from './SessionItem';
import { useEffectiveSessionAppearanceColor } from '@/hooks/session/useSessionAppearance';
import { readSessionAppearanceWorkspaceKey } from '@/sync/domains/session/organization/appearanceWorkspaceKey';
import { useSessionProjectScmSummarySelection } from '@/sync/store/scmHooks';
import { readCollectionPluginDetails, type CollectionListExtensions } from '@/components/ui/lists/collection/useCollectionListExtensions';
import { normalizeSessionListActiveColorMode } from './row/sessionRowTitleColorRole';

export type SessionListRowViewModelBoundaryProps = Readonly<{
    audience?: SessionAudiencePresentation | null;
    pluginDetails?: CollectionListExtensions<string>['details'];
    /** This row's exact-Home list currentness, from the canonical per-Home observation owner. */
    homeObservation?: SessionListHomeObservation | null;
    activeColorMode?: 'activityAndAttention' | 'attentionOnly' | 'allActive' | null;
    agentSwitchingEnabled: boolean;
    allKnownTags: string[];
    attentionStandingEnabled: boolean;
    compact: boolean;
    compactMinimal: boolean;
    rowLayout?: SessionItemProps['rowLayout'];
    sidebarRow?: boolean;
    currentUserId: string | null;
    dragEnabled: boolean;
    isBeingDragged: boolean;
    isDragActive: boolean;
    forkActionContext?: SessionItemProps['forkActionContext'];
    hideInactiveSessions?: boolean | null;
    identityDisplay?: 'avatar' | 'agentLogo' | 'none' | null;
    /** The active Account scope whose drafts this row shows; the row observes its own draft. */
    draftScope: ServerAccountScope | null;
    item: Extract<SessionListIndexItem, { type: 'session' }>;
    serverName?: string | null;
    unscopedSelectionIsUnique: boolean;
    nativeContextMenuOpen: boolean;
    onDragCancel?: (event: UseSessionInlineDragCancelEvent) => void;
    onDragStart: UseSessionInlineDragStart;
    onDropResult: (event: UseSessionInlineDragDropResultEvent) => void | Promise<void>;
    onMoveDown?: () => void;
    onSetReportsCollapsed?: SessionItemProps['onSetReportsCollapsed'];
    onMoveToFolder?: () => void;
    sectionMove?: SessionItemProps['sectionMove'];
    spaceMembership?: SessionItemProps['spaceMembership'];
    goToProject?: SessionItemProps['goToProject'];
    onSetSessionAppearance?: SessionItemProps['onSetSessionAppearance'];
    onMoveToWorkspaceRoot?: () => void;
    onMoveUp?: () => void;
    onNativeContextMenuOpenChangeSessionKey: ((sessionKey: string, next: boolean) => void) | null;
    onRegisterTreeRowBounds: RegisterSessionListTreeRowBounds;
    onSetTagsSessionKey: ((sessionKey: string, tags: readonly string[], mode: SessionTagLabelMode) => void) | null;
    onTogglePinnedSessionKey: ((sessionKey: string) => void) | null;
    onUnregisterTreeRowBounds: UnregisterSessionListTreeRowBounds;
    overlayShared: TreeDropOverlaySharedValues;
    reachableSessionDisplay: SessionReachableDisplay | undefined;
    resolveDropResult: (event: UseSessionInlineDragResolveDropResultEvent) => UseSessionInlineDragResolvedDrop;
    /** The list's row membership; the row reads whether it keeps its attention animation live. */
    rowViewport: SessionListRowViewport;
    rowHeight: number;
    selectedSessionId: string | null;
    selectedSessionServerId?: string | null;
    showPinnedServerBadge: boolean;
    showServerBadge: boolean;
    tagsEnabled: boolean;
    treeRowId: string;
}> & SessionListRowOrganizationFacts & (SessionListSelectedRowContextInput | { [Key in keyof SessionListSelectedRowContextInput]?: undefined });

const subscribeNothing = () => () => {};

export const SessionListRowViewModelBoundary = React.memo(function SessionListRowViewModelBoundary(
    props: SessionListRowViewModelBoundaryProps,
) {
    const rowItems = React.useMemo(() => [props.item], [props.item]);
    // The surface's data demand reaches each source, not the row: a cover or a Back renders a row only
    // when what it shows changed. A row first rendered behind a cover reads its sources once.
    const surfaceDataActive = useSessionListSurfaceDataActiveSignal();
    const rowRenderableByKey = useSessionListRowRenderablesForItems(rowItems, surfaceDataActive);

    const rowKey = buildSessionListServerScopedRowKey(props.item.serverId, props.item.sessionId);
    const appearanceColor = useEffectiveSessionAppearanceColor(props.item.serverId, props.item.sessionId,
        readSessionAppearanceWorkspaceKey(props.item), surfaceDataActive);
    const session = rowKey ? rowRenderableByKey.get(rowKey) ?? null : null;
    const branch = session?.metadata?.branch;
    const pluginContext = branch && props.pluginDetails
        ? readCollectionPluginDetails(props.pluginDetails, undefined, branch, 'context', true) : null;
    const pluginMark = branch && props.pluginDetails
        ? readCollectionPluginDetails(props.pluginDetails, undefined, branch, 'mark', true) : null;
    const showPullRequest = props.rowDetailPullRequest === true;
    const showChanges = props.rowDetailChanges === true;
    const selectScmFacts = React.useCallback(
        (snapshot: Parameters<typeof readSessionListScmFacts>[0]) =>
            readSessionListScmFacts(snapshot, branch, showPullRequest, showChanges),
        [branch, showPullRequest, showChanges],
    );
    const scm = useSessionProjectScmSummarySelection(
        props.item.serverId && (showPullRequest || showChanges) ? props.item.sessionId : null,
        props.item.serverId,
        selectScmFacts,
        surfaceDataActive,
    );
    const standing = props.standingOverride;
    const reminderAtMs = typeof standing === 'object' ? standing.remindAt ?? null : null;
    const readNextRefreshAtMs = React.useCallback((nowMs: number) => (
        readSessionListRowRefreshAtMs({ session, reminderAtMs, homeObservation: props.homeObservation }, nowMs)
    ), [session, reminderAtMs, props.homeObservation]);
    const runtimeNowMs = useSessionListRuntimeDeadlineNowMs(readNextRefreshAtMs, surfaceDataActive);
    const relativeNowMs = runtimeNowMs;
    const followRuleUnread = useSessionFollowRuleUnread(props.item.serverId ?? null, props.item.sessionId, session, runtimeNowMs);
    const { draft, preview: draftPreview } = useSessionListRowExistingDraft({
        activeScope: props.draftScope,
        serverId: props.item.serverId,
        sessionId: props.item.sessionId,
        gate: surfaceDataActive,
    });
    const draftScope = props.draftScope;
    const sessionId = props.item.sessionId;
    const hasDraft = draft !== null;
    const onDeleteDraft = React.useMemo(() => (draftScope && hasDraft
        ? () => deleteExistingSessionDraft({ scope: draftScope, sessionId })
        : undefined), [draftScope, hasDraft, sessionId]);
    const audiencePresentationsBySessionKey = React.useMemo(
        () => (rowKey && props.audience !== undefined ? new Map([[rowKey, props.audience]]) : undefined),
        [rowKey, props.audience],
    );
    const homeObservations = React.useMemo(
        () => (props.item.serverId && props.homeObservation ? { [props.item.serverId]: props.homeObservation } : undefined),
        [props.item.serverId, props.homeObservation],
    );
    const rowContext = React.useMemo(
        () => (props.rowContextEnabled === undefined ? undefined : {
            rowContextEnabled: props.rowContextEnabled,
            rowContextIdentityDisplay: props.rowContextIdentityDisplay,
            rowContextGroupServerId: props.rowContextGroupServerId,
            rowContextGroupProjectKey: props.rowContextGroupProjectKey,
            rowContextGroupFallbackKey: props.rowContextGroupFallbackKey,
            rowContextBaseline: props.rowContextBaseline,
            rowContextProjectTitle: props.rowContextProjectTitle,
            rowContextProjectFaviconServerId: props.rowContextProjectFaviconServerId,
            rowContextProjectFaviconMachineId: props.rowContextProjectFaviconMachineId,
            rowContextProjectFaviconWorkspacePath: props.rowContextProjectFaviconWorkspacePath,
            rowContextStatusWords: props.rowContextStatusWords,
            rowDetailCurrentWork: props.rowDetailCurrentWork,
            rowDetailProgress: props.rowDetailProgress,
            rowDetailProject: props.rowDetailProject,
            rowDetailBranch: props.rowDetailBranch,
            rowDetailMachine: props.rowDetailMachine,
            rowDetailPullRequest: props.rowDetailPullRequest,
            rowDetailChanges: props.rowDetailChanges,
        }),
        [
            props.rowContextEnabled,
            props.rowContextIdentityDisplay,
            props.rowContextGroupServerId,
            props.rowContextGroupProjectKey,
            props.rowContextGroupFallbackKey,
            props.rowContextBaseline,
            props.rowContextProjectTitle,
            props.rowContextProjectFaviconServerId,
            props.rowContextProjectFaviconMachineId,
            props.rowContextProjectFaviconWorkspacePath,
            props.rowContextStatusWords,
            props.rowDetailCurrentWork,
            props.rowDetailProgress,
            props.rowDetailProject,
            props.rowDetailBranch,
            props.rowDetailMachine,
            props.rowDetailPullRequest,
            props.rowDetailChanges,
        ],
    );
    const rowViewModel = React.useMemo<SessionListRowViewModel>(() => buildSessionListRowViewModel({
        appearanceColor,
        audiencePresentationsBySessionKey,
        homeObservations,
        item: props.item,
        unscopedSelectionIsUnique: props.unscopedSelectionIsUnique,
        reachableSessionDisplay: props.reachableSessionDisplay,
        rowRenderableByKey,
        relativeNowMs,
        runtimeNowMs,
        identityDisplay: props.identityDisplay === 'agentLogo' || props.identityDisplay === 'none' ? props.identityDisplay : 'avatar',
        activeColorMode: normalizeSessionListActiveColorMode(props.activeColorMode),
        hideInactiveSessions: props.hideInactiveSessions === true,
        rowOrganizationFacts: {
            pinnedByKey: props.pinnedByKey,
            rowTags: props.rowTags,
            defaultStanding: props.defaultStanding,
            standingOverride: standing,
        },
        selectedSessionId: props.selectedSessionId,
        selectedSessionServerId: props.selectedSessionServerId,
        showServerBadge: props.showServerBadge,
        showPinnedServerBadge: props.showPinnedServerBadge,
        attentionStandingEnabled: props.attentionStandingEnabled,
        existingDraft: draft,
        scm,
        pluginContext,
        pluginMark,
        followRuleUnread,
        rowContext,
    }), [
        appearanceColor,
        audiencePresentationsBySessionKey,
        homeObservations,
        rowContext,
        props.activeColorMode,
        props.attentionStandingEnabled,
        props.defaultStanding,
        props.hideInactiveSessions,
        props.identityDisplay,
        draft,
        props.item,
        props.pinnedByKey,
        props.reachableSessionDisplay,
        props.selectedSessionId,
        props.selectedSessionServerId,
        props.rowTags,
        props.showPinnedServerBadge,
        props.showServerBadge,
        relativeNowMs,
        rowKey,
        rowRenderableByKey,
        runtimeNowMs,
        scm,
        pluginContext,
        pluginMark,
        followRuleUnread,
        props.unscopedSelectionIsUnique,
        standing,
    ]);

    // Its viewport membership too: a covered list withdraws every row's store subscription, which is
    // demand, not a change to show; the row keeps its animation state until the surface returns.
    // Only a row with something to animate reads it: a calm row entering the viewport draws nothing new.
    const rowStoreScopeKey = resolveSessionListRowStoreScopeKey(props.item);
    const readsViewport = (props.item.reportsDepth ?? 0) > 0 || rowViewModel.sessionStatus?.isPulsing === true
        || rowViewModel.sessionStatus?.bucket === 'needs_you';
    const rowAttentionAnimationEnabled = useActiveGatedExternalStore(surfaceDataActive,
        readsViewport ? props.rowViewport.subscribe : subscribeNothing,
        () => !readsViewport || props.rowViewport.isSubscribed(rowStoreScopeKey));

    const previewAddress = React.useMemo(() => props.rowDetailLatestMessage
        ? normalizeSessionAddress(props.item.serverId, props.item.sessionId) : null,
    [props.item.serverId, props.item.sessionId, props.rowDetailLatestMessage]);
    const subscribePreview = React.useCallback((listener: () => void) =>
        previewAddress ? subscribeSessionListLatestMessage(previewAddress, listener) : () => {}, [previewAddress]);
    const readPreview = React.useCallback(() =>
        previewAddress ? readSessionListLatestMessage(previewAddress) : null, [previewAddress]);
    const latestMessage = useActiveGatedExternalStore(surfaceDataActive, subscribePreview, readPreview);
    const previewRowViewModel = React.useMemo(() => rowViewModel && latestMessage
        ? { ...rowViewModel, latestMessage } : rowViewModel, [rowViewModel, latestMessage]);
    const sessionItem = (
        <SessionListSessionItem
            item={props.item}
            serverName={props.serverName}
            rowViewModel={previewRowViewModel}
            agentSwitchingEnabled={props.agentSwitchingEnabled}
            rowHeight={props.rowHeight}
            dragEnabled={props.dragEnabled}
            treeRowId={props.treeRowId}
            onDragStart={props.onDragStart}
            resolveDropResult={props.resolveDropResult}
            onDropResult={props.onDropResult}
            onDragCancel={props.onDragCancel}
            onTogglePinnedSessionKey={props.onTogglePinnedSessionKey}
            onSetTagsSessionKey={props.onSetTagsSessionKey}
            onNativeContextMenuOpenChangeSessionKey={props.onNativeContextMenuOpenChangeSessionKey}
            isBeingDragged={props.isBeingDragged}
            isDragActive={props.isDragActive}
            nativeContextMenuOpen={props.nativeContextMenuOpen}
            overlayShared={props.overlayShared}
            onRegisterTreeRowBounds={props.onRegisterTreeRowBounds}
            onUnregisterTreeRowBounds={props.onUnregisterTreeRowBounds}
            currentUserId={props.currentUserId}
            allKnownTags={props.allKnownTags}
            tagsEnabled={props.tagsEnabled}
            compact={props.compact}
            compactMinimal={props.compactMinimal}
            rowLayout={props.rowLayout}
            sidebarRow={props.sidebarRow}
            rowAttentionAnimationEnabled={rowAttentionAnimationEnabled}
            forkActionContext={props.forkActionContext}
            onMoveToFolder={props.onMoveToFolder}
            sectionMove={props.sectionMove}
            spaceMembership={props.spaceMembership}
            goToProject={props.goToProject}
            onSetSessionAppearance={props.onSetSessionAppearance}
            onMoveToWorkspaceRoot={props.onMoveToWorkspaceRoot}
            onMoveUp={props.onMoveUp}
            onMoveDown={props.onMoveDown}
            onDeleteDraft={onDeleteDraft}
            draftPreview={draftPreview}
            onSetReportsCollapsed={props.onSetReportsCollapsed}
        />
    );
    return sessionItem;
});
