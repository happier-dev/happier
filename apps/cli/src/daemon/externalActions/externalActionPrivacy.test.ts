import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
  decodeExternalActionHttpBodyV1,
  EXTERNAL_ACTION_HTTP_BODY_HEADER_V1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import type { MachinePoolErrorV1, MachinePoolUpdateInputV1 } from '@happier-dev/protocol/machines/pools/v1';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import fastify from 'fastify';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { describe, expect, it, vi } from 'vitest';

import {
  API_TOKEN_FULL_GRANT_V1,
  ApiTokenGrantV1Schema,
  NO_TEAM_CAPABILITIES_V1,
  computeExternalActionRequestEnvelopeDigestV1,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeV2Schema,
  normalizeActionsSettingsV1,
  SessionAwarenessListResultV1Schema,
  wrapApiTokenEncryptionAccessV1,
  verifyExternalActionMachineRequestV1,
} from '@happier-dev/protocol';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { connect } from '@happier-dev/sdk';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture, createCompactSessionListQueryResponseFixture, createSessionReadBatchResponseFixture } from '@/testkit/backends/sessionFixtures';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import {
  EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
  openExternalActionResponseV2,
  parseExternalActionDaemonDispatchResult,
  sealExternalActionRequestV2,
} from '@happier-dev/protocol/actions';
import { ACTION_API_SERVER_ORIGIN, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';

import type { RpcHandlerMap } from '@/api/rpc/types';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { mintExternalActionExecutionAuthorization } from '@/api/externalActionExecutionAuthorization';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { registerActionHttpBodyBoundary } from '@/session/actions/widgetApproval.testkit';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';

import { createDaemonApprovalExecutionAuthorizationPreparer } from './approvalExecutionAuthorization';
import { registerDaemonExternalActionRoute } from './registerDaemonExternalActionRoute';
import { executeExternalAction } from './executeExternalAction';
import { readApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { projectInstalledCredentialsForCall, readRequesterTokenAccountKvCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import type { StoredCredentials } from '@/persistence';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, createDeploymentCandidatePublicationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { logger } from '@/ui/logger';
import { readProjectAccountRows } from '@/workspaces/projectAccountRows';

const credentialId = '00000000-0000-4000-8000-000000000001';
const principal = { accountId: 'account-1', principalId: 'principal-1', credentialId,
  grant: API_TOKEN_FULL_GRANT_V1, authority: 'account_automation' as const };
const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(9) };
const rootMaterial = { ...material, contentRoot: new Uint8Array(32).fill(10) };
const currentWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
const projectedRoot = (installed: typeof rootMaterial) => ({
  serverIdentityId: binding.serverIdentityId,
  material: installed,
  accountContentEncryption: { ...installed, publicKey: tweetnacl.box.keyPair.fromSecretKey(installed.machineKey).publicKey },
  resolveAuthenticatedOwnAccountId: async () => principal.accountId,
});
const target = { kind: 'machine' as const, machineId: 'machine-1' };
const installationIdentity = tweetnacl.sign.keyPair();
const binding = { serverIdentityId: 'srv_test', accountId: principal.accountId, credentialId,
  actionId: 'action.spec.get', requestId: 'private-read', target };

function executionAuthorization(actionId: string, envelope: Parameters<typeof computeExternalActionRequestEnvelopeDigestV1>[0], token = 'home-authorized') {
  return {
    v: 1 as const,
    token,
    binding: {
      serverIdentityId: binding.serverIdentityId,
      accountId: principal.accountId,
      principalId: principal.principalId,
      credentialId,
      grant: principal.grant,
      machineId: target.machineId,
      custodianAccountId: principal.accountId,
      installationId: 'machine-installation-1',
      actionId,
      requestId: envelope.requestId ?? `generated-${actionId}`,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      target: envelope.target ?? target,
    },
  };
}

function owner() {
  return {
    currentServerId: binding.serverIdentityId,
    resolveInstallationId: () => 'machine-installation-1',
    verifyExecutionAuthorization: async () => true,
    externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
    resolveEncryption: async () => ({ serverIdentityId: binding.serverIdentityId, material }),
    // The OS/Machine correspondence is a boundary; all Action logic stays real.
    resolveTarget: async () => target,
    executor: createCliActionExecutorHarness({ token: 'test-boundary-token', sessionId: '',
      mode: 'plain', ctx: null,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }) },
    }).executor,
    resolvePatExecutor: () => createCliActionExecutorHarness({ token: 'test-boundary-token', sessionId: '',
      mode: 'plain', ctx: null,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }) },
    }).executor,
  };
}

