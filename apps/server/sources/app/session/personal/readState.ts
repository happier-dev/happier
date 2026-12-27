import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { isSessionPersonallyTrackedV1 } from '@happier-dev/protocol/sessions/personal/tracking';
import { clearFulfilledAccountSessionFollowOnceInTx } from '@/app/session/follow/accountFollowService';
import { projectViewerReadStateV1, type ViewerReadStateV1 } from '@happier-dev/protocol/sessions';
import type { SessionViewerProjectionV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import { isApiTokenGrantRestrictedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { parseSessionFollowRulePhysicalKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { readAccountFollowRuleProjectionRowsInTx, type AccountFollowRuleProjectionRows } from '@/app/session/follow/accountFollowRuleService';
import { readSessionMessageSeqBeforeCutoffsInTx } from '@/app/session/messages/readSessionMessageSeqBeforeInTx';

import { db } from "@/storage/db";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { inReadSnapshot, inTx, transactionResult, type TransactionResult, type Tx } from "@/storage/inTx";
import { markAccountProjectionChanges, type AccountChangePublication } from "@/app/changes/markAccountChanged";
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { AccountStatus, getDbProviderFromEnv } from "@/storage/prisma";
import {
    assertSessionCapabilityInTx,
    buildSessionAccessProjectionSelect,
    isSessionCollaborationEnabled,
    parsePostgresSessionAccessRawRow,
    POSTGRES_SESSION_ACCESS_PROJECTION_SQL,
    readSessionAccessProjectionContextInTx,
    resolveSessionAccessForRowsInTx,
    type PostgresSessionAccessRawRow,
} from "@/app/session/access/sessionAccess";
import { TEAM_PRINCIPAL_ROLES_V1 } from '@happier-dev/protocol/teams';
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import type { SessionCollectiveAccessSnapshot } from "@/app/session/access/sessionAccessWhere";
import {
    applySessionTranscriptPublicationCeilingToProjection,
    SESSION_TRANSCRIPT_PUBLICATION_SELECT,
    type SessionTranscriptPublicationFields,
} from "@/app/session/sessionTranscriptPublicationPolicy";
import {
    findLatestUnreadAffectingMainTranscriptMessageSeq,
    normalizeReadSeq,
    resolveManualUnreadReadableSessionSeq,
} from "@/app/session/readCursor/manualUnreadBoundary";
import {
    resolveSessionReadCursorOperation,
    type SessionReadCursorOperation,
    type SessionReadCursorReadState,
} from "@/app/session/readCursor/resolveSessionReadCursorOperation";
import { markAccountChangesForSessionAccounts } from "@/app/session/changeTracking/markAccountChangesForSessionAccounts";

import {
    listActivelyFollowingAccountIdsBySessionInTx,
    listActivelyFollowingAccountIdsInTx,
    projectSessionFollowFacts,
    resolveSessionFollowFactsInTx,
} from "./followFacts";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";

/**
 * `AccountSessionReadState` is the sole durable viewer-read owner (L09B-I1).
 *
 * Every rule that used to be spread across the shared Session column lives here:
 * absence means quiet, a frontier is clamped to the viewer-visible publication
 * ceiling, only owner creation, Follow entry and the viewer's own explicit
 * mark may seed a row, and a mutation touches exactly one Account.
 */

export type ViewerReadStateRow = Readonly<{
    lastViewedSessionSeq: number;
    unreadSince: Date | null;
}>;

type ReadStateClient = Pick<Tx, "accountSessionReadState">;
type SessionReader = Pick<Tx, "session" | "accountSessionFollow">;

export type SessionRuleReadStates = NonNullable<SessionViewerProjectionV1['ruleReadStates']>;
export type SessionRuleReadBoundary = Readonly<{
    ruleId: string;
    ruleVersion: number;
    createdAt: number;
    beforeInceptionSeq: number;
}>;

type SessionRuleReadRow = SessionTranscriptPublicationFields & Readonly<{
    id: string;
    seq: number;
    accountReadStates?: readonly Readonly<{ accountId: string; lastViewedSessionSeq: number; unreadSince: Date | null }>[];
}>;

/** Combines candidate boundaries with this read's actual viewer cursor and publication ceiling. */
export function projectSessionRuleReadStates(input: Readonly<{
    visibleSessionSeq: number;
    boundaries: readonly SessionRuleReadBoundary[];
    readState: ViewerReadStateV1;
}>): SessionRuleReadStates {
    const { visibleSessionSeq, readState } = input;
    const cursor = readState.state === 'tracking' ? readState.lastViewedSessionSeq : 0;
    const unreadSince = readState.state === 'tracking' ? readState.unreadSince : null;
    return input.boundaries.map(rule => {
        const boundary = Math.max(cursor, rule.beforeInceptionSeq);
        return { ruleId: rule.ruleId, ruleVersion: rule.ruleVersion,
            readState: projectViewerReadStateV1({ tracked: true, visibleSessionSeq, row: {
                lastViewedSessionSeq: boundary,
                unreadSince: visibleSessionSeq > boundary ? Math.max(unreadSince ?? rule.createdAt, rule.createdAt) : null,
            } }),
        };
    });
}

/**
 * Private rule inception supplies a read-only boundary even before that rule has
 * encountered a source. This projects candidates, never a filter match or an
 * enrollment: the authorized client chooses its exact matching rule version.
 * Message cutoffs are set reads per distinct inception, not per rule or Session.
 */
export async function loadSessionRuleReadBoundariesInTx(tx: Tx, input: Readonly<{
    accountId: string;
    authentication: SessionAccessAuthentication;
    sessionIds: readonly string[];
    ruleRows?: AccountFollowRuleProjectionRows;
    collectiveAccessSnapshot?: SessionCollectiveAccessSnapshot;
}>): Promise<ReadonlyMap<string, readonly SessionRuleReadBoundary[]>> {
    const result = new Map<string, readonly SessionRuleReadBoundary[]>();
    if (!input.sessionIds.length || input.authentication.sessionRuntimePrincipal
        || input.authentication.apiTokenGrant && isApiTokenGrantRestrictedV1(input.authentication.apiTokenGrant)) return result;
    const sessionIds = [...new Set(input.sessionIds)];
    const listed = input.ruleRows === undefined ? await readAccountFollowRuleProjectionRowsInTx(tx, input) : input.ruleRows;
    // The reserved-row owner admits Account mode before disclosing any rule facts.
    if (listed?.status !== 'listed') return result;
    const rules = listed.rows.flatMap(row => {
        const ruleId = parseSessionFollowRulePhysicalKeyV1(row.physicalKey);
        const rule = row.envelope;
        return ruleId !== null && rule?.receiver.kind === 'account' && rule.inception
            ? [{ ruleId, ruleVersion: rule.version, createdAt: rule.inception.createdAt }] : [];
    });
    const rulesByInception = new Map<number, typeof rules>();
    for (const rule of rules) {
        const group = rulesByInception.get(rule.createdAt) ?? [];
        group.push(rule);
        rulesByInception.set(rule.createdAt, group);
    }
    const beforeByCutoff = await readSessionMessageSeqBeforeCutoffsInTx(tx, sessionIds, [...rulesByInception.keys()]);
    for (const [createdAt, inceptionRules] of rulesByInception) {
        const beforeBySession = beforeByCutoff.get(createdAt);
        for (const sessionId of sessionIds) {
            result.set(sessionId, [...result.get(sessionId) ?? [], ...inceptionRules.map(rule => ({
                ...rule, beforeInceptionSeq: beforeBySession?.get(sessionId) ?? 0,
            }))]);
        }
    }
    return result;
}

export async function loadSessionRuleReadStatesInTx(tx: Tx, input: Readonly<{
    accountId: string;
    authentication: SessionAccessAuthentication;
    rows: readonly SessionRuleReadRow[];
    ruleRows?: AccountFollowRuleProjectionRows;
    collectiveAccessSnapshot?: SessionCollectiveAccessSnapshot;
}>): Promise<ReadonlyMap<string, SessionRuleReadStates>> {
    const boundaries = await loadSessionRuleReadBoundariesInTx(tx, { ...input, sessionIds: input.rows.map(row => row.id) });
    return new Map(input.rows.flatMap(row => {
        const rules = boundaries.get(row.id);
        if (!rules) return [];
        const visibleSessionSeq = resolveVisibleSessionSeq(row);
        const existing = row.accountReadStates?.find(state => state.accountId === input.accountId);
        const readState = projectViewerReadState({ tracked: existing !== undefined, row: existing ?? null, visibleSessionSeq });
        return [[row.id, projectSessionRuleReadStates({ visibleSessionSeq, readState, boundaries: rules })] as const];
    }));
}

const SESSION_READ_CEILING_SELECT = {
    ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
    seq: true,
    latestReadyEventSeq: true,
    latestTurnStatus: true,
} as const;

type SessionReadCeilingRow = SessionTranscriptPublicationFields & Readonly<{
    accountId: string;
    seq: number;
    latestReadyEventSeq: number | null;
    latestTurnStatus: string | null;
}>;

/** The publication-clamped sequence a viewer may legitimately claim to have read. */
export function resolveVisibleSessionSeq(session: SessionTranscriptPublicationFields & Readonly<{ seq?: number | null }>): number {
    return normalizeReadSeq(applySessionTranscriptPublicationCeilingToProjection(
        { seq: normalizeReadSeq(session.seq) ?? 0 },
        session,
    ).seq) ?? 0;
}

export async function readViewerReadStateRowInTx(
    tx: ReadStateClient,
    params: Readonly<{ accountId: string; sessionId: string }>,
): Promise<ViewerReadStateRow | null> {
    const row = await tx.accountSessionReadState.findUnique({
        where: { accountId_sessionId: { accountId: params.accountId, sessionId: params.sessionId } },
        select: { lastViewedSessionSeq: true, unreadSince: true },
    });
    return row ?? null;
}

/**
 * The one viewer projection. It hides a retained-but-inert cursor from an
 * untracked viewer here rather than relying on every surface to remember a
 * second check (§5.4).
 */
export function projectViewerReadState(params: Readonly<{
    tracked: boolean;
    row: ViewerReadStateRow | null;
    visibleSessionSeq: number;
}>): ViewerReadStateV1 {
    return projectViewerReadStateV1({
        tracked: params.tracked,
        row: params.row
            ? {
                lastViewedSessionSeq: params.row.lastViewedSessionSeq,
                unreadSince: params.row.unreadSince ? params.row.unreadSince.getTime() : null,
            }
            : null,
        visibleSessionSeq: params.visibleSessionSeq,
    });
}

/** Owner-or-active-Follow, resolved through the narrow Follow-fact port. */
export async function isSessionPersonallyTrackedInTx(
    tx: SessionReader,
    params: Readonly<{ accountId: string; sessionId: string; ownerAccountId: string }>,
): Promise<boolean> {
    if (params.ownerAccountId === params.accountId) return true;
    const followFacts = await resolveSessionFollowFactsInTx(tx, {
        accountId: params.accountId,
        sessionId: params.sessionId,
    });
    return isSessionPersonallyTrackedV1({
        ownerAccountId: params.ownerAccountId,
        viewerAccountId: params.accountId,
        followFacts,
    });
}


/**
 * Owner initialization, part of the canonical Session creation transaction. A
 * freshly inserted Session starts caught up for its owner and quiet for
 * everybody else. Call this once, in the transaction that inserts the Session.
 */
export async function initializeSessionOwnerReadStateInTx(
    tx: ReadStateClient,
    params: Readonly<{ accountId: string; sessionId: string; lastViewedSessionSeq?: number }>,
): Promise<void> {
    const lastViewedSessionSeq = normalizeReadSeq(params.lastViewedSessionSeq) ?? 0;
    await tx.accountSessionReadState.create({
        data: {
            accountId: params.accountId,
            sessionId: params.sessionId,
            lastViewedSessionSeq,
            unreadSince: null,
        },
    });
}

/** Access loss ends the recipient's private observation of that Session. */
export async function removeRevokedViewerReadStatesInTx(
    tx: Tx,
    accountIdsBySession: ReadonlyMap<string, readonly string[]>,
): Promise<void> {
    const recipients = [...accountIdsBySession].flatMap(([sessionId, accountIds]) =>
        accountIds.map(accountId => ({ sessionId, accountId })));
    for (const chunk of portableQueryChunks({ values: recipients, bindingsPerValue: 2 })) {
        await tx.accountSessionReadState.deleteMany({ where: { OR: [...chunk] } });
    }
}

/**
 * Seeds a fresh baseline from the Session snapshot held by the tracking or
 * cursor admission owner.
 */
async function seedViewerReadStateAtCeilingInTx(
    tx: ReadStateClient,
    params: Readonly<{ accountId: string; sessionId: string; lastViewedSessionSeq: number }>,
): Promise<ViewerReadStateRow> {
    const { lastViewedSessionSeq } = params;
    return await tx.accountSessionReadState.upsert({
        where: { accountId_sessionId: { accountId: params.accountId, sessionId: params.sessionId } },
        create: {
            accountId: params.accountId,
            sessionId: params.sessionId,
            lastViewedSessionSeq,
            unreadSince: null,
        },
        update: { lastViewedSessionSeq, unreadSince: null },
        select: { lastViewedSessionSeq: true, unreadSince: true },
    });
}

/**
 * The single tracking-entry seam. The Follow owner calls it inside its own
 * Follow transition transaction (§4.2). A cursor-only mark by a reader with no
 * frontier is not such a transition and seeds the main frontier directly.
 *
 * `wasTracked` is derived by the caller from the canonical predicate *before*
 * the relation write and is never trusted from a client: an already tracked
 * owner or follower keeps its frontier, while a genuinely new entry starts at
 * the then-current ceiling so re-following never replays the interval the
 * Account was away.
 */
export async function beginViewerReadTrackingOnFollowEntryInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    sessionId: string;
    wasTracked: boolean;
    authentication?: SessionAccessAuthentication;
}>): Promise<void> {
    if (params.wasTracked) return;
    const session = await params.tx.session.findUnique({
        where: { id: params.sessionId },
        select: withSessionContentSelect(SESSION_READ_CEILING_SELECT),
    }).then(decodeSessionStoredContent);
    if (!session) return;
    await seedViewerReadStateAtCeilingInTx(params.tx, {
        accountId: params.accountId,
        sessionId: params.sessionId,
        lastViewedSessionSeq: resolveVisibleSessionSeq(session),
    });
}

/** Batched tracking-entry seam for multi-session Follow transitions. */
export async function beginViewerReadTrackingOnFollowEntriesInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    entries: readonly Readonly<{
        sessionId: string;
        wasTracked: boolean;
        visibleSessionSeq?: number;
    }>[];
}>): Promise<void> {
    const seqBySessionId = new Map<string, number | undefined>();
    for (const entry of params.entries) {
        if (entry.wasTracked) continue;
        if (!seqBySessionId.has(entry.sessionId)) {
            seqBySessionId.set(entry.sessionId, entry.visibleSessionSeq);
        }
    }
    if (seqBySessionId.size === 0) return;

    const missingSessionIds = [...seqBySessionId.entries()]
        .filter(([, seq]) => seq === undefined)
        .map(([sessionId]) => sessionId);
    if (missingSessionIds.length > 0) {
        const select = withSessionContentSelect({ id: true, ...SESSION_READ_CEILING_SELECT });
        for (const chunk of portableQueryChunks({ values: missingSessionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const loaded = await params.tx.session.findMany({
                where: { id: { in: [...chunk] } },
                select,
            }).then(decodeSessionStoredContent);
            for (const row of loaded) {
                seqBySessionId.set(row.id, resolveVisibleSessionSeq(row));
            }
        }
    }

    const targets = [...seqBySessionId.entries()].filter(
        (entry): entry is [string, number] => entry[1] !== undefined,
    );
    if (targets.length === 0) return;

    const existingSessionIds = new Set<string>();
    for (const chunk of portableQueryChunks({
        values: targets.map(([sessionId]) => sessionId),
        bindingsPerValue: 1,
        fixedBindings: 2,
    })) {
        const existingRows = await params.tx.accountSessionReadState.findMany({
            where: { accountId: params.accountId, sessionId: { in: [...chunk] } },
            select: { sessionId: true },
        });
        for (const row of existingRows) existingSessionIds.add(row.sessionId);
    }

    const toCreate: Array<{ accountId: string; sessionId: string; lastViewedSessionSeq: number; unreadSince: null }> = [];
    const toUpdate: Array<[string, number]> = [];
    for (const [sessionId, lastViewedSessionSeq] of targets) {
        if (existingSessionIds.has(sessionId)) {
            toUpdate.push([sessionId, lastViewedSessionSeq]);
        } else {
            toCreate.push({
                accountId: params.accountId,
                sessionId,
                lastViewedSessionSeq,
                unreadSince: null,
            });
        }
    }

    if (toCreate.length > 0) {
        for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 6, fixedBindings: 0 })) {
            await params.tx.accountSessionReadState.createMany({ data: [...chunk] });
        }
    }
    if (toUpdate.length > 0) {
        const sessionIdsBySeq = new Map<number, string[]>();
        for (const [sessionId, lastViewedSessionSeq] of toUpdate) {
            const list = sessionIdsBySeq.get(lastViewedSessionSeq);
            if (list) list.push(sessionId);
            else sessionIdsBySeq.set(lastViewedSessionSeq, [sessionId]);
        }
        const rawTx = params.tx as Partial<Pick<Tx, "$executeRaw">>;
        if (sessionIdsBySeq.size > 1 && typeof rawTx.$executeRaw === "function") {
            const { sql, identifier } = storageSql();
            const table = identifier("AccountSessionReadState");
            const accountIdCol = identifier("accountId");
            const sessionIdCol = identifier("sessionId");
            const seqCol = identifier("lastViewedSessionSeq");
            const unreadSinceCol = identifier("unreadSince");
            for (const chunk of portableQueryChunks({ values: toUpdate, bindingsPerValue: 3, fixedBindings: 2 })) {
                const seqCases = sql.join(
                    chunk.map(([sessionId, seq]) => sql.sql`WHEN ${sessionId} THEN ${seq}`),
                    " ",
                );
                const idList = sql.join(chunk.map(([sessionId]) => sql.sql`${sessionId}`));
                await rawTx.$executeRaw(sql.sql`
                    UPDATE ${table}
                    SET ${seqCol} = CASE ${sessionIdCol} ${seqCases} ELSE ${seqCol} END,
                        ${unreadSinceCol} = NULL
                    WHERE ${accountIdCol} = ${params.accountId}
                        AND ${sessionIdCol} IN (${idList})
                `);
            }
        } else {
            for (const [lastViewedSessionSeq, sessionIds] of sessionIdsBySeq) {
                for (const chunk of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 4 })) {
                    await params.tx.accountSessionReadState.updateMany({
                        where: { accountId: params.accountId, sessionId: { in: [...chunk] } },
                        data: { lastViewedSessionSeq, unreadSince: null },
                    });
                }
            }
        }
    }
}


