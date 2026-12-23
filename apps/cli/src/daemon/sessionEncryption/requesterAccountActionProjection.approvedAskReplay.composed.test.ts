import fastify from 'fastify';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { encodeRequesterCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createRequesterHopAccount } from '@/testkit/auth/requesterHop';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { admitRequesterAccountActionContext } from './requesterAccountActionProjection';

// A person's Allow settles a stored Ask: replaying its root must admit the requester's custody without the
// requester's own device policy, which only the first invocation carries. Only Home HTTP and the installation
// files are boundaries; the admission is the real producer.
it.each([
  { replay: 'none', admits: false },
  { replay: 'another Ask', admits: false },
  { replay: 'this Ask', admits: true },
] as const)('a foreign requester\u2019s stored Ask root replays without a device policy (approved replay: $replay)', async ({ replay, admits }) =>
  await withConfiguredDaemonTestHome({ prefix: 'approved-ask-replay-' }, async () => {
    const app = fastify();
    const settingsReads: string[] = [];
    const endpoint = 'http://approved-ask-replay.test';
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    const channel = await createRequesterCurrentnessSocketHarness();
    const homeId = 'srv_approved_ask';
    const machineId = 'owners-machine';
    const accountId = 'guest';
    const encryption = { type: 'legacy' as const, secret: nacl.randomBytes(32) };
    const credentials = createRequesterHopAccount({ accountId, encryption }).credentials;
    registerAccountHomeHttp(app, { accountId, serverId: homeId, settings: {}, encryptionMode: 'e2ee' });
    app.addHook('preSerialization', async (request, _reply, payload) => {
      if (request.url === '/v2/account/settings') {
        settingsReads.push(request.url);
        return { content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
          material: encryption, payload: {}, randomBytes: nacl.randomBytes }) }, version: 1 };
      }
      if (request.url.split('?')[0] === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
        return { ...AccountEncryptionCurrentnessResponseSchema.parse(payload), settingsVersion: 1 };
      }
      return payload;
    });
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource));
      const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
      return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    });
    const installation = await readOrCreateInstallationIdentity();
    const target = { kind: 'machine' as const, machineId };
    const actionId = 'machines.command.run';
    const requestId = 'ask-request';
    const authentication = { kind: 'account' as const, tokenEpoch: 1 };
    const transportMaterial = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
    const envelope = sealExternalActionRequestV2({ input: { command: 'printf replay' }, writePolicy: 'invocation',
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, material: transportMaterial, randomBytes: nacl.randomBytes,
      binding: { serverIdentityId: homeId, accountId, actionId, requestId, target, authentication } });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'ask-root', binding: {
      serverIdentityId: homeId, accountId, custodianAccountId: 'owner', authentication, accountEncryptionMode: 'e2ee',
      actionId, requestId, machineId, installationId: installation.installationId, target, admittedMachineRole: 'manage',
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
    app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId), async () => ({ ok: true }));
    const carried = sealExternalActionRequesterAccountContextV1({ authorization, purpose: { kind: 'external_action' },
      credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
      transportMaterial, installationPublicKey: Buffer.from(installation.publicKey, 'base64url'), randomBytes: nacl.randomBytes });
    let admitted: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> | undefined;
    try {
      const admit = () => runWithServerHttpBaseUrl(endpoint, () => admitRequesterAccountActionContext({
        authorization: carried, credentials, purpose: { kind: 'external_action' },
        ...(replay === 'none' ? {} : { approvedAskReplay: { actionId, requestId: replay === 'this Ask' ? requestId : 'another-ask' } }),
        serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: endpoint, isCurrent: async () => true }));
      if (!admits) {
        await expect(admit()).rejects.toMatchObject({ errorCode: 'requester_account_material_unavailable' });
        return;
      }
      admitted = await admit();
      expect(admitted).not.toBeNull();
      // The decision was the person's Allow: nothing of the requester's Settings is read or carried.
      expect(admitted?.accountSettingsContext).toBeNull();
      expect(settingsReads).toEqual([]);
    } finally {
      await admitted?.dispose();
      fetchBoundary.mockRestore();
      await channel.close();
      restore();
      await app.close();
    }
  }));
