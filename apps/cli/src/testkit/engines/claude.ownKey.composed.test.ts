import { describe, expect, it, vi } from 'vitest';
import { withClaudeEngine } from './claude';
import { openSession, startRun } from './host';

const retry = {
  type: 'system', subtype: 'api_retry', error: 'authentication_failed', error_status: 401,
  attempt: 1, max_retries: 10, retry_delay_ms: 527,
};

describe.each([['Session', openSession], ['background Run', startRun]] as const)('Claude in a %s', (_surface, start) => {
  it.each([
    { source: 'ANTHROPIC_API_KEY', apiKeySource: 'ANTHROPIC_API_KEY', tokenSource: 'none', attempt: 1 },
    { source: 'apiKeyHelper', apiKeySource: 'apiKeyHelper', tokenSource: 'apiKeyHelper', attempt: 3 },
    { source: 'ANTHROPIC_AUTH_TOKEN', apiKeySource: 'none', tokenSource: 'ANTHROPIC_AUTH_TOKEN', attempt: 1 },
  ])('settles the first reported refusal from $source in Claude settings', ({ source, apiKeySource, tokenSource, attempt }) =>
    withClaudeEngine(async engine => {
      const conversation = await start(engine, 'First message');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        await engine.vendor.replay!([{ ...retry, attempt }]);
        // The vendor stays in backoff and emits no assistant or result frame.
        expect(await conversation.outcome()).toMatchObject({
          status: 'failed', reason: expect.stringMatching(new RegExp(`refused.*${source}.*in Claude settings`)),
        });
      } finally { await conversation.dispose(); }
    }, false, { apiKeySource, initializeAccount: { apiKeySource: apiKeySource === 'none' ? undefined : apiKeySource, tokenSource } }));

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

  it.each([
    { source: 'environment', launchSecret, retryBeforeAnswer: false },
    { source: 'settings bearer', tokenSource: 'ANTHROPIC_AUTH_TOKEN', retryBeforeAnswer: false },
    { source: 'no reported source', tokenSource: 'none', retryBeforeAnswer: true },
  ])('accepts a normal answer with $source', ({ launchSecret, tokenSource, retryBeforeAnswer }) => withClaudeEngine(async engine => {
    const conversation = await start(launchSecret ? { ...engine, launchSecret } : engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      if (retryBeforeAnswer) await engine.vendor.replay!([retry]);
      await engine.vendor.say('Here is the answer');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally { await conversation.dispose(); }
  }, false, { ...bearerInit, ...(tokenSource ? { initializeAccount: { tokenSource } } : {}) }));
});
