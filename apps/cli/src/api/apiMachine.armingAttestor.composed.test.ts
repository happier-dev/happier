import { afterEach, expect, it, vi } from 'vitest';
import { createInstalledProjectAgentLaunchFixture } from '@/daemon/testkit/installedProjectAgentLaunchFixture';
import { TEAM_CONTROLLER_ARMING_KEY_METHOD_V1, TeamControllerArmingKeyAttestationV1Schema, TeamControllerArmingScopeV1Schema,
  verifyControllerArmingKeyProofV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

afterEach(() => { vi.restoreAllMocks(); });

it('attests a guest’s arm with this installation’s key only for its own person and while the Machine is open', async () => {
  const homeId = 'srv_arming_home';
  // Only Home HTTP is substituted. The Machine client, its RPC admission, the
  // registered capability and the stored installation identity are production.
  const { f, machine, rpc } = await createInstalledProjectAgentLaunchFixture({ prepareProject: false, homeServerIdentityId: homeId,
    machineAccess: { custodianAccountId: 'owner', role: 'use' },
    readAdditionalHttpResponse: async (url, request) => new URL(url).pathname === '/v1/account/profile'
      && request?.headers?.Authorization === 'Bearer custodian-token' ? { status: 200, data: { id: 'owner' } } : undefined });
  const { installationId, publicKey } = f.installation;
  const scopeFor = (accountId: string) => TeamControllerArmingScopeV1Schema.parse({
    v: 1, homeId, accountId: 'requester', automationId: 'automation', templateVersion: 1,
    armingGrantId: '62f4b790-e312-4b1c-88a5-f04bcb3cce54', presetId: 'preset', resources: [],
    capability: 'restrictedEnrollmentAndFirstRun', delegate: { kind: 'teamController', accountId, machineId: 'machine', installationId } });
  const attest = async (scope: ReturnType<typeof scopeFor>) => await rpc.handleRequest({
    method: `machine:${RPC_METHODS.CAPABILITIES_INVOKE}`,
    params: { id: 'tool.systemTasks', method: TEAM_CONTROLLER_ARMING_KEY_METHOD_V1, params: scope },
    authorization: { kind: 'automation.controllerArmingKey.serverOrigin', scope },
  }, undefined, 'authenticated_home_socket');

  const own = scopeFor('owner');
  const response = await attest(own);
  expect(response).toMatchObject({ ok: true });
  const attestation = TeamControllerArmingKeyAttestationV1Schema.parse(Reflect.get(Object(response), 'result'));
  const { mlDsa65Pk: _derived, ...delegate } = attestation.scope.delegate;
  expect({ ...attestation.scope, delegate }).toEqual(own);
  const installation = { homeId, accountId: 'owner', machineId: 'machine', installationId, installationEd25519Pk: publicKey };
  expect(verifyControllerArmingKeyProofV1(attestation.scope, { installation, signature: attestation.installationSignature })).toBe(true);

  expect(await attest(scopeFor('another-person'))).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
  await machine.shutdown();
  expect(await attest(own)).toEqual({ ok: false, error: { code: RPC_ERROR_CODES.FORBIDDEN, message: 'Controller arming key unavailable' } });
});
