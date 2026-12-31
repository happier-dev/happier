import type { SessionListBackgroundWorkAttentionMode } from './sessionListBackgroundWorkAttention';
import { isAgentStartedSession, nestSessionListReports, resolveWorkflowRunParentSessionId } from './nestSessionListReports';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { mergeWorkflowRunGroups, type WorkflowRunGroup } from './mergeWorkflowRunGroups';
import { ALL_SESSION_LIST_STARTERS_V1, canSessionListFilterIncludeRunsV1, normalizeSessionListFilterV1, type SessionListFilterV1, type SessionListKindV1, SESSION_LIST_KINDS_V1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { compileSessionListRowLocalFilter, compileSessionListSpaceFilter, compileWorkflowRunSessionListFilter, type SessionListSpaceMembership } from './sessionListWorkFilter';
import type { SessionListFilterMatchV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import { captureServerProfileScopeResolver, type ProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { withMachineContributionRegistryScopeResolver } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { isManagedWorkspaceRefV2, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { buildRecentSessionListDateGroupKey, buildSessionListDateGroups } from './sessionListDateGroups';
import { t } from '@/text';
import { isTerminalWorkflowRunState, isWorkStatusNeedsYou, resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { isSessionAwarenessContentReadableV1 } from '@happier-dev/protocol/sessions/awareness/availability';
import type { ServerSelectionPresentation } from '@/sync/domains/server/selection/serverSelectionTypes';
import { buildSessionListIndexNodeId, isSessionListShortcutOccurrence, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { buildSessionListIndexEntityId } from '@/sync/domains/sessionList/sessionListIndexIdentity';
import { projectSessionListIndexGroupRollups,
    type SessionListGroupSubject, type SessionListIndexGroupRollupProjection } from '@/sync/domains/sessionList/sessionListGroupRollups';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { reconcileSupplementalSessionListAttention } from './sessionListSupplementalAttention';
import { inboxItemViewV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { resolveInboxItemAttentionV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { SessionListStorageFilter } from '../sessionStorageKind';
import { getSessionListRenderableStorageKind } from './sessionListRenderableSessionProjection';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { projectSessionListConditionValueCounts, type SessionListConditionValueCountProjection,
    type SessionListConditionValueCountRequest, type SessionListConditionValueCounts } from './sessionListConditionValueCounts';
export type { SessionListConditionValueCountRequest, SessionListConditionValueCounts } from './sessionListConditionValueCounts';

import { applySessionListIndexPresentation, restoreSessionListContextHeaders } from './sessionListIndexPresentation';
import {
    buildSessionListGlobalPlacements,
    ATTENTION_PLACEMENT_GROUP_KEY_V1,
    readSessionListRowPlacementFacts,
    readSessionListRowWorkStatus,
    type SessionListAttentionPlacementOptions,
    type SessionListWorkingPlacementOptions,
} from './sessionListAttentionPlacement';
import {
    completeSessionProjectGroupOrder,
    type SessionWorkspaceOrderV1,
} from './sessionWorkspaceOrderStateV1';
import { normalizeTrimmedStringArrayWithSharedEmpty } from './normalizeTrimmedStringArrayWithSharedEmpty';
import { encodeSessionPairKey } from '../sessionAddress';
import { normalizeSessionListKeyParts } from './sessionListKeyNormalization';
import { normalizeTrimmedString } from './normalizeTrimmedString';
import { isSessionListFolderOrderItemKey, PINNED_GROUP_KEY_V1 } from './sessionListOrderingStateV1';
import type { SessionListRenderableSession } from './sessionListRenderable';
import { createSessionProjectKeyResolverV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { buildProjectGroupDisplayIndex, projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';
import { buildSessionProjectGroupingIdentity, resolveSessionProjectGroupingKeyParts, sessionProjectGroupingIdentityKey } from './sessionListProjectGroupingKeys';
import { buildSessionWorkspaceFallbackOrderKey, readSessionWorkspaceFallbackIdentity } from './sessionWorkspaceOrderKeys';
import { admitProjectWorkspaceCensusForSubject } from '@/sync/domains/workspaces/projectWorkspaceCensusAdmission';
import { createSessionFolderWorkspaceIdentityV1 } from '@happier-dev/protocol/sessions/organization/folders';
import { resolveSessionListGroupOrderScope } from '@/sync/domains/session/organization/sections';
import { normalizeSessionFolderWorkspaceRef } from '@/sync/domains/session/folders/workspaceRefs';
import { applySessionFolderTreeToSessionListIndex, type SessionListFolderTreeProjection } from '@/sync/domains/session/folders/sessionListFolders';
import {
    buildSessionListSessionOrderingKey,
    compareSessionListSessionOrderingKeys,
    readSessionListMeaningfulActivityAt,
    resolveEffectiveSessionListOrderingModeForGroup,
    type SessionListOrderingModeV1,
    type SessionListSessionOrderingKey,
} from './sessionListOrderingRules';
import {
    projectSessionListIndexForLayout,
    resolveSessionListLayoutPresentation,
    type SessionListLayoutChoice,
} from './sessionListLayout';

export type { SessionListFolderSortModeV1, SessionListOrderingModeV1 } from './sessionListOrderingRules';

export type ComputeVisibleSessionListIndexParams = Readonly<{
    source: ReadonlyArray<SessionListIndexItem> | null;
    resolveSessionRow: (serverId: string | null | undefined, sessionId: string) => SessionListRenderableSession | null;
    /** Optional bulk profile scope resolver already captured for this projection pass. */
    resolveServerScopeId?: ProfileScopeResolver;
    hideInactiveSessions: boolean;
    /**
     * Homes whose rows the corpus itself already narrowed by activity — the strict
     * query carries `includeInactive` and returns an inactive row only when the
     * server's own attention predicate admitted it. Re-running the client rule over
     * those rows would delete exactly the rows that were deliberately kept, so their
     * membership is authoritative here. Homes served by the released GET adapter are
     * absent from this set and keep the client rule.
     */
    serverFilteredInactiveServerIds?: ReadonlySet<string> | null;
    corpusStorage?: 'active' | 'archived';
    pinnedSessionKeysV1: ReadonlyArray<string>;
    sessionListGroupOrderV1: Readonly<Record<string, ReadonlyArray<string> | undefined>>;
    sessionWorkspaceOrderV1?: SessionWorkspaceOrderV1;
    sessionListLayoutChoice?: SessionListLayoutChoice;
    sessionListAttentionPlacementV1?: 'both' | 'top' | 'inPlace';
    previousPresentedIndex?: ReadonlyArray<SessionListIndexItem> | null;
    attentionInteractionHeld?: boolean;
    /** P6 supplies already-authorized, attention-eligible out-of-space entities. */
    supplementalNeedsYouSessionKeys?: ReadonlySet<string>;
    /** Captured authorized rows already held by the ordinary source, never another loader. */
    attentionSource?: readonly SessionListIndexItem[] | null;
    includeNeedsYouEverywhere?: boolean;
    fixedTeam?: Readonly<{ serverId: string; teamId: string }>;
    /** Exact currently applied structural query pages that proved the fixed Team. */
    fixedTeamQueryServerIds?: ReadonlySet<string>;
    backgroundWorkAttentionMode?: SessionListBackgroundWorkAttentionMode;
    isUnreadByFollowRules?: (session: SessionListRenderableSession, nowMs: number) => boolean;
    attentionPlacement?: SessionListAttentionPlacementOptions;
    workingPlacement?: SessionListWorkingPlacementOptions;
    presentation: Readonly<{
        enabled: boolean;
        presentation: ServerSelectionPresentation;
        selectedServerIds?: ReadonlyArray<string>;
    }>;
    storageFilter?: SessionListStorageFilter;
    nowMs?: number;
    workFilter?: SessionListFilterV1;
    /** The visible kind switch requests discovery through this existing projection. */
    discoverAvailableKinds?: boolean;
    workKindOptions?: readonly SessionListKindV1[];
    spaceMembership?: SessionListSpaceMembership;
    workspaceRefs?: readonly WorkspaceRefV1[];
    workspaceRefsServerId?: string;
    viewerAccountIdByServerId?: ReadonlyMap<string, string>;
    workflowRuns?: readonly Readonly<{ serverId: string; summary: WorkflowRunSummaryV1 }>[];
    workflowFolderAssignments?: Readonly<{ serverId: string; assignments: Readonly<Record<string, string | null>> }>;
    foldersByHome?: SessionListFolderTreeProjection['foldersByHome'];
    workflowRunUnderSessionId?: string;
    sessionFolderAssignmentsBySessionKey?: Readonly<Record<string, string | null>>;
    sessionTagIdsBySessionKey?: Readonly<Record<string, readonly string[]>>;
    /** Explicit privacy preference joined with current native recording and existing organization tags. */
    recordingHiddenSessionKeys?: ReadonlySet<string>;
    querySectionIdsByServerId?: ReadonlyMap<string, readonly string[]>;
    previousMembership?: SessionListWorkMembershipProjection;
    /**
     * Session ids whose rows changed since `previousMembership` was projected, when every other input is
     * the same. Membership then re-admits those entries alone; absent means a complete pass.
     */
    rowOnlyChangeSinceMembership?: ReadonlySet<string>;
    conditionValueCountRequest?: SessionListConditionValueCountRequest | null;
    /** Coverage of the admitted source window; a loaded page is not a complete corpus. */
    groupCoverage?: SessionListGroupSubject['coverage'];
}>;

type SessionMembership = Readonly<{
    row: SessionListRenderableSession | null;
    storageKind: 'persisted' | 'direct' | undefined;
    sourceKind?: 'persisted' | 'direct';
    sectionId: string | null | undefined;
    viewerAccountId: string | undefined;
    tagIds: readonly string[] | undefined;
    match: SessionListFilterMatchV1;
    /** The lead's key, when only the starter kept this Agent-started row out: it is shown wherever that lead is. */
    leadKey?: string;
    ordinary: boolean;
    status?: WorkStatusPresentation;
}>;
type RunMembership = Readonly<{
    serverId: string;
    summary: WorkflowRunSummaryV1;
    viewerAccountId: string | undefined;
    match: SessionListFilterMatchV1;
}>;

/** Retained by the visible projection's existing lifecycle, with only its held entity keys. */
export type SessionListWorkMembershipProjection = Readonly<{
    filter: SessionListFilterV1;
    filterInput: SessionListFilterV1 | undefined;
    discoverAvailableKinds?: boolean;
    spaceMembership: SessionListSpaceMembership | undefined;
    workspaceRefs: readonly WorkspaceRefV1[] | undefined;
    workspaceRefsServerId: string | undefined;
    projectKeyResolver: ReturnType<typeof createSessionProjectKeyResolverV1>;
    nowMs: number;
    workflowRunUnderSessionId: string | undefined;
    querySectionIdsByServerId: ReadonlyMap<string, readonly string[]> | undefined;
    sessions: ReadonlyMap<string, SessionMembership>;
    runs: ReadonlyMap<string, RunMembership>;
    sessionPredicates: ReadonlyMap<string, ReturnType<typeof compileSessionListRowLocalFilter>>;
    runPredicate: ReturnType<typeof compileWorkflowRunSessionListFilter>;
    /** Rows that stand under a matching lead, each with its lead's key. */
    followedLeads?: ReadonlyMap<string, string>;
    groupSubjects?: ReadonlyMap<string, SessionListGroupSubject>;
    groupRollups?: SessionListIndexGroupRollupProjection;
    runFactsUnavailable: boolean;
    conditionValueCountProjection?: SessionListConditionValueCountProjection;
}>;

const AVAILABLE_NO_KINDS: readonly SessionListKindV1[] = Object.freeze([]);
const AVAILABLE_SESSION_KIND: readonly SessionListKindV1[] = Object.freeze(['sessions']);
const AVAILABLE_RUN_KIND: readonly SessionListKindV1[] = Object.freeze(['runs']);

export type VisibleSessionListProjection = Readonly<{
    /** Held, eligible kinds before the draft Kinds selection, after other Space clauses. */
    availableKinds?: readonly SessionListKindV1[];
    items: SessionListIndexItem[] | null;
    filterResult: EntityListFilterResultV1;
    matchedEntityIds: ReadonlySet<string>;
    attentionSupplementEntityIds: ReadonlySet<string>;
    membership: SessionListWorkMembershipProjection;
    conditionValueCounts?: SessionListConditionValueCounts;
}>;

type SourceSessionIndex = {
    bySessionId: Map<string, Extract<SessionListIndexItem, { type: 'session' }>[]>;
    homeIds: readonly string[];
};

const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);
const sourceSessionIndexCache = new WeakMap<readonly SessionListIndexItem[], SourceSessionIndex>();

function getSourceSessionIndex(items: readonly SessionListIndexItem[] | null | undefined): SourceSessionIndex | null {
    if (!items || items.length === 0) return null;
    let index = sourceSessionIndexCache.get(items);
    if (!index) {
        const bySessionId = new Map<string, Extract<SessionListIndexItem, { type: 'session' }>[]>();
        const homeIdSet = new Set<string>();
        for (let i = 0; i < items.length; i += 1) {
            const item = items[i]!;
            if (item.serverId) homeIdSet.add(item.serverId);
            if (item.type !== 'session') continue;
            let list = bySessionId.get(item.sessionId);
            if (!list) {
                list = [item];
                bySessionId.set(item.sessionId, list);
            } else {
                list.push(item);
            }
        }
        index = {
            bySessionId,
            homeIds: homeIdSet.size === 0 ? EMPTY_STRING_ARRAY : Array.from(homeIdSet),
        };
        sourceSessionIndexCache.set(items, index);
    }
    return index;
}

function collectDefaultHomeIds(
    sourceIndex: SourceSessionIndex | null,
    workflowRuns: ComputeVisibleSessionListIndexParams['workflowRuns'],
): readonly string[] {
    const sourceHomeIds = sourceIndex?.homeIds ?? EMPTY_STRING_ARRAY;
    if (!workflowRuns || workflowRuns.length === 0) return sourceHomeIds;
    let seen: Set<string> | null = null;
    for (let i = 0; i < workflowRuns.length; i += 1) {
        const serverId = workflowRuns[i]!.serverId;
        if (!serverId) continue;
        if (seen) {
            seen.add(serverId);
        } else if (!sourceHomeIds.includes(serverId)) {
            seen = new Set(sourceHomeIds);
            seen.add(serverId);
        }
    }
    return seen ? Array.from(seen) : sourceHomeIds;
}

const MAX_SESSION_MEMBERSHIP_OVERLAY_DEPTH = 32;

class OverlayReadonlyMap<K, V> implements ReadonlyMap<K, V> {
    readonly size: number;
    readonly depth: number;

    constructor(
        private readonly base: ReadonlyMap<K, V>,
        private readonly overrides: ReadonlyMap<K, V>,
        addedCount: number,
    ) {
        this.size = base.size + addedCount;
        this.depth = (base instanceof OverlayReadonlyMap ? base.depth : 0) + 1;
    }

    get(key: K): V | undefined {
        const value = this.overrides.get(key);
        if (value !== undefined || this.overrides.has(key)) return value;
        return this.base.get(key);
    }

    has(key: K): boolean {
        return this.overrides.has(key) || this.base.has(key);
    }

    *entries(): MapIterator<[K, V]> {
        for (const [key, value] of this.base.entries()) {
            if (this.overrides.has(key)) {
                yield [key, this.overrides.get(key)!];
            } else {
                yield [key, value];
            }
        }
        for (const [key, value] of this.overrides.entries()) {
            if (!this.base.has(key)) yield [key, value];
        }
    }

    *keys(): MapIterator<K> {
        for (const [key] of this.entries()) yield key;
    }

    *values(): MapIterator<V> {
        for (const [, value] of this.entries()) yield value;
    }

    [Symbol.iterator](): MapIterator<[K, V]> {
        return this.entries();
    }

    forEach(callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown): void {
        for (const [key, value] of this.entries()) {
            callbackfn.call(thisArg, value, key, this);
        }
    }
}

function createCachedScopeIdResolver(base?: ProfileScopeResolver): (serverId: string | null | undefined) => string {
    const resolve = base ?? captureServerProfileScopeResolver();
    const cache = new Map<string, string>();
    return (serverId) => {
        if (!serverId) return '';
        let resolved = cache.get(serverId);
        if (resolved === undefined) {
            resolved = resolve(serverId) || serverId;
            cache.set(serverId, resolved);
        }
        return resolved;
    };
}

function projectWorkMembership(params: ComputeVisibleSessionListIndexParams): SessionListWorkMembershipProjection {
    const nowMs = params.nowMs ?? Date.now();
    const previous = params.previousMembership;
    const sourceIndex = getSourceSessionIndex(params.source);
    const defaultHomeIds = params.workFilter
        ? EMPTY_STRING_ARRAY
        : collectDefaultHomeIds(sourceIndex, params.workflowRuns);
    const filter = params.workFilter ?? (previous && previous.filterInput === undefined
        && previous.filter.homeServerIds.length === defaultHomeIds.length
        && defaultHomeIds.every(id => previous.filter.homeServerIds.includes(id)) ? previous.filter : normalizeSessionListFilterV1({ scope: 'all_accessible',
        startedBy: ALL_SESSION_LIST_STARTERS_V1,
        homeServerIds: [...defaultHomeIds],
    }));
    const sameFilter = previous?.filter === filter && previous?.spaceMembership === params.spaceMembership
        && (previous?.discoverAvailableKinds === true) === (params.discoverAvailableKinds === true);
    const readsSourceKind = filter.source !== 'all'
        || (params.storageFilter !== undefined && params.storageFilter !== 'all');
    const sameProjects = previous?.workspaceRefs === params.workspaceRefs
        && previous?.workspaceRefsServerId === params.workspaceRefsServerId;
    const usesProjects = [filter, params.spaceMembership?.filter].some(value => Boolean(value?.projects && value.projects.include.length + value.projects.exclude.length));
    const usesStatus = [filter, params.spaceMembership?.filter].some(value => Boolean(value?.statuses?.include.length || value?.statuses?.exclude.length));
    const resolveScopeId = createCachedScopeIdResolver(params.resolveServerScopeId);
    const homeScopeIds = filter.homeServerIds.length > 0
        ? new Set(filter.homeServerIds.map(home => resolveScopeId(home)))
        : null;
    const workspaceContext = workspaceRefResolutionContextV1(resolveScopeId);
    const sessionProjectKeyResolver = previous && sameProjects ? previous.projectKeyResolver
        : createSessionProjectKeyResolverV1(params.workspaceRefs, workspaceContext);

    const evaluateSessionEntry = (
        item: Extract<SessionListIndexItem, { type: 'session' }>,
        key: string,
        ordinary: boolean,
        resolvePredicate: (serverId: string) => ReturnType<typeof compileSessionListRowLocalFilter>,
    ): SessionMembership | null => {
        const serverId = item.serverId ?? '';
        const scopeId = resolveScopeId(serverId);
        if (!ordinary && (!homeScopeIds || !homeScopeIds.has(scopeId))) return null;
        const row = params.resolveSessionRow(serverId, item.sessionId);
        const viewerAccountId = params.viewerAccountIdByServerId?.get(scopeId);
        const sectionId = params.sessionFolderAssignmentsBySessionKey?.[key];
        const tagIds = params.sessionTagIdsBySessionKey?.[key];
        const predicate = resolvePredicate(serverId);
        const old = previous?.sessions.get(key);
        const sourceKind = !readsSourceKind ? undefined : item.storageKind
            ?? (old?.row === row && old.storageKind === item.storageKind && old.sourceKind !== undefined
                ? old.sourceKind : getSessionListRenderableStorageKind(row));
        const unchanged = old && old.row === row && old.viewerAccountId === viewerAccountId && old.ordinary === ordinary
            && old.storageKind === item.storageKind && old.sectionId === sectionId && old.tagIds === tagIds
            && previous?.sessionPredicates.get(serverId) === predicate
            && (!usesProjects || sameProjects) && (!usesStatus || previous?.nowMs === nowMs);
        const facts: Parameters<typeof predicate>[1] = {
            nowMs, workspaceRefs: params.workspaceRefs, storageKind: sourceKind ?? item.storageKind, viewerAccountId,
            workspaceRefsServerId: params.workspaceRefsServerId,
            sessionProjectKeyResolver,
            workspaceContext,
            tagIds,
            section: sectionId === undefined ? undefined : sectionId === null ? null : { serverId, sectionId },
        };
        const match = !ordinary ? 'miss' : unchanged ? old.match : !params.workFilter && !params.workflowRuns ? 'match' : predicate(row, facts);
        const leadSessionId = ordinary && !unchanged && match === 'miss' && isAgentStartedSession(row) ? readSessionManagerSessionIdV1(row) : null;
        const leadKey = unchanged ? old.leadKey : leadSessionId && predicate(row, { ...facts, followsLead: true }) === 'match'
            ? encodeSessionPairKey(serverId, leadSessionId) : undefined;
        const status = params.includeNeedsYouEverywhere && row && sessionListRowMatchesCorpus(row, params.corpusStorage)
            ? old?.row === row && old.viewerAccountId === viewerAccountId && previous?.nowMs === nowMs && old.status
                ? old.status : readSessionListRowWorkStatus(row, nowMs).status
            : undefined;
        return unchanged && old.status === status && old.sourceKind === sourceKind ? old
            : { row, storageKind: item.storageKind, sourceKind, sectionId, tagIds, viewerAccountId, match, ordinary, status, ...(leadKey ? { leadKey } : {}) };
    };

    const buildPredicate = (serverId: string): ReturnType<typeof compileSessionListRowLocalFilter> => {
        const scopeId = resolveScopeId(serverId);
        const sectionProof = params.querySectionIdsByServerId?.get(scopeId);
        const previousProof = previous?.querySectionIdsByServerId?.get(scopeId);
        const sameProof = sectionProof === previousProof || Boolean(sectionProof && previousProof
            && sectionProof.length === previousProof.length && sectionProof.every((id, index) => id === previousProof[index]));
        const retained = sameFilter && sameProof ? previous?.sessionPredicates.get(serverId) : undefined;
        return retained ?? (params.spaceMembership ? compileSessionListSpaceFilter(filter, serverId, params.discoverAvailableKinds
            ? { ...params.spaceMembership, filter: { ...params.spaceMembership.filter, show: SESSION_LIST_KINDS_V1 } }
            : params.spaceMembership, sectionProof)
            : compileSessionListRowLocalFilter(filter, serverId, sectionProof));
    };

    const changed = params.rowOnlyChangeSinceMembership;
    if (changed && previous && sameFilter && sameProjects && previous.nowMs === nowMs
        && previous.workflowRunUnderSessionId === params.workflowRunUnderSessionId) {
        // Only rows changed since `previous`, every other input is the same: re-admit those entries alone,
        // in source order, and keep every other entry, predicate and Run without scanning the full source.
        const attentionIndex = params.includeNeedsYouEverywhere
            ? getSourceSessionIndex(params.attentionSource)
            : null;
        let nextPredicates: ReadonlyMap<string, ReturnType<typeof compileSessionListRowLocalFilter>> = previous.sessionPredicates;
        let mutablePredicates: Map<string, ReturnType<typeof compileSessionListRowLocalFilter>> | null = null;
        const resolveIncrementalPredicate = (serverId: string) => {
            const existing = (mutablePredicates ?? nextPredicates).get(serverId);
            if (existing) return existing;
            const compiled = buildPredicate(serverId);
            if (!mutablePredicates) {
                mutablePredicates = new Map(previous.sessionPredicates);
                nextPredicates = mutablePredicates;
            }
            mutablePredicates.set(serverId, compiled);
            return compiled;
        };
        const seenChangedKeys = new Set<string>();
        const incrementalState: { overrides: Map<string, SessionMembership> | null; addedCount: number } = {
            overrides: null,
            addedCount: 0,
        };
        const visitChanged = (item: Extract<SessionListIndexItem, { type: 'session' }>, ordinary: boolean) => {
            const key = encodeSessionPairKey(item.serverId ?? '', item.sessionId);
            if (seenChangedKeys.has(key)) return;
            seenChangedKeys.add(key);
            const nextEntry = evaluateSessionEntry(item, key, ordinary, resolveIncrementalPredicate);
            if (!nextEntry) return;
            const prevEntry = previous.sessions.get(key);
            if (nextEntry === prevEntry) return;
            if (!incrementalState.overrides) incrementalState.overrides = new Map<string, SessionMembership>();
            if (prevEntry === undefined && !incrementalState.overrides.has(key)) incrementalState.addedCount += 1;
            incrementalState.overrides.set(key, nextEntry);
        };
        for (const sessionId of changed) {
            const matches = sourceIndex?.bySessionId.get(sessionId);
            if (matches) {
                for (let i = 0; i < matches.length; i += 1) visitChanged(matches[i]!, true);
            }
        }
        if (attentionIndex) {
            for (const sessionId of changed) {
                const matches = attentionIndex.bySessionId.get(sessionId);
                if (!matches) continue;
                const ordinaryMatches = sourceIndex?.bySessionId.get(sessionId);
                for (let i = 0; i < matches.length; i += 1) {
                    const item = matches[i]!;
                    const serverId = item.serverId ?? '';
                    const isOrdinary = Boolean(ordinaryMatches?.some(candidate => (candidate.serverId ?? '') === serverId));
                    visitChanged(item, isOrdinary);
                }
            }
        }
        let nextSessions: ReadonlyMap<string, SessionMembership> = previous.sessions;
        const resolvedOverrides = incrementalState.overrides;
        if (resolvedOverrides) {
            if (previous.sessions instanceof OverlayReadonlyMap && previous.sessions.depth >= MAX_SESSION_MEMBERSHIP_OVERLAY_DEPTH) {
                const compacted = new Map<string, SessionMembership>(previous.sessions);
                for (const [key, value] of resolvedOverrides) compacted.set(key, value);
                nextSessions = compacted;
            } else {
                nextSessions = new OverlayReadonlyMap(previous.sessions, resolvedOverrides, incrementalState.addedCount);
            }
        }
        if (nextSessions === previous.sessions && nextPredicates === previous.sessionPredicates) {
            return previous;
        }
        return { ...previous, sessions: nextSessions, sessionPredicates: nextPredicates };
    }

    const sessionPredicates = new Map<string, ReturnType<typeof compileSessionListRowLocalFilter>>();
    const resolveFullPredicate = (serverId: string) => {
        let predicate = sessionPredicates.get(serverId);
        if (!predicate) {
            predicate = buildPredicate(serverId);
            sessionPredicates.set(serverId, predicate);
        }
        return predicate;
    };
    const sessions = new Map<string, SessionMembership>();
    const admit = (item: SessionListIndexItem, ordinary: boolean): void => {
        if (item.type !== 'session') return;
        const key = encodeSessionPairKey(item.serverId ?? '', item.sessionId);
        if (sessions.has(key)) return;
        const entry = evaluateSessionEntry(item, key, ordinary, resolveFullPredicate);
        if (entry) sessions.set(key, entry);
    };
    for (const item of params.source ?? []) admit(item, true);
    if (params.includeNeedsYouEverywhere) {
        for (const item of params.attentionSource ?? []) admit(item, false);
    }
    const runPredicate = previous && sameFilter && previous.workflowRunUnderSessionId === params.workflowRunUnderSessionId ? previous.runPredicate : (() => {
        const refinement = compileWorkflowRunSessionListFilter(params.discoverAvailableKinds ? { ...filter, show: SESSION_LIST_KINDS_V1 } : filter);
        const space = params.spaceMembership;
        if (!space) return refinement;
        const smart = compileWorkflowRunSessionListFilter(params.discoverAvailableKinds ? { ...space.filter, show: SESSION_LIST_KINDS_V1 } : space.filter);
        const predicate: ReturnType<typeof compileWorkflowRunSessionListFilter> = (summary, serverId, viewerAccountId, underProven) => {
            if (space.membership.mode === 'manual_only') return 'miss';
            const outer = refinement(summary, serverId, viewerAccountId, underProven);
            const member = smart(summary, serverId, viewerAccountId,
                params.workflowRunUnderSessionId === space.filter.underSessionId && space.filter.underSessionId !== undefined ? true : undefined);
            return outer === 'miss' || member === 'miss' ? 'miss' : outer === 'unavailable' || member === 'unavailable' ? 'unavailable' : 'match';
        };
        return predicate;
    })();
    const runs = new Map<string, RunMembership>();
    let runFactsUnavailable = false;
    for (const run of params.workflowRuns ?? []) {
        const key = encodeSessionPairKey(run.serverId, run.summary.id);
        if (runs.has(key)) continue;
        const viewerAccountId = params.viewerAccountIdByServerId?.get(resolveScopeId(run.serverId));
        const old = previous?.runs.get(key);
        const unchanged = old && old.summary === run.summary && old.viewerAccountId === viewerAccountId
            && previous?.runPredicate === runPredicate && previous?.workflowRunUnderSessionId === params.workflowRunUnderSessionId;
        const match = unchanged ? old.match : runPredicate(run.summary, run.serverId, viewerAccountId,
            params.workflowRunUnderSessionId === filter.underSessionId && filter.underSessionId !== undefined);
        runFactsUnavailable ||= match === 'unavailable';
        runs.set(key, unchanged ? old : { serverId: run.serverId, summary: run.summary, viewerAccountId, match });
    }
    return { filter, filterInput: params.workFilter, discoverAvailableKinds: params.discoverAvailableKinds === true, spaceMembership: params.spaceMembership, workspaceRefs: params.workspaceRefs,
        workspaceRefsServerId: params.workspaceRefsServerId, projectKeyResolver: sessionProjectKeyResolver, nowMs,
        querySectionIdsByServerId: params.querySectionIdsByServerId, workflowRunUnderSessionId: params.workflowRunUnderSessionId,
        sessions, runs, sessionPredicates, runPredicate, runFactsUnavailable };
}

/** The members a matching lead brings along: each row whose leads, followed upwards, end at a Session the filter matched. */
function projectFollowedLeads(membership: SessionListWorkMembershipProjection, storageFilter?: SessionListStorageFilter): ReadonlyMap<string, string> {
    const followed = new Map<string, string>();
    if (!membership.filter.show.includes('sessions')) return followed;
    const rejected = new Set<string>();
    for (const [start, first] of membership.sessions) {
        if (first.leadKey === undefined) continue;
        const path: string[] = [];
        let key = start;
        let entry: SessionMembership | undefined = first;
        while (entry?.leadKey !== undefined && !followed.has(key) && !rejected.has(key) && !path.includes(key)
            && matchesSessionListStorageFilter(entry, storageFilter)) {
            path.push(key);
            key = entry.leadKey;
            entry = membership.sessions.get(key);
        }
        const shown = followed.has(key) || entry?.ordinary === true && sessionListItemMatchesWorkFilter(entry, membership.filter)
            && matchesSessionListStorageFilter(entry, storageFilter);
        for (const member of path) {
            if (shown) followed.set(member, membership.sessions.get(member)!.leadKey!);
            else rejected.add(member);
        }
    }
    return followed;
}

function sessionListRowMatchesCorpus(row: SessionListRenderableSession, corpusStorage: ComputeVisibleSessionListIndexParams['corpusStorage']): boolean {
    return corpusStorage === 'archived' ? row.archivedAt != null : row.archivedAt == null || row.archiving === true;
}

type VisibleSessionListSourceState = Readonly<{
    hasArchivedSessionItems: boolean;
    hasMissingSessionRows: boolean;
    hasInactiveSessionsThatNeedFiltering: boolean;
    hasOrphanHeaders: boolean;
    visiblePlaceholderRows: number;
}>;

function resolveSessionRowForItem(
    item: Extract<SessionListIndexItem, { type: 'session' }>,
    resolveSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'],
): SessionListRenderableSession | null {
    const sessionId = normalizeTrimmedString(item.sessionId);
    if (!sessionId) return null;
    const serverId = normalizeTrimmedString(item.serverId) || null;
    return resolveSessionRow(serverId, sessionId);
}

function isPrimarySessionListSectionHeader(item: Extract<SessionListIndexItem, { type: 'header' }>): boolean {
    return item.headerKind === 'active' || item.headerKind === 'inactive' || item.headerKind === 'sessions';
}

function inspectVisibleSessionListSourceState(
    items: ReadonlyArray<SessionListIndexItem>,
    resolveSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'],
): VisibleSessionListSourceState {
    let hasArchivedSessionItems = false;
    let hasMissingSessionRows = false;
    let hasInactiveSessionsThatNeedFiltering = false;
    let visiblePlaceholderRows = 0;
    let pendingSectionHeader: Extract<SessionListIndexItem, { type: 'header' }> | null = null;
    let pendingGroupHeader: Extract<SessionListIndexItem, { type: 'header' }> | null = null;

    for (const item of items) {
        if (item.type === 'header') {
            if (isPrimarySessionListSectionHeader(item)) {
                pendingSectionHeader = item;
                pendingGroupHeader = null;
            } else {
                pendingGroupHeader = item;
            }
            continue;
        }

        if (item.type !== 'session') {
            continue;
        }

        pendingSectionHeader = null;
        pendingGroupHeader = null;

        const row = resolveSessionRowForItem(item, resolveSessionRow);
        if (!row) {
            hasMissingSessionRows = true;
            visiblePlaceholderRows += 1;
            continue;
        }

        if (row.metadata == null) {
            visiblePlaceholderRows += 1;
        }

        if (!hasArchivedSessionItems && row.archivedAt != null) {
            hasArchivedSessionItems = true;
        }

        if (
            !hasInactiveSessionsThatNeedFiltering
            && item.section !== 'active'
            && row.active !== true
            && row.keepVisibleWhenInactive !== true
        ) {
            hasInactiveSessionsThatNeedFiltering = true;
        }
    }

    return {
        hasArchivedSessionItems,
        hasMissingSessionRows,
        hasInactiveSessionsThatNeedFiltering,
        hasOrphanHeaders: pendingSectionHeader != null || pendingGroupHeader != null,
        visiblePlaceholderRows,
    };
}

function countOrderedGroups(orderByGroupKey: Readonly<Record<string, ReadonlyArray<string> | undefined>> | undefined): number {
    if (!orderByGroupKey) return 0;
    return Object.values(orderByGroupKey).filter((keys) => Array.isArray(keys) && keys.length > 0).length;
}

function countPinnedSessionKeys(keys: ReadonlyArray<string> | undefined): number {
    return (keys ?? []).filter((key) => typeof key === 'string' && key.trim().length > 0).length;
}

function buildCanonicalSessionKeyAliases(
    source: ReadonlyArray<SessionListIndexItem>,
): ReadonlyMap<string, string> {
    const aliases = new Map<string, string>();
    const ambiguousLegacyAliases = new Set<string>();
    for (const item of source) {
        if (item.type !== 'session') continue;
        const parts = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts);
        if (!parts.sessionKey) continue;
        aliases.set(parts.sessionKey, parts.sessionKey);

        // Account settings historically persisted this delimiter-based shape.
        // Resolve it only against the current qualified corpus so an ambiguous
        // legacy key cannot alias either of two delimiter-bearing addresses.
        const legacyKey = `${parts.serverId}:${parts.sessionId}`;
        const existing = aliases.get(legacyKey);
        if (existing && existing !== parts.sessionKey) {
            aliases.delete(legacyKey);
            ambiguousLegacyAliases.add(legacyKey);
        } else if (!ambiguousLegacyAliases.has(legacyKey)) {
            aliases.set(legacyKey, parts.sessionKey);
        }
    }
    return aliases;
}

function canonicalizeSessionKeyReferences(
    keys: ReadonlyArray<string> | ReadonlySet<string> | null | undefined,
    aliases: ReadonlyMap<string, string>,
): ReadonlyArray<string> {
    const source = keys ? Array.from(keys) : undefined;
    return normalizeTrimmedStringArrayWithSharedEmpty(source).map((key) => aliases.get(key) ?? key);
}

function canonicalizeSessionListGroupOrder(
    orderByGroupKey: Readonly<Record<string, ReadonlyArray<string> | undefined>>,
    aliases: ReadonlyMap<string, string>,
): Readonly<Record<string, ReadonlyArray<string> | undefined>> {
    return Object.fromEntries(Object.entries(orderByGroupKey).map(([groupKey, keys]) => [
        groupKey,
        keys
            ? normalizeTrimmedStringArrayWithSharedEmpty(keys)
                .filter((key) => !isSessionListFolderOrderItemKey(key))
                .map((key) => aliases.get(key) ?? key)
            : keys,
    ]));
}

function countVisiblePlaceholderRows(params: Readonly<{
    result: ReadonlyArray<SessionListIndexItem>;
    resolveSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'];
}>): number {
    let count = 0;
    for (const item of params.result) {
        if (item.type !== 'session') continue;
        const row = resolveSessionRowForItem(item, params.resolveSessionRow);
        if (!row || row.metadata == null) {
            count += 1;
        }
    }
    return count;
}

function countSessionItems(items: ReadonlyArray<SessionListIndexItem>): number {
    let count = 0;
    for (const item of items) {
        if (item.type === 'session') {
            count += 1;
        }
    }
    return count;
}

function hasNonCustomEffectiveSessionOrdering(
    source: ReadonlyArray<SessionListIndexItem>,
    orderingMode: SessionListOrderingModeV1,
): boolean {
    for (const item of source) {
        if (item.type !== 'session') continue;
        if (resolveEffectiveOrderingModeForSessionItem(item, orderingMode) !== 'custom') {
            return true;
        }
    }
    return false;
}

function nowMs(): number {
    const perf = (globalThis as unknown as { performance?: { now?: () => number } }).performance;
    if (typeof perf?.now === 'function') {
        return perf.now();
    }
    return Date.now();
}

type SessionIndexItem = Extract<SessionListIndexItem, { type: 'session' }>;

function resolveEffectiveOrderingModeForSessionItem(
    item: SessionIndexItem,
    orderingMode: SessionListOrderingModeV1,
): SessionListOrderingModeV1 {
    return resolveEffectiveSessionListOrderingModeForGroup({
        groupKind: item.groupKind,
        userOrderingMode: orderingMode,
    });
}

function resolveSessionOrderingScopeKey(item: SessionIndexItem): string | null {
    const groupKey = normalizeTrimmedString(item.groupKey);
    if (!groupKey) return null;
    return groupKey;
}

function buildOrderingKeyCache(
    sessions: ReadonlyArray<SessionIndexItem>,
    resolveSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'],
): Map<SessionIndexItem, SessionListSessionOrderingKey> {
    const cache = new Map<SessionIndexItem, SessionListSessionOrderingKey>();
    for (const item of sessions) {
        cache.set(item, buildSessionListSessionOrderingKey({
            item,
            row: resolveSessionRowForItem(item, resolveSessionRow),
        }));
    }
    return cache;
}

function compareSessionItemsByOrderingKey(
    a: SessionIndexItem,
    b: SessionIndexItem,
    orderingMode: SessionListOrderingModeV1,
    keyCache: ReadonlyMap<SessionIndexItem, SessionListSessionOrderingKey>,
): number {
    const keyA = keyCache.get(a);
    const keyB = keyCache.get(b);
    if (!keyA || !keyB) return 0;
    return compareSessionListSessionOrderingKeys(keyA, keyB, orderingMode);
}

function isSessionListIndexItemsAlreadyOrderedByOrderingMode(
    source: ReadonlyArray<SessionListIndexItem>,
    orderingMode: SessionListOrderingModeV1,
    resolveSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'],
): boolean {
    const lastSessionByScopeKey = new Map<string, SessionIndexItem>();
    const keyCache = new Map<SessionIndexItem, SessionListSessionOrderingKey>();

    for (const item of source) {
        if (item.type !== 'session') continue;

        const scopeKey = resolveSessionOrderingScopeKey(item);
        if (!scopeKey) continue;
        const effectiveMode = resolveEffectiveOrderingModeForSessionItem(item, orderingMode);
        if (effectiveMode === 'custom') continue;
        keyCache.set(item, buildSessionListSessionOrderingKey({
            item,
            row: resolveSessionRowForItem(item, resolveSessionRow),
        }));

        const previous = lastSessionByScopeKey.get(scopeKey);
        if (previous && compareSessionItemsByOrderingKey(previous, item, effectiveMode, keyCache) > 0) {
            return false;
        }

        lastSessionByScopeKey.set(scopeKey, item);
    }

    return lastSessionByScopeKey.size > 0;
}

function sortSessionListIndexItemsByOrderingMode(
    source: ReadonlyArray<SessionListIndexItem>,
    orderingMode: SessionListOrderingModeV1,
    resolveSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'],
): SessionListIndexItem[] {
    if (isSessionListIndexItemsAlreadyOrderedByOrderingMode(source, orderingMode, resolveSessionRow)) {
        return source as SessionListIndexItem[];
    }

    const sessionsByScopeKey = new Map<string, SessionIndexItem[]>();
    const effectiveModeByScopeKey = new Map<string, SessionListOrderingModeV1>();
    for (const item of source) {
        if (item.type !== 'session') continue;
        const scopeKey = resolveSessionOrderingScopeKey(item);
        if (!scopeKey) continue;
        const effectiveMode = resolveEffectiveOrderingModeForSessionItem(item, orderingMode);
        if (effectiveMode === 'custom') continue;
        if (!sessionsByScopeKey.has(scopeKey)) {
            sessionsByScopeKey.set(scopeKey, []);
            effectiveModeByScopeKey.set(scopeKey, effectiveMode);
        }
        sessionsByScopeKey.get(scopeKey)!.push(item);
    }

    const sortedByScopeKey = new Map<string, SessionIndexItem[]>();
    for (const [scopeKey, sessions] of sessionsByScopeKey.entries()) {
        if (sessions.length < 2) continue;
        const effectiveMode = effectiveModeByScopeKey.get(scopeKey) ?? orderingMode;
        const keyCache = buildOrderingKeyCache(sessions, resolveSessionRow);
        const next = [...sessions].sort((a, b) => compareSessionItemsByOrderingKey(a, b, effectiveMode, keyCache));
        sortedByScopeKey.set(scopeKey, next);
    }

    if (sortedByScopeKey.size === 0) {
        return source as SessionListIndexItem[];
    }

    const indicesByScopeKey = new Map<string, number>();
    const out: SessionListIndexItem[] = [];
    let didChange = false;
    for (const item of source) {
        if (item.type !== 'session') {
            out.push(item);
            continue;
        }
        const scopeKey = resolveSessionOrderingScopeKey(item);
        if (!scopeKey) {
            out.push(item);
            continue;
        }
        const replacementList = sortedByScopeKey.get(scopeKey);
        if (!replacementList) {
            out.push(item);
            continue;
        }
        const index = indicesByScopeKey.get(scopeKey) ?? 0;
        const replacement = replacementList[index] ?? item;
        if (replacement !== item) {
            didChange = true;
        }
        out.push(replacement);
        indicesByScopeKey.set(scopeKey, index + 1);
    }

    return didChange ? out : (source as SessionListIndexItem[]);
}

function reorderSessionItemsByKeys(
    items: ReadonlyArray<Extract<SessionListIndexItem, { type: 'session' }>>,
    keys: ReadonlyArray<string> | undefined,
): Array<Extract<SessionListIndexItem, { type: 'session' }>> {
    if (!keys || keys.length === 0 || items.length < 2) {
        return [...items];
    }

    const byKey = new Map<string, Extract<SessionListIndexItem, { type: 'session' }>>();
    for (const item of items) {
        const k = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
        if (k) {
            byKey.set(k, item);
        }
    }

    const out: Array<Extract<SessionListIndexItem, { type: 'session' }>> = [];
    const used = new Set<Extract<SessionListIndexItem, { type: 'session' }>>();

    for (const key of keys) {
        const normalized = typeof key === 'string' ? key.trim() : '';
        if (!normalized) continue;
        const found = byKey.get(normalized);
        if (found && !used.has(found)) {
            out.push(found);
            used.add(found);
        }
    }

    const unordered = items.filter((item) => !used.has(item));
    return [...unordered, ...out];
}

function reorderPinnedSessionItemsByStructuralKeys(
    items: ReadonlyArray<SessionIndexItem>,
    structuralKeys: ReadonlyArray<string> | undefined,
    fallbackKeys: ReadonlyArray<string> | undefined,
): SessionIndexItem[] {
    if (items.length < 2) {
        return [...items];
    }

    const byKey = new Map<string, SessionIndexItem>();
    for (const item of items) {
        const key = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
        if (key) {
            byKey.set(key, item);
        }
    }

    const out: SessionIndexItem[] = [];
    const used = new Set<SessionIndexItem>();
    const appendKnownKeys = (keys: ReadonlyArray<string> | undefined) => {
        for (const key of keys ?? []) {
            const normalized = normalizeTrimmedString(key);
            if (!normalized) continue;
            const found = byKey.get(normalized);
            if (found && !used.has(found)) {
                out.push(found);
                used.add(found);
            }
        }
    };

    appendKnownKeys(structuralKeys);
    appendKnownKeys(fallbackKeys);

    const remaining = items
        .filter((item) => !used.has(item))
        .sort((a, b) => {
            const keyA = normalizeSessionListKeyParts(a.serverId, a.sessionId, a.keyParts).sessionKey || a.sessionId;
            const keyB = normalizeSessionListKeyParts(b.serverId, b.sessionId, b.keyParts).sessionKey || b.sessionId;
            return keyA.localeCompare(keyB);
        });
    return [...out, ...remaining];
}

function orderPinnedSessionItems(params: Readonly<{
    items: ReadonlyArray<SessionIndexItem>;
    structuralKeys: ReadonlyArray<string> | undefined;
    fallbackKeys: ReadonlyArray<string> | undefined;
    orderingMode: SessionListOrderingModeV1;
    resolveSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'];
}>): SessionIndexItem[] {
    if (params.orderingMode === 'custom') {
        return reorderPinnedSessionItemsByStructuralKeys(
            params.items,
            params.structuralKeys,
            params.fallbackKeys,
        );
    }

    return sortSessionListIndexItemsByOrderingMode(
        params.items,
        params.orderingMode,
        params.resolveSessionRow,
    ) as SessionIndexItem[];
}

function isManualSessionOrderSupported(
    item: Extract<SessionListIndexItem, { type: 'session' }>,
): boolean {
    return resolveEffectiveOrderingModeForSessionItem(item, 'custom') === 'custom';
}

function applySessionOnlyGroupOrdering(
    source: ReadonlyArray<SessionListIndexItem>,
    orderByGroupKey: Readonly<Record<string, ReadonlyArray<string> | undefined>>,
): SessionListIndexItem[] {
    const sessionsByScope = new Map<string, {
        orderKeys: ReadonlyArray<string> | undefined;
        items: Array<Extract<SessionListIndexItem, { type: 'session' }>>;
    }>();

    for (const item of source) {
        if (item.type !== 'session') continue;
        if (!isManualSessionOrderSupported(item)) continue;
        const groupKey = typeof item.groupKey === 'string' ? item.groupKey : '';
        if (!groupKey) continue;
        const scopeKey = resolveSessionOrderingScopeKey(item);
        if (!scopeKey) continue;
        if (!sessionsByScope.has(scopeKey)) {
            // A predecessor stored a Project root's order under the drawn group key itself.
            const orderKeys = orderByGroupKey[resolveSessionListGroupOrderScope({
                groupKey, folderProjectGroupKey: item.folderProjectGroupKey,
            })] ?? orderByGroupKey[groupKey];
            sessionsByScope.set(scopeKey, { orderKeys, items: [] });
        }
        sessionsByScope.get(scopeKey)!.items.push(item);
    }

    const reorderedByScope = new Map<string, Array<Extract<SessionListIndexItem, { type: 'session' }>>>();
    for (const [scopeKey, { orderKeys: keys, items }] of sessionsByScope.entries()) {
        if (!keys || keys.length === 0) continue;
        reorderedByScope.set(scopeKey, reorderSessionItemsByKeys(items, keys));
    }

    if (reorderedByScope.size === 0) {
        return source as SessionListIndexItem[];
    }

    const indicesByScope = new Map<string, number>();
    const out: SessionListIndexItem[] = [];
    let didChange = false;
    for (const item of source) {
        if (item.type !== 'session') {
            out.push(item);
            continue;
        }
        const scopeKey = resolveSessionOrderingScopeKey(item);
        if (!scopeKey) {
            out.push(item);
            continue;
        }
        const replacementList = reorderedByScope.get(scopeKey);
        if (!replacementList) {
            out.push(item);
            continue;
        }
        const index = indicesByScope.get(scopeKey) ?? 0;
        const replacement = replacementList[index] ?? item;
        if (replacement !== item) {
            didChange = true;
        }
        out.push(replacement);
        indicesByScope.set(scopeKey, index + 1);
    }

    return didChange ? out : (source as SessionListIndexItem[]);
}

type VisibleSessionListHeaderState = {
    pendingServerHeader: Extract<SessionListIndexItem, { type: 'header' }> | null;
    pendingSectionHeader: Extract<SessionListIndexItem, { type: 'header' }> | null;
    pendingGroupHeaders: Array<Extract<SessionListIndexItem, { type: 'header' }>>;
};

function createVisibleSessionListHeaderState(): VisibleSessionListHeaderState {
    return {
        pendingServerHeader: null,
        pendingSectionHeader: null,
        pendingGroupHeaders: [],
    };
}

function pendingHeadersContainFolder(headers: ReadonlyArray<Extract<SessionListIndexItem, { type: 'header' }>>): boolean {
    return headers.some((item) => item.headerKind === 'folder');
}

function flushPendingFolderHeaders(params: Readonly<{
    out: SessionListIndexItem[];
    headerState: VisibleSessionListHeaderState;
    keepEmptyFolders?: boolean;
}>): boolean {
    if (params.keepEmptyFolders === false || !pendingHeadersContainFolder(params.headerState.pendingGroupHeaders)) return false;
    if (params.headerState.pendingServerHeader) {
        params.out.push(params.headerState.pendingServerHeader);
        params.headerState.pendingServerHeader = null;
    }
    if (params.headerState.pendingSectionHeader) {
        params.out.push(params.headerState.pendingSectionHeader);
    }
    params.out.push(...params.headerState.pendingGroupHeaders);
    params.headerState.pendingSectionHeader = null;
    params.headerState.pendingGroupHeaders = [];
    return true;
}

/** Pinned, Needs you and Working list rows directly: a group that follows one is not part of it. */
export function isFlatSessionListBandHeader(header: Pick<Extract<SessionListIndexItem, { type: 'header' }>, 'headerKind'>): boolean {
    return header.headerKind === 'pinned' || header.headerKind === 'attention' || header.headerKind === 'working';
}

/**
 * Drops headers with nothing under them. Account Section headers retain their assignment/count context
 * even when members are off-window or displayed under a lead, if the view shows All kinds.
 */
export function pruneOrphanHeaders(
    items: ReadonlyArray<SessionListIndexItem>,
    options: Readonly<{ keepEmptyFolders?: boolean; keepSessionsHeader?: boolean }> = {},
): SessionListIndexItem[] {
    const out: SessionListIndexItem[] = [];
    const headerState = createVisibleSessionListHeaderState();
    const keepEmptyFolders = options.keepEmptyFolders;

    for (const item of items) {
        if (item.type === 'header') {
            // The single-section "Sessions" label would sit over Runs it does not hold.
            if (options.keepSessionsHeader === false && item.headerKind === 'sessions') continue;
            flushPendingFolderHeaders({ out, headerState, keepEmptyFolders });
            if (item.headerKind === 'server') {
                headerState.pendingServerHeader = item;
                headerState.pendingSectionHeader = null;
                headerState.pendingGroupHeaders = [];
                continue;
            }
            // Flat shortcut/pin bands cannot own a following group's rows. A
            // final Top suppression may have removed their last base occurrence.
            headerState.pendingGroupHeaders = headerState.pendingGroupHeaders.filter(pending => !isFlatSessionListBandHeader(pending));
            if (isPrimarySessionListSectionHeader(item)) {
                headerState.pendingSectionHeader = item;
                headerState.pendingGroupHeaders = [];
            } else {
                // Only a folder can extend a pending ancestor's context. Peer
                // Project/date bands followed by another band own no rows.
                if (item.headerKind !== 'folder') headerState.pendingGroupHeaders = [];
                else if (keepEmptyFolders === false) {
                    headerState.pendingGroupHeaders = headerState.pendingGroupHeaders.filter(pending => pending.headerKind === 'project'
                        || (pending.headerKind === 'folder' && (pending.folderDepth ?? 0) < (item.folderDepth ?? 0)));
                }
                headerState.pendingGroupHeaders.push(item);
            }
            continue;
        }
        if (headerState.pendingServerHeader) {
            out.push(headerState.pendingServerHeader);
            headerState.pendingServerHeader = null;
        }
        if (headerState.pendingSectionHeader) {
            out.push(headerState.pendingSectionHeader);
            headerState.pendingSectionHeader = null;
        }
        if (keepEmptyFolders === false) {
            const pending = headerState.pendingGroupHeaders;
            let lastFolder = pending.length - 1;
            for (; lastFolder >= 0; lastFolder -= 1) {
                const header = pending[lastFolder];
                if (header?.headerKind === 'folder' && header.groupKey === item.groupKey) break;
            }
            headerState.pendingGroupHeaders = lastFolder >= 0 ? pending.slice(0, lastFolder + 1)
                : pending.filter(header => header.headerKind !== 'folder');
        }
        if (headerState.pendingGroupHeaders.length > 0) {
            out.push(...headerState.pendingGroupHeaders);
            headerState.pendingGroupHeaders = [];
        }
        out.push(item);
    }

    flushPendingFolderHeaders({ out, headerState, keepEmptyFolders });
    return out;
}

function filterHideInactiveSessions(
    items: ReadonlyArray<SessionListIndexItem>,
    resolveSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'],
    serverFilteredInactiveServerIds?: ReadonlySet<string> | null,
): SessionListIndexItem[] {
    // Activity chooses rows, while the single header owner retains their Home,
    // primary band and genuine empty Account Sections.
    return pruneOrphanHeaders(items.filter(item => {
        if (item.type === 'header') return item.headerKind !== 'inactive';
        if (item.type !== 'session') return false;
        const row = resolveSessionRowForItem(item, resolveSessionRow);
        const isActive = item.section === 'active' || row?.active === true;
        const keepVisible = item.keepVisibleWhenInactive === true || row?.keepVisibleWhenInactive === true;
        const serverFiltered = item.serverId
            ? serverFilteredInactiveServerIds?.has(item.serverId) === true
            : false;
        return isActive || keepVisible || serverFiltered || row?.origin?.kind === 'run_step';
    }));
}

function applyPinnedSessionListIndexFlags(params: Readonly<{
    ordered: ReadonlyArray<SessionListIndexItem>;
    pinnedSessionKeys: ReadonlyArray<string>;
    trackMissingPinnedSessionKeys: boolean;
}>): Readonly<{
    ordered: SessionListIndexItem[];
    missingPinnedSessionKeys: number;
}> {
    if (params.pinnedSessionKeys.length === 0 || params.ordered.length === 0) {
        return {
            ordered: params.ordered as SessionListIndexItem[],
            missingPinnedSessionKeys: params.trackMissingPinnedSessionKeys ? params.pinnedSessionKeys.length : 0,
        };
    }

    const pinnedSet = new Set(params.pinnedSessionKeys);
    const missingPinnedSet = params.trackMissingPinnedSessionKeys
        ? new Set(params.pinnedSessionKeys)
        : null;
    let changed = false;
    const next = params.ordered.map((item) => {
        if (item.type !== 'session') return item;
        const key = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
        if (!key || !pinnedSet.has(key)) return item;
        missingPinnedSet?.delete(key);
        if (item.pinned === true && item.variant === 'default') return item;
        changed = true;
        return {
            ...item,
            pinned: true,
            variant: 'default' as const,
        };
    });

    return {
        ordered: changed ? next : params.ordered as SessionListIndexItem[],
        missingPinnedSessionKeys: missingPinnedSet?.size ?? 0,
    };
}

function buildPinnedSessionListIndexItems(params: Readonly<{
    ordered: ReadonlyArray<SessionListIndexItem>;
    pinnedSessionKeys: ReadonlyArray<string>;
}>): Readonly<{
    pinnedSessions: Array<Extract<SessionListIndexItem, { type: 'session' }>>;
    remainder: SessionListIndexItem[];
}> {
    const pinnedSet = new Set(params.pinnedSessionKeys);
    const pinnedSessions: Array<Extract<SessionListIndexItem, { type: 'session' }>> = [];
    const remainder: SessionListIndexItem[] = [];

    for (const item of params.ordered) {
        if (item.type !== 'session') {
            remainder.push(item);
            continue;
        }
        const key = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
        if (key && pinnedSet.has(key)) {
            pinnedSessions.push({
                ...item,
                pinned: true,
                groupKey: PINNED_GROUP_KEY_V1,
                groupKind: 'pinned',
                variant: 'default',
                attentionPlacementReason: undefined,
                workingPlacementReason: undefined,
            });
            continue;
        }
        remainder.push(item);
    }

    return { pinnedSessions, remainder };
}

type VisibleSessionListProjectionTelemetry = Readonly<{
    missingPinnedSessionKeys: number;
    visiblePlaceholderRows: number;
}>;

type VisibleSessionListTelemetrySink = {
    projectionTelemetry?: VisibleSessionListProjectionTelemetry;
};

function recordSourceProjectionTelemetry(
    telemetrySink: VisibleSessionListTelemetrySink | undefined,
    visiblePlaceholderRows: number,
): void {
    if (!telemetrySink) return;
    telemetrySink.projectionTelemetry = {
        missingPinnedSessionKeys: 0,
        visiblePlaceholderRows,
    };
}

type VisibleSessionListGlobalPlacementPlan = Readonly<{
    attentionPlacement: Readonly<{ attentionItems: SessionListIndexItem[] }> | null;
    workingPlacement: Readonly<{ workingItems: SessionListIndexItem[] }> | null;
    remainder: SessionListIndexItem[];
}>;

function buildVisibleSessionListGlobalPlacementPlan(params: Readonly<{
    ordered: ReadonlyArray<SessionListIndexItem>;
    options: ComputeVisibleSessionListIndexParams;
    nowMs: number;
}>): VisibleSessionListGlobalPlacementPlan {
    const globalAttentionSource = pruneOrphanHeaders(params.ordered);
    const globalPlacements = buildSessionListGlobalPlacements({
        source: globalAttentionSource,
        // Top base suppression follows final filtering and parent-work nesting.
        placement: params.options.sessionListAttentionPlacementV1 === 'inPlace' ? 'inPlace' : 'both',
        previousPresentedIndex: params.options.previousPresentedIndex,
        holdMembership: params.options.attentionInteractionHeld,
        supplementalNeedsYouSessionKeys: params.options.supplementalNeedsYouSessionKeys,
        backgroundWorkAttentionMode: params.options.backgroundWorkAttentionMode,
        isUnreadByFollowRules: params.options.isUnreadByFollowRules,
        attentionOptions: { ...params.options.attentionPlacement, mode: 'global' },
        workingOptions: { ...params.options.workingPlacement, mode: 'global' },
        resolveSessionRow: params.options.resolveSessionRow,
        nowMs: params.nowMs,
    });
    const attentionPlacement = globalPlacements && globalPlacements.attentionPromotedCount > 0
        ? { attentionItems: globalPlacements.attentionItems }
        : null;
    const workingPlacement = globalPlacements && globalPlacements.workingPromotedCount > 0
        ? { workingItems: globalPlacements.workingItems }
        : null;

    return {
        attentionPlacement,
        workingPlacement,
        remainder: globalPlacements
            ? pruneOrphanHeaders(globalPlacements.remainder)
            : globalAttentionSource,
    };
}

function computeVisibleSessionListIndexUnmeasured(
    params: ComputeVisibleSessionListIndexParams,
    telemetrySink?: VisibleSessionListTelemetrySink,
): SessionListIndexItem[] | null {
    const inputSource = params.source;
    if (!inputSource) return null;

    const layoutChoice = params.sessionListLayoutChoice ?? 'projects';
    const source = projectSessionListIndexForLayout({
        source: inputSource,
        choice: layoutChoice,
        resolveSessionRow: params.resolveSessionRow,
        nowMs: params.nowMs,
    });
    const sessionKeyAliases = buildCanonicalSessionKeyAliases(source);
    const pinnedSessionKeys = canonicalizeSessionKeyReferences(params.pinnedSessionKeysV1, sessionKeyAliases);
    const sessionListGroupOrderV1 = canonicalizeSessionListGroupOrder(
        params.sessionListGroupOrderV1 ?? {},
        sessionKeyAliases,
    );
    const effectiveParams: ComputeVisibleSessionListIndexParams = {
        ...params,
        pinnedSessionKeysV1: pinnedSessionKeys,
        sessionListGroupOrderV1,
        attentionPlacement: params.attentionPlacement
            ? {
                ...params.attentionPlacement,
                includeArchived: (params.corpusStorage ?? 'active') === 'archived',
            }
            : undefined,
        workingPlacement: params.workingPlacement
            ? {
                ...params.workingPlacement,
                retainSessionKeys: canonicalizeSessionKeyReferences(
                    params.workingPlacement.retainSessionKeys,
                    sessionKeyAliases,
                ),
            }
            : undefined,
    };

    const sessionListOrderingModeV1 = layoutChoice === 'recent_activity' ? 'updated' : 'custom';
    const presentationEnabled = params.presentation.enabled === true;
    const attentionPlacementEnabled = params.sessionListAttentionPlacementV1 !== 'inPlace';
    const workingPlacementEnabled = attentionPlacementEnabled;
    const placementNowMs = params.nowMs ?? Date.now();
    const corpusStorage = params.corpusStorage ?? 'active';
    const hideInactiveSessions = corpusStorage === 'active' && params.hideInactiveSessions;
    const noOrderingOverrides = !Object.values(sessionListGroupOrderV1).some(
        (keys) => Array.isArray(keys) && keys.length > 0,
    ) && !Object.values(params.sessionWorkspaceOrderV1 ?? {}).some(
        (keys) => Array.isArray(keys) && keys.length > 0,
    );
    const sourceState = inspectVisibleSessionListSourceState(source, params.resolveSessionRow);
    const hasNonCustomSessionOrdering = hasNonCustomEffectiveSessionOrdering(source, sessionListOrderingModeV1);

    if (
        sessionListOrderingModeV1 === 'custom'
        && corpusStorage === 'active'
        && !hideInactiveSessions
        && pinnedSessionKeys.length === 0
        && !attentionPlacementEnabled
        && !workingPlacementEnabled
        && !presentationEnabled
        && noOrderingOverrides
        && !sourceState.hasArchivedSessionItems
        && !sourceState.hasMissingSessionRows
        && !sourceState.hasOrphanHeaders
        && !hasNonCustomSessionOrdering
    ) {
        recordSourceProjectionTelemetry(telemetrySink, sourceState.visiblePlaceholderRows);
        return source as SessionListIndexItem[];
    }

    const orderedByGroup = sessionListOrderingModeV1 === 'custom'
        ? applySessionOnlyGroupOrdering(source, sessionListGroupOrderV1)
        : source;
    if (
        sessionListOrderingModeV1 === 'custom'
        && orderedByGroup === source
        && corpusStorage === 'active'
        && !hideInactiveSessions
        && pinnedSessionKeys.length === 0
        && !attentionPlacementEnabled
        && !workingPlacementEnabled
        && !presentationEnabled
        && !sourceState.hasArchivedSessionItems
        && !sourceState.hasMissingSessionRows
        && !sourceState.hasOrphanHeaders
        && !hasNonCustomSessionOrdering
    ) {
        recordSourceProjectionTelemetry(telemetrySink, sourceState.visiblePlaceholderRows);
        return source as SessionListIndexItem[];
    }

    const ordered = sortSessionListIndexItemsByOrderingMode(
        orderedByGroup,
        sessionListOrderingModeV1,
        params.resolveSessionRow,
    );
    if (
        sessionListOrderingModeV1 !== 'custom'
        && ordered === source
        && corpusStorage === 'active'
        && !hideInactiveSessions
        && pinnedSessionKeys.length === 0
        && !attentionPlacementEnabled
        && !workingPlacementEnabled
        && !presentationEnabled
        && !sourceState.hasArchivedSessionItems
        && !sourceState.hasMissingSessionRows
        && !sourceState.hasOrphanHeaders
    ) {
        recordSourceProjectionTelemetry(telemetrySink, sourceState.visiblePlaceholderRows);
        return source as SessionListIndexItem[];
    }

    if (
        sessionListOrderingModeV1 === 'custom'
        && corpusStorage === 'active'
        && hideInactiveSessions
        && pinnedSessionKeys.length === 0
        && !attentionPlacementEnabled
        && !workingPlacementEnabled
        && !presentationEnabled
        && noOrderingOverrides
        && !sourceState.hasArchivedSessionItems
        && !sourceState.hasMissingSessionRows
        && !sourceState.hasOrphanHeaders
        && !sourceState.hasInactiveSessionsThatNeedFiltering
        && !hasNonCustomSessionOrdering
    ) {
        recordSourceProjectionTelemetry(telemetrySink, sourceState.visiblePlaceholderRows);
        return source as SessionListIndexItem[];
    }

    const orderedForCorpus = ordered.filter((item) => {
        if (!item || item.type !== 'session') return true;
        const row = resolveSessionRowForItem(item, params.resolveSessionRow);
        if (!row) {
            return layoutChoice === 'recent_activity' && item.groupKind === 'loading';
        }
        return sessionListRowMatchesCorpus(row, corpusStorage);
    });

    const {
        ordered: orderedWithPinnedFlags,
        missingPinnedSessionKeys,
    } = applyPinnedSessionListIndexFlags({
        ordered: orderedForCorpus,
        pinnedSessionKeys,
        trackMissingPinnedSessionKeys: telemetrySink != null,
    });

    const globalPlacement = buildVisibleSessionListGlobalPlacementPlan({
        // Native Runs are appended below. Nest only at the final combined owner:
        // a Session-only fold would discard their still-unresolved step children.
        ordered: orderedWithPinnedFlags,
        options: effectiveParams,
        nowMs: placementNowMs,
    });
    const { attentionPlacement, workingPlacement } = globalPlacement;

    const { pinnedSessions, remainder: nonPinnedRemainder } = buildPinnedSessionListIndexItems({
        ordered: globalPlacement.remainder,
        pinnedSessionKeys,
    });

    const pinnedHeader: Extract<SessionListIndexItem, { type: 'header' }> | null =
        pinnedSessions.length > 0
            ? { type: 'header', title: t('projects.groups.pinned'), headerKind: 'pinned', groupKey: PINNED_GROUP_KEY_V1 }
            : null;

    const pinnedOrdered = orderPinnedSessionItems({
        items: pinnedSessions,
        structuralKeys: sessionListGroupOrderV1[PINNED_GROUP_KEY_V1],
        fallbackKeys: pinnedSessionKeys,
        orderingMode: sessionListOrderingModeV1,
        resolveSessionRow: params.resolveSessionRow,
    });

    const remainderAfterAttentionPruned = pruneOrphanHeaders(nonPinnedRemainder);
    const remainderFiltered = hideInactiveSessions
        ? filterHideInactiveSessions(
            remainderAfterAttentionPruned,
            params.resolveSessionRow,
            params.serverFilteredInactiveServerIds,
        )
        : remainderAfterAttentionPruned;

    // Placed rows left the remainder before it was filtered, so the same
    // hide-inactive filter has to run over the placed band too. Every earned
    // attention reason stamps `keepVisibleWhenInactive` and passes through
    // untouched; only a row standing purely by the account default is hidden
    // here, like any other inactive row.
    const attentionItems = attentionPlacement
        ? (hideInactiveSessions
            ? filterHideInactiveSessions(
                attentionPlacement.attentionItems,
                params.resolveSessionRow,
                params.serverFilteredInactiveServerIds,
            )
            : attentionPlacement.attentionItems)
        : [];

    const result = [
        ...attentionItems,
        ...(workingPlacement ? workingPlacement.workingItems : []),
        ...(pinnedHeader ? [pinnedHeader, ...pinnedOrdered] : []),
        ...remainderFiltered,
    ];
    if (telemetrySink) {
        telemetrySink.projectionTelemetry = {
            missingPinnedSessionKeys,
            visiblePlaceholderRows: countVisiblePlaceholderRows({
                result,
                resolveSessionRow: params.resolveSessionRow,
            }),
        };
    }
    return result;
}

/**
 * One row resolution per Session per compute: the placement passes and the `manager` nesting pass
 * read the same rows, so they share one lookup instead of each resolving the row again.
 */
function resolveEachSessionRowOnce(
    resolveSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'],
): ComputeVisibleSessionListIndexParams['resolveSessionRow'] {
    const rows = new Map<string, SessionListRenderableSession | null>();
    return (serverId, sessionId) => {
        const key = `${serverId ?? ''}\u0000${sessionId}`;
        if (rows.has(key)) return rows.get(key) ?? null;
        const row = resolveSessionRow(serverId, sessionId);
        rows.set(key, row);
        return row;
    };
}

// One projected row and group header per Run summary object and the Project inputs it was resolved with.
const projectedRunRowBySummary = new WeakMap<WorkflowRunSummaryV1, Readonly<{
    serverId: string;
    resolver: SessionListWorkMembershipProjection['projectKeyResolver'];
    workspaceRefs: readonly WorkspaceRefV1[] | undefined;
    censusServerId: string | undefined;
    viewerAccountId: string | undefined;
    fallbackTitles: string;
    attentionPlacement: boolean;
    folderHeader: WorkflowRunGroup['header'] | undefined;
    groupKey: string;
    row: Extract<SessionListIndexItem, { type: 'workflow_run' }>;
    header: WorkflowRunGroup['header'];
}>>();

function projectWorkflowRunRows(
    visible: SessionListIndexItem[],
    params: ComputeVisibleSessionListIndexParams,
    membership: SessionListWorkMembershipProjection,
    headerOptions: Parameters<typeof pruneOrphanHeaders>[1],
): SessionListIndexItem[] {
    const storageFilter = params.storageFilter ?? 'all';
    if (!params.workFilter && !params.workflowRuns && storageFilter === 'all') {
        const nested = nestSessionListReports(visible, params.resolveSessionRow);
        // A report pulled under its lead can empty its own group's header.
        return nested === visible ? visible : pruneOrphanHeaders(nested);
    }
    const filter = membership.filter;
    const runs = !sessionListViewAdmitsRuns(params, filter)
        ? [] : (params.workflowRuns ?? [])
            .filter((run) => membership.runs.get(encodeSessionPairKey(run.serverId, run.summary.id))?.match === 'match');
    const resolveRunProject = membership.projectKeyResolver;
    // Only a Run row reads Project titles; a Session-only list never builds them.
    let projectDisplayIndex: ReturnType<typeof buildProjectGroupDisplayIndex> | undefined;
    const projectDisplay = { get: (key: string) => (projectDisplayIndex ??= buildProjectGroupDisplayIndex(params.workspaceRefs ?? [])).get(key) };
    const followed = membership.followedLeads;
    const shownKeys = followed?.size ? new Set(visible.flatMap(item => item.type === 'session' && !isSessionListShortcutOccurrence(item)
        ? [encodeSessionPairKey(item.serverId ?? '', item.sessionId)] : [])) : undefined;
    // A lead another choice hid (inactive, archived) hides who works for it.
    const standsUnderShownLead = (member: string): boolean => {
        if (!shownKeys || !followed?.has(member)) return false;
        for (let lead = followed.get(member); lead !== undefined; lead = followed.get(lead)) if (!shownKeys.has(lead)) return false;
        return true;
    };
    const sessionItems = visible.filter((item) => {
        if (item.type !== 'session') return item.type === 'header';
        const pairKey = encodeSessionPairKey(item.serverId ?? '', item.sessionId);
        const entry = membership.sessions.get(pairKey);
        if (!matchesSessionListStorageFilter(entry, storageFilter)) return false;
        const key = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
        return Boolean(key && params.supplementalNeedsYouSessionKeys?.has(key))
            || sessionListItemMatchesWorkFilter(entry, filter) || standsUnderShownLead(pairKey);
    });
    const summaryByKey = new Map(runs.map((run) => [encodeSessionPairKey(run.serverId, run.summary.id), run.summary]));
    const runGroups = new Map<string, WorkflowRunGroup>();
    // Header titles also read these localized fallbacks; a language change re-projects every Run.
    const fallbackTitles = `${t('common.loading')}\u0000${t('workflows.title')}\u0000${describeWorkStatusBucket('needs_you')}`;
    const attentionPlacement = params.sessionListAttentionPlacementV1 !== 'inPlace' && params.attentionPlacement?.mode === 'global';
    const resolveScopeId = createCachedScopeIdResolver(params.resolveServerScopeId);
    const viewerAccountIdFor = (serverId: string) => params.viewerAccountIdByServerId?.get(resolveScopeId(serverId));
    const filing = params.workflowFolderAssignments;
    const filingHome = filing && resolveScopeId(filing.serverId);
    const assignedToRun = (serverId: string, summary: WorkflowRunSummaryV1) => summary.sourceArtifactId && filing
        && resolveScopeId(serverId) === filingHome ? filing.assignments[summary.sourceArtifactId] : undefined;
    const folderHeaders = new Map<string, WorkflowRunGroup['header']>();
    const addFolderHeader = (item: SessionListIndexItem) => {
        if (item.type === 'header' && item.headerKind === 'folder' && item.folderId && item.serverId
            && resolveScopeId(item.serverId) === filingHome) folderHeaders.set(item.folderId, item);
    };
    if (filing && runs.length > 0) {
        sessionItems.forEach(addFolderHeader);
        const catalog = params.foldersByHome?.get(filing.serverId) ?? (filingHome ? params.foldersByHome?.get(filingHome) : undefined);
        const missingProjects = new Map<string, WorkflowRunGroup['header']>();
        const folderWorkspaceIdentity = createSessionFolderWorkspaceIdentityV1(params.workspaceRefs, workspaceRefResolutionContextV1(resolveScopeId));
        for (const { serverId, summary } of runs) {
            const folderId = assignedToRun(serverId, summary);
            const workspace = folderId && !folderHeaders.has(folderId) ? catalog?.get(folderId)?.workspace : undefined;
            if (!workspace) continue;
            const { key, projectKey } = folderWorkspaceIdentity(serverId, workspace);
            if (missingProjects.has(key)) continue;
            const fallback = workspace.t === 'workspaceScope' ? { machineId: workspace.machineId ?? undefined, path: workspace.rootPath } : null;
            const groupKey = projectKey ? projectGroupIdentityKey(projectKey) : fallback
                ? sessionProjectGroupingIdentityKey(buildSessionProjectGroupingIdentity(serverId, resolveSessionProjectGroupingKeyParts(fallback))) : key;
            missingProjects.set(key, { type: 'header', headerKind: 'project', serverId, workspace, groupKey,
                ...(projectKey ? { projectKey, workspaceKey: groupKey } : {}), title: projectDisplay.get(groupKey)?.title ?? fallback?.path ?? t('common.loading') });
        }
        if (catalog && missingProjects.size > 0) {
            // A Project can have a filed Run before any of its Sessions have paged in.
            const seeded = applySessionFolderTreeToSessionListIndex({
                source: [...missingProjects.values()],
                workspaceRefs: params.workspaceRefs,
                folders: { v: 1, folders: [...catalog.values()].filter(folder => folder.workspace !== null) },
                assignmentsBySessionKey: {}, collapsedGroupKeys: {},
            }).items;
            seeded.forEach(item => { addFolderHeader(item); sessionItems.push(item); });
        }
    }
    const filedRuns = new Set<string>();
    for (const { serverId, summary } of runs) {
        const folderId = assignedToRun(serverId, summary);
        const folderHeader = folderId ? folderHeaders.get(folderId) : undefined;
        if (folderHeader) filedRuns.add(encodeSessionPairKey(serverId, summary.id));
        // A Run whose summary and placement inputs are unchanged keeps its row and group header.
        const retained = projectedRunRowBySummary.get(summary);
        if (retained && retained.serverId === serverId && retained.resolver === resolveRunProject
            && retained.workspaceRefs === params.workspaceRefs && retained.censusServerId === params.workspaceRefsServerId
            && retained.viewerAccountId === viewerAccountIdFor(serverId) && retained.fallbackTitles === fallbackTitles
            && retained.attentionPlacement === attentionPlacement && retained.folderHeader === folderHeader) {
            const group = runGroups.get(retained.groupKey);
            if (group) group.rows.push(retained.row);
            else runGroups.set(retained.groupKey, { rows: [retained.row], header: retained.header });
            continue;
        }
        const section = isTerminalWorkflowRunState(summary.state) ? 'inactive' : 'active';
        const where = summary.where;
        const scope = where ? normalizeSessionFolderWorkspaceRef({
            t: 'workspaceScope', serverId, machineId: where.machineId, rootPath: where.directory,
        }) : null;
        const reference = where?.workspaceRefId ? normalizeSessionFolderWorkspaceRef({
            t: 'workspaceRef', serverId, workspaceRefId: where.workspaceRefId,
        }) : null;
        const census = admitProjectWorkspaceCensusForSubject({
            subject: { kind: 'run', ownerAccountId: summary.ownerAccountId }, rowServerId: serverId,
            censusServerId: params.workspaceRefsServerId,
            viewerAccountId: viewerAccountIdFor(serverId),
            workspaceRefs: params.workspaceRefs, sessionProjectKeyResolver: resolveRunProject,
        });
        const resolved = census.sessionProjectKeyResolver?.(where ? {
            ...(where.workspaceRefId ? { workspaceId: where.workspaceRefId } : {}), machineId: where.machineId, path: where.directory,
        } : null, serverId);
        const project = resolved?.kind === 'resolved' ? resolved.projectKey : undefined;
        const projectGroupKey = project ? projectGroupIdentityKey(project) : sessionProjectGroupingIdentityKey(buildSessionProjectGroupingIdentity(
            serverId, resolveSessionProjectGroupingKeyParts(where ? { machineId: where.machineId, path: where.directory } : null),
        ));
        const needsYou = attentionPlacement && isWorkStatusNeedsYou(resolveWorkStatusTone({
            kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(summary),
        }));
        const groupKey = needsYou ? ATTENTION_PLACEMENT_GROUP_KEY_V1 : folderHeader?.groupKey ?? projectGroupKey;
        const fallbackIdentity = project ? null : readSessionWorkspaceFallbackIdentity(projectGroupKey);
        const workspace = reference ?? scope;
        const baseline = project ? projectDisplay.get(projectGroupKey)?.baseline : null;
        const row: Extract<SessionListIndexItem, { type: 'workflow_run' }> = {
            type: 'workflow_run', runId: summary.id, serverId, groupKey,
            groupKind: needsYou ? 'attention' : folderHeader ? 'folder' : 'project', section,
            ...(folderHeader ? { folderId: folderHeader.folderId, folderDepth: (folderHeader.folderDepth ?? 0) + 1 } : {}),
            ...(workspace ? { workspace } : {}),
        };
        const header: WorkflowRunGroup['header'] = needsYou ? {
            type: 'header', headerKind: 'attention', groupKey, title: describeWorkStatusBucket('needs_you'),
        } : folderHeader ?? { type: 'header', headerKind: 'project', groupKey,
            workspaceKey: fallbackIdentity ? buildSessionWorkspaceFallbackOrderKey(fallbackIdentity) : groupKey, serverId,
            title: project ? projectDisplay.get(groupKey)?.title ?? t('common.loading') : where?.directory ?? t('workflows.title'),
            ...(project ? { projectKey: project } : {}), ...(workspace ? { workspace } : {}),
            ...(project ? { workspaceScopeHint: baseline && !isManagedWorkspaceRefV2(baseline)
                ? { serverId, machineId: baseline.machineId, rootPath: baseline.rootPath } : null }
                : where ? { workspaceScopeHint: { serverId, machineId: where.machineId, rootPath: where.directory } } : {}),
        };
        projectedRunRowBySummary.set(summary, { serverId, resolver: resolveRunProject, workspaceRefs: params.workspaceRefs,
            censusServerId: params.workspaceRefsServerId, viewerAccountId: viewerAccountIdFor(serverId), fallbackTitles,
            attentionPlacement, folderHeader, groupKey, row, header });
        const group = runGroups.get(groupKey);
        if (group) group.rows.push(row);
        else runGroups.set(groupKey, { rows: [row], header });
    }
    const attentionRuns = runGroups.get(ATTENTION_PLACEMENT_GROUP_KEY_V1);
    let mergeItems = sessionItems;
    if (attentionRuns) {
        // A step belongs to its Run: once the Run is in Needs you, the step is shown under it there, never also as a
        // Needs-you row of its own (fix 5, ruling 2026-11-19). Its count stays: the nested row replaces the dropped one.
        const runKeys = new Set(attentionRuns.rows.map(row => encodeSessionPairKey(row.serverId, row.runId)));
        const stepReasons = new Map<string, NonNullable<Extract<SessionListIndexItem, { type: 'session' }>['attentionPlacementReason']>>();
        const unpromotedItems = sessionItems.filter(item => {
            if (item.type !== 'session' || item.occurrenceRole !== 'needsYou') return true;
            const origin = params.resolveSessionRow(item.serverId ?? null, item.sessionId)?.origin;
            if (origin?.kind !== 'run_step' || !origin.runId || !runKeys.has(encodeSessionPairKey(item.serverId ?? '', origin.runId))) return true;
            if (item.attentionPlacementReason !== undefined) {
                stepReasons.set(encodeSessionPairKey(item.serverId ?? '', item.sessionId), item.attentionPlacementReason);
            }
            return false;
        });
        const headerIndex = unpromotedItems.findIndex(item => item.type === 'header' && item.headerKind === 'attention');
        if (headerIndex < 0) mergeItems = [{ ...attentionRuns.header, eligibleCount: attentionRuns.rows.length }, ...unpromotedItems];
        else mergeItems = unpromotedItems.map((item, index) => {
            if (index === headerIndex && item.type === 'header') {
                return { ...item, eligibleCount: (item.eligibleCount ?? 0) + attentionRuns.rows.length };
            }
            if (stepReasons.size === 0 || item.type !== 'session' || isSessionListShortcutOccurrence(item)) return item;
            const reason = stepReasons.get(encodeSessionPairKey(item.serverId ?? '', item.sessionId));
            return reason === undefined ? item : { ...item, attentionPlacementReason: reason };
        });
    }
    const output = mergeWorkflowRunGroups(mergeItems, runGroups);
    let arranged = output;
    if (params.sessionListLayoutChoice === 'recent_activity' && runs.length > 0) {
        const ordinaryStart = findOrdinarySessionListStart(output);
        // Read each row's activity once per projection, not once per sort comparison.
        const activityByItem = new Map<Exclude<SessionListIndexItem, { type: 'header' }>, number>();
        const activity = (item: Exclude<SessionListIndexItem, { type: 'header' }>) => {
            let value = activityByItem.get(item);
            if (value === undefined) {
                value = item.type === 'session'
                    ? readSessionListMeaningfulActivityAt(params.resolveSessionRow(item.serverId, item.sessionId))
                    : Date.parse(summaryByKey.get(encodeSessionPairKey(item.serverId, item.runId))?.updatedAt ?? '') || 0;
                activityByItem.set(item, value);
            }
            return value;
        };
        const sections: SessionListIndexItem[] = [];
        const loading: SessionListIndexItem[] = [];
        const work: Array<Exclude<SessionListIndexItem, { type: 'header' }>> = [];
        for (const item of output.slice(ordinaryStart)) {
            const kind = item.type === 'header' ? item.headerKind : item.groupKind;
            if (kind === 'folder') sections.push(item);
            else if (kind === 'loading') loading.push(item);
            else if (item.type !== 'header') work.push(item);
        }
        work.sort((a, b) => activity(b) - activity(a));
        arranged = [...output.slice(0, ordinaryStart), ...sections, ...buildSessionListDateGroups({ items: work, readMeaningfulActivityAt: activity, nowMs: params.nowMs })
            .flatMap((group): SessionListIndexItem[] => [{ type: 'header', headerKind: 'date', groupKey: buildRecentSessionListDateGroupKey(group.dateKey), title: group.title },
                ...group.items.map((item) => ({ ...item, groupKey: buildRecentSessionListDateGroupKey(group.dateKey), groupKind: 'date' as const }))]), ...loading];
    }
    const nested = nestSessionListReports(arranged, params.resolveSessionRow, (serverId, runId) => {
        const key = encodeSessionPairKey(serverId, runId);
        if (filedRuns.has(key)) return null;
        const summary = summaryByKey.get(key);
        return resolveWorkflowRunParentSessionId(summary);
    });
    return pruneOrphanHeaders(nested, headerOptions);
}

/** Whether this view can place a Run at all: its kinds, corpus and storage, never the rows that happen to load. */
function sessionListViewAdmitsRuns(params: ComputeVisibleSessionListIndexParams, filter: SessionListFilterV1): boolean {
    return params.corpusStorage !== 'archived' && (params.storageFilter ?? 'all') !== 'direct'
        && canSessionListFilterIncludeRunsV1(filter);
}

function matchesSessionListStorageFilter(entry: SessionMembership | undefined, storageFilter?: SessionListStorageFilter): boolean {
    return storageFilter === undefined || storageFilter === 'all' || entry?.sourceKind === storageFilter;
}

function sessionListItemMatchesWorkFilter(entry: SessionMembership | undefined, filter: SessionListFilterV1): boolean {
    const step = entry?.row?.origin?.kind === 'run_step';
    // A step represents an admitted native Run; only its Run's protected starter
    // is filtered. The nesting owner removes a step when its Run is absent.
    return entry?.match === 'match' && (step ? filter.show.includes('runs') : filter.show.includes('sessions'));
}

function admitSupplementalAttention(params: ComputeVisibleSessionListIndexParams,
    membership: SessionListWorkMembershipProjection): ComputeVisibleSessionListIndexParams {
    if (!params.workFilter || (!params.supplementalNeedsYouSessionKeys?.size
        && !(params.attentionInteractionHeld && params.previousPresentedIndex?.length))) return params;
    const ordinaryKeys = new Set<string>();
    const sourceKeys = new Set<string>();
    for (const item of params.source ?? []) {
        if (item.type !== 'session') continue;
        const pairKey = encodeSessionPairKey(item.serverId ?? '', item.sessionId);
        const entry = membership.sessions.get(pairKey);
        if (!entry?.row || !matchesSessionListStorageFilter(entry, params.storageFilter)) continue;
        const key = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
        if (!key) continue;
        sourceKeys.add(key);
        if (params.discoverAvailableKinds ? entry.match === 'match' : sessionListItemMatchesWorkFilter(entry, params.workFilter)) ordinaryKeys.add(key);
        else if (membership.followedLeads?.has(pairKey)) ordinaryKeys.add(key);
    }
    const supplementalKeys = new Set<string>();
    if (params.sessionListAttentionPlacementV1 === 'inPlace' && params.attentionInteractionHeld && params.previousPresentedIndex) {
        for (const item of params.previousPresentedIndex) {
            if (item.type !== 'session' || item.supplementalAttention !== true) continue;
            const key = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
            if (key && sourceKeys.has(key)) supplementalKeys.add(key);
        }
    } else {
        for (const key of params.supplementalNeedsYouSessionKeys ?? []) {
            if (sourceKeys.has(key) && !ordinaryKeys.has(key)) supplementalKeys.add(key);
        }
    }
    // Filter before nesting: an outside shortcut cannot bring quiet relatives or
    // lend a Top occurrence a base anchor that is absent from the selected space.
    const source = pruneOrphanHeaders((params.source ?? []).flatMap((item): SessionListIndexItem[] => {
        if (item.type !== 'session') return [item];
        const key = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
        if (!key || (!ordinaryKeys.has(key) && !supplementalKeys.has(key))) return [];
        if (supplementalKeys.has(key)) return [item.supplementalAttention ? item : { ...item, supplementalAttention: true }];
        if (!item.supplementalAttention) return [item];
        const { supplementalAttention: _previousSupplement, ...ordinary } = item;
        return [ordinary];
    }));
    // The supplied set is the space's include-everywhere choice: a held list without that choice and without a held
    // outside row keeps it absent, so Needs you does not read "from everywhere" while the pointer rests on it (F3).
    const includesEverywhere = params.supplementalNeedsYouSessionKeys !== undefined || supplementalKeys.size > 0;
    return { ...params, source, supplementalNeedsYouSessionKeys: includesEverywhere ? supplementalKeys : undefined };
}

/** Project group headers ranked by their first Run in the served window order. */
function seedRunsOnlyProjectGroups(items: readonly SessionListIndexItem[],
    runs: NonNullable<ComputeVisibleSessionListIndexParams['workflowRuns']>): SessionListIndexItem[] {
    const rankByRun = new Map(runs.map((run, index) => [encodeSessionPairKey(run.serverId, run.summary.id), index]));
    const groups: { header: SessionListIndexItem; rank: number }[] = [];
    let current: { header: SessionListIndexItem; rank: number } | null = null;
    for (const item of items) {
        if (item.type === 'header') {
            if (item.headerKind === 'folder') continue;
            current = item.headerKind === 'project' ? { header: item, rank: Number.POSITIVE_INFINITY } : null;
            if (current) groups.push(current);
        } else if (current && item.type === 'workflow_run') {
            current.rank = Math.min(current.rank, rankByRun.get(encodeSessionPairKey(item.serverId, item.runId)) ?? Number.POSITIVE_INFINITY);
        }
    }
    return groups.sort((left, right) => left.rank - right.rank).map(group => group.header);
}

/** The global Needs you, Working and Pinned bands precede the ordinary list. */
function findOrdinarySessionListStart(items: readonly SessionListIndexItem[]): number {
    if (items[0]?.type !== 'header' || !isFlatSessionListBandHeader(items[0])) return 0;
    const start = items.findIndex(item => item.type === 'header' && !isFlatSessionListBandHeader(item));
    return start < 0 ? items.length : start;
}

function projectVisibleSessionListRows(visible: SessionListIndexItem[], params: ComputeVisibleSessionListIndexParams,
    membership: SessionListWorkMembershipProjection): SessionListIndexItem[] {
    const includesSessions = membership.filter.show.includes('sessions');
    const headerOptions = {
        keepEmptyFolders: (params.workKindOptions ?? SESSION_LIST_KINDS_V1).every(kind => membership.filter.show.includes(kind)),
        // One structure for every Home of a view (lab `clgroups`): the "Sessions" label names a band only
        // in a view that cannot also place Runs there, so it never depends on which rows a Home has loaded.
        keepSessionsHeader: includesSessions && !sessionListViewAdmitsRuns(params, membership.filter),
    };
    const withRuns = projectWorkflowRunRows(visible, params, membership, headerOptions);
    const layoutChoice = params.sessionListLayoutChoice ?? 'projects';
    let presented = withRuns;
    if (params.presentation.enabled) {
        const ordinaryStart = findOrdinarySessionListStart(withRuns);
        const ordinary = ordinaryStart === 0 ? withRuns : withRuns.slice(ordinaryStart);
        const grouped = applySessionListIndexPresentation(ordinary, {
            enabled: true,
            presentation: resolveSessionListLayoutPresentation(layoutChoice, params.presentation.presentation),
            selectedServerIds: params.presentation.selectedServerIds,
        });
        if (grouped !== ordinary) presented = [...withRuns.slice(0, ordinaryStart), ...grouped];
    }
    const projected = layoutChoice === 'projects'
        ? completeSessionProjectGroupOrder({ source: presented,
            // Runs-only shows no Session: its folders are seeded by the Runs it shows, newest
            // first (the window's server order), not by a Sessions corpus it does not present.
            creationSeed: !membership.filter.show.includes('sessions') ? seedRunsOnlyProjectGroups(presented, params.workflowRuns ?? []) : params.source ?? [],
            previousPresentedIndex: params.previousPresentedIndex, savedOrder: params.sessionWorkspaceOrderV1 ?? {} })
        : presented;
    if (params.sessionListAttentionPlacementV1 === 'top') {
        const promoted = new Set(projected.flatMap(item => item.type === 'session'
            && (item.occurrenceRole === 'needsYou' || item.occurrenceRole === 'working')
            ? [normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey] : []));
        return pruneOrphanHeaders(projected.filter(item => item.type !== 'session'
            || item.occurrenceRole === 'needsYou' || item.occurrenceRole === 'working'
            || item.reportsParent === true
            || !promoted.has(normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey)), headerOptions);
    }
    return params.sessionListAttentionPlacementV1 === 'inPlace' && params.supplementalNeedsYouSessionKeys?.size
        ? restoreSessionListContextHeaders(reconcileSupplementalSessionListAttention({ source: projected,
            supplementalKeys: params.supplementalNeedsYouSessionKeys,
            previousPresentedIndex: params.previousPresentedIndex,
            holdMembership: params.attentionInteractionHeld === true }), projected)
        : projected;
}

function computeVisibleSessionListIndexWithMembership(
    inputParams: ComputeVisibleSessionListIndexParams,
    membership: SessionListWorkMembershipProjection,
    observeEligibleItems: (items: readonly SessionListIndexItem[]) => void,
): SessionListIndexItem[] | null {
    const source = inputParams.source ?? (inputParams.workflowRuns?.length ? [] : null);
    if (!source) return null;
    const params = admitSupplementalAttention({
        ...inputParams,
        source,
        resolveSessionRow: resolveEachSessionRowOnce(inputParams.resolveSessionRow),
    }, membership);
    if (!syncPerformanceTelemetry.isEnabled()) {
        const visible = computeVisibleSessionListIndexUnmeasured(params);
        observeEligibleItems(visible ?? []);
        return visible ? projectVisibleSessionListRows(visible, params, membership) : visible;
    }

    const startedAtMs = nowMs();
    const telemetrySink: VisibleSessionListTelemetrySink = {};
    const result = computeVisibleSessionListIndexUnmeasured(params, telemetrySink);
    observeEligibleItems(result ?? []);
    const sessionCount = countSessionItems(source);
    const projectionTelemetry = telemetrySink.projectionTelemetry ?? {
        missingPinnedSessionKeys: 0,
        visiblePlaceholderRows: 0,
    };
    syncPerformanceTelemetry.recordDuration(
        'sync.sessions.list.visible.compute',
        nowMs() - startedAtMs,
        {
            items: source.length,
            sessions: sessionCount,
            headers: source.length - sessionCount,
            fastPath: result === source ? 1 : 0,
            hideInactive: params.corpusStorage === 'archived'
                ? 0
                : params.hideInactiveSessions === true ? 1 : 0,
            pins: countPinnedSessionKeys(params.pinnedSessionKeysV1),
            missingPinnedSessionKeys: projectionTelemetry.missingPinnedSessionKeys,
            visiblePlaceholderRows: projectionTelemetry.visiblePlaceholderRows,
            customOrder: countOrderedGroups(params.sessionListGroupOrderV1),
            attentionPlacementEnabled: params.sessionListAttentionPlacementV1 !== 'inPlace' ? 1 : 0,
            attentionPlacementGlobal: params.sessionListAttentionPlacementV1 !== 'inPlace' ? 1 : 0,
            workingPlacementEnabled: params.sessionListAttentionPlacementV1 !== 'inPlace' ? 1 : 0,
            workingPlacementGlobal: params.sessionListAttentionPlacementV1 !== 'inPlace' ? 1 : 0,
            presentationEnabled: params.presentation.enabled === true ? 1 : 0,
            storageFilter: params.storageFilter && params.storageFilter !== 'all' ? 1 : 0,
        },
    );
    return result ? projectVisibleSessionListRows(result, params, membership) : result;
}

/**
 * Every fact the passes of this projection read from one Session row, with the projection's other
 * inputs fixed: work status and awareness coverage (group rollups), global placement, ordering and
 * date grouping, corpus and inactive filtering, report nesting, storage kind, and the facts accepted
 * Project grouping resolves from. A pass that starts reading another row field adds it here.
 */
function readVisibleSessionListRowFacts(
    item: Extract<SessionListIndexItem, { type: 'session' }>,
    row: SessionListRenderableSession,
    params: ComputeVisibleSessionListIndexParams,
    nowMs: number,
): readonly unknown[] {
    const { facts, status } = readSessionListRowWorkStatus(row, nowMs);
    const ordering = buildSessionListSessionOrderingKey({ item, row });
    return [
        status, isSessionAwarenessContentReadableV1(facts.awareness.encryption ?? 'unknown'),
        ...readSessionListRowPlacementFacts({ session: row,
            sessionKey: normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey ?? '',
            standingPolicy: params.attentionPlacement?.standingPolicy, nowMs,
            backgroundWorkAttentionMode: params.backgroundWorkAttentionMode, isUnreadByFollowRules: params.isUnreadByFollowRules }),
        ordering.updated.bucket, ordering.updated.createdAtSecondary, ordering.createdAt, readSessionListMeaningfulActivityAt(row),
        row.active === true, row.keepVisibleWhenInactive === true, row.archivedAt != null, row.archiving === true,
        row.metadata == null, row.origin?.kind ?? null, row.origin?.kind === 'run_step' ? row.origin.runId ?? null : null,
        readSessionManagerSessionIdV1(row), getSessionListRenderableStorageKind(row),
        // Accepted Project grouping and storage kind resolve from these by identity.
        row.metadata, row.metadataLayoutVersion, row.projectKey, row.ownerAccountId, row.access, row.accessLevel,
    ];
}

function areWorkStatusPresentationsEqual(
    left: WorkStatusPresentation | null | undefined,
    right: WorkStatusPresentation | null | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    return left.state === right.state
        && left.bucket === right.bucket
        && left.tone === right.tone
        && left.attentionType === right.attentionType
        && left.word === right.word
        && left.glyph === right.glyph
        && left.quietManualStanding === right.quietManualStanding
        && left.informativeWord === right.informativeWord;
}

function isSameSessionMembershipEntry(left: SessionMembership | undefined, right: SessionMembership | undefined): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    return left.match === right.match && left.leadKey === right.leadKey && left.sourceKind === right.sourceKind && left.ordinary === right.ordinary
        && left.storageKind === right.storageKind
        && areWorkStatusPresentationsEqual(left.status, right.status);
}

/**
 * A known row-level change (only these Sessions' rows changed since `previous`, every other input is
 * the same) keeps the previous arranged list when no changed listed row changed a fact this projection
 * reads: it returns that projection with membership re-admitted for those rows alone. `null` means a
 * fact changed, so the caller runs the complete projection. Condition value counts read more per-row
 * facts and always take the complete projection.
 */
export function keepVisibleSessionListProjectionForRowChanges(input: Readonly<{
    params: ComputeVisibleSessionListIndexParams;
    previous: Pick<VisibleSessionListProjection, 'items' | 'membership' | 'filterResult' | 'matchedEntityIds' | 'attentionSupplementEntityIds' | 'conditionValueCounts' | 'availableKinds'>;
    changedSessionIds: ReadonlySet<string>;
    resolvePreviousSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'];
}>): VisibleSessionListProjection | null {
    const { params, previous, changedSessionIds } = input;
    if (params.conditionValueCountRequest || !previous.items) return null;
    const nowMs = params.nowMs ?? Date.now();
    if (previous.membership.nowMs !== nowMs) return null;
    const resolveScopeId = createCachedScopeIdResolver(params.resolveServerScopeId);
    const scopedParams = params.resolveServerScopeId === resolveScopeId
        ? params
        : { ...params, resolveServerScopeId: resolveScopeId };
    return withMachineContributionRegistryScopeResolver(resolveScopeId, () => keepVisibleSessionListProjectionForRowChangesScoped({
        ...input,
        params: scopedParams,
    }, nowMs));
}

function keepVisibleSessionListProjectionForRowChangesScoped(
    input: Readonly<{
        params: ComputeVisibleSessionListIndexParams;
        previous: Pick<VisibleSessionListProjection, 'items' | 'membership' | 'filterResult' | 'matchedEntityIds' | 'attentionSupplementEntityIds' | 'conditionValueCounts' | 'availableKinds'>;
        changedSessionIds: ReadonlySet<string>;
        resolvePreviousSessionRow: ComputeVisibleSessionListIndexParams['resolveSessionRow'];
    }>,
    nowMs: number,
): VisibleSessionListProjection | null {
    const { params, previous, changedSessionIds } = input;
    const membership = projectWorkMembership({ ...params, previousMembership: previous.membership,
        rowOnlyChangeSinceMembership: changedSessionIds });
    const seen = new Set<string>();
    const checkItem = (item: Extract<SessionListIndexItem, { type: 'session' }>): boolean => {
        const key = encodeSessionPairKey(item.serverId ?? '', item.sessionId);
        if (seen.has(key)) return true;
        seen.add(key);
        if (!isSameSessionMembershipEntry(previous.membership.sessions.get(key), membership.sessions.get(key))) return false;
        const before = input.resolvePreviousSessionRow(item.serverId, item.sessionId);
        const after = params.resolveSessionRow(item.serverId, item.sessionId);
        if (before === after) return true;
        if (!before || !after) return false;
        const beforeFacts = readVisibleSessionListRowFacts(item, before, params, nowMs);
        const afterFacts = readVisibleSessionListRowFacts(item, after, params, nowMs);
        if (!areWorkStatusPresentationsEqual(beforeFacts[0] as WorkStatusPresentation | null | undefined, afterFacts[0] as WorkStatusPresentation | null | undefined)) return false;
        for (let i = 1; i < beforeFacts.length; i += 1) {
            if (!Object.is(beforeFacts[i], afterFacts[i])) return false;
        }
        return true;
    };
    const sourceIndex = getSourceSessionIndex(params.source);
    const attentionIndex = getSourceSessionIndex(params.attentionSource);
    for (const sessionId of changedSessionIds) {
        const srcMatches = sourceIndex?.bySessionId.get(sessionId);
        if (srcMatches) {
            for (let i = 0; i < srcMatches.length; i += 1) {
                if (!checkItem(srcMatches[i]!)) return null;
            }
        }
        const attMatches = attentionIndex?.bySessionId.get(sessionId);
        if (attMatches) {
            for (let i = 0; i < attMatches.length; i += 1) {
                if (!checkItem(attMatches[i]!)) return null;
            }
        }
    }
    // Group subjects keep their previous answers: no changed row changed its status or coverage.
    return { ...previous, items: previous.items, membership: { ...membership,
        groupSubjects: previous.membership.groupSubjects, groupRollups: previous.membership.groupRollups,
        conditionValueCountProjection: previous.membership.conditionValueCountProjection } };
}

/** Membership and distinct result truth accompany the same existing arranged list projection. */
export function computeVisibleSessionListProjection(inputParams: ComputeVisibleSessionListIndexParams): VisibleSessionListProjection {
    const resolveScopeId = createCachedScopeIdResolver(inputParams.resolveServerScopeId);
    return withMachineContributionRegistryScopeResolver(resolveScopeId, () => computeVisibleSessionListProjectionScoped(inputParams, resolveScopeId));
}

function computeVisibleSessionListProjectionScoped(
    inputParams: ComputeVisibleSessionListIndexParams,
    resolveScopeId: (serverId: string | null | undefined) => string,
): VisibleSessionListProjection {
    let params: ComputeVisibleSessionListIndexParams = {
        ...inputParams,
        resolveServerScopeId: resolveScopeId,
        resolveSessionRow: resolveEachSessionRowOnce(inputParams.resolveSessionRow),
    };
    const hidden = params.recordingHiddenSessionKeys;
    if (hidden?.size) {
        const excludeHidden = <T extends null | undefined>(items: readonly SessionListIndexItem[] | T): readonly SessionListIndexItem[] | T => items?.filter(item =>
            item.type !== 'session' || !hidden.has(normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey ?? '')) ?? items;
        // Admission precedes pins, retained attention and child nesting: none can reintroduce a private row.
        params = { ...params, source: excludeHidden(params.source), attentionSource: excludeHidden(params.attentionSource),
            previousPresentedIndex: excludeHidden(params.previousPresentedIndex),
            pinnedSessionKeysV1: params.pinnedSessionKeysV1.filter(key => !hidden.has(key)),
            supplementalNeedsYouSessionKeys: params.supplementalNeedsYouSessionKeys
                ? new Set([...params.supplementalNeedsYouSessionKeys].filter(key => !hidden.has(key))) : undefined };
    }
    let membership = projectWorkMembership(params);
    const conditionValueCountProjection = projectSessionListConditionValueCounts(params, membership);
    const followedLeads = projectFollowedLeads(membership, params.storageFilter);
    membership = { ...membership, conditionValueCountProjection, followedLeads };
    let attentionFactsUnavailable = false;
    const liveSupplementKeys = params.includeNeedsYouEverywhere ? new Set<string>() : undefined;
    if (params.includeNeedsYouEverywhere && membership.filter.show.includes('sessions')) {
        const keys = new Set(params.supplementalNeedsYouSessionKeys);
        const appended: SessionListIndexItem[] = [];
        const seen = new Set<string>();
        const retained = params.attentionInteractionHeld ? new Set(params.previousPresentedIndex?.flatMap(item => item.type === 'session'
            && item.supplementalAttention ? [normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey] : [])) : undefined;
        for (const item of [...params.source ?? [], ...params.attentionSource ?? []]) {
            if (item.type !== 'session') continue;
            const key = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
            if (!key || seen.has(key)) continue;
            seen.add(key);
            const pairKey = encodeSessionPairKey(item.serverId ?? '', item.sessionId);
            const entry = membership.sessions.get(pairKey);
            const attention = entry?.status?.attentionType;
            const needsYou = Boolean(attention && inboxItemViewV1(attention) === 'needs_you');
            if (!entry?.row || entry.match === 'match' || followedLeads.has(pairKey) || (!needsYou && !retained?.has(key))
                || !sessionListRowMatchesCorpus(entry.row, params.corpusStorage)
                || !matchesSessionListStorageFilter(entry, params.storageFilter)
                || !matchesSessionListStorageFilter(entry, membership.filter.source)) continue;
            // The structural query proves its fixed Team audience only for its
            // own corpus. Ordinary compact rows carry no admitted Team census.
            const homeId = resolveScopeId(item.serverId);
            if (params.fixedTeam && (!entry.ordinary || !params.fixedTeamQueryServerIds?.has(homeId))) {
                attentionFactsUnavailable ||= needsYou;
                continue;
            }
            keys.add(key);
            if (needsYou) liveSupplementKeys?.add(key);
            if (!entry.ordinary) appended.push(item);
        }
        params = { ...params, source: appended.length ? [...params.source ?? [], ...appended] : params.source,
            supplementalNeedsYouSessionKeys: keys };
    }
    const matchedEntityIds = new Set<string>();
    let hasSessions = false;
    let hasRuns = false;
    let items = computeVisibleSessionListIndexWithMembership(params, membership, eligibleItems => {
        if (!params.discoverAvailableKinds && !membership.filter.show.includes('sessions')) return;
        for (const item of eligibleItems) {
            if (item.type !== 'session') continue;
            const entry = membership.sessions.get(encodeSessionPairKey(item.serverId ?? '', item.sessionId));
            if (entry?.ordinary && entry.match === 'match' && entry.row?.origin?.kind !== 'run_step'
                && matchesSessionListStorageFilter(entry, params.storageFilter)) {
                hasSessions = true;
                if (membership.filter.show.includes('sessions')) matchedEntityIds.add(buildSessionListIndexEntityId(item));
            }
        }
    });
    const attentionSupplementEntityIds = new Set<string>();
    if (params.supplementalNeedsYouSessionKeys?.size) {
        for (const item of params.source ?? []) {
            if (item.type !== 'session') continue;
            const key = normalizeSessionListKeyParts(item.serverId, item.sessionId, item.keyParts).sessionKey;
            if (!key || !params.supplementalNeedsYouSessionKeys.has(key)) continue;
            if (liveSupplementKeys && !liveSupplementKeys.has(key)) continue;
            const entry = membership.sessions.get(encodeSessionPairKey(item.serverId ?? '', item.sessionId));
            if (entry?.row && entry.match !== 'match' && matchesSessionListStorageFilter(entry, params.storageFilter)) {
                attentionSupplementEntityIds.add(buildSessionListIndexEntityId(item));
            }
        }
    }
    let unavailable = attentionFactsUnavailable;
    for (const entry of membership.sessions.values()) {
        if (!entry.ordinary || !matchesSessionListStorageFilter(entry, params.storageFilter)) continue;
        if (!membership.filter.show.includes('sessions') || entry.row?.origin?.kind === 'run_step') continue;
        if (entry.match === 'unavailable') unavailable = true;
    }
    if (params.corpusStorage !== 'archived' && params.storageFilter !== 'direct'
        && (params.discoverAvailableKinds || canSessionListFilterIncludeRunsV1(membership.filter))) {
        const includesRuns = canSessionListFilterIncludeRunsV1(membership.filter);
        for (const entry of membership.runs.values()) {
            if (includesRuns && entry.match === 'unavailable') unavailable = true;
            if (entry.match === 'match') {
                hasRuns = true;
                if (includesRuns) matchedEntityIds.add(buildSessionListIndexEntityId({ type: 'workflow_run', serverId: entry.serverId, runId: entry.summary.id }));
            }
        }
    }
    const matchedCount = matchedEntityIds.size;
    if (items) {
        const previous = params.previousMembership;
        const changedSubjectKeys = new Set<string>();
        const derivedSubjects = new Map<string, SessionListGroupSubject>();
        const deriveSubject = (item: Exclude<SessionListIndexItem, { type: 'header' }>): SessionListGroupSubject => {
            const key = buildSessionListIndexEntityId(item);
            const derived = derivedSubjects.get(key);
            if (derived) return derived;
            const membershipKey = encodeSessionPairKey(item.serverId ?? '', item.type === 'session' ? item.sessionId : item.runId);
            const oldSubject = previous?.groupSubjects?.get(key);
            let subject: SessionListGroupSubject;
            if (item.type === 'session') {
                const sessionEntry = membership.sessions.get(membershipKey);
                const oldSessionEntry = previous?.sessions.get(membershipKey);
                const unchanged = oldSessionEntry?.viewerAccountId === sessionEntry?.viewerAccountId
                    && previous?.nowMs === membership.nowMs
                    && oldSessionEntry?.row === sessionEntry?.row;
                if (unchanged && oldSubject) subject = oldSubject;
                else {
                    const row = sessionEntry?.row;
                    if (!row) subject = { status: null, coverage: 'unavailable' };
                    else {
                        const { facts, status } = readSessionListRowWorkStatus(row, membership.nowMs);
                        subject = { status: sessionEntry?.status ?? status,
                            coverage: isSessionAwarenessContentReadableV1(facts.awareness.encryption ?? 'unknown') ? 'complete' : 'unavailable' };
                    }
                }
            } else {
                const runEntry = membership.runs.get(membershipKey);
                const oldRunEntry = previous?.runs.get(membershipKey);
                const unchanged = oldRunEntry?.viewerAccountId === runEntry?.viewerAccountId
                    && previous?.nowMs === membership.nowMs
                    && oldRunEntry?.summary === runEntry?.summary;
                if (unchanged && oldSubject) subject = oldSubject;
                else {
                    const summary = runEntry?.summary;
                    subject = summary ? { status: resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(summary) }), coverage: 'complete' }
                        : { status: null, coverage: 'unavailable' };
                }
            }
            derivedSubjects.set(key, subject);
            if (subject !== oldSubject) changedSubjectKeys.add(key);
            return subject;
        };
        // Admission follows the final arranged rows, including retained attention and
        // project/date ordering. Reuse payload facts, never infer grouping from inputs.
        let runReports: Map<string, { index: number; count: number; needsYou: number; runNeedsYou: boolean }> | undefined;
        for (let index = 0; index < items.length; index += 1) {
            const item = items[index]!;
            if (item.type === 'header') continue;
            const { status } = deriveSubject(item);
            if (item.type === 'workflow_run' && item.reportsParent) {
                (runReports ??= new Map()).set(buildSessionListIndexNodeId(item), {
                    index, count: 0, needsYou: 0, runNeedsYou: status !== null && isWorkStatusNeedsYou(status),
                });
            } else if (item.type === 'session' && item.reportsParentNodeId && runReports) {
                const reports = runReports.get(item.reportsParentNodeId);
                if (reports) {
                    reports.count++;
                    if (!reports.runNeedsYou && status?.attentionType
                        && (status.hasCurrentRequest || status.attentionType === 'approval')
                        && resolveInboxItemAttentionV1(status.attentionType).interrupt) reports.needsYou++;
                }
            }
        }
        let rowUpdates: Map<number, Extract<SessionListIndexItem, { type: 'workflow_run' }>> | undefined;
        for (const { index, count, needsYou } of runReports?.values() ?? []) {
            const run = items[index];
            if (run?.type !== 'workflow_run') continue;
            // Top placement can leave every step in its own shortcut.
            (rowUpdates ??= new Map()).set(index, count > 0 ? {
                ...run, reportsCount: count, reportsNeedYou: needsYou || undefined,
            } : { ...run, reportsParent: undefined, reportsDefaultCollapsed: undefined });
        }
        const groupRollups = projectSessionListIndexGroupRollups({ items, subjects: derivedSubjects, changedSubjectKeys: [...changedSubjectKeys],
            previous: previous?.groupRollups, rowUpdates,
            coverage: params.groupCoverage === 'unavailable' ? 'unavailable'
                : unavailable ? matchedCount > 0 ? 'partial' : 'unavailable' : params.groupCoverage });
        items = groupRollups.items;
        membership = { ...membership, groupSubjects: derivedSubjects, groupRollups };
    }
    const availableKinds = !params.discoverAvailableKinds || items === null ? undefined
        : hasSessions ? hasRuns ? SESSION_LIST_KINDS_V1 : AVAILABLE_SESSION_KIND
        : hasRuns ? AVAILABLE_RUN_KIND : AVAILABLE_NO_KINDS;
    return { items, membership, availableKinds, conditionValueCounts: conditionValueCountProjection?.result, matchedEntityIds, attentionSupplementEntityIds, filterResult: { matchedCount, attentionSupplementCount: attentionSupplementEntityIds.size,
        coverage: unavailable ? matchedCount > 0 ? 'partial' : 'unavailable' : items === null ? 'unavailable' : 'complete' } };
}

export function computeVisibleSessionListIndex(inputParams: ComputeVisibleSessionListIndexParams): SessionListIndexItem[] | null {
    return computeVisibleSessionListProjection(inputParams).items;
}
