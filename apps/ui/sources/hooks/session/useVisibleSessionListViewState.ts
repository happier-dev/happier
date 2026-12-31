import { startOfNextLocalDayMs } from '@/utils/time/localDay';
import * as React from 'react';
import { useCollapsedGroupKeys } from '@/sync/domains/state/disclosureUiState';
import { buildSessionListCollapseKey, readSessionListCollapsedGroups } from '@/sync/domains/session/listing/sessionListCollapseState';
import { areFollowRuleMatchSourcesEqual, isSessionUnreadByFollowRules, useSessionFollowRuleMatchSource } from '@/components/sessions/follow/useSessionFollowRuleMatches';
import { normalizeSessionListBackgroundWorkAttentionMode, type SessionListBackgroundWorkAttentionMode } from '@/sync/domains/session/listing/sessionListBackgroundWorkAttention';
import { SESSION_LIST_KINDS_V1, canSessionListFilterIncludeRunsV1, normalizeSessionListFilterV1, type SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { useAddressedWorkflowRunWindows, useWorkflowRunWindow, type AddressedWorkflowRunWindow, type WorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { useWorkflowFolderAssignments } from '@/components/workflows/library/useWorkflowSections';
import { areServerProfileIdentifiersEquivalent as areProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { captureServerProfileScopeResolver, type ProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { resolveWorkflowRunHomeCoverage, type WorkflowRunHomeAnswer } from '@/sync/domains/session/listing/sessionListWorkFilter';

import {
    type SessionListRowChanges,
    useSessionListRowsByServerId,
    useSessionOrganizationProjections,
    useSetting,
    useSettingsSelector,
    useActiveServerAccountScope,
    useActiveServerAccountScopeLifetime,
} from '@/sync/domains/state/storage';
import { computeVisibleSessionListIndex, computeVisibleSessionListProjection, keepVisibleSessionListProjectionForRowChanges, type SessionListWorkMembershipProjection, type VisibleSessionListProjection } from '@/sync/domains/session/listing/computeVisibleSessionListIndex';
import type { EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import type { SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
import { isExactSessionListQueryApplied } from '@/sync/domains/session/listing/sessionListHomeObservation';
import { buildSessionListQueryKey } from '@/sync/domains/session/listing/sessionListQueryKey';
import { isSessionListQueryRowPlaceable, resolveSessionListQueryRowMembership } from '@/sync/domains/session/listing/sessionListQuerySelection';
import { readSessionListRowPlacementFacts } from '@/sync/domains/session/listing/sessionListRowPlacement';
import {
    isSessionListWorkingPlacementReason,
} from '@/sync/domains/session/listing/sessionListAttentionPlacementTypes';
import { normalizeSessionListKeyParts } from '@/sync/domains/session/listing/sessionListKeyNormalization';
import { normalizeSessionListGroupOrderV1ForIndexSource } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import {
    normalizeSessionWorkspaceOrderV1ForSource,
    type SessionWorkspaceOrderV1,
} from '@/sync/domains/session/listing/sessionWorkspaceOrderStateV1';
import type { SessionListStorageFilter } from '@/sync/domains/session/sessionStorageKind';
import { areSessionListIndexItemsEqual, buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionFolderList } from '@/sync/domains/session/folders/types';
import { applySessionFolderTreeToSessionListIndex } from '@/sync/domains/session/folders/sessionListFolders';
import {
    resolveNextSessionAttentionReminderWakeAtMs,
    type SessionAttentionStandingPolicy,
} from '@/sync/domains/session/organization/attentionStanding';
import { buildSessionOrganizationListViewStateForServers, EMPTY_SESSION_ORGANIZATION_LIST_VIEW_STATE } from '@/sync/domains/session/organization/viewState';
import { resolveSessionListOrganizationServerIds } from '@/sync/domains/session/organization/sessionListOrganizationServerIds';
import { useSessionAttentionStandingInputs } from './useSessionAttentionStandingInputs';
import {
    useVisibleSessionListSourceState,
    type VisibleSessionListSourceStateOptions,
} from './useVisibleSessionListSourceState';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionRuntimePresentationFreshnessExpirations } from '@/sync/domains/session/attention/runtimePresentation';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { sessionRuntimeObservations } from '@/sync/domains/session/sessionRuntimeObservation';
import { useSessionListRuntimeNowMs, useSessionListRuntimeWake } from './sessionListRuntimeClock';
import {
    readExternalAgentObservationPresentationInput,
    resolveExternalAgentPresentationState,
} from '@/components/sessions/presentation/externalSessionRuntimePresentation';
import { readExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';
import {
    type SessionListLayoutChoice,
} from '@/sync/domains/session/listing/sessionListLayout';
import { useSessionListLayoutChoice } from './sessionListLayoutIntent';
import { useSessionListFeatureHomeAvailabilityByServerId, useSessionListFeatureHomeSupportByServerId } from '@/sync/domains/session/listing/useSessionListQuerySourceState';
import { areSessionListGroupOrderMapsEqual } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import { areSessionWorkspaceOrderMapsEqual } from '@/sync/domains/session/listing/sessionWorkspaceOrderStateV1';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { useProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { projectSessionListAcceptedProjects } from '@/sync/domains/session/listing/sessionListProjectProjection';
import { readServerCredentialPresentationAccountId, retryServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { normalizeCredentialScopeServerId, useServerCredentialAccountScopeStates } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retryServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { useSessionListRecordingPrivacy } from './useSessionListRecordingPrivacy';

type SessionListGroupOrderV1 = Readonly<Record<string, ReadonlyArray<string> | undefined>>;
type PinnedSessionKeysV1 = ReadonlyArray<string>;
const UNAVAILABLE_FILTER_RESULT: EntityListFilterResultV1 = Object.freeze({ matchedCount: 0, coverage: 'unavailable' });
const EMPTY_FILTER_ENTITY_IDS: ReadonlySet<string> = new Set();
const EMPTY_COLLAPSE_KEYS: readonly string[] = Object.freeze([]);
const EMPTY_SERVER_IDS: readonly string[] = Object.freeze([]);
const EMPTY_ATTENTION_SOURCE: readonly SessionListIndexItem[] = Object.freeze([]);
const EMPTY_SOURCE_ITEMS: readonly SessionListIndexItem[] = Object.freeze([]);
const EMPTY_WORKFLOW_RUNS: VisibleSessionListProjectionInputs['workflowRuns'] = Object.freeze([]);
const EMPTY_COLLAPSED_GROUPS: Readonly<Record<string, boolean>> = Object.freeze({});
const EMPTY_SECTION_QUERY_PROOFS: ReadonlyMap<string, readonly string[]> = new Map();
const EMPTY_TEAM_QUERY_SERVER_IDS: ReadonlySet<string> = new Set();

export type VisibleSessionListViewState = Readonly<{
    visibleSessionListIndex: ReadonlyArray<SessionListIndexItem> | null;
    folderProjection?: Pick<ReturnType<typeof buildFolderSessionListIndex>, 'foldersByHome' | 'assignmentsBySessionKey'>;
    organizationListViewState: ReturnType<typeof buildSessionOrganizationListViewStateForServers>;
    workspaceRefs?: VisibleSessionListProjectionInputs['workspaceRefs'];
    organizationProjectionsByServerId: ReturnType<typeof useSessionOrganizationProjections>;
    sessionTags?: ReturnType<typeof buildSessionOrganizationListViewStateForServers>['sessionTagsV1'];
    filterResult: EntityListFilterResultV1;
    conditionValueCounts?: VisibleSessionListProjection['conditionValueCounts'];
    availableKinds?: VisibleSessionListProjection['availableKinds'];
    filterMatchedEntityIds: ReadonlySet<string>;
    filterAttentionSupplementEntityIds: ReadonlySet<string>;
    hasHiddenInactiveSessions: boolean;
    folderFeatureEnabledServerIds: ReadonlyArray<string>;
    query?: ReturnType<typeof useVisibleSessionListSourceState>['query'];
    workflowRunWindow?: WorkflowRunWindow;
    addressedWorkflowRunWindows?: ReadonlyMap<string, AddressedWorkflowRunWindow>;
    loadMoreWorkflowRunHomes?: ReturnType<typeof useAddressedWorkflowRunWindows>['loadMore'];
    retryWorkflowRunHomes?: ReturnType<typeof useAddressedWorkflowRunWindows>['retryFailed'];
    workflowRunCoverage?: ReturnType<typeof resolveWorkflowRunHomeCoverage>;
}>;

export type VisibleSessionListViewStateOptions = Readonly<{
    layout?: SessionListLayoutChoice;
    collapseContextKey?: string;
    pathname?: string;
    retainedPathname?: string | null;
    retainedVisibleSessionListIndex?: ReadonlyArray<SessionListIndexItem> | null;
    sessionListSurfaceDataActive?: boolean;
    queryHomes?: VisibleSessionListSourceStateOptions['queryHomes'];
    organizationFilterHomes?: readonly Readonly<{ serverId: string }>[];
    emptyQuerySelectionComplete?: boolean;
    corpusStorage?: 'active' | 'archived';
    workFilter?: SessionListFilterV1;
    discoverAvailableKinds?: boolean;
    workKindOptions?: Parameters<typeof computeVisibleSessionListProjection>[0]['workKindOptions'];
    spaceMembership?: Parameters<typeof computeVisibleSessionListProjection>[0]['spaceMembership'];
    conditionValueCountRequest?: Parameters<typeof computeVisibleSessionListProjection>[0]['conditionValueCountRequest'];
    botsRoster?: true;
    attentionInteractionHeld?: boolean;
    supplementalNeedsYouSessionKeys?: ReadonlySet<string>;
    includeNeedsYouEverywhere?: boolean;
    fixedTeam?: Parameters<typeof computeVisibleSessionListProjection>[0]['fixedTeam'];
}>;

function buildFolderSessionListIndex(params: Readonly<{
    source: ReadonlyArray<SessionListIndexItem>;
    workspaceRefs?: VisibleSessionListProjectionInputs['workspaceRefs'];
    sessionFolders: SessionFolderList;
    sessionFolderAssignmentsBySessionKey: Readonly<Record<string, string | null>>;
}>) {
    return applySessionFolderTreeToSessionListIndex({
        source: params.source,
        folders: params.sessionFolders,
        workspaceRefs: params.workspaceRefs,
        collapsedGroupKeys: {},
        assignmentsBySessionKey: params.sessionFolderAssignmentsBySessionKey,
    });
}

function countSessionItems(index: ReadonlyArray<SessionListIndexItem> | null): number {
    if (!index) return 0;
    let count = 0;
    for (const item of index) {
        if (item.type === 'session') {
            count += 1;
        }
    }
    return count;
}

function reuseStableVisibleSessionListIndex(
    previous: ReadonlyArray<SessionListIndexItem> | null | undefined,
    next: ReadonlyArray<SessionListIndexItem> | null,
): ReadonlyArray<SessionListIndexItem> | null {
    if (!previous || !next || previous === next) {
        return next;
    }

    const previousById = new Map(previous.map(item => [buildSessionListIndexNodeId(item), item]));
    let reusedAllItems = previous.length === next.length;
    let reusedAnyItem = false;
    const out = next.map((nextItem, index) => {
        const previousItem = previousById.get(buildSessionListIndexNodeId(nextItem));
        if (areSessionListIndexItemsEqual(previousItem, nextItem)) {
            reusedAnyItem = true;
            if (previousItem !== previous[index]) reusedAllItems = false;
            return previousItem!;
        }
        reusedAllItems = false;
        return nextItem;
    });

    if (reusedAllItems) {
        return previous;
    }
    return reusedAnyItem ? out : next;
}

function resolvePreviousVisibleSessionListIndexForRetention(
    previousVisibleIndex: ReadonlyArray<SessionListIndexItem> | null,
    retainedVisibleIndex: ReadonlyArray<SessionListIndexItem> | null | undefined,
): ReadonlyArray<SessionListIndexItem> | null {
    return previousVisibleIndex ?? retainedVisibleIndex ?? null;
}

function resolveSessionRowFromState(
    sessionRowStateByServerId: ReturnType<typeof useSessionListRowsByServerId>,
    serverId: string | null | undefined,
    sessionId: string,
    resolveScopeId?: ProfileScopeResolver,
) {
    const normalizedServerId = typeof serverId === 'string' ? serverId.trim() : '';
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!normalizedServerId || !normalizedSessionId) {
        return null;
    }
    return readSessionListRowForServerId(sessionRowStateByServerId, normalizedServerId, normalizedSessionId, resolveScopeId);
}

type VisibleSessionListProjectionInputs = Omit<Parameters<typeof buildVisibleSessionListIndex>[0], 'nowMs' | 'previousPresentedIndex' | 'previousMembership'> & Readonly<{
    inactiveQueryEvidence: Readonly<{
        ordinaryRows: readonly SessionListIndexItem[];
        queriesByHome: ReadonlyMap<string, Readonly<{ filtered: SessionListQueryV1; unfiltered: SessionListQueryV1 }>>;
    }> | null;
}>;

type RetainedVisibleSessionListProjection = Readonly<{
    nonRowInputs: Omit<VisibleSessionListProjectionInputs, 'sessionRowStateByServerId'>;
    inputs: VisibleSessionListProjectionInputs;
    collapseContextKey: string | undefined;
    validUntilMs: number | null;
    rowAndReminderDeadlineMs: number | null;
    dateHeadingDeadlineMs: number | null;
    hasHiddenInactiveSessions: boolean;
    filterResult: EntityListFilterResultV1;
    conditionValueCounts?: VisibleSessionListProjection['conditionValueCounts'];
    availableKinds?: VisibleSessionListProjection['availableKinds'];
    filterMatchedEntityIds: ReadonlySet<string>;
    filterAttentionSupplementEntityIds: ReadonlySet<string>;
    membership: SessionListWorkMembershipProjection;
}>;

// The retained pane already owns the last rendered projection while the phone list is hidden.
// Keep its exact projection inputs attached to that array identity so a remount can validate and
// reuse it without keeping the list's store subscriptions alive behind a detail route.
const retainedVisibleSessionListProjections = new WeakMap<
    ReadonlyArray<SessionListIndexItem>,
    RetainedVisibleSessionListProjection
>();

function areStringListsEqual(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    return left.every((value, index) => value === right[index]);
}

function areSectionQueryProofsEqual(left: ReadonlyMap<string, readonly string[]> | undefined,
    right: ReadonlyMap<string, readonly string[]> | undefined): boolean {
    if (left === right) return true;
    if (!left || !right || left.size !== right.size) return false;
    for (const [home, ids] of left) {
        const other = right.get(home);
        if (!other || !areStringListsEqual(ids, other)) return false;
    }
    return true;
}

function areSetsEqual(left: ReadonlySet<string> | null | undefined, right: ReadonlySet<string> | null | undefined): boolean {
    if (left === right) return true;
    if (!left || !right || left.size !== right.size) return false;
    for (const value of left) if (!right.has(value)) return false;
    return true;
}

function areViewerAccountScopesEqual(
    left: ReadonlyMap<string, string> | undefined,
    right: ReadonlyMap<string, string> | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right || left.size !== right.size) return false;
    for (const [serverId, accountId] of left) {
        if (right.get(serverId) !== accountId) return false;
    }
    return true;
}

function areScalarRecordsEqual(
    left: Readonly<Record<string, unknown>>,
    right: Readonly<Record<string, unknown>>,
): boolean {
    if (left === right) return true;
    const leftKeys = Object.keys(left);
    if (leftKeys.length !== Object.keys(right).length) return false;
    return leftKeys.every((key) => Object.is(left[key], right[key]));
}

function areSessionListIndexesEqual(
    left: ReadonlyArray<SessionListIndexItem>,
    right: ReadonlyArray<SessionListIndexItem>,
): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    return left.every((item, index) => areSessionListIndexItemsEqual(item, right[index]));
}

type SessionListItemsBySessionId = ReadonlyMap<string, readonly Extract<SessionListIndexItem, { type: 'session' }>[]>;
// Listed Session items per id, kept with the source array (stable across row writes).
const sessionItemsBySessionIdBySource = new WeakMap<ReadonlyArray<SessionListIndexItem>, SessionListItemsBySessionId>();

function readSessionItemsBySessionId(source: ReadonlyArray<SessionListIndexItem>): SessionListItemsBySessionId {
    let bySessionId = sessionItemsBySessionIdBySource.get(source);
    if (!bySessionId) {
        const next = new Map<string, Extract<SessionListIndexItem, { type: 'session' }>[]>();
        for (const item of source) {
            if (item.type !== 'session') continue;
            const items = next.get(item.sessionId);
            if (items) items.push(item);
            else next.set(item.sessionId, [item]);
        }
        bySessionId = next;
        sessionItemsBySessionIdBySource.set(source, bySessionId);
    }
    return bySessionId;
}

function areSessionListRowSourcesEqual(
    left: ReturnType<typeof useSessionListRowsByServerId>,
    right: ReturnType<typeof useSessionListRowsByServerId>,
    source: ReadonlyArray<SessionListIndexItem>,
    rowChanges: SessionListRowChanges | null,
): boolean {
    if (left === right) return true;
    const resolveScopeId = captureServerProfileScopeResolver();
    const differs = (item: Extract<SessionListIndexItem, { type: 'session' }>) =>
        resolveSessionRowFromState(left, item.serverId, item.sessionId, resolveScopeId)
            !== resolveSessionRowFromState(right, item.serverId, item.sessionId, resolveScopeId);
    // The store's delta names every row that changed since `left`: only listed ones among them can differ.
    if (rowChanges?.previousRows === left) {
        const bySessionId = readSessionItemsBySessionId(source);
        for (const sessionId of rowChanges.sessionIds) {
            for (const item of bySessionId.get(sessionId) ?? []) if (differs(item)) return false;
        }
        return true;
    }
    for (const item of source) {
        if (item.type === 'session' && differs(item)) return false;
    }
    return true;
}

function areAttentionStandingPoliciesEqual(
    left: SessionAttentionStandingPolicy,
    right: SessionAttentionStandingPolicy,
): boolean {
    if (left === right) return true;
    if (left.defaultStanding !== right.defaultStanding) return false;
    const leftKeys = Object.keys(left.overridesBySessionKey);
    if (leftKeys.length !== Object.keys(right.overridesBySessionKey).length) return false;
    for (const key of leftKeys) {
        const leftValue = left.overridesBySessionKey[key];
        const rightValue = right.overridesBySessionKey[key];
        if (leftValue === rightValue) continue;
        if (
            typeof leftValue !== 'object'
            || typeof rightValue !== 'object'
            || leftValue.standing !== rightValue.standing
            || leftValue.remindAt !== rightValue.remindAt
            || leftValue.updatedAt !== rightValue.updatedAt
        ) {
            return false;
        }
    }
    return true;
}

function areNonRowProjectionInputsEqual(
    left: Omit<VisibleSessionListProjectionInputs, 'sessionRowStateByServerId'>,
    right: Omit<VisibleSessionListProjectionInputs, 'sessionRowStateByServerId'>,
): boolean {
    if (left === right) return true;
    if (
        left.includeNeedsYouEverywhere !== right.includeNeedsYouEverywhere
        || left.fixedTeam?.serverId !== right.fixedTeam?.serverId
        || left.fixedTeam?.teamId !== right.fixedTeam?.teamId
        || left.groupCoverage !== right.groupCoverage
        || left.workspaceRefs !== right.workspaceRefs
        || left.workKindOptions !== right.workKindOptions
        || left.workflowFolderAssignments !== right.workflowFolderAssignments
        || left.workflowRunUnderSessionId !== right.workflowRunUnderSessionId
        || left.hideInactiveSessions !== right.hideInactiveSessions
        || left.corpusStorage !== right.corpusStorage
        || left.sessionListLayoutChoice !== right.sessionListLayoutChoice
        || left.attentionInteractionHeld !== right.attentionInteractionHeld
        || left.sessionListAttentionPlacementV1 !== right.sessionListAttentionPlacementV1
        || left.backgroundWorkAttentionMode !== right.backgroundWorkAttentionMode
        || !areFollowRuleMatchSourcesEqual(left.followRuleSource, right.followRuleSource)
        || left.collapsedGroupKeysV1 !== right.collapsedGroupKeysV1
        || left.sessionFoldersFeatureEnabled !== right.sessionFoldersFeatureEnabled
        || left.selection.enabled !== right.selection.enabled
        || left.selection.presentation !== right.selection.presentation
        || left.storageFilter !== right.storageFilter
        || left.workflowRuns.length !== right.workflowRuns.length
    ) {
        return false;
    }
    const leftGroupOrder = left.sessionListLayoutChoice === 'projects'
        ? left.normalizedGroupOrder
        : left.sessionListGroupOrderV1;
    const rightGroupOrder = right.sessionListLayoutChoice === 'projects'
        ? right.normalizedGroupOrder
        : right.sessionListGroupOrderV1;
    const leftWorkspaceOrder = left.sessionListLayoutChoice === 'projects'
        ? left.normalizedWorkspaceOrder
        : left.sessionWorkspaceOrderV1;
    const rightWorkspaceOrder = right.sessionListLayoutChoice === 'projects'
        ? right.normalizedWorkspaceOrder
        : right.sessionWorkspaceOrderV1;
    return areSessionListIndexesEqual(left.source, right.source)
        && areSessionListIndexesEqual(left.attentionSource ?? EMPTY_ATTENTION_SOURCE, right.attentionSource ?? EMPTY_ATTENTION_SOURCE)
        && left.inactiveQueryEvidence === right.inactiveQueryEvidence
        && areSetsEqual(left.fixedTeamQueryServerIds, right.fixedTeamQueryServerIds)
        && (left.workFilter === right.workFilter || sameStrictJsonValue(left.workFilter, right.workFilter))
        && (left.spaceMembership === right.spaceMembership || sameStrictJsonValue(left.spaceMembership, right.spaceMembership))
        && (left.sessionTagIdsBySessionKey === right.sessionTagIdsBySessionKey || sameStrictJsonValue(left.sessionTagIdsBySessionKey, right.sessionTagIdsBySessionKey))
        && areSetsEqual(left.recordingHiddenSessionKeys, right.recordingHiddenSessionKeys)
        && (left.conditionValueCountRequest === right.conditionValueCountRequest || sameStrictJsonValue(left.conditionValueCountRequest, right.conditionValueCountRequest))
        && areSectionQueryProofsEqual(left.querySectionIdsByServerId, right.querySectionIdsByServerId)
        && areViewerAccountScopesEqual(left.viewerAccountIdByServerId, right.viewerAccountIdByServerId)
        && left.workflowRuns.every((run, index) => run.serverId === right.workflowRuns[index]?.serverId
            && run.summary === right.workflowRuns[index]?.summary)
        && areSetsEqual(left.serverFilteredInactiveServerIds, right.serverFilteredInactiveServerIds)
        && areStringListsEqual(left.pinnedSessionKeysV1, right.pinnedSessionKeysV1)
        && areSetsEqual(left.supplementalNeedsYouSessionKeys, right.supplementalNeedsYouSessionKeys)
        && areAttentionStandingPoliciesEqual(left.sessionAttentionStandingPolicy, right.sessionAttentionStandingPolicy)
        && areSessionListGroupOrderMapsEqual(leftGroupOrder, rightGroupOrder)
        && areSessionWorkspaceOrderMapsEqual(leftWorkspaceOrder, rightWorkspaceOrder)
        && areStringListsEqual(left.selection.allowedServerIds, right.selection.allowedServerIds)
        && (left.sessionFolders === right.sessionFolders || sameStrictJsonValue(left.sessionFolders, right.sessionFolders))
        && areScalarRecordsEqual(left.sessionFolderAssignmentsBySessionKey, right.sessionFolderAssignmentsBySessionKey)
        && areStringListsEqual(left.retainWorkingSessionKeys, right.retainWorkingSessionKeys);
}

// The store keeps an unchanged row's identity: after one row write or clock advance within its
// freshness horizon only expired or changed rows derive their next expiry again.
const rowNextFreshnessAtMs = new WeakMap<SessionListRenderableSession, Readonly<{
    validFromMs: number;
    atMs: number | null;
    observation: ReturnType<typeof sessionRuntimeObservations.read>;
}>>();

/** When this row's runtime presentation (or its external agent observation) next changes at the list clock. */
function readSessionListRowNextFreshnessAtMs(row: SessionListRenderableSession, nowMs: number): number | null {
    const retained = rowNextFreshnessAtMs.get(row);
    if (retained?.validFromMs === nowMs) return retained.atMs;
    const address = normalizeSessionAddress(row.serverId, row.id);
    const observation = address ? sessionRuntimeObservations.read(address) : undefined;
    if (
        retained
        && retained.observation === observation
        && nowMs > retained.validFromMs
        && (retained.atMs === null || nowMs < retained.atMs)
    ) {
        return retained.atMs;
    }
    let atMs: number | null = null;
    for (const expiresAtMs of readSessionRuntimePresentationFreshnessExpirations(row, nowMs)) {
        atMs = atMs === null ? expiresAtMs : Math.min(atMs, expiresAtMs);
    }
    if (readExternalSessionLink(row.metadata)) {
        const externalAgentExpiryAtMs = resolveExternalAgentPresentationState(
            readExternalAgentObservationPresentationInput(row.metadata),
            nowMs,
        ).nextExpiryAtMs;
        if (externalAgentExpiryAtMs !== null) atMs = atMs === null ? externalAgentExpiryAtMs : Math.min(atMs, externalAgentExpiryAtMs);
    }
    rowNextFreshnessAtMs.set(row, { validFromMs: nowMs, atMs, observation });
    return atMs;
}

const retainedWorkingSessionKeysByIndex = new WeakMap<ReadonlyArray<SessionListIndexItem>, ReadonlyArray<string>>();

function resolveRetainedWorkingSessionKeys(
    previousVisibleIndex: ReadonlyArray<SessionListIndexItem> | null | undefined,
): ReadonlyArray<string> {
    if (!previousVisibleIndex) return EMPTY_SERVER_IDS;
    const cached = retainedWorkingSessionKeysByIndex.get(previousVisibleIndex);
    if (cached) return cached;
    const retainedKeys: string[] = [];
    const seen = new Set<string>();
    for (const item of previousVisibleIndex) {
        if (item.type !== 'session') continue;
        if (item.groupKind !== 'working' && !isSessionListWorkingPlacementReason(item.workingPlacementReason)) continue;
        const key = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        retainedKeys.push(key);
    }
    const result = retainedKeys.length === 0 ? EMPTY_SERVER_IDS : retainedKeys;
    retainedWorkingSessionKeysByIndex.set(previousVisibleIndex, result);
    return result;
}

function buildVisibleSessionListIndex(params: Readonly<{
    source: ReadonlyArray<SessionListIndexItem>;
    attentionSource?: readonly SessionListIndexItem[] | null;
    includeNeedsYouEverywhere?: boolean;
    fixedTeam?: Parameters<typeof computeVisibleSessionListProjection>[0]['fixedTeam'];
    fixedTeamQueryServerIds?: ReadonlySet<string>;
    previousPresentedIndex?: ReadonlyArray<SessionListIndexItem> | null;
    attentionInteractionHeld?: boolean;
    supplementalNeedsYouSessionKeys?: ReadonlySet<string>;
    workFilter: SessionListFilterV1;
    discoverAvailableKinds?: boolean;
    workKindOptions?: Parameters<typeof computeVisibleSessionListProjection>[0]['workKindOptions'];
    spaceMembership?: Parameters<typeof computeVisibleSessionListProjection>[0]['spaceMembership'];
    sessionTagIdsBySessionKey?: Readonly<Record<string, readonly string[]>>;
    recordingHiddenSessionKeys?: ReadonlySet<string>;
    conditionValueCountRequest?: Parameters<typeof computeVisibleSessionListProjection>[0]['conditionValueCountRequest'];
    previousMembership?: SessionListWorkMembershipProjection;
    groupCoverage?: Parameters<typeof computeVisibleSessionListProjection>[0]['groupCoverage'];
    querySectionIdsByServerId?: ReadonlyMap<string, readonly string[]>;
    workspaceRefs?: Parameters<typeof computeVisibleSessionListIndex>[0]['workspaceRefs'];
    viewerAccountIdByServerId?: ReadonlyMap<string, string>;
    workflowRuns: NonNullable<Parameters<typeof computeVisibleSessionListIndex>[0]['workflowRuns']>;
    workflowFolderAssignments?: Parameters<typeof computeVisibleSessionListProjection>[0]['workflowFolderAssignments'];
    workflowRunUnderSessionId?: string;
    sessionRowStateByServerId: ReturnType<typeof useSessionListRowsByServerId>;
    hideInactiveSessions: boolean;
    serverFilteredInactiveServerIds: ReadonlySet<string> | null;
    corpusStorage: 'active' | 'archived';
    pinnedSessionKeysV1: PinnedSessionKeysV1;
    sessionListLayoutChoice: SessionListLayoutChoice;
    sessionListAttentionPlacementV1: 'both' | 'top' | 'inPlace';
    sessionAttentionStandingPolicy: SessionAttentionStandingPolicy;
    backgroundWorkAttentionMode: SessionListBackgroundWorkAttentionMode;
    followRuleSource: ReturnType<typeof useSessionFollowRuleMatchSource>;
    normalizedGroupOrder: SessionListGroupOrderV1;
    sessionListGroupOrderV1: SessionListGroupOrderV1;
    normalizedWorkspaceOrder: SessionWorkspaceOrderV1;
    sessionWorkspaceOrderV1: SessionWorkspaceOrderV1;
    collapsedGroupKeysV1: Readonly<Record<string, boolean>>;
    sessionFoldersFeatureEnabled: boolean;
    selection: ReturnType<typeof useVisibleSessionListSourceState>['selection'];
    storageFilter: SessionListStorageFilter;
    sessionFolders: SessionFolderList;
    sessionFolderAssignmentsBySessionKey: Readonly<Record<string, string | null>>;
    baseFolderSource?: ReturnType<typeof buildFolderSessionListIndex>;
    resolveScopeId?: ProfileScopeResolver;
    retainWorkingSessionKeys: ReadonlyArray<string>;
    nowMs: number;
    /** Only these Sessions' rows changed since `previous` was projected; every other input is the same. */
    rowChange?: Readonly<{
        sessionIds: ReadonlySet<string>;
        previousRows: ReturnType<typeof useSessionListRowsByServerId>;
        previous: Parameters<typeof keepVisibleSessionListProjectionForRowChanges>[0]['previous'];
    }>;
}>): VisibleSessionListProjection {
    const resolveScopeId = params.resolveScopeId ?? captureServerProfileScopeResolver();
    const resolveSessionRow = (
        serverId: string | null | undefined,
        sessionId: string,
    ) => resolveSessionRowFromState(
        params.sessionRowStateByServerId,
        serverId,
        sessionId,
        resolveScopeId,
    );
    const { followRuleSource } = params;
    const projectSource = () => projectSessionListAcceptedProjects({
        source: params.source, workspaceRefs: params.workspaceRefs,
        censusServerId: params.selection.activeServerId ?? '', resolveSessionRow,
        resolveScopeId,
        viewerAccountId: params.viewerAccountIdByServerId?.get(resolveScopeId(params.selection.activeServerId ?? '') || params.selection.activeServerId || ''),
        layoutV1: params.sessionListLayoutChoice, previousIndex: params.previousPresentedIndex,
        // The membership owner retains one resolver per `workspaceRefs`; reuse it rather than build another.
        sessionProjectKeyResolver: params.previousMembership && params.previousMembership.workspaceRefs === params.workspaceRefs
            && params.previousMembership.workspaceRefsServerId === (params.selection.activeServerId ?? undefined)
            ? params.previousMembership.projectKeyResolver : undefined,
    });
    const computeParams = (source: ReadonlyArray<SessionListIndexItem>,
        foldersByHome?: ReturnType<typeof buildFolderSessionListIndex>['foldersByHome']): Parameters<typeof computeVisibleSessionListProjection>[0] => ({
        source,
        resolveServerScopeId: resolveScopeId,
        attentionSource: params.attentionSource,
        includeNeedsYouEverywhere: params.includeNeedsYouEverywhere,
        fixedTeam: params.fixedTeam,
        fixedTeamQueryServerIds: params.fixedTeamQueryServerIds,
        previousPresentedIndex: params.previousPresentedIndex,
        attentionInteractionHeld: params.attentionInteractionHeld === true && params.previousPresentedIndex != null,
        supplementalNeedsYouSessionKeys: params.supplementalNeedsYouSessionKeys,
        workFilter: params.workFilter,
        discoverAvailableKinds: params.discoverAvailableKinds,
        workKindOptions: params.workKindOptions,
        spaceMembership: params.spaceMembership,
        sessionTagIdsBySessionKey: params.sessionTagIdsBySessionKey,
        recordingHiddenSessionKeys: params.recordingHiddenSessionKeys,
        conditionValueCountRequest: params.conditionValueCountRequest,
        previousMembership: params.previousMembership,
        groupCoverage: params.groupCoverage,
        sessionFolderAssignmentsBySessionKey: params.sessionFolderAssignmentsBySessionKey,
        querySectionIdsByServerId: params.querySectionIdsByServerId,
        workspaceRefs: params.workspaceRefs,
        workspaceRefsServerId: params.selection.activeServerId ?? undefined,
        viewerAccountIdByServerId: params.viewerAccountIdByServerId,
        workflowRuns: params.workflowRuns,
        workflowFolderAssignments: params.workflowFolderAssignments,
        foldersByHome,
        workflowRunUnderSessionId: params.workflowRunUnderSessionId,
        resolveSessionRow,
        hideInactiveSessions: params.hideInactiveSessions,
        serverFilteredInactiveServerIds: params.serverFilteredInactiveServerIds,
        corpusStorage: params.corpusStorage,
        pinnedSessionKeysV1: params.pinnedSessionKeysV1,
        sessionListGroupOrderV1: params.sessionListLayoutChoice === 'projects'
            ? params.normalizedGroupOrder
            : params.sessionListGroupOrderV1,
        sessionWorkspaceOrderV1: params.sessionListLayoutChoice === 'projects'
            ? params.normalizedWorkspaceOrder
            : params.sessionWorkspaceOrderV1,
        sessionListLayoutChoice: params.sessionListLayoutChoice,
        sessionListAttentionPlacementV1: params.sessionListAttentionPlacementV1,
        attentionPlacement: {
            mode: 'global',
            standingPolicy: params.sessionAttentionStandingPolicy,
        },
        backgroundWorkAttentionMode: params.backgroundWorkAttentionMode,
        isUnreadByFollowRules: followRuleSource
            ? (session, nowMs) => isSessionUnreadByFollowRules(followRuleSource, session, nowMs) : undefined,
        workingPlacement: {
            mode: 'global',
            retainSessionKeys: params.retainWorkingSessionKeys,
        },
        presentation: {
            enabled: params.selection.enabled,
            presentation: params.selection.presentation,
            selectedServerIds: params.selection.allowedServerIds,
        },
        storageFilter: params.storageFilter,
        nowMs: params.nowMs,
        rowOnlyChangeSinceMembership: params.rowChange?.sessionIds,
    });
    if (params.rowChange) {
        // The projection owner decides whether a known row-level change can keep the arranged list.
        const kept = keepVisibleSessionListProjectionForRowChanges({
            params: computeParams(params.source),
            previous: params.rowChange.previous,
            changedSessionIds: params.rowChange.sessionIds,
            resolvePreviousSessionRow: (serverId, sessionId) => resolveSessionRowFromState(
                params.rowChange!.previousRows, serverId, sessionId, resolveScopeId),
        });
        if (kept) return kept;
    }
    const projectedSource = projectSource();
    const folderSource = projectedSource === params.source && params.baseFolderSource
        ? params.baseFolderSource
        : buildFolderSessionListIndex({ ...params, source: projectedSource });
    return computeVisibleSessionListProjection(computeParams(folderSource.items, folderSource.foldersByHome));
}

export function useVisibleSessionListViewState(
    storageFilter: SessionListStorageFilter = 'all',
    options: VisibleSessionListViewStateOptions = {},
): VisibleSessionListViewState {
    const previousVisibleSessionListIndexRef = React.useRef<ReadonlyArray<SessionListIndexItem> | null>(null);
    const surfaceDataActive = options.sessionListSurfaceDataActive !== false;
    const queryHomes = React.useMemo(() => options.botsRoster === true
        ? options.queryHomes?.map(home => ({ ...home, query: { ...home.query, bot: 'bot' as const, includeInactive: true }, queryMembership: 'rowOnly' as const }))
        : options.queryHomes, [options.botsRoster, options.queryHomes]);
    const { selection, source, ordinarySourceIndex, query } = useVisibleSessionListSourceState({
        enabled: surfaceDataActive,
        queryHomes,
        emptyQuerySelectionComplete: options.emptyQuerySelectionComplete,
        agentTargetDemand: surfaceDataActive && [options.workFilter, options.spaceMembership?.filter]
            .some(filter => Boolean(filter?.agents && filter.agents.include.length + filter.agents.exclude.length > 0)),
    });
    const activeAccountScope = useActiveServerAccountScope();
    const previousWorkFilterRef = React.useRef<SessionListFilterV1 | null>(null);
    const workFilter = React.useMemo(() => {
        const next = normalizeSessionListFilterV1({
            homeServerIds: selection.allowedServerIds.length > 0
                ? selection.allowedServerIds
                : selection.activeServerId ? [selection.activeServerId] : [],
            ...options.workFilter,
            ...(options.botsRoster === true ? { show: ['sessions'], bot: 'bot' } : {}),
        });
        if (previousWorkFilterRef.current && sameStrictJsonValue(previousWorkFilterRef.current, next)) {
            return previousWorkFilterRef.current;
        }
        previousWorkFilterRef.current = next;
        return next;
    }, [options.botsRoster, options.workFilter, selection.activeServerId, selection.allowedServerIds]);
    const hasVisibleKeylessRows = React.useMemo(() => {
        if (!surfaceDataActive || !activeAccountScope || !source) return false;
        const resolveScopeId = captureServerProfileScopeResolver();
        return source.some(item => item.type === 'session'
            && !item.projectKey && areProfileIdentifiersEquivalent(item.serverId, activeAccountScope.serverId, resolveScopeId));
    }, [activeAccountScope, source, surfaceDataActive]);
    const credentialStates = useServerCredentialAccountScopeStates(surfaceDataActive ? workFilter.homeServerIds : EMPTY_SERVER_IDS);
    const viewerBindings = React.useMemo(() => new Map([...credentialStates].flatMap(([serverId, state]) =>
        state.binding ? [[serverId, state.binding] as const] : [])), [credentialStates]);
    const previousViewerAccountIdsRef = React.useRef<Map<string, string> | null>(null);
    const viewerAccountIdByServerId = React.useMemo(() => {
        const accountIds = new Map<string, string>();
        if (surfaceDataActive) {
            for (const serverId of workFilter.homeServerIds) {
                const home = normalizeCredentialScopeServerId(serverId);
                if (!home) continue;
                const accountId = readServerCredentialPresentationAccountId(home, viewerBindings.get(home));
                if (accountId) accountIds.set(home, accountId);
            }
        }
        if (previousViewerAccountIdsRef.current && areViewerAccountScopesEqual(previousViewerAccountIdsRef.current, accountIds)) {
            return previousViewerAccountIdsRef.current;
        }
        previousViewerAccountIdsRef.current = accountIds;
        return accountIds;
    }, [surfaceDataActive, viewerBindings, workFilter.homeServerIds]);
    const attentionSource = React.useMemo(() => {
        if (options.includeNeedsYouEverywhere !== true || !surfaceDataActive || !ordinarySourceIndex) {
            return EMPTY_ATTENTION_SOURCE;
        }
        const resolveScopeId = captureServerProfileScopeResolver();
        const filtered = ordinarySourceIndex.filter(item => item.type === 'session' && (() => {
            const home = resolveScopeId(item.serverId) || item.serverId || '';
            // Captured Home → Account authority fences this already-held corpus before
            // the membership owner can classify it; query proof is never borrowed.
            return viewerBindings.get(home)?.isCurrent() === true;
        })());
        return filtered.length === 0 ? EMPTY_ATTENTION_SOURCE : filtered;
    }, [options.includeNeedsYouEverywhere, ordinarySourceIndex, surfaceDataActive, viewerBindings]);
    const runServerId = activeAccountScope ? normalizeCredentialScopeServerId(activeAccountScope.serverId) : null;
    const includesWorkflowRuns = canSessionListFilterIncludeRunsV1(workFilter)
        && options.spaceMembership?.membership.mode !== 'manual_only'
        && (!options.spaceMembership || canSessionListFilterIncludeRunsV1(options.spaceMembership.filter));
    const discoverKindsFromRows = options.discoverAvailableKinds === true && options.workKindOptions === undefined;
    const discoversWorkflowRuns = discoverKindsFromRows
        ? canSessionListFilterIncludeRunsV1({ ...workFilter, show: SESSION_LIST_KINDS_V1 })
            && options.spaceMembership?.membership.mode !== 'manual_only'
            && (!options.spaceMembership || canSessionListFilterIncludeRunsV1({ ...options.spaceMembership.filter, show: SESSION_LIST_KINDS_V1 }))
        : includesWorkflowRuns;
    const observesRunSupport = surfaceDataActive && options.corpusStorage !== 'archived' && discoversWorkflowRuns;
    const mountedHomes = React.useMemo(() => selection.allowedServerIds.length > 0 ? selection.allowedServerIds
        : selection.activeServerId ? [selection.activeServerId] : EMPTY_SERVER_IDS, [selection.activeServerId, selection.allowedServerIds]);
    const runHomes = React.useMemo(() => workFilter.homeServerIds.filter(serverId =>
        mountedHomes.some(home => normalizeCredentialScopeServerId(home) === normalizeCredentialScopeServerId(serverId))),
    [mountedHomes, workFilter.homeServerIds]);
    const runAvailability = useSessionListFeatureHomeAvailabilityByServerId('workflows', runHomes, observesRunSupport);
    const runSelectionId = runServerId === null ? undefined : runHomes.find(serverId =>
        normalizeCredentialScopeServerId(serverId) === runServerId);
    const workflowRunsEnabled = observesRunSupport && runSelectionId !== undefined
        && runAvailability[runSelectionId] === true
        && runServerId === normalizeCredentialScopeServerId(selection.activeServerId);
    const workflowRunUnderSessionId = workFilter.underSessionId ?? options.spaceMembership?.filter.underSessionId;
    const windowId = workflowRunUnderSessionId ? `under:${workflowRunUnderSessionId}` as const : 'all';
    const workflowWindow = useWorkflowRunWindow(windowId, { enabled: workflowRunsEnabled });
    const lifetimes = React.useMemo(() => {
        const next = new Set<ServerAccountScopeLifetime>();
        if (observesRunSupport) for (const serverId of runHomes) {
            if (serverId === runSelectionId || runAvailability[serverId] !== true) continue;
            const binding = viewerBindings.get(normalizeCredentialScopeServerId(serverId));
            if (binding?.isCurrent()) next.add(readServerAccountScopeOwnerLifetime(binding));
        }
        return [...next];
    }, [observesRunSupport, runAvailability, runHomes, runSelectionId, viewerBindings]);
    const { addressedWindows, loadMore: loadMoreAddressedRuns, retryFailed } = useAddressedWorkflowRunWindows(windowId, lifetimes);
    const addressedWorkflowRunWindows = React.useMemo(() => addressedWindows.length > 0
        ? new Map(addressedWindows.map(window => [normalizeCredentialScopeServerId(window.lifetime.scope.serverId), window]))
        : undefined, [addressedWindows]);
    const workflowRunWindow = workflowRunsEnabled && includesWorkflowRuns && !workflowWindow.unsupported ? workflowWindow : undefined;
    const answersByServerId = React.useMemo(() => {
        const answers = new Map<string, WorkflowRunHomeAnswer>();
        if (!observesRunSupport || !includesWorkflowRuns) return answers;
        for (const serverId of runHomes) {
            const availability = runAvailability[serverId];
            if (availability === false) { answers.set(serverId, 'ready'); continue; }
            if (availability === 'offline' || availability === 'error') { answers.set(serverId, availability); continue; }
            const scopeId = normalizeCredentialScopeServerId(serverId);
            const addressedWindow = addressedWorkflowRunWindows?.get(scopeId);
            const activeReader = serverId === runSelectionId && workflowRunsEnabled;
            const status = activeReader ? workflowWindow.status : addressedWindow?.status;
            if (addressedWindow?.loadMoreFailed) { answers.set(serverId, 'error'); continue; }
            if ((activeReader && workflowWindow.unsupported) || status === 'loaded' || status === 'unsupported') {
                answers.set(serverId, 'ready');
                continue;
            }
            if (status === 'failed') { answers.set(serverId, 'error'); continue; }
            const credentialState = credentialStates.get(scopeId)?.resolution.kind;
            answers.set(serverId, credentialState === 'signed_out' || credentialState === 'unavailable' ? 'error' : 'loading');
        }
        return answers;
    }, [addressedWorkflowRunWindows, credentialStates, includesWorkflowRuns, observesRunSupport, runAvailability, runHomes, runSelectionId, workflowRunsEnabled, workflowWindow.status, workflowWindow.unsupported]);
    const retryWorkflowRunHomes = React.useCallback(async () => {
        for (const serverId of runHomes) {
            if (runAvailability[serverId] === true
                && credentialStates.get(normalizeCredentialScopeServerId(serverId))?.resolution.kind === 'unavailable') {
                retryServerCredentialAccountScope(serverId);
            }
        }
        const results = await Promise.all([
            retryFailed(),
            ...runHomes.filter(serverId => runAvailability[serverId] === 'offline' || runAvailability[serverId] === 'error')
                .map(async serverId => { await retryServerFeaturesSnapshot({ serverId }); return undefined; }),
        ]);
        return results.find(result => result !== undefined);
    }, [credentialStates, retryFailed, runAvailability, runHomes]);
    const hasMoreRuns = workflowRunWindow?.hasMore === true || addressedWindows.some(window => window.hasMore);
    const loadingMoreRuns = workflowRunWindow?.loadingMore === true || addressedWindows.some(window => window.loadingMore);
    const loadMoreWorkflowRunHomes = includesWorkflowRuns ? loadMoreAddressedRuns : undefined;
    const resolveRunCoverage = (runFactsUnavailable: boolean) => {
        if (!observesRunSupport || !includesWorkflowRuns) return undefined;
        return resolveWorkflowRunHomeCoverage({
            selectedHomeServerIds: workFilter.homeServerIds,
            mountedHomeServerIds: mountedHomes,
            answersByServerId,
            pagination: hasMoreRuns || loadingMoreRuns ? { hasMore: hasMoreRuns } : undefined,
            runFactsUnavailable: runFactsUnavailable || workflowWindow.rows.some(row => row.summary === null)
                || addressedWindows.some(window => window.rows.some(row => row.summary === null)),
        });
    };
    const previousWorkflowRunsRef = React.useRef<VisibleSessionListProjectionInputs['workflowRuns']>(EMPTY_WORKFLOW_RUNS);
    const workflowRuns = React.useMemo<VisibleSessionListProjectionInputs['workflowRuns']>(() => {
        const next = addressedWindows.flatMap(({ lifetime, rows }) => {
            const serverId = normalizeCredentialScopeServerId(lifetime.scope.serverId);
            return rows.flatMap(row => row.summary ? [{ serverId, summary: row.summary }] : []);
        });
        if (workflowRunsEnabled && runServerId) {
            for (const row of workflowWindow.rows) {
                if (row.summary) next.push({ serverId: runServerId, summary: row.summary });
            }
        }
        const previous = previousWorkflowRunsRef.current;
        if (
            previous.length === next.length
            && previous.every((entry, index) => entry.serverId === next[index]!.serverId && entry.summary === next[index]!.summary)
        ) {
            return previous;
        }
        previousWorkflowRunsRef.current = next;
        return next;
    }, [addressedWindows, runServerId, workflowRunsEnabled, workflowWindow.rows]);
    const hideInactiveSessions = useSettingsSelector(React.useCallback(settings => (
        options.botsRoster === true || options.corpusStorage === 'archived' ? false
            : workFilter.includeInactive === undefined ? settings.hideInactiveSessions === true : !workFilter.includeInactive
    ), [options.botsRoster, options.corpusStorage, workFilter.includeInactive]), ['hideInactiveSessions']);
    // Every Home whose membership was applied by the strict query already answered
    // `includeInactive` server-side, so an inactive row it returned is one the
    // server's attention predicate deliberately admitted. Homes still served by the
    // released GET adapter are absent here and keep the incumbent client rule.
    const queryStatesByServerId = query.statesByServerId;
    const previousQueryProofsRef = React.useRef<{
        querySectionIdsByServerId: ReadonlyMap<string, readonly string[]>;
        fixedTeamQueryServerIds: ReadonlySet<string>;
    }>({
        querySectionIdsByServerId: EMPTY_SECTION_QUERY_PROOFS,
        fixedTeamQueryServerIds: EMPTY_TEAM_QUERY_SERVER_IDS,
    });
    const { querySectionIdsByServerId, fixedTeamQueryServerIds } = React.useMemo(() => {
        if (!query.active) {
            previousQueryProofsRef.current = {
                querySectionIdsByServerId: EMPTY_SECTION_QUERY_PROOFS,
                fixedTeamQueryServerIds: EMPTY_TEAM_QUERY_SERVER_IDS,
            };
            return previousQueryProofsRef.current;
        }
        const resolveScopeId = captureServerProfileScopeResolver();
        const proof = new Map<string, readonly string[]>();
        const teamProof = new Set<string>();
        for (const home of queryHomes ?? []) {
            const homeId = resolveScopeId(home.serverId) || home.serverId;
            const state = queryStatesByServerId[homeId] ?? queryStatesByServerId[home.serverId];
            if (isExactSessionListQueryApplied(state, buildSessionListQueryKey(home.serverId, home.query))) {
                if (home.query.folderIds !== undefined) proof.set(homeId, home.query.folderIds);
                const team = options.fixedTeam;
                if (team && viewerBindings.get(homeId)?.isCurrent() === true
                    && areProfileIdentifiersEquivalent(team.serverId, home.serverId, resolveScopeId)
                    && home.query.audiences.include.length > 0 && home.query.audiences.include.every(audience => audience.kind !== 'outside_teams'
                        && audience.teamId === team.teamId)) teamProof.add(homeId);
            }
        }
        const nextProof: ReadonlyMap<string, readonly string[]> = proof.size === 0 ? EMPTY_SECTION_QUERY_PROOFS : proof;
        const nextTeamProof: ReadonlySet<string> = teamProof.size === 0 ? EMPTY_TEAM_QUERY_SERVER_IDS : teamProof;
        const previous = previousQueryProofsRef.current;
        const stableProof = areSectionQueryProofsEqual(previous.querySectionIdsByServerId, nextProof)
            ? previous.querySectionIdsByServerId
            : nextProof;
        const stableTeamProof = areSetsEqual(previous.fixedTeamQueryServerIds, nextTeamProof)
            ? previous.fixedTeamQueryServerIds
            : nextTeamProof;
        if (stableProof === previous.querySectionIdsByServerId && stableTeamProof === previous.fixedTeamQueryServerIds) {
            return previous;
        }
        previousQueryProofsRef.current = {
            querySectionIdsByServerId: stableProof,
            fixedTeamQueryServerIds: stableTeamProof,
        };
        return previousQueryProofsRef.current;
    }, [query.active, queryHomes, queryStatesByServerId, options.fixedTeam, viewerBindings]);
    const previousServerFilteredInactiveRef = React.useRef<ReadonlySet<string> | null>(null);
    const serverFilteredInactiveServerIds = React.useMemo(() => {
        if (!query.active) {
            previousServerFilteredInactiveRef.current = null;
            return null;
        }
        const resolveScopeId = captureServerProfileScopeResolver();
        const serverIds = new Set<string>();
        for (const [serverId, state] of Object.entries(queryStatesByServerId)) {
            if (state?.appliedSourceKind === 'query'
                && queryHomes?.some((home) => areProfileIdentifiersEquivalent(home.serverId, serverId, resolveScopeId)
                    && home.query.includeInactive === false)) serverIds.add(serverId);
        }
        const next = serverIds.size > 0 ? serverIds : null;
        if (areSetsEqual(previousServerFilteredInactiveRef.current, next)) {
            return previousServerFilteredInactiveRef.current;
        }
        previousServerFilteredInactiveRef.current = next;
        return next;
    }, [queryHomes, query.active, queryStatesByServerId]);
    const inactiveQueryEvidence = React.useMemo<VisibleSessionListProjectionInputs['inactiveQueryEvidence']>(() => {
        if (!hideInactiveSessions || !query.active || !query.coverageComplete || !ordinarySourceIndex?.length) return null;
        const resolveScopeId = captureServerProfileScopeResolver();
        const queriesByHome = new Map<string, Readonly<{ filtered: SessionListQueryV1; unfiltered: SessionListQueryV1 }>>();
        for (const home of queryHomes ?? []) {
            const homeId = resolveScopeId(home.serverId) || home.serverId;
            const state = queryStatesByServerId[homeId] ?? queryStatesByServerId[home.serverId];
            if (home.query.includeInactive || !isSessionListQueryRowPlaceable(home.query)
                || viewerBindings.get(homeId)?.isCurrent() !== true
                || state?.appliedSourceKind !== 'query'
                || state.appliedQueryKey !== buildSessionListQueryKey(home.serverId, home.query)) continue;
            queriesByHome.set(homeId, { filtered: home.query, unfiltered: { ...home.query, includeInactive: true } });
        }
        return queriesByHome.size > 0 ? { ordinaryRows: ordinarySourceIndex, queriesByHome } : null;
    }, [hideInactiveSessions, ordinarySourceIndex, query.active, query.coverageComplete, queryHomes, queryStatesByServerId, viewerBindings]);
    const savedSessionListLayoutChoice = useSessionListLayoutChoice();
    const sessionListLayoutChoice = options.layout ?? savedSessionListLayoutChoice;
    const backgroundWorkAttentionMode = normalizeSessionListBackgroundWorkAttentionMode(useSetting('sessionListBackgroundWorkAttentionModeV1'));
    const storedCollapsedGroupKeysV1 = useCollapsedGroupKeys(options.collapseContextKey === undefined
        ? EMPTY_COLLAPSE_KEYS : buildSessionListCollapseKey(options.collapseContextKey, ''));
    const collapsedGroupKeysV1 = React.useMemo(() => options.collapseContextKey === undefined
        ? EMPTY_COLLAPSED_GROUPS : readSessionListCollapsedGroups(storedCollapsedGroupKeysV1, options.collapseContextKey),
    [options.collapseContextKey, storedCollapsedGroupKeysV1]);
    const previousOrganizationServerIdsRef = React.useRef<readonly string[]>(EMPTY_SERVER_IDS);
    const organizationServerIds = React.useMemo(() => {
        const next = resolveSessionListOrganizationServerIds({
            queryHomeServerIds: options.queryHomes?.filter(home => home.mounted !== false).map(home => home.serverId),
            allowedServerIds: selection.allowedServerIds,
            activeServerId: selection.activeServerId,
        });
        if (areStringListsEqual(previousOrganizationServerIdsRef.current, next)) {
            return previousOrganizationServerIdsRef.current;
        }
        previousOrganizationServerIdsRef.current = next;
        return next;
    }, [options.queryHomes, selection.activeServerId, selection.allowedServerIds]);
    const activeOrganizationServerIds = surfaceDataActive ? organizationServerIds : EMPTY_SERVER_IDS;
    const organizationProjectionServerIds = React.useMemo(() => surfaceDataActive && options.organizationFilterHomes?.length
        ? [...new Set([...activeOrganizationServerIds, ...options.organizationFilterHomes.map(home => home.serverId)])]
        : activeOrganizationServerIds, [activeOrganizationServerIds, options.organizationFilterHomes, surfaceDataActive]);
    const organizationProjectionsByServerId = useSessionOrganizationProjections(organizationProjectionServerIds);
    const folderFeatureSupportByServerId = useSessionListFeatureHomeSupportByServerId(
        'sessions',
        activeOrganizationServerIds,
        surfaceDataActive,
    );
    const folderFeatureEnabledServerIds = React.useMemo(() => {
        if (activeOrganizationServerIds.length === 0) return EMPTY_SERVER_IDS;
        let allEnabled = true;
        for (let i = 0; i < activeOrganizationServerIds.length; i += 1) {
            if (folderFeatureSupportByServerId[activeOrganizationServerIds[i]!] !== true) {
                allEnabled = false;
                break;
            }
        }
        if (allEnabled) return activeOrganizationServerIds;
        const filtered = activeOrganizationServerIds.filter((serverId) => folderFeatureSupportByServerId[serverId] === true);
        return filtered.length === 0 ? EMPTY_SERVER_IDS : filtered;
    }, [activeOrganizationServerIds, folderFeatureSupportByServerId]);
    const sessionFoldersFeatureEnabled = folderFeatureEnabledServerIds.length > 0;
    const organizationListViewState = React.useMemo(() => activeOrganizationServerIds.length === 0
        ? EMPTY_SESSION_ORGANIZATION_LIST_VIEW_STATE
        : buildSessionOrganizationListViewStateForServers({
            serverIds: activeOrganizationServerIds,
            projectionsByServerId: organizationProjectionsByServerId,
            folderPresentationServerIds: folderFeatureEnabledServerIds,
        }), [activeOrganizationServerIds, folderFeatureEnabledServerIds, organizationProjectionsByServerId]);
    // One owner for both halves of the Keep in Needs attention inputs: the band
    // mode the action depends on, and the account default joined with the
    // per-session overrides this projection already holds.
    const attentionStanding = useSessionAttentionStandingInputs(
        organizationListViewState.attentionStandingOverridesBySessionKey,
    );
    // The Bot roster supplies its own activity ordering and counts qualified entities, not column mirrors.
    const sessionListAttentionPlacementV1 = options.botsRoster === true ? 'inPlace' : attentionStanding.placementMode;
    const sessionAttentionStandingPolicy = attentionStanding.policy;
    // Unread moves a Session with background work only in this mode; the rows read their own Follow choices.
    const followRuleSource = useSessionFollowRuleMatchSource(surfaceDataActive
        && backgroundWorkAttentionMode === 'showUnread' && sessionListAttentionPlacementV1 !== 'inPlace');
    const pinnedSessionKeysV1 = organizationListViewState.pinnedSessionKeysV1 as PinnedSessionKeysV1;
    const sessionListGroupOrderV1 = organizationListViewState.sessionListGroupOrderV1;
    const sessionWorkspaceOrderV1 = organizationListViewState.sessionWorkspaceOrderV1;
    const sessionFolders = organizationListViewState.folderPresentation.sessionFoldersV1;
    const hasProjectFolders = React.useMemo(() => sessionFolders.folders.some(folder => folder.workspace !== null), [sessionFolders]);
    const workspaceRefs = useProjectAccountWorkspaceRefs(surfaceDataActive && (sessionListLayoutChoice === 'projects'
        || hasVisibleKeylessRows || hasProjectFolders
        || [workFilter, options.spaceMembership?.filter].some(filter => Boolean(filter?.projects
            && filter.projects.include.length + filter.projects.exclude.length > 0))));
    const sessionFolderAssignmentsBySessionKey = organizationListViewState.folderPresentation.sessionFolderAssignmentsBySessionKey;
    const readsWorkflowFolders = includesWorkflowRuns && runServerId !== null && folderFeatureEnabledServerIds.includes(runServerId)
        && workflowRuns.some(run => run.summary.sourceArtifactId !== null);
    const accountLifetime = useActiveServerAccountScopeLifetime(readsWorkflowFolders);
    const workflowFolderIds = useWorkflowFolderAssignments(accountLifetime, readsWorkflowFolders);
    const workflowFolderAssignments = React.useMemo(() => workflowFolderIds && accountLifetime
        ? { serverId: accountLifetime.scope.serverId, assignments: workflowFolderIds } : undefined,
    [accountLifetime, workflowFolderIds]);
    const previousVisibleSessionListIndexForRetention = resolvePreviousVisibleSessionListIndexForRetention(
        previousVisibleSessionListIndexRef.current,
        options.retainedVisibleSessionListIndex,
    );
    const previousRetentionIndexRef = React.useRef(previousVisibleSessionListIndexForRetention);
    previousRetentionIndexRef.current = previousVisibleSessionListIndexForRetention;
    const rawRetainWorkingSessionKeys = surfaceDataActive
        ? resolveRetainedWorkingSessionKeys(previousVisibleSessionListIndexForRetention)
        : EMPTY_SERVER_IDS;
    const stableRetainWorkingSessionKeysRef = React.useRef<ReadonlyArray<string>>(rawRetainWorkingSessionKeys);
    if (!areStringListsEqual(stableRetainWorkingSessionKeysRef.current, rawRetainWorkingSessionKeys)) {
        stableRetainWorkingSessionKeysRef.current = rawRetainWorkingSessionKeys;
    }
    const retainWorkingSessionKeys = stableRetainWorkingSessionKeysRef.current;
    const baseFolderSource = React.useMemo(() => {
        if (!surfaceDataActive || (!source && sessionFolders.folders.length === 0)) return undefined;
        return buildFolderSessionListIndex({
            source: source ?? EMPTY_SOURCE_ITEMS,
            workspaceRefs,
            sessionFolders,
            sessionFolderAssignmentsBySessionKey,
        });
    }, [sessionFolderAssignmentsBySessionKey, sessionFolders, source, surfaceDataActive, workspaceRefs]);

    const normalizedGroupOrder = React.useMemo(() => {
        if (!surfaceDataActive || !baseFolderSource) return sessionListGroupOrderV1;
        if (sessionListLayoutChoice !== 'projects') return sessionListGroupOrderV1;
        return normalizeSessionListGroupOrderV1ForIndexSource({
            source: baseFolderSource.items,
            pinnedSessionKeysV1,
            sessionListGroupOrderV1,
        });
    }, [
        baseFolderSource,
        pinnedSessionKeysV1,
        sessionListGroupOrderV1,
        sessionListLayoutChoice,
        surfaceDataActive,
    ]);

    const normalizedWorkspaceOrder = React.useMemo(() => {
        if (!surfaceDataActive || !source) return sessionWorkspaceOrderV1;
        if (sessionListLayoutChoice !== 'projects') return sessionWorkspaceOrderV1;
        return normalizeSessionWorkspaceOrderV1ForSource({
            source,
            sessionWorkspaceOrderV1,
            workspaceRefs,
            workspaceRefsServerId: selection.activeServerId ?? undefined,
        });
    }, [sessionListLayoutChoice, sessionWorkspaceOrderV1, source, surfaceDataActive, workspaceRefs, selection.activeServerId]);

    // Shared session-list runtime clock: placement and per-row working
    // indicators must derive freshness from the same timestamp in the same
    // render cycle. This hook subscribes to the canonical clock and (below)
    // contributes the earliest freshness expiry of the visible rows as its
    // wake horizon so the index recomputes exactly when placement can change
    // without a store update.
    const runtimeWakeToken = React.useMemo<object>(() => ({}), []);
    const runtimeNowMs = useSessionListRuntimeNowMs(surfaceDataActive, undefined, runtimeWakeToken);

    // Source availability is known before membership. Fact unavailability joins
    // the same owner after projection, rather than creating a cyclic input.
    const runSourceCoverage = resolveRunCoverage(false);
    const groupCoverage = (!workFilter.show.includes('sessions') || query.coverageComplete)
        && (!includesWorkflowRuns || options.corpusStorage === 'archived'
            || runSourceCoverage?.coversSelection === true)
        ? 'complete' as const : 'partial' as const;

    const recordingHiddenSessionKeys = useSessionListRecordingPrivacy(organizationListViewState, surfaceDataActive);

    const projectionInputs = React.useMemo<Omit<VisibleSessionListProjectionInputs, 'sessionRowStateByServerId'>>(() => ({
        source: source ?? EMPTY_SOURCE_ITEMS,
        inactiveQueryEvidence,
        attentionSource,
        includeNeedsYouEverywhere: options.includeNeedsYouEverywhere === true,
        fixedTeam: options.fixedTeam,
        fixedTeamQueryServerIds,
        attentionInteractionHeld: options.attentionInteractionHeld === true,
        supplementalNeedsYouSessionKeys: options.supplementalNeedsYouSessionKeys,
        workFilter,
        spaceMembership: options.spaceMembership,
        discoverAvailableKinds: discoverKindsFromRows,
        workKindOptions: options.workKindOptions,
        sessionTagIdsBySessionKey: organizationListViewState.sessionTagIdsBySessionKey,
        recordingHiddenSessionKeys,
        conditionValueCountRequest: surfaceDataActive ? options.conditionValueCountRequest : undefined,
        groupCoverage,
        querySectionIdsByServerId,
        workspaceRefs,
        viewerAccountIdByServerId,
        workflowRuns,
        workflowFolderAssignments,
        workflowRunUnderSessionId: workflowRunsEnabled ? workflowRunUnderSessionId : undefined,
        hideInactiveSessions: hideInactiveSessions === true,
        serverFilteredInactiveServerIds,
        corpusStorage: options.corpusStorage ?? 'active',
        pinnedSessionKeysV1,
        sessionListLayoutChoice,
        sessionListAttentionPlacementV1,
        sessionAttentionStandingPolicy,
        backgroundWorkAttentionMode,
        followRuleSource,
        normalizedGroupOrder,
        sessionListGroupOrderV1,
        normalizedWorkspaceOrder,
        sessionWorkspaceOrderV1,
        collapsedGroupKeysV1,
        sessionFoldersFeatureEnabled,
        selection,
        storageFilter,
        sessionFolders,
        sessionFolderAssignmentsBySessionKey,
        retainWorkingSessionKeys,
    }), [
        collapsedGroupKeysV1,
        hideInactiveSessions,
        inactiveQueryEvidence,
        normalizedGroupOrder,
        normalizedWorkspaceOrder,
        options.corpusStorage,
        options.spaceMembership,
        discoverKindsFromRows,
        options.workKindOptions,
        organizationListViewState.sessionTagIdsBySessionKey,
        recordingHiddenSessionKeys,
        workflowRunUnderSessionId,
        options.attentionInteractionHeld,
        options.supplementalNeedsYouSessionKeys,
        options.includeNeedsYouEverywhere,
        options.fixedTeam,
        fixedTeamQueryServerIds,
        attentionSource,
        pinnedSessionKeysV1,
        retainWorkingSessionKeys,
        selection,
        serverFilteredInactiveServerIds,
        sessionAttentionStandingPolicy,
        sessionFolderAssignmentsBySessionKey,
        sessionFoldersFeatureEnabled,
        sessionFolders,
        sessionListGroupOrderV1,
        sessionListLayoutChoice,
        sessionListAttentionPlacementV1,
        backgroundWorkAttentionMode,
        followRuleSource,
        sessionWorkspaceOrderV1,
        source,
        storageFilter,
        workFilter,
        options.conditionValueCountRequest,
        surfaceDataActive,
        groupCoverage,
        querySectionIdsByServerId,
        workspaceRefs,
        viewerAccountIdByServerId,
        workflowRuns,
        workflowFolderAssignments,
    ]);

    // Select the ordered structure and its wake horizon before notifying React.
    // Row content belongs to the keyed row boundaries; an unchanged list must
    // not execute the list/sidebar subtree merely to discover it is unchanged.
    const selectProjection = React.useMemo(() => {
        let previousIndex = previousRetentionIndexRef.current;
        let seenRetentionIndex = previousIndex;
        return (sessionRowStateByServerId: ReturnType<typeof useSessionListRowsByServerId>, rowChanges: SessionListRowChanges | null) => {
            if (previousRetentionIndexRef.current !== seenRetentionIndex) {
                seenRetentionIndex = previousRetentionIndexRef.current;
                previousIndex = seenRetentionIndex;
            }
            const inputs = { ...projectionInputs, sessionRowStateByServerId };
            const cachedProjection = previousIndex
                ? retainedVisibleSessionListProjections.get(previousIndex)
                : undefined;
            // An inactive consumer keeps its last presentation without deriving
            // rows. The last active inputs stay in the cache so reactivation sees
            // every change made while this surface was inactive.
            if (!surfaceDataActive) {
                return {
                    visibleSessionListIndex: previousIndex,
                    nextRuntimeFreshnessAtMs: null,
                    hasHiddenInactiveSessions: cachedProjection?.hasHiddenInactiveSessions ?? false,
                    filterResult: cachedProjection?.filterResult ?? UNAVAILABLE_FILTER_RESULT,
                    conditionValueCounts: cachedProjection?.conditionValueCounts,
                    availableKinds: cachedProjection?.availableKinds,
                    filterMatchedEntityIds: cachedProjection?.filterMatchedEntityIds ?? EMPTY_FILTER_ENTITY_IDS,
                    filterAttentionSupplementEntityIds: cachedProjection?.filterAttentionSupplementEntityIds ?? EMPTY_FILTER_ENTITY_IDS,
                    runFactsUnavailable: cachedProjection?.membership.runFactsUnavailable ?? false,
                };
            }
            const cachedValid = Boolean(
                previousIndex
                && cachedProjection
                && cachedProjection.collapseContextKey === options.collapseContextKey
                && (cachedProjection.validUntilMs === null || runtimeNowMs < cachedProjection.validUntilMs),
            );
            const nonRowInputsEqual = cachedValid && cachedProjection !== undefined
                && (cachedProjection.nonRowInputs === projectionInputs
                    || areNonRowProjectionInputsEqual(cachedProjection.inputs, inputs));
            if (
                nonRowInputsEqual
                && previousIndex
                && cachedProjection
                && areSessionListRowSourcesEqual(cachedProjection.inputs.sessionRowStateByServerId, sessionRowStateByServerId, inputs.source, rowChanges)
                && areSessionListRowSourcesEqual(cachedProjection.inputs.sessionRowStateByServerId, sessionRowStateByServerId, inputs.attentionSource ?? EMPTY_ATTENTION_SOURCE, rowChanges)
                && (!inputs.inactiveQueryEvidence || previousIndex.some(item => item.type === 'session')
                    || areSessionListRowSourcesEqual(cachedProjection.inputs.sessionRowStateByServerId, sessionRowStateByServerId,
                        inputs.inactiveQueryEvidence.ordinaryRows, rowChanges))
            ) {
                syncPerformanceTelemetry.count('sync.sessions.list.visible.retainedProjectionReused', {
                    items: previousIndex.length,
                });
                // Equal inputs: keep this projection current at these rows, so the next delta applies to them.
                if (cachedProjection.inputs.sessionRowStateByServerId !== sessionRowStateByServerId
                    || cachedProjection.nonRowInputs !== projectionInputs) {
                    retainedVisibleSessionListProjections.set(previousIndex, { ...cachedProjection, nonRowInputs: projectionInputs, inputs });
                }
                return {
                    visibleSessionListIndex: previousIndex,
                    nextRuntimeFreshnessAtMs: cachedProjection.validUntilMs,
                    hasHiddenInactiveSessions: cachedProjection.hasHiddenInactiveSessions,
                    filterResult: cachedProjection.filterResult,
                    conditionValueCounts: cachedProjection.conditionValueCounts,
                    availableKinds: cachedProjection.availableKinds,
                    filterMatchedEntityIds: cachedProjection.filterMatchedEntityIds,
                    filterAttentionSupplementEntityIds: cachedProjection.filterAttentionSupplementEntityIds,
                    runFactsUnavailable: cachedProjection.membership.runFactsUnavailable,
                };
            }
            // A known row-level change: the store's delta names the rows changed since this projection's
            // rows, and every other input is unchanged. The projection owner then updates per row.
            const rowChange = nonRowInputsEqual && previousIndex && cachedProjection && rowChanges
                && rowChanges.previousRows === cachedProjection.inputs.sessionRowStateByServerId
                ? { sessionIds: rowChanges.sessionIds, previousRows: rowChanges.previousRows, previous: {
                    // Read-only here: the owner returns it as the kept list, never mutates it.
                    items: previousIndex as SessionListIndexItem[], membership: cachedProjection.membership, filterResult: cachedProjection.filterResult,
                    matchedEntityIds: cachedProjection.filterMatchedEntityIds,
                    attentionSupplementEntityIds: cachedProjection.filterAttentionSupplementEntityIds,
                    conditionValueCounts: cachedProjection.conditionValueCounts,
                    availableKinds: cachedProjection.availableKinds,
                } } : undefined;
            const resolveScopeId = captureServerProfileScopeResolver();
            const projection = !source && workflowRuns.length === 0 && (!workflowRunWindow || workflowRunWindow.status === 'loading')
                ? null : buildVisibleSessionListIndex({
                        ...inputs,
                        baseFolderSource,
                        resolveScopeId,
                        rowChange,
                        previousMembership: cachedProjection?.membership,
                        // Explicit scope/view changes seed a new presentation. Row
                        // updates and interaction changes retain the mounted order.
                        previousPresentedIndex: cachedProjection
                            && cachedProjection.collapseContextKey === options.collapseContextKey
                            && cachedProjection.inputs.sessionListLayoutChoice === inputs.sessionListLayoutChoice
                            && cachedProjection.inputs.sessionListAttentionPlacementV1 === inputs.sessionListAttentionPlacementV1
                            && cachedProjection.inputs.corpusStorage === inputs.corpusStorage
                            && cachedProjection.inputs.storageFilter === inputs.storageFilter
                            && (nonRowInputsEqual || (
                                areViewerAccountScopesEqual(cachedProjection.inputs.viewerAccountIdByServerId, inputs.viewerAccountIdByServerId)
                                && (cachedProjection.inputs.workFilter === inputs.workFilter || sameStrictJsonValue(cachedProjection.inputs.workFilter, inputs.workFilter))
                                && (cachedProjection.inputs.spaceMembership === inputs.spaceMembership || sameStrictJsonValue(cachedProjection.inputs.spaceMembership, inputs.spaceMembership))
                            ))
                            ? previousIndex : undefined,
                        nowMs: runtimeNowMs,
                    });
            const visibleSessionListIndex = projection
                ? reuseStableVisibleSessionListIndex(previousIndex, projection.items) : source;
            const nextFilterResult = projection?.filterResult ?? UNAVAILABLE_FILTER_RESULT;
            const filterResult = cachedProjection && cachedProjection.filterResult.matchedCount === nextFilterResult.matchedCount
                && cachedProjection.filterResult.coverage === nextFilterResult.coverage
                && cachedProjection.filterResult.attentionSupplementCount === nextFilterResult.attentionSupplementCount
                ? cachedProjection.filterResult : nextFilterResult;
            const retainEntityIds = (next: ReadonlySet<string>, previous?: ReadonlySet<string>) => previous
                && previous.size === next.size && [...next].every(id => previous.has(id)) ? previous : next;
            const filterMatchedEntityIds = retainEntityIds(projection?.matchedEntityIds ?? EMPTY_FILTER_ENTITY_IDS,
                cachedProjection?.filterMatchedEntityIds);
            const filterAttentionSupplementEntityIds = retainEntityIds(projection?.attentionSupplementEntityIds ?? EMPTY_FILTER_ENTITY_IDS,
                cachedProjection?.filterAttentionSupplementEntityIds);
            let rowAndReminderDeadlineMs = visibleSessionListIndex
                ? resolveNextSessionAttentionReminderWakeAtMs(sessionAttentionStandingPolicy, runtimeNowMs) : null;
            if (
                rowChange
                && visibleSessionListIndex === previousIndex
                && visibleSessionListIndex
                && cachedProjection
                && cachedProjection.rowAndReminderDeadlineMs === null
                && cachedProjection.inputs.sessionAttentionStandingPolicy === sessionAttentionStandingPolicy
            ) {
                const bySessionId = readSessionItemsBySessionId(visibleSessionListIndex);
                for (const changedSessionId of rowChange.sessionIds) {
                    const items = bySessionId.get(changedSessionId);
                    if (!items) continue;
                    for (let i = 0; i < items.length; i += 1) {
                        const item = items[i]!;
                        const row = readSessionListRowForServerId(sessionRowStateByServerId, item.serverId, item.sessionId, resolveScopeId);
                        if (!row) continue;
                        const expiresAtMs = readSessionListRowNextFreshnessAtMs(row, runtimeNowMs);
                        if (expiresAtMs !== null) rowAndReminderDeadlineMs = rowAndReminderDeadlineMs === null
                            ? expiresAtMs : Math.min(rowAndReminderDeadlineMs, expiresAtMs);
                    }
                }
            } else {
                for (const item of visibleSessionListIndex ?? []) {
                    if (item.type !== 'session') continue;
                    const row = readSessionListRowForServerId(sessionRowStateByServerId, item.serverId, item.sessionId, resolveScopeId);
                    if (!row) continue;
                    const expiresAtMs = readSessionListRowNextFreshnessAtMs(row, runtimeNowMs);
                    if (expiresAtMs !== null) rowAndReminderDeadlineMs = rowAndReminderDeadlineMs === null
                        ? expiresAtMs : Math.min(rowAndReminderDeadlineMs, expiresAtMs);
                }
            }
            let dateHeadingDeadlineMs: number | null = null;
            if (sessionListLayoutChoice === 'recent_activity') {
                const reuseDateDeadline = cachedValid && cachedProjection && visibleSessionListIndex === previousIndex
                    && cachedProjection.inputs.sessionListLayoutChoice === sessionListLayoutChoice;
                dateHeadingDeadlineMs = reuseDateDeadline
                    ? cachedProjection.dateHeadingDeadlineMs
                    : visibleSessionListIndex?.some(item => item.type === 'header' && item.headerKind === 'date')
                        ? startOfNextLocalDayMs(runtimeNowMs) : null;
            }
            const nextAtMs = rowAndReminderDeadlineMs === null ? dateHeadingDeadlineMs
                : dateHeadingDeadlineMs === null ? rowAndReminderDeadlineMs
                    : Math.min(rowAndReminderDeadlineMs, dateHeadingDeadlineMs);
            let hasHiddenInactiveSessions = false;
            if (source && hideInactiveSessions && countSessionItems(visibleSessionListIndex) === 0) {
                // A strict query can omit rows before local filters run. Restore only rows
                // that the applied Home query would admit with activity filtering lifted.
                const evidence = inputs.inactiveQueryEvidence;
                const omittedRows = evidence?.ordinaryRows.filter(item => {
                    if (item.type !== 'session' || !item.serverId) return false;
                    const home = evidence.queriesByHome.get(resolveScopeId(item.serverId) || item.serverId);
                    if (!home) return false;
                    const row = resolveSessionRowFromState(sessionRowStateByServerId, item.serverId, item.sessionId, resolveScopeId);
                    const facts = row && readSessionListRowPlacementFacts(row);
                    return facts !== null
                        && resolveSessionListQueryRowMembership(home.filtered, facts) === false
                        && resolveSessionListQueryRowMembership(home.unfiltered, facts) === true;
                });
                hasHiddenInactiveSessions = countSessionItems(buildVisibleSessionListIndex({
                    ...inputs,
                    source: omittedRows?.length ? [...source, ...omittedRows] : source,
                    hideInactiveSessions: false,
                    previousMembership: projection?.membership,
                    nowMs: runtimeNowMs,
                }).items) > 0;
            }
            if (visibleSessionListIndex && projection) {
                retainedVisibleSessionListProjections.set(visibleSessionListIndex, {
                    nonRowInputs: projectionInputs,
                    inputs,
                    collapseContextKey: options.collapseContextKey,
                    validUntilMs: nextAtMs,
                    rowAndReminderDeadlineMs,
                    dateHeadingDeadlineMs,
                    hasHiddenInactiveSessions,
                    filterResult,
                    conditionValueCounts: projection.conditionValueCounts,
                    availableKinds: projection.availableKinds,
                    filterMatchedEntityIds,
                    filterAttentionSupplementEntityIds,
                    membership: projection.membership,
                });
            }
            previousIndex = visibleSessionListIndex;
            return { visibleSessionListIndex, nextRuntimeFreshnessAtMs: nextAtMs, hasHiddenInactiveSessions, filterResult,
                conditionValueCounts: projection?.conditionValueCounts,
                availableKinds: projection?.availableKinds,
                filterMatchedEntityIds, filterAttentionSupplementEntityIds,
                runFactsUnavailable: projection?.membership.runFactsUnavailable ?? false };
        };
    }, [baseFolderSource, projectionInputs, runtimeNowMs, source, workflowRunWindow?.status,
        surfaceDataActive, sessionAttentionStandingPolicy, hideInactiveSessions, options.collapseContextKey]);
    const { visibleSessionListIndex, nextRuntimeFreshnessAtMs, hasHiddenInactiveSessions, filterResult, conditionValueCounts, availableKinds: discoveredKinds, filterMatchedEntityIds, filterAttentionSupplementEntityIds, runFactsUnavailable } = useSessionListRowsByServerId(surfaceDataActive ? undefined : EMPTY_SERVER_IDS, selectProjection);
    const availableKinds = options.discoverAvailableKinds ? options.workKindOptions ?? discoveredKinds : undefined;
    const workflowRunCoverage = React.useMemo(() => resolveRunCoverage(runFactsUnavailable),
        [addressedWindows, answersByServerId, hasMoreRuns, includesWorkflowRuns, loadingMoreRuns, mountedHomes, observesRunSupport, runFactsUnavailable, workflowWindow.rows, workFilter.homeServerIds]);
    React.useEffect(() => {
        previousVisibleSessionListIndexRef.current = visibleSessionListIndex;
    }, [visibleSessionListIndex]);
    useSessionListRuntimeWake(nextRuntimeFreshnessAtMs, surfaceDataActive, undefined, runtimeWakeToken);

    return React.useMemo(() => ({
        visibleSessionListIndex,
        folderProjection: baseFolderSource,
        organizationListViewState,
        workspaceRefs,
        organizationProjectionsByServerId,
        sessionTags: organizationListViewState.sessionTagsV1,
        filterResult,
        conditionValueCounts,
        availableKinds,
        filterMatchedEntityIds,
        filterAttentionSupplementEntityIds,
        hasHiddenInactiveSessions,
        folderFeatureEnabledServerIds,
        query,
        workflowRunWindow,
        addressedWorkflowRunWindows,
        loadMoreWorkflowRunHomes,
        retryWorkflowRunHomes: workflowRunCoverage?.unavailableHomes.some(home => home.reason === 'offline' || home.reason === 'error') ? retryWorkflowRunHomes : undefined,
        workflowRunCoverage,
    }), [addressedWorkflowRunWindows, availableKinds, baseFolderSource, conditionValueCounts, filterResult, filterMatchedEntityIds, filterAttentionSupplementEntityIds, folderFeatureEnabledServerIds, hasHiddenInactiveSessions, loadMoreWorkflowRunHomes, organizationListViewState, organizationProjectionsByServerId, query, retryWorkflowRunHomes, visibleSessionListIndex, workflowRunWindow, workflowRunCoverage, workspaceRefs]);
}
