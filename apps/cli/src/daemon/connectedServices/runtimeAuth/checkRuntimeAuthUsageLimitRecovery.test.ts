import '@/testkit/async/mockNodeTimers';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_USAGE_LIMIT_RECOVERY_BACKOFF_MS } from './resolveRuntimeAuthRecoveryResultDisposition';
import { RuntimeAuthRecoveryScheduler } from './RuntimeAuthRecoveryScheduler';
import { createRecoveryIntentFileStore } from '../recoveryScheduler/recoveryIntentFileStore';
import { checkRuntimeAuthUsageLimitRecovery } from './checkRuntimeAuthUsageLimitRecovery';
import type { ConnectedServiceRuntimeFailureClassification } from './types';
import { normalizeSessionUsageLimitRecoveryOperationResultV1 } from '@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1';

describe('checkRuntimeAuthUsageLimitRecovery', () => {
  it.each(['multi_provider_pool_switched', 'multi_provider_pool_exhausted', 'multi_provider_pool_blocked'] as const)(
    'preserves the typed %s result from a manual wake', async status => {
      const sessionId = 'manual-pool-session';
      const serviceId = 'happier.agent.codex/openai-codex';
      const classification: ConnectedServiceRuntimeFailureClassification = {
        kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'primary', groupId: 'group',
        resetsAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'weekly',
        action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
      };
      const multiProviderPoolRecoveryV1 = { v: 1, poolId: 'work', legs: [{
        legIndex: 0, serviceId, quotaExhaustedCount: 1, exclusionReasons: ['quota_exhausted'], retryAtMs: 5_000,
      }] };
      const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000,
        recover: async () => ({ status, multiProviderPoolRecoveryV1,
          ...(status === 'multi_provider_pool_blocked' ? { errorCode: 'multi_provider_pool_mapping_missing' } : {}) }),
      });
      try {
        const attempt = await scheduler.beginClassifiedFailure({ reportId: 'manual-pool-report', sessionId, switchesThisTurn: 0, classification });
        if (attempt.status !== 'scheduled' || !attempt.attemptId) throw new Error('Expected a scheduled pool recovery attempt');
        const result = normalizeSessionUsageLimitRecoveryOperationResultV1(await checkRuntimeAuthUsageLimitRecovery({
          scheduler, sessionId, attemptId: attempt.attemptId,
        }), { sessionId });
        expect(result).toMatchObject({ sessionId, multiProviderPoolRecoveryV1, ...(status === 'multi_provider_pool_switched'
          ? { ok: true, status: 'switch_applied' } : { ok: false, errorCode: status === 'multi_provider_pool_exhausted'
            ? status : 'multi_provider_pool_mapping_missing' }) });
      } finally {
        scheduler.dispose();
      }
    },
  );

  it.each([['still used up', 'not_ready', 'waiting'], ['free again', 'continuation_enqueued', 'resumed_awaiting_proof']] as const)(
    'asks the account before its reset, after a token refresh too: %s', async (_name, answer, settled) => {
      const sessionId = 'manual-account-session';
      const scheduler: RuntimeAuthRecoveryScheduler = new RuntimeAuthRecoveryScheduler({
        nowMs: () => 1_000,
        // The failure's own handler compares the credential revision, which every refresh changes.
        recover: async () => ({ status: 'recovery_superseded', reason: 'source_tuple_mismatch' }),
        continueAfterUsageLimitReset: async (intent, { probeRequired }) => {
          if (!probeRequired) return { status: 'recovery_superseded' };
          if (answer === 'continuation_enqueued') {
            expect(await scheduler.recordInputContinuation({ sessionId, attemptId: intent.attemptId!, localId: 'continuation' })).toBe(true);
          }
          return { status: answer };
        },
      });
      try {
        const attempt = await scheduler.beginClassifiedFailure({
          reportId: 'manual-account-report', sessionId, switchesThisTurn: 0, inputLocalId: 'interrupted-input',
          classification: { kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'happier.agent.claude/claude-subscription',
            profileId: 'work', groupId: null, resetsAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'five_hour',
            action: null, planType: null, rateLimits: null, source: 'structured_provider_error' } });
        await expect(checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId: attempt.attemptId!, resumePromptMode: 'off' }))
          .resolves.toEqual({ ok: true, status: 'waiting' });
        expect(scheduler.readForSession(sessionId)).toEqual([
          expect.objectContaining({ attemptId: attempt.attemptId, status: settled, resumePromptMode: 'off' }),
        ]);
      } finally {
        scheduler.dispose();
      }
    },
  );

  it.each([
    ['Check now meets a temporary error', { resetsInMs: 3_600_000, checkFirst: true, answers: ['error', 'free'], goesOnAtMs: 3_600_000 }],
    ['no reset time is known', { resetsInMs: null, checkFirst: false, answers: ['used up', 'error', 'free'], goesOnAtMs: 3 * DEFAULT_USAGE_LIMIT_RECOVERY_BACKOFF_MS }],
    ['the first try at the reset meets a temporary error', { resetsInMs: 3_600_000, checkFirst: false, answers: ['error', 'free'], goesOnAtMs: 3_600_000 }],
  ] as const)('keeps an account wait through a token refresh and goes on once when %s', async (_name, { resetsInMs, checkFirst, answers, goesOnAtMs }) => {
    vi.useFakeTimers();
    const startMs = Date.now();
    const sessionId = 'refreshed-account-session';
    const remaining: string[] = [...answers];
    const wentOnAfterMs: number[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => Date.now(), jitterMs: () => 0,
      // The token was refreshed after the limit, so the failure's own handler no longer knows its sign-in.
      recover: async () => ({ status: 'recovery_superseded', reason: 'source_tuple_mismatch' }),
      continueAfterUsageLimitReset: async () => {
        const answer = remaining.shift();
        if (answer === 'error') throw new Error('timeout of 5000ms exceeded');
        if (answer === 'used up') return { status: 'not_ready' };
        wentOnAfterMs.push(Date.now() - startMs);
        return { status: 'continuation_enqueued' };
      },
    });
    try {
      const resetsAtMs = resetsInMs === null ? null : startMs + resetsInMs;
      const classification: ConnectedServiceRuntimeFailureClassification = {
        kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'happier.agent.claude/claude-subscription',
        profileId: 'work', groupId: null, resetsAtMs, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'five_hour',
        action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
      };
      const attempt = await scheduler.beginClassifiedFailure({ reportId: 'refreshed-account-report', sessionId, switchesThisTurn: 0, classification });
      await scheduler.settleResultByKey({ sessionId, serviceId: classification.serviceId, profileId: 'work', groupId: null,
        expectedAttemptId: attempt.attemptId,
        result: { status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } },
        classificationFailureKind: 'usage_limit', classificationResetsAtMs: resetsAtMs });
      if (checkFirst) {
        await expect(checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId: attempt.attemptId! }))
          .resolves.toEqual({ ok: true, status: 'waiting' });
        expect(scheduler.read(sessionId)).toMatchObject({ status: 'waiting', nextRetryAtMs: resetsAtMs });
      }
      await vi.advanceTimersByTimeAsync(goesOnAtMs - 1);
      expect(wentOnAfterMs).toEqual([]);
      await vi.advanceTimersByTimeAsync(2 * DEFAULT_USAGE_LIMIT_RECOVERY_BACKOFF_MS);
      expect(wentOnAfterMs).toEqual([expect.any(Number)]);
      expect(scheduler.read(sessionId)).toMatchObject({ attemptId: attempt.attemptId, status: 'resumed_awaiting_proof' });
    } finally {
      scheduler.dispose();
      vi.useRealTimers();
    }
  });

  it('answers Check now and keeps the wait when its notice is delivered during the check', async () => {
    const sessionId = 'notice-during-check-session';
    const dir = await mkdtemp(join(tmpdir(), 'usage-limit-notice-'));
    let answerAccount = () => {};
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      durableStore: createRecoveryIntentFileStore(join(dir, 'intents.json')),
      recover: async () => ({ status: 'recovery_superseded', reason: 'source_tuple_mismatch' }),
      continueAfterUsageLimitReset: async () => {
        await new Promise<void>(resolve => { answerAccount = resolve; });
        return { status: 'not_ready' };
      },
    });
    try {
      const attempt = await scheduler.beginClassifiedFailure({ reportId: 'notice-report', sessionId, switchesThisTurn: 0,
        classification: { kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'happier.agent.claude/claude-subscription',
          profileId: 'work', groupId: null, resetsAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'five_hour',
          action: null, planType: null, rateLimits: null, source: 'structured_provider_error' } });
      await scheduler.settleResultByKey({ sessionId, serviceId: 'happier.agent.claude/claude-subscription', profileId: 'work', groupId: null,
        expectedAttemptId: attempt.attemptId,
        result: { status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } },
        classificationFailureKind: 'usage_limit', classificationResetsAtMs: 5_000 });
      expect(scheduler.read(sessionId)?.pendingVisibleEvents ?? []).not.toEqual([]);
      const check = checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId: attempt.attemptId! });
      await vi.waitFor(() => expect(scheduler.read(sessionId)?.status).toBe('checking'));
      const delivered: string[] = [];
      const deliver = async ({ transition }: { transition: string }) => { delivered.push(transition); };
      const draining = scheduler.drainPendingVisibleEvents(deliver, sessionId);
      await vi.waitFor(() => expect(delivered.length).toBeGreaterThan(0));
      // Gives an acknowledgement that doesn't wait for the check the time to be written.
      await new Promise(resolve => setTimeout(resolve, 100));
      answerAccount();
      await expect(check).resolves.toEqual({ ok: true, status: 'waiting' });
      await draining;
      expect(scheduler.read(sessionId)).toMatchObject({ attemptId: attempt.attemptId, status: 'waiting', nextRetryAtMs: 5_000 });
      const before = delivered.length;
      await scheduler.drainPendingVisibleEvents(deliver, sessionId);
      expect(delivered).toHaveLength(before);
    } finally {
      scheduler.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('goes on once with the choice given to Check now when two checks arrive together', async () => {
    const sessionId = 'two-checks-session';
    const dir = await mkdtemp(join(tmpdir(), 'usage-limit-two-checks-'));
    const wentOnWith: unknown[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      durableStore: createRecoveryIntentFileStore(join(dir, 'intents.json')),
      recover: async () => ({ status: 'recovery_superseded', reason: 'source_tuple_mismatch' }),
      continueAfterUsageLimitReset: async (_intent, { requestedResumePromptMode }) => {
        wentOnWith.push(requestedResumePromptMode);
        return { status: 'continuation_enqueued' };
      },
    });
    try {
      const attempt = await scheduler.beginClassifiedFailure({ reportId: 'two-checks-report', sessionId, switchesThisTurn: 0,
        classification: { kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'happier.agent.claude/claude-subscription',
          profileId: 'work', groupId: null, resetsAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'five_hour',
          action: null, planType: null, rateLimits: null, source: 'structured_provider_error' } });
      const check = () => checkRuntimeAuthUsageLimitRecovery({
        scheduler, sessionId, attemptId: attempt.attemptId!, resumePromptMode: 'custom' });
      await expect(Promise.all([check(), check()])).resolves.toEqual([{ ok: true, status: 'waiting' }, { ok: true, status: 'waiting' }]);
      expect(wentOnWith).toEqual(['custom']);
      expect(scheduler.read(sessionId)).toMatchObject({ status: 'resumed_awaiting_proof', resumePromptMode: 'custom' });
    } finally {
      scheduler.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('tries a pool without a known reset when the owner resumes a cancelled wait', async () => {
    const sessionId = 'cancelled-key-pool';
    const classification: ConnectedServiceRuntimeFailureClassification = {
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'happier.voice.openai/openai',
      profileId: 'second', groupId: 'keys', resetsAtMs: null, retryAfterMs: null, quotaScope: 'account',
      providerLimitId: null, action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
    };
    const usedUp = { status: 'no_eligible_member', groupExhausted: true, retryAtMs: null, excluded: [] };
    const retry = vi.fn(async () => usedUp);
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => nowMs, recover: retry });
    try {
      const { attemptId } = await scheduler.beginClassifiedFailure({ reportId: 'key-pool-report', sessionId, switchesThisTurn: 0, classification });
      if (!attemptId) throw new Error('Expected the pool recovery attempt');
      await scheduler.settleResultByKey({ sessionId, serviceId: classification.serviceId, profileId: 'second', groupId: 'keys',
        expectedAttemptId: attemptId, result: usedUp, classificationFailureKind: 'usage_limit', classificationResetsAtMs: null });
      await scheduler.cancelExact({ sessionId, attemptId });
      nowMs = 2_000;

      await expect(checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId, waitAgain: true }))
        .resolves.toEqual({ ok: true, status: 'waiting' });
      expect(retry).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        classification: expect.objectContaining({ allowUnprovenUsageLimitRetry: true, usageLimitRecoveryStartedAtMs: nowMs }),
      }));
      expect(scheduler.readForSession(sessionId)).toEqual([
        expect.objectContaining({ attemptId, status: 'waiting', nextRetryAtMs: null }),
      ]);
    } finally {
      scheduler.dispose();
    }
  });

  it("waits for a pool again after Cancel only when 'wait and resume' is pressed", async () => {
    const sessionId = 'cancelled-pool-session';
    const usedUp = { status: 'no_eligible_member', groupExhausted: true, retryAtMs: 5_000, excluded: [] };
    const failureTimes: unknown[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000, recover: async ({ classification }) => {
      failureTimes.push(classification.replayedFailureObservedAtMs);
      return usedUp;
    } });
    const classification: ConnectedServiceRuntimeFailureClassification = {
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'happier.agent.claude/claude-subscription',
      profileId: 'work', groupId: 'pool', resetsAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'five_hour',
      action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
    };
    try {
      const { attemptId } = await scheduler.beginClassifiedFailure({ reportId: 'cancelled-pool-report', sessionId, switchesThisTurn: 0, classification });
      await scheduler.settleResultByKey({ sessionId, serviceId: classification.serviceId, profileId: 'work', groupId: 'pool',
        expectedAttemptId: attemptId, result: usedUp, classificationFailureKind: 'usage_limit', classificationResetsAtMs: 5_000 });
      const [cancelled] = await scheduler.cancelExact({ sessionId, attemptId: attemptId! });
      // The card offers the wait by this reason.
      expect(cancelled).toMatchObject({ status: 'cancelled', lastError: 'no_eligible_member' });
      await expect(checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId: attemptId! })).resolves.toMatchObject({ ok: false });
      expect(scheduler.readForSession(sessionId)).toEqual([expect.objectContaining({ status: 'cancelled' })]);

      const pressWait = () => checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId: attemptId!, waitAgain: true });
      await expect(Promise.all([pressWait(), pressWait()])).resolves.toEqual([{ ok: true, status: 'waiting' }, { ok: true, status: 'waiting' }]);
      expect(failureTimes).toHaveLength(1);
      expect(scheduler.readForSession(sessionId)).toEqual([expect.objectContaining({ attemptId, status: 'waiting', nextRetryAtMs: 5_000 })]);
      // The wait can be cancelled again like the first one.
      await scheduler.cancelExact({ sessionId, attemptId: attemptId! });
      expect(scheduler.readForSession(sessionId)).toEqual([expect.objectContaining({ status: 'cancelled', lastSettledTransition: 'terminal' })]);
    } finally {
      scheduler.dispose();
    }
  });

  it('starts nothing after Cancel, neither at the reset, after a restart nor when an account is free again', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const sessionId = 'cancelled-restart-session';
    const dir = await mkdtemp(join(tmpdir(), 'usage-limit-cancelled-restart-'));
    const recover = vi.fn(async () => ({ status: 'no_eligible_member', groupExhausted: true, retryAtMs: 5_000, excluded: [] }));
    const start = () => new RuntimeAuthRecoveryScheduler({ nowMs: () => Date.now(), recover,
      durableStore: createRecoveryIntentFileStore(join(dir, 'intents.json')) });
    const classification: ConnectedServiceRuntimeFailureClassification = {
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'happier.agent.claude/claude-subscription',
      profileId: 'work', groupId: 'pool', resetsAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'five_hour',
      action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
    };
    const wait = async (scheduler: RuntimeAuthRecoveryScheduler, id: string, cancel: boolean) => {
      const { attemptId } = await scheduler.beginClassifiedFailure({ reportId: `${id}-report`, sessionId: id, switchesThisTurn: 0, classification });
      await scheduler.settleResultByKey({ sessionId: id, serviceId: classification.serviceId, profileId: 'work', groupId: 'pool',
        expectedAttemptId: attemptId, result: { status: 'no_eligible_member', groupExhausted: true, retryAtMs: 5_000, excluded: [] },
        classificationFailureKind: 'usage_limit', classificationResetsAtMs: 5_000 });
      if (cancel) await scheduler.cancelExact({ sessionId: id, attemptId: attemptId! });
      return attemptId!;
    };
    let scheduler = start();
    try {
      await wait(scheduler, sessionId, true);
      scheduler.dispose();
      scheduler = start();
      scheduler.hydrate();
      // A wait that goes on shows that the free account is really announced.
      const waitingAttemptId = await wait(scheduler, 'waiting-session', false);
      recover.mockClear();
      vi.setSystemTime(2_000);
      await scheduler.wakeMatchingQuotaRecoveries({ fetchedAtMs: 2_000, matches: () => true, owns: async () => true });
      expect(recover.mock.calls.map((call: unknown[]) => (call[0] as { sessionId: string }).sessionId)).toEqual(['waiting-session']);
      // Its own check at the reset would still write to the store when this test removes it.
      await scheduler.cancelExact({ sessionId: 'waiting-session', attemptId: waitingAttemptId });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(recover.mock.calls.map((call: unknown[]) => (call[0] as { sessionId: string }).sessionId)).not.toContain(sessionId);
      expect(scheduler.readForSession(sessionId)).toEqual([expect.objectContaining({ status: 'cancelled', nextRetryAtMs: null })]);
    } finally {
      scheduler.dispose();
      vi.useRealTimers();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('ends the wait and asks for a new sign-in when the account refuses its sign-in before the reset', async () => {
    const sessionId = 'refused-account-session';
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      recover: async () => ({ status: 'recovery_superseded', reason: 'source_tuple_mismatch' }),
      continueAfterUsageLimitReset: async () => ({ status: 'reconnect_required' }),
    });
    try {
      const attempt = await scheduler.beginClassifiedFailure({ reportId: 'refused-account-report', sessionId, switchesThisTurn: 0,
        classification: { kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'happier.agent.claude/claude-subscription',
          profileId: 'work', groupId: null, resetsAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'five_hour',
          action: null, planType: null, rateLimits: null, source: 'structured_provider_error' } });
      const result = await checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId: attempt.attemptId! });
      expect(normalizeSessionUsageLimitRecoveryOperationResultV1(result, { sessionId })).toMatchObject({
        ok: false, errorCode: 'connected_service_credential_reconnect_required',
        uxDiagnostic: { code: 'connected_service_credential_reconnect_required', profileId: 'work',
          suggestedActions: expect.arrayContaining(['reconnect_profile']) } });
      const ended = scheduler.readForSession(sessionId)[0]!;
      expect(ended).toMatchObject({ attemptId: attempt.attemptId, status: 'cancelled' });
      expect(ended.pendingVisibleEvents).toContainEqual(expect.objectContaining({ transition: 'terminal',
        transcriptEvent: expect.objectContaining({ diagnostic: expect.objectContaining({ code: 'connected_service_credential_reconnect_required' }) }) }));
    } finally {
      scheduler.dispose();
    }
  });

  it.each([false, true])('reports the canonical provider proof after a manual wake when proof=%s', async (publishProof) => {
    const sessionId = 'manual-proof-session';
    const classification: ConnectedServiceRuntimeFailureClassification = {
      kind: 'usage_limit', limitCategory: 'usage_limit',
      serviceId: 'happier.agent.codex/openai-codex', profileId: 'primary', groupId: null,
      resetsAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'weekly',
      action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
    };
    let scheduler: RuntimeAuthRecoveryScheduler;
    scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      recover: async () => {
        if (publishProof) {
          await scheduler.markProviderOutcomeProofByIdentity({
            sessionId, proofKind: 'provider_activity', observedAtMs: 1_000,
            serviceId: classification.serviceId, profileId: 'primary', groupId: null,
          });
        }
        return { status: 'no_eligible_member', groupExhausted: true, retryAtMs: 5_000, excluded: [] };
      },
    });
    try {
      const attempt = await scheduler.beginClassifiedFailure({
        reportId: 'manual-proof-report', sessionId, switchesThisTurn: 0, classification,
      });
      if (attempt.status !== 'scheduled') throw new Error('Expected a scheduled recovery attempt');
      expect(attempt.attemptId).toBeTruthy();
      await expect(checkRuntimeAuthUsageLimitRecovery({
        scheduler, sessionId, attemptId: attempt.attemptId!,
      })).resolves.toEqual({ ok: true, status: publishProof ? 'resumed' : 'waiting' });
      expect(scheduler.readForSession(sessionId)).toEqual([
        expect.objectContaining({ attemptId: attempt.attemptId, status: publishProof ? 'recovered' : 'waiting' }),
      ]);
    } finally {
      scheduler.dispose();
    }
  });
});
