import type { z } from 'zod/mini';
import type { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { canReadSessionConnectedAccountReferences, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { SESSION_ACCESS_SESSION_BATCH_SIZE, type SessionAccessOperationDecision } from '@/app/session/access/sessionAccess';
import { readSessionTranscriptRowsInTx, sessionTranscriptReadDenial, type SessionTranscriptAccessWitness, type SessionTranscriptHeader } from '@/app/session/access/readSessionTranscriptRows';
import { isExternalShareableSessionTurnVisible, isSessionTranscriptShareable, isSessionTurnVisibleWithinPublication, resolveSessionTranscriptNonOwnerRecencyMs, resolveSessionTurnPublicationCeiling, hasSessionTranscriptPublicationLiveFacts } from '@/app/session/sessionTranscriptPublicationPolicy';
import { parseStoredSessionTurns, parseStoredSessionTurnTranscriptAnchors, parseStoredSessionTurnUsageWaits, readStoredSessionTurnAuthorityInput, type SessionTurnStoredRow } from '@/app/session/turns/parseSessionTurnState';
import { inReadSnapshot } from '@/storage/inTx';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { resolveSessionAccessForRowsInTx } from '@/app/session/access/sessionAccess';
type TurnsInput = Readonly<{
    userId: string;
    authentication: SessionAccessAuthentication;
}>;
export type SessionTurnsReadResponse = {
    status: 200;
    body: z.infer<typeof SessionTurnsProjectionV1Schema>;
} | ReturnType<typeof sessionTranscriptReadDenial>;
type TranscriptRows = ReadonlyMap<string, SessionTranscriptHeader>;
type TranscriptRow = Awaited<ReturnType<typeof readSessionTranscriptRowsInTx>>['rows'] extends ReadonlyMap<string, infer Row> ? Row : never;

type ReadSessionTurnsForRowsInput = TurnsInput & Readonly<{
    sessionIds: readonly string[];
    exactTurns?: readonly { sessionId: string; turnId: string }[];
    includeTurnNumbers?: false;
    updatedAfter?: number;
    seqRangeBySessionId?: ReadonlyMap<string, SessionTurnsSeqRange>;
    turnIds?: readonly string[];
    includeActiveLatestTurn?: boolean;
}> & (
    Readonly<{ rows: ReadonlyMap<string, TranscriptRow>; decisions?: undefined }>
    | Readonly<{ rows: ReadonlyMap<string, SessionTranscriptHeader>; decisions: ReadonlyMap<string, SessionAccessOperationDecision> }>
);

/**
 * Turns for Sessions whose rows the caller already read in this snapshot. The caller's
 * row read may serve other components; the `readTranscript` decision is this component's own.
 */
export async function readSessionTurnsForRowsInTx(tx: Tx, input: ReadSessionTurnsForRowsInput): Promise<ReadonlyMap<string, PromiseSettledResult<SessionTurnsReadResponse>>> {
    const uniqueSessionIds = [...new Set(input.sessionIds)];
    const rows = uniqueSessionIds.flatMap(id => { const row = input.rows.get(id); return row ? [row] : []; });
    const decisions = input.decisions ?? await resolveSessionAccessForRowsInTx(tx, {
        accountId: input.userId, authentication: input.authentication, capability: 'readTranscript',
    }, rows as TranscriptRow[]);
    const access = { rows: new Map(rows.map(row => [row.id, row])), decisions };
    const { bySession, totalCountBySession } = await readTurnRowsInTx(tx, {
        access,
        sessionIds: uniqueSessionIds,
        exactTurns: input.exactTurns,
        updatedAfter: input.updatedAfter,
        seqRangeBySessionId: input.seqRangeBySessionId,
        turnIds: input.turnIds,
        includeActiveLatestTurn: input.includeActiveLatestTurn,
    });
    const isPartial = input.exactTurns !== undefined || input.updatedAfter !== undefined
        || input.seqRangeBySessionId !== undefined || input.turnIds !== undefined;
    const turnNumbersBySession = isPartial && input.includeTurnNumbers !== false
        ? await resolvePartialTurnNumbersInTx(tx, uniqueSessionIds, access, bySession, {
            explicitTurnIds: input.turnIds ? new Set(input.turnIds) : undefined,
            isExactTurnsOnly: input.exactTurns !== undefined && input.seqRangeBySessionId === undefined && input.updatedAfter === undefined,
            seqRangeBySessionId: input.seqRangeBySessionId,
            updatedAfter: input.updatedAfter,
            totalCountBySession,
        })
        : undefined;
    return projectTurns(uniqueSessionIds, access,
        canReadSessionConnectedAccountReferences(input.authentication),
        bySession, undefined, undefined, input.includeTurnNumbers === false ? null : turnNumbersBySession);
}

const SESSION_TURN_READ_SELECT = {
    sessionId: true,
    turnId: true,
    agentId: true,
    agentTurnId: true,
    status: true,
    initiator: true,
    workDepth: true,
    workflowInvocationJson: true,
    automationLifecycleFactsJson: true,
    startedAt: true,
    updatedAt: true,
    terminalAt: true,
    lastRuntimeIssueJson: true,
    transcriptAnchorsJson: true,
    transcriptAnchorProjectionVersion: true,
    transcriptAnchorMinSeq: true,
    transcriptAnchorMaxSeq: true,
    usageWaitsJson: true,
    rollbackState: true,
    rollbackReason: true,
    agentRollbackOrdinal: true,
    rollbackUpdatedAt: true,
    lastMutationId: true,
} as const;

const ordinaryTurnReadBindings = { bindingsPerValue: 1, fixedBindings: 2 };

export type SessionTurnsSeqRange = Readonly<{
    minSeq: number;
    maxSeq: number;
}>;

type ReadTurnRowsInput = Readonly<{
    access: Readonly<{ decisions: ReadonlyMap<string, { status: string }>; rows?: TranscriptRows }>;
    sessionIds: readonly string[];
    recentCommittedTurns?: number;
    updatedAfter?: number;
    seqRangeBySessionId?: ReadonlyMap<string, SessionTurnsSeqRange>;
    turnIds?: readonly string[];
    includeActiveLatestTurn?: boolean;
    exactTurns?: readonly { sessionId: string; turnId: string }[];
}>;

function doesLegacyTurnOverlapSeqRange(
    row: Readonly<{ transcriptAnchorsJson?: string | null }>,
    seqRange: SessionTurnsSeqRange,
): boolean {
    const anchors = parseStoredSessionTurnTranscriptAnchors(row.transcriptAnchorsJson);
    if (!anchors) return true;
    const seqs = [
        anchors.startUserMessageSeq,
        ...(anchors.userMessageSeqs ?? []),
        anchors.startSeqInclusive,
        anchors.endSeqInclusive,
        anchors.finalAssistantMessageSeq,
    ].filter((value): value is number => typeof value === 'number');
    if (seqs.length === 0) return true;
    const minSeq = Math.min(...seqs);
    const maxSeq = Math.max(...seqs);
    return minSeq <= seqRange.maxSeq && maxSeq >= seqRange.minSeq;
}

function isRowInSeqRange(
    row: Readonly<{
        transcriptAnchorProjectionVersion?: number;
        transcriptAnchorMinSeq?: number | null;
        transcriptAnchorMaxSeq?: number | null;
        transcriptAnchorsJson?: string | null;
    }>,
    seqRange: SessionTurnsSeqRange,
): boolean {
    if (row.transcriptAnchorProjectionVersion === 1) {
        return typeof row.transcriptAnchorMinSeq === 'number'
            && typeof row.transcriptAnchorMaxSeq === 'number'
            && row.transcriptAnchorMinSeq <= seqRange.maxSeq
            && row.transcriptAnchorMaxSeq >= seqRange.minSeq;
    }
    return doesLegacyTurnOverlapSeqRange(row, seqRange);
}

async function readTurnRowsInTx(tx: Tx, input: ReadTurnRowsInput) {
    const allowedIds = input.sessionIds.filter(id => input.access.decisions.get(id)?.status === 'allowed');
    const select = SESSION_TURN_READ_SELECT;
    const readTurns = (remaining?: number, cursor?: { sessionId: string; turnId: string }) => tx.sessionTurn.findMany({
        where: { sessionId: { in: allowedIds }, ...(remaining === undefined ? {} : { status: { not: 'in_progress' } }) },
        orderBy: remaining === undefined ? [{ updatedAt: 'asc' }, { createdAt: 'asc' }]
            : [{ startedAt: 'desc' }, { createdAt: 'desc' }, { turnId: 'desc' }],
        ...(remaining === undefined ? {} : { take: remaining }),
        ...(cursor ? { cursor: { sessionId_turnId: cursor }, skip: 1 } : {}),
        select,
    });
    const turns: Awaited<ReturnType<typeof readTurns>> = [];
    const seenTurnKeys = new Set<string>();
    const pushRows = (rows: Awaited<ReturnType<typeof readTurns>>) => {
        for (const row of rows) {
            const key = `${row.sessionId}\0${row.turnId}`;
            if (seenTurnKeys.has(key)) continue;
            seenTurnKeys.add(key);
            turns.push(row);
        }
    };
    let totalCountBySession: Map<string, number> | undefined;
    if (allowedIds.length) {
        if (input.exactTurns !== undefined) {
            const exact = input.exactTurns.filter(({ sessionId }) => input.access.decisions.get(sessionId)?.status === 'allowed');
            for (const chunk of portableQueryChunks({ values: exact, bindingsPerValue: 2, fixedBindings: 0 })) {
                pushRows(await tx.sessionTurn.findMany({ where: { OR: [...chunk] }, select }));
            }
        }
        else if (input.updatedAfter !== undefined || input.seqRangeBySessionId !== undefined) {
            const explicitTurnIds = [...new Set(input.turnIds ?? [])];
            const explicitSet = new Set(explicitTurnIds);
            const sessionClauses: Array<Record<string, unknown>> = [];
            for (const sessionId of allowedIds) {
                const sessionRow = input.access.rows?.get(sessionId);
                const latestTurnId = sessionRow?.latestTurnId ?? null;
                const orClauses: Array<Record<string, unknown>> = [
                    { status: { in: ['in_progress', 'waiting'] } },
                ];
                if (input.updatedAfter !== undefined) {
                    orClauses.push({ updatedAt: { gte: BigInt(input.updatedAfter) } });
                }
                const seqRange = input.seqRangeBySessionId?.get(sessionId);
                if (seqRange) {
                    orClauses.push({
                        transcriptAnchorProjectionVersion: 1,
                        transcriptAnchorMinSeq: { lte: seqRange.maxSeq },
                        transcriptAnchorMaxSeq: { gte: seqRange.minSeq },
                    });
                    // Preserve unbackfilled version=0 rows; filtered in memory below.
                    orClauses.push({ transcriptAnchorProjectionVersion: 0 });
                }
                if (latestTurnId) {
                    orClauses.push({ turnId: latestTurnId });
                }
                sessionClauses.push({ sessionId, OR: orClauses });
            }
            const inlineExplicit = explicitTurnIds.length > 0
                && allowedIds.length <= SESSION_ACCESS_SESSION_BATCH_SIZE
                && sessionClauses.length * 10 + allowedIds.length + explicitTurnIds.length <= 900;
            if (inlineExplicit) {
                pushRows(await tx.sessionTurn.findMany({
                    where: { OR: [...sessionClauses, { sessionId: { in: allowedIds }, turnId: { in: explicitTurnIds } }] },
                    orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                    select,
                }));
            } else {
                for (const chunk of portableQueryChunks({ values: sessionClauses, bindingsPerValue: 10, fixedBindings: 0 })) {
                    pushRows(await tx.sessionTurn.findMany({
                        where: { OR: [...chunk] },
                        orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                        select,
                    }));
                }
                if (explicitTurnIds.length > 0) {
                    for (let offset = 0; offset < allowedIds.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
                        const sessionChunk = allowedIds.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
                        for (const turnChunk of portableQueryChunks({ values: explicitTurnIds, bindingsPerValue: 1, fixedBindings: sessionChunk.length })) {
                            pushRows(await tx.sessionTurn.findMany({
                                where: { sessionId: { in: sessionChunk }, turnId: { in: [...turnChunk] } },
                                orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                                select,
                            }));
                        }
                    }
                }
            }
            if (input.seqRangeBySessionId) {
                // One batched count per batch lets partial reads skip turnNumber subqueries
                // whenever all turns of a Session are already loaded (and keeps SQL O(1) across N Sessions).
                totalCountBySession = new Map<string, number>();
                for (const chunk of portableQueryChunks({ values: allowedIds, ...ordinaryTurnReadBindings })) {
                    const grouped = await tx.sessionTurn.groupBy({
                        by: ['sessionId'],
                        where: { sessionId: { in: [...chunk] } },
                        _count: { _all: true },
                    });
                    for (const entry of grouped) {
                        totalCountBySession.set(entry.sessionId, entry._count._all);
                    }
                }
                // Filter version=0 legacy turns that were only fetched by the legacy fallback clause.
                const kept: typeof turns = [];
                for (const row of turns) {
                    const seqRange = input.seqRangeBySessionId.get(row.sessionId);
                    const sessionRow = input.access.rows?.get(row.sessionId);
                    const alwaysKeep = row.status === 'in_progress'
                        || row.status === 'waiting'
                        || row.turnId === sessionRow?.latestTurnId
                        || explicitSet.has(row.turnId)
                        || (input.updatedAfter !== undefined && toTurnStartBigInt(row.updatedAt) >= BigInt(input.updatedAfter));
                    if (alwaysKeep || !seqRange || row.transcriptAnchorProjectionVersion !== 0 || doesLegacyTurnOverlapSeqRange(row, seqRange)) {
                        kept.push(row);
                    }
                }
                turns.length = 0;
                turns.push(...kept);
            }
            turns.sort((left, right) => {
                const leftUpdated = toTurnStartBigInt(left.updatedAt);
                const rightUpdated = toTurnStartBigInt(right.updatedAt);
                if (leftUpdated !== rightUpdated) return leftUpdated < rightUpdated ? -1 : 1;
                return left.turnId < right.turnId ? -1 : left.turnId > right.turnId ? 1 : 0;
            });
        }
        else if (input.turnIds !== undefined) {
            const uniqueTurnIds = [...new Set(input.turnIds)];
            if (input.includeActiveLatestTurn) {
                const activeLatestClauses: Array<Record<string, unknown>> = [];
                for (const sessionId of allowedIds) {
                    const latestTurnId = input.access.rows?.get(sessionId)?.latestTurnId ?? null;
                    if (latestTurnId) {
                        activeLatestClauses.push({ sessionId, turnId: latestTurnId, status: 'in_progress' });
                    }
                }
                const canCombineSingleQuery = allowedIds.length <= SESSION_ACCESS_SESSION_BATCH_SIZE
                    && activeLatestClauses.length <= 100
                    && allowedIds.length + uniqueTurnIds.length + activeLatestClauses.length * 3 <= 900;
                if (canCombineSingleQuery) {
                    const orClauses: Array<Record<string, unknown>> = [
                        ...(uniqueTurnIds.length > 0 ? [{ sessionId: { in: allowedIds }, turnId: { in: uniqueTurnIds } }] : []),
                        ...activeLatestClauses,
                    ];
                    if (orClauses.length > 0) {
                        pushRows(await tx.sessionTurn.findMany({
                            where: { OR: orClauses },
                            orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                            select,
                        }));
                    }
                } else {
                    if (uniqueTurnIds.length > 0) {
                        for (let offset = 0; offset < allowedIds.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
                            const sessionChunk = allowedIds.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
                            for (const turnChunk of portableQueryChunks({ values: uniqueTurnIds, bindingsPerValue: 1, fixedBindings: sessionChunk.length })) {
                                pushRows(await tx.sessionTurn.findMany({
                                    where: { sessionId: { in: sessionChunk }, turnId: { in: [...turnChunk] } },
                                    orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                                    select,
                                }));
                            }
                        }
                    }
                    for (const chunk of portableQueryChunks({ values: activeLatestClauses, bindingsPerValue: 3, fixedBindings: 0 })) {
                        pushRows(await tx.sessionTurn.findMany({
                            where: { OR: [...chunk] },
                            orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                            select,
                        }));
                    }
                }
                turns.sort((left, right) => {
                    const leftUpdated = toTurnStartBigInt(left.updatedAt);
                    const rightUpdated = toTurnStartBigInt(right.updatedAt);
                    if (leftUpdated !== rightUpdated) return leftUpdated < rightUpdated ? -1 : 1;
                    return left.turnId < right.turnId ? -1 : left.turnId > right.turnId ? 1 : 0;
                });
            } else {
                for (let offset = 0; offset < allowedIds.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
                    const sessionChunk = allowedIds.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
                    for (const turnChunk of portableQueryChunks({ values: uniqueTurnIds, bindingsPerValue: 1, fixedBindings: sessionChunk.length })) {
                        pushRows(await tx.sessionTurn.findMany({
                            where: { sessionId: { in: sessionChunk }, turnId: { in: [...turnChunk] } },
                            orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                            select,
                        }));
                    }
                }
            }
        }
        else if (input.recentCommittedTurns === undefined) {
            for (const chunk of portableQueryChunks({ values: allowedIds, ...ordinaryTurnReadBindings })) {
                pushRows(await tx.sessionTurn.findMany({
                    where: { sessionId: { in: [...chunk] } },
                    orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                    select,
                }));
            }
        }
        else {
            const ceiling = resolveSessionTurnPublicationCeiling(input.access.rows!.get(allowedIds[0])!);
            // Select visible committed rows before limiting. A published
            // snapshot may have private rows beyond its publication frontier.
            let cursor: { sessionId: string; turnId: string } | undefined;
            if (ceiling !== undefined) {
                while (turns.length < input.recentCommittedTurns) {
                    const page = await readTurns(input.recentCommittedTurns - turns.length, cursor);
                    if (!page.length) break;
                    pushRows(page.filter(row => isSessionTurnVisibleWithinPublication(row, ceiling)));
                    cursor = { sessionId: page[page.length - 1].sessionId, turnId: page[page.length - 1].turnId };
                }
                turns.reverse();
            }
        }
    }
    const bySession = new Map<string, typeof turns>();
    for (const turn of turns) {
        const rows = bySession.get(turn.sessionId) ?? [];
        rows.push(turn);
        bySession.set(turn.sessionId, rows);
    }
    return { bySession, totalCountBySession };
}

function toTurnStartBigInt(value: bigint | number | string | null | undefined): bigint {
    if (typeof value === 'bigint') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value));
    if (typeof value === 'string' && value.trim().length > 0) return BigInt(value);
    return 0n;
}

