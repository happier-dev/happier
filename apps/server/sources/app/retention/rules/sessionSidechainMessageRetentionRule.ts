import type { Prisma } from "@prisma/client";

import { readFromSimpleCache, writeToSimpleCache } from '@/storage/cache/simpleCache';
import { deleteMessageReactionsForMessageIdsInTx } from '@/app/expressions/deleteMessageReactions';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { createRecoverableExternalSessionHistoricalImportMessageWhere } from '@/app/session/externalSessionHistoricalImportCommand';
import { getDbProviderFromEnv } from '@/config/databaseProvider';
import { db, getActivePrismaRuntime } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { notifySessionTranscriptMutationAfterCommit } from '@/app/session/sessionTranscriptMutationObserver';
import { readElapsedSessionRetentionNoticeAccounts, type SessionRetentionNoticeIdentity } from '@/app/retention/sessionRetentionNoticeDelivery';

const SIDECHAIN_RETENTION_CURSOR_KEY = 'server.retention.session-sidechain-messages.cursor.v1';
// At 100,000 1 KB messages, MySQL exceeded its 15 s transaction deadline and SQLite
// blocked other writes for 15.6 s. Keep deletion transactions to the measured 10,000-row size.
const MAX_SIDECHAIN_DELETES_PER_TRANSACTION = 10_000;
// Even with primary-key deletes, 10,000-row portions hit MySQL's deadline in
// a 300,000-message sidechain. Halve the write work for chains already split.
const MAX_MYSQL_SIDECHAIN_DELETES_PER_PORTION = MAX_SIDECHAIN_DELETES_PER_TRANSACTION / 2;

export type SidechainRetentionCursor = Readonly<{
    sessionId: string;
    sidechainId: string;
}>;

function positiveIntOrDefault(value: number | undefined, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.max(1, Math.floor(value));
}

