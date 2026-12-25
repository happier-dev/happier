import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createEventsFixture, createPluginContextFixture, createTerminalHostFixture } from '../../engine.testkit.js';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../nativeRuntime.js';
import { createClaudeUnifiedTerminalTurnOperations } from './turnOperations.js';

describe('Claude native rekey lifecycle', () => {
  it('keeps the host alive across clear and accepts the next turn under the new native identity', async () => {
    const terminal = createTerminalHostFixture();
    const ctx = createPluginContextFixture(terminal.service, createEventsFixture().service);
    // Native transcript files and terminal processes are the external boundaries.
    vi.mocked(ctx.agentRuntime.transcripts.fileFollow.follow).mockResolvedValue({
      id: 'rekey-follow', drainNow: async () => {}, close: async () => {},
    });
    const operations = createClaudeUnifiedTerminalTurnOperations({
      ctx, directory: '/tmp/claude-project', happierSessionId: 'rekey-session',
      hostPreference: 'zellij', launchEnv: {}, permissionMode: 'default',
    });
    const session = createClaudeNativeSessionRuntimeFromOperations(operations, {
      kind: 'create', sessionId: 'rekey-session', cwd: '/tmp/claude-project',
    }, { session: { services: {
      activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
    } } } as unknown as AgentSessionRuntimeContext);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    try {
      await operations.startProviderSession();
      const hook = vi.mocked(ctx.agentRuntime.sessionHooks.startServer).mock.calls[0]?.[0].onSessionHook;
      if (!hook || !session.observeSourceTranscript) throw new Error('Native hooks/transcript were not bound');
      await hook('native-a', { hook_event_name: 'SessionStart', session_id: 'native-a',
        transcript_path: '/tmp/native-a.jsonl', source: 'startup' });
      await hook('native-a', { hook_event_name: 'SessionEnd', session_id: 'native-a', reason: 'clear' });
      await hook('native-b', { hook_event_name: 'SessionStart', session_id: 'native-b',
        transcript_path: '/tmp/native-b.jsonl', source: 'clear' });
      expect(events.filter(event => event.kind === 'turn-failed')).toEqual([]);

      await expect(session.send({ inputIds: ['after-clear'], input: { text: 'Reply B' },
        delivery: { kind: 'newTurn', turnId: 'after-clear-turn' } })).resolves.toEqual({ status: 'admitted' });
      await hook('native-b', { hook_event_name: 'UserPromptSubmit', session_id: 'native-b', prompt: 'Reply B' });
      await session.observeSourceTranscript({ providerSessionId: 'native-b', sourceId: 'native-b-answer', row: {
        type: 'assistant', uuid: 'native-b-answer', sessionId: 'native-b', session_id: 'native-a',
        message: { role: 'assistant', content: [{ type: 'text', text: 'B' }], stop_reason: 'end_turn' },
      } });
      await hook('native-b', { hook_event_name: 'Stop', session_id: 'native-b' });
      expect(events.filter(event => event.kind === 'turn-failed')).toEqual([]);
      expect(events.filter(event => event.kind === 'turn-complete')).toEqual([
        expect.objectContaining({ turnId: 'after-clear-turn' }),
      ]);
    } finally {
      await session.dispose();
    }
  });

  it('observes usage only for new replies when a person branches the running conversation', async () => {
    const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
    const reply = (id: string, sessionId: string, copy = false) => ({
      type: 'assistant', uuid: `row-${id}`, sessionId, session_id: 'native-a', timestamp: '2026-01-02T00:00:00.000Z',
      ...(copy ? { forkedFrom: { sessionId: 'native-a', messageUuid: `row-${id}` } } : {}),
      message: { id, role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: id }], stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
    });
    // Claude's log files are the external boundary: the branch starts with a copy of the conversation it came from.
    const logs: Record<string, object[]> = {
      '/tmp/native-a.jsonl': [reply('first', 'native-a')],
      '/tmp/native-b.jsonl': [reply('first', 'native-b', true)],
    };
    let answerInBranch!: () => Promise<void>;
    vi.mocked(ctx.agentRuntime.transcripts.fileFollow.follow).mockImplementation(async input => {
      const deliver = async (row: object) => { await input.onLine({ line: JSON.stringify(row) } as Parameters<typeof input.onLine>[0]); };
      for (const row of logs[input.path] ?? []) await deliver(row);
      answerInBranch = () => deliver(reply('second', 'native-b'));
      return { id: `follow-${input.path}`, drainNow: async () => {}, close: async () => {} };
    });
    const operations = createClaudeUnifiedTerminalTurnOperations({
      ctx, directory: '/tmp/claude-project', happierSessionId: 'branch-session',
      hostPreference: 'zellij', launchEnv: {}, permissionMode: 'default',
    });
    const session = createClaudeNativeSessionRuntimeFromOperations(operations, {
      kind: 'create', sessionId: 'branch-session', cwd: '/tmp/claude-project',
    }, { session: { services: {
      activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
    } } } as unknown as AgentSessionRuntimeContext);
    const usage: unknown[] = [];
    session.watch(event => {
      if (event.kind === 'usage-observed' && event.accounting?.inferenceId) usage.push([event.accounting.nativeSessionId, event.accounting.inferenceId]);
    });
    try {
      await operations.startProviderSession();
      const hook = vi.mocked(ctx.agentRuntime.sessionHooks.startServer).mock.calls[0]?.[0].onSessionHook;
      if (!hook) throw new Error('Native hooks were not bound');
      await hook('native-a', { hook_event_name: 'SessionStart', session_id: 'native-a', transcript_path: '/tmp/native-a.jsonl', source: 'startup' });
      await hook('native-b', { hook_event_name: 'SessionStart', session_id: 'native-b', transcript_path: '/tmp/native-b.jsonl', source: 'fork' });
      await answerInBranch();
      expect(usage).toEqual([['native-a', 'first'], ['native-b', 'second']]);
      // When Claude moves the log to another folder, it is read from its start. The Home knows the branch's own reply, but not the copy.
      logs['/tmp/moved/native-b.jsonl'] = [reply('first', 'native-b', true), reply('second', 'native-b')];
      await hook('native-b', { hook_event_name: 'UserPromptSubmit', session_id: 'native-b', transcript_path: '/tmp/moved/native-b.jsonl' });
      expect(usage.slice(2)).toEqual([['native-b', 'second']]);
    } finally {
      await session.dispose();
    }
  });
});
