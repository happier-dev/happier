import '@/testkit/async/mockNodeTimers';

import { describe, expect, it, vi } from 'vitest';

import { DaemonSessionMutationAdmissionError } from '../usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { readRuntimeAuthRecoveryTranscriptLine } from './projection/connectedServiceRuntimeAuthRecoveryProjection';
import { RuntimeAuthRecoveryScheduler, type RuntimeAuthRecoveryVisibleEventDelivery } from './RuntimeAuthRecoveryScheduler';

/** What the history of the Session is told, in the order it is written. */
async function readHistory(kind: 'usage_limit' | 'auth_expired' | 'temporary_throttle', end: 'proven' | 'stopped', waits: boolean) {
  const sessionId = 'history-session';
  const classification = { kind, serviceId: 'happier.agent.codex/openai-codex', profileId: 'fixture', groupId: null, resetsAtMs: 5_000,
    planType: null, rateLimits: null, source: 'structured_provider_error' } as const;
  const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000, recover: async () => ({ status: 'not_classified' }) });
  try {
    const { attemptId } = await scheduler.beginClassifiedFailure({ reportId: 'history-report', sessionId, switchesThisTurn: 0, classification });
    if (waits) await scheduler.settleResultByKey({ sessionId, serviceId: classification.serviceId, profileId: 'fixture', groupId: null,
      expectedAttemptId: attemptId, result: { status: 'no_eligible_member', groupExhausted: true, retryAtMs: 5_000, excluded: [] },
      classificationFailureKind: kind, classificationResetsAtMs: 5_000 });
    if (end === 'proven') await scheduler.markSucceededByKey({ sessionId, serviceId: classification.serviceId, profileId: 'fixture', groupId: null });
    else await scheduler.cancel({ sessionId });
    return scheduler.readForSession(sessionId)[0].pendingVisibleEvents?.flatMap(({ transition, transcriptEvent }) => {
      const line = readRuntimeAuthRecoveryTranscriptLine({ transition, transcriptEvent, recoveryIntent: { classification } });
      return line ? [[line.status, line.reason]] : [];
    });
  } finally {
    scheduler.dispose();
  }
}

it.each([
  ['usage_limit', 'proven', true, ['recovered', 'usage_limit_recovery_succeeded']],
  ['auth_expired', 'proven', false, ['recovered', 'sign_in_recovery_succeeded']],
  ['temporary_throttle', 'proven', false, ['recovered', 'provider_outcome_proven']],
  ['usage_limit', 'stopped', true, ['cancelled', 'usage_limit_recovery_cancelled']],
  ['auth_expired', 'stopped', false, ['cancelled', 'sign_in_recovery_cancelled']],
] as const)('after %s, a recovery that is %s tells the history its cause', async (kind, end, waits, last) => {
  expect((await readHistory(kind, end, waits))?.at(-1)).toEqual(last);
});

it('says nothing about a wait when another account took over at once', async () => {
  expect(await readHistory('usage_limit', 'proven', false)).toEqual([]);
});