function getPostgresExecuteRawTx(tx: unknown): Pick<Tx, "$executeRawUnsafe"> | null {
    return resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres"
        && typeof tx === "object"
        && tx !== null
        && typeof (tx as { $executeRawUnsafe?: unknown }).$executeRawUnsafe === "function"
        ? tx as Pick<Tx, "$executeRawUnsafe">
        : null;
}

const POSTGRES_ADVANCE_CAUGHT_UP_READ_CURSORS_SQL = `UPDATE "AccountSessionReadState" AS r
SET "lastViewedSessionSeq" = $1, "unreadSince" = NULL
FROM "Account" AS a
WHERE r."sessionId" = $2
  AND r."accountId" = ANY($3::text[])
  AND r."lastViewedSessionSeq" >= $4
  AND r."lastViewedSessionSeq" < $1
  AND a."id" = r."accountId"
  AND a."status" = 'active'`;

const POSTGRES_STAMP_VIEWER_UNREAD_ENTRY_SQL = `UPDATE "AccountSessionReadState" AS r
SET "unreadSince" = $1
FROM "Account" AS a
WHERE r."sessionId" = $2
  AND r."unreadSince" IS NULL
  AND r."accountId" = ANY($3::text[])
  AND r."lastViewedSessionSeq" < $4
  AND a."id" = r."accountId"
  AND a."status" = 'active'`;

