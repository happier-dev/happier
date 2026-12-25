import { describe, expect, it, vi } from 'vitest';
import { SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol';
import { isSessionUsageLimitRecoveryForIssue } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { routeSessionUsageLimitRecoverySwitchAccountNow } from './sessionUsageLimitRecoverySwitchAccountNow';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { RuntimeAuthRecoveryScheduler } from '@/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { buildRuntimeAuthUsageLimitRecoveryProjection } from '@/daemon/connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoveryUsageLimitMetadata';
import { sanitizeConnectedServiceRuntimeFailureClassification } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { resolveRuntimeAuthFailureSourceProfile } from '@/daemon/connectedServices/runtimeAuth/resolveRuntimeAuthFailureSourceProfile';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry,
  type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';


function createUsageLimitIssue(
  patch: Partial<SessionRuntimeIssueV1> = {},
): SessionRuntimeIssueV1 {
  return SessionRuntimeIssueV1Schema.parse({
    v: 1,
    scope: 'primary_session',
    status: 'failed',
    code: 'usage_limit',
    source: 'usage_limit',
    occurredAt: 1_000,
    agentId: 'codex',
    usageLimit: {
      v: 1,
      resetAtMs: 10_000,
      retryAfterMs: null,
      quotaScope: 'account',
      recoverability: 'switch_account',
      connectedService: {
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'happier',
      },
    },
    ...patch,
  });
}

function createRawSession(issue: SessionRuntimeIssueV1 | null): RawSessionRecord {
  return createSessionRecordFixture({
    id: 'session-1',
    lastRuntimeIssue: issue,
  });
}

describe('routeSessionUsageLimitRecoverySwitchAccountNow', () => {
  it('switches a Claude group through the real recovery owner from a strict public issue without organization fields', async () => {
    const serviceId = 'happier.agent.claude/claude-subscription';
    let state: ConnectedServiceAuthGroupSwitchState = {
      serviceId, groupId: 'happier', activeProfileId: 'primary', generation: 7, runtimeStateRevision: 0,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
      members: [{ profileId: 'primary', priority: 1, createdAtMs: 1, enabled: true },
        { profileId: 'backup', priority: 2, createdAtMs: 2, enabled: true }],
      memberStatesByProfileId: new Map([['backup', { quotaSnapshot: { capturedAtMs: 1000, staleAfterMs: 60_000, effectiveRemainingPercent: 99 } }]]),
    };
    // Persistence and native application are the boundaries; policy and recovery remain real.
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 1000,
      loadState: async () => state,
      commitSwitch: async ({ toProfileId, expectedGeneration }) => {
        expect(state.generation).toBe(expectedGeneration);
        state = { ...state, activeProfileId: toProfileId, generation: expectedGeneration + 1 }; return state;
      }, applyGeneration: async () => ({ ok: true }),
    });
    const result = await routeSessionUsageLimitRecoverySwitchAccountNow({ sessionId: 'session-1',
      rawSession: createRawSession(createUsageLimitIssue({ agentId: 'claude', usageLimit: {
        v: 1, resetAtMs: 10_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'switch_account',
        connectedService: { serviceId, profileId: 'primary', groupId: 'happier' },
      } })), request: { sessionId: 'session-1', provider: 'claude' },
      notifyRuntimeAuthFailure: async (body) => ({ ok: true, result: await handleConnectedServiceRuntimeAuthFailureForSession({
        getChildren: () => [{ trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: 'session-1', pid: 123, spawnOptions: { directory: '/project',
          connectedServices: { v: 2, bindingsByServiceId: { [serviceId]: {
            source: 'connected', selection: 'group', profileId: 'primary', groupId: 'happier',
          } } },
        } }], sessionId: body.sessionId, switchesThisTurn: body.switchesThisTurn ?? 0,
        classification: sanitizeConnectedServiceRuntimeFailureClassification(body.classification), switchCoordinator: coordinator,
        resolveProviderQualifiedRuntimeAuthFailureSource: async ({ classification }) => await resolveRuntimeAuthFailureSourceProfile({
          classification, getGroupMembers: async () => state.members,
          resolveProviderAccountIdentity: async (profileId) => ({ providerAccountId: 'same-user', providerOrganizationId: profileId }),
        }),
      }) }),
    });
    expect(result).toMatchObject({ ok: true, status: 'switch_applied', sessionId: 'session-1' });
    expect(state).toMatchObject({ activeProfileId: 'backup', generation: 8 });
  });

  it('replays the latest switchable usage-limit issue through runtime auth recovery', async () => {
    const notifyRuntimeAuthFailure = vi.fn(async () => ({
      handled: true,
      report: {
        ok: true,
        result: {
          status: 'switch_attempted',
          result: { status: 'switched' },
        },
      },
      statusCode: 'switch_attempted_switched',
      statusMessage: 'Connected-service account switched; restarting session.',
      uxDiagnostic: {
        code: 'recovery_retry_scheduled',
        failurePhase: 'runtime_auth_recovery',
        source: 'runtime_auth_recovery',
        serviceId: 'happier.agent.codex/openai-codex',
        profileId: 'primary',
        groupId: 'happier',
        retryable: true,
      },
    }));

    const result = await routeSessionUsageLimitRecoverySwitchAccountNow({
      sessionId: 'session-1',
      rawSession: createRawSession(createUsageLimitIssue()),
      request: { sessionId: 'session-1', provider: 'codex', resumePromptMode: 'custom' },
      notifyRuntimeAuthFailure,
    });

    expect(result).toEqual({
      ok: true,
      status: 'switch_applied',
      sessionId: 'session-1',
      uxDiagnostic: expect.objectContaining({
        source: 'runtime_auth_recovery',
        serviceId: 'happier.agent.codex/openai-codex',
      }),
    });
    expect(notifyRuntimeAuthFailure).toHaveBeenCalledWith({
      sessionId: 'session-1',
      switchesThisTurn: 0,
      requestedSwitch: true,
      classification: expect.objectContaining({
        kind: 'usage_limit',
        serviceId: 'happier.agent.codex/openai-codex',
        profileId: 'primary',
        groupId: 'happier',
        resetsAtMs: 10_000,
      }),
      resumePromptMode: 'custom',
    });
  });

  it('keeps waiting for the limit on the page when every account of the pool is used up', async () => {
    const issue = createUsageLimitIssue();
    const unavailable = { status: 'no_eligible_member', groupExhausted: true } as const;
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_500, recover: async () => unavailable });
    try {
      await routeSessionUsageLimitRecoverySwitchAccountNow({
        sessionId: 'session-1',
        rawSession: createRawSession(issue),
        notifyRuntimeAuthFailure: async ({ sessionId, classification }) => {
          const failure = sanitizeConnectedServiceRuntimeFailureClassification(classification)!;
          const intake = await scheduler.beginClassifiedFailure({ reportId: 'runtime-auth-report:button', sessionId, classification: failure });
          if (intake.status !== 'scheduled') throw new Error('Expected admitted recovery');
          await scheduler.settleResultByKey({ ...failure, sessionId, classificationFailureKind: failure.kind,
            expectedAttemptId: intake.attemptId, classificationResetsAtMs: failure.resetsAtMs, result: unavailable });
          return { ok: true, result: unavailable };
        },
      });
      const wait = buildRuntimeAuthUsageLimitRecoveryProjection(scheduler.read('session-1')!);
      expect(wait).toMatchObject({ status: 'waiting', nextCheckAtMs: 10_000 });
      // The page shows a wait only for the limit it belongs to.
      expect(isSessionUsageLimitRecoveryForIssue(issue, wait!)).toBe(true);
    } finally {
      scheduler.dispose();
    }
  });

  it('maps no eligible group member to exhausted', async () => {
    const notifyRuntimeAuthFailure = vi.fn(async () => ({
      ok: true,
      result: {
        status: 'switch_attempted',
        result: { status: 'no_eligible_member' },
      },
    }));

    const result = await routeSessionUsageLimitRecoverySwitchAccountNow({
      sessionId: 'session-1',
      rawSession: createRawSession(createUsageLimitIssue()),
      notifyRuntimeAuthFailure,
    });

    expect(result).toEqual({
      ok: false,
      status: 'exhausted',
      sessionId: 'session-1',
      errorCode: 'session_usage_limit_recovery_control_no_eligible_member',
    });
  });

  it('preserves diagnostics from failed runtime auth recovery envelopes', async () => {
    const uxDiagnostic = {
      code: 'provider_session_state_unavailable_for_resume',
      failurePhase: 'continuity',
      source: 'usage_limit_recovery',
      serviceId: 'happier.agent.codex/openai-codex',
      retryable: false,
      suggestedActions: ['resume_current_account'],
    };
    const notifyRuntimeAuthFailure = vi.fn(async () => ({
      handled: true,
      report: {
        ok: false,
        errorCode: 'provider_session_state_unavailable_for_resume',
        uxDiagnostic,
      },
      statusCode: 'provider_session_state_unavailable_for_resume',
      statusMessage: 'Provider session state is unavailable.',
      uxDiagnostic,
    }));

    const result = await routeSessionUsageLimitRecoverySwitchAccountNow({
      sessionId: 'session-1',
      rawSession: createRawSession(createUsageLimitIssue()),
      notifyRuntimeAuthFailure,
    });

    expect(result).toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'session-1',
      errorCode: 'provider_session_state_unavailable_for_resume',
      uxDiagnostic,
    });
  });

  it('preserves diagnostics when runtime auth recovery requires a user action', async () => {
    const uxDiagnostic = {
      code: 'provider_session_state_unavailable_for_resume',
      failurePhase: 'continuity',
      source: 'usage_limit_recovery',
      serviceId: 'happier.agent.codex/openai-codex',
      retryable: false,
      suggestedActions: ['start_fresh_under_selected_account', 'resume_current_account'],
    };
    const notifyRuntimeAuthFailure = vi.fn(async () => ({
      handled: true,
      report: {
        ok: true,
        result: {
          status: 'recovery_action_required',
          uxDiagnostic,
        },
      },
      statusCode: 'recovery_action_required',
      statusMessage: 'Recovery requires a user action.',
      uxDiagnostic,
    }));

    const result = await routeSessionUsageLimitRecoverySwitchAccountNow({
      sessionId: 'session-1',
      rawSession: createRawSession(createUsageLimitIssue()),
      notifyRuntimeAuthFailure,
    });

    expect(result).toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'session-1',
      errorCode: 'session_usage_limit_recovery_control_switch_unavailable',
      uxDiagnostic,
    });
  });

  it('fails closed when runtime auth recovery returns a malformed success envelope', async () => {
    const notifyRuntimeAuthFailure = vi.fn(async () => ({
      handled: true,
      report: {
        ok: true,
        result: null,
      },
      statusCode: 'malformed',
      statusMessage: 'Malformed recovery result.',
    }));

    const result = await routeSessionUsageLimitRecoverySwitchAccountNow({
      sessionId: 'session-1',
      rawSession: createRawSession(createUsageLimitIssue()),
      notifyRuntimeAuthFailure,
    });

    expect(result).toEqual({
      ok: false,
      status: 'malformed_response',
      sessionId: 'session-1',
      errorCode: 'session_usage_limit_recovery_control_switch_failed',
    });
  });

  it('maps nested switch-attempt apply failures to failed while preserving diagnostics', async () => {
    const uxDiagnostic = {
      code: 'post_switch_verification_failed',
      failurePhase: 'post_switch_verification',
      source: 'usage_limit_recovery',
      serviceId: 'happier.agent.codex/openai-codex',
      retryable: true,
      suggestedActions: ['retry'],
    };
    const notifyRuntimeAuthFailure = vi.fn(async () => ({
      handled: true,
      report: {
        ok: true,
        result: {
          status: 'switch_attempted',
          result: {
            status: 'generation_apply_failed',
            uxDiagnostic,
          },
        },
      },
      statusCode: 'switch_attempted_generation_apply_failed',
      statusMessage: 'Generation apply failed.',
      uxDiagnostic,
    }));

    const result = await routeSessionUsageLimitRecoverySwitchAccountNow({
      sessionId: 'session-1',
      rawSession: createRawSession(createUsageLimitIssue()),
      notifyRuntimeAuthFailure,
    });

    expect(result).toEqual({
      ok: false,
      status: 'generation_apply_failed',
      sessionId: 'session-1',
      errorCode: 'session_usage_limit_recovery_control_switch_failed',
      uxDiagnostic,
    });
  });

  it('rejects provider mismatches before notifying runtime auth recovery', async () => {
    const notifyRuntimeAuthFailure = vi.fn(async () => ({
      ok: true,
      result: { status: 'switch_attempted', result: { status: 'switched' } },
    }));

    const result = await routeSessionUsageLimitRecoverySwitchAccountNow({
      sessionId: 'session-1',
      rawSession: createRawSession(createUsageLimitIssue()),
      request: { sessionId: 'session-1', provider: 'claude' },
      notifyRuntimeAuthFailure,
    });

    expect(result).toEqual({
      ok: false,
      status: 'group_conflict',
      sessionId: 'session-1',
      errorCode: 'session_usage_limit_recovery_control_issue_mismatch',
    });
    expect(notifyRuntimeAuthFailure).not.toHaveBeenCalled();
  });

  it('rejects usage-limit issues without connected-service group switch context', async () => {
    const notifyRuntimeAuthFailure = vi.fn(async () => ({
      ok: true,
      result: { status: 'switch_attempted', result: { status: 'switched' } },
    }));

    const result = await routeSessionUsageLimitRecoverySwitchAccountNow({
      sessionId: 'session-1',
      rawSession: createRawSession(createUsageLimitIssue({
        usageLimit: {
          v: 1,
          resetAtMs: 10_000,
          retryAfterMs: null,
          quotaScope: 'account',
          recoverability: 'wait',
        },
      })),
      notifyRuntimeAuthFailure,
    });

    expect(result).toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'session-1',
      errorCode: 'session_usage_limit_recovery_control_switch_unavailable',
    });
    expect(notifyRuntimeAuthFailure).not.toHaveBeenCalled();
  });
});