describe('private external Action origins with the real CLI executor', () => {
  it.each([{ credential: 'Home MCP', homeMcp: true }, { credential: 'standalone PAT' }])(
    'reads the original requester’s Plain Project rows after $credential approval', ({ homeMcp }) =>
    withConfiguredDaemonTestHome({ prefix: 'plain-mcp-replay-' }, async () => {
      const installation = await readOrCreateInstallationIdentity();
      const actionId = 'projects.list';
      const actionArgs = { serverId: binding.serverIdentityId, machineId: target.machineId };
      const envelope = { v: 1 as const, requestId: binding.requestId, target, input: actionArgs };
      const root = executionAuthorization(actionId, envelope);
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding,
        custodianAccountId: 'machine-owner', installationId: installation.installationId, accountEncryptionMode: 'plain',
        ...(homeMcp ? { homeMcp } : {}),
      } });
      const workspace = { id: 'requester-project', serverId: binding.serverIdentityId, machineId: target.machineId,
        rootPath: '/requester/project', label: 'Requester Project', createdAtMs: 42, projectKey: 'requester-project' };
      const key = { kind: 'workspace-ref', serverId: workspace.serverId, id: workspace.id } as const;
      const cipher = createProjectAccountRowCipherV1({ mode: 'plain' });
      const app = fastify();
      registerActionHttpBodyBoundary(app);
      const home = 'https://plain-mcp-replay.test';
      app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId), async request => {
        expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
        expect(request.body).toMatchObject({ binding: authorization.binding });
        return { ok: true };
      });
      app.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, async request => {
        expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
        expect(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toEqual(expect.any(String));
        expect(request.headers.authorization).toBeUndefined();
        expect(request.body).toEqual({ key });
        return { status: 'present', row: { key, revision: 1, content: cipher.seal({ key, value: workspace }) } };
      });
      const restore = installAxiosFastifyAdapter({ app, origin: home });
      const prepare = createDaemonApprovalExecutionAuthorizationPreparer({
        machineId: target.machineId, serverId: binding.serverIdentityId, serverBaseUrl: home,
        daemonWorkSignal: new AbortController().signal,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: target.machineId, serverIdentityId: binding.serverIdentityId }),
      });
      let prepared: Awaited<ReturnType<typeof prepare>> = null;
      try {
        prepared = await prepare({ authorization, approvedAction: { actionId, actionArgs }, originalActionEnvelope: envelope });
        expect(prepared).not.toBeNull();
        await expect(readProjectAccountRows({
          authorization: prepared!.authorization, effectActionId: actionId, selection: { key },
        })).resolves.toMatchObject({ workspaceRefs: [workspace] });
      } finally {
        await prepared?.dispose?.();
        restore();
        await app.close();
      }
    }));

  it('restores signed Plain PAT replay without granting Account content to a spec lookup', () =>
    withConfiguredDaemonTestHome({ prefix: 'plain-pat-replay-' }, async () => {
      const installation = await readOrCreateInstallationIdentity();
      const actionId = 'action.spec.get';
      const actionArgs = { id: 'session.message.send' };
      const envelope = { v: 1 as const, requestId: binding.requestId, target, input: actionArgs };
      const root = executionAuthorization(actionId, envelope);
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding,
        custodianAccountId: 'machine-owner', installationId: installation.installationId, accountEncryptionMode: 'plain',
      } });
      const app = fastify();
      registerActionHttpBodyBoundary(app);
      const home = 'https://plain-pat-replay.test';
      app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId), async request => {
        expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
        expect(request.body).toMatchObject({ binding: authorization.binding });
        return { ok: true };
      });
      const restore = installAxiosFastifyAdapter({ app, origin: home });
      const prepare = createDaemonApprovalExecutionAuthorizationPreparer({
        machineId: target.machineId, serverId: binding.serverIdentityId, serverBaseUrl: home,
        daemonWorkSignal: new AbortController().signal,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: target.machineId, serverIdentityId: binding.serverIdentityId }),
      });
      let prepared: Awaited<ReturnType<typeof prepare>> = null;
      try {
        prepared = await prepare({ authorization, approvedAction: { actionId, actionArgs } });
        expect(prepared?.authorization.requesterHttpProjection?.accountId).toBe(principal.accountId);
        expect(prepared?.authorization.requesterAccountProjection).toMatchObject({
          accountId: principal.accountId, accountEncryptionMode: 'plain',
        });
        expect(readRequesterTokenAccountKvCredentials(prepared!.authorization)?.encryption).toBeNull();
        expect(readApiTokenDeploymentContentAccess(prepared!.authorization)).toBeNull();
      } finally {
        await prepared?.dispose?.();
        restore();
        await app.close();
      }
    }));

  it.each([
    { custodian: principal.accountId, opensContent: true },
    { custodian: 'machine-owner', opensContent: false },
  ])('replays an approved token request with its content access only on the requester’s own Machine ($custodian)', ({ custodian, opensContent }) =>
    withConfiguredDaemonTestHome({ prefix: 'e2ee-pat-replay-' }, async () => {
      const installation = await readOrCreateInstallationIdentity();
      const actionId = 'action.invoke';
      const requestBinding = { ...binding, actionId };
      const contentPublicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey);
      const wrappingSecret = new Uint8Array(32).fill(3);
      const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context: { serverIdentityId: binding.serverIdentityId,
        accountId: principal.accountId, tokenId: credentialId, contentPublicKey }, wrappingSecret,
        contentPrivateKey: material.machineKey, randomBytes: tweetnacl.randomBytes });
      const machineMaterial = opensContent ? rootMaterial : { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(54) };
      const envelope = sealExternalActionRequestV2({ writePolicy: opensContent ? currentWritePolicy : 'invocation',
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding: requestBinding, material: machineMaterial, randomBytes: tweetnacl.randomBytes,
        input: { action: { pluginId: 'happier.database', localId: 'rows/read' }, input: { operation: 'rows.read' } },
        apiTokenContentAccess: { contentPublicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') } });
      const root = executionAuthorization(actionId, envelope);
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding,
        custodianAccountId: custodian, installationId: installation.installationId, accountEncryptionMode: 'e2ee' } });
      const app = fastify();
      registerActionHttpBodyBoundary(app);
      const home = 'https://e2ee-pat-replay.test';
      app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId), async () => ({ ok: true }));
      let accessReads = 0;
      app.post('/v1/auth/api-tokens/encryption-access', async () => {
        accessReads += 1;
        return { v: 1, accountId: principal.accountId, tokenId: credentialId, encryptionAccess };
      });
      const restore = installAxiosFastifyAdapter({ app, origin: home });
      const prepare = createDaemonApprovalExecutionAuthorizationPreparer({
        machineId: target.machineId, serverId: binding.serverIdentityId, serverBaseUrl: home,
        daemonWorkSignal: new AbortController().signal,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: target.machineId, serverIdentityId: binding.serverIdentityId }),
        resolveEncryption: async () => opensContent ? projectedRoot(rootMaterial)
          : { serverIdentityId: binding.serverIdentityId, material: machineMaterial },
      });
      let prepared: Awaited<ReturnType<typeof prepare>> = null;
      try {
        prepared = await prepare({ authorization, originalActionEnvelope: envelope });
        expect(prepared).not.toBeNull();
        expect({ access: readApiTokenDeploymentContentAccess(prepared!.authorization) !== null, accessReads,
          key: readRequesterTokenAccountKvCredentials(prepared!.authorization)?.encryption?.type })
          .toEqual({ access: false, accessReads: 0, key: opensContent ? 'dataKey' : undefined });
      } finally {
        await prepared?.dispose?.();
        restore();
        await app.close();
      }
    }));

  it('refuses an older token frame when this computer holds no active Account keys', async () => {
    const publicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey);
    const wrappingSecret = new Uint8Array(32).fill(3);
    const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding, input: { id: 'session.message.send' }, material,
      apiTokenContentAccess: { contentPublicKey: publicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') },
      randomBytes: length => new Uint8Array(length).fill(1) });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...executionAuthorization(binding.actionId, envelope),
      binding: { ...executionAuthorization(binding.actionId, envelope).binding, accountEncryptionMode: 'e2ee' } });
    Object.defineProperty(authorization, 'requesterHttpProjection', { enumerable: false, value: {
      accountId: principal.accountId, serverId: binding.serverIdentityId, serverIdentityId: binding.serverIdentityId,
      serverHttpBaseUrl: 'https://token.test', accountEncryptionMode: 'e2ee', isCurrent: async () => true,
      createRequestHeaders: async () => ({ 'x-test-root': 'signed' }),
    } });
    Object.freeze(authorization);
    // Home content retrieval is the network boundary; this read needs none.
    const network = vi.spyOn(axios, 'request').mockRejectedValue(new Error('Unexpected Account content acquisition'));
    try {
      const result = await executeExternalAction({ ...owner(), actionId: binding.actionId, envelope, principal,
        currentMachineId: target.machineId, currentInstallationId: 'machine-installation-1', executionAuthorization: authorization });
      expect(result.kind).toBe('response');
      if (result.kind !== 'response') throw new Error('Expected protected read response');
      expect(network).not.toHaveBeenCalled();
      const execution = openExternalActionResponseV2({ binding, request: envelope, envelope: result.response, material });
      expect(execution).toMatchObject({ ok: false, errorCode: 'client_required', effectAttempted: false });
    } finally { network.mockRestore(); }
  });
  it.each(['plain', 'e2ee'] as const)('retires admitted deployment custody and refuses limited encrypted tokens (%s)', async mode => {
    const publicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey);
    const wrappingSecret = new Uint8Array(32).fill(3);
    const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, approve: false,
      actions: { families: [], ids: ['deployments.deploy', 'action.operations.get'] },
      targets: { sessions: [], machines: [], environments: ['environment'] }, create: null });
    const deploymentBinding = { ...binding, actionId: 'deployments.deploy' };
    const encrypted = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: deploymentBinding,
      input: { serverId: binding.serverIdentityId, environmentId: 'environment', targetLinkId: 'target-link', requestKey: 'deploy' },
      apiTokenContentAccess: { contentPublicKey: publicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') },
      material, randomBytes: length => new Uint8Array(length).fill(1) });
    const envelope = mode === 'e2ee' ? encrypted : { v: 1 as const, requestId: binding.requestId, target,
      input: { serverId: binding.serverIdentityId, environmentId: 'environment', targetLinkId: 'target-link', requestKey: 'deploy' } };
    const access = wrapApiTokenEncryptionAccessV1({ context: { serverIdentityId: binding.serverIdentityId,
      accountId: principal.accountId, tokenId: credentialId, contentPublicKey: publicKey }, wrappingSecret,
      contentPrivateKey: material.machineKey, randomBytes: length => new Uint8Array(length).fill(2) });
    const network = vi.spyOn(axios, 'request').mockImplementation(async request => {
      if (request.url?.endsWith('/self')) return { status: 200, data: { accountId: principal.accountId,
        accountEncryptionMode: mode, credentialId, parentTokenId: null, expiresAt: null, grant, embedConfig: null } };
      if (request.url?.endsWith('/encryption-access')) return { status: 200, data: { v: 1,
        accountId: principal.accountId, tokenId: credentialId, encryptionAccess: access } };
      throw new Error('Unexpected private token read');
    });
    const executor = owner().executor;
    const executed = vi.spyOn(executor, 'execute'); // Observe the real executor; no internal behavior is replaced.
    const diagnostics = vi.spyOn(logger, 'warnLocalFile');
    try {
      const root = executionAuthorization('deployments.deploy', envelope);
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding,
        grant, accountEncryptionMode: mode, environmentId: 'environment',
        deploymentCandidatePublication: createDeploymentCandidatePublicationV1({ ...root.binding,
          environmentId: 'environment', source: { id: 'source-app', revision: 1 } }) } });
      Object.defineProperty(authorization, 'requesterHttpProjection', { enumerable: false, value: { accountId: principal.accountId, serverId: binding.serverIdentityId,
          serverIdentityId: binding.serverIdentityId, serverHttpBaseUrl: 'https://token.test', accountEncryptionMode: mode,
          isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-test-root': 'signed' }) } });
      // The real signed HTTP projector has already frozen this carrier before
      // ingress attaches either the plain Account codec or E2EE token custody.
      Object.freeze(authorization);
      const result = await executeExternalAction({ ...owner(), executor, actionId: 'deployments.deploy', envelope,
        principal: { ...principal, grant }, currentMachineId: target.machineId,
        currentInstallationId: 'machine-installation-1', executionAuthorization: authorization });
      expect(result.kind, JSON.stringify({ result: result.kind === 'invalid_request' ? result : { kind: result.kind },
        phases: diagnostics.mock.calls.filter(call => call[0] === '[external-action-phase]').map(call => call[1]) })).toBe('response');
      if (mode === 'e2ee') {
        expect(executed).not.toHaveBeenCalled();
        expect(result.kind === 'response' && openExternalActionResponseV2({
          binding: deploymentBinding, request: encrypted, envelope: result.response, material,
        })).toMatchObject({ ok: false, errorCode: 'client_required', effectAttempted: false });
        return;
      }
      expect(executed).toHaveBeenCalled();
      const admitted = executed.mock.calls[0]?.[2]?.externalActionExecutionAuthorization;
      expect(admitted).toBeDefined();
      expect(Object.isFrozen(admitted)).toBe(true);
      expect(readApiTokenDeploymentContentAccess(admitted!)).toBeNull();
      expect(await admitted!.requesterAccountProjection!.isCurrent()).toBe(false);
    } finally { executed.mockRestore(); network.mockRestore(); diagnostics.mockRestore(); }
  });
  it.each([
    { mode: 'plain', custodian: 'alice', opensRequesterRow: true },
    { mode: 'e2ee', custodian: principal.accountId, opensRequesterRow: true },
    { mode: 'e2ee', custodian: 'alice', opensRequesterRow: false },
  ] as const)('gives a PAT-invoked contributed Action only the requester’s own content ($mode, Machine of $custodian)', async ({ mode, custodian, opensRequesterRow }) => {
    // SQ5/SQ6: SDK, protected HTTP and PAT MCP reach this ingress with the same
    // signed root. On another person's Machine an encrypted requester gets no content,
    // and the custodian's installed keys never stand in for it.
    const publicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey);
    const wrappingSecret = new Uint8Array(32).fill(3);
    const invokeBinding = { ...binding, actionId: 'action.invoke', requestId: `invoke-${mode}` };
    const input = { action: { pluginId: 'happier.database', localId: 'rows/read' }, input: { operation: 'rows.read' } };
    const envelope = mode === 'e2ee'
      ? sealExternalActionRequestV2({ writePolicy: custodian === principal.accountId ? currentWritePolicy
        : admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: invokeBinding,
        input, material: custodian === principal.accountId ? rootMaterial : material, apiTokenContentAccess: { contentPublicKey: publicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') },
        randomBytes: length => new Uint8Array(length).fill(1) })
      : { v: 1 as const, requestId: invokeBinding.requestId, target, input };
    const access = wrapApiTokenEncryptionAccessV1({ context: { serverIdentityId: binding.serverIdentityId,
      accountId: principal.accountId, tokenId: credentialId, contentPublicKey: publicKey }, wrappingSecret,
      contentPrivateKey: material.machineKey, randomBytes: length => new Uint8Array(length).fill(2) });
    // Home's token encryption-access read is the network boundary.
    const network = vi.spyOn(axios, 'request').mockImplementation(async request => {
      if (mode === 'e2ee' && request.url?.endsWith('/encryption-access')) return { status: 200, data: { v: 1,
        accountId: principal.accountId, tokenId: credentialId, encryptionAccess: access } };
      throw new Error('Unexpected private token read');
    });
    const executor = owner().executor;
    const key = { kind: 'project-organization', serverId: binding.serverIdentityId, projectKey: 'requester-project' } as const;
    const requesterCipher = createProjectAccountRowCipherV1({ mode, material: mode === 'e2ee' ? material : null,
      writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
      randomBytes: length => new Uint8Array(length).fill(3) });
    const row = requesterCipher.seal({ key, value: { pinned: true } });
    const custodianKey = new Uint8Array(32).fill(23);
    const installed: StoredCredentials = { token: 'custodian-sign-in', encryption: { type: 'dataKey', machineKey: custodianKey,
      publicKey: tweetnacl.box.keyPair.fromSecretKey(custodianKey).publicKey } };
    let callCredentials: StoredCredentials | undefined;
    // Observe the real executor. Read the row during the call: its keys are wiped when the call returns.
    const execute = executor.execute.bind(executor);
    let opened: unknown;
    const executed = vi.spyOn(executor, 'execute').mockImplementation(async (id, data, context) => {
      const authorization = context?.externalActionExecutionAuthorization;
      opened = authorization?.requesterAccountProjection?.projectAccountRowCipher.open(key, row);
      callCredentials = projectInstalledCredentialsForCall(installed, authorization);
      return await execute(id, data, context);
    });
    try {
      const root = executionAuthorization('action.invoke', envelope, `invoke-root-${mode}`);
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding,
        custodianAccountId: custodian, accountEncryptionMode: mode } });
      Object.defineProperty(authorization, 'requesterHttpProjection', { enumerable: false, value: { accountId: principal.accountId,
        serverId: binding.serverIdentityId, serverIdentityId: binding.serverIdentityId, serverHttpBaseUrl: 'https://token.test',
        accountEncryptionMode: mode, isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-test-root': 'signed' }) } });
      Object.freeze(authorization);
      await executeExternalAction({ ...owner(), executor, actionId: 'action.invoke', envelope, principal,
        ...(custodian === principal.accountId ? { resolveEncryption: async () => projectedRoot(rootMaterial) } : {}),
        currentMachineId: target.machineId, currentInstallationId: 'machine-installation-1', executionAuthorization: authorization });
      expect(executed).toHaveBeenCalled();
      const admitted = executed.mock.calls[0]?.[2]?.externalActionExecutionAuthorization;
      const projection = admitted?.requesterAccountProjection;
      if (!opensRequesterRow) {
        expect(opened).toBeUndefined();
        expect(callCredentials).toMatchObject({ encryption: null, encryptionUnavailable: { errorCode: 'client_required' } });
        expect(network).not.toHaveBeenCalled();
        return;
      }
      expect(projection && { accountId: projection.accountId, mode: projection.accountEncryptionMode })
        .toEqual({ accountId: principal.accountId, mode });
      expect(opened).toMatchObject({ value: { pinned: true } });
      expect(network).not.toHaveBeenCalled();
    } finally { executed.mockRestore(); network.mockRestore(); }
  });
  it.each(['bearer', 'sealed-without-access'] as const)('tells an E2EE CI deploy without token encryption access what it needs (%s)', async shape => {
    // A plain hap_v1 bearer, or a sealed request that carries no same-token
    // content access, cannot open the encrypted Account's Environment content.
    const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, approve: false,
      actions: { families: [], ids: ['deployments.deploy', 'action.operations.get'] },
      targets: { sessions: [], machines: [], environments: ['environment'] }, create: null });
    const input = { serverId: binding.serverIdentityId, environmentId: 'environment', sha: 'a'.repeat(40), requestKey: 'ci-1' };
    const envelope = shape === 'bearer' ? { v: 1 as const, requestId: binding.requestId, target, input }
      : sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding: { ...binding, actionId: 'deployments.deploy' }, input, material,
        randomBytes: length => new Uint8Array(length).fill(1) });
    const network = vi.spyOn(axios, 'request').mockImplementation(async () => {
      throw new Error('No token encryption material may be fetched without same-token access');
    });
    const executor = owner().executor;
    const executed = vi.spyOn(executor, 'execute');
    try {
      const root = executionAuthorization('deployments.deploy', envelope);
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding,
        grant, accountEncryptionMode: 'e2ee', environmentId: 'environment',
        deploymentCandidatePublication: createDeploymentCandidatePublicationV1({ ...root.binding,
          environmentId: 'environment', source: { id: 'source-app', revision: 1 } }) } });
      Object.defineProperty(authorization, 'requesterHttpProjection', { enumerable: false, value: { accountId: principal.accountId,
        serverId: binding.serverIdentityId, serverIdentityId: binding.serverIdentityId, serverHttpBaseUrl: 'https://token.test',
        accountEncryptionMode: 'e2ee', isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-test-root': 'signed' }) } });
      Object.freeze(authorization);
      const result = await executeExternalAction({ ...owner(), executor, actionId: 'deployments.deploy', envelope,
        principal: { ...principal, grant }, currentMachineId: target.machineId,
        currentInstallationId: 'machine-installation-1', executionAuthorization: authorization });
      if (result.kind !== 'response') throw new Error(`Expected a typed response, got ${JSON.stringify(result)}`);
      const execution = envelope.v === 1 ? 'execution' in result.response ? result.response.execution : undefined
        : openExternalActionResponseV2({ binding: { ...binding, actionId: 'deployments.deploy' },
          request: envelope, envelope: result.response, material });
      expect(execution).toMatchObject({ ok: false, errorCode: 'client_required', effectAttempted: false,
        details: { requiredFact: 'api_token_encryption_access' } });
      expect(JSON.stringify(execution)).not.toContain('a'.repeat(40));
      expect(executed).not.toHaveBeenCalled();
      expect(network).not.toHaveBeenCalled();
    } finally { executed.mockRestore(); network.mockRestore(); }
  });

  it('relays an encrypted SDK Session spawn through daemon Machine RPC after test authorization', async () => {
    const home = fastify();
    const handlers: RpcHandlerMap = new Map();
    const spawnMaterial = { type: 'dataKey' as const, machineKey: Uint8Array.from({ length: 32 }, (_, index) => index + 1) };
    const wrappingSecret = new Uint8Array(32).fill(7);
    const contentPublicKey = 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=';
    const bearer = `hap_v1_${credentialId}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
    const token = formatAccountApiTokenCredentialV1({ bearer,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      serverIdentityId: binding.serverIdentityId, accountId: principal.accountId, contentPublicKey });
    const createGrant = ApiTokenGrantV1Schema.parse({
      v: 1 as const,
      actions: { families: [], ids: ['session.spawn_new'] },
      targets: { sessions: [], machines: [target.machineId] },
      approve: false,
      origins: [],
      models: null,
      permissionModes: ['default'],
      create: {
        machineId: target.machineId,
        agentTargetKey: 'agent:happier.agent.claude/claude',
        directory: 'managed' as const,
        placement: { folderId: 'leads', tagIds: ['inbound'] },
      },
    });
    if (!createGrant.create) throw new Error('Expected the fixture create grant');
    const createPlacement = createGrant.create.placement;
    const spawnPrincipal = { ...principal, grant: createGrant };
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({
      context: { serverIdentityId: binding.serverIdentityId, accountId: principal.accountId,
        tokenId: credentialId, contentPublicKey },
      wrappingSecret,
      contentPrivateKey: spawnMaterial.machineKey,
      randomBytes: (length) => new Uint8Array(length).fill(3),
    });
    const sessionSpawnNew = vi.fn(async () => ({
      type: 'success' as const,
      disposition: 'created' as const,
      sessionId: 'embedded-created-session',
      executionTarget: { serverId: binding.serverIdentityId, machineId: target.machineId },
      organizationPlacement: { folderId: 'leads', tagIds: ['inbound'] },
      initialInput: { status: 'notRequested' as const },
    }));
    const executor = createCliActionExecutorHarness({
      token: 'daemon-boundary-token', sessionId: '', mode: 'plain', ctx: null,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({
        v: 1, actions: {}, approvalWaivedSurfaces: { 'session.spawn_new': ['api'] },
      }) },
    }, { sessionSpawnNew,
      // Directory inspection crosses the target Machine boundary; keep the
      // full Action admission beneath it real.
      sessionSpawnNewDirectoryApprovalPreflight: async () => ({ type: 'not_required' as const }),
    }).executor;
    registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      machineId: target.machineId,
      currentServerId: binding.serverIdentityId,
      resolveAccountId: async () => principal.accountId,
      resolveInstallationId: () => 'machine-installation-1',
      verifyExecutionAuthorization: async () => true,
      resolveTarget: async () => target,
      resolveEncryption: async () => ({ serverIdentityId: binding.serverIdentityId, material: spawnMaterial }),
      executor,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
    });
    home.get('/v1/auth/api-tokens/self', async () => ({
      accountId: principal.accountId,
      accountEncryptionMode: 'e2ee',
      credentialId,
      parentTokenId: null,
      expiresAt: null,
      grant: createGrant,
      embedConfig: { v: 1, ui: { attachments: true }, newChat: { enabled: true },
        organization: createPlacement, style: null },
    }));
    home.get('/v1/machines', async () => []);
    home.post('/v1/auth/api-tokens/encryption-access', async () => ({
      v: 1, accountId: principal.accountId, tokenId: credentialId, encryptionAccess,
    }));
    home.post('/v1/actions/session.spawn_new', async (request, reply) => {
      const envelope = ExternalActionRequestEnvelopeV2Schema.parse(request.body);
      expect(envelope.sessionSpawnAdmission).toMatchObject({
        executionTarget: { serverId: binding.serverIdentityId, machineId: target.machineId },
        organizationPlacement: { folderId: 'leads', tagIds: ['inbound'] },
      });
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'home-authorized-session-spawn',
        binding: {
          serverIdentityId: binding.serverIdentityId,
          accountId: principal.accountId,
          principalId: principal.principalId,
          credentialId,
          grant: createGrant,
          machineId: target.machineId,
          custodianAccountId: principal.accountId,
          installationId: 'machine-installation-1',
          actionId: 'session.spawn_new',
          requestId: envelope.requestId,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          target,
          accountEncryptionMode: 'e2ee',
        },
      });
      const raw = await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!({
        actionId: 'session.spawn_new', envelope, principal: spawnPrincipal,
        placement: { machineId: target.machineId, target }, executionAuthorization: authorization,
      }, { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal });
      const dispatched = parseExternalActionDaemonDispatchResult(raw);
      if (!dispatched || dispatched.kind !== 'response') throw new Error('Expected daemon response');
      return dispatched.prepared.response;
    });
    const endpoint = await home.listen({ host: '127.0.0.1', port: 0 });
    const client = connect({ endpoint, token });
    try {
      const created = await client.embed.createSession({}, { requestId: 'embedded-create' });
      expect(created).toMatchObject({ id: 'embedded-created-session' });
      expect(sessionSpawnNew).toHaveBeenCalledWith(expect.objectContaining({
        organizationPlacement: { folderId: 'leads', tagIds: ['inbound'] },
        admittedInput: expect.objectContaining({ organizationPlacement: { folderId: 'leads', tagIds: ['inbound'] } }),
      }));
    } finally {
      await client.close();
      await home.close();
    }
  });

  it.each([1, 2] as const)('refuses a V%s relay PAT request without authenticated invocation authority before contacting Home', async (version) => {
    const home = fastify();
    const homeUrl = 'http://unproven-relay-home.test';
    const restore = installAxiosFastifyAdapter({ app: home, origin: homeUrl });
    const receivedAuthorizations: Array<string | undefined> = [];
    home.post('/v1/teams/archive', async (request, reply) => {
      receivedAuthorizations.push(request.headers.authorization);
      return reply.code(403).send({ error: 'team_authentication_required' });
    });
    const executor = createCliActionExecutorHarness({
      token: 'qualified-daemon-bearer', sessionId: '', mode: 'plain', ctx: null,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({
        v: 1, actions: {}, approvalWaivedSurfaces: { 'teams.archive': ['api'] },
      }) },
    }, createAccountServerActionDeps({
      token: 'qualified-daemon-bearer', serverId: binding.serverIdentityId, serverHttpBaseUrl: homeUrl,
    })).executor;
    const handlers: RpcHandlerMap = new Map();
    registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      ...owner(), executor, machineId: target.machineId, resolveAccountId: async () => principal.accountId,
    });
    const input = { v: 1 as const, teamId: 'team-1' };
    const requestBinding = { ...binding, actionId: 'teams.archive', requestId: `unproven-relay-${version}` };
    const envelope = version === 1
      ? { v: 1 as const, requestId: requestBinding.requestId, target, input }
      : sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: requestBinding, material, input,
        randomBytes: (length) => new Uint8Array(length).fill(4) });
    try {
      await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!({
        actionId: requestBinding.actionId, envelope, principal,
        placement: { machineId: target.machineId, target },
      }, { signal: new AbortController().signal, authorization: ACTION_API_SERVER_ORIGIN });
      expect(receivedAuthorizations).toEqual([]);
    } finally {
      restore();
      await home.close();
    }
  });

  it.each([
    {
      name: 'qualified PAT behind an unqualified daemon succeeds',
      daemonBearer: 'daemon-unqualified',
      patSecret: 'A',
      qualifiedBearer: `hap_v1_${credentialId}_${'A'.repeat(43)}`,
      expected: { ok: true, result: expect.objectContaining({ id: 'team-1' }) },
    },
    {
      name: 'unqualified PAT behind a qualified daemon fails',
      daemonBearer: 'daemon-qualified',
      patSecret: 'B',
      qualifiedBearer: 'daemon-qualified',
      expected: {
        ok: false,
        errorCode: 'team_authentication_required',
        error: 'team_authentication_required',
      },
    },
  ])('RED: preserves credential-specific Team qualification when a $name', async ({
    daemonBearer,
    patSecret,
    qualifiedBearer,
    expected,
  }) => {
    const home = fastify();
    const ingress = fastify();
    const homeUrl = 'http://team-qualification-home.test';
    const restore = installAxiosFastifyAdapter({ app: home, origin: homeUrl });
    const patBearer = `hap_v1_${credentialId}_${patSecret.repeat(43)}`;
    const receivedAuthorizations: Array<string | undefined> = [];
    const receivedExecutionAuthorizations: Array<string | undefined> = [];
    const team = {
      id: 'team-1',
      name: 'Credential evidence',
      description: null,
      logo: null,
      archivedAt: null,
      recovery: null,
      policy: {
        v: 1,
        sessionCreationPolicy: 'private_default',
        externalSharingPolicy: 'allowed',
        defaultSessionHistoryAccess: 'from_membership',
        admissionMode: 'invite_only',
        authenticationPolicy: null,
      },
      viewerRole: 'owner',
      capabilities: NO_TEAM_CAPABILITIES_V1,
      admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
      counts: null,
    } as const;

    // Home HTTP is the only mocked process boundary. It intentionally does not
    // reproduce Team qualification internals: the stable accepted/denied result
    // depends solely on the bearer the real daemon adapter actually sends.
    home.post('/v1/actions/teams.policy.set/execution-authorization', async (request) => {
      const body = request.body as { envelope: Parameters<typeof executionAuthorization>[1] };
      return executionAuthorization(
        'teams.policy.set',
        body.envelope,
        request.headers.authorization === `Bearer ${qualifiedBearer}`
          ? 'qualified-invocation'
          : 'unqualified-invocation',
      );
    });
    home.post('/v1/teams/policy/set', async (request, reply) => {
      receivedAuthorizations.push(request.headers.authorization);
      receivedExecutionAuthorizations.push(
        request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] as string | undefined,
      );
      return request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'qualified-invocation'
        ? team
        : reply.code(403).send({ error: 'team_authentication_required' });
    });
    const createExecutor = (token: string) => createCliActionExecutorHarness({
      token,
      sessionId: '',
      mode: 'plain',
      ctx: null,
      actionsSettingsProvider: {
        getActionsSettings: () => normalizeActionsSettingsV1({
          v: 1,
          actions: {},
          approvalWaivedSurfaces: { 'teams.policy.set': ['api'] },
        }),
      },
    }, createAccountServerActionDeps({
      token,
      serverId: binding.serverIdentityId,
      serverHttpBaseUrl: homeUrl,
      serverIdentityId: binding.serverIdentityId,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      externalActionMachineInstallationId: 'machine-installation-1',
    })).executor;
    const executor = createExecutor(daemonBearer);
    registerDaemonExternalActionRoute(ingress, {
      ...owner(),
      executor,
      currentMachineId: target.machineId,
      mintExecutionAuthorization: async ({ actionId, envelope, machineId, pat, signal }) =>
        await mintExternalActionExecutionAuthorization({
          actionId,
          envelope,
          machineId,
          pat,
          serverHttpBaseUrl: homeUrl,
          ...(signal ? { signal } : {}),
        }),
      verifyPat: async (received) => {
        expect(received).toBe(patBearer);
        return { ...principal, ok: true, expiresAt: null };
      },
    });

    try {
      const response = await ingress.inject({
        method: 'POST',
        url: '/v1/actions/teams.policy.set',
        headers: { authorization: `Bearer ${patBearer}` },
        payload: {
          v: 1,
          requestId: `team-qualification-${patSecret}`,
          target,
          input: {
            v: 1,
            teamId: team.id,
            previousAuthenticationPolicy: {
              v: 1,
              mode: 'restricted',
              accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
            },
            authenticationPolicy: { v: 1, mode: 'inherit' },
          },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(receivedAuthorizations).toEqual([undefined]);
      expect(receivedExecutionAuthorizations).toEqual([
        qualifiedBearer === patBearer ? 'qualified-invocation' : 'unqualified-invocation',
      ]);
      expect(response.json().execution).toMatchObject(expected);
    } finally {
      restore();
      await ingress.close();
      await home.close();
    }
  });

  it('round trips SDK later-page awareness through daemon admission and the canonical Home list owner', async () => {
    const home = fastify();
    const ingress = fastify();
    const homeUrl = 'http://session-list-home.test';
    const restore = installAxiosFastifyAdapter({ app: home, origin: homeUrl, restoreSignedRequests: true });
    resetInMemoryAccountSettingsContextForTests();
    const sentinel = 'PRIVATE_LIST_RESULT_SENTINEL';
    const contentKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const listMaterial = { type: 'dataKey' as const, machineKey: contentKey, contentRoot: rootMaterial.contentRoot };
    const wrappingSecret = new Uint8Array(32).fill(7);
    const context = { serverIdentityId: binding.serverIdentityId, accountId: principal.accountId,
      tokenId: credentialId, contentPublicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(contentKey).publicKey),
      accountXWingPublicKey: encodeBase64(await deriveAccountXWingDraft11PublicKey(listMaterial.contentRoot), 'base64url') };
    const bearer = `hap_v1_${credentialId}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
    const token = formatAccountApiTokenCredentialV1({ bearer,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      serverIdentityId: context.serverIdentityId, accountId: context.accountId,
      contentPublicKey: context.contentPublicKey, accountXWingPublicKey: context.accountXWingPublicKey });
    const encryptionAccess = await wrapApiTokenEncryptionAccessV2({ context, wrappingSecret, contentRoot: listMaterial.contentRoot,
      contentPrivateKey: contentKey, randomBytes: tweetnacl.randomBytes });
    const currentness = createAccountEncryptionCurrentnessFixture({
      mode: 'e2ee', accountScopedWriteV2At: 1, pqEnrollmentAvailable: true,
    });
    const baseQuery = { v: 1 as const, storage: 'active' as const,
      includeInactive: false, scope: 'assigned_to_me' as const, attention: 'needs_my_attention' as const,
      includeAttention: true, audiences: { include: [{ kind: 'team' as const, teamId: 'team-1' }], exclude: [] }, tagIds: { include: ['tag-1'], exclude: [] },
      limit: 17 };
    const ordinaryInput = { view: 'awareness' as const, query: {
      ...baseQuery, cursor: 'cursor_v1_ordinary_private_later',
    } };
    const attentionInput = { view: 'awareness' as const, query: {
      ...baseQuery, attentionCursor: 'cursor_v1_attention_private_later',
    } };
    const page = { sessions: [{ ...createSessionRecordFixture({ id: 'session-private', encryptionMode: 'plain',
      metadata: JSON.stringify({ summary: { text: sentinel } }), active: false,
      pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 }),
      effectiveAccess: { v: 1 as const, level: 'owner' as const,
        sources: [{ kind: 'owner' as const }],
        capabilities: {
          readTranscript: true,
          submitAgentInput: true,
          editSessionRecords: true,
          approveRuntimePermissions: true,
          manageAccess: true,
          managePermissionDelegation: true,
          managePublicLink: true,
          archiveSession: true,
          renameSession: true,
          assignResponsibility: true,
          stopSession: true,
          deleteSession: true,
        } },
      viewer: { latestFailureSeq: null, readState: { state: 'not_started' as const },
        relevance: { relevant: true, reasons: ['owned_by_me' as const] },
        attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' as const },
        follow: { follows: false, notificationLevel: null },
        notification: { level: 'none' as const, source: 'none' as const } },
      responsibleAccountId: null,
      responsibleAccount: null }],
      nextCursor: 'cursor_v1_ordinary_next', hasNext: true,
      attentionNextCursor: 'cursor_v1_attention_next', attentionHasNext: true };
    let domainRequests = 0;
    let accountSettingsRequests = 0;
    let authorizedRequestId = '';
    const recordUnexpectedAccountSettingsRead = () => {
      accountSettingsRequests += 1;
      return { settings: null, settingsVersion: 0 };
    };
    home.get('/v1/account/settings', recordUnexpectedAccountSettingsRead);
    home.get('/v2/account/settings', recordUnexpectedAccountSettingsRead);
    home.post('/v2/sessions/query', async (request) => {
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('session-list-authorization');
      expect(verifyExternalActionMachineRequestV1({
        authorizationToken: 'session-list-authorization',
        effectActionId: 'session.list',
        target,
        installationId: 'machine-installation-1',
        requestId: authorizedRequestId,
        method: 'POST',
        path: '/v2/sessions/query',
        body: request.body,
        publicKey: installationIdentity.publicKey,
        signature: String(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ?? ''),
      })).toBe(true);
      expect([ordinaryInput.query, attentionInput.query]).toContainEqual(request.body);
      domainRequests += 1;
      return createCompactSessionListQueryResponseFixture(page);
    });
    home.post('/v2/sessions/read-batch', async request => {
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('session-list-authorization');
      expect(verifyExternalActionMachineRequestV1({
        authorizationToken: 'session-list-authorization', effectActionId: 'session.list', target,
        installationId: 'machine-installation-1', requestId: authorizedRequestId,
        method: 'POST', path: '/v2/sessions/read-batch', body: request.body,
        publicKey: installationIdentity.publicKey,
        signature: String(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ?? ''),
      })).toBe(true);
      return createSessionReadBatchResponseFixture({ request: request.body, sessions: page.sessions });
    });
    home.get('/v1/account/encryption/currentness', async (request) => {
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('session-list-authorization');
      expect(verifyExternalActionMachineRequestV1({
        authorizationToken: 'session-list-authorization',
        effectActionId: 'session.list',
        target,
        installationId: 'machine-installation-1',
        requestId: authorizedRequestId,
        method: 'GET',
        path: '/v1/account/encryption/currentness',
        publicKey: installationIdentity.publicKey,
        signature: String(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ?? ''),
      })).toBe(true);
      return currentness;
    });
    const createListExecutor = (serverIdentityId: string) => createCliActionExecutorFromCredentials({
      credentials: { token: 'runtime-list-token', encryption: null },
      serverId: 'home-profile-routing-id',
      serverIdentityId,
      serverApiUrl: homeUrl,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      externalActionMachineInstallationId: 'machine-installation-1',
      pluginActionExecutionOwner: 'current_process',
    });
    let activeExecutor = createListExecutor(binding.serverIdentityId);
    const executor = {
      execute: (...args: Parameters<typeof activeExecutor.execute>) => activeExecutor.execute(...args),
      prepare: (...args: Parameters<typeof activeExecutor.prepare>) => activeExecutor.prepare(...args),
    };
    const carrier: string[] = [];
    let fault: 'none' | 'tampered' | 'unsupported' = 'none';
    ingress.get('/v1/account/encryption/currentness', async () => currentness);
    ingress.addHook('preHandler', async (request, reply) => {
      if (!request.url.startsWith('/v1/actions/')) return;
      carrier.push(JSON.stringify(request.body));
      if (fault === 'unsupported') return reply.code(409).send({ error: 'encrypted_action_unsupported' });
    });
    ingress.addHook('onSend', async (request, _reply, payload) => {
      if (!request.url.startsWith('/v1/actions/')) return payload;
      carrier.push(String(payload));
      if (fault === 'tampered') {
        const envelope = JSON.parse(String(payload));
        envelope.requestId = 'wrong-request';
        return JSON.stringify(envelope);
      }
      return payload;
    });
    registerDaemonExternalActionRoute(ingress, { ...owner(), executor,
      currentServerId: 'home-profile-routing-id', currentServerHttpBaseUrl: homeUrl,
      resolvePatExecutor: () => executor, currentMachineId: target.machineId,
      mintExecutionAuthorization: async ({ actionId, envelope }) => {
        const authorization = executionAuthorization(actionId, envelope, 'session-list-authorization');
        authorizedRequestId = authorization.binding.requestId;
        return { ok: true, authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'e2ee' as const } } };
      },
      resolveEncryption: async () => projectedRoot(listMaterial),
      verifyPat: async (received) => {
        expect(received).toBe(bearer);
        return { ...principal, ok: true, expiresAt: null };
      },
      readEncryptionAccess: async () => ({ statusCode: 200,
        body: { v: 1, accountId: context.accountId, tokenId: credentialId, encryptionAccess } }),
    });
    const clients: ReturnType<typeof connect>[] = [];
    try {
      const endpoint = await ingress.listen({ host: '127.0.0.1', port: 0 });
      const encrypted = connect({ endpoint, token });
      clients.push(encrypted);
      const ordinaryResult = SessionAwarenessListResultV1Schema.parse(
        await encrypted.machine(target.machineId).actions.session.list(ordinaryInput),
      );
      const attentionResult = SessionAwarenessListResultV1Schema.parse(
        await encrypted.machine(target.machineId).actions.session.list(attentionInput),
      );
      for (const result of [ordinaryResult, attentionResult]) {
        expect(result).toMatchObject({ view: 'awareness', projectionVersion: 1,
          sessions: [{ sessionId: 'session-private', title: sentinel, encryption: 'plain' }],
          nextCursor: page.nextCursor, hasNext: true,
          attentionNextCursor: page.attentionNextCursor, attentionHasNext: true });
        expect(Object.keys(result).sort()).toEqual([
          'attentionHasNext', 'attentionNextCursor', 'hasNext', 'nextCursor',
          'projectionVersion', 'sessions', 'view',
        ]);
      }
      const privateCarrierSentinels = [
        sentinel,
        ordinaryInput.query.cursor,
        attentionInput.query.attentionCursor,
        page.nextCursor,
        page.attentionNextCursor,
        baseQuery.audiences.include[0].teamId,
        baseQuery.tagIds.include[0],
      ];
      for (const privateSentinel of privateCarrierSentinels) {
        expect(carrier.join('')).not.toContain(privateSentinel);
      }
      expect(domainRequests).toBe(2);
      expect(accountSettingsRequests).toBe(0);
      const raw = connect({ endpoint, token: bearer });
      clients.push(raw);
      await expect(raw.machine(target.machineId).actions.session.list(attentionInput)).rejects.toMatchObject({
        code: 'client_required', details: { requiredFact: 'api_token_encryption_access' },
      });
      expect(domainRequests).toBe(2);
      activeExecutor = createListExecutor('srv_different_cryptographic_home');
      await expect(encrypted.machine(target.machineId).actions.session.list(attentionInput)).rejects.toThrow();
      expect(domainRequests).toBe(2);
      activeExecutor = createListExecutor(binding.serverIdentityId);
      const diagnostics: string[] = [];
      for (const failure of ['tampered', 'unsupported'] as const) {
        carrier.length = 0;
        fault = failure;
        const error = await encrypted.machine(target.machineId).actions.session.list(attentionInput)
          .then(() => null, (caught: unknown) => caught);
        expect(error).toBeInstanceOf(Error);
        diagnostics.push(JSON.stringify({
          name: error instanceof Error ? error.name : 'unknown',
          message: error instanceof Error ? error.message : String(error),
          ...(error && typeof error === 'object' && 'code' in error
            ? { code: (error as { code?: unknown }).code }
            : {}),
        }));
        const requests = carrier.filter((body) => JSON.parse(body).target);
        expect(requests).toHaveLength(1);
        expect(JSON.parse(requests[0]!)).toMatchObject({ v: 2 });
        for (const privateSentinel of privateCarrierSentinels) {
          expect(`${carrier.join('')}\n${diagnostics.join('\n')}`).not.toContain(privateSentinel);
        }
      }
      expect(domainRequests).toBe(3);
      expect(accountSettingsRequests).toBe(0);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      restore();
      vi.unstubAllEnvs();
      resetInMemoryAccountSettingsContextForTests();
      await ingress.close();
      await home.close();
    }
  });

  it.each(['http', 'rpc'] as const)('protects Pool conflicts through %s and the bound Account HTTP adapter', async (origin) => {
    const home = fastify();
    const ingress = fastify();
    const serverHttpBaseUrl = 'http://pool-home.test';
    const accountToken = `fixture.${Buffer.from(JSON.stringify({ sub: principal.accountId })).toString('base64url')}.signature`;
    const restore = installAxiosFastifyAdapter({ app: home, origin: serverHttpBaseUrl });
    const poolId = '99d55938-f860-4af8-8023-01fecec86f35';
    const sentinel = 'PRIVATE_POOL_CONFLICT_SENTINEL';
    const nameBinding = { entity: 'machine_pool', field: 'name', id: poolId } as const;
    const update = {
      poolId, expectedRevision: 1, members: [],
      name: sealPrivateLabelV1({ mode: 'plain', binding: nameBinding, value: 'Requested private name' }),
    } satisfies MachinePoolUpdateInputV1;
    const conflict = {
      code: 'pool_changed',
      current: {
        pool: {
          id: poolId,
          name: { kind: 'available', label: projectPrivateLabelForRecipientV1({
            stored: sealPrivateLabelV1({ mode: 'plain', binding: nameBinding, value: sentinel }),
            recipientAccountId: principal.accountId,
          }) },
          description: null, revision: 2, createdAt: 1, updatedAt: 2, members: [],
        },
        availability: { state: 'known', connectedCount: 0, enabledCount: 0 },
      },
    } satisfies MachinePoolErrorV1;
    let domainRequests = 0;
    // Home HTTP is the system boundary; the transport codec, Action policy and family adapter are real.
    home.get(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, async (request) => {
      expect(request.headers.authorization).toBe(`Bearer ${accountToken}`);
      return { v: 1, rows: [] };
    });
    home.post('/v1/machines/pools/update', async (request, reply) => {
      domainRequests += 1;
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1]).toBe('v1');
      const frame = decodeExternalActionHttpBodyV1(request.body);
      expect(frame?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('pool-authorization');
      expect(typeof frame?.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toBe('string');
      expect(frame?.body).toEqual(update);
      return reply.code(409).send(conflict);
    });
    const host = { ...owner(), executor: createCliActionExecutorHarness({
      token: accountToken, serverHttpBaseUrl, sessionId: '', mode: 'plain', ctx: null,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }) },
    }, createAccountServerActionDeps({
      token: accountToken,
      serverId: binding.serverIdentityId,
      serverHttpBaseUrl,
      serverIdentityId: binding.serverIdentityId,
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      externalActionMachineInstallationId: 'machine-installation-1',
    })).executor };
    const poolBinding = { ...binding, actionId: 'machines.pools.update', requestId: 'pool-conflict' };
    const request = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: poolBinding, material, randomBytes: (length) => new Uint8Array(length).fill(4),
      input: update });
    const poolAuthorization = executionAuthorization(poolBinding.actionId, request, 'pool-authorization');
    try {
      const envelope = await runWithServerHttpBaseUrl('http://unrelated-home.test', async () => {
        if (origin === 'http') {
          registerDaemonExternalActionRoute(ingress, { ...host,
            resolvePatExecutor: () => host.executor, currentMachineId: target.machineId,
            mintExecutionAuthorization: async () => ({ ok: true, authorization: poolAuthorization }),
            verifyPat: async () => ({ ...principal, ok: true, expiresAt: null }) });
          const response = await ingress.inject({ method: 'POST', url: '/v1/actions/machines.pools.update', payload: request,
            headers: { authorization: `Bearer hap_v1_${credentialId}_${'A'.repeat(43)}` } });
          expect(response.statusCode).toBe(200);
          return response.json();
        }
        const handlers: RpcHandlerMap = new Map();
        registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
          ...host, machineId: target.machineId, resolveAccountId: async () => principal.accountId,
        });
        const handle = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!;
        const rejected = parseExternalActionDaemonDispatchResult(await handle({
          actionId: poolBinding.actionId, envelope: request, principal: { ...principal, accountId: 'bob' },
          placement: { machineId: target.machineId, target },
          executionAuthorization: poolAuthorization,
        }, { signal: new AbortController().signal, authorization: ACTION_API_SERVER_ORIGIN }));
        expect(rejected).toEqual({
          kind: 'invalid_request',
          errorCode: 'target_not_local',
          phase: 'target_requester_context',
          requestId: 'pool-conflict',
        });
        expect(domainRequests).toBe(0);
        const result = parseExternalActionDaemonDispatchResult(await handle({
          actionId: poolBinding.actionId, envelope: request, principal, placement: { machineId: target.machineId, target },
          executionAuthorization: poolAuthorization,
        }, { signal: new AbortController().signal, authorization: ACTION_API_SERVER_ORIGIN }));
        if (result?.kind !== 'response') throw new Error('Expected protected Pool response');
        return result.prepared.response;
      });
      expect(JSON.stringify(envelope)).not.toContain(sentinel);
      expect(JSON.stringify(envelope)).not.toContain('pool_changed');
      expect(openExternalActionResponseV2({ envelope, binding: poolBinding, request, material })).toMatchObject({
        ok: false, errorCode: 'pool_changed', details: conflict,
      });
      expect(domainRequests).toBe(1);
    } finally { restore(); await ingress.close(); await home.close(); }
  });

  it('admits the strict PAT-self metadata operation without passing credentials into Actions', async () => {
    const app = fastify();
    let reads = 0;
    registerDaemonExternalActionRoute(app, { ...owner(), currentMachineId: target.machineId,
      verifyPat: async () => ({ ...principal, ok: true, expiresAt: null }),
      readEncryptionAccess: async (token) => {
        expect(token).toBe(`hap_v1_${credentialId}_${'A'.repeat(43)}`);
        reads += 1;
        return { statusCode: 409, body: { error: 'api_token_encryption_stale' } };
      },
    });
    try {
      const headers = { authorization: `Bearer hap_v1_${credentialId}_${'A'.repeat(43)}` };
      const response = await app.inject({ method: 'POST', url: '/v1/auth/api-tokens/encryption-access', payload: {}, headers });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: 'api_token_encryption_stale' });
      expect(response.headers['cache-control']).toBe('no-store');
      expect((await app.inject({ method: 'POST', url: '/v1/auth/api-tokens/encryption-access', payload: { token: 'caller-selected' }, headers })).statusCode).toBe(400);
      expect(reads).toBe(1);
    } finally { await app.close(); }
  });

  it('opens and seals direct HTTP discovery through canonical Action admission', async () => {
    const app = fastify();
    registerDaemonExternalActionRoute(app, { ...owner(), currentMachineId: target.machineId,
      verifyPat: async () => ({ ...principal, ok: true, expiresAt: null }) });
    const request = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, material,
      input: { id: 'session.message.send' }, randomBytes: (length) => new Uint8Array(length).fill(2) });
    try {
      const response = await app.inject({ method: 'POST', url: '/v1/actions/action.spec.get', payload: request,
        headers: { authorization: `Bearer hap_v1_${credentialId}_${'A'.repeat(43)}` } });
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain('session.message.send');
      expect(openExternalActionResponseV2({ envelope: response.json(), binding, request, material }))
        .toMatchObject({ ok: true });
    } finally { await app.close(); }
  });

  it('uses the same sealed execution behind the reserved server-origin RPC', async () => {
    const handlers: RpcHandlerMap = new Map();
    registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      ...owner(), currentServerHttpBaseUrl: 'https://token.test', resolveEncryption: async () => projectedRoot(rootMaterial),
      machineId: target.machineId, resolveAccountId: async () => principal.accountId,
    });
    const request = sealExternalActionRequestV2({ writePolicy: currentWritePolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, material: rootMaterial,
      input: { id: 'session.message.send' }, randomBytes: (length) => new Uint8Array(length).fill(3) });
    const root = executionAuthorization(binding.actionId, request);
    const handle = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!;
    const dispatch = {
      actionId: binding.actionId,
      envelope: request,
      principal,
      placement: { machineId: target.machineId, target },
      executionAuthorization: { ...root, binding: { ...root.binding, accountEncryptionMode: 'e2ee' as const } },
    };
    const result = parseExternalActionDaemonDispatchResult(await handle(dispatch, {
      signal: new AbortController().signal, authorization: ACTION_API_SERVER_ORIGIN,
    }));
    expect(result?.kind).toBe('response');
    if (result?.kind !== 'response') throw new Error('Expected protected response');
    expect(result.prepared.body).not.toContain('session.message.send');
    expect(openExternalActionResponseV2({ envelope: result.prepared.response, binding, request, material: rootMaterial }))
      .toMatchObject({ ok: true });
    await expect(handle(dispatch)).resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });
});