/**
 * The guarded non-unread transition (§5.3). It moves only cursors that were
 * already caught up at the pre-write ceiling, so an ordinary new message never
 * silently marks anybody read and a concurrent manual unread survives. It never
 * creates a row: an untracked Account stays untracked.
 */
export async function advanceCaughtUpViewerReadCursorsInTx(
    tx: ReadStateClient & SessionReader,
    params: Readonly<{ sessionId: string; previousVisibleSeq: number; nextVisibleSeq: number; ownerAccountId?: string;
        activelyFollowingAccountIds?: readonly string[] }>,
): Promise<number> {
    const previous = normalizeReadSeq(params.previousVisibleSeq) ?? 0;
    const next = normalizeReadSeq(params.nextVisibleSeq) ?? 0;
    if (next <= previous) return 0;
    const accountIds = [...await listRelevantAccountIdsForSessionBadgeRefreshInTx(tx, params)];
    if (accountIds.length === 0) return 0;
    const pgTx = getPostgresExecuteRawTx(tx);
    if (pgTx) {
        return Number(await pgTx.$executeRawUnsafe(
            POSTGRES_ADVANCE_CAUGHT_UP_READ_CURSORS_SQL,
            next,
            params.sessionId,
            accountIds,
            previous,
        ));
    }
    let totalCount = 0;
    for (const accountChunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 6 })) {
        const { count } = await tx.accountSessionReadState.updateMany({
            where: {
                sessionId: params.sessionId,
                accountId: { in: [...accountChunk] },
                account: { status: "active" },
                lastViewedSessionSeq: { gte: previous, lt: next },
            },
            data: { lastViewedSessionSeq: next, unreadSince: null },
        });
        totalCount += count;
    }
    return totalCount;
}

