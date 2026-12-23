import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { describe, expect, it } from 'vitest';

import { insertCutOffAnswerItems } from './cutOffAnswerItems';
import type { SemanticTranscriptItem } from './semanticTranscriptItem';

const turns: readonly SessionTurnV1[] = [
  { v: 1, turnId: 'lost', status: 'failed', startedAt: 10, updatedAt: 25, terminalAt: 25,
    transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1] },
    lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', code: 'session_host_lost', source: 'stream_error', occurredAt: 25 } },
  { v: 1, turnId: 'next', status: 'completed', startedAt: 30, updatedAt: 40, terminalAt: 40,
    transcriptAnchors: { startUserMessageSeq: 4, userMessageSeqs: [4] } },
];
const item = (seq: number): SemanticTranscriptItem =>
  ({ id: `m${seq}`, seq, createdAt: seq, semanticRole: 'assistant', role: 'assistant', kind: 'text', text: 'x' });
const read = (seqs: readonly number[], pageEndSeqExclusive?: number) => insertCutOffAnswerItems({
  items: seqs.map(item), turns, includeRaw: false, ...(pageEndSeqExclusive ? { pageEndSeqExclusive } : {}),
}).map(({ id }) => id);

describe('cut-off answers across history pages', () => {
  it('says it once, on the page that holds the end of the answer', () => {
    expect(read([3, 4])).toEqual(['m3', 'turn-cut-off:lost', 'm4']);
    expect(read([1, 2], 3)).toEqual(['m1', 'm2']);

    expect(read([4, 5])).toEqual(['m4', 'm5']);
    expect(read([1, 2, 3], 4)).toEqual(['m1', 'm2', 'm3', 'turn-cut-off:lost']);
  });
});
