import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createAccountServerActionDeps } from './accountServerActionDeps';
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
});
