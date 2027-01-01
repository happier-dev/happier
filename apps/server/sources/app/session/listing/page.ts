import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { conjoinSessionListWhereInputs } from "./query";
import { createAccountRecipientEnvelopeReadinessReadScope } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import type { Prisma } from "@prisma/client";

import { decodeV2SessionListCursorV1, decodeV2SessionListCursorV2, encodeV2SessionListCursorV2, type V2SessionListCursorV2 } from '@happier-dev/protocol/sessions/control/contract';
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import {
    captureReadSnapshot,
    hasReadSnapshotZeroGrants,
    isActiveReadSnapshotTx,
    recordReadSnapshotOwnerAccountCurrentness,
    recordReadSnapshotSessionRelationCounts,
    type ReadSnapshotOwnerAccountCurrentnessRow,
    type ReadSnapshotSessionRelationCounts,
} from "@/storage/captureReadSnapshot";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { buildSessionAccessWhere, resolveEffectiveSessionAccessWhere, type SessionCollectiveAccessSnapshot } from "@/app/session/access/sessionAccessWhere";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import {
    resolveCurrentSessionRecipientAccountIdsBySessionInTx,
    type CurrentSessionRecipientSessionRow,
} from "@/app/session/access/sessionRecipients";
import {
    collectSessionTranscriptVisibleRowsBeforeTake,
    createSessionTranscriptPublicationActivityQueryBranches,
    SESSION_TRANSCRIPT_PUBLICATION_SELECT,
} from "@/app/session/sessionTranscriptPublicationPolicy";
import type {
    SessionMetadataOwnerAccountMode,
} from "@/app/session/metadata/sessionMetadataRecipientProjection";
import {
    isSessionMetadataPrivacyUpgradeRequiredError,
    sessionMetadataOwnerAccountCurrentnessSelect,
} from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { iterateBoundedSessionPersonalAttentionRows, SESSION_PERSONAL_ATTENTION_SCAN_BATCH_SIZE } from "@/app/session/personal/attentionQuery";
import { createSessionPersonalAttentionProjectionSelect, type SessionPersonalAttentionProjectionRow } from "@/app/session/personal/projection";
import type { SessionRuleReadStates } from "@/app/session/personal/readState";
import { readAccountDefaultFollowPreferences, type AccountFollowRuleProjectionRows } from "@/app/session/follow/accountFollowRuleService";
import {
    loadSessionPersonalDiscussionFactsInTx,
    QUIET_SESSION_PERSONAL_DISCUSSION_FACTS,
    type SessionPersonalDiscussionFacts,
} from "@/app/session/personal/discussionFacts";
import {
    createV2SessionCompactListRowSelect,
    getV2SessionListEffectiveActivityAt,
    mapV2SessionCompactListRow,
    type V2SessionCompactListRow as V2SessionListRowCompat,
    SESSION_LIST_PROJECTION_FALLBACK_COLUMNS,
} from "./rows";

type V2SessionListMeaningfulActivityCursor = Readonly<{
    sessionId: string;
    meaningfulActivityAt: number;
}>;

type SessionListRowSelect = ReturnType<typeof createV2SessionCompactListRowSelect>;

const SESSION_LIST_ACTIVITY_SELECT = {
    id: true,
    createdAt: true,
    meaningfulActivityAt: true,
    ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
} as const satisfies Prisma.SessionSelect;

type SessionListActivityRow = Prisma.SessionGetPayload<{ select: typeof SESSION_LIST_ACTIVITY_SELECT }>;

export type SessionListReadSource = Readonly<{
    kind: "effective";
    reader: Pick<Tx, "session" | "sessionPin" | "account">;
    baseWhere: Prisma.SessionWhereInput;
    /** The same predicate's compiled scope union; only ordered merges split it. */
    baseWhereBranches?: readonly Prisma.SessionWhereInput[];
    accessMode: "effective_access_v1" | "legacy_owner_or_direct";
    qualifiedTeamIds?: ReadonlySet<string>;
    collectiveAccessSnapshot?: SessionCollectiveAccessSnapshot;
    discussionReader?: Tx;
    ruleRows?: AccountFollowRuleProjectionRows;
}>;

export type SessionListRowAdmission = <Row extends SessionPersonalAttentionProjectionRow>(
    rows: readonly Row[],
) => Promise<readonly Row[]>;

type FindV2SessionListRowsParams = Readonly<{
    userId: string;
    orderBy: Prisma.SessionOrderByWithRelationInput | Prisma.SessionOrderByWithRelationInput[];
    take?: number;
    where?: Prisma.SessionWhereInput;
    cursor?: V2SessionListMeaningfulActivityCursor;
    rowAdmission?: SessionListRowAdmission;
}> & (
    | Readonly<{ source: SessionListReadSource }>
    | Readonly<{ source?: undefined; authentication: SessionAccessAuthentication }>
);

async function withV2SessionListReadScope<Result>(
    params: FindV2SessionListRowsParams,
    readFrom: (
        reader: Pick<Tx, "session">,
        visibilityWhere: Prisma.SessionWhereInput,
        collectiveAccessSnapshot?: SessionCollectiveAccessSnapshot,
        visibilityWhereBranches?: readonly Prisma.SessionWhereInput[],
    ) => Promise<Result>,
): Promise<Result> {
    if (params.source) return await readFrom(
        params.source.reader, params.source.baseWhere, params.source.collectiveAccessSnapshot, params.source.baseWhereBranches,
    );
    return await captureReadSnapshot(async (tx) => {
        const access = await resolveEffectiveSessionAccessWhere({ tx, accountId: params.userId, capability: "readTranscript", mode: "effective_access_v1", authentication: params.authentication });
        return await readFrom(tx, access.where, access.collectiveAccessSnapshot, access.queryBranches);
    });
}