/**
 * New unread-impact content stamps the private unread-entry instant of every
 * tracked viewer that is transitioning read → unread, without advancing any
 * cursor and without disturbing a viewer that was already unread.
 */
export async function stampViewerUnreadEntryInTx(
    tx: ReadStateClient & SessionReader,
    params: Readonly<{ sessionId: string; visibleSessionSeq: number; at: Date; ownerAccountId?: string;
        activelyFollowingAccountIds?: readonly string[]; openedReaders?: Readonly<{ ownerAccountId: string }> }>,
): Promise<number> {
    const visible = normalizeReadSeq(params.visibleSessionSeq) ?? 0;
    if (visible <= 0) return 0;
    if (params.openedReaders) {
        const { count } = await tx.accountSessionReadState.updateMany({
            where: {
                sessionId: params.sessionId,
                unreadSince: null,
                lastViewedSessionSeq: { lt: visible },
                account: { status: "active" },
                OR: [
                    { accountId: params.openedReaders.ownerAccountId },
                    { account: { sessionFollows: { none: { sessionId: params.sessionId, following: false } } } },
                ],
            },
            data: { unreadSince: params.at },
        });
        return count;
    }
    const accountIds = [...await listRelevantAccountIdsForSessionBadgeRefreshInTx(tx, params)];
    if (accountIds.length === 0) return 0;
    const pgTx = getPostgresExecuteRawTx(tx);
    if (pgTx) {
        return Number(await pgTx.$executeRawUnsafe(
            POSTGRES_STAMP_VIEWER_UNREAD_ENTRY_SQL,
            params.at,
            params.sessionId,
            accountIds,
            visible,
        ));
    }
    let totalCount = 0;
    for (const accountChunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 6 })) {
        const { count } = await tx.accountSessionReadState.updateMany({
            where: {
                sessionId: params.sessionId,
                unreadSince: null,
                accountId: { in: [...accountChunk] },
                account: { status: "active" },
                lastViewedSessionSeq: { lt: visible },
            },
            data: { unreadSince: params.at },
        });
        totalCount += count;
    }
    return totalCount;
}

/**
 * Badge-refresh-only. It returns the Accounts with an exact current
 * owner-or-Follow tracking relation to one Session; it never classifies a
 * semantic event, selects notification recipients, or enumerates every Account
 * that can merely read the Session.
 */
export async function listRelevantAccountIdsForSessionBadgeRefreshInTx(
    tx: SessionReader,
    params: Readonly<{ sessionId: string; ownerAccountId?: string; activelyFollowingAccountIds?: readonly string[] }>,
): Promise<readonly string[]> {
    // A writer that already holds the Session row passes its owner (and, when it already read them,
    // its active followers); only other callers read them.
    const ownerAccountId = params.ownerAccountId ?? (await tx.session.findUnique({
        where: { id: params.sessionId },
        select: { accountId: true },
    }))?.accountId;
    if (!ownerAccountId) return [];
    const following = params.activelyFollowingAccountIds
        ?? await listActivelyFollowingAccountIdsInTx(tx, { sessionId: params.sessionId });
    return [...new Set([ownerAccountId, ...following])];
}

export async function listRelevantAccountIdsForSessionBadgeRefresh(
    sessionId: string,
): Promise<readonly string[]> {
    return await listRelevantAccountIdsForSessionBadgeRefreshInTx(db, { sessionId });
}

