import { describe, expect, it, vi } from 'vitest';

import { RuntimeAuthRecoveryScheduler } from '../runtimeAuth/RuntimeAuthRecoveryScheduler';
import {
  createConnectedServiceProviderActivityProofRecorder,
  isProviderActivityTurnLifecycleEvent,
} from './providerActivityProofRecorder';

describe('createConnectedServiceProviderActivityProofRecorder', () => {
  it('forwards exact provider outcome targets without continuation state', async () => {
    const markProviderOutcomeProofByIdentity = vi.fn(async () => undefined);
    const recorder = createConnectedServiceProviderActivityProofRecorder({
      runtimeAuthRecovery: { markProviderOutcomeProofByIdentity, markSignInRecoveredByAnswer: vi.fn() },
      nowMs: () => 1_100,
    });

    await recorder({
      sessionId: 'session-1',
      observedAtMs: 1_050,
      providerOutcomeTargets: [{
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'main',
        groupGeneration: 7,
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      }],
    });

    expect(markProviderOutcomeProofByIdentity).toHaveBeenCalledWith({
      sessionId: 'session-1',
      proofKind: 'provider_activity',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      groupGeneration: 7,
      credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      observedAtMs: 1_050,
    });
  });

  it('accepts completed provider output but rejects task dispatch and failed terminal output', () => {
    expect(isProviderActivityTurnLifecycleEvent('task_started')).toBe(false);
    expect(isProviderActivityTurnLifecycleEvent('assistant_message_end', 'completed')).toBe(true);
    expect(isProviderActivityTurnLifecycleEvent('assistant_message_end', 'failed')).toBe(false);
  });

  it('does not clear recovery from activity without an exact provider outcome target', async () => {
    const markProviderOutcomeProofByIdentity = vi.fn(async () => undefined);
    const recorder = createConnectedServiceProviderActivityProofRecorder({
      runtimeAuthRecovery: { markProviderOutcomeProofByIdentity, markSignInRecoveredByAnswer: vi.fn() },
    });

    await recorder({ sessionId: 'session-1' });

    expect(markProviderOutcomeProofByIdentity).not.toHaveBeenCalled();
  });

  const renewed = { status: 'credential_refreshed' };
  const movedOn = { status: 'switch_attempted', result: { status: 'switched', activeProfileId: 'backup', generation: 2,
    credentialRevision: 'csr_bcdefghijklmnopqrstuvw' } };
  it.each([
    ['a renewed sign-in', 'auth_expired', renewed, true, 'recovered'],
    ['a refused sign-in after the pool moved on', 'auth_expired', movedOn, true, 'recovered'],
    ['a sign-in while only a local command finished', 'auth_expired', renewed, false, 'resumed_awaiting_proof'],
    ['a usage limit, which needs to know the account', 'usage_limit', movedOn, true, 'resumed_awaiting_proof'],
  ] as const)('reads an answer in a pool for %s', async (_case, kind, result, providerAnswered, status) => {
    let nowMs = 1_000;
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs, baseBackoffMs: 100, maxBackoffMs: 1_000, jitterMs: () => 0, recover: async () => result,
    });
    const recorder = createConnectedServiceProviderActivityProofRecorder({ runtimeAuthRecovery: scheduler });
    await scheduler.beginClassifiedFailure({
      reportId: 'runtime-auth-report:pool', sessionId: 'session-1', switchesThisTurn: 0,
      classification: { kind, serviceId: 'happier.agent.claude/claude-subscription', profileId: 'primary', groupId: 'pool', groupGeneration: 1,
        expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv', resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' },
    });
    await scheduler.wake({ sessionId: 'session-1', reason: 'manual' });
    expect(scheduler.read('session-1')).toMatchObject({ status: 'resumed_awaiting_proof' });

    nowMs = 2_000;
    await recorder({ sessionId: 'session-1', observedAtMs: 2_000, ...(providerAnswered ? { providerAnswered } : {}) });
    expect(scheduler.read('session-1')).toMatchObject({ status });

    // Stopping the Session later ends only what is still open.
    await scheduler.cancel({ sessionId: 'session-1' });
    expect(scheduler.read('session-1')).toMatchObject({ status: status === 'recovered' ? 'recovered' : 'cancelled' });
    scheduler.dispose();
  });
});
