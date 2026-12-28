import { describe, expect, it, vi } from 'vitest';
import { withClaudeEngine } from './claude';
import { openSession, startRun } from './host';

const retry = {
  type: 'system', subtype: 'api_retry', error: 'authentication_failed', error_status: 401,
  attempt: 1, max_retries: 10, retry_delay_ms: 527,
};

describe.each([['Session', openSession], ['background Run', startRun]] as const)('Claude in a %s', (_surface, start) => {
  const settingsKeyInit = { tools: [], apiKeySource: 'ANTHROPIC_API_KEY' };

  it('when Claude reports the first refusal of a key from Claude settings', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await engine.vendor.replay!([retry]);
      // The vendor stays in backoff and emits no assistant or result frame.
      expect(await conversation.outcome()).toMatchObject({
        status: 'failed',
        reason: expect.stringMatching(/refused your API key.*in Claude settings/),
      });
    } finally { await conversation.dispose(); }
  }, false, settingsKeyInit));

  const bearerInit = { tools: [], apiKeySource: 'none' };
  const launchSecret = { name: 'ANTHROPIC_AUTH_TOKEN', value: 'gateway-fixture-token' };

  it('settles when a gateway rejects the bearer token while Claude is in its first backoff', () => withClaudeEngine(async engine => {
    const conversation = await start({ ...engine, launchSecret }, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await engine.vendor.replay!([retry]);
      expect(await conversation.outcome()).toMatchObject({
        status: 'failed',
        reason: expect.stringContaining('ANTHROPIC_AUTH_TOKEN'),
      });
    } finally { await conversation.dispose(); }
  }, false, bearerInit));

  it.each([false, true])('accepts a normal answer (signed-in retry: %s)', signedInRetry => withClaudeEngine(async engine => {
    const conversation = await start(signedInRetry ? engine : { ...engine, launchSecret }, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      if (signedInRetry) await engine.vendor.replay!([retry]);
      await engine.vendor.say('Here is the answer');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally { await conversation.dispose(); }
  }, false, signedInRetry ? { ...bearerInit, apiKeySource: 'oauth' } : bearerInit));
});