export async function findV2SessionListRows(params: FindV2SessionListRowsParams): Promise<V2SessionListRowCompat[]> {
    const { userId, orderBy, take, cursor } = params;
    return await withV2SessionListReadScope(params, async (reader, visibilityWhere, collectiveAccessSnapshot, visibilityWhereBranches) => {
        const read = (
            select: SessionListRowSelect,
            page: Readonly<{ cursor?: V2SessionListMeaningfulActivityCursor; take?: number }> = {},
        ) => usesEffectiveActivityOrdering(orderBy)
            ? findV2SessionListRowsByEffectiveActivity({
                reader,
                select,
                visibilityWhere,
                visibilityWhereBranches,
                where: params.where,
                cursor: page.cursor ?? cursor,
                take: page.take ?? take,
                userId,
            })
            : findV2SessionListRowsWithSelect({ reader, orderBy, select, visibilityWhere, where: params.where, take, userId });
        const readWithAdmission = async (select: SessionListRowSelect) => {
            if (!params.rowAdmission) return await read(select);
            if (!usesEffectiveActivityOrdering(orderBy) || take === undefined) {
                return [...await params.rowAdmission(await read(select))];
            }
            if (!Number.isSafeInteger(take) || take <= 0) return [];

            const admitted: V2SessionListRowCompat[] = [];
            for await (const rows of iterateBoundedSessionPersonalAttentionRows({
                initialCursor: cursor,
                readCandidates: async (page) => await read(select, page),
                cursorAfter: (candidates) => {
                    const lastCandidate = candidates[candidates.length - 1];
                    if (!lastCandidate) throw new Error("Attention candidate scan produced an empty cursor page");
                    return {
                    sessionId: lastCandidate.id,
                    meaningfulActivityAt: getV2SessionListEffectiveActivityAt(lastCandidate).getTime(),
                    };
                },
                admitCandidates: params.rowAdmission,
            })) {
                admitted.push(...rows);
                if (admitted.length >= take) break;
            }
            return admitted.slice(0, take);
        };
        const projectionContext = { userId, mode: params.source?.accessMode, collectiveAccessSnapshot };
        return await readWithAdmission(createV2SessionCompactListRowSelect(projectionContext));
    });
}

/**
 * One existing maximum-response-sized attention batch bounds admission work.
 * A short (even empty) exact page continues after the last examined candidate;
 * an output overflow instead continues after the last emitted row.
 */
export async function findV2SessionListCandidatePage(params: FindV2SessionListRowsParams & Readonly<{
    limit: number;
    candidateLimit?: number;
    onCandidatesExamined?: (count: number, limit: number) => void;
}>) {
    const { userId, limit, where, cursor, rowAdmission } = params;
    const candidateLimit = params.candidateLimit ?? Math.max(limit, SESSION_PERSONAL_ATTENTION_SCAN_BATCH_SIZE);
    return await withV2SessionListReadScope(params, async (reader, visibilityWhere, collectiveAccessSnapshot, visibilityWhereBranches) => {
        const candidates = await findV2SessionListActivityRows({
            reader, userId, where, cursor, visibilityWhere, visibilityWhereBranches, take: candidateLimit + 1,
        });
        const candidatePage = createV2SessionListRowPage({ rows: candidates, limit: candidateLimit });
        params.onCandidatesExamined?.(candidatePage.rows.length, candidateLimit);
        const projectionContext = { userId, mode: params.source?.accessMode, collectiveAccessSnapshot };

        const attentionRows: readonly SessionPersonalAttentionProjectionRow[] | null = rowAdmission && candidatePage.rows.length > 0
            ? await rowAdmission(await readV2SessionListRowsById(reader, candidatePage.rows, ids => reader.session.findMany({
                where: { id: { in: ids } },
                select: {
                    ...createSessionPersonalAttentionProjectionSelect(userId, projectionContext),
                    ...(isActiveReadSnapshotTx(reader) ? { _count: LISTING_SNAPSHOT_RELATION_COUNT_SELECT } : {}),
                },
            })))
            : null;
        const admitted = attentionRows ?? candidatePage.rows;
        const selected = admitted.slice(0, limit);
        const lastEmittedId = selected.at(-1)?.id;
        const { nextCursor, hasNext } = admitted.length > limit
            ? createV2SessionListRowPage({ rows: candidates, limit: candidates.findIndex(row => row.id === lastEmittedId) + 1 })
            : candidatePage;

        const rows = await hydrateV2SessionListRows(reader, createV2SessionCompactListRowSelect(projectionContext), selected);
        // Keep facts already read by the attention owner for the emitted rows.
        if (attentionRows) for (const [index, row] of rows.entries()) {
            const { pendingFromOthersCount, unansweredNativeRequestHeldByAwayMachine,
                openQuestionOfLostProcess, retainedNativeAnswerCounts } = attentionRows[index]!;
            Object.assign(row, { pendingFromOthersCount, unansweredNativeRequestHeldByAwayMachine,
                openQuestionOfLostProcess, retainedNativeAnswerCounts });
        }
        return { rows, nextCursor, hasNext };
    });
}

const LISTING_SNAPSHOT_RELATION_COUNT_SELECT = {
    select: {
        grants: true,
        followSourceEdges: { where: { relation: "manager" } },
        followDestinationEdges: { where: { relation: "manager" } },
    },
} as const;