/** Set-oriented sibling for coalesced multi-Session badge refreshes. */
export async function listRelevantAccountIdsBySessionForBadgeRefreshInTx(
    tx: SessionReader,
    sessionIds: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
    const unique = [...new Set(sessionIds)];
    const bySession = new Map<string, readonly string[]>();
    if (unique.length === 0) return bySession;
    const ownerBySession = new Map<string, string>();
    for (const ids of portableQueryChunks({ values: unique, bindingsPerValue: 1 })) {
        const rows = await tx.session.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, accountId: true },
        });
        for (const row of rows) ownerBySession.set(row.id, row.accountId);
    }
    const existingIds = [...ownerBySession.keys()];
    if (existingIds.length === 0) return bySession;
    const followingBySession = new Map<string, string[]>();
    for (const ids of portableQueryChunks({ values: existingIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        const batch = await listActivelyFollowingAccountIdsBySessionInTx(tx, { sessionIds: ids });
        for (const [sessionId, accounts] of batch) {
            const list = followingBySession.get(sessionId);
            if (list) list.push(...accounts);
            else followingBySession.set(sessionId, [...accounts]);
        }
    }
    for (const [sessionId, ownerAccountId] of ownerBySession) {
        const following = followingBySession.get(sessionId) ?? [];
        bySession.set(sessionId, [...new Set([ownerAccountId, ...following])]);
    }
    return bySession;
}

export type ViewerReadCursorOperationError =
    | "invalid-params"
    | "forbidden"
    | "session-not-found"
    | "session-not-tracked"
    | "internal";

export type ApplyViewerReadCursorOperationResult =
    | Readonly<{
        ok: true;
        accountId: string;
        lastViewedSessionSeq: number | null;
        unreadSince: Date | null;
        didChange: boolean;
        readState: SessionReadCursorReadState;
        viewerReadState: ViewerReadStateV1;
        visibleSessionSeq: number;
        /** AccountChange cursor for the actor only; never another Account's. */
        actorChangeCursor: number | null;
    }>
    | Readonly<{ ok: false; error: ViewerReadCursorOperationError }>;

type ViewerReadCursorSuccess = Extract<ApplyViewerReadCursorOperationResult, { ok: true }>;
export type ViewerReadCursorOperationInTxResult =
    | Extract<ApplyViewerReadCursorOperationResult, { ok: false }>
    | (Omit<ViewerReadCursorSuccess, "actorChangeCursor"> & TransactionResult<ViewerReadCursorSuccess>);

function isValidOperation(operation: SessionReadCursorOperation): boolean {
    if (operation.kind === "mark-read" || operation.kind === "mark-unread") return true;
    return operation.kind === "advance"
        && typeof operation.lastViewedSessionSeq === "number"
        && Number.isFinite(operation.lastViewedSessionSeq);
}

type PostgresViewerReadCursorAdmissionRow = Omit<PostgresSessionAccessRawRow, "id"> & Readonly<{
    id: string | null;
    viewerStatus: string;
    session_latestReadyEventSeq: number | bigint | null;
    session_latestTurnStatus: string | null;
    follow_following: boolean | null;
    follow_followPolicy: string | null;
    follow_notifyOnce: string | null;
    follow_hasPersistentFollow: boolean | null;
    follow_exists: boolean;
    read_lastViewedSessionSeq: number | bigint | null;
    read_unreadSince: Date | string | null;
    read_exists: boolean;
}>;

let postgresViewerReadCursorAdmissionSql: string | undefined;
function getPostgresViewerReadCursorAdmissionSql(): string {
    return postgresViewerReadCursorAdmissionSql ??= `WITH viewer_account AS (
    SELECT a."id", CAST(a."status" AS TEXT) AS "viewerStatus"
    FROM "Account" a
    WHERE a."id" = $5
),
session_access AS (${POSTGRES_SESSION_ACCESS_PROJECTION_SQL})
SELECT
    va."viewerStatus",
    sa.*,
    s."latestReadyEventSeq" AS "session_latestReadyEventSeq",
    s."latestTurnStatus" AS "session_latestTurnStatus",
    f."following" AS "follow_following",
    f."followPolicy" AS "follow_followPolicy",
    f."notifyOnce" AS "follow_notifyOnce",
    f."hasPersistentFollow" AS "follow_hasPersistentFollow",
    (f."id" IS NOT NULL) AS "follow_exists",
    rs."lastViewedSessionSeq" AS "read_lastViewedSessionSeq",
    rs."unreadSince" AS "read_unreadSince",
    (rs."accountId" IS NOT NULL) AS "read_exists"
FROM viewer_account va
LEFT JOIN session_access sa ON TRUE
LEFT JOIN "Session" s ON s."id" = sa."id"
LEFT JOIN "AccountSessionFollow" f ON f."accountId" = va."id" AND f."sessionId" = sa."id"
LEFT JOIN "AccountSessionReadState" rs ON rs."accountId" = va."id" AND rs."sessionId" = sa."id"`;
}

function canUsePostgresViewerReadCursorFastPath(authentication: SessionAccessAuthentication): boolean {
    return resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres"
        && !authentication.sessionRuntimePrincipal
        && !authentication.contentDisclosureSessionId
        && !authentication.apiTokenGrant;
}

async function resolveViewerReadCursorAdmissionFromPostgresRow(
    tx: Tx,
    params: Readonly<{ accountId: string; sessionId: string; authentication: SessionAccessAuthentication }>,
    raw: PostgresViewerReadCursorAdmissionRow | undefined,
    options?: Readonly<{ requireZeroExtraQueries?: boolean }>,
): Promise<
    | Readonly<{ ok: true; session: SessionReadCeilingRow; tracked: boolean; current: ViewerReadStateRow | null }>
    | Readonly<{ ok: false; error: ViewerReadCursorOperationError }>
    | null
> {
    if (!raw || raw.viewerStatus !== AccountStatus.active) return { ok: false, error: "forbidden" };
    if (raw.id === null) return { ok: false, error: "forbidden" };
    const accessRow = parsePostgresSessionAccessRawRow(raw as PostgresSessionAccessRawRow);
    if (
        options?.requireZeroExtraQueries
        && accessRow.accountId !== params.accountId
        && accessRow.grants.some(grant => grant.principalKind === "team" || grant.principalKind === "group")
    ) {
        return null;
    }
    const capability = await assertSessionCapabilityInTx({
        tx,
        accountId: params.accountId,
        sessionId: params.sessionId,
        capability: "readTranscript",
        authentication: params.authentication,
        row: accessRow,
    });
    if (!capability.ok) return { ok: false, error: "forbidden" };
    const session: SessionReadCeilingRow = {
        accountId: accessRow.accountId,
        seq: accessRow.seq,
        currentStorageState: accessRow.currentStorageState,
        acceptedThroughServerSeq: accessRow.acceptedThroughServerSeq,
        materializationPublicationId: accessRow.materializationPublicationId,
        materializedThroughSourceAt: accessRow.materializedThroughSourceAt,
        publishedThroughServerSeq: accessRow.publishedThroughServerSeq,
        latestReadyEventSeq: raw.session_latestReadyEventSeq === null ? null : Number(raw.session_latestReadyEventSeq),
        latestTurnStatus: raw.session_latestTurnStatus,
    };
    const tracked = session.accountId === params.accountId
        ? true
        : isSessionPersonallyTrackedV1({
            ownerAccountId: session.accountId,
            viewerAccountId: params.accountId,
            followFacts: projectSessionFollowFacts(raw.follow_exists ? {
                following: raw.follow_following === true,
                followPolicy: raw.follow_followPolicy,
                notifyOnce: raw.follow_notifyOnce,
                hasPersistentFollow: raw.follow_hasPersistentFollow === true,
            } : null),
        });
    const current: ViewerReadStateRow | null = raw.read_exists
        ? {
            lastViewedSessionSeq: Number(raw.read_lastViewedSessionSeq ?? 0),
            unreadSince: raw.read_unreadSince === null
                ? null
                : raw.read_unreadSince instanceof Date
                    ? raw.read_unreadSince
                    : new Date(raw.read_unreadSince),
        }
        : null;
    return { ok: true, session, tracked, current };
}

async function tryAdmitViewerReadCursorSingleStatementPostgres(
    params: Readonly<{ accountId: string; sessionId: string; authentication: SessionAccessAuthentication }>,
): Promise<
    | Readonly<{ ok: true; session: SessionReadCeilingRow; tracked: boolean; current: ViewerReadStateRow | null }>
    | Readonly<{ ok: false; error: ViewerReadCursorOperationError }>
    | null
> {
    if (!canUsePostgresViewerReadCursorFastPath(params.authentication)) return null;
    const rows = await inReadSnapshot(async (tx: Tx) => {
        if (typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe !== "function") return null;
        return tx.$queryRawUnsafe<PostgresViewerReadCursorAdmissionRow[]>(
            getPostgresViewerReadCursorAdmissionSql(),
            [params.sessionId],
            [params.accountId],
            isSessionCollaborationEnabled(),
            [...TEAM_PRINCIPAL_ROLES_V1],
            params.accountId,
        );
    }, { singleStatementRead: true });
    if (rows === null) return null;
    return resolveViewerReadCursorAdmissionFromPostgresRow(db, params, rows[0], { requireZeroExtraQueries: true });
}

/**
 * Reader admission shared by every cursor operation: an active Account holding
 * `readTranscript` on an existing Session. It reports the owner-or-Follow
 * tracking fact and the viewer's own frontier row; each entry point decides
 * what a missing frontier means for its operation.
 */
async function admitViewerReadCursorOperation(
    tx: Tx,
    params: Readonly<{ accountId: string; sessionId: string; authentication: SessionAccessAuthentication }>,
): Promise<
    | Readonly<{ ok: true; session: SessionReadCeilingRow; tracked: boolean; current: ViewerReadStateRow | null }>
    | Readonly<{ ok: false; error: ViewerReadCursorOperationError }>
> {
    if (
        canUsePostgresViewerReadCursorFastPath(params.authentication)
        && typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe === "function"
    ) {
        const rows = await tx.$queryRawUnsafe<PostgresViewerReadCursorAdmissionRow[]>(
            getPostgresViewerReadCursorAdmissionSql(),
            [params.sessionId],
            [params.accountId],
            isSessionCollaborationEnabled(),
            [...TEAM_PRINCIPAL_ROLES_V1],
            params.accountId,
        );
        const resolved = await resolveViewerReadCursorAdmissionFromPostgresRow(tx, params, rows[0]);
        if (resolved !== null) return resolved;
    }

    const account = await tx.account.findUnique({
        where: { id: params.accountId },
        select: { status: true },
    });
    if (!account) return { ok: false, error: "forbidden" };
    if (account.status !== AccountStatus.active) return { ok: false, error: "forbidden" };

    // Load the canonical access + read-ceiling Session row once instead of reading Session twice.
    const sessionRow = await tx.session.findUnique({
        where: { id: params.sessionId },
        select: withSessionContentSelect({
            ...buildSessionAccessProjectionSelect(
                params.accountId,
                await readSessionAccessProjectionContextInTx(tx, [params.accountId]),
            ),
            latestReadyEventSeq: true,
            latestTurnStatus: true,
        }),
    }).then(decodeSessionStoredContent);

    if (!sessionRow) return { ok: false, error: "forbidden" };

    const capability = await assertSessionCapabilityInTx({
        tx,
        accountId: params.accountId,
        sessionId: params.sessionId,
        capability: "readTranscript",
        authentication: params.authentication,
        row: sessionRow,
    });
    if (!capability.ok) return { ok: false, error: "forbidden" };

    const tracked = await isSessionPersonallyTrackedInTx(tx, {
        accountId: params.accountId,
        sessionId: params.sessionId,
        ownerAccountId: sessionRow.accountId,
    });
    const current = await readViewerReadStateRowInTx(tx, { accountId: params.accountId, sessionId: params.sessionId });
    return { ok: true, session: sessionRow, tracked, current };
}

/**
 * The one actor-scoped read mutation (§5.3).
 *
 * Read authority is `readTranscript`, not edit: a view-only collaborator owns
 * its own frontier. An explicit human mark-read/mark-unread is that reader's
 * own enrolment: for a reader with no frontier yet it seeds only that Account's
 * row at the current ceiling (the same fresh baseline Follow entry uses) before
 * applying the operation. A first rule-matched opening can seed the same
 * private frontier at its observed sequence. It uses the advance operation
 * and leaves Follow Once delivery alone.
 */
export async function applyViewerReadCursorOperation(params: Readonly<{
    accountId: string;
    sessionId: string;
    operation: SessionReadCursorOperation;
    authentication: SessionAccessAuthentication;
}>): Promise<ApplyViewerReadCursorOperationResult> {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const accountId = typeof params.accountId === "string" ? params.accountId : "";
    const operation = params.operation;
    if (!sessionId || !accountId || !operation || !isValidOperation(operation)) {
        return { ok: false, error: "invalid-params" };
    }

    try {
        let latestMainMessageSeq: number | null = null;
        let initialVisibleSeq: number | null = null;
        if (operation.kind === "mark-unread") {
            const initial = await tryAdmitViewerReadCursorSingleStatementPostgres({
                accountId,
                sessionId,
                authentication: params.authentication,
            }) ?? await inReadSnapshot(async (tx) => await admitViewerReadCursorOperation(tx, { accountId, sessionId, authentication: params.authentication }));
            if (!initial.ok) return initial;
            initialVisibleSeq = resolveVisibleSessionSeq(initial.session);
            latestMainMessageSeq = await findLatestUnreadAffectingMainTranscriptMessageSeq(
                sessionId,
                initial.session,
            );
        }

        return await inTx(async (tx) => {
            // Follow entry and this reader's frontier share the existing Account
            // publication fence, acquired before baseline/tracking admission.
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [accountId]);
            return await applyReadCursorOperationInTx(tx, {
                accountId, sessionId, operation, latestMainMessageSeq, initialVisibleSeq, authentication: params.authentication,
                explicitActorAction: true,
            });
        });
    } catch {
        return { ok: false, error: "internal" };
    }
}

