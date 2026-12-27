import type { SessionTagLabelMode } from '@/sync/ops/sessionOrganization/setSessionTagLabels';
import * as React from 'react';
import { useLeavingSessionRowLabel } from '@/components/sessions/keepOrLetGo/leavingSessionsView';
import { Platform } from 'react-native';

import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { buildSessionListIndexNodeId } from '@/sync/domains/sessionList/sessionListIndexIdentity';
import type { TreeDropOverlaySharedValues } from '@/components/ui/treeDragDrop';

import type { SessionListRowViewModel } from './sessionListRowViewModels';
import { SessionListRow } from './sessionListRow';
import type {
    UseSessionInlineDragStart,
    UseSessionInlineDragCancelEvent,
    UseSessionInlineDragDropResultEvent,
    UseSessionInlineDragResolvedDrop,
    UseSessionInlineDragResolveDropResultEvent,
} from './useSessionInlineDrag';
import type {
    RegisterSessionListTreeRowBounds,
    UnregisterSessionListTreeRowBounds,
} from './SessionListHeaderFrame';
import type { SessionItemProps } from './SessionItem';
import { useSessionListOrganizeMode } from './organize/SessionListOrganizeMode';
import { SessionListAttentionInteractionContext } from './useSessionListAttentionInteraction';
import { resolveSessionListTreeLevel } from './sessionListTreeLevel';

type SessionListSessionItemProps = Readonly<{
    item: Extract<SessionListIndexItem, { type: 'session' }>;
    serverName?: string | null;
    rowViewModel: SessionListRowViewModel | null | undefined;
    rowHeight: number;
    dragEnabled: boolean;
    treeRowId: string;
    onDragStart: UseSessionInlineDragStart;
    resolveDropResult: (event: UseSessionInlineDragResolveDropResultEvent) => UseSessionInlineDragResolvedDrop;
    onDropResult: (event: UseSessionInlineDragDropResultEvent) => void | Promise<void>;
    onDragUpdate?: (event: UseSessionInlineDragDropResultEvent) => void;
    onDragCancel?: (event: UseSessionInlineDragCancelEvent) => void;
    onTogglePinnedSessionKey: ((sessionKey: string) => void) | null;
    onSetTagsSessionKey: ((sessionKey: string, tags: readonly string[], mode: SessionTagLabelMode) => void) | null;
    onNativeContextMenuOpenChangeSessionKey: ((sessionKey: string, next: boolean) => void) | null;
    isBeingDragged: boolean;
    isDragActive: boolean;
    nativeContextMenuOpen: boolean;
    overlayShared: TreeDropOverlaySharedValues;
    onRegisterTreeRowBounds: RegisterSessionListTreeRowBounds;
    onUnregisterTreeRowBounds: UnregisterSessionListTreeRowBounds;
    currentUserId: string | null;
    allKnownTags: string[];
    tagsEnabled: boolean;
    compact: boolean;
    compactMinimal: boolean;
    rowLayout?: SessionItemProps['rowLayout'];
    sidebarRow?: boolean;
    rowAttentionAnimationEnabled: boolean;
    agentSwitchingEnabled?: boolean;
    forkActionContext?: SessionItemProps['forkActionContext'];
    onMoveToFolder?: () => void;
    sectionMove?: SessionItemProps['sectionMove'];
    spaceMembership?: SessionItemProps['spaceMembership'];
    goToProject?: SessionItemProps['goToProject'];
    onSetSessionAppearance?: SessionItemProps['onSetSessionAppearance'];
    onMoveToWorkspaceRoot?: () => void;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
    onDeleteDraft?: () => void | Promise<void>;
    draftPreview?: SessionItemProps['draftPreview'];
    onSetReportsCollapsed?: SessionItemProps['onSetReportsCollapsed'];
}>;

