import { describe, expect, it } from 'vitest';

import type { AgentMessage } from '@/agent/core';
import { defaultTransport } from '@/agent/transport';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import { handleToolCall, handleToolCallUpdate } from '@/agent/acp/sessionUpdateHandlers';
import type { HandlerContext } from '@/agent/acp/updates/types';
import { createAcpToolCallLifecycle } from '@/agent/acp/updates/toolCalls/createAcpToolCallLifecycle';

import { createAcpAgentMessageForwarder } from '../createAcpAgentMessageForwarder';

function createContext(emit: (message: AgentMessage) => void): HandlerContext {
  const toolCalls = createAcpToolCallLifecycle({
    transport: defaultTransport,
    emit,
    getToolNameContext: () => ({ recentPromptHadChangeTitle: false, toolCallCountSincePrompt: 0 }),
  });
  return {
    transport: defaultTransport,
    toolCalls,
    idleTimeout: null,
    toolCallCountSincePrompt: 0,
    emit,
    emitIdleStatus: () => undefined,
    clearIdleTimeout: () => undefined,
    setIdleTimeout: () => undefined,
  };
}

describe('ACP update lifecycle → stable transcript revision integration', () => {
  it('retains omitted snapshot fields, upgrades semantic identity, and uses one durable call localId', () => {
    const sent: Array<{ body: ACPMessageData; localId?: string }> = [];
    const forwarder = createAcpAgentMessageForwarder({
      provider: 'cursor',
      makeId: () => 'random-id',
      sendAcp: (_provider, body, options) => sent.push({ body, localId: options?.localId }),
    });
    const ctx = createContext(forwarder.forward);

    handleToolCall({
      sessionUpdate: 'tool_call',
      toolCallId: 'edit-1',
      title: 'Edit a.ts',
      kind: 'other',
      status: 'pending',
      rawInput: { path: 'a.ts' },
    }, ctx);
    handleToolCallUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'edit-1',
      kind: 'edit',
      status: 'in_progress',
      rawInput: { diff: '@@ -1 +1 @@' },
    }, ctx);
    handleToolCallUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'edit-1',
      status: 'completed',
      rawOutput: { ok: true },
    }, ctx);

    const callWrites = sent.filter((entry) => entry.body.type === 'tool-call');
    const resultWrites = sent.filter((entry) => entry.body.type === 'tool-result');
    expect(new Set(callWrites.map((entry) => entry.localId))).toHaveLength(1);
    expect(resultWrites).toHaveLength(1);
    const enriched = callWrites.at(-1)?.body;
    expect(enriched).toMatchObject({
      type: 'tool-call',
      name: 'edit',
      input: {
        diff: '@@ -1 +1 @@',
        _acp: { title: 'Edit a.ts', kind: 'edit' },
      },
    });
  });

  it('publishes a truthful synthetic result when a completed call has no provider output', () => {
    const sent: Array<{ body: ACPMessageData; localId?: string }> = [];
    const forwarder = createAcpAgentMessageForwarder({
      provider: 'cursor',
      makeId: () => 'random-id',
      sendAcp: (_provider, body, options) => sent.push({ body, localId: options?.localId }),
    });
    const ctx = createContext(forwarder.forward);

    handleToolCallUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'result-less-plan',
      title: 'Create plan',
      kind: 'other',
      status: 'completed',
    }, ctx);

    expect(sent.map((entry) => entry.body.type)).toEqual(['tool-call', 'tool-result']);
    expect(sent.at(-1)?.body).toMatchObject({
      type: 'tool-result',
      callId: 'result-less-plan',
      output: { status: 'completed' },
      isError: false,
    });
  });

  function createTerminalContext() {
    const sent: ACPMessageData[] = [];
    const forwarder = createAcpAgentMessageForwarder({
      provider: 'cursor',
      makeId: () => 'random-id',
      sendAcp: (_provider, body) => sent.push(body),
    });
    return { ctx: createContext(forwarder.forward), sent };
  }

  it.each([
    { finalData: 'last', stdout: 'first last' },
    { finalData: 'first last', stdout: 'first last' },
    { finalData: undefined, stdout: 'first ' },
  ])('keeps streamed output when completion carries $finalData', ({ finalData, stdout }) => {
    const { ctx, sent } = createTerminalContext();
    const update = { sessionUpdate: 'tool_call_update', toolCallId: 'terminal-only-exec', kind: 'execute' };
    handleToolCallUpdate({
      ...update,
      status: 'in_progress',
      meta: { terminal_output: { data: 'first ' } },
    }, ctx);

    expect(sent).toMatchObject([
      { type: 'tool-call' },
      { type: 'tool-result', output: { stdoutChunk: 'first ', _stream: true, _terminal: true } },
    ]);

    handleToolCallUpdate({
      ...update,
      status: 'completed',
      ...(finalData === undefined ? {} : { meta: { terminal_output: { data: finalData } } }),
    }, ctx);

    const result = sent.at(-1);
    expect(result).toMatchObject({ type: 'tool-result', output: { stdout, _terminal: true } });
    expect(result).not.toHaveProperty('output.stdoutChunk');
    expect(result).not.toHaveProperty('output._stream');
  });

  it('publishes a completed terminal-only update once as final stdout', () => {
    const { ctx, sent } = createTerminalContext();
    const completion = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'terminal-complete-exec',
      kind: 'execute',
      status: 'completed',
      meta: { terminal_output: { data: 'final chunk' } },
    };
    handleToolCallUpdate(completion, ctx);
    handleToolCallUpdate(completion, ctx);

    expect(sent).toMatchObject([
      { type: 'tool-call' },
      { type: 'tool-result', callId: completion.toolCallId, output: { stdout: 'final chunk', _terminal: true } },
    ]);
    expect(sent[1]).not.toMatchObject({ isError: true });
    expect(sent[1]).not.toHaveProperty('output.stdoutChunk');
    expect(sent[1]).not.toHaveProperty('output._stream');
  });

  it.each(['same update', 'earlier update'])('prefers explicit stdout from the %s over terminal metadata', (source) => {
    const { ctx, sent } = createTerminalContext();
    const update = { sessionUpdate: 'tool_call_update', toolCallId: 'explicit-exec', kind: 'execute' };
    const rawOutput = { stdout: 'explicit' };
    if (source === 'earlier update') handleToolCallUpdate({ ...update, status: 'in_progress', rawOutput }, ctx);
    handleToolCallUpdate({
      ...update,
      status: 'completed',
      ...(source === 'same update' ? { rawOutput } : {}),
      meta: { terminal_output: { data: 'metadata' } },
    }, ctx);

    expect(sent.at(-1)).toMatchObject({ type: 'tool-result', output: rawOutput });
  });

  it.each(['failed', 'cancelled'])('keeps the earlier explicit error when a call ends as %s', (status) => {
    const { ctx, sent } = createTerminalContext();
    const update = { sessionUpdate: 'tool_call_update', toolCallId: 'failed-exec', kind: 'execute' };
    handleToolCallUpdate({ ...update, status: 'in_progress', rawOutput: { error: 'permission denied' } }, ctx);
    handleToolCallUpdate({ ...update, status, meta: { terminal_output: { data: 'last' } } }, ctx);

    expect(sent.at(-1)).toMatchObject({ type: 'tool-result', isError: true, output: { error: 'permission denied', status } });
  });

  it.each([
    { prior: {}, final: { content: [] } },
    { prior: { content: null }, final: {} },
  ])('falls back to terminal text with empty content in $prior or $final', ({ prior, final }) => {
    const { ctx, sent } = createTerminalContext();
    const update = { sessionUpdate: 'tool_call_update', toolCallId: 'empty-content', kind: 'execute' };
    handleToolCallUpdate({ ...update, status: 'in_progress', ...prior }, ctx);
    handleToolCallUpdate({ ...update, status: 'completed', ...final, meta: { terminal_output: { data: 'last' } } }, ctx);

    expect(sent.at(-1)).toMatchObject({ type: 'tool-result', output: { stdout: 'last' } });
  });

  it('keeps streamed history out of call revisions without dropping repeated deltas', () => {
    const { ctx, sent } = createTerminalContext();
    const update = { sessionUpdate: 'tool_call_update', toolCallId: 'repeated', kind: 'execute' };
    for (const data of ['😀', 'ha', 'ha']) {
      handleToolCallUpdate({ ...update, status: 'in_progress', meta: { terminal_output: { data } } }, ctx);
    }
    expect(JSON.stringify(ctx.toolCalls.get(update.toolCallId)?.snapshot)).not.toContain('😀');
    expect(sent.filter((body) => body.type === 'tool-result')).toMatchObject([
      { output: { stdoutChunk: '😀', _streamOffset: 0 } },
      { output: { stdoutChunk: 'ha', _streamOffset: 2 } },
      { output: { stdoutChunk: 'ha', _streamOffset: 4 } },
    ]);
    handleToolCallUpdate({ ...update, status: 'completed' }, ctx);
    expect(sent.at(-1)).toMatchObject({ type: 'tool-result', output: { stdout: '😀haha' } });
  });

  it('preserves exact opaque call ids instead of collapsing whitespace-distinct identities', () => {
    const sent: Array<{ body: ACPMessageData; localId?: string }> = [];
    const forwarder = createAcpAgentMessageForwarder({
      provider: 'cursor',
      makeId: () => 'random-id',
      sendAcp: (_provider, body, options) => sent.push({ body, localId: options?.localId }),
    });
    const ctx = createContext(forwarder.forward);

    for (const toolCallId of [' opaque\ncall ', 'opaque\ncall']) {
      handleToolCall({
        sessionUpdate: 'tool_call',
        toolCallId,
        kind: 'read',
        status: 'in_progress',
      }, ctx);
    }

    const calls = sent.filter((entry) => entry.body.type === 'tool-call');
    expect(calls.map((entry) => entry.body.type === 'tool-call' ? entry.body.callId : null))
      .toEqual([' opaque\ncall ', 'opaque\ncall']);
    expect(new Set(calls.map((entry) => entry.localId))).toHaveLength(2);
  });
});
