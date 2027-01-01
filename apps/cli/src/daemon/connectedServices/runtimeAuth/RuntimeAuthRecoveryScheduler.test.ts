import { describe, expect, it, vi } from 'vitest';
import { logger } from '@/ui/logger';
import { classifyCodexConnectedServiceAuthFailure } from '@/backends/codex/connectedServices/classifyCodexConnectedServiceAuthFailure';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  RuntimeAuthRecoveryScheduler,
  type RuntimeAuthRecoveryDiagnostic,
  type RuntimeAuthRecoveryIntent,
} from './RuntimeAuthRecoveryScheduler';
import { buildRuntimeAuthRecoveryKey } from './recoveryKey/runtimeAuthRecoveryKey';
import type { ConnectedServiceRuntimeFailureClassification } from './types';
import type { DurableRecoveryStore } from '../recoveryScheduler/DurableBackoffRecoveryScheduler';
import { createRecoveryIntentFileStore } from '../recoveryScheduler/recoveryIntentFileStore';
import { createRuntimeAuthRecoverySchedulerForDaemon } from './createRuntimeAuthRecoverySchedulerForDaemon';
import { decideConnectedServiceRecovery } from './ConnectedServiceRecoveryPolicy';
import { createConnectedServiceContinuationMessageDispatcher } from '../continuation/createConnectedServiceContinuationMessageDispatcher';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry,
  type ConnectedServiceAuthGroupSwitchState } from '../accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, type ConnectedServiceAuthGroupMemberRuntimeState } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { DEFAULT_USAGE_LIMIT_RECOVERY_BACKOFF_MS } from '@/session/usageLimitRecoveryControls/createBackoffSessionUsageLimitRecoveryControlAdapter';
import { authorizeConnectedServiceRuntimeAuthFailureSource, handleConnectedServiceRuntimeAuthFailureForSession } from './handleConnectedServiceRuntimeAuthFailureForSession';
import type { TrackedSession } from '@/daemon/types';
import { ConnectedServiceAuthGroupGenerationConsumer } from '../accountGroups/generation/ConnectedServiceAuthGroupGenerationConsumer';
import { resolveConnectedServiceContinuationOriginId, settleSupersedingRuntimeAuthGenerationForSource } from '@/daemon/startDaemon';
import { createRuntimeAuthFailureReportIntake } from '@/daemon/controlServer';
import { buildConnectedServiceAuthGroupCommittedGenerationFact } from '../sessionAuthSwitch/connectedServiceAuthSwitchOutcome';
import { listProviderActivityRecoveryIdentitiesFromRuntimeBindings } from '../continuation/continuationRecoveryIdentity';
import { buildObservedFailureMemberRuntimeState } from '../accountGroups/memberRuntimeState';
import {
  ConnectedServiceAuthGroupGenerationConflictError,
  ConnectedServiceAuthGroupRuntimeStateRevisionConflictError,
} from '@/api/connectedServices/connectedServiceCredentialApi';

function classification(): ConnectedServiceRuntimeFailureClassification {
  return {
    kind: 'usage_limit',
    serviceId: 'openai-codex',
    profileId: 'primary',
    groupId: 'team',
    resetsAtMs: null,
    planType: null,
    rateLimits: null,
    source: 'structured_provider_error',
  } as ConnectedServiceRuntimeFailureClassification;
}

