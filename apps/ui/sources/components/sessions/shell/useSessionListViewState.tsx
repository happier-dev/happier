import type { SessionTagLabelMode } from '@/sync/ops/sessionOrganization/setSessionTagLabels';
import { usePresentationWindowWidthAtLeast } from '@/utils/platform/useWindowWidth';
import { VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX } from '@/utils/platform/viewportClass';
import { resolveHappierCollectionTreeChildIndentPx, resolveHappierListMultiSelectionKeyboardIntent } from '@happier-dev/plugin-ui/presentation';
import type { SessionRowCustomLayout } from '@happier-dev/protocol/account/settings/accountSettings';
import {
    normalizeSessionAddress,
    sessionAddressKey as audienceSessionAddressKey,
    type SessionAddress,
} from '@/sync/domains/session/sessionAddress';
import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { ColumnRow } from '@/components/appShell/destinations/ColumnDestinationRows';
import { usePinnedBoardRows } from '@/components/boards/usePinnedBoardRows';
import { PINNED_GROUP_KEY_V1 } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import { SessionListOlderSessionsRow } from './SessionListOlderSessionsRow';
import { sessionListStyles } from './sessionListStyles';
import { isSessionListHeaderDirectlyUnderParent, resolveSessionListTreeLevel } from './sessionListTreeLevel';
import { useSessionListSurfaceDataActiveSignal } from './surface/sessionListSurfaceDataActive';
import { usePaneRegionFocusBoundary } from '@/components/appShell/panes/paneRegion';
import { readSessionLastFocusedAt, useSessionMruOrder } from '@/sync/domains/session/navigation/recentSessions';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { readSessionTurnCompletedAt } from '@/sync/domains/session/sessionLifecycleProjection';
import { normalizeSessionListActiveColorMode } from './row/sessionRowTitleColorRole';
import { buildSessionListCollapseContextKey, buildSessionListCollapseKey, readSessionListCollapsedGroups } from '@/sync/domains/session/listing/sessionListCollapseState';
import { useCollapsedGroupKeys } from '@/sync/domains/state/disclosureUiState';
import { Platform, View, type ViewToken } from 'react-native';
import { usePathname } from '@/components/appShell/workspace/destinationRoute';
import {
    useWorkspaceFocusedPathnameEffect,
    useWorkspaceFocusedPathnameSelector,
} from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { EXTERNAL_SESSION_STATUS_DEMAND_MAX_ENTRIES_V1 } from '@happier-dev/protocol/sessions/external/statusDemandV1';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { getSessionListScrollActive, subscribeSessionListScrollActivity } from '@/sync/domains/session/listing/sessionListScrollActivity';
import {
    buildOlderSessionIntrinsicScreening,
    EMPTY_OLDER_SESSION_INTRINSIC_SCREENING,
    OLDER_SESSION_AGE_MS,
    resolveWorkflowRunParentSessionId,
    type OlderSessionIntrinsicFact,
    type OlderSessionIntrinsicScreening,
} from '@/sync/domains/session/listing/nestSessionListReports';
import { useWorkspaceRefs, useAccountInventoryDemand, useSetting, useSettingMutable, useProfile, useLocalSetting, useSessionListRowRenderablesForItems, useSessionListRowProjectionForItems, useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { readExactWorkflowRun, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { getStorage } from '@/sync/domains/state/storageStore';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useProjectAccountOrganizations } from '@/sync/domains/workspaces/projectAccountRows';
import { useIsTablet } from '@/utils/platform/responsive';
import { useSessionListSelectionState } from '@/hooks/session/useSessionListSelectionState';
import { useSessionListActionCommands } from './selection/useSessionListActionCommands';
import { getAllKnownTags, getTagsForSession } from './sessionTagUtils';
import { useSessionListFeatureHomeSupportByServerId } from '@/sync/domains/session/listing/useSessionListQuerySourceState';
import type { SessionListStorageFilter } from '@/sync/domains/session/sessionStorageKind';
import { resolveSessionListShellFlags } from './resolveSessionListShellFlags';
import { resolveSessionListDensityViewState, SESSION_LIST_ROW_DENSITY } from './resolveSessionListDensityViewState';
import { resolveSessionListOrderingPersistenceState } from './resolveSessionListOrderingPersistenceState';
import {
    isSelectedSessionRow,
    SessionListHeaderItemWithFacts,
    SessionListRowOrderWithFacts,
    SessionListSessionRowWithFacts,
    useSessionListWorkflowRunSelected,
    type SessionListRowFacts,
} from './sessionListRowFacts';
import { useSessionListVirtualizedProjection } from './useSessionListVirtualizedProjection';
import { resolveSessionSectionDraftAnchor, useSessionSectionDraft, type SessionSectionDraftController, type SessionSectionDraftParent } from '@/components/sessions/organization/useSessionSectionDraft';
import { normalizeSessionListIdentityDisplay } from './SessionListIdentity';
import { normalizeCredentialScopeServerId } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { SessionItem } from './SessionItem';
import type { WorkflowRunItemProps } from './row/WorkflowRunItemBody';
import {
    useSessionListRowViewport,
    useSessionListRowViewportFact,
    useSessionListRowViewportSelection,
    useSessionListRowViewportSubscriptions,
    type SessionListRowViewport,
    type SessionListRowViewportOwner,
} from './sessionListRowViewport';
import { useSessionListPresentedSelection } from './useSessionListPresentedSelection';
import { reuseEqualEntries } from './sessionListProjectHeaderViewModels';
import { useSessionListRenderModels } from './useSessionListRenderModels';
import { useSessionListSearchTextByKey } from './useSessionListSearchTextByKey';
import { useSessionListNavigationActions } from './useSessionListNavigationActions';
import { useSessionListJump } from './useSessionListJump';
import { useSessionListRowInteractions } from './useSessionListRowInteractions';
import {
    SessionListAttentionInteractionContext,
    useSessionListAttentionInteractionHeld,
    useSessionListAttentionInteractionOwner,
    useSessionListOlderRows,
    type SessionListAttentionInteraction,
} from './useSessionListAttentionInteraction';
import { readSessionListDestinationIntent } from './useSessionListEntityDragDrop';
import { readSessionListFolderAssignmentDestination } from './drag/resolveSessionListEntityDrop';
import { ENTITY_DROP_UNCHANGED_CODES } from '@/components/ui/treeDragDrop/entityDropNoChange';
import { buildSessionSectionMoveMenuItems, readSessionSectionMoveMenuChoice, type SessionSectionMoveChoice } from '@/components/sessions/organization/sessionSectionMoveMenu';
import { buildSessionSpaceMembershipMenu, type SessionSpaceMembershipMenuChoice } from '@/components/sessions/organization/sessionSpaceMembershipMenu';
import type { SessionSpaceDrop } from './search/SessionSpaceTabDropZone';
import { useSessionListOrganizationWriters } from './useSessionListOrganizationWriters';
import { useSessionListRowMoveActionHandlers } from './useSessionListRowMoveActionHandlers';
import { createSessionListHeaderHighlight } from './sessionListHeaderHighlight';
import { readSessionAppearanceWorkspaceKey } from '@/sync/domains/session/organization/appearanceWorkspaceKey';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useSessionListWorkspaceHeaderActions } from './useSessionListWorkspaceHeaderActions';
import { useSessionListWorkspaceLabelMigration } from './useSessionListWorkspaceLabelMigration';
import { useFrozenSessionListItemsDuringDrag } from './drag/useFrozenSessionListItemsDuringDrag';
import {
    isSessionListKindSwitchAvailable,
    normalizeSessionListSurfaceOwnership,
    SESSION_LIST_SURFACE_OWNER_SIDEBAR,
    type SessionListSurfaceOwnership,
} from './surface/sessionListSurfaceOwnership';
import { useVisibleSessionListPaneState, type VisibleSessionListPaneState } from '@/hooks/session/useVisibleSessionListPaneState';
import { useSessionListLayoutChoice } from '@/hooks/session/sessionListLayoutIntent';
import { projectSessionRowDetailFields, useSessionRowDisplay } from '@/components/ui/lists/collection/useCollectionDisplayOptions';
import {
    buildSessionListIndexNodeId,
    resolveSessionListItemOrganizationEligibility,
    type SessionListContextualSearchReason,
    type SessionListIndexItem,
} from '@/sync/domains/sessionList/sessionListIndex';
import { normalizeSessionListShellState } from './normalizeSessionListShellState';
import { resolveSelectedSessionIdForList } from '@/sync/domains/session/listing/resolveSelectedSessionIdForList';
import { useSessionCanvasSelection } from './view/useSessionCanvasSelection';
import { useSessionListA11yAnnouncements } from './accessibility/useSessionListA11yAnnouncements';