/**
 * The transaction-local cursor owner, also consumed by composed writers (the
 * released metadata hint adapter, reminder placement). It moves an existing
 * frontier only: a composed request never fabricates a baseline, so an
 * untracked reader without one is simply not enrolled, and a tracked
 * owner/follower without one is a missing lifecycle write.
 */
export async function applyViewerReadCursorOperationInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        sessionId: string;
        operation: SessionReadCursorOperation;
        authentication: SessionAccessAuthentication;
    }>,
): Promise<ViewerReadCursorOperationInTxResult> {
    return await applyReadCursorOperationInTx(tx, params);
}

async function applyReadCursorOperationInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        sessionId: string;
        operation: SessionReadCursorOperation;
        authentication: SessionAccessAuthentication;
        /** Canonical main-transcript scan, prepared outside the mutation transaction. */
        latestMainMessageSeq?: number | null;
        initialVisibleSeq?: number | null;
        /**
         * The released route/socket entry can seed a main frontier on an explicit
         * mark and publishes its own actor update.
         */
        explicitActorAction?: true;
    }>,
): Promise<ViewerReadCursorOperationInTxResult> {
    const { accountId, sessionId, operation, latestMainMessageSeq = null, initialVisibleSeq = null } = params;
    const admission = await admitViewerReadCursorOperation(tx, { accountId, sessionId, authentication: params.authentication });
    if (!admission.ok) return admission;
    const { session, tracked } = admission;
    const visibleSessionSeq = resolveVisibleSessionSeq(session);
    let { current } = admission;
    const seeded = current === null && params.explicitActorAction === true && (operation.kind !== "advance" || operation.startTracking);
    if (seeded) {
        const lastViewedSessionSeq = operation.kind === "advance"
            ? resolveSessionReadCursorOperation({ sessionSeq: visibleSessionSeq, currentLastViewedSessionSeq: 0, operation }).nextLastViewedSessionSeq ?? 0
            : visibleSessionSeq;
        current = await seedViewerReadStateAtCeilingInTx(tx, { accountId, sessionId, lastViewedSessionSeq });
    }
    if (current === null) return { ok: false, error: tracked ? "internal" : "session-not-tracked" };
    // A composed acknowledgement leaves the retained position of a Session this person doesn't follow.
    if (!tracked && operation.kind === "mark-read" && !params.explicitActorAction) return { ok: false, error: "session-not-tracked" };

    const conservativeMainMessageSeq = operation.kind === "mark-unread"
        && typeof initialVisibleSeq === "number"
        && visibleSessionSeq > initialVisibleSeq
        ? visibleSessionSeq
        : latestMainMessageSeq;
    const readableSessionSeq = operation.kind === "mark-unread"
        ? resolveManualUnreadReadableSessionSeq(conservativeMainMessageSeq, session)
        : undefined;

    const currentCursor = Math.min(current.lastViewedSessionSeq, visibleSessionSeq);
    const resolved = resolveSessionReadCursorOperation({
        sessionSeq: visibleSessionSeq,
        readableSessionSeq,
        currentLastViewedSessionSeq: currentCursor,
        operation,
    });
    const nextCursor = resolved.nextLastViewedSessionSeq;
    const onceCleared = operation.kind === 'mark-read'
        && await clearFulfilledAccountSessionFollowOnceInTx(tx, { accountId, sessionId });

    const buildResult = (
        row: ViewerReadStateRow | null,
        didChange: boolean,
        publication?: AccountChangePublication,
    ): Extract<ViewerReadCursorOperationInTxResult, { ok: true }> => {
        const result = {
            ok: true as const,
            accountId,
            lastViewedSessionSeq: row ? Math.min(row.lastViewedSessionSeq, visibleSessionSeq) : null,
            unreadSince: row?.unreadSince ?? null,
            didChange,
            readState: resolved.readState,
            viewerReadState: projectViewerReadState({ tracked: true, row, visibleSessionSeq }),
            visibleSessionSeq,
        };
        return { ...result, ...transactionResult(() => ({ ...result, actorChangeCursor: publication?.resolveCursor() ?? null })) };
    };

    // Actor-private wake. Cross-device convergence for the same Account
    // uses the existing AccountChange/user-room delivery; no other
    // Account's socket learns this frontier (L09B-I4).
    const markActorChanged = async (nextLastViewedSessionSeq: number): Promise<AccountChangePublication | undefined> => {
        const [publication] = await markAccountChangesForSessionAccounts({
            tx,
            sessionId,
            accountIds: [accountId],
            hint: { lastViewedSessionSeq: nextLastViewedSessionSeq, teamSharedResourcesAffect: false },
            ...(params.explicitActorAction ? { currentViewForAccount: () => true } : {}),
        });
        return publication;
    };

    if (!resolved.didChange || typeof nextCursor !== "number") {
        // A first opening is news for the person's other devices; a first manual mark stays as quiet as before.
        const opened = seeded && operation.kind === "advance";
        return buildResult(current, opened || onceCleared, opened ? await markActorChanged(current.lastViewedSessionSeq) : undefined);
    }

    let unreadSince = nextCursor >= visibleSessionSeq ? null : current.unreadSince;
    if (operation.kind === "mark-unread") {
        unreadSince = new Date();
    } else if (operation.kind === "advance" && nextCursor < visibleSessionSeq) {
        if (tracked) {
            unreadSince ??= new Date();
        } else if (unreadSince !== null && await findLatestUnreadAffectingMainTranscriptMessageSeq(
            sessionId, session, { afterSeq: nextCursor, reader: tx },
        ) === null) {
            unreadSince = null;
        }
    }

    const { count } = await tx.accountSessionReadState.updateMany({
        where: operation.kind === "mark-unread"
            ? { accountId, sessionId, lastViewedSessionSeq: { gt: nextCursor } }
            : { accountId, sessionId, lastViewedSessionSeq: { lt: nextCursor } },
        data: { lastViewedSessionSeq: nextCursor, unreadSince },
    });
    if (count === 0) {
        // Compare-and-set lost to a newer frontier from another device of
        // the same Account; report the current truth instead of regressing it.
        const fresh = await readViewerReadStateRowInTx(tx, { accountId, sessionId });
        return buildResult(fresh, false);
    }
    return buildResult(
        { lastViewedSessionSeq: nextCursor, unreadSince },
        true,
        await markActorChanged(nextCursor),
    );
}

