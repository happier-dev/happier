import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import type { SemanticTranscriptItem } from './semanticTranscriptItem';

/** The App says the same (`session.transcriptTurnEnd.cutOff`). */
const CUT_OFF_ANSWER_TEXT = 'This answer was cut off because the session stopped unexpectedly.';

function readTurnStartSeq(turn: SessionTurnV1): number | undefined {
  const anchors = turn.transcriptAnchors;
  return anchors?.startSeqInclusive ?? anchors?.startUserMessageSeq ?? anchors?.userMessageSeqs?.[0];
}

/**
 * A host that died could not write why its answer stops. The Turn knows, so the reason goes below the
 * last item of that Turn, on the page that holds it.
 */
export function insertCutOffAnswerItems(params: Readonly<{
  items: readonly SemanticTranscriptItem[];
  turns: readonly SessionTurnV1[];
  /** The first sequence after this page; absent when the page reaches the newest message. */
  pageEndSeqExclusive?: number;
  includeRaw: boolean;
}>): readonly SemanticTranscriptItem[] {
  const startSeqs = params.turns.map(readTurnStartSeq);
  const items = [...params.items];
  params.turns.forEach((turn, index) => {
    const startSeq = startSeqs[index];
    if (turn.lastRuntimeIssue?.code !== SESSION_HOST_LOST_TURN_ISSUE_CODE || startSeq === undefined) return;
    const nextStartSeq = Math.min(...startSeqs.filter((seq): seq is number => seq !== undefined && seq > startSeq));
    if (params.pageEndSeqExclusive !== undefined && params.pageEndSeqExclusive < nextStartSeq) return;
    const last = items.findLastIndex(({ seq }) => seq !== undefined && seq >= startSeq && seq < nextStartSeq);
    if (last < 0) return;
    items.splice(last + 1, 0, {
      id: `turn-cut-off:${turn.turnId}`,
      createdAt: turn.terminalAt ?? turn.updatedAt,
      semanticRole: 'event',
      role: 'event',
      kind: 'text',
      text: CUT_OFF_ANSWER_TEXT,
      ...(params.includeRaw ? { raw: {
        role: 'event',
        content: { type: 'text', text: CUT_OFF_ANSWER_TEXT },
        meta: { source: 'runtime', runtimeIssueV1: turn.lastRuntimeIssue },
      } } : {}),
    });
  });
  return items;
}
