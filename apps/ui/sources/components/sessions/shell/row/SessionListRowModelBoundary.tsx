import React from 'react';
import { Platform } from 'react-native';

import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    deleteSessionDraft,
    getExistingSessionDraftProjection,
    subscribeSessionDraft,
    type ExistingSessionDraftProjection,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import {
    createSessionListRowStoreStateSelector,
    selectSessionListRowStateSnapshot,
} from '@/sync/store/sessionListRowStateSnapshot';
import type { TreeDropOverlaySharedValues } from '@/components/ui/treeDragDrop';
import type {
    RegisterSessionListTreeRowBounds,
    UnregisterSessionListTreeRowBounds,
} from '../SessionListHeaderFrame';
import type {
    UseSessionInlineDragCancelEvent,
    UseSessionInlineDragParams,
    UseSessionInlineDragResolveDropResultEvent,
    UseSessionInlineDragResolvedDrop,
} from '../useSessionInlineDrag';
import {
    useSessionListRelativeTimeNowMs,
    useSessionListRuntimeNowMs,
    useSessionListRuntimeWake,
} from '@/hooks/session/sessionListRuntimeClock';
import {
    buildCachedSessionListRowModel,
    createSessionListRowModelsCache,
    type SessionListRowModelAdjacency,
} from './buildSessionListRowModels';
import { SessionListRow } from './SessionListRow';
import { useLeavingSessionRowLabel } from '@/components/sessions/keepOrLetGo/leavingSessionsView';
import type {
    SessionListRowPresentationSettings,
    SessionListRowSessionItem,
    SessionListRowStoreState,
} from './sessionListRowModelTypes';
import type { SessionListRowStoreSubscriptionMode } from './sessionListVisibleRowStoreScopes';
import type { SessionItemProps } from '../SessionItem';
import type { SessionWorkspacePresentationMetadata } from '@/sync/domains/session/listing/sessionWorkspacePresentation';

const EMPTY_SESSION_LIST_ROW_STORE_STATE: SessionListRowStoreState = Object.freeze({});

type SessionListRowMoveActionHandlers = Readonly<{
    onMoveDown?: () => void;
    onMoveToFolder?: () => void;
    onMoveToWorkspaceRoot?: () => void;
    onMoveUp?: () => void;
}>;

export type SessionListRowModelBoundaryProps = Readonly<{
    activeServerId?: string | null;
    adjacency: SessionListRowModelAdjacency;
    dataActive: boolean;
    dataIndex: number;
    dragEnabled: boolean;
    draggingSessionKey: string | null;
    folderViewEnabled: boolean;
    folderActionsEnabled: boolean;
    forkActionContext?: SessionItemProps['forkActionContext'];
    getRowMoveActionHandlers: (input: Readonly<{
        sourceLabel: string;
        sourceRowId: string;
    }>) => SessionListRowMoveActionHandlers;
    /** The list shows a header for this row's project, so the row can offer to go there. */
    canGoToProject?: boolean;
    getRowGoToProjectHandler?: (sessionKey: string) => () => void;
    getRowNativeContextMenuOpenChangeHandler: (sessionKey: string) => (next: boolean) => void;
    /** Absent on surfaces whose rows cannot be tagged (the archived screen). */
    getRowSetTagsHandler?: (sessionKey: string) => (newTags: string[]) => void;
    /** Absent on surfaces whose rows cannot be pinned (the archived screen). */
    getRowTogglePinnedHandler?: (sessionKey: string) => () => void;
    onSetSessionAppearance?: SessionItemProps['onSetSessionAppearance'];
    groupKey: string;
    item: SessionListRowSessionItem;
    nativeContextMenuSessionKey: string | null;
    onDragCancel: (event: UseSessionInlineDragCancelEvent) => void;
    onDragStart: (sessionKey: string) => void;
    onDropResult: UseSessionInlineDragParams['onDropResult'];
    onRegisterTreeRowBounds: RegisterSessionListTreeRowBounds;
    onUnregisterTreeRowBounds: UnregisterSessionListTreeRowBounds;
    overlayShared: TreeDropOverlaySharedValues;
    prioritySessionRowKeys: ReadonlySet<string>;
    resolveDropResult: (event: UseSessionInlineDragResolveDropResultEvent) => UseSessionInlineDragResolvedDrop;
    rowStoreSubscriptionEnabled: boolean;
    rowStoreSubscriptionMode: SessionListRowStoreSubscriptionMode;
    settings: SessionListRowPresentationSettings;
    viewableSessionRowKeys: ReadonlySet<string> | null;
}>;

