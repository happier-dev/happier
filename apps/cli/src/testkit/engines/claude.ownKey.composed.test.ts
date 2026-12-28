import { describe, expect, it, vi } from 'vitest';
import { withClaudeEngine } from './claude';
import { openSession, startRun } from './host';

describe.each([['Session', openSession], ['background Run', startRun]] as const)('Claude in a %s', (_surface, start) => {
  const settingsKeyInit = { tools: [], apiKeySource: 'ANTHROPIC_API_KEY' };

  it('when Claude reports the first refusal of a key from Claude settings', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await engine.vendor.replay!([{
        type: 'system', subtype: 'api_retry', error: 'authentication_failed', error_status: 401,
        attempt: 1, max_retries: 10, retry_delay_ms: 527,
      }]);
      // The vendor stays in backoff and emits no assistant or result frame.
      expect(await conversation.outcome()).toMatchObject({
        status: 'failed',
        reason: expect.stringMatching(/refused your API key.*in Claude settings/),
      });
    } finally { await conversation.dispose(); }
  }, false, settingsKeyInit));
});
