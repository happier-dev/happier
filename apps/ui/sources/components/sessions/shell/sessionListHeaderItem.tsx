import * as React from 'react';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';

import { buildSessionSectionGroupKey } from '@/sync/domains/session/organization/sections';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';
import { t } from '@/text';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SessionListFirstGroupContext } from './SessionListGroup';
import { SessionSectionDraftField } from '@/components/sessions/organization/SessionSectionDraftField';
import { useSessionSectionDraftController } from '@/components/sessions/organization/useSessionSectionDraft';
import type { TreeDropOverlaySharedValues } from '@/components/ui/treeDragDrop';

import type { useSessionListRowMoveActionHandlers } from './useSessionListRowMoveActionHandlers';
import type { SessionListProjectHeaderViewModel } from './sessionListProjectHeaderViewModels';
import { CollapsibleSectionHeader, ProjectGroupHeader, SessionSectionHeader } from './sessionListChrome';
import type { IconName } from '@/components/ui/icons/Icon';
import { useWorkspaceFaviconSourceReachable } from './useWorkspaceFavicon';
import type { RegisterSessionFolderDropTarget } from './useSessionListViewState';
import {
    SessionListHeaderFrame,
    type RegisterSessionListTreeRowBounds,
    type UnregisterSessionListTreeRowBounds,
} from './SessionListHeaderFrame';
import { resolveSessionListHeaderCollapseKey, resolveSessionListHeaderViewState } from './resolveSessionListHeaderViewState';
import type { SessionListHeaderHighlight } from './sessionListHeaderHighlight';
import { isSessionListPrimaryHeaderKind } from './sessionListPrimaryHeader';
import {
    resolveSessionListHeaderActionHandlers,
    type CreateSessionFromWorkspaceScopeHandler,
} from './resolveSessionListHeaderActionHandlers';
import {
    useSessionInlineDrag,
    type UseSessionInlineDragStart,
    type UseSessionInlineDragCancelEvent,
    type UseSessionInlineDragDropResultEvent,
    type UseSessionInlineDragResolvedDrop,
    type UseSessionInlineDragResolveDropResultEvent,
} from './useSessionInlineDrag';
import { useSessionListOrganizeMode } from './organize/SessionListOrganizeMode';
import { SessionListHeaderDragGripContext } from './organize/sessionListHeaderDragGrip';
import { EntityDragGrip } from '@/components/ui/treeDragDrop/ui/EntityReleasePreview';
import { resolveWorkspaceRootTreeRowId, treeRowId } from './drop-resolution/treeRowId';
import { Platform, View } from 'react-native';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { HAPPIER_COLLECTION_LIST_TEXT } from '@happier-dev/plugin-ui/presentation';

