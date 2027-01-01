import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import nacl from 'tweetnacl';
import axios from 'axios';
import { expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { UiActionDispatchRequestV1Schema, type UiActionDispatchRequestV1 } from '@happier-dev/protocol/actions/clientDispatchV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { resolveApprovalExecutor } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createClientActionReverseDispatcher } from '@/session/actions/clientActionReverseDispatch';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createRequesterHopAccount } from '@/testkit/auth/requesterHop';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';

import { createDaemonApprovalExecutionAuthorizationPreparer } from './approvalExecutionAuthorization';
import { createDaemonApprovalExecutionOriginCurrentness } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';
import { createInstalledAccountActionCustody, projectInstalledAccountEncryption } from './installedAccountEncryption';

const accountId = 'owner';
const serverId = 'home';
const serverIdentityId = 'srv_home';
const serverBaseUrl = 'https://home.test';
const machineId = 'machine';
const target = { kind: 'machine', machineId } as const;
const actionId = 'machines.metadata.update' as const;
const askingToken = '0bacdaab-7e9f-4496-a18a-80be202a4b67';
const decidingToken = '6a1b2f0e-3a53-4b0e-9d4c-0f0a1d5f7c11';
const derivedToken = '9d2d0c5a-8f1c-4a6a-8f5b-2c7e4b9a6d22';

const grant = { ...API_TOKEN_FULL_GRANT_V1, approve: true };

type Token = Readonly<{ credentialId: string; parentTokenId?: string; accountId?: string }>;

/** An App-run change that one API token asked for on its own encrypted Account's computer. */
async function withHeldChange(test: (flow: Awaited<ReturnType<typeof createHeldChange>>) => Promise<void>) {
  await withConfiguredDaemonTestHome({ prefix: 'client-action-token-approval-', machineId }, async () => {
    try { await test(await createHeldChange()); } finally { vi.restoreAllMocks(); }
  });
}

async function createHeldChange() {
  const installation = await readOrCreateInstallationIdentity();
  const privateKey = decodeBase64(installation.privateKey, 'base64url');
  const createAccount = (id: string, seed: number) => createRequesterHopAccount({ accountId: id,
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(seed) } }).credentials;
  const credentials = createAccount(accountId, 8);
  const encryption = projectInstalledAccountEncryption(credentials)!;
  const otherEncryption = projectInstalledAccountEncryption(createAccount('other', 9))!;
  const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
  let askingTokenRevoked = false;
  // Home is the network boundary.
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
    if (path === '/v1/account/encryption/currentness') return readCurrentness();
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
    throw new Error(`Unexpected Home read ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const path = new URL(String(url)).pathname;
    if (!path.endsWith('/execution-authorization/verify')) throw new Error(`Unexpected Home write ${path}`);
    const { binding } = body as { binding: { credentialId?: string } };
    return askingTokenRevoked && binding.credentialId === askingToken
      ? { status: 401, data: { error: 'invalid_token',
        details: { reason: 'credential_not_current' }, authorizationRefusal: 'principal' } }
      : { status: 200, data: { ok: true } };
  });
  const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['api'] } } });
  const receivingCustody = createInstalledAccountActionCustody(credentials, accountId);
  const resolveEncryption = async () => ({ ...encryption, serverIdentityId, resolveAuthenticatedOwnAccountId: async () => accountId });
  const resolveCurrentMachineExecutionOriginContext = async () => ({ machineId, serverIdentityId });
  const resolveTarget = async () => target;
  const verifyExecutionAuthorization = (args: Pick<Parameters<typeof verifyExternalActionExecutionAuthorizationCurrent>[0],
    'authorization' | 'effectActionId' | 'target' | 'approvedAskReplay' | 'signal'>) =>
    verifyExternalActionExecutionAuthorizationCurrent({ ...args, privateKey, installationId: installation.installationId,
      serverHttpBaseUrl: serverBaseUrl });
  let stored: string | undefined;
  const read = () => ApprovalRequestV2Schema.parse(JSON.parse(stored ?? 'null'));
  const approvals: Pick<ActionExecutorDeps, 'approvalsCreate' | 'approvalsGet' | 'approvalsUpdate'> = {
    approvalsCreate: async ({ request }) => { stored = JSON.stringify(ApprovalRequestV2Schema.parse(request)); return { artifactId: 'held-change' }; },
    approvalsGet: async () => stored ? read() : null,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(read(), request, { expectedStatus });
      if (!transition.ok) return { ...transition, writeCommitted: false };
      stored = JSON.stringify(ApprovalRequestV2Schema.parse(request));
      return { ok: true };
    },
  };
  // The open App is the other process; it receives the admitted change over the Machine connection.
  const delivered: UiActionDispatchRequestV1[] = [];
  const computer = createActionExecutor({
    ...createUnavailableActionTransportDeps(), ...approvals,
    actionAutomations: createEmptyActionAutomationPort(accountId),
    readActionsSettings: () => settings,
    clientActionExecute: createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, payload, options) => {
        delivered.push(UiActionDispatchRequestV1Schema.parse(payload));
        options.onIssued();
        return { ok: true, result: { v: 1, execution: { ok: true, result: { version: 5 } } } };
      },
    })),
    prepareApprovalExecutionAuthorization: createDaemonApprovalExecutionAuthorizationPreparer({
      machineId, serverId, serverBaseUrl, installedAccountId: accountId, receivingCustody, resolveEncryption,
      resolveCurrentMachineExecutionOriginContext, daemonWorkSignal: new AbortController().signal,
    }),
    isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
      accountId, machineId, serverId, resolveCurrentMachineExecutionOriginContext, resolveTarget,
      externalActionMachinePublicKey: readInstallationMlDsa65PublicKey(installation),
      verifyExternalExecutionAuthorization: verifyExecutionAuthorization,
      isAccountCurrent: async () => true, listAccountApiTokens: async () => ({ tokens: [] }),
    }),
  });
  let requests = 0;
  const call = async (token: Token, calledActionId: typeof actionId | 'approval.request.decide', input: unknown) => {
    const caller = token.accountId ?? accountId;
    const material = (token.accountId ? otherEncryption : encryption).material;
    const requestId = `token-request-${++requests}`;
    const frame = { accountId: caller, serverIdentityId, actionId: calledActionId, requestId, target, credentialId: token.credentialId };
    const envelope = sealExternalActionRequestV2({ binding: frame, material, input, randomBytes: nacl.randomBytes,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
    const principal = { accountId: caller, principalId: caller, credentialId: token.credentialId, grant,
      ...(token.parentTokenId ? { parentTokenId: token.parentTokenId } : {}) };
    const result = await executeExternalAction({
      actionId: calledActionId, envelope, receivingCustody, resolveEncryption, resolveTarget, executor: computer,
      currentMachineId: machineId, currentAccountId: accountId, currentInstallationId: installation.installationId,
      currentServerId: serverId, currentServerHttpBaseUrl: serverBaseUrl, externalActionMachineRequestPrivateKey: privateKey,
      verifyExecutionAuthorization, principal: { ...principal, authority: 'account_automation' },
      executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `home-${requestId}`, binding: {
        ...frame, principalId: caller, grant, machineId, installationId: installation.installationId,
        custodianAccountId: accountId, accountEncryptionMode: 'e2ee',
        ...(envelope.approvalDecisionAdmission ? { approvalDecisionAdmission: envelope.approvalDecisionAdmission } : {}),
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } }),
    });
    if (result.kind !== 'response') return { ok: false as const, errorCode: result.kind === 'invalid_request' ? result.errorCode : result.kind };
    return result.response.v === 1 ? result.response.execution
      : openExternalActionResponseV2({ envelope: result.response, request: envelope, binding: frame, material });
  };
  const asked = await call({ credentialId: askingToken }, actionId,
    { machineId, expectedVersion: 4, patch: { displayName: 'Studio' } });
  expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  expect(read()).toMatchObject({ status: 'open', actionId, executionOriginV1: { credentialId: askingToken, originalActionEnvelope: { v: 2 } } });
  expect(resolveApprovalExecutor(read())).toEqual({ kind: 'app', placement: 'client' });
  expect(delivered).toEqual([]);
  return { read, delivered, revokeAskingToken: () => { askingTokenRevoked = true; },
    approve: (token: Token) => call(token, 'approval.request.decide', { artifactId: 'held-change', decision: 'approve' }) };
}

it('runs an App change under the token that asked when a second token approves it', async () => {
  await withHeldChange(async flow => {
    const decision = await flow.approve({ credentialId: decidingToken });
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true,
      result: { status: 'executed', execution: { ok: true, result: { version: 5 } } } });
    expect(flow.delivered).toEqual([expect.objectContaining({ actionId,
      input: expect.objectContaining({ machineId, expectedVersion: 4, patch: { displayName: 'Studio' } }),
      context: expect.objectContaining({ surface: 'api', authority: 'account_automation',
        externalActionCredential: expect.objectContaining({ accountId, credentialId: askingToken }) }) })]);
  });
});

it.each([
  { name: 'the token that asked', token: { credentialId: askingToken } },
  { name: 'a token derived from it', token: { credentialId: derivedToken, parentTokenId: askingToken } },
])('refuses approval by $name', async ({ token }) => {
  await withHeldChange(async flow => {
    expect(await flow.approve(token)).toMatchObject({ ok: false, errorCode: 'approval_self_approval_forbidden' });
    expect(flow.read()).toMatchObject({ status: 'open' });
    expect(flow.delivered).toEqual([]);
  });
});

it('refuses another Account\'s token', async () => {
  await withHeldChange(async flow => {
    expect(await flow.approve({ credentialId: decidingToken, accountId: 'other' })).toMatchObject({ ok: false });
    expect(flow.read()).toMatchObject({ status: 'open' });
    expect(flow.delivered).toEqual([]);
  });
});

it('names the withdrawn token when the one that asked was revoked', async () => {
  await withHeldChange(async flow => {
    flow.revokeAskingToken();
    const decision = await flow.approve({ credentialId: decidingToken });
    expect(JSON.stringify(decision)).toContain('credential_not_current');
    expect(flow.read().status).not.toBe('executed');
    expect(flow.delivered).toEqual([]);
  });
});