function withListingSnapshotSelect(select: SessionListRowSelect, reader: unknown): SessionListRowSelect {
    if (!isActiveReadSnapshotTx(reader)) return select;
    return {
        ...select,
        account: {
            select: {
                ...select.account.select,
                ...sessionMetadataOwnerAccountCurrentnessSelect,
            },
        },
        _count: LISTING_SNAPSHOT_RELATION_COUNT_SELECT,
    } as SessionListRowSelect;
}

function captureListingSnapshotRowFacts<T extends Readonly<{ id: string; accountId: string }>>(
    reader: unknown,
    rows: T[],
): T[] {
    if (!isActiveReadSnapshotTx(reader)) return rows;
    for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i] as T & {
            account?: Partial<ReadSnapshotOwnerAccountCurrentnessRow>;
            _count?: ReadSnapshotSessionRelationCounts;
        };
        if (row.account && "encryptionMode" in row.account && "publicKey" in row.account) {
            recordReadSnapshotOwnerAccountCurrentness(reader, row.accountId, {
                publicKey: row.account.publicKey ?? null,
                encryptionMode: row.account.encryptionMode ?? null,
                contentPublicKey: row.account.contentPublicKey ?? null,
                contentPublicKeySig: row.account.contentPublicKeySig ?? null,
            });
        }
        if (row._count !== undefined) {
            recordReadSnapshotSessionRelationCounts(reader, row.id, row._count);
            delete row._count;
        }
    }
    return rows;
}

export async function runWithSessionListProjectionFallback<T>(
    primary: () => Promise<T>,
    legacy: () => Promise<T>,
): Promise<T> {
    try {
        return await primary();
    } catch (error) {
        if (!isMissingAttentionProjectionColumnError(error)) throw error;
        return await legacy();
    }
}

async function findV2SessionListRowsWithSelect(params: Readonly<{
    reader: Pick<Tx, "session">;
    orderBy: Prisma.SessionOrderByWithRelationInput | Prisma.SessionOrderByWithRelationInput[];
    select: SessionListRowSelect;
    take?: number;
    userId: string;
    visibilityWhere: Prisma.SessionWhereInput;
    where?: Prisma.SessionWhereInput;
}>): Promise<V2SessionListRowCompat[]> {
    const { reader, orderBy, select, take, userId, visibilityWhere, where } = params;
    return await collectSessionTranscriptVisibleRowsBeforeTake({
        take,
        fetchPage: async (page) => captureListingSnapshotRowFacts(
            reader,
            await reader.session.findMany({
                where: conjoinSessionListWhereInputs(visibilityWhere, where),
                orderBy,
                ...(page.skip === undefined ? {} : { skip: page.skip }),
                ...(page.take === undefined ? {} : { take: page.take }),
                select: withSessionContentSelect(withListingSnapshotSelect(select, reader)),
            }).then(decodeSessionStoredContent),
        ),
        isOwner: (row) => row.accountId === userId,
        readPublication: (row) => row,
    });
}

export function mapV2SessionListRows(params: Readonly<{
    externalLinkedRuntimeBound?: ReadonlySet<string>;
    rows: ReadonlyArray<V2SessionListRowCompat>;
    supporterEnabled?: boolean;
    userId: string;
    ownerAccountMode?: SessionMetadataOwnerAccountMode;
    ownerAccountModes?: ReadonlyMap<string, SessionMetadataOwnerAccountMode>;
    discussionFacts?: ReadonlyMap<string, SessionPersonalDiscussionFacts>;
    latestFailureSequences?: ReadonlyMap<string, number>;
    ruleReadStates?: ReadonlyMap<string, SessionRuleReadStates>;
    /** The read source's census; its enabled defaults join each row's relevance. */
    ruleRows?: AccountFollowRuleProjectionRows;
    otherNamedCollaboratorFacts?: ReadonlyMap<string, boolean>;
    qualifiedTeamIds?: ReadonlySet<string>;
    accessMode?: "effective_access_v1" | "legacy_owner_or_direct";
    now?: number;
}>) {
    const defaultFollowPreferences = readAccountDefaultFollowPreferences(params.ruleRows);
    const sessions: ReturnType<typeof mapV2SessionCompactListRow>[] = [];
    const recipientReadiness = createAccountRecipientEnvelopeReadinessReadScope();
    let metadataUpgradeRequiredCount = 0;
    for (const row of params.rows) {
        try {
            sessions.push(mapV2SessionCompactListRow({
                row,
                supporterEnabled: params.supporterEnabled,
                recipientReadiness,
                externalLinkedRuntimeBound: params.externalLinkedRuntimeBound?.has(row.id),
                userId: params.userId,
                ownerAccountMode: params.ownerAccountMode,
                ownerAccountModes: params.ownerAccountModes,
                discussionFacts: params.discussionFacts,
                latestFailureSequences: params.latestFailureSequences,
                ruleReadStates: params.ruleReadStates,
                defaultFollowPreferences,
                hasOtherNamedCollaborator: params.otherNamedCollaboratorFacts?.get(row.id),
                qualifiedTeamIds: params.qualifiedTeamIds,
                accessMode: params.accessMode,
                now: params.now,
            }));
        } catch (error) {
            // A row whose owner has not migrated their metadata layout is a
            // per-row refusal, not a page-wide one: the reader's remaining rows
            // and both continuations stay usable while the count below keeps
            // the omission visible. Account-wide currentness failures are raised
            // before mapping and still refuse the request.
            if (!isSessionMetadataPrivacyUpgradeRequiredError(error)) throw error;
            metadataUpgradeRequiredCount += 1;
        }
    }
    return {
        sessions,
        ...(metadataUpgradeRequiredCount > 0 ? { metadataUpgradeRequiredCount } : {}),
    };
}

