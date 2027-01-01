import { describe, expect, it, vi } from 'vitest';

import type { DaemonSessionMutationCustody } from '../usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { commitConnectedServiceAccountSwitchSessionEvent } from './commitConnectedServiceAccountSwitchSessionEvent';

type StageTranscriptEvent = DaemonSessionMutationCustody['stageTranscriptEvent'];
type StageTranscriptEventInput = Parameters<StageTranscriptEvent>[0];

function createCustody() {
  return {
    stageTranscriptEvent: vi.fn<StageTranscriptEvent>(
      async (_input: StageTranscriptEventInput) => ({ persisted: true as const, delivered: false }),
    ),
  };
}

describe('commitConnectedServiceAccountSwitchSessionEvent', () => {
  it('awaits durable admission for manual direct-profile switches with stable ids', async () => {
    const mutationCustody = createCustody();
    const event = {
      type: 'connected_service_account_switch',
      serviceId: 'anthropic',
      groupId: null,
      fromProfileId: 'old-profile',
      toProfileId: 'new-profile',
      reason: 'manual',
    };

    await commitConnectedServiceAccountSwitchSessionEvent({
      mutationCustody,
      sessionId: 'sess-1',
      event,
    });
    await commitConnectedServiceAccountSwitchSessionEvent({
      mutationCustody,
      sessionId: 'sess-1',
      event,
    });

    expect(mutationCustody.stageTranscriptEvent).toHaveBeenCalledTimes(2);
    const first = mutationCustody.stageTranscriptEvent.mock.calls[0]?.[0];
    const second = mutationCustody.stageTranscriptEvent.mock.calls[1]?.[0];
    expect(first).toEqual({
      sessionId: 'sess-1',
      eventId: expect.stringMatching(/^connected-service-account-switch:anthropic:direct:/),
      data: expect.objectContaining({
        type: 'connected-service-account-switch',
        groupId: null,
        fromProfileId: 'old-profile',
        toProfileId: 'new-profile',
        reason: 'manual',
      }),
    });
    expect(first?.eventId).toBe(second?.eventId);
  });

  it('retains the running guest account on each refused deferred selection', async () => {
    const mutationCustody = createCustody();
    const refusal = {
      type: 'connected_service_account_switch_attempt', ok: false, action: 'restart_requested',
      attemptedContinuityMode: 'restart', outcome: 'failed', errorCode: 'restart_failed',
    };
    for (const selectionUpdatedAt of [1, 2]) {
      await commitConnectedServiceAccountSwitchSessionEvent({
        mutationCustody, sessionId: 'guest-session', event: { ...refusal,
          guestSelectionRefusal: { selectionUpdatedAt, serviceId: 'happier.agent.codex/openai-codex', profileId: 'retained' } },
      });
    }
    const [first, second] = mutationCustody.stageTranscriptEvent.mock.calls.map(([event]) => event);
    expect(first?.data).toMatchObject({ guestSelectionRefusal: {
      selectionUpdatedAt: 1, serviceId: 'happier.agent.codex/openai-codex', profileId: 'retained',
    } });
    expect(second?.eventId).not.toBe(first?.eventId);
  });

  it('commits one terminal resume notice per pool generation across switch and reconciliation reports', async () => {
    const custody = createCustody();
    const refusal = {
      type: 'connected_service_account_switch_attempt',
      ok: false,
      action: 'restart_requested',
      attemptedContinuityMode: 'restart',
      outcome: 'failed',
      outcomeAction: 'none',
      errorCode: 'restart_disallowed_by_execution_policy',
      serviceId: 'happier.agent.claude/anthropic',
      groupId: 'pool',
      groupGeneration: 3,
    };
    for (const event of [
      { ...refusal, reason: 'usage_limit' },
      { ...refusal, reason: 'account_changed' },
      { ...refusal, reason: 'usage_limit', groupGeneration: 4 },
      { ...refusal, reason: 'usage_limit', groupId: 'different-pool' },
    ]) {
      await commitConnectedServiceAccountSwitchSessionEvent({ mutationCustody: custody, sessionId: 'terminal', event });
    }

    const [initial, repeated, nextGeneration, otherPool] = custody.stageTranscriptEvent.mock.calls.map(([event]) => event.eventId);
    expect(initial).toBe(repeated);
    expect(new Set([initial, nextGeneration, otherPool]).size).toBe(3);
  });

  it('preserves deterministic ids and outcome-aware data across maintenance event families', async () => {
    const mutationCustody = createCustody();
    const events = [
      {
        type: 'connected_service_account_switch_deferred',
        occurrenceId: 'original-switch',
        policy: 'defer_until_turn_boundary',
        awaitingBoundary: true,
        timeoutMs: 30_000,
      },
      {
        type: 'connected_service_account_switch_deferral_completed',
        occurrenceId: 'original-switch',
        policy: 'defer_until_turn_boundary',
        reason: 'completed_at_boundary',
      },
      {
        type: 'connected_service_account_switch_deferral_superseded',
        occurrenceId: 'original-switch',
        policy: 'defer_until_idle',
      },
      {
        type: 'connected_service_account_switch_attempt',
        ok: false,
        action: 'hot_applied',
        attemptedContinuityMode: 'hot_apply',
        outcome: 'failed',
        outcomeAction: 'none',
        reason: 'manual',
        errorCode: 'auth_invalid',
        partialState: 'runtime_auth_partially_applied',
      },
      {
        type: 'provider_state_sharing_degraded',
        serviceId: 'pi',
        requestedStateMode: 'enabled',
        effectiveStateMode: 'disabled',
        code: 'state_sharing_unavailable',
      },
    ] as const;

    for (const event of events) {
      await commitConnectedServiceAccountSwitchSessionEvent({
        mutationCustody,
        sessionId: 'sess-1',
        event,
      });
    }

    expect(mutationCustody.stageTranscriptEvent.mock.calls.map(([input]) => input.eventId)).toEqual([
      'connected-service-account-switch-deferral:original-switch',
      'connected-service-account-switch-deferral-completed:original-switch:completed_at_boundary',
      'connected-service-account-switch-deferral-superseded:original-switch',
      'connected-service-account-switch-attempt:failed:hot_applied:manual:hot_apply:failed:none:auth_invalid',
      'agent-state-sharing-degraded:pi:enabled:disabled:state_sharing_unavailable',
    ]);
    expect(mutationCustody.stageTranscriptEvent.mock.calls[3]?.[0]?.data).toMatchObject({
      ok: false,
      outcome: 'failed',
      outcomeAction: 'none',
      partialState: 'runtime_auth_partially_applied',
    });
  });

  it('names the chosen account by its ids while it waits, and none for a move nobody chose', async () => {
    const mutationCustody = createCustody();
    const chosen = { serviceId: 'happier.agent.codex/openai-codex', groupId: null, toProfileId: 'mine' };
    for (const event of [
      { type: 'connected_service_account_switch_deferred', occurrenceId: 'a', policy: 'defer_until_turn_boundary', awaitingBoundary: true, ...chosen },
      { type: 'connected_service_account_switch_deferral_superseded', occurrenceId: 'a', policy: 'defer_until_turn_boundary', ...chosen },
      { type: 'connected_service_account_switch_deferred', occurrenceId: 'b', policy: 'defer_until_turn_boundary', awaitingBoundary: true },
    ]) await commitConnectedServiceAccountSwitchSessionEvent({ mutationCustody, sessionId: 'sess-1', event });
    const [deferred, superseded, automatic] = mutationCustody.stageTranscriptEvent.mock.calls.map(([input]) => input.data);
    expect(deferred).toMatchObject(chosen);
    expect(superseded).toMatchObject(chosen);
    expect(automatic).not.toHaveProperty('serviceId');
  });

  it('writes only ids, so another reader of the Session learns no account or pool name', async () => {
    const mutationCustody = createCustody();
    await commitConnectedServiceAccountSwitchSessionEvent({
      mutationCustody,
      sessionId: 'sess-1',
      event: {
        type: 'connected_service_auth_group_switch',
        serviceId: 'claude-subscription',
        groupId: 'team',
        groupLabel: 'Team Claude',
        fromProfileId: 'old-profile',
        toProfileId: 'new-profile',
        reason: 'usage_limit',
        mode: 'hot_apply',
        generation: 4,
      },
    });

    expect(mutationCustody.stageTranscriptEvent).toHaveBeenCalledWith(expect.objectContaining({
      data: {
        type: 'connected-service-account-switch',
        serviceId: 'claude-subscription',
        groupId: 'team',
        fromProfileId: 'old-profile',
        toProfileId: 'new-profile',
        reason: 'usage_limit',
        mode: 'hot_apply',
      },
    }));
  });

  it('suppresses same-profile and background-maintenance switches', async () => {
    const mutationCustody = createCustody();
    for (const event of [
      {
        type: 'connected_service_account_switch',
        serviceId: 'anthropic',
        groupId: null,
        fromProfileId: 'same',
        toProfileId: 'same',
        reason: 'manual',
      },
      {
        type: 'connected_service_auth_group_switch',
        serviceId: 'openai-codex',
        groupId: 'main',
        fromProfileId: 'one',
        toProfileId: 'two',
        reason: 'same_provider_account_fanout',
      },
    ]) {
      await commitConnectedServiceAccountSwitchSessionEvent({
        mutationCustody,
        sessionId: 'sess-1',
        event,
      });
    }
    expect(mutationCustody.stageTranscriptEvent).not.toHaveBeenCalled();
  });

  it('propagates journal admission failure instead of reporting a false commit', async () => {
    const mutationCustody = {
      stageTranscriptEvent: vi.fn<StageTranscriptEvent>(async (_input: StageTranscriptEventInput) => {
        throw new Error('journal unavailable');
      }),
    };

    await expect(commitConnectedServiceAccountSwitchSessionEvent({
      mutationCustody,
      sessionId: 'sess-1',
      event: {
        type: 'connected_service_account_switch_deferred',
        occurrenceId: 'original-switch',
        policy: 'defer_until_idle',
        awaitingBoundary: false,
        timeoutMs: 30_000,
      },
    })).rejects.toThrow('journal unavailable');
  });

  it('sanitizes provider state-sharing diagnostics before durable admission', async () => {
    const mutationCustody = createCustody();
    await commitConnectedServiceAccountSwitchSessionEvent({
      mutationCustody,
      sessionId: 'sess-1',
      event: {
        type: 'provider_state_sharing_degraded',
        serviceId: 'pi',
        requestedStateMode: 'enabled',
        effectiveStateMode: 'disabled',
        code: 'state_sharing_unavailable',
        reason: 'Provider state sharing unavailable',
        entryName: '/Users/alice/.pi/private-state.json',
      },
    });

    const admitted = mutationCustody.stageTranscriptEvent.mock.calls[0]?.[0];
    expect(JSON.stringify(admitted)).not.toContain('private-state.json');
  });
});
