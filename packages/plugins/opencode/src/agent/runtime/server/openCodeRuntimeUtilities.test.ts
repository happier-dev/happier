import { describe, expect, it } from 'vitest';

import { buildOpenCodeRetryStatusError } from './openCodeRetryStatus.js';

describe('OpenCode server runtime utilities', () => {
  it('reads the native Go retry action and keeps retry timing distinct from quota reset fields', () => {
    const nowMs = Date.now();
    const error = buildOpenCodeRetryStatusError({
      type: 'retry',
      attempt: 2,
      message: 'Try again later',
      action: { reason: 'account_rate_limit', provider: 'opencode' },
      next: nowMs + 10_000,
    });

    expect(error).toMatchObject({
      code: 'opencode_session_retry',
      type: 'opencode_session_retry',
      allowanceCode: 'GoUsageLimitError',
      providerId: 'opencode',
      metadata: { attempt: 2 },
    });
    expect(error?.nextRetryAtMs).toBe(nowMs + 10_000);
    expect(error?.retryAfterMs).toBeGreaterThanOrEqual(0);
    expect(error?.retryAfterMs).toBeLessThanOrEqual(10_000);
    expect((error as typeof error & { resetAt?: unknown; resetsAt?: unknown })?.resetAt).toBeUndefined();
    expect((error as typeof error & { resetAt?: unknown; resetsAt?: unknown })?.resetsAt).toBeUndefined();
  });
});
