import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { answerOtherComputerSignIn, createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import axios from 'axios';
import nacl from 'tweetnacl';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { openExternalActionRequesterAccountContextV1, projectExternalActionRequesterInvocationContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { ManagedAcquireInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { dispatchOriginalAccountAction } from './externalActionExecutionAuthorization';
import { prepareSessionHandoffRequesterBootstrap } from '@/session/handoff/prepareSessionHandoffRequesterBootstrap';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

afterEach(() => vi.restoreAllMocks());

it.each(['dataKey', 'rotatedContent'] as const)('preserves Home PQ Session admission refusal before sending %s requester material', async type => {
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 1,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const machineKey = new Uint8Array(32).fill(41);
  const contentRoot = new Uint8Array(32).fill(42);
  const rotatedContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot));
  const encryption = type === 'dataKey'
    ? { type, machineKey, publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey, contentRoot }
    : { type, contentRoot, recoveryLocator: machineKey };
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'e2ee', version: 1,
      accountScopedWriteV2At: 1, rotatedContentKeyFingerprint,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
    if (path === '/v1/machines/foreign') return { status: 200, data: { machine: {
      id: 'foreign', installationId: 'foreign-installation', kind: 'persistent', active: true,
      revokedAt: null, replacedByMachineId: null, accessClass: 'full',
      access: { custodian: { accountId: 'custodian', displayName: 'Another person' }, role: 'use',
        resourceMode: 'plain', accessState: 'ready' },
    } } };
    throw new Error(`Unexpected preparation read: ${path}`);
  });
  const sent = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    expect(new URL(String(url)).pathname).toBe('/v1/actions/session.spawn_new/execution-authorization');
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
    expect(request).not.toHaveProperty('requesterAccountContext');
    return { status: 403, data: { error: 'invalid_request', code: 'pq_account_foreign_machine',
      requestId: request.envelope.requestId,
      failureCause: { phase: 'execution_authorization', errorClass: 'Error', httpStatus: null,
        errorCode: 'pq_account_foreign_machine' } } };
  });
  const result = await dispatchOriginalAccountAction({ actionId: 'session.spawn_new',
    input: SessionSpawnNewInputV2Schema.parse({ executionTarget: { serverId: 'srv_home', machineId: 'foreign' },
      directory: { kind: 'path', path: '/repo' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }),
    requestId: `pq-${type}`, target: { kind: 'machine', machineId: 'foreign' },
    credentials: { token, encryption }, serverHttpBaseUrl: 'https://home.example', serverIdentityId: 'srv_home' });
  expect(result).toMatchObject({ ok: false, errorCode: 'pq_account_foreign_machine', effectAttempted: false,
    error: "Start this Session from the Happier app, or on one of your own Machines. This Machine belongs to another person and can't open this Account's encrypted data.",
    failureCause: { phase: 'execution_authorization', errorClass: 'Error', httpStatus: null, errorCode: 'pq_account_foreign_machine' } });
  expect(result).toMatchObject({ requestId: `pq-${type}` });
  expect(sent).toHaveBeenCalledTimes(1);
});

it('projects rootless predecessor handoff custody without re-deciding Home PQ admission', async () => {
  const machineKey = new Uint8Array(32).fill(41);
  const encryption = { type: 'dataKey' as const, machineKey,
    publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey, contentRoot: new Uint8Array(32).fill(42) };
  const read = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Home already admitted this handoff'));
  const request = { kind: 'requester_session_handoff_preflight_bootstrap_v1' as const,
    input: { sessionId: 'session', sourceMachineId: 'source', targetMachineId: 'foreign',
      targetPath: '/repo', sourceSessionStorageMode: 'persisted' as const } };
  const prepared = await prepareSessionHandoffRequesterBootstrap({ credentials: { token: 'requester', encryption }, request });
  expect(prepared).toEqual({ ...request, requesterBootstrap: { v: 1, disposition: 'ordinary_requester',
    // The requester's own public seal key travels; none of their private keys do.
    credentials: { token: 'requester', accountXWingPublicKey: encodeBase64(await deriveAccountXWingDraft11PublicKey(encryption.contentRoot)) },
    accountKeyProof: { contentKey: expect.any(String) } } });
  expect(read).not.toHaveBeenCalled();
});