/**
 * Batched mark-read sibling of `applyViewerReadCursorOperationInTx` for composed
 * multi-Session mutations (such as bulk reminder placement). Preserves the exact
 * admission, tracking, follow-once clearing, monotonic CAS, and actor-private
 * change publication contracts while collapsing per-Session reads and updates to O(1).
 */
export async function applyViewerMarkReadBatchInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        sessionIds: readonly string[];
        authentication: SessionAccessAuthentication;
    }>,
): Promise<ReadonlyMap<string, Readonly<{ ok: true } | { ok: false; error: ViewerReadCursorOperationError }>>> {
    const uniqueIds = [...new Set(params.sessionIds)];
    const results = new Map<string, Readonly<{ ok: true } | { ok: false; error: ViewerReadCursorOperationError }>>();
    if (uniqueIds.length === 0) return results;
    if (uniqueIds.length === 1) {
        const sid = uniqueIds[0]!;
        const single = await applyViewerReadCursorOperationInTx(tx, {
            accountId: params.accountId,
            sessionId: sid,
            operation: { kind: "mark-read" },
            authentication: params.authentication,
        });
        results.set(sid, single.ok ? { ok: true } : { ok: false, error: single.error });
        return results;
    }

    const account = await tx.account.findUnique({
        where: { id: params.accountId },
        select: { status: true },
    });
    if (!account || account.status !== AccountStatus.active) {
        for (const sid of uniqueIds) results.set(sid, { ok: false, error: "forbidden" });
        return results;
    }

    const projectionContext = await readSessionAccessProjectionContextInTx(tx, [params.accountId]);
    const sessionSelect = withSessionContentSelect({
        ...buildSessionAccessProjectionSelect(params.accountId, projectionContext),
        latestReadyEventSeq: true,
        latestTurnStatus: true,
    });
    const sessionRows: Array<Awaited<ReturnType<typeof decodeSessionStoredContent<any>>>[number]> = [];
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 10 })) {
        const loaded = await tx.session.findMany({
            where: { id: { in: [...chunk] } },
            select: sessionSelect,
        }).then(decodeSessionStoredContent);
        sessionRows.push(...loaded);
    }
    const rowById = new Map(sessionRows.map((row) => [row.id as string, row]));
    const accessDecisions = sessionRows.length > 0
        ? await resolveSessionAccessForRowsInTx(tx, {
            accountId: params.accountId,
            authentication: params.authentication,
            capability: "readTranscript",
        }, sessionRows)
        : new Map();

    const allowedIds: string[] = [];
    for (const sid of uniqueIds) {
        const decision = accessDecisions.get(sid);
        if (!rowById.has(sid) || decision?.status !== "allowed") {
            results.set(sid, { ok: false, error: "forbidden" });
        } else {
            allowedIds.push(sid);
        }
    }
    if (allowedIds.length === 0) return results;

    const followBySessionId = new Map<string, Readonly<{
        following: boolean;
        followPolicy: string | null;
        notifyOnce: string | null;
        hasPersistentFollow: boolean;
    }>>();
    for (const chunk of portableQueryChunks({ values: allowedIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.accountSessionFollow.findMany({
            where: { accountId: params.accountId, sessionId: { in: [...chunk] } },
            select: { sessionId: true, following: true, followPolicy: true, notifyOnce: true, hasPersistentFollow: true },
        });
        for (const row of rows) if (row.sessionId !== null) followBySessionId.set(row.sessionId, row);
    }

    const readStateBySessionId = new Map<string, ViewerReadStateRow>();
    for (const chunk of portableQueryChunks({ values: allowedIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.accountSessionReadState.findMany({
            where: { accountId: params.accountId, sessionId: { in: [...chunk] } },
            select: { sessionId: true, lastViewedSessionSeq: true, unreadSince: true },
        });
        for (const row of rows) {
            readStateBySessionId.set(row.sessionId, {
                lastViewedSessionSeq: row.lastViewedSessionSeq,
                unreadSince: row.unreadSince,
            });
        }
    }

    const toAdvance: Array<Readonly<{ sessionId: string; nextCursor: number }>> = [];
    for (const sid of allowedIds) {
        const session = rowById.get(sid)!;
        const followRow = followBySessionId.get(sid) ?? null;
        const tracked = session.accountId === params.accountId
            ? true
            : isSessionPersonallyTrackedV1({
                ownerAccountId: session.accountId,
                viewerAccountId: params.accountId,
                followFacts: projectSessionFollowFacts(followRow),
            });
        const current = readStateBySessionId.get(sid) ?? null;
        if (!tracked || current === null) {
            results.set(sid, { ok: false, error: tracked ? "internal" : "session-not-tracked" });
            continue;
        }
        results.set(sid, { ok: true });
        if (followRow && followRow.notifyOnce !== null) {
            await clearFulfilledAccountSessionFollowOnceInTx(tx, { accountId: params.accountId, sessionId: sid });
        }
        const visibleSessionSeq = resolveVisibleSessionSeq(session);
        const currentCursor = Math.min(current.lastViewedSessionSeq, visibleSessionSeq);
        const resolved = resolveSessionReadCursorOperation({
            sessionSeq: visibleSessionSeq,
            currentLastViewedSessionSeq: currentCursor,
            operation: { kind: "mark-read" },
        });
        if (resolved.didChange && typeof resolved.nextLastViewedSessionSeq === "number") {
            toAdvance.push({ sessionId: sid, nextCursor: resolved.nextLastViewedSessionSeq });
        }
    }

    if (toAdvance.length === 0) return results;

    const advanced: Array<Readonly<{ sessionId: string; nextCursor: number }>> = [];
    const rawTx = tx as Partial<Pick<Tx, "$executeRaw">>;
    if (toAdvance.length > 1 && typeof rawTx.$executeRaw === "function") {
        const { sql, identifier } = storageSql();
        const table = identifier("AccountSessionReadState");
        const accountIdCol = identifier("accountId");
        const sessionIdCol = identifier("sessionId");
        const lastViewedCol = identifier("lastViewedSessionSeq");
        const unreadSinceCol = identifier("unreadSince");
        // 2 CASE binds + 2 WHERE CAS binds = 4 binds/row; 1 fixed bind (accountId).
        for (const chunk of portableQueryChunks({ values: toAdvance, bindingsPerValue: 4, fixedBindings: 1 })) {
            const cases = sql.join(
                chunk.map((item) => sql.sql`WHEN ${item.sessionId} THEN ${item.nextCursor}`),
                " ",
            );
            const predicates = sql.join(
                chunk.map((item) => sql.sql`(${sessionIdCol} = ${item.sessionId} AND ${lastViewedCol} < ${item.nextCursor})`),
                " OR ",
            );
            const affected = Number(await rawTx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${lastViewedCol} = CASE ${sessionIdCol} ${cases} ELSE ${lastViewedCol} END,
                    ${unreadSinceCol} = NULL
                WHERE ${accountIdCol} = ${params.accountId}
                    AND (${predicates})
            `));
            if (affected === chunk.length) {
                advanced.push(...chunk);
            } else if (affected > 0) {
                const refreshed = await tx.accountSessionReadState.findMany({
                    where: { accountId: params.accountId, sessionId: { in: chunk.map((item) => item.sessionId) } },
                    select: { sessionId: true, lastViewedSessionSeq: true },
                });
                const seqById = new Map(refreshed.map((r) => [r.sessionId, r.lastViewedSessionSeq]));
                for (const item of chunk) {
                    if (seqById.get(item.sessionId) === item.nextCursor) advanced.push(item);
                }
            }
        }
    } else {
        for (const item of toAdvance) {
            const { count } = await tx.accountSessionReadState.updateMany({
                where: { accountId: params.accountId, sessionId: item.sessionId, lastViewedSessionSeq: { lt: item.nextCursor } },
                data: { lastViewedSessionSeq: item.nextCursor, unreadSince: null },
            });
            if (count === 1) advanced.push(item);
        }
    }

    if (advanced.length > 0) {
        const sessionIdsByNextCursor = new Map<number, string[]>();
        for (const item of advanced) {
            const list = sessionIdsByNextCursor.get(item.nextCursor);
            if (list) list.push(item.sessionId);
            else sessionIdsByNextCursor.set(item.nextCursor, [item.sessionId]);
        }
        for (const [nextCursor, sids] of sessionIdsByNextCursor) {
            const hint = { lastViewedSessionSeq: nextCursor, teamSharedResourcesAffect: false };
            if (sids.length === 1) {
                await markAccountChangesForSessionAccounts({
                    tx,
                    sessionId: sids[0]!,
                    accountIds: [params.accountId],
                    hint,
                });
            } else {
                await markAccountProjectionChanges(
                    tx,
                    "session",
                    new Map(sids.map((sid) => [sid, [params.accountId]] as const)),
                    hint,
                );
            }
        }
    }
    return results;
}
