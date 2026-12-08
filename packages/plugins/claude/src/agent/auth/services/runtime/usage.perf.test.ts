import { describe, expect, it, vi } from 'vitest';

import {
  mapClaudeProviderFailureToUsageDetails,
  mapClaudeRateLimitEventToUsageDetails,
} from './usage.js';
import { createClaudeAgentSdkGoalStatusTail } from '../../../runtime/remote/sdk/goalStatusTail.js';

describe('W20-L perf contract: Claude usage failure scanner & goalStatusTail JSONL prefilter', () => {
  it('short-circuits normal SDK messages without scanning message bodies or false-positiving on tool_result prose', () => {
    const hugeToolOutput = `${'normal log line\n'.repeat(4_000)}rate limit 529 overloaded usage limit reached`;
    let getterReads = 0;

    const makeObservedMessage = (base: Record<string, unknown>) => {
      const nested: Record<string, unknown> = {};
      Object.defineProperty(nested, 'content', {
        enumerable: true,
        get() {
          getterReads += 1;
          return hugeToolOutput;
        },
      });
      return { ...base, message: nested };
    };

    const normalAssistant = makeObservedMessage({ type: 'assistant', uuid: 'a-1' });
    const normalResult = makeObservedMessage({ type: 'result', subtype: 'success', is_error: false });
    const streamDelta = makeObservedMessage({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'rate limit 529' } },
    });
    const userToolResult = makeObservedMessage({ type: 'user', uuid: 'u-1' });

    expect(mapClaudeProviderFailureToUsageDetails(normalAssistant)).toBeNull();
    expect(mapClaudeRateLimitEventToUsageDetails(normalAssistant)).toBeNull();
    expect(mapClaudeProviderFailureToUsageDetails(normalResult)).toBeNull();
    expect(mapClaudeProviderFailureToUsageDetails(streamDelta)).toBeNull();
    expect(mapClaudeProviderFailureToUsageDetails(userToolResult)).toBeNull();

    // Cost contract: zero deep reads of message.content on non-error SDK stream/user/assistant/result rows.
    // Old code performs 6-12 recursive regex scans per message AND false-positives on stream_event/user!
    expect(getterReads).toBe(0);

    // Benchmark 2,000 normal messages carrying 64KB text bodies.
    const bigAssistant = { type: 'assistant', message: { content: [{ type: 'text', text: hugeToolOutput }] } };
    const bigUser = { type: 'user', message: { content: [{ type: 'tool_result', content: hugeToolOutput }] } };
    const t0 = performance.now();
    for (let i = 0; i < 1_000; i += 1) {
      mapClaudeProviderFailureToUsageDetails(bigAssistant);
      mapClaudeProviderFailureToUsageDetails(bigUser);
    }
    const elapsedMs = performance.now() - t0;

    // eslint-disable-next-line no-console
    console.log(`[W20-L-BENCH] claude usage 2000x 64KB normal SDK messages: ${elapsedMs.toFixed(2)}ms (getterReads=${getterReads})`);
  });

  it('skips JSON.parse on non-goal/non-user JSONL lines in goalStatusTail while preserving all goal_status and user rows', async () => {
    const hugePadding = 'x'.repeat(16_384);
    const lines: string[] = [];
    for (let i = 0; i < 400; i += 1) {
      lines.push(JSON.stringify({ type: 'assistant', uuid: `a-${i}`, message: { content: [{ type: 'text', text: hugePadding }] } }));
    }
    lines.push(JSON.stringify({ type: 'user', uuid: 'u-goal', message: { role: 'user', content: '/goal ship it' } }));
    lines.push(JSON.stringify({ type: 'attachment', attachment: { type: 'goal_status', status: 'active', goal: 'ship it' } }));
    // Unicode escape edge case must still be parsed losslessly.
    lines.push('{"type":"\\u0075ser","uuid":"u-escaped"}');

    const observed: unknown[] = [];
    const parseSpy = vi.spyOn(JSON, 'parse');

    const t0 = performance.now();
    const tail = createClaudeAgentSdkGoalStatusTail({
      ctx: {
        agentRuntime: {
          transcripts: {
            fileFollow: {
              async follow(opts) {
                for (const line of lines) {
                  await opts.onLine({ line });
                }
                return {
                  async drainNow() {},
                  async close() {},
                };
              },
            },
          },
        },
        logger: { debug() {} },
      },
      transcriptPath: '/tmp/fake-transcript.jsonl',
      observeGoalStatusRow: (row) => { observed.push(row); },
      resetGoalCommandObservation: () => {},
    });

    await tail.drainNow();
    const elapsedMs = performance.now() - t0;
    const parseCalls = parseSpy.mock.calls.length;
    parseSpy.mockRestore();
    await tail.dispose();

    // eslint-disable-next-line no-console
    console.log(`[W20-L-BENCH] claude goalStatusTail 403x 16KB lines: ${elapsedMs.toFixed(2)}ms (JSON.parse=${parseCalls})`);

    expect(observed).toHaveLength(3);
    // Cost contract: only the 3 matching lines are JSON.parsed, not all 403 lines.
    expect(parseCalls).toBeLessThanOrEqual(3);
  });
});
