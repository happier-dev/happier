import { describe, expect, it } from 'vitest';
import { parseClaudeUsageLimitReset } from '../../../../../packages/plugins/claude/src/agent/auth/services/runtime/reset.js';

async function loadDeriveUsageLimitRecoveryTiming() {
  const modulePath = './deriveUsageLimitRecoveryTiming';
  const loaded = await import(modulePath).catch(() => null);
  expect(loaded).not.toBeNull();
  return loaded as Readonly<{
    deriveUsageLimitRecoveryTiming: (input: Readonly<{
      occurredAtMs: number | null | undefined;
      resetAtMs: number | null | undefined;
      retryAfterMs: number | null | undefined;
    }>) => Readonly<{ resetAtMs: number | null; nextCheckAtMs: number | null }>;
  }>;
}

describe('deriveUsageLimitRecoveryTiming', () => {
  it('uses an explicit reset timestamp as the next check time', async () => {
    const { deriveUsageLimitRecoveryTiming } = await loadDeriveUsageLimitRecoveryTiming();

    expect(deriveUsageLimitRecoveryTiming({
      occurredAtMs: 1_000,
      resetAtMs: 5_000,
      retryAfterMs: 2_000,
    })).toEqual({
      resetAtMs: 5_000,
      nextCheckAtMs: 5_000,
    });
  });

  it.each([
    { occurredAtMs: Date.UTC(2026, 2, 8, 6), resetText: '3:30am', expected: Date.UTC(2026, 2, 8, 7, 30) },
    { occurredAtMs: Date.UTC(2026, 10, 1, 4), resetText: '2:30am', expected: Date.UTC(2026, 10, 1, 7, 30) },
  ])('uses the advertised Claude reset time across the New York clock change ($resetText)', async ({
    occurredAtMs, resetText, expected,
  }) => {
    const { deriveUsageLimitRecoveryTiming } = await loadDeriveUsageLimitRecoveryTiming();
    const timing = parseClaudeUsageLimitReset({
      nowMs: occurredAtMs,
      body: { result: `You've hit your limit · resets ${resetText} (America/New_York)` },
    });
    expect(deriveUsageLimitRecoveryTiming({ occurredAtMs, ...timing })).toEqual({
      resetAtMs: expected,
      nextCheckAtMs: expected,
    });
  });

  it('derives the next check time from retry-after timing when reset timestamp is absent', async () => {
    const { deriveUsageLimitRecoveryTiming } = await loadDeriveUsageLimitRecoveryTiming();

    expect(deriveUsageLimitRecoveryTiming({
      occurredAtMs: 1_000,
      resetAtMs: null,
      retryAfterMs: 2_500,
    })).toEqual({
      resetAtMs: null,
      nextCheckAtMs: 3_500,
    });
  });

  it('keeps the next check time null when no timing is available', async () => {
    const { deriveUsageLimitRecoveryTiming } = await loadDeriveUsageLimitRecoveryTiming();

    expect(deriveUsageLimitRecoveryTiming({
      occurredAtMs: 1_000,
      resetAtMs: null,
      retryAfterMs: null,
    })).toEqual({
      resetAtMs: null,
      nextCheckAtMs: null,
    });
  });
});
