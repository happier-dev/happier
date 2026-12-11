import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { getSessionParticipantUserIds } from "@/app/share/sessionParticipants";
import type { Tx } from "@/storage/inTx";

export type SessionParticipantCursor = { accountId: string; cursor: number };

export async function markSessionParticipantsChanged(params: {
    tx: Tx;
    sessionId: string;
    hint?: unknown;
    hintForParticipant?: (accountId: string) => unknown;
}): Promise<SessionParticipantCursor[]> {
    const participantUserIds = await getSessionParticipantUserIds({
        sessionId: params.sessionId,
        tx: params.tx,
    });
    const participantCursors: SessionParticipantCursor[] = [];

    // Sessions can share recipients even when their owners differ.
    for (const participantUserId of [...participantUserIds].sort()) {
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

    return participantCursors;
}
