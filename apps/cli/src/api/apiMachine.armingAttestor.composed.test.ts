import { afterEach, expect, it, vi } from 'vitest';
import { createInstalledProjectAgentLaunchFixture } from '@/daemon/testkit/installedProjectAgentLaunchFixture';
import { TEAM_CONTROLLER_ARMING_KEY_METHOD_V1, TeamControllerArmingKeyAttestationV1Schema, TeamControllerArmingScopeV1Schema,
  verifyControllerArmingKeyProofV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { OWN_MACHINE_ACCOUNT_KEYS_MESSAGE } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

afterEach(() => { vi.restoreAllMocks(); });

const secret = new Uint8Array(32).fill(21);
const contentRoot = deriveAccountContentRootV2(secret);
const dataKey = { type: 'dataKey' as const, publicKey: new Uint8Array(32).fill(22), machineKey: new Uint8Array(32).fill(23) };

it.each([
  ['recovery key', { type: 'legacy' as const, secret }],
  ['data key and content root', { ...dataKey, contentRoot }],
  ['data key only', dataKey],
])('names an arm’s key with the Account’s content root, or asks to pair again: %s', async (_name, encryption) => {
  const homeId = 'srv_arming_home';
  // Only Home HTTP is substituted. The Machine client, its RPC admission, the
  // registered capability and the stored installation identity are production.
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption };
  const { f, machine, rpc } = await createInstalledProjectAgentLaunchFixture({ prepareProject: false, homeServerIdentityId: homeId,
    installedCredentials: credentials, ownAccountMachine: true, machineAccess: { custodianAccountId: 'owner', role: 'use' },
    readAdditionalHttpResponse: async (url, request) => new URL(url).pathname === '/v1/account/profile'
      && request?.headers?.Authorization === `Bearer ${credentials.token}` ? { status: 200, data: { id: 'owner' } } : undefined });
  const { installationId } = f.installation;
  const scopeFor = (accountId: string) => TeamControllerArmingScopeV1Schema.parse({
    v: 1, homeId, accountId, automationId: 'automation', templateVersion: 1,
    armingGrantId: '62f4b790-e312-4b1c-88a5-f04bcb3cce54', presetId: 'preset', resources: [],
    capability: 'restrictedEnrollmentAndFirstRun', delegate: { kind: 'teamController', accountId, machineId: 'machine', installationId } });
  const attest = async (scope: ReturnType<typeof scopeFor>) => await rpc.handleRequest({
    method: `machine:${RPC_METHODS.CAPABILITIES_INVOKE}`,
    params: { id: 'tool.systemTasks', method: TEAM_CONTROLLER_ARMING_KEY_METHOD_V1, params: scope },
    authorization: { kind: 'automation.controllerArmingKey.serverOrigin', scope },
  }, undefined, 'authenticated_home_socket');

  const own = scopeFor('owner');
  const response = await attest(own);
  if (encryption.type === 'dataKey' && !('contentRoot' in encryption)) {
    expect(response).toEqual({ ok: false, error: { code: PAIRING_CONTENT_RELINK_REQUIRED, message: OWN_MACHINE_ACCOUNT_KEYS_MESSAGE } });
    return;
  }
  expect(response).toMatchObject({ ok: true });
  const attestation = TeamControllerArmingKeyAttestationV1Schema.parse(Reflect.get(Object(response), 'result'));
  const { mlDsa65Pk: _derived, ...delegate } = attestation.scope.delegate;
  expect({ ...attestation.scope, delegate }).toEqual(own);
  expect(verifyControllerArmingKeyProofV1(attestation.scope, attestation.accountKeyProof, secret)).toBe(true);

  expect(await attest(scopeFor('another-person'))).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
  await machine.shutdown();
  expect(await attest(own)).toEqual({ ok: false, error: { code: RPC_ERROR_CODES.FORBIDDEN, message: 'Controller arming key unavailable' } });
});
