import { describe, expect, it } from 'vitest';

import {
  ExactSessionTurnEndMutationV1Schema,
  SessionTurnMutationV1Schema,
  isExactSessionTurnMutationPositiveReceiptV1,
  SessionTurnTranscriptAnchorsV1Schema,
} from './sessionTurnMutationV1.js';

const exactEnd = {
  v: 1 as const,
  sessionId: 'session-1',
  mutationId: 'daemon-exit:session-1:turn-1',
  action: 'end_session' as const,
  turnId: 'turn-1',
  observedAt: 100,
};

describe('host-stamped begin turn facts', () => {
  const begin = { ...exactEnd, action: 'begin', mutationId: 'begin-1' };
  const facts = {
    initiator: 'workflow',
    workDepth: 17,
    workflowInvocation: { runId: 'run-1', invocationRecordId: 'invocation-1' },
  };

  it('accepts the exact host facts only on begin', () => {
    expect(SessionTurnMutationV1Schema.parse({ ...begin, ...facts, futureFact: true })).toEqual({ ...begin, ...facts });
    expect(SessionTurnMutationV1Schema.safeParse({ ...begin, ...facts, action: 'complete' }).success).toBe(false);
  });

  it('retains an exact host-stamped turn-start input only on begin', () => {
    expect(SessionTurnMutationV1Schema.parse({ ...begin, startingInputId: 'local-input' }))
      .toMatchObject({ startingInputId: 'local-input' });
    expect(SessionTurnMutationV1Schema.safeParse({ ...begin, startingInputId: ' ' }).success).toBe(false);
    expect(SessionTurnMutationV1Schema.safeParse({ ...begin, action: 'complete', startingInputId: 'local-input' }).success).toBe(false);
  });

  it('round-trips the waiting turn link on begin and ignores terminal write attempts', () => {
    const transcriptAnchors = { continuesTurnId: 'waiting-turn', userMessageSeqs: [7] };
    const begun = SessionTurnMutationV1Schema.parse({ ...begin, transcriptAnchors });
    expect(SessionTurnTranscriptAnchorsV1Schema.parse('transcriptAnchors' in begun ? begun.transcriptAnchors : undefined))
      .toEqual(transcriptAnchors);
    expect(SessionTurnMutationV1Schema.parse({ ...begin, action: 'complete', transcriptAnchors }))
      .toMatchObject({ transcriptAnchors: { userMessageSeqs: [7] } });
    expect(SessionTurnMutationV1Schema.parse({ ...begin, action: 'complete', transcriptAnchors }))
      .not.toHaveProperty('transcriptAnchors.continuesTurnId');
  });

  it('rejects malformed facts and unknown nested authority', () => {
    for (const invalid of [
      { ...facts, initiator: 'automation' },
      { ...facts, workDepth: -1 },
      { ...facts, workDepth: 1.5 },
      { ...facts, workflowInvocation: { runId: 'run-1' } },
      { ...facts, workflowInvocation: { ...facts.workflowInvocation, runDepth: 9 } },
    ]) {
      expect(SessionTurnMutationV1Schema.safeParse({ ...begin, ...invalid }).success).toBe(false);
    }
  });
});

describe('helpersOut terminal fact', () => {
  const issue = { v: 1 as const, scope: 'primary_session' as const, status: 'failed' as const,
    code: 'agent_session_error' as const, source: 'unknown' as const, occurredAt: 100 };
  const terminalMutations = {
    complete: { ...exactEnd, action: 'complete' as const, mutationId: 'complete-1' },
    fail: { ...exactEnd, action: 'fail' as const, mutationId: 'fail-1', issue },
    cancel: { ...exactEnd, action: 'cancel' as const, mutationId: 'cancel-1' },
  } as const;
  it('accepts only the two terminal values on complete, fail and cancel', () => {
    for (const [action, mutation] of Object.entries(terminalMutations)) {
      expect(SessionTurnMutationV1Schema.parse({ ...mutation, action, helpersOut: 'this_request' })).toMatchObject({ helpersOut: 'this_request' });
      expect(SessionTurnMutationV1Schema.parse({ ...mutation, action, helpersOut: 'other_requests' })).toMatchObject({ helpersOut: 'other_requests' });
      expect(SessionTurnMutationV1Schema.safeParse({ ...mutation, action, helpersOut: 'request-1' }).success).toBe(false);
    }
    expect(SessionTurnMutationV1Schema.safeParse({ ...exactEnd, helpersOut: 'this_request' }).success).toBe(false);
  });
});

