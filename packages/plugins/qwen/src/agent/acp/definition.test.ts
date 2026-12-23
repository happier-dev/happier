import { describe, expect, it } from 'vitest';

import { QWEN_ACP_RUNTIME_DEFINITION } from './definition.js';

describe('QWEN_ACP_RUNTIME_DEFINITION terminal evidence', () => {
  const project = QWEN_ACP_RUNTIME_DEFINITION.sessionUpdates.projectTerminalEvidence;

  it('projects the subscription credit error data as an account usage limit with its reset', () => {
    const resetAtSeconds = Math.floor(Date.now() / 1000) + 7_200;
    const message = 'You’ve used up your weekly credits. Your credits are expected to reset in 2 hours.';
    expect(project({
      kind: 'request_error',
      code: -32603,
      message,
      data: { details: message, subscriptionQuota: { type: 'subscription_quota', memberType: 'pro', resetAt: resetAtSeconds } },
    })?.details).toMatchObject({
      source: 'usage_limit',
      usageLimit: { limitCategory: 'usage_limit', quotaScope: 'account', resetAtMs: resetAtSeconds * 1000 },
    });
  });

  it('leaves other request errors and prompt responses to the host', () => {
    expect(project({ kind: 'request_error', code: 429, message: 'Rate limit exceeded. Try again later.', data: null })).toBeNull();
    expect(project({ kind: 'request_error', code: -32603, message: 'Internal error', data: { details: 'boom' } })).toBeNull();
    expect(project({ kind: 'prompt_response', stopReason: 'end_turn', meta: null })).toBeNull();
  });
});
