import type { z } from 'zod/mini';
import type { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { canReadSessionConnectedAccountReferences, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { SESSION_ACCESS_SESSION_BATCH_SIZE, type SessionAccessOperationDecision } from '@/app/session/access/sessionAccess';
import { readSessionTranscriptRowsInTx, sessionTranscriptReadDenial, type SessionTranscriptAccessWitness, type SessionTranscriptHeader } from '@/app/session/access/readSessionTranscriptRows';
import { isExternalShareableSessionTurnVisible, isSessionTranscriptShareable, isSessionTurnVisibleWithinPublication, resolveSessionTranscriptNonOwnerRecencyMs, resolveSessionTurnPublicationCeiling, hasSessionTranscriptPublicationLiveFacts } from '@/app/session/sessionTranscriptPublicationPolicy';
import { parseStoredSessionTurns, parseStoredSessionTurnUsageWaits, readStoredSessionTurnAuthorityInput, type SessionTurnStoredRow } from '@/app/session/turns/parseSessionTurnState';
import { inReadSnapshot } from '@/storage/inTx';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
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

/**
 * Turns for Sessions whose rows the caller already read in this snapshot. The caller's
 * row read may serve other components; the `readTranscript` decision is this component's own.
 */
export async function readSessionTurnsForRowsInTx(tx: Tx, input: TurnsInput & Readonly<{
    sessionIds: readonly string[];
    rows: ReadonlyMap<string, TranscriptRow>;
    decisions?: ReadonlyMap<string, SessionAccessOperationDecision>;
    exactTurns?: readonly { sessionId: string; turnId: string }[];
    updatedAfter?: number;
    seqRangeBySessionId?: ReadonlyMap<string, SessionTurnsSeqRange>;
    turnIds?: readonly string[];
}>): Promise<ReadonlyMap<string, PromiseSettledResult<SessionTurnsReadResponse>>> {
    const rows = input.sessionIds.flatMap(id => { const row = input.rows.get(id); return row ? [row] : []; });
    const decisions = input.decisions ?? await resolveSessionAccessForRowsInTx(tx, {
        accountId: input.userId, authentication: input.authentication, capability: 'readTranscript',
    }, rows);
    const access = { rows: new Map(rows.map(row => [row.id, row])), decisions };
    const bySession = await readTurnRowsInTx(tx, {
        access,
        sessionIds: input.sessionIds,
        exactTurns: input.exactTurns,
        updatedAfter: input.updatedAfter,
        seqRangeBySessionId: input.seqRangeBySessionId,
        turnIds: input.turnIds,
    });
    const isPartial = input.exactTurns !== undefined || input.updatedAfter !== undefined
        || input.seqRangeBySessionId !== undefined || input.turnIds !== undefined;
    const turnNumbersBySession = isPartial
        ? await resolvePartialTurnNumbersInTx(tx, input.sessionIds, access, bySession,
            input.turnIds ? new Set(input.turnIds) : undefined)
        : undefined;
    return projectTurns(input.sessionIds, access,
        canReadSessionConnectedAccountReferences(input.authentication),
        bySession, undefined, undefined, turnNumbersBySession);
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
    exactTurns?: readonly { sessionId: string; turnId: string }[];
}>;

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
    if (allowedIds.length) {
        if (input.exactTurns !== undefined) {
            const exact = input.exactTurns.filter(({ sessionId }) => input.access.decisions.get(sessionId)?.status === 'allowed');
            for (const chunk of portableQueryChunks({ values: exact, bindingsPerValue: 2, fixedBindings: 0 })) {
                pushRows(await tx.sessionTurn.findMany({ where: { OR: [...chunk] }, select }));
            }
        }
        else if (input.updatedAfter !== undefined || input.seqRangeBySessionId !== undefined) {
            const explicitTurnIds = new Set(input.turnIds ?? []);
            for (const sessionId of allowedIds) {
                const sessionRow = input.access.rows?.get(sessionId);
                const perSessionTurnIds = new Set(explicitTurnIds);
                if (sessionRow?.latestTurnId) perSessionTurnIds.add(sessionRow.latestTurnId);
                const baseOrClauses: Array<Record<string, unknown>> = [
                    { status: { in: ['in_progress', 'waiting'] } },
                ];
                if (input.updatedAfter !== undefined) {
                    baseOrClauses.push({ updatedAt: { gte: BigInt(input.updatedAfter) } });
                }
                const seqRange = input.seqRangeBySessionId?.get(sessionId);
                if (seqRange) {
                    baseOrClauses.push({
                        transcriptAnchorProjectionVersion: 1,
                        transcriptAnchorMinSeq: { lte: seqRange.maxSeq },
                        transcriptAnchorMaxSeq: { gte: seqRange.minSeq },
                    });
                }
                const turnIdList = [...perSessionTurnIds];
                const chunks = turnIdList.length > 0
                    ? portableQueryChunks({ values: turnIdList, bindingsPerValue: 1, fixedBindings: 8 })
                    : [];
                const firstOrClauses = chunks.length > 0
                    ? [...baseOrClauses, { turnId: { in: [...chunks[0]!] } }]
                    : baseOrClauses;
                pushRows(await tx.sessionTurn.findMany({
                    where: { sessionId, OR: firstOrClauses },
                    orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                    select,
                }));
                for (let chunkIndex = 1; chunkIndex < chunks.length; chunkIndex++) {
                    pushRows(await tx.sessionTurn.findMany({
                        where: { sessionId, turnId: { in: [...chunks[chunkIndex]!] } },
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
        }
        else if (input.turnIds !== undefined) {
            for (const chunk of portableQueryChunks({ values: [...new Set(input.turnIds)], bindingsPerValue: 1, fixedBindings: allowedIds.length })) {
                pushRows(await tx.sessionTurn.findMany({
                    where: { sessionId: { in: allowedIds }, turnId: { in: [...chunk] } },
                    orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                    select,
                }));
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
    return bySession;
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

async function resolvePartialTurnNumbersInTx(
    tx: Tx,
    sessionIds: readonly string[],
    access: Readonly<{ rows: TranscriptRows; decisions: ReadonlyMap<string, SessionAccessOperationDecision> }>,
    bySession: ReadonlyMap<string, readonly SessionTurnStoredRow[]>,
    explicitTurnIds?: ReadonlySet<string>,
): Promise<ReadonlyMap<string, ReadonlyMap<string, number>>> {
    const numbersBySession = new Map<string, ReadonlyMap<string, number>>();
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
        const map = new Map<string, number>();
        const countBefore = async (startedAt: bigint, turnId: string) => {
            const strictlyBefore = await tx.sessionTurn.count({
                where: { sessionId, startedAt: { lt: startedAt } },
            });
            const sameStartCount = await tx.sessionTurn.count({
                where: { sessionId, startedAt },
            });
            if (sameStartCount <= 1) return strictlyBefore + 1;
            const sameStart = await tx.sessionTurn.findMany({
                where: { sessionId, startedAt },
                select: { turnId: true },
            });
            let tiesBefore = 0;
            for (const row of sameStart) {
                if (row.turnId < turnId) tiesBefore++;
            }
            return strictlyBefore + tiesBefore + 1;
        };
        if (rows.length <= 8) {
            for (const row of rows) {
                map.set(row.turnId, await countBefore(toTurnStartBigInt(row.startedAt), row.turnId));
            }
        } else {
            const sorted = [...rows].sort(compareTurnStartOrder);
            const firstWindowIndex = explicitTurnIds
                ? sorted.findIndex(row => !explicitTurnIds.has(row.turnId))
                : 0;
            const clusterIndex = firstWindowIndex >= 0 ? firstWindowIndex : sorted.length;
            for (let i = 0; i < clusterIndex; i++) {
                const row = sorted[i]!;
                map.set(row.turnId, await countBefore(toTurnStartBigInt(row.startedAt), row.turnId));
            }
            if (clusterIndex < sorted.length) {
                const clusterMinStartedAt = toTurnStartBigInt(sorted[clusterIndex]!.startedAt);
                const baseCount = await tx.sessionTurn.count({
                    where: { sessionId, startedAt: { lt: clusterMinStartedAt } },
                });
                const tailRows = await tx.sessionTurn.findMany({
                    where: { sessionId, startedAt: { gte: clusterMinStartedAt } },
                    select: { turnId: true, startedAt: true },
                });
                tailRows.sort(compareTurnStartOrder);
                const needed = new Set(sorted.slice(clusterIndex).map(row => row.turnId));
                for (let idx = 0; idx < tailRows.length; idx++) {
                    const tail = tailRows[idx]!;
                    if (needed.has(tail.turnId)) {
                        map.set(tail.turnId, baseCount + idx + 1);
                    }
                }
            }
        }
        numbersBySession.set(sessionId, map);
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

function projectTurns(sessionIds: readonly string[], access: Readonly<{
    rows: TranscriptRows; decisions: ReadonlyMap<string, SessionAccessOperationDecision>;
}>, canReadConnectedAccountReferences: boolean, bySession: Awaited<ReturnType<typeof readTurnRowsInTx>>, recentCommittedTurns?: number,
    usageWaitSessionIds?: ReadonlySet<string>, turnNumbersBySession?: ReadonlyMap<string, ReadonlyMap<string, number>>) {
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
                turnNumbersBySession?.get(sessionId),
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
                const bySession = await readTurnRowsInTx(tx, {
                    access,
                    sessionIds: batch,
                    recentCommittedTurns: input.recentCommittedTurns,
                    updatedAfter: input.updatedAfter,
                    seqRangeBySessionId,
                    turnIds: input.turnIds,
                });
                const turnNumbersBySession = isPartial
                    ? await resolvePartialTurnNumbersInTx(tx, batch, access, bySession,
                        input.turnIds ? new Set(input.turnIds) : undefined)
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
