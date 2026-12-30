import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor } from './actionExecutor.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { ApprovalRequestV2Schema } from '../approvals/approvalRequestV1.js';

describe('Review New round Session Run RPC', () => {
  it('continues an enabled native Review through the Session Run RPC carrier', async () => {
    const receipt = { runId: 'next-native-run', callId: 'next-call', sidechainId: 'next-sidechain',
      reviewRound: { reviewId: 'same-review', roundOrdinal: 3 } };
    const executor = createActionExecutor({
      resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { serverId: 'home', sessionId: sessionId! } }),
      executionRunAction: async (sessionId, request) => {
        expect(sessionId).toBe('actual-session');
        expect(request).toEqual({ runId: 'previous-native-run', actionId: 'review.new_round',
          input: { fresh: false } });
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

  it.each([true, false])('replays a stored Review approval with legacy costConsent=%s', async costConsent => {
    const receipt = { runId: 'next-run', callId: 'next-call', sidechainId: 'next-call',
      reviewRound: { reviewId: 'review', roundOrdinal: 2 } };
    const executionRunAction = vi.fn(async () => ({ ok: true, result: receipt }));
    let stored: ReturnType<typeof ApprovalRequestV2Schema.parse> | null = null;
    const executor = createActionExecutor({
      resolveSessionReference: async () => ({ kind: 'unique', address: { serverId: 'home', sessionId: 'agent-session' } }),
      executionRunAction,
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'review-approval' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
    });
    const requester = { serverId: 'home', serverIdentityId: 'stable-home', runtimeAccountId: 'requester' };
    const input = { sessionId: 'agent-session', runId: 'previous-native-run', fresh: false, costConsent };
    const proposed = await executor.execute('review.new_round', input, {
      ...requester, surface: 'agent', actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
      defaultSessionMachineId: 'agent-machine', callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'review.new_round': { approvalRequiredSurfaces: ['agent'] },
      } }),
    });
    expect(proposed).toMatchObject({ ok: true, result: {
      kind: 'approval_request_created', artifactId: 'review-approval', actionId: 'review.new_round',
    } });
    expect(stored).toMatchObject({ actionId: 'review.new_round', status: 'open', actionArgs: input,
      executionOriginV1: { accountId: 'requester', surface: 'agent', caller: { kind: 'session', sessionId: 'agent-session' } } });
    expect(executionRunAction).not.toHaveBeenCalled();
    const decision = await executor.execute('approval.request.decide', { artifactId: 'review-approval', decision: 'approve' },
      { ...requester, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    expect(decision, JSON.stringify(decision))
      .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(executionRunAction).toHaveBeenCalledOnce();
  });
});
