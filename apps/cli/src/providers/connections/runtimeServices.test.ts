import { unexpectedProjectNativeAdapterResolution } from "@/plugins/testkit/unexpectedProjectNativeAdapterResolution";
import { unexpectedCaptureSourceResolution } from "@/plugins/testkit/unexpectedCaptureSourceResolution";
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, FeaturesResponseSchema, ProviderConnectionIdSchema, ProviderConnectionV1Schema, ProviderContributionV1Schema, ProviderProbeObservationIdentityV1Schema, SavedSecretSchema, createProviderErrorV1, createProviderDiscoveryCandidateIdV1 } from '@happier-dev/protocol';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectProviderDescribeV1 } from '@happier-dev/protocol/providers/connections/describeProjectionV1';
import { PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { DaemonProviderConnectionsDescribeResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { SharedSavedSecretPromoteInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { openProviderConnectionsContentV1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';

import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { resolveExecutablePluginRuntimeRegistry, type ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';

// Stored credentials are a filesystem boundary; the secret transaction stays real.
const persistenceBoundary = vi.hoisted(() => ({ readStoredCredentials: vi.fn() }));
vi.mock('@/persistence', async importOriginal => ({ ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: persistenceBoundary.readStoredCredentials }));

function mockProviderCatalogReadHttp(catalog: ProviderConnectionsCatalogV1, revision = 1) {
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
      settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
      status: 'present', revision, content: { t: 'plain', v: catalog } } };
    if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    const history = emptyAccountSettingsHistoryCaptureResponse(path);
    if (history) return history;
    throw new Error(`Unexpected Provider catalog HTTP read: ${path}`);
  });
}

async function runtimeRegistry(
  activateContributionsOnDemand: ResolvedExecutablePluginRuntimeRegistry['activateContributionsOnDemand'],
): Promise<ResolvedExecutablePluginRuntimeRegistry> {
  const managedOwner = createManagedServicesOwner({
    processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
    dependencies: createUnavailablePluginServices().managedServices.dependencies,
    resolveScope: () => null,
  });
  const base = await resolveExecutablePluginRuntimeRegistry({ pluginIds: [], contributes: createResolvedContributionRegistry({}) });
  onTestFinished(() => base.dispose());
  return {
    ...base,
    declarationContributes: createResolvedContributionRegistry({}),
    claimReleaseLessDeclarations: async () => undefined,
    projectManagedServices: managedOwner,
    readSharedProviderGatewayRuntime: managedOwner.readSharedProviderGatewayRuntime,
    contributes: {
      agents: Object.freeze([]),
      actions: Object.freeze([]),
      resources: Object.freeze([]),
      uiViewsV2: Object.freeze([]),
      uiRenderersV2: Object.freeze([]),
      uiTranslationsV2: Object.freeze([]),
      activationTargets: Object.freeze([]),
      backupDestinations: Object.freeze([]),
      catalogEntriesById: Object.freeze({}),
      agentDefinitionsById: new Map(),
      voiceProviders: Object.freeze([]),
      connectedAccountDescriptorsById: new Map(),
      providersByContributionKey: new Map(),
      pluginDiagnosticsByPluginId: Object.freeze({}),
    },
    hookHandlersByHookId: new Map(),
    agentRuntimesByAgentId: new Map(),
    scmHostingProvidersById: new Map(),
    pluginDiagnosticsByPluginId: Object.freeze({}),
    activatedPluginIds: new Set(),
    activateContributionsOnDemand,
    resolveCaptureSource: unexpectedCaptureSourceResolution,
    resolveProjectNativeAdapter: unexpectedProjectNativeAdapterResolution,
    resolvePromptAssetBlocks: async () => [],
    addRuntimeDisposable: (_pluginId, disposable) => disposable,
    createAgentInvocationServices: async () => createUnavailablePluginServices(),
    retireConsumers: () => {},
    dispose: vi.fn(async () => {}),
  };
}

afterEach(async () => {
  const { resetActiveAccountSettingsSnapshotForTests } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
  resetActiveAccountSettingsSnapshotForTests();
  vi.doUnmock('@/plugins/runtime/reload/singleton');
  vi.resetModules();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  persistenceBoundary.readStoredCredentials.mockReset();
});

describe('runtime Provider connection composition', () => {
  it('projects an empty Provider list for a configured Agent only in the requester catalog', async () => {
    const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
    const { createCliProviderActionExecuteV1 } = await import('@/session/actions/cliActionDeps/createCliProviderActionDeps');
    const requester = { token: 'requester-provider-picker', encryption: null };
    const custodian = { token: 'custodian-provider-picker', encryption: null };
    const home = 'https://requester-picker.test';
    const record = (id: string) => AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
      id, name: id, title: id, createdAt: 1, updatedAt: 1,
      launch: { kind: 'command', command: 'my-agent', args: [] },
    }] });
    const requesterRecord = record('requester-agent');
    const custodianRecord = record('custodian-agent');
    const snapshot = (credentials: StoredCredentials) => ({
      source: 'network' as const, settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey(credentials),
    });
    setActiveAccountSettingsSnapshot({ ...snapshot(custodian),
      acpCatalog: { status: 'ready', revision: 1, record: custodianRecord } });
    persistenceBoundary.readStoredCredentials.mockResolvedValue(custodian);
    const operationContext = runWithServerHttpBaseUrl(home, () => createInvocationSavedSecretOperationContextV1({
      credentials: requester, snapshot: snapshot(requester), serverHttpBaseUrl: home, isCurrent: async () => true,
      machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'custodian', role: 'use' },
    }));
    mockProviderCatalogReadHttp(DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1);
    const read = vi.mocked(axios.get).getMockImplementation()!;
    const seenAcpCredentials: unknown[] = [];
    vi.mocked(axios.get).mockImplementation(async (url, options) => {
      if (new URL(String(url)).pathname === ACP_CATALOG_ROWS_ROUTE_V1) {
        const authorization = options?.headers?.Authorization;
        seenAcpCredentials.push(authorization);
        const catalog = authorization === `Bearer ${requester.token}` ? requesterRecord : custodianRecord;
        return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } } };
      }
      expect(options?.headers).toMatchObject({ Authorization: `Bearer ${requester.token}` });
      return read(url, options);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      expect(options?.headers).toMatchObject({ Authorization: `Bearer ${requester.token}` });
      const response = absentAccountPluginAvailabilityHttpResponse(String(url), body);
      if (!response) throw new Error(`Unexpected Provider picker HTTP request: ${url}`);
      return response;
    });
    const execute = createCliProviderActionExecuteV1({ credentials: requester, operationContext, serverId: 'requester-home',
      serverHttpBaseUrl: home, callMachineAction: async () => { throw new Error('Expected the Account Action'); } });
    const project = (id: string) => execute({
      actionId: 'providers.models.projection',
      input: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: id, configuredBackendId: id }), mode: 'picker' },
    }, { surface: 'cli', serverId: 'requester-home' });

    await expect(project('requester-agent')).resolves.toMatchObject({ ok: true, result: { status: 'success', groups: [] } });
    await expect(project('custodian-agent')).resolves.toMatchObject({
      ok: true, result: { status: 'error', error: { code: 'provider_agent_runtime_unsupported' } },
    });
    expect(seenAcpCredentials).not.toContain(`Bearer ${custodian.token}`);
    expect(persistenceBoundary.readStoredCredentials).not.toHaveBeenCalled();
  });

  it.each(['providers.connections.describe', 'providers.models.list'] as const)(
    'reads the admitted requester catalog instead of the worker custodian (%s)', async actionId => {
      const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
      const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
      const { resolveProviderConnectionForMachine } = await import('@/providers/registry');
      const { createRuntimeProviderServices } = await import('@/providers/probe/runtimeServices');
      const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
      const { createCliProviderActionExecuteV1 } = await import('@/session/actions/cliActionDeps/createCliProviderActionDeps');
      const requester = { token: 'requester-provider-read', encryption: null };
      const custodian = { token: 'worker-custodian', encryption: null };
      const connection = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_requester', role: 'named',
        displayName: 'Requester', displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1,
        source: { kind: 'custom', template: { v: 1, name: 'Requester',
          endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'https://requester.example/v1',
            capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
          catalog: { source: 'manual', manualModelPolicy: 'allowed' } } } });
      const { defaultsByAgentTargetKey: _defaults, ...empty } = DEFAULT_PROVIDER_SETTINGS_V1;
      const registry = { providersByContributionKey: new Map() };
      const ungranted = { ...empty, connections: [connection], manualModelsByConnectionId: {
        [connection.id]: [{ id: 'requester-model', addedAt: 1 }],
      } };
      const resolved = resolveProviderConnectionForMachine({ connectionId: connection.id, machineId: 'machine-a',
        providerSettings: { ...ungranted, defaultsByAgentTargetKey: {} }, registry,
        dnsEvidenceByEndpointUrl: new Map([['https://requester.example/v1', ['1.1.1.1']]]) });
      if (resolved.status !== 'resolved') throw new Error('Expected custom Provider fixture');
      const catalog = { ...ungranted, accountGrants: [{ v: 1 as const, connectionId: connection.id,
        connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 }] };
      const snapshot = (credentials: StoredCredentials, providerCatalog: typeof empty) => ({ source: 'network' as const,
        settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog: providerCatalog } });
      setActiveAccountSettingsSnapshot(snapshot(custodian, empty));
      persistenceBoundary.readStoredCredentials.mockResolvedValue(custodian);
      const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: requester,
        serverHttpBaseUrl: 'https://requester-home.test', snapshot: snapshot(requester, catalog), isCurrent: async () => true });
      mockProviderCatalogReadHttp(catalog);
      const read = vi.mocked(axios.get).getMockImplementation()!;
      vi.mocked(axios.get).mockImplementation(async (url, options) => {
        expect(options?.headers).toMatchObject({ Authorization: `Bearer ${requester.token}` });
        if (new URL(String(url)).pathname === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
        return read(url, options);
      });
      const runtime = createRuntimeProviderServices({ machineId: 'machine-a', happyHomeDir: configuration.happyHomeDir,
        registry, featureGate: { isEnabled: () => true }, resolveAddresses: async () => ['1.1.1.1'] });
      const execute = createCliProviderActionExecuteV1({ credentials: requester, operationContext,
        serverId: 'requester-home', serverHttpBaseUrl: 'https://requester-home.test',
        executeProviderForAccount: async request => {
          if (request.actionId === 'providers.models.list') return runtime.models(request.input, undefined, {
            getAccountSettingsSnapshot: operationContext.readSnapshot, savedSecretOperationContext: operationContext,
            isAccountCurrent: () => operationContext.isCurrent(),
          });
          const connections = createRuntimeProviderConnectionServices({ machineId: 'machine-a', credentials: requester, operationContext,
            happyHomeDir: configuration.happyHomeDir, featureGate: { isEnabled: id => id === 'providers' },
            runtimeSummary: input => runtime.summary(input, {
              getAccountSettingsSnapshot: operationContext.readSnapshot, savedSecretOperationContext: operationContext,
              isAccountCurrent: () => operationContext.isCurrent(),
            }), resolveRegistry: async () => registry, resolveAddresses: async () => ['1.1.1.1'],
          });
          if (request.actionId === 'providers.connections.enabled.set') {
            return connections.mutateConnection({ ...request.input, machineId: 'machine-a' });
          }
          return connections.describeConnections({ ...request.input, machineId: request.input.machineId ?? 'machine-a' });
        },
        // The raw worker RPC refuses private custodian catalog reads. The
        // admitted requester carrier must reach the real local Provider owner.
        callMachineAction: async () => { throw Object.assign(new Error('Forbidden'), { rpcErrorCode: 'RPC_FORBIDDEN' }); },
      });
      const result = await execute({ actionId, input: { machineId: 'machine-a', connectionId: connection.id } },
        { surface: 'cli', serverId: 'requester-home' });
      expect(result, JSON.stringify(result)).toMatchObject(actionId === 'providers.connections.describe'
        ? { ok: true, result: { status: 'success', connections: [{ connectionId: connection.id, authorized: true }] } }
        : { ok: true, result: { status: 'success', connectionId: connection.id, models: [{ id: 'requester-model' }] } });
    });
  it.each(['reviewed', 'detected'] as const)('admits cold Saved Secret IDs at the catalog writer for %s authoring and Machine binding', async authoring => {
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const credentials: StoredCredentials = { token: 'provider-fresh-secret-binding', encryption: null };
    persistenceBoundary.readStoredCredentials.mockResolvedValue(credentials);
    const resourceId = 'new-provider-secret';
    const ref = `happier:shared-secret:v1:${resourceId}`;
    const { defaultsByAgentTargetKey: _defaults, ...empty } = DEFAULT_PROVIDER_SETTINGS_V1;
    let catalog: ProviderConnectionsCatalogV1 = { ...empty, connections: [ProviderConnectionV1Schema.parse({
      v: 1, id: 'pc_fresh_secret', role: 'named', displayName: 'Fresh secret', displayNameMode: 'custom',
      revision: 0, createdAt: 1, updatedAt: 1, source: { kind: 'custom', template: {
        v: 1, name: 'Fresh secret', endpointTemplates: [{ id: 'chat', protocol: 'openai-chat',
          baseUrl: 'https://fresh-secret.example/v1', capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown',
            statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        credential: { kind: 'apiKey', required: true, transports: [{ id: 'bearer', protocols: ['openai-chat'],
          uses: ['runtime'], destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } }] },
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      } },
    })] };
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
      savedSecretResources: [], savedSecretCatalogState: 'temporarily_unavailable' });
    mockProviderCatalogReadHttp(catalog);
    const get = vi.mocked(axios.get).getMockImplementation()!;
    let materialReads = 0;
    let referenceReads = 0;
    let rowsReadBeforeWrite = 0;
    let catalogWritten = false;
    let materialAvailable = true;
    let materialStatus = 200;
    vi.mocked(axios.get).mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/entity-rows/provider-connections') {
        if (!catalogWritten) rowsReadBeforeWrite++;
        return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } } };
      }
      if (path === '/v1/account/saved-secrets/resources') {
        referenceReads++;
        if (materialStatus !== 200) throw new Error('Home reference catalog unavailable');
        return { status: 200, data: { resources: materialAvailable ? [{ ref, source: 'shared_resource',
          relationship: 'owner', name: 'Fresh secret', kind: 'apiKey', ownerAccountId: 'owner', revision: 1,
          materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
        }] : [] } };
      }
      if (path === '/v1/account/saved-secrets/resources/materials') {
        materialReads++;
        return { status: materialStatus, data: { resources: materialAvailable ? [{ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
          entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Fresh secret', kind: 'apiKey',
            ownerAccountId: 'owner', revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
          storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
            content: { v: 1, name: 'Fresh secret', kind: 'apiKey', value: 'dummy-provider-value' } }),
        }] : [] } };
      }
      return get(url, options);
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }))));
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v1/account/entity-rows/provider-connections');
      const opened = openProviderConnectionsContentV1({ mode: 'plain', material: null,
        content: (body as { content: unknown }).content });
      if (opened.status !== 'opened') throw new Error('fixture_unopenable_provider_link');
      catalog = opened.catalog;
      catalogWritten = true;
      return { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
    });
    const source = catalog.connections[0]!.source;
    if (source.kind !== 'custom') throw new Error('Expected custom provider fixture');
    const contributionKey = 'acme.cold/local';
    const normalizedEndpointUrl = 'http://127.0.0.1:11434/v1';
    const definition = ProviderContributionV1Schema.parse({ ...source.template, id: 'local', kind: 'local',
      endpointTemplates: [{ ...source.template.endpointTemplates[0], baseUrl: undefined,
        localUrlCandidates: [normalizedEndpointUrl] }],
      discovery: { v: 1, listener: { executableBasenames: ['cold-provider'], defaultPorts: [11434] },
        availabilityProbe: { endpointTemplateId: 'chat', path: '/models', parser: 'openai-models' } },
    });
    const candidateId = createProviderDiscoveryCandidateIdV1({ machineId: 'machine-a', contributionKey,
      endpointTemplateId: 'chat', normalizedEndpointUrl });
    const services = createRuntimeProviderConnectionServices({ machineId: 'machine-a', credentials,
      happyHomeDir: configuration.happyHomeDir, featureGate: { isEnabled: () => true },
      runtimeSummary: async () => ({ status: 'error', error: createProviderErrorV1('provider_secret_unavailable') }),
      resolveRegistry: async () => ({ providersByContributionKey: new Map([[contributionKey, {
        provenance: 'first_party', source: { kind: 'bundled' }, pluginId: 'acme.cold',
        identity: { pluginId: 'acme.cold', localId: 'local' }, definition,
      }]]) }), resolveAddresses: async () => ['127.0.0.1'],
      // OS listener observation is the boundary; discovery selection and authoring stay real.
      discoveryCandidates: async () => [{ v: 1, machineId: 'machine-a', contributionKey, providerName: 'Cold local',
        endpointTemplateId: 'chat', normalizedEndpointUrl, candidateId,
        evidence: { kind: 'attributed_listener' }, ownership: 'adopted', connection: { status: 'enable_default' } }],
    });
    const connectionId = ProviderConnectionIdSchema.parse('pc_created_cold');
    if (authoring === 'detected') {
      expect(await services.service.enableDetected({ action: 'enableDetected', machineId: 'machine-a', connectionId,
        candidateId, displayName: null, savedSecretId: resourceId })).toMatchObject({ status: 'success' });
      expect(catalog.machineGrants).toMatchObject([{ connectionId, machineId: 'machine-a' }]);
      expect(rowsReadBeforeWrite).toBe(2);
    } else {
      const preview = await services.service.previewCreateContribution({ machineId: 'machine-a', connectionId,
        contributionKey, displayName: null, selectedCandidateId: candidateId });
      expect(preview).toMatchObject({ status: 'success', authoringPreview: { status: 'resolved' } });
      if (preview.status !== 'success' || preview.authoringPreview.status !== 'resolved') throw new Error('Expected authoring preview');
      expect(await services.service.create({ action: 'createContribution', machineId: 'machine-a', connectionId,
        contributionKey, displayName: null, savedSecretId: resourceId, enable: false,
        authoringReview: { candidateId, fingerprint: preview.authoringPreview.fingerprint,
          revision: preview.authoringPreview.revision },
      })).toMatchObject({ status: 'success', created: true });
    }
    const createdBindings = catalog.secretBindingsByConnectionId[connectionId];
    expect(createdBindings?.account?.apiKey ?? createdBindings?.byMachineId?.['machine-a']?.apiKey).toBe(ref);
    expect(referenceReads).toBe(1);
    await expect(services.service.bindSecret({ action: 'bindSecret', machineId: 'machine-a',
      connectionId: 'pc_fresh_secret', credentialSlotId: 'apiKey', savedSecretId: resourceId, scope: 'machine',
    })).resolves.toMatchObject({ status: 'success', credential: { boundMachineIds: ['machine-a'] } });
    expect(catalog.secretBindingsByConnectionId[ProviderConnectionIdSchema.parse('pc_fresh_secret')]?.byMachineId?.['machine-a']?.apiKey).toBe(ref);
    expect(referenceReads).toBe(2);
    expect(materialReads).toBe(0);
    expect(post).toHaveBeenCalledTimes(2);
    materialAvailable = false;
    await expect(services.service.bindSecret({ action: 'bindSecret', machineId: 'machine-a',
      connectionId: 'pc_fresh_secret', credentialSlotId: 'apiKey',
      savedSecretId: 'happier:shared-secret:v1:absent', scope: 'machine',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_secret_unavailable' } });
    materialStatus = 503;
    await expect(services.service.bindSecret({ action: 'bindSecret', machineId: 'machine-a',
      connectionId: 'pc_fresh_secret', credentialSlotId: 'apiKey',
      savedSecretId: 'happier:shared-secret:v1:absent', scope: 'machine',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_secret_unavailable' } });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it.each(['missing', 'ready'] as const)('isolates Home-current credential readiness per connection in Machine descriptions (%s)', async materialState => {
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const { resolveProviderConnectionForMachine } = await import('@/providers/registry');
    const { createRuntimeProviderServices } = await import('@/providers/probe/runtimeServices');
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const credentials: StoredCredentials = { token: 'provider-summary-refusal', encryption: null };
    persistenceBoundary.readStoredCredentials.mockResolvedValue(credentials);
    const connection = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_health', role: 'named',
      displayName: 'Health', displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1,
      source: { kind: 'custom', template: { v: 1, name: 'Health', endpointTemplates: [{ id: 'chat', protocol: 'openai-chat',
        baseUrl: 'https://health.example/v1', capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown',
          statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [{ id: 'bearer',
          protocols: ['openai-chat'], uses: ['probe'], destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } }] },
        catalog: { source: 'probe', manualModelPolicy: 'allowed', probes: [{ endpointTemplateId: 'chat', path: '/models', parser: 'openai-models' }] },
      } } });
    const { defaultsByAgentTargetKey: _defaults, ...empty } = DEFAULT_PROVIDER_SETTINGS_V1;
    const healthyConnection = ProviderConnectionV1Schema.parse({ ...connection, id: 'pc_healthy', displayName: 'Healthy' });
    const ungranted = { ...empty, connections: [connection, healthyConnection] };
    const { OLLAMA_PROVIDER_CONTRIBUTION } = await import('@happier-dev/plugins-ollama');
    const { normalizeLocalServiceScan } = await import('@/daemon/local/services/inventory/scanner');
    const { projectProviderDiscoveryCandidates } = await import('@/providers/discovery/project');
    const pluginId = 'happier.provider.ollama';
    const contributionKey = `${pluginId}/ollama`;
    const registry = { providersByContributionKey: new Map([[contributionKey, {
      provenance: 'first_party' as const, source: { kind: 'bundled' as const }, pluginId,
      identity: { pluginId, localId: 'ollama' }, definition: ProviderContributionV1Schema.parse(OLLAMA_PROVIDER_CONTRIBUTION),
    }]]) };
    const accountGrants = ungranted.connections.map(row => {
      const resolved = resolveProviderConnectionForMachine({ connectionId: row.id, machineId: 'machine-a',
      providerSettings: { ...ungranted, defaultsByAgentTargetKey: {} }, registry,
      dnsEvidenceByEndpointUrl: new Map([['https://health.example/v1', ['1.1.1.1']]]) });
      if (resolved.status !== 'resolved') throw new Error('Expected real custom connection');
      return { v: 1 as const, connectionId: row.id,
        connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 };
    });
    const catalog = { ...ungranted, accountGrants,
      secretBindingsByConnectionId: {
        [connection.id]: { account: { apiKey: 'happier:shared-secret:v1:missing' }, byMachineId: {} },
        [healthyConnection.id]: { account: { apiKey: 'happier:shared-secret:v1:healthy' }, byMachineId: {} },
      } };
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
      savedSecretResources: [], savedSecretCatalogState: 'temporarily_unavailable' });
    mockProviderCatalogReadHttp(catalog);
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const materialReads: unknown[] = [];
    let materialsOnline = false;
    vi.mocked(axios.get).mockImplementation(async (url, options) => {
      if (new URL(String(url)).pathname !== '/v1/account/saved-secrets/resources/materials') return get(url, options);
      const params: unknown = options?.params;
   const resourceIds = params && typeof params === 'object' && 'resourceIds' in params ? params.resourceIds : undefined;
   const requestedIds = Array.isArray(resourceIds) && resourceIds.every(id => typeof id === 'string') ? resourceIds : [];
      materialReads.push(requestedIds);
      if (!materialsOnline) throw new Error('Home materials unavailable');
      return { status: 200, data: {
        resources: (materialState === 'missing' ? ['healthy'] : ['missing', 'healthy'])
          .filter(resourceId => requestedIds.includes(resourceId)).map(resourceId => ({ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
          entry: { ref: `happier:shared-secret:v1:${resourceId}`, source: 'shared_resource', relationship: 'owner',
            name: 'Provider key', kind: 'apiKey', ownerAccountId: 'owner', revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
          storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
            content: { v: 1, name: 'Provider key', kind: 'apiKey', value: 'dummy-provider-value' } }),
        })),
      } };
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }))));
    const { createProviderProbeHttpClient } = await import('@/providers/probe/client');
    const { createProviderRuntimeStateStore } = await import('@/providers/runtimeState/store');
    const runtimeStore = createProviderRuntimeStateStore({ happyHomeDir: configuration.happyHomeDir, machineId: 'machine-a' });
    const readRuntimeState = vi.spyOn(runtimeStore, 'read');
    const runtime = createRuntimeProviderServices({ machineId: 'machine-a', happyHomeDir: configuration.happyHomeDir,
      runtimeStore, registry, featureGate: { isEnabled: () => true }, client: createProviderProbeHttpClient({
        resolveAddresses: async () => ['1.1.1.1'], transport: async () => ({ status: 200,
          headers: { 'content-type': 'application/json' }, body: Buffer.from('{"data":[{"id":"dummy-model"}]}') }),
      }) });
    const machineId = 'machine-a';
    const snapshot = normalizeLocalServiceScan({
      machineId, now: 100, previous: null, workspaces: [],
      listeners: [{ address: '127.0.0.1', port: 11434, protocol: 'tcp' }],
      processes: new Map(),
    });
    const services = createRuntimeProviderConnectionServices({ machineId, credentials,
      happyHomeDir: configuration.happyHomeDir, featureGate: { isEnabled: () => true },
      runtimeSummary: runtime.summary, resolveRegistry: async () => registry,
      resolveAddresses: async hostname => [hostname === '127.0.0.1' ? '127.0.0.1' : '1.1.1.1'],
      discoveryCandidates: ({ registry, connections }) => projectProviderDiscoveryCandidates({ snapshot, registry, connections }),
    });
    await expect(services.describeConnections({ machineId, authoringPreview: {
      connectionId: ProviderConnectionIdSchema.parse('pc_ollama_draft'), contributionKey, displayName: null, selectedCandidateId: null,
    } })).resolves.toMatchObject({ status: 'success',
      discoveryCandidates: [{ contributionKey }], authoringPreview: { status: 'resolved', candidateId: expect.any(String) },
    });
    expect(materialReads).toEqual([]);
    readRuntimeState.mockClear();
    materialsOnline = true;
    const expected = materialState === 'ready'
      ? { connectionId: connection.id, authorized: true, authorizationError: null }
      : { connectionId: connection.id, authorized: false, runtime: { health: 'needs_attention' },
        authorizationError: { code: 'provider_secret_missing', action: 'add_secret', retryable: false } };
    await expect(services.describeConnections({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'success', connections: [expected,
        { connectionId: healthyConnection.id, authorized: true, authorizationError: null }],
    });
    expect(readRuntimeState).toHaveBeenCalledTimes(1);
    expect(materialReads).toEqual([['missing', 'healthy']]);
    materialReads.length = 0;
    await expect(services.describeConnections({ machineId, connectionId: connection.id })).resolves.toMatchObject({
      status: 'success', connections: [expected],
    });
    expect(new Set(materialReads.flat())).toEqual(new Set(['missing']));
  });

  it('describes the admitted saved Provider without requester Account custody', async () => {
    const { createCliProviderActionExecuteV1 } = await import('@/session/actions/cliActionDeps/createCliProviderActionDeps');
    const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
    const { resolveProviderConnectionForMachine } = await import('@/providers/registry');
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const machineId = 'machine-a';
    const installedCredentials: StoredCredentials = { token: 'installed-provider-observer', encryption: null,
      credentialProvenance: 'stored_session' };
    const endpoint = 'https://requester.example/v1';
    const connection = ProviderConnectionV1Schema.parse({
      v: 1, id: 'pc_projected', role: 'named', displayName: 'Requester', displayNameMode: 'custom',
      revision: 0, createdAt: 1, updatedAt: 1,
      source: { kind: 'custom', template: { v: 1, name: 'Requester',
        endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: endpoint,
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      } },
    });
    const registry = { providersByContributionKey: new Map() };
    const providerSettings = { ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [connection] };
    const resolved = resolveProviderConnectionForMachine({ providerSettings, registry, machineId,
      connectionId: connection.id, dnsEvidenceByEndpointUrl: new Map([[endpoint, ['1.1.1.1']]]) });
    if (resolved.status !== 'resolved') throw new Error('Requester fixture did not resolve');
    const { defaultsByAgentTargetKey: _defaults, ...catalog } = providerSettings;
    const projection = projectProviderDescribeV1({ ...catalog,
      connections: [connection, { ...connection, id: ProviderConnectionIdSchema.parse('pc_other'), displayName: 'Other' }],
      machineGrants: [{ v: 1, connectionId: connection.id, machineId,
        connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
        endpointSetFingerprint: resolved.record.endpointSetFingerprint, confirmedAt: 1 }],
    }, { machineId, connectionId: connection.id });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'describe-root', binding: {
      accountId: 'requester', custodianAccountId: 'worker', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId, installationId: 'installation',
      actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1, requestId: 'describe-saved', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId },
    } });
    const context = {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      externalActionExecutionAuthorization: authorization,
      externalRequesterPolicy: { actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
        requestId: authorization.binding.requestId, approvalRequired: false, providerDescribe: projection },
    } satisfies ActionExecutorContext;
    const readAccount = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Unexpected Account read'));
    const runtimeSummary = vi.fn(async () => ({ status: 'error' as const, error: createProviderErrorV1('provider_secret_missing') }));
    const resolveAddresses = vi.fn(async () => ['1.1.1.1']);
    const callMachineAction = vi.fn(async () => { throw new Error('Unexpected fallback Machine call'); });
    const services = createRuntimeProviderConnectionServices({
      machineId, credentials: installedCredentials, happyHomeDir: configuration.happyHomeDir,
      featureGate: { isEnabled: () => true }, runtimeSummary, resolveRegistry: async () => registry, resolveAddresses,
    });
    const describeProviderForRequester: NonNullable<Parameters<typeof createCliProviderActionExecuteV1>[0]['describeProviderForRequester']> =
      services.describeForRequester;
    const execute = createCliProviderActionExecuteV1({
      credentials: installedCredentials, serverId: 'home', serverHttpBaseUrl: 'https://home.test',
      describeProviderForRequester, callMachineAction,
    });
    const request = { actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1, input: { machineId, connectionId: connection.id } };
    const success = { ok: true, result: {
      status: 'success', connections: [{ connectionId: connection.id, authorized: true,
        runtime: { health: 'not_checked' } }], available: [], discoveryCandidates: [], localInstallations: [],
    } };
    const actionResult = await execute(request, context);
    if (!actionResult.ok) throw new Error(actionResult.errorCode);
    const response = DaemonProviderConnectionsDescribeResponseV1Schema.safeParse(actionResult.result);
    const described = response.success ? response.data : undefined;
    expect(described?.status, described?.status === 'error' ? described.error.code : undefined).toBe('success');
    expect(actionResult).toMatchObject(success);

    const readCredentials = vi.fn(async () => null);
    const features = FeaturesResponseSchema.parse({ features: { providers: { enabled: true } },
      capabilities: { serverIdentity: { serverIdentityId: 'home' } } });
    const executor = createCliActionExecutorFromCredentials({
      credentials: installedCredentials, readCredentials, machineId,
      serverId: 'home', serverApiUrl: 'https://home.test', serverIdentityId: 'home',
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features }),
      describeProviderForRequester,
    });
    const { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } =
      await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    let mountedSettingsReads = 0;
    const mountedSnapshot = {
      source: 'network' as const, settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [],
      get scopeKey() {
        mountedSettingsReads++;
        return 'installed-worker-account';
      },
    };
    setActiveAccountSettingsSnapshot(mountedSnapshot);
    expect(getActiveAccountSettingsSnapshot()).toBe(mountedSnapshot);
    mountedSettingsReads = 0;
    try {
      await expect(executor.execute(request.actionId, request.input, context)).resolves.toMatchObject(success);
      expect(mountedSettingsReads).toBe(0);
    } finally {
      clearActiveAccountSettingsSnapshot();
    }
    expect(readCredentials).not.toHaveBeenCalled();

    const unrelated = { ...context, externalRequesterPolicy: { ...context.externalRequesterPolicy, requestId: 'different-request' } };
    const unavailable = createCliProviderActionExecuteV1({ credentials: installedCredentials,
      serverId: 'home', serverHttpBaseUrl: 'https://home.test', callMachineAction });
    const refusal = { ok: true, result: { status: 'error', error: { code: 'provider_authorization_changed' } } };
    await expect(execute(request, unrelated)).resolves.toMatchObject(refusal);
    await expect(unavailable(request, context)).resolves.toMatchObject(refusal);
    expect(resolveAddresses).not.toHaveBeenCalled();
    expect(readAccount).not.toHaveBeenCalled();
    expect(persistenceBoundary.readStoredCredentials).not.toHaveBeenCalled();
    expect(runtimeSummary).not.toHaveBeenCalled();
    expect(callMachineAction).not.toHaveBeenCalled();
  });

  it("turns a guest's Provider with a public address on for the shared Machine alone", async () => {
    const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const { selectProviderConnectionForActionV1 } = await import('@happier-dev/protocol/providers/connections/selectedConnectionV1');
    const machineId = 'shared-machine';
    const credentials: StoredCredentials = { token: 'guest-public-provider', encryption: null };
    const connection = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_public', role: 'named', displayName: 'Mine', displayNameMode: 'custom',
      revision: 0, createdAt: 1, updatedAt: 1, modelSettings: { 'model-a': { temperature: 1 } },
      source: { kind: 'custom', template: { v: 1, name: 'Mine',
        endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'https://provider.example/v1', publicHeaders: { 'x-workspace': 'guest-workspace' },
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' } } } });
    const resolveAddresses = async () => ['1.1.1.1'];
    const registry = { providersByContributionKey: new Map() };
    const resolved = resolveProviderConnectionForMachine({ providerSettings: { ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [connection] },
      registry, machineId, connectionId: connection.id, dnsEvidenceByEndpointUrl: new Map([['https://provider.example/v1', ['1.1.1.1']]]) });
    if (resolved.status !== 'resolved') throw new Error('Public Provider did not resolve');
    const { defaultsByAgentTargetKey: _defaults, ...empty } = DEFAULT_PROVIDER_SETTINGS_V1;
    // On for all of the guest's own Machines.
    const catalog = { ...empty, connections: [connection], accountGrants: [{ v: 1 as const, connectionId: connection.id,
      connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 }] };
    mockProviderCatalogReadHttp(catalog);
    const selected = selectProviderConnectionForActionV1({ connectionId: connection.id, machineId, snapshot: { status: 'ready', revision: 1, catalog } });
    if (!selected.ok) throw new Error(selected.error.code);
    const on = (selectedProviderConnection?: typeof selected.selectedProviderConnection) => createRuntimeProviderConnectionServices({ machineId, credentials,
      happyHomeDir: configuration.happyHomeDir, featureGate: { isEnabled: () => true }, resolveRegistry: async () => registry, resolveAddresses,
      runtimeSummary: async () => ({ status: 'success', probeObservationIdentity: ProviderProbeObservationIdentityV1Schema.parse('probe-observation:v1:fixture-current-facts'),
        summary: { health: 'not_checked', modelCount: null, checkedAt: null, endpoints: [] } }),
      operationContext: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
        machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', role: 'use' },
        // With a selected Provider, the shared Machine gets that one and none of the guest's settings.
        ...(selectedProviderConnection ? { selectedProviderConnection, settingsWithheld: true, snapshot: null } : { snapshot: { source: 'network',
          settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
          settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) } }) }) });
    const off = { scope: 'machine', authorized: false, authorizationError: { code: 'provider_not_enabled_on_machine' },
      grants: { accountState: 'absent', machineState: 'absent' } };
    // A plain Account's own catalog and the sealed list say the same: not on there yet.
    await expect(on().describeConnections({ machineId })).resolves.toMatchObject({ status: 'success', connections: [off] });
    const list = projectProviderDescribeV1(catalog, { machineId });
    await expect(on().describeForRequester(machineId, list)).resolves.toMatchObject({ status: 'success', connections: [off] });
    // The list names the Provider. Its headers and model settings wait until the guest uses it there.
    expect(JSON.stringify(list)).toContain('https://provider.example/v1');
    expect(JSON.stringify(list)).not.toMatch(/guest-workspace|temperature/);

    const enabled = await on(selected.selectedProviderConnection).mutateConnection({ action: 'setEnabled', scope: 'machine', enabled: true, machineId, connectionId: connection.id });
    expect(enabled).toMatchObject({ status: 'success', connection: { authorized: true }, machineGrant: { machineId, connectionId: connection.id } });
    if (enabled.status !== 'success' || !('machineGrant' in enabled) || !enabled.machineGrant) throw new Error('Expected the grant for the guest');
    await expect(on().describeForRequester(machineId, projectProviderDescribeV1({ ...catalog, machineGrants: [enabled.machineGrant] }, { machineId })))
      .resolves.toMatchObject({ status: 'success', connections: [{ scope: 'machine', authorized: true, grants: { machineState: 'valid' } }] });
  });

  it('returns an acknowledged Machine grant while Home reads recover', async () => {
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const { refreshDemandedActiveProviderConnectionsCatalog } = await import('@/providers/settings/hydrate');
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const { ProviderConnectionsRowMutationV1Schema } = await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
    const credentials: StoredCredentials = { token: 'machine-provider-grant', encryption: null };
    const machineId = 'machine-a';
    const connection = ProviderConnectionV1Schema.parse({
      v: 1, id: 'pc_local_grant', role: 'named', displayName: 'Local', displayNameMode: 'custom',
      revision: 0, createdAt: 1, updatedAt: 1,
      source: { kind: 'custom', template: { v: 1, name: 'Local',
        endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:22434/v1',
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' } } },
    });
    const { defaultsByAgentTargetKey: _defaults, ...empty } = DEFAULT_PROVIDER_SETTINGS_V1;
    let catalog: ProviderConnectionsCatalogV1 = { ...empty, connections: [connection] };
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog } });
    persistenceBoundary.readStoredCredentials.mockResolvedValue(credentials);
    mockProviderCatalogReadHttp(catalog);
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
      const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
      if (mutation.content?.t !== 'plain') throw new Error('Expected a Plain catalog');
      catalog = mutation.content.v;
      vi.mocked(axios.get).mockRejectedValue(new Error('Home unavailable'));
      return { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
    });
    const services = createRuntimeProviderConnectionServices({ machineId, credentials,
      happyHomeDir: configuration.happyHomeDir, featureGate: { isEnabled: () => true },
      runtimeSummary: async () => ({ status: 'success',
        probeObservationIdentity: ProviderProbeObservationIdentityV1Schema.parse('probe-observation:v1:fixture-current-facts'),
        summary: { health: 'not_checked', modelCount: null, checkedAt: null, endpoints: [] } }),
      resolveRegistry: async () => ({ providersByContributionKey: new Map() }),
    });
    const describe = () => services.describeConnections({ machineId, connectionId: connection.id });
    await expect(describe()).resolves.toMatchObject({
      status: 'success', connections: [{ grants: { machineState: 'absent' } }],
    });
    await expect(services.mutateConnection({
      action: 'setEnabled', scope: 'machine', enabled: true, machineId, connectionId: connection.id,
    })).resolves.toMatchObject({
      status: 'success', connection: { grants: { machineState: 'valid' } },
    });
    expect(catalog.machineGrants).toMatchObject([{ machineId, connectionId: connection.id }]);
    mockProviderCatalogReadHttp(catalog, 2);
    await refreshDemandedActiveProviderConnectionsCatalog({ token: credentials.token });
    await expect(describe()).resolves.toMatchObject({
      status: 'success', connections: [{ grants: { machineState: 'valid' } }],
    });
    expect(post).toHaveBeenCalledOnce();
  });

  it('resolves each eligible hostname once per Machine Describe and keeps each row', async () => {
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const credentials: StoredCredentials = { token: 'provider-describe-hosts', encryption: null };
    const custom = (id: string, url: string) => ProviderConnectionV1Schema.parse({
      v: 1, id, role: 'named', displayName: id, displayNameMode: 'custom',
      revision: 0, createdAt: 1, updatedAt: 1,
      source: { kind: 'custom', template: { v: 1, name: id,
        endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: url,
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' } },
      },
    });
    const first = custom('pc_first', 'https://shared.example/first');
    const second = custom('pc_second', 'https://shared.example/second');
    const missing = custom('pc_missing', 'https://missing.example/v1');
    const managed = ProviderConnectionV1Schema.parse({
      v: 1, id: 'pc_managed', role: 'named', displayName: 'Managed', displayNameMode: 'custom',
      revision: 0, createdAt: 1, updatedAt: 1,
      source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' },
      deployment: { kind: 'managedLocal' },
    });
    const { defaultsByAgentTargetKey: _defaults, ...empty } = DEFAULT_PROVIDER_SETTINGS_V1;
    const catalog = { ...empty, connections: [first, second, missing, managed] };
    setActiveAccountSettingsSnapshot({
      source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
    });
    persistenceBoundary.readStoredCredentials.mockResolvedValue(credentials);
    mockProviderCatalogReadHttp(catalog);
    const resolveAddresses = vi.fn(async (hostname: string) => {
      if (hostname === 'missing.example') throw new Error('ENOTFOUND');
      return ['1.1.1.1'];
    });
    const machineId = 'machine-a';
    const services = createRuntimeProviderConnectionServices({
      machineId, credentials, happyHomeDir: configuration.happyHomeDir,
      featureGate: { isEnabled: () => true },
      runtimeSummary: async () => ({ status: 'error', error: createProviderErrorV1('provider_secret_missing') }),
      resolveRegistry: async () => ({ providersByContributionKey: new Map() }),
      resolveAddresses,
    });
    await expect(services.describeConnections({ machineId, connectionId: second.id })).resolves.toMatchObject({
      status: 'success', connections: [{ connectionId: second.id }],
    });
    expect(resolveAddresses.mock.calls).toEqual([['shared.example']]);

    resolveAddresses.mockClear();
    await expect(services.describeConnections({ machineId })).resolves.toMatchObject({
      status: 'success',
      connections: catalog.connections.map(connection => ({ connectionId: connection.id })),
    });
    expect(resolveAddresses.mock.calls.map(([hostname]) => hostname).sort()).toEqual(['missing.example', 'shared.example']);
  });

  it('reuses the settled catalog across descriptions and reopens it on a change signal', async () => {
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const { refreshDemandedActiveProviderConnectionsCatalog } = await import('@/providers/settings/hydrate');
    const credentials: StoredCredentials = { token: 'provider-describe-overlap', encryption: null };
    const { defaultsByAgentTargetKey: _defaults, ...catalog } = DEFAULT_PROVIDER_SETTINGS_V1;
    const connection = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_deleted', role: 'named',
      displayName: 'Deleted', displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1,
      source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' }, deployment: { kind: 'managedLocal' } });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      providerConnectionsCatalog: { status: 'ready', revision: 0, catalog: { ...catalog, connections: [connection] } } });
    persistenceBoundary.readStoredCredentials.mockResolvedValue(credentials);
    mockProviderCatalogReadHttp({ ...catalog, connections: [connection] });
    const rowReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) =>
      new URL(String(url)).pathname === '/v1/account/entity-rows/provider-connections').length;
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const services = createRuntimeProviderConnectionServices({ machineId: 'machine-a', credentials,
      happyHomeDir: configuration.happyHomeDir, featureGate: { isEnabled: () => true },
      runtimeSummary: async () => ({ status: 'error', error: createProviderErrorV1('provider_secret_missing') }), resolveRegistry: async () => ({ providersByContributionKey: new Map() }) });
    const describe = () => services.describeConnections({ machineId: 'machine-a', connectionId: connection.id });
    for (let i = 0; i < 2; i++) {
      await expect(describe()).resolves.toMatchObject({ status: 'success', connections: [{ connectionId: connection.id }] });
    }
    expect(rowReads()).toBe(0);
    mockProviderCatalogReadHttp(catalog);
    await refreshDemandedActiveProviderConnectionsCatalog({ token: credentials.token });
    await expect(describe()).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_connection_not_found', connectionId: connection.id },
    });
    expect(rowReads()).toBe(1);
  });

  it('reads admitted gateway custody without activation and leaves unavailable authority unchecked', async () => {
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const activeRegistry = await runtimeRegistry(async () => { throw new Error('Description cannot activate plugins'); });
    const { pluginReloadController: controller } = await import('@/plugins/runtime/reload/singleton');
    await controller.adoptPreparedRuntimeRegistry({ registry: activeRegistry, changedPluginIds: [], durableRevision: 1,
      runningSessionDisposition: 'retainRunningSessions' });
    const credentials: StoredCredentials = { token: 'gateway-read-test', encryption: null };
    const { defaultsByAgentTargetKey: _defaults, ...catalog } = DEFAULT_PROVIDER_SETTINGS_V1;
    const connection = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_gateway', role: 'named',
      displayName: 'Gateway', displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1,
      source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' }, deployment: { kind: 'managedLocal' } });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: { ...catalog, connections: [connection] } } });
    mockProviderCatalogReadHttp({ ...catalog, connections: [connection] });
    const definition = ProviderContributionV1Schema.parse({ v: 1, id: 'gateway', name: 'Gateway', kind: 'aggregator',
      endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:9000/v1',
        capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
      catalog: { source: 'manual', manualModelPolicy: 'allowed' }, connectedAccounts: [{ purpose: 'upstream', required: false,
          service: { pluginId: 'happier.connected-account.openai', localId: 'openai' } }], managedRuntime: { kind: 'managed',
        endpointTemplateIds: ['chat'],  } });
    const { createMachineSharedProviderGatewayResolver } = await import('@/daemon/machine/bootstrapMachineSyncRuntime');
    let accountId: string | null = 'current-account';
    const resolveSharedGateway = createMachineSharedProviderGatewayResolver({ machineId: 'machine-a',
      readAccountId: () => accountId, readOrigin: async () => ({ serverIdentityId: 'current-home', machineId: 'machine-a' }) });
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const services = createRuntimeProviderConnectionServices({ machineId: 'machine-a', credentials,
      happyHomeDir: configuration.happyHomeDir, featureGate: { isEnabled: () => true }, resolveSharedGateway,
      runtimeSummary: async () => ({ status: 'error', error: createProviderErrorV1('provider_secret_missing') }),
      resolveRegistry: async () => ({ providersByContributionKey: new Map([['acme.gateway/gateway', {
        provenance: 'first_party' as const, source: { kind: 'bundled' as const }, pluginId: 'acme.gateway',
        identity: { pluginId: 'acme.gateway', localId: 'gateway' }, definition,
      }]]) }),
    });
    try {
      expect(await services.describeConnections({ machineId: 'machine-a', connectionId: connection.id })).toMatchObject({
        status: 'success', connections: [{ runtime: { gateway: { status: 'idle', reachability: 'not_checked' } } }],
      });
      accountId = null;
      expect(await services.describeConnections({ machineId: 'machine-a', connectionId: connection.id })).toMatchObject({
        status: 'success', connections: [{ runtime: { gateway: { status: 'not_checked', reachability: 'not_checked' } } }],
      });
      accountId = 'current-account';
      await controller.shutdown({ timeoutMs: 0 });
      expect(await services.describeConnections({ machineId: 'machine-a', connectionId: connection.id })).toMatchObject({
        status: 'success', connections: [{ runtime: { gateway: { status: 'not_checked', reachability: 'not_checked' } } }],
      });
    } finally { await controller.shutdown({ timeoutMs: 0 }); }
  });

  it.each(['bundled', 'installed'] as const)(
    'creates from the explicit Machine review of the %s OpenRouter declaration', async source => {
      const { pluginReloadController: controller } = await import('@/plugins/runtime/reload/singleton');
      const { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
      const { createPluginManifestV2Fixture } = await import('@/plugins/testkit/manifestV2Fixture');
      const { resolveMergedContributionRegistry } = await import('@/plugins/projection/registry/merged');
      const { resolveCliFeatureDecision } = await import('@/features/featureDecisionService');
      const { createRuntimeProviderServices } = await import('@/providers/probe/runtimeServices');
      const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
      const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
      const pluginId = 'happier.provider.openrouter';
      const contributionKey = 'happier.provider.openrouter/openrouter';
      persistenceBoundary.readStoredCredentials.mockResolvedValue(null);
      const bundled = await createAdmittedPluginRuntimeFixture({ controller, runtimeOptions: { pluginIds: [pluginId] } });
      onTestFinished(() => bundled.dispose());
      const definition = bundled.registry.contributes.providersByContributionKey.get(contributionKey)?.definition;
      const endpoint = definition?.endpointTemplates[0];
      if (!definition || !endpoint?.baseUrl) throw new Error('Missing bundled OpenRouter endpoint');

      const credentials: StoredCredentials = { token: 'provider-account-authoring', encryption: null };
      persistenceBoundary.readStoredCredentials.mockResolvedValue(credentials);
      const { defaultsByAgentTargetKey: _defaults, ...empty } = DEFAULT_PROVIDER_SETTINGS_V1;
      let catalog: ProviderConnectionsCatalogV1 = empty;
      setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
        settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        providerConnectionsCatalog: { status: 'ready', revision: 1, catalog } });
      mockProviderCatalogReadHttp(catalog);
      vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        expect(new URL(String(url)).pathname).toBe('/v1/account/entity-rows/provider-connections');
        const { ProviderConnectionsRowMutationV1Schema } = await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
        const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
        if (mutation.content?.t !== 'plain') throw new Error('Expected a plain Account catalog');
        catalog = mutation.content.v;
        mockProviderCatalogReadHttp(catalog, 2);
        return { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
      });
      const features = FeaturesResponseSchema.parse({ features: { providers: { enabled: true } }, capabilities: {} });
      const machine = { machineId: 'machine-a', happyHomeDir: configuration.happyHomeDir,
        featureGate: { isEnabled: (featureId: 'providers' | 'providers.localDiscovery') =>
          resolveCliFeatureDecision({ featureId, env: {}, serverSnapshot: { status: 'ready', features } }).state === 'enabled' } };
      const runtime = createRuntimeProviderServices(machine);
      const services = createRuntimeProviderConnectionServices({ ...machine, credentials, runtimeSummary: runtime.summary });
      const connectionId = ProviderConnectionIdSchema.parse('pc_openrouter_review');
      const review = async (normalizedUrl: string) => {
        const response = await services.describeConnections({ machineId: machine.machineId, authoringPreview: {
          connectionId, contributionKey, displayName: null, selectedCandidateId: null, endpointOverrides: [],
        } });
        expect(response).toMatchObject({ status: 'success', authoringPreview: { status: 'resolved', scope: 'account',
          candidateId: null, endpoints: expect.arrayContaining([expect.objectContaining({ endpointTemplateId: endpoint.id, normalizedUrl })]) } });
        if (response.status !== 'success' || response.authoringPreview?.status !== 'resolved') throw new Error('Expected Account review');
        return response.authoringPreview;
      };
      const create = (preview: Awaited<ReturnType<typeof review>>) => services.mutateConnection({
        action: 'createContribution', machineId: machine.machineId, connectionId: preview.connectionId,
        contributionKey, displayName: null, savedSecretId: null, enable: false,
        authoringReview: { candidateId: preview.candidateId, fingerprint: preview.fingerprint, revision: preview.revision, endpointOverrides: [] },
      });
      let baseUrl: string = endpoint.baseUrl;
      let preview = await review(baseUrl);
      if (source === 'installed') {
        baseUrl = 'https://installed.example.test/v1';
        const installed = await createAuthoredAdmittedPluginRuntimeFixture({
          controller, happyHomeDir: bundled.happyHomeDir, coldStart: true,
          plugins: [{ manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { providers: [{
            ...definition, endpointTemplates: definition.endpointTemplates.map(item => item.id === endpoint.id ? { ...item, baseUrl } : item),
          }] } }), files: { 'daemon.mjs': 'export function activate() {}' } }],
          resolveContributes: happyHomeDir => resolveMergedContributionRegistry({ happyHomeDir, pluginIds: [pluginId],
            accountStorageDependencies: { readCredentials: async () => null, resolveBaseUrl: () => 'https://account.example.test' } }),
        });
        onTestFinished(() => installed.dispose());
        await expect(create(preview)).resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
        expect(catalog.connections).toHaveLength(0);
        preview = await review(baseUrl);
      }
      await expect(create(preview)).resolves.toMatchObject({ status: 'success', created: true, connection: {
        connectionId, endpoints: expect.arrayContaining([expect.objectContaining({ endpointTemplateId: endpoint.id, baseUrl })]),
      } });
      expect(catalog.connections).toMatchObject([{ id: connectionId, source: { kind: 'contribution', contributionKey } }]);
    });

  it('saves Account authoring without resolving machine endpoints or runtime state', async () => {
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const credentials: StoredCredentials = { token: 'provider-account-daemon-edit', encryption: null };
    const { defaultsByAgentTargetKey: _defaults, ...empty } = DEFAULT_PROVIDER_SETTINGS_V1;
    let catalog: ProviderConnectionsCatalogV1 = { ...empty, connections: [ProviderConnectionV1Schema.parse({
      v: 1, id: 'pc_account', role: 'named', displayName: 'Original', displayNameMode: 'custom', revision: 0,
      createdAt: 1, updatedAt: 1, source: { kind: 'custom', template: { v: 1, name: 'Account Provider',
        endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'https://account-provider.invalid/v1',
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' } } },
    })] };
    let revision = 7;
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      providerConnectionsCatalog: { status: 'ready', revision, catalog } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
        status: 'present', revision, content: { t: 'plain', v: catalog } } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 4, content: { t: 'plain', v: {} } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      const history = emptyAccountSettingsHistoryCaptureResponse(path);
      if (history) return history;
      throw new Error(`Unexpected daemon Account Provider read: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
      const { ProviderConnectionsRowMutationV1Schema } = await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
      const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
      if (mutation.content?.t !== 'plain') throw new Error('Plain Account must keep a Plain catalog');
      catalog = mutation.content.v;
      revision += 1;
      return { status: 200, data: { status: 'updated', revision, cursor: revision } };
    });
    const resolveAddresses = vi.fn(async (): Promise<never> => { throw new Error('Account authoring cannot perform DNS'); });
    const runtimeSummary = vi.fn(async (): Promise<never> => { throw new Error('Account authoring cannot run a Provider'); });
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const services = createRuntimeProviderConnectionServices({ machineId: 'machine-a', credentials,
      happyHomeDir: configuration.happyHomeDir, featureGate: { isEnabled: () => true }, runtimeSummary,
      resolveRegistry: async () => ({ providersByContributionKey: new Map() }), resolveAddresses });
    expect(await services.mutateConnection({ action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_account'),
      expectedRevision: 0, displayName: 'Edited Account' })).toMatchObject({ status: 'success', connection: { displayName: 'Edited Account' } });
    expect(catalog.connections[0]?.displayName).toBe('Edited Account');
    expect(resolveAddresses).not.toHaveBeenCalled();
    expect(runtimeSummary).not.toHaveBeenCalled();

    const source = catalog.connections[0]!.source;
    if (source.kind !== 'custom') throw new Error('Expected custom Provider fixture');
    const get = vi.mocked(axios.get);
    const post = vi.mocked(axios.post);
    get.mockClear();
    post.mockClear();
    await expect(services.mutateConnection({ action: 'createCustom', machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_new_account'), template: source.template,
      savedSecretId: null, manualModels: [], enable: false })).resolves.toMatchObject({ status: 'success', created: true,
      connection: { connectionId: 'pc_new_account' } });
    expect(get.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/account/entity-rows/provider-connections'))
      .toHaveLength(2);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each(['none', 'row', 'history'] as const)('loads the Provider row through the admitted HTTP boundary during source cleanup and recovery (outage: %s)', async outage => {
    const { setActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const credentials: StoredCredentials = { token: 'provider-runtime-row-test', encryption: null };
    let historyUnavailable = outage === 'history';
    let raw: Readonly<Record<string, unknown>> = historyUnavailable ? { providerSettingsV1: DEFAULT_PROVIDER_SETTINGS_V1 } : {};
    let settingsVersion = 4;
    setActiveAccountSettingsSnapshot({
      source: 'network', settings: AccountSettingsSchema.parse(raw), rawSettings: raw,
      settingsVersion, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey(credentials),
    });
    const { defaultsByAgentTargetKey: _defaults, ...emptyCatalog } = DEFAULT_PROVIDER_SETTINGS_V1;
    let catalog = { ...emptyCatalog, connections: [ProviderConnectionV1Schema.parse({
      v: 1, id: 'pc_row', role: 'named', displayName: 'Row Provider', displayNameMode: 'custom',
      revision: 0, createdAt: 1, updatedAt: 1, source: { kind: 'custom', template: {
        v: 1, name: 'Row Provider', endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'https://row-provider.invalid/v1',
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      } },
    })] };
    let rowAvailable = outage !== 'row';
    let rowRevision = 7;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === '/v1/account/entity-rows/provider-connections') {
        if (!rowAvailable) throw new Error('Temporary Home outage');
        return { status: 200, data: { status: 'present', revision: rowRevision, content: { t: 'plain', v: catalog } } };
      }
      if (path === '/v2/account/settings') return { status: 200, data: { version: settingsVersion, content: { t: 'plain', v: raw } } };
      if (path === '/v2/account/settings/history') return { status: historyUnavailable ? 503 : 200, data: { snapshots: [] } };
      const historyResponse = emptyAccountSettingsHistoryCaptureResponse(path);
      if (historyResponse) return historyResponse;
      throw new Error(`Unexpected Provider HTTP boundary: ${path}`);
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (outage !== 'history' || new URL(String(url)).pathname !== '/v2/account/settings') {
        throw new Error('Unexpected Provider row read mutation');
      }
      const mutation = AccountSettingsV2UpdateRequestSchema.parse(body);
      if (mutation.content?.t !== 'plain' || mutation.expectedVersion !== settingsVersion) {
        throw new Error('Expected a Plain settings update at the current version');
      }
      raw = mutation.content.v;
      settingsVersion++;
      return { status: 200, data: { success: true, version: settingsVersion } };
    });
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const { createRuntimeProviderServices } = await import('@/providers/probe/runtimeServices');
    const registry = { providersByContributionKey: new Map() };
    const runtime = createRuntimeProviderServices({ machineId: 'machine-a', registry,
      featureGate: { isEnabled: () => true }, happyHomeDir: configuration.happyHomeDir });
    const services = createRuntimeProviderConnectionServices({
      machineId: 'machine-a', credentials, happyHomeDir: configuration.happyHomeDir,
      featureGate: { isEnabled: (featureId) => featureId === 'providers' },
      runtimeSummary: runtime.summary,
      resolveRegistry: async () => registry,
      resolveAddresses: async () => ['1.1.1.1'],
    });
    if (outage === 'row') {
      await expect(services.describeConnections({ machineId: 'machine-a' })).resolves.toMatchObject({
        status: 'error', error: { code: 'provider_catalog_unavailable' },
      });
      rowAvailable = true;
    }
    const result = await services.describeConnections({ machineId: 'machine-a' });
    expect(result, JSON.stringify({ catalog: getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog,
      httpPaths: get.mock.calls.map(call => new URL(String(call[0])).pathname) })).toMatchObject({
      status: 'success', connections: [{ connectionId: 'pc_row', displayName: 'Row Provider' }],
    });
    if (outage !== 'history') expect(post).not.toHaveBeenCalled();
    if (outage === 'row') return;
    const { refreshDemandedActiveProviderConnectionsCatalog } = await import('@/providers/settings/hydrate');
    persistenceBoundary.readStoredCredentials.mockResolvedValue(credentials);
    if (outage === 'none') {
      rowRevision += 1;
      catalog = { ...catalog, connections: catalog.connections.map(connection => ({ ...connection,
        revision: connection.revision + 1, displayName: 'Current Row Provider' })) };
      await refreshDemandedActiveProviderConnectionsCatalog({ token: credentials.token });
      expect(await services.describeConnections({ machineId: 'machine-a' })).toMatchObject({
        status: 'success', connections: [{ connectionId: 'pc_row', revision: 1, displayName: 'Current Row Provider' }],
      });
      return;
    }
    await vi.waitFor(() => expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog).toMatchObject({
      status: 'ready', cleanup: { status: 'cleanup-pending', reason: 'history-incomplete' },
    }));
    const historyReads = () => get.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v2/account/settings/history');
    expect(historyReads()).toHaveLength(1);
    expect(raw).not.toHaveProperty('providerSettingsV1');
    historyUnavailable = false;
    await refreshDemandedActiveProviderConnectionsCatalog({ token: credentials.token });
    expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog).toMatchObject({
      status: 'ready', cleanup: { status: 'complete' },
    });
    expect(historyReads()).toHaveLength(2);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('describes token-only account connections without starting Agent activation and releases the active registry lease', async () => {
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const neverSettles = new Promise<never>(() => {});
    const activateContributionsOnDemand = vi.fn(() => neverSettles);
    const activeRegistry = await runtimeRegistry(activateContributionsOnDemand);
    const replacementRegistry = await runtimeRegistry(async () => []);
    const controller = createPluginReloadController();
    await controller.adoptPreparedRuntimeRegistry({
      registry: activeRegistry,
      changedPluginIds: [],
      durableRevision: 1,
      runningSessionDisposition: 'retainRunningSessions',
    });
    vi.doMock('@/plugins/runtime/reload/singleton', () => ({
      pluginReloadController: controller,
    }));

    const credentials: StoredCredentials = {
      token: 'provider-runtime-services-test',
      encryption: null,
    };
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey(credentials),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: (() => {
        const { defaultsByAgentTargetKey: _defaults, ...catalog } = DEFAULT_PROVIDER_SETTINGS_V1;
        return catalog;
      })() },
    });
    const { defaultsByAgentTargetKey: _defaults, ...catalog } = DEFAULT_PROVIDER_SETTINGS_V1;
    mockProviderCatalogReadHttp(catalog);

    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const services = createRuntimeProviderConnectionServices({
      machineId: 'machine-a',
      credentials,
      happyHomeDir: configuration.happyHomeDir,
      featureGate: {
        isEnabled: (featureId) => featureId === 'providers',
      },
      runtimeSummary: async () => ({ status: 'error', error: createProviderErrorV1('provider_secret_missing') }),
      resolveRegistry: async () => ({ providersByContributionKey: new Map() }),
    });
    const timeout = Symbol('timeout');
    const result = await Promise.race([
      services.describeConnections({ machineId: 'machine-a' }),
      new Promise<typeof timeout>((resolve) => {
        setTimeout(() => resolve(timeout), 50);
      }),
    ]);

    expect(result).not.toBe(timeout);
    expect(result).toMatchObject({ status: 'success', connections: [], available: [] });
    expect(activateContributionsOnDemand).not.toHaveBeenCalled();

    await controller.adoptPreparedRuntimeRegistry({
      registry: replacementRegistry,
      changedPluginIds: [],
      durableRevision: 2,
      runningSessionDisposition: 'retainRunningSessions',
    });
    expect(activeRegistry.dispose).toHaveBeenCalledOnce();
    await controller.shutdown({ timeoutMs: 0 });
  });

  it.each(['applied', 'conflict', 'outcome_unknown'] as const)('applies one Provider row mutation or preserves its typed refusal (%s)', async outcome => {
    const { setActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const credentials: StoredCredentials = {
      token: 'provider-runtime-services-cas-test',
      encryption: null,
    };
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      rawSettings: {},
      settingsVersion: 3,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey(credentials),
    });
    const { defaultsByAgentTargetKey: _defaults, ...empty } = DEFAULT_PROVIDER_SETTINGS_V1;
    let catalog = { ...empty, connections: [ProviderConnectionV1Schema.parse({
      v: 1, id: 'pc_gateway', role: 'default', source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' },
      displayName: 'Gateway', displayNameMode: 'automatic', revision: 0, createdAt: 1, updatedAt: 1,
    })] };
    let revision = 7;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: 3, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
        status: 'present', revision, content: { t: 'plain', v: catalog },
      } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 3, content: { t: 'plain', v: {} } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      const historyResponse = emptyAccountSettingsHistoryCaptureResponse(path);
      if (historyResponse) return historyResponse;
      throw new Error(`Unexpected Provider HTTP boundary: ${path}`);
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async () => {
      if (outcome === 'conflict') return { status: 409, data: { status: 'conflict', revision: 8 } };
      catalog = { ...catalog, connections: [] };
      revision = 8;
      if (outcome === 'outcome_unknown') throw new Error('ACK lost after dispatch');
      return { status: 200, data: { status: 'updated', revision, cursor: revision } };
    });
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const { createRuntimeProviderServices } = await import('@/providers/probe/runtimeServices');
    const registry = { providersByContributionKey: new Map() };
    const runtime = createRuntimeProviderServices({ machineId: 'machine-a', registry,
      featureGate: { isEnabled: () => true }, happyHomeDir: configuration.happyHomeDir });
    const { service } = createRuntimeProviderConnectionServices({
      machineId: 'machine-a',
      credentials,
      happyHomeDir: configuration.happyHomeDir,
      featureGate: { isEnabled: (featureId) => featureId === 'providers' },
      runtimeSummary: runtime.summary,
      resolveRegistry: async () => registry,
    });

    await expect(service.delete({
      action: 'delete',
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
    })).resolves.toEqual(outcome === 'applied' ? { status: 'success', connectionId: 'pc_gateway' } : {
      status: 'error', error: createProviderErrorV1(outcome === 'conflict'
        // 832a9f96bd52: the Account owner carries the affected connection on conflicts.
        ? 'provider_connection_changed' : 'provider_rpc_mutation_outcome_unknown', outcome === 'conflict'
          ? { connectionId: 'pc_gateway' } : { machineId: 'machine-a' }),
    });
    expect(post).toHaveBeenCalledOnce();
    expect(new URL(String(post.mock.calls[0]?.[0])).pathname).toBe('/v1/account/entity-rows/provider-connections');
    expect(post.mock.calls[0]?.[1]).toMatchObject({ expectedRevision: 7, content: { t: 'plain', v: { connections: [] } } });
    expect(catalog.connections).toHaveLength(outcome === 'conflict' ? 1 : 0);
    expect(getActiveAccountSettingsSnapshot()).toMatchObject({ settingsVersion: 3, rawSettings: {} });
  });
  it('binds prepared material through one canonical resource and Provider row transaction despite unrelated Settings drift', async () => {
    const { setActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const credentials: StoredCredentials = {
      token: `e30.${Buffer.from(JSON.stringify({ sub: 'provider-account' })).toString('base64url')}.signature`, encryption: null,
    };
    persistenceBoundary.readStoredCredentials.mockResolvedValue(credentials);
    const raw = { preferredLanguage: 'fr', futureSibling: { preserved: true } };
    const { defaultsByAgentTargetKey: _defaults, ...empty } = DEFAULT_PROVIDER_SETTINGS_V1;
    let catalog: ProviderConnectionsCatalogV1 = { ...empty, connections: [ProviderConnectionV1Schema.parse({
      v: 1, id: 'pc_prepared', role: 'named', displayName: 'Prepared Provider', displayNameMode: 'custom',
      revision: 0, createdAt: 1, updatedAt: 1, source: { kind: 'custom', template: {
        v: 1, name: 'Prepared Provider', endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'https://prepared-provider.invalid/v1',
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        credential: { kind: 'apiKey', required: true, transports: [{ id: 'bearer', protocols: ['openai-chat'], uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } }] },
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      } },
    })] };
    let revision = 7;
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse(raw), rawSettings: raw,
      settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      providerConnectionsCatalog: { status: 'ready', revision, catalog } });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({
      features: { teams: { enabled: true } }, capabilities: {} }))));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        settingsVersion: 9, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
        status: 'present', revision, content: { t: 'plain', v: catalog },
      } };
      if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 9, content: { t: 'plain', v: raw } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      const historyResponse = emptyAccountSettingsHistoryCaptureResponse(path);
      if (historyResponse) return historyResponse;
      throw new Error(`Unexpected prepared Provider HTTP boundary: ${path}`);
    });
    let observed: ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse> | undefined;
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v1/account/saved-secrets/resources/promote');
      observed = SharedSavedSecretPromoteInputV1Schema.parse(body);
      const opened = openProviderConnectionsContentV1({ mode: 'plain', material: null,
        content: observed.catalogMutations?.providerConnections?.content });
      if (opened.status !== 'opened') throw new Error('fixture_unopenable_provider_mutation');
      catalog = opened.catalog;
      revision = 8;
      return { status: 200, data: { resourceId: observed.resourceId, settingsVersion: 9 } };
    });
    const { createRuntimeProviderConnectionServices } = await import('./runtimeServices');
    const { createRuntimeProviderServices } = await import('@/providers/probe/runtimeServices');
    const registry = { providersByContributionKey: new Map() };
    const runtime = createRuntimeProviderServices({ machineId: 'machine-a', registry,
      featureGate: { isEnabled: () => true }, happyHomeDir: configuration.happyHomeDir });
    const { service } = createRuntimeProviderConnectionServices({ machineId: 'machine-a', credentials,
      happyHomeDir: configuration.happyHomeDir, featureGate: { isEnabled: featureId => featureId === 'providers' },
      runtimeSummary: runtime.summary, resolveRegistry: async () => registry, resolveAddresses: async () => ['1.1.1.1'] });
    const record = SavedSecretSchema.parse({ id: 'draft-provider-key', name: 'Provider key', kind: 'apiKey',
      createdAt: 1, updatedAt: 1, encryptedValue: { _isSecretValue: true, value: 'provider-private' } });
    await expect(service.bindSecret({ action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_prepared',
      credentialSlotId: 'apiKey', savedSecretId: record.id, scope: 'account', preparedSavedSecret: { id: record.id, record },
    })).resolves.toMatchObject({ status: 'success', connectionId: 'pc_prepared', credential: { accountBound: true } });
    if (!observed) throw new Error('fixture_missing_atomic_provider_request');
    const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: 'provider-account',
      source: { kind: 'personal-saved-secret', secretId: record.id } });
    const ref = `happier:shared-secret:v1:${resourceId}`;
    expect(observed).toMatchObject({ resourceId, nextSettings: null, profileMutations: [],
      referenceCensus: { scope: 'catalogs', accountMode: 'plain', catalogs: { providerConnections: 7 } },
      catalogMutations: { providerConnections: { expectedRevision: 7, referencedSavedSecretIds: [ref],
        savedSecretRevisions: [{ resourceId, expectedRevision: 1 }] } } });
    expect(observed).not.toHaveProperty('expectedSettingsVersion');
    expect(openSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', storedContent: observed.storedContent }))
      .toMatchObject({ value: 'provider-private' });
    expect(catalog.secretBindingsByConnectionId[ProviderConnectionIdSchema.parse('pc_prepared')]?.account).toEqual({ apiKey: ref });
    expect(post).toHaveBeenCalledOnce();
    expect(getActiveAccountSettingsSnapshot()).toMatchObject({ settingsVersion: 4, rawSettings: raw,
      providerConnectionsCatalog: { status: 'ready', revision: 8 } });
  });
});