function parseCursor(value: string | null): SidechainRetentionCursor | null {
    if (value === null) return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        throw new Error(`${SIDECHAIN_RETENTION_CURSOR_KEY} contains invalid JSON`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${SIDECHAIN_RETENTION_CURSOR_KEY} contains an invalid cursor`);
    }
    const candidate = parsed as Record<string, unknown>;
    if (candidate.v === 1 && candidate.sessionId === null && candidate.sidechainId === null) {
        return null;
    }
    if (
        candidate.v !== 1
        || typeof candidate.sessionId !== 'string'
        || candidate.sessionId.length === 0
        || typeof candidate.sidechainId !== 'string'
        || candidate.sidechainId.length === 0
    ) {
        throw new Error(`${SIDECHAIN_RETENTION_CURSOR_KEY} contains an invalid cursor`);
    }
    return {
        sessionId: candidate.sessionId,
        sidechainId: candidate.sidechainId,
    };
}

async function writeCursor(cursor: SidechainRetentionCursor | null, key: string): Promise<void> {
    await writeToSimpleCache(
        key,
        cursor === null
            ? JSON.stringify({ v: 1, sessionId: null, sidechainId: null })
            : JSON.stringify({ v: 1, sessionId: cursor.sessionId, sidechainId: cursor.sidechainId }),
    );
}

async function readCursor(key: string): Promise<SidechainRetentionCursor | null> {
    return parseCursor(await readFromSimpleCache(key));
}

async function findFirstSidechainAfter(cursor: SidechainRetentionCursor | null, sessionWhere?: Prisma.SessionWhereInput): Promise<SidechainRetentionCursor | null> {
    if (cursor) {
        const sameSession = await db.sessionMessage.findFirst({
            where: {
                sessionId: cursor.sessionId,
                ...(sessionWhere ? { session: sessionWhere } : {}),
                sidechainId: { gt: cursor.sidechainId },
            },
            orderBy: [{ sidechainId: 'asc' }, { seq: 'asc' }],
            select: { sessionId: true, sidechainId: true },
        });
        if (sameSession?.sidechainId) {
            return { sessionId: sameSession.sessionId, sidechainId: sameSession.sidechainId };
        }
    }

    // Find the parent first so the message index is probed with an equality on
    // sessionId; a global non-null scan walks every intervening main-chain row.
    const nextSession = await db.session.findFirst({
        where: {
            ...(sessionWhere ? { AND: [sessionWhere] } : {}),
            messages: { some: { sidechainId: { not: null } } },
            ...(cursor ? { id: { gt: cursor.sessionId } } : {}),
        },
        orderBy: { id: 'asc' },
        select: { id: true },
    });
    if (!nextSession) return null;
    const firstSidechain = await db.sessionMessage.findFirst({
        where: { sessionId: nextSession.id, sidechainId: { not: null } },
        orderBy: [{ sidechainId: 'asc' }, { seq: 'asc' }],
        select: { sessionId: true, sidechainId: true },
    });
    if (!firstSidechain?.sidechainId) return null;
    return { sessionId: firstSidechain.sessionId, sidechainId: firstSidechain.sidechainId };
}

function planSidechainPortion(
    count: number,
    remainingDeletes: number,
    wholeLimit: number,
    portionLimit: number,
    alreadyPortioned: boolean,
) {
    const mustFitWhole = !alreadyPortioned && count <= wholeLimit;
    const deleted = mustFitWhole && count > remainingDeletes
        ? 0
        : Math.min(count, remainingDeletes, mustFitWhole ? wholeLimit : portionLimit);
    return { deleted, remaining: count - deleted };
}

async function deleteSidechainMessageChunkInTx(tx: Tx, ids: readonly string[], mysql: boolean): Promise<number> {
    if (mysql) {
        // MySQL scanned the whole SessionMessage table for 950 selected IDs.
        // Keep each chunk on the existing primary key, independent of table size.
        const sql = getActivePrismaRuntime();
        return await tx.$executeRaw`
            DELETE m FROM SessionMessage AS m FORCE INDEX (PRIMARY)
            WHERE m.id IN (${sql.join([...ids])})
        `;
    }
    return (await tx.sessionMessage.deleteMany({ where: { id: { in: [...ids] } } })).count;
}

async function retainSidechainPortion(params: {
    candidate: SidechainRetentionCursor;
    cutoff: Date;
    dryRun: boolean;
    remainingDeletes: number;
    wholeLimit: number;
    portionLimit: number;
    alreadyPortioned: boolean;
    mysql: boolean;
    sessionWhere?: Prisma.SessionWhereInput;
}): Promise<Readonly<{ deleted: number; remaining: number }>> {
    const { candidate, cutoff, dryRun, remainingDeletes, wholeLimit, portionLimit, alreadyPortioned, mysql, sessionWhere } = params;
    const retain = async (tx: Tx) => {
        // The transcript writer takes this same lock before inserting. Once we
        // hold it, eligibility and all deletion statements share one decision.
        if (!dryRun) await acquireSessionAccountCursorLocksInTx(tx, [candidate.sessionId]);
        const freshMessage = await tx.sessionMessage.findFirst({
            where: { ...candidate, createdAt: { gte: cutoff } },
            select: { id: true },
        });
        if (freshMessage) return { deleted: 0, remaining: 0 };

        // Live deletion only needs to know whether the whole chain fits or a
        // suffix follows this portion. Preview keeps the exact snapshot count.
        const count = await tx.sessionMessage.count({
            where: { ...candidate, ...(sessionWhere ? { session: sessionWhere } : {}) },
            take: !dryRun && mysql ? (alreadyPortioned ? portionLimit : Math.max(wholeLimit, portionLimit)) + 1 : undefined,
        });
        if (count === 0) return { deleted: 0, remaining: 0 };

        const records = await tx.sessionSystemRecord.findMany({
            where: { sessionId: candidate.sessionId },
            select: { namespace: true, kind: true, content: true },
        });
        const operationOwnedWhere = createRecoverableExternalSessionHistoricalImportMessageWhere({
            sessionId: candidate.sessionId,
            records,
        });
        if (operationOwnedWhere && await tx.sessionMessage.findFirst({
            where: { AND: [candidate, operationOwnedWhere] },
            select: { id: true },
        })) return { deleted: 0, remaining: 0 };

        const portion = planSidechainPortion(count, remainingDeletes, wholeLimit, portionLimit, alreadyPortioned);
        if (!dryRun && portion.deleted > 0) {
            const rows = await tx.sessionMessage.findMany({
                where: candidate,
                orderBy: [{ seq: 'asc' }, { id: 'asc' }],
                take: portion.deleted,
                select: { id: true },
            });
            const messageIds = rows.map(row => row.id);
            let actualDeletes = 0;
            for (const ids of portableQueryChunks({ values: messageIds, bindingsPerValue: 1 })) {
                actualDeletes += await deleteSidechainMessageChunkInTx(tx, ids, mysql);
            }
            if (actualDeletes !== portion.deleted) throw new Error('Sidechain deletion count changed inside its transaction');
            await deleteMessageReactionsForMessageIdsInTx(tx, messageIds);
            notifySessionTranscriptMutationAfterCommit(tx, { kind: 'remove-messages', messageIds });
        }
        return portion;
    };
    return dryRun ? await inReadSnapshot(retain) : await inTx(retain, { isolationLevel: 'ReadCommitted' });
}

export async function runSessionSidechainMessageRetentionRule(params: {
    cutoff: Date;
    batchSize: number;
    dryRun: boolean;
    maxDeletesPerRulePerRun: number;
    remainingDeletes?: number;
    maxCandidatesPerRulePerRun?: number;
    shouldContinue?: () => boolean;
    startCursor?: SidechainRetentionCursor | null;
    persistCursor?: boolean;
    sessionWhere?: Prisma.SessionWhereInput;
    tierKey?: string;
    notice?: Readonly<{ identity: SessionRetentionNoticeIdentity; now: Date }>;
}): Promise<{
    deleted: number;
    candidatesExamined: number;
    hasMore: boolean;
    nextCursor: SidechainRetentionCursor | null;
    stopReason?: 'row_budget';
}> {
    const batchSize = positiveIntOrDefault(params.batchSize, 1);
    const sweepLimit = positiveIntOrDefault(params.maxDeletesPerRulePerRun, batchSize);
    const wholeLimit = Math.min(sweepLimit, MAX_SIDECHAIN_DELETES_PER_TRANSACTION);
    const mysql = getDbProviderFromEnv(process.env, 'postgres') === 'mysql';
    const portionLimit = mysql ? MAX_MYSQL_SIDECHAIN_DELETES_PER_PORTION : MAX_SIDECHAIN_DELETES_PER_TRANSACTION;
    const remainingDeletes = params.remainingDeletes ?? sweepLimit;
    const maxCandidates = positiveIntOrDefault(params.maxCandidatesPerRulePerRun, batchSize);
    const key = params.tierKey ? `${SIDECHAIN_RETENTION_CURSOR_KEY}.${params.tierKey}` : SIDECHAIN_RETENTION_CURSOR_KEY;
    const persistedCursor: SidechainRetentionCursor | null = Object.prototype.hasOwnProperty.call(params, 'startCursor')
        ? params.startCursor ?? null
        : await readCursor(key);
    let lastCompletedCursor = persistedCursor;
    let deleted = 0;
    let scanned = 0;
    let reachedEnd = false;
    let stopReason: 'row_budget' | undefined;
    let sessionNotice: { sessionId: string; elapsed: boolean } | undefined;

    candidates: while (scanned < maxCandidates && deleted < remainingDeletes) {
        if (params.shouldContinue?.() === false) break;
        const candidate = await findFirstSidechainAfter(lastCompletedCursor, params.sessionWhere);
        if (!candidate) {
            lastCompletedCursor = null;
            reachedEnd = true;
            break;
        }
        scanned += 1;

        if (params.notice && sessionNotice?.sessionId !== candidate.sessionId) {
            const session = await db.session.findUnique({ where: { id: candidate.sessionId }, select: { accountId: true } });
            const elapsed = session !== null &&
                (await readElapsedSessionRetentionNoticeAccounts(params.notice.identity, [session.accountId], params.notice.now))
                    .has(session.accountId);
            sessionNotice = { sessionId: candidate.sessionId, elapsed };
        }
        if (sessionNotice?.elapsed === false) {
            lastCompletedCursor = candidate;
            continue;
        }

        const portionParams = {
            candidate,
            cutoff: params.cutoff,
            dryRun: params.dryRun,
            wholeLimit,
            portionLimit,
            mysql,
            sessionWhere: params.sessionWhere,
        };
        let portion = await retainSidechainPortion({
            ...portionParams, remainingDeletes: remainingDeletes - deleted, alreadyPortioned: false,
        });
        for (;;) {
            deleted += portion.deleted;
            if (portion.remaining === 0) break;
            // Leave the cursor before the deferred or partly deleted sidechain.
            if (portion.deleted === 0 || deleted === remainingDeletes) {
                stopReason = 'row_budget';
                break candidates;
            }
            if (params.shouldContinue?.() === false) break candidates;

            const budget = remainingDeletes - deleted;
            // Preview keeps the first read snapshot's count. Live deletion takes
            // the writer's lock again so a fresh append can preserve the remainder.
            portion = params.dryRun
                ? planSidechainPortion(portion.remaining, budget, wholeLimit, portionLimit, true)
                : await retainSidechainPortion({ ...portionParams, remainingDeletes: budget, alreadyPortioned: true });
        }
        lastCompletedCursor = candidate;
    }

    if (params.persistCursor ?? !params.dryRun) {
        await writeCursor(lastCompletedCursor, key);
    }

    return {
        deleted,
        candidatesExamined: scanned,
        hasMore: !reachedEnd,
        ...(stopReason ? { stopReason } : {}),
        nextCursor: lastCompletedCursor,
    };
}
