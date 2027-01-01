import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, projectExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createDiscussionParticipantLaunchSaltV1, discussionParticipantLaunchTagV1,
  projectDiscussionModelParticipantDisplayV1, projectDiscussionModelParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionAccountMaterialV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { projectSessionSpawnNewActionInputV2, SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import * as owner from './installedWorkflowActionAuthorization';

afterEach(() => vi.restoreAllMocks());

it('continues the admitted Session leaf with its exact child, requester and installed source proof', async () => {
  const keys = installationKeyPairFixture();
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
  const keys = installationKeyPairFixture();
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

it.each(['plain', 'e2ee', 'foreign receiver'] as const)('uses the committed Workflow invocation for one requester-owned Session start (%s)', async mode => {
  const keys = installationKeyPairFixture();
  const accountEncryptionMode = mode === 'e2ee' ? 'e2ee' : 'plain';
  const actionId = 'session.spawn_new';
  const requestId = 'run/launch/0';
  const target = { kind: 'machine' as const, machineId: 'receiver' };
  const token = mode === 'e2ee'
    ? `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 7,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`
    : createOtherComputerSignInToken('requester', 'lead');
  const context = {
    surface: 'agent' as const, authority: 'account_automation' as const,
    actionRequestId: requestId, executionRunWorkflowRunId: 'run',
    actionCaller: { kind: 'workflowRun' as const, runId: 'run', authorization: {
      principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const,
    } },
  };
  const launchInput = SessionSpawnNewInputV2Schema.parse({
    executionTarget: { serverId: 'selected-home', machineId: target.machineId },
    directory: { kind: 'path', path: '/work/repo' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    creationKey: requestId, observeSessionCommit: true,
  });
  const input = projectSessionSpawnNewActionInputV2(launchInput);
  const launch = projectDiscussionModelParticipantLaunchV1(launchInput);
  const salt = createDiscussionParticipantLaunchSaltV1();
  const { name: _name, ...publicSelection } = projectDiscussionModelParticipantDisplayV1(launch);
  const reservation = { launch, salt, reserved: { kind: 'sealed' as const,
    ...publicSelection, launch: 'sealed-reservation',
    tag: discussionParticipantLaunchTagV1(launch, salt) } };
  const sessionStartLeaf = { invocationId: 'live-launch-invocation' };
  const origin = { runId: 'run', requestId, sessionStartLeaf };
  const encryption = { type: 'legacy' as const, secret: new Uint8Array(32).fill(23) };
  const material = projectExternalActionAccountMaterialV2(encryption);
  const authentication = mode === 'e2ee'
    ? { kind: 'account' as const, tokenEpoch: 7 }
    : { kind: 'terminal' as const, tokenEpoch: 0 };
  const encryptionBinding = { serverIdentityId: 'srv_home', accountId: 'requester', authentication, actionId, requestId, target };
  const receipt = SessionSpawnNewActionResultV1Schema.parse({ type: 'pending', retryWithSameCreationKey: true,
    outcome: 'accepted', sessionId: 'new-session',
    operation: { serverId: 'selected-home', machineId: target.machineId, operationId: 'start-operation' },
  });
  const execution = { ok: true, result: receipt };
  const refused = { error: 'invalid_request', code: 'target_unavailable', requestId };
  vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: mode === 'e2ee'
    ? createLegacyAccountEncryptionCurrentnessFixture({ secret: encryption.secret })
    : createPlainAccountEncryptionCurrentnessFixture() });

  let minted: { request: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>;
    authorization: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> } | undefined;
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url, raw, config) => {
    expect(config?.headers).toMatchObject({
      Authorization: `Bearer ${token}`, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation',
    });
    if (new URL(String(url)).pathname === `/v1/actions/${actionId}/execution-authorization`) {
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
      expect(request).toMatchObject({ machineId: 'lead', envelope: { requestId, target }, workflowActionOrigin: origin });
      const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(request.envelope);
      expect(verifyMachineInstallationProof({ publicKey: keys.publicKey, proof: request.installationProof!, payload: {
        version: 1, machineId: 'lead', installationId: 'lead-installation', accountId: 'requester',
        externalActionOrigin: { homeId: 'srv_home', actionId, requestId, origin, requestEnvelopeDigest },
      } })).toBe(true);
      if (mode === 'foreign receiver') return { status: 409, data: refused };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof', binding: {
        ...encryptionBinding, custodianAccountId: 'requester', accountEncryptionMode, machineId: target.machineId,
        installationId: 'receiver-installation', workflowActionOrigin: origin, requestEnvelopeDigest,
        workflowSessionStartAdmission: { publisherMachineId: 'lead', requesterOwnsPublisher: mode === 'e2ee' },
        ...(request.envelope.v === 2 ? { machineRuntimeDemand: request.envelope.machineRuntimeDemand } : {}),
      } });
      minted = { request, authorization };
      return { status: 200, data: authorization };
    }
    if (!minted) throw new Error('Expected the Home-admitted start');
    const { request, authorization } = minted;
    expect(raw).toEqual({ v: 1, machineId: target.machineId, envelope: request.envelope,
      executionAuthorization: authorization });
    if (mode !== 'e2ee') {
      expect(request.envelope).toMatchObject({ v: 1, input });
      return { status: 200, data: projectExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId, execution }) };
    }
    expect(request.envelope).not.toHaveProperty('input');
    expect(request.envelope).not.toHaveProperty('reservedDiscussionParticipantLaunch');
    expect(request.envelope.v).toBe(2);
    if (request.envelope.v !== 2) throw new Error('Expected an encrypted start');
    expect(openExternalActionRequestV2({ envelope: request.envelope, binding: encryptionBinding, material,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })).toMatchObject({ input, reservedDiscussionParticipantLaunch: reservation });
    return { status: 200, data: prepareExternalActionResponseV2({ request: request.envelope, material,
      randomBytes: nacl.randomBytes, binding: encryptionBinding, executedMachineId: target.machineId, execution }).response };
  });

  const result = await owner.dispatchInstalledWorkflowSessionStart({
    credentials: { token, encryption: mode === 'e2ee' ? encryption : null },
    context: { ...context, ...(mode === 'e2ee' ? { reservedDiscussionParticipantLaunch: reservation } : {}) },
    input, target, sessionStartLeaf,
    machineId: 'lead', installationId: 'lead-installation', privateKey: keys.secretKey,
    serverId: 'selected-home', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.test',
  });
  // The HTTP client projects transport exceptions; surface any failed fixture assertion first.
  await Promise.all(post.mock.results.map(({ value }) => value));
  if (mode === 'foreign receiver') {
    expect(result).toMatchObject({ ok: false, errorCode: refused.code, requestId });
    expect(post).toHaveBeenCalledTimes(1);
  } else {
    expect(result).toEqual(execution);
  }
});
