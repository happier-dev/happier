import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { signExternalActionApprovalInputV1, verifyExternalActionApprovalInputV1 } from './externalActionMachineSignature.js';
import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecuteResult } from './actionExecutor.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { createBlockingApprovalCoordinator } from './blockingApprovalCoordinator.js';
import { createActionAutomationPortV1 } from './executor/actionAutomationAdmission.js';
import { ExternalActionExecutionAuthorizationV1Schema } from './externalActionApi.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from './externalActionExecutionAuthorization.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { executeConnectedServiceConfigurationActionV1, type ConnectedServiceConfigurationActionHostV1 } from '../connect/executeConfigurationActionV1.js';
import { QualifiedConnectedAccountPurposeBindingsV1Schema } from '../connect/connectedAccountPurposeBindings.js';
import { ConnectedServiceCredentialRevisionV1Schema } from '../connect/connectedServiceSchemas.js';

describe('Connected Account revoke approval origin', () => {
  it.each([
    ['ui', false], ['ui', true], ['agent', false], ['mcp', false],
  ] as const)('preserves the native revoke approval contract on %s with completed confirmation=%s', async (surface, confirmed) => {
    const approvals: ApprovalRequestV2[] = [];
    let revokes = 0;
    let confirmations = 0;
    const account = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' };
    const input = { machineId: 'controller', account,
      expectedCredentialRevision: ConnectedServiceCredentialRevisionV1Schema.parse('csr_abcdefghijklmnopqrstuv'),
      cleanupGroupReferences: false };
    let purposeBindings = QualifiedConnectedAccountPurposeBindingsV1Schema.parse({ v: 1, bindings: [] });
    const unused = async (): Promise<never> => { throw new Error('Unexpected boundary in native revoke'); };
    // Artifact storage, native Machine RPC and purpose storage are boundaries.
    // The Action, revoke parser, domain execution and default cleanup stay real.
    const host: ConnectedServiceConfigurationActionHostV1 = {
      assertCurrent() {}, request: unused, resolveAgent: unused, resetQuota: unused,
      mutatePurposeBindings: async mutate => {
        const result = mutate(purposeBindings, {});
        if (result) purposeBindings = result.purposeBindings;
      },
      controlCommand: async (machineId, command) => {
        expect(machineId).toBe(input.machineId);
        expect(command).toMatchObject({ operation: 'revokeAccount', account,
          expectedCredentialRevision: input.expectedCredentialRevision });
        revokes++;
        return { status: 'revoked', account, remoteStatus: 'remoteUnsupported' };
      },
    };
    const executor = createActionExecutor({
      presentUserActionConfirmation: async () => { confirmations++; return true; },
      approvalsCreate: async ({ request }) => {
        approvals.push(ApprovalRequestV2Schema.parse(request));
        return { artifactId: 'revoke-approval' };
      },
      connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
    });
    const result = await executor.execute('connectedServices.accounts.revoke', input, {
      surface, authority: surface === 'ui' ? 'present_user' : 'account_automation',
      ...(surface === 'ui' ? { actionCaller: { kind: 'host' as const } } : {}),
      ...(confirmed ? { presentUserConfirmation: { actionId: 'connectedServices.accounts.revoke' as const } } : {}),
      serverId: 'test-home', actionRequestId: 'revoke-request',
    });
    if (surface === 'ui') {
      expect(result).toMatchObject({ ok: true, result: { status: 'revoked', account } });
      expect(approvals).toHaveLength(0);
      expect(confirmations).toBe(confirmed ? 0 : 1);
      expect(revokes).toBe(1);
    } else {
      expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created',
        actionId: 'connectedServices.accounts.revoke' } });
      expect(approvals).toHaveLength(1);
      expect(confirmations).toBe(0);
      expect(approvals[0]).toMatchObject({ actionId: 'connectedServices.accounts.revoke', status: 'open' });
      expect(revokes).toBe(0);
    }
  });
});

