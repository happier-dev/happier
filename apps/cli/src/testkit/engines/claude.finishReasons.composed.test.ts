import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { withClaudeEngine } from './claude';
import { openSession, startRun, withRuntimeObserver } from './host';

describe.each([['Session', openSession], ['background Run', startRun]] as const)('Claude Code completion in a %s', (surface, start) => {
  // SDK 0.3.337 SDKModelRefusalFallbackMessage, as replayed in the evening audit.
  it('continues after the refusal fallback without treating the notice as an answer', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    const withdrawnId = randomUUID();
    const notice = 'Opus could not answer this request. Switched to Sonnet 5.5.';
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.say('Earlier retained answer.');
      await engine.vendor.replay!([
        {
          type: 'assistant', uuid: withdrawnId, session_id: '$conversation', parent_tool_use_id: null,
          message: { id: '$id', type: 'message', role: 'assistant', model: 'claude-opus-5-5',
            content: [{ type: 'text', text: 'Withdrawn half answer' }] },
        },
        {
          type: 'system', subtype: 'model_refusal_fallback', uuid: '$id', session_id: '$conversation',
          trigger: 'refusal', direction: 'retry', scope: 'session', original_model: 'claude-opus-5-5',
          fallback_model: 'claude-sonnet-5-5', request_id: withdrawnId,
          retracted_message_uuids: [withdrawnId], content: notice,
        },
      ]);
      await engine.vendor.say('Answer of Sonnet');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => {
        expect(conversation.shown()).toContain('Answer of Sonnet');
        if (surface === 'Session') expect(conversation.shown()).toContain(notice);
      });
      if ('readRun' in conversation) {
        const result = conversation.readRun()?.inputTurns?.last?.result;
        expect(result).toEqual({ kind: 'text', value: 'Earlier retained answer.\n\nAnswer of Sonnet' });
      }
    } finally { await conversation.dispose(); }
  }));

  // Claude Code 2.1.358 stream-json with a local Anthropic API stand-in. The CLI
  // writes a synthetic error row followed by a result with subtype "success".
  it('shows the reason for a model refusal and submits only once', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    const message = "API Error: Sonnet 4.5 can't help with this. Start a new session to continue.";
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.replay!([
        {
          type: 'assistant', error: 'invalid_request', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
          message: { id: '$id', type: 'message', role: 'assistant', model: '<synthetic>', stop_reason: 'refusal',
            content: [{ type: 'text', text: message }] },
        },
        {
          type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success', is_error: true,
          api_error_status: null, stop_reason: 'refusal', terminal_reason: 'api_error', result: message,
        },
      ]);
      expect(await conversation.outcome()).toMatchObject({ status: 'failed' });
      await vi.waitFor(() => expect(conversation.shown()).toContain(message), { timeout: 15_000 });
      expect(engine.vendor.prompts).toHaveLength(1);
    } finally { await conversation.dispose(); }
  }));

  it('shows that the model returned no answer when the result completed empty', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.replay!([{
        type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success', is_error: false,
        api_error_status: null, stop_reason: 'end_turn', terminal_reason: 'completed', result: '',
      }]);
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      const notice = 'Claude finished without returning an answer.';
      if (surface === 'Session') await vi.waitFor(() => expect(conversation.shown()).toContain(notice), { timeout: 15_000 });
      // A Run's text is its result; whoever reads it must not take our sentence for the Agent's answer.
      else expect(conversation.shown()).not.toContain(notice);
      expect(engine.vendor.prompts).toHaveLength(1);
    } finally { await conversation.dispose(); }
  }));

  it('shows a prompt hook rejection once', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    const reason = 'Blocked by policy.';
    const notice = `UserPromptSubmit operation blocked by hook:\n${reason}`;
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.replay!([
        {
          type: 'system', subtype: 'informational', level: 'warning', content: notice,
          prevent_continuation: true, prompt_submit_outcome: { kind: 'blocked_by_hook', prompt_kept: false, reason },
          prompt_hook_notice: {
            kind: 'blocked', event: 'UserPromptSubmit', reason_at: notice.indexOf(reason),
            reason_end: notice.length, prompt_at: notice.length, content_length: notice.length,
          },
          uuid: '$id', session_id: '$conversation',
        },
        {
          type: 'result', subtype: 'success', is_error: false, num_turns: 0, stop_reason: null,
          result: notice, prompt_ending: { kind: 'blocked_by_hook' }, uuid: '$id', session_id: '$conversation',
        },
      ]);
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      if ('readRun' in conversation) {
        expect(conversation.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: notice });
      } else {
        await vi.waitFor(() => expect(conversation.readAppTranscriptSources().rows
          .filter(row => JSON.stringify(row.content).includes(reason))).toHaveLength(1));
      }
    } finally { await conversation.dispose(); }
  }));

  // SDK 0.3.337 SDKStatusMessage.compact_result and compact_error.
  it('reports why automatic compaction failed and completes the answer', () => withClaudeEngine(async engine => {
    const observedCompactions: unknown[] = [];
    const conversation = await start(withRuntimeObserver(engine, event => {
      if (event.kind === 'context-compaction') observedCompactions.push(event);
    }), 'First message');
    const reason = 'Conversation too long to compact';
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.replay!([
        { type: 'system', subtype: 'status', status: 'compacting', uuid: '$id', session_id: '$conversation' },
        { type: 'system', subtype: 'status', status: null, compact_result: 'failed',
          compact_error: reason, uuid: '$id', session_id: '$conversation' },
      ]);
      await engine.vendor.say('Going on');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => expect(conversation.shown()).toContain('Going on'), { timeout: 15_000 });
      expect(observedCompactions).toContainEqual(expect.objectContaining({
        phase: 'failed', trigger: 'automatic', diagnostic: expect.objectContaining({ message: reason }),
      }));
      if (surface === 'Session') await vi.waitFor(() => expect(conversation.readAppTranscriptSources().rows).toContainEqual(
        expect.objectContaining({ role: 'event', content: { type: 'message', message: reason } }),
      ));
    } finally { await conversation.dispose(); }
  }));

  // Recorded Claude Code 2.1.358 stream-json for /compact in an empty conversation.
  it('shows why manual compaction failed', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    const reason = 'Error: No messages to compact';
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.say('Hello');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await conversation.send('/compact');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      await engine.vendor.replay!([
        {
          type: 'assistant', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
          local_command_source: `<local-command-stderr>${reason}</local-command-stderr>`,
          message: { id: '$id', type: 'message', role: 'assistant', model: '<synthetic>', stop_reason: 'end_turn',
            content: [{ type: 'text', text: reason }] },
        },
        {
          type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success', is_error: false,
          duration_api_ms: 0, num_turns: 0, stop_reason: null, result: reason,
        },
      ]);
      if (surface === 'Session') await vi.waitFor(() => expect(conversation.readAppTranscriptSources().rows).toContainEqual(
        expect.objectContaining({ role: 'event', content: { type: 'message', message: reason } }),
      ));
      else await vi.waitFor(() => expect(conversation.shown()).toContain(reason), { timeout: 15_000 });
    } finally { await conversation.dispose(); }
  }));
});
