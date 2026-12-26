import { expect, it, vi } from 'vitest';
import { withCursorEngine, withQuietCursorEngine, withCopilotEngine, withGrokEngine, withDroidEngine } from './acp';
import { describeEngine } from './engineContract';
import { openSession } from './host';

describeEngine('Cursor', withCursorEngine, undefined, withQuietCursorEngine);
describeEngine('Copilot', withCopilotEngine);
describeEngine('Grok', withGrokEngine);
describeEngine('Droid', withDroidEngine);

it('shows why a Grok hook blocked a message', () => withGrokEngine(async engine => {
  const conversation = await openSession(engine, 'BLOCKME');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    // A real recording with per-session and per-prompt ids replaced.
    const cancellation = { cancellationCategory: 'HookDenied', cancellationContext: {
      reason: 'QA policy: BLOCKME prompts are not allowed', hook_name: 'project/qa-block:user_prompt_submit[0].hooks[0]',
    } };
    await engine.vendor.replay!([
      { method: '_x.ai/session_notification', params: { sessionId: '$conversation', update: { sessionUpdate: 'turn_completed',
        prompt_id: '$prompt', stop_reason: 'cancelled', _meta: cancellation } } },
      { method: '_x.ai/session/prompt_complete', params: { sessionId: '$conversation', promptId: '$prompt',
        stopReason: 'cancelled', agentResult: null, ...cancellation } },
      { id: '$prompt', result: { stopReason: 'cancelled', _meta: cancellation } },
    ]);
    expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(cancellation.cancellationContext.reason) });
    expect(conversation.shown()).toContain(cancellation.cancellationContext.reason);
    expect(conversation.shown()).not.toContain(cancellation.cancellationContext.hook_name);
  } finally { await conversation.dispose(); }
}));
