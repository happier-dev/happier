import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import type { StoredCredentials } from '@/persistence';
import { CliAccountModeDowngradeUnverifiedError } from './client/accountModeAdmission';
import { createAccountServerActionDeps } from './accountServerActionDeps';
import { prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

const poolId = '99d55938-f860-4af8-8023-01fecec86f35';
const label = { content: { t: 'plain' as const, v: 'Private workers' }, recipientEnvelope: null };
const wire = { pool: { id: poolId, name: { kind: 'available' as const, label }, description: null,
  revision: 0, createdAt: 1, updatedAt: 1, members: [] },
  availability: { state: 'known' as const, connectedCount: 0, enabledCount: 0 } };

describe('Machine Pool recipient labels through Account HTTP Actions', () => {
  let app = fastify();
  let restore = () => {};
  let pools: (typeof wire)[];
  beforeEach(() => {
    app = fastify();
    pools = [wire];
    restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.post('/v1/machines/pools/get', async () => wire);
    app.post('/v1/machines/pools/list', async () => ({ pools }));
  });
  afterEach(async () => { restore(); await app.close(); });
  it('opens server wire projections before the shared Action validates and exposes the result', async () => {
    const executor = createActionExecutor(createAccountServerActionDeps({ token: 'bound-home-token',
      serverId: 'home', serverHttpBaseUrl: 'http://account.test' }));
    await expect(executor.execute('machines.pools.get', { poolId }, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: true, result: { pool: { id: poolId, name: 'Private workers' } } });
    await expect(executor.execute('machines.pools.list', {}, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: true, result: { pools: [{ pool: { name: 'Private workers' } }] } });
  });

  it.each([
    ['machines.pools.get', { poolId }],
    ['machines.pools.list', {}],
    ['machines.pools.create', { poolId, name: 'Workers', members: [] }],
    ['machines.pools.update', { poolId, expectedRevision: 0, name: 'Workers', members: [] }],
  ] as const)('preserves the downgrade refusal and recovery for %s', async (actionId, input) => {
    const credentials: StoredCredentials = { token: 'bound-home-token',
      encryption: { type: 'dataKey', publicKey: new Uint8Array(32).fill(1), machineKey: new Uint8Array(32).fill(2) } };
    const execute = (custody: StoredCredentials) => createActionExecutor(createAccountServerActionDeps({
      token: custody.token, credentials: custody, serverId: 'home', serverHttpBaseUrl: 'http://account.test',
    }));
    // The same Home response is readable after the person explicitly retains historical keys.
    await expect(execute({ ...credentials, accountE2eeCustody: 'historical' })
      .execute('machines.pools.get', { poolId }, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: true, result: { pool: { name: 'Private workers' } } });
    const refusal = new CliAccountModeDowngradeUnverifiedError();
    await expect(execute(credentials).execute(actionId, input, { surface: 'cli', bypassApprovals: true, runtimeAccountId: 'owner' }))
      .resolves.toMatchObject({ ok: false, errorCode: refusal.code, error: refusal.message,
        details: { canTryAgain: false, retryable: false },
        failureCause: { errorCode: refusal.code, phase: 'account.content.currentness' } });
  });

  it('preserves a signed requester’s empty inventory without using the installed Account’s label custody', async () => {
    const target = { kind: 'machine', machineId: 'worker' } as const;
    const proof = 'fixture-signed-execution';
    const endpoint = 'http://account.test';
    const home = 'srv_pool_home';
    const installationId = 'installed-worker';
    const keys = tweetnacl.sign.keyPair();
    const requests: Array<{ path: string; hasBearer: boolean; hasExecutionProof: boolean }> = [];
    app.addHook('preValidation', async request => {
      const frame = decodeExternalActionHttpBodyV1(request.body);
      requests.push({ path: request.url, hasBearer: request.headers.authorization !== undefined,
        hasExecutionProof: frame?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === proof });
    });
    const executor = createActionExecutor(createAccountServerActionDeps({
      token: 'installed-custodian', serverId: home, serverIdentityId: home, serverHttpBaseUrl: endpoint,
      externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: installationId,
    }));
    const list = (surface: 'api' | 'mcp') => executor.execute('machines.pools.list', {}, {
      surface, serverId: home, authority: 'account_automation', actionCaller: { kind: 'host' },
      externalActionTarget: target, externalActionExecutionAuthorization: { v: 1, token: proof, binding: {
        accountId: 'requester', custodianAccountId: 'custodian', principalId: 'requester', credentialId: 'requester-token',
        serverIdentityId: home, installationId, machineId: target.machineId, actionId: 'machines.pools.list',
        grant: API_TOKEN_FULL_GRANT_V1, requestId: 'pool-list', requestEnvelopeDigest: 'A'.repeat(43), target,
      } },
    });

    pools = [];
    const apiResult = await list('api');
    const mcpResult = await list('mcp');
    pools = [wire];
    const nonempty = await list('api');
    expect(requests).toEqual(Array(3).fill({ path: '/v1/machines/pools/list', hasBearer: false, hasExecutionProof: true }));
    expect.soft(apiResult, JSON.stringify(apiResult)).toMatchObject({ ok: true, result: { pools: [] } });
    expect.soft(mcpResult, JSON.stringify(mcpResult)).toMatchObject({ ok: true, result: { pools: [] } });
    expect(nonempty, JSON.stringify(nonempty)).toMatchObject({ ok: false, details: {
      authorizationRefusalReason: 'requester_account_custody_mismatch',
    } });
  });

  describe('for an API token on a computer', () => {
    const home = 'srv_pool_home';
    const installationId = 'installed-worker';
    const target = { kind: 'machine', machineId: 'worker' } as const;
    const execute = async (actionId: 'machines.pools.create' | 'machines.pools.list', input: object, withCustody = true) => {
      const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'fixture-signed-execution', binding: {
        accountId: 'requester', custodianAccountId: 'requester', principalId: 'requester',
        credentialId: '11111111-1111-4111-8111-111111111111', serverIdentityId: home, installationId,
        machineId: target.machineId, actionId, accountEncryptionMode: 'plain', grant: API_TOKEN_FULL_GRANT_V1,
        requestId: 'pool-write', requestEnvelopeDigest: 'A'.repeat(43), target,
      }, requesterHttpProjection: { accountId: 'requester', serverId: home, serverIdentityId: home,
        serverHttpBaseUrl: 'http://account.test', accountEncryptionMode: 'plain',
        isCurrent: async () => true, createRequestHeaders: async () => ({}) } };
      const custody = withCustody ? await prepareApiTokenDeploymentAccountProjection(authorization) : null;
      try {
        return await createActionExecutor({ actionAutomations: createEmptyActionAutomationPort('requester'), ...createAccountServerActionDeps({
          token: 'installed-custodian', serverId: home, serverIdentityId: home, serverHttpBaseUrl: 'http://account.test',
          externalActionMachineRequestPrivateKey: tweetnacl.sign.keyPair().secretKey,
          externalActionMachineInstallationId: installationId,
        }) }).execute(actionId, input, { surface: 'api', serverId: home, runtimeAccountId: 'requester',
          authority: 'account_automation', bypassApprovals: true,
          actionCaller: { kind: 'host' }, externalActionTarget: target, externalActionExecutionAuthorization: authorization });
      } finally {
        custody?.dispose();
      }
    };
    const create = { poolId, name: 'Private workers', members: [] };
    let created: number;
    let answer: unknown;
    beforeEach(() => {
      restore();
      restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test', restoreSignedRequests: true });
      created = 0;
      answer = wire;
      app.post(PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, async () => ({ contentEncryptionMode: 'plain', recipients: [] }));
      app.post('/v1/machines/pools/create', async () => { created += 1; return answer; });
    });

    it('answers a created group with the group, and lists it', async () => {
      const result = await execute('machines.pools.create', create);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { pool: { id: poolId, name: 'Private workers' } } });
      expect(created).toBe(1);
      await expect(execute('machines.pools.list', {})).resolves
        .toMatchObject({ ok: true, result: { pools: [{ pool: { name: 'Private workers' } }] } });
    });

    it('refuses before the Home creates anything when it could not open the answer', async () => {
      const prepared = { ...create, name: { content: { t: 'plain', v: 'Private workers' }, recipients: [] } };
      await expect(execute('machines.pools.create', prepared, false)).resolves
        .toMatchObject({ ok: false, effectAttempted: false });
      expect(created).toBe(0);
    });

    it('says the group may exist when its name cannot be read back', async () => {
      answer = { ...wire, pool: { ...wire.pool, name: { kind: 'unavailable' } } };
      const result = await execute('machines.pools.create', create);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'private_label_unavailable', effectAttempted: true });
      expect(created).toBe(1);
    });
  });
});