/** Projects one safe audience-existence bit; recipient identities stay server-internal. */
export async function readSessionListOtherNamedCollaboratorFacts(
    rows: readonly CurrentSessionRecipientSessionRow[],
    userId: string,
    reader?: Tx,
): Promise<ReadonlyMap<string, boolean>> {
    if (rows.length === 0) return new Map();
    const facts = new Map<string, boolean>();
    const rowsNeedingGrantRead: CurrentSessionRecipientSessionRow[] = [];
    for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]!;
        if (reader !== undefined && hasReadSnapshotZeroGrants(reader, row.id)) {
            facts.set(row.id, row.account.status === "active" && row.accountId !== userId);
        } else {
            rowsNeedingGrantRead.push(row);
        }
    }
    if (rowsNeedingGrantRead.length > 0) {
        const recipientsBySessionId = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(reader ?? db, {
            sessionIds: rowsNeedingGrantRead.map((row) => row.id),
            sessions: reader ? rowsNeedingGrantRead : undefined,
        });
        for (let i = 0; i < rowsNeedingGrantRead.length; i += 1) {
            const row = rowsNeedingGrantRead[i]!;
            facts.set(row.id, (recipientsBySessionId.get(row.id) ?? []).some((accountId) => accountId !== userId));
        }
    }
    return facts;
}

/**
 * Loads this viewer's Lane 05 conversation facts for one page of rows.
 *
 * It mirrors `readSessionListOwnerAccountModes`: one bounded lookup per page,
 * composed beside the rows rather than per row, and always scoped to Sessions
 * the page reader already admitted through Lane 04 access.
 */
export async function readSessionListViewerDiscussionFacts(
    rows: ReadonlyArray<Readonly<{ id: string }>>,
    userId: string,
    authentication: SessionAccessAuthentication,
    reader: Tx = db,
    observedFacts?: ReadonlyMap<string, SessionPersonalDiscussionFacts>,
): Promise<ReadonlyMap<string, SessionPersonalDiscussionFacts>> {
    if (rows.length === 0) return new Map();
    const facts = new Map<string, SessionPersonalDiscussionFacts>();
    const missingRows: ReadonlyArray<Readonly<{ id: string }>> = rows.filter((row) => {
        const observed = observedFacts?.get(row.id);
        if (observed === undefined) return true;
        facts.set(row.id, observed);
        return false;
    });
    if (missingRows.length === 0) return facts;
    const loaded = await loadSessionPersonalDiscussionFactsInTx(reader, {
        accountId: userId,
        authentication,
        sessionIds: missingRows.map((row) => row.id),
    });
    for (const row of missingRows) {
        facts.set(row.id, loaded.get(row.id) ?? QUIET_SESSION_PERSONAL_DISCUSSION_FACTS);
    }
    return facts;
}

export const V2_SESSION_LIST_ORDER_BY = [
    { meaningfulActivityAt: "desc" as const },
    { id: "desc" as const },
] satisfies Prisma.SessionOrderByWithRelationInput[];

export const V2_ACTIVE_SESSION_LIST_ORDER_BY = [
    { lastActiveAt: "desc" as const },
    { id: "desc" as const },
] satisfies Prisma.SessionOrderByWithRelationInput[];

/**
 * Shared bound for both active-family readers. Active rows use last-active
 * ordering instead of the ordinary list cursor, so a smaller merge/default
 * bound could silently omit a live row with no later pagination path.
 */
export const V2_ACTIVE_SESSION_LIST_ROW_LIMIT = 500;

export function createV2SessionListRowPage<Row extends Pick<V2SessionListRowCompat, "id" | "createdAt" | "meaningfulActivityAt">>(params: Readonly<{
    rows: readonly Row[];
    limit: number;
}>) {
    const { rows, limit } = params;
    const hasNext = rows.length > limit;
    const resultRows = hasNext ? rows.slice(0, limit) : rows;
    const lastRow = resultRows[resultRows.length - 1] ?? null;
    const meaningfulActivityAt = lastRow
        ? getV2SessionListEffectiveActivityAt(lastRow).getTime()
        : 0;

    return {
        rows: resultRows,
        nextCursor: hasNext && lastRow
            ? encodeV2SessionListCursorV2({ sessionId: lastRow.id, meaningfulActivityAt })
            : null,
        hasNext,
    };
}

export function decodeV2SessionListCursor(cursor: string | null | undefined): string | null | undefined {
    if (!cursor) return undefined;
    return decodeV2SessionListCursorV1(cursor) ?? null;
}

export function decodeV2SessionListMeaningfulActivityCursor(
    cursor: string | null | undefined,
): V2SessionListCursorV2 | null | undefined {
    if (!cursor) return undefined;
    return decodeV2SessionListCursorV2(cursor) ?? null;
}

type ResolveV2SessionListCursorParams = Readonly<{
    cursor: string | null | undefined;
    userId: string;
    cursorRowWhere: Prisma.SessionWhereInput;
    rowAdmission?: SessionListRowAdmission;
}> & (
    | Readonly<{ source: SessionListReadSource }>
    | Readonly<{ source?: undefined; authentication: SessionAccessAuthentication }>
);

