import { describe, expect, it, vi } from 'vitest';

import { withCustomAcpEngine } from './acp';
import { openSession, startRun } from './host';

describe.each([['Session', openSession], ['kept Run', startRun]] as const)('ACP stop reasons in a %s', (_surface, start) => {
  // The audit's F/own cases 03–06 replay ACP v1 PromptResponse stop reasons.
  it.each([
    ['refusal', '', 'refused'],
    ['max_tokens', 'Half an answer', 'output limit'],
    ['max_turn_requests', 'Working', 'request limit'],
    ['end_turn', '', 'without a response'],
  ] as const)('tells the person why %s stopped', (stopReason, partial, detail) => withCustomAcpEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      if (partial) await engine.vendor.say(partial);
      await engine.vendor.replay!([{ id: '$prompt', result: { stopReason } }]);
      expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringMatching(new RegExp(detail, 'i')) });
      if (partial && _surface === 'Session') expect(conversation.shown()).toContain(partial);
      expect(engine.vendor.prompts).toHaveLength(1);
    } finally { await conversation.dispose(); }
  }));
});
