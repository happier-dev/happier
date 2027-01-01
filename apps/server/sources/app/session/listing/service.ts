import { readActiveExternalLinkedInputAuthority, readExternalLinkedInputAuthority } from "@/app/session/externalLinkedTakeoverInputAuthority";
import {
    createTxAccountLeavingNoticeReader,
    projectAccountLeavingSessionDeadlinesInTx,
    type AccountLeavingNoticeReader,
} from '@/app/retention/sessionRetentionNoticeProjection';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionEmbedFilteredListResponseV1, SessionListOrdinaryPageV1, SessionListQueryResponseV1 } from '@happier-dev/protocol/sessions/listing/response';
import { isDeepStrictEqual } from 'node:util';
import { orderAsDeclared } from '@/app/api/utils/enableSchemaValidation';
import type { SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
import type { V2SessionListCursorV2, V2SessionListResponse } from '@happier-dev/protocol/sessions/control/contract';
import { V2SessionListResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { SessionRuntimeManagedSubtreeListResponseV1Schema,
    type SessionRuntimeManagedSubtreeListResponseV1 } from '@happier-dev/protocol/sessions/listing/response';
import type { Prisma } from "@prisma/client";
import { db, getDbProviderFromEnv } from "@/storage/db";
import { resolveV2SessionListCandidateWindowLimit } from './readLimits';
import type { Tx } from "@/storage/inTx";
import { captureReadSnapshot } from "@/storage/captureReadSnapshot";
import { readSessionObservationCursorInTx } from '@/app/session/access/readObservation';
import { fetchSessionOrganizationPinnedSessionIds, fetchSessionTagAssignmentsForAdmittedSessionsInTx } from "@/app/session/organization/organizationQueries";
import { createApplicableAudienceWhere, resolveApiTokenSessionTargetsWhereInTx, resolveEffectiveSessionAccessWhere, resolveLegacySessionPageAccessQueryInTx } from "@/app/session/access/sessionAccessWhere";
import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { isSessionCollaborationEnabled } from "@/app/session/access/sessionAccess";
import { createSessionTranscriptShareableWhere, hasSessionTranscriptPublicationLiveFacts } from "@/app/session/sessionTranscriptPublicationPolicy";
import {
    createSessionPersonalAttentionQueryInTx,
    createSessionListScope,
    createSessionListScopeWhere,
} from "@/app/session/personal/queries";
import type { SessionPersonalDiscussionFacts } from "@/app/session/personal/discussionFacts";
import { attachSessionPendingFromOthersInTx, loadSessionLatestFailureSequencesInTx } from "@/app/session/personal/projection";
import { loadSessionRuleReadStatesInTx } from "@/app/session/personal/readState";
import {
    readSessionMetadataOwnerAccountModes,
    isSessionMetadataPrivacyUpgradeRequiredError,
    requiresSessionMetadataOwnerAccountMode,
    type SessionMetadataOwnerAccountMode,
} from "@/app/session/metadata/sessionMetadataRecipientProjection";
import {
    createV2SessionListRowPage,
    findV2SessionListRows,
    findV2SessionListCandidatePage,
    mapV2SessionListRows,
    readSessionListOtherNamedCollaboratorFacts,
    readSessionListViewerDiscussionFacts,
    resolveV2SessionListCursorForVisibleRows,
    type SessionListReadSource,
    type SessionListRowAdmission,
    V2_ACTIVE_SESSION_LIST_ORDER_BY,
    V2_ACTIVE_SESSION_LIST_ROW_LIMIT,
    V2_SESSION_LIST_ORDER_BY,
} from "./page";
import { createV2SessionAttentionPage, createV2SessionListInitialPage } from "./initialPage";
import {
    conjoinSessionListWhereInputs,
    createFilteredSessionListWhere,
    createSessionListScopeQueryBranches,
    createSessionListFolderWhereBranches,
    createLegacyActiveSessionListWhere,
    createSessionListStorageWhere,
    createSessionViewerTagWhere,
} from "./query";
import type { createV2SessionListServerTiming } from "./timing";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { readSessionManagedSubtreeInTx, readSessionManagedSubtreeSessionIdsInTx, projectSessionRuntimeManagedSubtreeAccess } from "@/app/session/follow/sessionManagerSubtree";
import { projectSessionManagerForRowsInTx } from "@/app/session/awareness/sessionManagerProjection";
import { createAccountDefaultFollowWheres, readAccountDefaultFollowPreferences, readAccountFollowRuleProjectionRowsInTx, resolveAccountFollowCandidateWhereInTx, projectAccountFollowRuleReceiverCounts, type AccountFollowRuleProjectionRows } from '@/app/session/follow/accountFollowRuleService';
import { deriveSessionCoordinatorV1 } from '@happier-dev/protocol/sessions/follow/sessionCoordinatorV1';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { mapV2SessionCompactListRow, readSessionResponsibilitySupporterDecision } from './rows';

/** PostgreSQL JIT-compiles the page's access predicate per statement, costing about 10× the scan itself. */
function captureSessionListingSnapshot<T>(read: (tx: Tx) => Promise<T>): Promise<T> {
    return captureReadSnapshot(async tx => {
        if (getDbProviderFromEnv(process.env, "postgres") === "postgres") await tx.$executeRawUnsafe("SET LOCAL jit = off");
        return await read(tx);
    }, { transactionClass: "session-listing-read" });
}

export class SessionListCredentialScopeDeniedError extends Error {
    readonly code = 'credential_scope_denied';
    constructor() { super('credential_scope_denied'); }
}

export class SessionListInvalidCursorError extends Error {
    constructor() {
        super("Invalid cursor format");
        this.name = "SessionListInvalidCursorError";
    }
}

export class SessionListUnavailableQueryError extends Error {
    constructor(readonly reason: "audience" | "scope" | "following" | "coordinator") {
        super(`Session list query ${reason} producer is unavailable`);
        this.name = "SessionListUnavailableQueryError";
    }
}

export async function readSessionListOwnerAccountModes(rows: readonly Readonly<{
    accountId: string;
    metadataLayoutVersion?: number | null;
}>[], reader: Pick<Tx, "account"> = db): Promise<ReadonlyMap<string, SessionMetadataOwnerAccountMode>> {
    return await readSessionMetadataOwnerAccountModes(
        reader,
        rows.filter((session) => requiresSessionMetadataOwnerAccountMode({ session })).map((session) => session.accountId),
    );
}

type LegacySessionListSource = Readonly<{
    kind: "legacy";
    storage: "active" | "archived";
    activeOnly?: boolean;
    cursor?: string;
    attentionCursor?: string;
    limit?: number;
    includeAttention?: boolean;
    includeActive?: boolean;
    includePinned?: boolean;
    pendingActivation?: "waiting";
}>;

type FilteredSessionListSource = Readonly<{
    kind: "query";
    query: SessionListQueryV1;
}>;

type EmbedFilteredSessionListSource = Readonly<{
    kind: "embed";
    query: SessionListQueryV1;
    embedTokenId: string;
}>;
type AccountSessionListSource = LegacySessionListSource | FilteredSessionListSource;
type SessionListSource = AccountSessionListSource | EmbedFilteredSessionListSource;

// The HTTP serializer checks the wire row after request-specific projection.
type AccountSessionListQueryPage = Omit<SessionListQueryResponseV1, "sessions"> & Pick<V2SessionListResponse, "sessions">;
type AccountSessionListPage = V2SessionListResponse | AccountSessionListQueryPage | SessionRuntimeManagedSubtreeListResponseV1;
type SessionListParams<Source extends SessionListSource> = Readonly<{
    userId: string;
    authentication: SessionAccessAuthentication;
    source: Source;
    rowRepresentabilityWhere: Prisma.SessionWhereInput;
    timing: ReturnType<typeof createV2SessionListServerTiming>;
    retentionEnv?: NodeJS.ProcessEnv;
}>;
/** One service owns legacy and strict-query cursor, row, pin and attention mechanics. */
export function listSessionsForAccount(params: SessionListParams<LegacySessionListSource>): Promise<V2SessionListResponse | null>;
export function listSessionsForAccount(params: SessionListParams<FilteredSessionListSource>): Promise<AccountSessionListQueryPage | SessionRuntimeManagedSubtreeListResponseV1 | null>;
export function listSessionsForAccount(params: SessionListParams<FilteredSessionListSource | EmbedFilteredSessionListSource>): Promise<AccountSessionListQueryPage | SessionRuntimeManagedSubtreeListResponseV1 | SessionEmbedFilteredListResponseV1 | null>;
export function listSessionsForAccount(params: SessionListParams<AccountSessionListSource>): Promise<AccountSessionListPage | null>;
export function listSessionsForAccount(params: SessionListParams<SessionListSource>): Promise<AccountSessionListPage | SessionEmbedFilteredListResponseV1 | null>;
export async function listSessionsForAccount(params: SessionListParams<SessionListSource>): Promise<AccountSessionListPage | SessionEmbedFilteredListResponseV1 | null> {
    const source = params.source;
    if (params.authentication.sessionRuntimePrincipal) {
        if (source.kind !== 'query') throw new SessionListCredentialScopeDeniedError();
        return await listSessionRuntimeManagedSubtree({ ...params, source });
    }
    if (source.kind !== "legacy") return await listFilteredSessionsForAccount({ ...params, source });
    return await listLegacySessionsForAccount({ ...params, source });
}

type SharedListingSnapshot = Readonly<{
    tx: Tx;
    now: number;
    linkedActiveIds?: ReadonlySet<string>;
    ruleRows: AccountFollowRuleProjectionRows;
    ruleReceiverCounts: ReturnType<typeof projectAccountFollowRuleReceiverCounts>;
    readLeavingNotice: AccountLeavingNoticeReader;
}>;

/** The ordinary owner-or-direct listing (`GET /v2/sessions` and its active/archived siblings). */
async function listLegacySessionsForAccount(params: Readonly<{
    userId: string;
    authentication: SessionAccessAuthentication;
    source: LegacySessionListSource;
    rowRepresentabilityWhere: Prisma.SessionWhereInput;
    timing: ReturnType<typeof createV2SessionListServerTiming>;
    retentionEnv?: NodeJS.ProcessEnv;
}>, snapshot?: SharedListingSnapshot): Promise<V2SessionListResponse | null> {
    const source = params.source;
    const read = async (tx: Tx) => {
        const observationCursor = await readSessionObservationCursorInTx(tx, params.userId, params.authentication);
        const now = snapshot?.now ?? Date.now();
        const accessResolution = {
            ...await resolveLegacySessionPageAccessQueryInTx(tx, {
                accountId: params.userId,
                capability: "readTranscript",
            }),
            qualifiedTeamIds: new Set<string>(),
        };
        const withinWhere = await resolveApiTokenSessionTargetsWhereInTx(tx, { accountId: params.userId, authentication: params.authentication });
        const ruleRows = snapshot ? snapshot.ruleRows : await readAccountFollowRuleProjectionRowsInTx(tx, {
            accountId: params.userId, authentication: params.authentication,
        });
        const ruleReceiverCounts = snapshot ? snapshot.ruleReceiverCounts : projectAccountFollowRuleReceiverCounts(ruleRows);
        const readSource: SessionListReadSource = {
            kind: "effective",
            reader: tx,
            baseWhere: conjoinSessionListWhereInputs(accessResolution.where, withinWhere),
            baseWhereBranches: accessResolution.queryBranches.map(branch => conjoinSessionListWhereInputs(branch, withinWhere)),
            accessMode: "legacy_owner_or_direct",
            qualifiedTeamIds: accessResolution.qualifiedTeamIds,
            discussionReader: tx,
            ruleRows,
        };
        const linkedActiveIds = source.activeOnly || (source.includeActive && !source.cursor && !source.attentionCursor)
            ? snapshot?.linkedActiveIds ?? await readActiveExternalLinkedInputAuthority(params.userId, tx)
            : undefined;
        const where = conjoinSessionListWhereInputs(
            source.activeOnly
                ? createLegacyActiveSessionListWhere(now, linkedActiveIds)
                : createSessionListStorageWhere(source.storage),
            params.rowRepresentabilityWhere,
            source.pendingActivation === "waiting"
                ? { accountId: params.userId, pendingActivationStatus: "waiting" }
                : undefined,
        );
        const needsAttentionWhere = source.storage === "active"
            && (source.includeAttention === true || source.attentionCursor !== undefined);
        const attentionQuery = needsAttentionWhere
            ? createSessionPersonalAttentionQueryInTx(tx, {
                accountId: params.userId,
                authentication: params.authentication,
                qualifiedTeamIds: accessResolution.qualifiedTeamIds,
                now,
                captureObservedDiscussionFacts: true,
            })
            : undefined;
        const page = await listSessionRowsForAccount({
            ...params,
            storage: source.storage,
            activeOnly: source.activeOnly,
            linkedActiveIds,
            cursor: source.cursor,
            attentionCursor: source.attentionCursor,
            limit: source.limit,
            includeAttention: source.includeAttention,
            includeActive: source.includeActive,
            includePinned: source.includePinned,
            where,
            readSource,
            attentionWhere: attentionQuery?.candidateWhere,
            attentionRowAdmission: attentionQuery?.admitRows,
            observedAttentionDiscussionFacts: attentionQuery?.observedDiscussionFacts,
            observedAttentionFailureSequences: attentionQuery?.observedFailureSequences,
            now,
        });
        if (!page) return null;
        const leavingSessions = await projectAccountLeavingSessionDeadlinesInTx(
            tx, page.sessions, params.userId, new Date(now), params.retentionEnv, snapshot?.readLeavingNotice,
        );
        return {
            ...page,
            observationCursor,
            sessions: await projectSessionManagerForRowsInTx(tx, {
                accountId: params.userId,
                authentication: params.authentication,
                sessions: leavingSessions,
                accessMode: "legacy_owner_or_direct",
                nowMs: now,
                ruleReceiverCounts,
                withinWhere,
            }),
        };
    };
    return snapshot ? await read(snapshot.tx) : await captureSessionListingSnapshot(tx =>
        params.timing.measureAsync("snapshot", () => read(tx)));
}

/**
 * The ordinary page as `GET /v2/sessions` emits it, with each row that is identical to
 * the query page's row of the same Session sent once, by id.
 */
function projectOrdinarySessionListPage(ordinary: V2SessionListResponse,
    queryRows: AccountSessionListQueryPage["sessions"]): SessionListOrdinaryPageV1 {
    // The ordinary page doesn't say which Teams a Session is shared with. That alone is no difference: the query row says it.
    const queryRowsById = new Map(queryRows.map(row => [row.id, row.effectiveAccess
        ? { ...row, effectiveAccess: { ...row.effectiveAccess, audienceContext: undefined } } : row]));
    const emitted = orderAsDeclared(V2SessionListResponseSchema, {
        ...ordinary,
        sessions: ordinary.sessions.filter(row => !isDeepStrictEqual(row, queryRowsById.get(row.id))),
    });
    return { ...emitted, sessionIds: ordinary.sessions.map(row => row.id) };
}

/** Restricted listing uses the canonical subtree, paging and shared row projection. */
async function listSessionRuntimeManagedSubtree(params: Readonly<{
    userId: string;
    authentication: SessionAccessAuthentication;
    source: FilteredSessionListSource;
    rowRepresentabilityWhere: Prisma.SessionWhereInput;
    timing: ReturnType<typeof createV2SessionListServerTiming>;
    retentionEnv?: NodeJS.ProcessEnv;
}>): Promise<SessionRuntimeManagedSubtreeListResponseV1> {
    const { query } = params.source;
    const principal = params.authentication.sessionRuntimePrincipal;
    if (!principal || principal.accountId !== params.userId || query.underSessionId !== principal.sessionId
        || query.scope !== 'all_accessible' || query.attention !== 'any'
        || query.audiences.include.length || query.audiences.exclude.length || query.tagIds.include.length || query.tagIds.exclude.length || query.folderIds?.length
        || query.projectKeys?.include.length || query.projectKeys?.exclude.length || query.projectKeys?.none
        || query.workspaceId !== undefined
        || query.coordinator !== undefined || query.membership !== undefined
        || query.includeAttention === true || query.attentionCursor !== undefined
        || query.ordinaryPage !== undefined
        || !query.includeInactive) throw new SessionListCredentialScopeDeniedError();
    const viewAccess = (sessionId: string) => projectSessionRuntimeManagedSubtreeAccess({ accountId: params.userId, sessionId });
    const { page, ownerAccountModes, supporterEnabled, admitted } = await captureSessionListingSnapshot(async tx => {
        const admitted = await readSessionManagedSubtreeInTx(tx, {
            accountId: params.userId, rootSessionId: principal.sessionId, authentication: params.authentication,
            allowSessionRuntimeManagedSubtreeRead: true,
        });
        if (!admitted.has(principal.sessionId)) throw new SessionListCredentialScopeDeniedError();
        const source: SessionListReadSource = { kind: 'effective', reader: tx,
            accessMode: 'effective_access_v1', baseWhere: conjoinSessionListWhereInputs(
                { id: { in: [...admitted.keys()] } }, createSessionListStorageWhere(query.storage), params.rowRepresentabilityWhere),
        };
        const cursor = query.cursor ? await resolveV2SessionListCursorForVisibleRows({ userId: params.userId,
            cursor: query.cursor, cursorRowWhere: {}, source }) : undefined;
        if (cursor === null) throw new SessionListInvalidCursorError();
        const rows = await findV2SessionListRows({ userId: params.userId, source, cursor,
            orderBy: V2_SESSION_LIST_ORDER_BY, take: (query.limit ?? SESSION_LIST_PAGE_DEFAULT_LIMIT) + 1 });
        const page = createV2SessionListRowPage({ rows, limit: query.limit ?? SESSION_LIST_PAGE_DEFAULT_LIMIT });
        const ownerAccountModes = await readSessionListOwnerAccountModes(page.rows, tx);
        const supporterEnabled = await readSessionResponsibilitySupporterDecision(page.rows, { tx, env: params.retentionEnv });
        return { page, ownerAccountModes, supporterEnabled, admitted };
    });
    return params.timing.measure("page", () => {
        const sessions = [];
        let metadataUpgradeRequiredCount = 0;
        for (const row of page.rows) {
            try {
                const { share: _share, ...session } = mapV2SessionCompactListRow({ row, userId: params.userId, ownerAccountModes, supporterEnabled,
                    omitViewer: true, effectiveAccess: viewAccess(row.id) });
                const managerId = admitted.get(row.id);
                sessions.push(managerId ? { ...session, manager: { sessionId: managerId } } : session);
            } catch (error) {
                if (!isSessionMetadataPrivacyUpgradeRequiredError(error)) throw error;
                metadataUpgradeRequiredCount += 1;
            }
        }
        return SessionRuntimeManagedSubtreeListResponseV1Schema.parse({ sessions, nextCursor: page.nextCursor, hasNext: page.hasNext,
            attentionNextCursor: null, attentionHasNext: false,
            ...(metadataUpgradeRequiredCount ? { metadataUpgradeRequiredCount } : {}) });
    });
}

async function listSessionRowsForAccount(params: Readonly<{
    userId: string;
    authentication: SessionAccessAuthentication;
    storage: "active" | "archived";
    activeOnly?: boolean;
    linkedActiveIds?: ReadonlySet<string>;
    cursor?: string;
    attentionCursor?: string;
    limit?: number;
    includeAttention?: boolean;
    includeActive?: boolean;
    includePinned?: boolean;
    where: Prisma.SessionWhereInput;
    readSource?: SessionListReadSource;
    attentionWhere?: Prisma.SessionWhereInput;
    rowAdmission?: SessionListRowAdmission;
    attentionRowAdmission?: SessionListRowAdmission;
    observedAttentionDiscussionFacts?: ReadonlyMap<string, SessionPersonalDiscussionFacts>;
    observedAttentionFailureSequences?: ReadonlyMap<string, number | null>;
    now?: number;
    rowRepresentabilityWhere: Prisma.SessionWhereInput;
    timing: ReturnType<typeof createV2SessionListServerTiming>;
    retentionEnv?: NodeJS.ProcessEnv;
}>): Promise<V2SessionListResponse | null> {
    const { userId, timing, where } = params;
    const limit = params.limit ?? SESSION_LIST_PAGE_DEFAULT_LIMIT;
    const metadataReader = params.readSource?.reader ?? db;
    const readAdmission = params.readSource
        ? { source: params.readSource }
        : { authentication: params.authentication };

    if (params.activeOnly) {
        const rows = await attachSessionPendingFromOthersInTx(params.readSource?.discussionReader ?? db, await timing.measureAsync("query", () => findV2SessionListRows({
            userId, where, ...readAdmission, orderBy: V2_ACTIVE_SESSION_LIST_ORDER_BY, take: limit,
        })), [userId]);
        const ownerAccountModes = await readSessionListOwnerAccountModes(rows, metadataReader);
        const discussionFacts = await readSessionListViewerDiscussionFacts(
            rows,
            userId,
            params.authentication,
            params.readSource?.discussionReader,
            params.observedAttentionDiscussionFacts,
        );
        const otherNamedCollaboratorFacts = await readSessionListOtherNamedCollaboratorFacts(rows, userId, params.readSource?.discussionReader);
        const latestFailureSequences = await loadSessionLatestFailureSequencesInTx(params.readSource?.discussionReader ?? db, rows, params.observedAttentionFailureSequences);
        const ruleReadStates = await loadSessionRuleReadStatesInTx(params.readSource?.discussionReader ?? db,
            { accountId: userId, authentication: params.authentication, rows, ruleRows: params.readSource?.ruleRows });
        const supporterEnabled = await readSessionResponsibilitySupporterDecision(rows, { tx: params.readSource?.discussionReader, env: params.retentionEnv });
        const externalLinkedRuntimeBound = await readExternalLinkedInputAuthority(rows, userId, params.readSource?.discussionReader, params.linkedActiveIds);
        return timing.measure("page", () => ({ ...mapV2SessionListRows({
            externalLinkedRuntimeBound,
            rows, userId, supporterEnabled, ownerAccountModes, discussionFacts, otherNamedCollaboratorFacts, latestFailureSequences, ruleReadStates, ruleRows: params.readSource?.ruleRows,
            qualifiedTeamIds: params.readSource?.qualifiedTeamIds,
            accessMode: params.readSource?.accessMode,
            now: params.now,
        }) }));
    }

    if (params.attentionCursor) {
        const cursor = await timing.measureAsync("cursor", () => resolveV2SessionListCursorForVisibleRows({
            userId,
            cursor: params.attentionCursor,
            // An attention continuation identifies the last candidate examined,
            // which may itself have been rejected by the personal projector.
            // Validate it against the candidate corpus, never the admitted rows.
            cursorRowWhere: conjoinSessionListWhereInputs(where, params.attentionWhere),
            ...(params.readSource
                ? { source: params.readSource }
                : { authentication: params.authentication }),
        }));
        if (!cursor) throw new SessionListInvalidCursorError();
        const page = await createV2SessionAttentionPage({
            userId,
            authentication: params.authentication,
            where,
            cursor,
            candidateLimit: limit,
            source: params.readSource,
            attentionWhere: params.attentionWhere,
            rowAdmission: params.attentionRowAdmission,
            now: params.now,
            timing: timing.initialPageTiming(),
        });
        const ownerAccountModes = await readSessionListOwnerAccountModes(page.rows, metadataReader);
        const discussionFacts = await readSessionListViewerDiscussionFacts(
            page.rows,
            userId,
            params.authentication,
            params.readSource?.discussionReader,
            params.observedAttentionDiscussionFacts,
        );
        const otherNamedCollaboratorFacts = await readSessionListOtherNamedCollaboratorFacts(page.rows, userId, params.readSource?.discussionReader);
        const latestFailureSequences = await loadSessionLatestFailureSequencesInTx(params.readSource?.discussionReader ?? db, page.rows, params.observedAttentionFailureSequences);
        const ruleReadStates = await loadSessionRuleReadStatesInTx(params.readSource?.discussionReader ?? db,
            { accountId: userId, authentication: params.authentication, rows: page.rows, ruleRows: params.readSource?.ruleRows });
        const supporterEnabled = await readSessionResponsibilitySupporterDecision(page.rows, { tx: params.readSource?.discussionReader, env: params.retentionEnv });
        const rows = await attachSessionPendingFromOthersInTx(params.readSource?.discussionReader ?? db, page.rows, [userId]);
        const externalLinkedRuntimeBound = await readExternalLinkedInputAuthority(rows, userId, params.readSource?.discussionReader, params.linkedActiveIds);
        return {
            ...mapV2SessionListRows({
                externalLinkedRuntimeBound,
                rows, userId, supporterEnabled, ownerAccountModes, discussionFacts, otherNamedCollaboratorFacts, latestFailureSequences, ruleReadStates, ruleRows: params.readSource?.ruleRows,
                qualifiedTeamIds: params.readSource?.qualifiedTeamIds,
                accessMode: params.readSource?.accessMode,
                now: params.now,
            }),
            nextCursor: null,
            hasNext: false,
            attentionNextCursor: page.attentionNextCursor,
            attentionHasNext: page.attentionHasNext,
        };
    }

    const pinnedSessionIds = params.storage === "active" && !params.cursor && params.includePinned !== false
        ? await timing.measureAsync("cursor", () => fetchSessionOrganizationPinnedSessionIds(
            userId,
            params.authentication,
            params.readSource ? {
                reader: params.readSource.reader,
                sessionWhere: conjoinSessionListWhereInputs(params.readSource.baseWhere, where),
            } : undefined,
        ))
        : [];
    let cursor: V2SessionListCursorV2 | undefined;
    if (params.cursor) {
        const decoded = await timing.measureAsync("cursor", () => resolveV2SessionListCursorForVisibleRows({
            userId, cursor: params.cursor, cursorRowWhere: where, ...readAdmission,
            rowAdmission: params.rowAdmission,
        }));
        if (!decoded) throw new SessionListInvalidCursorError();
        cursor = decoded;
    }
    const page = await timing.measureAsync("query", () => findV2SessionListCandidatePage({
        userId, where, cursor, ...readAdmission, orderBy: V2_SESSION_LIST_ORDER_BY, limit,
        candidateLimit: params.rowAdmission ? resolveV2SessionListCandidateWindowLimit(Boolean(params.cursor)) : limit,
        rowAdmission: params.rowAdmission,
        onCandidatesExamined: params.rowAdmission ? timing.recordCandidates : undefined,
    }));
    const includeAttention = params.storage === "active" && !params.cursor && params.includeAttention === true;
    const includeActive = params.storage === "active" && !params.cursor && params.includeActive === true;
    if (!params.cursor && (pinnedSessionIds.length > 0 || includeAttention || includeActive)) {
        return await createV2SessionListInitialPage({
            userId,
            authentication: params.authentication,
            where,
            readOwnerAccountModes: (accountIds) => readSessionMetadataOwnerAccountModes(metadataReader, accountIds),
            readViewerDiscussionFacts: (pageRows) => readSessionListViewerDiscussionFacts(
                pageRows,
                userId,
                params.authentication,
                params.readSource?.discussionReader,
                params.observedAttentionDiscussionFacts,
            ),
            readOtherNamedCollaboratorFacts: (pageRows) => readSessionListOtherNamedCollaboratorFacts(pageRows, userId, params.readSource?.discussionReader),
            attachPendingFromOthers: (pageRows) => attachSessionPendingFromOthersInTx(params.readSource?.discussionReader ?? db, pageRows, [userId]),
            readLatestFailureSequences: (pageRows) => loadSessionLatestFailureSequencesInTx(params.readSource?.discussionReader ?? db, pageRows, params.observedAttentionFailureSequences),
            readRuleReadStates: (pageRows) => loadSessionRuleReadStatesInTx(params.readSource?.discussionReader ?? db,
                { accountId: userId, authentication: params.authentication, rows: pageRows, ruleRows: params.readSource?.ruleRows }),
            pageRows: page.rows,
            page,
            limit,
            pinnedSessionIds,
            includeAttentionRows: includeAttention,
            includeActiveRows: includeActive,
            activeRowsLimit: V2_ACTIVE_SESSION_LIST_ROW_LIMIT,
            linkedActiveIds: params.linkedActiveIds,
            source: params.readSource,
            attentionWhere: params.attentionWhere,
            rowAdmission: params.rowAdmission,
            attentionRowAdmission: params.attentionRowAdmission,
            now: params.now,
            timing: timing.initialPageTiming(),
        });
    }
    const ownerAccountModes = await readSessionListOwnerAccountModes(page.rows, metadataReader);
    const discussionFacts = await readSessionListViewerDiscussionFacts(
        page.rows,
        userId,
        params.authentication,
        params.readSource?.discussionReader,
        params.observedAttentionDiscussionFacts,
    );
    const otherNamedCollaboratorFacts = await readSessionListOtherNamedCollaboratorFacts(page.rows, userId, params.readSource?.discussionReader);
    const latestFailureSequences = await loadSessionLatestFailureSequencesInTx(params.readSource?.discussionReader ?? db, page.rows, params.observedAttentionFailureSequences);
    const ruleReadStates = await loadSessionRuleReadStatesInTx(params.readSource?.discussionReader ?? db,
        { accountId: userId, authentication: params.authentication, rows: page.rows, ruleRows: params.readSource?.ruleRows });
    const supporterEnabled = await readSessionResponsibilitySupporterDecision(page.rows, { tx: params.readSource?.discussionReader, env: params.retentionEnv });
    const rows = await attachSessionPendingFromOthersInTx(params.readSource?.discussionReader ?? db, page.rows, [userId]);
    const externalLinkedRuntimeBound = await readExternalLinkedInputAuthority(rows, userId, params.readSource?.discussionReader, params.linkedActiveIds);
    return timing.measure("page", () => ({
        ...mapV2SessionListRows({
            externalLinkedRuntimeBound,
            rows, userId, supporterEnabled, ownerAccountModes, discussionFacts, otherNamedCollaboratorFacts, latestFailureSequences, ruleReadStates, ruleRows: params.readSource?.ruleRows,
            qualifiedTeamIds: params.readSource?.qualifiedTeamIds,
            accessMode: params.readSource?.accessMode,
            now: params.now,
        }),
        nextCursor: page.nextCursor,
        hasNext: page.hasNext,
    }));
}

export async function countScopedTeamSessionsInTx(tx: Tx, params: Readonly<{
    actorAccountId: string; sharedWithTeamId: string; authentication: SessionAccessAuthentication;
    storage?: 'active' | 'archived';
}>): Promise<Readonly<{ ok: true; count: number }> | Readonly<{ ok: false; error: 'audience' }>> {
    if (!isSessionCollaborationEnabled()) return { ok: false, error: 'audience' };
    const access = await resolveEffectiveSessionAccessWhere({ tx, accountId: params.actorAccountId,
        capability: 'readTranscript', mode: 'effective_access_v1', authentication: params.authentication });
    const audience = await createApplicableAudienceWhere({ tx, accountId: params.actorAccountId,
        audiences: { include: [{ kind: 'team', teamId: params.sharedWithTeamId }], exclude: [] }, authentication: params.authentication,
        collectiveAccessSnapshot: access.collectiveAccessSnapshot });
    return { ok: true, count: await tx.session.count({ where: conjoinSessionListWhereInputs(
        access.where, audience, createSessionListStorageWhere(params.storage ?? 'active'),
    ) }) };
}

async function listFilteredSessionsForAccount(params: Readonly<{
    userId: string;
    authentication: SessionAccessAuthentication;
    source: FilteredSessionListSource | EmbedFilteredSessionListSource;
    rowRepresentabilityWhere: Prisma.SessionWhereInput;
    timing: ReturnType<typeof createV2SessionListServerTiming>;
    retentionEnv?: NodeJS.ProcessEnv;
}>): Promise<AccountSessionListQueryPage | SessionEmbedFilteredListResponseV1 | null> {
    const { query } = params.source;
    const embedTokenId = params.source.kind === "embed" ? params.source.embedTokenId : undefined;
    // Decided before the listing transaction opens, on the Home-effective configuration.
    const membershipFilter = query.membership?.mode === 'filter_or_manual' ? query.membership.filter : undefined;
    const followingAvailable = (query.scope === 'following' || membershipFilter?.scope === 'following')
        ? await isServerFeatureEnabledForHome('sessions.following') : true;
    const collaborationAvailable = isSessionCollaborationEnabled();
    if (query.scope === "following" && !followingAvailable) {
        throw new SessionListUnavailableQueryError("following");
    }
    if ([...query.audiences.include, ...query.audiences.exclude].some((audience) => audience.kind !== "outside_teams")
        && !collaborationAvailable) {
        throw new SessionListUnavailableQueryError("audience");
    }

    return await captureSessionListingSnapshot(async (tx) => await params.timing.measureAsync("snapshot", async () => {
        const accessResolution = await resolveEffectiveSessionAccessWhere({
            tx,
            accountId: params.userId,
            capability: "readTranscript",
            mode: "effective_access_v1",
            authentication: params.authentication,
        });
        const withinWhere = await resolveApiTokenSessionTargetsWhereInTx(tx, { accountId: params.userId, authentication: params.authentication });
        // Apply the exact-Session key reader's eligible corpus before filters and keyset paging.
        const embedKeyWhere: Prisma.SessionWhereInput | undefined = embedTokenId === undefined ? undefined : {
            accountId: params.userId,
            encryptionMode: 'e2ee',
            metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
            dataKeyEnvelopes: { some: { recipientAccountId: params.userId } },
            embedDataKeyEnvelopes: { some: { embedTokenId, encryptedDataKey: { not: null } } },
        };
        const accessWhere = conjoinSessionListWhereInputs(accessResolution.where, withinWhere, embedKeyWhere);
        const audienceWhere = await createApplicableAudienceWhere({
            tx,
            accountId: params.userId,
            audiences: query.audiences,
            authentication: params.authentication,
            collectiveAccessSnapshot: accessResolution.collectiveAccessSnapshot,
        });
        const now = Date.now();
        const ruleRows = await readAccountFollowRuleProjectionRowsInTx(tx, {
            accountId: params.userId, authentication: params.authentication,
            collectiveAccessSnapshot: accessResolution.collectiveAccessSnapshot,
        });
        const defaultFollowWheres = createAccountDefaultFollowWheres({ accountId: params.userId,
            preferences: readAccountDefaultFollowPreferences(ruleRows),
            recipientRelationships: accessResolution.recipientRelationships,
            // My work already holds assigned and directly shared Sessions.
            triggers: ['team', 'group'] });
        let scopeWhere;
        let scopeWhereBranches;
        try {
            const scope = await createSessionListScope({ tx, accountId: params.userId, authentication: params.authentication, scope: query.scope, defaultFollowWheres });
            scopeWhereBranches = createSessionListScopeQueryBranches(scope.personalWhere, scope.sharedWheres);
            scopeWhere = scope.where;
        } catch {
            throw new SessionListUnavailableQueryError("scope");
        }
        const needsAttentionWhere = query.attention === "needs_my_attention"
            || !query.includeInactive
            || query.includeAttention === true
            || query.attentionCursor !== undefined;
        const attentionQuery = createSessionPersonalAttentionQueryInTx(tx, {
            accountId: params.userId,
            authentication: params.authentication,
            qualifiedTeamIds: accessResolution.qualifiedTeamIds,
            now,
            captureObservedDiscussionFacts: true,
        });
        const attentionWhere = needsAttentionWhere
            ? attentionQuery.candidateWhere
            : { id: { in: [] } };
        const linkedActiveIds = !query.includeInactive
            ? await readActiveExternalLinkedInputAuthority(params.userId, tx)
            : undefined;
        const admitAttentionRows: SessionListRowAdmission = attentionQuery.admitRows;
        const attentionRowAdmission: SessionListRowAdmission | undefined = query.attention === "needs_my_attention"
            ? admitAttentionRows
            : !query.includeInactive
                ? async (rows) => {
                    // Publication decides liveness, not the raw stored column:
                    // a row that projects `active: false` must earn its place
                    // through attention like any other inactive row.
                    const isPublishedActive = (row: typeof rows[number]) => (
                        row.active && (hasSessionTranscriptPublicationLiveFacts(row) || linkedActiveIds?.has(row.id))
                    );
                    const inactiveRows = rows.filter((row) => !isPublishedActive(row));
                    if (inactiveRows.length === 0) return rows;
                    const admittedInactiveIds = new Set(
                        (await admitAttentionRows(inactiveRows)).map((row) => row.id),
                    );
                    return rows.filter((row) => isPublishedActive(row) || admittedInactiveIds.has(row.id));
                }
                : undefined;
        if (query.accountFollowCandidates) {
            const candidates = await resolveAccountFollowCandidateWhereInTx(tx, params.userId, ruleRows, accessResolution.recipientRelationships);
            if (candidates) {
                scopeWhere = conjoinSessionListWhereInputs(scopeWhere, candidates);
                scopeWhereBranches = [scopeWhere];
            }
        }
        const ruleReceiverCounts = projectAccountFollowRuleReceiverCounts(ruleRows);
        const admitCoordinators: SessionListRowAdmission = async rows => {
            const projected = await projectSessionManagerForRowsInTx(tx, {
                accountId: params.userId, authentication: params.authentication, sessions: rows,
                accessMode: 'effective_access_v1', collectiveAccessSnapshot: accessResolution.collectiveAccessSnapshot,
                nowMs: now, ruleReceiverCounts, withinWhere,
            });
            const selected = new Set<string>();
            for (const row of projected) {
                const coordinator = deriveSessionCoordinatorV1(row);
                // The manager projection already admitted both sides of this
                // relation. Keep ordinary workers as their coordinator's context.
                if (coordinator === true || readSessionManagerSessionIdV1(row) !== null) selected.add(row.id);
            }
            return rows.filter(row => selected.has(row.id));
        };
        const outerRowAdmission: SessionListRowAdmission | undefined = query.coordinator === undefined ? attentionRowAdmission
            : async rows => admitCoordinators(attentionRowAdmission ? await attentionRowAdmission(rows) : rows);
        const outerAttentionAdmission: SessionListRowAdmission = query.coordinator === undefined ? admitAttentionRows
            : async rows => admitCoordinators(await admitAttentionRows(rows));
        let membershipUnavailableReason: SessionListUnavailableQueryError['reason'] | undefined;
        let smartWhere: Prisma.SessionWhereInput = { id: { in: [] } };
        if (membershipFilter) {
            if (membershipFilter.scope === 'following' && !followingAvailable) {
                membershipUnavailableReason = 'following';
            } else if ([...membershipFilter.audiences.include, ...membershipFilter.audiences.exclude].some(audience => audience.kind !== 'outside_teams') && !collaborationAvailable) {
                membershipUnavailableReason = 'audience';
            } else {
                let smartScopeWhere: Prisma.SessionWhereInput | undefined;
                try {
                    smartScopeWhere = await createSessionListScopeWhere({ tx, accountId: params.userId, authentication: params.authentication, scope: membershipFilter.scope, defaultFollowWheres });
                } catch {
                    membershipUnavailableReason = 'scope';
                }
                if (smartScopeWhere) {
                    const smartAudienceWhere = await createApplicableAudienceWhere({
                        tx, accountId: params.userId, audiences: membershipFilter.audiences,
                        authentication: params.authentication,
                        collectiveAccessSnapshot: accessResolution.collectiveAccessSnapshot,
                    });
                    const smartSubtreeWhere: Prisma.SessionWhereInput = membershipFilter.underSessionId
                        ? { id: { in: await readSessionManagedSubtreeSessionIdsInTx(tx, {
                            accountId: params.userId, rootSessionId: membershipFilter.underSessionId,
                            authentication: params.authentication,
                            collectiveAccessSnapshot: accessResolution.collectiveAccessSnapshot,
                            withinWhere,
                        }) } } : {};
                    smartWhere = conjoinSessionListWhereInputs(createFilteredSessionListWhere({
                        accountId: params.userId,
                        query: { v: 1, storage: query.storage, includeInactive: true, ...membershipFilter },
                        accessWhere: {}, scopeWhere: smartScopeWhere, audienceWhere: smartAudienceWhere,
                        attentionWhere: attentionQuery.candidateWhere,
                    }), smartSubtreeWhere);
                }
            }
        }
        const membership = query.membership;
        const membershipWhere: Prisma.SessionWhereInput | undefined = membership ? { OR: [
            smartWhere,
            membership.tagIds.length ? createSessionViewerTagWhere({ accountId: params.userId, tagIds: { include: membership.tagIds, exclude: [] } })
                : { id: { in: [] } },
        ] } : undefined;
        const admitMembershipRows: SessionListRowAdmission | undefined = membership && membershipFilter
            && !membershipUnavailableReason && (membershipFilter.attention === 'needs_my_attention' || membershipFilter.coordinator)
            ? async rows => {
                const tags = await fetchSessionTagAssignmentsForAdmittedSessionsInTx(tx, params.userId, rows.map(row => row.id));
                const manualIds = new Set(rows.filter(row => tags.get(row.id)?.some(tag => membership.tagIds.includes(tag))).map(row => row.id));
                let smartRows = rows.filter(row => !manualIds.has(row.id));
                if (membershipFilter.attention === 'needs_my_attention') smartRows = [...await admitAttentionRows(smartRows)];
                if (membershipFilter.coordinator) smartRows = [...await admitCoordinators(smartRows)];
                const admittedIds = new Set(smartRows.map(row => row.id));
                return rows.filter(row => manualIds.has(row.id) || admittedIds.has(row.id));
            } : undefined;
        const rowAdmission: SessionListRowAdmission | undefined = admitMembershipRows
            ? async rows => {
                const admitted = await admitMembershipRows(rows);
                return outerRowAdmission ? await outerRowAdmission(admitted) : admitted;
            } : outerRowAdmission;
        const admitAttentionCandidates: SessionListRowAdmission = admitMembershipRows
            ? async rows => outerAttentionAdmission(await admitMembershipRows(rows)) : outerAttentionAdmission;
        const folderBranches = createSessionListFolderWhereBranches(params.userId, query,
            query.folderPlacement === 'withLead' ? conjoinSessionListWhereInputs(accessWhere, {
                OR: [{ accountId: params.userId }, createSessionTranscriptShareableWhere()],
            }) : undefined,
        );
        const folderWhere = folderBranches.length > 1 ? { OR: [...folderBranches] } : folderBranches[0];
        const baseWhere = createFilteredSessionListWhere({
            accountId: params.userId,
            query,
            accessWhere,
            scopeWhere,
            audienceWhere,
            attentionWhere,
            folderWhere,
            linkedActiveIds,
        });
        const subtreeWhere: Prisma.SessionWhereInput = query.underSessionId
            ? { id: { in: await readSessionManagedSubtreeSessionIdsInTx(tx, {
                accountId: params.userId,
                rootSessionId: query.underSessionId,
                authentication: params.authentication,
                collectiveAccessSnapshot: accessResolution.collectiveAccessSnapshot,
                withinWhere,
            }) } }
            : {};
        const readSource: SessionListReadSource = {
            kind: "effective",
            reader: tx,
            baseWhere: conjoinSessionListWhereInputs(baseWhere, membershipWhere, subtreeWhere, params.rowRepresentabilityWhere),
            baseWhereBranches: scopeWhereBranches
                .flatMap(scopeBranch => (folderBranches.length ? folderBranches : [undefined]).map(folderWhere => conjoinSessionListWhereInputs(
                    createFilteredSessionListWhere({ accountId: params.userId, query, accessWhere,
                        scopeWhere: scopeBranch, audienceWhere, attentionWhere, folderWhere, linkedActiveIds }),
                    membershipWhere, subtreeWhere, params.rowRepresentabilityWhere,
                ))),
            accessMode: "effective_access_v1",
            qualifiedTeamIds: accessResolution.qualifiedTeamIds,
            collectiveAccessSnapshot: accessResolution.collectiveAccessSnapshot,
            discussionReader: tx,
            ruleRows,
        };
        const page = await listSessionRowsForAccount({
            userId: params.userId,
            authentication: params.authentication,
            storage: query.storage,
            cursor: query.cursor,
            attentionCursor: query.attentionCursor,
            limit: query.limit,
            linkedActiveIds,
            includeAttention: embedTokenId === undefined ? query.includeAttention : false,
            // A pinned row would come again at its own place, and an Embed gets no more than the limit.
            includePinned: embedTokenId === undefined,
            where: {},
            readSource,
            attentionWhere,
            rowAdmission,
            attentionRowAdmission: admitAttentionCandidates,
            observedAttentionDiscussionFacts: attentionQuery.observedDiscussionFacts,
            observedAttentionFailureSequences: attentionQuery.observedFailureSequences,
            now,
            rowRepresentabilityWhere: params.rowRepresentabilityWhere,
            timing: params.timing,
        });
        if (!page) return null;
        if (embedTokenId !== undefined) return {
            sessionIds: page.sessions.map(row => row.id),
            nextCursor: page.nextCursor ?? null,
            hasNext: page.hasNext ?? false,
        };
        const tagAssignments = membership
            ? await fetchSessionTagAssignmentsForAdmittedSessionsInTx(tx, params.userId, page.sessions.map(row => row.id))
            : undefined;
        const readLeavingNotice = createTxAccountLeavingNoticeReader(
            tx, params.userId, new Date(now), params.retentionEnv,
        );
        const leavingSessions = await projectAccountLeavingSessionDeadlinesInTx(
            tx, page.sessions, params.userId, new Date(now), params.retentionEnv, readLeavingNotice,
        );
        const sessions = await projectSessionManagerForRowsInTx(tx, {
                accountId: params.userId,
                authentication: params.authentication,
                sessions: leavingSessions,
                accessMode: "effective_access_v1",
                collectiveAccessSnapshot: accessResolution.collectiveAccessSnapshot,
                nowMs: now,
                ruleReceiverCounts,
                withinWhere,
            });
        const response: AccountSessionListQueryPage = {
            sessions: tagAssignments ? sessions.map(session => ({ ...session,
                // The Account query's compact row selector includes the viewer projection.
                viewer: { ...session.viewer!, tagIds: tagAssignments.get(session.id) ?? [] },
            })) : sessions,
            ...(membershipUnavailableReason ? { membershipUnavailableReason } : {}),
            nextCursor: page.nextCursor ?? null,
            hasNext: page.hasNext ?? false,
            attentionNextCursor: page.attentionNextCursor ?? null,
            attentionHasNext: page.attentionHasNext ?? false,
            ...(page.metadataUpgradeRequiredCount !== undefined
                ? { metadataUpgradeRequiredCount: page.metadataUpgradeRequiredCount }
                : {}),
        };
        const { ordinaryPage } = query;
        if (!ordinaryPage) return response;
        // Membership, cursors and access stay page-specific. Both pages use the
        // same observation, wall clock and private rule facts.
        const ordinary = await listLegacySessionsForAccount({ ...params, source: {
            kind: "legacy", storage: "active", limit: ordinaryPage.limit, includeAttention: ordinaryPage.includeAttention,
            includeActive: ordinaryPage.includeActive,
        } }, { tx, now, ruleRows, ruleReceiverCounts, readLeavingNotice, linkedActiveIds });
        return ordinary && { ...response, ordinary: projectOrdinarySessionListPage(ordinary, response.sessions) };
    }));
}
