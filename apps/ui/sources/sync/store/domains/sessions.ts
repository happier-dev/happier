import { EMPTY_ACTIVE_SESSION_MACHINES, reconcileActiveSessionMachines, type ActiveSessionMachineState } from './activeSessionMachines';
import { readableRuntimeIssue } from '@/components/sessions/presentation/visitorRuntimeIssue';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { resolveHomeListDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { normalizeSessionOrderingNumber, reconcileSessionLifecycleProjection } from '../../domains/session/sessionLifecycleProjection';
import type {
    ScmCommitSelectionPatch,
    ScmStatus,
    ScmWorkingSnapshot,
    Machine,
    Session,
} from '../../domains/state/storageTypes';
import type { NormalizedMessage } from "@happier-dev/session-core/raw";
import type { ConcurrentSessionListCacheByServerId } from '../../domains/session/listing/concurrentSessionListCache';
import { readSessionListRowForServerId, resolveSessionListHomeKey } from '../../domains/session/listing/sessionListRowStateLookup';
import { readSessionArchivePending, resolveSessionArchiveAddress, type SessionArchiveOperation, type SessionArchiveOperations } from '../../domains/session/listing/sessionArchiveState';
import type { SessionListQueryMembership } from '../../domains/session/listing/sessionListQueryController';
import { readStoredSessionMessagesFromStateLike } from "@happier-dev/session-core/messages";
import { captureSessionFullPublicationBaseline, sessionRuntimeObservations, type SessionPublicationSource } from '@/sync/domains/session/sessionRuntimeObservation';
import {
    areSessionListRenderablesEqual,
    applySessionListRenderablePatch,
    buildSessionListRenderableFromSession,
    preserveSessionListRenderableStaleFields,
    preserveSessionListRenderableTransientState,
    readSessionListRenderableSourceMetadata,
    type SessionListRenderablePatchFields,
    type SessionListRenderableSession,
} from '../../domains/session/listing/sessionListRenderable';
import {
    shouldRebuildSessionListIndexForRenderableChange,
    type SessionListIndexRebuildSettings,
} from '../../domains/session/listing/sessionListIndexRebuildImpact';
import type { SessionListIndexItem } from '../../domains/sessionList/sessionListIndex';
import { nowServerMs } from '../../runtime/time';
import { clearSessionTranscriptDerivedCachesForSession } from '../../runtime/sessionTranscriptDerivedCaches';
import { readSessionPresentationCompletedRequests } from '../../domains/session/presentation/readSessionPresentationCompletedRequests';
import {
    evictDeletedSessionPersistence,
    loadSessionLastViewed,
    loadSessionModelModeUpdatedAts,
    loadSessionModelModes,
    loadSessionPermissionModeUpdatedAts,
    loadSessionPermissionModes,
    loadSessionReviewCommentsDrafts,
    loadWorkspaceReviewCommentsDrafts,
    saveSessionLastViewed,
    saveSessionModelModeUpdatedAts,
    saveSessionModelModes,
    saveSessionPermissionModeUpdatedAts,
    saveSessionPermissionModes,
    saveSessionReviewCommentsDrafts,
    saveWorkspaceReviewCommentsDrafts,
} from '../../domains/state/sessionPersistence';
import { prepareSessionLocalStateScopeForActivation } from '../../domains/state/persistence';
import {
    resolveWarmCacheAccountScope,
    type SessionListCacheEntryV1,
    type SessionListQueryMembershipCacheEntryV1,
    loadSessionListQueryMembershipWarmCacheEntries,
    saveSessionListQueryMembershipWarmCacheEntries,
} from '../../domains/state/warmCachePersistence';
import {
    SESSION_LIST_WARM_CACHE_MAX_ENTRIES,
} from '../../domains/state/warmCacheAdapters';
import { projectManager, type ScmRefreshPublication } from '../../runtime/orchestration/projectManager';
import { syncPerformanceTelemetry } from '../../runtime/syncPerformanceTelemetry';
import { type PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { isModelSelectableForSession, type SessionModelOptionsContext } from '@/sync/domains/models/modelOptions';
import { readSessionRequestCoverage } from '@/sync/domains/session/pending/readSessionRequestCoverage';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { applyReachableTargetsToSessionListRenderables } from '../../domains/session/listing/applyReachableTargetsToSessionListRenderables';
import { getActiveServerSnapshot } from '../../domains/server/serverRuntime';
import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { normalizeSessionAddress, sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readSessionDisplayTitleField } from '@/sync/state/selectors';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { areServerAccountScopesEqual, createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    mutateSessionModelModeField,
    mutateSessionPermissionModeField,
} from '@/sync/state/mutators';

import type { StoreGet, StoreSet } from './_shared';
import { readStoreQuery } from './_shared';
import { areSessionValuesDeepEqual, areStoredSessionsEqual } from './areStoredSessionsEqual';
import { areSessionPublicationFactsEqual, resolveSessionRuntimePublication } from './sessionRuntimePublication';
import { applyAgentStateUpdateToSessionMessages } from './messages';
import { hasSessionMessageToolChanges, publishSessionMessageChanges, type SessionMessageChange } from '../sessionMessageChanges';
import { applySessionUserMessageHistory, removeSessionUserMessageHistory, type SessionUserMessageHistory } from '../sessionUserMessageHistory';
import type { MessagesDomain, SessionMessages } from './messages';
import {
    canReuseTranscriptRenderableAggregateRequestStates,
    isTranscriptRenderableAggregate,
    type TranscriptRenderableAggregate,
} from '../../domains/session/listing/transcriptRenderableAggregate';
import {
    doesActiveSessionListIndexProjectionNeedRepair,
    doesActiveSessionListProjectionNeedRepair,
    buildNextSessionListRenderableDelta,
    finalizeSessionListIndexUpdate,
    pickOrdinarySessionListRows,
    readOrdinarySessionListRowsForServer,
    finalizeSessionListRenderablePublication,
    saveWarmSessionCacheForState,
    type OrdinarySessionMembershipChange,
    type SessionListIndexFinalizationWarmCache,
} from './sessionListIndexFinalization';
import { resolveSessionListRenderableChangeImpact } from './sessionListRenderableChange';
import { publishSessionListBotSelection, type SessionListBotRowsByServerId } from './sessionListBotSelection';
import { EMPTY_SESSION_RELATIONS, type SessionRelationsByServerId } from './sessionRelations';
import { persistSessionModelData } from './sessionModelPersistence';
import { persistSessionPermissionData } from './sessionPermissionPersistence';
import { resolveSessionInputModes } from './resolveSessionInputModes';
import { readSessionProjectMetadata, resolveManagedSessionScmScope, resolveSessionScmScopeFromState } from './managedSessionScmScope';
import {
    clearSessionRepositoryTreeExpandedPathsForState,
    clearWorkspaceRepositoryTreeExpandedPathsForState,
    deleteSessionRepositoryTreeExpansionForState,
    getSessionRepositoryTreeExpandedPathsForState,
    getWorkspaceRepositoryTreeExpandedPathsForState,
    setSessionRepositoryTreeExpandedPathsForState,
    setWorkspaceRepositoryTreeExpandedPathsForState,
} from './sessions.repositoryTreeExpansion';
import { resolveWorkspaceTargetForSessionFromState } from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { preserveSessionRuntimeLocalMetadata } from '@/sync/domains/session/preserveSessionRuntimeLocalMetadata';
import { readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import {
    admitOpenedSessionListDisplayMetadata,
    areSessionListDocumentAdmissionsEqual,
    hasCurrentSessionListDisplayMetadata,
    SESSION_LIST_DOCUMENT_ADMISSION,
} from '@/sync/domains/session/sessionDocumentAdmission';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { readSessionMetadataLayoutVersion } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { createKeyedTimeoutScheduler } from '@/utils/time/keyedTimeoutScheduler';
import {
    hasProjectedActiveTurn,
    hasTerminalPrimaryTurnStatus,
    resolveSessionRuntimePresenceFields,
    SESSION_RESUMING_PRESENTATION_TIMEOUT_MS,
} from '@/sync/domains/session/attention/runtimePresentation';
import { reconcileLatestUsageContextSnapshotModel } from "@happier-dev/session-core/reducer";
import { reconcileSessionViewerRequestCounts } from '@/sync/domains/session/readState/sessionViewer';
import { reconcileSessionTupleProjection } from '@/sync/domains/session/sessionTupleApplyCurrentness';
import {
    buildMachineDisplaysByIdFromMachineList,
    buildSessionListIndexWithServerScope,
} from '../sessionListIndex/buildSessionListIndexWithServerScope';
import {
    areServerProfileIdentifiersEquivalent,
    resolveServerProfileScopeIdForIdentifier,
    getServerProfileById,
} from '../../domains/server/serverProfiles';
import { normalizeTrimmedString } from '@/sync/domains/session/listing/normalizeTrimmedString';
import {
    EMPTY_PROJECT_AUTHORING_SESSION_INPUTS,
    updateProjectAuthoringSessionInputs,
    type ProjectAuthoringSessionInputs,
} from './projectAuthoringSessions';

export {
    classifySessionTupleApplyCurrentness,
    type SessionTupleApplyCurrentness,
} from '@/sync/domains/session/sessionTupleApplyCurrentness';
import { retainDeep } from '@/sync/domains/state/structuralSharing';

type ReconciledSessionAgentStateSnapshot = Readonly<{
    agentState: Session['agentState'];
    requestCoverage: ReturnType<typeof readSessionRequestCoverage>;
    mainHistoryStartLoaded: boolean;
    reducerLatestUsage: SessionMessages['reducerState']['latestUsage'];
    sessionLatestUsage: Session['latestUsage'];
}>;
const lastReconciledAgentStateByMessages = new WeakMap<SessionMessages, ReconciledSessionAgentStateSnapshot>();

/**
 * Does a Home-addressed Session deletion also retire the shared per-id carrier?
 *
 * The same Session id can exist on two Homes (Personal Home relocation/restore keeps
 * the id), while `sessions[sessionId]` and everything keyed off it — transcript,
 * encryption key, project, SCM, drafts, permission/model modes — belongs to exactly one
 * of them. A Home-agnostic fact (`serverId === null`) and a carrier with no Home binding
 * both address it; a fact produced by a different Home does not.
 *
 * One rule, read by the store's `deleteSession` and by the Session teardown choke point
 * `handleDeleteSessionSocketUpdate`, so the two cannot drift.
 */
export function shouldRetireSessionCarrierForServer(
    carrierServerId: string | null | undefined,
    serverId: string | null | undefined,
): boolean {
    const normalizedServerId = normalizeTrimmedString(serverId);
    if (!normalizedServerId) return true;
    const normalizedCarrierServerId = normalizeTrimmedString(carrierServerId);
    if (!normalizedCarrierServerId) return true;
    return areServerProfileIdentifiersEquivalent(normalizedCarrierServerId, normalizedServerId);
}

/**
 * The one reader of the retirement tombstone `deleteSession` writes.
 *
 * The tombstone records WHICH Home's carrier was retired, because the same Session
 * id can exist on several Homes and one Home's deletion says nothing about another
 * one's. `true` records a retirement that addressed no Home and therefore removed
 * the id everywhere, so it answers for every caller; a Home-scoped tombstone
 * answers only for that Home, and for a caller holding no Home at all — the same
 * unqualified boundary the write side uses.
 */
export function isSessionRetiredForServer(
    deletedSessionIds: Readonly<SessionsDomain['deletedSessionIds']>,
    sessionId: string,
    serverId: string | null | undefined,
): boolean {
    const tombstone = deletedSessionIds[sessionId];
    if (tombstone === undefined) return false;
    if (tombstone === true) return true;
    const normalizedServerId = normalizeTrimmedString(serverId);
    if (!normalizedServerId) return true;
    return typeof tombstone === 'string'
        ? areServerProfileIdentifiersEquivalent(tombstone, normalizedServerId)
        : tombstone.some(home => areServerProfileIdentifiersEquivalent(home, normalizedServerId));
}

/**
 * In-memory currentness for list reads against committed retirements.
 *
 * `deleteSession` (the one retirement writer) stamps each retirement with a
 * monotonic sequence. A list read captures the sequence when it starts and, when
 * its response lands, drops only the rows whose exact Home retired after that
 * capture: the valid rows of the same page survive, a same-id Session on another
 * Home is untouched, and a read that starts after the retirement (a later regrant)
 * admits the row again. Nothing is persisted and no request registry is kept.
 */
let sessionRetirementSequence = 0;
const sessionRetirementsBySessionId = new Map<string, Array<Readonly<{ serverId: string | null; sequence: number }>>>();

export type SessionListRetirementFence = number;

export function captureSessionListRetirementFence(): SessionListRetirementFence {
    return sessionRetirementSequence;
}

export function wasSessionRetiredSinceFence(
    fence: SessionListRetirementFence,
    serverId: string | null | undefined,
    sessionId: string,
): boolean {
    const retirements = sessionRetirementsBySessionId.get(sessionId);
    if (!retirements) return false;
    const normalizedServerId = normalizeTrimmedString(serverId);
    return retirements.some((retirement) => retirement.sequence > fence && (
        retirement.serverId === null
        || !normalizedServerId
        || areServerProfileIdentifiersEquivalent(retirement.serverId, normalizedServerId)
    ));
}

function recordSessionRetirement(sessionId: string, serverId: string | null): void {
    sessionRetirementSequence += 1;
    const retirements = sessionRetirementsBySessionId.get(sessionId) ?? [];
    retirements.push({ serverId, sequence: sessionRetirementSequence });
    sessionRetirementsBySessionId.set(sessionId, retirements);
}

type SessionModelMode = NonNullable<Session['modelMode']>;
type ScmOperationLogEntry = import('../../runtime/orchestration/projectManager').ScmProjectOperationLogEntry;
type ScmInFlightOperation = import('../../runtime/orchestration/projectManager').ScmProjectInFlightOperation;
type BeginScmOperationResult = import('../../runtime/orchestration/projectManager').BeginScmProjectOperationResult;
type ProjectScmSnapshotError = import('../../runtime/orchestration/projectManager').ProjectScmSnapshotError;

type SessionListIndexSettingsSource = Readonly<{
    sessionListLayoutV1?: 'projects' | 'recent_activity';
}>;

function resolveSessionListIndexRebuildSettings(
    settings: SessionListIndexSettingsSource,
): SessionListIndexRebuildSettings {
    return {
        layoutV1: settings.sessionListLayoutV1,
    };
}

/** A real Home publication replaces its aliases; readers retain legacy fallback until then. */
function publishSessionListHomeValue<T>(
    values: Readonly<Record<string, T>>,
    serverId: string,
    value: T | undefined,
): Readonly<Record<string, T>> {
    const keys = Object.keys(values).filter(key => areServerProfileIdentifiersEquivalent(key, serverId));
    if (value === undefined && keys.length === 0) return values;
    if (value !== undefined && keys.length === 1 && keys[0] === serverId && values[serverId] === value) return values;
    const next = { ...values };
    for (const key of keys) delete next[key];
    if (value !== undefined) next[serverId] = value;
    return next;
}

export function resolveSessionListMachineDisplaysForServer(
    state: Pick<SessionsDomainDependencies, 'machineDisplayById' | 'machineListByServerId'>,
    serverId: string,
) {
    const scopedMachines = state.machineListByServerId?.[serverId];
    return Array.isArray(scopedMachines)
        ? buildMachineDisplaysByIdFromMachineList(scopedMachines)
        : state.machineDisplayById;
}

function areStringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
    return left === right || (
        left.length === right.length
        && left.every((value, index) => value === right[index])
    );
}

/**
 * Reuses the store-maintained transcript aggregate for a renderable rebuild
 * when it is still valid for the session's current `completedRequests`.
 * Returns `null` otherwise so callers fall back to the stored-messages walk
 * (byte-identical derivation, one extra linear pass).
 */
function readReusableRenderableAggregate(
    sessionMessages: unknown,
    session: Pick<Session, 'accessLevel' | 'agentState' | 'metadata' | 'metadataLayoutVersion'>,
): TranscriptRenderableAggregate | null {
    if ((sessionMessages as { isLoaded?: unknown } | null | undefined)?.isLoaded !== true) return null;
    const aggregate = (sessionMessages as { renderableAggregate?: unknown } | null | undefined)?.renderableAggregate;
    if (!isTranscriptRenderableAggregate(aggregate)) return null;
    const completedRequests = readSessionPresentationCompletedRequests(session);
    const requestCoverage = readSessionRequestCoverage(session);
    return canReuseTranscriptRenderableAggregateRequestStates(aggregate, completedRequests, requestCoverage) ? aggregate : null;
}

function readLoadedStoredSessionMessagesForRenderable(sessionMessages: unknown) {
    if ((sessionMessages as { isLoaded?: unknown } | null | undefined)?.isLoaded !== true) return undefined;
    return readStoredSessionMessagesFromStateLike(sessionMessages as Parameters<typeof readStoredSessionMessagesFromStateLike>[0]);
}

export type SessionListRowPatchOperation = SessionListRenderablePatchFields
    | ((current: SessionListRenderableSession) => SessionListRenderablePatchFields | null);

type SessionListRowsPublicationBaseline = Readonly<{
    rows: Readonly<Record<string, SessionListRenderableSession>>;
    fullPublicationBaseline: Readonly<Record<string, number | undefined>>;
}>;

function didSessionListRowChangeSinceBaseline(
    serverId: string,
    sessionId: string,
    currentRows: Readonly<Record<string, SessionListRenderableSession>>,
    baseline: SessionListRowsPublicationBaseline,
): boolean {
    const address = normalizeSessionAddress(serverId, sessionId);
    return currentRows[sessionId] !== baseline.rows[sessionId]
        || (address ? sessionRuntimeObservations.read(address)?.fullPublicationUpdatedAt : undefined)
            !== baseline.fullPublicationBaseline[sessionId];
}

export type SessionsDomain = ActiveSessionMachineState & {
    /** Client-local archive admission, independent of Home focus and row hydration. */
    sessionArchiveOperations: SessionArchiveOperations;
    beginSessionArchive: (address: SessionAddress) => SessionArchiveOperation | null;
    finishSessionArchive: (operation: SessionArchiveOperation) => void;
    clearSessionArchiveOperations: (serverId?: string) => void;
    sessions: Record<string, Session>;
    projectAuthoringSessions: ProjectAuthoringSessionInputs;
    /**
     * Ids this viewer has watched be deleted.
     *
     * Neither canonical row state nor `sessions` answers "does this session exist", because
     * both are scoped caches. A replace-mode `/v2/sessions` page evicts ordinary membership,
     * while `sessions` holds only the records this run
     * actually hydrated, a deliberately small set, so it cannot cover an evicted row either.
     *
     * `deleteSession` is the one signal that does mean gone. Every caller reaches it through
     * `handleDeleteSessionSocketUpdate`, on server evidence only: the socket `delete-session`
     * update, the socket `session-share-revoked` update (the session survives for its owner but
     * not for this viewer), an exact session fetch answering `not_found`, and
     * `retireLocalSession`, the local half of an already-authoritative server DELETE. Those are
     * the same grounds the session route states. Anything that must distinguish gone from
     * not-cached — a durable pointer such as a transcript session reference — reads this map
     * rather than inferring absence. Fresh data for the retired Home through `applySessions`
     * (for example a share granted again) lifts the retirement.
     */
    deletedSessionIds: Record<string, string | readonly string[] | true>;
    sessionListRenderableDelta: import('./sessionListIndexFinalization').SessionListRenderableDelta;
    /** Canonical qualified rows. Presence here does not imply ordinary-list membership. */
    sessionListRowsByServerId: Readonly<Record<string, Readonly<Record<string, SessionListRenderableSession>>>>;
    sessionListBotRowsByServerId: SessionListBotRowsByServerId;
    sessionRelationsByServerId: SessionRelationsByServerId;
    ordinarySessionListMembershipByServerId: Readonly<Record<string, readonly string[] | undefined>>;
    archivedSessionListMembershipByServerId: Readonly<Record<string, readonly string[] | undefined>>;
    sessionListIndexByServerId: Readonly<Record<string, SessionListIndexItem[] | null | undefined>>;
    concurrentSessionListCacheByServerId: ConcurrentSessionListCacheByServerId;
    /**
     * Last applied strict-query membership per corpus (`buildSessionListQueryKey`), qualified by
     * the Home and Account it was read under. The query controller owns requests and cursors and
     * commits each applied page here; list surfaces render from this, so a remounted controller,
     * a refresh or an unreachable Home keeps the last-known rows until an authoritative page
     * replaces them. Access denial and credential retirement remove it.
     */
    sessionListQueryMembershipByKey: Readonly<Record<string, SessionListQueryMembership | undefined>>;
    sessionScmStatus: Record<string, ScmStatus | null>;
    sessionLastViewed: Record<string, number>;
    sessionRepositoryTreeExpandedPathsBySessionId: Record<string, string[]>;
    workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey: Record<string, string[]>;
    reviewCommentsDraftsBySessionId: Record<string, ReviewCommentDraft[]>;
    reviewCommentsDraftsByWorkspaceCacheKey: Record<string, ReviewCommentDraft[]>;
    sessionLocalStateScope: ServerAccountScope | null;
    isDataReady: boolean;
    isSessionDraftsReady: boolean;

    activateSessionLocalStateScope: (scope: ServerAccountScope) => void;
    clearSessionLocalStateScope: () => void;
    getActiveSessions: () => Session[];
    applySessions: (sessions: (Omit<Session, 'presence'> & { presence?: 'online' | number })[], source?: SessionPublicationSource) => void;
    applyServerScopedSessionListRows: (
        serverId: string,
        sessions: SessionListRenderableSession[],
        options: Readonly<{ source: 'ordinary' | 'archived' | 'query' | 'rowOnly'; mode: 'replace' | 'append'; baseline?: never }>
            | Readonly<{ source: 'rowOnly'; mode: 'append'; baseline: SessionListRowsPublicationBaseline }>,
    ) => void | SessionListRowsPublicationBaseline;
    applyServerScopedSessionListRowPatches: (
        serverId: string,
        patches: ReadonlyArray<Readonly<{
            sessionId: string;
            patch: SessionListRowPatchOperation;
        }>>,
    ) => void;
    reconcileSessionListRowsForServerScope: (
        serverId: string,
        sessions: SessionListRenderableSession[],
        baseline: Readonly<Record<string, SessionListRenderableSession>>,
        fullPublicationBaseline: Readonly<Record<string, number | undefined>>,
    ) => void;
    mergeSessionListRowsForServerScope: (serverId: string, sessions: SessionListRenderableSession[]) => void;
    clearSessionListRowsForServerScope: (serverId: string) => void;
    commitSessionListQueryMembership: (queryKey: string, membership: SessionListQueryMembership | null) => void;
    /**
     * Local restore phase: publish the focused Home's persisted strict-query memberships for this
     * Account as `lastKnown`, for corpora the store does not already hold.
     */
    restoreSessionListQueryMemberships: (serverId: string, accountId: string) => void;
    applyReady: () => void;

    applyScmStatus: (sessionId: string, status: ScmStatus | null) => void;
    getSessionRepositoryTreeExpandedPaths: (sessionId: string) => string[];
    setSessionRepositoryTreeExpandedPaths: (sessionId: string, paths: string[]) => void;
    clearSessionRepositoryTreeExpandedPaths: (sessionId: string) => void;
    getWorkspaceRepositoryTreeExpandedPaths: (scope: WorkspaceScopeBase) => string[];
    setWorkspaceRepositoryTreeExpandedPaths: (scope: WorkspaceScopeBase, paths: string[]) => void;
    clearWorkspaceRepositoryTreeExpandedPaths: (scope: WorkspaceScopeBase) => void;
    markSessionOptimisticThinking: (sessionId: string, localId?: string) => void;
    clearSessionOptimisticThinking: (sessionId: string) => void;
    markSessionResuming: (sessionId: string) => void;
    armSessionResumingFallback: (sessionId: string) => void;
    clearSessionResuming: (sessionId: string) => void;
    applySessionTerminalLifecycle: (sessionId: string, turnCompletedAt: number | null) => void;
    markSessionViewed: (sessionId: string) => void;
    /** Applies the server's authoritative responsible Account after a committed mutation. */
    applySessionResponsibleAccount: (sessionId: string, responsibleAccountId: string | null, scope: ServerAccountScope, responsibleAccount?: import('@happier-dev/protocol/sessions/access/sessionAccessPrincipalV1').SessionAccessAccountSummaryV1 | null) => void;
    updateSessionPermissionMode: (sessionId: string, mode: PermissionMode, updatedAt?: number) => void;
    updateSessionModelMode: (sessionId: string, mode: SessionModelMode, context?: SessionModelOptionsContext) => void;
    upsertSessionReviewCommentDraft: (sessionId: string, draft: ReviewCommentDraft) => void;
    setSessionReviewCommentDraftIncluded: (sessionId: string, commentId: string, included: boolean) => void;
    deleteSessionReviewCommentDraft: (sessionId: string, commentId: string, expectedDraft?: ReviewCommentDraft) => void;
    upsertWorkspaceReviewCommentDraft: (workspaceCacheKey: string, draft: ReviewCommentDraft) => void;
    setWorkspaceReviewCommentDraftIncluded: (workspaceCacheKey: string, commentId: string, included: boolean) => void;
    deleteWorkspaceReviewCommentDraft: (workspaceCacheKey: string, commentId: string, expectedDraft?: ReviewCommentDraft) => void;

    getProject: (projectId: string) => import('../../runtime/orchestration/projectManager').Project | null;
    getProjectForSession: (sessionId: string, serverId?: string | null) => import('../../runtime/orchestration/projectManager').Project | null;

    getProjectScmStatus: (projectId: string) => ScmStatus | null;
    getSessionProjectScmStatus: (sessionId: string, serverId?: string | null) => ScmStatus | null;
    updateSessionProjectScmStatus: (sessionId: string, status: ScmStatus | null, serverId?: string | null) => void;
    getProjectScmSnapshot: (projectId: string) => ScmWorkingSnapshot | null;
    getProjectScmSnapshotError: (projectId: string) => ProjectScmSnapshotError | null;
    getSessionProjectScmSnapshot: (sessionId: string, serverId?: string | null) => ScmWorkingSnapshot | null;
    getSessionProjectScmSnapshotError: (sessionId: string, serverId?: string | null) => ProjectScmSnapshotError | null;
    updateSessionProjectScmSnapshot: (sessionId: string, snapshot: ScmWorkingSnapshot | null, serverId?: string | null) => void;
    updateSessionProjectScmSnapshotError: (sessionId: string, error: ProjectScmSnapshotError | null, serverId?: string | null) => void;
    publishSessionProjectScmSnapshots: (
        publishes: ReadonlyArray<ScmRefreshPublication & Readonly<{ sessionId: string; serverId?: string | null }>>,
        workspaces?: ReadonlyArray<ScmRefreshPublication & Readonly<{ scope: WorkspaceScopeBase }>>,
    ) => void;
    getSessionProjectScmCommitSelectionPaths: (sessionId: string, serverId?: string | null) => string[];
    markSessionProjectScmCommitSelectionPaths: (sessionId: string, paths: string[], serverId?: string | null) => void;
    unmarkSessionProjectScmCommitSelectionPaths: (sessionId: string, paths: string[], serverId?: string | null) => void;
    clearSessionProjectScmCommitSelectionPaths: (sessionId: string, serverId?: string | null) => void;
    pruneSessionProjectScmCommitSelectionPaths: (sessionId: string, activePaths: Set<string>, serverId?: string | null) => void;
    getSessionProjectScmCommitSelectionPatches: (sessionId: string, serverId?: string | null) => ScmCommitSelectionPatch[];
    upsertSessionProjectScmCommitSelectionPatch: (sessionId: string, patchSelection: ScmCommitSelectionPatch, serverId?: string | null) => void;
    removeSessionProjectScmCommitSelectionPatch: (sessionId: string, path: string, serverId?: string | null) => void;
    clearSessionProjectScmCommitSelectionPatches: (sessionId: string, serverId?: string | null) => void;
    pruneSessionProjectScmCommitSelectionPatches: (sessionId: string, activePaths: Set<string>, serverId?: string | null) => void;
    getSessionProjectScmOperationLog: (sessionId: string, serverId?: string | null) => ScmOperationLogEntry[];
    appendSessionProjectScmOperation: (
        sessionId: string,
        entry: Omit<ScmOperationLogEntry, 'id' | 'sessionId'>,
        serverId?: string | null,
    ) => void;
    getSessionProjectScmInFlightOperation: (sessionId: string, serverId?: string | null) => ScmInFlightOperation | null;
    beginSessionProjectScmOperation: (
        sessionId: string,
        operation: import('../../runtime/orchestration/projectManager').ScmProjectOperationKind,
        serverId?: string | null,
    ) => BeginScmOperationResult;
    finishSessionProjectScmOperation: (sessionId: string, operationId: string, serverId?: string | null) => boolean;
    updateSessionProjectScmOperationProgress: (sessionId: string, operationId: string, progressText?: string, serverId?: string | null) => boolean;

    getWorkspaceScmStatus: (scope: WorkspaceScopeBase) => ScmStatus | null;
    updateWorkspaceScmStatus: (scope: WorkspaceScopeBase, status: ScmStatus | null) => void;
    getWorkspaceScmSnapshot: (scope: WorkspaceScopeBase) => ScmWorkingSnapshot | null;
    getWorkspaceScmSnapshotError: (scope: WorkspaceScopeBase) => ProjectScmSnapshotError | null;
    updateWorkspaceScmSnapshot: (scope: WorkspaceScopeBase, snapshot: ScmWorkingSnapshot | null, options?: import('../../runtime/orchestration/projectManager').ScmSnapshotPublicationOptions) => void;
    updateWorkspaceScmSnapshotError: (scope: WorkspaceScopeBase, error: ProjectScmSnapshotError | null) => void;
    getWorkspaceScmCommitSelectionPaths: (scope: WorkspaceScopeBase) => string[];
    markWorkspaceScmCommitSelectionPaths: (scope: WorkspaceScopeBase, paths: string[], selectedAt?: number) => void;
    unmarkWorkspaceScmCommitSelectionPaths: (scope: WorkspaceScopeBase, paths: string[]) => void;
    clearWorkspaceScmCommitSelectionPaths: (scope: WorkspaceScopeBase) => void;
    pruneWorkspaceScmCommitSelectionPaths: (scope: WorkspaceScopeBase, activePaths: Set<string>) => void;
    getWorkspaceScmCommitSelectionPatches: (scope: WorkspaceScopeBase) => ScmCommitSelectionPatch[];
    upsertWorkspaceScmCommitSelectionPatch: (scope: WorkspaceScopeBase, patchSelection: ScmCommitSelectionPatch, selectedAt?: number) => void;
    removeWorkspaceScmCommitSelectionPatch: (scope: WorkspaceScopeBase, path: string) => void;
    clearWorkspaceScmCommitSelectionPatches: (scope: WorkspaceScopeBase) => void;
    pruneWorkspaceScmCommitSelectionPatches: (scope: WorkspaceScopeBase, activePaths: Set<string>) => void;
    getWorkspaceScmOperationLog: (scope: WorkspaceScopeBase) => ScmOperationLogEntry[];
    appendWorkspaceScmOperation: (scope: WorkspaceScopeBase, entry: Omit<ScmOperationLogEntry, 'id' | 'sessionId'>) => void;
    getWorkspaceScmInFlightOperation: (scope: WorkspaceScopeBase) => ScmInFlightOperation | null;
    beginWorkspaceScmOperation: (scope: WorkspaceScopeBase, operation: import('../../runtime/orchestration/projectManager').ScmProjectOperationKind) => BeginScmOperationResult;
    finishWorkspaceScmOperation: (scope: WorkspaceScopeBase, operationId: string) => boolean;
    updateWorkspaceScmOperationProgress: (scope: WorkspaceScopeBase, operationId: string, progressText?: string) => boolean;

    /**
     * Retire a Session locally for ONE Home, or for every Home when `serverId` is
     * omitted or null. Only the addressed Home's row/membership/index goes; the
     * shared per-id carrier (record, transcript, SCM, drafts, modes) goes only when
     * that Home is the carrier's own — see `shouldRetireSessionCarrierForServer`.
     */
    deleteSession: (sessionId: string, serverId?: string | null) => void;
};

type SessionsDomainDependencies = {
    machines: Record<string, Machine>;
    machineDisplayById: Record<string, import('../../domains/machines/machineDisplayRenderable').MachineDisplayRenderable>;
    machineListByServerId?: Readonly<Record<string, readonly Machine[] | null | undefined>>;
    sessionMessages: Record<string, SessionMessages>;
    sessionPending?: Record<string, unknown>;
    sessionMessageToolVersion: MessagesDomain['sessionMessageToolVersion'];
    sessionUserMessageHistory: SessionUserMessageHistory;
    sessionMessagesHistoryStartLoaded: Record<string, true>;
    profile: { id: string };
    // Keep resilient: older settings payloads (or partial boot states) may not yet include this key.
    settings: {
        sessionListLayoutV1?: 'projects' | 'recent_activity';
    };
};

// UI-only "optimistic processing" marker.
// Cleared via timers so components don't need to poll time.
const OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS = 15_000;
const optimisticThinkingTimeouts = createKeyedTimeoutScheduler();
const resumingTimeouts = createKeyedTimeoutScheduler();

const SESSION_LIST_WARM_CACHE_PROGRESS_SAVE_DEBOUNCE_MS = 1_000;

type IncomingSessionApply = Omit<Session, 'presence'> & { presence?: 'online' | number };

/** Every read of a Session comes through here, so a visitor's frame never holds the owner's facts about a failed turn. */
function withReadableRuntimeIssues(session: IncomingSessionApply): IncomingSessionApply {
    if (!isEmbedWindowContext()) return session;
    return {
        ...session,
        ...(session.lastRuntimeIssue ? { lastRuntimeIssue: readableRuntimeIssue(session.lastRuntimeIssue) } : {}),
        ...(session.sessionTurns ? { sessionTurns: { ...session.sessionTurns, turns: session.sessionTurns.turns.map(turn => turn.lastRuntimeIssue
            ? { ...turn, lastRuntimeIssue: readableRuntimeIssue(turn.lastRuntimeIssue) } : turn) } } : {}),
    };
}

function resolveOrderedSessionApply(
    previousSession: Session | undefined,
    incomingSession: IncomingSessionApply,
    source: SessionPublicationSource,
): IncomingSessionApply {
    let nextSession: IncomingSessionApply = reconcileSessionLifecycleProjection(previousSession, reconcileSessionTupleProjection(previousSession, incomingSession));
    if (!previousSession) {
        return source === 'projection' ? { ...nextSession, sessionTurns: undefined } : nextSession;
    }
    const applyPatch = (patch: Partial<IncomingSessionApply>): void => {
        nextSession = { ...nextSession, ...patch };
    };
    // HTTP hydration omits device-local presence. Keep its last observation only
    // for this Home's carrier; an explicit undefined still invalidates it.
    const previousServerId = normalizeTrimmedString(previousSession.serverId);
    const incomingServerId = normalizeTrimmedString(incomingSession.serverId);
    const isSameHome = previousServerId === incomingServerId || (
        previousServerId !== null && incomingServerId !== null
        && areServerProfileIdentifiersEquivalent(previousServerId, incomingServerId)
    );
    if (isSameHome && !Object.prototype.hasOwnProperty.call(incomingSession, 'presence')) {
        applyPatch({ presence: previousSession.presence });
    }
    // Copied runtime shells do not publish turn documents. Full reads own an
    // explicit turn value; an omitted part preserves the current readable one.
    const preserveTurns = source === 'projection' || !Object.hasOwn(incomingSession, 'sessionTurns');
    const authorityInput = nextSession.latestTurnAuthorityInput;
    const previousAuthorityInput = previousSession.latestTurnAuthorityInput;
    if (preserveTurns || authorityInput || previousAuthorityInput) {
        const canReadTurns = isSessionContentReadable(readSessionContentAvailability(nextSession))
            && nextSession.access !== null && nextSession.access?.capabilities.readTranscript !== false;
        const canRetainTurns = canReadTurns && isSameHome && previousSession.encryptionMode === nextSession.encryptionMode
            && isSessionContentReadable(readSessionContentAvailability(previousSession))
            && previousSession.access !== null && previousSession.access?.capabilities.readTranscript !== false;
        if (preserveTurns) {
            applyPatch({ sessionTurns: canRetainTurns ? previousSession.sessionTurns : undefined });
        }
        const activeTurnId = canReadTurns && nextSession.latestTurnStatus === 'in_progress' ? nextSession.latestTurnId : null;
        let retainedAuthorityInput = activeTurnId && authorityInput?.turnId === activeTurnId ? authorityInput : undefined;
        if (activeTurnId && canRetainTurns && previousAuthorityInput?.turnId === activeTurnId
            && (!retainedAuthorityInput || previousAuthorityInput.observedAt > retainedAuthorityInput.observedAt)) {
            retainedAuthorityInput = previousAuthorityInput;
        }
        if (authorityInput !== retainedAuthorityInput) applyPatch({ latestTurnAuthorityInput: retainedAuthorityInput });
    }
    // Additive-optional presentation projection: an omitted value carries no
    // information (older producer or partial writer), so it preserves the last
    // known server decision instead of asserting a solo Session. An explicit
    // boolean, including `false`, always replaces it.
    if (incomingSession.hasOtherNamedCollaborator === undefined && previousSession.hasOtherNamedCollaborator !== undefined) {
        applyPatch({ hasOtherNamedCollaborator: previousSession.hasOtherNamedCollaborator });
    }
    if (incomingSession.ownerAccountId === undefined && previousSession.ownerAccountId !== undefined) applyPatch({ ownerAccountId: previousSession.ownerAccountId });

    return nextSession;
}

/**
 * Keep the one safe shared projection that an authorized layout-v1 recipient already saw while
 * a subsequent hydration is locked. This belongs at the Session store owner so HTTP, socket and
 * snapshot writers cannot disagree. The projection is deliberately discarded on any content,
 * access, or Home change; owner rows never qualify.
 */
function resolveLockedDisplayTitle(
    previousSession: Session | undefined,
    incomingSession: IncomingSessionApply,
): string | null {
    if (
        readSessionMetadataLayoutVersion(incomingSession.metadataLayoutVersion) !== 1
        || incomingSession.metadata !== null
        || !isSessionAccessRecipient(incomingSession.access, incomingSession.accessLevel)
    ) {
        return null;
    }

    const incomingServerId = normalizeTrimmedString(incomingSession.serverId);
    if (!previousSession) return null;
    const previousServerId = normalizeTrimmedString(previousSession.serverId);
    if (
        !incomingServerId
        || !previousServerId
        || !areServerProfileIdentifiersEquivalent(previousServerId, incomingServerId)
        || readSessionMetadataLayoutVersion(previousSession.metadataLayoutVersion) !== 1
        || !isSessionAccessRecipient(previousSession.access, previousSession.accessLevel)
    ) {
        return null;
    }

    const sharedMetadata = readSessionListRenderableSourceMetadata(previousSession);
    return readSessionDisplayTitleField({ metadata: sharedMetadata }).value
        ?? (typeof previousSession.lockedDisplayTitle === 'string'
            ? previousSession.lockedDisplayTitle.trim() || null
            : null);
}

function measureSessionApplyPhase<T>(
    name: string,
    fields: () => Record<string, number>,
    fn: () => T,
): T {
    if (!syncPerformanceTelemetry.isEnabled()) return fn();
    return syncPerformanceTelemetry.measure(name, fields(), fn);
}

function didPreserveRenderableMetadata(
    previous: SessionListRenderableSession | undefined,
    incoming: SessionListRenderableSession,
    next: SessionListRenderableSession,
): boolean {
    return incoming.metadata == null
        && previous?.metadata != null
        && next.metadata === previous.metadata
        && next.metadataVersion === previous.metadataVersion;
}

function didPreserveRenderablePendingFlags(
    previous: SessionListRenderableSession | undefined,
    incoming: SessionListRenderableSession,
    next: SessionListRenderableSession,
): boolean {
    if (!previous) return false;
    return incoming.active === true
        && typeof incoming.hasPendingPermissionRequests !== 'boolean'
        && typeof incoming.hasPendingUserActionRequests !== 'boolean'
        && next.agentStateVersion === previous.agentStateVersion
        && (
            next.hasPendingPermissionRequests === previous.hasPendingPermissionRequests
            || next.hasPendingUserActionRequests === previous.hasPendingUserActionRequests
            || (
                typeof incoming.pendingBlockedCount !== 'number'
                && typeof previous.pendingBlockedCount === 'number'
                && next.pendingBlockedCount === previous.pendingBlockedCount
            )
        );
}

/**
 * The strict-query warm cache mirrors the store: each change to the focused Home's memberships
 * rewrites that Account's record from the memberships a page confirmed in this process. Retirement
 * (access denial, credential retirement, Account replacement) therefore deletes it too, and a
 * restored-only (`lastKnown`) corpus the process never read again is not carried forward, which is
 * what keeps the record bounded. Ids per corpus follow the session-list row window: only rows that
 * window persists can render after a reload.
 */
function saveSessionListQueryMembershipWarmCacheForChange(
    memberships: SessionsDomain['sessionListQueryMembershipByKey'],
    changed: ReadonlyArray<SessionListQueryMembership>,
): void {
    const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
    if (!activeServerId) return;
    const accountIds = new Set(changed
        .filter((membership) => areServerProfileIdentifiersEquivalent(membership.serverId, activeServerId))
        .map((membership) => membership.accountId));
    for (const accountId of accountIds) {
        const entries: Record<string, SessionListQueryMembershipCacheEntryV1> = {};
        for (const [queryKey, membership] of Object.entries(memberships)) {
            if (!membership || membership.lastKnown || membership.accountId !== accountId) continue;
            if (!areServerProfileIdentifiersEquivalent(membership.serverId, activeServerId)) continue;
            entries[queryKey] = {
                serverId: membership.serverId,
                sessionIds: membership.sessionIds.slice(0, SESSION_LIST_WARM_CACHE_MAX_ENTRIES),
            };
        }
        saveSessionListQueryMembershipWarmCacheEntries(activeServerId, accountId, entries);
    }
}

function listChangedSessionListQueryMemberships(
    previous: SessionsDomain['sessionListQueryMembershipByKey'],
    next: SessionsDomain['sessionListQueryMembershipByKey'],
): SessionListQueryMembership[] {
    if (previous === next) return [];
    const changed: SessionListQueryMembership[] = [];
    for (const queryKey of new Set([...Object.keys(previous), ...Object.keys(next)])) {
        const before = previous[queryKey];
        const after = next[queryKey];
        if (before === after || (before && after
            && before.sessionIds === after.sessionIds && before.lastKnown === after.lastKnown
            && before.serverId === after.serverId && before.accountId === after.accountId)) continue;
        if (before) changed.push(before);
        if (after) changed.push(after);
    }
    return changed;
}

type ReviewCommentDraftsChange = (drafts: ReviewCommentDraft[]) => ReviewCommentDraft[];

const upsertReviewCommentDraft = (draft: ReviewCommentDraft): ReviewCommentDraftsChange => (drafts) => {
    const previous = drafts.find((candidate) => candidate.id === draft.id);
    if (previous && areSessionValuesDeepEqual(previous, draft)) return drafts;
    return previous ? drafts.map((candidate) => (candidate.id === draft.id ? draft : candidate)) : [...drafts, draft];
};

const includeReviewCommentDraft = (commentId: string, included: boolean): ReviewCommentDraftsChange => (drafts) => {
    const changes = (draft: ReviewCommentDraft) => draft.id === commentId && (draft.includeInPrompt !== false) !== included;
    return drafts.some(changes) ? drafts.map((draft) => (changes(draft) ? { ...draft, includeInPrompt: included } : draft)) : drafts;
};

const removeReviewCommentDraft = (commentId: string, expectedDraft?: ReviewCommentDraft): ReviewCommentDraftsChange => (drafts) => {
    const next = drafts.filter((draft) => draft.id !== commentId
        || (expectedDraft !== undefined && !areSessionValuesDeepEqual(draft, expectedDraft)));
    return next.length === drafts.length ? drafts : next;
};

function applyReviewCommentDraftsChange(
    stored: Record<string, ReviewCommentDraft[]>,
    key: string,
    change: ReviewCommentDraftsChange,
): Record<string, ReviewCommentDraft[]> {
    const existing = stored[key] ?? [];
    const next = change(existing);
    if (next === existing || (next.length === 0 && !(key in stored))) return stored;
    const { [key]: _replaced, ...others } = stored;
    return next.length > 0 ? { ...stored, [key]: next } : others;
}

export function createSessionsDomain<S extends SessionsDomain & SessionsDomainDependencies>({
    set,
    get,
}: {
    set: StoreSet<S>;
    get: StoreGet<S>;
}): SessionsDomain & { sessionListWarmCache: SessionListIndexFinalizationWarmCache<S> } {
    let sessionLocalStateScope: ServerAccountScope | null = null;
    let sessionPermissionModes = loadSessionPermissionModes();
    let sessionModelModes = loadSessionModelModes();
    let sessionPermissionModeUpdatedAts = loadSessionPermissionModeUpdatedAts();
    let sessionModelModeUpdatedAts = loadSessionModelModeUpdatedAts();
    let sessionLastViewed = loadSessionLastViewed();
    let reviewCommentsDraftsBySessionId = loadSessionReviewCommentsDrafts();
    let reviewCommentsDraftsByWorkspaceCacheKey = loadWorkspaceReviewCommentsDrafts();
    let sessionRepositoryTreeExpandedPathsBySessionId: Record<string, string[]> = {};
    let workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey: Record<string, string[]> = {};
    let deferredWarmCacheSaveTimeout: ReturnType<typeof setTimeout> | null = null;

    const clearDeferredWarmCacheSave = (): void => {
        if (!deferredWarmCacheSaveTimeout) return;
        clearTimeout(deferredWarmCacheSaveTimeout);
        deferredWarmCacheSaveTimeout = null;
    };

    const saveWarmSessionCacheImmediately = (
        state: SessionsDomain & SessionsDomainDependencies,
        previousEntries?: Record<string, SessionListCacheEntryV1>,
    ): void => {
        clearDeferredWarmCacheSave();
        saveWarmSessionCacheForState(state, previousEntries);
    };

    const scheduleWarmSessionCacheSave = (
        stateForTelemetry?: SessionsDomain & SessionsDomainDependencies,
    ): void => {
        const countActiveOrdinaryRows = (state: SessionsDomain & SessionsDomainDependencies): number => {
            const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
            return activeServerId
                ? (state.ordinarySessionListMembershipByServerId[activeServerId]?.length ?? 0)
                : 0;
        };
        if (deferredWarmCacheSaveTimeout) {
            syncPerformanceTelemetry.countLazy('sync.store.sessions.warmCache.schedule', () => ({
                coalesced: 1,
                renderables: countActiveOrdinaryRows(stateForTelemetry ?? get()),
                scheduled: 0,
            }));
            return;
        }
        syncPerformanceTelemetry.countLazy('sync.store.sessions.warmCache.schedule', () => ({
            coalesced: 0,
            renderables: countActiveOrdinaryRows(stateForTelemetry ?? get()),
            scheduled: 1,
        }));
        deferredWarmCacheSaveTimeout = setTimeout(() => {
            deferredWarmCacheSaveTimeout = null;
            const currentState = get();
            measureSessionApplyPhase(
                'sync.store.sessions.warmCache.flush',
                () => ({ renderables: countActiveOrdinaryRows(currentState) }),
                () => saveWarmSessionCacheForState(currentState),
            );
        }, SESSION_LIST_WARM_CACHE_PROGRESS_SAVE_DEBOUNCE_MS);
    };
    const sessionListWarmCache: SessionListIndexFinalizationWarmCache<S> = {
        deferImmediateSaveWhenAlreadyWarm: true,
        scheduleDeferredSave: scheduleWarmSessionCacheSave,
        saveImmediately: saveWarmSessionCacheImmediately,
    };

    const hydrateSessionLocalStateScope = (scope: ServerAccountScope) => {
        sessionLocalStateScope = scope;
        sessionPermissionModes = loadSessionPermissionModes(scope);
        sessionModelModes = loadSessionModelModes(scope);
        sessionPermissionModeUpdatedAts = loadSessionPermissionModeUpdatedAts(scope);
        sessionModelModeUpdatedAts = loadSessionModelModeUpdatedAts(scope);
        sessionLastViewed = loadSessionLastViewed(scope);
        reviewCommentsDraftsBySessionId = loadSessionReviewCommentsDrafts(scope);
        reviewCommentsDraftsByWorkspaceCacheKey = loadWorkspaceReviewCommentsDrafts(scope);
    };
    // Open tabs of one Account share the stored review drafts, so a change starts from what is stored
    // now. This tab's own copy may miss what another tab saved, and writing it back would erase that.
    const changeSessionReviewCommentDrafts = (sessionId: string, change: ReviewCommentDraftsChange) => set((state) => {
        const stored = loadSessionReviewCommentsDrafts(sessionLocalStateScope);
        const changed = applyReviewCommentDraftsChange(stored, sessionId, change);
        if (changed !== stored) saveSessionReviewCommentsDrafts(changed, sessionLocalStateScope);
        const drafts = retainDeep(state.reviewCommentsDraftsBySessionId, changed);
        if (drafts === state.reviewCommentsDraftsBySessionId) return state;
        reviewCommentsDraftsBySessionId = drafts;
        return { ...state, reviewCommentsDraftsBySessionId: drafts };
    });
    const changeWorkspaceReviewCommentDrafts = (workspaceCacheKey: string, change: ReviewCommentDraftsChange) => set((state) => {
        const key = String(workspaceCacheKey ?? '').trim();
        if (!key) return state;
        const stored = loadWorkspaceReviewCommentsDrafts(sessionLocalStateScope);
        const changed = applyReviewCommentDraftsChange(stored, key, change);
        if (changed !== stored) saveWorkspaceReviewCommentsDrafts(changed, sessionLocalStateScope);
        const drafts = retainDeep(state.reviewCommentsDraftsByWorkspaceCacheKey, changed);
        if (drafts === state.reviewCommentsDraftsByWorkspaceCacheKey) return state;
        reviewCommentsDraftsByWorkspaceCacheKey = drafts;
        return { ...state, reviewCommentsDraftsByWorkspaceCacheKey: drafts };
    });
    const resolveWorkspaceTargetForSessionInStore = (sessionId: string) =>
        resolveWorkspaceTargetForSessionFromState(get(), sessionId, { includeOffline: true });
    const resolveSessionScmScope = (sessionId: string, serverId?: string | null): WorkspaceScopeBase | null =>
        resolveSessionScmScopeFromState(get(), sessionId, serverId);
    const ensureProjectManagerSession = (sessionId: string): void => {
        const state = get();
        const session = state.sessions[sessionId];
        if (!session) return;
        const metadata = readSessionOwnerMetadataView(session);
        if (!metadata?.path) return;

        const machineId = typeof metadata.machineId === 'string' ? metadata.machineId : '';
        const machineMetadata = machineId ? state.machines[machineId]?.metadata ?? null : undefined;
        const sessionServerId =
            'serverId' in session && typeof session.serverId === 'string'
                ? session.serverId.trim()
                : '';
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        projectManager.addSession(session, {
            serverId: sessionServerId || activeServerId || null,
            machineMetadata: machineMetadata ?? null,
        });
    };

    const singleSessionDelta = (state: SessionsDomain & SessionsDomainDependencies, sessionId: string, changedRows = false) =>
        buildNextSessionListRenderableDelta({
            previous: state.sessionListRenderableDelta,
            changedSessionIds: changedRows ? [sessionId] : [],
            hydratedSessionIds: [sessionId], removedSessionIds: [],
            rebuiltSessionListIndex: false, ordinaryMembershipChanges: [],
        });

    const updateSessionResumingAt = (sessionId: string, resumingAt: number | null): void => {
        set((state) => {
            const session = state.sessions[sessionId];
            if (!session || (session.resumingAt ?? null) === resumingAt) return state;

            // Capture this Home's already-observed recency before message-first updates can
            // advance the row; legacy hydration carrying that baseline is not new activity.
            const observedMeaningfulActivityAt = resumingAt === null ? null : normalizeSessionOrderingNumber(
                readSessionListRowForServerId(state.sessionListRowsByServerId, session.serverId, sessionId)?.meaningfulActivityAt,
            );
            const previousMeaningfulActivityAt = normalizeSessionOrderingNumber(session.meaningfulActivityAt);
            const nextSession = {
                ...session,
                resumingAt,
                ...(observedMeaningfulActivityAt !== null
                    && observedMeaningfulActivityAt > (previousMeaningfulActivityAt ?? 0)
                    ? { meaningfulActivityAt: observedMeaningfulActivityAt }
                    : {}),
            };
            let nextRowsByServerId = state.sessionListRowsByServerId;
            for (const [serverId, rows] of Object.entries(state.sessionListRowsByServerId ?? {})) {
                const row = rows?.[sessionId];
                if (!row || (row.resumingAt ?? null) === resumingAt) continue;
                nextRowsByServerId = {
                    ...nextRowsByServerId,
                    [serverId]: {
                        ...rows,
                        [sessionId]: { ...row, resumingAt },
                    },
                };
            }

            return {
                ...state,
                sessions: { ...state.sessions, [sessionId]: nextSession },
                sessionListRenderableDelta: singleSessionDelta(state, sessionId, nextRowsByServerId !== state.sessionListRowsByServerId),
                sessionListRowsByServerId: nextRowsByServerId,
                sessionListBotRowsByServerId: publishSessionListBotSelection(
                    state.sessionListRowsByServerId, nextRowsByServerId, state.sessionListBotRowsByServerId, [sessionId],
                ),
            };
        });
    };

    const clearServerScopedSessionListRows = (serverIdRaw: string): void => set((state) => {
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        const serverId = resolveServerProfileScopeIdForIdentifier(serverIdRaw.trim());
        const retainedQueryMemberships = Object.entries(state.sessionListQueryMembershipByKey)
            .filter(([, membership]) => membership && !areServerProfileIdentifiersEquivalent(membership.serverId, serverId));
        const didRemoveQueryMembership = retainedQueryMemberships.length
            !== Object.keys(state.sessionListQueryMembershipByKey).length;
        if (!serverId) return state;
        const nextRowsByServerId = publishSessionListHomeValue(state.sessionListRowsByServerId, serverId, undefined);
        const nextOrdinaryMembershipByServerId = publishSessionListHomeValue(state.ordinarySessionListMembershipByServerId, serverId, undefined);
        const nextArchivedMembershipByServerId = publishSessionListHomeValue(state.archivedSessionListMembershipByServerId, serverId, undefined);
        const nextIndexByServerId = publishSessionListHomeValue(state.sessionListIndexByServerId, serverId, undefined);
        if (nextRowsByServerId === state.sessionListRowsByServerId
            && nextOrdinaryMembershipByServerId === state.ordinarySessionListMembershipByServerId
            && nextArchivedMembershipByServerId === state.archivedSessionListMembershipByServerId
            && nextIndexByServerId === state.sessionListIndexByServerId
            && !didRemoveQueryMembership) return state;
        const ordinaryMembershipChanges = Object.entries(state.ordinarySessionListMembershipByServerId)
            .flatMap(([key, ids]) => areServerProfileIdentifiersEquivalent(key, serverId)
                ? [{ serverId: key, addedSessionIds: [], removedSessionIds: ids ?? [] }] : []);
        const removedSessionIds = [...new Set(Object.entries(state.sessionListRowsByServerId)
            .flatMap(([key, rows]) => nextRowsByServerId[key] ? [] : Object.keys(rows)))];
        const nextStateBase = {
            ...state,
            sessionListRowsByServerId: nextRowsByServerId,
            ordinarySessionListMembershipByServerId: nextOrdinaryMembershipByServerId,
            archivedSessionListMembershipByServerId: nextArchivedMembershipByServerId,
            sessionListIndexByServerId: nextIndexByServerId,
            ...(didRemoveQueryMembership
                ? { sessionListQueryMembershipByKey: Object.fromEntries(retainedQueryMemberships) }
                : {}),
        };
        return finalizeSessionListRenderablePublication(
            state,
            nextStateBase,
            nextIndexByServerId !== state.sessionListIndexByServerId,
            serverId === activeServerId && ordinaryMembershipChanges.some(change => change.removedSessionIds.length > 0),
            false,
            { warmCacheEventName: 'sync.store.sessions.renderables.clear.warmCache' },
            {
                saveImmediately: saveWarmSessionCacheImmediately,
                scheduleDeferredSave: scheduleWarmSessionCacheSave,
            },
            removedSessionIds.length > 0 || ordinaryMembershipChanges.length > 0
                ? { changedSessionIds: [], removedSessionIds, ordinaryMembershipChanges } : undefined,
        );
    });

    const applySessionListQueryMembershipCommit = (
        queryKey: string,
        membership: SessionListQueryMembership | null,
    ): void => set((state) => {
        const previous = state.sessionListQueryMembershipByKey[queryKey];
        if (!membership) {
            if (!previous) return state;
            const next = { ...state.sessionListQueryMembershipByKey };
            delete next[queryKey];
            return { ...state, sessionListQueryMembershipByKey: next };
        }
        if (
            previous
            // A restored `lastKnown` entry is always replaced by an applied page.
            && previous.lastKnown !== true
            && previous.serverId === membership.serverId
            && previous.accountId === membership.accountId
            && areStringArraysEqual(previous.sessionIds, membership.sessionIds)
        ) {
            if (previous.coverage === membership.coverage) return state;
            membership = { ...membership, sessionIds: previous.sessionIds };
        }
        return {
            ...state,
            sessionListQueryMembershipByKey: { ...state.sessionListQueryMembershipByKey, [queryKey]: membership },
        };
    });

    return {
        sessionListWarmCache,
        sessionArchiveOperations: {},
        beginSessionArchive: (address) => {
            const captured = resolveSessionArchiveAddress(address);
            if (!captured) return null;
            let operation: SessionArchiveOperation | null = null;
            set((state) => {
                if (readSessionArchivePending(state, captured)) return state;
                operation = captured;
                return { ...state, sessionArchiveOperations: {
                    ...state.sessionArchiveOperations,
                    [captured.serverId]: { ...state.sessionArchiveOperations[captured.serverId], [captured.sessionId]: captured },
                } };
            });
            return operation;
        },
        finishSessionArchive: (operation) => set((state) => {
            const bucket = state.sessionArchiveOperations[operation.serverId];
            if (bucket?.[operation.sessionId] !== operation) return state;
            const { [operation.sessionId]: _finished, ...remaining } = bucket;
            const next = { ...state.sessionArchiveOperations };
            if (Object.keys(remaining).length > 0) next[operation.serverId] = remaining;
            else delete next[operation.serverId];
            return { ...state, sessionArchiveOperations: next };
        }),
        clearSessionArchiveOperations: (serverId) => set((state) => {
            const keys = Object.keys(state.sessionArchiveOperations);
            if (keys.length === 0) return state;
            if (serverId === undefined) return { ...state, sessionArchiveOperations: {} };
            const retired = keys.filter(key => areServerProfileIdentifiersEquivalent(key, serverId));
            if (retired.length === 0) return state;
            const next = { ...state.sessionArchiveOperations };
            for (const key of retired) delete next[key];
            return { ...state, sessionArchiveOperations: next };
        }),
        sessions: {},
        ...EMPTY_ACTIVE_SESSION_MACHINES,
        projectAuthoringSessions: EMPTY_PROJECT_AUTHORING_SESSION_INPUTS,
        deletedSessionIds: {},
        sessionListRenderableDelta: {
            revision: 0,
            changedSessionIds: [],
            removedSessionIds: [],
            rebuiltSessionListIndex: false,
        },
        sessionListRowsByServerId: {},
        sessionListBotRowsByServerId: {},
        sessionRelationsByServerId: EMPTY_SESSION_RELATIONS,
        ordinarySessionListMembershipByServerId: {},
        archivedSessionListMembershipByServerId: {},
        sessionListIndexByServerId: {},
        concurrentSessionListCacheByServerId: {},
        sessionListQueryMembershipByKey: {},
        sessionScmStatus: {},
        sessionLastViewed,
        sessionRepositoryTreeExpandedPathsBySessionId,
        workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey,
        reviewCommentsDraftsBySessionId,
        reviewCommentsDraftsByWorkspaceCacheKey,
        sessionLocalStateScope,
        isDataReady: false,
        isSessionDraftsReady: false,
        activateSessionLocalStateScope: (scope) => {
            clearDeferredWarmCacheSave();
            prepareSessionLocalStateScopeForActivation(scope);
            hydrateSessionLocalStateScope(scope);
            set((state) => {
                let nextSessions = state.sessions;
                for (const [sessionId, session] of Object.entries(state.sessions)) {
                    const scopedPermissionMode = sessionPermissionModes[sessionId] ?? 'default';
                    const scopedPermissionModeUpdatedAt = sessionPermissionModeUpdatedAts[sessionId] ?? null;
                    const scopedModelMode = sessionModelModes[sessionId] ?? 'default';
                    const scopedModelModeUpdatedAt = sessionModelModeUpdatedAts[sessionId] ?? null;
                    if (
                        session.permissionMode === scopedPermissionMode
                        && (session.permissionModeUpdatedAt ?? null) === scopedPermissionModeUpdatedAt
                        && session.modelMode === scopedModelMode
                        && (session.modelModeUpdatedAt ?? null) === scopedModelModeUpdatedAt
                    ) {
                        continue;
                    }
                    if (nextSessions === state.sessions) {
                        nextSessions = { ...state.sessions };
                    }
                    nextSessions[sessionId] = {
                        ...session,
                        permissionMode: scopedPermissionMode,
                        permissionModeUpdatedAt: scopedPermissionModeUpdatedAt,
                        modelMode: scopedModelMode,
                        modelModeUpdatedAt: scopedModelModeUpdatedAt,
                    };
                }

                const nextLastViewed = areSessionValuesDeepEqual(state.sessionLastViewed, sessionLastViewed)
                    ? state.sessionLastViewed : { ...sessionLastViewed };
                const nextSessionReviews = areSessionValuesDeepEqual(state.reviewCommentsDraftsBySessionId, reviewCommentsDraftsBySessionId)
                    ? state.reviewCommentsDraftsBySessionId
                    : retainDeep(state.reviewCommentsDraftsBySessionId, reviewCommentsDraftsBySessionId);
                const nextWorkspaceReviews = areSessionValuesDeepEqual(state.reviewCommentsDraftsByWorkspaceCacheKey, reviewCommentsDraftsByWorkspaceCacheKey)
                    ? state.reviewCommentsDraftsByWorkspaceCacheKey
                    : retainDeep(state.reviewCommentsDraftsByWorkspaceCacheKey, reviewCommentsDraftsByWorkspaceCacheKey);
                const nextScope = areServerAccountScopesEqual(state.sessionLocalStateScope, scope)
                    ? state.sessionLocalStateScope : scope;
                if (nextSessions === state.sessions
                    && nextLastViewed === state.sessionLastViewed
                    && nextSessionReviews === state.reviewCommentsDraftsBySessionId
                    && nextWorkspaceReviews === state.reviewCommentsDraftsByWorkspaceCacheKey
                    && nextScope === state.sessionLocalStateScope) return state;

                return {
                    ...state,
                    sessions: nextSessions,
                    sessionLastViewed: nextLastViewed,
                    reviewCommentsDraftsBySessionId: nextSessionReviews,
                    reviewCommentsDraftsByWorkspaceCacheKey: nextWorkspaceReviews,
                    sessionLocalStateScope: nextScope,
                };
            });
        },
        clearSessionLocalStateScope: () => {
            clearDeferredWarmCacheSave();
            sessionLocalStateScope = null;
            sessionPermissionModes = {};
            sessionModelModes = {};
            sessionPermissionModeUpdatedAts = {};
            sessionModelModeUpdatedAts = {};
            sessionLastViewed = {};
            reviewCommentsDraftsBySessionId = {};
            reviewCommentsDraftsByWorkspaceCacheKey = {};
            set((state) => {
                const lastViewed = Object.keys(state.sessionLastViewed).length === 0 ? state.sessionLastViewed : {};
                const sessionReviews = Object.keys(state.reviewCommentsDraftsBySessionId).length === 0 ? state.reviewCommentsDraftsBySessionId : {};
                const workspaceReviews = Object.keys(state.reviewCommentsDraftsByWorkspaceCacheKey).length === 0 ? state.reviewCommentsDraftsByWorkspaceCacheKey : {};
                if (state.sessionLocalStateScope === null
                    && lastViewed === state.sessionLastViewed
                    && sessionReviews === state.reviewCommentsDraftsBySessionId
                    && workspaceReviews === state.reviewCommentsDraftsByWorkspaceCacheKey) return state;
                return {
                    ...state,
                    sessionLastViewed: lastViewed,
                    reviewCommentsDraftsBySessionId: sessionReviews,
                    reviewCommentsDraftsByWorkspaceCacheKey: workspaceReviews,
                    sessionLocalStateScope: null,
                };
            });
        },
        getActiveSessions: () => {
            const state = get();
            return Object.values(state.sessions).filter(s => s.active);
        },
        getSessionRepositoryTreeExpandedPaths: (sessionId: string) => {
            return getSessionRepositoryTreeExpandedPathsForState(get(), sessionId, resolveWorkspaceTargetForSessionInStore);
        },
        setSessionRepositoryTreeExpandedPaths: (sessionId: string, paths: string[]) => set((state) => {
            const nextExpansionState = setSessionRepositoryTreeExpandedPathsForState(
                state,
                sessionId,
                paths,
                resolveWorkspaceTargetForSessionInStore,
            );
            sessionRepositoryTreeExpandedPathsBySessionId =
                nextExpansionState.sessionRepositoryTreeExpandedPathsBySessionId;
            workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey =
                nextExpansionState.workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey;
            return {
                ...state,
                ...nextExpansionState,
            };
        }),
        clearSessionRepositoryTreeExpandedPaths: (sessionId: string) => set((state) => {
            const currentExpansionState = {
                sessionRepositoryTreeExpandedPathsBySessionId: state.sessionRepositoryTreeExpandedPathsBySessionId,
                workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey:
                    state.workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey,
            };
            const nextExpansionState = clearSessionRepositoryTreeExpandedPathsForState(
                currentExpansionState,
                sessionId,
                resolveWorkspaceTargetForSessionInStore,
            );
            if (nextExpansionState === currentExpansionState) return state;
            sessionRepositoryTreeExpandedPathsBySessionId =
                nextExpansionState.sessionRepositoryTreeExpandedPathsBySessionId;
            workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey =
                nextExpansionState.workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey;
            return {
                ...state,
                ...nextExpansionState,
            };
        }),
        getWorkspaceRepositoryTreeExpandedPaths: (scope: WorkspaceScopeBase) => {
            return getWorkspaceRepositoryTreeExpandedPathsForState(get(), scope);
        },
        setWorkspaceRepositoryTreeExpandedPaths: (scope: WorkspaceScopeBase, paths: string[]) => set((state) => {
            const currentExpansionState = {
                sessionRepositoryTreeExpandedPathsBySessionId: state.sessionRepositoryTreeExpandedPathsBySessionId,
                workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey:
                    state.workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey,
            };
            const nextExpansionState = setWorkspaceRepositoryTreeExpandedPathsForState(currentExpansionState, scope, paths);
            if (nextExpansionState === currentExpansionState) return state;
            sessionRepositoryTreeExpandedPathsBySessionId =
                nextExpansionState.sessionRepositoryTreeExpandedPathsBySessionId;
            workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey =
                nextExpansionState.workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey;
            return {
                ...state,
                ...nextExpansionState,
            };
        }),
        clearWorkspaceRepositoryTreeExpandedPaths: (scope: WorkspaceScopeBase) => set((state) => {
            const currentExpansionState = {
                sessionRepositoryTreeExpandedPathsBySessionId: state.sessionRepositoryTreeExpandedPathsBySessionId,
                workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey:
                    state.workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey,
            };
            const nextExpansionState = clearWorkspaceRepositoryTreeExpandedPathsForState(currentExpansionState, scope);
            if (nextExpansionState === currentExpansionState) return state;
            sessionRepositoryTreeExpandedPathsBySessionId =
                nextExpansionState.sessionRepositoryTreeExpandedPathsBySessionId;
            workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey =
                nextExpansionState.workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey;
            return {
                ...state,
                ...nextExpansionState,
            };
        }),
        applySessions: (sessions: (Omit<Session, 'presence'> & { presence?: "online" | number })[], source: SessionPublicationSource = 'full') => syncPerformanceTelemetry.measure(
            'sync.store.sessions.apply',
            { sessions: sessions.length },
            () => {
            const messageChanges = new Map<string, readonly SessionMessageChange[]>();
            set((state) => {

            // Drafts are persisted out-of-band from the session payload, so we must always consult the
            // persisted draft map when hydrating a session. This ensures drafts written for a session
            // before it is loaded (e.g. fork "branch and edit" draft restore) are applied when the
            // session first appears in the store.
            // Persisted maps must be consulted for any session that appears after bootstrap (deep links, pagination,
            // socket-delivered sessions, etc.), not only when the sessions store is initially empty.
            const savedPermissionModes = sessionPermissionModes;
            const savedModelModes = sessionModelModes;
            const savedPermissionModeUpdatedAts = sessionPermissionModeUpdatedAts;
            const savedModelModeUpdatedAts = sessionModelModeUpdatedAts;

            // Merge new sessions with existing ones
            const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
            const activeRows = activeServerId
                ? state.sessionListRowsByServerId[activeServerId] ?? {}
                : {};
            let mergedSessions: Record<string, Session> = state.sessions;
            let projectAuthoringSessions = state.projectAuthoringSessions;
            let mergedRowsByServerId = state.sessionListRowsByServerId;
            let mergedOrdinaryMembershipByServerId = state.ordinarySessionListMembershipByServerId;
            const ordinaryMembershipChanges: OrdinarySessionMembershipChange[] = [];
            let ordinaryMembershipDeltaComplete = true;
            let deletedSessionIds = state.deletedSessionIds;
            let mergedArchivedMembershipByServerId = state.archivedSessionListMembershipByServerId;
            const inactiveOwnerServerIdsNeedingIndexRebuild = new Set<string>();
            let mergedRenderables: Record<string, SessionListRenderableSession> = activeRows;
            let needsSessionListIndexRebuild = Boolean(activeServerId) && (state.sessionListIndexByServerId?.[activeServerId] == null);
            const sessionListIndexSettings = resolveSessionListIndexRebuildSettings(state.settings);
            let needsProjectManagerUpdate = Object.keys(state.sessions).length === 0;
            let needsReachablePeerReevaluation = false;
            let didAnyImmediateWarmCacheRelevantRenderableChange = false;
            let didAnyDeferredWarmCacheRelevantRenderableChange = false;
            let changedSessionCount = 0;
            let changedRenderableCount = 0;
            const hydratedSessionIds = new Set<string>();
            const changedRenderableSessionIds = new Set<string>();
            const rowsCopiedThisApply = new Map<object, Record<string, SessionListRenderableSession>>();
            type PendingArchivalMembershipState = {
                ordinarySet: Set<string>;
                archivedSet: Set<string>;
                addedOrdinary: Set<string>;
                removedOrdinary: Set<string>;
                dirty: boolean;
            };
            const archivalMembershipByServerId = new Map<string, PendingArchivalMembershipState>();
            const getArchivalMembershipState = (serverId: string): PendingArchivalMembershipState => {
                let entry = archivalMembershipByServerId.get(serverId);
                if (!entry) {
                    entry = {
                        ordinarySet: new Set(mergedOrdinaryMembershipByServerId[serverId] ?? []),
                        archivedSet: new Set(mergedArchivedMembershipByServerId[serverId] ?? []),
                        addedOrdinary: new Set<string>(),
                        removedOrdinary: new Set<string>(),
                        dirty: false,
                    };
                    archivalMembershipByServerId.set(serverId, entry);
                }
                return entry;
            };
            let reconciledSessionMessageCount = 0;
            let listViewFieldChangeCount = 0;
            let didReachablePeerReevaluation = false;

            measureSessionApplyPhase(
                'sync.store.sessions.apply.merge',
                () => ({ sessions: sessions.length }),
                () => {
            // Runtime presence is an ephemeral device observation. Durable `active` state is
            // orthogonal and must not be promoted into online/offline reachability.
            sessions.forEach(receivedSession => {
                const incomingSession = withReadableRuntimeIssues(receivedSession);
                const retainedSession = mergedSessions[incomingSession.id];
                const previousHome = normalizeTrimmedString(retainedSession?.serverId);
                const incomingHome = normalizeTrimmedString(incomingSession.serverId);
                // Version and runtime facts belong to one Home. A newly admitted
                // explicit foreign carrier cannot inherit the previous Home's shell.
                const previousSession = previousHome && incomingHome
                    && !areServerProfileIdentifiersEquivalent(previousHome, incomingHome)
                    ? undefined : retainedSession;
                const orderedSession = resolveOrderedSessionApply(previousSession, incomingSession, source);
                const declaredOwnerServerId = normalizeTrimmedString(orderedSession.serverId);
                const ownerServerId = resolveServerProfileScopeIdForIdentifier(declaredOwnerServerId ?? activeServerId);
                // Fresh data for the retired Home (for example a share granted again) lifts its retirement.
                if (isSessionRetiredForServer(deletedSessionIds, incomingSession.id, ownerServerId)) {
                    if (deletedSessionIds === state.deletedSessionIds) deletedSessionIds = { ...deletedSessionIds };
                    const retirement = deletedSessionIds[incomingSession.id];
                    const otherHomes = ownerServerId && typeof retirement !== 'string' && retirement !== true
                        ? retirement.filter(home => !areServerProfileIdentifiersEquivalent(home, ownerServerId)) : [];
                    if (otherHomes.length > 0) {
                        deletedSessionIds[incomingSession.id] = otherHomes.length === 1 ? otherHomes[0] : otherHomes;
                    } else {
                        delete deletedSessionIds[incomingSession.id];
                    }
                }
                const ownerRowsKey = resolveSessionListHomeKey(mergedRowsByServerId, ownerServerId);
                const ownerRows = ownerRowsKey ? mergedRowsByServerId[ownerRowsKey] : {};
                const previousRenderable = ownerRows[incomingSession.id];
                // Creation time is the list's fallback sort key. An equal detail read
                // must not promote that fallback into a newly observed Session activity.
                const previousLifecycle = previousRenderable
                    && previousRenderable.meaningfulActivityAt === previousRenderable.createdAt
                    && orderedSession.meaningfulActivityAt == null
                    ? { ...previousRenderable, meaningfulActivityAt: undefined }
                    : previousRenderable;
                const lifecycleSession = reconcileSessionLifecycleProjection(previousLifecycle, orderedSession);
                const viewer = reconcileSessionViewerRequestCounts(previousRenderable?.viewer,
                    reconcileSessionViewerRequestCounts(previousSession?.viewer, lifecycleSession.viewer));
                const session = viewer === lifecycleSession.viewer ? lifecycleSession : { ...lifecycleSession, viewer };
                // Use centralized resolver for consistent state management
                const presence = session.presence;

                // Preserve existing draft and permission mode if they exist, or load from saved data
                const hasLoadedSession = previousSession !== undefined;
                const savedPermissionMode = savedPermissionModes[session.id];
                const savedModelMode = savedModelModes[session.id];
                const savedPermissionModeUpdatedAt = savedPermissionModeUpdatedAts[session.id];
                const savedModelModeUpdatedAt = savedModelModeUpdatedAts[session.id];
                const existingOptimisticThinkingAt = previousSession?.optimisticThinkingAt ?? null;
                const existingResumingAt = previousSession?.resumingAt ?? null;
                const runtimePresence = resolveSessionRuntimePresenceFields({
                    thinking: session.thinking,
                    thinkingAt: session.thinkingAt,
                    latestTurnStatus: session.latestTurnStatus,
                    latestTurnStatusObservedAt: session.latestTurnStatusObservedAt,
                });
                const existingLastTurnCompletedAt = previousSession?.lastTurnCompletedAt ?? null;
                const hasTerminalPrimaryTurnProjection = hasTerminalPrimaryTurnStatus(session.latestTurnStatus);
                const isPrimaryTurnInProgress = hasProjectedActiveTurn(session.latestTurnStatus);
                const incomingLastTurnCompletedAt = typeof session.lastTurnCompletedAt === 'number'
                    && Number.isFinite(session.lastTurnCompletedAt)
                    ? session.lastTurnCompletedAt
                    : null;
                const {
                    permissionMode: mergedPermissionMode,
                    permissionModeUpdatedAt: mergedPermissionModeUpdatedAt,
                    modelMode: mergedModelMode,
                    modelModeUpdatedAt: mergedModelModeUpdatedAt,
                } = resolveSessionInputModes({
                    session: { ...session, presence },
                    existing: previousSession,
                    saved: {
                        permissionMode: savedPermissionMode,
                        permissionModeUpdatedAt: savedPermissionModeUpdatedAt,
                        modelMode: savedModelMode,
                        modelModeUpdatedAt: savedModelModeUpdatedAt,
                    },
                    nowMs: nowServerMs(),
                });

                if (mergedModelMode !== previousSession?.modelMode) {
                    const reducerState = state.sessionMessages[session.id]?.reducerState;
                    if (reducerState) {
                        reconcileLatestUsageContextSnapshotModel(reducerState, mergedModelMode);
                    }
                }

                const activityAdvanced =
                    (session.latestTurnStatusObservedAt ?? 0) > (previousSession?.latestTurnStatusObservedAt ?? 0)
                    || (session.meaningfulActivityAt ?? 0) > (previousSession?.meaningfulActivityAt ?? 0)
                    || (session.latestReadyEventAt ?? 0) > (previousSession?.latestReadyEventAt ?? 0);
                const preserveOptimisticWakeAcrossPassiveReconnect =
                    existingResumingAt !== null
                    && existingOptimisticThinkingAt !== null
                    && runtimePresence.thinking !== true
                    && !activityAdvanced;
                // Compare Home turn facts. The local send timestamp is only for the expiry.
                const terminalTurnAdvanced = hasTerminalPrimaryTurnProjection && (
                    !hasTerminalPrimaryTurnStatus(previousSession?.latestTurnStatus)
                    || (session.latestTurnId != null && previousSession?.latestTurnId != null
                        ? session.latestTurnId !== previousSession.latestTurnId
                        : (session.latestTurnStatusObservedAt ?? 0) > (previousSession?.latestTurnStatusObservedAt ?? 0))
                );
                const clearOptimisticThinking = runtimePresence.thinking || (existingResumingAt !== null
                    ? hasTerminalPrimaryTurnProjection && !preserveOptimisticWakeAcrossPassiveReconnect
                    : terminalTurnAdvanced);
                if (clearOptimisticThinking && existingOptimisticThinkingAt !== null) {
                    optimisticThinkingTimeouts.cancel(session.id);
                }
                const mergedOptimisticThinkingAt = clearOptimisticThinking ? null : existingOptimisticThinkingAt;
                let mergedResumingAt = existingResumingAt;
                if (existingResumingAt !== null) {
                    const isLiveOwner = presence === 'online' && session.active === true;
                    const connectedIdleWithoutPendingWork =
                        isLiveOwner
                        && hasTerminalPrimaryTurnProjection
                        && mergedOptimisticThinkingAt === null;
                    if (
                        runtimePresence.thinking === true
                        || (isLiveOwner && activityAdvanced)
                        // A turn started since: its runtime is there even before this device observes it online.
                        || (session.active === true && isPrimaryTurnInProgress
                            && (session.latestTurnStatusObservedAt ?? 0) > (previousSession?.latestTurnStatusObservedAt ?? 0))
                        || connectedIdleWithoutPendingWork
                    ) {
                        mergedResumingAt = null;
                        resumingTimeouts.cancel(session.id);
                    }
                }

                const nextSession = resolveSessionRuntimePublication(previousSession, {
                    ...session,
                    serverId: ownerServerId ?? session.serverId,
                    // Turn facts travel through the shell Session to transcript consumers.
                    // Reuse equal hydration echoes so reference-based subscribers stay local.
                    sessionTurns: areSessionValuesDeepEqual(previousSession?.sessionTurns, session.sessionTurns)
                        ? previousSession?.sessionTurns
                        : session.sessionTurns,
                    metadata: (
                        session.metadataLayoutVersion === undefined
                        || session.metadataLayoutVersion === 0
                    )
                        ? preserveSessionRuntimeLocalMetadata(
                            previousSession?.metadata,
                            session.metadata,
                        )
                        : session.metadata,
                    lockedDisplayTitle: resolveLockedDisplayTitle(previousSession, session),
                    thinking: runtimePresence.thinking,
                    thinkingAt: runtimePresence.thinkingAt,
                    presence,
                    optimisticThinkingAt: mergedOptimisticThinkingAt,
                    optimisticThinkingLocalId: mergedOptimisticThinkingAt === null
                        ? null : previousSession?.optimisticThinkingLocalId ?? null,
                    resumingAt: mergedResumingAt,
                    lastTurnCompletedAt: incomingLastTurnCompletedAt ?? existingLastTurnCompletedAt,
                    permissionMode: mergedPermissionMode,
                    // Preserve local coordination timestamp (not synced to server)
                    permissionModeUpdatedAt: mergedPermissionModeUpdatedAt,
                    modelMode: mergedModelMode,
                    modelModeUpdatedAt: mergedModelModeUpdatedAt,
                } satisfies Session, incomingSession, source === 'full' ? incomingSession.updatedAt : undefined);
                const mergedSession = previousSession && areSessionPublicationFactsEqual(previousSession, nextSession)
                    ? previousSession
                    : retainDeep(previousSession, nextSession);
                if (mergedSession !== previousSession) {
                    changedSessionCount += 1;
                    hydratedSessionIds.add(session.id);
                    if (mergedSessions === state.sessions) {
                        mergedSessions = { ...state.sessions };
                    }
                    mergedSessions[session.id] = mergedSession;
                    projectAuthoringSessions = updateProjectAuthoringSessionInputs(projectAuthoringSessions, session.id, mergedSession);
                }

                const mergedTranscriptAggregate = readReusableRenderableAggregate(
                    state.sessionMessages[session.id],
                    mergedSessions[session.id]!,
                );
                const nextRenderableBase = buildSessionListRenderableFromSession(
                    mergedSessions[session.id]!,
                    previousRenderable,
                    mergedTranscriptAggregate
                        ? undefined
                        : readLoadedStoredSessionMessagesForRenderable(state.sessionMessages[session.id]),
                    mergedTranscriptAggregate,
                );
                const currentRenderable = preserveSessionListRenderableStaleFields(previousRenderable, nextRenderableBase);
                const nextRenderable = previousRenderable
                    ? preserveSessionListRenderableTransientState(previousRenderable, currentRenderable, {
                        preserveResumingAt: false,
                    })
                    : currentRenderable;
                const mergedRenderable = areSessionListRenderablesEqual(previousRenderable, nextRenderable)
                    ? previousRenderable
                    : retainDeep(previousRenderable, nextRenderable);
                const renderableChangeImpact = resolveSessionListRenderableChangeImpact(previousRenderable, mergedRenderable, {
                    sessionListIndexSettings,
                });
                if (mergedRenderable !== previousRenderable) {
                    changedRenderableCount += 1;
                    changedRenderableSessionIds.add(session.id);
                    const isActiveOwner = Boolean(
                        activeServerId
                        && ownerServerId
                        && areServerProfileIdentifiersEquivalent(ownerServerId, activeServerId),
                    );
                    if (isActiveOwner && renderableChangeImpact.needsSessionListIndexRebuild) {
                        listViewFieldChangeCount += 1;
                    } else if (ownerServerId && renderableChangeImpact.needsSessionListIndexRebuild) {
                        inactiveOwnerServerIdsNeedingIndexRebuild.add(ownerServerId);
                    }
                    if (isActiveOwner && renderableChangeImpact.didWarmCacheRelevantRenderableChange) {
                        if (
                            !renderableChangeImpact.needsSessionListIndexRebuild
                            && renderableChangeImpact.isWarmCacheProgressOnlyChange
                        ) {
                            didAnyDeferredWarmCacheRelevantRenderableChange = true;
                        } else {
                            didAnyImmediateWarmCacheRelevantRenderableChange = true;
                        }
                    }
                    if (ownerServerId) {
                        // One copy of a Home's rows per apply: later Sessions of the same batch write into it.
                        const nextOwnerRows = rowsCopiedThisApply.get(ownerRows) ?? { ...ownerRows };
                        nextOwnerRows[session.id] = mergedRenderable;
                        rowsCopiedThisApply.set(nextOwnerRows, nextOwnerRows);
                        mergedRowsByServerId = publishSessionListHomeValue(mergedRowsByServerId, ownerServerId, nextOwnerRows);
                        if (isActiveOwner) mergedRenderables = nextOwnerRows;
                        const ordinaryKey = resolveSessionListHomeKey(mergedOrdinaryMembershipByServerId, ownerServerId);
                        if (ordinaryKey && ordinaryKey !== ownerServerId) ordinaryMembershipDeltaComplete = false;
                        const archivedKey = resolveSessionListHomeKey(mergedArchivedMembershipByServerId, ownerServerId);
                        mergedOrdinaryMembershipByServerId = publishSessionListHomeValue(mergedOrdinaryMembershipByServerId,
                            ownerServerId, ordinaryKey ? mergedOrdinaryMembershipByServerId[ordinaryKey] : undefined);
                        mergedArchivedMembershipByServerId = publishSessionListHomeValue(mergedArchivedMembershipByServerId,
                            ownerServerId, archivedKey ? mergedArchivedMembershipByServerId[archivedKey] : undefined);
                        if (ownerRowsKey !== ownerServerId && ordinaryKey) {
                            if (isActiveOwner) needsSessionListIndexRebuild = true;
                            else inactiveOwnerServerIdsNeedingIndexRebuild.add(ownerServerId);
                        }
                        const didArchivalStateChange = (previousRenderable?.archivedAt ?? null)
                            !== (mergedRenderable.archivedAt ?? null);
                        if (didArchivalStateChange) {
                            const archivalState = getArchivalMembershipState(ownerServerId);
                            if (mergedRenderable.archivedAt != null && archivalState.ordinarySet.delete(session.id)) {
                                if (!archivalState.addedOrdinary.delete(session.id)) archivalState.removedOrdinary.add(session.id);
                                archivalState.archivedSet.add(session.id);
                                archivalState.dirty = true;
                                if (isActiveOwner) {
                                    needsSessionListIndexRebuild = true;
                                    didAnyImmediateWarmCacheRelevantRenderableChange = true;
                                } else {
                                    inactiveOwnerServerIdsNeedingIndexRebuild.add(ownerServerId);
                                }
                            } else if (mergedRenderable.archivedAt == null && archivalState.archivedSet.delete(session.id)) {
                                if (!archivalState.removedOrdinary.delete(session.id)) archivalState.addedOrdinary.add(session.id);
                                archivalState.ordinarySet.add(session.id);
                                archivalState.dirty = true;
                                if (isActiveOwner) {
                                    needsSessionListIndexRebuild = true;
                                    didAnyImmediateWarmCacheRelevantRenderableChange = true;
                                } else {
                                    inactiveOwnerServerIdsNeedingIndexRebuild.add(ownerServerId);
                                }
                            }
                        }
                    }
                }

                if (
                    !needsSessionListIndexRebuild
                    && activeServerId
                    && ownerServerId
                    && areServerProfileIdentifiersEquivalent(ownerServerId, activeServerId)
                ) {
                    if (renderableChangeImpact.needsSessionListIndexRebuild) {
                        needsSessionListIndexRebuild = true;
                    }
                }

                if (!needsProjectManagerUpdate) {
                    if (renderableChangeImpact.needsProjectManagerUpdate) {
                        needsProjectManagerUpdate = true;
                    }
                }

                if (!needsReachablePeerReevaluation) {
                    if (renderableChangeImpact.needsReachablePeerReevaluation) {
                        needsReachablePeerReevaluation = true;
                    }
                }
            });
            if (archivalMembershipByServerId.size > 0) {
                for (const [ownerServerId, archivalState] of archivalMembershipByServerId) {
                    if (!archivalState.dirty) continue;
                    mergedOrdinaryMembershipByServerId = {
                        ...mergedOrdinaryMembershipByServerId,
                        [ownerServerId]: Array.from(archivalState.ordinarySet),
                    };
                    mergedArchivedMembershipByServerId = {
                        ...mergedArchivedMembershipByServerId,
                        [ownerServerId]: Array.from(archivalState.archivedSet),
                    };
                    if (archivalState.addedOrdinary.size > 0 || archivalState.removedOrdinary.size > 0) {
                        ordinaryMembershipChanges.push({
                            serverId: ownerServerId,
                            addedSessionIds: Array.from(archivalState.addedOrdinary),
                            removedSessionIds: Array.from(archivalState.removedOrdinary),
                        });
                    }
                }
            }
                },
            );

            if (needsReachablePeerReevaluation && (!needsSessionListIndexRebuild || !needsProjectManagerUpdate)) {
                measureSessionApplyPhase(
                    'sync.store.sessions.apply.reachablePeers',
                    () => ({ renderables: Object.keys(mergedRenderables).length }),
                    () => {
                        didReachablePeerReevaluation = true;
                        const nextReachableRenderables = applyReachableTargetsToSessionListRenderables({
                            sessions: mergedRenderables,
                            sessionRecords: mergedSessions,
                            changedSessionIds: new Set([...hydratedSessionIds, ...changedRenderableSessionIds]),
                            machineRecords: state.machines,
                            getProjectForSession: state.getProjectForSession,
                        });

                        if (nextReachableRenderables === mergedRenderables) return;

                        for (const sessionId in nextReachableRenderables) {
                            const nextRenderable = nextReachableRenderables[sessionId];
                            if (!nextRenderable || nextRenderable === mergedRenderables[sessionId]) continue;
                            const previousRenderable = activeRows[sessionId];
                            const renderableChangeImpact = resolveSessionListRenderableChangeImpact(previousRenderable, nextRenderable, {
                                sessionListIndexSettings,
                            });
                            if (nextRenderable !== previousRenderable) {
                                changedRenderableCount += 1;
                                changedRenderableSessionIds.add(sessionId);
                                if (renderableChangeImpact.needsSessionListIndexRebuild) {
                                    listViewFieldChangeCount += 1;
                                }
                                if (renderableChangeImpact.didWarmCacheRelevantRenderableChange) {
                                    if (
                                        !renderableChangeImpact.needsSessionListIndexRebuild
                                        && renderableChangeImpact.isWarmCacheProgressOnlyChange
                                    ) {
                                        didAnyDeferredWarmCacheRelevantRenderableChange = true;
                                    } else {
                                        didAnyImmediateWarmCacheRelevantRenderableChange = true;
                                    }
                                }
                            }

                            if (
                                !needsSessionListIndexRebuild
                                && renderableChangeImpact.needsSessionListIndexRebuild
                            ) {
                                needsSessionListIndexRebuild = true;
                            }

                            if (
                                !needsProjectManagerUpdate
                                && renderableChangeImpact.needsProjectManagerUpdate
                            ) {
                                needsProjectManagerUpdate = true;
                            }
                        }
                        mergedRenderables = nextReachableRenderables;
                    },
                );
            }

            // Process AgentState updates for sessions that already have messages loaded
            let updatedSessionMessages = state.sessionMessages;
            let didToolMessagesChange = false;
            let updatedSessionUserMessageHistory = state.sessionUserMessageHistory;

            measureSessionApplyPhase(
                'sync.store.sessions.apply.messageReconcile',
                () => ({ sessions: sessions.length }),
                () => {
            sessions.forEach(session => {
                const newSession = mergedSessions[session.id];

                // Session message cache can outlive a page reload and keep locally synthesized
                // "Request interrupted" placeholders even when the backend request is still live.
                // Reconcile loaded transcript state from AgentState on every snapshot so the cache
                // stays aligned even when agentStateVersion is unchanged across reload.
                const existingSessionMessages = updatedSessionMessages[session.id];
                if (existingSessionMessages && newSession.agentState) {
                    const mainHistoryStartLoaded = state.sessionMessagesHistoryStartLoaded?.[session.id] === true;
                    const requestCoverage = readSessionRequestCoverage(newSession);
                    const lastReconciled = lastReconciledAgentStateByMessages.get(existingSessionMessages);
                    if (
                        lastReconciled
                        && lastReconciled.agentState === newSession.agentState
                        && lastReconciled.mainHistoryStartLoaded === mainHistoryStartLoaded
                        && lastReconciled.reducerLatestUsage === existingSessionMessages.reducerState?.latestUsage
                        && lastReconciled.sessionLatestUsage === mergedSessions[session.id]?.latestUsage
                        && areSessionValuesDeepEqual(lastReconciled.requestCoverage, requestCoverage)
                    ) {
                        return;
                    }
                    const updated = applyAgentStateUpdateToSessionMessages({
                        existing: existingSessionMessages,
                        agentState: newSession.agentState,
                        requestCoverage,
                        mainHistoryStartLoaded,
                    });
                    if (updated.messageChanges.length > 0) messageChanges.set(session.id, updated.messageChanges);
                    didToolMessagesChange ||= hasSessionMessageToolChanges(updated.messageChanges);
                    updatedSessionUserMessageHistory = applySessionUserMessageHistory(
                        updatedSessionUserMessageHistory, session.id, updated.sessionMessages, updated.messageChanges, session.ownerAccountId,
                    );
                    let nextSessionMessagesEntry = existingSessionMessages;
                    if (updated.sessionMessages !== existingSessionMessages) {
                        reconciledSessionMessageCount += 1;
                        if (updatedSessionMessages === state.sessionMessages) {
                            updatedSessionMessages = { ...state.sessionMessages };
                        }
                        nextSessionMessagesEntry = {
                            ...updated.sessionMessages,
                            isLoaded: existingSessionMessages.isLoaded,
                        };
                        updatedSessionMessages[session.id] = nextSessionMessagesEntry;
                    }
                    // Guard usage/todos writes with value equality so snapshot
                    // reconciles do not churn the Session identity (and every
                    // useSession subscriber) with value-identical copies.
                    if (
                        updated.sessionLatestUsage !== undefined
                        && !areSessionValuesDeepEqual(mergedSessions[session.id]?.latestUsage ?? null, updated.sessionLatestUsage)
                    ) {
                        if (mergedSessions === state.sessions) {
                            mergedSessions = { ...state.sessions };
                        }
                        mergedSessions[session.id] = {
                            ...mergedSessions[session.id],
                            latestUsage: updated.sessionLatestUsage,
                        };
                        hydratedSessionIds.add(session.id);
                    }
                    lastReconciledAgentStateByMessages.set(nextSessionMessagesEntry, {
                        agentState: newSession.agentState,
                        requestCoverage,
                        mainHistoryStartLoaded,
                        reducerLatestUsage: nextSessionMessagesEntry.reducerState?.latestUsage,
                        sessionLatestUsage: mergedSessions[session.id]?.latestUsage,
                    });
                }
            });

            if (updatedSessionMessages !== state.sessionMessages) {
                sessions.forEach(session => {
                    const currentRenderable = mergedRenderables[session.id];
                    if (!currentRenderable) {
                        return;
                    }

                    const reconciledTranscriptAggregate = readReusableRenderableAggregate(
                        updatedSessionMessages[session.id],
                        mergedSessions[session.id]!,
                    );
                    const nextRenderableBase = buildSessionListRenderableFromSession(
                        mergedSessions[session.id]!,
                        currentRenderable,
                        reconciledTranscriptAggregate
                            ? undefined
                            : readLoadedStoredSessionMessagesForRenderable(updatedSessionMessages[session.id]),
                        reconciledTranscriptAggregate,
                    );
                    const nextRenderable = preserveSessionListRenderableTransientState(currentRenderable, nextRenderableBase, {
                        preserveResumingAt: false,
                    });
                    const mergedRenderable = areSessionListRenderablesEqual(currentRenderable, nextRenderable)
                        ? currentRenderable
                        : retainDeep(currentRenderable, nextRenderable);
                    const renderableChangeImpact = resolveSessionListRenderableChangeImpact(currentRenderable, mergedRenderable, {
                        sessionListIndexSettings,
                    });

                    if (mergedRenderable !== currentRenderable) {
                        changedRenderableCount += 1;
                        changedRenderableSessionIds.add(session.id);
                        if (renderableChangeImpact.needsSessionListIndexRebuild) {
                            listViewFieldChangeCount += 1;
                        }
                        if (renderableChangeImpact.didWarmCacheRelevantRenderableChange) {
                            if (
                                !renderableChangeImpact.needsSessionListIndexRebuild
                                && renderableChangeImpact.isWarmCacheProgressOnlyChange
                            ) {
                                didAnyDeferredWarmCacheRelevantRenderableChange = true;
                            } else {
                                didAnyImmediateWarmCacheRelevantRenderableChange = true;
                            }
                        }
                        if (mergedRenderables === activeRows) {
                            mergedRenderables = { ...activeRows };
                        }
                        mergedRenderables[session.id] = mergedRenderable;
                    }

                    if (!needsSessionListIndexRebuild && renderableChangeImpact.needsSessionListIndexRebuild) {
                        needsSessionListIndexRebuild = true;
                    }

                    if (!needsProjectManagerUpdate && renderableChangeImpact.needsProjectManagerUpdate) {
                        needsProjectManagerUpdate = true;
                    }
                });
            }
                },
            );

            // The reachable-peer and transcript reconcile passes write the active Home's rows into
            // `mergedRenderables`; publish them (a no-op when the merge pass already published this object).
            if (activeServerId && mergedRenderables !== activeRows) {
                mergedRowsByServerId = publishSessionListHomeValue(mergedRowsByServerId, activeServerId, mergedRenderables);
            }

            syncPerformanceTelemetry.count('sync.store.sessions.apply.merge.outcome', {
                sessions: sessions.length,
                changedSessions: changedSessionCount,
                changedRenderables: changedRenderableCount,
                reconciledSessionMessages: reconciledSessionMessageCount,
                indexRebuild: needsSessionListIndexRebuild ? 1 : 0,
                listViewFieldChanges: listViewFieldChangeCount,
                projectManagerUpdate: needsProjectManagerUpdate ? 1 : 0,
                reachablePeerReevaluation: needsReachablePeerReevaluation ? 1 : 0,
                warmCacheRelevant: (didAnyImmediateWarmCacheRelevantRenderableChange || didAnyDeferredWarmCacheRelevantRenderableChange) ? 1 : 0,
            });

            let mergedSessionListIndexByServerId = state.sessionListIndexByServerId;
            for (const serverId of inactiveOwnerServerIdsNeedingIndexRebuild) {
                const ordinaryRows = readOrdinarySessionListRowsForServer({
                    sessionListRowsByServerId: mergedRowsByServerId,
                    ordinarySessionListMembershipByServerId: mergedOrdinaryMembershipByServerId,
                }, serverId);
                const previousIndexKey = resolveSessionListHomeKey(mergedSessionListIndexByServerId, serverId);
                const previousIndex = previousIndexKey ? mergedSessionListIndexByServerId[previousIndexKey] ?? null : null;
                const nextIndex = buildSessionListIndexWithServerScope({
                    sessions: ordinaryRows,
                    machines: resolveSessionListMachineDisplaysForServer(state, serverId),
                    layoutV1: sessionListIndexSettings.layoutV1,
                    previousIndex,
                    serverScope: {
                        serverId,
                        serverName: resolveHomeListDisplayLabel(getServerProfileById(serverId), serverId),
                    },
                });
                if (nextIndex === previousIndex) continue;
                mergedSessionListIndexByServerId = publishSessionListHomeValue(mergedSessionListIndexByServerId, serverId, nextIndex);
            }

            const nextStateBase = {
                ...state,
                sessions: mergedSessions,
                ...reconcileActiveSessionMachines(state, mergedSessions, hydratedSessionIds),
                projectAuthoringSessions,
                sessionListRowsByServerId: mergedRowsByServerId,
                ordinarySessionListMembershipByServerId: mergedOrdinaryMembershipByServerId,
                archivedSessionListMembershipByServerId: mergedArchivedMembershipByServerId,
                sessionListIndexByServerId: mergedSessionListIndexByServerId,
                deletedSessionIds,
                sessionMessages: updatedSessionMessages,
                sessionMessageToolVersion: state.sessionMessageToolVersion + (didToolMessagesChange ? 1 : 0),
                sessionUserMessageHistory: updatedSessionUserMessageHistory,
            };

            const needsActiveProjectionRepair = !needsSessionListIndexRebuild
                && doesActiveSessionListProjectionNeedRepair(nextStateBase, { state, changedSessionIds: changedRenderableSessionIds });
            if (needsActiveProjectionRepair) {
                needsSessionListIndexRebuild = true;
            }

            if (
                mergedSessions === state.sessions
                && mergedRowsByServerId === state.sessionListRowsByServerId
                && mergedSessionListIndexByServerId === state.sessionListIndexByServerId
                && updatedSessionMessages === state.sessionMessages
                && updatedSessionUserMessageHistory === state.sessionUserMessageHistory
                && deletedSessionIds === state.deletedSessionIds
                && !needsSessionListIndexRebuild
                && !needsProjectManagerUpdate
            ) {
                syncPerformanceTelemetry.count('sync.store.sessions.apply.noop', {
                    sessions: sessions.length,
                });
                return state;
            }

            if (needsProjectManagerUpdate) {
                measureSessionApplyPhase(
                    'sync.store.sessions.apply.projectManager',
                    () => ({ sessions: Object.keys(mergedSessions).length }),
                    () => {
                        const machineMetadataMap = new Map<string, any>();
                        Object.values(state.machines).forEach(machine => {
                            if (machine.metadata) {
                                machineMetadataMap.set(machine.id, machine.metadata);
                            }
                        });
                        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
                        projectManager.updateSessions(Object.values(mergedSessions), machineMetadataMap, activeServerId);
                    },
                );
            }

            syncPerformanceTelemetry.count('sync.store.sessions.apply.changed', {
                sessions: sessions.length,
                changedSessions: changedSessionCount,
                changedRenderables: changedRenderableCount,
                reconciledSessionMessages: reconciledSessionMessageCount,
                indexRebuild: needsSessionListIndexRebuild ? 1 : 0,
                listViewFieldChanges: listViewFieldChangeCount,
                projectManagerUpdate: needsProjectManagerUpdate ? 1 : 0,
                reachablePeerReevaluation: didReachablePeerReevaluation ? 1 : 0,
            });

            return finalizeSessionListIndexUpdate(
                state,
                nextStateBase,
                needsSessionListIndexRebuild,
                didAnyImmediateWarmCacheRelevantRenderableChange,
                didAnyDeferredWarmCacheRelevantRenderableChange,
                undefined,
                sessionListWarmCache,
                {
                    changedSessionIds: Array.from(changedRenderableSessionIds),
                    removedSessionIds: [],
                    hydratedSessionIds: Array.from(hydratedSessionIds),
                    ordinaryMembershipChanges: ordinaryMembershipDeltaComplete ? ordinaryMembershipChanges : undefined,
                },
            );
            });
            for (const [sessionId, changes] of messageChanges) publishSessionMessageChanges(sessionId, changes);
            },
        ),
        applyServerScopedSessionListRows: (serverIdRaw, sessions, options) => {
            // A paged reader advances only over its own accepted publications, never over
            // concurrent writes made by store subscribers while this publication completes.
            const publishedRows: Record<string, SessionListRenderableSession> | undefined = options.baseline ? {} : undefined;
            let publishedFullPublicationBaseline: Readonly<Record<string, number | undefined>> | undefined;
            set((state) => {
                const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
                const serverId = resolveServerProfileScopeIdForIdentifier(serverIdRaw.trim());
                if (!serverId) return state;
                const previousRowsByServerId = state.sessionListRowsByServerId ?? {};
                const previousRowsKey = resolveSessionListHomeKey(previousRowsByServerId, serverId);
                const previousRows = previousRowsKey ? previousRowsByServerId[previousRowsKey] : {};
                const previousOrdinaryKey = resolveSessionListHomeKey(state.ordinarySessionListMembershipByServerId, serverId);
                const previousArchivedKey = resolveSessionListHomeKey(state.archivedSessionListMembershipByServerId, serverId);
                const previousIndexKey = resolveSessionListHomeKey(state.sessionListIndexByServerId, serverId);
                const previousIndex = previousIndexKey ? state.sessionListIndexByServerId[previousIndexKey] : undefined;
                const hasScopeAliases = [previousRowsByServerId, state.ordinarySessionListMembershipByServerId,
                    state.archivedSessionListMembershipByServerId, state.sessionListIndexByServerId].some(values =>
                    Object.keys(values).some(key => key !== serverId && areServerProfileIdentifiersEquivalent(key, serverId)));
                let nextRows = previousRows as Record<string, SessionListRenderableSession>;
                const changedSessionIds: string[] = [];
                const changedRows: Array<Readonly<{
                    previous: SessionListRenderableSession | undefined;
                    next: SessionListRenderableSession;
                }>> = [];
                let staleMetadataPreservedCount = 0;
                let stalePendingFlagsPreservedCount = 0;
                for (const incoming of sessions) {
                    const previous = nextRows[incoming.id];
                    let candidate = incoming.serverId === serverId ? incoming : { ...incoming, serverId };
                    const changedSinceBaseline = options.baseline
                        && didSessionListRowChangeSinceBaseline(serverId, incoming.id, previousRows, options.baseline);
                    if (changedSinceBaseline) {
                        const admission = previous?.[SESSION_LIST_DOCUMENT_ADMISSION];
                        const incomingAdmission = incoming[SESSION_LIST_DOCUMENT_ADMISSION];
                        if (!previous || !admission || !areSessionListDocumentAdmissionsEqual(admission, incomingAdmission)) {
                            continue;
                        }
                        // A concurrent compact publication wins for membership and runtime facts,
                        // while the matching admitted document can complete its unopened row.
                        const owner = incoming[SESSION_OWNER_METADATA_PROJECTION];
                        const completesMetadata = admission.metadataLayoutVersion === 0
                            ? previous.metadata == null
                                && admission.observedMetadataVersion === incoming.metadataVersion
                                && (admission.observedMetadataLayoutVersion ?? admission.metadataLayoutVersion) === admission.metadataLayoutVersion
                                && hasCurrentSessionListDisplayMetadata(incoming)
                            : owner?.ownerMetadataView
                                && !previous[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadataView
                                && admission.observedMetadataVersion === owner.admittedMetadataVersion;
                        if (!completesMetadata) continue;
                        candidate = applySessionListRenderablePatch(previous, {
                            metadata: incoming.metadata,
                            metadataVersion: incoming.metadataVersion,
                            metadataUnavailable: incoming.metadataUnavailable,
                            encryptedContentAvailability: incoming.encryptedContentAvailability,
                            agentActivityHeadline: incoming.agentActivityHeadline,
                            previousOwnWorkEndedAtMs: incoming.previousOwnWorkEndedAtMs,
                            [SESSION_OWNER_METADATA_PROJECTION]: owner,
                            [SESSION_LIST_DOCUMENT_ADMISSION]: admitOpenedSessionListDisplayMetadata(admission, incoming),
                        });
                    }
                    const withStaleFields = preserveSessionListRenderableStaleFields(previous, candidate);
                    let next = preserveSessionListRenderableTransientState(previous, withStaleFields);
                    next = resolveSessionRuntimePublication(previous, next, candidate);
                    if (didPreserveRenderableMetadata(previous, candidate, next)) staleMetadataPreservedCount += 1;
                    if (didPreserveRenderablePendingFlags(previous, candidate, next)) stalePendingFlagsPreservedCount += 1;
                    if (areSessionPublicationFactsEqual(previous, next)) {
                        if (publishedRows && previous && !changedSinceBaseline) publishedRows[incoming.id] = previous;
                        continue;
                    }
                    next = retainDeep(previous, next);
                    if (publishedRows && !changedSinceBaseline) publishedRows[incoming.id] = next;
                    if (nextRows === previousRows) nextRows = { ...previousRows };
                    nextRows[incoming.id] = next;
                    changedSessionIds.push(incoming.id);
                    changedRows.push({ previous, next });
                }
                if (publishedRows) {
                    // A retained heartbeat can advance this witness without changing the row.
                    // Capture it before set notifies subscribers, which may publish newer facts.
                    publishedFullPublicationBaseline = captureSessionFullPublicationBaseline(serverId, Object.keys(publishedRows));
                }

                const previousOrdinaryMembershipValue = previousOrdinaryKey ? state.ordinarySessionListMembershipByServerId[previousOrdinaryKey] : undefined;
                const previousOrdinaryMembership = previousOrdinaryMembershipValue ?? [];
                const previousArchivedMembershipValue = previousArchivedKey ? state.archivedSessionListMembershipByServerId[previousArchivedKey] : undefined;
                const previousArchivedMembership = previousArchivedMembershipValue ?? [];
                const incomingOrdinaryIds = sessions
                    .filter((session) => session.archivedAt == null)
                    .map((session) => session.id);
                const incomingArchivedIds = sessions
                    .filter((session) => session.archivedAt != null)
                    .map((session) => session.id);
                let nextOrdinaryMembership = previousOrdinaryMembership;
                let nextArchivedMembership = previousArchivedMembership;
                if (options.source === 'archived') {
                    const candidateArchivedMembership = options.mode === 'replace'
                        ? incomingArchivedIds
                        : [...new Set([...previousArchivedMembership, ...incomingArchivedIds])];
                    nextArchivedMembership = previousArchivedMembershipValue !== undefined
                        && areStringArraysEqual(previousArchivedMembership, candidateArchivedMembership)
                        ? previousArchivedMembership
                        : candidateArchivedMembership;
                    const incomingArchivedSet = new Set(incomingArchivedIds);
                    const candidateOrdinaryMembership = previousOrdinaryMembership.filter(
                        (sessionId) => !incomingArchivedSet.has(sessionId),
                    );
                    nextOrdinaryMembership = areStringArraysEqual(previousOrdinaryMembership, candidateOrdinaryMembership)
                        ? previousOrdinaryMembership
                        : candidateOrdinaryMembership;
                } else if (options.source === 'ordinary') {
                    const candidateOrdinaryMembership = options.mode === 'replace'
                        ? incomingOrdinaryIds
                        : [...new Set([...previousOrdinaryMembership, ...incomingOrdinaryIds])];
                    nextOrdinaryMembership = previousOrdinaryMembershipValue !== undefined
                        && areStringArraysEqual(previousOrdinaryMembership, candidateOrdinaryMembership)
                        ? previousOrdinaryMembership
                        : candidateOrdinaryMembership;
                    const incomingOrdinarySet = new Set(incomingOrdinaryIds);
                    const candidateArchivedMembership = previousArchivedMembership.filter(
                        (sessionId) => !incomingOrdinarySet.has(sessionId),
                    );
                    nextArchivedMembership = areStringArraysEqual(previousArchivedMembership, candidateArchivedMembership)
                        ? previousArchivedMembership
                        : candidateArchivedMembership;
                }

                const membershipUnchanged = nextOrdinaryMembership === previousOrdinaryMembership;
                let previousOrdinaryMembershipSet: Set<string> | null = null;
                let nextOrdinaryMembershipSet: Set<string> | null = null;
                let addedOrdinarySessionIds: string[];
                let removedOrdinarySessionIds: string[];
                let publishedChangedSessionIds: string[];
                if (membershipUnchanged) {
                    addedOrdinarySessionIds = [];
                    removedOrdinarySessionIds = [];
                    publishedChangedSessionIds = changedSessionIds.length > 1
                        ? [...new Set(changedSessionIds)]
                        : changedSessionIds;
                } else {
                    previousOrdinaryMembershipSet = new Set(previousOrdinaryMembership);
                    nextOrdinaryMembershipSet = new Set(nextOrdinaryMembership);
                    addedOrdinarySessionIds = nextOrdinaryMembership.filter(
                        (sessionId) => !previousOrdinaryMembershipSet!.has(sessionId),
                    );
                    removedOrdinarySessionIds = previousOrdinaryMembership.filter(
                        (sessionId) => !nextOrdinaryMembershipSet!.has(sessionId),
                    );
                    publishedChangedSessionIds = [...new Set([
                        ...changedSessionIds,
                        ...addedOrdinarySessionIds,
                    ])];
                }
                const settings = resolveSessionListIndexRebuildSettings(state.settings);
                let listViewFieldChangeCount = addedOrdinarySessionIds.length + removedOrdinarySessionIds.length;
                let didAnyImmediateWarmCacheRelevantRenderableChange = addedOrdinarySessionIds.length > 0
                    || removedOrdinarySessionIds.length > 0;
                let didAnyDeferredWarmCacheRelevantRenderableChange = false;
                let needsOrdinaryIndexRebuild = !membershipUnchanged
                    || (previousIndex != null && previousIndexKey !== serverId);
                if (changedRows.length > 0) {
                    const unchangedMembershipSet = membershipUnchanged && changedRows.length > 2
                        ? new Set(nextOrdinaryMembership)
                        : null;
                    for (const { previous, next } of changedRows) {
                        if (membershipUnchanged) {
                            if (unchangedMembershipSet
                                ? !unchangedMembershipSet.has(next.id)
                                : !nextOrdinaryMembership.includes(next.id)) continue;
                        } else if (!previousOrdinaryMembershipSet!.has(next.id) && !nextOrdinaryMembershipSet!.has(next.id)) {
                            continue;
                        }
                        const impact = resolveSessionListRenderableChangeImpact(previous, next, {
                            sessionListIndexSettings: settings,
                        });
                        if (impact.needsSessionListIndexRebuild) {
                            needsOrdinaryIndexRebuild = true;
                            listViewFieldChangeCount += 1;
                        }
                        if (impact.didWarmCacheRelevantRenderableChange) {
                            if (!impact.needsSessionListIndexRebuild && impact.isWarmCacheProgressOnlyChange) {
                                didAnyDeferredWarmCacheRelevantRenderableChange = true;
                            } else {
                                didAnyImmediateWarmCacheRelevantRenderableChange = true;
                            }
                        }
                    }
                }
                if (
                    state.sessionListIndexByServerId[serverId] == null
                    // An ad-hoc row-only read owns no corpus, so it must not bootstrap the ordinary
                    // index either: a Voice or Action command would otherwise publish a list the
                    // mounted pagination owner has not established (Lane 07.2 §6, L07-I35).
                    && options.source !== 'rowOnly'
                    && (options.source === 'ordinary' || nextOrdinaryMembership.length > 0)
                ) {
                    needsOrdinaryIndexRebuild = true;
                }

                const eventKind = options.source === 'query'
                    ? 'query'
                    : options.mode === 'replace' ? 'replace' : 'merge';
                const eventName = `sync.store.sessions.renderables.${eventKind}`;
                const didMembershipChange = nextOrdinaryMembership !== previousOrdinaryMembership
                    || nextArchivedMembership !== previousArchivedMembership;
                if (nextRows === previousRows && !didMembershipChange && !needsOrdinaryIndexRebuild && !hasScopeAliases) {
                    syncPerformanceTelemetry.countLazy(eventName, () => ({
                        incoming: sessions.length,
                        previous: Object.keys(previousRows).length,
                        changed: 0,
                        removed: 0,
                        noop: 1,
                        indexRebuild: 0,
                        listRebuild: 0,
                        projectionRepair: 0,
                        listViewFieldChanges: 0,
                        staleMetadataPreserved: staleMetadataPreservedCount,
                        stalePendingFlagsPreserved: stalePendingFlagsPreservedCount,
                        warmCacheRelevant: 0,
                    }));
                    return state;
                }

                const buildOrdinaryIndex = () => {
                    const ordinaryRows: Record<string, SessionListRenderableSession> = {};
                    for (const sessionId of nextOrdinaryMembership) {
                        const row = nextRows[sessionId];
                        if (row) ordinaryRows[sessionId] = row;
                    }
                    return buildSessionListIndexWithServerScope({
                        sessions: ordinaryRows,
                        machines: resolveSessionListMachineDisplaysForServer(state, serverId),
                        layoutV1: settings.layoutV1,
                        previousIndex: previousIndex ?? null,
                        serverScope: {
                            serverId,
                            serverName: resolveHomeListDisplayLabel(getServerProfileById(serverId), serverId),
                        },
                    });
                };
                const nextRowsByServerId = publishSessionListHomeValue(previousRowsByServerId, serverId, nextRows);
                const nextIndex = needsOrdinaryIndexRebuild
                    ? measureSessionApplyPhase(
                        `${eventName}.indexRebuild`,
                        () => ({
                            renderables: nextOrdinaryMembership.length,
                            incoming: sessions.length,
                            changed: changedSessionIds.length,
                            removed: removedOrdinarySessionIds.length,
                            listViewFieldChanges: listViewFieldChangeCount,
                        }),
                        buildOrdinaryIndex,
                    )
                    : previousIndex;
                // Live updates carry no read state and rebuild the row from the full Session, so an
                // accepted row hands its viewer facts to the full Session unless that one saw more.
                let nextSessions = state.sessions;
                for (const { next } of changedRows) {
                    const session = state.sessions[next.id];
                    if (!session || !next.viewer || next.seq < session.seq
                        || !areServerProfileIdentifiersEquivalent(session.serverId, serverId)) continue;
                    const viewer = retainDeep(session.viewer, reconcileSessionViewerRequestCounts(session.viewer, next.viewer));
                    if (viewer === session.viewer) continue;
                    if (nextSessions === state.sessions) nextSessions = { ...state.sessions };
                    nextSessions[next.id] = { ...session, viewer };
                }
                const nextStateBase = {
                    ...state,
                    sessions: nextSessions,
                    sessionListRowsByServerId: nextRowsByServerId,
                    ordinarySessionListMembershipByServerId: publishSessionListHomeValue(
                        state.ordinarySessionListMembershipByServerId, serverId,
                        previousOrdinaryMembershipValue !== undefined || nextOrdinaryMembership !== previousOrdinaryMembership
                            ? nextOrdinaryMembership : undefined,
                    ),
                    archivedSessionListMembershipByServerId: publishSessionListHomeValue(
                        state.archivedSessionListMembershipByServerId, serverId,
                        previousArchivedMembershipValue !== undefined || nextArchivedMembership !== previousArchivedMembership
                            ? nextArchivedMembership : undefined,
                    ),
                    sessionListIndexByServerId: publishSessionListHomeValue(state.sessionListIndexByServerId, serverId, nextIndex),
                };

                syncPerformanceTelemetry.countLazy(eventName, () => ({
                    incoming: sessions.length,
                    previous: Object.keys(previousRows).length,
                    changed: changedSessionIds.length,
                    removed: removedOrdinarySessionIds.length,
                    noop: 0,
                    indexRebuild: needsOrdinaryIndexRebuild ? 1 : 0,
                    listRebuild: needsOrdinaryIndexRebuild ? 1 : 0,
                    projectionRepair: 0,
                    listViewFieldChanges: listViewFieldChangeCount,
                    staleMetadataPreserved: staleMetadataPreservedCount,
                    stalePendingFlagsPreserved: stalePendingFlagsPreservedCount,
                    warmCacheRelevant: (didAnyImmediateWarmCacheRelevantRenderableChange || didAnyDeferredWarmCacheRelevantRenderableChange) ? 1 : 0,
                }));

                const isActiveServer = Boolean(activeServerId) && serverId === activeServerId;
                const shouldPublishDelta = publishedChangedSessionIds.length > 0
                    || removedOrdinarySessionIds.length > 0
                    || needsOrdinaryIndexRebuild;
                return finalizeSessionListRenderablePublication(
                    state,
                    nextStateBase,
                    needsOrdinaryIndexRebuild,
                    isActiveServer && didAnyImmediateWarmCacheRelevantRenderableChange,
                    isActiveServer && didAnyDeferredWarmCacheRelevantRenderableChange,
                    {
                        warmCacheEventName: `${eventName}.warmCache`,
                        fields: () => ({
                            incoming: sessions.length,
                            changed: changedSessionIds.length,
                            removed: removedOrdinarySessionIds.length,
                            listViewFieldChanges: listViewFieldChangeCount,
                        }),
                    },
                    {
                        saveImmediately: saveWarmSessionCacheImmediately,
                        scheduleDeferredSave: scheduleWarmSessionCacheSave,
                    },
                    shouldPublishDelta ? {
                        changedSessionIds: publishedChangedSessionIds,
                        removedSessionIds: removedOrdinarySessionIds,
                        ordinaryMembershipChanges: hasScopeAliases ? undefined : [{ serverId,
                            addedSessionIds: addedOrdinarySessionIds, removedSessionIds: removedOrdinarySessionIds }],
                    } : undefined,
                );
            });
            return publishedRows && publishedFullPublicationBaseline
                ? { rows: publishedRows, fullPublicationBaseline: publishedFullPublicationBaseline }
                : undefined;
        },
        applyServerScopedSessionListRowPatches: (serverIdRaw, patches) => set((state) => {
            const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
            const trimmedServerId = serverIdRaw.trim();
            // A pending request may have captured the profile's pre-discovery id.
            // Patch the existing equivalent corpus and its membership together.
            const serverId = resolveSessionListHomeKey(state.sessionListRowsByServerId, trimmedServerId)
                ?? (activeServerId && areServerProfileIdentifiersEquivalent(trimmedServerId, activeServerId)
                    ? activeServerId : trimmedServerId);
            if (!serverId || patches.length === 0) return state;
            const previousRowsByServerId = state.sessionListRowsByServerId ?? {};
            const previousRows = previousRowsByServerId[serverId] ?? {};
            const ordinaryMembership = state.ordinarySessionListMembershipByServerId?.[serverId] ?? [];
            const archivedMembership = state.archivedSessionListMembershipByServerId?.[serverId] ?? [];
            let ordinaryMembershipSet: Set<string> | null = null;
            let archivedMembershipSet: Set<string> | null = null;
            const getOrdinaryMembershipSet = () => (ordinaryMembershipSet ??= new Set(ordinaryMembership));
            const getArchivedMembershipSet = () => (archivedMembershipSet ??= new Set(archivedMembership));
            let nextOrdinaryMembership = ordinaryMembership;
            let nextArchivedMembership = archivedMembership;
            let didArchivalMembershipChange = false;
            const settings = resolveSessionListIndexRebuildSettings(state.settings);
            let needsOrdinaryIndexRebuild = state.sessionListIndexByServerId[serverId] == null
                && ordinaryMembership.length > 0;
            let nextRows = previousRows as Record<string, SessionListRenderableSession>;
            let didAnyWarmCacheRelevantRenderableChange = false;
            let changedCount = 0;
            const changedSessionIds: string[] = [];
            const addedOrdinarySessionIds = new Set<string>();
            const removedOrdinarySessionIds = new Set<string>();
            const touchedSessionIds = new Set<string>();
            const multiTouchedSessionIds = new Set<string>();
            let missingCount = 0;
            let noopPatchCount = 0;
            let listViewFieldChangeCount = 0;
            for (const { sessionId, patch: operation } of patches) {
                const previous = nextRows[sessionId];
                if (!previous) {
                    missingCount += 1;
                    continue;
                }
                const patch = typeof operation === 'function' ? operation(previous) : operation;
                if (patch === null) continue;
                let next = applySessionListRenderablePatch(
                    previous,
                    patch,
                );
                if (next.serverId !== serverId) next = { ...next, serverId };
                next = resolveSessionRuntimePublication(previous, next, {
                    activeAt: patch.activeAt ?? previous.activeAt,
                    updatedAt: patch.updatedAt ?? previous.updatedAt,
                });
                if (areSessionPublicationFactsEqual(previous, next)) {
                    noopPatchCount += 1;
                    continue;
                }
                next = retainDeep(previous, next);
                if (nextRows === previousRows) nextRows = { ...previousRows };
                nextRows[sessionId] = next;
                if (touchedSessionIds.has(sessionId)) {
                    multiTouchedSessionIds.add(sessionId);
                } else {
                    touchedSessionIds.add(sessionId);
                }
            }
            // Projectors see each preceding admitted row, but only their final
            // state owns publication, membership, index and persistence impact.
            // Single-touched rows already ran equality + retainDeep against previousRows[sessionId] above.
            for (const sessionId of touchedSessionIds) {
                const previous = previousRows[sessionId];
                let next = nextRows[sessionId];
                if (multiTouchedSessionIds.has(sessionId)) {
                    if (areSessionPublicationFactsEqual(previous, next)) {
                        nextRows[sessionId] = previous;
                        continue;
                    }
                    next = retainDeep(previous, next);
                    nextRows[sessionId] = next;
                }
                changedCount += 1;
                changedSessionIds.push(sessionId);
                const didArchivalStateChange = (previous.archivedAt ?? null) !== (next.archivedAt ?? null);
                if (didArchivalStateChange && next.archivedAt != null && getOrdinaryMembershipSet().delete(sessionId)) {
                    if (!addedOrdinarySessionIds.delete(sessionId)) removedOrdinarySessionIds.add(sessionId);
                    getArchivedMembershipSet().add(sessionId);
                    didArchivalMembershipChange = true;
                    needsOrdinaryIndexRebuild = true;
                    didAnyWarmCacheRelevantRenderableChange = true;
                } else if (didArchivalStateChange && next.archivedAt == null && getArchivedMembershipSet().delete(sessionId)) {
                    if (!removedOrdinarySessionIds.delete(sessionId)) addedOrdinarySessionIds.add(sessionId);
                    getOrdinaryMembershipSet().add(sessionId);
                    didArchivalMembershipChange = true;
                    needsOrdinaryIndexRebuild = true;
                    didAnyWarmCacheRelevantRenderableChange = true;
                }
                if (getOrdinaryMembershipSet().has(sessionId)) {
                    const impact = resolveSessionListRenderableChangeImpact(previous, next, {
                        sessionListIndexSettings: settings,
                    });
                    if (impact.needsSessionListIndexRebuild) {
                        needsOrdinaryIndexRebuild = true;
                        listViewFieldChangeCount += 1;
                    }
                    if (impact.didWarmCacheRelevantRenderableChange) {
                        didAnyWarmCacheRelevantRenderableChange = true;
                    }
                }
            }
            if (changedCount === 0) nextRows = previousRows;
            if (didArchivalMembershipChange) {
                nextOrdinaryMembership = Array.from(getOrdinaryMembershipSet());
                nextArchivedMembership = Array.from(getArchivedMembershipSet());
            }
            syncPerformanceTelemetry.count('sync.store.sessions.renderables.patch', {
                patches: patches.length,
                changed: changedCount,
                noopPatches: noopPatchCount,
                missing: missingCount,
                listRebuild: needsOrdinaryIndexRebuild ? 1 : 0,
                listViewFieldChanges: listViewFieldChangeCount,
                warmCacheRelevant: didAnyWarmCacheRelevantRenderableChange ? 1 : 0,
            });
            if (nextRows === previousRows && !needsOrdinaryIndexRebuild) return state;
            const nextRowsByServerId = {
                ...previousRowsByServerId,
                [serverId]: nextRows,
            };
            const nextIndex = needsOrdinaryIndexRebuild
                ? measureSessionApplyPhase(
                    'sync.store.sessions.renderables.patch.indexRebuild',
                    () => ({
                        renderables: nextOrdinaryMembership.length,
                        patches: patches.length,
                        changed: changedCount,
                        missing: missingCount,
                        listViewFieldChanges: listViewFieldChangeCount,
                    }),
                    () => buildSessionListIndexWithServerScope({
                        sessions: pickOrdinarySessionListRows(nextRows, nextOrdinaryMembership),
                        machines: resolveSessionListMachineDisplaysForServer(state, serverId),
                        layoutV1: settings.layoutV1,
                        previousIndex: state.sessionListIndexByServerId[serverId] ?? null,
                        serverScope: {
                            serverId,
                            serverName: resolveHomeListDisplayLabel(getServerProfileById(serverId), serverId),
                        },
                    }),
                )
                : state.sessionListIndexByServerId[serverId];
            const nextStateBase = {
                ...state,
                sessionListRowsByServerId: nextRowsByServerId,
                ...(nextOrdinaryMembership !== ordinaryMembership ? {
                    ordinarySessionListMembershipByServerId: {
                        ...state.ordinarySessionListMembershipByServerId,
                        [serverId]: nextOrdinaryMembership,
                    },
                } : {}),
                ...(nextArchivedMembership !== archivedMembership ? {
                    archivedSessionListMembershipByServerId: {
                        ...state.archivedSessionListMembershipByServerId,
                        [serverId]: nextArchivedMembership,
                    },
                } : {}),
                ...(needsOrdinaryIndexRebuild ? {
                    sessionListIndexByServerId: {
                        ...state.sessionListIndexByServerId,
                        [serverId]: nextIndex,
                    },
                } : {}),
            };
            const isActiveServer = Boolean(activeServerId) && serverId === activeServerId;
            return finalizeSessionListRenderablePublication(
                state,
                nextStateBase,
                needsOrdinaryIndexRebuild,
                false,
                isActiveServer && didAnyWarmCacheRelevantRenderableChange,
                {
                    warmCacheEventName: 'sync.store.sessions.renderables.patch.warmCache',
                    fields: () => ({
                        patches: patches.length,
                        changed: changedCount,
                        missing: missingCount,
                        listViewFieldChanges: listViewFieldChangeCount,
                    }),
                },
                {
                    saveImmediately: saveWarmSessionCacheImmediately,
                    scheduleDeferredSave: scheduleWarmSessionCacheSave,
                },
                changedSessionIds.length > 0 || needsOrdinaryIndexRebuild ? {
                    changedSessionIds,
                    removedSessionIds: [],
                    ordinaryMembershipChanges: [{ serverId, addedSessionIds: [...addedOrdinarySessionIds], removedSessionIds: [...removedOrdinarySessionIds] }],
                } : undefined,
            );
        }),
        reconcileSessionListRowsForServerScope: (serverIdRaw, sessions, baseline, fullPublicationBaseline) => set((state) => {
            const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
            const serverId = resolveServerProfileScopeIdForIdentifier(serverIdRaw.trim());
            if (!serverId) return state;
            const previousRowsByServerId = state.sessionListRowsByServerId;
            const previousRowsKey = resolveSessionListHomeKey(previousRowsByServerId, serverId);
            const previousRows = previousRowsKey ? previousRowsByServerId[previousRowsKey] : {};
            const previousMembershipKey = resolveSessionListHomeKey(state.ordinarySessionListMembershipByServerId, serverId);
            const previousIndexKey = resolveSessionListHomeKey(state.sessionListIndexByServerId, serverId);
            const archivedKey = resolveSessionListHomeKey(state.archivedSessionListMembershipByServerId, serverId);
            const previousMembership = previousMembershipKey ? state.ordinarySessionListMembershipByServerId[previousMembershipKey] ?? [] : [];
            const previousOrdinaryMembership = new Set(previousMembership);
            let changedRows: Record<string, SessionListRenderableSession> | null = null;
            const incomingById = new Map(sessions.map((session) => [session.id, session]));
            const publicationBaseline = { rows: baseline, fullPublicationBaseline };
            const changedSinceBaseline = (sessionId: string) => didSessionListRowChangeSinceBaseline(
                serverId, sessionId, previousRows, publicationBaseline,
            );
            const sessionIds = new Set([
                ...Object.keys(previousRows),
                ...Object.keys(baseline),
                ...incomingById.keys(),
            ]);
            for (const sessionId of sessionIds) {
                const previous = previousRows[sessionId];
                // Active Sync and exact-session hydration publish immutable row
                // objects. A retained full heartbeat records its observation
                // separately; either signal fences the older paged snapshot.
                if (changedSinceBaseline(sessionId)) {
                    continue;
                }
                const incoming = incomingById.get(sessionId);
                if (!incoming) {
                    if (previous && previousOrdinaryMembership.has(sessionId)) {
                        changedRows ??= { ...previousRows };
                        delete changedRows[sessionId];
                    }
                    continue;
                }
                const withStaleFields = preserveSessionListRenderableStaleFields(previous,
                    incoming.serverId === serverId ? incoming : { ...incoming, serverId });
                const next = resolveSessionRuntimePublication(previous,
                    preserveSessionListRenderableTransientState(previous, withStaleFields), incoming);
                const reconciled = previous && areSessionPublicationFactsEqual(previous, next)
                    ? previous
                    : retainDeep(previous, next);
                if (reconciled !== previous) {
                    changedRows ??= { ...previousRows };
                    changedRows[sessionId] = reconciled;
                }
            }
            const nextRows = changedRows ?? previousRows;
            const incomingMembership = sessions.map((session) => session.id).filter((sessionId) => nextRows[sessionId] !== undefined);
            const incomingMembershipSet = new Set(incomingMembership);
            const candidateMembership = [
                ...incomingMembership,
                ...previousMembership.filter((sessionId) => (
                    !incomingMembershipSet.has(sessionId)
                    && changedSinceBaseline(sessionId)
                    && nextRows[sessionId] != null
                )),
            ];
            const nextMembership = areStringArraysEqual(previousMembership, candidateMembership)
                ? previousMembership : candidateMembership;
            const ordinaryRows = pickOrdinarySessionListRows(nextRows, nextMembership);
            const settings = resolveSessionListIndexRebuildSettings(state.settings);
            const nextIndex = buildSessionListIndexWithServerScope({
                sessions: ordinaryRows,
                machines: resolveSessionListMachineDisplaysForServer(state, serverId),
                layoutV1: settings.layoutV1,
                previousIndex: previousIndexKey ? state.sessionListIndexByServerId[previousIndexKey] ?? null : null,
                serverScope: {
                    serverId,
                    serverName: resolveHomeListDisplayLabel(getServerProfileById(serverId), serverId),
                },
            });
            const nextRowsByServerId = publishSessionListHomeValue(previousRowsByServerId, serverId, nextRows);
            const nextMembershipSet = new Set(nextMembership);
            const changedSessionIds = nextMembership.filter((sessionId) => (
                !previousOrdinaryMembership.has(sessionId)
                || !areSessionListRenderablesEqual(previousRows[sessionId], nextRows[sessionId])
            ));
            const removedSessionIds = previousMembership.filter((sessionId) => !nextMembershipSet.has(sessionId));
            const didOrdinaryProjectionChange = changedSessionIds.length > 0 || removedSessionIds.length > 0;
            const nextStateBase = {
                ...state,
                sessionListRowsByServerId: nextRowsByServerId,
                ordinarySessionListMembershipByServerId: publishSessionListHomeValue(state.ordinarySessionListMembershipByServerId, serverId, nextMembership),
                archivedSessionListMembershipByServerId: publishSessionListHomeValue(state.archivedSessionListMembershipByServerId,
                    serverId, archivedKey ? state.archivedSessionListMembershipByServerId[archivedKey] : undefined),
                sessionListIndexByServerId: publishSessionListHomeValue(state.sessionListIndexByServerId, serverId, nextIndex),
            };
            if (nextStateBase.sessionListRowsByServerId === state.sessionListRowsByServerId
                && nextStateBase.ordinarySessionListMembershipByServerId === state.ordinarySessionListMembershipByServerId
                && nextStateBase.archivedSessionListMembershipByServerId === state.archivedSessionListMembershipByServerId
                && nextStateBase.sessionListIndexByServerId === state.sessionListIndexByServerId) return state;
            return finalizeSessionListRenderablePublication(
                state,
                nextStateBase,
                nextIndex !== state.sessionListIndexByServerId[serverId],
                serverId === activeServerId && didOrdinaryProjectionChange,
                false,
                { warmCacheEventName: 'sync.store.sessions.renderables.reconcile.warmCache' },
                {
                    saveImmediately: saveWarmSessionCacheImmediately,
                    scheduleDeferredSave: scheduleWarmSessionCacheSave,
                },
                didOrdinaryProjectionChange ? { changedSessionIds, removedSessionIds,
                    ordinaryMembershipChanges: previousMembershipKey && previousMembershipKey !== serverId ? undefined : [{ serverId,
                        addedSessionIds: changedSessionIds.filter(id => !previousOrdinaryMembership.has(id)), removedSessionIds }] } : undefined,
            );
        }),
        mergeSessionListRowsForServerScope: (serverIdRaw, sessions) => set((state) => {
            const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
            const serverId = resolveServerProfileScopeIdForIdentifier(serverIdRaw.trim());
            if (!serverId || sessions.length === 0) return state;
            const previousRowsByServerId = state.sessionListRowsByServerId;
            const previousRowsKey = resolveSessionListHomeKey(previousRowsByServerId, serverId);
            const previousRows = previousRowsKey ? previousRowsByServerId[previousRowsKey] : {};
            const previousMembershipKey = resolveSessionListHomeKey(state.ordinarySessionListMembershipByServerId, serverId);
            const previousIndexKey = resolveSessionListHomeKey(state.sessionListIndexByServerId, serverId);
            const archivedKey = resolveSessionListHomeKey(state.archivedSessionListMembershipByServerId, serverId);
            let changedRows: Record<string, SessionListRenderableSession> | null = null;
            for (const incoming of sessions) {
                const previous = (changedRows ?? previousRows)[incoming.id];
                const withStaleFields = preserveSessionListRenderableStaleFields(previous,
                    incoming.serverId === serverId ? incoming : { ...incoming, serverId });
                const next = resolveSessionRuntimePublication(previous,
                    preserveSessionListRenderableTransientState(previous, withStaleFields), incoming);
                const reconciled = previous && areSessionPublicationFactsEqual(previous, next)
                    ? previous
                    : retainDeep(previous, next);
                if (reconciled !== previous) {
                    changedRows ??= { ...previousRows };
                    changedRows[incoming.id] = reconciled;
                }
            }
            const nextRows = changedRows ?? previousRows;
            const previousMembership = previousMembershipKey ? state.ordinarySessionListMembershipByServerId[previousMembershipKey] ?? [] : [];
            const previousMembershipSet = new Set(previousMembership);
            const candidateMembership = [...new Set([
                ...previousMembership,
                ...sessions.map((session) => session.id),
            ])];
            const nextMembership = areStringArraysEqual(previousMembership, candidateMembership)
                ? previousMembership : candidateMembership;
            const ordinaryRows = pickOrdinarySessionListRows(nextRows, nextMembership);
            const settings = resolveSessionListIndexRebuildSettings(state.settings);
            const nextIndex = buildSessionListIndexWithServerScope({
                sessions: ordinaryRows,
                machines: resolveSessionListMachineDisplaysForServer(state, serverId),
                layoutV1: settings.layoutV1,
                previousIndex: previousIndexKey ? state.sessionListIndexByServerId[previousIndexKey] ?? null : null,
                serverScope: {
                    serverId,
                    serverName: resolveHomeListDisplayLabel(getServerProfileById(serverId), serverId),
                },
            });
            const nextRowsByServerId = publishSessionListHomeValue(previousRowsByServerId, serverId, nextRows);
            const changedSessionIds = sessions.flatMap((session) => (
                !previousMembershipSet.has(session.id)
                || !areSessionListRenderablesEqual(previousRows[session.id], nextRows[session.id])
                    ? [session.id]
                    : []
            ));
            const didOrdinaryProjectionChange = changedSessionIds.length > 0;
            const nextStateBase = {
                ...state,
                sessionListRowsByServerId: nextRowsByServerId,
                ordinarySessionListMembershipByServerId: publishSessionListHomeValue(state.ordinarySessionListMembershipByServerId, serverId, nextMembership),
                archivedSessionListMembershipByServerId: publishSessionListHomeValue(state.archivedSessionListMembershipByServerId,
                    serverId, archivedKey ? state.archivedSessionListMembershipByServerId[archivedKey] : undefined),
                sessionListIndexByServerId: publishSessionListHomeValue(state.sessionListIndexByServerId, serverId, nextIndex),
            };
            if (nextStateBase.sessionListRowsByServerId === state.sessionListRowsByServerId
                && nextStateBase.ordinarySessionListMembershipByServerId === state.ordinarySessionListMembershipByServerId
                && nextStateBase.archivedSessionListMembershipByServerId === state.archivedSessionListMembershipByServerId
                && nextStateBase.sessionListIndexByServerId === state.sessionListIndexByServerId) return state;
            return finalizeSessionListRenderablePublication(
                state,
                nextStateBase,
                nextIndex !== state.sessionListIndexByServerId[serverId],
                serverId === activeServerId && didOrdinaryProjectionChange,
                false,
                { warmCacheEventName: 'sync.store.sessions.renderables.scopedMerge.warmCache' },
                {
                    saveImmediately: saveWarmSessionCacheImmediately,
                    scheduleDeferredSave: scheduleWarmSessionCacheSave,
                },
                didOrdinaryProjectionChange ? { changedSessionIds, removedSessionIds: [],
                    ordinaryMembershipChanges: previousMembershipKey && previousMembershipKey !== serverId ? undefined : [{ serverId,
                        addedSessionIds: changedSessionIds.filter(id => !previousMembershipSet.has(id)), removedSessionIds: [] }] } : undefined,
            );
        }),
        clearSessionListRowsForServerScope: (serverIdRaw) => {
            const previousQueryMemberships = get().sessionListQueryMembershipByKey;
            clearServerScopedSessionListRows(serverIdRaw);
            const nextQueryMemberships = get().sessionListQueryMembershipByKey;
            saveSessionListQueryMembershipWarmCacheForChange(
                nextQueryMemberships,
                listChangedSessionListQueryMemberships(previousQueryMemberships, nextQueryMemberships),
            );
        },
        commitSessionListQueryMembership: (queryKey, membership) => {
            const previousQueryMemberships = get().sessionListQueryMembershipByKey;
            applySessionListQueryMembershipCommit(queryKey, membership);
            const nextQueryMemberships = get().sessionListQueryMembershipByKey;
            saveSessionListQueryMembershipWarmCacheForChange(
                nextQueryMemberships,
                listChangedSessionListQueryMemberships(previousQueryMemberships, nextQueryMemberships),
            );
        },
        restoreSessionListQueryMemberships: (serverIdRaw, accountIdRaw) => set((state) => {
            const serverId = serverIdRaw.trim();
            const accountId = accountIdRaw.trim();
            if (!serverId || !accountId) return state;
            let next: Record<string, SessionListQueryMembership | undefined> | null = null;
            const persisted = loadSessionListQueryMembershipWarmCacheEntries(serverId, accountId);
            for (const [queryKey, entry] of Object.entries(persisted)) {
                // Covered corpora are published by the query owner only after Changes catch-up.
                if (entry.coverage) continue;
                if (state.sessionListQueryMembershipByKey[queryKey]) continue;
                if (!areServerProfileIdentifiersEquivalent(entry.serverId, serverId)) continue;
                next ??= { ...state.sessionListQueryMembershipByKey };
                next[queryKey] = { serverId: entry.serverId, accountId, sessionIds: entry.sessionIds, lastKnown: true };
            }
            return next ? { ...state, sessionListQueryMembershipByKey: next } : state;
        }),
        applyReady: () => set((state) => state.isDataReady ? state : ({
            ...state,
            isDataReady: true
        })),
        applyScmStatus: (sessionId: string, status: ScmStatus | null) => set((state) => {
            // Update project git status as well
            const scope = resolveManagedSessionScmScope(state, sessionId);
            const projectChanged = scope
                ? projectManager.updateWorkspaceScmStatus(scope, status)
                : projectManager.updateSessionProjectScmStatus(sessionId, status);
            if (areSessionValuesDeepEqual(state.sessionScmStatus[sessionId], status)) {
                return projectChanged ? { ...state } : state;
            }

            return {
                ...state,
                sessionScmStatus: {
                    ...state.sessionScmStatus,
                    [sessionId]: status
                }
            };
        }),
        upsertSessionReviewCommentDraft: (sessionId: string, draft: ReviewCommentDraft) =>
            changeSessionReviewCommentDrafts(sessionId, upsertReviewCommentDraft(draft)),
        setSessionReviewCommentDraftIncluded: (sessionId: string, commentId: string, included: boolean) =>
            changeSessionReviewCommentDrafts(sessionId, includeReviewCommentDraft(commentId, included)),
        deleteSessionReviewCommentDraft: (sessionId: string, commentId: string, expectedDraft?: ReviewCommentDraft) =>
            changeSessionReviewCommentDrafts(sessionId, removeReviewCommentDraft(commentId, expectedDraft)),
        upsertWorkspaceReviewCommentDraft: (workspaceCacheKey: string, draft: ReviewCommentDraft) =>
            changeWorkspaceReviewCommentDrafts(workspaceCacheKey, upsertReviewCommentDraft(draft)),
        setWorkspaceReviewCommentDraftIncluded: (workspaceCacheKey: string, commentId: string, included: boolean) =>
            changeWorkspaceReviewCommentDrafts(workspaceCacheKey, includeReviewCommentDraft(commentId, included)),
        deleteWorkspaceReviewCommentDraft: (workspaceCacheKey: string, commentId: string, expectedDraft?: ReviewCommentDraft) =>
            changeWorkspaceReviewCommentDrafts(workspaceCacheKey, removeReviewCommentDraft(commentId, expectedDraft)),

        markSessionOptimisticThinking: (sessionId: string, localId?: string) => set((state) => {
            const session = state.sessions[sessionId];
            if (!session) return state;

            const nextSessions = {
                ...state.sessions,
                [sessionId]: {
                    ...session,
                    optimisticThinkingAt: Date.now(),
                    optimisticThinkingLocalId: localId ?? null,
                },
            };

            optimisticThinkingTimeouts.schedule(sessionId, OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS, () => {
                set((s) => {
                    const current = s.sessions[sessionId];
                    if (!current) return s;
                    if (!current.optimisticThinkingAt) return s;

                    const next = {
                        ...s.sessions,
                        [sessionId]: {
                            ...current,
                            optimisticThinkingAt: null,
                            optimisticThinkingLocalId: null,
                        },
                    };
                    return {
                        ...s,
                        sessions: next,
                        sessionListRenderableDelta: singleSessionDelta(s, sessionId),
                    };
                });
            });

            return {
                ...state,
                sessions: nextSessions,
                sessionListRenderableDelta: singleSessionDelta(state, sessionId),
            };
        }),
        clearSessionOptimisticThinking: (sessionId: string) => set((state) => {
            const session = state.sessions[sessionId];
            if (!session) return state;
            if (!session.optimisticThinkingAt) return state;

            optimisticThinkingTimeouts.cancel(sessionId);

            const nextSessions = {
                ...state.sessions,
                [sessionId]: {
                    ...session,
                    optimisticThinkingAt: null,
                    optimisticThinkingLocalId: null,
                },
            };

            return {
                ...state,
                sessions: nextSessions,
                sessionListRenderableDelta: singleSessionDelta(state, sessionId),
            };
        }),
        markSessionResuming: (sessionId: string) => {
            const resumingAt = Date.now();
            if (!get().sessions[sessionId]) return;
            resumingTimeouts.cancel(sessionId);
            updateSessionResumingAt(sessionId, resumingAt);
        },
        armSessionResumingFallback: (sessionId: string) => {
            const resumingAt = get().sessions[sessionId]?.resumingAt ?? null;
            if (resumingAt === null) return;
            resumingTimeouts.schedule(sessionId, SESSION_RESUMING_PRESENTATION_TIMEOUT_MS, () => {
                const current = get().sessions[sessionId];
                if ((current?.resumingAt ?? null) !== resumingAt) return;
                updateSessionResumingAt(sessionId, null);
            });
        },
        clearSessionResuming: (sessionId: string) => {
            resumingTimeouts.cancel(sessionId);
            updateSessionResumingAt(sessionId, null);
        },
        applySessionTerminalLifecycle: (sessionId: string, turnCompletedAt: number | null) => {
            resumingTimeouts.cancel(sessionId);
            updateSessionResumingAt(sessionId, null);
            set((state) => {
                const session = state.sessions[sessionId];
                if (!session) return state;

                optimisticThinkingTimeouts.cancel(sessionId);

                const normalizedTurnCompletedAt = typeof turnCompletedAt === 'number'
                    && Number.isFinite(turnCompletedAt)
                    && turnCompletedAt > 0
                    ? turnCompletedAt
                    : session.lastTurnCompletedAt ?? null;
                const nextSession: Session = {
                    ...session,
                    thinking: false,
                    updatedAt: nowServerMs(),
                    optimisticThinkingAt: null,
                    optimisticThinkingLocalId: null,
                    resumingAt: null,
                    lastTurnCompletedAt: normalizedTurnCompletedAt,
                };

                if (areStoredSessionsEqual(session, nextSession)) return state;

                const nextSessions = {
                    ...state.sessions,
                    [sessionId]: nextSession,
                };

                return {
                    ...state,
                    sessions: nextSessions,
                    projectAuthoringSessions: updateProjectAuthoringSessionInputs(state.projectAuthoringSessions, sessionId, nextSession),
                    sessionListRenderableDelta: singleSessionDelta(state, sessionId),
                };
            });
        },
        applySessionResponsibleAccount: (sessionId: string, responsibleAccountId: string | null, scope: ServerAccountScope, responsibleAccount?: import('@happier-dev/protocol/sessions/access/sessionAccessPrincipalV1').SessionAccessAccountSummaryV1 | null) => set((state) => {
            const activeScope = state.sessionLocalStateScope;
            // A late response must never update a different Account after sign-in changes.
            if (activeScope?.serverId === scope.serverId && !areServerAccountScopesEqual(activeScope, scope)) return state;
            const active = areServerAccountScopesEqual(activeScope, scope);
            const session = active ? state.sessions[sessionId] : undefined;
            const rows = state.sessionListRowsByServerId[scope.serverId];
            const row = rows?.[sessionId];
            const nextSummary = responsibleAccount === undefined
                ? (responsibleAccountId === null ? null : (session as { responsibleAccount?: unknown } | undefined)?.responsibleAccount as never ?? (row as { responsibleAccount?: unknown } | undefined)?.responsibleAccount as never ?? undefined)
                : responsibleAccount;
            const sessionChanged = session && (session.responsibleAccountId !== responsibleAccountId || (nextSummary !== undefined && !areSessionValuesDeepEqual(session.responsibleAccount ?? null, nextSummary ?? null)));
            const rowChanged = row && (row.responsibleAccountId !== responsibleAccountId || (nextSummary !== undefined && !areSessionValuesDeepEqual(row.responsibleAccount ?? null, nextSummary ?? null)));
            if (!sessionChanged && !rowChanged) return state;
            const applySummary = nextSummary === undefined ? {} : { responsibleAccount: nextSummary };
            const nextRows = rowChanged
                ? { ...state.sessionListRowsByServerId, [scope.serverId]: { ...rows, [sessionId]: { ...row, responsibleAccountId, ...applySummary } } }
                : state.sessionListRowsByServerId;
            return {
                ...state,
                sessions: sessionChanged ? { ...state.sessions, [sessionId]: { ...session, responsibleAccountId, ...applySummary } } : state.sessions,
                sessionListRenderableDelta: singleSessionDelta(state, sessionId, Boolean(rowChanged)),
                sessionListRowsByServerId: nextRows,
                sessionListBotRowsByServerId: publishSessionListBotSelection(
                    state.sessionListRowsByServerId, nextRows, state.sessionListBotRowsByServerId, [sessionId],
                ),
            };
        }),
        markSessionViewed: (sessionId: string) => {
            const now = Date.now();
            sessionLastViewed[sessionId] = now;
            saveSessionLastViewed(sessionLastViewed, sessionLocalStateScope);
            set((state) => ({
                ...state,
                sessionLastViewed: { ...sessionLastViewed }
            }));
        },
        updateSessionPermissionMode: (sessionId: string, mode: PermissionMode, updatedAt?: number) => set((state) => {
            const session = state.sessions[sessionId];
            if (!session) return state;

            if (updatedAt !== undefined && updatedAt < (session.permissionModeUpdatedAt ?? 0)) return state;
            const now = updatedAt ?? nowServerMs();
            // Update the session with the new permission mode
            const updatedSessions = {
                ...state.sessions,
                // Mark as locally updated so older message-based inference cannot override this selection.
                // Newer user messages (from any device) will still take over.
                [sessionId]: mutateSessionPermissionModeField({ session, mode, updatedAt: now }),
            };

            const persisted = persistSessionPermissionData(updatedSessions, sessionLocalStateScope, {
                modes: sessionPermissionModes,
                updatedAts: sessionPermissionModeUpdatedAts,
            });
            if (persisted) {
                sessionPermissionModes = persisted.modes;
                sessionPermissionModeUpdatedAts = persisted.updatedAts;
            }

            // No need to rebuild session-list index since permission mode doesn't affect list grouping/presentation.
            return {
                ...state,
                sessions: updatedSessions,
                sessionListRenderableDelta: singleSessionDelta(state, sessionId),
            };
        }),
	        updateSessionModelMode: (sessionId: string, mode: SessionModelMode, context?: SessionModelOptionsContext) => set((state) => {
	            const session = state.sessions[sessionId];
	            if (!session) return state;
	
	            const now = nowServerMs();
                const normalized = typeof mode === 'string' ? mode.trim() : '';
                const candidate: SessionModelMode = (normalized || 'default') as any;
                const ownerMetadataView = readSessionOwnerMetadataView(session);
                const composerOptionsInput = session.composerOptionsInput === undefined ? ownerMetadataView : session.composerOptionsInput;
                const resolvedAgentId = readSessionPresentationAgentId(session) ?? resolveAgentIdFromSessionMetadata(ownerMetadataView);
                const effectiveMode: SessionModelMode =
                    resolvedAgentId && candidate !== 'default' && !isModelSelectableForSession(resolvedAgentId, composerOptionsInput, candidate, context)
                        ? 'default'
                        : candidate;

                const reducerState = state.sessionMessages[sessionId]?.reducerState;
                if (reducerState) {
                    reconcileLatestUsageContextSnapshotModel(reducerState, effectiveMode);
                }
	
	            // Update the session with the new model mode
	            const updatedSessions = {
	                ...state.sessions,
	                [sessionId]: mutateSessionModelModeField({
                        session,
                        modelMode: effectiveMode,
                        updatedAt: now,
                    }),
	            };

            const persisted = persistSessionModelData(updatedSessions, sessionLocalStateScope, {
                modes: sessionModelModes,
                updatedAts: sessionModelModeUpdatedAts,
            });
            if (persisted) {
                sessionModelModes = persisted.modes;
                sessionModelModeUpdatedAts = persisted.updatedAts;
            }

            // No need to rebuild session-list index since model mode doesn't affect list grouping/presentation.
            return {
                ...state,
                sessions: updatedSessions,
                sessionListRenderableDelta: singleSessionDelta(state, sessionId),
            };
        }),
        // Project management methods
        getProject: (projectId: string) => readStoreQuery(get, ['sessions', 'machines'], () => projectManager.getProject(projectId)),
        getProjectForSession: (sessionId: string, serverId?: string | null) => {
            if (serverId != null) {
                const state = get();
                const metadata = readSessionProjectMetadata(state, sessionId, serverId);
                if (readSessionDirectoryKind(metadata) === 'managed') return null;
                const scope = resolveWorkspaceTargetForSessionFromState(state, { sessionId, serverId });
                return scope ? projectManager.getProjectForWorkspace(scope) : null;
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.getProjectForSession(sessionId);
        },
        // Project source-control methods
        getProjectScmStatus: (projectId: string) => readStoreQuery(get, ['sessions', 'machines'], () => projectManager.getProjectScmStatus(projectId)),
        getSessionProjectScmStatus: (sessionId: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().getWorkspaceScmStatus(scope) : null;
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.getSessionProjectScmStatus(sessionId);
        },
        updateSessionProjectScmStatus: (sessionId: string, status: ScmStatus | null, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().updateWorkspaceScmStatus(scope, status) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.updateSessionProjectScmStatus(sessionId, status);
        },
        getProjectScmSnapshot: (projectId: string) => readStoreQuery(get, ['sessions', 'machines'], () => projectManager.getProjectScmSnapshot(projectId)),
        getProjectScmSnapshotError: (projectId: string) => readStoreQuery(get, ['sessions', 'machines'], () => projectManager.getProjectScmSnapshotError(projectId)),
        getSessionProjectScmSnapshot: (sessionId: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().getWorkspaceScmSnapshot(scope) : null;
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.getSessionProjectScmSnapshot(sessionId);
        },
        getSessionProjectScmSnapshotError: (sessionId: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().getWorkspaceScmSnapshotError(scope) : null;
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.getSessionProjectScmSnapshotError(sessionId);
        },
        updateSessionProjectScmSnapshot: (sessionId: string, snapshot: ScmWorkingSnapshot | null, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().updateWorkspaceScmSnapshot(scope, snapshot) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.updateSessionProjectScmSnapshot(sessionId, snapshot);
        },
        updateSessionProjectScmSnapshotError: (
            sessionId: string,
            error: import('../../runtime/orchestration/projectManager').ProjectScmSnapshotError | null,
            serverId?: string | null,
        ) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().updateWorkspaceScmSnapshotError(scope, error) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.updateSessionProjectScmSnapshotError(sessionId, error);
        },
        publishSessionProjectScmSnapshots: (publishes, workspaces = []) => {
            const targets = new Map<string, {
                scope: WorkspaceScopeBase;
                publication: ScmRefreshPublication;
                fromSession: boolean;
                legacyIds: string[];
            }>();
            for (const workspace of workspaces) {
                const key = tryBuildWorkspaceCacheKey(workspace.scope);
                if (key) targets.set(key, { scope: workspace.scope, publication: workspace, fromSession: false, legacyIds: [] });
            }
            const statusUpdates: Record<string, ScmStatus | null> = {};
            for (const publication of publishes) {
                const { sessionId, serverId } = publication;
                let scope = resolveSessionScmScope(sessionId, serverId);
                if (!scope && serverId == null) {
                    ensureProjectManagerSession(sessionId);
                    scope = projectManager.getProjectForSession(sessionId)?.key ?? null;
                }
                const key = scope && tryBuildWorkspaceCacheKey(scope);
                if (!scope || !key) {
                    if (serverId == null && publication.snapshot !== undefined) statusUpdates[sessionId] = publication.status;
                    continue;
                }
                const legacyIds = targets.get(key)?.legacyIds ?? [];
                if (serverId == null) legacyIds.push(sessionId);
                targets.set(key, { scope, publication, fromSession: true, legacyIds });
            }
            for (const { scope, publication, fromSession, legacyIds } of targets.values()) {
                const published = projectManager.publishWorkspaceScmRefresh(scope, publication, fromSession);
                if (published && publication.snapshot !== undefined) {
                    for (const id of legacyIds) statusUpdates[id] = publication.status;
                }
            }
            // ProjectManager publishes SCM facts; only the legacy per-Session status mirror writes Zustand.
            if (Object.keys(statusUpdates).length === 0) return;
            set((state) => {
                let nextStatus = state.sessionScmStatus;
                for (const [sessionId, status] of Object.entries(statusUpdates)) {
                    if (areSessionValuesDeepEqual(nextStatus[sessionId], status)) continue;
                    if (nextStatus === state.sessionScmStatus) nextStatus = { ...state.sessionScmStatus };
                    nextStatus[sessionId] = status;
                }
                return nextStatus !== state.sessionScmStatus
                    ? { ...state, sessionScmStatus: nextStatus }
                    : state;
            });
        },
        getSessionProjectScmCommitSelectionPaths: (sessionId: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().getWorkspaceScmCommitSelectionPaths(scope) : [];
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.getSessionProjectScmCommitSelectionPaths(sessionId);
        },
        markSessionProjectScmCommitSelectionPaths: (sessionId: string, paths: string[], serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().markWorkspaceScmCommitSelectionPaths(scope, paths) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.markSessionProjectScmCommitSelectionPaths(sessionId, paths);
        },
        unmarkSessionProjectScmCommitSelectionPaths: (sessionId: string, paths: string[], serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().unmarkWorkspaceScmCommitSelectionPaths(scope, paths) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.unmarkSessionProjectScmCommitSelectionPaths(sessionId, paths);
        },
        clearSessionProjectScmCommitSelectionPaths: (sessionId: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().clearWorkspaceScmCommitSelectionPaths(scope) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.clearSessionProjectScmCommitSelectionPaths(sessionId);
        },
        pruneSessionProjectScmCommitSelectionPaths: (sessionId: string, activePaths: Set<string>, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().pruneWorkspaceScmCommitSelectionPaths(scope, activePaths) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.pruneSessionProjectScmCommitSelectionPaths(sessionId, activePaths);
        },
        getSessionProjectScmCommitSelectionPatches: (sessionId: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().getWorkspaceScmCommitSelectionPatches(scope) : [];
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.getSessionProjectScmCommitSelectionPatches(sessionId);
        },
        upsertSessionProjectScmCommitSelectionPatch: (sessionId: string, patchSelection: ScmCommitSelectionPatch, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().upsertWorkspaceScmCommitSelectionPatch(scope, patchSelection) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.upsertSessionProjectScmCommitSelectionPatch(sessionId, patchSelection);
        },
        removeSessionProjectScmCommitSelectionPatch: (sessionId: string, path: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().removeWorkspaceScmCommitSelectionPatch(scope, path) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.removeSessionProjectScmCommitSelectionPatch(sessionId, path);
        },
        clearSessionProjectScmCommitSelectionPatches: (sessionId: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().clearWorkspaceScmCommitSelectionPatches(scope) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.clearSessionProjectScmCommitSelectionPatches(sessionId);
        },
        pruneSessionProjectScmCommitSelectionPatches: (sessionId: string, activePaths: Set<string>, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().pruneWorkspaceScmCommitSelectionPatches(scope, activePaths) : undefined;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.pruneSessionProjectScmCommitSelectionPatches(sessionId, activePaths);
        },
        getSessionProjectScmOperationLog: (sessionId: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().getWorkspaceScmOperationLog(scope) : [];
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.getSessionProjectScmOperationLog(sessionId);
        },
        appendSessionProjectScmOperation: (
            sessionId: string,
            entry: Omit<ScmOperationLogEntry, 'id' | 'sessionId'>,
            serverId?: string | null,
        ) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                if (scope) {
                    projectManager.appendWorkspaceScmOperation(scope, entry, sessionId);
                }
                return;
            }
            ensureProjectManagerSession(sessionId);
            projectManager.appendSessionProjectScmOperation(sessionId, entry);
        },
        getSessionProjectScmInFlightOperation: (sessionId: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().getWorkspaceScmInFlightOperation(scope) : null;
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.getSessionProjectScmInFlightOperation(sessionId);
        },
        beginSessionProjectScmOperation: (
            sessionId: string,
            operation: import('../../runtime/orchestration/projectManager').ScmProjectOperationKind,
            serverId?: string | null,
        ) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                if (!scope) return { started: false, reason: 'missing_project', inFlight: null };
                return projectManager.beginWorkspaceScmOperation(scope, operation, undefined, sessionId);
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.beginSessionProjectScmOperation(sessionId, operation);
        },
        finishSessionProjectScmOperation: (sessionId: string, operationId: string, serverId?: string | null) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().finishWorkspaceScmOperation(scope, operationId) : false;
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.finishSessionProjectScmOperation(sessionId, operationId);
        },
        updateSessionProjectScmOperationProgress: (sessionId, operationId, progressText, serverId) => {
            const scope = resolveSessionScmScope(sessionId, serverId);
            if (serverId != null || scope) {
                return scope ? get().updateWorkspaceScmOperationProgress(scope, operationId, progressText) : false;
            }
            ensureProjectManagerSession(sessionId);
            return projectManager.updateSessionProjectScmOperationProgress(sessionId, operationId, progressText);
        },
        getWorkspaceScmStatus: (scope) => projectManager.getWorkspaceScmStatus(scope),
        updateWorkspaceScmStatus: (scope, status) => {
            projectManager.updateWorkspaceScmStatus(scope, status);
        },
        getWorkspaceScmSnapshot: (scope) => projectManager.getWorkspaceScmSnapshot(scope),
        getWorkspaceScmSnapshotError: (scope) => projectManager.getWorkspaceScmSnapshotError(scope),
        updateWorkspaceScmSnapshot: (scope, snapshot, options) => {
            projectManager.updateWorkspaceScmSnapshot(scope, snapshot, options);
        },
        updateWorkspaceScmSnapshotError: (scope, error) => {
            projectManager.updateWorkspaceScmSnapshotError(scope, error);
        },
        getWorkspaceScmCommitSelectionPaths: (scope) => projectManager.getWorkspaceScmCommitSelectionPaths(scope),
        markWorkspaceScmCommitSelectionPaths: (scope, paths, selectedAt) => {
            projectManager.markWorkspaceScmCommitSelectionPaths(scope, paths, selectedAt);
        },
        unmarkWorkspaceScmCommitSelectionPaths: (scope, paths) => {
            projectManager.unmarkWorkspaceScmCommitSelectionPaths(scope, paths);
        },
        clearWorkspaceScmCommitSelectionPaths: (scope) => {
            projectManager.clearWorkspaceScmCommitSelectionPaths(scope);
        },
        pruneWorkspaceScmCommitSelectionPaths: (scope, activePaths) => {
            projectManager.pruneWorkspaceScmCommitSelectionPaths(scope, activePaths);
        },
        getWorkspaceScmCommitSelectionPatches: (scope) => projectManager.getWorkspaceScmCommitSelectionPatches(scope),
        upsertWorkspaceScmCommitSelectionPatch: (scope, patchSelection, selectedAt) => {
            projectManager.upsertWorkspaceScmCommitSelectionPatch(scope, patchSelection, selectedAt);
        },
        removeWorkspaceScmCommitSelectionPatch: (scope, path) => {
            projectManager.removeWorkspaceScmCommitSelectionPatch(scope, path);
        },
        clearWorkspaceScmCommitSelectionPatches: (scope) => {
            projectManager.clearWorkspaceScmCommitSelectionPatches(scope);
        },
        pruneWorkspaceScmCommitSelectionPatches: (scope, activePaths) => {
            projectManager.pruneWorkspaceScmCommitSelectionPatches(scope, activePaths);
        },
        getWorkspaceScmOperationLog: (scope) => projectManager.getWorkspaceScmOperationLog(scope),
        appendWorkspaceScmOperation: (scope, entry) => {
            projectManager.appendWorkspaceScmOperation(scope, entry);
        },
        getWorkspaceScmInFlightOperation: (scope) => projectManager.getWorkspaceScmInFlightOperation(scope),
        beginWorkspaceScmOperation: (scope, operation) => {
            return projectManager.beginWorkspaceScmOperation(scope, operation);
        },
        finishWorkspaceScmOperation: (scope, operationId) => {
            return projectManager.finishWorkspaceScmOperation(scope, operationId);
        },
        updateWorkspaceScmOperationProgress: (scope, operationId, progressText) => {
            return projectManager.updateWorkspaceScmOperationProgress(scope, operationId, progressText);
        },
        deleteSession: (sessionId: string, serverId?: string | null) => set((state) => {
            const targetServerId = normalizeTrimmedString(serverId) || null;
            const observationAddress = normalizeSessionAddress(targetServerId ?? state.sessions[sessionId]?.serverId, sessionId);
            if (observationAddress) sessionRuntimeObservations.forget(observationAddress);
            // Fence every list read already in flight for this exact Home (or every
            // Home, when no Home was addressed) before its response can reinsert the row.
            recordSessionRetirement(sessionId, targetServerId);
            const previousRetirement = state.deletedSessionIds[sessionId];
            let retirement = previousRetirement;
            if (!targetServerId) {
                retirement = true;
            } else if (!previousRetirement) {
                retirement = targetServerId;
            } else if (previousRetirement !== true && !isSessionRetiredForServer(state.deletedSessionIds, sessionId, targetServerId)) {
                retirement = typeof previousRetirement === 'string'
                    ? [previousRetirement, targetServerId] : [...previousRetirement, targetServerId];
            }
            const retireActiveCarrier = shouldRetireSessionCarrierForServer(
                state.sessions[sessionId]?.serverId,
                targetServerId,
            );
            if (retireActiveCarrier) {
                optimisticThinkingTimeouts.cancel(sessionId);
                resumingTimeouts.cancel(sessionId);
            }

            // Remove session from sessions
            const { [sessionId]: deletedSession, ...remainingSessionRecords } = state.sessions;
            const remainingSessions = retireActiveCarrier ? remainingSessionRecords : state.sessions;
            let didDeleteRenderable = false;
            let remainingRowsByServerId = state.sessionListRowsByServerId as Record<string, Readonly<Record<string, SessionListRenderableSession>>>;
            let remainingOrdinaryMembershipByServerId = state.ordinarySessionListMembershipByServerId as Record<string, readonly string[] | undefined>;
            const ordinaryMembershipChanges: OrdinarySessionMembershipChange[] = [];
            let remainingArchivedMembershipByServerId = state.archivedSessionListMembershipByServerId as Record<string, readonly string[] | undefined>;
            let remainingIndexByServerId = state.sessionListIndexByServerId as Record<string, SessionListIndexItem[] | null | undefined>;
            const indexSettings = resolveSessionListIndexRebuildSettings(state.settings);
            for (const [serverId, rows] of Object.entries(state.sessionListRowsByServerId)) {
                if (!rows[sessionId]) continue;
                if (targetServerId && !areServerProfileIdentifiersEquivalent(serverId, targetServerId)) {
                    // Another Home's row for the same Session id is a different Session.
                    continue;
                }
                didDeleteRenderable = true;
                const { [sessionId]: _deletedRow, ...remainingRows } = rows;
                if (remainingRowsByServerId === state.sessionListRowsByServerId) {
                    remainingRowsByServerId = { ...state.sessionListRowsByServerId };
                }
                remainingRowsByServerId[serverId] = remainingRows;
                const previousOrdinaryMembership = state.ordinarySessionListMembershipByServerId[serverId] ?? [];
                const nextOrdinaryMembership = previousOrdinaryMembership.filter((id) => id !== sessionId);
                if (nextOrdinaryMembership.length !== previousOrdinaryMembership.length) {
                    ordinaryMembershipChanges.push({ serverId, addedSessionIds: [], removedSessionIds: [sessionId] });
                    if (remainingOrdinaryMembershipByServerId === state.ordinarySessionListMembershipByServerId) {
                        remainingOrdinaryMembershipByServerId = { ...state.ordinarySessionListMembershipByServerId };
                    }
                    remainingOrdinaryMembershipByServerId[serverId] = nextOrdinaryMembership;
                }
                const previousArchivedMembership = state.archivedSessionListMembershipByServerId[serverId] ?? [];
                const nextArchivedMembership = previousArchivedMembership.filter((id) => id !== sessionId);
                if (nextArchivedMembership.length !== previousArchivedMembership.length) {
                    if (remainingArchivedMembershipByServerId === state.archivedSessionListMembershipByServerId) {
                        remainingArchivedMembershipByServerId = { ...state.archivedSessionListMembershipByServerId };
                    }
                    remainingArchivedMembershipByServerId[serverId] = nextArchivedMembership;
                }
                if (nextOrdinaryMembership.length !== previousOrdinaryMembership.length) {
                    const ordinaryRows = pickOrdinarySessionListRows(remainingRows, nextOrdinaryMembership);
                    if (remainingIndexByServerId === state.sessionListIndexByServerId) {
                        remainingIndexByServerId = { ...state.sessionListIndexByServerId };
                    }
                    remainingIndexByServerId[serverId] = buildSessionListIndexWithServerScope({
                        sessions: ordinaryRows,
                        machines: resolveSessionListMachineDisplaysForServer(state, serverId),
                        layoutV1: indexSettings.layoutV1,
                        previousIndex: state.sessionListIndexByServerId[serverId] ?? null,
                        serverScope: { serverId, serverName: resolveHomeListDisplayLabel(getServerProfileById(serverId), serverId) },
                    });
                }
            }

            // Everything below this point is the SHARED per-id carrier: the hydrated
            // record, its transcript, SCM status, tree expansion, drafts and the
            // persisted permission/model modes are keyed by bare Session id and belong
            // to exactly one Home. Another Home's deletion of the same id removes only
            // that Home's row above; erasing this is silent local data loss.
            const {
                [sessionId]: deletedMessages,
                ...remainingSessionMessagesWithoutCarrier
            } = state.sessionMessages;
            const {
                [sessionId]: _deletedCoverage,
                ...remainingHistoryStartLoadedWithoutCarrier
            } = state.sessionMessagesHistoryStartLoaded ?? {};
            const {
                [sessionId]: _deletedScmStatus,
                ...remainingScmStatusWithoutCarrier
            } = state.sessionScmStatus;
            const {
                [sessionId]: _deletedReviewDrafts,
                ...remainingReviewDraftsWithoutCarrier
            } = state.reviewCommentsDraftsBySessionId;
            let remainingSessionPending = state.sessionPending;
            if (retireActiveCarrier && state.sessionPending && Object.prototype.hasOwnProperty.call(state.sessionPending, sessionId)) {
                const { [sessionId]: _deletedPending, ...restPending } = state.sessionPending;
                remainingSessionPending = restPending;
            }

            const remainingSessionMessages = retireActiveCarrier
                ? remainingSessionMessagesWithoutCarrier
                : state.sessionMessages;
            const remainingHistoryStartLoaded = retireActiveCarrier
                ? remainingHistoryStartLoadedWithoutCarrier
                : state.sessionMessagesHistoryStartLoaded ?? {};
            const remainingScmStatus = retireActiveCarrier
                ? remainingScmStatusWithoutCarrier
                : state.sessionScmStatus;
            const remainingReviewDrafts = retireActiveCarrier
                ? remainingReviewDraftsWithoutCarrier
                : state.reviewCommentsDraftsBySessionId;

            let nextTreeExpansionState: ReturnType<typeof deleteSessionRepositoryTreeExpansionForState> | null = null;
            if (retireActiveCarrier) {
                // Module-scoped derived caches (hooks.ts message-array/subagent caches)
                // root the materialized transcript outside the store, so release them
                // through the shared seam as well.
                clearSessionTranscriptDerivedCachesForSession(sessionId);

                nextTreeExpansionState = deleteSessionRepositoryTreeExpansionForState(state, sessionId);
                sessionRepositoryTreeExpandedPathsBySessionId =
                    nextTreeExpansionState.sessionRepositoryTreeExpandedPathsBySessionId;
                workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey =
                    nextTreeExpansionState.workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey;
                reviewCommentsDraftsBySessionId = remainingReviewDrafts;

                // Evict all per-session persisted MMKV entries through the single canonical owner
                // and compact MMKV storage when entries were removed.
                delete sessionPermissionModes[sessionId];
                delete sessionPermissionModeUpdatedAts[sessionId];
                delete sessionModelModes[sessionId];
                delete sessionModelModeUpdatedAts[sessionId];
                delete sessionLastViewed[sessionId];
                evictDeletedSessionPersistence([sessionId], sessionLocalStateScope);
            }

            const nextStateBase = {
                ...state,
                sessions: remainingSessions,
                ...reconcileActiveSessionMachines(state, remainingSessions, [sessionId]),
                projectAuthoringSessions: retireActiveCarrier
                    ? updateProjectAuthoringSessionInputs(state.projectAuthoringSessions, sessionId, undefined)
                    : state.projectAuthoringSessions,
                sessionListRowsByServerId: remainingRowsByServerId,
                ordinarySessionListMembershipByServerId: remainingOrdinaryMembershipByServerId,
                archivedSessionListMembershipByServerId: remainingArchivedMembershipByServerId,
                sessionListIndexByServerId: remainingIndexByServerId,
                deletedSessionIds: retirement !== previousRetirement
                    ? { ...state.deletedSessionIds, [sessionId]: retirement }
                    : state.deletedSessionIds,
                sessionMessages: remainingSessionMessages,
                ...(remainingSessionPending !== state.sessionPending ? { sessionPending: remainingSessionPending } : {}),
                sessionUserMessageHistory: retireActiveCarrier
                    ? removeSessionUserMessageHistory(state.sessionUserMessageHistory, sessionId)
                    : state.sessionUserMessageHistory,
                sessionMessagesHistoryStartLoaded: remainingHistoryStartLoaded,
                sessionScmStatus: remainingScmStatus,
                ...(nextTreeExpansionState ?? {}),
                reviewCommentsDraftsBySessionId: remainingReviewDrafts,
                ...(retireActiveCarrier ? { sessionLastViewed: { ...sessionLastViewed } } : {}),
            };

            return finalizeSessionListIndexUpdate(
                state,
                nextStateBase,
                true,
                true,
                false,
                undefined,
                undefined,
                {
                    changedSessionIds: [],
                    removedSessionIds: didDeleteRenderable || (retireActiveCarrier && deletedSession !== undefined) ? [sessionId] : [],
                    ordinaryMembershipChanges,
                },
            );
        }),
    };
}
