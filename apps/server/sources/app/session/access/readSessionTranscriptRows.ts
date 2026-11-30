import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import type { Tx } from '@/storage/inTx';
import { buildSessionAccessProjectionSelect, readSessionAccessProjectionContextInTx, resolveSessionAccessForRowsInTx, type SessionAccessOperationDecision } from './sessionAccess';
import type { SessionTranscriptPublicationFields } from '../sessionTranscriptPublicationPolicy';
import type { SessionAccessAuthentication } from './sessionAccessAuthentication';
export type SessionTranscriptHeader = SessionTranscriptPublicationFields & Readonly<{
    id: string;
    latestTurnId: string | null;
    updatedAt: Date;
}>;

export type SessionTranscriptAccessWitness = Readonly<{
    row: SessionTranscriptHeader;
    decision: SessionAccessOperationDecision;
}> | null;

export function sessionTranscriptReadDenial(decision: SessionAccessOperationDecision | undefined) {
    return decision?.status === 'authentication_required'
        ? { status: 403 as const, body: { error: 'team_authentication_required' } }
        : decision?.status === 'authentication_unavailable'
            ? { status: 503 as const, body: { error: 'team_authentication_unavailable' } }
            : { status: 404 as const, body: { error: 'Session not found' } };
}

/** One same-snapshot access/publication row set; content loaders consume only allowed ids. */
export async function readSessionTranscriptRowsInTx(tx: Tx, input: Readonly<{
    accountId: string;
    sessionIds: readonly string[];
    authentication: SessionAccessAuthentication;
}>) {
    const rows = await tx.session.findMany({
        where: { id: { in: [...input.sessionIds] } },
        select: withSessionContentSelect({ ...buildSessionAccessProjectionSelect(input.accountId,
            await readSessionAccessProjectionContextInTx(tx, [input.accountId])), latestTurnId: true, updatedAt: true }),
    }).then(decodeSessionStoredContent);
    const decisions = await resolveSessionAccessForRowsInTx(tx, {
        accountId: input.accountId, authentication: input.authentication, capability: 'readTranscript',
    }, rows);
    return { rows: new Map(rows.map(row => [row.id, row])), decisions };
}
