import type { Prisma } from "@prisma/client";
import { discussionHasUnreadMessageSql } from "@/app/discussions/attentionFacts";
import { discussionSqlName as name, discussionSqlTimestamp } from "@/app/discussions/readSql";
import { ordinaryPendingMessageSql } from "@/app/session/pending/pendingQueueVisibility";
import type { Tx } from "@/storage/inTx";
import { prismaRuntime as sql } from "@/storage/prisma";
import { SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';

/**
 * One existing page-sized work batch. This is an internal memory/bind bound,
 * never a semantic ceiling: the iterator keeps advancing until the candidate
 * relation is exhausted or its caller has enough exact rows.
 */
export const SESSION_PERSONAL_ATTENTION_SCAN_BATCH_SIZE = SESSION_LIST_PAGE_MAX_LIMIT;

/**
 * Iterate an exact attention relation without turning a work batch into a
 * semantic result ceiling. The caller owns provider ordering/cursors; this
 * owner fixes the bounded candidate/admission lifecycle used by listing and
 * count projections.
 */
export async function* iterateBoundedSessionPersonalAttentionRows<Row, Cursor>(params: Readonly<{
    initialCursor?: Cursor;
    readCandidates: (page: Readonly<{ cursor: Cursor | undefined; take: number }>) => Promise<ReadonlyArray<Row>>;
    cursorAfter: (rows: ReadonlyArray<Row>) => Cursor;
    admitCandidates: (rows: ReadonlyArray<Row>) => Promise<ReadonlyArray<Row>>;
}>): AsyncGenerator<ReadonlyArray<Row>, void, void> {
    let cursor = params.initialCursor;
    while (true) {
        const candidates = await params.readCandidates({
            cursor,
            take: SESSION_PERSONAL_ATTENTION_SCAN_BATCH_SIZE,
        });
        if (candidates.length === 0) return;
        const admitted = await params.admitCandidates(candidates);
        if (admitted.length > 0) yield admitted;
        if (candidates.length < SESSION_PERSONAL_ATTENTION_SCAN_BATCH_SIZE) return;
        cursor = params.cursorAfter(candidates);
    }
}

/** Tracking is ownership or an active Follow; retained read rows never establish it. */
export function createSessionPersonallyTrackedWhere(accountId: string): Prisma.SessionWhereInput {
    return { OR: [{ accountId }, { accountFollows: { some: { accountId, following: true, hasPersistentFollow: true } } }] };
}

/**
 * Provider-safe superset for bounded personal-attention reads.
 *
 * Cross-model cursor comparisons cannot be represented by Prisma's
 * `SessionWhereInput`. This predicate therefore keeps only relational `EXISTS`
 * candidacy in the database. The listing scan confirms each bounded page via
 * the canonical personal projector and continues until the requested result
 * page is full or this candidate relation is exhausted.
 */
export function createSessionPersonalAttentionCandidateWhere(params: Readonly<{
    accountId: string;
    now?: Date;
}>): Prisma.SessionWhereInput {
    const now = params.now ?? new Date();
    const dueReminderWhere = {
        sessionAttentionStandings: {
            some: {
                accountId: params.accountId,
                remindAt: { lte: now },
            },
        },
    } satisfies Prisma.SessionWhereInput;
    // Candidacy only: the source-backed projector admits fulfilled exact
    // occurrences. Armed or malformed custody creates no attention.
    const onceWhere = { accountFollows: { some: { accountId: params.accountId, notifyOnce: { not: null } } } } satisfies Prisma.SessionWhereInput;

    // Independent Discussion cursors are admitted through their resource grants.
    // Tracking, due reminders and one-shot custody form the provider-safe
    // candidate superset; bounded projection applies the exact attention policy.
    return { OR: [createSessionPersonallyTrackedWhere(params.accountId), dueReminderWhere, onceWhere] };
}

/**
 * A keyset of Sessions with a possible attention signal. Sequence comparisons
 * use upper bounds until publication and capabilities can be applied to admitted
 * rows. Access and exact attention are resolved by the caller in this snapshot.
 */
export async function readSessionAttentionSignalPageInTx(tx: Tx, input: Readonly<{
    accountIds: readonly string[];
    now: Date;
    activeOnly?: boolean;
    cursor?: string;
    take: number;
}>) {
    if (input.accountIds.length === 0) return [];
    const accounts = sql.join(input.accountIds);
    const after = (id: Prisma.Sql) => input.cursor === undefined ? sql.empty : sql.sql`AND ${id} > ${input.cursor}`;
    const nativePressure = sql.sql`
        (s.${name('pendingBlockedCount')} > 0 OR s.${name('pendingActivationFailureCode')} IS NOT NULL
            OR s.${name('pendingSharedActionConfirmationCount')} > 0
            OR (s.active = false AND s.${name('pendingCount')} > 0 AND EXISTS (
                SELECT 1 FROM ${name('SessionPendingMessage')} pm
                WHERE pm.${name('sessionId')} = s.id AND pm.status = 'queued' AND pm.${name('targetExecutionRunId')} IS NULL
                    AND pm.${name('authorAccountId')} <> s.${name('accountId')} AND ${sql.raw(ordinaryPendingMessageSql('pm'))}))
            OR (s.active = true AND (s.${name('pendingPermissionRequestCount')} > 0
                OR s.${name('pendingUserActionRequestCount')} > 0)))`;
    // Start each signal at its Account-keyed source instead of probing every
    // Session on the Home for every cursor and follow relation.
    return await tx.$queryRaw<Array<{ id: string }>>(sql.sql`
        WITH signal_ids AS (
            SELECT r.${name('sessionId')} AS id
            FROM ${name('AccountSessionReadState')} r
            JOIN ${name('Session')} s ON s.id = r.${name('sessionId')}
            WHERE r.${name('accountId')} IN (${accounts}) ${after(sql.sql`r.${name('sessionId')}`)}
                AND (r.${name('lastViewedSessionSeq')} < s.seq
                    OR r.${name('lastViewedSessionSeq')} < s.${name('latestReadyEventSeq')}
                    OR s.seq < s.${name('latestReadyEventSeq')})
            UNION
            SELECT d.${name('anchorSessionId')} AS id
            FROM ${name('DiscussionReadState')} c
            JOIN ${name('Discussion')} d ON d.id = c.${name('discussionId')}
            WHERE c.${name('accountId')} IN (${accounts}) AND d.${name('archivedAt')} IS NULL
                AND d.${name('anchorSessionId')} IS NOT NULL ${after(sql.sql`d.${name('anchorSessionId')}`)}
                AND ${discussionHasUnreadMessageSql({
                    discussionId: sql.sql`c.${name('discussionId')}`, accountId: sql.sql`c.${name('accountId')}`,
                    lastReadSeq: sql.sql`c.${name('lastReadSeq')}`,
                })}
            UNION
            SELECT a.${name('sessionId')} AS id FROM ${name('SessionAttentionStanding')} a
            WHERE a.${name('accountId')} IN (${accounts}) ${after(sql.sql`a.${name('sessionId')}`)}
                AND (a.standing = true OR a.${name('remindAt')} <= ${discussionSqlTimestamp(input.now)})
            UNION
            SELECT f.${name('sessionId')} AS id FROM ${name('AccountSessionFollow')} f
            WHERE f.${name('accountId')} IN (${accounts}) AND f.${name('sessionId')} IS NOT NULL
                AND f.${name('notifyOnce')} IS NOT NULL ${after(sql.sql`f.${name('sessionId')}`)}
            UNION
            SELECT s.id FROM ${name('Session')} s
            WHERE s.${name('accountId')} IN (${accounts}) AND ${nativePressure} ${after(sql.sql`s.id`)}
            UNION
            SELECT f.${name('sessionId')} AS id FROM ${name('AccountSessionFollow')} f
            JOIN ${name('Session')} s ON s.id = f.${name('sessionId')}
            WHERE f.${name('accountId')} IN (${accounts}) AND f.following = true AND f.${name('hasPersistentFollow')} = true
                AND ${nativePressure} ${after(sql.sql`f.${name('sessionId')}`)}
        )
        SELECT ids.id FROM signal_ids ids JOIN ${name('Session')} s ON s.id = ids.id
        ${input.activeOnly ? sql.sql`WHERE s.${name('archivedAt')} IS NULL` : sql.empty}
        ORDER BY ids.id ASC LIMIT ${input.take}
    `);
}
