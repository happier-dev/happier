import '@/testkit/async/mockNodeTimers';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_USAGE_LIMIT_RECOVERY_BACKOFF_MS } from './resolveRuntimeAuthRecoveryResultDisposition';
import { RuntimeAuthRecoveryScheduler } from './RuntimeAuthRecoveryScheduler';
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
      const scheduler = new RuntimeAuthRecoveryScheduler({
        nowMs: () => 1_000,
        // The failure's own handler compares the credential revision, which every refresh changes.
        recover: async () => ({ status: 'recovery_superseded', reason: 'source_tuple_mismatch' }),
        continueAfterUsageLimitReset: async (_intent, { probeRequired }) => ({ status: probeRequired ? answer : 'recovery_superseded' }),
      });
      try {
        const attempt = await scheduler.beginClassifiedFailure({ reportId: 'manual-account-report', sessionId, switchesThisTurn: 0,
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

  it.each([
    ['cannot be checked', 'cannot_check', { errorCode: 'session_usage_limit_recovery_control_provider_unsupported' }, 'waiting'],
    ['needs a new sign-in', 'reconnect_required', { errorCode: 'connected_service_credential_reconnect_required',
      uxDiagnostic: { code: 'connected_service_credential_reconnect_required', profileId: 'work',
        suggestedActions: expect.arrayContaining(['reconnect_profile']) } }, 'cancelled'],
  ] as const)('says so when the account %s before its reset', async (_name, answer, refusal, settled) => {
    const sessionId = 'unanswered-account-session';
    const serviceId = 'happier.agent.claude/claude-subscription';
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      recover: async () => ({ status: 'recovery_superseded', reason: 'source_tuple_mismatch' }),
      continueAfterUsageLimitReset: async (_intent, { probeRequired }) => ({ status: probeRequired ? answer : 'continuation_enqueued' }),
    });
    try {
      const attempt = await scheduler.beginClassifiedFailure({ reportId: 'unanswered-account-report', sessionId, switchesThisTurn: 0,
        classification: { kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'work', groupId: null,
          resetsAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'five_hour',
          action: null, planType: null, rateLimits: null, source: 'structured_provider_error' } });
      const result = await checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId: attempt.attemptId! });
      expect(normalizeSessionUsageLimitRecoveryOperationResultV1(result, { sessionId })).toMatchObject({ ok: false, ...refusal });
      const kept = scheduler.readForSession(sessionId)[0]!;
      expect(kept).toMatchObject({ attemptId: attempt.attemptId, status: settled });
      if (answer === 'reconnect_required') {
        expect(kept.pendingVisibleEvents).toContainEqual(expect.objectContaining({ transition: 'terminal',
          transcriptEvent: expect.objectContaining({ diagnostic: expect.objectContaining({ code: 'connected_service_credential_reconnect_required' }) }) }));
        return;
      }
      nowMs = 5_000;
      await scheduler.wake({ sessionId, reason: 'timer' });
      expect(scheduler.readForSession(sessionId)[0]).toMatchObject({ attemptId: attempt.attemptId, status: 'resumed_awaiting_proof' });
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
