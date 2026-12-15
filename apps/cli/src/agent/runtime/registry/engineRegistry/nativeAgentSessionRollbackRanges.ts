import type { SessionRollbackRangeV1 } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

/**
 * Rebuild the conversation ranges of rollbacks the turn store recorded as applied.
 * One range per applied rollback; a group with an incomplete anchor yields none.
 */
export function recoverNativeSessionRollbackRanges(turns: readonly SessionTurnV1[]): SessionRollbackRangeV1[] {
    const rolledBackTurns = new Map<number, SessionTurnV1[]>();
    for (const turn of turns) {
        if (turn.rollback?.state !== 'rolled_back') continue;
        const rolledBackAt = turn.rollback.updatedAt;
        const group = rolledBackTurns.get(rolledBackAt);
        if (group) group.push(turn);
        else rolledBackTurns.set(rolledBackAt, [turn]);
    }

    const recovered: SessionRollbackRangeV1[] = [];
    for (const [rolledBackAt, group] of rolledBackTurns) {
        let earliestStart = Infinity;
        let startUserMessageSeq: number | undefined;
        let latestEnd = -1;
        for (const { transcriptAnchors: anchors } of group) {
            const start = anchors?.startUserMessageSeq ?? anchors?.startSeqInclusive;
            const end = anchors?.endSeqInclusive;
            if (start === undefined || end == null || end < start) {
                startUserMessageSeq = undefined;
                break;
            }
            if (start < earliestStart) {
                earliestStart = start;
                startUserMessageSeq = anchors?.startUserMessageSeq;
            }
            latestEnd = Math.max(latestEnd, end);
        }
        if (startUserMessageSeq === undefined) continue;
        recovered.push({
            target: { type: 'before_user_message', userMessageSeq: startUserMessageSeq },
            startSeqInclusive: startUserMessageSeq,
            endSeqInclusive: latestEnd,
            rolledBackAt,
        });
    }
    return recovered;
}