export async function resolveV2SessionListCursorForVisibleRows(params: ResolveV2SessionListCursorParams): Promise<V2SessionListMeaningfulActivityCursor | null | undefined> {
    const decoded = decodeV2SessionListMeaningfulActivityCursor(params.cursor);
    if (decoded !== null) return decoded;

    const legacySessionId = decodeV2SessionListCursor(params.cursor);
    if (legacySessionId === undefined || legacySessionId === null) return legacySessionId;

    const read = async (reader: Pick<Tx, "session">, visibilityWhere: Prisma.SessionWhereInput) => await reader.session.findFirst({
        where: conjoinSessionListWhereInputs(visibilityWhere, params.cursorRowWhere, { id: legacySessionId }),
        select: withSessionContentSelect({ id: true, createdAt: true, meaningfulActivityAt: true, ...SESSION_TRANSCRIPT_PUBLICATION_SELECT }),
    }).then(decodeSessionStoredContent);
    const row = params.rowAdmission
        ? (await findV2SessionListRows({
            userId: params.userId,
            where: conjoinSessionListWhereInputs(params.cursorRowWhere, { id: legacySessionId }),
            orderBy: { id: "desc" },
            take: 1,
            rowAdmission: params.rowAdmission,
            ...(params.source
                ? { source: params.source }
                : { authentication: params.authentication }),
        }))[0] ?? null
        : params.source
            ? await read(params.source.reader, params.source.baseWhere)
            : await captureReadSnapshot(async (tx) => await read(tx, await buildSessionAccessWhere({
                tx, accountId: params.userId, capability: "readTranscript", mode: "effective_access_v1", authentication: params.authentication,
            })));
    if (!row) return null;

    return {
        sessionId: row.id,
        meaningfulActivityAt: getV2SessionListEffectiveActivityAt(row).getTime(),
    };
}

type SimpleOwnerActivityFilter = Readonly<{
    accountId: string;
    requireActiveAccount: boolean;
    archivedFilter: "any" | "null" | "not_null";
    metadataLayoutVersion?: number;
    metadataLayoutVersionNot?: readonly number[];
    encryptionMode?: string;
    pendingActivationStatus?: string;
}>;

type PostgresSessionListActivityRawRow = Readonly<{
    id: string;
    accountId: string;
    seq: number | bigint;
    createdAt: Date | string;
    meaningfulActivityAt: Date | string | null;
    currentStorageState: string;
    acceptedThroughServerSeq: number | bigint | null;
    materializationPublicationId: string | null;
    materializedThroughSourceAt: bigint | number | string | null;
    publishedThroughServerSeq: number | bigint | null;
}>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

type SimpleWhereFilterAccumulator = {
    hasOwnerAccountId: boolean;
    requireActiveAccount: boolean;
    archivedFilter: "any" | "null" | "not_null";
    metadataLayoutVersion?: number;
    metadataLayoutVersionNot: Set<number>;
    encryptionMode?: string;
    pendingActivationStatus?: string;
};

function collectSimpleWhereFilter(
    where: Prisma.SessionWhereInput | undefined,
    acc: SimpleWhereFilterAccumulator,
    userId: string,
): boolean {
    if (!where) return true;
    if (!isPlainRecord(where)) return false;
    for (const [key, value] of Object.entries(where)) {
        if (value === undefined) continue;
        if (key === "AND") {
            const list = Array.isArray(value) ? value : [value];
            for (const entry of list) {
                if (!collectSimpleWhereFilter(entry as Prisma.SessionWhereInput | undefined, acc, userId)) return false;
            }
            continue;
        }
        if (key === "accountId") {
            if (value !== userId) return false;
            acc.hasOwnerAccountId = true;
            continue;
        }
        if (key === "account") {
            if (!isPlainRecord(value)) return false;
            const accRec: Record<string, unknown> = value;
            const accKeys = Object.keys(accRec).filter(k => accRec[k] !== undefined);
            if (accKeys.length !== 1 || accRec.status !== "active") return false;
            acc.requireActiveAccount = true;
            continue;
        }
        if (key === "archivedAt") {
            if (value === null) {
                if (acc.archivedFilter === "not_null") return false;
                acc.archivedFilter = "null";
                continue;
            }
            if (isPlainRecord(value)) {
                const valueRec: Record<string, unknown> = value;
                const definedKeys = Object.keys(valueRec).filter(k => valueRec[k] !== undefined);
                if (definedKeys.length === 1 && valueRec.not === null) {
                    if (acc.archivedFilter === "null") return false;
                    acc.archivedFilter = "not_null";
                    continue;
                }
            }
            return false;
        }
        if (key === "metadataLayoutVersion") {
            if (typeof value === "number" && Number.isSafeInteger(value)) {
                if (acc.metadataLayoutVersion !== undefined && acc.metadataLayoutVersion !== value) return false;
                if (acc.metadataLayoutVersionNot.has(value)) return false;
                acc.metadataLayoutVersion = value;
                continue;
            }
            if (isPlainRecord(value)) {
                const valueRec: Record<string, unknown> = value;
                const definedKeys = Object.keys(valueRec).filter(k => valueRec[k] !== undefined);
                if (definedKeys.length === 1 && typeof valueRec.equals === "number" && Number.isSafeInteger(valueRec.equals)) {
                    if (acc.metadataLayoutVersion !== undefined && acc.metadataLayoutVersion !== valueRec.equals) return false;
                    if (acc.metadataLayoutVersionNot.has(valueRec.equals)) return false;
                    acc.metadataLayoutVersion = valueRec.equals;
                    continue;
                }
                if (definedKeys.length === 1 && typeof valueRec.not === "number" && Number.isSafeInteger(valueRec.not)) {
                    if (acc.metadataLayoutVersion === valueRec.not) return false;
                    acc.metadataLayoutVersionNot.add(valueRec.not);
                    continue;
                }
            }
            return false;
        }
        if (key === "encryptionMode" && typeof value === "string") {
            if (acc.encryptionMode !== undefined && acc.encryptionMode !== value) return false;
            acc.encryptionMode = value;
            continue;
        }
        if (key === "pendingActivationStatus" && typeof value === "string") {
            if (acc.pendingActivationStatus !== undefined && acc.pendingActivationStatus !== value) return false;
            acc.pendingActivationStatus = value;
            continue;
        }
        return false;
    }
    return true;
}