function classificationFor(
  patch: Partial<ConnectedServiceRuntimeFailureClassification>,
): ConnectedServiceRuntimeFailureClassification {
  return {
    ...classification(),
    ...patch,
  } as ConnectedServiceRuntimeFailureClassification;
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

function createSerializedRecoveryStore(initial: ReadonlyArray<readonly [string, unknown]> = []): DurableRecoveryStore<RuntimeAuthRecoveryIntent> {
  // Persisted JSON is the genuine storage boundary; keep scheduler and recovery logic real.
  const rows = new Map(initial.map(([key, value]) => [key, JSON.stringify(value)]));
  const read = (key: string): unknown => {
    const value = rows.get(key);
    return value === undefined ? null : JSON.parse(value) as unknown;
  };
  return {
    read,
    readAll: () => [...rows.keys()].map((key) => [key, read(key)] as const),
    write: (key, intent) => { rows.set(key, JSON.stringify(intent)); },
    remove: (key) => { rows.delete(key); },
  };
}

async function settleRecoveryGeneration(input: Parameters<NonNullable<Parameters<typeof handleConnectedServiceRuntimeAuthFailureForSession>[0]['settleSupersedingRuntimeGroupGeneration']>>[0]) {
  const consumer = new ConnectedServiceAuthGroupGenerationConsumer({
    resolveGenerationApplicationScope: async () => ({ status: 'supported', scope: 'per_session_runtime', ownerId: 'test-runtime' }),
    verifySharedGenerationApplication: async () => null,
    // Provider application and runner notification are external boundaries.
    applyCommittedGeneration: async ({ committedGeneration }) => ({
      reconciliationDisposition: 'converged', errorCode: null,
      providerAdoptedTarget: { ...committedGeneration.decisionCommittedTarget,
        proof: { status: 'verified', source: 'codex_app_server', providerAccountId: 'test-account',
          credentialRevision: committedGeneration.decisionCommittedTarget.credentialRevision } },
    }),
    notifyCurrentGroupTruth: async () => ({ ok: true }),
  });
  return await settleSupersedingRuntimeAuthGenerationForSource({ ...input,
    recovery: { status: 'switch_attempted', result: input.result },
    consumeCommittedAuthGroupGeneration: (value) => consumer.consume(value),
  });
}

describe('RuntimeAuthRecoveryScheduler', () => {
  it.each([
    new ConnectedServiceAuthGroupRuntimeStateRevisionConflictError(2),
    new ConnectedServiceAuthGroupGenerationConflictError(2),
  ])('retries concurrent auth-group writes through the existing backoff (%s)', async (conflict) => {
    let nowMs = 1_000;
    let attempts = 0;
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => nowMs,
      baseBackoffMs: 100, jitterMs: () => 0,
      recover: async () => {
        // A competing server write won again on the first recovery attempt.
        if (attempts++ === 0) throw conflict;
        return { status: 'credential_refreshed' };
      },
    });
    try {
      await expect(scheduler.enqueueHandlerFailure({ sessionId: 'concurrent-group-write',
        classification: classification(), switchesThisTurn: 0, error: conflict,
      })).resolves.toMatchObject({ status: 'scheduled', retryable: true });
      await expect(scheduler.wake({ sessionId: 'concurrent-group-write', reason: 'manual' }))
        .resolves.toMatchObject({ status: 'waiting' });
      expect(scheduler.readForSession('concurrent-group-write')[0]).toMatchObject({
        status: 'waiting', attemptCount: 1, nextRetryAtMs: 1_200,
        lastError: conflict.message, lastErrorClassification: { kind: 'dependency_unavailable', retryable: true },
      });
      nowMs = 1_200;
      await scheduler.wake({ sessionId: 'concurrent-group-write', reason: 'manual' });
      expect(scheduler.readForSession('concurrent-group-write')[0]).toMatchObject({ status: 'resumed_awaiting_proof' });
    } finally { scheduler.dispose(); }
  });

  it('retains the failed ai1 turn through batiplus adoption, daemon replacement, retry and outbox replay', async () => {
    const durableStore = createSerializedRecoveryStore();
    const sessionId = 'ai1-failed-turn';
    const failure = classificationFor({ serviceId: 'claude-subscription', groupId: 'claude-pool',
      profileId: 'ai1', groupGeneration: 1, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      sourceProviderAccountId: 'account-ai1', sourceProviderOrganizationId: 'org-ai1',
      providerLimitId: 'five_hour', resetsAtMs: 100_000 });
    let current: ConnectedServiceAuthGroupSwitchState = {
      serviceId: 'claude-subscription', groupId: 'claude-pool', activeProfileId: 'ai1', generation: 1,
      runtimeStateRevision: 0, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, strategy: 'priority', autoSwitch: true },
      members: ['ai1', 'batiplus_ai'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map([['batiplus_ai', {
        quotaSnapshot: { capturedAtMs: 1_000, effectiveRemainingPercent: 98 },
      }]]),
    };
    const blockedProfiles: string[] = [];
    const continuations: string[] = [];
    const retriedFailures: ConnectedServiceRuntimeFailureClassification[] = [];
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 1_000,
      quotaFreshnessMs: 60_000, loadState: async () => current,
      // Group persistence and provider application are genuine external boundaries.
      recordObservedFailureState: async ({ observedProfileId }) => {
        if (!observedProfileId) throw new Error('Expected an attributed failed profile');
        blockedProfiles.push(observedProfileId);
      },
      commitSwitch: async ({ toProfileId }) => (current = { ...current, activeProfileId: toProfileId,
        generation: 2, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb' }),
      applyGeneration: async () => ({ mode: 'hot_apply' }),
    });
    const tracked = { startedBy: 'daemon', happySessionId: sessionId, pid: 123 } satisfies TrackedSession;
    const handlerDeps = {
      getChildren: () => [tracked], switchCoordinator: coordinator,
      resolveRegisteredRuntimeAuthFailureSource: () => {
        if (!current.activeProfileId) throw new Error('Expected an active registered profile');
        return { serviceId: 'claude-subscription' as const,
          groupId: 'claude-pool', profileId: current.activeProfileId, generation: current.generation,
          credentialRevision: current.credentialRevision ?? null };
      },
      settleSupersedingRuntimeGroupGeneration: settleRecoveryGeneration,
      continueAfterRuntimeAuthSwitch: async ({ target }: Parameters<NonNullable<Parameters<typeof handleConnectedServiceRuntimeAuthFailureForSession>[0]['continueAfterRuntimeAuthSwitch']>>[0]) => {
        continuations.push(target?.profileId ?? 'unknown');
      },
    };
    const makeScheduler = () => new RuntimeAuthRecoveryScheduler({ durableStore,
      nowMs: () => 1_000, recover: async (input) => {
        retriedFailures.push(input.classification);
        return await handleConnectedServiceRuntimeAuthFailureForSession({ ...handlerDeps, ...input,
          recoveryInvocationSource: input.source });
      } });
    const makeIntake = (scheduler: RuntimeAuthRecoveryScheduler) => createRuntimeAuthFailureReportIntake({
      runtimeAuthRecoveryScheduler: scheduler,
      authorizeConnectedServiceRuntimeAuthFailure: async (input) => await authorizeConnectedServiceRuntimeAuthFailureSource({ ...handlerDeps, ...input }),
      handleConnectedServiceRuntimeAuthFailure: async (input) => await handleConnectedServiceRuntimeAuthFailureForSession({ ...handlerDeps, ...input }),
    });
    const body = { reportId: 'runtime-auth-report:ai1-turn', sessionId, switchesThisTurn: 0, classification: failure };
    const key = buildRuntimeAuthRecoveryKey({ sessionId, ...failure });
    const first = makeScheduler();
    let replacement: RuntimeAuthRecoveryScheduler | undefined;
    try {
      await expect(makeIntake(first)(body)).resolves.toMatchObject({ ok: true });
      expect(first.readByKeyPassive(key)).toMatchObject({ classification: failure,
        profileId: 'ai1', status: 'resumed_awaiting_proof', pendingTargetProfileId: 'batiplus_ai', pendingTargetGeneration: 2 });
      first.dispose();
      replacement = makeScheduler();
      expect(replacement.hydratePassive()).toEqual([expect.objectContaining({ classification: failure,
        profileId: 'ai1', pendingTargetProfileId: 'batiplus_ai', pendingTargetGeneration: 2 })]);
      await replacement.wakeByKey({ recoveryKey: key, reason: 'manual' });
      await expect(makeIntake(replacement)(body)).resolves.toMatchObject({ ok: true });
      expect(retriedFailures).toEqual([expect.objectContaining(failure)]);
      expect(replacement.readByKeyPassive(key)).toMatchObject({ classification: failure,
        profileId: 'ai1', pendingTargetProfileId: 'batiplus_ai', pendingTargetGeneration: 2 });
      expect(blockedProfiles.length).toBeGreaterThan(0);
      expect(blockedProfiles.every((profileId) => profileId === 'ai1')).toBe(true);
      expect(continuations).toContain('batiplus_ai');
      expect(continuations.every((profileId) => profileId === 'batiplus_ai')).toBe(true);
    } finally { first.dispose(); replacement?.dispose(); }
  });

  it('starts a new failure attempt when provider-reported organization evidence changes', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000,
      recover: async () => ({ status: 'credential_refreshed' }) });
    try {
      const first = await scheduler.beginClassifiedFailure({ sessionId: 'changed-provider-evidence',
        reportId: 'runtime-auth-report:org-ai1', switchesThisTurn: 0,
        classification: classificationFor({ providerReportedOrganizationId: 'org-ai1' }) });
      const changed = await scheduler.beginClassifiedFailure({ sessionId: 'changed-provider-evidence',
        reportId: 'runtime-auth-report:org-batiplus', switchesThisTurn: 0,
        classification: classificationFor({ providerReportedOrganizationId: 'org-batiplus' }) });
      expect(changed.attemptId).not.toBe(first.attemptId);
      expect(scheduler.read('changed-provider-evidence')).toMatchObject({ attemptId: changed.attemptId,
        classification: { providerReportedOrganizationId: 'org-batiplus' } });
    } finally { scheduler.dispose(); }
  });

  it('hydrates the released 0.2.18 and 0.2.19 intent shape without replacing the failed identity with its pending target', async () => {
    const failure = classificationFor({ serviceId: 'claude-subscription', groupId: 'claude-pool', profileId: 'ai1',
      groupGeneration: 1, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      sourceProviderAccountId: 'account-ai1', sourceProviderOrganizationId: 'org-ai1',
      providerLimitId: 'five_hour', resetsAtMs: 100_000 });
    const key = buildRuntimeAuthRecoveryKey({ sessionId: 'released-failure', ...failure });
    // Producer basis: CLI 0.2.18 (0895032a51), CLI 0.2.19 (93147767e4).
    // Both releases have identical enqueue and file-snapshot writers. This v2 shape
    // contains no new-reader-only additions and crosses a JSON serialization boundary.
    const durableStore = createSerializedRecoveryStore([[key, {
      v: 2, attemptId: 'runtime-auth-attempt:released-failure', lastSettledTransition: 'working',
      sessionId: 'released-failure', serviceId: 'claude-subscription', profileId: 'ai1', groupId: 'claude-pool',
      resumePromptMode: 'off', status: 'resumed_awaiting_proof', armedAtMs: 1_000, nextRetryAtMs: 2_000,
      attemptCount: 0, maxAttempts: 5, switchesThisTurn: 0, classification: failure,
      failurePhase: 'handler', failureReason: 'source_tuple_superseded',
      lastError: 'recovery_unproven_awaiting_provider_outcome',
      lastErrorClassification: { kind: 'rate_limited', retryable: true },
      pendingTargetProfileId: 'batiplus_ai', pendingTargetGeneration: 2, terminalAtMs: null, terminalReason: null,
    }]]);
    let retried: ConnectedServiceRuntimeFailureClassification | undefined;
    const scheduler = new RuntimeAuthRecoveryScheduler({ durableStore, nowMs: () => 2_000,
      recover: async (input) => { retried = input.classification; return { status: 'credential_refreshed' }; } });
    try {
      expect(scheduler.hydratePassive()).toEqual([expect.objectContaining({
        classification: expect.objectContaining(failure), profileId: 'ai1',
        pendingTargetProfileId: 'batiplus_ai', pendingTargetGeneration: 2,
      })]);
      expect(retried).toBeUndefined();
      await scheduler.wakeByKey({ recoveryKey: key, reason: 'manual' });
      expect(retried).toMatchObject(failure);
      expect(scheduler.readByKeyPassive(key)).toMatchObject({ profileId: 'ai1',
        classification: failure, pendingTargetProfileId: 'batiplus_ai', pendingTargetGeneration: 2 });
    } finally { scheduler.dispose(); }
  });

  it.each([
    { reason: 'deadline_exceeded', retryAtMs: undefined },
    { reason: 'probe_unavailable', retryAtMs: 90_000 },
  ] as const)('recovers a hard limit through incomplete quota probes ($reason)', async ({ reason, retryAtMs }) => {
    let nowMs = 1_000;
    const failure = classificationFor({ resetsAtMs: 604_800_000 });
    let current: ConnectedServiceAuthGroupSwitchState = {
      serviceId: 'openai-codex', groupId: 'team', activeProfileId: 'primary',
      generation: 1, runtimeStateRevision: 0,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, strategy: 'priority', autoSwitch: true },
      members: ['primary', 'backup'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map(),
    };
    let commits = 0;
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => nowMs, quotaFreshnessMs: 60_000,
      loadState: async () => current,
      // Provider/server probe boundary has not produced a complete group observation.
      probeQuotaSnapshotsForGroup: async ({ profileIds }) => ({ status: 'incomplete', reason,
        requestedProfileCount: profileIds.length, completedProfileCount: 0, completedProfileIds: [],
        ...(retryAtMs === undefined ? {} : { retryAtMs }),
      }),
      commitSwitch: async ({ toProfileId }) => {
        commits += 1;
        current = { ...current, activeProfileId: toProfileId, generation: current.generation + 1 };
        return current;
      },
      applyGeneration: async () => ({ mode: 'hot_apply' }),
    });
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => nowMs,
      recover: async () => ({ status: 'switch_attempted', result: await coordinator.switchAfterClassifiedFailure({
        serviceId: 'openai-codex', groupId: 'team', sessionId: 'probe-wait',
        observedProfileId: 'primary', reason: 'usage_limit', resetsAtMs: failure.resetsAtMs,
      }) }),
    });
    try {
      await scheduler.enqueueHandlerFailure({ sessionId: 'probe-wait', classification: failure, switchesThisTurn: 0,
        error: Object.assign(new Error('network unavailable'), { code: 'ECONNRESET' }) });
      nowMs = 3_000;
      const recoveryKey = buildRuntimeAuthRecoveryKey({ sessionId: 'probe-wait', ...failure });
      await scheduler.wakeByKey({ recoveryKey, reason: 'manual' });
      expect(commits).toBe(1);
      expect(current).toMatchObject({ activeProfileId: 'backup', generation: 2 });
      expect(scheduler.readByKeyPassive(recoveryKey)).toMatchObject({
        status: 'resumed_awaiting_proof', pendingTargetProfileId: 'backup', pendingTargetGeneration: 2,
      });
    } finally { scheduler.dispose(); }
  });

  it.each([
    { remainingPercent: 60, incomplete: false },
    { remainingPercent: 0, incomplete: false },
    { remainingPercent: 60, incomplete: true },
  ])('keeps a known-exhausted replacement blocked until usable quota evidence arrives ($remainingPercent percent, incomplete=$incomplete)', async ({ remainingPercent, incomplete }) => {
    let nowMs = 1_000;
    let publishFreshEvidence = false;
    const probes: ReadonlyArray<string>[] = [];
    const failure = classificationFor({ profileId: 'primary', groupGeneration: 1, resetsAtMs: 604_800_000,
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', recoveryAction: { kind: 'quota_recovery_required' } });
    let current: ConnectedServiceAuthGroupSwitchState = {
      serviceId: 'openai-codex', groupId: 'team', activeProfileId: 'backup', generation: 2,
      runtimeStateRevision: 0, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, strategy: 'priority', autoSwitch: true,
        preTurnProbeMode: 'always_for_group' },
      members: ['primary', 'backup'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map<string, ConnectedServiceAuthGroupMemberRuntimeState>([['backup', {
        quotaSnapshot: { capturedAtMs: 1, effectiveRemainingPercent: 0, exhausted: true },
      }]]),
    };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => nowMs,
      quotaFreshnessMs: 60_000, loadState: async () => current,
      // Quota probing reads provider/server state at a genuine external boundary.
      probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
        probes.push(profileIds);
        if (!publishFreshEvidence && incomplete) return {
          status: 'incomplete', requestedProfileCount: 1, completedProfileCount: 0,
          completedProfileIds: [], reason: 'probe_unavailable',
        };
        if (publishFreshEvidence) current = { ...current, memberStatesByProfileId: new Map([['backup', {
          quotaSnapshot: { capturedAtMs: nowMs, effectiveRemainingPercent: remainingPercent, exhausted: remainingPercent === 0,
            meters: [{ meterId: 'weekly', limitCategory: 'usage_limit', remainingPct: remainingPercent, resetAtMs: 180_000, providerLimitId: null }] },
          ...(remainingPercent === 0 ? { quotaExhaustedUntilMs: 180_000 } : {}),
        }]]) };
        return undefined;
      },
      commitSwitch: async () => { throw new Error('Observation must not select another member'); },
      applyGeneration: async () => { throw new Error('Observation must not reapply the switch'); },
    });
    let continuations = 0;
    let recovered: unknown;
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => nowMs,
      recover: async (input) => {
        recovered = await handleConnectedServiceRuntimeAuthFailureForSession({ ...input,
          recoveryInvocationSource: input.source,
          getChildren: () => [{ startedBy: 'daemon', happySessionId: 'quota-recheck', pid: 123 }],
          switchCoordinator: coordinator,
          resolveRegisteredRuntimeAuthFailureSource: () => ({ serviceId: 'openai-codex', groupId: 'team', profileId: 'backup', generation: 2,
            credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb' }),
          continueAfterRuntimeAuthSwitch: async () => { continuations += 1; },
        });
        return recovered;
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({ sessionId: 'quota-recheck', ...failure });
    try {
      await scheduler.enqueueHandlerFailure({ sessionId: 'quota-recheck', classification: failure, switchesThisTurn: 0,
        error: Object.assign(new Error('network unavailable'), { code: 'ECONNRESET' }) });
      nowMs = 3_000;
      await scheduler.wakeByKey({ recoveryKey, reason: 'manual' });
      expect(continuations).toBe(0);
      expect(recovered).toMatchObject({ status: 'switch_attempted' });
      expect(scheduler.readByKeyPassive(recoveryKey)).toMatchObject({ status: 'waiting' });
      expect(scheduler.readByKeyPassive(recoveryKey)?.nextRetryAtMs).toBeGreaterThan(nowMs);
      expect(recovered).toMatchObject({ result: { status: 'no_eligible_member' } });
      nowMs = 33_000;
      publishFreshEvidence = true;
      await scheduler.wakeByKey({ recoveryKey, reason: 'manual' });
      expect(probes).toEqual([['backup'], ['backup']]);
      if (remainingPercent > 0) {
        expect(continuations).toBe(1);
        expect(scheduler.readByKeyPassive(recoveryKey)).toMatchObject({ status: 'resumed_awaiting_proof', pendingTargetProfileId: 'backup' });
      } else {
        expect(continuations).toBe(0);
        expect(scheduler.readByKeyPassive(recoveryKey)).toMatchObject({ status: 'waiting', nextRetryAtMs: 180_000 });
      }
    } finally { scheduler.dispose(); }
  });

  it.each([
    { ordinarySwitch: false, settle: true },
    { ordinarySwitch: true, settle: true },
    { ordinarySwitch: true, settle: false },
  ])('tracks redirected settlement proof without accepting genuine supersession (ordinarySwitch=$ordinarySwitch, settle=$settle)', async ({ ordinarySwitch, settle }) => {
    const effects: string[] = [];
    const targetD = { serviceId: 'openai-codex' as const, groupId: 'team', profileId: 'D', generation: 4,
      credentialRevision: 'csr_dddddddddddddddddddddd' };
    let state: ConnectedServiceAuthGroupSwitchState = {
      serviceId: 'openai-codex', groupId: 'team', activeProfileId: ordinarySwitch ? 'A' : 'C', generation: ordinarySwitch ? 1 : 3,
      runtimeStateRevision: 0, credentialRevision: ordinarySwitch ? 'csr_aaaaaaaaaaaaaaaaaaaaaa' : 'csr_cccccccccccccccccccccc',
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, strategy: 'priority', autoSwitch: true },
      members: ['A', 'B', 'C', 'D'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map(['B', 'C'].map((profileId) => [profileId,
        { quotaSnapshot: { capturedAtMs: 1_000, effectiveRemainingPercent: 60 } }])),
    };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 1_000,
      quotaFreshnessMs: 60_000, loadState: async () => state,
      // Server state and provider application boundaries advance truth during A→B application.
      commitSwitch: async ({ toProfileId }) => {
        effects.push(`select-${toProfileId}`);
        state = { ...state, activeProfileId: toProfileId, generation: 2, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbb' };
        return state;
      },
      applyGeneration: async ({ activeProfileId }) => {
        effects.push(`apply-${activeProfileId}`);
        state = { ...state, activeProfileId: 'C', generation: 3, credentialRevision: 'csr_cccccccccccccccccccccc' };
        return { mode: 'hot_apply' };
      },
    });
    const consumer = new ConnectedServiceAuthGroupGenerationConsumer({
      resolveGenerationApplicationScope: async () => ({ status: 'supported', scope: 'per_session_runtime', ownerId: 'runner-B' }),
      verifySharedGenerationApplication: async () => null,
      applyCommittedGeneration: async ({ committedGeneration }) => {
        effects.push(`apply-${committedGeneration.decisionCommittedTarget.profileId}`);
        return committedGeneration.decisionCommittedTarget.profileId === 'C'
          ? { reconciliationDisposition: 'superseded_after_apply', errorCode: null,
              authoritativeGeneration: buildConnectedServiceAuthGroupCommittedGenerationFact({
                decisionId: 'current-D', provenance: 'reconciliation', decisionCommittedTarget: targetD }) }
          : { reconciliationDisposition: 'converged', errorCode: null, providerAdoptedTarget: { ...targetD,
              proof: { status: 'verified', source: 'codex_app_server', providerAccountId: 'account-D',
                credentialRevision: targetD.credentialRevision } } };
      },
      notifyCurrentGroupTruth: async ({ currentTruth }) => { effects.push(`notify-${'generation' in currentTruth ? currentTruth.generation : 'unavailable'}`); return { ok: true }; },
    });
    const failure = classificationFor({ profileId: 'A', groupGeneration: 1, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' });
    let continuedTarget: unknown;
    let recovered: unknown;
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000,
      recover: async (input) => {
        recovered = await handleConnectedServiceRuntimeAuthFailureForSession({ ...input,
          getChildren: () => [{ startedBy: 'daemon', happySessionId: 'redirected-recovery', pid: 123 }],
          switchCoordinator: coordinator, recoveryInvocationSource: 'scheduler_retry',
          resolveRegisteredRuntimeAuthFailureSource: () => ({ serviceId: 'openai-codex', groupId: 'team',
            generation: ordinarySwitch ? 1 : 2, profileId: ordinarySwitch ? 'A' : 'B',
            credentialRevision: ordinarySwitch ? 'csr_aaaaaaaaaaaaaaaaaaaaaa' : 'csr_bbbbbbbbbbbbbbbbbb' }),
          settleSupersedingRuntimeGroupGeneration: !settle ? undefined : async ({ result, ...source }) => await settleSupersedingRuntimeAuthGenerationForSource({
            ...source, recovery: { status: 'switch_attempted', result }, consumeCommittedAuthGroupGeneration: (value) => consumer.consume(value) }),
          continueAfterRuntimeAuthSwitch: async ({ target }) => { continuedTarget = target; effects.push(`continue-${target?.profileId}`); },
        });
        return recovered;
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({ sessionId: 'redirected-recovery', ...failure });
    try {
      await scheduler.enqueueHandlerFailure({ sessionId: 'redirected-recovery', classification: failure, switchesThisTurn: 0,
        error: Object.assign(new Error('endpoint unavailable'), { code: 'ECONNRESET' }) });
      await scheduler.wakeByKey({ recoveryKey, reason: 'manual' });
      const intent = scheduler.readByKeyPassive(recoveryKey)!;
      if (!settle) {
        expect(effects).toEqual(['select-B', 'apply-B']);
        expect(continuedTarget).toBeUndefined();
        expect(recovered).toMatchObject({ status: 'switch_attempted', result: { status: 'superseded_after_apply' } });
        expect(intent).toMatchObject({ status: 'cancelled', terminalReason: 'superseded_after_apply' });
        expect(intent.pendingTargetProfileId ?? null).toBeNull();
        expect(intent.pendingTargetGeneration ?? null).toBeNull();
        expect(listProviderActivityRecoveryIdentitiesFromRuntimeBindings([targetD], [intent])).toEqual([]);
        return;
      }
      expect(effects).toEqual([...(ordinarySwitch ? ['select-B', 'apply-B'] : []), 'apply-C', 'apply-D', 'notify-4', 'continue-D']);
      expect(continuedTarget).toMatchObject({ profileId: 'D', generation: 4 });
      expect.soft(recovered).toMatchObject({ status: 'switch_attempted', result: { status: 'observed_generation', activeProfileId: 'D', generation: 4,
        credentialRevision: targetD.credentialRevision } });
      expect(intent).toMatchObject({ status: 'resumed_awaiting_proof', pendingTargetProfileId: 'D', pendingTargetGeneration: 4 });
      const activityIdentities = listProviderActivityRecoveryIdentitiesFromRuntimeBindings([targetD], [intent]);
      expect(activityIdentities).toEqual([
        { serviceId: 'openai-codex', selectionKind: 'group', groupId: 'team', profileId: 'D', targetGeneration: 4,
          failureFingerprint: intent.attemptId },
      ]);
      expect(listProviderActivityRecoveryIdentitiesFromRuntimeBindings([{ ...targetD, profileId: 'C', generation: 3 }], [intent])).toEqual([]);
      for (const identity of activityIdentities) {
        await scheduler.markProviderOutcomeProofByKey({ recoveryKey, proofKind: 'provider_activity',
          expectedAttemptId: identity.failureFingerprint, observedAtMs: 1_001 });
      }
      expect(scheduler.readByKeyPassive(recoveryKey)).toMatchObject({ status: 'recovered' });
    } finally { scheduler.dispose(); }
  });

  it.each([true, false])('settles current C before continuing a failed-A recovery whose runner is settled on B (proof=%s)', async (proof) => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    const effects: string[] = [];
    const state: ConnectedServiceAuthGroupSwitchState = {
      serviceId: 'openai-codex', groupId: 'team', activeProfileId: 'C', generation: 3,
      runtimeStateRevision: 0, credentialRevision: 'csr_cccccccccccccccccccccc',
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, strategy: 'priority', autoSwitch: true },
      members: ['A', 'B', 'C'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map([['C', { quotaSnapshot: { capturedAtMs: 1_000, effectiveRemainingPercent: 60 } }]]),
    };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 1_000,
      quotaFreshnessMs: 60_000, loadState: async () => state,
      commitSwitch: async () => { effects.push('unexpected-selection'); return state; },
      applyGeneration: async () => { effects.push('unexpected-switch-apply'); return { mode: 'hot_apply' }; },
    });
    // Provider application / runner truth notification are the actual external boundaries.
    const consumer = new ConnectedServiceAuthGroupGenerationConsumer({
      resolveGenerationApplicationScope: async () => ({ status: 'supported', scope: 'per_session_runtime', ownerId: 'runner-B' }),
      verifySharedGenerationApplication: async () => null,
      applyCommittedGeneration: async ({ committedGeneration }) => {
        effects.push('apply-C'); entered.resolve(); await release.promise;
        return proof ? {
          reconciliationDisposition: 'converged' as const, errorCode: null,
          providerAdoptedTarget: { ...committedGeneration.decisionCommittedTarget,
            proof: { status: 'verified' as const, source: 'codex_app_server', providerAccountId: 'account-C',
              credentialRevision: 'csr_cccccccccccccccccccccc' } },
        } : { reconciliationDisposition: 'failed' as const, errorCode: 'recipient_not_adopted' };
      },
      notifyCurrentGroupTruth: async () => { effects.push('notify-C'); return { ok: true }; },
    });
    const pending = handleConnectedServiceRuntimeAuthFailureForSession({
      getChildren: () => [{ startedBy: 'daemon', happySessionId: 'stopped-ABC', pid: 123 }],
      switchCoordinator: coordinator, sessionId: 'stopped-ABC', switchesThisTurn: 999,
      recoveryInvocationSource: 'scheduler_retry',
      classification: classificationFor({ profileId: 'A', groupGeneration: 1, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' }),
      resolveRegisteredRuntimeAuthFailureSource: () => ({ serviceId: 'openai-codex', groupId: 'team', profileId: 'B',
        generation: 2, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbb' }),
      settleSupersedingRuntimeGroupGeneration: async ({ result, ...source }) => await settleSupersedingRuntimeAuthGenerationForSource({
        ...source, recovery: { status: 'switch_attempted', result },
        consumeCommittedAuthGroupGeneration: (input) => consumer.consume(input),
      }),
      continueAfterRuntimeAuthSwitch: async () => { effects.push('continue-C'); },
    });
    const outcome = pending.then((value) => ({ value }), (error: unknown) => ({ error }));
    try {
      await Promise.race([entered.promise, outcome]);
      expect(effects).toEqual(['apply-C']);
      release.resolve();
      const result = await outcome;
      if (proof) {
        expect(result).toHaveProperty('value');
        expect(effects).toEqual(['apply-C', 'notify-C', 'continue-C']);
      } else {
        expect(result).toHaveProperty('error');
        expect(effects).toEqual(['apply-C']);
      }
    } finally { release.resolve(); await outcome; }
  });

  it.each([
    { initialMode: 'hot_apply', interrupted: true },
    { initialMode: 'spawn_next_turn', interrupted: true },
    { initialMode: 'hot_apply', interrupted: false },
    { initialMode: 'spawn_next_turn', interrupted: false },
  ] as const)('resumes interrupted initial custody with the consumed Pending identity after daemon replacement ($initialMode, interrupted=$interrupted)', async ({ initialMode, interrupted }) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-continuation-replacement-'));
    const initialDelivered = createDeferred<void>();
    const releaseInitial = createDeferred<void>();
    const consumedIds = new Set<string>();
    let deliveries = 0;
    let sendAttempts = 0;
    const credentials = { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
    let state: ConnectedServiceAuthGroupSwitchState = {
      serviceId: 'openai-codex', groupId: 'team', activeProfileId: 'primary', generation: 1, runtimeStateRevision: 0,
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, strategy: 'priority', autoSwitch: true },
      members: ['primary', 'backup'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map([['backup', { quotaSnapshot: { capturedAtMs: 1_000, effectiveRemainingPercent: 60 } }]]),
    };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 1_000,
      quotaFreshnessMs: 60_000, loadState: async () => state,
      commitSwitch: async () => {
        state = { ...state, activeProfileId: 'backup', generation: 2, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb' };
        return state;
      },
      applyGeneration: async () => ({ mode: initialMode }),
    });
    const tracked: TrackedSession = { startedBy: 'daemon', happySessionId: 'stopped-replacement', pid: 123,
      spawnOptions: { directory: '/tmp/project', environmentVariables: {
        HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{ kind: 'group', serviceId: 'openai-codex',
          groupId: 'team', activeProfileId: 'primary', fallbackProfileId: 'primary', generation: 1 }]),
      } } };
    const adoptCommittedRuntime = () => {
      tracked.spawnOptions = { directory: '/tmp/project', environmentVariables: {
        HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{ kind: 'group', serviceId: 'openai-codex',
          groupId: 'team', activeProfileId: 'backup', fallbackProfileId: 'backup', generation: 2 }]),
      } };
    };
    const handle = async (input: { sessionId: string; classification: ConnectedServiceRuntimeFailureClassification;
      switchesThisTurn: number; interruptedOriginId?: string; source?: 'scheduler_retry' }) => {
      // A fresh dispatcher models replacement; the network's consumed-row identity remains durable.
      const dispatcher = createConnectedServiceContinuationMessageDispatcher({ credentials,
        sendMessage: async ({ localId }) => {
          sendAttempts += 1;
          if (!localId) throw new Error('Expected Pending identity');
          if (!consumedIds.has(localId)) { consumedIds.add(localId); deliveries += 1; }
          if (sendAttempts === 1) {
            initialDelivered.resolve();
            if (interrupted) await releaseInitial.promise;
          }
          return { ok: true, sessionId: input.sessionId, localId, waited: false };
        },
      });
      return await handleConnectedServiceRuntimeAuthFailureForSession({
        ...input, getChildren: () => [tracked], switchCoordinator: coordinator,
        settleSupersedingRuntimeGroupGeneration: settleRecoveryGeneration,
        recoveryInvocationSource: input.source ?? 'daemon_report',
        restartSession: async () => { adoptCommittedRuntime(); },
        continueAfterRuntimeAuthSwitch: async ({ attemptId }) => {
          adoptCommittedRuntime();
          const origin = resolveConnectedServiceContinuationOriginId({ source: input.source ?? 'daemon_report',
            activeTurnId: input.source ? null : 'old-failed-turn', reportId: input.interruptedOriginId });
          if (!origin) throw new Error('Expected continuation origin');
          await dispatcher.enqueueInterruptedOriginContinuation({ sessionId: input.sessionId, attemptId,
            interruptedOriginId: origin, interruption: 'provider_failed_turn', resumePromptMode: 'standard' });
        },
      });
    };
    const makeScheduler = () => createRuntimeAuthRecoverySchedulerForDaemon({ activeServerDir: dir,
      nowMs: () => 1_000, recover: handle }).scheduler;
    const first = makeScheduler();
    let replacement: RuntimeAuthRecoveryScheduler | undefined;
    let pendingIntake: Promise<unknown> | undefined;
    try {
      const intake = createRuntimeAuthFailureReportIntake({ runtimeAuthRecoveryScheduler: first,
        handleConnectedServiceRuntimeAuthFailure: handle });
      pendingIntake = intake({ reportId: 'runtime-auth-report:replacement', sessionId: tracked.happySessionId!,
        switchesThisTurn: 0, classification: classification() });
      await initialDelivered.promise;
      if (!interrupted) await pendingIntake;
      expect(deliveries).toBe(1);
      const original = first.read(tracked.happySessionId!);
      expect(original).toMatchObject(interrupted
        ? { status: 'waiting', lastSettledTransition: 'working', nextRetryAtMs: null }
        : { status: 'resumed_awaiting_proof' });
      // Readiness in the same process must leave the live in-band owner alone.
      first.hydrate();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(sendAttempts).toBe(1);
      first.dispose();
      replacement = makeScheduler();
      expect(sendAttempts).toBe(1);
      if (interrupted) replacement.hydrate();
      else await replacement.wakeByKey({ recoveryKey: buildRuntimeAuthRecoveryKey({
        sessionId: tracked.happySessionId!, ...classification(),
      }), reason: 'manual' });
      await vi.waitFor(() => expect(sendAttempts).toBe(2));
      await vi.waitFor(() => expect(replacement!.readByKeyPassive(buildRuntimeAuthRecoveryKey({
        sessionId: tracked.happySessionId!, ...classification(),
      }))).toMatchObject({ attemptId: original?.attemptId, status: 'resumed_awaiting_proof' }));
      expect(deliveries).toBe(1);
      expect(consumedIds.size).toBe(1);
      expect(sendAttempts).toBe(2);
      expect(replacement.read(tracked.happySessionId!)).toMatchObject({ status: 'resumed_awaiting_proof' });
    } finally {
      first.dispose(); replacement?.dispose(); releaseInitial.resolve();
      await pendingIntake;
      await rm(dir, { recursive: true, force: true });
    }
  });
  it.each([
    { eligible: true, source: 'selection' },
    { eligible: false, source: 'selection' },
    { eligible: true, source: 'registry' },
    { eligible: false, source: 'registry' },
    { eligible: true, source: 'predecessor' },
    { eligible: false, source: 'predecessor' },
    { eligible: true, source: 'returned_to_failed_member' },
  ] as const)('retains a stopped pool recovery through pool changes ($source, eligible=$eligible)', async ({ eligible, source }) => {
    const failure = classificationFor(source === 'selection' || source === 'returned_to_failed_member' ? {} : {
      groupGeneration: 1,
      credentialRevision: source === 'registry' ? 'csr_aaaaaaaaaaaaaaaaaaaaaa' : null,
      recoveryAction: { kind: 'quota_recovery_required' },
    });
    const activeProfileId = source === 'returned_to_failed_member' ? 'primary' : 'backup';
    let current: ConnectedServiceAuthGroupSwitchState = {
      serviceId: 'openai-codex', groupId: 'team', activeProfileId, generation: 2,
      runtimeStateRevision: 0, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, strategy: 'priority', autoSwitch: true },
      members: [
        { profileId: 'primary', priority: 1, createdAtMs: 1, enabled: true },
        { profileId: 'backup', priority: 2, createdAtMs: 2, enabled: true },
      ],
      memberStatesByProfileId: new Map<string, ConnectedServiceAuthGroupMemberRuntimeState>([
        ['primary', source === 'returned_to_failed_member'
          ? { quotaSnapshot: { capturedAtMs: 20_000, effectiveRemainingPercent: 60 } }
          : { exhaustedUntilMs: 100_000 }],
        ['backup', { quotaSnapshot: { capturedAtMs: 20_000, effectiveRemainingPercent: eligible ? 60 : 0 } }],
      ]),
    };
    const effects: string[] = [];
    const recordObservedFailureState = vi.fn<NonNullable<ConstructorParameters<typeof ConnectedServiceAuthGroupSwitchCoordinator>[0]['recordObservedFailureState']>>(async (failure) => {
      effects.push('record-failure');
      if (!failure.observedProfileId) throw new Error('Expected the failed account');
      // Persistence is the boundary; use the real projection to invalidate old positive quota evidence.
      const state = buildObservedFailureMemberRuntimeState({
        ...failure, existing: current.memberStatesByProfileId.get(failure.observedProfileId) ?? null,
        policy: current.policy, retryAtMs: failure.resetsAtMs ?? null,
        planType: failure.planType, observedAtMs: 20_000,
      });
      current = { ...current, memberStatesByProfileId: new Map(current.memberStatesByProfileId)
        .set(failure.observedProfileId, state) };
    });
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 20_000,
      quotaFreshnessMs: 60_000, loadState: async () => current,
      commitSwitch: async () => { effects.push('commit'); return current; },
      applyGeneration: async () => { effects.push('apply'); return { mode: 'hot_apply' }; },
      recordObservedFailureState,
    });
    const tracked = {
      startedBy: 'daemon', happySessionId: 'stopped-pool', pid: 123,
      spawnOptions: { directory: '/tmp/project', environmentVariables: {
        HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
          kind: 'group', serviceId: 'openai-codex', groupId: 'team', activeProfileId: 'backup', fallbackProfileId: 'backup', generation: 2,
        }]),
      } },
    } satisfies TrackedSession;
    let continuedProfile: string | null = null;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 20_000,
      recover: async (input) => await handleConnectedServiceRuntimeAuthFailureForSession({
        ...input, recoveryInvocationSource: input.source, getChildren: () => [tracked],
        switchCoordinator: coordinator,
        settleSupersedingRuntimeGroupGeneration: settleRecoveryGeneration,
        ...(source === 'registry' ? {
          resolveRegisteredRuntimeAuthFailureSource: () => ({
            serviceId: 'openai-codex' as const, groupId: 'team', profileId: 'backup',
            generation: 2, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
          }),
        } : {}),
        ...(source === 'predecessor' ? {
          runtimeAuthApply: { directLiveHotAuth: {
            supportsInTurnApply: true, requiresExactRuntimeIdentity: true,
            refreshSelectionResync: 'required' as const,
            authMode: { kind: 'external_token_injection' as const, surface: 'test-recovery' },
          } },
          resolveCurrentRuntimeAuthFailureSource: async () => ({
            serviceId: 'openai-codex' as const, groupId: 'team', profileId: 'backup',
            generation: 2, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
          }),
        } : {}),
        continueAfterRuntimeAuthSwitch: async ({ target }) => { continuedProfile = target?.profileId ?? null; },
      }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({ sessionId: 'stopped-pool', ...failure });
    try {
      await scheduler.enqueueHandlerFailure({
        sessionId: 'stopped-pool', classification: failure, switchesThisTurn: 999,
        error: Object.assign(new Error('network unavailable'), { code: 'ECONNRESET' }),
      });
      await scheduler.wakeByKey({ recoveryKey, reason: 'manual' });
      const returnedToFailedMember = source === 'returned_to_failed_member';
      const resumesReplacement = eligible && !returnedToFailedMember;
      const intent = scheduler.readByKeyPassive(recoveryKey);
      expect(intent).toMatchObject({
        status: resumesReplacement ? 'resumed_awaiting_proof' : 'waiting',
      });
      expect(continuedProfile).toBe(resumesReplacement ? activeProfileId : null);
      if (returnedToFailedMember) {
        // Returning to the failed account supplies no recovery proof. A stopped turn
        // must retain its wait when the normal switch budget prevents another switch.
        expect(intent).toMatchObject({ lastError: 'switch_limit_reached', switchesThisTurn: 999 });
        expect(intent?.nextRetryAtMs ?? 0).toBeGreaterThan(20_000);
        expect(intent?.pendingTargetProfileId ?? null).toBeNull();
        expect(current.activeProfileId).toBe('primary');
        expect(current.memberStatesByProfileId.get('primary')).toMatchObject({ lastFailureKind: 'usage_limit' });
      }
      expect(effects).toEqual(['record-failure']);
      expect(recordObservedFailureState).toHaveBeenCalledWith(expect.objectContaining({
        observedProfileId: failure.profileId,
        reason: failure.kind,
      }));
    } finally { scheduler.dispose(); }
  });

  it('retries real group lease contention without spending provider attempts, then adopts a usable switch', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const leases = new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry({ leaseTimeoutMs: 10 });
    const owner = leases.acquire({ serviceId: 'openai-codex', groupId: 'team' });
    if (owner.kind !== 'owner') throw new Error('Expected group owner');
    let current: ConnectedServiceAuthGroupSwitchState = {
      serviceId: 'openai-codex', groupId: 'team', activeProfileId: 'primary', generation: 1,
      runtimeStateRevision: 0,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, strategy: 'priority', autoSwitch: true },
      members: [
        { profileId: 'primary', priority: 1, createdAtMs: 1, enabled: true },
        { profileId: 'backup', priority: 2, createdAtMs: 2, enabled: true },
      ], memberStatesByProfileId: new Map(),
    };
    // Group state, CAS and application are the remote storage/session boundaries.
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases, nowMs: Date.now, quotaFreshnessMs: 60_000,
      loadState: async () => current,
      commitSwitch: async ({ toProfileId }) => (current = { ...current, activeProfileId: toProfileId, generation: 2 }),
      applyGeneration: async () => ({ mode: 'hot_apply' }),
    });
    const switchGroup = () => coordinator.switchAfterClassifiedFailure({
      sessionId: 'lease-contention', serviceId: 'openai-codex', groupId: 'team',
      reason: 'usage_limit', observedProfileId: 'primary',
    });
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: Date.now, maxAttempts: 2, jitterMs: () => 0,
      recover: async () => ({ status: 'switch_attempted', result: await switchGroup() }),
    });
    try {
      const begun = await scheduler.beginClassifiedFailure({
        sessionId: 'lease-contention', switchesThisTurn: 0, classification: classification(),
      });
      const initial = switchGroup().catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(10);
      const error = await initial;
      expect(error).toBeInstanceOf(Error);
      await expect(scheduler.enqueueHandlerFailure({
        sessionId: 'untyped-lease-message', switchesThisTurn: 0, classification: classification(),
        error: new Error('connected_service_auth_group_switch_lease_expired'),
      })).resolves.toMatchObject({ status: 'terminal_non_retry', retryable: false });
      await expect(scheduler.enqueueHandlerFailure({
        sessionId: 'lease-contention', switchesThisTurn: 0, classification: classification(),
        expectedAttemptId: begun.attemptId, error,
      })).resolves.toMatchObject({ status: 'scheduled', retryable: true, attemptId: begun.attemptId });
      for (const degradedAttemptCount of [1, 2, 3]) {
        const wake = scheduler.wake({ sessionId: 'lease-contention', reason: 'manual', attemptId: begun.attemptId });
        await vi.advanceTimersByTimeAsync(10);
        await expect(wake).resolves.toEqual({ status: 'waiting' });
        expect(scheduler.read('lease-contention')).toMatchObject({
          status: 'waiting', attemptId: begun.attemptId, attemptCount: 0, degradedAttemptCount,
          lastError: 'connected_service_auth_group_switch_lease_expired',
        });
        expect(leases.acquire({ serviceId: 'openai-codex', groupId: 'team' }).kind).toBe('loser');
      }
      owner.finish();
      await expect(scheduler.wake({ sessionId: 'lease-contention', reason: 'manual', attemptId: begun.attemptId }))
        .resolves.toEqual({ status: 'waiting' });
      expect(scheduler.read('lease-contention')).toMatchObject({
        status: 'resumed_awaiting_proof', attemptId: begun.attemptId, attemptCount: 1,
        pendingTargetProfileId: 'backup', pendingTargetGeneration: 2,
      });
    } finally {
      owner.finish(); scheduler.dispose(); vi.useRealTimers();
    }
  });

  it('keeps current issue association when an unscoped legacy observer repeats the same failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-legacy-observer-'));
    const store = createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(join(dir, 'recovery.json'));
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1000, recover: async () => ({}), durableStore: store });
    try {
      const first = await scheduler.beginClassifiedFailure({ reportId: 'runtime-auth-report:first', sessionId: 'legacy-observer', switchesThisTurn: 0,
        classification: classificationFor({ runtimeIssueFingerprint: 'usage-limit:current' }) });
      const repeated = await scheduler.beginClassifiedFailure({ sessionId: 'legacy-observer', switchesThisTurn: 0, classification: classification() });
      expect(repeated).toMatchObject({ attemptId: first.attemptId });
      expect(scheduler.readForSession('legacy-observer')[0]).toMatchObject({
        attemptId: first.attemptId, classification: { runtimeIssueFingerprint: 'usage-limit:current' },
      });
    } finally { scheduler.dispose(); await rm(dir, { recursive: true, force: true }); }
  });

  it.each(['checking', 'waiting'] as const)('coalesces manual mode changes after an existing claim (%s)', async (status) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-claimed-mode-'));
    const store = createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(join(dir, 'recovery.json'));
    const admitted = createDeferred<void>();
    const finish = createDeferred<void>();
    const continueAfterUsageLimitReset = vi.fn(async () => {
      admitted.resolve(); await finish.promise;
      return { ok: true, status: 'continuation_enqueued' };
    });
    const deps = { nowMs: () => 1000, recover: async () => ({}), continueAfterUsageLimitReset, durableStore: store };
    const scheduler = new RuntimeAuthRecoveryScheduler(deps);
    const otherOwner = new RuntimeAuthRecoveryScheduler(deps);
    let timer: Promise<unknown> | null = null;
    try {
      const source = classificationFor({ groupId: null, resetsAtMs: 1000 });
      const begun = await scheduler.beginClassifiedFailure({ sessionId: 'mode-race', switchesThisTurn: 0,
        resumePromptMode: 'standard', classification: source });
      if (!begun.attemptId) throw new Error('Expected armed attempt');
      timer = scheduler.wake({ sessionId: 'mode-race', reason: 'timer' });
      await admitted.promise;
      const key = buildRuntimeAuthRecoveryKey({ sessionId: 'mode-race', ...source });
      // A new report can project waiting while the previous effect still owns its claim.
      await store.transact!(key, (current) => ({ ...current, intent: { ...current.intent!, status }, result: undefined }));
      await otherOwner.wake({ sessionId: 'mode-race', reason: 'manual',
        attemptId: begun.attemptId, resumePromptMode: 'custom' });
      expect(store.read(key)).toMatchObject({ resumePromptMode: 'standard' });
      finish.resolve(); await timer;
      expect(store.read(key)).toMatchObject({ resumePromptMode: 'standard', status: 'resumed_awaiting_proof' });
      expect(continueAfterUsageLimitReset).toHaveBeenCalledOnce();
    } finally { finish.resolve(); await timer; scheduler.dispose(); otherOwner.dispose(); await rm(dir, { recursive: true, force: true }); }
  });

  it.each([0, 27])('continues a profile limit at reset plus %i ms and waits for provider proof', async (offset) => {
    let nowMs = 1_000;
    const pending: string[] = [];
    const dispatcher = createConnectedServiceContinuationMessageDispatcher({
      credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
      // Pending submission is the transport boundary; the real dispatcher owns identity/admission.
      sendMessage: async (request) => {
        pending.push(request.message);
        return { ok: true, sessionId: 'session-reset', localId: request.localId!, waited: false };
      },
    });
    const failure = classificationFor({ serviceId: 'claude-subscription', groupId: null, resetsAtMs: 60_000 });
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      jitterMs: () => 0,
      recover: async () => {
        const action = decideConnectedServiceRecovery({
          actor: 'automatic', issue: failure,
          selection: { kind: 'profile', serviceId: failure.serviceId, profileId: 'primary' },
        });
        return { status: 'recovery_action_required', action: { kind: action.action, reason: 'usage_limit' } };
      },
      continueAfterUsageLimitReset: async (intent) => {
        await dispatcher.enqueueInterruptedOriginContinuation({
          sessionId: intent.sessionId, attemptId: intent.attemptId!, interruptedOriginId: 'failed-turn',
          interruption: 'provider_failed_turn', resumePromptMode: intent.resumePromptMode ?? 'standard',
          recoveryKind: intent.classification.kind,
          afterUsageLimitReset: true,
        });
        return { ok: true, status: 'continuation_enqueued' };
      },
    });
    try {
      await scheduler.beginClassifiedFailure({ sessionId: 'session-reset', switchesThisTurn: 0, classification: failure });
      nowMs = 2_000;
      await scheduler.wake({ sessionId: 'session-reset', reason: 'manual' });
      expect(pending).toEqual([]);
      nowMs = 60_000 + offset;
      await scheduler.wake({ sessionId: 'session-reset', reason: 'timer' });
      expect(pending).toEqual(['Usage limits are lifted. Continue where you left off.']);
      expect(scheduler.readForSession('session-reset')[0]).toMatchObject({ status: 'resumed_awaiting_proof' });
      const recoveryKey = buildRuntimeAuthRecoveryKey({ sessionId: 'session-reset', serviceId: failure.serviceId, profileId: 'primary', groupId: null });
      await scheduler.markProviderOutcomeProofByKey({ recoveryKey, proofKind: 'provider_activity' });
      expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'recovered' });
    } finally { scheduler.dispose(); }
  });

  it('selects local waiting attempts by the failed account, organization and group generation', async () => {
    const nowMs = 1000;
    const continueAfterUsageLimitReset = vi.fn(async (_intent: RuntimeAuthRecoveryIntent) => ({
      ok: true, status: 'continuation_enqueued',
    }));
    const recover = vi.fn(async (_input: { sessionId: string }) => ({
      status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' },
    }));
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      recover,
      continueAfterUsageLimitReset,
    });
    const otherMachine = new RuntimeAuthRecoveryScheduler({ nowMs: () => nowMs, recover: async () => ({ status: 'daemon_lifecycle_unavailable' }) });
    const failure = classificationFor({ groupId: 'main', groupGeneration: 2, resetsAtMs: 60_000, sourceProviderAccountId: 'acct-1', sourceProviderOrganizationId: 'org-1' });
    try {
      for (const [sessionId, classification] of Object.entries<ConnectedServiceRuntimeFailureClassification>({
        'local-a': failure,
        'local-a-sibling': failure,
        'unprobed-profile': { ...failure, groupId: null, groupGeneration: null },
        'local-b': { ...failure, sourceProviderAccountId: 'acct-2' },
        'other-org': { ...failure, sourceProviderOrganizationId: 'org-2' },
        'unknown-account': { ...failure, sourceProviderAccountId: null },
        'unproven-org': { ...failure, quotaScope: 'organization', sourceProviderOrganizationId: null },
        'account-scope': { ...failure, quotaScope: 'account', sourceProviderOrganizationId: null },
        'superseded-generation': { ...failure, groupId: 'main', groupGeneration: 1 },
        cancelled: failure,
        off: failure,
      })) {
        const result = await scheduler.beginClassifiedFailure({ sessionId, switchesThisTurn: 0, classification,
          ...(sessionId === 'off' ? { resumePromptMode: 'off' as const } : {}) });
        expect(result.attemptId).toBeTruthy();
      }
      await otherMachine.beginClassifiedFailure({ sessionId: 'other-machine', switchesThisTurn: 0, classification: failure });
      await scheduler.cancel({ sessionId: 'cancelled' });
      const observation = {
        providerAccountId: 'acct-1', providerOrganizationId: 'org-1', fetchedAtMs: nowMs + 1,
        matchesSource: ({ groupGeneration }: ReturnType<typeof classificationFor>) => groupGeneration === 2 || groupGeneration == null,
        matchesAllowance: () => true,
      };
      await scheduler.wakeMatchingQuotaRecoveries({ ...observation, fetchedAtMs: nowMs });
      expect(recover).not.toHaveBeenCalled();

      await scheduler.wakeMatchingQuotaRecoveries({ ...observation, providerOrganizationId: null });
      expect(recover.mock.calls.map(([input]) => input.sessionId)).toEqual(['account-scope']);
      expect(scheduler.read('unproven-org')?.status).toBe('waiting');

      recover.mockClear();
      await scheduler.wakeMatchingQuotaRecoveries(observation);
      expect(continueAfterUsageLimitReset).not.toHaveBeenCalled();
      expect(recover.mock.calls.map(([input]) => input.sessionId).sort()).toEqual(['local-a', 'local-a-sibling']);
      expect(scheduler.read('unprobed-profile')?.status).toBe('waiting');
      expect(otherMachine.read('other-machine')?.status).toBe('waiting');
    } finally {
      scheduler.dispose();
      otherMachine.dispose();
    }
  });

  it.each([
    { kind: 'capacity', retryAfterMs: null, continuationAtMs: 12_000 },
    { kind: 'capacity', retryAfterMs: 10_000, continuationAtMs: 12_000 },
    { kind: 'capacity', retryAfterMs: 60_000, continuationAtMs: 180_000 },
    { kind: 'usage_limit', retryAfterMs: null, continuationAtMs: 12_000 },
  ] as const)('rechecks an exhausted Codex pool on adoption ($kind, Retry-After $retryAfterMs)', async ({
    kind, retryAfterMs, continuationAtMs,
  }) => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const sessionId = 'codex-pool-wake';
    const serviceId = 'openai-codex' as const;
    const groupId = 'team';
    const resetAtMs = 180_000;
    const revisions: Readonly<Record<string, string>> = {
      primary: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      backup: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
      available: 'csr_cccccccccccccccccccccc',
    };
    const quota = (remainingPct: number): ConnectedServiceAuthGroupMemberRuntimeState => ({
      quotaSnapshot: {
        capturedAtMs: Date.now(), effectiveRemainingPercent: remainingPct, exhausted: remainingPct === 0,
        meters: [{ meterId: 'weekly', limitCategory: 'usage_limit', remainingPct, resetAtMs, providerLimitId: null }],
      },
      ...(remainingPct === 0 ? { quotaExhaustedUntilMs: resetAtMs } : {}),
    });
    const memberStates = new Map([['primary', quota(5)], ['backup', quota(100)], ['available', quota(0)]]);
    let state: ConnectedServiceAuthGroupSwitchState = {
      serviceId, groupId, activeProfileId: 'primary', generation: 1, runtimeStateRevision: 0, credentialRevision: revisions.primary,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
        strategy: 'least_limited', autoSwitch: true, softSwitchRemainingPercent: 15 },
      members: Object.keys(revisions).map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: memberStates,
    };
    let installed = { serviceId, groupId, profileId: 'primary', generation: 1, credentialRevision: revisions.primary };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      nowMs: Date.now,
      quotaFreshnessMs: 600_000,
      loadState: async () => state,
      commitSwitch: async ({ toProfileId }) => {
        state = { ...state, activeProfileId: toProfileId, generation: state.generation + 1, credentialRevision: revisions[toProfileId] };
        return state;
      },
      // Storage and provider credential application are the external boundaries.
      applyGeneration: async ({ activeProfileId, generation }) => {
        if (activeProfileId === null) throw new Error('Expected the pool switch to choose a profile');
        installed = { ...installed, profileId: activeProfileId, generation, credentialRevision: revisions[activeProfileId] };
        return { mode: 'hot_apply' };
      },
    });
    const switchPool = () => coordinator.switchBeforeTurn({
      sessionId, serviceId, groupId, reason: 'soft_threshold', observedProfileId: installed.profileId,
    });
    const continuations: Array<{ profileId: string | null; atMs: number }> = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      durableStore: createSerializedRecoveryStore(),
      nowMs: Date.now,
      jitterMs: () => 0,
      recover: input => handleConnectedServiceRuntimeAuthFailureForSession({
        ...input,
        recoveryInvocationSource: input.source,
        switchCoordinator: coordinator,
        getChildren: () => [{ startedBy: 'daemon', happySessionId: sessionId, pid: 123 }],
        resolveRegisteredRuntimeAuthFailureSource: () => installed,
        continueAfterRuntimeAuthSwitch: async ({ target }) => {
          continuations.push({ profileId: target?.profileId ?? null, atMs: Date.now() });
        },
      }),
    });

    try {
      const failure = classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        serviceId, groupId, profileId: installed.profileId,
        sourceAccountIdentity: { groupGeneration: installed.generation, credentialRevision: installed.credentialRevision },
        error: kind === 'capacity'
          ? new Error('Fatal error: application network permission was revoked')
          : { codexErrorInfo: 'usage_limit_exceeded' },
      });
      expect(failure?.kind).toBe(kind);
      if (!failure) throw new Error('Expected a recoverable Codex report');
      await expect(switchPool()).resolves.toMatchObject({ status: 'switched', activeProfileId: 'backup' });
      memberStates.set('primary', quota(0)).set('backup', quota(0));

      await scheduler.beginClassifiedFailure({
        sessionId, reportId: 'late-codex-pool-report', switchesThisTurn: 0,
        classification: { ...failure, retryAfterMs }, resumePromptMode: 'standard', deferToScheduler: true,
      });
      if (kind === 'capacity') {
        await scheduler.wakeAfterPoolSwitch({ sessionId, target: installed });
        expect(scheduler.read(sessionId)).toMatchObject({ attemptCount: 0 });
      }
      await vi.advanceTimersByTimeAsync(12_000);
      expect(scheduler.read(sessionId)).toMatchObject({
        status: 'waiting', lastError: 'no_eligible_member', nextRetryAtMs: resetAtMs,
      });

      memberStates.set('available', quota(60));
      await expect(switchPool()).resolves.toMatchObject({ status: 'switched', activeProfileId: 'available' });
      if (kind === 'capacity') {
        await scheduler.wakeMatchingQuotaRecoveries({
          providerAccountId: 'codex-account', providerOrganizationId: null, fetchedAtMs: Date.now(),
          matchesSource: () => true, matchesAllowance: () => true, matchesRecoveredPoolMember: () => true,
        });
      }
      await scheduler.wakeAfterPoolSwitch({ sessionId, target: { ...installed, groupId: 'other-pool' } });
      expect(continuations).toEqual([]);

      await scheduler.wakeAfterPoolSwitch({ sessionId, target: installed });
      if (continuationAtMs === 12_000) {
        expect(continuations).toEqual([{ profileId: 'available', atMs: 12_000 }]);
        const recoveryKey = buildRuntimeAuthRecoveryKey({ sessionId, ...failure });
        await scheduler.markProviderOutcomeProofByKey({ recoveryKey, proofKind: 'provider_activity' });
        await scheduler.wakeAfterPoolSwitch({ sessionId, target: installed });
      } else {
        expect(continuations).toEqual([]);
      }
      await vi.advanceTimersByTimeAsync(resetAtMs - Date.now());
      expect(continuations).toEqual([{ profileId: 'available', atMs: continuationAtMs }]);
    } finally {
      scheduler.dispose();
      vi.useRealTimers();
    }
  });

  it('wakes parked attempts when another member of their pool regains quota', async () => {
    const nowMs = 1_000;
    const recover = vi.fn(async (_input: { sessionId: string }) => ({
      status: 'switch_attempted',
      result: { status: 'no_eligible_member', groupExhausted: true, generation: 2, retryAtMs: 60_000, excluded: [] },
    }));
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => nowMs, recover });
    const failure = classificationFor({ groupId: 'main', groupGeneration: 2, resetsAtMs: 60_000,
      providerLimitId: 'five_hour', sourceProviderAccountId: 'acct-1' });
    try {
      for (const [sessionId, classification] of Object.entries<ConnectedServiceRuntimeFailureClassification>({
        parked: failure,
        'other-pool': { ...failure, groupId: 'spare' },
        off: failure,
        'first-attempt-running': failure,
      })) {
        await scheduler.beginClassifiedFailure({ sessionId, switchesThisTurn: 0, classification,
          ...(sessionId === 'off' ? { resumePromptMode: 'off' as const } : {}) });
        if (sessionId !== 'first-attempt-running') await scheduler.wake({ sessionId, reason: 'manual' });
      }
      expect(scheduler.read('parked')).toMatchObject({ status: 'waiting', nextRetryAtMs: 60_000 });
      expect(scheduler.listParkedUsageLimitPools()).toEqual([
        { serviceId: failure.serviceId, groupId: 'main' }, { serviceId: failure.serviceId, groupId: 'spare' },
      ]);
      recover.mockClear();
      // The recovered account is not the one that failed, and its allowance has another name.
      await scheduler.wakeMatchingQuotaRecoveries({
        providerAccountId: 'acct-2', providerOrganizationId: null, fetchedAtMs: nowMs + 1,
        matchesSource: () => false, matchesAllowance: () => false,
        matchesRecoveredPoolMember: ({ groupId }) => groupId === 'main',
      });
      expect(recover.mock.calls.map(([input]) => input.sessionId)).toEqual(['parked']);
      expect(scheduler.read('parked')).toMatchObject({ status: 'waiting', nextRetryAtMs: 60_000 });
    } finally {
      scheduler.dispose();
    }
  });

  it('checks the connected profile before reset and continues only after its provider reports readiness', async () => {
    const nowMs = 1_000;
    const probes: string[] = [];
    const continued: string[] = [];
    const failure = classificationFor({ groupId: null, resetsAtMs: 60_000 });
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      recover: async () => ({ status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } }),
      continueAfterUsageLimitReset: async (intent, options) => {
        expect(options?.probeBeforeReset).toBe(true);
        probes.push(intent.sessionId);
        if (intent.sessionId === 'exhausted') return { status: 'not_ready' };
        continued.push(intent.sessionId);
        return { ok: true, status: 'continuation_enqueued' };
      },
    });
    try {
      for (const sessionId of ['ready', 'exhausted', 'off']) {
        await scheduler.beginClassifiedFailure({ sessionId, switchesThisTurn: 0, classification: failure,
          ...(sessionId === 'off' ? { resumePromptMode: 'off' as const } : {}) });
      }
      await scheduler.wakeMatchingQuotaRecoveries({
        providerAccountId: null, providerOrganizationId: null, fetchedAtMs: nowMs + 1,
        matchesSource: () => true, matchesProfile: () => true, matchesAllowance: () => true,
      });
      expect(probes.sort()).toEqual(['exhausted', 'ready']);
      expect(continued).toEqual(['ready']);
      expect(scheduler.read('exhausted')).toMatchObject({ status: 'waiting', attemptCount: 0, nextRetryAtMs: 60_000 });
      expect(scheduler.readForSession('ready')[0]?.status).toBe('resumed_awaiting_proof');
    } finally {
      scheduler.dispose();
    }
  });

  it('bounds timer proof waits without letting manual checks exhaust an admitted continuation', async () => {
    let nowMs = 1000;
    const pending: string[] = [];
    const dispatcher = createConnectedServiceContinuationMessageDispatcher({
      credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
      // Pending submission is the transport boundary; admission remains owned by the real dispatcher.
      sendMessage: async (request) => {
        pending.push(request.message);
        return { ok: true, sessionId: 'proof-wait', localId: request.localId!, waited: false };
      },
    });
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs, maxAttempts: 3, providerOutcomePendingWaitMs: 100, jitterMs: () => 0,
      recover: async () => ({ status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } }),
      continueAfterUsageLimitReset: async (intent) => {
        await dispatcher.enqueueInterruptedOriginContinuation({
          sessionId: intent.sessionId, attemptId: intent.attemptId!, interruptedOriginId: 'failed-turn',
          interruption: 'provider_failed_turn', resumePromptMode: intent.resumePromptMode ?? 'standard',
          recoveryKind: intent.classification.kind,
          afterUsageLimitReset: true,
        });
        return { ok: true, status: 'continuation_enqueued' };
      },
    });
    try {
      await scheduler.beginClassifiedFailure({ sessionId: 'proof-wait', switchesThisTurn: 0,
        classification: classificationFor({ groupId: null, resetsAtMs: 1000 }) });
      await scheduler.wake({ sessionId: 'proof-wait', reason: 'manual' });
      for (let count = 0; count < 4; count += 1) {
        nowMs += 20;
        await scheduler.wake({ sessionId: 'proof-wait', reason: 'manual' });
        expect(scheduler.read('proof-wait')?.nextRetryAtMs).toBe(1100);
      }
      expect(scheduler.read('proof-wait')).toMatchObject({ status: 'resumed_awaiting_proof', attemptCount: 1 });
      for (let count = 0; count < 4; count += 1) {
        nowMs += 100;
        await scheduler.wake({ sessionId: 'proof-wait', reason: 'timer' });
      }
      expect(pending).toEqual(['Usage limits are lifted. Continue where you left off.']);
      expect(scheduler.read('proof-wait')).toMatchObject({ status: 'exhausted', attemptCount: 3 });
    } finally { scheduler.dispose(); }
  });

  it('does not mistake a generic local repair proof wait for admitted continuation', async () => {
    let nowMs = 1000;
    const continueAfterUsageLimitReset = vi.fn(async () => ({ ok: true, status: 'continuation_enqueued' }));
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => nowMs, continueAfterUsageLimitReset,
      recover: async () => ({ status: 'credential_refreshed' }) });
    try {
      const failure = classificationFor({ groupId: null, resetsAtMs: 2000 });
      await scheduler.beginClassifiedFailure({ sessionId: 'local-repair', switchesThisTurn: 0, classification: failure });
      const recoveryKey = buildRuntimeAuthRecoveryKey({ sessionId: 'local-repair', ...failure });
      await scheduler.markAwaitingProviderOutcomeProofForResultByKey({ recoveryKey, result: { status: 'credential_refreshed' } });
      nowMs = 2000;
      await scheduler.wake({ sessionId: 'local-repair', reason: 'manual' });
      expect(continueAfterUsageLimitReset).toHaveBeenCalledTimes(1);
    } finally { scheduler.dispose(); }
  });

  it('waits for a fresh later reset and permits its new failed turn to continue', async () => {
    let nowMs = 1000;
    const continueAfterUsageLimitReset = vi.fn(async () => ({ ok: true, status: 'continuation_enqueued' }));
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => nowMs, continueAfterUsageLimitReset,
      recover: async () => ({ status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } }) });
    try {
      const failure = classificationFor({ groupId: null, resetsAtMs: 1000 });
      await scheduler.beginClassifiedFailure({ sessionId: 'new-limit', switchesThisTurn: 0, classification: failure });
      await scheduler.wake({ sessionId: 'new-limit', reason: 'manual' });
      nowMs = 1100;
      await scheduler.beginClassifiedFailure({ sessionId: 'new-limit', switchesThisTurn: 0,
        classification: { ...failure, resetsAtMs: 3000 } });
      await scheduler.wake({ sessionId: 'new-limit', reason: 'manual' });
      expect(continueAfterUsageLimitReset).toHaveBeenCalledTimes(1);
      nowMs = 3000;
      await scheduler.wake({ sessionId: 'new-limit', reason: 'manual' });
      expect(continueAfterUsageLimitReset).toHaveBeenCalledTimes(2);
      expect(scheduler.read('new-limit')?.status).toBe('resumed_awaiting_proof');
    } finally { scheduler.dispose(); }
  });

  it.each(['suppressed', 'disabled'])('settles a %s continuation without losing the cancellation projection', async (reason) => {
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1000,
      recover: async () => ({}),
      continueAfterUsageLimitReset: async () => ({ status: 'continuation_cancelled', reason: `usage_limit_continuation_${reason}` }) });
    try {
      await scheduler.beginClassifiedFailure({ sessionId: 'no-prompt', switchesThisTurn: 0,
        classification: classificationFor({ groupId: null, resetsAtMs: 1000 }) });
      await scheduler.wake({ sessionId: 'no-prompt', reason: 'manual' });
      const settled = scheduler.read('no-prompt');
      expect(settled).toMatchObject({ status: 'cancelled', terminalReason: `usage_limit_continuation_${reason}` });
      expect(settled?.pendingVisibleEvents?.some((event) => event.transition === 'terminal')).toBe(true);
    } finally { scheduler.dispose(); }
  });

  it('keeps the initial in-band working attempt unarmed and arms only a typed retry', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: vi.fn(),
    });
    const intake = await scheduler.beginClassifiedFailure({
      reportId: 'runtime-auth-report:initial-in-band-owner',
      sessionId: 'session-initial-in-band-owner',
      switchesThisTurn: 0,
      classification: classification(),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-initial-in-band-owner',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    expect(scheduler.readByKey(recoveryKey)?.lastSettledTransition).toBe('working');
    expect(scheduler.readByKey(recoveryKey)?.nextRetryAtMs).toBeNull();

    await scheduler.enqueueHandlerFailure({
      reportId: 'runtime-auth-report:initial-in-band-owner',
      expectedAttemptId: intake.attemptId,
      sessionId: 'session-initial-in-band-owner',
      switchesThisTurn: 0,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    expect(scheduler.readByKey(recoveryKey)?.lastSettledTransition).toBe('scheduled');
    expect(scheduler.readByKey(recoveryKey)?.nextRetryAtMs).toBe(1_100);
    scheduler.dispose();
  });

  it('does not let quota proof clear a non-quota recovery intent', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000, recover: vi.fn() });
    await scheduler.beginClassifiedFailure({
      sessionId: 'session-auth-proof-scope',
      switchesThisTurn: 0,
      resumePromptMode: 'off',
      classification: classificationFor({ kind: 'auth_expired' }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-auth-proof-scope',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.markProviderOutcomeProofByKey({ recoveryKey, proofKind: 'quota_probe_fresh' });

    expect(scheduler.readByKey(recoveryKey)).not.toMatchObject({ status: 'recovered' });
  });

  it('clears a quota-only wait with fresh proof when automatic continuation is off', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 2_000, recover: vi.fn() });
    const begun = await scheduler.beginClassifiedFailure({
      reportId: 'runtime-auth-report:post-boundary',
      sessionId: 'session-post-boundary',
      switchesThisTurn: 0,
      resumePromptMode: 'off',
      classification: classification(),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-post-boundary',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.markProviderOutcomeProofByKey({
      recoveryKey,
      proofKind: 'quota_probe_fresh',
      expectedAttemptId: begun.attemptId,
      observedAtMs: 1_999,
    });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'waiting' });

    await scheduler.markProviderOutcomeProofByKey({
      recoveryKey,
      proofKind: 'quota_probe_fresh',
      expectedAttemptId: begun.attemptId,
      observedAtMs: 2_000,
    });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'recovered' });
  });

  it('cancels only the exact stable attempt id and rejects a delayed prior-attempt cancel', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000, recover: vi.fn() });
    const first = await scheduler.beginClassifiedFailure({
      reportId: 'report-a',
      sessionId: 'session-exact-cancel',
      switchesThisTurn: 0,
      classification: classification(),
    });
    expect(first.attemptId).toBeDefined();
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-exact-cancel',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });
    await scheduler.markProviderOutcomeProofByKey({
      recoveryKey,
      proofKind: 'provider_activity',
    });
    await scheduler.beginClassifiedFailure({
      reportId: 'report-b',
      sessionId: 'session-exact-cancel',
      switchesThisTurn: 0,
      classification: classification(),
    });
    const current = scheduler.readForSession('session-exact-cancel')[0];
    expect(current?.attemptId).not.toBe(first.attemptId);

    await expect(scheduler.cancelExact({
      sessionId: 'session-exact-cancel',
      attemptId: first.attemptId!,
    })).resolves.toEqual([]);
    expect(scheduler.readForSession('session-exact-cancel')[0]?.status).not.toBe('cancelled');

    await expect(scheduler.cancelExact({
      sessionId: 'session-exact-cancel',
      attemptId: current!.attemptId!,
    })).resolves.toHaveLength(1);
    expect(scheduler.readForSession('session-exact-cancel')[0]?.status).toBe('cancelled');
  });
  it('exposes persisted runtime-auth recovery as passive state after controller replacement', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-passive-'));
    const filePath = join(dir, 'runtime-auth.json');
    let nowMs = 1_000;
    const recover = vi.fn(async () => ({ status: 'credential_refreshed' as const }));
    const createScheduler = () => new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover,
      durableStore: createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(filePath),
    });
    try {
      const first = createScheduler();
      await first.beginClassifiedFailure({
        reportId: 'runtime-auth-report:passive',
        sessionId: 'session-passive',
        switchesThisTurn: 0,
        classification: classification(),
        resumePromptMode: 'off',
      });
      first.dispose();

      const replacement = createScheduler();
      expect(replacement.hydratePassive()).toEqual([
        expect.objectContaining({ resumePromptMode: 'off' }),
      ]);
      expect(recover).not.toHaveBeenCalled();
      nowMs = 1_200;
      await replacement.wake({ sessionId: 'session-passive', reason: 'manual' });
      expect(recover).toHaveBeenCalledWith(expect.objectContaining({ resumePromptMode: 'off' }));
      replacement.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps and returns the first durable prompt mode when same evidence retains the attempt', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      recover: vi.fn(),
    });
    const first = await scheduler.beginClassifiedFailure({
      reportId: 'first-report',
      sessionId: 'session',
      switchesThisTurn: 0,
      classification: classification(),
      resumePromptMode: 'off',
    });
    const duplicate = await scheduler.beginClassifiedFailure({
      reportId: 'duplicate-report',
      sessionId: 'session',
      switchesThisTurn: 0,
      classification: classification(),
      resumePromptMode: 'custom',
    });
    const [intent] = scheduler.readForSession('session');
    expect(first).toMatchObject({ resumePromptMode: 'off' });
    expect(duplicate).toMatchObject({
      attemptId: first.attemptId,
      resumePromptMode: 'off',
    });
    expect(intent).toMatchObject({
      attemptId: first.attemptId,
      resumePromptMode: 'off',
    });
    scheduler.dispose();
  });

  it.each([
    { identityField: 'sourceKey', previousIdentity: 'old-evidence' },
    { identityField: 'runtimeIssueFingerprint', previousIdentity: 'old-evidence' },
    { identityField: 'runtimeIssueFingerprint', previousIdentity: undefined },
  ] as const)('does not let an older successful effect remove newer $identityField failure evidence after $previousIdentity', async ({ identityField, previousIdentity }) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-success-fence-'));
    const filePath = join(dir, 'runtime-auth.json');
    const recoveryStarted = createDeferred<void>();
    const recoveryOutcome = createDeferred<unknown>();
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    let wake: Promise<Readonly<{ status: string }>> | null = null;
    let first: RuntimeAuthRecoveryScheduler | null = null;
    let second: RuntimeAuthRecoveryScheduler | null = null;
    const createScheduler = () => new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => {
        recoveryStarted.resolve();
        return await recoveryOutcome.promise;
      },
      durableStore: createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(filePath),
      recordDiagnostic: (event) => diagnostics.push(event),
    });
    try {
      first = createScheduler();
      second = createScheduler();
      const recoveryKey = buildRuntimeAuthRecoveryKey({
        sessionId: 'session-fenced',
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'team',
      });
      const older = await first.beginClassifiedFailure({
        reportId: 'runtime-auth-report:old',
        sessionId: 'session-fenced',
        switchesThisTurn: 0,
        classification: classificationFor({ [identityField]: previousIdentity }),
      });
      wake = first.wakeByKey({ recoveryKey, reason: 'manual' });
      await recoveryStarted.promise;
      const newer = await second.beginClassifiedFailure({
        reportId: 'runtime-auth-report:new',
        sessionId: 'session-fenced',
        switchesThisTurn: 0,
        classification: classificationFor({ [identityField]: 'new-evidence' }),
      });
      expect(newer.attemptId).not.toBe(older.attemptId);

      recoveryOutcome.resolve({ status: 'switch_attempted', result: { proofKind: 'provider_activity' } });
      await wake;

      expect(createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(filePath).read(recoveryKey)).toMatchObject({
        attemptId: newer.attemptId,
        classification: expect.objectContaining({ [identityField]: 'new-evidence' }),
      });
      expect(diagnostics).not.toContainEqual(expect.objectContaining({
        event: 'runtime_auth_recovery_success',
      }));
    } finally {
      recoveryOutcome.resolve({ status: 'switch_attempted', result: { proofKind: 'provider_activity' } });
      await wake?.catch(() => undefined);
      first?.dispose();
      second?.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not let a targeted wake claim a replacement attempt after waiting for durable custody', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-targeted-wake-'));
    const filePath = join(dir, 'runtime-auth.json');
    const claimStarted = createDeferred<void>();
    const releaseClaim = createDeferred<void>();
    const baseStore = createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(filePath);
    const baseTransact = baseStore.transact!;
    let blockNextTransaction = false;
    const blockedStore: DurableRecoveryStore<RuntimeAuthRecoveryIntent> = {
      ...baseStore,
      transact: async <TResult>(
        recoveryKey: string,
        transaction: (current: Readonly<{ intent: RuntimeAuthRecoveryIntent | null; effectClaimToken: string | null }>) => Readonly<{
          intent: RuntimeAuthRecoveryIntent | null; effectClaimToken: string | null; result: TResult;
        }>,
      ) => {
        if (blockNextTransaction) {
          blockNextTransaction = false;
          claimStarted.resolve();
          await releaseClaim.promise;
        }
        return await baseTransact<TResult>(recoveryKey, transaction);
      },
    };
    const recover = vi.fn(async () => ({ status: 'credential_refreshed' }));
    const first = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000, recover, durableStore: blockedStore });
    const second = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 2_000, recover,
      durableStore: createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(filePath),
    });
    let wake: Promise<Readonly<{ status: string }>> | undefined;
    try {
      const sessionId = 'session-targeted-wake';
      const original = await first.beginClassifiedFailure({
        sessionId, reportId: 'targeted-old', switchesThisTurn: 0,
        classification: classificationFor({ sourceKey: 'old-source' }),
      });
      blockNextTransaction = true;
      wake = first.wake({ sessionId, reason: 'manual', attemptId: original.attemptId! });
      await claimStarted.promise;
      const replacement = await second.beginClassifiedFailure({
        sessionId, reportId: 'targeted-new', switchesThisTurn: 0,
        classification: classificationFor({ sourceKey: 'new-source' }),
      });
      expect(replacement.attemptId).not.toBe(original.attemptId);
      releaseClaim.resolve();
      expect(await wake).toEqual({ status: 'inactive' });
      expect(recover).not.toHaveBeenCalled();
      expect(first.readForSession(sessionId)[0]).toMatchObject({ attemptId: replacement.attemptId, attemptCount: 0 });
      await first.wake({ sessionId, reason: 'manual', attemptId: replacement.attemptId! });
      expect(recover).toHaveBeenCalledOnce();
    } finally {
      releaseClaim.resolve();
      await wake?.catch(() => undefined);
      first.dispose();
      second.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['terminal', (scheduler: RuntimeAuthRecoveryScheduler, recoveryKey: string) => scheduler.markTerminalByKey({
      recoveryKey,
      terminalReason: 'stale_terminal_proof',
    })],
    ['recovered', (scheduler: RuntimeAuthRecoveryScheduler, recoveryKey: string) => scheduler.markSucceededByKey(recoveryKey)],
  ] as const)('does not let a stale external %s settlement replace a newer source epoch', async (_kind, settle) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-external-settlement-fence-'));
    const filePath = join(dir, 'runtime-auth.json');
    const settlementStarted = createDeferred<void>();
    const releaseSettlement = createDeferred<void>();
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const baseStore = createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(filePath);
    const baseTransact = baseStore.transact!;
    let blockNextTransaction = false;
    const blockedSettlementStore: DurableRecoveryStore<RuntimeAuthRecoveryIntent> = {
      ...baseStore,
      transact: async <TResult>(
        recoveryKey: string,
        transaction: (current: Readonly<{
          intent: RuntimeAuthRecoveryIntent | null;
          effectClaimToken: string | null;
        }>) => Readonly<{
          intent: RuntimeAuthRecoveryIntent | null;
          effectClaimToken: string | null;
          result: TResult;
        }>,
      ) => {
        if (blockNextTransaction) {
          blockNextTransaction = false;
          settlementStarted.resolve();
          await releaseSettlement.promise;
        }
        return await baseTransact<TResult>(recoveryKey, transaction);
      },
    };
    const first = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      recover: async () => ({ status: 'credential_refreshed' }),
      durableStore: blockedSettlementStore,
      recordDiagnostic: (event) => diagnostics.push(event),
    });
    const second = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 2_000,
      recover: async () => ({ status: 'credential_refreshed' }),
      durableStore: createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(filePath),
    });
    try {
      const recoveryKey = buildRuntimeAuthRecoveryKey({
        sessionId: 'session-external-fence',
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'team',
      });
      await first.beginClassifiedFailure({
        reportId: 'runtime-auth-report:external-old',
        sessionId: 'session-external-fence',
        switchesThisTurn: 0,
        classification: classificationFor({ sourceKey: 'old-source-epoch' }),
      });

      blockNextTransaction = true;
      const staleSettlement = settle(first, recoveryKey);
      await settlementStarted.promise;
      const newer = await second.beginClassifiedFailure({
        reportId: 'runtime-auth-report:external-new',
        sessionId: 'session-external-fence',
        switchesThisTurn: 0,
        classification: classificationFor({ sourceKey: 'new-source-epoch' }),
      });
      releaseSettlement.resolve();
      const settlementResult = await staleSettlement;

      expect(settlementResult).toMatchObject({
        status: 'waiting',
        attemptId: newer.attemptId,
        classification: expect.objectContaining({ sourceKey: 'new-source-epoch' }),
      });
      expect(createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(filePath).read(recoveryKey)).toMatchObject({
        status: 'waiting',
        attemptId: newer.attemptId,
        classification: expect.objectContaining({ sourceKey: 'new-source-epoch' }),
      });
      expect(diagnostics).not.toContainEqual(expect.objectContaining({
        event: expect.stringMatching(/runtime_auth_recovery_(terminal|success)/),
      }));
    } finally {
      releaseSettlement.resolve();
      first.dispose();
      second.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['proof-wait', async (scheduler: RuntimeAuthRecoveryScheduler, recoveryKey: string, expectedAttemptId: string) => {
      const mark = scheduler.markAwaitingProviderOutcomeProofForResultByKey.bind(scheduler) as (input: Readonly<{
        recoveryKey: string;
        result: unknown;
        expectedAttemptId: string;
      }>) => Promise<RuntimeAuthRecoveryIntent | null>;
      return await mark({
        recoveryKey,
        expectedAttemptId,
        result: { status: 'credential_refreshed', restartRequested: true },
      });
    }],
    ['durable-wait', async (scheduler: RuntimeAuthRecoveryScheduler, recoveryKey: string, expectedAttemptId: string) => {
      const mark = scheduler.markDurableWaitForResultByKey.bind(scheduler) as (input: Readonly<{
        recoveryKey: string;
        result: unknown;
        classificationResetsAtMs: number | null;
        expectedAttemptId: string;
      }>) => Promise<RuntimeAuthRecoveryIntent | null>;
      return await mark({
        recoveryKey,
        expectedAttemptId,
        result: {
          status: 'recovery_action_required',
          action: {
            kind: 'connected_service_required',
            serviceId: 'openai-codex',
            profileId: 'primary',
            groupId: 'team',
            reason: 'usage_limit',
          },
        },
        classificationResetsAtMs: 60_000,
      });
    }],
  ] as const)('does not let a stale in-band %s result mutate a newer source epoch', async (_kind, mark) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-in-band-fence-'));
    const filePath = join(dir, 'runtime-auth.json');
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      recover: async () => ({ status: 'credential_refreshed' }),
      durableStore: createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(filePath),
    });
    try {
      const recoveryKey = buildRuntimeAuthRecoveryKey({
        sessionId: 'session-in-band-fence',
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'team',
      });
      const older = await scheduler.beginClassifiedFailure({
        reportId: 'runtime-auth-report:in-band-old',
        sessionId: 'session-in-band-fence',
        switchesThisTurn: 0,
        classification: classificationFor({ sourceKey: 'old-in-band-source' }),
      });
      const newer = await scheduler.beginClassifiedFailure({
        reportId: 'runtime-auth-report:in-band-new',
        sessionId: 'session-in-band-fence',
        switchesThisTurn: 0,
        classification: classificationFor({ sourceKey: 'new-in-band-source' }),
      });

      const result = await mark(scheduler, recoveryKey, older.attemptId!);

      expect(result).toMatchObject({
        status: 'waiting',
        attemptId: newer.attemptId,
        attemptCount: 0,
        classification: expect.objectContaining({ sourceKey: 'new-in-band-source' }),
      });
      expect(createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(filePath).read(recoveryKey)).toMatchObject({
        status: 'waiting',
        attemptId: newer.attemptId,
        attemptCount: 0,
        classification: expect.objectContaining({ sourceKey: 'new-in-band-source' }),
      });
    } finally {
      scheduler.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });


  it('persists one attempt identity across same-evidence intake and advances the settled transition monotonically', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
      recordDiagnostic: (event) => diagnostics.push(event),
    });
    const begin = scheduler.beginClassifiedFailure.bind(scheduler);
    const enqueueHandler = scheduler.enqueueHandlerFailure.bind(scheduler);

    const intake = await begin({
      reportId: 'runtime-auth-report:attempt-a',
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ sourceKey: 'provider-event-a' }),
    });
    const attemptId = intake.attemptId;
    expect(attemptId).toEqual(expect.stringMatching(/^runtime-auth-attempt:/));
    expect(intake).toMatchObject({ transition: 'working' });

    const retained = await enqueueHandler({
      reportId: 'runtime-auth-report:attempt-a',
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ sourceKey: 'provider-event-a' }),
      error: new Error('timeout of 5000ms exceeded'),
    });
    expect(retained).toMatchObject({ attemptId, transition: 'scheduled' });
    expect(diagnostics.filter((event) => event.event === 'runtime_auth_recovery_enqueue')).toHaveLength(1);

    const duplicate = await enqueueHandler({
      reportId: 'runtime-auth-report:attempt-a-replayed-through-outbox',
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ sourceKey: 'provider-event-a' }),
      error: new Error('timeout of 5000ms exceeded'),
      expectedAttemptId: attemptId,
    });
    expect(duplicate).toMatchObject({ status: 'stale', attemptId, transition: 'scheduled' });
    expect(diagnostics.filter((event) => event.event === 'runtime_auth_recovery_enqueue')).toHaveLength(1);

    const replay = await begin({
      reportId: 'runtime-auth-report:attempt-a-replayed-through-outbox',
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ sourceKey: 'provider-event-a' }),
    });
    expect(replay).toMatchObject({ attemptId, transition: 'scheduled' });
    expect(diagnostics.filter((event) => event.event === 'runtime_auth_recovery_enqueue')).toHaveLength(1);

    const nextEvidence = await begin({
      reportId: 'runtime-auth-report:attempt-b',
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ sourceKey: 'provider-event-b' }),
    });
    expect(nextEvidence.attemptId).not.toBe(attemptId);
    expect(nextEvidence).toMatchObject({ transition: 'working' });
  });

  it('atomically merges same-evidence attempts across two scheduler controllers sharing one durable store', async () => {
    const values = new Map<string, RuntimeAuthRecoveryIntent>();
    let mergeChain = Promise.resolve();
    const durableStore = {
      read: (key: string) => values.get(key) ?? null,
      readAll: () => [...values.entries()] as ReadonlyArray<readonly [string, RuntimeAuthRecoveryIntent]>,
      write: (key: string, intent: RuntimeAuthRecoveryIntent) => {
        values.set(key, intent);
      },
      remove: (key: string) => {
        values.delete(key);
      },
      merge: async (
        key: string,
        next: RuntimeAuthRecoveryIntent,
        merge: (previous: RuntimeAuthRecoveryIntent | null, next: RuntimeAuthRecoveryIntent) => RuntimeAuthRecoveryIntent,
      ) => {
        let merged!: RuntimeAuthRecoveryIntent;
        mergeChain = mergeChain.then(() => {
          merged = merge(values.get(key) ?? null, next);
          values.set(key, merged);
        });
        await mergeChain;
        return merged;
      },
    };
    const createScheduler = () => new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
      durableStore,
    } as ConstructorParameters<typeof RuntimeAuthRecoveryScheduler>[0]);
    const first = createScheduler();
    const second = createScheduler();
    const begin = (scheduler: RuntimeAuthRecoveryScheduler, reportId: string) => (
      scheduler.beginClassifiedFailure as (input: Readonly<{
        reportId: string;
        sessionId: string;
        switchesThisTurn: number;
        classification: ConnectedServiceRuntimeFailureClassification;
      }>) => Promise<Readonly<{ attemptId?: string }>>
    )({
      reportId,
      sessionId: 'session-shared',
      switchesThisTurn: 0,
      classification: classificationFor({ sourceKey: 'shared-provider-event' }),
    });

    const [firstResult, secondResult] = await Promise.all([
      begin(first, 'runtime-auth-report:controller-a'),
      begin(second, 'runtime-auth-report:controller-b'),
    ]);

    expect(firstResult.attemptId).toBeDefined();
    expect(secondResult.attemptId).toBe(firstResult.attemptId);
    expect(values).toHaveLength(1);
    expect([...values.values()][0]).toMatchObject({
      v: 2,
      attemptId: firstResult.attemptId,
      lastSettledTransition: 'working',
    });
    first.dispose();
    second.dispose();
  });

  it('persists recovered settlement for replay while allowing a new report epoch to re-arm', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-recovered',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });
    await scheduler.beginClassifiedFailure({
      reportId: 'runtime-auth-report:recovered-a',
      sessionId: 'session-recovered',
      switchesThisTurn: 0,
      classification: classification(),
    });
    const attemptId = scheduler.readByKey(recoveryKey)?.attemptId;

    await scheduler.markProviderOutcomeProofByKey({
      recoveryKey,
      proofKind: 'provider_activity',
    });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'recovered',
      attemptId,
      lastSettledTransition: 'recovered',
    });

    await scheduler.beginClassifiedFailure({
      reportId: 'runtime-auth-report:recovered-a',
      sessionId: 'session-recovered',
      switchesThisTurn: 0,
      classification: classification(),
    });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'recovered', attemptId });

    await scheduler.beginClassifiedFailure({
      reportId: 'runtime-auth-report:recovered-b',
      sessionId: 'session-recovered',
      switchesThisTurn: 0,
      classification: classification(),
    });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'waiting' });
    expect(scheduler.readByKey(recoveryKey)?.attemptId).not.toBe(attemptId);
  });

  it('preserves terminal settlement only for the same attempt and re-arms a fresh report epoch', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'recovery_action_required' as const,
        action: {
          kind: 'reconnect_profile' as const,
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: 'team',
          reason: 'usage_limit' as const,
        },
      }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-terminal-new-attempt',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });
    const first = await scheduler.beginClassifiedFailure({
      reportId: 'runtime-auth-report:terminal-a',
      sessionId: 'session-terminal-new-attempt',
      switchesThisTurn: 0,
      classification: classification(),
    });

    await scheduler.wakeByKey({ recoveryKey, reason: 'manual' });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'cancelled',
      attemptId: first.attemptId,
      lastSettledTransition: 'terminal',
    });

    await scheduler.beginClassifiedFailure({
      reportId: 'runtime-auth-report:terminal-a',
      sessionId: 'session-terminal-new-attempt',
      switchesThisTurn: 0,
      classification: classification(),
    });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'cancelled',
      attemptId: first.attemptId,
    });

    const fresh = await scheduler.beginClassifiedFailure({
      reportId: 'runtime-auth-report:terminal-b',
      sessionId: 'session-terminal-new-attempt',
      switchesThisTurn: 0,
      classification: classification(),
    });
    expect(fresh.attemptId).not.toBe(first.attemptId);
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'waiting',
      attemptId: fresh.attemptId,
      lastSettledTransition: 'working',
    });
    expect(scheduler.readByKey(recoveryKey)).not.toMatchObject({
      pendingVisibleEvents: expect.arrayContaining([
        expect.objectContaining({ attemptId: first.attemptId, transition: 'terminal' }),
      ]),
    });
  });

  it('creates live-daemon intake for a classified failure before local repair runs', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    const result = await (scheduler as unknown as {
      beginClassifiedFailure(input: Readonly<{
        sessionId: string;
        switchesThisTurn: number;
        classification: ConnectedServiceRuntimeFailureClassification;
      }>): Promise<unknown>;
    }).beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
    });

    expect(result).toMatchObject({ status: 'scheduled', retryable: true });
    expect(scheduler.readByKey(buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    }))).toMatchObject({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
      status: 'waiting',
      attemptCount: 0,
      failurePhase: 'handler',
      failureReason: 'classified_failure_reported',
      lastErrorClassification: {
        kind: 'rate_limited',
        retryable: true,
      },
    });
    // Crash-safe intake is internal state, not yet a user-visible promise. The immediate handler
    // may settle terminal milliseconds later; only a retained retry may project scheduled.
    expect(diagnostics.map((event) => event.event)).not.toContain('runtime_auth_recovery_enqueue');
  });

  it('allowlist-sanitizes runtime classifications before retaining recovery state', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: {
        ...classification(),
        rateLimits: {
          accessToken: 'secret-access-token',
          rawBody: 'provider-body',
        },
        action: {
          kind: 'open_url',
          url: 'https://example.com/recover?token=secret-access-token',
        },
        rawProviderPayload: {
          authorization: 'Bearer secret-access-token',
        },
      } as ConnectedServiceRuntimeFailureClassification & Record<string, unknown>,
    });

    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });
    const serialized = JSON.stringify(scheduler.readByKey(recoveryKey));
    expect(serialized).not.toContain('secret-access-token');
    expect(serialized).not.toContain('provider-body');
    expect(serialized).not.toContain('rawProviderPayload');
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      classification: {
        rateLimits: null,
        action: null,
      },
    });
  });

  it('persists the concrete terminal recovery status when recovery ends action-required', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'recovery_action_required' as const,
        action: {
          kind: 'reconnect_profile' as const,
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: 'team',
          reason: 'usage_limit' as const,
        },
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
    });
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'terminal' });

    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'cancelled',
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
      terminalReason: 'recovery_action_required',
    });
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'runtime_auth_recovery_terminal',
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
      reason: 'recovery_action_required',
      attemptId: expect.stringMatching(/^runtime-auth-attempt:/),
      transition: 'terminal',
      transcriptEvent: expect.objectContaining({
        type: 'connected-service-runtime-auth-recovery',
        status: 'cancelled',
        terminal: true,
        reason: 'recovery_action_required',
      }),
    }));
  });

  it('keeps group-exhausted no_eligible_member waiting until the earliest FUTURE reset and counts the attempt', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'no_eligible_member' as const,
        generation: 12,
        groupExhausted: true,
        retryAtMs: 9_000,
        excluded: [],
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ resetsAtMs: 5_000 }),
    });
    // Both the original intent `nextRetryAtMs` (5_000) and the classified reset (5_000)
    // have ELAPSED by the time the coordinator answers; only the coordinator's fresh
    // retryAtMs (9_000) is in the future. RD-REC-1: stale candidates must not collapse
    // the durable wait to "now".
    nowMs = 6_000;
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'waiting' });

    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'waiting',
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
      nextRetryAtMs: 9_000,
      lastError: 'no_eligible_member',
      attemptCount: 1,
    });
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      event: 'runtime_auth_recovery_terminal',
    }));
  });

  it('rechecks a transiently unavailable alternative before the exhausted account weekly reset', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000, baseBackoffMs: 100, maxBackoffMs: 1_000, jitterMs: () => 0,
      recover: async () => ({
        status: 'no_eligible_member' as const, generation: 12, groupExhausted: true,
        retryAtMs: 600_000,
        excluded: [{ profileId: 'backup', reason: 'credential_unavailable' }],
      }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1', serviceId: 'openai-codex', profileId: 'primary', groupId: 'team',
    });
    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1', switchesThisTurn: 0, classification: classificationFor({ resetsAtMs: 600_000 }),
    });
    await scheduler.wakeByKey({ recoveryKey, reason: 'manual' });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'waiting', nextRetryAtMs: 31_000 });
  });

  it('uses the group-exhausted floor when no_eligible_member has no future reset evidence', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 250,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'no_eligible_member' as const,
        generation: 12,
        groupExhausted: true,
        retryAtMs: null,
        excluded: [],
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ resetsAtMs: 3_000 }),
    });
    // Every timestamp the result/classification/intent carries is in the past.
    nowMs = 5_000;
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'waiting' });

    const intent = scheduler.readByKey(recoveryKey);
    expect(intent).toMatchObject({
      status: 'waiting',
      lastError: 'no_eligible_member',
      attemptCount: 1,
      nextRetryAtMs: 35_000,
    });
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      event: 'runtime_auth_recovery_terminal',
    }));
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      event: 'runtime_auth_recovery_dead_letter',
    }));
  });

  it('lets unknown-reset group-exhausted no_eligible_member backoff grow above the floor', async () => {
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 10_000,
      maxBackoffMs: 45_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'no_eligible_member' as const,
        generation: 12,
        groupExhausted: true,
        retryAtMs: null,
        excluded: [],
      }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ resetsAtMs: 3_000 }),
    });

    nowMs = 5_000;
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'waiting' });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      attemptCount: 1,
      nextRetryAtMs: 35_000,
    });

    nowMs = 35_000;
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'waiting' });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      attemptCount: 2,
      nextRetryAtMs: 75_000,
    });

    nowMs = 75_000;
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'waiting' });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      attemptCount: 3,
      nextRetryAtMs: 120_000,
    });
  });

  it('increments group-exhausted no_eligible_member attempts without dead-lettering durable waits at the attempt ceiling', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 1,
      recover: async () => ({
        status: 'no_eligible_member' as const,
        generation: 12,
        groupExhausted: true,
        retryAtMs: nowMs + 4_000,
        excluded: [],
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
    });

    // Drive far more wakes than maxAttempts: group-exhausted + known wait = durable
    // wait, never terminal (F0).
    for (let i = 0; i < 5; i += 1) {
      nowMs += 10_000;
      await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
        .resolves.toEqual({ status: 'waiting' });
    }

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'waiting',
      lastError: 'no_eligible_member',
      attemptCount: 5,
    });
    const events = diagnostics.map((event) => event.event);
    expect(events).not.toContain('runtime_auth_recovery_dead_letter');
    expect(events).not.toContain('runtime_auth_recovery_terminal');
  });

  it('resets no_eligible_member backoff and leaves the replacement in-band attempt unarmed when the failure evidence changes', async () => {
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'no_eligible_member' as const,
        generation: 12,
        groupExhausted: true,
        retryAtMs: null,
        excluded: [],
      }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
    });
    nowMs = 5_000;
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'waiting' });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      attemptCount: 1,
      nextRetryAtMs: 35_000,
    });

    nowMs = 5_100;
    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ resetsAtMs: 20_000 }),
    });

    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      attemptCount: 0,
      nextRetryAtMs: null,
      classification: expect.objectContaining({ resetsAtMs: 20_000 }),
    });
  });

  it('keeps switch_limit_reached as a durable wait instead of terminalizing the recovery', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'switch_attempted' as const,
        result: { status: 'switch_limit_reached' as const, generation: 3 },
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 3,
      classification: classification(),
    });
    nowMs = 2_000;
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    const intent = scheduler.read('session-1');
    expect(intent).toMatchObject({
      status: 'waiting',
      lastError: 'switch_limit_reached',
      attemptCount: 1,
    });
    expect(intent?.nextRetryAtMs ?? 0).toBeGreaterThan(nowMs);
    const events = diagnostics.map((event) => event.event);
    expect(events).not.toContain('runtime_auth_recovery_terminal');
    expect(events).not.toContain('runtime_auth_recovery_dead_letter');
  });

  it('rearms a switch_limit_reached durable wait at the earliest known future reset', async () => {
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'switch_attempted' as const,
        result: { status: 'switch_limit_reached' as const, generation: 3 },
      }),
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 3,
      classification: classificationFor({ resetsAtMs: 60_000 }),
    });
    nowMs = 2_000;
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'waiting',
      lastError: 'switch_limit_reached',
      nextRetryAtMs: 60_000,
    });
  });

  it('keeps a settings-unavailable continuity apply failure retryable instead of terminalizing it (incident Jun-11 H-A)', async () => {
    // A freshly restarted daemon resolves switch continuity against a NULL account-settings
    // snapshot. That infrastructure gap must wait-and-retry, not dead-end the recovery as
    // non_retryable_apply_failure while state sharing is in fact enabled.
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'switch_attempted' as const,
        result: {
          status: 'generation_apply_failed' as const,
          errorCode: 'provider_state_sharing_settings_unavailable',
          generation: 68,
        },
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
    });
    nowMs = 2_000;
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'waiting' });

    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'waiting',
      lastError: 'provider_state_sharing_settings_unavailable',
    });
    const events = diagnostics.map((event) => event.event);
    expect(events).not.toContain('runtime_auth_recovery_terminal');
    expect(events).not.toContain('runtime_auth_recovery_dead_letter');
  });

  it('classifies a settings-unavailable apply failure intake as retryable (in-band enqueueApplyFailure path)', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'noop' }),
    });

    await expect(scheduler.enqueueApplyFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
      result: {
        status: 'generation_apply_failed',
        errorCode: 'provider_state_sharing_settings_unavailable',
      },
    })).resolves.toMatchObject({ status: 'scheduled', retryable: true });
  });

  it('classifies missing resume-state continuity as retryable until durable reconstruction is exhausted', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'noop' }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await expect(scheduler.enqueueApplyFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
      result: {
        status: 'generation_apply_failed',
        errorCode: 'provider_session_state_unavailable_for_resume',
        diagnostics: {
          failurePhase: 'continuity',
          durableContinuity: {
            trackedSession: null,
            trackedSpawnOptions: null,
            persistedSessionMetadata: null,
            vendorResumeId: null,
            candidatePersistedSessionFile: null,
            materializationIdentity: null,
          },
        },
      },
    })).resolves.toMatchObject({ status: 'scheduled', retryable: true });

    expect(scheduler.readByKey(buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    }))).toMatchObject({
      status: 'waiting',
      failurePhase: 'apply',
      failureReason: 'durable_continuity_reconstruction_retrying',
      lastError: 'provider_session_state_unavailable_for_resume',
      lastErrorClassification: { kind: 'dependency_unavailable', retryable: true },
    });
    const events = diagnostics.map((event) => event.event);
    expect(events).not.toContain('runtime_auth_recovery_terminal');
    expect(events).not.toContain('runtime_auth_recovery_dead_letter');
  });

  it('terminalizes missing resume-state continuity only when durable reconstruction is exhausted', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'noop' }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await expect(scheduler.enqueueApplyFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
      result: {
        status: 'generation_apply_failed',
        errorCode: 'provider_session_state_unavailable_for_resume',
        diagnostics: {
          failurePhase: 'continuity',
          durableContinuity: {
            status: 'exhausted',
            trackedSession: null,
            trackedSpawnOptions: null,
            persistedSessionMetadata: null,
            vendorResumeId: null,
            candidatePersistedSessionFile: null,
            materializationIdentity: null,
          },
        },
      },
    })).resolves.toMatchObject({ status: 'terminal_non_retry', retryable: false });

    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'runtime_auth_recovery_terminal',
      reason: 'provider_session_state_unavailable_after_reconstruction',
      failurePhase: 'apply',
    }));
  });

  it('arms a durable wait (not terminal) for a non-group recovery_action_required with a known future reset (F0 extension)', async () => {
    // Incident Jun-11 F-NEW-1 / FIX-4: profile-pinned/native selections have no switch target, but a
    // usage limit with a computable reset is a WAIT, not a terminal recovery_action_required.
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'recovery_action_required' as const,
        action: {
          kind: 'connected_service_required' as const,
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: null,
          reason: 'usage_limit' as const,
        },
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: null,
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ groupId: null, resetsAtMs: 60_000 }),
    });
    nowMs = 2_000;
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'waiting' });

    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'waiting',
      lastError: 'awaiting_limit_reset',
      nextRetryAtMs: 60_000,
      attemptCount: 1,
    });
    const events = diagnostics.map((event) => event.event);
    expect(events).not.toContain('runtime_auth_recovery_terminal');
    expect(events).not.toContain('runtime_auth_recovery_dead_letter');
  });

  it('arms a durable wait for a profile_action_required limit failure with a known future reset', async () => {
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'recovery_action_required' as const,
        action: {
          kind: 'profile_action_required' as const,
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: null,
          reason: 'rate_limit' as const,
        },
      }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: null,
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ kind: 'rate_limit', groupId: null, resetsAtMs: 45_000 }),
    });
    nowMs = 2_000;
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'waiting' });

    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'waiting',
      lastError: 'awaiting_limit_reset',
      nextRetryAtMs: 45_000,
    });
  });

  it.each([null, 500])('rechecks a non-group usage limit with reset %s after the shared fallback', async (resetsAtMs) => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      maxAttempts: 1,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'recovery_action_required' as const,
        action: {
          kind: 'connected_service_required' as const,
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: null,
          reason: 'usage_limit' as const,
        },
      }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: null,
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ groupId: null, resetsAtMs }),
    });
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'waiting' });

    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'waiting',
      nextRetryAtMs: 1_000 + DEFAULT_USAGE_LIMIT_RECOVERY_BACKOFF_MS,
      lastError: 'awaiting_limit_reset',
      terminalReason: null,
    });
  });

  it('keeps credential recovery_action_required (reconnect_profile) terminal even when a reset is known', async () => {
    // A credential failure needs user action regardless of any limit-reset horizon; the F0
    // extension applies only to waitable limit kinds on non-group selections.
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'recovery_action_required' as const,
        action: {
          kind: 'reconnect_profile' as const,
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: null,
          reason: 'auth_expired' as const,
        },
      }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: null,
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ kind: 'auth_expired', groupId: null, resetsAtMs: 60_000 }),
    });
    await expect(scheduler.wakeByKey({
      recoveryKey,
      reason: 'manual',
    })).resolves.toEqual({ status: 'terminal' });
  });

  it('re-arms a durable wait through markDurableWaitForResultByKey for a non-group recovery_action_required result (in-band parity)', async () => {
    // RD-REC-13 parity: the in-band controlServer path classifies through the same durable-wait
    // owner, so a recovery_action_required result with a computable reset re-arms the intent
    // instead of being marked terminal.
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 2_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'noop' }),
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: null,
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({ groupId: null, resetsAtMs: 60_000 }),
    });
    await expect(scheduler.markDurableWaitForResultByKey({
      recoveryKey,
      result: {
        status: 'recovery_action_required',
        action: {
          kind: 'connected_service_required',
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: null,
          reason: 'usage_limit',
        },
      },
      classificationResetsAtMs: 60_000,
    })).resolves.toMatchObject({
      status: 'waiting',
      nextRetryAtMs: 60_000,
      lastError: 'awaiting_limit_reset',
    });
  });

  it('keeps separate runtime-auth recovery intents for two services in one session', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
    });
    const codex = classificationFor({
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    });
    const anthropic = classificationFor({
      serviceId: 'anthropic',
      profileId: 'backup',
      groupId: 'anthropic-group',
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: codex,
      error: new Error('timeout of 5000ms exceeded'),
    });
    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: anthropic,
      error: new Error('timeout of 5000ms exceeded'),
    });

    expect(scheduler.readByKey(buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    }))).toMatchObject({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    });
    expect(scheduler.readByKey(buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'anthropic',
      profileId: 'backup',
      groupId: 'anthropic-group',
    }))).toMatchObject({
      sessionId: 'session-1',
      serviceId: 'anthropic',
      profileId: 'backup',
      groupId: 'anthropic-group',
    });
    expect(scheduler.readForSession('session-1').map((intent) => intent.serviceId).sort()).toEqual([
      'anthropic',
      'openai-codex',
    ]);
  });

  it('classifies state-sharing lock contention as retryable handler dependency contention', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    const result = await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
      error: Object.assign(new Error('state sharing lock unavailable'), {
        code: 'state_sharing_lock_unavailable',
        owner: {
          pid: 1234,
          providerId: 'claude',
          acquiredAtMs: 900,
          ageMs: 100,
          alive: true,
        },
      }),
    });

    expect(result).toMatchObject({
      status: 'scheduled',
      retryable: true,
      nextRetryAtMs: 1_100,
    });
    expect(scheduler.readByKey(buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    }))).toMatchObject({
      status: 'waiting',
      lastErrorClassification: {
        kind: 'dependency_unavailable',
        retryable: true,
      },
    });
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      event: 'runtime_auth_recovery_terminal',
    }));
  });

  it('marks one composite recovery key succeeded with provider proof without clobbering sibling intents', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });
    const codex = classificationFor({
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    });
    const anthropic = classificationFor({
      serviceId: 'anthropic',
      profileId: 'backup',
      groupId: 'anthropic-group',
    });
    const codexKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    });
    const anthropicKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'anthropic',
      profileId: 'backup',
      groupId: 'anthropic-group',
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: codex,
      error: new Error('timeout of 5000ms exceeded'),
    });
    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: anthropic,
      error: new Error('timeout of 5000ms exceeded'),
    });

    await scheduler.markProviderOutcomeProofByKey({
      recoveryKey: codexKey,
      proofKind: 'provider_activity',
    });

    expect(scheduler.readByKey(codexKey)).toMatchObject({
      status: 'recovered',
      lastSettledTransition: 'recovered',
    });
    expect(scheduler.readByKey(anthropicKey)).toMatchObject({
      status: 'waiting',
      serviceId: 'anthropic',
      profileId: 'backup',
      groupId: 'anthropic-group',
    });
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'runtime_auth_recovery_success',
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    }));
  });

  it('marks a composite recovery key succeeded only through provider-outcome proof', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'codex-group',
      }),
    });

    await expect(scheduler.markProviderOutcomeProofByKey({
      recoveryKey,
      proofKind: 'provider_activity',
    })).resolves.toMatchObject({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'recovered',
      lastSettledTransition: 'recovered',
    });
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'runtime_auth_recovery_success',
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    }));
  });

  it('marks a composite recovery key terminal through terminal provider-outcome proof', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classificationFor({
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'codex-group',
      }),
    });

    await expect(scheduler.markProviderOutcomeProofByKey({
      recoveryKey,
      proofKind: 'terminal_action_required',
    })).resolves.toMatchObject({
      status: 'cancelled',
      terminalReason: 'terminal_action_required',
    });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'cancelled',
      terminalReason: 'terminal_action_required',
    });
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'runtime_auth_recovery_terminal',
      reason: 'terminal_action_required',
    }));
  });

  it('records scheduled recovery diagnostics with typed runtime-auth recovery transcript events', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    const scheduled = diagnostics.find((event) => event.event === 'runtime_auth_recovery_enqueue');
    expect(scheduled?.transcriptEvent).toMatchObject({
      type: 'connected-service-runtime-auth-recovery',
      status: 'retry_scheduled',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
      nextRetryAtMs: 1_100,
      terminal: false,
      diagnostic: {
        code: 'recovery_retry_scheduled',
        source: 'runtime_auth_recovery',
        failurePhase: 'runtime_auth_recovery',
      },
    });
  });

  it('records dead-letter diagnostics with typed runtime-auth recovery transcript events', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 1,
      recover: async () => ({
        status: 'generation_apply_failed',
        errorCode: 'hot_apply_failed',
        diagnostics: {
          underlyingError: 'timeout of 5000ms exceeded',
        },
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await scheduler.wake({ sessionId: 'session-1', reason: 'manual' });

    const deadLetter = diagnostics.find((event) => event.event === 'runtime_auth_recovery_dead_letter');
    expect(deadLetter?.transcriptEvent).toMatchObject({
      type: 'connected-service-runtime-auth-recovery',
      status: 'dead_lettered',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
      terminal: true,
      diagnostic: {
        code: 'recovery_dead_lettered',
        source: 'runtime_auth_recovery',
        failurePhase: 'runtime_auth_recovery',
      },
    });
  });

  it('backs off retryable apply failures instead of persisting checking intents as immediately due', async () => {
    vi.useFakeTimers();
    try {
      let now = 1_000;
      const retryableApplyFailure = {
        status: 'generation_apply_failed',
        errorCode: 'hot_apply_failed',
        diagnostics: {
          underlyingError: 'timeout of 5000ms exceeded',
        },
      };
      const scheduler = new RuntimeAuthRecoveryScheduler({
        nowMs: () => now,
        baseBackoffMs: 100,
        maxBackoffMs: 1_000,
        jitterMs: () => 0,
        recover: async () => retryableApplyFailure,
      });

      await scheduler.enqueueApplyFailure({
        sessionId: 'session-1',
        switchesThisTurn: 1,
        classification: classification(),
        result: retryableApplyFailure,
      });

      await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
        .resolves.toEqual({ status: 'waiting' });

      const intent = scheduler.read('session-1');
      expect(intent).toMatchObject({
        status: 'waiting',
        attemptCount: 1,
        failurePhase: 'apply',
        lastErrorClassification: { kind: 'timeout', retryable: true },
      } satisfies Partial<RuntimeAuthRecoveryIntent>);
      expect(intent?.nextRetryAtMs).toBe(now + 200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('backs off retryable handler failures instead of persisting checking intents as immediately due', async () => {
    vi.useFakeTimers();
    try {
      let now = 2_000;
      const scheduler = new RuntimeAuthRecoveryScheduler({
        nowMs: () => now,
        baseBackoffMs: 100,
        maxBackoffMs: 1_000,
        jitterMs: () => 0,
        recover: async () => {
          throw new Error('timeout of 5000ms exceeded');
        },
      });

      await scheduler.enqueueHandlerFailure({
        sessionId: 'session-1',
        switchesThisTurn: 1,
        classification: classification(),
        error: new Error('timeout of 5000ms exceeded'),
      });

      await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
        .resolves.toEqual({ status: 'waiting' });

      const intent = scheduler.read('session-1');
      expect(intent).toMatchObject({
        status: 'waiting',
        attemptCount: 1,
        failurePhase: 'handler',
        lastErrorClassification: { kind: 'timeout', retryable: true },
      } satisfies Partial<RuntimeAuthRecoveryIntent>);
      expect(intent?.nextRetryAtMs).toBe(now + 200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves attempt state when the same runtime-auth failure is reported again', async () => {
    let now = 2_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => now,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 3,
      recover: async () => {
        throw new Error('timeout of 5000ms exceeded');
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'waiting',
      attemptCount: 1,
      nextRetryAtMs: 2_200,
    } satisfies Partial<RuntimeAuthRecoveryIntent>);

    now = 2_050;
    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 2,
      classification: classification(),
      error: Object.assign(new Error('socket reset'), { code: 'ECONNRESET' }),
    });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'waiting',
      attemptCount: 1,
      nextRetryAtMs: 2_200,
      switchesThisTurn: 2,
      lastErrorClassification: { kind: 'network', retryable: true },
    } satisfies Partial<RuntimeAuthRecoveryIntent>);
  });

  it('does not double-enqueue when the same runtime-auth failure is reported through two paths (single owner per recovery key)', async () => {
    // S3: the control-server endpoint enqueues on failure; a sibling report path may also enqueue.
    // Both are keyed by {sessionId, serviceId, profileId, groupId} and coalesce via upsert-merge,
    // so a single failure can never produce two competing durable recovery intents/timers.
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 3,
      recover: async () => ({ status: 'session_endpoint_unavailable', reason: 'down' }),
    });

    const failure = {
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    } as const;

    // Apply-failure path + handler-failure path for the SAME failure.
    await scheduler.enqueueApplyFailure({
      sessionId: failure.sessionId,
      switchesThisTurn: failure.switchesThisTurn,
      classification: failure.classification,
      result: { status: 'generation_apply_failed', errorCode: 'hot_apply_failed', diagnostics: { underlyingError: 'connect ECONNREFUSED' } },
    });
    await scheduler.enqueueHandlerFailure(failure);

    // Exactly one durable intent for the session despite two enqueues.
    expect(scheduler.readForSession('session-1')).toHaveLength(1);
  });

  it('coalesces duplicate runtime-auth reports for the same failing access-token fingerprint', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 3,
      recover: async () => ({ status: 'session_endpoint_unavailable', reason: 'down' }),
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classificationFor({
        kind: 'auth_expired',
        serviceId: 'claude-subscription',
        groupId: 'claude',
        profileId: 'member-a',
        failingAccessTokenFingerprint: 'sha256:aaaaaaaa',
      }),
      error: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    });
    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 2,
      classification: classificationFor({
        kind: 'auth_expired',
        serviceId: 'claude-subscription',
        groupId: 'claude',
        profileId: 'member-b',
        failingAccessTokenFingerprint: 'sha256:aaaaaaaa',
      }),
      error: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    });

    expect(scheduler.readForSession('session-1')).toHaveLength(1);
    expect(scheduler.read('session-1')).toMatchObject({
      serviceId: 'claude-subscription',
      groupId: 'claude',
      profileId: 'member-b',
      switchesThisTurn: 2,
      classification: expect.objectContaining({
        failingAccessTokenFingerprint: 'sha256:aaaaaaaa',
      }),
    } satisfies Partial<RuntimeAuthRecoveryIntent>);
  });

  it('coalesces group-backed recoveries even when the reported profile changes within the same group', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 3,
      recover: async () => ({ status: 'credential_refreshed' }),
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classificationFor({
        serviceId: 'openai-codex',
        groupId: 'codex-group',
        profileId: 'member-a',
      }),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 2,
      classification: classificationFor({
        serviceId: 'openai-codex',
        groupId: 'codex-group',
        profileId: 'member-b',
      }),
      error: new Error('timeout of 5000ms exceeded'),
    });

    expect(scheduler.readForSession('session-1')).toHaveLength(1);
    expect(scheduler.read('session-1')).toMatchObject({
      serviceId: 'openai-codex',
      groupId: 'codex-group',
      profileId: 'member-b',
      switchesThisTurn: 2,
    } satisfies Partial<RuntimeAuthRecoveryIntent>);
  });

  it('does not revive an exhausted runtime-auth recovery intent when the provider reports the same failure again', async () => {
    let now = 3_000;
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => now,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 1,
      recover: async () => {
        throw new Error('timeout of 5000ms exceeded');
      },
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'exhausted' });
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'exhausted',
      attemptCount: 1,
      maxAttempts: 1,
    } satisfies Partial<RuntimeAuthRecoveryIntent>);

    now = 3_050;
    await expect(scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 2,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    })).resolves.toMatchObject({
      status: 'exhausted',
      retryable: false,
    });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'exhausted',
      attemptCount: 1,
      maxAttempts: 1,
      nextRetryAtMs: null,
    } satisfies Partial<RuntimeAuthRecoveryIntent>);
    expect(diagnostics.filter((event) => event.event === 'runtime_auth_recovery_dead_letter')).toHaveLength(1);
  });

  // BANNER self-heal: an exhausted dead-letter is "recovery unproven", not "account
  // broken". Later POSITIVE provider-outcome proof on the same key (a real healthy
  // turn on that profile) is the strongest possible evidence the account works, so
  // it must clear the dead-letter and publish a terminal `recovered` resolution.
  // Honest dead-letters are untouched: a genuinely broken account never produces proof.
  it('clears an exhausted dead-letter on later recovered provider-outcome proof and emits a recovered resolution', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 3_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 1,
      recover: async () => {
        throw new Error('timeout of 5000ms exceeded');
      },
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'exhausted' });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'exhausted' });

    await expect(scheduler.markProviderOutcomeProofByKey({
      recoveryKey,
      proofKind: 'provider_activity',
    })).resolves.toMatchObject({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'recovered',
      lastSettledTransition: 'recovered',
    });
    const resolution = diagnostics.find((event) => (
      event.event === 'runtime_auth_recovery_success'
      && event.reason === 'dead_letter_resolved_by_provider_outcome_proof'
    ));
    expect(resolution).toMatchObject({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });
    expect(resolution?.transcriptEvent).toMatchObject({
      type: 'connected-service-runtime-auth-recovery',
      status: 'recovered',
      terminal: true,
      reason: 'dead_letter_resolved_by_provider_outcome_proof',
    });

    // The cleared key is free to re-arm a fresh recovery on a NEW failure.
    await expect(scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    })).resolves.toMatchObject({ status: 'scheduled', retryable: true });
  });

  it('does not clear an exhausted dead-letter through non-proof success or terminal proof', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 3_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 1,
      recover: async () => {
        throw new Error('timeout of 5000ms exceeded');
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'exhausted' });

    // Internal success claims are exactly what the dead-letter distrusts.
    await scheduler.markSucceededByKey(recoveryKey);
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'exhausted' });

    // Terminal proof never resurrects/clears an exhausted record either.
    await scheduler.markProviderOutcomeProofByKey({
      recoveryKey,
      proofKind: 'terminal_action_required',
    });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'exhausted' });
  });

  it('coalesces duplicate reports while a same-key recovery check is in flight', async () => {
    const recoverStarted = createDeferred<void>();
    const recoverOutcome = createDeferred<unknown>();
    const recover = vi.fn(async () => {
      recoverStarted.resolve();
      return await recoverOutcome.promise;
    });
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 4_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 3,
      recover,
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    const wakePromise = scheduler.wake({ sessionId: 'session-1', reason: 'manual' });
    await recoverStarted.promise;

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 2,
      classification: classification(),
      error: Object.assign(new Error('socket reset'), { code: 'ECONNRESET' }),
    });

    expect(recover).toHaveBeenCalledTimes(1);
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'checking',
      attemptCount: 1,
      switchesThisTurn: 2,
      lastErrorClassification: { kind: 'network', retryable: true },
    } satisfies Partial<RuntimeAuthRecoveryIntent>);

    recoverOutcome.resolve({
      status: 'generation_apply_failed',
      errorCode: 'hot_apply_failed',
      diagnostics: {
        underlyingError: 'timeout of 5000ms exceeded',
      },
    });
    await expect(wakePromise).resolves.toEqual({ status: 'waiting' });
    expect(recover).toHaveBeenCalledTimes(1);
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'waiting',
      attemptCount: 1,
      switchesThisTurn: 2,
      failurePhase: 'handler',
      // A transient network handler failure now carries the specific endpoint-unavailable reason.
      failureReason: 'session_endpoint_unavailable',
      lastError: 'socket reset',
      lastErrorClassification: { kind: 'network', retryable: true },
    } satisfies Partial<RuntimeAuthRecoveryIntent>);
  });

  it('routes thrown generation apply failures through apply-failure retry classification', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 3_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
    });
    const error = new Error('connected_service_auth_generation_apply_failed:post_switch_verification_failed');
    Object.assign(error, {
      connectedServiceAuthGenerationApplyFailure: {
        diagnostics: {
          retryable: true,
          verification: {
            reason: 'active_account_probe_missing_account_id',
          },
        },
      },
    });

    await expect(scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error,
    })).resolves.toMatchObject({
      status: 'scheduled',
      retryable: true,
      nextRetryAtMs: 3_100,
    });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'waiting',
      failurePhase: 'apply',
      failureReason: 'post_switch_verification_failed',
      lastError: 'active_account_probe_missing_account_id',
      lastErrorClassification: { kind: 'protocol_error', retryable: true },
    } satisfies Partial<RuntimeAuthRecoveryIntent>);
  });

  it('backs off stale-process restart failures during recovery instead of cancelling the intent', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 4_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'switch_attempted',
        result: {
          status: 'generation_apply_failed',
          errorCode: 'restart_failed',
          diagnostics: {
            failurePhase: 'restart',
            retryable: true,
            underlyingError: 'Error: kill ESRCH',
          },
        },
      }),
    });

    await scheduler.enqueueApplyFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      result: {
        status: 'generation_apply_failed',
        errorCode: 'provider_account_adoption_mismatch',
        diagnostics: {
          retryable: true,
          verification: { reason: 'provider_account_adoption_mismatch' },
        },
      },
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'waiting',
      attemptCount: 1,
      failurePhase: 'apply',
      lastError: 'restart_failed',
      lastErrorClassification: { kind: 'protocol_error', retryable: true },
    } satisfies Partial<RuntimeAuthRecoveryIntent>);
  });

  it('keeps restart acceptance without provider-outcome proof in resumed_awaiting_proof', async () => {
    const diagnostics: string[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed', restartRequested: true }),
      recordDiagnostic: (event) => {
        diagnostics.push(event.event);
      },
    });

    await scheduler.enqueueApplyFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      result: {
        status: 'generation_apply_failed',
        errorCode: 'hot_apply_failed',
        diagnostics: {
          underlyingError: 'timeout of 5000ms exceeded',
        },
      },
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      lastError: 'recovery_unproven_awaiting_provider_outcome',
    });
    expect(diagnostics).not.toContain('runtime_auth_recovery_success');
    expect(diagnostics).not.toContain('runtime_auth_recovery_terminal');
  });

  it('uses the configured provider-outcome pending wait window after credential_refreshed without proof', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      providerOutcomePendingWaitMs: 5_000,
      recover: async () => ({ status: 'credential_refreshed', restartRequested: true }),
    });

    await scheduler.enqueueApplyFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      result: {
        status: 'generation_apply_failed',
        errorCode: 'hot_apply_failed',
        diagnostics: {
          underlyingError: 'timeout of 5000ms exceeded',
        },
      },
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      lastError: 'recovery_unproven_awaiting_provider_outcome',
      nextRetryAtMs: 6_000,
    });
  });

  it('does not dead-letter repeated local completions while provider outcome proof is pending', async () => {
    const warning = vi.spyOn(logger, 'warnFile').mockImplementation(() => {});
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 2,
      providerOutcomePendingWaitMs: 250,
      recover: async () => ({ status: 'credential_refreshed', restartRequested: true }),
    });

    await scheduler.enqueueApplyFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      result: {
        status: 'generation_apply_failed',
        errorCode: 'hot_apply_failed',
        diagnostics: {
          underlyingError: 'timeout of 5000ms exceeded',
        },
      },
    });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
        .resolves.toEqual({ status: 'waiting' });
      const intent = scheduler.read('session-1');
      expect(intent).toMatchObject({
        status: 'resumed_awaiting_proof',
        lastError: 'recovery_unproven_awaiting_provider_outcome',
        attemptCount: 1,
      });
      expect(intent?.status).not.toBe('exhausted');
      if (attempt > 0) expect(warning).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        reason: 'untargeted_provider_outcome_proof_refresh', sessionId: 'session-1',
      }));
      nowMs += 250;
    }
    warning.mockRestore();
  });

  it('keeps a credential-refresh continuation targeted and bounded while provider proof is absent', async () => {
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 2,
      providerOutcomePendingWaitMs: 250,
      recover: async () => ({
        status: 'credential_refreshed',
        restartRequested: false,
        pendingProviderOutcome: true,
        activeProfileId: 'primary',
        generation: 2,
        credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
      }),
    });

    await scheduler.enqueueApplyFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      result: {
        status: 'generation_apply_failed',
        errorCode: 'hot_apply_failed',
        diagnostics: {
          underlyingError: 'timeout of 5000ms exceeded',
        },
      },
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      attemptCount: 1,
      pendingTargetProfileId: 'primary',
      pendingTargetGeneration: 2,
    });

    nowMs += 250;
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'exhausted' });
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'exhausted',
      attemptCount: 2,
      pendingTargetProfileId: 'primary',
      pendingTargetGeneration: 2,
    });
  });

  it('clears a durable resumed_awaiting_proof intent on matching provider activity proof', async () => {
    const diagnostics: string[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      providerOutcomePendingWaitMs: 5_000,
      recover: async () => ({ status: 'credential_refreshed', restartRequested: true }),
      recordDiagnostic: (event) => {
        diagnostics.push(event.event);
      },
    });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await scheduler.enqueueApplyFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      result: {
        status: 'generation_apply_failed',
        errorCode: 'hot_apply_failed',
        diagnostics: {
          underlyingError: 'timeout of 5000ms exceeded',
        },
      },
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'resumed_awaiting_proof',
      lastError: 'recovery_unproven_awaiting_provider_outcome',
    });

    await expect(scheduler.markProviderOutcomeProofByKey({
      recoveryKey,
      proofKind: 'provider_activity',
    })).resolves.toMatchObject({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    expect(scheduler.readByKey(recoveryKey)).toMatchObject({
      status: 'recovered',
      lastSettledTransition: 'recovered',
    });
    expect(diagnostics).toContain('runtime_auth_recovery_success');
  });

  it('marks durable recovery wake-ups as scheduler retries for downstream recovery guards', async () => {
    const recover = vi.fn(async () => ({ status: 'credential_refreshed' as const }));
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover,
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(recover).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: expect.objectContaining({ serviceId: 'openai-codex' }),
      source: 'scheduler_retry',
    }));
  });

  it('uses the existing durable key as continuation origin for an identity-less predecessor wait', async () => {
    const intents = new Map<string, RuntimeAuthRecoveryIntent>();
    const recover = vi.fn(async () => ({ status: 'session_not_found' as const }));
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000, recover,
      durableStore: {
        read: (key) => intents.get(key) ?? null,
        readAll: () => [...intents.entries()],
        write: (key, intent) => { intents.set(key, intent); },
        remove: (key) => { intents.delete(key); },
      },
    });
    try {
      await scheduler.enqueueHandlerFailure({
        sessionId: 'predecessor-wait', switchesThisTurn: 0, classification: classification(),
        error: Object.assign(new Error('transport unavailable'), { code: 'ECONNRESET' }),
      });
      const [entry] = [...intents.entries()];
      if (!entry) throw new Error('Expected a persisted wait');
      const [key, { attemptId: _attemptId, ...intent }] = entry;
      intents.set(key, { ...intent, v: 1 });
      await scheduler.wakeByKey({ recoveryKey: key, reason: 'manual' });
      expect(recover).toHaveBeenCalledWith(expect.objectContaining({ interruptedOriginId: key }));
    } finally { scheduler.dispose(); }
  });

  it('does NOT clear recovery on a generic ok:true switch result without proof (keeps it pending)', async () => {
    const diagnostics: string[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'switch_attempted',
        result: {
          ok: true,
          action: 'restart_requested',
        },
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event.event);
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      lastError: 'recovery_unproven_awaiting_provider_outcome',
    });
    expect(diagnostics).not.toContain('runtime_auth_recovery_success');
  });

  it('clears recovery when provider activity is proven', async () => {
    const diagnostics: string[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'switch_attempted',
        result: {
          status: 'provider_outcome_observed',
          proofKind: 'provider_activity',
        },
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event.event);
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'succeeded' });

    expect(scheduler.read('session-1')).toBeNull();
    expect(diagnostics).toContain('runtime_auth_recovery_success');
    expect(diagnostics).not.toContain('runtime_auth_recovery_terminal');
  });

  it('keeps recovery waiting when a genuinely fresh candidate is selected without later provider proof', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'switch_attempted',
        result: {
          status: 'switched',
          fromProfileId: 'primary',
          activeProfileId: 'backup',
          generation: 2,
        },
      }),
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      lastError: 'recovery_unproven_awaiting_provider_outcome',
    });
  });

  it('schedules a fresh same-key recovery after later provider proof clears a fresh-candidate wait', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'switch_attempted',
        result: {
          status: 'switched',
          fromProfileId: 'primary',
          activeProfileId: 'backup',
          generation: 2,
        },
      }),
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });
    await expect(scheduler.markProviderOutcomeProofByKey({
      recoveryKey,
      proofKind: 'provider_activity',
    })).resolves.toMatchObject({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });

    await expect(scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    })).resolves.toMatchObject({
      status: 'scheduled',
      retryable: true,
    });
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'waiting',
      attemptCount: 0,
    });
  });

  it('keeps stale-profile proof waits pending until provider outcome proof arrives', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'switch_attempted',
        result: {
          status: 'observed_generation',
          activeProfileId: 'backup',
          generation: 2,
        },
      }),
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      attemptCount: 1,
      pendingTargetProfileId: 'backup',
      pendingTargetGeneration: 2,
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      pendingTargetProfileId: 'backup',
      pendingTargetGeneration: 2,
    });
  });

  it('retains retry and dead-letter state for repeated stale-profile proof waits without provider proof', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    let recoverRuns = 0;
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 3,
      maxCoalescedReplays: 2,
      recover: async () => {
        recoverRuns += 1;
        return {
          status: 'switch_attempted',
          result: {
            status: 'observed_generation',
            activeProfileId: 'backup',
            generation: 2,
          },
        };
      },
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
    });

    // The first wake records the committed target. Later wakes for the original
    // failing profile must not delete the durable intent merely because the
    // pending target differs; the scheduler owns bounded retry/dead-letter state
    // until provider outcome proof or terminal proof arrives.
    for (let i = 0; i < 20; i += 1) {
      nowMs += 10 * 60_000;
      await scheduler.wake({ sessionId: 'session-1', reason: 'manual' });
    }

    expect(recoverRuns).toBeGreaterThan(1);
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'exhausted',
      pendingTargetProfileId: 'backup',
    });
    expect(diagnostics.map((event) => event.event)).toContain('runtime_auth_recovery_dead_letter');
    expect(diagnostics.map((event) => event.event)).not.toContain('runtime_auth_recovery_superseded');
  });

  it('removes a superseded recovery intent and lets the same key re-arm on a genuine future failure', async () => {
    // Incident 2026-06-12 (cmq8y3nlx): a stale persisted intent for a profile the session no
    // longer ran was replayed every retry. When the handler reports the recovery as superseded,
    // the intent must be REMOVED (not terminalized): a terminal record would block re-arming the
    // same recovery key on a genuine future failure (RD-REC-13), and a dead-letter would surface
    // a misleading "retry limit" to the user.
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'recovery_superseded',
        reason: 'failing_profile_inactive',
        serviceId: 'openai-codex',
        groupId: 'team',
        failingProfileId: 'primary',
        activeProfileId: 'backup',
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'superseded' });

    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });
    expect(scheduler.readByKey(recoveryKey)).toBeNull();
    expect(diagnostics.map((event) => event.event)).toContain('runtime_auth_recovery_superseded');
    expect(diagnostics.map((event) => event.event)).not.toContain('runtime_auth_recovery_dead_letter');
    expect(diagnostics.map((event) => event.event)).not.toContain('runtime_auth_recovery_terminal');

    // The key can re-arm immediately on a genuine future failure.
    await expect(scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
    })).resolves.toMatchObject({ status: 'scheduled', retryable: true });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'waiting' });
  });

  it('supersedes (never terminalizes) an intent whose wake hands ownership to the temporary-throttle scheduler (A1-MED-1)', async () => {
    // A transient capacity failure (e.g. 529) durably enqueues a runtime-auth intent; on wake
    // the handler arms the TemporaryThrottleRecoveryScheduler and returns temporary_retry_armed.
    // Treating that unrecognized status as TERMINAL persisted an unclearable `cancelled` record
    // for 7 days, silently blocking durable retry for a subsequent REAL usage-limit on the key.
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'temporary_retry_armed',
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'team',
        retryAfterMs: 30_000,
        resetAtMs: null,
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'superseded' });

    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });
    expect(scheduler.readByKey(recoveryKey)).toBeNull();
    expect(diagnostics.map((event) => event.event)).toContain('runtime_auth_recovery_superseded');
    expect(diagnostics.map((event) => event.event)).not.toContain('runtime_auth_recovery_terminal');

    // The key can re-arm immediately on a genuine future failure (e.g. a real usage limit).
    await expect(scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
    })).resolves.toMatchObject({ status: 'scheduled', retryable: true });
    expect(scheduler.readByKey(recoveryKey)).toMatchObject({ status: 'waiting' });
  });

  it('supersedes an intent when the temporary retry could not be armed instead of dead-lettering the key (A1-MED-1)', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'temporary_retry_unavailable',
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'team',
        retryAfterMs: 30_000,
        resetAtMs: null,
        reason: 'scheduler_unavailable',
      }),
    });

    await scheduler.beginClassifiedFailure({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      classification: classification(),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'superseded' });
    const recoveryKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'team',
    });
    expect(scheduler.readByKey(recoveryKey)).toBeNull();
  });

  it('keeps stale-profile proof waits pending across churned group generations', async () => {
    // Sibling sessions may bump the shared group generation between replays. Once the pending
    // target profile differs from the original failing profile, the old intent is stale and must
    // clear instead of chasing newer generations for the same target profile.
    let generation = 2;
    const recover = vi.fn(async () => ({
      status: 'switch_attempted' as const,
      result: {
        status: 'observed_generation' as const,
        activeProfileId: 'backup',
        generation: generation++,
      },
    }));
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover,
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      attemptCount: 1,
      pendingTargetProfileId: 'backup',
      pendingTargetGeneration: 2,
    });

    // Replay reproduces the same target PROFILE at a churned generation.
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });
    expect(recover).toHaveBeenCalledTimes(2);
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      pendingTargetProfileId: 'backup',
      pendingTargetGeneration: 3,
    });
  });

  it('does consume another retry attempt when the pending proof target itself re-fails', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async (input) => ({
        status: 'switch_attempted',
        result: {
          status: 'observed_generation',
          activeProfileId: 'backup',
          generation: 2,
          ...(input.classification.profileId === 'backup'
            ? { fromProfileId: 'backup' }
            : {}),
        },
      }),
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classificationFor({ profileId: 'backup' }),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      attemptCount: 2,
      pendingTargetProfileId: 'backup',
      pendingTargetGeneration: 2,
    });
  });

  it('does not supersede an original-profile proof wait before provider outcome proof', async () => {
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const recover = vi.fn(async () => ({
      status: 'switch_attempted' as const,
      result: {
        status: 'observed_generation' as const,
        activeProfileId: 'backup',
        generation: 2,
      },
    }));
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover,
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classificationFor({
        serviceId: 'openai-codex',
        groupId: 'codex-group',
        profileId: 'primary',
      }),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'resumed_awaiting_proof',
      classification: expect.objectContaining({ profileId: 'primary' }),
      pendingTargetProfileId: 'backup',
      pendingTargetGeneration: 2,
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(recover).toHaveBeenCalledTimes(2);
    expect(scheduler.readByKey(buildRuntimeAuthRecoveryKey({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
    }))).toMatchObject({
      status: 'resumed_awaiting_proof',
      pendingTargetProfileId: 'backup',
    });
    expect(diagnostics.map((event) => event.event)).not.toContain('runtime_auth_recovery_superseded');
    expect(diagnostics.map((event) => event.event)).not.toContain('runtime_auth_recovery_dead_letter');
  });

  it('sanitizes provider handler error messages before persisting recovery diagnostics', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({ status: 'credential_refreshed' }),
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout Bearer raw-secret-token refreshToken=raw-refresh-token'),
    });

    const intent = scheduler.read('session-1');
    expect(intent?.lastError).not.toContain('raw-secret-token');
    expect(intent?.lastError).not.toContain('raw-refresh-token');
    expect(intent?.lastError).toContain('[REDACTED]');
  });

  it('keeps recovery WAITING (not terminal) when a recovery fetch hits ECONNREFUSED (session_endpoint_unavailable)', async () => {
    // Reproduces the live incident: an unreachable session control endpoint during recovery must
    // NOT be terminalized — it is a transient outage that should stay retryable/waiting.
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const econnrefused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:52753'), {
      code: 'ECONNREFUSED',
    });
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => {
        throw econnrefused;
      },
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({ status: 'waiting' });
    const events = diagnostics.map((event) => event.event);
    expect(events).not.toContain('runtime_auth_recovery_terminal');
    expect(events).not.toContain('runtime_auth_recovery_success');
  });

  it('does NOT dead-letter on the first endpoint-unavailable network failure', async () => {
    // A single local outage must not consume the whole attempt budget toward exhausted.
    const econnrefused = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 5,
      recover: async () => {
        throw econnrefused;
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    await scheduler.wake({ sessionId: 'session-1', reason: 'manual' });
    const intent = scheduler.read('session-1');
    expect(intent?.status).toBe('waiting');
    expect(intent?.attemptCount).toBeLessThan(intent?.maxAttempts ?? 0);
  });

  it('keeps recovery WAITING when the handler returns a daemon_lifecycle_unavailable deferral', async () => {
    // The recovery handler early-returned because the daemon was shutting down. This must not be a
    // success and must not be terminal: stay waiting so a healthy future daemon re-drives it.
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'daemon_lifecycle_unavailable',
        reason: 'recovery_deferred_shutdown',
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });

    expect(scheduler.read('session-1')).toMatchObject({
      status: 'waiting',
      lastError: 'recovery_deferred_shutdown',
    });
    const events = diagnostics.map((event) => event.event);
    expect(events).not.toContain('runtime_auth_recovery_success');
    expect(events).not.toContain('runtime_auth_recovery_terminal');
  });

  it('does NOT dead-letter after MANY consecutive endpoint-unavailable results (degraded retries do not advance attemptCount)', async () => {
    // S2: a long local-endpoint outage must not dead-letter a recoverable session faster than a
    // real provider failure. Degraded lifecycle/endpoint-unavailable retries are a separate track
    // that does not consume the normal attempt budget toward max/dead-letter.
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 3,
      recover: async () => ({
        status: 'session_endpoint_unavailable',
        reason: 'connect ECONNREFUSED 127.0.0.1:52753',
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    // Drive far more wakes than maxAttempts; with only endpoint-unavailable results it must never
    // dead-letter.
    for (let i = 0; i < 10; i += 1) {
      await scheduler.wake({ sessionId: 'session-1', reason: 'manual' });
      nowMs += 10_000;
    }

    const intent = scheduler.read('session-1');
    expect(intent?.status).toBe('waiting');
    const events = diagnostics.map((event) => event.event);
    expect(events).not.toContain('runtime_auth_recovery_dead_letter');
    expect(events).not.toContain('runtime_auth_recovery_terminal');
    // The normal attempt budget is untouched by degraded retries.
    expect(intent?.attemptCount ?? 0).toBeLessThan(intent?.maxAttempts ?? 0);
  });

  it('atomically persists the terminal visible event when the degraded recovery budget is exhausted', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxDegradedAttempts: 1,
      recover: async () => ({
        status: 'session_endpoint_unavailable',
        reason: 'connect ECONNREFUSED 127.0.0.1:52753',
      }),
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-degraded-terminal',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });
    await expect(scheduler.wake({ sessionId: 'session-degraded-terminal', reason: 'manual' }))
      .resolves.toEqual({ status: 'terminal' });

    const terminalIntent = scheduler.read('session-degraded-terminal');
    expect(terminalIntent).toMatchObject({
      status: 'cancelled',
      lastSettledTransition: 'terminal',
      terminalReason: 'degraded_recovery_attempts_exhausted',
    });
    expect(terminalIntent?.pendingVisibleEvents).toContainEqual(expect.objectContaining({
        attemptId: expect.stringMatching(/^runtime-auth-attempt:/),
        transition: 'terminal',
        transcriptEvent: expect.objectContaining({
          type: 'connected-service-runtime-auth-recovery',
          status: 'cancelled',
          terminal: true,
          reason: 'degraded_recovery_attempts_exhausted',
        }),
      }));
  });

  it('still dead-letters a genuine retryable provider failure within the normal attempt budget', async () => {
    // Guard against over-suppression: a real (non-degraded) retryable failure must still count
    // toward max_attempts and dead-letter as before.
    const diagnostics: RuntimeAuthRecoveryDiagnostic[] = [];
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      maxAttempts: 3,
      recover: async () => ({
        status: 'generation_apply_failed',
        errorCode: 'hot_apply_failed',
        diagnostics: { underlyingError: 'connect ECONNREFUSED 127.0.0.1:9999' },
      }),
      recordDiagnostic: (event) => {
        diagnostics.push(event);
      },
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    for (let i = 0; i < 5; i += 1) {
      await scheduler.wake({ sessionId: 'session-1', reason: 'manual' });
      nowMs += 10_000;
    }

    const events = diagnostics.map((event) => event.event);
    expect(events).toContain('runtime_auth_recovery_dead_letter');
  });

  it('keeps recovery WAITING when the handler returns a session_endpoint_unavailable result', async () => {
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
      jitterMs: () => 0,
      recover: async () => ({
        status: 'session_endpoint_unavailable',
        reason: 'connect ECONNREFUSED 127.0.0.1:52753',
      }),
    });

    await scheduler.enqueueHandlerFailure({
      sessionId: 'session-1',
      switchesThisTurn: 1,
      classification: classification(),
      error: new Error('timeout of 5000ms exceeded'),
    });

    await expect(scheduler.wake({ sessionId: 'session-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'waiting' });
    expect(scheduler.read('session-1')).toMatchObject({
      status: 'waiting',
      lastError: 'session_endpoint_unavailable',
    });
  });
});
