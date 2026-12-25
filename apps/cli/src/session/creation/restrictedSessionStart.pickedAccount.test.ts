import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

const transport = vi.hoisted(() => ({ call: vi.fn() }));
// The authenticated Machine RPC transport is the genuine network boundary.
vi.mock('@/session/transport/rpc/machineRpc', () => ({ callExactMachineRpc: transport.call }));

import { ensureLocalMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { prepareRestrictedSessionStart } from './restrictedSessionStart';

afterEach(() => vi.restoreAllMocks());

it('prepares a start on another person\'s Machine with the pool\'s current account and its model from this computer', async () => {
  const serverHttpBaseUrl = 'https://requester-picked-account.test';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`, encryption: null };
  await ensureLocalMachineId({ accountId: 'requester', initialMachineId: 'own-machine', forceNew: true });
  const { machineId: ownMachineId } = await ensureLocalMachineId({ accountId: 'requester' });
  const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
  const agentTargetKey = 'agent:happier.agent.claude/claude';
  const ref = { source: 'connected_account' as const, purpose: { consumer: { pluginId: 'happier.provider.gateway', localId: 'gateway' }, purpose: 'inference' },
    endpointTemplateId: 'default', agentTargetKey, modelId: 'muse-1' };
  vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(serverHttpBaseUrl);
    expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
    if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (url.pathname === '/v4/connect/qualified/group') return { status: 200, data: { group: { v: 1, ref: { service, groupId: 'pool' },
      incarnation: 'csgi_0123456789ABCDEFGHJKMNPQRS', displayName: 'Pool', policy: {}, activeConnectedAccountId: 'second', generation: 1,
      runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1, members: [] } } };
    if (url.pathname === '/v4/connect/qualified/accounts') return { status: 200, data: { accounts: [{
      ref: { service, accountId: 'second' }, status: 'connected', authenticationModeId: 'api-key', configurationReady: true, configurationRevision: null,
      kind: 'token', scopes: [], revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS' }] } };
    throw new Error(`Unexpected requester Home read: ${url.pathname}`);
  });
  transport.call.mockResolvedValue({ status: 'success', agentTargetKey, groups: [{ connectionId: 'connected-source:muse', providerName: 'Muse',
    connectionName: 'Muse', connectionRole: 'default', connectionDisplayNameMode: 'automatic', connectionRevision: 0, modelLoadAction: 'descriptor_absent',
    authorization: { authorized: true }, manualModelPolicy: 'allowed', supportsFreeformModelIds: true, suppressedConnectedServiceIds: [],
    connectedAccountTarget: { kind: 'account', account: { service, accountId: 'second' } }, rows: [{ ref, descriptor: { id: 'muse-1', name: 'Muse 1' },
      sources: { manual: false, static: false, probe: true }, confidence: 'probe', compatibility: { result: { status: 'experimental',
        reasons: ['compatibility_evidence_missing'], selectedProtocol: 'openai-responses', confirmationScope: { kind: 'model', modelId: 'muse-1' } },
        compatibilityFingerprint: 'compatibility:v1:worker', confirmed: false },
      endpointHealth: 'not_checked', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible' }] }] });

  const second = { v: 2, bindingsByServiceId: { 'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'second' } } };
  await expect(prepareRestrictedSessionStart({ credentials, serverHttpBaseUrl, serverIdentityId: 'requester-home', machineId: 'alice-machine', isCurrent: async () => true,
    spawnInput: { modelSelection: { v: 2, updatedAt: 1, ref }, connectedServices: { v: 2, bindingsByServiceId: {
      'happier.agent.muse/muse-account': { source: 'connected', selection: 'group', groupId: 'pool' } } } },
  })).resolves.toMatchObject({ ok: true, connectedServices: second,
    startValues: { connectedAccountModel: { descriptor: { id: 'muse-1' }, credentialKind: 'token' } } });
  expect(transport.call.mock.calls.map(([call]) => [call.method, call.serverUrl, call.machineId, call.request.connectedServices]))
    .toEqual([[RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, serverHttpBaseUrl, ownMachineId, second]]);
});
