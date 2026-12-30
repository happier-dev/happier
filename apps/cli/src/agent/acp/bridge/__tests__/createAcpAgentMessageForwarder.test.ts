import { describe, expect, it, vi } from 'vitest';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import { createAcpAgentMessageForwarder } from '../createAcpAgentMessageForwarder';

describe('createAcpAgentMessageForwarder', () => {
  it.each(['stopped', 'error'] as const)('settles a turn-scoped helper with only a launch acknowledgement on %s', status => {
    const sent: ACPMessageData[] = [];
    const forwarder = createAcpAgentMessageForwarder({
      sendAcp: (_provider, body) => { sent.push(body); },
      provider: 'qwen',
      sidechainId: 'run',
      makeId: () => 'row',
    });
    const callId = 'helper';
    forwarder.forward({ type: 'tool-call', callId, toolName: 'SubAgent', args: {} });
    forwarder.forward({ type: 'tool-result', callId, result: { status: 'async_launched' } });
    forwarder.forward({ type: 'status', status });

    expect(sent[2]).toMatchObject({
      type: 'tool-result', callId: 'sc:run:helper', sidechainId: 'run', isError: true,
      output: { status: status === 'error' ? 'failed' : 'cancelled' },
    });
  });

  it('settles an acknowledged helper when a kept Run retires, and accepts a later result', () => {
    const sent: ACPMessageData[] = [];
    let id = 0;
    const forwarder = createAcpAgentMessageForwarder({
      sendAcp: (_provider, body) => { sent.push(body); },
      provider: 'opencode',
      sidechainId: 'run',
      makeId: () => String(++id),
      keepSessionScopedCallsOnTurnEnd: true,
    });
    const callId = 'helper';
    const acknowledgement = { status: 'async_launched', agentId: 'helper-session' };
    forwarder.forward({ type: 'tool-call', callId, toolName: 'task', args: {}, sessionScoped: true });
    forwarder.forward({ type: 'tool-result', callId, result: acknowledgement, sessionScoped: true });
    forwarder.forward({ type: 'status', status: 'stopped' });
    expect(sent[1]).toMatchObject({ type: 'tool-result', output: acknowledgement });
    expect(sent).toHaveLength(2);

    forwarder.settleUnansweredTools('cancelled');
    forwarder.forward({ type: 'tool-result', callId, result: acknowledgement, sessionScoped: true });
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatchObject({
      type: 'tool-result', callId: 'sc:run:helper', sidechainId: 'run', isError: true,
      output: { status: 'cancelled' },
    });

    const result = { status: 'completed', answer: 'Found it' };
    forwarder.forward({ type: 'tool-result', callId, result, sessionScoped: true });
    expect(sent[3]).toMatchObject({ type: 'tool-result', callId: 'sc:run:helper', output: result });
  });

  it('settles a session-scoped helper when the one-time turn ends', () => {
    const sent: ACPMessageData[] = [];
    const forwarder = createAcpAgentMessageForwarder({
      sendAcp: (_provider, body) => { sent.push(body); },
      provider: 'codex',
      sidechainId: 'run',
      makeId: () => 'row',
    });
    forwarder.forward({ type: 'tool-call', callId: 'helper', toolName: 'SubAgent', args: {}, sessionScoped: true });
    forwarder.forward({ type: 'status', status: 'stopped' });
    expect(sent[1]).toMatchObject({
      type: 'tool-result', callId: 'sc:run:helper', sidechainId: 'run', output: { status: 'cancelled' },
    });
  });

  it.each([{ textDelta: 'Reviewing slice 1/2: authentication\n' }, { text: 'Reviewed slice 1/2: authentication\n' }])(
    'preserves native review progress as sidechain thinking (%j)', payload => {
      const sent: ACPMessageData[] = [];
      const forwarder = createAcpAgentMessageForwarder({
        sendAcp: (_provider, body) => { sent.push(body); },
        provider: 'clawpatch', sidechainId: 'review-run', makeId: () => 'progress',
      });
      forwarder.forward({ type: 'event', name: 'thinking', payload });
      forwarder.forward({ type: 'event', name: 'available_commands_update', payload: { text: 'not progress' } });
      forwarder.forward({ type: 'model-output', textDelta: '{"findings":[]}' });
      expect(sent).toEqual([{ type: 'thinking', text: 'textDelta' in payload ? payload.textDelta : payload.text,
        sidechainId: 'review-run' }]);
    },
  );

  it('does not forward event messages', () => {
    const sendAcp = vi.fn();
    const forwarder = createAcpAgentMessageForwarder({
      sendAcp,
      provider: 'claude' as any,
      makeId: () => 'id_1',
    });

    forwarder.forward({ type: 'event', name: 'available_commands_update', payload: {} } as any);

    expect(sendAcp).toHaveBeenCalledTimes(0);
  });

  it('preserves explicit zero usage dimensions and provider cost provenance', () => {
    const sent: ACPMessageData[] = [];
    const forwarder = createAcpAgentMessageForwarder({
      sendAcp: vi.fn((_provider: unknown, body: ACPMessageData) => { sent.push(body); }),
      provider: 'grok' as any,
      makeId: () => 'usage-1',
    });

    forwarder.forward({
      type: 'token-count',
      source: 'provider_result',
      scope: 'turn_delta',
      tokens: { total: 8, input: 8, output: 0 },
      cost: {
        total: 0,
        reportedUsd: 0,
        costSource: 'provider_reported',
        currency: 'USD',
      },
    } as any);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'token_count',
      tokens: { total: 8, input: 8, output: 0 },
      cost: {
        reportedUsd: 0,
        costSource: 'provider_reported',
        currency: 'USD',
      },
    });
  });

  it('namespaces tool-call ids into a sidechain', () => {
    const sent: ACPMessageData[] = [];
    const sendAcp = vi.fn((_provider: any, body: ACPMessageData) => {
      sent.push(body);
    });

    const forwarder = createAcpAgentMessageForwarder({
      sendAcp,
      provider: 'claude' as any,
      sidechainId: 'call_parent_1',
      makeId: () => 'id_1',
    });

    forwarder.forward({ type: 'tool-call', callId: 'tool_1', toolName: 'read_file', args: { path: 'x' } } as any);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'tool-call',
      callId: 'sc:call_parent_1:tool_1',
      name: 'read_file',
      sidechainId: 'call_parent_1',
    });
  });

  it('emits one synthetic terminal tool-call and reuses its callId', () => {
    const sent: ACPMessageData[] = [];
    const sendAcp = vi.fn((_provider: any, body: ACPMessageData) => {
      sent.push(body);
    });

    const ids = ['id_1', 'id_2', 'id_3'];
    const forwarder = createAcpAgentMessageForwarder({
      sendAcp,
      provider: 'claude' as any,
      sidechainId: 'call_parent_1',
      makeId: () => ids.shift() ?? 'id_x',
    });

    forwarder.forward({ type: 'terminal-output', data: 'hello' } as any);
    forwarder.forward({ type: 'terminal-output', data: 'world' } as any);

    // tool-call + 2 terminal-output messages
    expect(sent).toHaveLength(3);
    expect(sent[0]).toMatchObject({
      type: 'tool-call',
      name: 'terminal-output',
      callId: 'sc:call_parent_1:happier:terminal-output',
      sidechainId: 'call_parent_1',
    });

    expect(sent[1]).toMatchObject({
      type: 'terminal-output',
      data: 'hello',
      callId: 'sc:call_parent_1:happier:terminal-output',
      sidechainId: 'call_parent_1',
    });

    expect(sent[2]).toMatchObject({
      type: 'terminal-output',
      data: 'world',
      callId: 'sc:call_parent_1:happier:terminal-output',
      sidechainId: 'call_parent_1',
    });
  });

  it('forwards tool-result isError when provided', () => {
    const sent: ACPMessageData[] = [];
    const sendAcp = vi.fn((_provider: any, body: ACPMessageData) => {
      sent.push(body);
    });

    const forwarder = createAcpAgentMessageForwarder({
      sendAcp,
      provider: 'claude' as any,
      makeId: () => 'id_1',
    });

    forwarder.forward({ type: 'tool-result', callId: 'tool_1', toolName: 'read', result: { ok: false }, isError: true } as any);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'tool-result',
      callId: 'tool_1',
      isError: true,
    });
  });

  it('uses accumulator local ids for stable call and result revisions', () => {
    const sent: Array<{ body: ACPMessageData; opts: unknown }> = [];
    const sendAcp = vi.fn((_provider: any, body: ACPMessageData, opts?: unknown) => {
      sent.push({ body, opts });
    });
    const forwarder = createAcpAgentMessageForwarder({
      sendAcp,
      provider: 'opencode' as any,
      makeId: () => 'random-id-must-not-own-revision',
    });

    forwarder.forward({
      type: 'tool-call',
      callId: 'exact-call',
      localId: 'acp-tool-call-v1:stable',
      toolName: 'read',
      args: { path: 'a.ts' },
    } as any);
    forwarder.forward({
      type: 'tool-call',
      callId: 'exact-call',
      localId: 'acp-tool-call-v1:stable',
      toolName: 'read',
      args: { path: 'a.ts', line: 2 },
    } as any);
    forwarder.forward({
      type: 'tool-result',
      callId: 'exact-call',
      localId: 'acp-tool-result-v1:stable',
      toolName: 'read',
      result: { text: 'newest' },
    } as any);

    expect(sent.map(({ body }) => (body as { id?: string }).id)).toEqual([
      'acp-tool-call-v1:stable',
      'acp-tool-call-v1:stable',
      'acp-tool-result-v1:stable',
    ]);
    expect(sent.map(({ opts }) => opts)).toEqual([
      { localId: 'acp-tool-call-v1:stable' },
      { localId: 'acp-tool-call-v1:stable' },
      { localId: 'acp-tool-result-v1:stable' },
    ]);
  });

  it('converts think tool calls into ACP thinking messages (suppressing tool-call + tool-result)', () => {
    const sent: ACPMessageData[] = [];
    const sendAcp = vi.fn((_provider: any, body: ACPMessageData) => {
      sent.push(body);
    });

    const forwarder = createAcpAgentMessageForwarder({
      sendAcp,
      provider: 'opencode' as any,
      makeId: () => 'id_1',
    });

    forwarder.forward({ type: 'tool-call', callId: 't1', toolName: 'think', args: { thinking: 'Hello world' } } as any);
    forwarder.forward({ type: 'tool-result', callId: 't1', toolName: 'think', result: { ok: true } } as any);

    expect(sent).toEqual([{ type: 'thinking', text: 'Hello world' }]);
  });
});