function tryParseSimpleOwnerActivityFilter(
    branchVisibility: Prisma.SessionWhereInput,
    where: Prisma.SessionWhereInput | undefined,
    userId: string,
): SimpleOwnerActivityFilter | null {
    const acc: SimpleWhereFilterAccumulator = {
        hasOwnerAccountId: false,
        requireActiveAccount: false,
        archivedFilter: "any",
        metadataLayoutVersionNot: new Set(),
    };
    if (!collectSimpleWhereFilter(branchVisibility, acc, userId)) return null;
    if (!acc.hasOwnerAccountId) return null;
    if (!collectSimpleWhereFilter(where, acc, userId)) return null;
    return {
        accountId: userId,
        requireActiveAccount: acc.requireActiveAccount,
        archivedFilter: acc.archivedFilter,
        ...(acc.metadataLayoutVersion !== undefined ? { metadataLayoutVersion: acc.metadataLayoutVersion } : {}),
        ...(acc.metadataLayoutVersionNot.size > 0
            ? { metadataLayoutVersionNot: [...acc.metadataLayoutVersionNot].sort((a, b) => a - b) }
            : {}),
        ...(acc.encryptionMode !== undefined ? { encryptionMode: acc.encryptionMode } : {}),
        ...(acc.pendingActivationStatus !== undefined ? { pendingActivationStatus: acc.pendingActivationStatus } : {}),
    };
}