type SessionListHeaderItemProps = Readonly<{
    item: Extract<SessionListIndexItem, { type: 'header' }>;
    /** The column's first group sits closer to the header. */
    first?: boolean;
    /** A Project label directly under its section's label (no rows between): it sits tight to that label. */
    firstInSection?: boolean;
    collapsedKeys: Readonly<Record<string, boolean>>;
    projectHeaderViewModel?: SessionListProjectHeaderViewModel;
    projectHeaderViewModelByGroupKey?: ReadonlyMap<string, SessionListProjectHeaderViewModel>;
    onOpenProject: (workspaceRefId: string, serverId?: string) => void;
    onCreateSessionFromWorkspaceScope: CreateSessionFromWorkspaceScopeHandler;
    onAddFolderToWorkspace: (item: Extract<SessionListIndexItem, { type: 'header' }>) => void;
    onRenameWorkspace: (params: Readonly<{
        legacyWorkspaceKey: string;
        scopeHint: Readonly<{ serverId: string; machineId: string; rootPath: string }> | null;
        currentLabel: string;
    }>) => void;
    onResetWorkspaceName: (params: Readonly<{
        legacyWorkspaceKey: string;
        scopeHint: Readonly<{ serverId: string; machineId: string; rootPath: string }> | null;
    }>) => void;
    onToggleCollapse: (collapseKey: string) => void;
    /** The list's canonical project-colour writer; sessions in the project inherit it. */
    onSetWorkspaceColor?: (workspaceKey: string, color: SessionAppearanceColor | null, opts?: Readonly<{ serverId?: string | null }>) => void;
    /** A section's own facts: its chosen icon and complete membership count (absent while unproven). */
    sectionFactsByGroupKey?: ReadonlyMap<string, SessionSectionHeaderFacts>;
    onCreateSessionInSection?: (item: Extract<SessionListIndexItem, { type: 'header' }>) => void;
    onRenameSection?: (item: Extract<SessionListIndexItem, { type: 'header' }>) => void | Promise<void>;
    onChangeSectionIcon?: (item: Extract<SessionListIndexItem, { type: 'header' }>, icon: IconName) => void | Promise<void>;
    onRemoveSection?: (item: Extract<SessionListIndexItem, { type: 'header' }>) => void | Promise<void>;
    onArchiveSection?: (item: Extract<SessionListIndexItem, { type: 'header' }>) => void | Promise<void>;
    getRowMoveActionHandlers?: ReturnType<typeof useSessionListRowMoveActionHandlers>;
    projectHighlight?: SessionListHeaderHighlight;
    onRegisterSessionFolderDropTarget?: RegisterSessionFolderDropTarget;
    workspaceFaviconsEnabled?: boolean;
    /** False in a Runs-only list, where no group is a place to start a Session. */
    newSessionEnabled?: boolean;
    overlayShared?: TreeDropOverlaySharedValues;
    onRegisterTreeRowBounds?: RegisterSessionListTreeRowBounds;
    onUnregisterTreeRowBounds?: UnregisterSessionListTreeRowBounds;
    onFolderDragStart?: UseSessionInlineDragStart;
    resolveDropResult?: (event: UseSessionInlineDragResolveDropResultEvent) => UseSessionInlineDragResolvedDrop;
    onFolderDragUpdate?: (event: UseSessionInlineDragDropResultEvent) => void;
    onFolderDragCancel?: (event: UseSessionInlineDragCancelEvent) => void;
    onFolderDropResult?: (event: UseSessionInlineDragDropResultEvent) => void;
}>;

/** `hasFolders`: it holds folders of its own, so it is not an empty place to drag into (lab `fFolders`). */
export type SessionSectionHeaderFacts = Readonly<{
    icon: string | null;
    memberCount?: number;
    outsideViewCount?: number | null;
    hasVisibleRun?: boolean;
    hasFolders?: boolean;
}>;

/**
 * A group header, and the inline New section field when the list is naming one where it will land
 * (lab `clsections:custom`). The fragment keeps one shape, so opening the field never remounts a header.
 */
export const SessionListHeaderItem = React.memo((props: SessionListHeaderItemProps) => {
    const draftController = useSessionSectionDraftController();
    const anchor = draftController?.draft ? draftController.anchor : null;
    const placement = anchor && anchor.groupKey === props.item.groupKey ? anchor.placement : null;
    const field = placement && draftController?.draft ? (
        <SessionSectionDraftField key={draftController.draft.key} draft={draftController.draft}
            onSubmit={draftController.submit} onCancel={draftController.cancel} />
    ) : null;
    return (
        <>
            {placement === 'before' ? field : null}
            <SessionListGroupHeaderItem {...props} />
            {placement === 'after' ? field : null}
        </>
    );
});