describe('exact session turn end mutation v1', () => {
  it('requires an exact turn and forbids agent-owned metadata', () => {
    expect(ExactSessionTurnEndMutationV1Schema.safeParse(exactEnd).success).toBe(true);
    expect(SessionTurnMutationV1Schema.parse({ ...exactEnd, futureEndContext: true })).toEqual(exactEnd);
    expect(ExactSessionTurnEndMutationV1Schema.safeParse({ ...exactEnd, turnId: undefined }).success).toBe(false);
    expect(ExactSessionTurnEndMutationV1Schema.safeParse({ ...exactEnd, agentId: 'claude' }).success).toBe(false);
    expect(ExactSessionTurnEndMutationV1Schema.safeParse({ ...exactEnd, agentTurnId: 'agent-turn-1' }).success).toBe(false);

    expect(SessionTurnMutationV1Schema.safeParse({ ...exactEnd, agentId: 'claude' }).success).toBe(false);
    expect(SessionTurnMutationV1Schema.safeParse({ ...exactEnd, agentTurnId: 'agent-turn-1' }).success).toBe(false);
  });

  it('accepts only a matching positive semantic receipt', () => {
    const receipt = {
      ...exactEnd,
      decision: 'applied' as const,
      appliedAt: 101,
    };

    expect(isExactSessionTurnMutationPositiveReceiptV1(exactEnd, receipt)).toBe(true);
    expect(isExactSessionTurnMutationPositiveReceiptV1(exactEnd, { ...receipt, decision: 'duplicate-terminal' })).toBe(true);

    for (const rejected of [
      { ok: true },
      { ...receipt, sessionId: 'session-2' },
      { ...receipt, mutationId: 'other-mutation' },
      { ...receipt, turnId: 'turn-2' },
      { ...receipt, observedAt: 99 },
      { ...receipt, decision: 'duplicate-mutation' },
      { ...receipt, decision: 'missing-turn' },
      { ...receipt, decision: 'stale-in-progress' },
      { ...receipt, decision: 'stale-terminal' },
    ]) {
      expect(isExactSessionTurnMutationPositiveReceiptV1(exactEnd, rejected)).toBe(false);
    }
  });
});

describe('session turn provider checkpoint persistence contract', () => {
  const rollbackMutation = {
    v: 1 as const,
    sessionId: 'session-1',
    mutationId: 'rollback-boundary:turn-1',
    action: 'mark_rollback_eligible' as const,
    turnId: 'turn-1',
    observedAt: 100,
    transcriptAnchors: {
      startUserMessageSeq: 7,
      providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 3 },
    },
  };

  it('accepts the bounded checkpoint only at the canonical transcript-anchor owner', () => {
    expect(SessionTurnMutationV1Schema.safeParse(rollbackMutation).success).toBe(true);
    expect(SessionTurnMutationV1Schema.safeParse({
      ...rollbackMutation,
      providerCheckpoint: rollbackMutation.transcriptAnchors.providerCheckpoint,
    }).success).toBe(false);
  });

  it('rejects an oversized opaque checkpoint before persistence', () => {
    expect(SessionTurnMutationV1Schema.safeParse({
      ...rollbackMutation,
      transcriptAnchors: {
        ...rollbackMutation.transcriptAnchors,
        providerCheckpoint: { value: 'x'.repeat(4_097) },
      },
    }).success).toBe(false);
  });
});

describe('session turn final assistant anchor contract', () => {
  const completeMutation = {
    v: 1 as const,
    sessionId: 'session-1',
    mutationId: 'complete:turn-1',
    action: 'complete' as const,
    turnId: 'turn-1',
    observedAt: 100,
  };

  it('accepts an exact final assistant sequence or explicit no-final result only on completion', () => {
    for (const finalAssistantMessageSeq of [42, null] as const) {
      expect(SessionTurnMutationV1Schema.safeParse({
        ...completeMutation,
        transcriptAnchors: { finalAssistantMessageSeq },
      }).success).toBe(true);
    }
    expect(SessionTurnMutationV1Schema.safeParse({
      ...completeMutation,
      transcriptAnchors: { finalAssistantMessageSeq: -1 },
    }).success).toBe(false);
    expect(SessionTurnMutationV1Schema.safeParse({
      ...completeMutation,
      action: 'touch_active',
      transcriptAnchors: { finalAssistantMessageSeq: 42 },
    }).success).toBe(false);
  });
});
