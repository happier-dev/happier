import { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { createDeferred } from '@/dev/testkit';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { prepareSessionStartActionInvocationV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { projectSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import {
  AgentsBackendsListOutputSchema} from '@happier-dev/protocol/actions/agentBackendInventory';
import {
  buildBackendTargetKeyV2} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import {
  FeaturesResponseSchema,
} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { ServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { buildDynamicModelProbeCacheKey } from '@/sync/domains/models/dynamicModelProbeCacheKey';
import type { MachineContributionRegistryProjectionDescribeResult } from '@/sync/ops/machineContributionRegistryProjection';
import type { machineCapabilitiesInvoke as machineCapabilitiesInvokeFn } from '@/sync/ops/capabilities';
import { installVoiceToolActionImplCommonModuleMocks } from './voiceToolActionImplTestHelpers';
import { AcpBackendDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { applyAcpCatalogSnapshot, resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { resetProviderCatalogSnapshotsForTests } from '@/sync/store/settings/providerCatalogSnapshot';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
  ProviderConnectionsRowReadResponseV1Schema, sealProviderConnectionsContentV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { readAccountAgentProviderRequirements } from '@/providers/catalog/accountProviderDeclarations';
import { MMKV } from 'react-native-mmkv';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';

let catalogHomeId = '';
let accountHomes: Awaited<ReturnType<typeof serveAccountHomes>>;
let featureResponse: (() => Promise<Response>) | null = null;

type MachineContributionRegistryProjectionDescribeFn = typeof import('@/sync/ops/machineContributionRegistryProjection').machineContributionRegistryProjectionDescribe;

const machineCapabilitiesInvoke = vi.fn<typeof machineCapabilitiesInvokeFn>();
let machineCapabilitiesDetect: ((params: unknown) => Promise<unknown>) | null = null;
const describeProviderModelsMock = vi.fn();
const machineContributionRegistryProjectionDescribeMock = vi.fn<MachineContributionRegistryProjectionDescribeFn>(
  async () => ({ supported: false, reason: 'not-supported' }),
);

const defaultBackendEnablement = {
  [buildBackendTargetKeyV2({ kind: 'backend', backendId: 'gemini' })]: false,
  [buildBackendTargetKeyV2({ kind: 'backend', backendId: 'team-review', configuredBackendId: 'team-review' })]: false,
};

let catalogAccountSequence = 0;
let catalogAccountId: string;
const catalogSettingsScope = () => ({ serverId: catalogHomeId, accountId: catalogAccountId });

async function serveBackendEnablement(backendEnabledByTargetKey: Readonly<Record<string, boolean>>) {
  const { sync } = await import('@/sync/sync');
  const version = 2;
  accountHomes.replaceAccountSettings('catalog', { settings: { backendEnabledByTargetKey }, version });
  await sync.refreshAccountSettingsFromServer(version, catalogSettingsScope());
}

type ProvidersFeatureSnapshotMode = 'enabled' | 'disabled' | 'missing' | 'malformed' | 'unknown';

function primeProvidersFeatureSnapshot(mode: ProvidersFeatureSnapshotMode): void {
  resetServerFeaturesClientForTests();
  let snapshot: ServerFeaturesSnapshot;
  if (mode === 'malformed') {
    snapshot = { status: 'unsupported', reason: 'invalid_payload', cause: 'schema' };
  } else if (mode === 'unknown') {
    snapshot = { status: 'error', reason: 'network' };
  } else {
    snapshot = {
      status: 'ready',
      features: FeaturesResponseSchema.parse({
        features: mode === 'missing' ? {} : { providers: { enabled: mode === 'enabled' } },
        capabilities: {},
      }),
    };
  }
  primeServerFeaturesSnapshot({ serverId: catalogHomeId, snapshot });
}

function createProviderModelsProjection(freeformPolicy: Readonly<{
  manualModelPolicy?: 'allowed' | 'catalog-only';
  supportsFreeformModelIds?: boolean;
}> = {}) {
  return {
    status: 'success',
    agentTargetKey: 'agent:happier.agent.claude/claude',
    groups: [{
      connectionId: 'pc_work', providerName: 'Gateway', connectionName: 'Work',
      connectionRole: 'named', connectionDisplayNameMode: 'custom', connectionRevision: 1,
      authorization: { authorized: true },
      manualModelPolicy: freeformPolicy.manualModelPolicy ?? 'allowed',
      supportsFreeformModelIds: freeformPolicy.supportsFreeformModelIds ?? true,
      suppressedConnectedServiceIds: [], modelLoadAction: 'descriptor_absent',
      rows: [{
        ref: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: 'pc_work', modelId: 'provider-model' },
        descriptor: { id: 'provider-model', name: 'Provider model' },
        sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
        compatibility: { result: { status: 'experimental', selectedProtocol: 'openai-responses', reasons: ['compatibility_evidence_missing'], confirmationScope: { kind: 'model', modelId: 'provider-model' } }, compatibilityFingerprint: 'compatibility:v1:voice', confirmed: true },
        endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
      }],
    }],
  };
}

function admitProviderModels(freeformPolicy: Parameters<typeof createProviderModelsProjection>[0] = {}): void {
  // The exact Machine must publish its admitted Agent requirements. Account
  // browsing declarations no longer stand in for that external registry fact.
  machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
    supported: true,
    projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {
      claude: { id: 'claude', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
        providerRequirements: readAccountAgentProviderRequirements('agent:happier.agent.claude/claude', { kind: 'account' }) },
    } }),
  });
  describeProviderModelsMock.mockResolvedValue(createProviderModelsProjection(freeformPolicy));
}

installVoiceToolActionImplCommonModuleMocks();
vi.doUnmock('@/sync/domains/state/storage');

// Replace only Socket.IO's network acknowledgement. Scoped routing, Account
// mode/Machine-key admission, capability parsing and Provider Actions stay real.
vi.mock('socket.io-client', async (importOriginal) => (
  await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary((socket, serverUrl) => {
  configureConnectedServerSocketBoundary(socket);
  vi.spyOn(socket.io, '_packet').mockImplementation(() => {});
  vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
    if (event !== 'rpc-call') throw new Error(`Unexpected catalog socket acknowledgement: ${event}`);
    if (!serverUrl || new URL(serverUrl).origin !== 'https://voice-test.invalid') throw new Error('Unexpected catalog RPC Home');
    // Socket.IO's untyped SDK payload was authored by the real shared RPC codec.
    const request = payload as SocketRpcRequestPayload;
    const separator = request.method.indexOf(':');
    const machineId = request.method.slice(0, separator);
    const method = request.method.slice(separator + 1);
    let result: unknown;
    if (method === RPC_METHODS.CAPABILITIES_INVOKE) {
      const response = await machineCapabilitiesInvoke(machineId,
        request.params as Parameters<typeof machineCapabilitiesInvokeFn>[1], { serverId: catalogHomeId });
      result = response.supported ? response.response : { error: response.reason === 'not-supported' ? 'RPC_METHOD_NOT_FOUND' : 'test_transport_failure' };
    } else if (method === RPC_METHODS.CAPABILITIES_DETECT && machineCapabilitiesDetect) {
      result = await machineCapabilitiesDetect(request.params);
    } else if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
      const response = await machineContributionRegistryProjectionDescribeMock(machineId, { serverId: catalogHomeId });
      result = response.supported ? { protocolVersion: 1, projection: response.projection } : { error: 'RPC_METHOD_NOT_FOUND' };
    } else if (method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION) {
      result = await describeProviderModelsMock(request.params);
    } else {
      throw new Error(`Unexpected catalog RPC: ${method}`);
    }
    return { ok: true, result };
  });
});

