import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import { beforeEach, afterAll, beforeAll, expect, it, vi } from 'vitest';

import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import {
  bindExternalActionExecutionAuthorizationHttpPathV1,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { USAGE_SOURCE_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/usage/usageSources';
import { USAGE_SOURCE_DISMISS_ACTION_ID as actionId } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';

import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { withAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { auth } from '../../../../server/sources/app/auth/auth';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { createEnrolledE2eeFixtureAccount } from '../../../../server/sources/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '../../../../server/sources/testkit/machineAccessGrant.testkit';
import { prepareCurrentE2eeAccountApiTokenLabel } from '../../../../server/sources/testkit/privateLabelFixture';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

let harness: LightSqliteHarness;
beforeAll(async () => {
  harness = await createLightSqliteHarness({
    tempDirPrefix: 'scoped-usage-source-restore-', initAuth: true, initEncrypt: true,
    env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' },
  });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('retains the encrypted scoped requester through Home issuance and refuses to restore using installed Account custody', async () => {
  const installed = await db.account.create({ data: { encryptionMode: 'plain' } });
  const requester = await createEnrolledE2eeFixtureAccount();
  const installation = installationKeyPairFixture();
  const installationId = randomUUID();
  const machine = await db.machine.create({ data: {
    id: randomUUID(), accountId: installed.id, installationId, installationPublicKey: new Uint8Array(installation.ed25519PublicKey), installationMlDsa65PublicKey: new Uint8Array(installation.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(new Uint8Array(installation.publicKey)),
    metadata: encodePlainMachineStoredContent({ host: 'installed', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/installed', happyHomeDir: '/home/installed/.happier' }),
    dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), active: true,
    operationProtocolCapabilitiesRevision: 1,
    operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
  } });
  expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
    actorAccountId: installed.id, machineId: machine.id, principal: { kind: 'account', accountId: requester.id }, level: 'view',
  }))).toMatchObject({ kind: 'saved' });
  const serverId = await getOrCreateServerIdentityId();
  const origin = 'http://usage-source-home.test';
  const tokenId = randomUUID();
  const pat = await auth.createApiToken({
    accountId: requester.id, tokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(requester.id, tokenId, 'Restore a Usage Source'),
    grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } },
  });
  const principal = await auth.verifyPat(pat.token);
  if (!principal.ok) throw new Error('Home did not verify the scoped token');
  const token = await auth.createToken(installed.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: { none: 'readiness' } });
  const credentials = { token, encryption: null };
  const target = { kind: 'machine', machineId: machine.id } as const;
  const binding = { serverIdentityId: serverId, accountId: requester.id, credentialId: tokenId, actionId, requestId: randomUUID(), target };
  const material = { type: 'dataKey', machineKey: nacl.randomBytes(32) } as const;
  const input = { serverId, machineId: machine.id, sourceId: 'native-source', dismissed: false };
  const envelope = sealExternalActionRequestV2({
    binding, material, writePolicy: 'invocation', randomBytes: nacl.randomBytes,
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
    input,
  });
  const paths: string[] = [];
  await withAuthenticatedTestApp(app => {
    app.addHook('onRequest', async request => { paths.push(request.url); });
    registerAccountEncryptionRoutes(app);
    registerExternalActionRoutes(app, { dispatch: async () => ({ kind: 'placement_error', code: 'target_unavailable' }) });
  }, async app => {
    const issued = await app.inject({
      method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
      headers: { authorization: `Bearer ${pat.token}` }, payload: { v: 1, machineId: machine.id, envelope },
    });
    if (issued.statusCode !== 200) throw new Error(`Home refused scoped Usage Sources authorization (${issued.statusCode})`);
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
    expect(authorization.binding).toMatchObject({ accountId: requester.id, credentialId: tokenId,
      custodianAccountId: installed.id, accountEncryptionMode: 'e2ee' });
    const restore = installAxiosFastifyAdapter({ app, origin });
    try {
      const { usageSourceAction } = createCliActionDeps({ token, credentials, sessionId: '', mode: 'plain', ctx: null,
        serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin,
        externalActionMachineRequestPrivateKey: installation.secretKey, externalActionMachineInstallationId: installationId });
      if (!usageSourceAction) throw new Error('Expected the installed CLI Sources port');
      const contexts: Array<{ accountId: string; accountEncryptionMode: string }> = [];
      const result = await executeExternalAction({
        receivingCustody: testAccountActionCustody,
        actionId, envelope, executionAuthorization: authorization, principal, currentMachineId: machine.id,
        currentAccountId: installed.id, currentServerId: serverId, currentInstallationId: installationId,
        currentServerHttpBaseUrl: origin, externalActionMachineRequestPrivateKey: installation.secretKey,
        verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
          privateKey: installation.secretKey, installationId, serverHttpBaseUrl: origin }),
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
        resolveEncryption: async () => ({ serverIdentityId: serverId, material, resolveAuthenticatedOwnAccountId: async () => installed.id }),
        executor: { execute: async (id, decodedInput, context) => {
          expect(id).toBe(actionId);
          expect(decodedInput).toEqual(input);
          const projection = context?.externalActionExecutionAuthorization?.requesterHttpProjection;
          if (projection) contexts.push({ accountId: projection.accountId, accountEncryptionMode: projection.accountEncryptionMode });
          if (!context) throw new Error('Expected the admitted requester context');
          const result = await usageSourceAction({ actionId, input: USAGE_SOURCE_ACTION_INPUT_SCHEMAS[actionId].parse(decodedInput) }, context);
          return 'ok' in result ? result : { ok: true, result };
        } },
      });
      expect(contexts).toEqual([{ accountId: requester.id, accountEncryptionMode: 'e2ee' }]);
      if (result.kind !== 'response' || result.response.v !== 2) throw new Error('Expected the sealed Sources Action result');
      const response = openExternalActionResponseV2({ envelope: result.response, binding, material, request: envelope });
      if (response?.ok !== false || response.errorCode !== 'credential_scope_denied') {
        throw new Error(`Unexpected Sources refusal (${response?.ok === false ? response.errorCode : 'no refusal'})`);
      }
      expect(paths.some(path => path.startsWith('/v1/kv'))).toBe(false);
    } finally { restore(); }
  }, { authentication: 'real' });
});