it.each([
  ['plain', 'preset'], ['e2ee', 'preset'], ['plain', 'hidden'], ['e2ee', 'hidden'], ['plain', 'offline'],
] as const)('dispatches %s Session spawn when the target is %s', async (mode, targetState) => {
  const presetBacked = targetState === 'preset';
  const keys = installationKeyPairFixture(new Uint8Array(32).fill(79));
  const controller = { machineId: 'hidden-controller', installationId: 'controller-installation' };
  const controllerAccess = { custodian: { accountId: 'company' }, installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url') };
  const acquisition = ManagedAcquireInputV1Schema.parse({ selection: { kind: 'preset', homeId: 'srv_home', id: 'team-preset', revision: 3 }, controller });
  const target = { kind: 'machine' as const, machineId: controller.machineId };
  const input = SessionSpawnNewInputV2Schema.parse({ executionTarget: { serverId: 'srv_home', machineId: target.machineId },
    directory: { kind: 'path', path: '/repo' }, ...(presetBacked ? { sessionPlacement: { kind: 'preset', homeId: 'srv_home', presetId: 'team-preset' } } : {}),
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
  const invocation = projectExternalActionRequesterInvocationContextV1({ actionCaller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
    sessionCreationDefaults: { context: { memberDefaults: {} }, authoredChoices: {},
      managedPresetAcquisition: acquisition, managedPresetControllerAccess: controllerAccess } });
  if (!invocation) throw new Error('Expected captured creation invocation');
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `header.${encode({ sub: 'member', tokenEpoch: 2,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`;
  const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(80) };
  const credentials = mode === 'plain' ? { token, encryption: null } : { token,
    encryption: { ...material, publicKey: nacl.box.keyPair.fromSecretKey(material.machineKey).publicKey } };
  const binding = { accountId: 'member', authentication: { kind: 'account' as const, tokenEpoch: 2 }, serverIdentityId: 'srv_home',
    actionId: 'session.spawn_new', requestId: 'preset-session', target };
  const requests: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    requests.push(path);
    if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
    if (path === '/v1/account/encryption/currentness' && mode === 'e2ee' && presetBacked) {
      return createAccountEncryptionCurrentnessRequestFixture(credentials)();
    }
    if (path === '/v2/account/settings' && mode === 'e2ee' && presetBacked) return { status: 200, data: { content: null, version: 0 } };
    if (path === `/v1/machines/${controller.machineId}`) {
      // Home uses the same exact read response for missing and inaccessible Machines.
      if (targetState === 'hidden') return { status: 404, data: { error: 'Machine not found' } };
      if (targetState === 'offline') return { status: 200, data: { machine: {
        id: controller.machineId, installationId: controller.installationId, kind: 'persistent', active: false,
        revokedAt: null, replacedByMachineId: null, accessClass: 'full',
        access: { custodian: { accountId: 'company', displayName: 'Company' }, role: 'use', resourceMode: mode, accessState: 'ready' },
      } } };
    }
    throw new Error(`Unexpected Machine inventory or routing read: ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    const otherComputerSignIn = answerOtherComputerSignIn(String(url), body, config);
    if (otherComputerSignIn) return otherComputerSignIn;
    const path = new URL(String(url)).pathname;
    requests.push(path);
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
    if (path.endsWith('/execution-authorization')) return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1,
      token: 'session-root', installationRecipient: installationRecipientAnswerFixture(keys, controller.installationId), binding: { ...binding, machineId: controller.machineId, installationId: controller.installationId,
        custodianAccountId: 'company', accountEncryptionMode: mode,
        ...(request.envelope.sessionSpawnAdmission?.managedPresetAcquisition
          ? { sessionPresetAcquisition: request.envelope.sessionSpawnAdmission.managedPresetAcquisition } : {}),
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        ...(request.envelope.v === 2 && request.envelope.machineRuntimeDemand ? { machineRuntimeDemand: request.envelope.machineRuntimeDemand } : {}) } }) };
    expect(path).toBe('/v1/actions/session.spawn_new');
    if (!request.executionAuthorization) throw new Error('Expected Home-admitted Session root');
    expect(request.executionAuthorization.binding).toMatchObject({ accountId: 'member', custodianAccountId: 'company',
      ...(presetBacked ? { sessionPresetAcquisition: acquisition } : {}) });
    if (targetState === 'offline') return { status: 200, data: { v: 1, actionId: binding.actionId, requestId: binding.requestId,
      execution: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
        details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine',
          machineId: controller.machineId } } } };
    expect(request.envelope.v).toBe(mode === 'e2ee' ? 2 : 1);
    const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
      purpose: { kind: 'external_action' }, machineId: controller.machineId, installationId: controller.installationId,
      serverIdentityId: 'srv_home', installationXWing: installationXWingFixture(keys.secretKey), includeInvocation: true });
    expect(opened).toMatchObject({ credentials: { token: createOtherComputerSignInToken('member', controller.machineId) }, invocation });
    const execution = { ok: true as const, result: { kind: 'approval_request_created', artifactId: 'session-review', actionId: 'session.spawn_new' } };
    if (request.envelope.v === 2) {
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        envelope: request.envelope, binding, material })?.input).toEqual(input);
      return { status: 200, data: prepareExternalActionResponseV2({ request: request.envelope, binding,
        material, executedMachineId: controller.machineId, randomBytes: nacl.randomBytes, execution }).response };
    }
    expect(request.envelope.input).toEqual(input);
    return { status: 200, data: { v: 1, actionId: 'session.spawn_new', requestId: binding.requestId, execution } };
  });
  const result = await dispatchOriginalAccountAction({ actionId: 'session.spawn_new', input, requestId: binding.requestId,
    target, credentials, serverHttpBaseUrl: 'https://home.example', serverIdentityId: 'srv_home', invocation });
  if (targetState === 'offline') {
    expect(result).toMatchObject({ ok: false, errorCode: 'machine_offline', effectAttempted: false,
      details: { machineId: controller.machineId, reason: 'machine_offline' } });
    expect(requests).toContain('/v1/actions/session.spawn_new/execution-authorization');
    expect(requests).toContain('/v1/actions/session.spawn_new');
    return;
  }
  if (targetState === 'hidden') {
    expect(result).toMatchObject({ ok: false, errorCode: 'access_denied', effectAttempted: false,
      failureCause: { phase: 'dispatch.machine_selection', errorCode: 'access_denied' } });
    if (result.ok) throw new Error('Expected Machine refusal');
    expect(result.details).toBeUndefined();
    expect(requests.some(path => path.endsWith('/execution-authorization'))).toBe(false);
    expect(requests).not.toContain('/v1/actions/session.spawn_new');
    return;
  }
  if (mode === 'e2ee') {
    // An Account that isn't upgraded yet has no scoped start, and its keys never go to another person's Machine.
    expect(result).toMatchObject({ ok: false, errorCode: 'pq_account_foreign_machine', effectAttempted: false,
      failureCause: { nativeErrorReason: 'account_upgrade_required' } });
    expect(requests).not.toContain('/v1/actions/session.spawn_new');
    return;
  }
  expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created',
    artifactId: 'session-review', actionId: 'session.spawn_new' } });
  expect(requests.filter(path => path.includes('/machines/') || path.includes('/pools/'))).toEqual([]);
});