const SessionListGroupHeaderItem = React.memo((rawProps: SessionListHeaderItemProps) => {
    // The list's first group label opens the column only when nothing leads it (Scheduled, Drafts).
    const opensColumn = React.useContext(SessionListFirstGroupContext);
    const props = rawProps.first === true && !opensColumn ? { ...rawProps, first: false } : rawProps;
    const router = useRouter();
    const openNeedsYou = React.useCallback(() => {
        router.push({ pathname: '/inbox', params: { view: 'needs_you' } } as never);
    }, [router]);
    // The accepted baseline from the header VM (explicit null = none), and its Machine's reachability (P5 U5).
    const headerViewModel = props.item.headerKind === 'project'
        ? (props.projectHeaderViewModel ?? props.projectHeaderViewModelByGroupKey?.get(props.item.groupKey ?? '')) : undefined;
    const faviconSource = headerViewModel ? headerViewModel.scopeHint : undefined;
    const faviconSourceReachable = useWorkspaceFaviconSourceReachable(faviconSource, props.workspaceFaviconsEnabled === true);

    const headerViewState = props.item.headerKind === 'folder' ? null : resolveSessionListHeaderViewState({
        item: props.item,
        collapsedKeys: props.collapsedKeys,
        projectHeaderViewModel: headerViewModel,
        projectHeaderViewModelByGroupKey: props.projectHeaderViewModelByGroupKey,
        translateServerHeader: (server) => t('sessionsList.serverHeader', { server }),
    });
    // Callback identity belongs to this mounted header. Global function-id caches
    // keep the outgoing list's closures alive after its column has been removed.
    const headerActionHandlers = React.useMemo(() => resolveSessionListHeaderActionHandlers({
        headerViewState,
        onOpenProject: props.onOpenProject,
        onCreateSessionFromWorkspaceScope: props.onCreateSessionFromWorkspaceScope,
        onRenameWorkspace: props.onRenameWorkspace,
        onResetWorkspaceName: props.onResetWorkspaceName,
        onToggleCollapse: props.onToggleCollapse,
    }), [headerViewState, props.onOpenProject, props.onCreateSessionFromWorkspaceScope,
        props.onRenameWorkspace, props.onResetWorkspaceName, props.onToggleCollapse]);

    if (props.item.headerKind === 'folder') {
        const collapseKey = resolveSessionListHeaderCollapseKey(props.item, props.projectHeaderViewModelByGroupKey);
        const folderServerId = props.item.serverId ?? props.item.workspace?.serverId ?? null;
        const rowId = props.item.folderId && folderServerId
            ? treeRowId.folder(folderServerId, props.item.folderId)
            : null;
        const moveActionHandlers = rowId ? props.getRowMoveActionHandlers?.({
            sourceRowId: rowId, sourceLabel: props.item.title,
        }) : undefined;
        const sectionFacts = folderServerId && props.item.folderId
            ? props.sectionFactsByGroupKey?.get(buildSessionSectionGroupKey({ serverId: folderServerId, sectionId: props.item.folderId }))
            : undefined;
        const folderHeader = (
            <SessionSectionHeader
                title={props.item.title}
                icon={sectionFacts?.icon ?? null}
                memberCount={sectionFacts?.memberCount}
                outsideViewCount={sectionFacts?.outsideViewCount}
                hasVisibleRun={sectionFacts?.hasVisibleRun}
                hasFolders={sectionFacts?.hasFolders}
                collapsed={props.collapsedKeys[collapseKey] === true}
                onToggleCollapse={() => props.onToggleCollapse(collapseKey)}
                onNewSession={props.newSessionEnabled !== false && props.onCreateSessionInSection
                    ? () => props.onCreateSessionInSection?.(props.item) : undefined}
                onNewFolder={folderServerId && props.item.folderId ? () => props.onAddFolderToWorkspace(props.item) : undefined}
                onRename={() => props.onRenameSection?.(props.item)}
                onChangeIcon={(icon) => props.onChangeSectionIcon?.(props.item, icon)}
                onRemove={() => props.onRemoveSection?.(props.item)}
                onArchiveAll={props.onArchiveSection ? () => props.onArchiveSection?.(props.item) : undefined}
                onMove={moveActionHandlers?.onMoveToFolder}
                onMoveToWorkspaceRoot={moveActionHandlers?.onMoveToWorkspaceRoot}
                onMoveUp={moveActionHandlers?.onMoveUp}
                onMoveDown={moveActionHandlers?.onMoveDown}
                item={props.item}
                first={props.first === true || props.firstInSection === true}
                onRegisterDropTarget={props.onRegisterSessionFolderDropTarget}
            />
        );
        const framedFolderHeader = rowId && props.onRegisterTreeRowBounds && props.onUnregisterTreeRowBounds ? (
            <SessionListHeaderFrame
                treeRowId={rowId}
                onRegisterTreeRowBounds={props.onRegisterTreeRowBounds}
                onUnregisterTreeRowBounds={props.onUnregisterTreeRowBounds}
            >
                {folderHeader}
            </SessionListHeaderFrame>
        ) : folderHeader;
        // `rowId` is the drag identity; without a resolved Home there is no stable key to drag under.
        if (!rowId || !props.item.folderId || !props.overlayShared || !props.resolveDropResult || !props.onFolderDropResult) {
            return framedFolderHeader;
        }
        return (
            <DraggableFolderHeaderFrame
                title={props.item.title}
                sessionKey={rowId}
                groupKey={props.item.groupKey ?? `folder:${props.item.folderId}`}
                overlayShared={props.overlayShared}
                onDragStart={props.onFolderDragStart}
                onDragUpdate={props.onFolderDragUpdate}
                onDragCancel={props.onFolderDragCancel}
                resolveDropResult={props.resolveDropResult}
                onDropResult={props.onFolderDropResult}
            >
                {framedFolderHeader}
            </DraggableFolderHeaderFrame>
        );
    }

    if (!headerViewState || !headerActionHandlers) {
        return null;
    }

    if (headerViewState.kind === 'project') {
        const rowId = resolveWorkspaceRootTreeRowId(props.item, headerViewState.displayTitle);
        // The one view model this header resolved above; the list passes only that, never the map.
        const projectHeaderViewModel = headerViewModel;
        const moveActionHandlers = props.getRowMoveActionHandlers?.({
            sourceRowId: rowId, sourceLabel: headerViewState.displayTitle,
        });
        const projectHeader = (
            <ProjectGroupHeader
                item={props.item}
                faviconSource={faviconSource}
                faviconSourceReachable={faviconSourceReachable}
                machineDetail={projectHeaderViewModel?.machineDetail}

                displayTitle={headerViewState.displayTitle}
                hasCustomLabel={headerViewState.hasCustomLabel}
                canOpenProject={Boolean(headerViewState.workspaceRefId)}
                workspaceFaviconsEnabled={props.workspaceFaviconsEnabled === true}
                newSessionEnabled={props.newSessionEnabled !== false}
                newSessionTarget={headerViewState.newSessionTarget}
                onOpenProject={headerActionHandlers.onOpenProject}
                onCreateSession={headerActionHandlers.onCreateSession}
                onAddFolder={() => props.onAddFolderToWorkspace(props.item)}
                onRename={headerActionHandlers.onRename}
                onReset={headerActionHandlers.onReset}
                appearanceColor={projectHeaderViewModel?.appearanceColor ?? null}
                appearanceServerId={projectHeaderViewModel?.serverId ?? headerViewState.scopeHint?.serverId ?? props.item.serverId ?? null}
                onSetColor={props.onSetWorkspaceColor && headerViewState.legacyWorkspaceKey
                    ? (color) => props.onSetWorkspaceColor?.(headerViewState.legacyWorkspaceKey, color, {
                        serverId: projectHeaderViewModel?.serverId ?? headerViewState.scopeHint?.serverId ?? props.item.serverId ?? null,
                    })
                    : undefined}
                onMoveUp={moveActionHandlers?.onMoveUp}
                onMoveDown={moveActionHandlers?.onMoveDown}
                highlight={props.projectHighlight}
                first={props.first}
                firstInSection={props.firstInSection}
                collapsed={headerViewState.collapsed}
                onToggleCollapse={headerActionHandlers.onToggleCollapse}
                onRegisterDropTarget={props.onRegisterSessionFolderDropTarget}
            />
        );
        const framedProjectHeader = props.onRegisterTreeRowBounds && props.onUnregisterTreeRowBounds ? (
            <SessionListHeaderFrame
                treeRowId={rowId}
                onRegisterTreeRowBounds={props.onRegisterTreeRowBounds}
                onUnregisterTreeRowBounds={props.onUnregisterTreeRowBounds}
            >
                {projectHeader}
            </SessionListHeaderFrame>
        ) : projectHeader;
        if (!headerViewState.scopeHint || !props.overlayShared || !props.resolveDropResult || !props.onFolderDropResult) {
            return framedProjectHeader;
        }
        return (
            <DraggableFolderHeaderFrame
                title={headerViewState.displayTitle}
                sessionKey={rowId}
                groupKey={props.item.groupKey ?? props.item.workspaceKey ?? headerViewState.displayTitle}
                overlayShared={props.overlayShared}
                onDragStart={props.onFolderDragStart}
                onDragUpdate={props.onFolderDragUpdate}
                onDragCancel={props.onFolderDragCancel}
                resolveDropResult={props.resolveDropResult}
                onDropResult={props.onFolderDropResult}
            >
                {framedProjectHeader}
            </DraggableFolderHeaderFrame>
        );
    }

    const isPrimaryHeader = isSessionListPrimaryHeaderKind(props.item.headerKind);
    const headerTestIdKey = isPrimaryHeader
        ? (props.item.groupKey ?? props.item.headerKind)
        : props.item.headerKind;

    const header = (
        <CollapsibleSectionHeader
            title={headerViewState.title}
            collapsed={headerViewState.collapsed}
            onPress={headerActionHandlers.onToggleCollapse}
            // Needs you opens the Inbox's Needs you view (R8); its chevron alone folds the group.
            onOpen={props.item.headerKind === 'attention' ? openNeedsYou : undefined}
            detail={props.item.fromEverywhere ? t('sessionsList.spacesFromEverywhere') : undefined}
            rollup={props.item.rollup}
            count={props.item.headerKind === 'attention' || props.item.headerKind === 'working' ? props.item.eligibleCount : undefined}
            first={props.first}
            testID={headerTestIdKey ? `session-list-header:${headerTestIdKey}` : undefined}
        />
    );
    return header;
});

