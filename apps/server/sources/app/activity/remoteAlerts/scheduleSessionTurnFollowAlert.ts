import type { PersonalFollowOnceOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';

import { parseStoredSessionTurnTranscriptAnchors } from '@/app/session/turns/parseSessionTurnState';
import { afterTx, type Tx } from '@/storage/inTx';

import { scheduleSessionActivityRemoteAlerts, type SubmitSessionActivityRemoteAlertsParams } from './submitSessionActivityRemoteAlerts';

export type SessionTurnFollowOccurrence = PersonalFollowOnceOccurrenceV1 & Readonly<{
    event: 'ready' | 'failed' | 'cancelled';
    turnId: string;
    transcriptSeq: number;
}>;

export async function scheduleSessionTurnFollowAlertInTx(tx: Tx, input: Readonly<{
    sessionId: string;
    onceOccurrence: SessionTurnFollowOccurrence;
    turn?: Readonly<{ transcriptAnchorsJson: string | null }>;
}> & Pick<SubmitSessionActivityRemoteAlertsParams, 'acceptedOnceAccountIds' | 'targetAccountIds' | 'runtimeComposition'>): Promise<void> {
    const { turn, onceOccurrence, ...delivery } = input;
    const { turnId, event, transcriptSeq } = onceOccurrence;
    let message: Pick<SubmitSessionActivityRemoteAlertsParams, 'committedMessage' | 'previewCeiling'> = {};
    if (event === 'ready') {
        const storedTurn = turn ?? await tx.sessionTurn.findUnique({
            where: { sessionId_turnId: { sessionId: input.sessionId, turnId } },
            select: { transcriptAnchorsJson: true },
        });
        const finalSeq = parseStoredSessionTurnTranscriptAnchors(storedTurn?.transcriptAnchorsJson)?.finalAssistantMessageSeq;
        const committedSeq = finalSeq ?? transcriptSeq;
        if (committedSeq > 0) message = {
            committedMessage: { domain: 'session_transcript', seq: committedSeq },
            ...(finalSeq == null ? { previewCeiling: 'status_only' } : {}),
        };
    }
    afterTx(tx, () => scheduleSessionActivityRemoteAlerts({
        ...delivery, ...message, event, committedTurnId: turnId, onceOnly: true, onceOccurrence,
    }));
}