function compareTurnStartOrder(
    left: Readonly<{ startedAt?: bigint | number | string | null; turnId: string }>,
    right: Readonly<{ startedAt?: bigint | number | string | null; turnId: string }>,
): number {
    const leftStart = toTurnStartBigInt(left.startedAt);
    const rightStart = toTurnStartBigInt(right.startedAt);
    if (leftStart !== rightStart) return leftStart < rightStart ? -1 : 1;
    return left.turnId < right.turnId ? -1 : left.turnId > right.turnId ? 1 : 0;
}

type PartialTurnNumberRow = SessionTurnStoredRow & Readonly<{
    transcriptAnchorProjectionVersion?: number;
    transcriptAnchorMinSeq?: number | null;
    transcriptAnchorMaxSeq?: number | null;
}>;

type SparseTurnNumberTarget = Readonly<{
    sessionId: string;
    rows: readonly PartialTurnNumberRow[];
    map: Map<string, number>;
}>;

async function resolveSparseTurnNumbersInTx(
    tx: Tx,
    sparseTargets: readonly SparseTurnNumberTarget[],
): Promise<void> {
    if (sparseTargets.length === 0) return;
    if (typeof (tx as { $queryRaw?: unknown }).$queryRaw !== 'function') {
        for (const target of sparseTargets) {
            for (const row of target.rows) {
                const startedAt = toTurnStartBigInt(row.startedAt);
                const strictlyBefore = await tx.sessionTurn.count({
                    where: { sessionId: target.sessionId, startedAt: { lt: startedAt } },
                });
                const sameStartCount = await tx.sessionTurn.count({
                    where: { sessionId: target.sessionId, startedAt },
                });
                if (sameStartCount <= 1) {
                    target.map.set(row.turnId, strictlyBefore + 1);
                    continue;
                }
                const sameStart = await tx.sessionTurn.findMany({
                    where: { sessionId: target.sessionId, startedAt },
                    select: { turnId: true },
                });
                let tiesBefore = 0;
                for (const tied of sameStart) {
                    if (tied.turnId < row.turnId) tiesBefore++;
                }
                target.map.set(row.turnId, strictlyBefore + tiesBefore + 1);
            }
        }
        return;
    }

    const { sql, identifier, dialect } = storageSql();
    const table = identifier('SessionTurn');
    const colSessionId = identifier('sessionId');
    const colTurnId = identifier('turnId');
    const colStartedAt = identifier('startedAt');
    const colTurnNumber = identifier('turnNumber');
    const tieComparison = dialect === 'postgres'
        ? sql.sql`s2.${colTurnId} COLLATE "C" < t.${colTurnId} COLLATE "C"`
        : dialect === 'mysql'
            ? sql.sql`CAST(s2.${colTurnId} AS BINARY) < CAST(t.${colTurnId} AS BINARY)`
            : sql.sql`s2.${colTurnId} < t.${colTurnId}`;

    const maxBindings = portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 0 });
    const mapBySession = new Map<string, Map<string, number>>();
    const batches: Array<Array<Readonly<{ sessionId: string; turnIds: readonly string[] }>>> = [];
    let currentBatch: Array<Readonly<{ sessionId: string; turnIds: readonly string[] }>> = [];
    let currentBindings = 0;

    for (const target of sparseTargets) {
        mapBySession.set(target.sessionId, target.map);
        const uniqueTurnIds = [...new Set(target.rows.map(row => row.turnId))];
        if (uniqueTurnIds.length === 0) continue;
        for (const chunk of portableQueryChunks({ values: uniqueTurnIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const neededBindings = 1 + chunk.length;
            if (currentBatch.length > 0 && currentBindings + neededBindings > maxBindings) {
                batches.push(currentBatch);
                currentBatch = [];
                currentBindings = 0;
            }
            currentBatch.push({ sessionId: target.sessionId, turnIds: chunk });
            currentBindings += neededBindings;
        }
    }
    if (currentBatch.length > 0) batches.push(currentBatch);

    for (const batch of batches) {
        const predicates = batch.map(entry =>
            sql.sql`(t.${colSessionId} = ${entry.sessionId} AND t.${colTurnId} IN (${sql.join(entry.turnIds, ',')}))`,
        );
        const numbered = await tx.$queryRaw<Array<{ sessionId: string; turnId: string; turnNumber: number | bigint | string }>>(sql.sql`
            SELECT
                t.${colSessionId} AS ${colSessionId},
                t.${colTurnId} AS ${colTurnId},
                1
                + (
                    SELECT COUNT(*)
                    FROM ${table} s1
                    WHERE s1.${colSessionId} = t.${colSessionId}
                      AND s1.${colStartedAt} < t.${colStartedAt}
                )
                + (
                    SELECT COUNT(*)
                    FROM ${table} s2
                    WHERE s2.${colSessionId} = t.${colSessionId}
                      AND s2.${colStartedAt} = t.${colStartedAt}
                      AND ${tieComparison}
                ) AS ${colTurnNumber}
            FROM ${table} t
            WHERE ${sql.join(predicates, ' OR ')}
        `);
        for (const entry of numbered) {
            mapBySession.get(entry.sessionId)?.set(entry.turnId, Number(entry.turnNumber));
        }
    }
}

async function resolvePartialTurnNumbersInTx(
    tx: Tx,
    sessionIds: readonly string[],
    access: Readonly<{ rows: TranscriptRows; decisions: ReadonlyMap<string, SessionAccessOperationDecision> }>,
    bySession: ReadonlyMap<string, readonly PartialTurnNumberRow[]>,
    options?: Readonly<{
        explicitTurnIds?: ReadonlySet<string>;
        isExactTurnsOnly?: boolean;
        seqRangeBySessionId?: ReadonlyMap<string, SessionTurnsSeqRange>;
        updatedAfter?: number;
        totalCountBySession?: ReadonlyMap<string, number>;
    }>,
): Promise<ReadonlyMap<string, ReadonlyMap<string, number>>> {
    const numbersBySession = new Map<string, ReadonlyMap<string, number>>();
    const sparseTargets: SparseTurnNumberTarget[] = [];
    const clusterTargets: Array<Readonly<{
        sessionId: string;
        clusterMinStartedAt: bigint;
        clusterMaxStartedAt: bigint;
        neededTurnIds: ReadonlySet<string>;
        map: Map<string, number>;
    }>> = [];

    for (const sessionId of sessionIds) {
        const session = access.rows.get(sessionId);
        const decision = access.decisions.get(sessionId);
        if (!session || decision?.status !== 'allowed') continue;
        const rows = bySession.get(sessionId);
        if (!rows || rows.length === 0) continue;
        // Restricted publication snapshots filter turns by sequence ceiling; omit
        // unfiltered ordinals unless the Session has live unrestricted visibility.
        if (resolveSessionTurnPublicationCeiling(session) !== null) {
            numbersBySession.set(sessionId, new Map());
            continue;
        }
        // Fast path: when all turns of the Session are already loaded, rank in memory (0 SQL).
        const knownTotal = options?.totalCountBySession?.get(sessionId);
        if (knownTotal !== undefined && rows.length >= knownTotal) {
            const sorted = [...rows].sort(compareTurnStartOrder);
            numbersBySession.set(sessionId, new Map(sorted.map((row, idx) => [row.turnId, idx + 1] as const)));
            continue;
        }
        const map = new Map<string, number>();
        numbersBySession.set(sessionId, map);
        const seqRange = options?.seqRangeBySessionId?.get(sessionId);
        const updatedAfterBig = options?.updatedAfter !== undefined ? BigInt(options.updatedAfter) : undefined;
        const isSparseOnly = options?.isExactTurnsOnly === true
            || (options?.explicitTurnIds !== undefined && seqRange === undefined && updatedAfterBig === undefined);
        if (rows.length <= 8 || isSparseOnly) {
            sparseTargets.push({ sessionId, rows, map });
            continue;
        }
        const isContiguousWindowRow = (row: PartialTurnNumberRow): boolean => {
            if (seqRange) return isRowInSeqRange(row, seqRange);
            if (updatedAfterBig !== undefined) return toTurnStartBigInt(row.updatedAt) >= updatedAfterBig;
            return !options?.explicitTurnIds?.has(row.turnId);
        };
        const sorted = [...rows].sort(compareTurnStartOrder);
        const windowRows: PartialTurnNumberRow[] = [];
        const outlierRows: PartialTurnNumberRow[] = [];
        for (const row of sorted) {
            if (isContiguousWindowRow(row)) windowRows.push(row);
            else outlierRows.push(row);
        }
        // Any non-window row that still falls inside [windowMin, windowMax] can share the bounded tail query.
        if (windowRows.length > 0) {
            const clusterMinStartedAt = toTurnStartBigInt(windowRows[0]!.startedAt);
            const clusterMaxStartedAt = toTurnStartBigInt(windowRows[windowRows.length - 1]!.startedAt);
            const needed = new Set(windowRows.map(row => row.turnId));
            const outsideOutliers: PartialTurnNumberRow[] = [];
            for (const outlier of outlierRows) {
                const startedAt = toTurnStartBigInt(outlier.startedAt);
                if (startedAt >= clusterMinStartedAt && startedAt <= clusterMaxStartedAt) {
                    needed.add(outlier.turnId);
                } else {
                    outsideOutliers.push(outlier);
                }
            }
            if (outsideOutliers.length > 0) {
                sparseTargets.push({ sessionId, rows: outsideOutliers, map });
            }
            clusterTargets.push({ sessionId, clusterMinStartedAt, clusterMaxStartedAt, neededTurnIds: needed, map });
        } else {
            sparseTargets.push({ sessionId, rows: outlierRows, map });
        }
    }

    await resolveSparseTurnNumbersInTx(tx, sparseTargets);

    if (clusterTargets.length > 0) {
        const beforeBySession = new Map<string, number>();
        for (const chunk of portableQueryChunks({ values: clusterTargets, bindingsPerValue: 2, fixedBindings: 0 })) {
            const grouped = await tx.sessionTurn.groupBy({
                by: ['sessionId'],
                where: {
                    OR: chunk.map(target => ({
                        sessionId: target.sessionId,
                        startedAt: { lt: target.clusterMinStartedAt },
                    })),
                },
                _count: { _all: true },
            });
            for (const entry of grouped) {
                beforeBySession.set(entry.sessionId, entry._count._all);
            }
        }
        const tailBySession = new Map<string, Array<{ turnId: string; startedAt: bigint }>>();
        for (const chunk of portableQueryChunks({ values: clusterTargets, bindingsPerValue: 3, fixedBindings: 0 })) {
            const tailRows = await tx.sessionTurn.findMany({
                where: {
                    OR: chunk.map(target => ({
                        sessionId: target.sessionId,
                        startedAt: { gte: target.clusterMinStartedAt, lte: target.clusterMaxStartedAt },
                    })),
                },
                select: { sessionId: true, turnId: true, startedAt: true },
            });
            for (const tail of tailRows) {
                const list = tailBySession.get(tail.sessionId) ?? [];
                list.push({ turnId: tail.turnId, startedAt: tail.startedAt });
                tailBySession.set(tail.sessionId, list);
            }
        }
        for (const target of clusterTargets) {
            const baseCount = beforeBySession.get(target.sessionId) ?? 0;
            const tailRows = tailBySession.get(target.sessionId) ?? [];
            tailRows.sort(compareTurnStartOrder);
            for (let idx = 0; idx < tailRows.length; idx++) {
                const tail = tailRows[idx]!;
                if (target.neededTurnIds.has(tail.turnId)) {
                    target.map.set(tail.turnId, baseCount + idx + 1);
                }
            }
        }
    }

    return numbersBySession;
}

/** Project the same published Turn facts from portable and PostgreSQL reads. */
export function projectSessionTurnsBody(
    session: SessionTranscriptHeader,
    rows: readonly SessionTurnStoredRow[],
    canReadConnectedAccountReferences: boolean,
    recentCommittedTurns?: number,
    turnNumbersByTurnId?: ReadonlyMap<string, number>,
): Extract<SessionTurnsReadResponse, { status: 200 }>['body'] {
    const visibleRows = recentCommittedTurns === undefined
        ? rows.filter(row => isExternalShareableSessionTurnVisible({ row, publication: session }))
        : rows;
    const rawTurns = parseStoredSessionTurns(visibleRows, canReadConnectedAccountReferences);
    const resolvedNumbers = turnNumbersByTurnId ?? (() => {
        const sorted = [...rawTurns].sort(compareTurnStartOrder);
        return new Map(sorted.map((turn, idx) => [turn.turnId, idx + 1] as const));
    })();
    const turns = rawTurns.map(turn => {
        const turnNumber = resolvedNumbers.get(turn.turnId);
        return turnNumber === undefined ? turn : { ...turn, turnNumber };
    });
    const latestTurnId = session.latestTurnId && turns.some(turn => turn.turnId === session.latestTurnId)
        ? session.latestTurnId : undefined;
    const activeRow = recentCommittedTurns === undefined && latestTurnId && hasSessionTranscriptPublicationLiveFacts(session)
        ? rows.find(row => row.turnId === latestTurnId && row.status === 'in_progress')
        : undefined;
    const authorityInput = activeRow ? readStoredSessionTurnAuthorityInput(activeRow.transcriptAnchorsJson) : undefined;
    return {
        v: 1,
        sessionId: session.id,
        ...(latestTurnId ? { latestTurnId } : {}),
        ...(authorityInput ? { latestTurnAuthorityInput: authorityInput } : {}),
        updatedAt: isSessionTranscriptShareable(session) ? resolveSessionTranscriptNonOwnerRecencyMs(session, session.updatedAt) : 0,
        turns,
    };
}

const omittedTurnNumbers: ReadonlyMap<string, number> = new Map();

function projectTurns(sessionIds: readonly string[], access: Readonly<{
    rows: TranscriptRows; decisions: ReadonlyMap<string, SessionAccessOperationDecision>;
}>, canReadConnectedAccountReferences: boolean, bySession: ReadonlyMap<string, readonly SessionTurnStoredRow[]>, recentCommittedTurns?: number,
    usageWaitSessionIds?: ReadonlySet<string>, turnNumbersBySession?: ReadonlyMap<string, ReadonlyMap<string, number>> | null) {
    const results = new Map<string, PromiseSettledResult<SessionTurnsReadResponse>>();
    for (const sessionId of sessionIds) {
        try {
            const session = access.rows.get(sessionId);
            const decision = access.decisions.get(sessionId);
            if (!session || decision?.status !== 'allowed') {
                results.set(sessionId, { status: 'fulfilled', value: sessionTranscriptReadDenial(decision) });
                continue;
            }
            const rows = bySession.get(sessionId) ?? [];
            const body = projectSessionTurnsBody(
                session,
                rows,
                canReadConnectedAccountReferences && decision.access.level === 'owner',
                recentCommittedTurns,
                turnNumbersBySession === null ? omittedTurnNumbers : turnNumbersBySession?.get(sessionId),
            );
            if (usageWaitSessionIds?.has(sessionId)) {
                const stored = new Map(rows.filter(row => row.usageWaitsJson != null).map(row => [row.turnId, row.usageWaitsJson!]));
                // Only attach evidence for Turns admitted by the normal publication projection.
                const turns = body.turns.map(turn => {
                    const value = stored.get(turn.turnId);
                    if (value === undefined) return turn;
                    const usageWaits = parseStoredSessionTurnUsageWaits(value);
                    return usageWaits === undefined ? turn : { ...turn, usageWaits };
                });
                results.set(sessionId, { status: 'fulfilled', value: { status: 200, body: { ...body, turns } } });
            } else {
                results.set(sessionId, { status: 'fulfilled', value: { status: 200, body } });
            }
        }
        catch (reason) {
            results.set(sessionId, { status: 'rejected', reason });
        }
    }
    return results;
}

/** Scalar and batch reads share admission, publication and turn parsing. */
export async function readSessionTurnsBatch(input: TurnsInput & (
    Readonly<{ sessionIds: readonly string[]; recentCommittedTurns?: undefined; updatedAfter?: undefined; seqRange?: undefined; turnIds?: undefined; transcriptAccess?: ReadonlyMap<string, SessionTranscriptAccessWitness>;
        usageWaitSessionIds?: ReadonlySet<string> }>
    | Readonly<{ sessionIds: readonly [string]; recentCommittedTurns: number; updatedAfter?: undefined; seqRange?: undefined; turnIds?: undefined; transcriptAccess?: undefined; usageWaitSessionIds?: undefined }>
    | Readonly<{ sessionIds: readonly [string]; turnIds?: readonly string[]; updatedAfter?: number; seqRange?: SessionTurnsSeqRange; recentCommittedTurns?: undefined; transcriptAccess?: undefined; usageWaitSessionIds?: undefined }>
)): Promise<ReadonlyMap<string, PromiseSettledResult<SessionTurnsReadResponse>>> {
    const ids = [...new Set(input.sessionIds)];
    const results = new Map<string, PromiseSettledResult<SessionTurnsReadResponse>>();
    if (!ids.length)
        return results;
    const canReadConnectedAccountReferences = canReadSessionConnectedAccountReferences(input.authentication);
    const isPartial = input.recentCommittedTurns !== undefined || input.turnIds !== undefined
        || input.updatedAfter !== undefined || input.seqRange !== undefined;
    for (let offset = 0; offset < ids.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const batch = ids.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
        try {
            // Usage supplies the admission and publication witness, leaving only the turn SELECT.
            const singleStatementRead = !isPartial && input.transcriptAccess !== undefined
                && batch.length <= portableQueryMaxChunkSize(ordinaryTurnReadBindings);
            const { access, bySession, turnNumbersBySession } = await inReadSnapshot(async (tx) => {
                let access: { rows: TranscriptRows; decisions: ReadonlyMap<string, SessionAccessOperationDecision> };
                if (input.transcriptAccess) {
                    const rows = new Map<string, SessionTranscriptHeader>();
                    const decisions = new Map<string, SessionAccessOperationDecision>();
                    for (const id of batch) {
                        const witness = input.transcriptAccess.get(id);
                        if (witness) {
                            rows.set(id, witness.row);
                            decisions.set(id, witness.decision);
                        }
                    }
                    access = { rows, decisions };
                } else {
                    access = await readSessionTranscriptRowsInTx(tx, {
                        accountId: input.userId, sessionIds: batch, authentication: input.authentication,
                    });
                }
                const seqRangeBySessionId = input.seqRange ? new Map([[batch[0]!, input.seqRange]]) : undefined;
                const { bySession, totalCountBySession } = await readTurnRowsInTx(tx, {
                    access,
                    sessionIds: batch,
                    recentCommittedTurns: input.recentCommittedTurns,
                    updatedAfter: input.updatedAfter,
                    seqRangeBySessionId,
                    turnIds: input.turnIds,
                });
                const turnNumbersBySession = isPartial
                    ? await resolvePartialTurnNumbersInTx(tx, batch, access, bySession, {
                        explicitTurnIds: input.turnIds ? new Set(input.turnIds) : undefined,
                        seqRangeBySessionId,
                        updatedAfter: input.updatedAfter,
                        totalCountBySession,
                    })
                    : undefined;
                return { access, bySession, turnNumbersBySession };
            }, { singleStatementRead });
            for (const [id, result] of projectTurns(batch, access, canReadConnectedAccountReferences, bySession, input.recentCommittedTurns, input.usageWaitSessionIds, turnNumbersBySession)) results.set(id, result);
        } catch (reason) {
            for (const sessionId of batch) results.set(sessionId, { status: 'rejected', reason });
        }
    }
    return results;
}
export async function readSessionTurns(input: TurnsInput & Readonly<{
    sessionId: string;
    recentCommittedTurns?: number;
    updatedAfter?: number;
    seqRange?: SessionTurnsSeqRange;
    turnIds?: readonly string[];
}>): Promise<SessionTurnsReadResponse> {
    const result = (await readSessionTurnsBatch({ userId: input.userId, authentication: input.authentication,
        ...(input.turnIds !== undefined || input.updatedAfter !== undefined || input.seqRange !== undefined
            ? {
                sessionIds: [input.sessionId] as const,
                ...(input.turnIds !== undefined ? { turnIds: input.turnIds } : {}),
                ...(input.updatedAfter !== undefined ? { updatedAfter: input.updatedAfter } : {}),
                ...(input.seqRange !== undefined ? { seqRange: input.seqRange } : {}),
            }
            : input.recentCommittedTurns === undefined ? { sessionIds: [input.sessionId] }
            : { sessionIds: [input.sessionId] as const, recentCommittedTurns: input.recentCommittedTurns }),
    })).get(input.sessionId)!;
    if (result.status === 'rejected')
        throw result.reason;
    return result.value;
}
