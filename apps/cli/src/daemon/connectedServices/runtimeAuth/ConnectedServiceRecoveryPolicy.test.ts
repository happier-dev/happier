import { describe, expect, it } from 'vitest';

import { decideConnectedServiceRecovery } from './ConnectedServiceRecoveryPolicy';

const baseIssue = {
  serviceId: 'openai-codex',
  profileId: 'primary',
  groupId: 'main',
  resetsAtMs: null,
  retryAfterMs: null,
  planType: null,
  rateLimits: null,
  source: 'structured_provider_error' as const,
} as const;

describe('ConnectedServiceRecoveryPolicy', () => {
  it.each(['plan', 'validation', 'usage_limit', 'rate_limit'] as const)(
    'leaves model-scoped %s failures to model recovery, for profiles and groups', (kind) => {
      for (const selection of [
        { kind: 'profile', serviceId: baseIssue.serviceId, profileId: 'primary' },
        { kind: 'group', serviceId: baseIssue.serviceId, groupId: 'main', activeProfileId: 'primary' },
      ] as const) {
        expect(decideConnectedServiceRecovery({ actor: 'automatic', selection,
          issue: { ...baseIssue, kind, quotaScope: 'model', providerLimitId: 'gpt-6.1-sol' },
        })).toEqual({ action: 'no_op', reason: 'model_recovery_required' });
      }
    },
  );
  it.each([
    [undefined, { action: 'switch_account', toProfileId: 'backup' }],
    ['inherit', { action: 'switch_account', toProfileId: 'backup' }],
    ['legacy_ask', { action: 'switch_account', toProfileId: 'backup' }],
    ['legacy_auto_wait', { action: 'switch_account', toProfileId: 'backup' }],
    ['switch_then_wait', { action: 'switch_account', toProfileId: 'backup' }],
    ['ask', { action: 'hold_pool_account', mode: 'ask' }],
    ['wait', { action: 'hold_pool_account', mode: 'wait' }],
    [{ status: 'unavailable', source: 'project' }, { action: 'hold_pool_account', mode: 'ask' }],
  ] as const)('applies quota choice %j when a backup account is available', (preference, expected) => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: { ...baseIssue, kind: 'usage_limit', quotaScope: 'account', usageLimitRecoveryPreference: preference },
      selection: { kind: 'group', serviceId: baseIssue.serviceId, groupId: 'main', activeProfileId: 'primary' },
      groupCandidate: { status: 'selected', profileId: 'backup', applyMode: 'restart_rematerialize' },
    })).toMatchObject(expected);
  });

  it('moves the pool for a person who asks, also when the limit names no scope, and only within a pool', () => {
    const issue = { ...baseIssue, kind: 'usage_limit', quotaScope: 'unknown' } as const;
    const pool = { kind: 'group', serviceId: baseIssue.serviceId, groupId: 'main', activeProfileId: 'primary' } as const;
    expect(decideConnectedServiceRecovery({ actor: 'manual', issue, selection: pool })).toMatchObject({ action: 'switch_account', groupId: 'main' });
    expect(decideConnectedServiceRecovery({ actor: 'automatic', issue, selection: pool })).toMatchObject({ action: 'profile_action_required', reason: 'usage_limit' });
    expect(decideConnectedServiceRecovery({ actor: 'manual', issue,
      selection: { kind: 'profile', serviceId: baseIssue.serviceId, profileId: 'primary' } })).toMatchObject({ action: 'profile_action_required', reason: 'usage_limit' });
  });
  it('preserves a novel qualified service identity through account-scoped group recovery', () => {
    const service = {
      pluginId: 'acme.connected-accounts',
      localId: 'service/with/path',
    } as const;

    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'usage_limit',
        ...baseIssue,
        serviceId: service,
        limitCategory: 'usage_limit',
        quotaScope: 'account',
      },
      selection: {
        kind: 'group',
        serviceId: service,
        groupId: 'main',
        activeProfileId: 'primary',
      },
      groupCandidate: {
        status: 'selected',
        profileId: 'backup',
        applyMode: 'restart_rematerialize',
      },
    })).toEqual({
      action: 'switch_account',
      mode: 'restart_rematerialize',
      serviceId: service,
      groupId: 'main',
      fromProfileId: 'primary',
      toProfileId: 'backup',
      reason: 'usage_limit',
      actor: 'automatic',
    });
  });

  it('routes temporary throttles to bounded temporary retry recovery', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'temporary_throttle',
        ...baseIssue,
        retryAfterMs: 45_000,
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
    })).toEqual({
      action: 'temporary_retry',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      retryAfterMs: 45_000,
    });
  });

  it('routes provider capacity (overloaded/529) to temporary retry, never the group account switch', () => {
    // Provider capacity is server-side and account-independent (incident 2026-06-12,
    // lane TRANSIENT): switching accounts or restarting the session never helps.
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'capacity',
        ...baseIssue,
        retryAfterMs: 30_000,
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
    })).toEqual({
      action: 'temporary_retry',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      retryAfterMs: 30_000,
    });
  });

  it.each([
    ['usage_limit', 'unknown'],
    ['rate_limit', 'provider'],
    ['rate_limit', 'unknown'],
    ['capacity', 'provider'],
    ['rate_limit', 'organization'],
    ['rate_limit', 'workspace'],
    ['capacity', 'organization'],
  ] as const)(
    'does not switch accounts for %s evidence with %s scope',
    (kind, quotaScope) => {
      expect(decideConnectedServiceRecovery({
        actor: 'automatic',
        issue: {
          kind,
          ...baseIssue,
          limitCategory: kind,
          quotaScope,
          retryAfterMs: 30_000,
        },
        selection: {
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'main',
          activeProfileId: 'primary',
        },
      })).toEqual({
        action: 'temporary_retry',
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'main',
        retryAfterMs: 30_000,
      });
    },
  );

  it.each(['organization', 'workspace'] as const)(
    'rotates an API-key pool member on a typed usage limit with %s scope', (quotaScope) => {
      expect(decideConnectedServiceRecovery({
        actor: 'automatic',
        issue: { ...baseIssue, kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope },
        selection: { kind: 'group', serviceId: 'openai-codex', groupId: 'main', activeProfileId: 'primary' },
      })).toEqual({
        action: 'switch_account',
        mode: 'delegate_to_group_switch',
        serviceId: 'openai-codex',
        groupId: 'main',
        fromProfileId: 'primary',
        toProfileId: null,
        reason: 'usage_limit',
        actor: 'automatic',
      });
    },
  );

  it('keeps unknown evidence diagnostic-only for a group selection', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'unknown',
        ...baseIssue,
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
    })).toEqual({
      action: 'connected_service_required',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      reason: 'unknown',
    });
  });

  it('delegates account-scoped capacity failures to group account switching', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'capacity',
        ...baseIssue,
        limitCategory: 'capacity',
        quotaScope: 'account',
        retryAfterMs: 30_000,
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
      groupCandidate: {
        status: 'selected',
        profileId: 'backup',
        applyMode: 'restart_rematerialize',
      },
    })).toEqual({
      action: 'switch_account',
      mode: 'restart_rematerialize',
      serviceId: 'openai-codex',
      groupId: 'main',
      fromProfileId: 'primary',
      toProfileId: 'backup',
      reason: 'capacity',
      actor: 'automatic',
    });
  });

  it('returns reconnect-required for manual selection of a cached unhealthy profile', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'manual',
      issue: {
        kind: 'auth_expired',
        ...baseIssue,
      },
      selection: {
        kind: 'profile',
        serviceId: 'openai-codex',
        profileId: 'primary',
      },
      credentialHealth: {
        cachedStatus: 'needs_reauth',
      },
    })).toEqual({
      action: 'reconnect_required',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      reason: 'auth_expired',
      actor: 'manual',
    });
  });

  it('waits for an in-progress group switch and requires re-evaluation afterward', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'usage_limit',
        ...baseIssue,
        quotaScope: 'account',
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
      groupSwitch: {
        status: 'in_progress',
      },
    })).toEqual({
      action: 'wait_for_group_switch',
      serviceId: 'openai-codex',
      groupId: 'main',
      reEvaluateAfterObservedResult: true,
    });
  });

  it('lets live successful provider evidence override cached needs-reauth health for the immediate decision', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'auth_expired',
        ...baseIssue,
      },
      selection: {
        kind: 'profile',
        serviceId: 'openai-codex',
        profileId: 'primary',
      },
      credentialHealth: {
        cachedStatus: 'needs_reauth',
        liveEvidence: 'accepted',
      },
    })).toEqual({
      action: 'no_op',
      reason: 'live_provider_evidence_supersedes_cached_health',
      healthConvergence: {
        serviceId: 'openai-codex',
        profileId: 'primary',
        status: 'connected',
      },
    });
  });

  it('switches a group away from a member with live auth-invalid evidence', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'auth_expired',
        ...baseIssue,
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
      credentialHealth: {
        liveEvidence: 'auth_failed',
      },
      groupCandidate: {
        status: 'selected',
        profileId: 'backup',
        applyMode: 'restart_rematerialize',
      },
    })).toEqual({
      action: 'switch_account',
      mode: 'restart_rematerialize',
      serviceId: 'openai-codex',
      groupId: 'main',
      fromProfileId: 'primary',
      toProfileId: 'backup',
      reason: 'auth_expired',
      actor: 'automatic',
    });
  });

  it('routes account-changed reports to action-required instead of refreshing or switching the stale account', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'account_changed',
        ...baseIssue,
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
      credentialRefresh: {
        status: 'refreshable',
      },
      groupCandidate: {
        status: 'selected',
        profileId: 'backup',
        applyMode: 'hot_apply',
      },
    })).toEqual({
      action: 'profile_action_required',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      reason: 'account_changed',
    });
  });

  it('does not block a turn for soft-limit switching when no safe better candidate exists', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'soft_limit',
        ...baseIssue,
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
      groupCandidate: {
        status: 'none',
        reason: 'no_safe_better_candidate',
      },
    })).toEqual({
      action: 'no_op',
      reason: 'soft_limit_no_safe_candidate',
    });
  });

  it('waits until reset for quota exhaustion when group selection has no eligible candidate', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'usage_limit',
        ...baseIssue,
        quotaScope: 'account',
        resetsAtMs: 90_000,
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
      groupCandidate: {
        status: 'none',
        reason: 'no_eligible_members',
        retryAtMs: 90_000,
      },
    })).toEqual({
      action: 'wait_until_reset',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      retryAtMs: 90_000,
    });
  });

  it('prefers same-group rotation over provider shared-state recovery actions for switchable group failures', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'usage_limit',
        ...baseIssue,
        quotaScope: 'account',
        recoveryAction: { kind: 'provider_state_sharing_required' as const },
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
      groupCandidate: {
        status: 'selected',
        profileId: 'backup',
        applyMode: 'restart_rematerialize',
      },
    })).toEqual({
      action: 'switch_account',
      mode: 'restart_rematerialize',
      serviceId: 'openai-codex',
      groupId: 'main',
      fromProfileId: 'primary',
      toProfileId: 'backup',
      reason: 'usage_limit',
      actor: 'automatic',
    });
  });

  it('chooses hot-apply switch for usage limits when a safe group candidate supports hot apply', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'usage_limit',
        ...baseIssue,
        quotaScope: 'account',
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
      groupCandidate: {
        status: 'selected',
        profileId: 'backup',
        applyMode: 'hot_apply',
      },
    })).toEqual({
      action: 'switch_account',
      mode: 'hot_apply',
      serviceId: 'openai-codex',
      groupId: 'main',
      fromProfileId: 'primary',
      toProfileId: 'backup',
      reason: 'usage_limit',
      actor: 'automatic',
    });
  });

  it('treats dependency failures as switchable for group selections when a safe candidate exists', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'dependency_failure',
        ...baseIssue,
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
      groupCandidate: {
        status: 'selected',
        profileId: 'backup',
        applyMode: 'restart_rematerialize',
      },
    })).toEqual({
      action: 'switch_account',
      mode: 'restart_rematerialize',
      serviceId: 'openai-codex',
      groupId: 'main',
      fromProfileId: 'primary',
      toProfileId: 'backup',
      reason: 'dependency_failure',
      actor: 'automatic',
    });
  });

  it('delegates dependency failures to group-switch coordination when no safe candidate is preselected', () => {
    expect(decideConnectedServiceRecovery({
      actor: 'automatic',
      issue: {
        kind: 'dependency_failure',
        ...baseIssue,
      },
      selection: {
        kind: 'group',
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
      },
    })).toEqual({
      action: 'switch_account',
      mode: 'delegate_to_group_switch',
      serviceId: 'openai-codex',
      groupId: 'main',
      fromProfileId: 'primary',
      toProfileId: null,
      reason: 'dependency_failure',
      actor: 'automatic',
    });
  });
});