import { useSessionListMoveSheet } from './move-sheet/useSessionListMoveSheet';
import {
    buildServerScopedSessionKey,
    buildVisibleSessionNavigationEntries,
    findVisibleSessionNavigationEntryByScope,
    type VisibleSessionNavigationEntry,
} from '@/sync/domains/session/navigation/sessionNavigationOrder';
import { useSessionNavigationCursorPublisher } from '@/sync/domains/session/navigation/useSessionNavigationCursorPublisher';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import {
    useFocusedSessionAddress,
    useSessionSurfaceVisibilitySnapshot,
    getSessionSurfaceVisibilityResetVersion,
    subscribeSessionSurfaceVisibilityReset,
} from '@/sync/domains/session/sessionSurfaceVisibility';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { replaceSessionListLatestMessageViewport } from '@/sync/runtime/sessionListLatestMessage';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { useSessionListSourceShortcut } from './search/useSessionListSourceShortcut';
import { Modal } from '@/modal';
import { t } from '@/text';
import type { TranslationKey } from '@/text';
import { resolveHomeDisplayLabel, resolveHomeListDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import type { TreeDropMeasurableRef } from '@/components/ui/treeDragDrop';
import type { VirtualizedListRef } from '@/components/ui/lists/virtualized/virtualizedListTypes';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import {
    resolveSessionListLayoutApplicability,
    resolveSessionListSessionRowDragPolicy,
} from '@/sync/domains/session/listing/sessionListLayout';
import {
    replaceExternalSessionStatusDemandViewport,
} from '@/sync/runtime/orchestration/externalSessions/externalSessionStatusDemandCoordinator';
import {
    collectExternalSessionStatusDemandViewportEntries,
} from '@/sync/runtime/orchestration/externalSessions/collectExternalSessionStatusDemandViewportEntries';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    archiveSessionSection,
    requireSessionOrganizationMutationScope,
    writeSessionOrganizationFolderAssignment,
    writeSessionOrganizationFolderAssignments,
    writeSessionOrganizationTagLabels,
    writeSessionOrganizationAppearance,
    writeSessionOrganizationWorkspaceDisplay,
    writeSessionSectionDefinition,
    type SessionOrganizationMutationScope,
} from '@/sync/ops/sessionOrganization';
import { randomUUID } from '@/platform/randomUUID';
import { confirmSessionFolderArchive, confirmSessionSectionRemoval, createSessionFolderWithPrompt, presentSessionFolderWriteFailure, presentSessionSectionArchiveOutcome, requestSessionSectionName } from '@/components/sessions/organization/sessionSectionEditing';
import { useSessionListFoldCommands, writeSessionListGroupCollapsed } from './useSessionListFoldCommands';
import { useSessionListBranches } from './useSessionListBranches';
import { buildNewSessionInFolderRouteParams } from '@/components/sessions/new/navigation/newSessionRouteParams';
import { useNewSessionEntryRouter as useRouter } from '@/components/sessions/new/navigation/newSessionEntry';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { sessionListDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { readUnreadSessionName } from '@/utils/sessions/sessionUtils';
import { readWorkflowSessionOccurrence } from './row/useWorkflowSessionOccurrence';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { compareSessionFolderWorkspaceRefs, readSessionListHeaderProjectRef, resolveDurableWorkspaceRefForSessionListHeader } from '@/sync/domains/session/folders/workspaceRefs';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { buildSessionSectionGroupKey, projectSessionFolderSubtreeMembership, resolveSessionSectionProjects } from '@/sync/domains/session/organization/sections';
import { isSessionListQueryHomeCoverageComplete } from '@/sync/domains/session/listing/sessionListHomeObservation';
import { sessionOrganizationActions } from '@/sync/ops/sessionOrganization/sessionOrganizationActions';
import {
    sessionSetManualReadStateWithServerScope,
} from '@/sync/ops';
import { executeSessionLifecycleAction } from '../actions/sessionActionExecution';
import {
    stopSessionAndMaybeArchive,
} from '../sessionStopArchiveFlow';
import {
    selectAvailableSessionFolders,
    type SessionFolderWorkspaceRefV1,
    type SessionFoldersV1,
} from '@/sync/domains/session/folders';
import { openSessionFolderSelection } from '@/components/sessions/organization/SessionFolderSelection';
import {
    EMPTY_SESSION_ORGANIZATION_LIST_VIEW_STATE,
    readSessionFolderDirectMemberCount,
    readKnownSessionFolderMemberCount,
    completeSessionOrganizationOrderItemAddresses,
    projectAvailableSessionTagLabels,
} from '@/sync/domains/session/organization/viewState';
import type { SessionSection } from '@/sync/domains/session/organization/sections';
import { readSessionListProjectDisplay, type ProjectGroupDisplay } from '@/sync/domains/workspaces/projectGroupDisplay';
import {
    resolveSessionAttentionStanding,
    type SessionAttentionStandingPolicy,
} from '@/sync/domains/session/organization/attentionStanding';
import { useSessionAttentionStandingInputs } from '@/hooks/session/useSessionAttentionStandingInputs';
import { executeSessionAttentionSetAction } from '@/sync/ops/sessionOrganization';
import {
    requireSingleSessionOrganizationResult,
    sessionOrganizationActionOutcomes,
    sessionOrganizationEntryOutcomes,
} from '@/sync/ops/sessionOrganization/sessionOrganizationBatch';
import { readFolderIdFromTreeRowId, resolveWorkspaceRootTreeRowId, treeRowId } from './drop-resolution/treeRowId';
import { readSessionListItemProjectKey, readSharedProjectSessionItem } from './drop-resolution/sessionListDestinationScope';
import { hasActiveSessionListHeaderFilters } from './sessionListFilters';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { HappyError } from '@/utils/errors/errors';
import type { SessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';
import {
    useActiveServerAccountScope,
    useOrdinarySessionListMembershipByServerId,
    useSessionListHomeObservations,
    useSessionListRowsByServerId,
} from '@/sync/store/hooks';
import { readSessionListRowForServerId, readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import {
    readSessionListSearchCorpusSessionIdsForHome,
    resolveSessionListSearchCorpus,
    reuseSessionListSearchCorpus,
    type SessionListSearchCorpus,
} from './search/sessionListSearchCorpus';
import {
    SESSION_LIST_MEMORY_SEARCH_MIN_QUERY_LENGTH,
    useSessionListMemorySearchAugmentationForContext,
    useSessionListMemorySearchContext,
    type SessionListMemorySearchTarget,
} from './search/useSessionListMemorySearchAugmentation';
import {
    useSessionListViewFilterController,
    type SessionListCorpusStorage,
    type SessionListViewFilterController,
} from './search/useSessionListViewFilterController';
import {
    resolveSessionListMetadataSearchTargets,
    type SessionListSearchOutsideMatch,
} from './search/sessionListSearchGroups';
import {
    SESSION_LIST_FILTERED_NO_RESULTS_MESSAGE_KEY,
    type SessionListVirtualizedNode,
} from './sessionListVirtualizedContent';
import { findSessionListVirtualizedOccurrenceIndex, type MixedWorkVirtualizedRows } from './sessionListVirtualizedNodes';
import {
    buildSessionListRowStorePriorityKeys,
    resolveSessionListRowStoreScopeKey,
    resolveSessionListRowStoreSubscriptionKeysForViewport,
    reuseSessionListRowStoreKeySet,
} from './row/sessionListVisibleRowStoreScopes';
import { useSessionListRuntimePriorityRowKeysForItems } from '@/sync/store/hooks';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { readSessionStopComputer, useSessionStopComputers } from '@/components/sessions/actions/useSessionStopComputer';
import type {
    SessionBulkActionExecutionContext,
    SessionBulkActionTarget,
    SessionBulkServerGroup,
    SessionBulkTagChange,
} from '@/components/sessions/actions/sessionBulkActionExecution';
import {
    buildSessionListSelectionScopeKeyForView,
    readSessionListSelectionKeysFromVisibleEntries,
    readSessionListSelectionRowsFromVisibleEntries,
} from './selection/sessionListSelectionKeys';
import {
    useSessionListSelectionController,
} from './selection/SessionListSelectionContext';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { transcriptSearchUnavailableHint } from '@/components/appShell/search/transcriptSearchUnavailableHint';
import { hasSessionListHomeSelectionGap } from './sessionListViewEmptyStateModel';
import { SessionListFilterControl, SessionListMissingHomesNotice } from './search/SessionListFilterControl';
import { useSessionListSpaceChrome } from './search/useSessionListSpaceChrome';
import { getMyWorkKindOptions } from './search/sessionListViewFilters';
import { retainPresentedSessionHomeObservations } from '@/sync/domains/session/presentation/sessionContextPresentation';
import type {
    SessionListViewContext,
} from './search/sessionListViewFilters';

const NATIVE_LIST_ALL_RENDERED_ROW_STORE_MAX_ITEMS = 200;
const EMPTY_MEMORY_MATCHED_SESSION_KEYS: ReadonlySet<string> = new Set();
const EMPTY_VIEWABLE_SESSION_ROW_KEYS: ReadonlySet<string> = new Set();
const EMPTY_OLDER_ROWS_INPUT = Object.freeze({
    items: Object.freeze([] as readonly SessionListIndexItem[]),
    readFacts: () => ({
        settledAt: null,
        lastFocusedAt: null,
        active: false,
        needsYou: false,
        selected: false,
    }),
});
const EMPTY_KNOWN_TAGS: ReadonlyArray<string> = [];
const EMPTY_SESSION_TAG_IDS_BY_SESSION_KEY: Record<string, string[]> = Object.freeze({});
const EMPTY_WORKSPACE_LABELS: Record<string, string> = Object.freeze({});
const EMPTY_LOCAL_TAG_SELECTIONS = Object.freeze({ include: Object.freeze([]), exclude: Object.freeze([]) });
const EMPTY_MEMORY_MATCHED_SESSION_TARGETS: ReadonlyArray<SessionListMemorySearchTarget> = [];

export type RegisterSessionFolderDropTarget = (target: Readonly<{
    type: 'folder' | 'workspace-root';
    id: string;
    workspace: SessionFolderWorkspaceRefV1;
    serverId: string | null;
    bounds: Readonly<{ x: number; y: number; width: number; height: number }>;
    folderId?: string;
}>) => () => void;

function resolveTreeRowIdForSessionItem(item: Extract<SessionListIndexItem, { type: 'session' }>): string {
    const serverId = typeof item.serverId === 'string' ? item.serverId.trim() : '';
    const sessionId = String(item.sessionId ?? '').trim();
    return serverId ? treeRowId.session(serverId, sessionId, item.keyParts, item.occurrenceRole) : buildSessionListIndexNodeId(item);
}

function mergeSessionListRowStoreKeySets(
    primary: ReadonlySet<string>,
    secondary: ReadonlySet<string>,
): ReadonlySet<string> {
    if (secondary.size === 0) return primary;
    if (primary.size === 0) return secondary;
    const merged = new Set(primary);
    for (const key of secondary) {
        merged.add(key);
    }
    return merged;
}

function resolveSessionTreeRowId(
    sessionKey: string | null,
    knownSessionEntries: readonly VisibleSessionNavigationEntry[],
): string | null {
    if (!sessionKey) return null;
    const entry = knownSessionEntries.find((candidate) => candidate.occurrenceKey === sessionKey)
        ?? knownSessionEntries.find((candidate) => candidate.sessionKey === sessionKey);
    return entry?.serverId ? treeRowId.session(entry.serverId, entry.sessionId, undefined, entry.occurrenceRole) : null;
}

function buildSessionBulkActionTargetFromSessionItem(params: Readonly<{
    item: Extract<SessionListIndexItem, { type: 'session' }>;
    session: SessionListRenderableSession;
    currentUserId: string | null;
    pinnedKeySet: ReadonlySet<string>;
    sessionTags: Record<string, string[]>;
    foldersFeatureEnabled: boolean;
    attentionStandingEnabled: boolean;
    attentionStandingPolicy: SessionAttentionStandingPolicy;
    hasTemporaryComputerAccess: boolean;
}>): SessionBulkActionTarget | null {
    const selectionKey = buildServerScopedSessionKey(params.item.sessionId, params.item.serverId);
    if (!selectionKey) return null;
    const serverId = typeof params.item.serverId === 'string' && params.item.serverId.trim()
        ? params.item.serverId.trim()
        : null;
    const isPinned = params.item.pinned === true || params.pinnedKeySet.has(selectionKey);
    const actionTarget = createSessionActionTarget({
        session: params.session,
        serverId,
        currentUserId: params.currentUserId,
        isPinned,
        hasTemporaryComputerAccess: params.hasTemporaryComputerAccess,
        attentionStandingEnabled: params.attentionStandingEnabled,
        attentionStanding: resolveSessionAttentionStanding(params.attentionStandingPolicy, selectionKey),
    });
    const readState = actionTarget.readStateAction.visible
        ? actionTarget.readStateAction.targetState === 'read'
            ? 'unread'
            : 'read'
        : undefined;
    const organizationEligibility = resolveSessionListItemOrganizationEligibility(params.item, {
        foldersFeatureEnabled: params.foldersFeatureEnabled,
    });

    return {
        key: selectionKey,
        sessionId: params.session.id,
        serverId,
        active: actionTarget.isActive,
        hasRecoverableTerminalHost: actionTarget.hasRecoverableTerminalHost,
        archived: actionTarget.isArchived,
        pinned: actionTarget.isPinned,
        canUnarchive: actionTarget.canUnarchive,
        canStop: actionTarget.canStop,
        canStopAfterPresenceExpiry: actionTarget.canStopAfterPresenceExpiry,
        canArchive: actionTarget.canArchive,
        canMoveToFolder: organizationEligibility.canUseSessionFolders,
        workspace: params.item.workspace ?? null,
        tags: getTagsForSession(params.sessionTags, selectionKey),
        readState,
        // Left undefined when the action is unreachable for this session (band off, archived,
        // view-only) so the selection bar offers neither direction rather than inventing one.
        standing: actionTarget.attentionStandingAction.visible
            ? actionTarget.attentionStandingAction.targetStanding === false
            : undefined,
    };
}

function buildStringListSignature(values: ReadonlyArray<string> | null | undefined): string {
    if (!values || values.length === 0) return '';
    return JSON.stringify(values);
}

function compareCodeUnits(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

function buildStringRecordSignature(value: Readonly<Record<string, string>> | null | undefined): string {
    if (!value) return '';
    const entries = Object.entries(value);
    if (entries.length === 0) return '';
    return JSON.stringify(entries.sort(([left], [right]) => compareCodeUnits(left, right)));
}

function buildSessionFolderWorkspaceSignatureParts(workspace: SessionFolderWorkspaceRefV1): readonly (string | null)[] {
    if (workspace.t === 'managedSessions') {
        return [workspace.t, workspace.serverId, workspace.machineId];
    }
    if (workspace.t === 'workspaceScope') {
        return [
            workspace.t,
            workspace.serverId ?? '',
            workspace.machineId ?? '',
            workspace.rootPath,
        ];
    }
    return [
        workspace.t,
        workspace.serverId ?? '',
        workspace.workspaceRefId,
    ];
}

function buildSessionFoldersSignature(value: SessionFoldersV1): string {
    if (value.folders.length === 0) return '';
    return JSON.stringify(value.folders.map((folder) => [
        folder.id,
        folder.name,
        folder.parentId ?? '',
        folder.renderWorkspaceKey ?? '',
        buildSessionFolderWorkspaceSignatureParts(folder.workspace),
        folder.sortKey ?? '',
    ]));
}

/** A stable empty Home selection: not searching follows no Home's rows. */
const NO_SEARCH_ROW_SERVER_IDS: readonly string[] = Object.freeze([]);

function stringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
    if (left.length !== right.length) return false;
    return left.every((value, index) => value === right[index]);
}

function stringSetsEqual(left: ReadonlySet<string> | null, right: ReadonlySet<string>): boolean {
    if (left === right) return true;
    if (left === null || left.size !== right.size) return false;
    for (const value of right) {
        if (!left.has(value)) return false;
    }
    return true;
}

function buildSessionListRowStoreSubscriptionTelemetryFields(params: Readonly<{
    dataActive: boolean;
    platformOS: string;
    priorityRowKeys: ReadonlySet<string>;
    rowSubscriptionKeys: ReadonlySet<string> | null;
    totalRows: number;
    visibleRowKeys: ReadonlySet<string> | null;
}>): Record<string, number> {
    const allRenderedRowsSubscribed = params.rowSubscriptionKeys === null;
    return {
        allRenderedRowsSubscribed: allRenderedRowsSubscribed ? 1 : 0,
        dataActive: params.dataActive ? 1 : 0,
        nativeAllRenderedRowsSubscribed: allRenderedRowsSubscribed && params.platformOS !== 'web' ? 1 : 0,
        priorityRows: params.priorityRowKeys.size,
        subscribedRows: allRenderedRowsSubscribed ? params.totalRows : params.rowSubscriptionKeys.size,
        totalRows: params.totalRows,
        visibleRows: params.visibleRowKeys?.size ?? 0,
    };
}

function useStableSessionListRowStoreKeySet<T extends ReadonlySet<string>>(value: T): T {
    const previousRef = React.useRef<T | null>(null);
    const stableValue = reuseSessionListRowStoreKeySet(previousRef.current, value);
    previousRef.current = stableValue;
    return stableValue;
}

function useStableSessionListSearchCorpus(value: SessionListSearchCorpus): SessionListSearchCorpus {
    const previousRef = React.useRef<SessionListSearchCorpus | null>(null);
    const stableValue = reuseSessionListSearchCorpus(previousRef.current, value);
    previousRef.current = stableValue;
    return stableValue;
}

function useStableNullableSessionListRowStoreKeySet<T extends ReadonlySet<string>>(
    value: T | null,
): T | null {
    const previousRef = React.useRef<T | null>(null);
    if (value === null) {
        return null;
    }
    const stableValue = reuseSessionListRowStoreKeySet(previousRef.current, value);
    previousRef.current = stableValue;
    return stableValue;
}

export type SessionListViewStateOptions = Readonly<{
    collapseContextKey?: string;
    pathname?: string;
    surfaceOwnership?: Partial<SessionListSurfaceOwnership>;
    corpusStorage?: SessionListCorpusStorage;
    viewContext?: SessionListViewContext;
    attentionInteraction?: SessionListAttentionInteraction;
    projectOlderRows?: boolean;
    mixedWork?: MixedWorkVirtualizedRows;
}>;

const EMPTY_ORGANIZATION_PROJECTIONS = Object.freeze({});

export function useSessionListViewState(
    storageKind: SessionListStorageFilter,
    options: SessionListViewStateOptions = {},
) {
    const attentionInteraction = useSessionListAttentionInteractionOwner();
    const attentionInteractionHeld = useSessionListAttentionInteractionHeld(attentionInteraction);
    const surfaceOwnership = normalizeSessionListSurfaceOwnership(options.surfaceOwnership);
    const filterController = useSessionListViewFilterController(
        options.corpusStorage ?? 'active',
        options.viewContext,
    );
    const layout = useSessionListLayoutChoice();
    const collapseContextKey = options.collapseContextKey ?? buildSessionListCollapseContextKey(filterController, layout);
    const effectiveStorageKind = filterController.sourceAvailable ? filterController.displayFilters.source : 'persisted';
    const sessionListPaneState = useVisibleSessionListPaneState(effectiveStorageKind, {
        collapseContextKey,
        pathname: options.pathname,
        sessionListSurfaceDataActive: surfaceOwnership.dataActive,
        attentionInteractionHeld: surfaceOwnership.interactive && attentionInteractionHeld,
        queryHomes: filterController.pagingHomes,
        organizationFilterHomes: filterController.homeOptions,
        emptyQuerySelectionComplete: filterController.emptyQuerySelectionComplete,
        corpusStorage: options.corpusStorage ?? 'active',
        workFilter: filterController.displayFilters,
        workKindOptions: getMyWorkKindOptions(filterController),
        discoverAvailableKinds: isSessionListKindSwitchAvailable(surfaceOwnership, filterController.fixedShow),
        spaceMembership: filterController.spaceMembership,
        filterControlsRequired: filterController.filterControlsRequired,
        includeNeedsYouEverywhere: filterController.includeNeedsYouEverywhere,
        fixedTeam: filterController.viewContext.kind === 'team' ? filterController.viewContext.team : undefined,
    });
    return useSessionListViewStateFromPaneState(effectiveStorageKind, sessionListPaneState, filterController, {
        ...options,
        collapseContextKey,
        surfaceOwnership,
        attentionInteraction,
    });
}

const EXPLICIT_PATHNAME_SENTINEL: unique symbol = Symbol('explicit session list pathname');
const SELECT_EXPLICIT_PATHNAME = (): typeof EXPLICIT_PATHNAME_SENTINEL => EXPLICIT_PATHNAME_SENTINEL;

/**
 * Project only the route facts consumed by `useSessionListViewStateFromPaneState`:
 * - the normalized `/session/<id>` prefix (ignoring within-session sub-routes `/details`, `/files`, `/terminal`),
 * - `/workflows/runs/...` when a workflow run row is selected,
 * - `''` for all other non-session routes (so non-session navigations cause 0 commits).
 */
function selectSessionListRouteIdentity(pathname: string | null): string | null {
    if (pathname === null) return null;
    if (pathname.startsWith('/session/')) {
        const sessionIdCandidate = pathname.slice('/session/'.length).split('/')[0] ?? '';
        if (!sessionIdCandidate) return '';
        try {
            const decoded = decodeURIComponent(sessionIdCandidate).trim();
            return decoded ? `/session/${encodeURIComponent(decoded)}` : '';
        } catch {
            const trimmed = sessionIdCandidate.trim();
            return trimmed ? `/session/${trimmed}` : '';
        }
    }
    if (pathname.startsWith('/workflows/runs/')) {
        return pathname;
    }
    return '';
}

const EXCLUDED_OLDER_SESSION_FACT: OlderSessionIntrinsicFact = Object.freeze({ kind: 'excluded' });

function evaluateOlderSessionRowIntrinsicFact(
    row: SessionListRenderableSession | null,
    nowMs: number,
): OlderSessionIntrinsicFact {
    if (!row || row.active === true || row.managedSessions?.total) return EXCLUDED_OLDER_SESSION_FACT;
    const settledAt = readSessionTurnCompletedAt(row);
    if (settledAt === null || !Number.isFinite(settledAt)) return EXCLUDED_OLDER_SESSION_FACT;
    if (settledAt + OLDER_SESSION_AGE_MS > nowMs) return { kind: 'too_recent', settledAt };
    const status = readSessionWorkStatusFacts(row, nowMs);
    if (status.awareness.operational.reasons.includes('working')
        || status.awareness.operational.reasons.includes('background_activity')
        || status.attentionType != null) {
        return EXCLUDED_OLDER_SESSION_FACT;
    }
    return { kind: 'eligible', settledAt };
}

function areOlderSessionIntrinsicFactsEqual(
    previous: OlderSessionIntrinsicFact,
    next: OlderSessionIntrinsicFact,
): boolean {
    if (previous.kind !== next.kind) return false;
    return previous.kind === 'excluded' || previous.settledAt === (next as Exclude<OlderSessionIntrinsicFact, { kind: 'excluded' }>).settledAt;
}

function shouldReevaluateOlderSessionRowFact(fact: OlderSessionIntrinsicFact, nowMs: number): boolean {
    return fact.kind === 'too_recent' && fact.settledAt + OLDER_SESSION_AGE_MS <= nowMs;
}

function shouldReevaluateOlderSessionScreeningSnapshot(
    snapshot: OlderSessionIntrinsicScreening,
    nowMs: number,
): boolean {
    return nowMs >= snapshot.earliestFutureEligibilityMs;
}

function buildOlderSessionIntrinsicScreeningFromFacts(
    items: ReadonlyArray<SessionListIndexItem>,
    factsByKey: ReadonlyMap<string, OlderSessionIntrinsicFact>,
    nowMs: number,
): OlderSessionIntrinsicScreening {
    return buildOlderSessionIntrinsicScreening({
        items,
        nowMs,
        readIntrinsicFacts: (item) => {
            if (item.groupKind === 'attention') return EXCLUDED_OLDER_SESSION_FACT;
            return factsByKey.get(resolveSessionListRowStoreScopeKey(item)) ?? EXCLUDED_OLDER_SESSION_FACT;
        },
    });
}

const OLDER_SESSION_INTRINSIC_PROJECTION_OPTIONS = Object.freeze({
    emptySnapshot: EMPTY_OLDER_SESSION_INTRINSIC_SCREENING,
    evaluateRow: evaluateOlderSessionRowIntrinsicFact,
    areRowFactsEqual: areOlderSessionIntrinsicFactsEqual,
    shouldReevaluateRow: shouldReevaluateOlderSessionRowFact,
    shouldReevaluateSnapshot: shouldReevaluateOlderSessionScreeningSnapshot,
    buildSnapshot: buildOlderSessionIntrinsicScreeningFromFacts,
});

export function useSessionListViewStateFromPaneState(
    storageKind: SessionListStorageFilter,
    sessionListPaneState: VisibleSessionListPaneState,
    filterController: SessionListViewFilterController,
    options: SessionListViewStateOptions = {},
) {
    const mountedAttentionInteraction = React.useContext(SessionListAttentionInteractionContext);
    const attentionInteraction = options.attentionInteraction ?? mountedAttentionInteraction;
    useWorkspaceFocusedPathnameEffect(React.useCallback(() => {
        attentionInteraction?.releaseKeyboard();
    }, [attentionInteraction]));
    const workspaceRouteIdentity = useWorkspaceFocusedPathnameSelector<string | typeof EXPLICIT_PATHNAME_SENTINEL | null>(
        options.pathname !== undefined ? SELECT_EXPLICIT_PATHNAME : selectSessionListRouteIdentity,
    );
    // eslint-disable-next-line react-hooks/rules-of-hooks -- workspace route ownership is stable for the mounted list.
    const fallbackPathname = options.pathname === undefined && workspaceRouteIdentity === null ? usePathname() : null;
    const effectivePathname = options.pathname
        ?? (workspaceRouteIdentity !== null && workspaceRouteIdentity !== EXPLICIT_PATHNAME_SENTINEL
            ? workspaceRouteIdentity
            : (fallbackPathname ?? ''));
    const surfaceOwnership = normalizeSessionListSurfaceOwnership(options.surfaceOwnership);
    const sessionListFocusBoundary = usePaneRegionFocusBoundary(
        'sessionList', Platform.OS === 'web' && surfaceOwnership.interactive, undefined, 'region',
    );
    React.useEffect(() => {
        attentionInteraction?.releaseKeyboard();
    }, [attentionInteraction, options.pathname, fallbackPathname]);
    React.useEffect(() => () => attentionInteraction?.reset(), [attentionInteraction]);
    React.useEffect(() => {
        if (!surfaceOwnership.interactive) attentionInteraction?.reset();
    }, [attentionInteraction, surfaceOwnership.interactive]);
    const selection = useSessionListSelectionState();
    const activeOrganizationServerId = typeof selection.activeServerId === 'string'
        ? selection.activeServerId.trim()
        : '';
    // Same scope identity the pane retention keys by, so a published order and the pane
    // it was captured from can never describe different server/selection scopes.
    const sessionNavigationSourceScopeKey = filterController.retentionScopeKey;
    const transcriptSearchServerId = filterController.viewContext.kind === 'team'
        ? filterController.viewContext.team.serverId
        : activeOrganizationServerId;
    // Team surfaces are already qualified to one Home and must not borrow the
    // globally focused Home for transcript search. Global surfaces deliberately
    // retain the selected Home's incumbent contextual-provider semantics.
    const searchQuery = filterController.filters.searchQuery;
    const memorySearchContext = useSessionListMemorySearchContext(
        { serverId: transcriptSearchServerId },
        { searchQuery, enabled: surfaceOwnership.dataActive },
    );
    const renderPaneState = sessionListPaneState;
    const setSearchQuery = filterController.setSearchQuery;
    const isTablet = useIsTablet(surfaceOwnership.dataActive);
    const tabletMin = VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX.tabletMin;
    const atLeastTabletWidth = usePresentationWindowWidthAtLeast(tabletMin, surfaceOwnership.dataActive && Platform.OS === 'web');
    const sessionListLayoutChoice = useSessionListLayoutChoice();
    const sessionFolderViewModeV1 = 'tree' as const;
    const sessionTagsEnabled = useSetting('sessionTagsEnabled');
    const workspacePathDisplayModeV1 = 'name' as const;
    const workspaceFaviconsEnabled = useSetting('workspaceFaviconsEnabled') !== false;
    const collapseContextKey = options.collapseContextKey ?? buildSessionListCollapseContextKey(filterController, sessionListLayoutChoice);
    const branches = useSessionListBranches(
        surfaceOwnership.dataActive ? renderPaneState.visibleSessionListIndex : null,
        filterController.viewerAccountIdByServerId,
    );
    const storedCollapsedGroupKeysV1 = useCollapsedGroupKeys(buildSessionListCollapseKey(collapseContextKey, ''));
    const collapsedGroupKeysV1 = React.useMemo(() => ({
        ...readSessionListCollapsedGroups(storedCollapsedGroupKeysV1, collapseContextKey),
        ...branches.collapsed,
    }), [branches.collapsed, collapseContextKey, storedCollapsedGroupKeysV1]);
    const setGroupCollapsed = useEventCallback((nodeId: string, collapsed: boolean) => {
        if (Object.hasOwn(branches.collapsed, nodeId)) branches.setCollapsed(nodeId, collapsed);
        else writeSessionListGroupCollapsed(collapseContextKey, nodeId, collapsed);
    });
    const toggleCollapsedGroup = React.useCallback((groupKey: string) => {
        setGroupCollapsed(groupKey, !collapsedGroupKeysV1[groupKey]);
    }, [collapsedGroupKeysV1, setGroupCollapsed]);
    const sessionMruOrder = useSessionMruOrder();
    const folderFeatureEnabledServerIds = renderPaneState.folderFeatureEnabledServerIds ?? EMPTY_KNOWN_TAGS;
    const folderFeatureEnabledServerIdSet = React.useMemo(
        () => new Set(folderFeatureEnabledServerIds),
        [folderFeatureEnabledServerIds],
    );
    const isFolderActionsEnabledForServerId = React.useCallback((serverId: string | null | undefined) => (
        Boolean(serverId && folderFeatureEnabledServerIdSet.has(serverId))
    ), [folderFeatureEnabledServerIdSet]);
    const folderActionsEnabled = folderFeatureEnabledServerIds.length > 0;
    const sessionListLayoutApplicability = resolveSessionListLayoutApplicability({
        choice: sessionListLayoutChoice,
        folderViewModeV1: sessionFolderViewModeV1,
        foldersFeatureEnabled: folderActionsEnabled,
    });
    const projectGroupingActive = surfaceOwnership.dataActive && sessionListLayoutApplicability.usesProjectGrouping;
    useAccountInventoryDemand(['projectRows'], projectGroupingActive);
    const workspaceRefsV1 = useWorkspaceRefs();
    const projectOrganizations = useProjectAccountOrganizations(projectGroupingActive);
    const { rowLayout, lanes: sessionRowLayout, mark: sessionListIdentityDisplay, words: sessionListStatusWords } = useSessionRowDisplay();
    const sessionRowDetails = React.useMemo(() => projectSessionRowDetailFields(sessionRowLayout), [sessionRowLayout]);
    const uiFontScale = useLocalSetting('uiFontScale');
    const sessionListActiveColorMode = useSetting('sessionListActiveColorModeV1');
    const hideInactiveSessions = useSetting('hideInactiveSessions');
    const sessionReplayEnabled = useSetting('sessionReplayEnabled');
    const sessionReplayMaxSeedChars = useSetting('sessionReplayMaxSeedChars');
    const sessionReplayStrategy = useSetting('sessionReplayStrategy');
    const sessionReplaySummaryRunnerV1 = useSetting('sessionReplaySummaryRunnerV1');
    const sessionForkReplaySettings = React.useMemo(() => ({
        sessionReplayEnabled,
        sessionReplayMaxSeedChars,
        sessionReplayStrategy,
        sessionReplaySummaryRunnerV1,
    }), [
        sessionReplayEnabled,
        sessionReplayMaxSeedChars,
        sessionReplayStrategy,
        sessionReplaySummaryRunnerV1,
    ]);
    const executionRunsEnabled = useFeatureEnabled('execution.runs');
    const forkActionContext = React.useMemo(() => ({
        settings: sessionForkReplaySettings,
        replayEnabled: sessionReplayEnabled === true,
        executionRunsEnabled: executionRunsEnabled === true,
    }), [executionRunsEnabled, sessionForkReplaySettings, sessionReplayEnabled]);
    const currentUserId = useProfile(profile => typeof profile?.id === 'string' ? profile.id : null);
    const draftScope = useActiveServerAccountScope();
    const navigateToSession = useNavigateToSession();
    const { openMoveSheet } = useSessionListMoveSheet();
    const sessionListA11y = useSessionListA11yAnnouncements();
    const isSidebar = surfaceOwnership.ownerKey === SESSION_LIST_SURFACE_OWNER_SIDEBAR;
    const densityGeometry = {
        isTablet,
        platform: Platform.OS,
        uiFontScale,
        windowWidth: atLeastTabletWidth ? tabletMin : 0,
    };
    const densityViewState = resolveSessionListDensityViewState(sessionRowLayout, { ...densityGeometry, sidebar: isSidebar });
    const rowHeight = densityViewState.rowHeight;
    const organizationListViewState = sessionListPaneState.organizationListViewState ?? EMPTY_SESSION_ORGANIZATION_LIST_VIEW_STATE;
    // A Home that answered the strict query already applied the tag predicate
    // before pagination, so its rows are authoritative. Only the legacy
    // owner/direct adapter, whose released GET cannot express tags, filters the
    // loaded rows locally.
    const locallyFilteredTagIds = filterController.corpusPresentation === 'legacy_owner_or_direct'
        ? filterController.filters.tagIds
        : EMPTY_LOCAL_TAG_SELECTIONS;
    // One policy for the whole selection instead of a per-row settings subscription: the selection
    // bar needs the same stored standing the row's own menu reads, and the overrides record is
    // already held by the organization view state above.
    const attentionStanding = useSessionAttentionStandingInputs(
        organizationListViewState.attentionStandingOverridesBySessionKey,
    );
    const sessionSections = React.useMemo(() => resolveSessionSectionProjects(organizationListViewState.sections, sessionListPaneState.workspaceRefs),
        [organizationListViewState.sections, sessionListPaneState.workspaceRefs]);
    const pinnedSessionKeysV1 = organizationListViewState.pinnedSessionKeysV1 as string[];
    const sessionListGroupOrderV1 = organizationListViewState.sessionListGroupOrderV1 as Record<string, string[]>;
    const sessionWorkspaceOrderV1 = organizationListViewState.sessionWorkspaceOrderV1 as Record<string, string[]>;
    const previousSessionTags = React.useRef<Record<string, string[]> | undefined>(undefined);
    const sessionTagsV1 = React.useMemo(() => {
        const next = retainDeep(previousSessionTags.current, projectAvailableSessionTagLabels(organizationListViewState.sessionTagsV1));
        previousSessionTags.current = next;
        return next;
    }, [organizationListViewState.sessionTagsV1]);
    // Home-local tag ids per loaded Session. The legacy adapter filters by these
    // opaque ids rather than by the labels beside them, so renaming a tag keeps the
    // selection and two Homes' same-label tags never match each other's rows.
    const sessionTagIdsBySessionKey = React.useMemo(() => {
        const entries = Object.entries(organizationListViewState.sessionTagsV1);
        if (entries.length === 0) return EMPTY_SESSION_TAG_IDS_BY_SESSION_KEY;
        const result: Record<string, string[]> = {};
        for (let i = 0; i < entries.length; i += 1) {
            const [sessionKey, tags] = entries[i]!;
            result[sessionKey] = tags.map((tag) => tag.tagId);
        }
        return result;
    }, [organizationListViewState.sessionTagsV1]);
    const workspaceLabelsV1 = React.useMemo(() => {
        const entries = Object.entries(organizationListViewState.workspaceLabelsV1);
        if (entries.length === 0) return EMPTY_WORKSPACE_LABELS;
        const result: Record<string, string> = {};
        for (let i = 0; i < entries.length; i += 1) {
            const [scopeKey, display] = entries[i]!;
            result[scopeKey] = display.status === 'available'
                ? display.value
                : t('common.unavailable');
        }
        return result;
    }, [organizationListViewState.workspaceLabelsV1]);
    const availableWorkspaceLabelsV1 = React.useMemo(
        () => Object.fromEntries(
            Object.entries(organizationListViewState.workspaceLabelsV1)
                .flatMap(([scopeKey, display]) =>
                    display.status === 'available'
                        ? [[scopeKey, display.value] as const]
                        : []),
        ),
        [organizationListViewState.workspaceLabelsV1],
    );
    const sessionFoldersV1 = organizationListViewState.sessionFoldersV1;
    const availableSessionFoldersV1 = React.useMemo(
        () => selectAvailableSessionFolders(sessionFoldersV1),
        [sessionFoldersV1],
    );
    const orderingPersistenceState = resolveSessionListOrderingPersistenceState({
        pinnedSessionKeysV1,
        sessionListGroupOrderV1,
    });
    const currentWorkspaceOrderMap = React.useMemo(() => (
        sessionWorkspaceOrderV1 && typeof sessionWorkspaceOrderV1 === 'object' && !Array.isArray(sessionWorkspaceOrderV1)
            ? sessionWorkspaceOrderV1 as Record<string, string[]>
            : {}
    ), [sessionWorkspaceOrderV1]);
    const normalizedShellState = normalizeSessionListShellState({
        collapsedGroupKeys: collapsedGroupKeysV1,
        sessionTags: sessionTagsV1,
        workspaceLabels: workspaceLabelsV1,
        workspaceRefs: workspaceRefsV1,
    });
    const shellFlags = resolveSessionListShellFlags({
        selectedServerCount: selection.selectedServerCount,
        selectionEnabled: selection.enabled,
        selectionPresentation: selection.presentation,
        isTablet,
        sessionListLayoutChoice,
        usesProjectGrouping: sessionListLayoutApplicability.usesProjectGrouping,
        usesFolderTreePresentation: sessionListLayoutApplicability.usesFolderTreePresentation,
        hasAnySessionFolderInAccount: sessionFoldersV1.folders.length > 0,
    });
    const allKnownTags = getAllKnownTags(normalizedShellState.sessionTags);
    const getAvailableOrganizationMutationScope = React.useCallback(async (
        serverIdRaw?: string | null,
    ): Promise<SessionOrganizationMutationScope> => {
        const serverId = typeof serverIdRaw === 'string' && serverIdRaw.trim()
            ? serverIdRaw.trim()
            : activeOrganizationServerId;
        return await requireSessionOrganizationMutationScope(serverId);
    }, [activeOrganizationServerId]);
    const runOrganizationMutation = React.useCallback((mutation: () => Promise<void>) => {
        void mutation().catch(presentSessionFolderWriteFailure);
    }, []);
    const setSessionPinsForGroup = React.useCallback(async (group: SessionBulkServerGroup, pinned: boolean) => {
        const serverId = group.serverId;
        if (!serverId) throw new HappyError(t('errors.unknownError'), false, { code: 'session_not_selected' });
        return sessionOrganizationActionOutcomes(await sessionOrganizationActions.setPins(
            group.targets.map((target) => target.sessionId), pinned, { serverId }));
    }, []);
    const setSessionTagAssignmentsForGroup = React.useCallback(async (
        group: SessionBulkServerGroup,
        change: SessionBulkTagChange,
    ) => {
        const scope = await getAvailableOrganizationMutationScope(group.serverId);
        const response = await writeSessionOrganizationTagLabels({
            scope,
            sessionIds: group.targets.map((target) => target.sessionId),
            tags: change.tags,
            mode: change.mode,
        });
        return sessionOrganizationEntryOutcomes(response.results);
    }, [getAvailableOrganizationMutationScope]);
    const setWorkspaceColor = React.useCallback((workspaceKey: string, color: SessionAppearanceColor | null,
        opts?: Readonly<{ serverId?: string | null }>) => {
        runOrganizationMutation(async () => {
            const scope = await getAvailableOrganizationMutationScope(opts?.serverId);
            await writeSessionOrganizationWorkspaceDisplay({ scope, workspaceKey, patch: { color } });
        });
    }, [getAvailableOrganizationMutationScope, runOrganizationMutation]);
    const setSessionAppearance = React.useCallback((sessionId: string, color: SessionAppearanceColor | null,
        opts?: Readonly<{ serverId?: string | null }>) => {
        runOrganizationMutation(async () => {
            const scope = await getAvailableOrganizationMutationScope(opts?.serverId);
            await writeSessionOrganizationAppearance({ scope, sessionId, color });
        });
    }, [getAvailableOrganizationMutationScope, runOrganizationMutation]);
    // Structural admission for every contextual search result. The per-Home paging
    // owner's applied addresses (or the canonical ordinary membership when no paging
    // owner is mounted) decide what belongs to the current corpus; the row cache only
    // resolves an admitted address into a row.
    const ordinarySessionListMembershipByServerId = useOrdinarySessionListMembershipByServerId();
    // One exact-Home currentness fact for rows and every secondary surface. A mounted query
    // controller is the authority for the Homes it applies; the ordinary list lifecycle owns the
    // rest. Rows never time their own staleness (Lane 07.4 §2).
    const observedHomes = useSessionListHomeObservations(
        renderPaneState.query?.active === true ? renderPaneState.query.statesByServerId : undefined,
    );
    // Rows redraw on `extraData` identity, so they receive a Home's observation only when what it
    // presents changes; a current Home's success clock advances on every refetch.
    const presentedHomeObservationsRef = React.useRef(observedHomes);
    const homeObservations = React.useMemo(() => {
        presentedHomeObservationsRef.current = retainPresentedSessionHomeObservations(presentedHomeObservationsRef.current, observedHomes);
        return presentedHomeObservationsRef.current;
    }, [observedHomes]);
    const searchCorpus = useStableSessionListSearchCorpus(React.useMemo(() => resolveSessionListSearchCorpus(
        renderPaneState.query?.active === true
            ? {
                query: {
                    homes: filterController.queryHomes,
                    statesByServerId: renderPaneState.query.statesByServerId,
                },
            }
            : {
                ordinary: {
                    serverIds: filterController.homeOptions.map((home) => home.serverId),
                    membershipByServerId: ordinarySessionListMembershipByServerId,
                },
            },
    ), [
        filterController.homeOptions,
        filterController.queryHomes,
        ordinarySessionListMembershipByServerId,
        renderPaneState.query,
    ]));
    // A drag produces one merged order map for the whole selected corpus. Each Home owns
    // and persists only its own items, resolved from published addresses rather than from the
    // current viewport, so an offscreen row keeps its place and no Home is asked to store
    // another Home's Session, folder or workspace ordering.
    const orderItemAddressByItemKey = React.useMemo(() => completeSessionOrganizationOrderItemAddresses({
        orderItemAddressByItemKey: organizationListViewState.orderItemAddressByItemKey,
        memberHomes: searchCorpus.homes,
    }), [organizationListViewState.orderItemAddressByItemKey, searchCorpus]);
    const { setSessionListGroupOrderV1, setSessionWorkspaceOrderV1 } = useSessionListOrganizationWriters({
        orderItemAddressByItemKey,
    });
    // The transcript provider request is bound to one exact Home. Passing the admitted
    // ids lets the canonical adapter filter before limiting, and an unselected Home
    // resolves to an explicit empty eligibility rather than an unrestricted search.
    const transcriptEligibleSessionIds = React.useMemo(
        () => readSessionListSearchCorpusSessionIdsForHome(searchCorpus, memorySearchContext.serverId),
        [memorySearchContext.serverId, searchCorpus],
    );
    const memorySearch = useSessionListMemorySearchAugmentationForContext(
        {
            searchQuery,
            enabled: surfaceOwnership.dataActive,
            eligibleSessionIds: transcriptEligibleSessionIds,
        },
        memorySearchContext,
    );
    // A hit that arrived under an earlier corpus is never promoted by identity alone:
    // accessible-by-ID is not membership, so admission is re-checked against the
    // current structural corpus every render.
    const activeMemoryMatchedSessionTargets = React.useMemo(() => {
        const query = searchQuery.trim();
        if (
            !query
            || memorySearch.lastSuccessfulQuery !== query
            || memorySearch.lastSuccessfulScopeKey !== memorySearch.activeScopeKey
        ) {
            return EMPTY_MEMORY_MATCHED_SESSION_TARGETS;
        }
        const targets = memorySearch.memoryMatchedSessionTargets;
        const admitted = targets.filter((target) => searchCorpus.sessionKeys.has(target.sessionKey));
        if (admitted.length === 0) return EMPTY_MEMORY_MATCHED_SESSION_TARGETS;
        return admitted.length === targets.length ? targets : admitted;
    }, [
        memorySearch.activeScopeKey,
        memorySearch.lastSuccessfulQuery,
        memorySearch.lastSuccessfulScopeKey,
        memorySearch.memoryMatchedSessionTargets,
        searchCorpus,
        searchQuery,
    ]);
    const hasTranscriptMatches = activeMemoryMatchedSessionTargets.length > 0;
    const transcriptSearchHomeLabel = React.useMemo(() => {
        const serverId = memorySearchContext.serverId.trim();
        if (!serverId || !hasTranscriptMatches) return undefined;
        // The Home facet's canonical label ("This Home", or the Home's name): never its raw address or id.
        const homeLabel = filterController.homeOptions.find((home) => home.serverId === serverId)?.label
            ?? resolveHomeDisplayLabel(null, serverId);
        return `${t('sessionsList.searchMatchTranscript')} · ${homeLabel}`;
    }, [filterController.homeOptions, hasTranscriptMatches, memorySearchContext.serverId]);
    const activeMemoryMatchedSessionKeys = React.useMemo(() => {
        if (activeMemoryMatchedSessionTargets.length === 0) return EMPTY_MEMORY_MATCHED_SESSION_KEYS;
        return new Set(activeMemoryMatchedSessionTargets.map((target) => target.sessionKey));
    }, [activeMemoryMatchedSessionTargets]);
    const searchOrganization = React.useMemo(() => ({
        sessionTags: normalizedShellState.sessionTags,
        workspaceRefs: normalizedShellState.workspaceRefs,
        workspacePathDisplayModeV1,
    }), [
        normalizedShellState.sessionTags,
        normalizedShellState.workspaceRefs,
        workspacePathDisplayModeV1,
    ]);
    // Rows are read only to search them: follow the search corpus's Homes while a query is active, and
    // nothing otherwise, so a session row write does not re-render the list when no one is searching.
    const searchingRows = searchQuery.trim().length > 0;
    const searchRowServerIds = React.useMemo(
        () => (searchingRows ? searchCorpus.homes.map((home) => home.serverId) : NO_SEARCH_ROW_SERVER_IDS),
        [searchCorpus.homes, searchingRows],
    );
    const sessionListRowsByServerId = useSessionListRowsByServerId(searchRowServerIds);
    // Structural membership admits; the canonical row cache only resolves an admitted
    // address. Enumerating the cache itself would readmit rows that satisfied an older
    // query, another Home's corpus, or another storage/scope/audience/tag selection.
    const inventorySessionItems = React.useMemo<ReadonlyArray<Extract<SessionListIndexItem, { type: 'session' }>>>(() => {
        if (searchQuery.trim().length === 0) return [];
        const items: Array<Extract<SessionListIndexItem, { type: 'session' }>> = [];
        for (const home of searchCorpus.homes) {
            const rows = readSessionListRowsForServerId(sessionListRowsByServerId, home.serverId);
            if (!rows) continue;
            for (const sessionId of home.sessionIds) {
                const session = rows[sessionId];
                if (!session) continue;
                items.push({
                    type: 'session',
                    sessionId: session.id,
                    serverId: home.serverId,
                    archivedAt: session.archivedAt ?? null,
                });
            }
        }
        return items;
    }, [searchCorpus, searchQuery, sessionListRowsByServerId]);
    const searchItems = React.useMemo(() => inventorySessionItems.length > 0
        ? [...inventorySessionItems, ...(renderPaneState.visibleSessionListIndex ?? []).filter((item) => item.type === 'workflow_run')]
        : renderPaneState.visibleSessionListIndex ?? [], [inventorySessionItems, renderPaneState.visibleSessionListIndex]);
    const {
        searchableTextBySessionKey,
        primarySearchableTextBySessionKey,
        searchableTextByWorkflowRunKey,
    } = useSessionListSearchTextByKey(
        searchItems,
        searchQuery.trim().length > 0,
        searchOrganization,
        renderPaneState,
    );
    const inventoryMetadataMatchedSessionTargets = React.useMemo<ReadonlyArray<SessionListSearchOutsideMatch>>(() => {
        if (inventorySessionItems.length === 0) return [];
        return resolveSessionListMetadataSearchTargets({
            inventoryItems: inventorySessionItems,
            filters: {
                searchQuery,
                selectedTagIds: locallyFilteredTagIds,
                sessionTagIdsBySessionKey,
                searchableTextBySessionKey,
                primarySearchableTextBySessionKey,
            },
        });
    }, [
        inventorySessionItems,
        locallyFilteredTagIds,
        primarySearchableTextBySessionKey,
        searchQuery,
        searchableTextBySessionKey,
        sessionTagIdsBySessionKey,
    ]);
    // Metadata bands lead, transcript-only matches retain provider order, and a
    // duplicate exact identity becomes one ordinary Session row with all reasons.
    const activeContextualSearchTargets = React.useMemo(() => {
        const merged = new Map<string, SessionListSearchOutsideMatch>();
        for (const target of [...inventoryMetadataMatchedSessionTargets, ...activeMemoryMatchedSessionTargets]) {
            const previous = merged.get(target.sessionKey);
            if (!previous) {
                merged.set(target.sessionKey, target);
                continue;
            }
            const reasons: SessionListContextualSearchReason[] = [
                ...new Set([...previous.reasons, ...target.reasons]),
            ];
            merged.set(target.sessionKey, {
                ...previous,
                reasons,
                sourceMachineId: previous.sourceMachineId ?? target.sourceMachineId,
            });
        }
        return [...merged.values()];
    }, [activeMemoryMatchedSessionTargets, inventoryMetadataMatchedSessionTargets]);
    // The render/materialization owner compares exact targets with the current
    // filtered view, retaining local rows and grouping every absent match after it.
    const searchOtherMatches = React.useMemo(() => {
        if (activeContextualSearchTargets.length === 0) return null;
        return {
            matches: activeContextualSearchTargets,
            inThisViewTitle: t('sessionsList.searchGroupInThisView'),
            otherMatchesTitle: t('sessionsList.searchGroupOtherMatches'),
            resolveSessionRow: (serverId: string | null, sessionId: string) => readSessionListRowForServerId(sessionListRowsByServerId, serverId, sessionId),
            resolveRunOriginSession: (serverId: string, runId: string) => {
                const window = renderPaneState.addressedWorkflowRunWindows?.get(normalizeCredentialScopeServerId(serverId))
                    ?? (areServerProfileIdentifiersEquivalent(serverId, renderPaneState.workflowRunWindow?.serverId)
                        ? renderPaneState.workflowRunWindow : undefined);
                const summary = window?.rows.find(row => row.id === runId)?.summary;
                return resolveWorkflowRunParentSessionId(summary);
            },
        };
    }, [activeContextualSearchTargets, renderPaneState.addressedWorkflowRunWindows, renderPaneState.workflowRunWindow, sessionListRowsByServerId]);
    const searchTrailingAccessory = React.useMemo(() => {
        const queryLength = searchQuery.trim().length;
        const transcriptLoading = memorySearch.isSearchingMemory
            && queryLength >= SESSION_LIST_MEMORY_SEARCH_MIN_QUERY_LENGTH;
        if (!transcriptLoading) return undefined;
        return (
            <ActivitySpinner
                testID="session-list-memory-search-loading-indicator"
                size={14}
            />
        );
    }, [memorySearch.isSearchingMemory, searchQuery]);
    const searchStatus = React.useMemo(() => {
        if (
            searchQuery.trim().length < SESSION_LIST_MEMORY_SEARCH_MIN_QUERY_LENGTH
            || !memorySearch.memorySearchUnavailableReason
        ) {
            return undefined;
        }
        return {
            message: transcriptSearchUnavailableHint(memorySearch.memorySearchUnavailableReason),
        };
    }, [
        memorySearch.memorySearchUnavailableReason,
        searchQuery,
    ]);
    const headerFilters = React.useMemo(() => ({
        searchQuery,
        selectedTagIds: locallyFilteredTagIds,
        sessionTagIdsBySessionKey,
        searchableTextBySessionKey,
        searchableTextByWorkflowRunKey,
        primarySearchableTextBySessionKey,
        memoryMatchedSessionKeys: activeMemoryMatchedSessionKeys,
    }), [
        activeMemoryMatchedSessionKeys,
        locallyFilteredTagIds,
        primarySearchableTextBySessionKey,
        searchQuery,
        searchableTextBySessionKey,
        searchableTextByWorkflowRunKey,
        sessionTagIdsBySessionKey,
    ]);
    const universalSearchAccountId = memorySearchContext.accountBinding?.accountId
        ?? (filterController.viewContext.kind === 'global' && draftScope?.serverId === transcriptSearchServerId
            ? draftScope.accountId
            : null);
    const universalSearchScope = React.useMemo(() => (
        universalSearchAccountId && transcriptSearchServerId
            ? {
                accountId: universalSearchAccountId,
                serverId: transcriptSearchServerId,
                sessionId: null,
                machineId: null,
                rootPath: null,
            }
            : undefined
    ), [transcriptSearchServerId, universalSearchAccountId]);
    const {
        handleOpenProject,
        handleCreateSessionFromWorkspaceScope,
        handleOpenArchivedSessions,
        handleOpenUniversalSearch,
    } = useSessionListNavigationActions(universalSearchScope);

    const selectedSession = useSessionCanvasSelection({
        selectable: shellFlags.selectable,
        pathname: effectivePathname,
    });
    const selectedSessionId = selectedSession?.sessionId ?? null;
    const selectedSessionServerId = selectedSession?.serverId ?? null;
    const sessionSurfaceVisibility = useSessionSurfaceVisibilitySnapshot();
    const focusedSessionId = sessionSurfaceVisibility.focusedSessionId;
    const focusedSessionAddress = useFocusedSessionAddress();
    const statusDemandViewportId = React.useId();
    const activeMruSessionId = React.useMemo(() => resolveSelectedSessionIdForList({
        selectable: true,
        pathname: effectivePathname,
        focusedSessionId,
    }), [effectivePathname, focusedSessionId]);
    // The list publishes viewability into this owner, not into this pane's state: only the rows and the
    // demand leaf read it, so a scroll step does not re-render the list owner.
    const rowViewportOwner = useSessionListRowViewport();
    const rowViewport = rowViewportOwner.viewport;
    const surfaceDataActiveRef = React.useRef(surfaceOwnership.dataActive);
    surfaceDataActiveRef.current = surfaceOwnership.dataActive;
    const indexPrioritySessionRowKeysRaw = React.useMemo(() => buildSessionListRowStorePriorityKeys(
        renderPaneState.visibleSessionListIndex ?? [],
        { selectedSessionId, selectedSessionServerId },
    ), [selectedSessionId, selectedSessionServerId, renderPaneState.visibleSessionListIndex]);
    const runtimePrioritySessionRowKeysRaw = useSessionListRuntimePriorityRowKeysForItems(
        renderPaneState.visibleSessionListIndex,
        { enabled: surfaceOwnership.dataActive },
    );
    const prioritySessionRowKeysRaw = React.useMemo(() => mergeSessionListRowStoreKeySets(
        indexPrioritySessionRowKeysRaw,
        runtimePrioritySessionRowKeysRaw,
    ), [indexPrioritySessionRowKeysRaw, runtimePrioritySessionRowKeysRaw]);
    const prioritySessionRowKeys = useStableSessionListRowStoreKeySet(prioritySessionRowKeysRaw);
    // Deferred rows read their own content and viewport membership. The pane-level reachability read
    // covers every listed row while the surface is data-active (rows without a cached renderable were
    // always included, and deferred rows never fill that cache), so it does not follow the viewport.
    const paneRowSubscriptionKeys = surfaceOwnership.dataActive ? null : EMPTY_VIEWABLE_SESSION_ROW_KEYS;

    const renderModels = useSessionListRenderModels({
        workspaceColorsByServerId: organizationListViewState.workspaceColorsByServerId,
        projectOrganizations,
        projectHomeCredentialStates: projectGroupingActive && filterController.viewContext.kind === 'global'
            ? filterController.homeCredentialStates : undefined,
        activeProjectScope: draftScope,
        paneState: renderPaneState,
        collapsedGroupKeys: normalizedShellState.collapsedGroupKeys,
        workspaceLabels: normalizedShellState.workspaceLabels,
        workspaceRefs: normalizedShellState.workspaceRefs,
        workspaceRefsServerId: activeOrganizationServerId,
        legacyWorkspaceLabelDisplayStatesByKey: organizationListViewState.labelDisplayStatesByKey,
        workspacePathDisplayModeV1,
        pinnedKeySet: orderingPersistenceState.pinnedKeySet,
        sessionTags: normalizedShellState.sessionTags,
        headerFilters,
        searchOtherMatches,
        selectedSessionId,
        selectedSessionServerId,
        showServerBadge: shellFlags.showServerBadge,
        showPinnedServerBadge: shellFlags.showPinnedServerBadge,
        attentionStandingEnabled: attentionStanding.actionEnabled,
        attentionStandingPolicy: attentionStanding.policy,
        identityDisplay: sessionListIdentityDisplay === 'agentLogo' || sessionListIdentityDisplay === 'none'
            ? sessionListIdentityDisplay
            : 'avatar',
        activeColorMode: normalizeSessionListActiveColorMode(sessionListActiveColorMode),
        hideInactiveSessions: hideInactiveSessions === true,
        rowSubscriptionKeys: paneRowSubscriptionKeys,
        clocksActive: surfaceOwnership.dataActive,
        rowViewModelMode: 'deferred',
    });

    const visibleSessionNavigationEntries = React.useMemo<VisibleSessionNavigationEntry[]>(
        () => buildVisibleSessionNavigationEntries(renderModels.listItems),
        [renderModels.listItems],
    );
    const filteredNoResultsMessage: TranslationKey | undefined = hasActiveSessionListHeaderFilters(headerFilters) && !renderModels.listItems.some((item) => item.type !== 'header')
        ? SESSION_LIST_FILTERED_NO_RESULTS_MESSAGE_KEY
        : undefined;
    const selectionScopeSessionNavigationEntries = React.useMemo<VisibleSessionNavigationEntry[]>(
        () => buildVisibleSessionNavigationEntries(renderModels.selectionScopeListItems),
        [renderModels.selectionScopeListItems],
    );
    const filterResult = renderModels.filterResult;
    // The filter editor is the only host of `Hide inactive sessions`, Source, Homes
    // and Tags, so it stays mounted for every corpus. Each section is individually
    // availability-gated inside the editor model, and the control's own
    // `legacy_owner_or_direct` label already names a corpus with no semantic query.
    // The strip's space tabs reach the list's drag owner (created below) only while a Session is carried.
    const spaceDropRef = React.useRef<SessionSpaceDrop | null>(null);
    const spaceChrome = useSessionListSpaceChrome({
        controller: filterController,
        organizationProjectionsByServerId: sessionListPaneState.organizationProjectionsByServerId ?? EMPTY_ORGANIZATION_PROJECTIONS,
        spaceDropRef,
        filterResult,
        availableKinds: sessionListPaneState.availableKinds,
        conditionValueCounts: sessionListPaneState.conditionValueCounts,
        onConditionValueCountRequest: sessionListPaneState.onConditionValueCountRequest,
        onOpenArchived: filterController.corpusStorage === 'active' ? handleOpenArchivedSessions : undefined,
    });
    const filterControl = React.useMemo(() => (
        <SessionListFilterControl
            spaceChrome={spaceChrome}
            controller={filterController}
            keyboardEnabled={surfaceOwnership.interactive}
            filterResult={filterResult}
        />
    ), [
        spaceChrome,
        filterController,
        filterResult,
        surfaceOwnership.interactive,
    ]);
    const showMissingHomesNotice = filterController.fixedShow !== 'runs'
        && filterController.activeSpace !== null && filterController.savedSpaceHasUnavailableHomes
        && !hasSessionListHomeSelectionGap(sessionListPaneState.queryPresentation);
    const searchChrome = React.useMemo(() => ({
        rowLayout,
        filterControl,
        subject: filterController.filters.show,
        spacesStrip: spaceChrome.strip,
        spaceNotice: showMissingHomesNotice ? <SessionListMissingHomesNotice onEdit={spaceChrome.openEdit} /> : null,
        spaceSwipe: spaceChrome.spaceSwipe,
        filterTokens: spaceChrome.filterTokens,
        overlays: spaceChrome.overlays,
        anchorRef: spaceChrome.anchorRef,
        filterButton: {
            open: spaceChrome.filterOpen,
            onOpen: () => spaceChrome.setFilterOpen(true),
            menu: spaceChrome.filterMenu,
        },
        searchQuery,
        searchScopeLabel: transcriptSearchHomeLabel,
        organizationServerId: transcriptSearchServerId,
        searchStatus,
        searchTrailingAccessory,
        onSearchQueryChange: setSearchQuery,
        // A Team-context escalation must never fall through to Universal Search's
        // ambient (globally focused Home) scope while its exact credential-backed
        // Account binding is still resolving. Keep the action unavailable until
        // the qualified Team Home/Account seed exists.
        onSearchEverything: filterController.viewContext.kind === 'global' || universalSearchScope
            ? handleOpenUniversalSearch
            : undefined,
    }), [
        rowLayout,
        filterControl,
        spaceChrome,
        showMissingHomesNotice,
        filterController.fixedShow,
        filterController.filters.show,
        filterController.viewContext.kind,
        handleOpenUniversalSearch,
        searchQuery,
        transcriptSearchHomeLabel,
        transcriptSearchServerId,
        universalSearchScope,
        searchStatus,
        searchTrailingAccessory,
        setSearchQuery,
    ]);
    const knownSessionEntries = visibleSessionNavigationEntries;
    // Row-level pin/tag writes resolve their exact Home through the same published addresses the
    // order writes use, so one Session key never means two different Homes on two surfaces.
    const resolveOrganizationTargetForSessionKey = React.useCallback((sessionKey: string): Readonly<{ serverId: string; sessionId: string }> | null => {
        const address = orderItemAddressByItemKey[sessionKey];
        return address?.itemKind === 'session'
            ? { serverId: address.serverId, sessionId: address.sessionId }
            : null;
    }, [orderItemAddressByItemKey]);
    const setSessionPinForSessionKey = React.useCallback((sessionKey: string, pinned: boolean) => {
        runOrganizationMutation(async () => {
            const target = resolveOrganizationTargetForSessionKey(sessionKey);
            if (!target) throw new HappyError(t('errors.unknownError'), false, { code: 'session_organization_target_unavailable' });
            const result = await sessionOrganizationActions.setPin(target.sessionId, pinned, { serverId: target.serverId });
            if (!result.ok) throw new HappyError(result.error, false, { code: result.errorCode });
        });
    }, [resolveOrganizationTargetForSessionKey, runOrganizationMutation]);
    const setSessionTagsForSessionKey = React.useCallback((sessionKey: string, tags: readonly string[], mode: SessionTagLabelMode) => {
        runOrganizationMutation(async () => {
            const target = resolveOrganizationTargetForSessionKey(sessionKey);
            if (!target) throw new HappyError(t('errors.unknownError'), false, { code: 'session_organization_target_unavailable' });
            const scope = await getAvailableOrganizationMutationScope(target.serverId);
            requireSingleSessionOrganizationResult(await writeSessionOrganizationTagLabels({
                scope,
                sessionIds: [target.sessionId],
                tags,
                mode,
            }));
        });
    }, [getAvailableOrganizationMutationScope, resolveOrganizationTargetForSessionKey, runOrganizationMutation]);

    const activeSessionKey = React.useMemo(() => {
        if (!activeMruSessionId) return null;
        return findVisibleSessionNavigationEntryByScope(
            visibleSessionNavigationEntries,
            activeMruSessionId,
            focusedSessionAddress?.sessionId === activeMruSessionId
                ? focusedSessionAddress.serverId
                : null,
        )?.sessionKey ?? null;
    }, [activeMruSessionId, focusedSessionAddress, visibleSessionNavigationEntries]);

    const visibleCursorOccurrenceKeyRef = React.useRef<string | null>(null);
    const mruCursorSessionKeyRef = React.useRef<string | null>(null);
    const sessionListKeyboardFocusedRef = React.useRef(false);
    const [sessionListKeyboardFocused, setSessionListKeyboardFocused] = React.useState(false);
    const visibleSessionSelectionRows = React.useMemo(
        () => readSessionListSelectionRowsFromVisibleEntries(visibleSessionNavigationEntries),
        [visibleSessionNavigationEntries],
    );
    const visibleSessionSelectionKeys = visibleSessionSelectionRows.visibleOrderedKeys;
    const selectionScopeSelectionKeys = React.useMemo(
        () => readSessionListSelectionKeysFromVisibleEntries(selectionScopeSessionNavigationEntries),
        [selectionScopeSessionNavigationEntries],
    );
    const sessionListSelectionScopeKey = React.useMemo(() => buildSessionListSelectionScopeKeyForView({
        filters: filterController.filters,
        eligibility: {
            eligibleHomeServerIds: filterController.homeOptions.map((home) => home.serverId),
            // The filter lifetime owner removes these only after their canonical
            // producers prove deletion. Until then a retained qualified value is
            // eligible even while its catalog is loading or its Home is offline.
            eligibleAudiences: [...filterController.filters.audiences.include, ...filterController.filters.audiences.exclude],
            eligibleTagIds: [...filterController.filters.tagIds.include, ...filterController.filters.tagIds.exclude],
        },
        storageKind,
        includeInactive: filterController.includeInactive,
    }), [
        filterController.filters,
        filterController.homeOptions,
        filterController.includeInactive,
        storageKind,
    ]);
    const sessionListSelectionStore = useSessionListSelectionController({
        scopeKey: sessionListSelectionScopeKey,
        visibleOrderedKeys: visibleSessionSelectionKeys,
        entityKeysByOccurrenceKey: visibleSessionSelectionRows.entityKeysByOccurrenceKey,
        eligibleKeys: selectionScopeSelectionKeys,
        enabled: surfaceOwnership.interactive,
    });
    const sessionListSelectionSnapshot = React.useSyncExternalStore(
        sessionListSelectionStore.subscribe,
        sessionListSelectionStore.getSnapshot,
        sessionListSelectionStore.getSnapshot,
    );
    React.useEffect(() => {
        visibleCursorOccurrenceKeyRef.current = sessionListSelectionSnapshot.focusedKey;
    }, [sessionListSelectionSnapshot.focusedKey]);
    const previousSelectionCountRef = React.useRef(sessionListSelectionSnapshot.count);
    React.useEffect(() => {
        if (!sessionListSelectionSnapshot.isSelectionMode) {
            previousSelectionCountRef.current = sessionListSelectionSnapshot.count;
            return;
        }
        if (previousSelectionCountRef.current === sessionListSelectionSnapshot.count) return;
        previousSelectionCountRef.current = sessionListSelectionSnapshot.count;
        sessionListA11y.announceSelectionCount({ count: sessionListSelectionSnapshot.count });
    }, [sessionListA11y, sessionListSelectionSnapshot.count, sessionListSelectionSnapshot.isSelectionMode]);
    useEscapeLayer({
        enabled: sessionListSelectionSnapshot.isSelectionMode,
        priority: ESCAPE_LAYER_PRIORITIES.sessionListSelection,
        onEscape: () => {
            sessionListSelectionStore.exit();
            return true;
        },
    });
    React.useEffect(() => {
        if (!surfaceOwnership.dataActive) return;
        if (!activeSessionKey) return;
        mruCursorSessionKeyRef.current = null;
    }, [activeSessionKey, surfaceOwnership.dataActive]);

    const navigateToSessionTarget = React.useCallback((target: VisibleSessionNavigationEntry | null) => {
        if (!target) return;
        attentionInteraction?.releaseKeyboard();
        void navigateToSession(target.sessionId, target.serverId ? { serverId: target.serverId } : undefined);
    }, [attentionInteraction, navigateToSession]);
    const virtualizedListRef = React.useRef<VirtualizedListRef | null>(null);
    const resolveSelectionKeyboardCurrentKey = React.useCallback(() => {
        const snapshot = sessionListSelectionStore.getSnapshot();
        return snapshot.focusedKey
            ?? snapshot.anchorKey
            ?? visibleSessionNavigationEntries.find((entry) => entry.sessionKey === activeSessionKey)?.occurrenceKey
            ?? visibleSessionSelectionKeys[0]
            ?? null;
    }, [activeSessionKey, sessionListSelectionStore, visibleSessionNavigationEntries, visibleSessionSelectionKeys]);
    const handleSessionSelectionToggleFocused = React.useCallback(() => {
        const currentKey = resolveSelectionKeyboardCurrentKey();
        if (!currentKey) return;
        attentionInteraction?.zoneProps.onKeyDownCapture({ key: ' ' });
        sessionListSelectionStore.toggle(currentKey);
    }, [attentionInteraction, resolveSelectionKeyboardCurrentKey, sessionListSelectionStore]);
    const handleSessionSelectionExtend = React.useCallback((direction: 'previous' | 'next') => {
        const snapshot = sessionListSelectionStore.getSnapshot();
        const currentKey = resolveSelectionKeyboardCurrentKey();
        if (!currentKey) return;
        const intent = resolveHappierListMultiSelectionKeyboardIntent({
            key: direction === 'previous' ? 'ArrowUp' : 'ArrowDown',
            shiftKey: true, ctrlKey: false, metaKey: false, platform: 'web', rtl: false,
            entries: visibleSessionSelectionKeys.map(() => ({ disabled: false })),
            currentIndex: visibleSessionSelectionKeys.indexOf(currentKey),
        });
        const targetKey = intent?.kind === 'extendRange' ? visibleSessionSelectionKeys[intent.toIndex] : null;
        if (!targetKey) return;
        attentionInteraction?.zoneProps.onKeyDownCapture({ key: 'ArrowDown' });
        if (snapshot.selectedKeys.size === 0 || snapshot.anchorKey == null) {
            sessionListSelectionStore.replaceWith(currentKey);
        }
        sessionListSelectionStore.selectRange(targetKey);
    }, [attentionInteraction, resolveSelectionKeyboardCurrentKey, sessionListSelectionStore, visibleSessionSelectionKeys]);
    const treeViewportRef = React.useRef<TreeDropMeasurableRef | null>(null);
    const scrollToTreeOffset = React.useCallback((offsetY: number) => {
        virtualizedListRef.current?.scrollToOffset?.({ offset: offsetY, animated: false });
    }, []);
    const scrollToRetainedOffset = React.useCallback((params: { offset: number; animated?: boolean }) => {
        virtualizedListRef.current?.scrollToOffset?.(params);
    }, []);
    const scrollToRetainedIndex = React.useCallback((params: {
        index: number;
        animated?: boolean;
        viewOffset?: number;
        viewPosition?: number;
    }) => {
        void virtualizedListRef.current?.scrollToIndex(params);
    }, []);
    const selectedSessionListItems = React.useMemo(() => {
        if (!sessionListSelectionSnapshot.isSelectionMode || sessionListSelectionSnapshot.selectedKeys.size === 0) {
            return [] as Array<Extract<SessionListIndexItem, { type: 'session' }>>;
        }
        return renderModels.selectionScopeListItems.filter((item): item is Extract<SessionListIndexItem, { type: 'session' }> => (
            item.type === 'session'
            && sessionListSelectionSnapshot.selectedKeys.has(buildServerScopedSessionKey(item.sessionId, item.serverId, item.keyParts))
        ));
    }, [
        renderModels.selectionScopeListItems,
        sessionListSelectionSnapshot.isSelectionMode,
        sessionListSelectionSnapshot.selectedKeys,
    ]);
    const rowInteractions = useSessionListRowInteractions({
        selectedSessions: selectedSessionListItems,
        onKeyboardDrop: ({ label, effect, applied }) => {
            void sessionListA11y.announceStagedDropAfterCommit(applied, { label, effect });
        },
        presentationScopeKey: JSON.stringify([
            filterController.retentionScopeKey,
            filterController.viewContextKey,
            filterController.selectedSpaceId,
            filterController.corpusStorage,
            filterController.filters,
        ]),
        folderActionsEnabled: Boolean(folderActionsEnabled),
        isFolderActionsEnabledForServerId,
        sessionSections,
        workspaceRefs: sessionListPaneState.workspaceRefs,
        spaceMembershipSourceSpaceId: filterController.activeSpace?.id,
        spaceMembershipTargets: filterController.spacesEnabled && filterController.spaceSettingsScope
            ? filterController.spaces.map(space => ({ spaceId: space.id, name: space.name,
                spaceSettingsTarget: filterController.spaceSettingsScope!,
                ...(space.membership ? { memberTags: space.membership.tags } : {}) })) : undefined,
        sessionTagIdsBySessionKey: organizationListViewState.sessionTagIdsBySessionKey,
        listItems: renderModels.listItems,
        readProjectTitle: header => renderModels.projectHeaderViewModelState.projectHeaderViewModelByGroupKey.get(header.groupKey ?? '')?.displayTitle,
        currentGroupOrderMap: orderingPersistenceState.currentGroupOrderMap,
        currentWorkspaceOrderMap,
        sessionListLayoutV1: sessionListLayoutChoice,
        manualSessionOrderingEnabled: shellFlags.canReorderSessions,
        setSessionListGroupOrderV1,
        setSessionWorkspaceOrderV1,
        pinnedKeySet: orderingPersistenceState.pinnedKeySet,
        setSessionPinForKey: setSessionPinForSessionKey,
        setSessionTagsForKey: setSessionTagsForSessionKey,
        getDisplayedNodes: () => virtualizedNodesRef.current,
        scrollToOffset: scrollToTreeOffset,
        scrollToIndex: index => scrollToRetainedIndex({ index, animated: true, viewPosition: 0.5 }),
    });
    spaceDropRef.current = rowInteractions.entityDragDrop.spaceDrop;
    const measureVirtualizedNodeViewportOffset = React.useCallback((nodeId: string) => {
        const listRef = virtualizedListRef.current;
        const viewportRef = (listRef?.getNativeScrollRef?.() ?? listRef?.getScrollableNode?.() ?? null) as TreeDropMeasurableRef | null;
        return rowInteractions.measureTreeRowViewportOffset(nodeId, viewportRef);
    }, [rowInteractions]);
    const frozenListProjection = useFrozenSessionListItemsDuringDrag({
        activeSnapshot: rowInteractions.activeDragSnapshot,
        liveViewItems: renderModels.listItems,
    });
    const renderedListItems = frozenListProjection.viewItems;
    const presentedSelection = useSessionListPresentedSelection(selectedSession, renderedListItems, renderModels.selectionScopeListItems);
    const olderRowCandidates = options.projectOlderRows === true && surfaceOwnership.dataActive && searchQuery.trim() === ''
        ? renderedListItems : null;
    // Screen intrinsic older-row eligibility incrementally via the store's canonical
    // sessionListRenderableDelta so heartbeats on active sessions do O(1) work and
    // never re-render the list root when no row's older-eligibility fact changes.
    const {
        snapshot: olderRowIntrinsicScreening,
        readCurrentRow: readOlderRowRenderable,
    } = useSessionListRowProjectionForItems(olderRowCandidates, OLDER_SESSION_INTRINSIC_PROJECTION_OPTIONS);
    const olderRowsInput = React.useMemo(() => {
        if (!olderRowCandidates) return null;
        const nowMs = Date.now();
        if (nowMs < olderRowIntrinsicScreening.earliestFutureEligibilityMs) {
            if (olderRowIntrinsicScreening.eligibleItems.length === 0) return EMPTY_OLDER_ROWS_INPUT;
            return {
                items: olderRowIntrinsicScreening.eligibleItems,
                nowMs,
                readFacts: (item: Extract<SessionListIndexItem, { type: 'session' }>) => {
                    const selected = isSelectedSessionRow(presentedSelection, item)
                        || sessionListSelectionSnapshot.selectedKeys.has(buildServerScopedSessionKey(item.sessionId, item.serverId, item.keyParts));
                    return {
                        settledAt: olderRowIntrinsicScreening.settledAtByNodeId.get(buildSessionListIndexNodeId(item)) ?? null,
                        lastFocusedAt: item.serverId ? readSessionLastFocusedAt(buildServerScopedSessionKey(item.sessionId, item.serverId)) : null,
                        active: false,
                        needsYou: false,
                        selected,
                    };
                },
            };
        }
        return {
            items: olderRowCandidates,
            nowMs,
            readFacts: (item: Extract<SessionListIndexItem, { type: 'session' }>, evalNowMs: number) => {
                const selected = isSelectedSessionRow(presentedSelection, item)
                    || sessionListSelectionSnapshot.selectedKeys.has(buildServerScopedSessionKey(item.sessionId, item.serverId, item.keyParts));
                if (selected || item.groupKind === 'attention') {
                    return { settledAt: null, lastFocusedAt: null, active: false, needsYou: item.groupKind === 'attention', selected };
                }
                const row = readOlderRowRenderable(resolveSessionListRowStoreScopeKey(item));
                if (!row || row.active === true || row.managedSessions?.total) {
                    return { settledAt: null, lastFocusedAt: null, active: row?.active === true, needsYou: false, selected: false };
                }
                const settledAt = readSessionTurnCompletedAt(row);
                if (settledAt === null || !Number.isFinite(settledAt)) {
                    return { settledAt: null, lastFocusedAt: null, active: false, needsYou: false, selected: false };
                }
                const lastFocusedAt = item.serverId ? readSessionLastFocusedAt(buildServerScopedSessionKey(item.sessionId, item.serverId)) : null;
                if (Math.max(settledAt, lastFocusedAt ?? settledAt) + OLDER_SESSION_AGE_MS > evalNowMs) {
                    return { settledAt, lastFocusedAt, active: false, needsYou: false, selected: false };
                }
                const status = readSessionWorkStatusFacts(row, evalNowMs);
                return {
                    settledAt,
                    lastFocusedAt,
                    active: status.awareness.operational.reasons.includes('working')
                        || status.awareness.operational.reasons.includes('background_activity'),
                    needsYou: status.attentionType != null,
                    selected: false,
                };
            },
        };
    }, [olderRowCandidates, olderRowIntrinsicScreening, readOlderRowRenderable, presentedSelection,
        sessionListSelectionSnapshot.selectedKeys, sessionMruOrder]);
    const olderRows = useSessionListOlderRows(attentionInteraction, olderRowsInput, surfaceOwnership.dataActive);
    const [expandedOlderGroups, setExpandedOlderGroups] = React.useState<ReadonlySet<string>>(() => new Set());
    const toggleOlderGroup = React.useCallback((key: string) => {
        setExpandedOlderGroups(current => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }, []);
    const sessionListItemBySelectionKey = React.useMemo(() => {
        const map = new Map<string, Extract<SessionListIndexItem, { type: 'session' }>>();
        for (const item of renderedListItems) {
            if (item.type !== 'session') continue;
            map.set(buildServerScopedSessionKey(item.sessionId, item.serverId, item.keyParts), item);
        }
        return map;
    }, [renderedListItems]);
    // Visible-row demand (content hydration, external status, subscription telemetry) is derived by the
    // `SessionListViewportDemandPublisher` leaf, which reads the viewport and the visible rows' content;
    // deriving it here re-rendered the whole list on every scroll step and every session write.
    const viewportDemand = React.useMemo(() => ({
        viewportOwner: rowViewportOwner,
        viewportId: statusDemandViewportId,
        itemsBySelectionKey: sessionListItemBySelectionKey,
        dataActive: surfaceOwnership.dataActive,
        rowLayout: sessionRowLayout,
        latestMessageEnabled: sessionRowDetails.latestMessage,
        priorityRowKeys: prioritySessionRowKeys,
        totalRows: renderPaneState.summary.sessionCount,
    }), [
        prioritySessionRowKeys,
        renderPaneState.summary.sessionCount,
        rowViewportOwner,
        sessionListItemBySelectionKey,
        statusDemandViewportId,
        surfaceOwnership.dataActive,
        sessionRowLayout,
        sessionRowDetails.latestMessage,
    ]);
    const selectedRowRenderableByKey = useSessionListRowRenderablesForItems(selectedSessionListItems);
    const selectedStopComputers = React.useMemo(() => selectedSessionListItems.map(item => {
        const session = selectedRowRenderableByKey.get(resolveSessionListRowStoreScopeKey(item));
        return surfaceOwnership.interactive && session ? readSessionStopComputer(session, item.serverId) : null;
    }), [selectedRowRenderableByKey, selectedSessionListItems, surfaceOwnership.interactive]);
    const selectedTemporaryComputerAccess = useSessionStopComputers(selectedStopComputers);
    const sessionListSelectionTargetsByKey = React.useMemo(() => {
        if (selectedSessionListItems.length === 0) return new Map<string, SessionBulkActionTarget>();
        const targets = new Map<string, SessionBulkActionTarget>();
        for (const [index, item] of selectedSessionListItems.entries()) {
            const rowKey = resolveSessionListRowStoreScopeKey(item);
            const session = selectedRowRenderableByKey.get(rowKey);
            if (!session) continue;
            const target = buildSessionBulkActionTargetFromSessionItem({
                item,
                session,
                currentUserId,
                pinnedKeySet: orderingPersistenceState.pinnedKeySet,
                sessionTags: normalizedShellState.sessionTags,
                foldersFeatureEnabled: isFolderActionsEnabledForServerId(item.serverId),
                attentionStandingEnabled: attentionStanding.actionEnabled,
                attentionStandingPolicy: attentionStanding.policy,
                hasTemporaryComputerAccess: selectedTemporaryComputerAccess[index] === true,
            });
            if (target) targets.set(target.key, target);
        }
        return targets;
    }, [
        attentionStanding.actionEnabled,
        attentionStanding.policy,
        currentUserId,
        isFolderActionsEnabledForServerId,
        normalizedShellState.sessionTags,
        orderingPersistenceState.pinnedKeySet,
        selectedRowRenderableByKey,
        selectedSessionListItems,
        selectedTemporaryComputerAccess,
    ]);
    const actionCommands = useSessionListActionCommands({
        focused: surfaceOwnership.interactive && sessionListKeyboardFocused,
        entries: selectionScopeSessionNavigationEntries,
        visibleEntries: visibleSessionNavigationEntries,
        items: renderModels.selectionScopeListItems,
        selection: sessionListSelectionSnapshot,
        currentKey: resolveSelectionKeyboardCurrentKey(),
        currentUserId,
        pinnedKeys: orderingPersistenceState.pinnedKeySet,
        hideInactiveSessions: hideInactiveSessions === true,
        navigate: navigateToSessionTarget,
    });
    const rowLabelSourceByTreeRowId = React.useMemo(() => {
        const labels = new Map<string, string | Extract<SessionListIndexItem, { type: 'session' }>>();
        for (const item of renderedListItems) {
            if (item.type === 'session') {
                labels.set(resolveTreeRowIdForSessionItem(item), item);
                continue;
            }
            if (item.type !== 'header') continue;
            if (item.headerKind === 'folder' && item.folderId) {
                const serverId = item.serverId ?? item.workspace?.serverId;
                if (serverId) labels.set(treeRowId.folder(serverId, item.folderId), item.title);
            } else if (item.headerKind === 'project' && (item.groupKey || item.workspaceKey)) {
                labels.set(resolveWorkspaceRootTreeRowId(item), item.title);
            }
        }
        return labels;
    }, [renderedListItems]);
    const readRowLabel = React.useCallback((rowId: string): string | null => {
        const label = rowLabelSourceByTreeRowId.get(rowId);
        if (!label || typeof label === 'string') return label ?? null;
        const state = getStorage().getState();
        const { sessionId, serverId } = label;
        const row = readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId);
        if (!row) return readUnreadSessionName();
        const occurrence = readWorkflowSessionOccurrence(state, {
            sessionId, serverId, origin: row.origin,
            enabled: (label.reportsDepth ?? 0) > 0 && rowViewport.isSubscribed(resolveSessionListRowStoreScopeKey(label))
                && isSessionContentReadable(readSessionContentAvailability(row)),
        });
        return occurrence?.title ?? sessionListDisplayTitle(row, serverId);
    }, [rowLabelSourceByTreeRowId, rowViewport]);

    const resolveDropResultDestinationLabel = React.useCallback((
        result: Parameters<typeof sessionListA11y.announceDropResult>[0]['result'],
    ) => {
        const instruction = result.instruction;
        if (instruction.kind === 'move-to-root') return t('sessionsList.moveToWorkspaceRoot');
        if (instruction.kind === 'nest-into') return readRowLabel(instruction.targetId);
        if (instruction.kind === 'reorder-before' || instruction.kind === 'reorder-after') {
            return readRowLabel(instruction.targetId);
        }
        return null;
    }, [readRowLabel]);

    // Read at activation only: the sheet names the Session by its title, never its id, without a per-row read.
    const renderedListItemsRef = React.useRef(renderedListItems);
    renderedListItemsRef.current = renderedListItems;
    // New section is named in place, where it will land (lab `clsections:custom`); a list that draws no
    // group at all has no such place, so it asks in the shared prompt instead.
    const sectionDraft = useSessionSectionDraft();
    const requestSectionDraft = sectionDraft.request;
    const requestNewSection = React.useCallback(async (
        serverId: string | null,
        create: (name: string) => Promise<boolean>,
        parent?: SessionSectionDraftParent,
    ): Promise<boolean> => {
        // A folder is named under its parent's heading the same way (lab `fFolders-newfold`).
        if (resolveSessionSectionDraftAnchor(renderedListItemsRef.current, {
            serverId, sections: sectionMoveSourcesRef.current?.sections ?? [], parentGroupKey: parent?.groupKey,
        })) return requestSectionDraft(serverId, create, parent);
        return (await createSessionFolderWithPrompt(create, parent ? 'folder' : 'section')) ?? false;
    }, [requestSectionDraft]);
    const findSessionItemForTreeRow = React.useCallback((sourceRowId: string) => {
        const item = renderedListItemsRef.current.find((candidate) => candidate.type === 'session'
            && resolveTreeRowIdForSessionItem(candidate) === sourceRowId);
        return item?.type === 'session' && item.serverId ? item : null;
    }, []);
    // The chosen folder is already known. Submit it to the same admission owner as the picker.
    const moveTreeRowToFolder = React.useCallback((sourceRowId: string, sourceLabel: string, folderId: string | null, destinationLabel: string) => {
        runOrganizationMutation(async () => {
            const serverId = findSessionItemForTreeRow(sourceRowId)?.serverId;
            const outcome = await rowInteractions.moveToFolder(sourceRowId, folderId);
            if (!outcome) return;
            if (outcome.status !== 'applied') {
                if (!ENTITY_DROP_UNCHANGED_CODES.has(outcome.reason.code)) {
                    throw new HappyError(outcome.reason.message, false, { code: outcome.reason.code });
                }
                return;
            }
            if (!serverId) return;
            const folderRowId = folderId === null ? null : treeRowId.folder(serverId, folderId);
            sessionListA11y.announceDropResult({ label: sourceLabel,
                destinationLabel, result: { instruction: folderRowId === null
                    ? { kind: 'move-to-root', containerId: sourceRowId, rootId: sourceRowId, depth: 0 }
                    : { kind: 'nest-into', targetId: folderRowId, containerId: folderRowId, parentId: folderRowId, depth: 0 },
                visual: { kind: 'none' } } });
        });
    }, [findSessionItemForTreeRow, rowInteractions.moveToFolder, runOrganizationMutation, sessionListA11y]);
    const moveTreeRowToWorkspaceRoot = React.useCallback((sourceRowId: string, sourceLabel: string) => {
        moveTreeRowToFolder(sourceRowId, sourceLabel, null, t('sessionsList.moveToWorkspaceRoot'));
    }, [moveTreeRowToFolder]);

    // Read when a row menu opens: the row's Home, section and project, against the list's current sections.
    const sectionMoveSourcesRef = React.useRef<Readonly<{
        sections: readonly SessionSection[];
        projectDisplayByKey: ReadonlyMap<string, ProjectGroupDisplay>;
    }> | null>(null);
    const spaceMembershipMenuSources = filterController.spacesEnabled && filterController.spaceSettingsScope
        ? { spaces: filterController.spaces, target: filterController.spaceSettingsScope } : null;
    const spaceMembershipMenuSourcesRef = React.useRef(spaceMembershipMenuSources);
    spaceMembershipMenuSourcesRef.current = spaceMembershipMenuSources;
    // Open menus retain the displayed catalog's Account; choosing never rereads a later sidebar scope.
    const readSpaceMembershipMenu = React.useCallback((sourceRowId: string, iconColor: string) => {
        const catalog = spaceMembershipMenuSourcesRef.current;
        if (!catalog || !findSessionItemForTreeRow(sourceRowId)) return null;
        return { ...buildSessionSpaceMembershipMenu(catalog.spaces, iconColor), choose: (choice: SessionSpaceMembershipMenuChoice) => {
            runOrganizationMutation(async () => {
                const source = rowInteractions.prepareTreeRowSource(sourceRowId);
                if (!source) return;
                try {
                    await rowInteractions.entityDragDrop.runtime.perform(source.sourceId, rowInteractions.entityDragDrop.targetId,
                        { kind: 'space-membership', ...choice, spaceSettingsTarget: catalog.target }, 'chooser');
                } finally {
                    source.dispose();
                }
            });
        } };
    }, [findSessionItemForTreeRow, rowInteractions.prepareTreeRowSource, rowInteractions.entityDragDrop.runtime,
        rowInteractions.entityDragDrop.targetId, runOrganizationMutation]);
    const readSectionMoveMenuItems = React.useCallback((sourceRowId: string, iconColor: string) => {
        const item = findSessionItemForTreeRow(sourceRowId);
        const sources = sectionMoveSourcesRef.current;
        if (!item?.serverId || !sources) return null;
        return buildSessionSectionMoveMenuItems({
            serverId: item.serverId,
            sections: sources.sections,
            currentSectionIds: [item.folderId ?? null],
            projectTitle: readSessionListProjectDisplay(item, sources.projectDisplayByKey)?.title ?? null,
            project: { projectKey: readSessionListItemProjectKey(item), workspace: item.workspace },
            iconColor,
            canCreate: true,
            showUnavailable: true,
        });
    }, [findSessionItemForTreeRow]);
    const moveTreeRowToSection = React.useCallback((sourceRowId: string, sourceLabel: string, choice: SessionSectionMoveChoice) => {
        if (choice.kind === 'project') {
            moveTreeRowToWorkspaceRoot(sourceRowId, sourceLabel);
            return;
        }
        if (choice.kind === 'section') {
            const section = sectionMoveSourcesRef.current?.sections.find((candidate) => candidate.address.sectionId === choice.sectionId);
            moveTreeRowToFolder(sourceRowId, sourceLabel, choice.sectionId,
                section?.display.status === 'available' ? section.display.value.name : t('common.unavailable'));
            return;
        }
        const item = findSessionItemForTreeRow(sourceRowId);
        if (!item?.serverId) return;
        const serverId = item.serverId;
        // New section… is named in place, then files the row on its own captured Home, as one continuation.
        void requestNewSection(serverId, async (name) => {
            const scope = await getAvailableOrganizationMutationScope(serverId);
            const created = await writeSessionSectionDefinition({ scope, actionId: 'session.folders.create', input: { name } });
            const sectionId = (created as { folder?: { folderId?: unknown } } | null)?.folder?.folderId;
            if (typeof sectionId !== 'string') return false;
            // The section exists now: a failed filing says so once, and Enter never creates it twice.
            runOrganizationMutation(() => writeSessionOrganizationFolderAssignment({ scope, sessionId: item.sessionId, folderId: sectionId }));
            return true;
        });
    }, [findSessionItemForTreeRow, getAvailableOrganizationMutationScope, moveTreeRowToFolder, moveTreeRowToWorkspaceRoot,
        requestNewSection, runOrganizationMutation]);

    const openMoveSheetForTreeRow = React.useCallback(async (sourceRowId: string, sourceLabel: string) => {
        const sources = sectionMoveSourcesRef.current;
        const folderId = readFolderIdFromTreeRowId(sourceRowId);
        const item = folderId ? renderedListItemsRef.current.find(candidate => candidate.type === 'header'
            && candidate.headerKind === 'folder' && candidate.folderId === folderId && candidate.serverId
            && treeRowId.folder(candidate.serverId, folderId) === sourceRowId) : findSessionItemForTreeRow(sourceRowId);
        if (!sources || !item?.serverId || (item.type !== 'session' && item.type !== 'header')) return;
        const { serverId } = item;
        const folder = folderId ? sources.sections.find(candidate => candidate.address.serverId === serverId
            && candidate.address.sectionId === folderId) : null;
        const runtime = rowInteractions.entityDragDrop.runtime;
        const projectKey = readSessionListItemProjectKey(item) ?? folder?.projectKey;
        const folderWorkspace = folder?.project ?? null;
        await openMoveSheet({
            sourceLabel,
            runtime,
            prepareSource: () => rowInteractions.prepareTreeRowSource(sourceRowId),
            folderChoices: {
                serverId, sections: sources.sections,
                targetId: rowInteractions.entityDragDrop.targetId,
                currentSectionIds: [item.type === 'session' ? item.folderId ?? null : folder?.parentId ?? null],
                projectTitle: readSessionListProjectDisplay(item, sources.projectDisplayByKey)?.title ?? null,
                project: { projectKey, workspace: item.type === 'session' ? item.workspace : folderWorkspace,
                    ...(folderWorkspace?.t === 'workspaceRef' ? { workspaceId: folderWorkspace.workspaceRefId } : {}) },
                ...(folderId ? { movingFolderId: folderId } : { showUnavailable: true }),
                canCreate: item.type === 'session',
                ...(item.type === 'session' ? { onCreate: () => moveTreeRowToSection(sourceRowId, sourceLabel, { kind: 'new' }) } : {}),
                readDestination: (entry) => {
                    if (entry.targetId !== rowInteractions.entityDragDrop.targetId) return null;
                    if (item.type === 'session') return readSessionListFolderAssignmentDestination(entry.destination);
                    const scope = runtime.getSnapshot().item?.scope;
                    const intent = scope ? readSessionListDestinationIntent(entry.destination, scope) : null;
                    if (intent?.instructionKind === 'move-to-root') return { folderId: null };
                    const targetId = intent?.instructionKind === 'nest-into' ? intent.targetRowId : null;
                    const parentId = targetId ? readFolderIdFromTreeRowId(targetId) : null;
                    return parentId ? { folderId: parentId } : null;
                },
            },
        });
    }, [findSessionItemForTreeRow, moveTreeRowToSection, openMoveSheet,
        rowInteractions.entityDragDrop.runtime, rowInteractions.entityDragDrop.targetId, rowInteractions.prepareTreeRowSource]);

    const moveTreeRowByKeyboard = React.useCallback((
        sourceRowId: string,
        sourceLabel: string,
        direction: 'up' | 'down',
    ) => {
        const move = rowInteractions.applyKeyboardMove(sourceRowId, direction);
        if (!move) return;
        void sessionListA11y.announceDropResultAfterCommit(move.committed, {
            label: sourceLabel,
            destinationLabel: resolveDropResultDestinationLabel(move.result),
            result: move.result,
        });
    }, [resolveDropResultDestinationLabel, rowInteractions.applyKeyboardMove, sessionListA11y]);
    const [projectHighlight] = React.useState(createSessionListHeaderHighlight);
    const reducedMotion = useReducedMotionPreference();
    const findProjectHeaderIndexForTreeRow = React.useCallback((sourceRowId: string): number => {
        const item = findSessionItemForTreeRow(sourceRowId);
        const workspaceKey = item ? readSessionAppearanceWorkspaceKey(item) : null;
        return workspaceKey === null ? -1 : virtualizedNodesRef.current.findIndex(({ headerItem }) => (
            headerItem?.headerKind === 'project' && headerItem.workspaceKey === workspaceKey));
    }, [findSessionItemForTreeRow]);
    const isProjectListedForTreeRow = (sourceRowId: string) => findProjectHeaderIndexForTreeRow(sourceRowId) >= 0;
    const goToProjectOfTreeRow = (sourceRowId: string) => {
        const index = findProjectHeaderIndexForTreeRow(sourceRowId);
        const groupKey = virtualizedNodesRef.current[index]?.headerItem?.groupKey;
        if (!groupKey) return;
        projectHighlight.show(groupKey);
        void virtualizedListRef.current?.scrollToIndex({ index, animated: !reducedMotion, viewPosition: 0 });
    };
    const getRowMoveActionHandlers = useSessionListRowMoveActionHandlers({
        readRowLabel: rowId => readRowLabel(rowId) ?? readUnreadSessionName(),
        openMoveSheetForTreeRow,
        moveTreeRowToWorkspaceRoot,
        moveTreeRowByKeyboard,
        readSectionMoveMenuItems,
        moveTreeRowToSection,
        readSpaceMembershipMenu,
        isProjectListedForTreeRow,
        goToProjectOfTreeRow,
    });

    useKeyboardShortcutHandlers(React.useMemo(() => (
        surfaceOwnership.interactive
            ? {
                'sessions.row.moveToFolder': () => {
                    const rowId = resolveSessionTreeRowId(activeSessionKey, knownSessionEntries);
                    if (!rowId) return;
                    void openMoveSheetForTreeRow(rowId, readRowLabel(rowId) ?? readUnreadSessionName());
                },
                'sessions.row.moveToWorkspaceRoot': () => {
                    const rowId = resolveSessionTreeRowId(activeSessionKey, knownSessionEntries);
                    if (!rowId) return;
                    moveTreeRowToWorkspaceRoot(rowId, readRowLabel(rowId) ?? readUnreadSessionName());
                },
                'sessions.row.moveUp': () => {
                    const rowId = resolveSessionTreeRowId(activeSessionKey, knownSessionEntries);
                    if (!rowId) return;
                    moveTreeRowByKeyboard(rowId, readRowLabel(rowId) ?? readUnreadSessionName(), 'up');
                },
                'sessions.row.moveDown': () => {
                    const rowId = resolveSessionTreeRowId(activeSessionKey, knownSessionEntries);
                    if (!rowId) return;
                    moveTreeRowByKeyboard(rowId, readRowLabel(rowId) ?? readUnreadSessionName(), 'down');
                },
            }
            : {}
    ), [
        activeSessionKey,
        knownSessionEntries,
        moveTreeRowByKeyboard,
        moveTreeRowToWorkspaceRoot,
        openMoveSheetForTreeRow,
        readRowLabel,
        surfaceOwnership.interactive,
    ]));

    const {
        handleRenameWorkspace,
        handleResetWorkspaceName,
        handleToggleCollapse,
    } = useSessionListWorkspaceHeaderActions({
        projectOrganizations,
        toggleCollapsedGroup,
    });

    // Sections are Account filing on one Home (P5 §4): every definition write goes through the section
    // Actions on the header's captured Home, the same admission agents use; nothing writes a folder tree.
    const sectionByGroupKey = React.useMemo(() => new Map(organizationListViewState.sections.map(section => [
        buildSessionSectionGroupKey(section.address), section,
    ])), [organizationListViewState.sections]);
    // A closed Folder still belongs to the filtered view. Read membership before disclosure.
    const [sectionGroupsWithSessions, sectionGroupsWithRuns] = React.useMemo(() => {
        const sessionGroups = new Set<string>();
        const runGroups = new Set<string>();
        for (const item of renderModels.selectionScopeListItems) {
            if ((item.type !== 'session' && item.type !== 'workflow_run') || item.groupKind !== 'folder'
                || !item.folderId || !item.serverId) continue;
            const groups = item.type === 'session' ? sessionGroups : runGroups;
            groups.add(buildSessionSectionGroupKey({ serverId: item.serverId, sectionId: item.folderId }));
        }
        return [[...sessionGroups].sort().join('\n'), [...runGroups].sort().join('\n')] as const;
    }, [renderModels.selectionScopeListItems]);
    const nextSectionFactsByGroupKey = React.useMemo(() => {
        const sections = organizationListViewState.sections;
        const completeQueryHomeIds = new Set<string>();
        if (sections.length > 0 && renderPaneState.query?.active) {
            for (const home of filterController.pagingHomes ?? []) {
                if (isSessionListQueryHomeCoverageComplete({
                    state: renderPaneState.query.statesByServerId[home.serverId],
                    requestedQueryKey: home.queryKey,
                    query: home.query,
                })) completeQueryHomeIds.add(home.serverId);
            }
        }
        const membership = projectSessionFolderSubtreeMembership(sections,
            organizationListViewState.sectionMemberSessionKeysBySectionKey, {
                groupsWithVisibleMembers: new Set(sectionGroupsWithSessions.split('\n')),
                groupsWithVisibleRuns: new Set(sectionGroupsWithRuns.split('\n')),
                completeMembershipByServerId: organizationListViewState.sectionMembershipCompleteByServerId,
                completeQueryHomeIds,
                queryMemberKeys: searchCorpus.sessionKeys,
            });
        const parentGroupKeys = new Set(sections.flatMap(section => section.parentId
            ? [buildSessionSectionGroupKey({ serverId: section.address.serverId, sectionId: section.parentId })] : []));
        return new Map(sections.map((section) => {
            const groupKey = buildSessionSectionGroupKey(section.address);
            const subtree = membership.get(groupKey);
            const memberCount = readKnownSessionFolderMemberCount(
                organizationListViewState.sectionMembershipCompleteByServerId[section.address.serverId], subtree?.count);
            return [groupKey, {
                icon: section.display.status === 'available' ? section.display.value.icon : null,
                memberCount,
                outsideViewCount: subtree?.outsideViewCount,
                hasVisibleRun: subtree?.hasVisibleRun ?? false,
                hasFolders: parentGroupKeys.has(groupKey),
            }] as const;
        }));
    }, [organizationListViewState.sectionMemberSessionKeysBySectionKey,
        organizationListViewState.sectionMembershipCompleteByServerId, organizationListViewState.sections,
        filterController.pagingHomes, renderPaneState.query?.active, renderPaneState.query?.statesByServerId,
        searchCorpus.sessionKeys, sectionGroupsWithSessions, sectionGroupsWithRuns]);
    // Mounted cells redraw when this map changes: a Session that joins outside every Section leaves it as it was.
    const sectionFactsRef = React.useRef(nextSectionFactsByGroupKey);
    const sectionFactsByGroupKey = reuseEqualEntries(sectionFactsRef.current, nextSectionFactsByGroupKey);
    sectionFactsRef.current = sectionFactsByGroupKey;
    const writeSectionDefinition = React.useCallback((
        serverId: string | null | undefined,
        actionId: Parameters<typeof writeSessionSectionDefinition>[0]['actionId'],
        input: Readonly<Record<string, unknown>>,
    ) => {
        runOrganizationMutation(async () => {
            await writeSessionSectionDefinition({ scope: await getAvailableOrganizationMutationScope(serverId), actionId, input });
        });
    }, [getAvailableOrganizationMutationScope, runOrganizationMutation]);
    const handleCreateSection = React.useCallback(async (serverId?: string | null) => {
        await requestNewSection(serverId ?? null, async (name) => {
            await writeSessionSectionDefinition({
                scope: await getAvailableOrganizationMutationScope(serverId),
                actionId: 'session.folders.create',
                input: { name },
            });
            return true;
        });
    }, [getAvailableOrganizationMutationScope, requestNewSection]);
    const handleAddFolderToWorkspace = React.useCallback(async (item: Extract<SessionListIndexItem, { type: 'header' }>) => {
        const project = item.folderId ? null
            : readSessionListHeaderProjectRef(item) ?? resolveDurableWorkspaceRefForSessionListHeader(item);
        const serverId = item.serverId ?? project?.serverId ?? item.workspace?.serverId;
        if (!serverId || (!project && !item.folderId)) return;
        await requestNewSection(serverId, async (name) => {
            await writeSessionSectionDefinition({ scope: await getAvailableOrganizationMutationScope(serverId),
                actionId: 'session.folders.create', input: item.folderId ? { name, parentId: item.folderId } : { name, project } });
            return true;
        }, item.groupKey ? { groupKey: item.groupKey, level: resolveSessionListTreeLevel(item) + 1 } : undefined);
    }, [getAvailableOrganizationMutationScope, requestNewSection]);

    const router = useRouter();
    const handleCreateSessionInSection = React.useCallback((item: Extract<SessionListIndexItem, { type: 'header' }>) => {
        if (!captureActiveServerAccountScopeLifetime() || !item.folderId) return;
        router.push({ pathname: '/new', params: buildNewSessionInFolderRouteParams({ draftId: randomUUID(), folder: item }) } as never);
    }, [router]);

    const handleRenameSection = React.useCallback(async (item: Extract<SessionListIndexItem, { type: 'header' }>) => {
        const folderId = item.folderId;
        if (!folderId) return;
        await requestSessionSectionName(item.title, resolveSessionListTreeLevel(item) > 0 ? 'folder' : 'section', async (name) => {
            await writeSessionSectionDefinition({
                scope: await getAvailableOrganizationMutationScope(item.serverId),
                actionId: 'session.folders.update',
                input: { folderId, name },
            });
        });
    }, [getAvailableOrganizationMutationScope]);

    const handleChangeSectionIcon = React.useCallback((item: Extract<SessionListIndexItem, { type: 'header' }>, icon: string) => {
        if (!item.folderId) return;
        writeSectionDefinition(item.serverId, 'session.folders.update', { folderId: item.folderId, icon });
    }, [writeSectionDefinition]);

    const handleRemoveSection = React.useCallback(async (item: Extract<SessionListIndexItem, { type: 'header' }>) => {
        if (!item.folderId) return;
        const serverId = item.serverId ?? item.workspace?.serverId;
        const section = serverId ? sectionByGroupKey.get(buildSessionSectionGroupKey({ serverId, sectionId: item.folderId })) : undefined;
        const sessionCount = serverId
            ? readSessionFolderDirectMemberCount(organizationListViewState, { serverId, sectionId: item.folderId })
            : undefined;
        const projectHeader = section?.project ? renderedListItems.find(row => row.type === 'header'
            && row.headerKind === 'project' && row.serverId === serverId
            && (item.projectKey ? row.projectKey?.serverId === item.projectKey.serverId
                && row.projectKey.projectKey === item.projectKey.projectKey
                : row.workspace && item.workspace && compareSessionFolderWorkspaceRefs(row.workspace, item.workspace))) : undefined;
        const projectTitle = projectHeader?.type === 'header' ? projectHeader.title : undefined;
        runOrganizationMutation(async () => {
            const scope = await getAvailableOrganizationMutationScope(serverId);
            await confirmSessionSectionRemoval(item.title, section, organizationListViewState.sections, sessionCount, async () => {
                await writeSessionSectionDefinition({ scope, actionId: 'session.folders.delete', input: { folderId: item.folderId } });
            }, projectTitle);
        });
    }, [getAvailableOrganizationMutationScope, organizationListViewState, renderedListItems, runOrganizationMutation, sectionByGroupKey]);

    const organizationListViewStateRef = React.useRef(organizationListViewState);
    organizationListViewStateRef.current = organizationListViewState;
    // Section headers receive this handler: it stays the same between list renders.
    const archiveSection = React.useCallback(async (item: Extract<SessionListIndexItem, { type: 'header' }>) => {
        const sectionId = item.folderId;
        const serverId = item.serverId ?? item.workspace?.serverId;
        if (!sectionId || !serverId) return;
        const address = { serverId, sectionId };
        const count = sectionFactsByGroupKey.get(buildSessionSectionGroupKey(address))?.memberCount;
        try {
            const scope = await getAvailableOrganizationMutationScope(serverId);
            if (!await confirmSessionFolderArchive(count, { address, viewState: organizationListViewStateRef.current })) return;
            presentSessionSectionArchiveOutcome(await archiveSessionSection({ scope, sectionId }));
        } catch (error) {
            presentSessionFolderWriteFailure(error);
        }
    }, [getAvailableOrganizationMutationScope, sectionFactsByGroupKey]);
    const [, handleArchiveSection] = useHappyAction(archiveSection);

    const sessionFoldersSignature = React.useMemo(
        () => buildSessionFoldersSignature(availableSessionFoldersV1),
        [availableSessionFoldersV1],
    );
    const sessionListBulkActionContext = React.useMemo<SessionBulkActionExecutionContext>(() => ({
        setSessionPins: async ({ pinned, ...group }) => await setSessionPinsForGroup(group, pinned),
        setSessionTagAssignments: async ({ change, ...group }) => await setSessionTagAssignmentsForGroup(group, change),
        setSessionAttentionStandings: async ({ serverId, targets, standing }) => {
            const response = await executeSessionAttentionSetAction({
                sessionIds: targets.map((target) => target.sessionId),
                serverId,
                request: { standing },
            });
            if ('ok' in response) throw new HappyError(response.error, false, { code: response.errorCode });
            return sessionOrganizationEntryOutcomes(response.results);
        },
        hideInactiveSessions: hideInactiveSessions === true,
        foldersFeatureDecision: { state: folderActionsEnabled ? 'enabled' : 'disabled' },
        stopErrorMessage: t('sessionInfo.failedToStopSession'),
        archiveErrorMessage: t('sessionInfo.failedToArchiveSession'),
        stopSession: async (target, stopIntent) => await executeSessionLifecycleAction('session.stop', target.sessionId, {
            serverId: target.serverId ?? null, stopIntent,
        }),
        archiveSession: async (target, archiveOperation) => await executeSessionLifecycleAction('session.archive', target.sessionId, { serverId: target.serverId ?? null, archiveOperation }),
        unarchiveSession: async (target) => await executeSessionLifecycleAction('session.unarchive', target.sessionId, { serverId: target.serverId ?? null }),
        setManualReadState: async (target, readState) => await sessionSetManualReadStateWithServerScope(
            target.sessionId,
            readState,
            { serverId: target.serverId ?? null },
        ),
        stopSessionAndMaybeArchive: async (params) => {
            return await stopSessionAndMaybeArchive({
                address: params.address,
                hideInactiveSessions: params.hideInactiveSessions,
                isPinned: params.isPinned,
                archiveAfterStop: params.archiveAfterStop,
                stopSession: params.stopSession,
                archiveSession: params.archiveSession,
                stopErrorMessage: params.stopErrorMessage,
                archiveErrorMessage: params.archiveErrorMessage,
            });
        },
    }), [
        folderActionsEnabled,
        hideInactiveSessions,
        setSessionPinsForGroup,
        setSessionTagAssignmentsForGroup,
    ]);
    const {
        scopeHintByLegacyWorkspaceKey,
        projectHeaderViewModelByGroupKey,
        projectDisplayByKey,
    } = renderModels.projectHeaderViewModelState;
    sectionMoveSourcesRef.current = { sections: sessionSections, projectDisplayByKey };
    const handleRequestBulkMoveToFolder = React.useCallback(async (targets: readonly SessionBulkActionTarget[]) => {
        if (!folderActionsEnabled || targets.length === 0) return null;
        const selectedItemsByKey = new Map(selectedSessionListItems.map((item) =>
            [buildServerScopedSessionKey(item.sessionId, item.serverId, item.keyParts), item] as const));
        const firstMovableItem = targets
            .filter((target) => target.canMoveToFolder === true)
            .map((target) => selectedItemsByKey.get(target.key) ?? null)
            .find((item): item is Extract<SessionListIndexItem, { type: 'session' }> => Boolean(item && item.serverId
                && resolveSessionListItemOrganizationEligibility(item, { foldersFeatureEnabled: isFolderActionsEnabledForServerId(item.serverId) }).canUseSessionFolders));
        if (!firstMovableItem) return null;
        const destinationServerId = firstMovableItem.serverId;
        if (!destinationServerId) return null;
        // Capture the chosen Home's Account before the picker can await user input. Every
        // child Action retains this scope instead of selecting replacement credentials later.
        const scope = await getAvailableOrganizationMutationScope(destinationServerId);
        const currentFolderIds = targets.flatMap((target) => {
            if (target.canMoveToFolder !== true) return [];
            const item = selectedItemsByKey.get(target.key);
            if (!item || !resolveSessionListItemOrganizationEligibility(item, {
                foldersFeatureEnabled: isFolderActionsEnabledForServerId(item.serverId),
                destinationServerId,
            }).canUseSessionFolders) return [];
            return [item.folderId ?? null];
        });
        // Bulk move offers the row menu's own choices (lab `clsections:menu`: sections, New section…, Back to project).
        const shared = readSharedProjectSessionItem(targets.map((target) => selectedItemsByKey.get(target.key)));
        const selected = await openSessionFolderSelection({
            sourceLabel: t('sessionsList.selectionMoveSheetSourceLabel', { count: targets.length }),
            sourceLabelKind: 'selection',
            serverId: destinationServerId, sections: sessionSections,
            value: null, currentSectionIds: currentFolderIds,
            ...(shared ? {
                projectTitle: readSessionListProjectDisplay(shared, projectDisplayByKey)?.title ?? null,
                project: { projectKey: readSessionListItemProjectKey(shared), workspace: shared.workspace },
            } : {}),
            onCreate: () => createSessionFolderWithPrompt(async (name) => {
                const result = await writeSessionSectionDefinition({ scope, actionId: 'session.folders.create', input: { name } });
                const sectionId = (result as { folder?: { folderId?: unknown } } | null)?.folder?.folderId;
                return typeof sectionId === 'string' ? { serverId: destinationServerId, sectionId } : null;
            }),
        });
        if (selected === undefined) return null;
        const folderId = selected?.sectionId ?? null;
        return {
            folderId,
            destinationServerId,
            executionContext: {
                setSessionFolderAssignment: async ({ serverId, targets, folderId }: Parameters<NonNullable<SessionBulkActionExecutionContext['setSessionFolderAssignment']>>[0]) => {
                    scope.assertCurrent?.();
                    if (serverId !== destinationServerId) throw new HappyError('session_organization_scope_mismatch', false);
                    return sessionOrganizationEntryOutcomes(await writeSessionOrganizationFolderAssignments({
                        scope, sessionIds: targets.map((target) => target.sessionId), folderId }));
                },
            },
        };
    }, [folderActionsEnabled, getAvailableOrganizationMutationScope, isFolderActionsEnabledForServerId,
        sessionSections, projectDisplayByKey, selectedSessionListItems]);

    useSessionListWorkspaceLabelMigration({
        workspaceLabels: normalizedShellState.workspaceLabels,
        scopeHintByLegacyWorkspaceKey,
    });

    const collapsedKeys = normalizedShellState.collapsedGroupKeys;
    // A Runs-only list holds no place a Session could start: its group headers carry no "+".
    const newSessionEnabled = filterController.displayFilters.show.includes('sessions');
    const renderHeaderItem = React.useCallback((item: Extract<SessionListIndexItem, { type: 'header' }>, first: boolean, firstInSection: boolean) => (
        <SessionListHeaderItemWithFacts
            item={item}
            first={first}
            firstInSection={firstInSection}
            collapsedKeys={collapsedKeys}

            onOpenProject={handleOpenProject}
            onCreateSessionFromWorkspaceScope={handleCreateSessionFromWorkspaceScope}
            onAddFolderToWorkspace={handleAddFolderToWorkspace}
            onRenameWorkspace={handleRenameWorkspace}
            onSetWorkspaceColor={setWorkspaceColor}
            onResetWorkspaceName={handleResetWorkspaceName}
            onToggleCollapse={handleToggleCollapse}
            getRowMoveActionHandlers={getRowMoveActionHandlers}
            projectHighlight={projectHighlight}
            sectionFactsByGroupKey={sectionFactsByGroupKey}
            onCreateSessionInSection={handleCreateSessionInSection}
            onRenameSection={handleRenameSection}
            onChangeSectionIcon={handleChangeSectionIcon}
            onRemoveSection={handleRemoveSection}
            onArchiveSection={handleArchiveSection}
            workspaceFaviconsEnabled={workspaceFaviconsEnabled}
            newSessionEnabled={newSessionEnabled}
            overlayShared={rowInteractions.dropOverlayShared}
            onRegisterTreeRowBounds={rowInteractions.registerTreeRowBounds}
            onUnregisterTreeRowBounds={rowInteractions.unregisterTreeRowBounds}
            onFolderDragStart={rowInteractions.handleDragStart}
            onFolderDragCancel={rowInteractions.handleDragCancel}
            resolveDropResult={rowInteractions.resolveTreeDropResult}
            onFolderDropResult={rowInteractions.handleFolderHeaderTreeDropResult}
        />
    ), [
        collapsedKeys,
        getRowMoveActionHandlers,
        handleOpenProject,
        handleCreateSessionFromWorkspaceScope,
        handleCreateSessionInSection,
        handleRemoveSection,
        handleArchiveSection,
        handleAddFolderToWorkspace,
        handleRenameSection,
        handleChangeSectionIcon,
        sectionFactsByGroupKey,
        handleRenameWorkspace,
        setWorkspaceColor,
        handleResetWorkspaceName,
        handleToggleCollapse,
        renderModels.audience,
        rowInteractions.dropOverlayShared,
        rowInteractions.handleFolderHeaderTreeDropResult,
        rowInteractions.handleDragCancel,
        rowInteractions.handleDragStart,
        rowInteractions.registerTreeRowBounds,
        rowInteractions.resolveTreeDropResult,
        rowInteractions.unregisterTreeRowBounds,
        newSessionEnabled,
        workspaceFaviconsEnabled,
    ]);

    const rowContextChoices = React.useMemo(() => ({
        enabled: true,
        identityDisplay: normalizeSessionListIdentityDisplay(sessionListIdentityDisplay),
        statusWords: sessionListStatusWords === true,
        faviconsEnabled: workspaceFaviconsEnabled,
        details: sessionRowDetails,
    }), [
        sessionListIdentityDisplay,
        sessionListStatusWords,
        sessionRowDetails,
        workspaceFaviconsEnabled,
    ]);

    const renderSessionItem = React.useCallback((
        item: Extract<SessionListIndexItem, { type: 'session' }>,
    ) => {
        const treeRowIdForItem = resolveTreeRowIdForSessionItem(item);
        const moveActionHandlers = getRowMoveActionHandlers({ sourceRowId: treeRowIdForItem });
        const canUseSessionFolders = resolveSessionListItemOrganizationEligibility(item, {
            foldersFeatureEnabled: isFolderActionsEnabledForServerId(item.serverId),
        }).canUseSessionFolders;
        const rowDragPolicy = resolveSessionListSessionRowDragPolicy({
            manualSessionOrderingEnabled: shellFlags.canReorderSessions,
            folderContainmentEnabled: shellFlags.canMoveSessionRowsBetweenFolders && canUseSessionFolders,
            // A live Home Session can be dropped on another to report to it; the drop rule checks
            // the person's rights and the tree against the latest Sessions.
            putUnderEnabled: Boolean(item.serverId) && item.archivedAt == null,
            item,
            layoutV1: sessionListLayoutChoice,
        });
        return (
            <SessionListSessionRowWithFacts
                homeObservation={item.serverId ? homeObservations[item.serverId] ?? null : null}
                audience={item.serverId ? renderModels.audience.presentationsBySessionKey.get(audienceSessionAddressKey({ serverId: item.serverId, sessionId: item.sessionId })) : null}
                item={item}
                rowHeight={rowHeight}
                dragEnabled={rowDragPolicy.canDrag}
                treeRowId={treeRowIdForItem}
                onDragStart={rowInteractions.handleDragStart}
                resolveDropResult={rowInteractions.resolveTreeDropResult}
                onDropResult={rowInteractions.handleTreeDropResult}
                onDragCancel={rowInteractions.handleDragCancel}
                onTogglePinnedSessionKey={rowInteractions.handleTogglePinnedSessionKey}
                onSetTagsSessionKey={rowInteractions.handleSetTagsSessionKey}
                onNativeContextMenuOpenChangeSessionKey={rowInteractions.handleNativeContextMenuOpenChangeSessionKey}
                overlayShared={rowInteractions.dropOverlayShared}
                onRegisterTreeRowBounds={rowInteractions.registerTreeRowBounds}
                onUnregisterTreeRowBounds={rowInteractions.unregisterTreeRowBounds}
                currentUserId={currentUserId}
                allKnownTags={allKnownTags}
                attentionStandingEnabled={attentionStanding.actionEnabled}
                tagsEnabled={sessionTagsEnabled === true}
                activeColorMode={normalizeSessionListActiveColorMode(sessionListActiveColorMode)}
                compact={Boolean(densityViewState.compact)}
                compactMinimal={Boolean(densityViewState.compact && densityViewState.compactMinimal)}
                hideInactiveSessions={hideInactiveSessions === true}
                identityDisplay={sessionListIdentityDisplay === 'agentLogo' || sessionListIdentityDisplay === 'none'
                    ? sessionListIdentityDisplay
                    : 'avatar'}
                draftScope={draftScope}
                rowLayout={sessionRowLayout}
                sidebarRow={isSidebar}
                rowContextChoices={rowContextChoices}
                rowViewport={rowViewport}
                showPinnedServerBadge={shellFlags.showPinnedServerBadge}
                showServerBadge={shellFlags.showServerBadge}
                forkActionContext={forkActionContext}
                onMoveToFolder={canUseSessionFolders ? moveActionHandlers.onMoveToFolder : undefined}
                sectionMove={canUseSessionFolders ? moveActionHandlers.sectionMove : undefined}
                spaceMembership={moveActionHandlers.spaceMembership}
                goToProject={moveActionHandlers.goToProject}
                onSetSessionAppearance={setSessionAppearance}
                onMoveToWorkspaceRoot={canUseSessionFolders ? moveActionHandlers.onMoveToWorkspaceRoot : undefined}
                onMoveUp={canUseSessionFolders && rowDragPolicy.canReorderSiblings ? moveActionHandlers.onMoveUp : undefined}
                onMoveDown={canUseSessionFolders && rowDragPolicy.canReorderSiblings ? moveActionHandlers.onMoveDown : undefined}
                onSetReportsCollapsed={setGroupCollapsed}
            />
        );
    }, [
        setGroupCollapsed,
        setSessionAppearance,
        allKnownTags,
        attentionStanding.actionEnabled,
        currentUserId,
        densityViewState.compact,
        densityViewState.compactMinimal,
        rowHeight,
        sessionRowLayout,
        isSidebar,
        draftScope,
        rowContextChoices,
        rowViewport,
        sessionListStatusWords,
        sessionRowDetails,
        workspaceFaviconsEnabled,
        isFolderActionsEnabledForServerId,
        forkActionContext,
        hideInactiveSessions,
        homeObservations,
        renderModels.audience,
        rowInteractions.dropOverlayShared,
        rowInteractions.handleDragCancel,
        rowInteractions.handleDragStart,
        rowInteractions.handleTreeDropResult,
        rowInteractions.handleNativeContextMenuOpenChangeSessionKey,
        rowInteractions.handleSetTagsSessionKey,
        rowInteractions.handleTogglePinnedSessionKey,
        rowInteractions.registerTreeRowBounds,
        rowInteractions.resolveTreeDropResult,
        rowInteractions.unregisterTreeRowBounds,
        sessionTagsEnabled,
        sessionListActiveColorMode,
        sessionListIdentityDisplay,
        shellFlags.canMoveSessionRowsBetweenFolders,
        shellFlags.canReorderSessions,
        shellFlags.showPinnedServerBadge,
        shellFlags.showServerBadge,
        getRowMoveActionHandlers,
    ]);

    const addressedRunWindows = renderPaneState.addressedWorkflowRunWindows;
    const selectedWorkflowRunPathname = effectivePathname.startsWith('/workflows/runs/') ? effectivePathname : null;
    const renderWorkflowRunItem = React.useCallback((item: Extract<SessionListIndexItem, { type: 'workflow_run' }>) => (
        <SessionListViewportWorkflowRunItem rowViewport={rowViewport} nodeId={buildSessionListIndexNodeId(item)}
            runId={item.runId} serverId={item.serverId}
            accountLifetime={addressedRunWindows?.get(normalizeCredentialScopeServerId(item.serverId))?.lifetime}
            density="minimal"
            selected={selectedWorkflowRunPathname !== null && selectedWorkflowRunPathname === `/workflows/runs/${encodeURIComponent(item.runId)}`}
            reportsDisclosure={item.reportsCount ? item.reportsCollapsed ? 'collapsed' : 'expanded' : undefined}
            reportsCount={item.reportsCount} reportsNeedYou={item.reportsNeedYou} onSetReportsCollapsed={setGroupCollapsed}
            reportsDepth={item.reportsDepth} treeLevel={resolveSessionListTreeLevel(item)} statusWords={sessionListStatusWords === true}
            activeColorMode={normalizeSessionListActiveColorMode(sessionListActiveColorMode)} />
    ), [addressedRunWindows, rowViewport, selectedWorkflowRunPathname, sessionListActiveColorMode, sessionListStatusWords, setGroupCollapsed]);

    const pinnedBoards = usePinnedBoardRows(isSessionListKindSwitchAvailable(surfaceOwnership, filterController.fixedShow));
    const virtualizedProjection = useSessionListVirtualizedProjection({
        renderedListItems, scopeListItems: renderModels.selectionScopeListItems, olderRows, expandedOlderGroups, isSidebar,
        showSessionSections: filterController.corpusStorage === 'active' && filterController.displayFilters.show.includes('sessions'),
        pinnedBoardRows: pinnedBoards.rows,
        pinnedCollapsed: Boolean(collapsedKeys[PINNED_GROUP_KEY_V1]),
        mixedWork: options.mixedWork,
        collapsedGroups: collapsedKeys,
    });
    // Agents and Voice fold the groups this list draws through the same writer as the chevron (P5 U3).
    const foldHeaders = React.useMemo(() => ({
        items: virtualizedProjection.navigationItems, collapsedKeys, projectHeaderViewModelByGroupKey,
        setCollapsed: setGroupCollapsed,
    }), [virtualizedProjection.navigationItems, collapsedKeys, projectHeaderViewModelByGroupKey, setGroupCollapsed]);
    const branchTitle = useEventCallback((item: Extract<SessionListIndexItem, { type: 'session' | 'workflow_run' }>) => {
        if (item.type === 'session') return branches.title(item);
        const state = getStorage().getState();
        const scope = addressedRunWindows?.get(normalizeCredentialScopeServerId(item.serverId))?.lifetime.scope
            ?? state.profileScope;
        const run = scope && areServerProfileIdentifiersEquivalent(scope.serverId, item.serverId)
            ? readExactWorkflowRun(state, workflowRunStoreKey(item.runId, scope)) : undefined;
        return formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(run?.metadata), run?.summary?.state);
    });
    const foldBranches = React.useMemo(() => ({
        items: virtualizedProjection.navigationItems, ...branches, title: branchTitle,
    }), [branchTitle, branches, virtualizedProjection.navigationItems]);
    useSessionListFoldCommands({ headers: foldHeaders, branches: foldBranches, collapseContextKey, active: surfaceOwnership.dataActive });
    const virtualizedNodes = virtualizedProjection.nodes;
    const virtualizedNodesRef = React.useRef(virtualizedNodes);
    virtualizedNodesRef.current = virtualizedNodes;
    const jumpNavigationEntries = React.useMemo(
        () => buildVisibleSessionNavigationEntries(virtualizedProjection.navigationItems),
        [virtualizedProjection.navigationItems],
    );
    const viewableNodeIdsRef = React.useRef<ReadonlySet<string> | null>(null);
    const isJumpIndexViewable = React.useCallback((index: number) => {
        const item = virtualizedProjection.navigationItems[index];
        return item !== undefined && (viewableNodeIdsRef.current?.has(buildSessionListIndexNodeId(item)) ?? true);
    }, [virtualizedProjection.navigationItems]);

    // Freezing the lateral-navigation order is a side effect of this surface going
    // data-inactive: on phone that happens on every `/session/*` route, so the last
    // published order is exactly the one the user was looking at when they opened a
    // session. The rows published are the ones rendered, so the order the cursor walks
    // and the order on screen cannot diverge.
    useSessionNavigationCursorPublisher({
        active: surfaceOwnership.dataActive,
        origin: 'session-list',
        sourceScopeKey: sessionNavigationSourceScopeKey,
        storageKind,
        items: virtualizedProjection.navigationItems,
    });
    const scrollToJumpIndex = React.useCallback((index: number) => {
        const item = virtualizedProjection.navigationItems[index];
        if (!item) return;
        // Presentation cells (Drafts/Scheduled and Older sessions) also occupy
        // virtualized indices; navigation indices address the domain rows.
        const occurrenceKey = buildSessionListIndexNodeId(item);
        const nodeIndex = findSessionListVirtualizedOccurrenceIndex(virtualizedNodesRef.current, occurrenceKey);
        if (nodeIndex < 0) return;
        void virtualizedListRef.current?.scrollToIndex({ index: nodeIndex, animated: false });
    }, [virtualizedProjection.navigationItems]);
    const {
        visible: handleVisibleSessionShortcut,
        mru: handleMruSessionShortcut,
        edge: handleVisibleSessionEdgeShortcut,
    } = useSessionListJump({
        enabled: surfaceOwnership.interactive,
        activeSessionKey,
        visibleEntries: jumpNavigationEntries,
        mruOrder: sessionMruOrder,
        visibleCursorRef: visibleCursorOccurrenceKeyRef,
        mruCursorRef: mruCursorSessionKeyRef,
        selectionStore: sessionListSelectionStore,
        navigate: navigateToSessionTarget,
        isIndexViewable: isJumpIndexViewable,
        scrollToIndex: scrollToJumpIndex,
    });
    const handleSessionListKeyDown = React.useCallback((event: any) => {
        if (!surfaceOwnership.interactive) return;
        if (event?.altKey !== true) return;

        const key = String(event?.key ?? '');
        // Arrows belong to the shortcut registry, including editable/platform
        // policy. The list-only edge keys share the same held-jump owner.
        if (key !== 'Home' && key !== 'End') return;

        event?.preventDefault?.();
        event?.stopPropagation?.();
        handleVisibleSessionEdgeShortcut(key === 'Home' ? 'first' : 'last');
    }, [handleVisibleSessionEdgeShortcut, surfaceOwnership.interactive]);
    useSessionListSourceShortcut(filterController, surfaceOwnership.interactive);
    useKeyboardShortcutHandlers(React.useMemo(() => (
        surfaceOwnership.interactive
            ? {
                'session.visible.previous': () => handleVisibleSessionShortcut('previous'),
                'session.visible.next': () => handleVisibleSessionShortcut('next'),
                'session.mru.previous': () => handleMruSessionShortcut('next'),
                'session.mru.next': () => handleMruSessionShortcut('previous'),
                ...(sessionListKeyboardFocused
                    ? {
                        'sessions.selection.toggleFocused': handleSessionSelectionToggleFocused,
                        'sessions.selection.extendUp': () => handleSessionSelectionExtend('previous'),
                        'sessions.selection.extendDown': () => handleSessionSelectionExtend('next'),
                        'sessions.selection.selectAll': () => sessionListSelectionStore.selectAllVisible(),
                        'sessions.selection.clear': () => sessionListSelectionStore.exit(),
                    }
                    : {}),
            }
            : {}
    ), [
        handleMruSessionShortcut,
        handleSessionSelectionExtend,
        handleSessionSelectionToggleFocused,
        handleVisibleSessionShortcut,
        sessionListKeyboardFocused,
        sessionListSelectionStore,
        surfaceOwnership.interactive,
    ]));




    const nodeIds = React.useMemo(() => (
        virtualizedNodes.map((node) => node.id)
    ), [virtualizedNodes]);

    const nodeById = React.useMemo(() => {
        const map = new Map<string, SessionListIndexItem>();
        for (const item of renderedListItems) {
            map.set(buildSessionListIndexNodeId(item), item);
        }
        return map;
    }, [renderedListItems]);

    const nodeByIdRef = React.useRef(nodeById);
    nodeByIdRef.current = nodeById;
    const viewabilityConfigRef = React.useRef({ itemVisiblePercentThreshold: 1 });
    const handleViewableItemsChangedRef = React.useRef((info: { viewableItems: ViewToken[] }) => {
        if (!surfaceDataActiveRef.current) return;
        const nextKeys = new Set<string>();
        const nextNodeIds = new Set<string>();
        for (const token of info.viewableItems) {
            if (token.isViewable === false) continue;
            const node = token.item as SessionListVirtualizedNode | undefined;
            if (node) nextNodeIds.add(node.id);
            const item = node ? nodeByIdRef.current.get(node.id) ?? null : null;
            if (!item || item.type === 'header') continue;
            if (item.type === 'workflow_run') { nextKeys.add(buildSessionListIndexNodeId(item)); continue; }
            nextKeys.add(resolveSessionListRowStoreScopeKey(item));
        }
        viewableNodeIdsRef.current = nextNodeIds;
        const previousKeys = rowViewport.getViewableKeys();
        if (stringSetsEqual(previousKeys, nextKeys)) return;
        if (syncPerformanceTelemetry.isEnabled()) {
            syncPerformanceTelemetry.count('ui.sessionsList.viewableRows.changed', {
                changed: 1,
                nextVisibleRows: nextKeys.size,
                previousKnown: previousKeys === null ? 0 : 1,
                previousVisibleRows: previousKeys?.size ?? 0,
            });
        }
        rowViewportOwner.publishViewableKeys(nextKeys);
    });
    const listItemsRef = React.useRef(virtualizedProjection.navigationItems);
    listItemsRef.current = virtualizedProjection.navigationItems;
    const { firstInSectionHeaders, rowHomeIds } = React.useMemo(() => {
        const headers = new Set<SessionListIndexItem>();
        const homes = new Set<string>();
        renderedListItems.forEach((item, index) => {
            if (isSessionListHeaderDirectlyUnderParent(renderedListItems[index - 1], item)) headers.add(item);
            if (item.type === 'session' && item.serverId) homes.add(item.serverId);
        });
        return { firstInSectionHeaders: headers, rowHomeIds: [...homes] };
    }, [renderedListItems]);
    const agentSwitchingByServerId = useSessionListFeatureHomeSupportByServerId('sessions.agentSwitching', rowHomeIds, true);
    // A row's Home comes from its address. Index labels can retain an earlier active Home or
    // come from different sources, so project one peer qualifier per Home for mounted rows.
    const serverNameByRowHomeId = React.useMemo(() => {
        const resolveScopeId = captureServerProfileScopeResolver();
        return new Map(rowHomeIds.map(serverId => [serverId,
            areServerProfileIdentifiersEquivalent(serverId, activeOrganizationServerId, resolveScopeId)
                ? null
                : resolveHomeListDisplayLabel(getServerProfileById(serverId), serverId, activeOrganizationServerId),
        ]));
    }, [activeOrganizationServerId, rowHomeIds]);
    const firstInSectionHeadersRef = React.useRef(firstInSectionHeaders);
    firstInSectionHeadersRef.current = firstInSectionHeaders;
    const renderHeaderItemRef = React.useRef(renderHeaderItem);
    renderHeaderItemRef.current = renderHeaderItem;
    const renderSessionItemRef = React.useRef(renderSessionItem);
    renderSessionItemRef.current = renderSessionItem;
    const renderWorkflowRunItemRef = React.useRef(renderWorkflowRunItem);
    renderWorkflowRunItemRef.current = renderWorkflowRunItem;
    const allKnownTagsSignature = React.useMemo(() => buildStringListSignature(allKnownTags), [allKnownTags]);
    // Row labels are not cell inputs here: a Session row's label is its own id and a header's is its own
    // title, both already in that row's node, so a reorder must not redraw every mounted cell.
    const workspaceLabelsSignature = React.useMemo(
        () => buildStringRecordSignature(normalizedShellState.workspaceLabels),
        [normalizedShellState.workspaceLabels],
    );
    const draggedTreeRowId = rowInteractions.activeDragSnapshot?.source.sourceRowId ?? null;
    const webPointerDragActive = Platform.OS === 'web' && rowInteractions.draggingSessionKey !== null;
    const rowFacts = React.useMemo<SessionListRowFacts>(() => ({
        reachableSessionDisplayById: renderModels.reachableSessionDisplayById,
        reachableSessionDisplayByKey: renderModels.reachableSessionDisplayByKey,
        projectHeaderViewModelState: renderModels.projectHeaderViewModelState,
        selection: presentedSelection,
        agentSwitchingByServerId,
        pinnedSessionKeys: orderingPersistenceState.pinnedKeySet,
        nativeContextMenuRowId: rowInteractions.nativeContextMenuRowId,
        draggedTreeRowId,
        webPointerDragActive,
        sessionTags: normalizedShellState.sessionTags,
        attentionStandingPolicy: attentionStanding.policy,
        serverNameByRowHomeId,
    }), [agentSwitchingByServerId, attentionStanding.policy, draggedTreeRowId, normalizedShellState.sessionTags, orderingPersistenceState.pinnedKeySet,
        renderModels.projectHeaderViewModelState, renderModels.reachableSessionDisplayById, renderModels.reachableSessionDisplayByKey,
        presentedSelection, rowInteractions.nativeContextMenuRowId, serverNameByRowHomeId, webPointerDragActive]);
    const virtualizedRowExtraData = React.useMemo(() => ({
        allKnownTagsSignature,
        attentionStandingEnabled: attentionStanding.actionEnabled,
        audience: renderModels.audience,
        canDragSessionRows: shellFlags.canDragSessionRows,
        canMoveSessionRowsBetweenFolders: shellFlags.canMoveSessionRowsBetweenFolders,
        canReorderSessions: shellFlags.canReorderSessions,
        compact: Boolean(densityViewState.compact),
        compactMinimal: Boolean(densityViewState.compact && densityViewState.compactMinimal),
        currentUserId,
        draftScope,
        folderActionsEnabled,
        forkActionContext,
        hasMultipleMachines: renderModels.hasMultipleMachines,
        homeObservations,
        rowHeight,
        sessionFoldersSignature,
        sessionListActiveColorMode: normalizeSessionListActiveColorMode(sessionListActiveColorMode),
        sessionListHideInactiveSessions: hideInactiveSessions === true,
        sessionListIdentityDisplay: sessionListIdentityDisplay === 'agentLogo' || sessionListIdentityDisplay === 'none'
            ? sessionListIdentityDisplay
            : 'avatar',
        // Mounted Section headers read these facts, so a member's move redraws the count with its row.
        sectionFactsByGroupKey,
        // Row-context choices (P5 U5): mounted cells redraw only when extraData changes, so every
        // choice the row context reads is here, or a toggle shows after reload. The Project display
        // index and reachable displays are row lookups and reach rows through the row facts instead.
        rowContextEnabled: true,
        rowContextIdentityDisplay: normalizeSessionListIdentityDisplay(sessionListIdentityDisplay),
        rowContextStatusWords: sessionListStatusWords === true,
        rowLayout: sessionRowLayout,
        sessionTagsEnabled: sessionTagsEnabled === true,
        workspaceLabelsSignature,
    }), [
        sectionFactsByGroupKey,
        allKnownTagsSignature,
        attentionStanding.actionEnabled,
        currentUserId,
        densityViewState.compact,
        densityViewState.compactMinimal,
        rowHeight,
        draftScope,
        folderActionsEnabled,
        forkActionContext,
        hideInactiveSessions,
        homeObservations,
        renderModels.audience,
        renderModels.hasMultipleMachines,
        sessionListStatusWords,
        sessionRowLayout,
        sessionListActiveColorMode,
        sessionListIdentityDisplay,
        sessionFoldersSignature,
        sessionTagsEnabled,
        shellFlags.canDragSessionRows,
        shellFlags.canMoveSessionRowsBetweenFolders,
        shellFlags.canReorderSessions,
        workspaceLabelsSignature,
    ]);

    const renderVirtualizedItem = React.useCallback((params: { item: SessionListVirtualizedNode; index: number }) => {
        if (params.item.kind === 'my_work_source') return params.item.treeLevel && params.item.sourceRow
            ? <View style={{ paddingLeft: params.item.treeLevel * resolveHappierCollectionTreeChildIndentPx() }}>{params.item.sourceRow}</View>
            : params.item.sourceRow ?? null;
        if (params.item.kind === 'supporting_sections') return null;
        const boardRow = params.item.pinnedBoardRow;
        if (boardRow) return <View style={sessionListStyles.columnRowInset}><ColumnRow {...boardRow} href={boardRow.href ?? null} /></View>;
        const older = params.item.olderSessions;
        if (older) return <SessionListOlderSessionsRow groupKey={older.groupKey} count={older.count}
            expanded={older.expanded} onToggle={toggleOlderGroup} />;
        const item = nodeByIdRef.current.get(params.item.id) ?? params.item.headerItem ?? null;
        if (!item) return null;
        if (item.type === 'header') return renderHeaderItemRef.current(item,
            params.item.id === (listItemsRef.current[0] ? buildSessionListIndexNodeId(listItemsRef.current[0]) : null),
            firstInSectionHeadersRef.current.has(item));
        const row = item.type === 'workflow_run' ? renderWorkflowRunItemRef.current(item) : renderSessionItemRef.current(item);
        if (isSidebar) return row;
        const followed = params.item.followed === true;
        const nodes = virtualizedNodesRef.current;
        const immediateNext = followed ? nodes[params.index + 1] : undefined;
        const nextNode = immediateNext?.kind === 'supporting_sections' ? nodes[params.index + 2] : immediateNext;
        const next = nextNode ? nodeByIdRef.current.get(nextNode.id) : undefined;
        return (
            <SessionListRowOrderWithFacts
                followed={followed}
                nextSessionId={next?.type === 'session' ? next.sessionId : null}
                nextServerId={next?.type === 'session' ? (next.serverId ?? null) : null}
            >
                {row}
            </SessionListRowOrderWithFacts>
        );
    }, [isSidebar, toggleOlderGroup]);
    const handleTreeViewportLayout = React.useCallback((event: { nativeEvent?: { layout?: { y?: number; height?: number } } }) => {
        rowInteractions.handleTreeListLayout(event);
        rowInteractions.handleTreeViewportMeasure(treeViewportRef.current);
    }, [rowInteractions]);
    const keyboardZoneProps = React.useMemo(() => (
        Platform.OS === 'web'
            ? {
                testID: 'sessions-list-keyboard-zone',
                tabIndex: 0,
                ref: sessionListFocusBoundary.ref,
                onFocusCapture: sessionListFocusBoundary.onFocusCapture,
                ...attentionInteraction?.zoneProps,
                onFocus: (event: Parameters<SessionListAttentionInteraction['zoneProps']['onFocus']>[0]) => {
                    attentionInteraction?.zoneProps.onFocus(event);
                    sessionListKeyboardFocusedRef.current = true;
                    setSessionListKeyboardFocused(true);
                },
                onBlur: (event: Parameters<SessionListAttentionInteraction['zoneProps']['onBlur']>[0]) => {
                    if (event.currentTarget?.contains?.(event.relatedTarget ?? event.nativeEvent?.relatedTarget)) return;
                    attentionInteraction?.zoneProps.onBlur(event);
                    sessionListKeyboardFocusedRef.current = false;
                    setSessionListKeyboardFocused(false);
                    visibleCursorOccurrenceKeyRef.current = null;
                    sessionListSelectionStore.setFocusedKey(null);
                },
                onKeyDown: handleSessionListKeyDown,
            } as const
            : {
                onTouchStart: attentionInteraction?.zoneProps.onTouchStart,
                onTouchEnd: attentionInteraction?.zoneProps.onTouchEnd,
                onTouchCancel: attentionInteraction?.zoneProps.onTouchCancel,
            }
    ), [attentionInteraction, handleSessionListKeyDown, sessionListFocusBoundary.onFocusCapture, sessionListFocusBoundary.ref, sessionListSelectionStore]);

    const sectionDraftOpen = sectionDraft.draft !== null;
    const sectionDraftAnchor = React.useMemo(
        () => sectionDraftOpen ? resolveSessionSectionDraftAnchor(renderedListItems, {
            serverId: sectionDraft.draft?.serverId ?? null, sections: organizationListViewState.sections,
            parentGroupKey: sectionDraft.draft?.parent?.groupKey,
        }) : null,
        [organizationListViewState.sections, renderedListItems, sectionDraft.draft?.parent?.groupKey, sectionDraft.draft?.serverId,
            sectionDraftOpen],
    );
    const openNewSection = React.useCallback(() => { void handleCreateSection(activeOrganizationServerId); },
        [activeOrganizationServerId, handleCreateSection]);
    const sectionDraftController = React.useMemo((): SessionSectionDraftController => ({
        draft: sectionDraft.draft,
        anchor: sectionDraftAnchor,
        request: requestNewSection,
        openNew: openNewSection,
        submit: sectionDraft.submit,
        cancel: sectionDraft.cancel,
    }), [openNewSection, requestNewSection, sectionDraft.cancel, sectionDraft.draft, sectionDraft.submit, sectionDraftAnchor]);

    return {
        viewportDemand,
        actionCommands,
        setWorkspaceColor,
        setSessionAppearance,
        sectionDraftController,
        nodes: virtualizedNodes,
        pinnedBoards: pinnedBoards.boards,
        nodeIds,
        visibleEntityCount: virtualizedProjection.visibleEntityCount,
        rowHeight,
        rowDensity: SESSION_LIST_ROW_DENSITY,
        filteredNoResultsMessage,
        renderVirtualizedItem,
        scrollToOffset: scrollToRetainedOffset,
        scrollToIndex: scrollToRetainedIndex,
        measureNodeViewportOffset: measureVirtualizedNodeViewportOffset,
        virtualizedRowExtraData,
        rowFacts,
        onViewableItemsChanged: handleViewableItemsChangedRef.current,
        viewabilityConfig: viewabilityConfigRef.current,
        virtualizedListRef,
        treeViewportRef,
        onTreeScroll: rowInteractions.handleTreeScroll,
        onNativeListScrollInteractionStart: rowInteractions.handleNativeListScrollInteractionStart,
        onNativeListScrollInteractionEnd: rowInteractions.handleNativeListScrollInteractionEnd,
        onTreeViewportLayout: handleTreeViewportLayout,
        onTreeContentSizeChange: rowInteractions.handleTreeContentSizeChange,
        onRegisterTreeRowBounds: rowInteractions.registerTreeRowBounds,
        onUnregisterTreeRowBounds: rowInteractions.unregisterTreeRowBounds,
        searchChrome,
        keyboardZoneProps,
        sessionListSelectionStore,
        sessionListSelectionTargetsByKey,
        sessionListBulkActionContext,
        onRequestBulkMoveToFolder: folderActionsEnabled ? handleRequestBulkMoveToFolder : undefined,
        tagsEnabled: sessionTagsEnabled === true,
        dropOverlayShared: rowInteractions.dropOverlayShared,
        dropOverlayActive: rowInteractions.activeDragSnapshot !== null,
        entityDragDrop: rowInteractions.entityDragDrop,
        stagedMove: rowInteractions.stagedMove,
    };
}

const selectViewableKeys = (viewableKeys: ReadonlySet<string> | null) => viewableKeys;
const subscribeIdleScroll = () => () => {};
const readIdleScroll = () => false;

/**
 * Publishes what the visible rows demand: the rows' own row-store subscriptions, content hydration,
 * live status for visible external Sessions, and the subscription telemetry. It is the list's only
 * reader of the viewport's viewable set and of those rows' content, so a scroll step or a session
 * write re-renders this leaf (which renders nothing) and not the list.
 */
export const SessionListViewportDemandPublisher = React.memo(function SessionListViewportDemandPublisher(props: Readonly<{
    viewportOwner: SessionListRowViewportOwner;
    viewportId: string;
    itemsBySelectionKey: ReadonlyMap<string, Extract<SessionListIndexItem, { type: 'session' }>>;
    dataActive: boolean;
    rowLayout: SessionRowCustomLayout;
    latestMessageEnabled: boolean;
    priorityRowKeys: ReadonlySet<string>;
    totalRows: number;
}>) {
    const visibleRowKeys = useSessionListRowViewportSelection(props.viewportOwner.viewport, selectViewableKeys);
    const rowSubscriptionKeys = useStableNullableSessionListRowStoreKeySet(React.useMemo(() => (
        props.dataActive
            ? resolveSessionListRowStoreSubscriptionKeysForViewport({
                nativeAllRenderedMaxRows: NATIVE_LIST_ALL_RENDERED_ROW_STORE_MAX_ITEMS,
                platformOS: Platform.OS,
                priorityRowKeys: props.priorityRowKeys,
                renderedSessionRows: props.totalRows,
                visibleRowKeys,
            })
            : EMPTY_VIEWABLE_SESSION_ROW_KEYS
    ), [props.dataActive, props.priorityRowKeys, props.totalRows, visibleRowKeys]));
    useSessionListRowViewportSubscriptions(props.viewportOwner, rowSubscriptionKeys, props.dataActive);
    const visibilityResetVersion = React.useSyncExternalStore(
        subscribeSessionSurfaceVisibilityReset,
        getSessionSurfaceVisibilityResetVersion,
        getSessionSurfaceVisibilityResetVersion,
    );
    const visibleAddressesRef = React.useRef<readonly SessionAddress[]>([]);
    const visibleAddresses = React.useMemo(() => {
        const addresses: SessionAddress[] = [];
        for (const key of visibleRowKeys ?? []) {
            const item = props.itemsBySelectionKey.get(key);
            const address = item ? normalizeSessionAddress(item.serverId, item.sessionId) : null;
            if (address) addresses.push(address);
        }
        addresses.sort((a, b) => compareCodeUnits(a.serverId, b.serverId) || compareCodeUnits(a.sessionId, b.sessionId));
        const previous = visibleAddressesRef.current;
        if (previous.length === addresses.length && addresses.every((address, index) => (
            address.serverId === previous[index].serverId && address.sessionId === previous[index].sessionId
        ))) return previous;
        visibleAddressesRef.current = addresses;
        return addresses;
    }, [props.itemsBySelectionKey, visibleRowKeys]);
    const nativeViewport = Platform.OS === 'ios' || Platform.OS === 'android';
    const followScroll = props.dataActive;
    const scrolling = React.useSyncExternalStore(
        followScroll ? subscribeSessionListScrollActivity : subscribeIdleScroll,
        followScroll ? getSessionListScrollActive : readIdleScroll,
        readIdleScroll,
    );
    const previewViewport = React.useRef<{
        id: string;
        resetVersion: number;
        layout: SessionRowCustomLayout;
        admitted: ReadonlySet<string>;
    } | null>(null);
    const previousViewport = previewViewport.current;
    // Visible cells can change without scrolling. Adopt the new layout at the next scroll or entry.
    const stationaryReflow = previousViewport !== null && previousViewport.id === props.viewportId
        && previousViewport.resetVersion === visibilityResetVersion && previousViewport.layout !== props.rowLayout && !scrolling;
    const rowHydration = useSessionContentDemand(visibleAddresses, {
        tag: 'sessionsList.hydrateVisibleRows',
        hydrate: 'viewport',
        contentDemand: nativeViewport ? 'list-display' : undefined,
        active: props.dataActive,
        pauseHydration: stationaryReflow || (nativeViewport && scrolling),
        resetVersion: visibilityResetVersion,
    });
    const draftLifetime = useActiveServerAccountScopeLifetime(props.dataActive && !(nativeViewport && scrolling));
    React.useEffect(() => {
        if (!draftLifetime) return;
        const addresses = visibleAddresses
            .filter(address => address.serverId === draftLifetime.scope.serverId)
            .map(({ sessionId }) => ({ kind: 'session' as const, sessionId }));
        if (addresses.length === 0) return;
        let current = true;
        const read = () => sync.prepareSessionDraftSurface(draftLifetime, addresses, {
            demand: 'held',
            isDemandCurrent: () => current,
        });
        const rowsReady = rowHydration.current ?? Promise.resolve();
        fireAndForget(rowsReady.then(read, read), { tag: 'sessionsList.visibleDrafts' });
        return () => { current = false; };
    }, [draftLifetime, visibleAddresses, visibilityResetVersion, rowHydration]);
    React.useEffect(() => {
        const addresses = !props.dataActive || !props.latestMessageEnabled ? [] : stationaryReflow
            ? visibleAddresses.filter(address => previousViewport.admitted.has(audienceSessionAddressKey(address)))
            : visibleAddresses;
        previewViewport.current = props.dataActive && visibleAddresses.length > 0 ? {
            id: props.viewportId,
            resetVersion: visibilityResetVersion,
            layout: stationaryReflow ? previousViewport.layout : props.rowLayout,
            admitted: new Set(addresses.map(audienceSessionAddressKey)),
        } : null;
        const entered = replaceSessionListLatestMessageViewport(props.viewportId, addresses, !scrolling, { retainDeparted: true });
        if (entered.length > 0) fireAndForget(sync.readSessionListLatestMessages(entered, rowHydration.current),
            { tag: 'sessionsList.latestMessages' });
    }, [props.viewportId, props.dataActive, props.rowLayout, props.latestMessageEnabled, scrolling, visibleAddresses, visibilityResetVersion, rowHydration, stationaryReflow]);
    React.useEffect(() => () => {
        replaceSessionListLatestMessageViewport(props.viewportId, []);
    }, [props.viewportId]);
    const statusDemandItems = React.useMemo(() => {
        if (!props.dataActive) return null;
        const visibleItems: Array<Extract<SessionListIndexItem, { type: 'session' }>> = [];
        for (const rowKey of visibleRowKeys ?? []) {
            const item = props.itemsBySelectionKey.get(rowKey) ?? null;
            if (!item) continue;
            visibleItems.push(item);
            if (visibleItems.length >= EXTERNAL_SESSION_STATUS_DEMAND_MAX_ENTRIES_V1) break;
        }
        return visibleItems;
    }, [props.dataActive, props.itemsBySelectionKey, visibleRowKeys]);
    const rowRenderableByKey = useSessionListRowRenderablesForItems(statusDemandItems);
    React.useEffect(() => {
        const entries = statusDemandItems ? collectExternalSessionStatusDemandViewportEntries({
            activeServerId: getActiveServerSnapshot().serverId,
            renderedListItems: statusDemandItems,
            resolveRowRenderable: (rowKey) => rowRenderableByKey.get(rowKey) ?? null,
            visibleRowKeys,
        }) : [];
        replaceExternalSessionStatusDemandViewport(props.viewportId, entries);
    }, [statusDemandItems, props.viewportId, visibleRowKeys, rowRenderableByKey]);
    React.useEffect(() => () => {
        replaceExternalSessionStatusDemandViewport(props.viewportId, []);
    }, [props.viewportId]);
    React.useEffect(() => {
        if (!syncPerformanceTelemetry.isEnabled()) return;
        syncPerformanceTelemetry.count('ui.sessionsList.rowStoreSubscriptions', buildSessionListRowStoreSubscriptionTelemetryFields({
            dataActive: props.dataActive,
            platformOS: Platform.OS,
            priorityRowKeys: props.priorityRowKeys,
            rowSubscriptionKeys,
            totalRows: props.totalRows,
            visibleRowKeys,
        }));
    }, [props.dataActive, props.priorityRowKeys, rowSubscriptionKeys, props.totalRows, visibleRowKeys]);
    return null;
});

/**
 * A Run row reads its own viewability and the surface's data demand, so scrolling, a cover or a Back
 * redraws only the Run rows, never every mounted row through `extraData`.
 */
function SessionListViewportWorkflowRunItem(props: Omit<WorkflowRunItemProps, 'kind' | 'dataActive'> & Readonly<{
    rowViewport: SessionListRowViewport;
    nodeId: string;
}>) {
    const { rowViewport, nodeId, ...itemProps } = props;
    const viewable = useSessionListRowViewportFact(rowViewport, 'viewable', nodeId);
    const surface = useSessionListSurfaceDataActiveSignal();
    const surfaceDataActive = React.useSyncExternalStore(surface.subscribe, surface.get, surface.get);
    const containsOpenSession = useSessionListWorkflowRunSelected(nodeId);
    return <SessionItem kind="workflow_run" {...itemProps}
        selected={props.selected === true || containsOpenSession} dataActive={surfaceDataActive && viewable} />;
}
