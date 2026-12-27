import type { Prisma } from "@prisma/client";

import { readFromSimpleCache, writeToSimpleCache } from '@/storage/cache/simpleCache';
import { deleteMessageReactionsForMessageIdsInTx } from '@/app/expressions/deleteMessageReactions';
import { createRecoverableExternalSessionHistoricalImportMessageWhere } from '@/app/session/externalSessionHistoricalImportCommand';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { notifySessionTranscriptMutationAfterCommit } from '@/app/session/sessionTranscriptMutationObserver';
import { readElapsedSessionRetentionNoticeAccounts, type SessionRetentionNoticeIdentity } from '@/app/retention/sessionRetentionNoticeDelivery';

const SIDECHAIN_RETENTION_CURSOR_KEY = 'server.retention.session-sidechain-messages.cursor.v1';

export type SidechainRetentionCursor = Readonly<{
    sessionId: string;
    sidechainId: string;
}>;

/** A preview deletes nothing, so it also keeps the last message it counted of an unfinished sidechain. */
export type SidechainPreviewCursor = SidechainRetentionCursor & Readonly<{ countedSeq?: number }>;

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

async function readLatestSidechainMessage(cursor: SidechainRetentionCursor, includeAccount = false) {
    return db.sessionMessage.findFirst({
        where: cursor,
        orderBy: { seq: 'desc' },
        select: { createdAt: true, session: includeAccount ? { select: { accountId: true } } : false },
    });
}

async function countDryRunRows(params: {
    cursor: SidechainRetentionCursor;
    afterSeq: number | null;
    limit: number;
}): Promise<Readonly<{ counted: number; lastSeq: number | null }>> {
    let counted = 0;
    let afterSeq = params.afterSeq;

    while (counted < params.limit) {
        const pageLimit = Math.min(100, params.limit - counted);
        const rows: Array<{ seq: number }> = await db.sessionMessage.findMany({
            where: {
                ...params.cursor,
                ...(afterSeq === null ? {} : { seq: { gt: afterSeq } }),
            },
            orderBy: { seq: 'asc' },
            take: pageLimit,
            select: { seq: true },
        });
        if (rows.length === 0) break;
        counted += rows.length;
        afterSeq = rows[rows.length - 1]?.seq ?? afterSeq;
        if (rows.length < pageLimit) break;
    }

    return { counted, lastSeq: afterSeq };
}

function createOperationOwnedSidechainWhere(params: {
    cursor: SidechainRetentionCursor;
    records: readonly Readonly<{
        namespace: unknown;
        kind: unknown;
        content: unknown;
    }>[];
}) {
    const operationOwnedWhere = createRecoverableExternalSessionHistoricalImportMessageWhere({
        sessionId: params.cursor.sessionId,
        records: params.records,
    });
    return operationOwnedWhere === null
        ? null
        : {
            AND: [
                { sidechainId: params.cursor.sidechainId },
                operationOwnedWhere,
            ],
        };
}

async function isSidechainProtectedByRecoverableHistoricalImport(
    cursor: SidechainRetentionCursor,
): Promise<boolean> {
    const records = await db.sessionSystemRecord.findMany({
        where: { sessionId: cursor.sessionId },
        select: { namespace: true, kind: true, content: true },
    });
    const ownedSidechainWhere = createOperationOwnedSidechainWhere({ cursor, records });
    if (ownedSidechainWhere === null) return false;
    return await db.sessionMessage.findFirst({
        where: ownedSidechainWhere,
        select: { id: true },
    }) !== null;
}

