import { expect, it, vi } from 'vitest';

import { withGrokEngine } from './acp';
import { openSession } from './host';

it('shows Grok background replies independently of foreground answers in the Session', () => withGrokEngine(async engine => {
  const conversation = await openSession(engine, 'Start background work');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const chunk = (promptId: string, text: string, sessionId = '$conversation') => ({ method: 'session/update', params: {
      sessionId, _meta: { promptId, turnStartMs: 1 },
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    } });
    // Recorded Grok ACP frames: the original RPC ends ahead of the task-completed reply.
    await engine.vendor.replay!([
      chunk('prompt:p1:original', 'Work started'),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
      chunk('task-completed-2', 'Background '),
      chunk('task-completed-2', 'work finished'),
    ]);
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => {
      expect(conversation.shown().includes('Background work finished')).toBe(true);
    }, { timeout: 5_000 });
    await conversation.send('Next question');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
    await engine.vendor.replay!([
      chunk('prompt:p2:next', 'The next '),
      chunk('task-completed-3', 'Another task finished'),
      chunk('task-completed-4', 'Foreign conversation text', 'another-conversation'),
      chunk('prompt:p2:next', 'answer'),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
    ]);
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => {
      expect(conversation.shown().includes('The next answer')).toBe(true);
      expect(conversation.shown().includes('Another task finished')).toBe(true);
    }, { timeout: 5_000 });
    expect(conversation.shown()).not.toContain('Foreign conversation text');
  } finally { await conversation.dispose(); }
}));
