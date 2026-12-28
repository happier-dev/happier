import {
  buildProviderAccountUsageRecordId,
  type ProviderAccountUsageRecordKeyV1,
  type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';

import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../selection/selectConnectedServiceAuthGroupCandidate';
import type { ConnectedServiceAuthGroupAccountUsageView } from '../switching/buildConnectedServiceAuthGroupSwitchStateFromAccountUsage';
import {
  canDisplayAccountUsageForQuota,
  canDriveQuotaLifecycleEdge,
  evaluateConnectedServiceAuthGroupQuotaLifecycle,
  type ConnectedServiceAuthGroupQuotaLifecycleState,
} from './lifecycle';

function createGroup(): ConnectedServiceAuthGroupAccountUsageView {
  return {
    serviceId: 'openai-codex',
    groupId: 'team',
    activeProfileId: 'primary',
    generation: 4,
    policy: {
      ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
      autoSwitch: true,
      strategy: 'priority',
      cooldownMs: 500,
    },
    members: ['primary', 'backup'].map((profileId, index) => ({
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId,
      priority: index,
      enabled: true,
      state: {},
      createdAt: index + 1,
      updatedAt: index + 1,
    })),
  };
}

function createUsageSnapshot(input: Readonly<{
  profileId: string;
  nowMs: number;
  remainingPct: number;
  resetAtMs?: number | null;
  fetchedAtMs?: number;
  staleAfterMs?: number;
  confidence?: ProviderAccountUsageSnapshotV1['confidence'];
  accountSubjectKind?: ProviderAccountUsageSnapshotV1['accountSubject']['kind'];
}>): ProviderAccountUsageSnapshotV1 {
  const accountSubjectId = `acct_${input.profileId}`;
  const recordKey: ProviderAccountUsageRecordKeyV1 = {
    providerId: 'codex',
    accountSubjectId,
    subjectKind: input.accountSubjectKind === 'provisionalLocalSubject' ? 'unknown' : 'account',
    quotaScope: 'account',
  };
  return {
    v: 1,
    recordId: buildProviderAccountUsageRecordId(recordKey),
    recordKey,
    providerId: 'codex',
    accountSubject: input.accountSubjectKind === 'provisionalLocalSubject'
      ? { kind: 'provisionalLocalSubject', id: accountSubjectId, mergeKey: `openai-codex:${input.profileId}` }
      : { kind: 'providerSubject', id: accountSubjectId },
    observedAtMs: input.nowMs,
    fetchedAtMs: input.fetchedAtMs ?? input.nowMs,
    staleAfterMs: input.staleAfterMs ?? 300_000,
    source: 'runtimeSignal',
    confidence: input.confidence ?? 'confirmed',
    state: 'loaded_data',
    planLabel: 'Pro',
    accountLabel: `${input.profileId}@example.test`,
    meters: [{
      meterId: 'weekly',
      label: 'Weekly',
      used: null,
      limit: null,
      unit: 'unknown',
      utilizationPct: 100 - input.remainingPct,
      remainingPct: input.remainingPct,
      resetsAt: input.resetAtMs ?? null,
      status: 'ok',
      details: { limitCategory: 'usage_limit' },
    }],
  };
}

function snapshotMap(...snapshots: ProviderAccountUsageSnapshotV1[]): Map<string, ProviderAccountUsageSnapshotV1> {
  return new Map(snapshots.map((snapshot) => {
    const profileId = typeof snapshot.accountLabel === 'string' ? snapshot.accountLabel.split('@')[0] ?? '' : '';
    return [profileId, snapshot] as const;
  }));
}

describe('evaluateConnectedServiceAuthGroupQuotaLifecycle', () => {
  it('uses quota-source validity beyond the former caller freshness ceiling and rejects source-expired evidence', () => {
    const nowMs = 1_000_000;
    const group = createGroup();
    const evaluate = (staleAfterMs: number) => evaluateConnectedServiceAuthGroupQuotaLifecycle({
      mode: 'live_account_usage_change',
      group,
      changedProfileId: 'primary',
      changedGroupGeneration: group.generation,
      previousState: { status: 'unblocked' },
      snapshotsByProfileId: snapshotMap(...['primary', 'backup'].map(profileId => createUsageSnapshot({
        profileId,
        nowMs,
        fetchedAtMs: nowMs - 6 * 60_000,
        staleAfterMs,
        remainingPct: 0,
        resetAtMs: nowMs + 60_000,
      }))),
      activeSessionIds: ['session-1'],
      nowMs,
    });

    expect(evaluate(10 * 60_000).edge).toEqual(expect.objectContaining({ phase: 'blocked' }));
    expect(evaluate(60_000)).toEqual({ edge: { phase: 'no_edge' }, nextState: { status: 'unblocked' } });
  });

  it('leaves the reset undated when a pool exclusion only has a cooldown', () => {
    const nowMs = 1_000_000;
    const group = createGroup();
    const evaluation = evaluateConnectedServiceAuthGroupQuotaLifecycle({
      mode: 'live_account_usage_change',
      group: {
        ...group,
        members: group.members.map(member => ({
          ...member,
          state: { lastFailureKind: 'capacity', lastObservedAtMs: nowMs },
        })),
      },
      changedProfileId: 'primary',
      changedGroupGeneration: group.generation,
      previousState: { status: 'unblocked' },
      snapshotsByProfileId: snapshotMap(...group.members.map(({ profileId }) =>
        createUsageSnapshot({ profileId, nowMs, remainingPct: 90 }))),
      activeSessionIds: ['session-1'],
      nowMs,
    });

    expect(evaluation.edge).toMatchObject({ phase: 'blocked', resetAtMs: null });
  });

  it('emits one blocked edge and one recovered edge for live fresh stable account-usage evidence', () => {
    const nowMs = 1_000_000;
    const resetAtMs = nowMs + 600_000;
    const group = createGroup();
    const primaryBlocked = createUsageSnapshot({ profileId: 'primary', nowMs, remainingPct: 0, resetAtMs });
    const backupBlocked = createUsageSnapshot({ profileId: 'backup', nowMs, remainingPct: 0, resetAtMs });

    const first = evaluateConnectedServiceAuthGroupQuotaLifecycle({
      mode: 'live_account_usage_change',
      group,
      changedProfileId: 'primary',
      changedGroupGeneration: group.generation,
      previousState: { status: 'unblocked' },
      snapshotsByProfileId: snapshotMap(primaryBlocked, backupBlocked),
      activeSessionIds: ['session-1'],
      nowMs,
    });
    expect(first.edge).toEqual(expect.objectContaining({
      phase: 'blocked',
      resetAtMs,
      sessionIds: ['session-1'],
    }));

    const duplicate = evaluateConnectedServiceAuthGroupQuotaLifecycle({
      mode: 'live_account_usage_change',
      group,
      changedProfileId: 'primary',
      changedGroupGeneration: group.generation,
      previousState: first.nextState,
      snapshotsByProfileId: snapshotMap(primaryBlocked, backupBlocked),
      activeSessionIds: ['session-1'],
      nowMs,
    });
    expect(duplicate.edge).toEqual({ phase: 'no_edge' });
    expect(duplicate.nextState).toBe(first.nextState);

    const backupRecovered = createUsageSnapshot({ profileId: 'backup', nowMs: nowMs + 1_000, remainingPct: 80 });
    const recovered = evaluateConnectedServiceAuthGroupQuotaLifecycle({
      mode: 'live_account_usage_change',
      group,
      changedProfileId: 'backup',
      changedGroupGeneration: group.generation,
      previousState: duplicate.nextState,
      snapshotsByProfileId: snapshotMap(primaryBlocked, backupRecovered),
      activeSessionIds: ['session-1'],
      nowMs: nowMs + 1_000,
    });
    expect(recovered.edge).toEqual(expect.objectContaining({
      phase: 'recovered',
      sessionIds: ['session-1'],
    }));
    expect(recovered.nextState).toEqual({ status: 'unblocked' });
  });

  it('reconstructs cold blocked state without emitting wait or recovered edges', () => {
    const nowMs = 1_000_000;
    const resetAtMs = nowMs + 600_000;
    const group = createGroup();

    const cold = evaluateConnectedServiceAuthGroupQuotaLifecycle({
      mode: 'cold_reconstruction',
      group,
      changedProfileId: 'primary',
      changedGroupGeneration: group.generation,
      previousState: { status: 'unblocked' },
      snapshotsByProfileId: snapshotMap(
        createUsageSnapshot({ profileId: 'primary', nowMs, remainingPct: 0, resetAtMs }),
        createUsageSnapshot({ profileId: 'backup', nowMs, remainingPct: 0, resetAtMs }),
      ),
      activeSessionIds: ['session-1'],
      nowMs,
    });

    expect(cold.edge).toEqual({ phase: 'no_edge' });
    expect(cold.nextState).toEqual({
      status: 'blocked',
      cycleId: `reset_at_${resetAtMs}`,
      resetAtMs,
    });
  });

  it('retains the original blocked cycle across a minute edge without letting it drift', () => {
    const nowMs = 1_000_000;
    const group = createGroup();
    const snapshots = (resetAtMs: number) => snapshotMap(
      createUsageSnapshot({ profileId: 'primary', nowMs, remainingPct: 0, resetAtMs }),
      createUsageSnapshot({ profileId: 'backup', nowMs, remainingPct: 0, resetAtMs }),
    );
    const options = { mode: 'live_account_usage_change' as const, group, changedProfileId: 'primary',
      changedGroupGeneration: group.generation, activeSessionIds: ['session-1'], nowMs };
    const first = evaluateConnectedServiceAuthGroupQuotaLifecycle({ ...options,
      previousState: { status: 'unblocked' }, snapshotsByProfileId: snapshots(1_199_000) });
    expect(first.edge.phase).toBe('blocked');
    const jittered = evaluateConnectedServiceAuthGroupQuotaLifecycle({ ...options,
      previousState: first.nextState, snapshotsByProfileId: snapshots(1_201_000) });
    expect(jittered.edge.phase).toBe('no_edge');
    expect(jittered.nextState).toBe(first.nextState);
    const next = evaluateConnectedServiceAuthGroupQuotaLifecycle({ ...options,
      previousState: jittered.nextState, snapshotsByProfileId: snapshots(19_199_000) });
    expect(next.edge.phase).toBe('blocked');
  });

  it('does not announce another account\'s later reset while an account still reads used up just after its own', () => {
    const resetAtMs = 1_000_000;
    const laterResetAtMs = resetAtMs + 4_800_000;
    const group = createGroup();
    const evaluate = (nowMs: number, primaryLeft: number, previousState: ConnectedServiceAuthGroupQuotaLifecycleState) =>
      evaluateConnectedServiceAuthGroupQuotaLifecycle({ mode: 'live_account_usage_change', group, changedProfileId: 'primary',
        changedGroupGeneration: group.generation, previousState, activeSessionIds: ['session-1'], nowMs,
        snapshotsByProfileId: snapshotMap(
          createUsageSnapshot({ profileId: 'primary', nowMs, remainingPct: primaryLeft, resetAtMs }),
          createUsageSnapshot({ profileId: 'backup', nowMs, remainingPct: 0, resetAtMs: laterResetAtMs })) });
    const blocked = evaluate(resetAtMs - 60_000, 0, { status: 'unblocked' });
    expect(blocked.edge).toMatchObject({ phase: 'blocked', resetAtMs });
    const late = evaluate(resetAtMs + 900, 0, blocked.nextState);
    expect(late).toEqual({ edge: { phase: 'no_edge' }, nextState: blocked.nextState });
    expect(evaluate(resetAtMs + 31_000, 95, late.nextState).edge).toMatchObject({ phase: 'recovered' });
  });

  it('does not infer blocked or recovered edges from partial group evidence', () => {
    const nowMs = 1_000_000;
    const group = createGroup();

    const partialBlocked = evaluateConnectedServiceAuthGroupQuotaLifecycle({
      mode: 'live_account_usage_change',
      group,
      changedProfileId: 'primary',
      changedGroupGeneration: group.generation,
      previousState: { status: 'unblocked' },
      snapshotsByProfileId: snapshotMap(createUsageSnapshot({ profileId: 'primary', nowMs, remainingPct: 0 })),
      activeSessionIds: ['session-1'],
      nowMs,
    });
    expect(partialBlocked.edge).toEqual({ phase: 'no_edge' });
    expect(partialBlocked.nextState).toEqual({ status: 'unblocked' });

    const previousState: ConnectedServiceAuthGroupQuotaLifecycleState = {
      status: 'blocked',
      cycleId: 'reset_at_1200000',
      resetAtMs: 1_200_000,
    };
    const partialRecovered = evaluateConnectedServiceAuthGroupQuotaLifecycle({
      mode: 'live_account_usage_change',
      group,
      changedProfileId: 'backup',
      changedGroupGeneration: group.generation,
      previousState,
      snapshotsByProfileId: snapshotMap(createUsageSnapshot({ profileId: 'backup', nowMs, remainingPct: 80 })),
      activeSessionIds: ['session-1'],
      nowMs,
    });
    expect(partialRecovered.edge).toEqual({ phase: 'no_edge' });
    expect(partialRecovered.nextState).toBe(previousState);
  });

  it('allows uncertain usage display but rejects estimated confidence for lifecycle policy unless explicitly allowed', () => {
    const nowMs = 1_000_000;
    const estimated = createUsageSnapshot({ profileId: 'primary', nowMs, remainingPct: 0, confidence: 'estimated' });

    expect(canDisplayAccountUsageForQuota(estimated)).toBe(true);
    expect(canDriveQuotaLifecycleEdge({
      snapshot: estimated,
      expectedGroupGeneration: 4,
      observedGroupGeneration: 4,
      nowMs,
    })).toEqual({ ok: false, reason: 'insufficient_confidence' });
    expect(canDriveQuotaLifecycleEdge({
      snapshot: estimated,
      expectedGroupGeneration: 4,
      observedGroupGeneration: 4,
      nowMs,
      allowUnconfirmedConfidence: true,
    })).toEqual({ ok: true });
  });

  it('rejects future-dated quota evidence for lifecycle decisions', () => {
    const nowMs = 1_000_000;
    const future = createUsageSnapshot({
      profileId: 'primary',
      nowMs,
      fetchedAtMs: nowMs + 900_000,
      remainingPct: 0,
    });

    expect(canDriveQuotaLifecycleEdge({
      snapshot: future,
      expectedGroupGeneration: 4,
      observedGroupGeneration: 4,
      nowMs,
    })).toEqual({ ok: false, reason: 'stale' });
  });
});