async function deleteExpiredSidechainBatch(params: {
    cursor: SidechainRetentionCursor;
    cutoff: Date;
    limit: number;
    sessionWhere?: Prisma.SessionWhereInput;
}): Promise<Readonly<{ deleted: number; protected: boolean }>> {
    // The eligibility rule -- prune only a sidechain whose every message is
    // expired -- is carried by the DELETE predicate itself rather than by a
    // preceding read, because a preceding read cannot see a live message that
    // commits after it answers. Isolation cannot supply that: the canonical
    // live transcript writer runs at ReadCommitted
    // (`sessionWriteService.createSessionMessageAttempt`), so PostgreSQL SSI
    // never reports the read/write conflict to a Serializable sweep, and a
    // Serializable snapshot is blind to the commit by construction. At
    // ReadCommitted the guarded delete evaluates liveness on its own statement
    // snapshot, so a sidechain that gained a message before the delete matches
    // nothing instead of losing its history.
    return await inTx(async (tx) => {
        const rows = await tx.sessionMessage.findMany({
            where: params.cursor,
            orderBy: { seq: 'asc' },
            take: params.limit,
            select: { id: true },
        });
        if (rows.length === 0) return { deleted: 0, protected: false };

        const records = await tx.sessionSystemRecord.findMany({
            where: { sessionId: params.cursor.sessionId },
            select: { namespace: true, kind: true, content: true },
        });
        const ownedSidechainWhere = createOperationOwnedSidechainWhere({
            cursor: params.cursor,
            records,
        });
        if (
            ownedSidechainWhere !== null
            && await tx.sessionMessage.findFirst({
                where: ownedSidechainWhere,
                select: { id: true },
            })
        ) {
            return { deleted: 0, protected: true };
        }

        const rowIds = rows.map((row) => row.id);
        let deletedCount = 0;
        for (const idChunk of portableQueryChunks({ values: rowIds, bindingsPerValue: 1, fixedBindings: 16 })) {
            const result = await tx.sessionMessage.deleteMany({
                where: {
                    id: { in: [...idChunk] },
                    ...params.cursor,
                    createdAt: { lt: params.cutoff },
                    session: {
                        ...(params.sessionWhere ? { AND: [params.sessionWhere] } : {}),
                        messages: {
                            none: {
                                sidechainId: params.cursor.sidechainId,
                                createdAt: { gte: params.cutoff },
                            },
                        },
                    },
                },
            });
            deletedCount += result.count;
        }
        if (deletedCount > 0) {
            let deletedMessageIds = rowIds;
            if (deletedCount !== rowIds.length) {
                const survivorIds = new Set<string>();
                for (const idChunk of portableQueryChunks({ values: rowIds, bindingsPerValue: 1 })) {
                    const survivors = await tx.sessionMessage.findMany({
                        where: { id: { in: [...idChunk] } },
                        select: { id: true },
                    });
                    for (const row of survivors) survivorIds.add(row.id);
                }
                deletedMessageIds = rowIds.filter((id) => !survivorIds.has(id));
            }
            await deleteMessageReactionsForMessageIdsInTx(tx, deletedMessageIds);
            notifySessionTranscriptMutationAfterCommit(tx, {
                kind: 'remove-messages',
                messageIds: deletedMessageIds,
            });
        }
        return { deleted: deletedCount, protected: false };
    }, { isolationLevel: 'ReadCommitted' });
}

async function sidechainStillExpired(params: {
    cursor: SidechainRetentionCursor;
    cutoff: Date;
}): Promise<boolean> {
    const latest = await readLatestSidechainMessage(params.cursor);
    return latest !== null && latest.createdAt < params.cutoff;
}