it('tells the history at once that the person cancelled the wait, with nothing else happening in the Session', async () => {
  vi.useFakeTimers();
  const sessionId = 'cancelled-wait-session';
  const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => Date.now(), recover: async () => ({ status: 'not_classified' }) });
  const history: unknown[] = [];
  try {
    const { attemptId } = await scheduler.beginClassifiedFailure({ reportId: 'cancelled-wait-report', sessionId, switchesThisTurn: 0,
      classification: { kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex', profileId: 'fixture', groupId: null,
        resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' } });
    if (!attemptId) throw new Error('The wait has no attempt to cancel');
    scheduler.schedulePendingVisibleEventDrain({ delayMs: 0, deliver: async delivery => {
      history.push(readRuntimeAuthRecoveryTranscriptLine(delivery)?.reason);
    } });
    await vi.advanceTimersByTimeAsync(0);
    history.length = 0;
    await scheduler.cancelExact({ sessionId, attemptId });
    await vi.advanceTimersByTimeAsync(0);
    expect(history).toEqual(['usage_limit_recovery_cancelled']);
  } finally {
    scheduler.dispose();
    vi.useRealTimers();
  }
});

it.each([
  { outcome: 'answered after switching', expected: [] },
  { outcome: 'answered after waiting', expected: ['retry_scheduled', 'recovered'] },
  { outcome: 'stopped', expected: ['cancelled'] },
  { outcome: 'gave up', expected: ['cancelled'] },
] as const)('projects the pool recovery history when the Session $outcome', async ({ outcome, expected }) => {
  const sessionId = 'pool-session';
  const classification = { kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex',
    profileId: 'primary', groupId: 'pool', resetsAtMs: null, planType: null, rateLimits: null,
    source: 'structured_provider_error' } as const;
  const key = { sessionId, serviceId: classification.serviceId, profileId: classification.profileId, groupId: classification.groupId };
  const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000,
    recover: async () => ({ status: 'not_classified' }) });
  try {
    const { attemptId } = await scheduler.beginClassifiedFailure({ sessionId, reportId: 'limit-report', classification });
    if (!attemptId) throw new Error('Expected the pool refusal to open a recovery attempt');
    if (outcome === 'answered after waiting' || outcome === 'gave up') {
      await scheduler.settleResultByKey({ ...key, expectedAttemptId: attemptId, classificationFailureKind: 'usage_limit',
        classificationResetsAtMs: null, result: { status: 'pool_used_up', preservePoolWait: outcome === 'answered after waiting' } });
    }
    if (outcome !== 'gave up') {
      const result = outcome === 'answered after waiting'
        ? { status: 'credential_refreshed', activeProfileId: 'primary', generation: 1 }
        : { status: 'switched', activeProfileId: 'backup', generation: 2 };
      await expect(scheduler.markAwaitingProviderOutcomeProofByKey({ ...key, expectedAttemptId: attemptId, result }))
        .resolves.toMatchObject({ status: 'resumed_awaiting_proof', pendingTargetProfileId: result.activeProfileId });
      if (outcome === 'stopped') {
        await scheduler.cancel({ sessionId, reason: 'session_stopped' });
      } else {
        await expect(scheduler.settleUsageLimitWaitAfterSessionTurn({
          sessionId, status: 'completed', readTerminalAtMs: async () => 1_001,
        })).resolves.toBe(true);
      }
    }
    const statuses: string[] = [];
    await scheduler.drainPendingVisibleEvents(async delivery => {
      const line = readRuntimeAuthRecoveryTranscriptLine(delivery);
      if (line) statuses.push(line.status);
    }, sessionId);
    expect(statuses).toEqual(expected);
  } finally {
    scheduler.dispose();
  }
});

describe('runtime-auth background presentation admission', () => {
  it('parks an unavailable receiver without polling and delivers retained custody after an explicit wake', async () => {
    vi.useFakeTimers();
    let accepts = false;
    let requests = 0;
    let admitted = 0;
    let providerCalls = 0;
    const sessionId = 'session-presentation';
    const otherSessionId = 'other-parked-session';
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => Date.now(),
      recover: async () => { providerCalls += 1; throw new Error('No provider deadline in this fixture'); },
    });
    // Delivery is the external Session receiver boundary; all scheduler/intent logic is real.
    const deliver = async (delivery: RuntimeAuthRecoveryVisibleEventDelivery) => {
      requests += 1;
      if (!accepts || delivery.sessionId !== sessionId) throw new DaemonSessionMutationAdmissionError('session_unavailable');
      admitted += 1;
    };
    try {
      for (const id of [sessionId, otherSessionId]) {
        await scheduler.beginClassifiedFailure({
          reportId: `runtime-auth-report:${id}`, sessionId: id, switchesThisTurn: 0,
          classification: { kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex',
            profileId: 'fixture', groupId: null, resetsAtMs: null, planType: null,
            rateLimits: null, source: 'structured_provider_error' },
        });
        await scheduler.cancel({ sessionId: id });
      }
      expect(scheduler.readForSession(sessionId)[0]).toMatchObject({
        status: 'cancelled',
        nextRetryAtMs: null,
        pendingVisibleEvents: [{ transition: 'terminal', transcriptEvent: { status: 'cancelled' } }],
      });
      scheduler.schedulePendingVisibleEventDrain({ deliver, delayMs: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect(requests).toBe(2);
      const before = requests;
      await vi.advanceTimersByTimeAsync(60_000);
      const idleRequests = requests - before;
      expect(scheduler.readForSession(sessionId)[0].pendingVisibleEvents?.length).toBeGreaterThan(0);
      scheduler.wakePendingVisibleEventDrain('unrelated-session');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(requests - before).toBe(idleRequests);
      accepts = true;
      scheduler.wakePendingVisibleEventDrain(sessionId);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(admitted).toBe(1);
      expect(scheduler.readForSession(sessionId)[0].pendingVisibleEvents ?? []).toEqual([]);
      expect(scheduler.readForSession(otherSessionId)[0].pendingVisibleEvents?.length).toBeGreaterThan(0);
      const settled = requests;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(requests).toBe(settled);
      expect(providerCalls).toBe(0);
      expect(idleRequests).toBe(0);
    } finally {
      scheduler.dispose();
      vi.useRealTimers();
    }
  });
});
