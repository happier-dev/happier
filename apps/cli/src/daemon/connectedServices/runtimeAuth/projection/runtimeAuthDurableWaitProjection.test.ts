import { describe, expect, it, vi } from 'vitest';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress, type SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RuntimeAuthRecoveryScheduler, type RuntimeAuthRecoveryDiagnostic } from '../RuntimeAuthRecoveryScheduler';
import { createRecoveryIntentFileStore } from '../../recoveryScheduler/recoveryIntentFileStore';
import { projectUsageLimitWait } from '@/session/usageLimitRecoveryControls/projectUsageLimitWait';
import { mergeUsageLimitRecoveryIntent } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { buildRuntimeAuthUsageLimitRecoveryProjection } from './connectedServiceRuntimeAuthRecoveryUsageLimitMetadata';

describe('durable runtime-auth wait presentation', () => {
  it.each([null, 60_000])('publishes the actual scheduled wait with reset %s through the daemon delivery owner', async (resetsAtMs) => {
    const directory = await mkdtemp(join(tmpdir(), 'runtime-auth-projection-'));
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      durableStore: createRecoveryIntentFileStore(join(directory, 'recovery.json')),
      recordDiagnostic: (event) => { diagnostics.push(event); },
      recover: async () => ({ status: 'no_eligible_member', groupExhausted: true }),
    });
    try {
      const classification = {
        kind: 'usage_limit' as const, serviceId: readBuiltInLegacyConnectedAccountServiceKeyIngress('openai-codex')!,
        profileId: 'only-member', groupId: 'pool', resetsAtMs,
        planType: null, rateLimits: null, source: 'structured_provider_error' as const,
      };
      const intake = await scheduler.beginClassifiedFailure({
        reportId: 'runtime-auth-report:test', sessionId: 'session', switchesThisTurn: 0, classification,
      });
      if (intake.status !== 'scheduled') throw new Error('Expected admitted recovery');
      const waiting = await scheduler.settleResultByKey({
        sessionId: 'session', ...classification, classificationFailureKind: classification.kind,
        expectedAttemptId: intake.attemptId,
        classificationResetsAtMs: resetsAtMs,
        result: { status: 'no_eligible_member', groupExhausted: true },
      });
      const projections: unknown[] = [];
      expect(diagnostics.some((event) => event.event === 'runtime_auth_recovery_delayed' && event.transcriptEvent)).toBe(true);
      await scheduler.drainPendingVisibleEvents(async (delivery) => {
        projections.push({ sessionUsageLimitRecoveryV1: buildRuntimeAuthUsageLimitRecoveryProjection(delivery.recoveryIntent) });
      });
      expect(projections).toEqual([expect.objectContaining({
        sessionUsageLimitRecoveryV1: expect.objectContaining({
          status: 'waiting', runtimeAuthRecoveryAttemptId: intake.attemptId,
          nextCheckAtMs: resetsAtMs, resetAtMs: resetsAtMs,
          selectedAuth: { kind: 'group', serviceId: classification.serviceId, groupId: 'pool', profileId: 'only-member' },
        }),
      })]);
      expect(waiting?.nextRetryAtMs).toBe(resetsAtMs);
      diagnostics.length = 0;
      await scheduler.wake({ sessionId: 'session', reason: 'manual' });
      expect(diagnostics.some((event) => event.event === 'runtime_auth_recovery_delayed' && event.transcriptEvent))
        .toBe(resetsAtMs !== null);
      const recordReset = async (resetAtMs: number) => await scheduler.settleResultByKey({
        sessionId: 'session', ...classification, classificationFailureKind: classification.kind,
        expectedAttemptId: intake.attemptId,
        classificationResetsAtMs: resetAtMs,
        result: { status: 'no_eligible_member', groupExhausted: true },
      });
      // Repeated exhaustion without a reset keeps the parked wait without publishing it again.
      // When a reset arrives, verify that a newer reset survives delivery of the first one.
      await recordReset(75_000);
      await scheduler.drainPendingVisibleEvents(async () => { await recordReset(90_000); });
      const delayedProjections: unknown[] = [];
      await scheduler.drainPendingVisibleEvents(async (delivery) => {
        delayedProjections.push({ sessionUsageLimitRecoveryV1: buildRuntimeAuthUsageLimitRecoveryProjection(delivery.recoveryIntent) });
      });
      expect(delayedProjections).toEqual([expect.objectContaining({
        sessionUsageLimitRecoveryV1: expect.objectContaining({ nextCheckAtMs: 90_000 }),
      })]);
    } finally {
      scheduler.dispose();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('releases the Home quota hold when the pool moved and the foreground terminal needs manual resume', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      recover: async () => ({ status: 'not_classified' }),
    });
    try {
      const serviceId = readBuiltInLegacyConnectedAccountServiceKeyIngress('anthropic')!;
      const classification = {
        kind: 'usage_limit' as const, serviceId, groupId: 'pool', profileId: 'first',
        resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' as const,
      };
      const intake = await scheduler.beginClassifiedFailure({
        sessionId: 'session', reportId: 'runtime-auth-report:foreground', classification,
      });
      if (intake.status !== 'scheduled') throw new Error('Expected admitted recovery');
      await scheduler.settleResultByKey({
        sessionId: 'session', ...classification, classificationFailureKind: classification.kind,
        expectedAttemptId: intake.attemptId, classificationResetsAtMs: null,
        result: { status: 'switch_attempted', result: {
          status: 'generation_apply_failed', errorCode: 'restart_disallowed_by_execution_policy',
          fromProfileId: 'first', activeProfileId: 'other', generation: 2,
        } },
      });
      const projected: Array<SessionUsageLimitRecoveryV1 | null> = [];
      await scheduler.drainPendingVisibleEvents(async ({ recoveryIntent }) => {
        projected.push(buildRuntimeAuthUsageLimitRecoveryProjection(recoveryIntent));
      });
      expect(projected).toEqual([expect.objectContaining({
        status: 'waiting', nextCheckAtMs: null, lastProbeError: 'restart_disallowed_by_execution_policy',
      })]);
      expect(projectUsageLimitWait(projected[0])).toEqual({ status: 'cleared', dueAtMs: null });
    } finally {
      scheduler.dispose();
    }
  });

  it('publishes the new pool refusal while keeping the retry window of the interrupted turn', async () => {
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs, recover: async () => ({ status: 'no_eligible_member', groupExhausted: true }),
    });
    const serviceId = readBuiltInLegacyConnectedAccountServiceKeyIngress('openai-codex')!;
    const key = { sessionId: 'session', serviceId, groupId: 'pool' };
    const failure = { kind: 'usage_limit' as const, serviceId, groupId: key.groupId, resetsAtMs: null,
      planType: null, rateLimits: null, source: 'structured_provider_error' as const };
    const exhaust = { status: 'no_eligible_member', groupExhausted: true };
    async function refuse(profileId: string, usageLimitContinuation: boolean) {
      const runtimeIssueFingerprint = `usage-limit:codex:unknown-turn:${nowMs}:no-reset`;
      const admitted = await scheduler.beginClassifiedFailure({
        reportId: `runtime-auth-report:${profileId}`, sessionId: key.sessionId,
        classification: { ...failure, profileId, runtimeIssueFingerprint }, usageLimitContinuation,
      });
      if (admitted.status !== 'scheduled') throw new Error('Expected the pool failure to be admitted');
      const identity = { ...key, profileId, expectedAttemptId: admitted.attemptId };
      const waiting = await scheduler.settleResultByKey({ ...identity, result: exhaust,
        classificationFailureKind: 'usage_limit', classificationResetsAtMs: null });
      if (!waiting) throw new Error('Expected the pool failure to be parked');
      return { identity, projection: buildRuntimeAuthUsageLimitRecoveryProjection(waiting) };
    }
    try {
      const first = await refuse('first', false);
      await scheduler.markAwaitingProviderOutcomeProofByKey({ ...first.identity,
        result: { status: 'switched', activeProfileId: 'second', generation: 2 } });
      nowMs = 2_000;
      const second = await refuse('second', true);
      expect(second.projection).toMatchObject({ armedAtMs: 1_000, status: 'waiting', nextCheckAtMs: null });
      expect(mergeUsageLimitRecoveryIntent(first.projection, second.projection)).toEqual(second.projection);
      expect(mergeUsageLimitRecoveryIntent(second.projection, { ...first.projection, status: 'cancelled' })).toEqual(second.projection);
    } finally {
      scheduler.dispose();
    }
  });

  it('keeps a pool retry deadline separate from the reset shown in the Session', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'runtime-auth-pool-retry-'));
    const nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      durableStore: createRecoveryIntentFileStore(join(directory, 'recovery.json')),
      recover: async () => ({ status: 'no_eligible_member', groupExhausted: true }),
    });
    try {
      const classification = {
        kind: 'usage_limit' as const, serviceId: readBuiltInLegacyConnectedAccountServiceKeyIngress('openai-codex')!,
        profileId: 'last-member', groupId: 'pool', resetsAtMs: null, retryAfterMs: 5_000,
        planType: null, rateLimits: null, source: 'structured_provider_error' as const,
      };
      const intake = await scheduler.beginClassifiedFailure({
        reportId: 'runtime-auth-report:pool-retry', sessionId: 'session', switchesThisTurn: 0, classification,
      });
      if (intake.status !== 'scheduled') throw new Error('Expected admitted recovery');
      await scheduler.settleResultByKey({
        sessionId: 'session', ...classification, classificationFailureKind: classification.kind,
        expectedAttemptId: intake.attemptId, classificationResetsAtMs: null,
        result: { status: 'pool_used_up', resetsAtMs: null, preservePoolWait: true },
      });
      const deliveries: unknown[] = [];
      await scheduler.drainPendingVisibleEvents(async (delivery) => {
        deliveries.push(buildRuntimeAuthUsageLimitRecoveryProjection(delivery.recoveryIntent));
      });
      expect(deliveries).toEqual([expect.objectContaining({ status: 'waiting', nextCheckAtMs: 6_000, resetAtMs: null })]);
    } finally {
      scheduler.dispose();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  // The Home keeps the field; it merges each delivery into what it already has.
  async function openDueWait(input: Readonly<{ groupId: string | null; onDue: Record<string, unknown> }>) {
    const directory = await mkdtemp(join(tmpdir(), 'runtime-auth-projection-'));
    let nowMs = 1_000;
    let home: SessionUsageLimitRecoveryV1 | null = null;
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      recordDiagnostic: (event) => { diagnostics.push(event); },
      durableStore: createRecoveryIntentFileStore(join(directory, 'recovery.json')),
      recover: async () => input.onDue,
      continueAfterUsageLimitReset: async () => input.onDue,
    });
    // Started once at daemon start, before any wait exists.
    scheduler.schedulePendingVisibleEventDrain({ delayMs: 0, deliver: async (delivery) => {
      home = mergeUsageLimitRecoveryIntent(home, buildRuntimeAuthUsageLimitRecoveryProjection(delivery.recoveryIntent));
    } });
    const classification = {
      kind: 'usage_limit' as const, serviceId: readBuiltInLegacyConnectedAccountServiceKeyIngress('openai-codex')!,
      profileId: 'member', groupId: input.groupId, resetsAtMs: 60_000, planType: null, rateLimits: null,
      ...(input.groupId ? {} : { quotaScope: 'account' as const }), source: 'structured_provider_error' as const,
    };
    const intake = await scheduler.beginClassifiedFailure({
      reportId: 'runtime-auth-report:due', sessionId: 'session', switchesThisTurn: 0, classification,
    });
    if (intake.status !== 'scheduled') throw new Error('Expected admitted recovery');
    const key = { sessionId: 'session', serviceId: classification.serviceId, profileId: 'member', groupId: input.groupId };
    await scheduler.settleResultByKey({
      ...key, classificationFailureKind: classification.kind, expectedAttemptId: intake.attemptId, classificationResetsAtMs: 60_000,
      result: { status: 'no_eligible_member', groupExhausted: true },
    });
    scheduler.wakePendingVisibleEventDrain('session');
    await vi.waitFor(() => expect(home).toMatchObject({ status: 'waiting', nextCheckAtMs: 60_000 }));
    // The Home holds the Session's messages for this wait like for any other.
    expect(projectUsageLimitWait(home)).toEqual({ status: 'armed', dueAtMs: 60_000 });
    return { scheduler, key, attemptId: intake.attemptId, readHome: () => home, diagnostics,
      reachReset: () => { nowMs = 60_000; },
      close: async () => { scheduler.dispose(); await rm(directory, { recursive: true, force: true, maxRetries: 5 }); } };
  }

  it('tells the Home that the Session went on, and then that the wait is over', async () => {
    const wait = await openDueWait({ groupId: null, onDue: { status: 'continuation_enqueued' } });
    try {
      wait.reachReset();
      await wait.scheduler.wake({ sessionId: 'session', reason: 'timer' });
      await vi.waitFor(() => expect(wait.readHome()).toMatchObject({ status: 'waiting', nextCheckAtMs: null }));
      await wait.scheduler.markProviderOutcomeProofByIdentity({ ...wait.key, proofKind: 'provider_activity', observedAtMs: 60_000 });
      await vi.waitFor(() => expect(wait.readHome()).toMatchObject({
        status: 'paused', nextCheckAtMs: null, runtimeAuthRecoveryAttemptId: wait.attemptId,
      }));
    } finally {
      await wait.close();
    }
  });

  it('tells the Home that a pool went on with another member', async () => {
    const wait = await openDueWait({ groupId: 'pool', onDue: { status: 'switch_attempted', result: { status: 'switched', activeProfileId: 'other', generation: 2 } } });
    try {
      wait.reachReset();
      await wait.scheduler.wake({ sessionId: 'session', reason: 'timer' });
      expect(wait.scheduler.read('session')).toMatchObject({ status: 'resumed_awaiting_proof' });
      await vi.waitFor(() => expect(wait.readHome()).toMatchObject({ status: 'waiting', nextCheckAtMs: null }));
    } finally {
      await wait.close();
    }
  });

  it('tells the Home that a new failure already moved the pool to another member', async () => {
    const wait = await openDueWait({ groupId: 'pool', onDue: {} });
    try {
      await wait.scheduler.markAwaitingProviderOutcomeProofByKey({
        ...wait.key, expectedAttemptId: wait.attemptId, result: { status: 'switch_attempted', result: { status: 'switched', activeProfileId: 'other', generation: 2 } },
      });
      await vi.waitFor(() => expect(wait.readHome()).toMatchObject({ status: 'waiting', nextCheckAtMs: null }));
    } finally {
      await wait.close();
    }
  });

  it('tells the Home why a due wait ended without a continuation', async () => {
    const reason = 'usage_limit_reset_prompt_disabled';
    const wait = await openDueWait({ groupId: null, onDue: { status: 'continuation_cancelled', reason } });
    try {
      wait.reachReset();
      await wait.scheduler.wake({ sessionId: 'session', reason: 'timer' });
      await vi.waitFor(() => expect(wait.readHome()).toMatchObject({
        status: 'cancelled', nextCheckAtMs: null, lastProbeError: reason,
      }));
      expect(wait.diagnostics).toContainEqual(expect.objectContaining({
        event: 'runtime_auth_recovery_terminal', reason, attemptId: wait.attemptId,
      }));
    } finally {
      await wait.close();
    }
  });
});