// These owners reach the storage graph; initialize after the fixture installer
// has registered its options rather than selecting its default storage branch.
const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const {
  readDynamicModelProbeCache,
  writeDynamicModelProbeCacheSuccess,
  DYNAMIC_MODEL_PROBE_SUCCESS_TTL_MS,
  resetDynamicModelProbeCacheForTests,
} = await import('@/sync/domains/models/dynamicModelProbeCache');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');

describe('agent catalog voice tools', () => {
  beforeEach(async () => {
    catalogAccountId = `voice-catalog-account-${++catalogAccountSequence}`;
    featureResponse = null;
    machineCapabilitiesDetect = null;
    accountHomes = await serveAccountHomes({ homes: [{ key: 'catalog', serverUrl: 'https://voice-test.invalid', accountId: catalogAccountId, currentAccount: true, settings: { backendEnabledByTargetKey: defaultBackendEnablement } }],
      route: request => {
        if (request.path.startsWith('/v1/features') && featureResponse) return featureResponse();
        if (request.path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return Response.json(ProviderConnectionsRowReadResponseV1Schema.parse({
          status: 'present', revision: 1, content: sealProviderConnectionsContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, mode: 'plain', material: null,
            catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 }),
        }));
        if (request.path === '/v1/machines/read-batch' && request.method === 'POST') return createMachineReadBatchResponseFixture(request.body,
          id => createPlainMachineRowFixture({ id, accountId: catalogAccountId }));
        const machine = /^\/v1\/machines\/([^/]+)$/.exec(request.path);
        if (machine) return Response.json({ machine: createPlainMachineRowFixture({ id: decodeURIComponent(machine[1]), accountId: catalogAccountId }) });
        return undefined;
      } });
    catalogHomeId = accountHomes.homes.catalog.id;
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const { sync } = await import('@/sync/sync');
    await sync.refreshAccountSettingsFromServer(1, catalogSettingsScope());
    resetAcpCatalogSnapshotsForTests();
    resetProviderCatalogSnapshotsForTests();
    applyAcpCatalogSnapshot(catalogSettingsScope(), { status: 'ready', revision: 1, record: { v: 1, definitions: [AcpBackendDefinitionV1Schema.parse({
      id: 'team-review', name: 'team-review', title: 'Team review', description: 'Custom team review backend', launch: { kind: 'command' as const, command: 'kiro-cli', args: ['acp'] },
       createdAt: 1, updatedAt: 1,
    })] } }, true);
    clearDaemonMergedProjectionCacheForTests();
    primeProvidersFeatureSnapshot('enabled');
    machineCapabilitiesInvoke.mockReset();
    describeProviderModelsMock.mockReset();
    describeProviderModelsMock.mockImplementation(async (request: Readonly<{ agentTargetKey: string }>) => ({
      status: 'success', agentTargetKey: request.agentTargetKey, groups: [],
    }));
    machineContributionRegistryProjectionDescribeMock.mockReset();
    machineContributionRegistryProjectionDescribeMock.mockResolvedValue({ supported: false, reason: 'not-supported' });
    resetDynamicModelProbeCacheForTests();
  });

  afterEach(async () => {
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    await serverScopedRpcSocketPool.stopAll();
    await accountHomes?.dispose();
    vi.unstubAllGlobals();
  });

  it('honors requested 201-row backend and model projections without a host maximum', async () => {
    const definitions = Array.from({ length: 202 }, (_, i) => AcpBackendDefinitionV1Schema.parse({
      id: `team-${i}`, name: `team-${i}`, title: `Team ${i}`,
      launch: { kind: 'command', command: 'kiro-cli', args: ['acp'] }, createdAt: 1, updatedAt: 1,
    }));
    applyAcpCatalogSnapshot(catalogSettingsScope(), { status: 'ready', revision: 2, record: { v: 1, definitions } }, true);
    const { listAgentBackendsForVoiceTool, listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const backends = await listAgentBackendsForVoiceTool({ includeDisabled: true });
    expect(backends.items.length).toBeGreaterThanOrEqual(202);
    expect(await listAgentBackendsForVoiceTool({ includeDisabled: true, limit: 201 })).toHaveProperty('items.length', 201);
    expect(await listAgentBackendsForVoiceTool({ includeDisabled: true, limit: 2 })).toHaveProperty('items.length', 2);
    machineCapabilitiesInvoke.mockResolvedValue({ supported: true, response: { ok: true, result: {
      availableModels: Array.from({ length: 202 }, (_, i) => ({ id: `model-${i}`, name: `Model ${i}` })), supportsFreeform: false,
    } } });
    expect(await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' })).toHaveProperty('items.length', 203);
    expect(await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1', limit: 201 })).toHaveProperty('items.length', 201);
    expect(await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1', limit: 2 })).toHaveProperty('items.length', 2);
  });

  it('uses opened ACP destination rows for Agent Actions and refuses unavailable facts instead of listing an empty catalog', async () => {
    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');
    expect(await listAgentBackendsForVoiceTool({ includeDisabled: true })).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ backendId: 'team-review', label: 'Team review' }),
    ]) });
    applyAcpCatalogSnapshot(catalogSettingsScope(), { status: 'unavailable', reason: 'invalid-stored-content' }, true);
    await expect(listAgentBackendsForVoiceTool({ includeDisabled: true })).rejects.toMatchObject({ code: 'acp_catalog_unavailable' });
  });

  it('keeps the remembered Session start Agent when it is absent from ready Machine inventory', async () => {
    const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.grok', localId: 'grok' } } as const;
    rememberLastUsedBackendSelection(catalogSettingsScope(), { lastUsedBackendTarget: target, lastUsedAgent: 'grok' });
    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');
    const scope = { machineId: 'm1', serverId: catalogHomeId };
    const inventory = await listAgentBackendsForVoiceTool(scope);
    expect(inventory).not.toHaveProperty('defaultTargetKey');

    const start = await listAgentBackendsForVoiceTool({ ...scope, catalogOnly: true });
    expect(start.defaultTargetKey).toBe(buildBackendTargetKeyV2(target));
    expect(start.items.find(item => item.targetKey === start.defaultTargetKey)?.agentTarget).toEqual(target);
  });

  it('returns the remembered eligible Agent when the catalog is limited to one choice', async () => {
    const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');
    const scope = { machineId: 'm1', serverId: catalogHomeId, catalogOnly: true } as const;
    const catalog = await listAgentBackendsForVoiceTool(scope);
    const remembered = catalog.items.find((item, index) => index > 0 && item.enabled && item.agentTarget);
    expect(remembered?.agentTarget).toBeDefined();
    if (!remembered?.agentTarget) throw new Error('Expected more than one eligible Agent');
    rememberLastUsedBackendSelection(catalogSettingsScope(), { lastUsedBackendTarget: remembered.agentTarget });

    const limited = await listAgentBackendsForVoiceTool({ ...scope, limit: 1 });
    expect(limited.defaultTargetKey).toBe(remembered.targetKey);
    expect(limited.items.map(item => item.targetKey)).toEqual([remembered.targetKey]);
  });

  it('resolves the remembered Session start Agent on an online Machine without waiting for readiness', async () => {
    await serveBackendEnablement({ ...defaultBackendEnablement, 'agent:acme.review/review-bot': true });
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { createMachineFixture } = await import('@/dev/testkit');
    storage.getState().applyMachines([createMachineFixture({ id: 'm1', active: true, activeAt: Date.now(), storageMode: 'plain' })], true,
      { sourceServerId: catalogHomeId, sourceAccountId: catalogAccountId });
    machineContributionRegistryProjectionDescribeMock.mockResolvedValue({ supported: true, projection: PluginProjectionV2Schema.parse({
      v: 2, generation: 1, agentsById: { 'plugin-review-bot': { id: 'plugin-review-bot', identity: { pluginId: 'acme.review', localId: 'review-bot' },
        title: 'Review Bot Plugin', settingsBackendId: 'plugin-review-bot', channel: 'plugin', isBuiltIn: false, providerOwnedEnvironmentKeys: [],
        capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } },
    }) });
    // The Machine describes its catalog; its readiness probe stays held.
    const readiness = createDeferred<unknown>();
    const detected = vi.fn();
    machineCapabilitiesDetect = params => { detected(params); return readiness.promise; };
    const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
    const target = { kind: 'agent', identity: { pluginId: 'acme.review', localId: 'review-bot' } } as const;
    rememberLastUsedBackendSelection(catalogSettingsScope(), { lastUsedBackendTarget: target, lastUsedAgent: 'plugin-review-bot' });
    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');
    const scope = { machineId: 'm1', serverId: catalogHomeId };
    const held = (promise: Promise<unknown>) => Promise.race([promise.then(() => 'settled'),
      new Promise(resolve => setTimeout(() => resolve('held'), 2_000))]);
    try {
      const start = listAgentBackendsForVoiceTool({ ...scope, sessionCreateOnly: true, catalogOnly: true });
      expect(await held(start)).toBe('settled');
      expect((await start).defaultTargetKey).toBe(buildBackendTargetKeyV2(target));
      // Neither does the Agent the person names aloud.
      const spoken = prepareSessionStartActionInvocationV1(async input => ({ input, defaults: { context: {}, authoredChoices: {} } } as never),
        { spokenAgentName: 'review bot', executionTarget: { serverId: catalogHomeId, machineId: 'm1' }, directory: { kind: 'managed' } },
        { surface: 'voice' }, { agentsBackendsList: args => listAgentBackendsForVoiceTool({ ...args, serverId: catalogHomeId }) });
      expect(await held(spoken)).toBe('settled');
      expect((await spoken).input.agentTarget).toEqual(target);
      // Control: the public inventory still waits for Machine readiness.
      expect(await held(listAgentBackendsForVoiceTool(scope))).toBe('held');
      expect(detected).toHaveBeenCalled();
    } finally {
      readiness.resolve({ protocolVersion: 1, results: {} });
    }
  });

  it('lists the Agents once their readiness is read, without waiting for their makers to name a newer version', async () => {
    await serveBackendEnablement({ ...defaultBackendEnablement, 'agent:acme.review/review-bot': true });
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { createMachineFixture } = await import('@/dev/testkit');
    storage.getState().applyMachines([createMachineFixture({ id: 'm1', active: true, activeAt: Date.now(), storageMode: 'plain' })], true,
      { sourceServerId: catalogHomeId, sourceAccountId: catalogAccountId });
    machineContributionRegistryProjectionDescribeMock.mockResolvedValue({ supported: true, projection: PluginProjectionV2Schema.parse({
      v: 2, generation: 1, agentsById: { 'plugin-review-bot': { id: 'plugin-review-bot', identity: { pluginId: 'acme.review', localId: 'review-bot' },
        title: 'Review Bot Plugin', settingsBackendId: 'plugin-review-bot', channel: 'plugin', isBuiltIn: false, providerOwnedEnvironmentKeys: [],
        capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } },
    }) });
    const vendorVersions = createDeferred<void>();
    const readinessRead: string[] = [];
    machineCapabilitiesDetect = async params => {
      const requests = (params as { requests?: { id: string; params?: { includeLatestVersion?: boolean } }[] }).requests ?? [];
      if (requests.some(request => request.params?.includeLatestVersion)) await vendorVersions.promise;
      else readinessRead.push(...requests.map(request => request.id));
      return { protocolVersion: 1, results: Object.fromEntries(requests.map(({ id }) => [id, { ok: true, checkedAt: Date.now(),
        data: id === 'tool.acpAgentInventory' ? { items: [] } : { agentId: id.slice(4), title: 'Review', installed: true, version: '1',
          update: { supported: false, command: null }, updateSupported: false, signIn: { status: 'signedIn', loginSupport: 'status_only' },
          platform: { supported: true }, install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [],
          isLoggedIn: true, authStatus: { state: 'logged_in', checkedAt: Date.now() } } }])) };
    };
    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');
    try {
      const listing = listAgentBackendsForVoiceTool({ machineId: 'm1', serverId: catalogHomeId });
      const settled = await Promise.race([listing, new Promise<null>(resolve => setTimeout(() => resolve(null), 2_000))]);
      expect(readinessRead).toContain('cli.plugin-review-bot');
      expect(settled?.items).toContainEqual(expect.objectContaining({ label: 'Review Bot Plugin', readiness: expect.any(String) }));
    } finally { vendorVersions.resolve(); }
  });

  it('publishes remembered native preference without asserting Machine readiness', async () => {
    const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    rememberLastUsedBackendSelection(catalogSettingsScope(), { lastUsedBackendTarget: target, lastUsedAgent: 'codex' });
    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');
    const result = await listAgentBackendsForVoiceTool({});
    expect(result.defaultTargetKey).toBe(buildBackendTargetKeyV2(target));
    expect(result.items.find(item => item.targetKey === result.defaultTargetKey)).not.toHaveProperty('readiness');
    expect(AgentsBackendsListOutputSchema.parse(result)).toEqual(result);
  });

  it('lists Provider models with exact connection identity through the neutral session projection', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: { ok: true, result: { availableModels: [{ id: 'native', name: 'Native' }], supportsFreeform: false } },
    });
    admitProviderModels();
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');

    const result: any = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });

    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ modelId: 'native', providerConnectionId: null }),
      expect.objectContaining({ modelId: 'provider-model', providerConnectionId: 'pc_work', providerName: 'Gateway · Work' }),
    ]));
    // The native probe refuses freeform ids, so this is the Provider side of the
    // two-sided policy alone deciding that an unlisted id is still a real model.
    expect(result.supportsFreeform).toBe(true);
  });

  it.each([
    ['the Provider refuses manual ids', { manualModelPolicy: 'catalog-only' as const }],
    ['the Agent refuses unverifiable ids', { supportsFreeformModelIds: false }],
  ])('keeps freeform closed when %s', async (_label, freeformPolicy) => {
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: { ok: true, result: { availableModels: [{ id: 'native', name: 'Native' }], supportsFreeform: false } },
    });
    admitProviderModels(freeformPolicy);
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');

    const result: any = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });

    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ modelId: 'provider-model', providerConnectionId: 'pc_work' }),
    ]));
    expect(result.supportsFreeform).toBe(false);
  });

  it.each([
    'disabled',
    'missing',
    'malformed',
    'unknown',
  ] as const)('returns a native-only model list without Provider work when the feature snapshot is %s', async (mode) => {
    primeProvidersFeatureSnapshot(mode);
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: { ok: true, result: { availableModels: [{ id: 'native', name: 'Native' }], supportsFreeform: false } },
    });
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');

    const result: any = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });

    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ modelId: 'native' }),
    ]));
    expect(result.items.some((item: any) => (
      item.providerConnectionId !== undefined && item.providerConnectionId !== null
    ))).toBe(false);
    expect(describeProviderModelsMock).not.toHaveBeenCalled();
  });

  it('does no Provider work while the feature decision is loading and fails closed on a network error', async () => {
    resetServerFeaturesClientForTests();
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: { ok: true, result: { availableModels: [{ id: 'native', name: 'Native' }], supportsFreeform: false } },
    });
    let rejectFeatureFetch: (reason?: unknown) => void = () => undefined;
    const featureFetch = new Promise<Response>((_resolve, reject) => {
      rejectFeatureFetch = reject;
    });
    const featureFetchStarted = createDeferred<void>();
    const fetchSpy = vi.fn(async () => {
      featureFetchStarted.resolve();
      return await featureFetch;
    });
    featureResponse = fetchSpy;
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');

    const resultPromise = listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });
    await featureFetchStarted.promise;
    expect(fetchSpy).toHaveBeenCalled();

    expect(describeProviderModelsMock).not.toHaveBeenCalled();

    rejectFeatureFetch(new Error('network unavailable'));
    const result: any = await resultPromise;
    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ modelId: 'native' }),
    ]));
    expect(result.items.some((item: any) => item.providerConnectionId != null)).toBe(false);
    expect(describeProviderModelsMock).not.toHaveBeenCalled();
  });

  it('does not retain Provider rows when a cached native probe is reused after the feature closes', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: { ok: true, result: { availableModels: [{ id: 'native', name: 'Native' }], supportsFreeform: false } },
    });
    admitProviderModels();
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');

    const enabledResult: any = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });
    expect(enabledResult.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ providerConnectionId: 'pc_work', modelId: 'provider-model' }),
    ]));

    primeProvidersFeatureSnapshot('disabled');
    machineCapabilitiesInvoke.mockClear();
    describeProviderModelsMock.mockClear();

    const disabledResult: any = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });

    expect(disabledResult.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ modelId: 'native' }),
    ]));
    expect(disabledResult.items.some((item: any) => (
      item.providerConnectionId !== undefined && item.providerConnectionId !== null
    ))).toBe(false);
    expect(machineCapabilitiesInvoke).not.toHaveBeenCalled();
    expect(describeProviderModelsMock).not.toHaveBeenCalled();
  });

  it('uses daemon merged projection titles for discovered/plugin backend labels when machineId is provided', async () => {
    await serveBackendEnablement({
      ...defaultBackendEnablement,
      'agent:acme.review/review-bot': true,
    });

    machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
      supported: true,
      projection: PluginProjectionV2Schema.parse({
        v: 2,
        generation: 1,
        agentsById: {
          'plugin-review-bot': {
            id: 'plugin-review-bot',
            identity: { pluginId: 'acme.review', localId: 'review-bot' },
            title: 'Review Bot Plugin',
            // V2 addresses the plugin backend through its Agent.
            settingsBackendId: 'plugin-review-bot',
            subtitle: undefined,
            channel: 'plugin',
            isBuiltIn: false,
            providerOwnedEnvironmentKeys: [],
          },
        },
      }),
    });

    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');
    const res: any = await listAgentBackendsForVoiceTool({ includeDisabled: true, machineId: 'm1' } as any);
    const pluginItem = (res?.items ?? []).find((i: any) => i.targetKey === 'agent:acme.review/review-bot');
    expect(pluginItem).toBeTruthy();
    expect(pluginItem.label).toBe('Review Bot Plugin');
  });

  it('returns a coherent plugin backend item and model-list roundtrip when a runtime carrier is projected', async () => {
    await serveBackendEnablement({
      ...defaultBackendEnablement,
      'agent:acme.review/review-bot': true,
    });

    machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
      supported: true,
      projection: PluginProjectionV2Schema.parse({
        v: 2,
        generation: 1,
        agentsById: {
          'plugin-review-bot': {
            id: 'plugin-review-bot',
            identity: { pluginId: 'acme.review', localId: 'review-bot' },
            title: 'Review Bot Plugin',
            // V2 addresses the plugin backend through its Agent.
            settingsBackendId: 'plugin-review-bot',
            subtitle: undefined,
            channel: 'plugin',
            isBuiltIn: false,
            providerOwnedEnvironmentKeys: [],
            catalogAgentId: 'claude',
            iconAgentId: 'claude',
          },
        },
      }),
    });

    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: {
        ok: true,
        result: {
          availableModels: [
            { id: 'default', name: 'Default' },
            { id: 'review-model', name: 'Review Model' },
          ],
          supportsFreeform: true,
        },
      },
    });

    const { listAgentBackendsForVoiceTool, listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const backends: any = await listAgentBackendsForVoiceTool({ includeDisabled: true, machineId: 'm1' } as any);
    const pluginItem = (backends?.items ?? []).find((i: any) => i.targetKey === 'agent:acme.review/review-bot');
    expect(pluginItem).toBeTruthy();
    expect(pluginItem.agentId).toBe('claude');

    const models: any = await listAgentModelsForVoiceTool({
      agentId: pluginItem.agentId,
      backendTargetKey: pluginItem.targetKey,
      machineId: 'm1',
      limit: 2,
    });

    expect(machineCapabilitiesInvoke).toHaveBeenCalledWith(
      'm1',
      {
        id: 'cli.claude',
        method: 'probeModels',
        params: {
          timeoutMs: 15_000,
        },
      },
      { serverId: catalogHomeId },
    );
    expect(models).toMatchObject({
      agentId: 'claude',
      machineId: 'm1',
      source: 'preflight',
      supportsFreeform: true,
      items: [
        { modelId: 'default', label: 'Default' },
        { modelId: 'review-model', label: 'Review Model' },
      ],
    });
  });

  it('lists models for an externally installed Agent that has no bundled carrier', async () => {
    await serveBackendEnablement({
      ...defaultBackendEnablement,
      'agent:acme.review/agents/reviewer': true,
    });

    machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
      supported: true,
      projection: PluginProjectionV2Schema.parse({
        v: 2,
        generation: 1,
        agentsById: {
          'acme-review': {
            id: 'acme-review',
            identity: { pluginId: 'acme.review', localId: 'agents/reviewer' },
            title: 'Acme Review',
            subtitle: undefined,
            channel: 'plugin',
            isBuiltIn: false,
            providerOwnedEnvironmentKeys: [],
          },
        },
      }),
    });

    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: {
        ok: true,
        result: {
          availableModels: [
            { id: 'default', name: 'Default' },
            { id: 'acme-large', name: 'Acme Large' },
          ],
          supportsFreeform: true,
        },
      },
    });

    const { listAgentBackendsForVoiceTool, listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const backends: any = await listAgentBackendsForVoiceTool({ includeDisabled: true, machineId: 'm1' } as any);
    const pluginItem = (backends?.items ?? []).find((i: any) => i.targetKey === 'agent:acme.review/agents/reviewer');
    expect(pluginItem).toBeTruthy();
    expect(pluginItem.agentId).toBe('acme-review');

    const models: any = await listAgentModelsForVoiceTool({
      agentId: pluginItem.agentId,
      backendTargetKey: pluginItem.targetKey,
      machineId: 'm1',
    });

    expect(machineCapabilitiesInvoke).toHaveBeenCalledWith(
      'm1',
      {
        id: 'cli.acme-review',
        method: 'probeModels',
        params: {
          timeoutMs: 15_000,
        },
      },
      { serverId: catalogHomeId },
    );
    expect(models).toMatchObject({
      agentId: 'acme-review',
      machineId: 'm1',
      source: 'preflight',
      supportsFreeform: true,
      items: [
        { modelId: 'default', label: 'Default' },
        { modelId: 'acme-large', label: 'Acme Large' },
      ],
    });
  });

  it('round-trips a qualified external Agent catalog target through model discovery', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: {
        ok: true,
        result: {
          availableModels: [{ id: 'acme-large', name: 'Acme Large' }],
          supportsFreeform: true,
        },
      },
    });

    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const models: any = await listAgentModelsForVoiceTool({
      agentId: 'acme-review',
      backendTargetKey: 'agent:acme.review/agents/reviewer',
      machineId: 'm1',
    });

    expect(models).not.toMatchObject({ ok: false });
    expect(machineCapabilitiesInvoke).toHaveBeenCalledWith(
      'm1',
      {
        id: 'cli.acme-review',
        method: 'probeModels',
        params: { timeoutMs: 15_000 },
      },
      { serverId: catalogHomeId },
    );
    expect(models).toMatchObject({
      agentId: 'acme-review',
      machineId: 'm1',
      source: 'preflight',
      supportsFreeform: true,
      items: [
        { modelId: 'default', label: 'Default' },
        { modelId: 'acme-large', label: 'Acme Large' },
      ],
    });
  });

  it('rejects an external backend target without an explicit runtime carrier', async () => {
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');

    const models: any = await listAgentModelsForVoiceTool({
      backendTargetKey: 'backend:acme-review',
      machineId: 'm1',
    });

    expect(models).toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      errorMessage: 'invalid_parameters',
    });
    expect(machineCapabilitiesInvoke).not.toHaveBeenCalled();
  });

  it('filters disabled backends by default (includeDisabled=false)', async () => {
    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');
    const res: any = await listAgentBackendsForVoiceTool({ includeDisabled: false });
    const targetKeys = (res?.items ?? []).map((i: any) => i.targetKey);
    expect(targetKeys).not.toContain('agent:happier.agent.gemini/gemini');
    expect(targetKeys).not.toContain('agent:happier.agent.custom-acp/custom-acp:definition:team-review');
  });

  it('includes disabled backends when includeDisabled=true', async () => {
    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');
    const res: any = await listAgentBackendsForVoiceTool({ includeDisabled: true });
    const gemini = (res?.items ?? []).find((i: any) => i.targetKey === 'agent:happier.agent.gemini/gemini');
    expect(gemini).toBeTruthy();
    expect(gemini.enabled).toBe(false);
    expect(gemini).toMatchObject({
      agentId: 'gemini',
      identity: { pluginId: 'happier.agent.gemini', localId: 'gemini' },
    });
    const configured = (res?.items ?? []).find((i: any) => i.targetKey === 'agent:happier.agent.custom-acp/custom-acp:definition:team-review');
    expect(configured).toBeTruthy();
    expect(configured.enabled).toBe(false);
    expect(configured.agentId).toBeUndefined();
    expect(configured).toMatchObject({ backendId: 'team-review' });
    expect(configured).not.toHaveProperty('identity');
  });

  it('excludes a legacy-disabled Agent from the default while listing it as disabled', async () => {
    const disabledKey = 'agent:happier.agent.codex/codex';
    const availableKey = 'agent:happier.agent.claude/claude';
    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');

    const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
    rememberLastUsedBackendSelection(catalogSettingsScope(), { lastUsedBackendTarget: {
      kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
    } });
    const output = await listAgentBackendsForVoiceTool({
      includeDisabled: true, catalogOnly: true,
      backendEnabledByTargetKey: { ...defaultBackendEnablement, 'backend:codex': false, [availableKey]: true },
    });

    expect(output.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ targetKey: disabledKey, enabled: false }),
      expect.objectContaining({ targetKey: availableKey, enabled: true }),
    ]));
    expect(output.defaultTargetKey).not.toBe(disabledKey);
  });

  it('projects canonical backend inventory rows with Agent identities', async () => {
    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');

    const output = await listAgentBackendsForVoiceTool({ includeDisabled: true });
    const parsed = AgentsBackendsListOutputSchema.safeParse(output);

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    expect(parsed.data.items).toContainEqual(expect.objectContaining({
      targetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
    }));
    expect(parsed.data.items).toContainEqual(expect.objectContaining({
      targetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:team-review',
      backendId: 'team-review',
    }));
    expect(parsed.data.items.find((item) => item.backendId === 'team-review')).not.toHaveProperty('identity');
  });

  it('applies limit to backend and model discovery results', async () => {
    const { listAgentBackendsForVoiceTool, listAgentModelsForVoiceTool } = await import('./agentCatalogList');

    const backends: any = await listAgentBackendsForVoiceTool({ includeDisabled: true, limit: 2 });
    expect(backends?.items).toHaveLength(2);

    const models: any = await listAgentModelsForVoiceTool({ agentId: 'claude', limit: 2 });
    expect(models?.items).toHaveLength(2);
    const { redactVoiceToolResultForProvider } = await import('@/voice/context/redactVoiceToolResult');
    expect(redactVoiceToolResultForProvider('listAgentModels', models, {
      shareDeviceInventory: true, shareSessionSummary: false, shareFilePaths: false, sharePermissionRequests: false,
    })).toMatchObject({ hasMore: true });
  });

  it('prioritizes enabled plugin backends ahead of disabled built-ins when limiting discovery results', async () => {
    const { listExecutableAgentUniverseIds } = await import('@/agents/catalog/agentUniverse');
    await serveBackendEnablement({
      ...Object.fromEntries(listExecutableAgentUniverseIds().map(agentId => [
        resolveBackendTargetKeyV2({ kind: 'backend', backendId: agentId }), false,
      ])),
      [resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'team-review', configuredBackendId: 'team-review' })]: false,
      'agent:acme.review/review-bot': true,
    });

    machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
      supported: true,
      projection: PluginProjectionV2Schema.parse({
        v: 2,
        generation: 1,
        agentsById: {
          'plugin-review-bot': {
            id: 'plugin-review-bot',
            identity: { pluginId: 'acme.review', localId: 'review-bot' },
            title: 'Review Bot Plugin',
            // V2 addresses the plugin backend through its Agent.
            settingsBackendId: 'plugin-review-bot',
            subtitle: undefined,
            channel: 'plugin',
            isBuiltIn: false,
            providerOwnedEnvironmentKeys: [],
            catalogAgentId: 'claude',
            iconAgentId: 'claude',
          },
        },
      }),
    });

    const { listAgentBackendsForVoiceTool } = await import('./agentCatalogList');
    const backends: any = await listAgentBackendsForVoiceTool({ includeDisabled: true, limit: 200, machineId: 'm1' } as any);
    const pluginIndex = backends?.items?.findIndex((item: any) => item.targetKey === 'agent:acme.review/review-bot') ?? -1;
    const firstDisabledIndex = backends?.items?.findIndex((item: any) => item.enabled === false) ?? -1;
    expect(backends?.items?.[pluginIndex]).toMatchObject({
      targetKey: 'agent:acme.review/review-bot',
      label: 'Review Bot Plugin',
      agentId: 'claude',
      enabled: true,
    });
    expect(pluginIndex).toBeGreaterThanOrEqual(0);
    expect(firstDisabledIndex).toBeGreaterThan(pluginIndex);
    const limited = await listAgentBackendsForVoiceTool({ includeDisabled: true, limit: 1, machineId: 'm1' });
    expect(limited).toMatchObject({ items: [{ targetKey: 'agent:acme.review/review-bot', enabled: true }] });
  });

  it('uses curated static model labels instead of returning raw mode ids', async () => {
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');

    const models: any = await listAgentModelsForVoiceTool({ agentId: 'claude', limit: 3 });

    expect(models?.items?.[0]).toMatchObject({ modelId: 'default', label: 'Default' });
    expect(models?.items?.slice(1).map((item: any) => item.label)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/fable|opus|sonnet/i),
      ]),
    );
    expect(models?.items?.slice(1).every((item: any) => item.label !== item.modelId)).toBe(true);
  });

  it('uses the explicit compat model fallback for configured ACP backends when no machine probe runs', async () => {
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');

    const res: any = await listAgentModelsForVoiceTool({
      backendTargetKey: 'acpBackend:team-review',
      limit: 3,
    });

    expect(res).toMatchObject({
      source: 'static',
      supportsFreeform: false,
      items: [
        { modelId: 'default', label: 'Default' },
      ],
    });
    expect(res).not.toHaveProperty('agentId');
  });

  it('prefers dynamic model list from machine preflight when machineId is provided', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: {
        ok: true,
        result: {
          availableModels: [
            { id: 'default', name: 'Default' },
            {
              id: 'claude-opus',
              name: 'Claude Opus',
              description: 'Opus',
              modelOptions: [{
                id: 'reasoning_effort',
                name: 'Thinking',
                type: 'select',
                currentValue: 'medium',
                options: [
                  { value: 'low', name: 'Low' },
                  { value: 'medium', name: 'Medium' },
                ],
              }],
            },
          ],
          supportsFreeform: true,
        },
      },
    });

    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const res: any = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });
    expect(machineCapabilitiesInvoke).toHaveBeenCalled();
    expect(res?.items?.map((m: any) => m.modelId)).toEqual(['default', 'claude-opus']);
    expect(res.supportsFreeform).toBe(true);
    expect(res.source).toBe('preflight');

    const cacheKey = buildDynamicModelProbeCacheKey({
      machineId: 'm1',
      targetKey: resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' }),
      providerConnectionId: null,
      serverId: catalogHomeId,
      cwd: null,
    });
    expect(cacheKey).toBeTruthy();
    const cacheEntry = cacheKey ? readDynamicModelProbeCache(cacheKey) : null;
    expect(cacheEntry?.kind).toBe('success');
    expect(cacheEntry?.kind === 'success' ? cacheEntry.value.availableModels : []).toEqual([
      { id: 'default', name: 'Default' },
      {
        id: 'claude-opus',
        name: 'Claude Opus',
        description: 'Opus',
        modelOptions: [{
          id: 'reasoning_effort',
          name: 'Thinking',
          type: 'select',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
          ],
        }],
      },
    ]);
  });

  it('does not expose a selectable Default model when machine preflight reports unavailable', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: {
        ok: true,
        result: {
          availableModels: [],
          supportsFreeform: false,
          source: 'unavailable',
        },
      },
    });

    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const res: any = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });

    expect(machineCapabilitiesInvoke).toHaveBeenCalled();
    expect(res).toMatchObject({
      agentId: 'claude',
      machineId: 'm1',
      source: 'unavailable',
      supportsFreeform: false,
      items: [],
      unavailable: true,
    });

    const cacheKey = buildDynamicModelProbeCacheKey({
      machineId: 'm1',
      targetKey: resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' }),
      providerConnectionId: null,
      serverId: catalogHomeId,
      cwd: null,
    });
    expect(cacheKey).toBeTruthy();
    const cacheEntry = cacheKey ? readDynamicModelProbeCache(cacheKey) : null;
    expect(cacheEntry?.kind).toBe('success');
    expect(cacheEntry?.kind === 'success' ? cacheEntry.cacheable : true).toBe(false);
    expect(cacheEntry?.kind === 'success' ? cacheEntry.value.unavailable : false).toBe(true);
  });

  it('returns an unavailable empty model list when the dynamic model probe is unsupported', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: false,
      reason: 'not-supported',
    } as any);

    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const res: any = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });

    expect(machineCapabilitiesInvoke).toHaveBeenCalled();
    expect(res).toMatchObject({
      agentId: 'claude',
      machineId: 'm1',
      source: 'unavailable',
      supportsFreeform: false,
      items: [],
      unavailable: true,
    });
  });

  it.each(['non-ok', 'malformed'] as const)('returns an unavailable empty model list when the dynamic model probe returns %s', async (shape) => {
    const refusal: Awaited<ReturnType<typeof machineCapabilitiesInvokeFn>> = {
      supported: true,
      response: {
        ok: false,
        error: { code: 'agent_unavailable', message: 'agent_unavailable' },
      },
    };
    // Malformed wire data is deliberately supplied at the external Socket ACK boundary.
    const malformed = {
      supported: true, response: { ok: false, error: null },
    } as unknown as Awaited<ReturnType<typeof machineCapabilitiesInvokeFn>>;
    machineCapabilitiesInvoke.mockResolvedValue(shape === 'non-ok' ? refusal : malformed);

    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const res = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });

    expect(machineCapabilitiesInvoke).toHaveBeenCalled();
    expect(res).toMatchObject({
      agentId: 'claude',
      machineId: 'm1',
      source: 'unavailable',
      supportsFreeform: false,
      items: [],
      unavailable: true,
    });
    const key = buildDynamicModelProbeCacheKey({ machineId: 'm1',
      targetKey: resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' }),
      providerConnectionId: null, serverId: catalogHomeId, cwd: null });
    expect(key).not.toBeNull();
    const failure = readDynamicModelProbeCache(key!);
    expect(failure).toMatchObject({ kind: 'error', reason: 'error' });
    expect(failure?.errorCode).toBe(shape === 'non-ok' ? 'agent_unavailable' : undefined);
  });

  it('caches dynamic model probes per machine/agent so repeated calls do not re-invoke the probe', async () => {
    machineCapabilitiesInvoke.mockImplementation(async (machineId, request) => ({
      supported: true,
      response: {
        ok: true,
        result: {
          availableModels: [
            { id: `${machineId}:${request.id}`, name: `${machineId}:${request.id}` },
          ],
          supportsFreeform: false,
        },
      },
    }));

    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const first = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });
    expect(first).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ modelId: 'm1:cli.claude' }),
    ]) });
    expect(await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' })).toEqual(first);

    expect(machineCapabilitiesInvoke).toHaveBeenCalledTimes(1);
    for (const [machineId, agentId] of [['m2', 'claude'], ['m1', 'codex']] as const) {
      expect(await listAgentModelsForVoiceTool({ agentId, machineId })).toMatchObject({ items: expect.arrayContaining([
        expect.objectContaining({ modelId: `${machineId}:cli.${agentId}` }),
      ]) });
    }
    expect(machineCapabilitiesInvoke).toHaveBeenCalledTimes(3);
  });

  it('probes configured ACP backend models through backendTargetKey', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: {
        ok: true,
        result: {
          availableModels: [
            { id: 'default', name: 'Default' },
            { id: 'model-review', name: 'Review Model' },
          ],
          supportsFreeform: true,
        },
      },
    });

    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const params: Parameters<typeof listAgentModelsForVoiceTool>[0] & Readonly<{ backendTargetKey: string; limit: number }> = {
      backendTargetKey: 'acpBackend:team-review',
      machineId: 'm1',
      limit: 2,
    };
    const res: any = await listAgentModelsForVoiceTool({
      ...params,
    });

    expect(describeProviderModelsMock).toHaveBeenCalledWith(expect.objectContaining({
      agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:team-review',
    }));
    expect(machineCapabilitiesInvoke).toHaveBeenCalledWith(
      'm1',
      {
        id: 'cli.configuredAcp',
        method: 'probeModels',
        params: {
          timeoutMs: 15_000,
          backendTarget: { kind: 'configuredAcpBackend', backendId: 'team-review' },
        },
      },
      { serverId: catalogHomeId },
    );
    expect(res).toMatchObject({
      machineId: 'm1',
      source: 'preflight',
      supportsFreeform: true,
      items: [
        { modelId: 'default', label: 'Default' },
        { modelId: 'model-review', label: 'Review Model' },
      ],
    });
    expect(res).not.toHaveProperty('agentId');
  });

  it('probes configured ACP backend models through the canonical V2 backendTargetKey', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: {
        ok: true,
        result: {
          availableModels: [
            { id: 'default', name: 'Default' },
            { id: 'model-review', name: 'Review Model' },
          ],
          supportsFreeform: true,
        },
      },
    });

    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const res: any = await listAgentModelsForVoiceTool({
      backendTargetKey: 'backend:team-review:configured:team-review',
      machineId: 'm1',
      limit: 2,
    } as any);

    expect(machineCapabilitiesInvoke).toHaveBeenCalledWith(
      'm1',
      {
        id: 'cli.configuredAcp',
        method: 'probeModels',
        params: {
          timeoutMs: 15_000,
          backendTarget: { kind: 'configuredAcpBackend', backendId: 'team-review' },
        },
      },
      { serverId: catalogHomeId },
    );
    expect(res).toMatchObject({
      machineId: 'm1',
      source: 'preflight',
      supportsFreeform: true,
      items: [
        { modelId: 'default', label: 'Default' },
        { modelId: 'model-review', label: 'Review Model' },
      ],
    });
    expect(res).not.toHaveProperty('agentId');
  });

  it('accepts a matching legacy configured ACP flavor carrier when probing configured backend models', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({
      supported: true,
      response: {
        ok: true,
        result: {
          availableModels: [
            { id: 'default', name: 'Default' },
            { id: 'model-review', name: 'Review Model' },
          ],
          supportsFreeform: true,
        },
      },
    });

    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const res: any = await listAgentModelsForVoiceTool({
      agentId: 'acp:team-review',
      backendTargetKey: 'backend:team-review:configured:team-review',
      machineId: 'm1',
      limit: 2,
    } as any);

    expect(machineCapabilitiesInvoke).toHaveBeenCalledWith(
      'm1',
      {
        id: 'cli.configuredAcp',
        method: 'probeModels',
        params: {
          timeoutMs: 15_000,
          backendTarget: { kind: 'configuredAcpBackend', backendId: 'team-review' },
        },
      },
      { serverId: catalogHomeId },
    );
    expect(res).toMatchObject({
      machineId: 'm1',
      source: 'preflight',
      supportsFreeform: true,
      items: [
        { modelId: 'default', label: 'Default' },
        { modelId: 'model-review', label: 'Review Model' },
      ],
    });
    expect(res).not.toHaveProperty('agentId');
  });

  it('rejects ambiguous customAcp model lookup without backendTargetKey', async () => {
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');

    const res: any = await listAgentModelsForVoiceTool({
      agentId: 'customAcp',
      machineId: 'm1',
    });

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      errorMessage: 'invalid_parameters',
    });
    expect(machineCapabilitiesInvoke).not.toHaveBeenCalled();
  });  it('keeps provider-owned nonpersistent discovery nonpersistent in the shared cache', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({ supported: true, response: { ok: true, result: {
      availableModels: [{ id: 'transient-provider-model', name: 'Provider model' }],
      supportsFreeform: true, source: 'dynamic', cacheable: false,
    } } });
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const result = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });
    expect(result).toMatchObject({ source: 'preflight', items: expect.arrayContaining([expect.objectContaining({ modelId: 'transient-provider-model', label: 'Provider model' })]) });
    const key = buildDynamicModelProbeCacheKey({ machineId: 'm1', targetKey: resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' }), providerConnectionId: null, serverId: catalogHomeId, cwd: null })!;
    expect(readDynamicModelProbeCache(key)).toMatchObject({ kind: 'success', cacheable: false });
    const scope = readStorageScopeFromEnv();
    const persisted = scope ? new MMKV({ id: scopedStorageId('dynamic-model-probe-cache', scope) }) : new MMKV();
    expect(persisted.getString('dynamic-model-probe-cache-v1') ?? '').not.toContain('transient-provider-model');
    machineCapabilitiesInvoke.mockResolvedValue({ supported: true, response: { ok: true, result: {
      availableModels: [{ id: 'persisted-provider-model', name: 'Persisted model' }],
      supportsFreeform: true, source: 'dynamic', cacheable: true,
    } } });
    expect(await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm2' })).toMatchObject({
      source: 'preflight', items: expect.arrayContaining([expect.objectContaining({ modelId: 'persisted-provider-model' })]),
    });
    expect(persisted.getString('dynamic-model-probe-cache-v1')).toContain('persisted-provider-model');
    expect(persisted.getString('dynamic-model-probe-cache-v1')).not.toContain('transient-provider-model');
  });

  it.each([429, 503])('retains model discovery cause %i with the newer daemon last-good observation age', async (status) => {
    const failureCause = projectSessionRuntimeFailureCause(Object.assign(new TypeError('private model discovery error'), { status }), 'client_start', 'voice.models');
    const key = buildDynamicModelProbeCacheKey({ machineId: 'm1', targetKey: resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' }), providerConnectionId: null, serverId: catalogHomeId, cwd: null })!;
    const previousAt = Date.now() - DYNAMIC_MODEL_PROBE_SUCCESS_TTL_MS - 1000;
    const observedAt = previousAt + 500;
    writeDynamicModelProbeCacheSuccess(key, { availableModels: [{ id: 'old', name: 'Old' }], supportsFreeform: true }, previousAt);
    machineCapabilitiesInvoke.mockResolvedValue({ supported: true, response: { ok: true, result: {
      availableModels: [{ id: 'newer', name: 'Newer' }], supportsFreeform: true,
      source: 'dynamic', cacheable: false, refreshError: true, observedAt, failureCause,
    } } });
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    expect(await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' })).toMatchObject({
      refreshError: true, failureCause, items: expect.arrayContaining([expect.objectContaining({ modelId: 'newer', label: 'Newer' })]),
    });
    expect(readDynamicModelProbeCache(key)).toMatchObject({ updatedAt: observedAt });
  });

  it('distinguishes intentional static policy from a failed discovery fallback', async () => {
    machineCapabilitiesInvoke.mockResolvedValue({ supported: true, response: { ok: true, result: {
      availableModels: [{ id: 'policy-model', name: 'Policy model' }], supportsFreeform: true,
      source: 'static', refreshError: false, cacheable: false,
    } } });
    const { listAgentModelsForVoiceTool } = await import('./agentCatalogList');
    const result = await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' });
    expect(result).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ modelId: 'policy-model', label: 'Policy model' })]) });
    expect(result).not.toHaveProperty('refreshError');
    resetDynamicModelProbeCacheForTests();
    machineCapabilitiesInvoke.mockResolvedValue({ supported: true, response: {
      ok: false, error: { code: 'agent_unavailable', message: 'agent_unavailable' },
    } });
    expect(await listAgentModelsForVoiceTool({ agentId: 'claude', machineId: 'm1' })).toMatchObject({ source: 'unavailable', refreshError: true });
  });

});