export async function runSessionSidechainMessageRetentionRule(params: {
    cutoff: Date;
    batchSize: number;
    dryRun: boolean;
    maxDeletesPerRulePerRun: number;
    maxCandidatesPerRulePerRun?: number;
    shouldContinue?: () => boolean;
    startCursor?: SidechainPreviewCursor | null;
    persistCursor?: boolean;
    sessionWhere?: Prisma.SessionWhereInput;
    tierKey?: string;
    notice?: Readonly<{ identity: SessionRetentionNoticeIdentity; now: Date }>;
}): Promise<{
    deleted: number;
    candidatesExamined: number;
    hasMore: boolean;
    nextCursor: SidechainPreviewCursor | null;
}> {
    const batchSize = positiveIntOrDefault(params.batchSize, 1);
    const maxDeletes = positiveIntOrDefault(params.maxDeletesPerRulePerRun, batchSize);
    const maxCandidates = positiveIntOrDefault(params.maxCandidatesPerRulePerRun, batchSize);
    const key = params.tierKey ? `${SIDECHAIN_RETENTION_CURSOR_KEY}.${params.tierKey}` : SIDECHAIN_RETENTION_CURSOR_KEY;
    const persistedCursor: SidechainPreviewCursor | null = Object.prototype.hasOwnProperty.call(params, 'startCursor')
        ? params.startCursor ?? null
        : await readCursor(key);
    let scanCursor: SidechainRetentionCursor | null = persistedCursor;
    let previewResume = params.dryRun && persistedCursor?.countedSeq !== undefined
        ? { afterSeq: persistedCursor.countedSeq, candidate: { sessionId: persistedCursor.sessionId, sidechainId: persistedCursor.sidechainId } }
        : undefined;
    let lastCompletedCursor = persistedCursor;
    let deleted = 0;
    let scanned = 0;
    let yielded = false;
    let sessionNotice: { sessionId: string; elapsed: boolean } | undefined;

    let reachedEnd = false;
    while (scanned < maxCandidates && deleted < maxDeletes) {
        if (params.shouldContinue && !params.shouldContinue()) {
            yielded = true;
            break;
        }
        const resumed = previewResume;
        previewResume = undefined;
        const candidate = resumed?.candidate ?? await findFirstSidechainAfter(scanCursor, params.sessionWhere);
        if (!candidate) {
            lastCompletedCursor = null;
            reachedEnd = true;
            break;
        }
        scanCursor = candidate;
        if (!resumed) scanned += 1;

        if (sessionNotice?.sessionId === candidate.sessionId && !sessionNotice.elapsed) {
            lastCompletedCursor = candidate;
            continue;
        }

        const checkNotice = params.notice !== undefined && sessionNotice?.sessionId !== candidate.sessionId;
        const latest = await readLatestSidechainMessage(candidate, checkNotice);
        if (latest === null || latest.createdAt >= params.cutoff) {
            lastCompletedCursor = candidate;
            continue;
        }
        if (checkNotice && params.notice) {
            const { accountId } = latest.session;
            const elapsed = await readElapsedSessionRetentionNoticeAccounts(params.notice.identity, [accountId], params.notice.now);
            sessionNotice = { sessionId: candidate.sessionId, elapsed: elapsed.has(accountId) };
            if (!sessionNotice.elapsed) {
                lastCompletedCursor = candidate;
                continue;
            }
        }

        if (params.dryRun) {
            if (await isSidechainProtectedByRecoverableHistoricalImport(candidate)) {
                lastCompletedCursor = candidate;
                continue;
            }
            const { counted, lastSeq } = await countDryRunRows({
                cursor: candidate,
                afterSeq: resumed?.afterSeq ?? null,
                limit: maxDeletes - deleted,
            });
            deleted += counted;
            lastCompletedCursor = deleted >= maxDeletes && lastSeq !== null
                ? { ...candidate, countedSeq: lastSeq } : candidate;
            continue;
        }

        let madeProgress = false;
        let protectedByRecoverableHistoricalImport = false;
        while (deleted < maxDeletes) {
            const limit = Math.min(batchSize, maxDeletes - deleted);
            const batch = await deleteExpiredSidechainBatch({
                cursor: candidate,
                cutoff: params.cutoff,
                sessionWhere: params.sessionWhere,
                limit,
            });
            if (batch.protected) {
                protectedByRecoverableHistoricalImport = true;
                break;
            }
            if (batch.deleted === 0) break;
            madeProgress = true;
            deleted += batch.deleted;
            if (batch.deleted < limit) break;
        }

        if (protectedByRecoverableHistoricalImport) {
            lastCompletedCursor = candidate;
            continue;
        }

        const remainsExpired = await sidechainStillExpired({ cursor: candidate, cutoff: params.cutoff });
        if (remainsExpired) {
            // Keep the persisted cursor before this sidechain so the next sweep resumes it. A zero
            // progress result also stops the run instead of spinning on a contended or raced row.
            if (!madeProgress || deleted >= maxDeletes) break;
            continue;
        }
        lastCompletedCursor = candidate;
    }

    if (params.persistCursor ?? !params.dryRun) {
        await writeCursor(lastCompletedCursor, key);
    }

    return {
        deleted,
        candidatesExamined: scanned,
        hasMore: yielded || (!reachedEnd && (scanned >= maxCandidates || deleted >= maxDeletes)),
        nextCursor: lastCompletedCursor,
    };
}