it('records signed Team Pool membership consent before replay on the selected Machine', async () => {
  const actionId = 'connectedServices.pools.members.add';
  const accountId = 'recipient';
  const serverId = 'test-home';
  const serverIdentityId = 'srv_test_home';
  const target = { kind: 'machine', machineId: 'recipient-machine' } as const;
  const group = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'recipient-pool' };
  const teamCredential = { teamId: 'source-team', resourceId: 'shared-credential' };
  const input = { group, teamCredential, expectedIncarnation: 'pool-life', expectedGeneration: 1 };
  const envelope = { v: 1 as const, requestId: 'pool-add', target, input };
  const keys = installationKeyPairFixture();
  const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } });
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admission', binding: {
    serverIdentityId, accountId, custodianAccountId: accountId,
    authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
    machineId: target.machineId, installationId: 'installation', actionId, requestId: envelope.requestId, target,
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  let stored: ApprovalRequestV2 | null = null;
  const mutations: unknown[] = [];
  const unused = async (): Promise<never> => { throw new Error('Unexpected non-Pool boundary'); };
  const host: ConnectedServiceConfigurationActionHostV1 = {
    assertCurrent() {}, controlCommand: unused, mutatePurposeBindings: unused, resolveAgent: unused, resetQuota: unused,
    request: async request => {
      expect(request).toMatchObject({ method: 'POST', path: '/v4/connect/qualified/group/members', body: input });
      mutations.push(request.body);
      return { group: { v: 1, ref: group, incarnation: 'pool-life', displayName: 'Codex', policy: {},
        activeConnectedAccountId: null, generation: 2, runtimeStateRevision: 0, state: {}, createdAt: 0, updatedAt: 0,
        members: [{ v: 1, teamCredential, memberKey: 'borrowed-share', priority: 500, enabled: true,
          state: {}, createdAt: 0, updatedAt: 0 }] } };
    },
  };
  const currentAccount = { accountId, serverId, serverIdentityId, actionsSettings: settings };
  const executor = createActionExecutor({
    actionAutomations: createActionAutomationPortV1({ accountId,
      seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
    approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'pool-approval' }; },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
    approvalRequestApprovedReplay: async ({ artifactId }): Promise<ActionExecuteResult> =>
      executor.replayApprovedApprovalRequest({ artifactId, callerAuthority: 'present_user', currentAccount }),
    isApprovalExecutionOriginCurrent: async ({ origin, request }) => origin.machineId === target.machineId
      && verifyExternalActionApprovalInputV1({ authorizationToken: authorization.token, target,
        actionId: request.actionId, input: request.actionArgs, publicKey: keys.publicKey,
        signature: origin.externalActionInputSignature ?? '' }),
    prepareApprovalExecutionAuthorization: async () => ({ authorization, actionsSettings: settings }),
    connectedServiceAction: ({ actionId, input }) => executeConnectedServiceConfigurationActionV1(host, actionId, input),
  });
  const context = { surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
    runtimeAccountId: accountId, serverId, serverIdentityId, actionsSettings: settings };
  const proposed = await executor.execute(actionId, input, { ...context, actionRequestId: envelope.requestId,
    externalActionExecutionAuthorization: authorization, externalActionTarget: target, originalActionEnvelope: envelope,
    signExternalActionApprovalInput: request => signExternalActionApprovalInputV1({ ...request,
      authorizationToken: authorization.token, privateKey: keys.secretKey }) });
  expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  expect(stored).toMatchObject({ status: 'open', actionArgs: input, executionOriginV1: {
    accountId, machineId: target.machineId, externalActionInputSignature: expect.any(String),
  } });
  expect(mutations).toEqual([]);

  const decided = await executor.execute('approval.request.decide', { artifactId: 'pool-approval', decision: 'approve' }, context);
  expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed' } });
  expect(mutations).toEqual([input]);
  expect(stored).toMatchObject({ status: 'executed' });
});

it('keeps a private answer out of the stored approval while the signed request waits, then runs with it', async () => {
  const actionId = 'connectedServices.authentication.submitManual';
  const [accountId, serverId, serverIdentityId] = ['recipient', 'test-home', 'srv_test_home'];
  const target = { kind: 'machine', machineId: 'recipient-machine' } as const;
  const input = { attemptId: 'attempt-1', fields: { token: 'private-token' } };
  const envelope = { v: 1 as const, requestId: 'manual-answer', target, input };
  const keys = installationKeyPairFixture();
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admission', binding: {
    serverIdentityId, accountId, custodianAccountId: accountId,
    authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
    machineId: target.machineId, installationId: 'installation', actionId, requestId: envelope.requestId, target,
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const stored: ApprovalRequestV2[] = [];
  const executed: Array<Readonly<{ input: unknown; envelope: unknown }>> = [];
  const coordinator = createBlockingApprovalCoordinator();
  let signalWaiting!: () => void;
  const waiting = new Promise<void>(resolve => { signalWaiting = resolve; });
  // The Artifact store and the native sign-in are the boundaries.
  const executor = createActionExecutor({
    actionAutomations: createActionAutomationPortV1({ accountId,
      seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
    readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['mcp'] } } }),
    approvalsCreate: async ({ request }) => { stored.push(ApprovalRequestV2Schema.parse(request)); return { artifactId: 'manual-approval' }; },
    approvalsGet: async () => stored.at(-1) ?? null,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(stored.at(-1)!, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored.push(ApprovalRequestV2Schema.parse(request));
      coordinator.notifyApprovalUpdated({ artifactId: 'manual-approval', request: stored.at(-1)! });
      return { ok: true };
    },
    approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
    admitOpenApprovalDecision: ({ artifactId }) => coordinator.getLiveWaiterCount(artifactId) > 0 ? { kind: 'local' } : null,
    approvalsWaitForDecision: async args => { const pending = coordinator.waitForDecision(args); signalWaiting(); return pending; },
    isApprovalExecutionOriginCurrent: async () => true,
    prepareApprovalExecutionAuthorization: async () => ({ authorization }),
    connectedServiceAction: async ({ input: received, context }) => {
      executed.push({ input: received, envelope: context.originalActionEnvelope });
      return { status: 'awaitingManual', attemptId: 'attempt-1' };
    },
  });
  const pending = executor.execute(actionId, input, { surface: 'mcp', authority: 'account_automation',
    actionCaller: { kind: 'host' }, runtimeAccountId: accountId, serverId, serverIdentityId, actionRequestId: envelope.requestId,
    externalActionExecutionAuthorization: authorization, externalActionTarget: target, originalActionEnvelope: envelope,
    signExternalActionApprovalInput: request => signExternalActionApprovalInputV1({ ...request,
      authorizationToken: authorization.token, privateKey: keys.secretKey }) });
  try {
    expect(await Promise.race([pending, waiting.then(() => 'waiting')])).toBe('waiting');
    const decided = await executor.execute('approval.request.decide', { artifactId: 'manual-approval', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: accountId, serverId, serverIdentityId });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
  } finally { coordinator.dispose(); }
  await pending;
  expect(executed).toEqual([{ input, envelope }]);
  expect(stored[0]).toMatchObject({ status: 'open', actionId, executionOriginV1: { requestId: envelope.requestId } });
  expect(stored.at(-1)).toMatchObject({ status: 'executed' });
  expect(JSON.stringify(stored)).not.toContain('private-token');
});
