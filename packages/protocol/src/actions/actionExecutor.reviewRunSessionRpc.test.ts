import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor } from './actionExecutor.js';
import type { ActionExecutorDeps } from './executor/types.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';

describe('Review New round Session Run RPC', () => {
  it('continues an enabled native Review through the Session Run RPC carrier', async () => {
    const receipt = { runId: 'next-native-run', callId: 'next-call', sidechainId: 'next-sidechain',
      reviewRound: { reviewId: 'same-review', roundOrdinal: 3 } };
    const executor = createActionExecutor({
      resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { serverId: 'home', sessionId: sessionId! } }),
      executionRunAction: async (sessionId, request) => {
        expect(sessionId).toBe('actual-session');
        expect(request).toEqual({ runId: 'previous-native-run', actionId: 'review.new_round',
          input: { fresh: false, costConsent: true } });
        return { ok: true, result: receipt };
      },
    });
    const request = { runId: 'previous-native-run', actionId: 'review.new_round', input: { fresh: false, costConsent: true } };
    await expect(executor.execute('execution.run.action', request, {
      surface: 'rpc', authority: 'present_user', serverId: 'home', defaultSessionId: 'actual-session',
      rpcSessionAuthorization: { kind: 'session.write', sessionId: 'actual-session', authority: 'sessionOwner' },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'review.new_round': { enabled: true } } }),
    })).resolves.toEqual({ ok: true, result: { ok: true, result: receipt } });
  });

  it.each([
    { enabled: false, authorizedSession: 'actual-session', reason: 'disabled_by_settings' },
    { enabled: true, authorizedSession: 'other-session', reason: 'unsupported_surface' },
    { enabled: true, authorizedSession: 'actual-session', requestedSession: 'other-session', reason: 'unsupported_surface' },
    { enabled: true, authorizedSession: undefined, reason: 'unsupported_surface' },
    { enabled: true, authorizedSession: 'actual-session', missingOwnerAuthority: true, reason: 'unsupported_surface' },
  ])('refuses the Session Run RPC carrier for $reason without starting a round', async ({
    enabled, authorizedSession, reason, requestedSession, missingOwnerAuthority,
  }) => {
    const executionRunAction = vi.fn();
    const executor = createActionExecutor({ executionRunAction });
    const request = { runId: 'previous-native-run', actionId: 'review.new_round', input: { fresh: false, costConsent: true },
      ...(requestedSession ? { sessionId: requestedSession } : {}) };
    await expect(executor.execute('execution.run.action', request, {
      surface: 'rpc', authority: 'present_user', serverId: 'home', defaultSessionId: 'actual-session',
      ...(authorizedSession ? { rpcSessionAuthorization: { kind: 'session.write', sessionId: authorizedSession,
        ...(missingOwnerAuthority ? {} : { authority: 'sessionOwner' as const }) } } : {}),
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'review.new_round': { enabled } } }),
    })).resolves.toMatchObject({ ok: false, errorCode: 'action_disabled', details: { reason } });
    expect(executionRunAction).not.toHaveBeenCalled();
  });

  it('creates the semantic Review approval before running a paid continuation for an agent requester', async () => {
    const executionRunAction = vi.fn();
    const approvalsCreate = vi.fn<NonNullable<ActionExecutorDeps['approvalsCreate']>>(
      async () => ({ artifactId: 'pending-review-approval' }),
    );
    const executor = createActionExecutor({
      resolveSessionReference: async () => ({ kind: 'unique', address: { serverId: 'home', sessionId: 'agent-session' } }),
      executionRunAction,
      approvalsCreate,
    });
    await expect(executor.execute('execution.run.action', {
      sessionId: 'agent-session', runId: 'previous-native-run', actionId: 'review.new_round', input: { fresh: false, costConsent: true },
    }, {
      surface: 'agent', actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
      runtimeAccountId: 'requester', serverId: 'home', serverIdentityId: 'stable-home', defaultSessionMachineId: 'agent-machine',
      callerPermissionMode: 'default',
    })).resolves.toMatchObject({ ok: true, result: {
      kind: 'approval_request_created', artifactId: 'pending-review-approval', actionId: 'review.new_round',
    } });
    expect(approvalsCreate.mock.calls[0]?.[0].request).toMatchObject({
      actionId: 'review.new_round', status: 'open', executionOriginV1: {
        accountId: 'requester', surface: 'agent', caller: { kind: 'session', sessionId: 'agent-session' },
      },
    });
    expect(executionRunAction).not.toHaveBeenCalled();
  });
});
