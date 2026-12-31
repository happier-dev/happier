import axios from 'axios';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1,
  ConnectedAccountCatalogRowReadResponseV1Schema,
} from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import {
  QualifiedConnectedAccountGroupRefSchema,
  QualifiedConnectedAccountGroupV4Schema,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import {
  matchesTeamCredentialProviderApplicationV1,
  TeamCredentialProviderApplicationV1Schema,
} from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import {
  TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1,
  TeamCredentialResourceCatalogEntryV1Schema,
  TeamCredentialResourceDiscoverInputV1Schema,
  teamCredentialDisplayNamePrivateLabelBindingV1,
} from '@happier-dev/protocol/teams/credentials/resourceV1';

const transport = vi.hoisted(() => ({ call: vi.fn() }));
// The authenticated Machine RPC transport is the genuine network boundary.
vi.mock('@/session/transport/rpc/machineRpc', () => ({ callExactMachineRpc: transport.call }));

import { ensureLocalMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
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

describe('Restricted Session with the current shared Pool account', () => {
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  beforeAll(async () => {
    runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.provider.cliproxyapi'] } });
  });
  afterAll(async () => { await runtime?.dispose(); });

  it.each([
    { pick: 'explicit', machineId: 'colleague-machine', custodianAccountId: 'colleague', modelRequired: false },
    { pick: 'default', machineId: 'colleague-machine', custodianAccountId: 'colleague', modelRequired: false },
    { pick: 'explicit', machineId: 'own-restricted-machine', custodianAccountId: 'requester', modelRequired: false },
    { pick: 'default', machineId: 'own-restricted-machine', custodianAccountId: 'requester', modelRequired: false },
    { pick: 'explicit', machineId: 'colleague-machine', custodianAccountId: 'colleague', modelRequired: true },
  ] as const)('prepares the $pick Pool on $machineId (model required: $modelRequired)', async ({ pick, machineId, custodianAccountId, modelRequired }) => {
    const serverHttpBaseUrl = `https://shared-pool-${pick}-${machineId}.test`;
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`, encryption: null };
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: service.pluginId, localId: 'codex' } };
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const groupId = 'pool';
    const groupRef = { service, groupId };
    const teamCredential = { teamId: 'team-sharing-with-requester', resourceId: 'colleague-account' };
    const { teamId, resourceId } = teamCredential;
    const modelId = 'gpt-6-luna';
    const resourceRevision = 7;
    const application = TeamCredentialProviderApplicationV1Schema.parse({
      agentTargetKey,
      implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
      endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses',
    });
    const group = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: groupRef, incarnation: 'csgi_0123456789ABCDEFGHJKMNPQRS', displayName: 'Night Shift', policy: {},
      activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'borrowed', generation: 1,
      runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1,
      members: [
        { v: 1, connectedAccountId: 'own-account', state: {}, createdAt: 1, updatedAt: 1 },
        { v: 1, memberKey: 'borrowed', teamCredential, state: {}, createdAt: 1, updatedAt: 1 },
      ],
    });
    const groupDisplayName = group.displayName;
    if (groupDisplayName === null) throw new Error('Expected the group fixture to have a display name');
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
      id: resourceId, teamId, resourceRevision,
      displayName: projectPrivateLabelForRecipientV1({
        stored: sealPrivateLabelV1({ mode: 'plain', binding: teamCredentialDisplayNamePrivateLabelBindingV1(resourceId), value: 'Shared account' }),
        recipientAccountId: 'requester',
      }),
      readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
      directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
      sourcePresentation: { kind: 'connected_service', service },
      providerModels: (modelRequired ? [modelId, 'alternate-model'] : [modelId]).map(modelId => ({
        selection: { kind: 'team_credential_provider_model', ...teamCredential, expectedResourceRevision: resourceRevision,
          deliveryMode: 'brokered', agentTargetKey, modelId },
        descriptor: { id: modelId, name: 'Shared model' }, sourceRevision: 'shared-catalog-7', availability: 'available', application,
      })),
    });
    const purposeCatalog = ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 3,
      content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [{ purpose: { consumer: agentTarget.identity, purpose: 'primary' },
        target: { kind: 'group', service, groupId } }] } } } });
    const get = vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(serverHttpBaseUrl);
      expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
      if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ settingsVersion: 7 }) };
      if (url.pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) return { status: 200, data: purposeCatalog };
      if (url.pathname === '/v4/connect/qualified/group') {
        expect(parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, url.searchParams.get('group'))).toEqual(groupRef);
        return { status: 200, data: { group } };
      }
      throw new Error(`Unexpected requester Home read: ${url.pathname}`);
    });
    vi.spyOn(axios, 'request').mockImplementation(async ({ url, method, headers, data }) => {
      expect(url).toBe(`${serverHttpBaseUrl}${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`);
      expect(method).toBe('POST');
      expect(headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      const request = TeamCredentialResourceDiscoverInputV1Schema.parse(data);
      expect(request).toMatchObject({ teamIds: [teamId], resourceIds: [resourceId], executionMachineId: machineId });
      const applications = request.applications ?? (request.application ? [request.application] : []);
      expect(applications).toContainEqual(application);
      const applicationPages = applications.map(offered => ({
        resources: matchesTeamCredentialProviderApplicationV1(offered, application) ? [resource] : [], nextCursor: null,
      }));
      return { status: 200, data: { resources: applicationPages[0]?.resources ?? [], applicationPages, nextCursor: null, failures: [] } };
    });
    transport.call.mockClear();
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'group' as const, groupId },
    } };
    const result = await prepareRestrictedSessionStart({
      credentials, serverHttpBaseUrl, serverIdentityId: 'requester-home', machineId, custodianAccountId, isCurrent: async () => true,
      spawnInput: { agentTarget, ...(pick === 'explicit' ? { connectedServices } : {}) },
    });
    if (modelRequired) {
      expect(result).toMatchObject({ ok: false, errorCode: 'team_credential_model_selection_required', effectAttempted: false,
        error: expect.stringContaining(groupDisplayName), details: { poolName: groupDisplayName } });
    } else {
      expect(result).toMatchObject({ ok: true, modelSelection: { v: 2, ref: {
        source: 'team_resource', ...teamCredential, expectedResourceRevision: resourceRevision, deliveryMode: 'brokered', agentTargetKey, modelId,
      } } });
      expect(result.ok && result.connectedServices).toEqual({ v: 2, bindingsByServiceId: {} });
    }
    expect(get.mock.calls.some(([url]) => new URL(String(url)).pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`))
      .toBe(pick === 'default');
    expect(transport.call).not.toHaveBeenCalled();
  });
});