// The grip keeps the label's line and overhangs it, as the label's other actions do, so Organize never grows a heading.
const HEADER_GRIP_LINE_STYLE = { height: HAPPIER_COLLECTION_LIST_TEXT.groupTitle.lineHeight, justifyContent: 'center' } as const;

const DraggableFolderHeaderFrame = React.memo(function DraggableFolderHeaderFrame(props: Readonly<{
    title: string;
    sessionKey: string;
    groupKey: string;
    overlayShared: TreeDropOverlaySharedValues;
    onDragStart?: UseSessionInlineDragStart;
    onDragUpdate?: (event: UseSessionInlineDragDropResultEvent) => void;
    onDragCancel?: (event: UseSessionInlineDragCancelEvent) => void;
    resolveDropResult: (event: UseSessionInlineDragResolveDropResultEvent) => UseSessionInlineDragResolvedDrop;
    onDropResult: (event: UseSessionInlineDragDropResultEvent) => void;
    children: React.ReactNode;
}>) {
    // Desktop headers carry themselves; a phone header carries only in Organize mode (K1).
    const organize = useSessionListOrganizeMode();
    const touchPrimary = useHappierTouchPrimaryPointer(Platform.OS);
    const enabled = Boolean(props.onDropResult) && (!touchPrimary || organize.active);
    const { gesture, animatedStyle, dragSourceRef } = useSessionInlineDrag({
        enabled,
        sessionKey: props.sessionKey,
        groupKey: props.groupKey,
        overlayShared: props.overlayShared,
        onDragStart: props.onDragStart ?? (() => {}),
        onDragUpdate: props.onDragUpdate,
        onDragCancel: props.onDragCancel,
        resolveDropResult: props.resolveDropResult,
        onDropResult: props.onDropResult,
    });
    const showGrip = touchPrimary && organize.active;
    const grip = React.useMemo(() => showGrip && gesture ? (
        <View style={HEADER_GRIP_LINE_STYLE}>
            <GestureDetector gesture={gesture}>
                <EntityDragGrip density="touch" accessibilityLabel={t('entityDragDrop.organize.grip', { item: props.title })}
                    testID={`session-list-header-drag-grip:${props.sessionKey}`} />
            </GestureDetector>
        </View>
    ) : null, [gesture, props.sessionKey, props.title, showGrip]);
    return (
        <Animated.View ref={dragSourceRef} style={animatedStyle}>
            <SessionListHeaderDragGripContext.Provider value={grip}>{props.children}</SessionListHeaderDragGripContext.Provider>
        </Animated.View>
    );
});
