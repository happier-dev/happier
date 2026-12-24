import { describe, expect, it } from 'vitest';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';

import { applySessionOwnerRuntimeFacts } from './ownerRuntimeFacts';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

const wait: SessionUsageLimitRecoveryV1 = {
  v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:turn-1', armedAtMs: 100,
  resetAtMs: 1_000, nextCheckAtMs: 1_000, attemptCount: 0, maxAttempts: 0, lastProbeError: null, selectedAuth: { kind: 'native' },
};
const waiting = () => createTestMetadata({ sessionUsageLimitRecoveryV1: wait });
const supersede = { usageLimitRecovery: { kind: 'supersede' as const, turnId: 'turn-2', observedAt: 200 } };
const turn = { latestTurnId: 'turn-2', latestTurnStatus: 'in_progress' as const, latestTurnStatusObservedAt: 200 };

describe('a wait reported by a runner without the owner key', () => {
  it('is left to the connected account\'s own recovery when the Session uses one', () => {
    const metadata = createTestMetadata({ connectedServices: { v: 2, bindingsByServiceId: {
      'openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
    } } });
    expect(applySessionOwnerRuntimeFacts(metadata, { usageLimitRecovery: { kind: 'set', value: wait } }))
      .not.toHaveProperty('sessionUsageLimitRecoveryV1');
  });

  it('ends only for a turn its Home accepted after the wait began', () => {
    expect(applySessionOwnerRuntimeFacts(waiting(), supersede, turn).sessionUsageLimitRecoveryV1)
      .toMatchObject({ status: 'cancelled', nextCheckAtMs: null });
    for (const published of [undefined, { ...turn, latestTurnId: 'turn-1' }, { ...turn, latestTurnStatus: 'failed' as const }]) {
      expect(applySessionOwnerRuntimeFacts(waiting(), supersede, published).sessionUsageLimitRecoveryV1).toEqual(wait);
    }
    const stale = { usageLimitRecovery: { ...supersede.usageLimitRecovery, observedAt: 50 } };
    expect(applySessionOwnerRuntimeFacts(waiting(), stale, turn).sessionUsageLimitRecoveryV1).toEqual(wait);
  });
});