export function SessionListSessionItem(props: SessionListSessionItemProps) {
    const { rowViewModel } = props;
    const organize = useSessionListOrganizeMode();
    const attentionInteraction = React.useContext(SessionListAttentionInteractionContext);
    // The row uses the published deadline without reading the Home independently.
    const leavingLabel = useLeavingSessionRowLabel(
        props.item.sessionId, props.item.serverId, rowViewModel?.session?.cloudCopyLeavesAt, rowViewModel?.pinned,
        rowViewModel?.session?.currentStorageState,
    );
    if (!rowViewModel) {
        return null;
    }

    const rowSession = rowViewModel.session;
    if (!rowSession) {
        return null;
    }
    const session = rowSession;

    const sessionKey = rowViewModel.sessionKey;
    const isNativeMobile = Platform.OS === 'ios' || Platform.OS === 'android';

    return (
        <SessionListRow
            onOpened={attentionInteraction?.releaseKeyboard}
            sessionKey={sessionKey}
            treeRowId={props.treeRowId}
            groupKey={rowViewModel.groupKey}
            reorderEnabled={props.dragEnabled}
            organizeMode={organize.active}
            onDragStart={props.onDragStart}
            resolveDropResult={props.resolveDropResult}
            onDropResult={props.onDropResult}
            onDragUpdate={props.onDragUpdate}
            onDragCancel={props.onDragCancel}
            onTogglePinnedSessionKey={sessionKey ? props.onTogglePinnedSessionKey : null}
            onSetTagsSessionKey={sessionKey ? props.onSetTagsSessionKey : null}
            onNativeContextMenuOpenChangeSessionKey={isNativeMobile && sessionKey ? props.onNativeContextMenuOpenChangeSessionKey : null}
            isDragActive={props.isDragActive}
            isBeingDragged={props.isBeingDragged}
            overlayShared={props.overlayShared}
            onRegisterTreeRowBounds={props.onRegisterTreeRowBounds}
            onUnregisterTreeRowBounds={props.onUnregisterTreeRowBounds}
            rowViewModel={rowViewModel}
            agentSwitchingEnabled={props.agentSwitchingEnabled}
            session={session}
            selectionKey={sessionKey}
            occurrenceId={buildSessionListIndexNodeId(props.item)}
            inAttentionShelf={props.item.occurrenceRole === 'needsYou'}
            leavingLabel={leavingLabel}
            serverId={props.item.serverId}
            serverName={props.serverName === undefined ? props.item.serverName : props.serverName ?? undefined}
            currentUserId={props.currentUserId}
            showServerBadge={rowViewModel.showServerBadge}
            pinned={rowViewModel.pinned}
            tags={rowViewModel.tags}
            allKnownTags={props.allKnownTags}
            tagsEnabled={props.tagsEnabled}
            selected={rowViewModel.selected}
            reportsDepth={props.item.reportsDepth}
            reportsFirst={props.item.reportsFirst}
            reportsLast={props.item.reportsLast}
            treeLevel={resolveSessionListTreeLevel(props.item)}
            reportsDisclosure={props.item.reportsParent ? (props.item.reportsCollapsed ? 'collapsed' : 'expanded') : undefined}
            onSetReportsCollapsed={props.item.reportsParent ? props.onSetReportsCollapsed : undefined}
            compact={props.compact}
            compactMinimal={props.compactMinimal}
            rowLayout={props.rowLayout}
            sidebarRow={props.sidebarRow}
            rowAttentionAnimationEnabled={props.rowAttentionAnimationEnabled}
            forkActionContext={props.forkActionContext}
            onMoveToFolder={props.onMoveToFolder}
            sectionMove={props.sectionMove}
            spaceMembership={props.spaceMembership}
            goToProject={props.goToProject}
            onSetSessionAppearance={props.onSetSessionAppearance}
            onMoveToWorkspaceRoot={props.onMoveToWorkspaceRoot}
            onMoveUp={props.onMoveUp}
            onMoveDown={props.onMoveDown}
            onDeleteDraft={props.onDeleteDraft}
            draftPreview={props.draftPreview}
            {...(isNativeMobile && sessionKey != null ? { nativeContextMenuOpen: props.nativeContextMenuOpen } : null)}
        />
    );
}
