import type { SessionTurnV1 } from '@happier-dev/protocol';

function containsTargetSeq(turn: SessionTurnV1, targetSeqInclusive: number): boolean {
  const anchors = turn.transcriptAnchors;
  if (!anchors) return false;
  if (anchors.startUserMessageSeq === targetSeqInclusive) return true;
  if (anchors.userMessageSeqs?.includes(targetSeqInclusive)) return true;
  return (
    typeof anchors.startSeqInclusive === 'number'
    && typeof anchors.endSeqInclusive === 'number'
    && anchors.startSeqInclusive <= targetSeqInclusive
    && targetSeqInclusive <= anchors.endSeqInclusive
  );
}

function resolvePreviousTurnEnd(turns: readonly SessionTurnV1[], selectedUserSeq: number): number | undefined {
  const selected = turns.filter((turn) => containsTargetSeq(turn, selectedUserSeq));
  if (selected.length !== 1 || selected[0]?.transcriptAnchors?.startUserMessageSeq !== selectedUserSeq) return undefined;

  let previousStart = -1;
  let previousEnd: number | undefined;
  for (const turn of turns) {
    if (turn === selected[0]) continue;
    const anchors = turn.transcriptAnchors;
    const start = anchors?.startSeqInclusive ?? anchors?.startUserMessageSeq;
    if (start == null || start < previousStart || start >= selectedUserSeq) continue;
    previousEnd = start === previousStart ? undefined : anchors?.endSeqInclusive ?? undefined;
    previousStart = start;
  }
  return previousEnd !== undefined && previousEnd < selectedUserSeq ? previousEnd : undefined;
}

export function resolveProviderCheckpointForFork(params: Readonly<{
  targetSeqInclusive: number;
  selectedUserSeq?: number;
  turns: readonly SessionTurnV1[];
}>): Readonly<{
  turnId: string;
  cutoffSeqInclusive: number;
  providerCheckpoint: NonNullable<
    NonNullable<SessionTurnV1['transcriptAnchors']>['providerCheckpoint']
  >;
}> | null {
  let { targetSeqInclusive } = params;
  if (!Number.isSafeInteger(targetSeqInclusive) || targetSeqInclusive < 0) return null;
  let candidates = params.turns.filter((turn) => containsTargetSeq(turn, targetSeqInclusive));
  if (candidates.length === 0 && params.selectedUserSeq === targetSeqInclusive + 1) {
    // Transcript rows between turns need not belong to either provider checkpoint.
    const previousEnd = resolvePreviousTurnEnd(params.turns, params.selectedUserSeq);
    if (previousEnd === undefined) return null;
    targetSeqInclusive = previousEnd;
    candidates = params.turns.filter((turn) => containsTargetSeq(turn, targetSeqInclusive));
  }
  if (candidates.length !== 1) return null;
  const turn = candidates[0]!;
  const anchors = turn.transcriptAnchors;
  const endSeqInclusive = anchors?.endSeqInclusive;
  if (
    turn.status !== 'completed'
    || turn.rollback?.state !== 'eligible'
    || typeof endSeqInclusive !== 'number'
    || (endSeqInclusive !== targetSeqInclusive
      && anchors?.finalAssistantMessageSeq !== targetSeqInclusive)
    || anchors?.providerCheckpoint == null
  ) return null;

  return Object.freeze({
    turnId: turn.turnId,
    cutoffSeqInclusive: endSeqInclusive,
    providerCheckpoint: anchors.providerCheckpoint,
  });
}
