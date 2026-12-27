import { SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE, SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import { resolveAgentDisplayTitle } from '@/agent/catalog/agentDisplayTitle';
import { formatCloudTurnDisconnectNotice } from '@/agent/runtime/session/errors/sessionRuntimeIssuePreview';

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
  const items = [...params.items];
  for (const { nextStartSeq, contains, marker } of projectCutOffAnswers(params.turns, params.includeRaw)) {
    if (params.pageEndSeqExclusive !== undefined && params.pageEndSeqExclusive < nextStartSeq) continue;
    const last = items.findLastIndex(({ seq }) => contains(seq));
    if (last >= 0) items.splice(last + 1, 0, marker);
  }
  return items;
}

export function projectCutOffAnswers(turns: readonly SessionTurnV1[], includeRaw: boolean) {
  const startSeqs = turns.map(readTurnStartSeq);
  return turns.flatMap((turn, index) => {
    const startSeq = startSeqs[index];
    const issue = turn.lastRuntimeIssue;
    if (startSeq === undefined || !issue) return [];
    const agent = issue.agentId ?? turn.agentId;
    const text = issue.code === SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE
      ? formatCloudTurnDisconnectNotice(agent ? resolveAgentDisplayTitle(agent) ?? agent : 'the cloud vendor')
      : issue.code === SESSION_HOST_LOST_TURN_ISSUE_CODE ? CUT_OFF_ANSWER_TEXT : null;
    if (!text) return [];
    const nextStartSeq = Math.min(...startSeqs.filter((seq): seq is number => seq !== undefined && seq > startSeq));
    const marker: SemanticTranscriptItem = {
      id: `turn-cut-off:${turn.turnId}`,
      createdAt: turn.terminalAt ?? turn.updatedAt,
      semanticRole: 'event',
      role: 'event',
      kind: 'text',
      text,
      ...(includeRaw ? { raw: {
        role: 'event',
        content: { type: 'text', text },
        meta: { source: 'runtime', runtimeIssueV1: issue },
      } } : {}),
    };
    return [{ nextStartSeq, contains: (seq: number | undefined) => seq !== undefined && seq >= startSeq && seq < nextStartSeq, marker }];
  });
}
