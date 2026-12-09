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

export function resolveProviderCheckpointForFork(params: Readonly<{
  targetSeqInclusive: number;
  turns: readonly SessionTurnV1[];
}>): Readonly<{
  turnId: string;
  cutoffSeqInclusive: number;
  providerCheckpoint: NonNullable<
    NonNullable<SessionTurnV1['transcriptAnchors']>['providerCheckpoint']
  >;
}> | null {
  if (!Number.isSafeInteger(params.targetSeqInclusive) || params.targetSeqInclusive < 0) return null;
  const candidates = params.turns.filter((turn) => containsTargetSeq(turn, params.targetSeqInclusive));
  if (candidates.length !== 1) return null;
  const turn = candidates[0]!;
  const anchors = turn.transcriptAnchors;
  const endSeqInclusive = anchors?.endSeqInclusive;
  if (
    turn.status !== 'completed'
    || turn.rollback?.state !== 'eligible'
    || typeof endSeqInclusive !== 'number'
    || (endSeqInclusive !== params.targetSeqInclusive
      && anchors?.finalAssistantMessageSeq !== params.targetSeqInclusive)
    || anchors?.providerCheckpoint === undefined
  ) return null;

  return Object.freeze({
    turnId: turn.turnId,
    cutoffSeqInclusive: endSeqInclusive,
    providerCheckpoint: anchors.providerCheckpoint,
  });
}
