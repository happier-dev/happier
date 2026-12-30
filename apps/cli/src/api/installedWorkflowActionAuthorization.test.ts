import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import * as owner from './installedWorkflowActionAuthorization';

afterEach(() => vi.restoreAllMocks());

it('continues the admitted Session leaf with its exact child, requester and installed source proof', async () => {
  const keys = nacl.sign.keyPair();
  const caller = { kind: 'session' as const, sessionId: 'leaf-session', starterDepth: 2, turnDepth: 3 };
  const attribution = { requestRef: 'original-input', requester: { serverId: 'home', accountId: 'requester' },
    persona: { serverId: 'home', sessionId: 'origin-session' }, origin: null };
  const sessionLeaf = { accountId: 'bob', runId: 'run', invocationId: 'leaf-invocation', sessionId: caller.sessionId,
    authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const },
    actionRequestAttributionV1: attribution };
  const context = { surface: 'agent' as const, authority: 'account_automation' as const,
    actionCaller: caller, actionRequestId: 'fresh-child', executionRunWorkflowRunId: 'run', workspaceWrites: 'deny' as const };
  const target = { kind: 'machine' as const, machineId: 'publisher' };
  const actionId = 'workflow.definition.create';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 7,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', version: 1,
    updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null } });
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
    if (String(url).endsWith('/verify')) return { status: 200, data: { ok: true } };
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
    expect(request.workflowActionOrigin).toEqual({ runId: 'run', requestId: 'fresh-child', sessionLeaf: {
      invocationId: 'leaf-invocation', caller, authorization: sessionLeaf.authorization,
      workspaceWrites: 'deny', actionRequestAttributionV1: attribution } });
    expect(request.envelope).toMatchObject({ v: 1, input: { definition: 'child-input' } });
    expect(verifyMachineInstallationProof({ publicKey: keys.publicKey, proof: request.installationProof!, payload: {
      version: 1, machineId: 'publisher', installationId: 'installed', accountId: 'bob', externalActionOrigin: {
        homeId: 'srv_home', actionId, requestId: 'fresh-child', origin: request.workflowActionOrigin!,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } } })).toBe(true);
    return { status: 200, data: { v: 1, token: 'home-proof', binding: { accountId: 'bob', custodianAccountId: 'bob',
      authentication: { kind: 'account', tokenEpoch: 7 }, accountEncryptionMode: 'plain', serverIdentityId: 'srv_home',
      machineId: 'publisher', installationId: 'installed', actionId, requestId: 'fresh-child', target,
      workflowActionOrigin: request.workflowActionOrigin,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } } };
  });
  const input = { credentials: { token, encryption: null }, context, sessionLeaf, actionId,
    input: { definition: 'child-input' }, target, machineId: 'publisher', serverId: 'home', serverIdentityId: 'srv_home',
    serverHttpBaseUrl: 'https://home.test', installationId: 'installed', privateKey: keys.secretKey };
  const prepared = await owner.prepareInstalledWorkflowActionAuthorizationResult(input);
  if (!prepared || 'ok' in prepared) throw new Error('Expected the installed Workflow authorization');
  expect(prepared.envelope).toMatchObject({ requestId: 'fresh-child', target, input: input.input });
  const result = prepared.authorization;
  expect(result).toMatchObject({ binding: { workflowActionOrigin: { sessionLeaf: { caller, actionRequestAttributionV1: attribution } } } });
  expect(get).toHaveBeenCalledTimes(1);
  for (const sessionLeaf of [{ ...input.sessionLeaf, sessionId: 'wrong-session' },
    { ...input.sessionLeaf, runId: 'unadmitted-run' }, { ...input.sessionLeaf, accountId: 'foreign-account' }]) {
    expect(await owner.prepareInstalledWorkflowActionAuthorizationResult({ ...input, sessionLeaf })).toBeNull();
  }
  expect(get).toHaveBeenCalledTimes(1);
  // Refusals settle before the existing Home boundary, without a second Run admission.
  expect(post.mock.calls.filter(([url]) => !String(url).endsWith('/verify'))).toHaveLength(1);
});

it.each([
  ['ended', 401, { error: 'invalid_token' }],
  ['valid', 200, { ok: true }],
] as const)('asks Home before each step of a setup that a token started, and begins none once it has ended (token %s)', async (state, status, data) => {
  const keys = nacl.sign.keyPair();
  const actionId = 'machines.setup.apply', runId = 'run', requestId = 'run/setup-1/0';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'person', tokenEpoch: 7 })).toString('base64url')}.signature`;
  const target = { kind: 'machine' as const, machineId: 'computer' };
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'token-root', binding: { serverIdentityId: 'srv_home', accountId: 'person',
    principalId: 'person', credentialId: 'token-1', grant: { ...API_TOKEN_FULL_GRANT_V1, approve: false, actions: { families: [], ids: [actionId] },
      targets: { sessions: [], machines: ['computer'] } }, custodianAccountId: 'person', machineId: 'computer', installationId: 'installed',
    actionId, requestId: 'root-request', requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain', target, admittedMachineRole: 'manage' } });
  const input = { homeId: 'srv_home', machineId: 'computer', targets: [
    { homeId: 'srv_home', machineId: 'computer', desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct', setup: {} }] }] };
  const asked: string[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    asked.push(path);
    return path === `/v1/actions/${actionId}/execution-authorization/verify` ? { status, data } : { status: 403, data: { error: 'forbidden' } };
  });
  const context = { surface: 'agent' as const, authority: 'account_automation' as const, actionRequestId: requestId, executionRunWorkflowRunId: runId,
    externalActionExecutionAuthorization: root, actionCaller: { kind: 'workflowRun' as const, runId, authorization: {
      principal: { kind: 'api' as const, accountId: 'person', principalId: 'person', credentialId: 'token-1' },
      admittedPermissionCeiling: 'default' as const, externalActionExecutionAuthorization: root } } };
  const result = await owner.dispatchInstalledWorkflowNativeSetupAction({ actionId, input, requestId, target, authority: 'account_automation',
    credentials: { token, encryption: null }, serverHttpBaseUrl: 'https://home.test', serverIdentityId: 'srv_home',
    installedWorkflow: { context, machineId: 'computer', installationId: 'installed', privateKey: keys.secretKey } });
  expect(asked[0]).toBe(`/v1/actions/${actionId}/execution-authorization/verify`);
  if (state === 'ended') {
    expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', details: { reason: 'credential_not_current' } });
    expect(asked).toHaveLength(1);
  } else expect(asked.slice(1)).toContain(`/v1/actions/${actionId}/execution-authorization`);
});