function subscribeToNoRowStoreUpdates(): () => void {
    return () => undefined;
}

function readEmptyRowStoreState(): SessionListRowStoreState {
    return EMPTY_SESSION_LIST_ROW_STORE_STATE;
}

function readNoExistingSessionDraft(): ExistingSessionDraftProjection | null {
    return null;
}

function useExistingSessionDraftProjection(input: Readonly<{
    enabled: boolean;
    scope: ServerAccountScope | null;
    sessionId: string;
}>): ExistingSessionDraftProjection | null {
    const { enabled, scope, sessionId } = input;
    const address = React.useMemo(() => ({ kind: 'session' as const, sessionId }), [sessionId]);
    const subscribe = React.useMemo(() => {
        if (!enabled || !scope) return subscribeToNoRowStoreUpdates;
        return (listener: () => void) => subscribeSessionDraft(scope, address, listener);
    }, [address, enabled, scope]);
    const getSnapshot = React.useMemo(() => {
        if (!enabled || !scope) return readNoExistingSessionDraft;
        return () => getExistingSessionDraftProjection(scope, sessionId);
    }, [enabled, scope, sessionId]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * One unsubscribed read of this row's store state.
 *
 * A row normally inherits its frozen snapshot from the last render where the surface was active.
 * A row that has never been active has nothing to inherit, so it needs the current value once —
 * without subscribing, which is the whole point of the freeze.
 */
function readSessionListRowStoreStateOnce(input: Readonly<{
    activeServerId?: string | null;
    serverId?: string | null;
    sessionId: string;
    metadata?: SessionWorkspacePresentationMetadata;
}>): SessionListRowStoreState {
    const selector = createSessionListRowStoreStateSelector(
        [{ sessionId: input.sessionId, serverId: input.serverId ?? null, metadata: input.metadata }],
        input.activeServerId,
    );
    return selector(storage.getState());
}

// The subscription set changes constantly (every viewability change while
// scrolling, and every row at once when the surface goes data-inactive behind a
// modal). Selecting between a subscribed and an unsubscribed COMPONENT would
// change the element type at this position, so React would unmount and remount
// the whole row subtree — hundreds of views per screenful — on each of those
// transitions. The subscription is therefore switched inside one component:
// when it is disabled the store is never subscribed (no listener at all) and the
// snapshot is a frozen constant, so the row keeps its mounted subtree.
function useSessionListRowStoreState(input: Readonly<{
    activeServerId?: string | null;
    enabled: boolean;
    serverId?: string | null;
    sessionId: string;
    metadata?: SessionWorkspacePresentationMetadata;
}>): SessionListRowStoreState {
    const { activeServerId, enabled, serverId, sessionId, metadata } = input;
    const readRowStoreState = React.useMemo(() => {
        if (!enabled) return readEmptyRowStoreState;
        const selector = createSessionListRowStoreStateSelector(
            [{ sessionId, serverId: serverId ?? null, metadata }],
            activeServerId,
        );
        return () => selector(storage.getState());
    }, [activeServerId, enabled, serverId, sessionId, metadata]);

    return React.useSyncExternalStore(
        enabled ? storage.subscribe : subscribeToNoRowStoreUpdates,
        readRowStoreState,
        readRowStoreState,
    );
}

export const SessionListRowModelBoundary = React.memo(function SessionListRowModelBoundary(
    props: SessionListRowModelBoundaryProps,
) {
    const activeScope = useActiveServerAccountScope();
    const draftScope = React.useMemo(() => activeScope
        ? createServerAccountScope(props.item.serverId ?? activeScope.serverId, activeScope.accountId)
        : null, [activeScope, props.item.serverId]);
    const liveRowStoreState = useSessionListRowStoreState({
        activeServerId: props.activeServerId,
        enabled: props.rowStoreSubscriptionEnabled,
        serverId: props.item.serverId,
        sessionId: props.item.session.id,
        metadata: props.item.session.metadata,
    });
    const liveDraftProjection = useExistingSessionDraftProjection({
        enabled: props.rowStoreSubscriptionEnabled,
        scope: draftScope,
        sessionId: props.item.session.id,
    });
    // `null` means "this row has never held a live snapshot", which is different from "its live
    // snapshot is empty" and must not be collapsed into the same value.
    //
    // Opening a session deactivates the list while it keeps rendering behind the pushed screen, and
    // the engine can mount containers during that window — so a row's FIRST render can happen while
    // the surface is inactive. Such a row has nothing frozen to fall back to, and an inactive row
    // never reads the store, so it would present an empty snapshot for as long as the surface stays
    // away. MEASURED as the reported symptom: half-swipe back immediately after opening a session
    // and the list is blank; wait first and it is populated but scrolled to the top.
    const frozenRowStoreStateRef = React.useRef<SessionListRowStoreState | null>(null);
    const frozenDraftProjectionRef = React.useRef<ExistingSessionDraftProjection | null>(null);
    const hasLiveRowState = props.dataActive && props.rowStoreSubscriptionEnabled;
    if (hasLiveRowState) {
        frozenRowStoreStateRef.current = liveRowStoreState;
        frozenDraftProjectionRef.current = liveDraftProjection;
    } else if (frozenRowStoreStateRef.current === null) {
        frozenRowStoreStateRef.current = readSessionListRowStoreStateOnce({
            activeServerId: props.activeServerId,
            serverId: props.item.serverId,
            sessionId: props.item.session.id,
            metadata: props.item.session.metadata,
        });
        frozenDraftProjectionRef.current = draftScope
            ? getExistingSessionDraftProjection(draftScope, props.item.session.id)
            : null;
    }
    const rowStoreState = hasLiveRowState
        ? liveRowStoreState
        : frozenRowStoreStateRef.current ?? EMPTY_SESSION_LIST_ROW_STORE_STATE;
    const draftProjection = hasLiveRowState
        ? liveDraftProjection
        : frozenDraftProjectionRef.current;

    return (
        <SessionListRowModelBoundaryContent
            {...props}
            draftProjection={draftProjection}
            draftScope={draftScope}
            rowStoreState={rowStoreState}
        />
    );
});

type SessionListRowModelBoundaryContentProps = SessionListRowModelBoundaryProps & Readonly<{
    draftProjection: ExistingSessionDraftProjection | null;
    draftScope: ServerAccountScope | null;
    rowStoreState: SessionListRowStoreState;
}>;

const SessionListRowModelBoundaryContent = React.memo(function SessionListRowModelBoundaryContent(
    props: SessionListRowModelBoundaryContentProps,
) {
    const relativeNowMs = useSessionListRelativeTimeNowMs(props.dataActive);
    // The row reads the SAME shared runtime clock as group placement
    // (useVisibleSessionListRuntimeNowMs), so the working indicator and the
    // session's group can never cross a freshness boundary in different
    // render cycles. The row only contributes its own wake horizon (below,
    // straight from the freshly built row model), which can be earlier than
    // the list's when its renderable is fresher than the committed view data.
    const runtimeNowMs = useSessionListRuntimeNowMs(props.dataActive);
    const settings = React.useMemo<SessionListRowPresentationSettings>(() => ({
        ...props.settings,
        relativeNowMs,
        runtimeNowMs,
    }), [props.settings, relativeNowMs, runtimeNowMs]);
    const rowModelsCacheRef = React.useRef(createSessionListRowModelsCache());
    const storeSnapshot = selectSessionListRowStateSnapshot(props.rowStoreState, {
        sessionId: props.item.session.id,
        serverId: props.item.serverId,
    });
    const snapshot = React.useMemo(() => ({
        ...storeSnapshot,
        draft: props.draftProjection
            ? { preview: props.draftProjection.preview }
            : null,
    }), [props.draftProjection, storeSnapshot]);
    const rowModel = React.useMemo(() => buildCachedSessionListRowModel({
        item: props.item,
        snapshot,
        adjacency: props.adjacency,
        settings,
        cache: rowModelsCacheRef.current,
    }), [props.adjacency, props.item, settings, snapshot]);

    useSessionListRuntimeWake(rowModel.nextRuntimeFreshnessAtMs, props.dataActive);
    // "Leaves 31 Dec" takes the subtitle slot for a session in the leaving batch: one lookup in the
    // list's published leaving view, no per-row store read.
    const leavingLabel = useLeavingSessionRowLabel(props.item.session.id, props.item.serverId);

    const sessionKey = rowModel.rowKey || null;
    const rowAttentionAnimationEnabled = props.rowStoreSubscriptionMode === 'all-rendered'
        || props.viewableSessionRowKeys === null
        || sessionKey === null
        || props.viewableSessionRowKeys.has(sessionKey)
        || props.prioritySessionRowKeys.has(sessionKey);
    const onTogglePinned = sessionKey && props.getRowTogglePinnedHandler
        ? props.getRowTogglePinnedHandler(sessionKey)
        : null;
    const onSetTags = sessionKey && props.getRowSetTagsHandler
        ? props.getRowSetTagsHandler(sessionKey)
        : null;
    const onGoToProject = props.canGoToProject === true && sessionKey && props.getRowGoToProjectHandler
        ? props.getRowGoToProjectHandler(sessionKey)
        : undefined;
    const isIos = Platform.OS === 'ios';
    const isNativeMobile = isIos || Platform.OS === 'android';
    const nativeContextMenuOpen = isNativeMobile && sessionKey != null && props.nativeContextMenuSessionKey === sessionKey;
    const handleNativeContextMenuOpenChange = isNativeMobile && sessionKey
        ? props.getRowNativeContextMenuOpenChangeHandler(sessionKey)
        : null;
    const moveActionHandlers = props.getRowMoveActionHandlers({
        sourceRowId: rowModel.treeRowId,
        sourceLabel: props.item.session.id,
    });
    const onDeleteDraft = React.useMemo(() => {
        const scope = props.draftScope;
        if (!scope || !props.draftProjection) return null;
        return async () => {
            await deleteSessionDraft({
                scope,
                address: { kind: 'session', sessionId: props.item.session.id },
            });
        };
    }, [props.draftProjection, props.draftScope, props.item.session.id]);

    return (
        <SessionListRow
            sessionKey={sessionKey}
            treeRowId={rowModel.treeRowId}
            groupKey={props.groupKey}
            onDragStart={props.onDragStart}
            onDropResult={props.onDropResult}
            onDragCancel={props.onDragCancel}
            resolveDropResult={props.resolveDropResult}
            onRegisterTreeRowBounds={props.onRegisterTreeRowBounds}
            onUnregisterTreeRowBounds={props.onUnregisterTreeRowBounds}
            isDragActive={props.draggingSessionKey != null}
            isBeingDragged={sessionKey != null && sessionKey === props.draggingSessionKey}
            dragEnabled={props.dragEnabled}
            dataIndex={props.dataIndex}
            overlayShared={props.overlayShared}
            rowModel={rowModel}
            session={rowModel.session}
            subtitleOverride={leavingLabel ?? rowModel.subtitle ?? null}
            subtitleEllipsizeMode={leavingLabel ? 'tail' : rowModel.subtitleEllipsizeMode}
            serverId={rowModel.serverId ?? undefined}
            serverName={rowModel.serverName}
            currentUserId={rowModel.currentUserId}
            showServerBadge={rowModel.showServerBadge}
            pinned={rowModel.isPinned}
            onTogglePinned={onTogglePinned}
            onDeleteDraft={onDeleteDraft}
            tags={rowModel.tags}
            allKnownTags={rowModel.allKnownTags}
            onSetTags={onSetTags}
            tagsEnabled={rowModel.tagsEnabled}
            onSetSessionAppearance={props.onSetSessionAppearance}
            selected={rowModel.isSelected}
            isFirst={rowModel.adjacency.isFirst}
            isLast={rowModel.adjacency.isLast}
            isSingle={rowModel.adjacency.isSingle}
            variant={rowModel.variant ?? undefined}
            folderDepth={rowModel.folder.depth}
            forkActionContext={props.forkActionContext}
            onGoToProject={onGoToProject}
            onMoveToFolder={props.folderActionsEnabled ? moveActionHandlers.onMoveToFolder : undefined}
            onMoveToWorkspaceRoot={props.folderActionsEnabled ? moveActionHandlers.onMoveToWorkspaceRoot : undefined}
            onMoveUp={props.folderViewEnabled ? moveActionHandlers.onMoveUp : undefined}
            onMoveDown={props.folderViewEnabled ? moveActionHandlers.onMoveDown : undefined}
            secondaryLineMode={rowModel.secondaryLineMode}
            compact={rowModel.compact}
            compactMinimal={rowModel.compactMinimal}
            rowAttentionAnimationEnabled={rowAttentionAnimationEnabled}
            {...(isIos && sessionKey != null && props.dragEnabled
                ? {
                    nativeInlineDragEnabled: true,
                }
                : null)}
            {...(isNativeMobile && sessionKey != null
                ? {
                    nativeContextMenuOpen,
                    onNativeContextMenuOpenChange: handleNativeContextMenuOpenChange ?? undefined,
                }
                : null)}
        />
    );
});
