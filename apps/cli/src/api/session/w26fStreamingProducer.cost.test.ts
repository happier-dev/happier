import { describe, expect, it, vi } from 'vitest';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import type { TransportHandler } from '@/agent/transport';
import { createLegacyHandlerContextFixture } from '@/agent/acp/__tests__/legacyToolRuntimeFixture';
import { handleAgentMessageChunk, handleAgentThoughtChunk } from '@/agent/acp/updates/messages';
import { createTurnAssistantTextSnapshotStore } from './turns/assistantTextSnapshotStore';

describe('W26-F CLI streaming producer cost contracts', () => {
  it('avoids per-chunk full-string regex normalization in TurnAssistantTextSnapshotStore during a 200-chunk stream', () => {
    const store = createTurnAssistantTextSnapshotStore();
    store.beginTurn({ turnToken: 'turn-1', startSeqExclusive: 10, startedAtMs: 1_000 });

    const replaceSpy = vi.spyOn(String.prototype, 'replace');
    try {
      let accumulated = '';
      // Initial ephemeral snapshot establishes higher source priority (2 vs streaming 1).
      accumulated += 'Hello ';
      store.observe({
        text: accumulated,
        provider: 'claude',
        localId: 'seg-1',
        sidechainId: null,
        source: 'ephemeral',
        observedAtMs: 1_010,
      });

      // 200 streaming deltas + 20 periodic ephemeral updates during a streaming turn.
      for (let i = 0; i < 200; i += 1) {
        accumulated += `token_${i} with   spaces\n`;
        store.observe({
          text: accumulated,
          provider: 'claude',
          localId: 'seg-1',
          sidechainId: null,
          source: 'streaming',
          observedAtMs: 1_020 + i,
        });
        if ((i + 1) % 10 === 0) {
          store.observe({
            text: accumulated,
            provider: 'claude',
            localId: 'seg-1',
            sidechainId: null,
            source: 'ephemeral',
            observedAtMs: 1_020 + i,
          });
        }
      }

      // Whitespace-only late observation must never overwrite the active text snapshot.
      store.observe({
        text: '   \n\t   ',
        provider: 'claude',
        localId: 'seg-1',
        sidechainId: null,
        source: 'committed',
        observedAtMs: 2_000,
      });

      // Cost contract: zero full-string regex normalizations during the 221 observe() calls!
      expect(replaceSpy.mock.calls.length).toBe(0);

      // Materialized lazily on first read and cached on subsequent reads.
      const first = store.getCurrentTurnSnapshot();
      const second = store.getCurrentTurnSnapshot();
      expect(first).not.toBeNull();
      expect(first?.source).toBe('ephemeral');
      expect(first?.normalizedText.startsWith('Hello token_0 with spaces token_1')).toBe(true);
      expect(first?.normalizedText.length).toBeLessThanOrEqual(500);
      expect(second).toBe(first);
      expect(replaceSpy.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      replaceSpy.mockRestore();
    }
  });

  it('avoids frozen activeCalls() snapshot churn across 200 text chunks, 100 thinking chunks, and 20 tool calls', () => {
    const emitted: AgentMessage[] = [];
    const transport: TransportHandler = {
      agentName: 'test',
      getInitTimeout: () => 1_000,
      getToolPatterns: () => [],
    };
    const base = createLegacyHandlerContextFixture({
      transport,
      emit: (msg) => emitted.push(msg),
      toolCallCountSincePrompt: 1,
    });
    const ctx = {
      ...base,
      setIdleTimeout: () => {},
      clearIdleTimeout: () => {},
    };

    const activeCallsSpy = vi.spyOn(ctx.toolCalls, 'activeCalls');
    try {
      // Simulate 5 concurrent active tool calls + 15 sequential tool calls (60 tool updates).
      for (let t = 0; t < 20; t += 1) {
        ctx.toolCalls.handleRawUpdate({
          sessionUpdate: 'tool_call',
          toolCallId: `call-${t}`,
          kind: 'read',
          title: `Read file ${t}`,
          status: 'in_progress',
          rawInput: { path: `file_${t}.ts` },
        });
        if (t >= 5) {
          ctx.toolCalls.handleRawUpdate({
            sessionUpdate: 'tool_call_update',
            toolCallId: `call-${t - 5}`,
            status: 'completed',
            rawOutput: { ok: true },
          });
        }
      }

      // 200 plain-text chunks + 100 thinking chunks while 5 tool calls remain active.
      for (let i = 0; i < 200; i += 1) {
        const res = handleAgentMessageChunk({ content: { type: 'text', text: `chunk-${i} ` } }, ctx);
        expect(res.handled).toBe(true);
      }
      for (let i = 0; i < 100; i += 1) {
        const res = handleAgentThoughtChunk({ content: { type: 'text', text: `thought-${i}` } }, ctx);
        expect(res.handled).toBe(true);
      }

      // Cost contract:
      // - handleRawUpdate (35 updates) + 200 text chunks must NEVER call activeCalls() (0 frozen snapshot arrays)
      // - 100 thinking chunks call activeCalls() at most once per chunk (100 total, not 300; or 0 if debug off)
      expect(activeCallsSpy.mock.calls.length).toBeLessThanOrEqual(100);
      expect(emitted.filter((m) => m.type === 'model-output')).toHaveLength(200);
      expect(emitted.filter((m) => m.type === 'event' && m.name === 'thinking')).toHaveLength(100);
    } finally {
      activeCallsSpy.mockRestore();
    }
  });
});