async function tryReadSimpleOwnerActivityBranchRowsPostgres(params: Readonly<{
    reader: Pick<Tx, "session">;
    filter: SimpleOwnerActivityFilter;
    cursor?: V2SessionListMeaningfulActivityCursor;
    branchTake?: number;
}>): Promise<SessionListActivityRow[] | null> {
    if (
        resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) !== "postgres"
        || typeof (params.reader as { $queryRawUnsafe?: unknown }).$queryRawUnsafe !== "function"
    ) {
        return null;
    }
    const rawReader = params.reader as unknown as Pick<Tx, "$queryRawUnsafe">;
    const { filter, cursor, branchTake } = params;
    if (branchTake !== undefined && (!Number.isSafeInteger(branchTake) || branchTake <= 0)) {
        return [];
    }
    let cursorDate: Date | null = null;
    let cursorMsBigInt: bigint | null = null;
    if (cursor) {
        if (!Number.isSafeInteger(cursor.meaningfulActivityAt) || cursor.meaningfulActivityAt < 0) {
            return [];
        }
        const date = new Date(cursor.meaningfulActivityAt);
        if (!Number.isFinite(date.getTime())) return [];
        cursorDate = date;
        cursorMsBigInt = BigInt(cursor.meaningfulActivityAt);
    }

    const sqlParams: unknown[] = [filter.accountId];
    const bind = (val: unknown) => {
        sqlParams.push(val);
        return `$${sqlParams.length}`;
    };

    const joinSql = filter.requireActiveAccount
        ? `INNER JOIN "Account" owner_acc ON owner_acc."id" = s."accountId" AND owner_acc."status" = 'active'`
        : "";
    const basePredicates = [`s."accountId" = $1`];
    if (filter.archivedFilter === "null") {
        basePredicates.push(`s."archivedAt" IS NULL`);
    } else if (filter.archivedFilter === "not_null") {
        basePredicates.push(`s."archivedAt" IS NOT NULL`);
    }
    if (filter.metadataLayoutVersion !== undefined) {
        basePredicates.push(`s."metadataLayoutVersion" = ${bind(filter.metadataLayoutVersion)}`);
    }
    if (filter.metadataLayoutVersionNot) {
        for (const excluded of filter.metadataLayoutVersionNot) {
            basePredicates.push(`s."metadataLayoutVersion" IS DISTINCT FROM ${bind(excluded)}`);
        }
    }
    if (filter.encryptionMode !== undefined) {
        basePredicates.push(`s."encryptionMode" = ${bind(filter.encryptionMode)}`);
    }
    if (filter.pendingActivationStatus !== undefined) {
        basePredicates.push(`s."pendingActivationStatus" = ${bind(filter.pendingActivationStatus)}`);
    }
    const baseWhereSql = basePredicates.join(" AND ");
    const limitSql = branchTake !== undefined ? `LIMIT ${bind(branchTake)}` : "";

    let cursorDateRef = "";
    let cursorMsRef = "";
    let cursorIdRef = "";
    if (cursor && cursorDate && cursorMsBigInt !== null) {
        cursorDateRef = bind(cursorDate);
        cursorMsRef = bind(cursorMsBigInt);
        cursorIdRef = bind(cursor.sessionId);
    }

    const completeSnapshotPred = `s."currentStorageState" = 'snapshot_complete'
        AND s."materializationPublicationId" IS NOT NULL
        AND s."materializationPublicationId" <> ''
        AND s."materializedThroughSourceAt" >= 0
        AND s."materializedThroughSourceAt" <= 9007199254740991
        AND s."publishedThroughServerSeq" >= 0
        AND s."publishedThroughServerSeq" <= s."seq"`;

    const keptOutsideActivityPred = `s."currentStorageState" = 'machine_only' AND s."meaningfulActivityAt" IS NOT NULL`;

    const selectCols = `s."id", s."accountId", s."seq", s."createdAt", s."meaningfulActivityAt",
        s."currentStorageState", s."acceptedThroughServerSeq",
        s."materializationPublicationId", s."materializedThroughSourceAt", s."publishedThroughServerSeq"`;

    const hostedActCursor = cursor ? `AND (s."meaningfulActivityAt", s."id") < (${cursorDateRef}::timestamp, ${cursorIdRef})` : "";
    const createdCursor = cursor ? `AND (s."createdAt", s."id") < (${cursorDateRef}::timestamp, ${cursorIdRef})` : "";
    const snapshotCursor = cursor ? `AND (s."materializedThroughSourceAt", s."id") < (${cursorMsRef}::bigint, ${cursorIdRef})` : "";

    const sql = `SELECT * FROM (
        (SELECT ${selectCols} FROM "Session" s ${joinSql}
         WHERE ${baseWhereSql} AND s."currentStorageState" = 'hosted' AND s."meaningfulActivityAt" IS NOT NULL ${hostedActCursor}
         ORDER BY s."meaningfulActivityAt" DESC, s."id" DESC ${limitSql})
        UNION ALL
        (SELECT ${selectCols} FROM "Session" s ${joinSql}
         WHERE ${baseWhereSql} AND s."currentStorageState" = 'hosted' AND s."meaningfulActivityAt" IS NULL ${createdCursor}
         ORDER BY s."createdAt" DESC, s."id" DESC ${limitSql})
        UNION ALL
        (SELECT ${selectCols} FROM "Session" s ${joinSql}
         WHERE ${baseWhereSql} AND ${keptOutsideActivityPred} ${hostedActCursor}
         ORDER BY s."meaningfulActivityAt" DESC, s."id" DESC ${limitSql})
        UNION ALL
        (SELECT ${selectCols} FROM "Session" s ${joinSql}
         WHERE ${baseWhereSql} AND (${completeSnapshotPred}) ${snapshotCursor}
         ORDER BY s."materializedThroughSourceAt" DESC, s."id" DESC ${limitSql})
        UNION ALL
        (SELECT ${selectCols} FROM "Session" s ${joinSql}
         WHERE ${baseWhereSql} AND s."currentStorageState" <> 'hosted' AND NOT (${completeSnapshotPred}) AND NOT (${keptOutsideActivityPred}) ${createdCursor}
         ORDER BY s."createdAt" DESC, s."id" DESC ${limitSql})
    ) AS activity_branches`;

    const rawRows = await rawReader.$queryRawUnsafe<PostgresSessionListActivityRawRow[]>(sql, ...sqlParams);
    return rawRows.map(row => ({
        id: row.id,
        accountId: row.accountId,
        seq: Number(row.seq),
        createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
        meaningfulActivityAt: row.meaningfulActivityAt === null
            ? null
            : row.meaningfulActivityAt instanceof Date
                ? row.meaningfulActivityAt
                : new Date(row.meaningfulActivityAt),
        currentStorageState: row.currentStorageState,
        acceptedThroughServerSeq: row.acceptedThroughServerSeq === null ? null : Number(row.acceptedThroughServerSeq),
        materializationPublicationId: row.materializationPublicationId,
        materializedThroughSourceAt: row.materializedThroughSourceAt === null
            ? null
            : typeof row.materializedThroughSourceAt === "bigint"
                ? row.materializedThroughSourceAt
                : BigInt(row.materializedThroughSourceAt),
        publishedThroughServerSeq: row.publishedThroughServerSeq === null ? null : Number(row.publishedThroughServerSeq),
    }));
}

type SessionListActivityRead = Readonly<{
    reader: Pick<Tx, "session">;
    userId: string;
    visibilityWhere: Prisma.SessionWhereInput;
    visibilityWhereBranches?: readonly Prisma.SessionWhereInput[];
    where?: Prisma.SessionWhereInput;
    take?: number;
    cursor?: V2SessionListMeaningfulActivityCursor;
}>;

async function findV2SessionListRowsByEffectiveActivity(params: SessionListActivityRead & Readonly<{
    select: SessionListRowSelect;
}>): Promise<V2SessionListRowCompat[]> {
    const candidates = await findV2SessionListActivityRows(params);
    return await hydrateV2SessionListRows(params.reader, params.select, candidates);
}

