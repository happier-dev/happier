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
}>): Promise<ReadonlyMap<string, PromiseSettledResult<SessionTurnsReadResponse>>> {
    const rows = input.sessionIds.flatMap(id => { const row = input.rows.get(id); return row ? [row] : []; });
    const decisions = input.decisions ?? await resolveSessionAccessForRowsInTx(tx, {
        accountId: input.userId, authentication: input.authentication, capability: 'readTranscript',
    }, rows);
    return projectTurns(input.sessionIds, { rows: new Map(rows.map(row => [row.id, row])), decisions },
        canReadSessionConnectedAccountReferences(input.authentication),
        await readTurnRowsInTx(tx, { access: { decisions }, sessionIds: input.sessionIds, exactTurns: input.exactTurns }));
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
    rollbackState: true,
    rollbackReason: true,
    agentRollbackOrdinal: true,
    rollbackUpdatedAt: true,
    lastMutationId: true,
} as const;

const ordinaryTurnReadBindings = { bindingsPerValue: 1, fixedBindings: 2 };

async function readTurnRowsInTx(tx: Tx, input: Readonly<{
    access: Readonly<{ decisions: ReadonlyMap<string, { status: string }>; rows?: TranscriptRows }>;
    sessionIds: readonly string[];
    recentCommittedTurns?: number;
    turnIds?: readonly string[];
    exactTurns?: readonly { sessionId: string; turnId: string }[];
    includeUsageWaits?: boolean;
}>) {
    const allowedIds = input.sessionIds.filter(id => input.access.decisions.get(id)?.status === 'allowed');
    const select = input.includeUsageWaits ? { ...SESSION_TURN_READ_SELECT, usageWaitsJson: true as const }
        : SESSION_TURN_READ_SELECT;
    const readTurns = (remaining?: number, cursor?: { sessionId: string; turnId: string }) => tx.sessionTurn.findMany({
        where: { sessionId: { in: allowedIds }, ...(remaining === undefined ? {} : { status: { not: 'in_progress' } }) },
        orderBy: remaining === undefined ? [{ updatedAt: 'asc' }, { createdAt: 'asc' }]
            : [{ startedAt: 'desc' }, { createdAt: 'desc' }, { turnId: 'desc' }],
        ...(remaining === undefined ? {} : { take: remaining }),
        ...(cursor ? { cursor: { sessionId_turnId: cursor }, skip: 1 } : {}),
        select,
    });
    const turns: (Awaited<ReturnType<typeof readTurns>>[number] & { usageWaitsJson?: string | null })[] = [];
    if (allowedIds.length) {
        if (input.exactTurns !== undefined) {
            const exact = input.exactTurns.filter(({ sessionId }) => input.access.decisions.get(sessionId)?.status === 'allowed');
            for (const chunk of portableQueryChunks({ values: exact, bindingsPerValue: 2, fixedBindings: 0 })) {
                turns.push(...await tx.sessionTurn.findMany({ where: { OR: [...chunk] }, select }));
            }
        }
        else if (input.turnIds !== undefined) {
            for (const chunk of portableQueryChunks({ values: [...new Set(input.turnIds)], bindingsPerValue: 1, fixedBindings: allowedIds.length })) {
                turns.push(...await tx.sessionTurn.findMany({
                    where: { sessionId: { in: allowedIds }, turnId: { in: [...chunk] } },
                    orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
                    select,
                }));
            }
        }
        else if (input.recentCommittedTurns === undefined) {
            for (const chunk of portableQueryChunks({ values: allowedIds, ...ordinaryTurnReadBindings })) {
                turns.push(...await tx.sessionTurn.findMany({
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
                    turns.push(...page.filter(row => isSessionTurnVisibleWithinPublication(row, ceiling)));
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

/** Project the same published Turn facts from portable and PostgreSQL reads. */
export function projectSessionTurnsBody(
    session: SessionTranscriptHeader,
    rows: readonly SessionTurnStoredRow[],
    canReadConnectedAccountReferences: boolean,
    recentCommittedTurns?: number,
): Extract<SessionTurnsReadResponse, { status: 200 }>['body'] {
    const turns = parseStoredSessionTurns(recentCommittedTurns === undefined
        ? rows.filter(row => isExternalShareableSessionTurnVisible({ row, publication: session })) : rows, canReadConnectedAccountReferences);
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
    usageWaitSessionIds?: ReadonlySet<string>) {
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
            const body = projectSessionTurnsBody(session, rows, canReadConnectedAccountReferences && decision.access.level === 'owner', recentCommittedTurns);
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
    Readonly<{ sessionIds: readonly string[]; recentCommittedTurns?: undefined; turnIds?: undefined; transcriptAccess?: ReadonlyMap<string, SessionTranscriptAccessWitness>;
        usageWaitSessionIds?: ReadonlySet<string> }>
    | Readonly<{ sessionIds: readonly [string]; recentCommittedTurns: number; turnIds?: undefined; transcriptAccess?: undefined; usageWaitSessionIds?: undefined }>
    | Readonly<{ sessionIds: readonly [string]; turnIds: readonly string[]; recentCommittedTurns?: undefined; transcriptAccess?: undefined; usageWaitSessionIds?: undefined }>
)): Promise<ReadonlyMap<string, PromiseSettledResult<SessionTurnsReadResponse>>> {
    const ids = [...new Set(input.sessionIds)];
    const results = new Map<string, PromiseSettledResult<SessionTurnsReadResponse>>();
    if (!ids.length)
        return results;
    const canReadConnectedAccountReferences = canReadSessionConnectedAccountReferences(input.authentication);
    for (let offset = 0; offset < ids.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const batch = ids.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
        try {
            // Usage supplies the admission and publication witness, leaving only the turn SELECT.
            const singleStatementRead = input.transcriptAccess !== undefined
                && batch.length <= portableQueryMaxChunkSize(ordinaryTurnReadBindings);
            const { access, bySession } = await inReadSnapshot(async (tx) => {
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
                return { access, bySession: await readTurnRowsInTx(tx, { access, sessionIds: batch,
                    recentCommittedTurns: input.recentCommittedTurns, turnIds: input.turnIds,
                    includeUsageWaits: batch.some(id => input.usageWaitSessionIds?.has(id)) }) };
            }, { singleStatementRead });
            for (const [id, result] of projectTurns(batch, access, canReadConnectedAccountReferences, bySession, input.recentCommittedTurns, input.usageWaitSessionIds)) results.set(id, result);
        } catch (reason) {
            for (const sessionId of batch) results.set(sessionId, { status: 'rejected', reason });
        }
    }
    return results;
}
export async function readSessionTurns(input: TurnsInput & Readonly<{
    sessionId: string;
    recentCommittedTurns?: number;
    turnIds?: readonly string[];
}>): Promise<SessionTurnsReadResponse> {
    const result = (await readSessionTurnsBatch({ userId: input.userId, authentication: input.authentication,
        ...(input.turnIds !== undefined ? { sessionIds: [input.sessionId] as const, turnIds: input.turnIds }
            : input.recentCommittedTurns === undefined ? { sessionIds: [input.sessionId] }
            : { sessionIds: [input.sessionId] as const, recentCommittedTurns: input.recentCommittedTurns }),
    })).get(input.sessionId)!;
    if (result.status === 'rejected')
        throw result.reason;
    return result.value;
}
