import type { AutonomousExchangeRootV1, AutonomousExchangeStatusV1 } from '@happier-dev/protocol/sessions/messages/autonomousExchangeV1';
import { ExecutionRunIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { StoredDiscussionMessageAddressingSchema } from '@/app/discussions/discussionMessageAddressingStorage';
import { readAutonomousExchangeRootReceiptForAccount } from '@/app/session/messages/readAutonomousExchangeSourceRoot';
import { readSessionInputSourceExecutionRunIdsInTx, readStoredSessionMessageReplyProgress } from '@/app/session/messages/sessionMessageReply';
import type { Tx } from '@/storage/inTx';

import { autonomousCheckInPendingWhere } from './pendingQueueVisibility';

type Pair = NonNullable<AutonomousExchangeStatusV1['participants']>;
type Participant = Pair[number];

const evidenceSelect = {
    id: true,
    sessionId: true,
    targetExecutionRunId: true,
    inputAdmissionReceipt: true,
    replyProgress: true,
    session: { select: { accountId: true } },
} as const;

// A page bounds how much evidence a query can fetch before we detect ambiguity.
const PAGE_SIZE = 32;

function readEvidence(row: EvidenceRow, accountId: string) {
    if (row.session.accountId !== accountId) return undefined;
    const receipt = readAutonomousExchangeRootReceiptForAccount(row.inputAdmissionReceipt, accountId, row.sessionId);
    if (!receipt) return undefined;
    const receiver = readParticipant(row.sessionId, row.targetExecutionRunId);
    if (!receiver) return undefined;
    const original = receipt.followDeliveryV1?.original;
    if (original && 'source' in original) {
        const source = original.source;
        const sender = source.kind === 'execution_run' && 'sessionId' in source
            ? readParticipant(source.sessionId, source.runId) : undefined;
        return sender === undefined ? undefined : { receiver, sender } as const;
    }
    const progress = readStoredSessionMessageReplyProgress(row.replyProgress);
    // Session Follow terminal and request events identify a primary Session Turn.
    const requestTurn = original && 'sourceRequests' in original ? original.sourceRequests.requests[0]?.turnId : undefined;
    const followTurn = original && 'sourceTurn' in original ? original.sourceTurn.id
        : requestTurn && original && 'sourceRequests' in original && original.sourceRequests.requests.every(request => request.turnId === requestTurn)
            ? requestTurn : undefined;
    const source = original && followTurn
        ? { sourceSessionId: original.sourceSessionId, sourceTurnId: followTurn }
        : original ? undefined : progress?.sourceSession;
    if (!source) return undefined;
    const discussion = receipt.issuer === 'authenticatedMachine' ? receipt.discussionAddressing : undefined;
    if (discussion && discussion.participantSessionId !== row.sessionId) return undefined;
    return { receiver, source, discussion } as const;
}

type EvidenceRow = Readonly<{
    id: string;
    sessionId: string;
    targetExecutionRunId: string | null;
    inputAdmissionReceipt: unknown;
    replyProgress: unknown;
    session: { accountId: string };
}>;

function readParticipant(sessionId: string, runId: string | null): Participant | undefined {
    if (runId === null) return { sessionId };
    return ExecutionRunIdSchema.safeParse(runId).data === runId ? { sessionId, executionRunId: runId } : undefined;
}

function isSameParticipant(left: Participant, right: Participant): boolean {
    return left.sessionId === right.sessionId && left.executionRunId === right.executionRunId;
}

export async function readAutonomousExchangeParticipantsInTx(
    tx: Tx, accountId: string, root: AutonomousExchangeRootV1, observedStarts: number,
): Promise<Pair | undefined> {
    const rootWhere = {
        autonomousExchangeRootSessionId: root.sessionId,
        autonomousExchangeRootLocalId: root.localId,
    };
    let participants: Pair | undefined;
    let reciprocal = false;
    let countedRows = 0;

    for (const custody of ['counted', 'held'] as const) {
        let after: string | undefined;
        for (;;) {
            const where = { ...rootWhere, ...(after === undefined ? {} : { id: { gt: after } }) };
            const pageArgs = { select: evidenceSelect, orderBy: { id: 'asc' }, take: PAGE_SIZE } as const;
            const rows: EvidenceRow[] = custody === 'counted'
                ? await tx.sessionMessage.findMany({ ...pageArgs, where: { ...where, acceptedTurnCounted: true } })
                : await tx.sessionPendingMessage.findMany({ ...pageArgs, where: {
                    ...where, autonomousExchangeCause: 'agent_session', status: 'queued',
                    ...autonomousCheckInPendingWhere,
                } });
            if (custody === 'counted') {
                countedRows += rows.length;
                // The root retains the count even if transcript evidence is removed.
                if (countedRows > observedStarts || rows.length < PAGE_SIZE && countedRows !== observedStarts) return undefined;
            }
            const evidence = [];
            for (const row of rows) {
                const entry = readEvidence(row, accountId);
                if (!entry || participants && !participants.some(member => isSameParticipant(member, entry.receiver))) return undefined;
                evidence.push(entry);
            }

            const sources = evidence.flatMap(entry => entry.source ? [entry.source] : []);
            const senders = await readSessionInputSourceExecutionRunIdsInTx(tx, accountId, sources);
            const followSessionIds = [...new Set(evidence.flatMap(entry => entry.sender ? [entry.sender.sessionId] : []))];
            const ownedFollowSessions = new Set(followSessionIds.length === 0 ? [] : (
                await tx.session.findMany({ where: { id: { in: followSessionIds }, accountId }, select: { id: true } })
            ).map(session => session.id));
            const questionIds = [...new Set(evidence.flatMap(entry => entry.discussion ? [entry.discussion.messageId] : []))];
            const questions = new Map((questionIds.length === 0 ? [] : await tx.discussionMessage.findMany({
                where: { id: { in: questionIds } }, select: { id: true, discussionId: true, seq: true, addressingV1: true },
            })).map(question => [question.id, question]));

            for (const { receiver, source, sender: followSender, discussion } of evidence) {
                const runId = source && senders.get(source);
                const sender = followSender && ownedFollowSessions.has(followSender.sessionId) ? followSender
                    : source && runId !== undefined ? readParticipant(source.sourceSessionId, runId) : undefined;
                if (!sender || isSameParticipant(sender, receiver)) return undefined;
                if (!participants) participants = [sender, receiver];
                const [first, second] = participants;
                if (isSameParticipant(sender, second) && isSameParticipant(receiver, first)) reciprocal = true;
                else if (!isSameParticipant(sender, first) || !isSameParticipant(receiver, second)) return undefined;

                if (discussion) {
                    const question = questions.get(discussion.messageId);
                    const addressing = StoredDiscussionMessageAddressingSchema.safeParse(question?.addressingV1).data;
                    if (!question || question.discussionId !== discussion.discussionId || question.seq !== discussion.throughSeq
                        || !addressing || addressing.throughSeq !== discussion.throughSeq
                        || !addressing.participantSessionIds.includes(receiver.sessionId)
                        || addressing.participantSessionIds.some(sessionId => sessionId !== first.sessionId && sessionId !== second.sessionId)) return undefined;
                }
            }
            const lastRow = rows.at(-1);
            if (!lastRow || rows.length < PAGE_SIZE) break;
            after = lastRow.id;
        }
    }

    return reciprocal ? participants : undefined;
}