async function findV2SessionListActivityRows(params: SessionListActivityRead): Promise<SessionListActivityRow[]> {
    const { reader, userId, visibilityWhere, where, take, cursor } = params;
    const branchTake = typeof take === "number" ? take + 1 : undefined;
    // Queries inside one transaction share one connection, so run branches sequentially to
    // avoid queueing concurrent queries on one pg.PoolClient (and pg@9 deprecation warnings).
    const branchRows: SessionListActivityRow[][] = [];
    const fallbackVisibilityBranches: Prisma.SessionWhereInput[] = [];
    for (const branchVisibility of params.visibilityWhereBranches ?? [visibilityWhere]) {
        const simpleOwnerFilter = tryParseSimpleOwnerActivityFilter(branchVisibility, where, userId);
        if (simpleOwnerFilter) {
            const collapsed = await tryReadSimpleOwnerActivityBranchRowsPostgres({
                reader,
                filter: simpleOwnerFilter,
                cursor,
                branchTake,
            });
            if (collapsed !== null) {
                branchRows.push(collapsed);
                continue;
            }
        }
        fallbackVisibilityBranches.push(branchVisibility);
    }
    if (fallbackVisibilityBranches.length > 0) {
        for (const branch of createSessionTranscriptPublicationActivityQueryBranches(
            cursor
                ? {
                    sessionId: cursor.sessionId,
                    activityAt: cursor.meaningfulActivityAt,
                }
                : cursor,
        )) {
            for (const branchVisibility of fallbackVisibilityBranches) {
                branchRows.push(await collectSessionTranscriptVisibleRowsBeforeTake({
                    take: branchTake,
                    fetchPage: async (page) => await reader.session.findMany({
                        where: conjoinSessionListWhereInputs(
                            branchVisibility,
                            where,
                            branch.where,
                            branch.cursorWhere,
                        ),
                        orderBy: [...branch.orderBy],
                        ...(page.skip === undefined ? {} : { skip: page.skip }),
                        ...(page.take === undefined ? {} : { take: page.take }),
                        select: withSessionContentSelect(SESSION_LIST_ACTIVITY_SELECT),
                    }).then(decodeSessionStoredContent),
                    isOwner: (row) => row.accountId === userId,
                    readPublication: (row) => row,
                }));
            }
        }
    }

    const merged = mergeV2SessionListRowsByEffectiveActivity(branchRows.flat());
    return typeof take === "number" ? merged.slice(0, take) : merged;
}

function hydrateV2SessionListRows(
    reader: Pick<Tx, "session">,
    select: SessionListRowSelect,
    candidates: readonly { id: string }[],
): Promise<V2SessionListRowCompat[]> {
    const hydratedSelect = withSessionContentSelect(withListingSnapshotSelect(select, reader));
    return readV2SessionListRowsById(reader, candidates, ids => reader.session.findMany({
        where: { id: { in: ids } },
        select: hydratedSelect,
    }).then(decodeSessionStoredContent));
}

async function readV2SessionListRowsById<Row extends { id: string; accountId: string }>(
    reader: Pick<Tx, "session">,
    candidates: readonly { id: string }[],
    readRows: (ids: string[]) => Promise<Row[]>,
): Promise<Row[]> {
    if (candidates.length === 0) return [];
    const rows: Row[] = [];
    for (const chunk of portableQueryChunks({ values: candidates.map(row => row.id), bindingsPerValue: 1, fixedBindings: 8 })) {
        rows.push(...captureListingSnapshotRowFacts(
            reader,
            await readRows([...chunk]),
        ));
    }
    const byId = new Map(rows.map(row => [row.id, row]));
    return candidates.map(candidate => {
        const row = byId.get(candidate.id);
        if (!row) throw new Error("Session listing snapshot lost a selected row");
        return row;
    });
}

function usesEffectiveActivityOrdering(
    orderBy: Prisma.SessionOrderByWithRelationInput | Prisma.SessionOrderByWithRelationInput[],
): boolean {
    if (!Array.isArray(orderBy) || orderBy.length !== V2_SESSION_LIST_ORDER_BY.length) {
        return false;
    }
    return orderBy[0]?.meaningfulActivityAt === "desc" && orderBy[1]?.id === "desc";
}

function mergeV2SessionListRowsByEffectiveActivity(
    rows: ReadonlyArray<SessionListActivityRow>,
): SessionListActivityRow[] {
    // A Session that two scope branches both hold stands in the page once.
    const merged = [...new Map(rows.map(row => [row.id, row])).values()];
    const sqlite = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "sqlite";
    merged.sort((a, b) => compareV2SessionListRowsByEffectiveActivity(a, b, sqlite));
    return merged;
}

function compareV2SessionListRowsByEffectiveActivity(a: SessionListActivityRow, b: SessionListActivityRow, sqlite: boolean): number {
    const activityDiff = getV2SessionListEffectiveActivityAt(b).getTime() - getV2SessionListEffectiveActivityAt(a).getTime();
    if (activityDiff !== 0) {
        return activityDiff;
    }
    // SQLite's cursor compares IDs using the BINARY collation (UTF-8 byte order).
    return sqlite ? Buffer.compare(Buffer.from(b.id), Buffer.from(a.id)) : b.id.localeCompare(a.id);
}

const MISSING_ROLLBACK_TURN_COLUMN_PATTERN = /SessionTurn|rollbackState/i;
const MISSING_SESSION_PROJECTION_COLUMN_PATTERN = SESSION_LIST_PROJECTION_FALLBACK_COLUMNS.length > 0
    ? new RegExp(SESSION_LIST_PROJECTION_FALLBACK_COLUMNS.join("|"), "i")
    : null;

export function isMissingAttentionProjectionColumnError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const record = error as Record<string, unknown>;
    const code = typeof record.code === "string" ? record.code : "";
    const serialized = serializeProjectionError(error);
    if (code !== "P2022" && !/column|field|no such/i.test(serialized)) {
        return false;
    }
    return MISSING_ROLLBACK_TURN_COLUMN_PATTERN.test(serialized)
        || MISSING_SESSION_PROJECTION_COLUMN_PATTERN?.test(serialized) === true;
}

function serializeProjectionError(error: object): string {
    const record = error as Record<string, unknown>;
    const message = typeof record.message === "string" ? record.message : String(error);
    try {
        return `${message}\n${JSON.stringify(error)}`;
    } catch {
        return message;
    }
}
