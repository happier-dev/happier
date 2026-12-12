import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { getSessionParticipantUserIds } from "@/app/share/sessionParticipants";
import { PostgresWriteReplayRequiredError, type Tx } from "@/storage/inTx";
import { readTransactionState } from "@/storage/transactionState";

export type SessionParticipantCursor = { accountId: string; cursor: number };

export async function markSessionParticipantsChanged(params: {
    tx: Tx;
    sessionId: string;
    hint?: unknown;
    hintForParticipant?: (accountId: string) => unknown;
}): Promise<SessionParticipantCursor[]> {
    const participantUserIds = await getSessionParticipantUserIds(params);
    const participantCursors: SessionParticipantCursor[] = [];

    // Sessions can share recipients even when their owners differ.
    participantUserIds.sort();
    for (const participantUserId of participantUserIds) {
        const cursor = await markAccountChanged(params.tx, {
            accountId: participantUserId,
            kind: "session",
            entityId: params.sessionId,
            hint: params.hintForParticipant
                ? params.hintForParticipant(participantUserId)
                : params.hint,
        });
        participantCursors.push({ accountId: participantUserId, cursor });
    }

    if (participantUserIds.length > 1 && readTransactionState(params.tx)?.postgresReadCommitted) {
        // Share creation takes the Session lock. An older revoker can remove an existing recipient
        // without that lock, but it has to advance their Account cursor before committing.
        const currentParticipantUserIds = (await getSessionParticipantUserIds(params)).sort();
        if (currentParticipantUserIds.length !== participantUserIds.length
            || currentParticipantUserIds.some((accountId, index) => accountId !== participantUserIds[index])) {
            throw new PostgresWriteReplayRequiredError("Session participants changed during publication");
        }
    }
    return participantCursors;
}
