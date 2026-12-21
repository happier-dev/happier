import { describe, expect, it } from 'vitest';

import { createAgentSessionRuntimeEventStream } from '@happier-dev/agent-session-host/agentSessionRuntimeEventStream';
import { createAgentSessionTurnInvariant } from '@happier-dev/agent-session-host/agentSessionTurnInvariant';

describe('W20-L perf contract: agentSessionRuntimeEventStream + turnInvariant streaming hot path', () => {
  it('admits and validates streamed message-delta bursts without invoking full Zod union safeParse per token or O(N^2) Array.shift', async () => {
    const stream = createAgentSessionRuntimeEventStream();
    const invariant = createAgentSessionTurnInvariant({ sessionId: 'sess-perf-1' });
    let delivered = 0;

    stream.watch((event) => {
      const obs = invariant.observe(event);
      expect(obs.status).toBe('accepted');
      delivered += 1;
    });

    await stream.publish({
      sequence: 1,
      sessionId: 'sess-perf-1',
      emittedAtMs: 1_700_000_000_000,
      kind: 'input-accepted',
      inputIds: ['in-1'],
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    });
    await stream.publish({
      sequence: 2,
      sessionId: 'sess-perf-1',
      turnId: 'turn-1',
      emittedAtMs: 1_700_000_000_001,
      kind: 'turn-start',
      startedBy: 'host',
    });

    const origShift = Array.prototype.shift;
    let shiftCalls = 0;
    Array.prototype.shift = function trackedShift<T>(this: T[]): T | undefined {
      shiftCalls += 1;
      return origShift.call(this);
    };
    const origTextEncoder = globalThis.TextEncoder;
    let textEncoderAllocs = 0;
    const TrackedTextEncoder = class extends origTextEncoder {
      constructor() {
        super();
        textEncoderAllocs += 1;
      }
    };
    globalThis.TextEncoder = TrackedTextEncoder;

    const tokenCount = 1_000;
    let elapsedMs = 0;
    try {
      const t0 = performance.now();
      for (let i = 0; i < tokenCount; i += 1) {
        const res = stream.admit({
          sequence: 3 + i,
          sessionId: 'sess-perf-1',
          turnId: 'turn-1',
          emittedAtMs: 1_700_000_000_002 + i,
          kind: 'message-delta',
          messageId: 'msg-1',
          channel: i % 5 === 0 ? 'reasoning' : 'assistant',
          text: `tok_${i} `,
          phase: 'partial_answer',
        });
        expect(res.status).toBe('accepted');
      }
      await stream.whenIdle();
      elapsedMs = performance.now() - t0;
    } finally {
      Array.prototype.shift = origShift;
      globalThis.TextEncoder = origTextEncoder;
    }

    // eslint-disable-next-line no-console
    console.log(
      `[W20-L-BENCH] eventStream+turnInvariant ${tokenCount} message-delta tokens: ${elapsedMs.toFixed(2)}ms (textEncoderAllocs=${textEncoderAllocs}, shift=${shiftCalls})`,
    );

    expect(delivered).toBe(tokenCount + 2);
    // Cost contracts: 0 TextEncoder allocations per token and 0 Array.prototype.shift calls on drain.
    expect(textEncoderAllocs).toBe(0);
    expect(shiftCalls).toBe(0);
  });

  it('still rejects malformed message-delta events identically to AgentSessionRuntimeEventSchema', async () => {
    const invariant = createAgentSessionTurnInvariant({ sessionId: 'sess-strict' });
    expect(invariant.observe({
      sequence: 1,
      sessionId: 'sess-strict',
      emittedAtMs: 100,
      kind: 'message-delta',
      channel: 'assistant',
      text: 'ok',
      extraForbiddenKey: true,
    } as never)).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_event_invalid' } });

    expect(invariant.observe({
      sequence: 1,
      sessionId: ' sess-strict ',
      emittedAtMs: 100,
      kind: 'message-delta',
      channel: 'assistant',
      text: 'ok',
    } as never)).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_event_invalid' } });

    expect(invariant.observe({
      sequence: 1,
      sessionId: 'sess-strict',
      emittedAtMs: 100,
      kind: 'message-delta',
      channel: 'invalid' as never,
      text: 'ok',
    } as never)).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_event_invalid' } });

    expect(invariant.observe({
      sequence: 1.5,
      sessionId: 'sess-strict',
      emittedAtMs: 100,
      kind: 'message-delta',
      channel: 'assistant',
      text: 'ok',
    } as never)).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_event_invalid' } });

    const stream = createAgentSessionRuntimeEventStream();
    expect(stream.admit({
      sequence: 1,
      sessionId: 'sess-strict',
      emittedAtMs: 100,
      kind: 'message-delta',
      channel: 'assistant',
      text: 'ok',
      unexpectedKey: 123,
    } as never)).toMatchObject({ status: 'invalidEvent' });
  });
});
