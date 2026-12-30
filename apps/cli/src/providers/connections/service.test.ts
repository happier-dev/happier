import { describe, expect, it, vi } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AccountSettingsSchema,
  CustomProviderTemplateV1Schema,
  DEFAULT_PROVIDER_SETTINGS_V1,
  ProviderConnectionIdSchema,
  ProviderContributionV1Schema,
  ProviderConnectionV1Schema,
  ProviderProbeObservationIdentityV1Schema,
  ProviderSettingsV1Schema,
  SavedSecretSchema,
  createProviderDiscoveryCandidateIdV1,
  formatSavedSecretCatalogReferenceV1,
  readOwnRecordValue,
  createProviderErrorV1,
  sealSavedSecretResourceStoredContentV1,
  type ProviderDiscoveryCandidateV1,
  type ProviderSettingsV1,
} from '@happier-dev/protocol';
import { readRetainedProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createInMemoryAccountProviderActions } from './service/accountActions.testkit';
import type { DaemonProviderAgentCompatibilitySummaryV1 } from '@happier-dev/protocol/rpc';
import { DaemonProviderConnectionMutationRequestV1Schema, DaemonProviderConnectionsDescribeRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import { completeSavedProviderConnectionV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';

import type { ResolvedProviderContribution } from '@/plugins/projection/registry/types';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { resolveProviderConnectionForMachine, type ProviderContributionRegistryView } from '@/providers/registry';
import { collectProviderConnectionDnsEvidence } from '@/providers/registry/dnsEvidence';
import { createProviderConnectionRpcAdapter } from './rpcAdapter';
import { createProviderConnectionService } from './service';
import { loadBundledPluginLocators } from '@/plugins/projection/registry/builtIn/locators';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { activateContributionModule } from '@/plugins/runtime/lifecycle/activation/activateContributionModule';
import { createProviderLocalInstallationReader } from '@/providers/discovery/installations';
import { projectProviderDiscoveryCandidates } from '@/providers/discovery/project';
import { normalizeLocalServiceScan } from '@/daemon/local/services/inventory/scanner';
import { createProviderRuntimeStateStore } from '@/providers/runtimeState';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createUnavailableManagedServices } from '@/plugins/runtime/invocation/services/managedServicesAdapter';
import type {
  ProviderConnectionServiceDeps,
  ProviderConnectionServiceSnapshot,
} from './service/types';
import {
  createSavedSecretMaterializerV1,
  type SavedSecretCatalogResourceInputV1,
  type SavedSecretCatalogState,
} from '@/settings/secrets/savedSecretCatalog';

const contributionKey = 'acme.gateway/gateway';

/** Historical Settings carriers are fixtures only; the canonical retained-source reader owns their interpretation. */
function readRetainedProviderSettingsFixture(raw: Readonly<Record<string, unknown>>) {
  const read = readRetainedProviderConnectionsCatalogV1(raw);
  if (read.status === 'unavailable') return { settings: DEFAULT_PROVIDER_SETTINGS_V1,
    diagnostics: [{ path: 'providerSettingsV1', reason: read.reason }] };
  return { settings: { ...read.catalog, defaultsByAgentTargetKey: read.defaults },
    diagnostics: read.status === 'partial' ? read.diagnostics : [] };
}
const sharedSecretResourceId = 'resource-provider-authoring';
const sharedSecretRef = formatSavedSecretCatalogReferenceV1({
  kind: 'shared_resource',
  id: sharedSecretResourceId,
});
const sharedSecretResource: SavedSecretCatalogResourceInputV1 = {
  resourceId: sharedSecretResourceId,
  ownerAccountId: 'owner-account',
  displayName: 'Shared provider key',
  kind: 'apiKey',
  encryptionMode: 'plain',
  revision: 1,
  storedContent: sealSavedSecretResourceStoredContentV1({
    resourceId: sharedSecretResourceId,
    mode: 'plain',
    content: { v: 1, name: 'Shared provider key', kind: 'apiKey', value: 'shared-provider-value' },
  }),
  materialStatus: 'ready',
};

function contribution(): ResolvedProviderContribution {
  return {
    provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.gateway',
    identity: { pluginId: 'acme.gateway', localId: 'gateway' },
    definition: ProviderContributionV1Schema.parse({
      v: 1, id: 'gateway', name: 'Gateway', icon: 'sparkles-outline', kind: 'cloud',
      websiteUrl: 'https://gateway.example',
      endpointTemplates: [{
        id: 'responses', protocol: 'openai-responses', baseUrl: 'https://gateway.example/v1',
        capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
      }],
      credential: {
        kind: 'apiKey', required: true,
        keyUrl: 'https://gateway.example/keys',
        transports: [{
          id: 'runtime-bearer', protocols: ['openai-responses'], uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
        }],
      },
      catalog: { source: 'manual', manualModelPolicy: 'allowed' },
    }),
  };
}

function noAuthContribution(identity: Readonly<{ id?: string; name?: string }> = {}): ResolvedProviderContribution {
  const value = contribution();
  const { credential: _credential, ...definition } = value.definition;
  return {
    ...value,
    definition: ProviderContributionV1Schema.parse({
      ...definition,
      id: identity.id ?? 'public',
      name: identity.name ?? 'Public',
    }),
  };
}

function localContribution(): ResolvedProviderContribution {
  const value = noAuthContribution();
  return {
    ...value,
    definition: ProviderContributionV1Schema.parse({
      ...value.definition, id: 'local', name: 'Local', kind: 'local',
      endpointTemplates: [{
        id: 'chat', protocol: 'openai-chat',
        localUrlCandidates: ['http://127.0.0.1:11434/v1', 'http://127.0.0.1:1234/v1'],
        capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
      }],
      catalog: {
        source: 'probe',
        manualModelPolicy: 'allowed',
        sourceRegistryVersion: 'local-test:v1',
        probes: [{ endpointTemplateId: 'chat', path: '/v1/models', parser: 'openai-models' }],
      },
      discovery: {
        v: 1,
        listener: { executableBasenames: ['local-server'], defaultPorts: [11434] },
        availabilityProbe: { endpointTemplateId: 'chat', path: '/v1/models', parser: 'openai-models' },
      },
    }),
  };
}

/**
 * A contribution whose catalog probe declares a catalog format by id. The
 * format may be one the host bundles, or one only this plugin implements.
 */
function catalogFormatContribution(parser: string, manualModelPolicy: 'allowed' | 'catalog-only'): ResolvedProviderContribution {
  const value = contribution();
  return {
    ...value,
    definition: ProviderContributionV1Schema.parse({
      ...value.definition,
      catalog: {
        source: 'probe',
        manualModelPolicy,
        probes: [{ endpointTemplateId: 'responses', path: '/v1/models', parser }],
      },
    }),
  };
}

function adoptedAggregatorContribution(): ResolvedProviderContribution {
  const value = localContribution();
  return {
    ...value,
    definition: ProviderContributionV1Schema.parse({
      ...value.definition,
      id: 'adopted-aggregator',
      name: 'Adopted aggregator',
      kind: 'aggregator',
    }),
  };
}

function managedContribution(): ResolvedProviderContribution {
  const value = noAuthContribution({ id: 'gateway', name: 'Managed Gateway' });
  return {
    ...value,
    provenance: 'first_party',
    source: { kind: 'bundled' },
    definition: ProviderContributionV1Schema.parse({
      ...value.definition,
      endpointTemplates: [
        ...value.definition.endpointTemplates,
        {
          id: 'chat',
          protocol: 'openai-chat',
          baseUrl: 'https://gateway.example/chat',
          capabilities: {
            streaming: 'unknown',
            toolRoundTrips: 'unknown',
            statefulResponses: 'unknown',
            reasoningControls: 'unknown',
          },
        },
      ],
      connectedAccounts: [{
        purpose: 'upstream',
        service: {
          pluginId: 'happier.connected-account.openai',
          localId: 'openai',
        },
        title: {
          key: 'plugins.acme.gateway.connectedAccounts.upstream',
          fallback: 'Use upstream OpenAI account',
        },
        required: true,
        materializationKinds: ['httpHeaders'],
      }],
      requestAuthUses: [{
        purpose: 'upstream',
        materialization: {
          kind: 'httpHeaders',
          origin: 'https://api.openai.com',
          headerNames: ['authorization'],
        },
      }],
      managedRuntime: {
        kind: 'managed',
        connectedAccountPurposeBindingPolicy: { minimumBound: 1 },
        endpointTemplateIds: ['responses', 'chat'],
      },
    }),
  };
}

function managedContributionForSource(
  source: 'bundled' | 'path' | 'package',
): ResolvedProviderContribution {
  return {
    ...managedContribution(),
    provenance: source === 'bundled' ? 'first_party' : 'external',
    source: { kind: source },
  };
}

function managedContributionWithTwoPurposes(): ResolvedProviderContribution {
  const value = managedContribution();
  return {
    ...value,
    definition: ProviderContributionV1Schema.parse({
      ...value.definition,
      connectedAccounts: [
        {
          purpose: 'upstream',
          service: {
            pluginId: 'happier.connected-account.openai',
            localId: 'openai',
          },
          required: true,
          materializationKinds: ['httpHeaders'],
        },
        {
          purpose: 'secondary',
          service: {
            pluginId: 'happier.connected-account.openai',
            localId: 'openai',
          },
          required: true,
          materializationKinds: ['httpHeaders'],
        },
      ],
      requestAuthUses: [{
        purpose: 'upstream',
        materialization: {
          kind: 'httpHeaders',
          origin: 'https://api.openai.com',
          headerNames: ['authorization'],
        },
      }],
      managedRuntime: {
        kind: 'managed',
        endpointTemplateIds: ['responses', 'chat'],
      },
    }),
  };
}

function harness(options: Readonly<{
  enabled?: boolean;
  includeSecret?: boolean;
  dnsEvidence?: ReadonlyMap<string, readonly string[]>;
  localDiscoveryEnabled?: boolean;
  managedEnabled?: boolean;
  managedRuntimeRegistryLease?: PluginRuntimeRegistryLease;
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretCatalogState?: SavedSecretCatalogState;
  rowBacked?: boolean;
  providerSettings?: ProviderSettingsV1;
  resolveManagedBindingTarget?: Parameters<typeof createConnectedAccountPurposeBindingOwner>[0]['resolveTarget'];
  readSharedGatewayRuntime?: ProviderConnectionServiceDeps['readSharedGatewayRuntime'];
  localInstallations?: ProviderConnectionServiceDeps['localInstallations'];
}> = {}) {
  let raw: Readonly<Record<string, unknown>> = {
    providerSettingsV1: DEFAULT_PROVIDER_SETTINGS_V1,
    secrets: options.includeSecret === false
      ? []
      : [{
          id: 'secret_api',
          name: 'Gateway key',
          kind: 'apiKey',
          encryptedValue: { _isSecretValue: true, value: 'sealed' },
        }],
  };
  let rowProviderSettings = options.providerSettings ?? DEFAULT_PROVIDER_SETTINGS_V1;
  if (options.rowBacked) raw = { secrets: raw.secrets };
  let beforeNextUpdate: ((
    current: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>) | null = null;
  const providersByContributionKey = new Map([[contributionKey, contribution()]]);
  const registry: ProviderContributionRegistryView = { providersByContributionKey };
  let currentRegistry: ProviderContributionRegistryView = registry;
  let lastSnapshot: ProviderConnectionServiceSnapshot | null = null;
  const loadSnapshot = vi.fn<ProviderConnectionServiceDeps['loadSnapshot']>(async (registryProjection) => {
    const snapshot = {
      accountSettings: AccountSettingsSchema.parse(raw),
      rawAccountSettings: raw,
      savedSecretMaterializer: createSavedSecretMaterializerV1({
        accountSettings: raw, settingsSecretsReadKeys: [],
        resources: options.savedSecretResources ?? [], resourceCatalogState: options.savedSecretCatalogState,
      }),
      providerSettings: options.rowBacked ? rowProviderSettings : readRetainedProviderSettingsFixture(raw).settings,
      providerSettingsDiagnostics: options.rowBacked ? [] : readRetainedProviderSettingsFixture(raw).diagnostics,
      registry: registryProjection?.registry ?? currentRegistry,
      ...(options.savedSecretResources ? { savedSecretResources: options.savedSecretResources } : {}),
      ...(options.savedSecretCatalogState ? { savedSecretCatalogState: options.savedSecretCatalogState } : {}),
    };
    lastSnapshot = snapshot;
    return snapshot;
  });
  const mutationApplications: Array<Readonly<{
    input: Readonly<Record<string, unknown>>;
    output: Readonly<Record<string, unknown>>;
  }>> = [];
  const updateProviderSettings = vi.fn<ProviderConnectionServiceDeps['updateProviderSettings']>(async (mutate) => {
    if (beforeNextUpdate) {
      const concurrent = beforeNextUpdate;
      beforeNextUpdate = null;
      raw = concurrent(raw);
    }
    const input = raw;
    const read = options.rowBacked ? { settings: rowProviderSettings, diagnostics: [] }
      : readRetainedProviderSettingsFixture(raw);
    if (read.diagnostics.length > 0) throw createProviderErrorV1('provider_settings_invalid', { machineId: 'machine-a' });
    rowProviderSettings = mutate(read.settings);
    // Reused fixture assertions retain their input carrier; the row-only case
    // keeps actual Account preferences separate from Provider persistence.
    if (!options.rowBacked && !isDeepStrictEqual(rowProviderSettings, read.settings)) raw = { ...raw, providerSettingsV1: rowProviderSettings };
    mutationApplications.push({ input, output: raw });
    return rowProviderSettings;
  });
  const collectDnsEvidence = vi.fn<ProviderConnectionServiceDeps['collectDnsEvidence']>(async () => options.dnsEvidence ?? new Map([
    ['https://gateway.example/v1', ['1.1.1.1']],
    ['http://127.0.0.1:8080/v1', ['127.0.0.1']],
  ]));
  const runtimeSummary = vi.fn<ProviderConnectionServiceDeps['runtimeSummary']>(async (_input) => ({
    summary: {
      health: 'available' as const,
      modelCount: 3,
      checkedAt: 100,
      endpoints: [],
    },
    probeObservationIdentity: ProviderProbeObservationIdentityV1Schema.parse(
      'probe-observation:v1:fixture-current-facts',
    ),
  }));
  const discoveryCandidate = {
    v: 1 as const,
    machineId: 'machine-a',
    contributionKey,
    providerName: 'Gateway',
    endpointTemplateId: 'responses',
    normalizedEndpointUrl: 'http://127.0.0.1:1234/v1',
    evidence: { kind: 'attributed_listener' as const },
    ownership: 'adopted' as const,
    connection: { status: 'enable_default' as const },
  };
  const discoveryCandidates = vi.fn<NonNullable<ProviderConnectionServiceDeps['discoveryCandidates']>>(async () => [discoveryCandidate]);
  const localInstallations = vi.fn<NonNullable<ProviderConnectionServiceDeps['localInstallations']>>(async () => ({ status: 'complete', installations: [{
    v: 1 as const,
    machineId: 'machine-a',
    contributionKey,
    providerName: 'Gateway',
    status: 'installed_not_running' as const,
    managedStartAvailable: true,
  }] }));
  const refreshOnEnable = vi.fn(async () => undefined);
  const startManagedProviderRuntime = vi.fn<
    NonNullable<ProviderConnectionServiceDeps['startManagedProviderRuntime']>
  >(async (_input) => ({ status: 'running' as const }));
  const bindingOwner = createConnectedAccountPurposeBindingOwner({
    store: {
      read: async () => ({ v: 1, bindings: [] }),
      update: async () => { throw new Error('Provider configuration must not write a purpose mirror'); },
      subscribe: () => ({ dispose: () => undefined }),
    },
    selectTarget: async () => { throw new Error('The operation already carries an explicit target'); },
    // Genuine current-Home catalog projection boundary; internal binding validation stays real.
    resolveTarget: options.resolveManagedBindingTarget ?? (async (target) => ({
      displayName: 'Available target',
      account: target.kind === 'account' ? target.account : { service: target.service, accountId: `member-${target.groupId}` },
    })),
    materializeAccount: async () => { throw new Error('Configuration must not borrow credentials'); },
    projectTargetAccounts: async () => { throw new Error('Configuration does not enumerate credentials'); },
    assertTargetAccountMaterializable: async () => { throw new Error('Configuration does not materialize credentials'); },
  });
  const resolveManagedPurposeBindingIntent = bindingOwner.resolveBindingIntent;
  const compatibilitySummary = vi.fn((): DaemonProviderAgentCompatibilitySummaryV1[] => [{
      agentTargetKey: 'agent:happier.agent.codex/codex', agentName: 'Codex', status: 'experimental' as const,
      reasons: ['compatibility_evidence_missing'],
  }]);
  const acquireCompatibilityProjection = vi.fn(() => ({
    project: compatibilitySummary,
    release: vi.fn(async () => undefined),
  }));
  const managedRuntimeRegistryLease = options.managedRuntimeRegistryLease;
  const service = createProviderConnectionService({
    accountProviderActionExecute: createInMemoryAccountProviderActions({ loadSnapshot, updateProviderSettings, now: () => 100 }),
    machineId: 'machine-a',
    featureGate: { isEnabled: (featureId) => featureId === 'providers'
      ? options.enabled !== false
      : featureId === 'providers.localDiscovery'
        ? options.localDiscoveryEnabled !== false
        : options.managedEnabled !== false },
    loadSnapshot,
    updateProviderSettings,
    collectDnsEvidence,
    collectDnsEvidenceForConnections: async ({ connectionIds, onConnectionResolved, ...request }) => new Map(
      await Promise.all(connectionIds.map(async connectionId => {
        const evidence = await collectDnsEvidence({ ...request, connectionId });
        onConnectionResolved(connectionId, { evidence });
        return [connectionId, evidence] as const;
      })),
    ),
    resolveConnection: request => resolveProviderConnectionForMachine({
      ...request,
      dnsEvidenceByEndpointUrl: request.dnsEvidence,
    }),
    runtimeSummary,
    acquireCompatibilityProjection,
    ...(options.readSharedGatewayRuntime ? { readSharedGatewayRuntime: options.readSharedGatewayRuntime } : {}),
    discoveryCandidates,
    localInstallations: options.localInstallations ?? localInstallations,
    refreshOnEnable,
    ...(managedRuntimeRegistryLease
      ? { acquireManagedProviderRuntimeRegistryLease: async () => managedRuntimeRegistryLease }
      : {}),
    startManagedProviderRuntime,
    resolveManagedPurposeBindingIntent,
    now: () => 100,
  });
  return {
    service, loadSnapshot, updateProviderSettings, collectDnsEvidence, runtimeSummary, compatibilitySummary,
    acquireCompatibilityProjection, discoveryCandidate, discoveryCandidates, localInstallations, refreshOnEnable,
    startManagedProviderRuntime,
    resolveManagedPurposeBindingIntent,
    providersByContributionKey,
    setRegistry: (next: ProviderContributionRegistryView) => { currentRegistry = next; },
    getRaw: () => raw,
    getProviderSettings: () => rowProviderSettings,
    getLastSnapshot: () => lastSnapshot,
    mutationApplications,
    setRaw: (next: Record<string, unknown>) => { raw = next; },
    beforeNextUpdate: (mutate: (
      current: Readonly<Record<string, unknown>>,
    ) => Readonly<Record<string, unknown>>) => {
      beforeNextUpdate = mutate;
    },
  };
}

describe('provider connection service', () => {
  it('previews and creates OpenRouter through its real bundled activation, then describes the enabled Machine', async () => {
    const openrouter = await import('@happier-dev/plugins-openrouter');
    const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(row => row.pluginId === openrouter.PLUGIN_MANIFEST.id);
    if (!locator) throw new Error('Missing bundled OpenRouter');
    const bundled = loadBundledPluginLocators([locator])[0];
    if (!bundled) throw new Error('Missing admitted OpenRouter');
    const activated = await activateContributionModule({ pluginId: bundled.pluginId, occurrenceId: 'openrouter-authoring',
      isOccurrenceCurrent: () => true, manifest: bundled.manifest, manifestAuthority: 'bundled_first_party', moduleNamespace: openrouter });
    try {
      expect(activated.status, JSON.stringify(activated.diagnostics)).toBe('active');
      const registry = createResolvedContributionRegistry(projectLoadedPluginContributes({ provenance: 'first_party',
        loadResult: { loadedPlugins: [bundled], diagnosticsByPluginId: {} } }));
      const h = harness({ dnsEvidence: new Map([['https://openrouter.ai/api/v1', ['1.1.1.1']]]) });
      h.setRegistry(registry);
      const key = 'happier.provider.openrouter/openrouter';
      const preview = await h.service.describe({ machineId: 'machine-a', authoringPreview: {
        connectionId: ProviderConnectionIdSchema.parse('pc_openrouter'), contributionKey: key,
        displayName: null, selectedCandidateId: null,
      } });
      expect(preview).toMatchObject({ status: 'success', authoringPreview: { status: 'resolved', scope: 'account',
        credential: { required: true } } });
      if (preview.status !== 'success' || preview.authoringPreview?.status !== 'resolved') throw new Error('Expected reviewed OpenRouter');
      expect(await h.service.create({ action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_openrouter',
        contributionKey: key, displayName: null, savedSecretId: 'secret_api', enable: true,
        authoringReview: { candidateId: null, fingerprint: preview.authoringPreview.fingerprint,
          revision: preview.authoringPreview.revision, endpointOverrides: [] } }))
        .toMatchObject({ status: 'success' });
      expect(await h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_openrouter') }))
        .toMatchObject({ status: 'success', connections: [{ sourceStatus: 'available', scope: 'account', authorized: true,
          authorizationError: null, grants: { accountEnabled: true }, credential: { accountBound: true } }] });
    } finally { await activated.dispose(); }
  });

  it.each(['required-key-unbound', 'unauthenticated'] as const)(
    'explains Account-scoped enablement for a public %s contribution and allows its local Machine override', async kind => {
      const h = harness();
      if (kind === 'unauthenticated') h.providersByContributionKey.set(contributionKey, noAuthContribution());
      expect(await h.service.create({ action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_scope',
        contributionKey, displayName: null, savedSecretId: null, enable: false })).toMatchObject({ status: 'success' });
      const before = structuredClone(h.getProviderSettings());
      expect(await h.service.setEnabled({ action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_scope',
        enabled: true, scope: 'machine' })).toMatchObject({ status: 'error', error: {
          code: 'provider_account_scope_required', retryable: false, action: 'enable_connection',
        } });
      expect(h.getProviderSettings()).toEqual(before);
      expect(h.refreshOnEnable).not.toHaveBeenCalled();
      expect(await h.service.setEndpointOverride({ action: 'setEndpointOverride', machineId: 'machine-a',
        connectionId: 'pc_scope', expectedRevision: 0, scope: 'machine', endpointTemplateId: 'responses',
        baseUrl: 'http://127.0.0.1:8080/v1' })).toMatchObject({ status: 'success' });
      expect(await h.service.setEnabled({ action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_scope',
        enabled: true, scope: 'machine' })).toMatchObject({ status: 'success', scope: 'machine', authorized: true });
      expect(h.getProviderSettings().machineGrants).toHaveLength(1);
    });

  it('binds only a declared billing slot at Machine scope and clears a removed declaration without touching inference', async () => {
    const h = harness();
    const base = contribution();
    h.providersByContributionKey.set(contributionKey, { ...base, definition: ProviderContributionV1Schema.parse({
      ...base.definition, usageSources: [{ id: 'credits', endpointTemplateId: 'responses', path: '/credits', parser: 'example-credits',
        billingCredential: { slotId: 'managementKey', destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } }],
    }) });
    expect(await h.service.create({ action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_billing',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false })).toMatchObject({ status: 'success' });
    expect(await h.service.bindSecret({ action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_billing',
      credentialSlotId: 'managementKey', savedSecretId: 'secret_api', scope: 'machine' })).toMatchObject({ status: 'success' });
    expect(h.getProviderSettings().secretBindingsByConnectionId[ProviderConnectionIdSchema.parse('pc_billing')]).toMatchObject({
      account: { apiKey: 'secret_api' }, byMachineId: { 'machine-a': { managementKey: 'secret_api' } },
    });
    h.providersByContributionKey.set(contributionKey, base);
    expect(await h.service.bindSecret({ action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_billing',
      credentialSlotId: 'managementKey', savedSecretId: 'secret_api', scope: 'machine' }))
      .toMatchObject({ status: 'error', error: { code: 'provider_credential_transport_unavailable' } });
    expect(await h.service.bindSecret({ action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_billing',
      credentialSlotId: 'managementKey', savedSecretId: null, scope: 'machine' })).toMatchObject({ status: 'success' });
    expect(h.getProviderSettings().secretBindingsByConnectionId[ProviderConnectionIdSchema.parse('pc_billing')]).toEqual({ account: { apiKey: 'secret_api' } });
  });
  it.each(['describe', 'setEnabled', 'setEndpointOverride', 'bindSecret'] as const)(
    'finishes %s after a slow Account read without spending an endpoint probe deadline', async action => {
      const h = harness();
      await h.service.create({ action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_slow',
        contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false });
      await h.service.setEndpointOverride({ action: 'setEndpointOverride', machineId: 'machine-a',
        connectionId: 'pc_slow', expectedRevision: 0, scope: 'machine', endpointTemplateId: 'responses',
        baseUrl: 'http://127.0.0.1:8080/v1' });
      await h.service.setEnabled({ action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_slow',
        enabled: true, scope: 'machine' });
      // Keep the resolver and DNS admission real; only Account storage and the
      // OS address lookup are boundaries in this existing in-memory harness.
      h.collectDnsEvidence.mockImplementation(request => collectProviderConnectionDnsEvidence({ ...request,
        resolveAddresses: async () => ['127.0.0.1'] }));
      const readSnapshot = h.loadSnapshot.getMockImplementation()!;
      let resumeRead!: () => void;
      const heldRead = new Promise<void>(resolve => { resumeRead = resolve; });
      h.loadSnapshot.mockImplementationOnce(async projection => { await heldRead; return readSnapshot(projection); });
      vi.useFakeTimers();
      const request = { machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_slow') };
      const pending = action === 'describe' ? h.service.describe(request)
        : action === 'setEnabled' ? h.service.setEnabled({ ...request, action, enabled: true, scope: 'machine' })
        : action === 'setEndpointOverride' ? h.service.setEndpointOverride({ ...request, action, expectedRevision: 1,
            scope: 'machine', endpointTemplateId: 'responses', baseUrl: 'http://127.0.0.1:8080/v1' })
        : h.service.bindSecret({ ...request, action, credentialSlotId: 'apiKey', savedSecretId: 'secret_api', scope: 'machine' });
      const observed = pending.then(value => ({ value }), error => ({ error }));
      try {
        await vi.advanceTimersByTimeAsync(35_000);
        resumeRead();
        expect(await observed).toMatchObject(action === 'describe'
          ? { value: { status: 'success', connections: [{ authorized: true }] } }
          : { value: { status: 'success', authorized: true } });
      } finally { resumeRead(); await observed; vi.useRealTimers(); }
    },
  );

  it('describes exact managed gateway custody without inferring it from endpoint health or a different placement', async () => {
    const owner = createManagedServicesOwner({
      processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
      dependencies: createUnavailableManagedServices().dependencies,
      resolveScope: () => null,
    });
    const h = harness({ readSharedGatewayRuntime: async ({ connectionId, machineId }) => owner.readSharedProviderGatewayRuntime({
      homeId: 'home', accountId: 'account', connectionId, machineId,
    }) });
    h.providersByContributionKey.set(contributionKey, managedContribution());
    const connection = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_gateway', role: 'default',
      displayName: 'Gateway', displayNameMode: 'automatic', revision: 0, createdAt: 1, updatedAt: 1,
      source: { kind: 'contribution', contributionKey }, deployment: { kind: 'managedLocal' },
      purposeBindingDefaults: { upstream: { kind: 'account', account: {
        service: { pluginId: 'happier.connected-account.openai', localId: 'openai' }, accountId: 'upstream-account',
      } } },
    });
    try {
      h.setRaw({ providerSettingsV1: { ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [connection] } });
      expect(await h.service.describe({ machineId: 'machine-a', connectionId: connection.id })).toMatchObject({
        status: 'success', connections: [{ runtime: { gateway: { status: 'idle', reachability: 'not_checked' } } }],
      });
      h.setRaw({ providerSettingsV1: { ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [{ ...connection, gatewayPlacement: { kind: 'machine', machineId: 'other-machine' } }] } });
      expect(await h.service.describe({ machineId: 'machine-a', connectionId: connection.id })).toMatchObject({
        status: 'success', connections: [{ runtime: { gateway: { status: 'not_checked', reachability: 'not_checked' } } }],
      });
    } finally { await owner.dispose(); }
  });
  it('mutates Provider rows without rewriting Account Settings', async () => {
    const fixture = harness({ rowBacked: true });
    const preferences = structuredClone(fixture.getRaw());
    await expect(fixture.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_row',
      contributionKey, displayName: null, savedSecretId: null, enable: false,
    })).resolves.toMatchObject({ status: 'success', connection: { connectionId: 'pc_row' } });
    expect(fixture.getProviderSettings().connections).toMatchObject([{ id: 'pc_row' }]);
    expect(fixture.getRaw()).toEqual(preferences);
  });

  it('preserves unavailable default selection intent through an unrelated Provider catalog mutation', async () => {
    const selection = {
      v: 1 as const,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_unavailable'), modelId: 'saved-model' },
      updatedAt: 1,
    };
    const fixture = harness({ rowBacked: true, providerSettings: {
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      defaultsByAgentTargetKey: { [selection.ref.agentTargetKey]: selection },
    } });
    await expect(fixture.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_row',
      contributionKey, displayName: null, savedSecretId: null, enable: false,
    })).resolves.toMatchObject({ status: 'success' });
    expect(fixture.getProviderSettings().defaultsByAgentTargetKey).toEqual({ [selection.ref.agentTargetKey]: selection });
    expect(fixture.getProviderSettings().connections).toMatchObject([{ id: 'pc_row' }]);
  });

  it('retains default intent when its selected Provider connection is deleted', async () => {
    const selection = { v: 1 as const, updatedAt: 1, ref: {
      agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_selected'), modelId: 'selected-model',
    } };
    const fixture = harness({ rowBacked: true, providerSettings: { ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_selected',
        source: { kind: 'contribution', contributionKey }, role: 'default', displayName: 'Selected',
        displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1 })],
      defaultsByAgentTargetKey: { [selection.ref.agentTargetKey]: selection },
    } });
    await expect(fixture.service.delete({ action: 'delete', machineId: 'machine-a', connectionId: 'pc_selected' }))
      .resolves.toMatchObject({ status: 'success' });
    expect(fixture.getProviderSettings().connections).toEqual([]);
    expect(fixture.getProviderSettings().defaultsByAgentTargetKey).toEqual({ [selection.ref.agentTargetKey]: selection });
  });

  it.each(['bundled', 'path', 'package'] as const)(
    'projects the same public managed deployment for a %s Provider without the UI Local Services gate',
    async (source) => {
      const managed = harness({ managedEnabled: false });
      const operationRestriction = {
        summary: { key: 'gateway.chatOnly', fallback: 'Chat only' },
        sentence: { key: 'gateway.chatOnlyDescription', fallback: 'This vendor supports chat only.' },
      };
      const original = managedContributionForSource(source);
      managed.providersByContributionKey.set(
        contributionKey,
        { ...original, definition: ProviderContributionV1Schema.parse({ ...original.definition, connectedAccounts: original.definition.connectedAccounts?.map(declaration => ({ ...declaration, operationRestriction })), managedRuntime: {
          ...original.definition.managedRuntime,
        } }) },
      );
      managed.setRaw({
        providerSettingsV1: ProviderSettingsV1Schema.parse({
          ...DEFAULT_PROVIDER_SETTINGS_V1,
          connections: [ProviderConnectionV1Schema.parse({
            v: 1,
            id: 'pc_managed',
            source: { kind: 'contribution', contributionKey },
            role: 'default',
            displayName: 'Managed Gateway',
            displayNameMode: 'automatic',
            deployment: { kind: 'managedLocal' },
            purposeBindingDefaults: {
              upstream: {
                kind: 'account',
                account: {
                  service: {
                    pluginId: 'happier.connected-account.openai',
                    localId: 'openai',
                  },
                  accountId: 'work',
                },
              },
            },
            revision: 0,
            createdAt: 1,
            updatedAt: 1,
          })],
        }),
        secrets: [],
      });

      const described = await managed.service.describe({
        machineId: 'machine-a',
        connectionId: ProviderConnectionIdSchema.parse('pc_managed'),
      });
      expect(described).toMatchObject({
        status: 'success',
        connections: [{ connectionId: 'pc_managed' }],
      });
      if (described.status !== 'success') {
        throw new Error('Expected managed connection description to succeed');
      }
      const describedConnection = described.connections[0];
      expect(describedConnection?.deployment).toEqual({
        kind: 'managedLocal',
        targetMachineId: 'machine-a',
        effects: {
          implementationIdentity: {
            pluginId: 'acme.gateway',
            localId: 'gateway',
          },
          protocols: ['openai-responses', 'openai-chat'],
          connectedAccountPurposeBindingPolicy: { minimumBound: 1 },
          connectedAccountPurposes: [{
            operationRestriction,
            purpose: 'upstream',
            service: {
              pluginId: 'happier.connected-account.openai',
              localId: 'openai',
            },
            title: {
              key: 'plugins.acme.gateway.connectedAccounts.upstream',
              fallback: 'Use upstream OpenAI account',
            },
            required: true,
            materializationKinds: ['httpHeaders'],
            target: {
              kind: 'account',
              account: {
                service: {
                  pluginId: 'happier.connected-account.openai',
                  localId: 'openai',
                },
                accountId: 'work',
              },
            },
          }],
        },
      });
      expect(describedConnection?.managedLocalOption).toEqual({
        targetMachineId: 'machine-a',
        connectedAccountPurposeBindingPolicy: { minimumBound: 1 },
        connectedAccountPurposes: [{
          operationRestriction,
          purpose: 'upstream',
          service: {
            pluginId: 'happier.connected-account.openai',
            localId: 'openai',
          },
          title: {
              key: 'plugins.acme.gateway.connectedAccounts.upstream',
              fallback: 'Use upstream OpenAI account',
            },
          required: true,
          materializationKinds: ['httpHeaders'],
        }],
      });
    },
  );

  it.each([
    ['built-in', 'bundled'],
    ['external', 'path'],
  ] as const)('keeps the exact %s Provider runtime summary without offering Share for managed-local', async (_kind, source) => {
    const h = harness();
    const managed = managedContributionForSource(source);
    h.providersByContributionKey.set(contributionKey, {
      ...managed,
      definition: ProviderContributionV1Schema.parse({
        ...managed.definition,
        credential: contribution().definition.credential,
      }),
    });
    const connection = ProviderConnectionV1Schema.parse({
      v: 1,
      id: 'pc_runtime_summary_snapshot',
      source: { kind: 'contribution', contributionKey },
      role: 'default',
      displayName: 'Managed Gateway',
      displayNameMode: 'automatic',
      deployment: { kind: 'managedLocal' },
      purposeBindingDefaults: {
        upstream: {
          kind: 'account',
          account: {
            service: {
              pluginId: 'happier.connected-account.openai',
              localId: 'openai',
            },
            accountId: 'work',
          },
        },
      },
      revision: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const ungrantedSettings = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [connection],
    });
    const ungranted = resolveProviderConnectionForMachine({
      connectionId: connection.id,
      machineId: 'machine-a',
      providerSettings: ungrantedSettings,
      registry: { providersByContributionKey: h.providersByContributionKey },
      dnsEvidenceByEndpointUrl: new Map(),
    });
    if (ungranted.status !== 'resolved') {
      throw new Error('Expected the managed Provider connection to resolve before grant');
    }
    const settings = ProviderSettingsV1Schema.parse({
      ...ungrantedSettings,
      machineGrants: [{
        v: 1,
        machineId: 'machine-a',
        connectionId: connection.id,
        endpointSetFingerprint: ungranted.record.endpointSetFingerprint,
        connectionSecurityFingerprint: ungranted.record.connectionSecurityFingerprint,
        confirmedAt: 1,
      }],
    });
    h.setRaw({ providerSettingsV1: settings, secrets: [] });

    await expect(h.service.describe({
      machineId: 'machine-a',
      connectionId: connection.id,
    })).resolves.toMatchObject({
      status: 'success',
      connections: [{ connectionId: connection.id, authorized: true, teamCredentialSourceOffer: null }],
    });
    const runtimeSummaryInput = h.runtimeSummary.mock.calls.at(-1)?.[0];
    const snapshot = h.getLastSnapshot();
    expect(runtimeSummaryInput).toBeDefined();
    expect(snapshot).not.toBeNull();
    expect(runtimeSummaryInput?.accountSettings).toBe(snapshot?.accountSettings);
    expect(runtimeSummaryInput?.registry.providersByContributionKey).toBe(h.providersByContributionKey);
    expect(runtimeSummaryInput?.dnsEvidence).toBeInstanceOf(Map);
    expect(runtimeSummaryInput?.lifetime).toBe(
      h.collectDnsEvidence.mock.calls.at(-1)?.[0]?.lifetime,
    );
    expect(runtimeSummaryInput?.resolution.record.deployment).toMatchObject({ kind: 'managedLocal' });
  });

  it('enables Account access through the shared Account owner without machine runtime observation', async () => {
    const h = harness();
    await expect(h.service.create({
      action: 'createContribution',
      machineId: 'machine-a',
      connectionId: 'pc_generation',
      contributionKey,
      displayName: null,
      savedSecretId: 'secret_api',
      enable: false,
    })).resolves.toMatchObject({ status: 'success', created: true });
    h.loadSnapshot.mockClear();
    h.collectDnsEvidence.mockClear();

    const before = readRetainedProviderSettingsFixture(h.getRaw()).settings;

    await expect(h.service.setEnabled({
      action: 'setEnabled',
      machineId: 'machine-a',
      connectionId: 'pc_generation',
      enabled: true,
      scope: 'account',
    })).resolves.toMatchObject({
      status: 'success',
      grants: { accountEnabled: true },
    });

    expect(h.collectDnsEvidence).not.toHaveBeenCalled();
    const after = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(after.accountGrants).toEqual([expect.objectContaining({ connectionId: 'pc_generation' })]);
    expect(after.connections).toEqual(before.connections);
    expect(after.machineGrants).toEqual(before.machineGrants);
  });

  it('does not mutate persisted state for an unmatched managed authoring preview', async () => {
    const managed = harness();
    managed.providersByContributionKey.set(contributionKey, managedContribution());
    managed.setRaw({
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [ProviderConnectionV1Schema.parse({
          v: 1,
          id: 'pc_managed',
          source: { kind: 'contribution', contributionKey },
          role: 'default',
          displayName: 'Managed Gateway',
          displayNameMode: 'automatic',
          deployment: { kind: 'managedLocal' },
          purposeBindingDefaults: {
            upstream: {
              kind: 'account',
              account: {
                service: {
                  pluginId: 'happier.connected-account.openai',
                  localId: 'openai',
                },
                accountId: 'work',
              },
            },
          },
          revision: 0,
          createdAt: 1,
          updatedAt: 1,
        })],
      }),
      secrets: [],
    });
    const beforePreview = structuredClone(managed.getRaw());
    await expect(managed.service.describe({
      machineId: 'machine-a',
      authoringPreview: {
        connectionId: ProviderConnectionIdSchema.parse('pc_unused'),
        contributionKey,
        displayName: null,
        selectedCandidateId: null,
      },
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_invalid' },
    });
    expect(managed.getRaw()).toEqual(beforePreview);
  });

  it('CAS-authors managed deployment defaults, preserves group-only intent, and contracts back to external', async () => {
    const managed = harness();
    managed.providersByContributionKey.set(contributionKey, managedContribution());
    managed.setRaw({
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [ProviderConnectionV1Schema.parse({
          v: 1,
          id: 'pc_managed',
          source: { kind: 'contribution', contributionKey },
          role: 'default',
          displayName: 'Managed Gateway',
          displayNameMode: 'automatic',
          endpointOverrides: [{
            endpointTemplateId: 'responses',
            baseUrl: 'https://external.example/v1',
          }],
          revision: 0,
          createdAt: 1,
          updatedAt: 1,
        })],
        accountGrants: [{
          v: 1,
          connectionId: 'pc_managed',
          connectionSecurityFingerprint: 'connection-security:v1:external',
          confirmedAt: 1,
        }],
        machineGrants: [{
          v: 1,
          machineId: 'machine-a',
          connectionId: 'pc_managed',
          endpointSetFingerprint: 'endpoint-set:v1:external',
          connectionSecurityFingerprint: 'connection-security:v1:external',
          confirmedAt: 1,
        }],
        secretBindingsByConnectionId: {
          pc_managed: { account: { apiKey: 'secret_api' } },
        },
      }),
      secrets: [{
        id: 'secret_api',
        name: 'Gateway key',
        kind: 'apiKey',
        encryptedValue: 'sealed',
      }],
    });
    const groupTarget = {
      kind: 'group' as const,
      service: {
        pluginId: 'happier.connected-account.openai',
        localId: 'openai',
      },
      groupId: 'team',
    };

    await expect(managed.service.update({
      action: 'update',
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_managed'),
      expectedRevision: 0,
      deployment: {
        kind: 'managedLocal',
        purposeBindingDefaults: { upstream: groupTarget },
      },
    })).resolves.toMatchObject({
      status: 'success',
      revision: 1,
      deployment: {
        kind: 'managedLocal',
        targetMachineId: null,
        effects: {
          connectedAccountPurposes: [{
            purpose: 'upstream',
            target: groupTarget,
          }],
        },
      },
      endpoints: [],
      credential: null,
    });
    const managedSettings = readRetainedProviderSettingsFixture(
      managed.getRaw(),
    ).settings;
    expect(managedSettings.connections[0]).toMatchObject({
      deployment: { kind: 'managedLocal' },
      purposeBindingDefaults: { upstream: groupTarget },
    });
    expect(managedSettings.connections[0]?.endpointOverrides).toBeUndefined();
    expect(
      managedSettings.connections[0]?.endpointOverridesByMachineId,
    ).toBeUndefined();
    expect(readOwnRecordValue(
      managedSettings.secretBindingsByConnectionId,
      'pc_managed',
    ))
      .toBeUndefined();
    expect(managedSettings.accountGrants).toEqual([]);
    expect(managedSettings.machineGrants).toEqual([]);
    expect(JSON.stringify(managedSettings.connections[0]))
      .not.toMatch(/profileId|generation|credential|activeMember/u);
    const beforeManagedExternalAuthoring = structuredClone(managed.getRaw());
    await expect(managed.service.setEndpointOverride({
      action: 'setEndpointOverride',
      machineId: 'machine-a',
      connectionId: 'pc_managed',
      expectedRevision: 1,
      scope: 'account',
      endpointTemplateId: 'responses',
      baseUrl: 'https://forbidden.example/v1',
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_invalid' },
    });
    await expect(managed.service.bindSecret({
      action: 'bindSecret',
      machineId: 'machine-a',
      connectionId: 'pc_managed',
      credentialSlotId: 'apiKey',
      savedSecretId: 'secret_api',
      scope: 'account',
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_invalid' },
    });
    expect(managed.getRaw()).toEqual(beforeManagedExternalAuthoring);

    const beforeStaleEdit = structuredClone(managed.getRaw());
    await expect(managed.service.update({
      action: 'update',
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_managed'),
      expectedRevision: 0,
      deployment: {
        kind: 'managedLocal',
        purposeBindingDefaults: {
          upstream: { ...groupTarget, groupId: 'stale-team' },
        },
      },
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_changed' },
    });
    expect(managed.getRaw()).toEqual(beforeStaleEdit);

    const managedResolution = resolveProviderConnectionForMachine({
      providerSettings: readRetainedProviderSettingsFixture(managed.getRaw()).settings,
      connectionId: 'pc_managed',
      machineId: 'machine-a',
      registry: {
        providersByContributionKey:
          managed.providersByContributionKey,
      },
      dnsEvidenceByEndpointUrl: new Map(),
    });
    if (managedResolution.status !== 'resolved') {
      throw new Error('Expected managed connection to resolve');
    }
    managed.setRaw({
      ...managed.getRaw(),
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...managedSettings,
        machineGrants: [{
          v: 1,
          machineId: 'machine-a',
          connectionId: 'pc_managed',
          endpointSetFingerprint:
            managedResolution.record.endpointSetFingerprint,
          connectionSecurityFingerprint:
            managedResolution.record.connectionSecurityFingerprint,
          confirmedAt: 2,
        }],
      }),
    });
    await expect(managed.service.update({
      action: 'update',
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_managed'),
      expectedRevision: 1,
      deployment: {
        kind: 'managedLocal',
        purposeBindingDefaults: {
          upstream: { ...groupTarget, groupId: 'future-team' },
        },
      },
    })).resolves.toMatchObject({
      status: 'success',
      revision: 2,
      authorized: false,
      deployment: {
        kind: 'managedLocal',
        effects: {
          connectedAccountPurposes: [{
            target: { kind: 'group', groupId: 'future-team' },
          }],
        },
      },
    });
    expect(
      readRetainedProviderSettingsFixture(managed.getRaw())
        .settings.machineGrants,
    ).toHaveLength(1);

    await expect(managed.service.update({
      action: 'update',
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_managed'),
      expectedRevision: 2,
      deployment: { kind: 'external' },
    })).resolves.toMatchObject({
      status: 'success',
      revision: 3,
      deployment: { kind: 'external' },
    });
    const externalSettings = readRetainedProviderSettingsFixture(
      managed.getRaw(),
    ).settings;
    expect(externalSettings.connections[0]?.purposeBindingDefaults)
      .toBeUndefined();
    expect(externalSettings.accountGrants).toEqual([]);
    expect(externalSettings.machineGrants).toEqual([]);
  });

  it('rejects stale connection edits without rewriting legacy external settings bytes', async () => {
    const legacy = harness();
    legacy.setRaw({
      providerSettingsV1: {
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [{
          v: 1,
          id: 'pc_legacy',
          source: { kind: 'contribution', contributionKey },
          role: 'default',
          displayName: 'Gateway',
          displayNameMode: 'automatic',
          revision: 3,
          createdAt: 1,
          updatedAt: 1,
        }],
      },
      secrets: [],
    });
    const before = structuredClone(legacy.getRaw());

    await expect(legacy.service.update({
      action: 'update',
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_legacy'),
      expectedRevision: 2,
      displayName: 'Stale',
      displayNameMode: 'custom',
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_changed' },
    });
    expect(legacy.getRaw()).toEqual(before);
    expect(legacy.mutationApplications.at(-1)?.output)
      .toBe(legacy.mutationApplications.at(-1)?.input);

    await expect(legacy.service.setEndpointOverride({
      action: 'setEndpointOverride',
      machineId: 'machine-a',
      connectionId: 'pc_legacy',
      expectedRevision: 2,
      scope: 'account',
      endpointTemplateId: 'responses',
      baseUrl: 'https://stale.example/v1',
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_changed' },
    });
    expect(legacy.getRaw()).toEqual(before);
    expect(legacy.mutationApplications.at(-1)?.output)
      .toBe(legacy.mutationApplications.at(-1)?.input);
  });

  it('contracts managed deployment to external when its contribution source is unavailable', async () => {
    const managed = harness();
    managed.providersByContributionKey.set(
      contributionKey,
      managedContribution(),
    );
    managed.setRaw({
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [ProviderConnectionV1Schema.parse({
          v: 1,
          id: 'pc_managed',
          source: { kind: 'contribution', contributionKey },
          role: 'default',
          displayName: 'Managed Gateway',
          displayNameMode: 'automatic',
          deployment: { kind: 'managedLocal' },
          purposeBindingDefaults: {
            upstream: {
              kind: 'group',
              service: {
                pluginId: 'happier.connected-account.openai',
                localId: 'openai',
              },
              groupId: 'team',
            },
          },
          revision: 0,
          createdAt: 1,
          updatedAt: 1,
        })],
      }),
      secrets: [],
    });
    managed.providersByContributionKey.delete(contributionKey);

    await expect(managed.service.update({
      action: 'update',
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_managed'),
      expectedRevision: 0,
      deployment: { kind: 'external' },
    })).resolves.toMatchObject({
      status: 'success',
      revision: 1,
      sourceStatus: 'unavailable',
      deployment: { kind: 'external' },
    });
    expect(
      readRetainedProviderSettingsFixture(managed.getRaw())
        .settings.connections[0],
    ).toMatchObject({
      deployment: { kind: 'external' },
      revision: 1,
    });
    expect(
      readRetainedProviderSettingsFixture(managed.getRaw())
        .settings.connections[0]?.purposeBindingDefaults,
    ).toBeUndefined();
  });

  it.each(['account', 'group'] as const)('retains qualified unavailable %s target intent without runtime authorization', async (kind) => {
    const service = { pluginId: 'happier.connected-account.openai', localId: 'openai' };
    const managed = harness({
      resolveManagedBindingTarget: async (target) => (target.kind === 'account' ? target.account.accountId : target.groupId) === 'here'
        ? { displayName: 'Available here', account: { service, accountId: 'here' } }
        : null,
    });
    managed.providersByContributionKey.set(contributionKey, managedContribution());
    managed.setRaw({ providerSettingsV1: ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [ProviderConnectionV1Schema.parse({
        v: 1, id: 'pc_managed', source: { kind: 'contribution', contributionKey },
        role: 'default', displayName: 'Gateway', displayNameMode: 'automatic',
        revision: 0, createdAt: 1, updatedAt: 1,
      })],
    }), secrets: [] });
    const target = (id: string) => kind === 'account'
      ? { kind: 'account' as const, account: { service, accountId: id } }
      : { kind: 'group' as const, service, groupId: id };
    const request = { action: 'update' as const, machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_managed'), expectedRevision: 0 };
    await expect(managed.service.update({ ...request, deployment: {
      kind: 'managedLocal', purposeBindingDefaults: { upstream: target('other-home') },
    } })).resolves.toMatchObject({ status: 'success', revision: 1, authorized: false });
    expect(readRetainedProviderSettingsFixture(managed.getRaw()).settings.connections[0]?.purposeBindingDefaults)
      .toEqual({ upstream: target('other-home') });
    await expect(managed.service.update({ ...request, expectedRevision: 1, deployment: {
      kind: 'managedLocal', purposeBindingDefaults: { upstream: target('here') },
    } })).resolves.toMatchObject({ status: 'success', revision: 2, authorized: false });
    expect(readRetainedProviderSettingsFixture(managed.getRaw()).settings.connections[0]?.purposeBindingDefaults)
      .toEqual({ upstream: target('here') });
  });

  it('revision-replaces and clears one gateway pool while preserving another vendor', async () => {
    const managed = harness();
    const source = managedContributionWithTwoPurposes();
    const runtime = source.definition.managedRuntime;
    if (!runtime) throw new Error('Expected managed contribution');
    const otherService = { pluginId: 'happier.connected-account.anthropic', localId: 'anthropic' };
    managed.providersByContributionKey.set(contributionKey, { ...source, definition: ProviderContributionV1Schema.parse({
      ...source.definition,
      connectedAccounts: source.definition.connectedAccounts?.map((declaration) => ({
        ...declaration, required: false, ...(declaration.purpose === 'secondary' ? { service: otherService } : {}),
      })),
    }) });
    const original = { kind: 'group' as const, service: { pluginId: 'happier.connected-account.openai', localId: 'openai' }, groupId: 'pool-a' };
    const replacement = { ...original, groupId: 'pool-b' };
    const other = { kind: 'group' as const, service: otherService, groupId: 'other-vendor' };
    managed.setRaw({ providerSettingsV1: ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [ProviderConnectionV1Schema.parse({
        v: 1, id: 'pc_managed', source: { kind: 'contribution', contributionKey },
        role: 'default', displayName: 'Gateway', displayNameMode: 'automatic',
        deployment: { kind: 'managedLocal' }, purposeBindingDefaults: { upstream: original, secondary: other },
        revision: 0, createdAt: 1, updatedAt: 1,
      })],
    }), secrets: [] });
    const request = { action: 'update' as const, machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_managed') };
    await expect(managed.service.update({ ...request, expectedRevision: 0, deployment: {
      kind: 'managedLocal', purposeBindingDefaults: { upstream: replacement, secondary: other },
    } })).resolves.toMatchObject({ status: 'success', revision: 1 });
    const afterReplacement = structuredClone(managed.getRaw());
    await expect(managed.service.update({ ...request, expectedRevision: 0, deployment: {
      kind: 'managedLocal', purposeBindingDefaults: { secondary: other },
    } })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_changed' } });
    expect(managed.getRaw()).toEqual(afterReplacement);
    await expect(managed.service.update({ ...request, expectedRevision: 1, deployment: {
      kind: 'managedLocal', purposeBindingDefaults: { secondary: other },
    } })).resolves.toMatchObject({ status: 'success', revision: 2 });
    expect(readRetainedProviderSettingsFixture(managed.getRaw()).settings.connections[0]?.purposeBindingDefaults)
      .toEqual({ secondary: other });
  });

  it('rejects forged or undeclared managed deployment defaults before settings write', async () => {
    const managed = harness();
    const externalConnection = ProviderConnectionV1Schema.parse({
      v: 1,
      id: 'pc_managed',
      source: { kind: 'contribution', contributionKey },
      role: 'default',
      displayName: 'Gateway',
      displayNameMode: 'automatic',
      revision: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    managed.setRaw({
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [externalConnection],
      }),
      secrets: [],
    });
    const before = structuredClone(managed.getRaw());
    const request = {
      action: 'update' as const,
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_managed'),
      expectedRevision: 0,
      deployment: {
        kind: 'managedLocal' as const,
        purposeBindingDefaults: {
          upstream: {
            kind: 'group' as const,
            service: {
              pluginId: 'happier.connected-account.openai',
              localId: 'openai',
            },
            groupId: 'team',
          },
        },
      },
    };

    await expect(managed.service.update(request)).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_invalid' },
    });
    expect(managed.getRaw()).toEqual(before);

    managed.providersByContributionKey.set(
      contributionKey,
      managedContribution(),
    );
    await expect(managed.service.update({
      ...request,
      deployment: {
        kind: 'managedLocal',
        purposeBindingDefaults: {
          upstream: {
            ...request.deployment.purposeBindingDefaults.upstream,
            service: { pluginId: 'acme.foreign', localId: 'foreign' },
          },
        },
      },
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_invalid' },
    });
    expect(managed.getRaw()).toEqual(before);

    await expect(managed.service.update({
      ...request,
      deployment: {
        kind: 'managedLocal',
        purposeBindingDefaults: {
          other: request.deployment.purposeBindingDefaults.upstream,
        },
      },
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_invalid' },
    });
    expect(managed.getRaw()).toEqual(before);

    const managedWithRequiredPurpose = managedContribution();
    const managedRuntime = managedWithRequiredPurpose.definition.managedRuntime;
    if (!managedRuntime) {
      throw new Error('Expected public managed runtime declaration');
    }
    managed.providersByContributionKey.set(contributionKey, {
      ...managedWithRequiredPurpose,
      definition: ProviderContributionV1Schema.parse({
        ...managedWithRequiredPurpose.definition,
        connectedAccounts: [
          ...(managedWithRequiredPurpose.definition.connectedAccounts ?? []),
          {
            purpose: 'optional',
            service: {
              pluginId: 'happier.connected-account.openai',
              localId: 'openai',
            },
            required: false,
            materializationKinds: ['httpHeaders'],
          },
        ],
        requestAuthUses: [
          ...(managedWithRequiredPurpose.definition.requestAuthUses ?? []),
          {
            purpose: 'optional',
            materialization: {
              kind: 'httpHeaders',
              origin: 'https://api.openai.com',
              headerNames: ['authorization'],
            },
          },
        ],
        managedRuntime: {
          ...managedRuntime,
        },
      }),
    });
    await expect(managed.service.update({
      ...request,
      deployment: {
        kind: 'managedLocal',
        purposeBindingDefaults: {
          optional: request.deployment.purposeBindingDefaults.upstream,
        },
      },
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_invalid' },
    });
    expect(managed.getRaw()).toEqual(before);
    expect(managed.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('projects every flat connection-mutation service success into the strict RPC connection shape', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });
    const adapter = createProviderConnectionRpcAdapter(h.service);

    const local = harness({
      dnsEvidence: new Map([['http://127.0.0.1:22434/v1', ['127.0.0.1']]]),
    });
    local.providersByContributionKey.set(contributionKey, localContribution());
    const localCandidate = {
      v: 1 as const,
      machineId: 'machine-a',
      contributionKey,
      providerName: 'Local',
      endpointTemplateId: 'chat',
      normalizedEndpointUrl: 'http://127.0.0.1:22434/v1',
      candidateId: createProviderDiscoveryCandidateIdV1({
        machineId: 'machine-a',
        contributionKey,
        endpointTemplateId: 'chat',
        normalizedEndpointUrl: 'http://127.0.0.1:22434/v1',
      }),
      evidence: { kind: 'attributed_listener' as const },
      ownership: 'adopted' as const,
      connection: { status: 'enable_default' as const },
    };
    local.discoveryCandidates.mockResolvedValue([localCandidate]);
    const localAdapter = createProviderConnectionRpcAdapter(local.service);
    const gatewayConnectionId = ProviderConnectionIdSchema.parse('pc_gateway');
    const workConnectionId = ProviderConnectionIdSchema.parse('pc_work');
    const localConnectionId = ProviderConnectionIdSchema.parse('pc_local');

    const cases = [
      {
        action: 'update', expectedConnectionId: 'pc_gateway', run: () => adapter.mutateConnection({
          action: 'update', machineId: 'machine-a', connectionId: gatewayConnectionId, expectedRevision: 0,
          displayName: 'Primary', displayNameMode: 'custom',
        }),
      },
      {
        action: 'setEndpointOverride', expectedConnectionId: 'pc_gateway', run: () => adapter.mutateConnection({
          action: 'setEndpointOverride', machineId: 'machine-a', connectionId: gatewayConnectionId, expectedRevision: 1,
          scope: 'account', endpointTemplateId: 'responses', baseUrl: 'https://gateway.example/v1',
        }),
      },
      {
        action: 'duplicate', expectedConnectionId: 'pc_work', run: () => adapter.mutateConnection({
          action: 'duplicate', machineId: 'machine-a', connectionId: gatewayConnectionId,
          newConnectionId: workConnectionId, displayName: 'Work', mode: 'sameSource',
        }),
      },
      {
        action: 'bindSecret', expectedConnectionId: 'pc_work', run: () => adapter.mutateConnection({
          action: 'bindSecret', machineId: 'machine-a', connectionId: workConnectionId,
          credentialSlotId: 'apiKey', savedSecretId: 'secret_api', scope: 'account',
        }),
      },
      {
        action: 'setEnabled', expectedConnectionId: 'pc_gateway', run: () => adapter.mutateConnection({
          action: 'setEnabled', machineId: 'machine-a', connectionId: gatewayConnectionId, enabled: true, scope: 'account',
        }),
      },
      {
        action: 'enableDetected', expectedConnectionId: 'pc_local', run: () => localAdapter.mutateConnection({
          action: 'enableDetected', machineId: 'machine-a', connectionId: localConnectionId,
          candidateId: localCandidate.candidateId, displayName: null, savedSecretId: null,
        }),
      },
    ] as const;

    for (const mutationCase of cases) {
      const response = await mutationCase.run();
      expect(response).toMatchObject({
        status: 'success',
        action: mutationCase.action,
        connection: { connectionId: mutationCase.expectedConnectionId },
      });
      expect(response).not.toHaveProperty('connection.status');
    }
  });

  it.each([
    { selector: 'no saved selector', connectionId: undefined },
    { selector: 'a matching saved selector', connectionId: 'pc_cloud_preview' },
    { selector: 'a different saved selector', connectionId: 'pc_other_connection' },
  ])('previews exact normalized cloud destinations with $selector without writing settings', async ({ connectionId }) => {
    const cloud = harness();
    const cloudBefore = structuredClone(cloud.getRaw());
    const request = DaemonProviderConnectionsDescribeRequestV1Schema.parse({
      machineId: 'machine-a',
      ...(connectionId !== undefined ? { connectionId } : {}),
      authoringPreview: {
        connectionId: 'pc_cloud_preview', contributionKey, displayName: null, selectedCandidateId: null,
      },
    });
    const adapter = createProviderConnectionRpcAdapter(cloud.service);
    await expect(adapter.describeConnections(request)).resolves.toMatchObject({
      status: 'success',
      connections: [],
      ...(connectionId !== undefined ? { deletedConnection: null } : {}),
      authoringPreview: {
        status: 'resolved', connectionId: 'pc_cloud_preview', created: true,
        candidateId: null,
        scope: 'account',
        machineId: null,
        endpoints: [{
          endpointTemplateId: 'responses', normalizedUrl: 'https://gateway.example/v1',
          locality: 'unknown', scope: 'account',
        }],
        credential: { slotId: 'apiKey', label: 'api_key', required: true },
        fingerprint: expect.stringMatching(/^authoring-review:v1:/u),
        revision: 0,
      },
    });
    expect(cloud.getRaw()).toEqual(cloudBefore);
    expect(cloud.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('requires an exact local candidate, persists its daemon-resolved endpoints, and rejects an expired selection', async () => {
    const local = harness({
      dnsEvidence: new Map([
        ['http://127.0.0.1:22434/v1', ['127.0.0.1']],
        ['http://127.0.0.1:22435/v1', ['127.0.0.1']],
      ]),
    });
    const localKey = 'acme.gateway/local-preview';
    const localDefinition = localContribution();
    local.providersByContributionKey.set(localKey, localDefinition);
    const candidate = (port: number) => {
      const normalizedEndpointUrl = `http://127.0.0.1:${port}/v1`;
      return {
        v: 1 as const,
        machineId: 'machine-a', contributionKey: localKey, providerName: 'Local',
        endpointTemplateId: 'chat', normalizedEndpointUrl,
        evidence: { kind: 'attributed_listener' as const }, ownership: 'adopted' as const,
        connection: { status: 'enable_default' as const },
      };
    };
    const first = candidate(22434);
    const second = candidate(22435);
    local.discoveryCandidates.mockResolvedValue([first, second]);

    const choices = await local.service.describe({
      machineId: 'machine-a',
      authoringPreview: {
        connectionId: ProviderConnectionIdSchema.parse('pc_local_preview'), contributionKey: localKey, displayName: null,
        selectedCandidateId: null,
      },
    });
    expect(choices).toMatchObject({
      status: 'success',
      authoringPreview: {
        status: 'selection_required',
        candidates: expect.arrayContaining([
          expect.objectContaining({ endpoints: [expect.objectContaining({ normalizedUrl: first.normalizedEndpointUrl })] }),
          expect.objectContaining({ endpoints: [expect.objectContaining({ normalizedUrl: second.normalizedEndpointUrl })] }),
        ]),
      },
    });
    if (choices.status !== 'success' || choices.authoringPreview?.status !== 'selection_required') {
      throw new TypeError('Expected local authoring candidate selection');
    }
    const firstChoice = choices.authoringPreview.candidates.find((entry) =>
      entry.endpoints.some((endpoint) => endpoint.normalizedUrl === first.normalizedEndpointUrl));
    if (!firstChoice) throw new TypeError('Expected first local authoring candidate');

    const selected = await local.service.describe({
      machineId: 'machine-a',
      authoringPreview: {
        connectionId: ProviderConnectionIdSchema.parse('pc_local_preview'), contributionKey: localKey, displayName: null,
        selectedCandidateId: firstChoice.candidateId,
      },
    });
    expect(selected).toMatchObject({
      status: 'success',
      authoringPreview: {
        status: 'resolved', candidateId: firstChoice.candidateId, scope: 'machine', machineId: 'machine-a',
        endpoints: [{ normalizedUrl: first.normalizedEndpointUrl, locality: 'loopback', scope: 'machine' }],
        fingerprint: expect.stringMatching(/^authoring-review:v1:/u), revision: 1,
      },
    });
    if (selected.status !== 'success' || selected.authoringPreview?.status !== 'resolved') {
      throw new TypeError('Expected a resolved local authoring review');
    }
    expect(local.updateProviderSettings).not.toHaveBeenCalled();

    const beforeExpiredCreate = structuredClone(local.getRaw());
    local.discoveryCandidates.mockResolvedValue([second]);
    await expect(local.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_local_preview',
      contributionKey: localKey, displayName: null, savedSecretId: null, enable: true,
      authoringReview: {
        candidateId: firstChoice.candidateId,
        fingerprint: selected.authoringPreview.fingerprint,
        revision: selected.authoringPreview.revision,
      },
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
    expect(local.getRaw()).toEqual(beforeExpiredCreate);

    local.discoveryCandidates.mockResolvedValue([first, second]);
    await expect(local.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_local_preview',
      contributionKey: localKey, displayName: null, savedSecretId: null, enable: true,
      authoringReview: {
        candidateId: firstChoice.candidateId,
        fingerprint: selected.authoringPreview.fingerprint,
        revision: selected.authoringPreview.revision,
      },
    })).resolves.toMatchObject({ status: 'success', created: true, connection: { authorized: true } });
    const persisted = readRetainedProviderSettingsFixture(local.getRaw()).settings.connections
      .find((connection) => connection.id === 'pc_local_preview');
    expect(readOwnRecordValue(persisted?.endpointOverridesByMachineId, 'machine-a')).toEqual([
      { endpointTemplateId: 'chat', baseUrl: first.normalizedEndpointUrl },
    ]);
    expect(local.updateProviderSettings).toHaveBeenCalledTimes(1);
  });

  it('authorizes an aggregator discovery candidate through the ordinary endpoint review without persisting the preview', async () => {
    const adopted = harness({
      dnsEvidence: new Map([['http://127.0.0.1:22434/v1', ['127.0.0.1']]]),
    });
    const aggregatorKey = 'acme.gateway/adopted-aggregator';
    adopted.providersByContributionKey.set(aggregatorKey, adoptedAggregatorContribution());
    adopted.discoveryCandidates.mockResolvedValue([{
      v: 1,
      machineId: 'machine-a',
      contributionKey: aggregatorKey,
      providerName: 'Adopted aggregator',
      endpointTemplateId: 'chat',
      normalizedEndpointUrl: 'http://127.0.0.1:22434/v1',
      evidence: { kind: 'attributed_listener' },
      ownership: 'adopted',
      connection: { status: 'enable_default' },
    }]);

    await expect(adopted.service.describe({
      machineId: 'machine-a',
      authoringPreview: {
        connectionId: ProviderConnectionIdSchema.parse('pc_adopted_aggregator'),
        contributionKey: aggregatorKey,
        displayName: null,
        selectedCandidateId: null,
      },
    })).resolves.toMatchObject({
      status: 'success',
      authoringPreview: {
        status: 'resolved',
        candidateId: expect.stringMatching(/^discovery-candidate:v1:/u),
        scope: 'machine',
        machineId: 'machine-a',
        endpoints: [{
          endpointTemplateId: 'chat',
          normalizedUrl: 'http://127.0.0.1:22434/v1',
          locality: 'loopback',
          scope: 'machine',
        }],
      },
    });
    expect(adopted.discoveryCandidates).toHaveBeenCalled();
    expect(adopted.collectDnsEvidence).toHaveBeenCalled();
    expect(adopted.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('authors an explicit remote endpoint on the same aggregator contribution through ordinary review', async () => {
    const remote = harness({
      dnsEvidence: new Map([['https://remote.gateway.example/v1', ['8.8.8.8']]]),
    });
    const aggregatorKey = 'acme.gateway/adopted-aggregator-remote';
    remote.providersByContributionKey.set(aggregatorKey, adoptedAggregatorContribution());
    const endpointOverrides = [{
      endpointTemplateId: 'chat',
      baseUrl: 'https://remote.gateway.example/v1',
    }];

    const reviewed = await remote.service.describe({
      machineId: 'machine-a',
      authoringPreview: {
        connectionId: ProviderConnectionIdSchema.parse('pc_aggregator_remote'),
        contributionKey: aggregatorKey,
        displayName: 'Remote',
        selectedCandidateId: null,
        endpointOverrides,
      },
    });
    expect(reviewed).toMatchObject({
      status: 'success',
      authoringPreview: {
        status: 'resolved',
        candidateId: null,
        scope: 'account',
        machineId: null,
        endpoints: [{
          endpointTemplateId: 'chat',
          normalizedUrl: 'https://remote.gateway.example/v1',
          locality: 'unknown',
          scope: 'account',
        }],
      },
    });
    if (reviewed.status !== 'success' || reviewed.authoringPreview?.status !== 'resolved') {
      throw new TypeError('Expected a resolved explicit remote authoring review');
    }
    expect(remote.updateProviderSettings).not.toHaveBeenCalled();

    await expect(remote.service.create({
      action: 'createContribution',
      machineId: 'machine-a',
      connectionId: 'pc_aggregator_remote',
      contributionKey: aggregatorKey,
      displayName: 'Remote',
      savedSecretId: null,
      enable: true,
      authoringReview: {
        candidateId: null,
        fingerprint: reviewed.authoringPreview.fingerprint,
        revision: reviewed.authoringPreview.revision,
        endpointOverrides,
      },
    })).resolves.toMatchObject({
      status: 'success',
      created: true,
      connection: { authorized: false, scope: null },
    });
    const persisted = readRetainedProviderSettingsFixture(remote.getRaw()).settings.connections
      .find((connection) => connection.id === 'pc_aggregator_remote');
    expect(persisted?.endpointOverrides).toEqual(endpointOverrides);
    expect(persisted?.endpointOverridesByMachineId).toBeUndefined();
  });

  it('fails local authoring preview closed when authoritative discovery is unavailable', async () => {
    const local = harness();
    const localKey = 'acme.gateway/local-preview-unavailable';
    local.providersByContributionKey.set(localKey, localContribution());
    local.discoveryCandidates.mockRejectedValue(new Error('inventory snapshot unavailable'));
    const beforePreview = structuredClone(local.getRaw());

    await expect(local.service.describe({
      machineId: 'machine-a',
      authoringPreview: {
        connectionId: ProviderConnectionIdSchema.parse('pc_local_preview_unavailable'),
        contributionKey: localKey,
        displayName: null,
        selectedCandidateId: null,
      },
    })).resolves.toMatchObject({
      status: 'error',
      error: {
        code: 'provider_endpoint_unavailable',
        connectionId: 'pc_local_preview_unavailable',
        machineId: 'machine-a',
        retryable: true,
        action: 'retry',
      },
    });
    expect(local.getRaw()).toEqual(beforePreview);
    expect(local.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('never admits a malformed Provider-shaped dependency failure into the service result', async () => {
    const local = harness();
    const localKey = 'acme.gateway/local-preview-malformed-error';
    local.providersByContributionKey.set(localKey, localContribution());
    local.discoveryCandidates.mockRejectedValue({
      v: 1,
      code: 'provider_endpoint_unavailable',
      secret: 'must-not-escape',
    });

    await expect(local.service.describe({
      machineId: 'machine-a',
      authoringPreview: {
        connectionId: ProviderConnectionIdSchema.parse('pc_local_preview_malformed_error'),
        contributionKey: localKey,
        displayName: null,
        selectedCandidateId: null,
      },
    })).resolves.toMatchObject({
      status: 'error',
      error: {
        code: 'provider_endpoint_unavailable',
        retryable: true,
        action: 'retry',
      },
    });
    const result = await local.service.describe({
      machineId: 'machine-a',
      authoringPreview: {
        connectionId: ProviderConnectionIdSchema.parse('pc_local_preview_malformed_error'),
        contributionKey: localKey,
        displayName: null,
        selectedCandidateId: null,
      },
    });
    expect(JSON.stringify(result)).not.toContain('must-not-escape');
  });

  it('describes a canonical-key connection with endpoint, credential, and compatibility facts', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });

    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') }))
      .resolves.toMatchObject({
        status: 'success',
        available: [],
        connections: [{
          contributionKey,
          provenance: 'external',
          sourceStatus: 'available',
          websiteUrl: 'https://gateway.example',
          credential: {
            required: true,
            accountBound: true,
            keyUrl: 'https://gateway.example/keys',
          },
          teamCredentialSourceOffer: {
            connectionId: 'pc_gateway',
            connectionSecurityFingerprint: expect.stringMatching(/^connection-security:v2:/),
            credentialSlotId: 'apiKey',
            label: 'Gateway',
          },
          compatibility: [{ agentTargetKey: 'agent:happier.agent.codex/codex', status: 'experimental' }],
          endpoints: [{ defaultBaseUrl: 'https://gateway.example/v1' }],
        }],
      });
    expect(h.discoveryCandidates).not.toHaveBeenCalled();
    expect(h.localInstallations).not.toHaveBeenCalled();
  });

  it('describes an inherited-name companion credential as absent until the Machine binds it', async () => {
    const h = harness();
    const base = contribution();
    const credential = base.definition.credential!;
    h.providersByContributionKey.set(contributionKey, { ...base, definition: ProviderContributionV1Schema.parse({
      ...base.definition, credential: { ...credential, transports: credential.transports.map(transport => ({
        ...transport, additionalCredentials: [{ slotId: 'toString',
          destination: { kind: 'httpHeader', name: 'x-companion-key', format: 'raw' } }],
      })) },
    }) });
    const connectionId = ProviderConnectionIdSchema.parse('pc_companion');
    const request = { connectionId, machineId: 'machine-a' };
    expect(await h.service.create({ action: 'createContribution', ...request,
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false })).toMatchObject({ status: 'success' });
    expect(await h.service.describe(request)).toMatchObject({ status: 'success', connections: [{ credential: { accountBound: true,
      additionalCredentials: [{ slotId: 'toString', accountBound: false, boundMachineIds: [] }],
    } }] });

    expect(await h.service.bindSecret({ action: 'bindSecret', ...request,
      credentialSlotId: 'toString', savedSecretId: 'secret_api', scope: 'machine' })).toMatchObject({ status: 'success' });
    expect(await h.service.describe(request)).toMatchObject({ status: 'success', connections: [{ credential: { accountBound: true,
      additionalCredentials: [{ slotId: 'toString', accountBound: false, boundMachineIds: ['machine-a'] }],
    } }] });
  });

  it('projects the probe runtime owner identity without deriving it from connection revision or display fields', async () => {
    const h = harness();
    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: 'Work gateway', savedSecretId: 'secret_api', enable: true,
    })).resolves.toMatchObject({
      status: 'success',
      connection: {
        displayName: 'Work gateway',
        probeObservationIdentity: null,
        runtime: { health: 'not_checked', modelCount: null },
      },
    });
    expect(h.runtimeSummary).not.toHaveBeenCalled();
    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') }))
      .resolves.toMatchObject({ status: 'success', connections: [{ probeObservationIdentity: 'probe-observation:v1:fixture-current-facts',
        runtime: { health: 'available', modelCount: 3 } }] });
    expect(h.runtimeSummary).toHaveBeenCalledWith(expect.objectContaining({
      connectionId: 'pc_gateway',
      machineId: 'machine-a',
    }));
    h.runtimeSummary.mockClear();
    await h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_gateway',
      enabled: false, scope: 'connection',
    });
    await expect(h.service.describe({
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
    })).resolves.toMatchObject({
      status: 'success',
      connections: [{
        authorized: false,
        probeObservationIdentity: null,
        runtime: { health: 'not_checked' },
      }],
    });
    expect(h.runtimeSummary).not.toHaveBeenCalled();
  });

  it('projects external provenance for an available contribution before authoring', async () => {
    const h = harness();
    await expect(h.service.describe({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'success',
      available: [{
        contributionKey,
        provenance: 'external',
        endpointTemplates: [{ id: 'responses', protocol: 'openai-responses' }],
      }],
    });
  });

  it('keeps connection authoring available when compatibility runtime projection is unavailable', async () => {
    const h = harness();
    h.acquireCompatibilityProjection.mockImplementationOnce(() => {
      throw new Error('Plugin runtime registry unavailable');
    });

    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    })).resolves.toMatchObject({
      status: 'success',
      connection: { connectionId: 'pc_gateway', compatibility: [] },
    });
  });

  it('schedules one exact post-commit demand refresh only after a connection is enabled', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });
    await expect(h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_gateway', expectedRevision: 0,
      scope: 'machine', endpointTemplateId: 'responses', baseUrl: 'http://127.0.0.1:8080/v1',
    })).resolves.toMatchObject({ status: 'success' });
    expect(h.refreshOnEnable).not.toHaveBeenCalled();
    await expect(h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_gateway', enabled: true, scope: 'machine',
    })).resolves.toMatchObject({ status: 'success', authorized: true });
    expect(h.refreshOnEnable).toHaveBeenCalledTimes(1);
    expect(h.refreshOnEnable).toHaveBeenCalledWith(
      { connectionId: 'pc_gateway', machineId: 'machine-a' },
      'enable',
    );
    await h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_gateway', enabled: false, scope: 'machine',
    });
    expect(h.refreshOnEnable).toHaveBeenCalledTimes(1);
  });

  it('fails closed before reading account settings, registry, DNS, or runtime state', async () => {
    const h = harness({ enabled: false });
    await expect(h.service.describe({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_feature_disabled' },
    });
    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: true,
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    expect(h.loadSnapshot).not.toHaveBeenCalled();
    expect(h.updateProviderSettings).not.toHaveBeenCalled();
    expect(h.collectDnsEvidence).not.toHaveBeenCalled();
    expect(h.runtimeSummary).not.toHaveBeenCalled();
    expect(h.discoveryCandidates).not.toHaveBeenCalled();
    expect(h.localInstallations).not.toHaveBeenCalled();
  });

  it('returns redacted local discovery candidates only when the dependent feature gate is enabled', async () => {
    const enabled = harness();
    await expect(enabled.service.describe({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'success',
      discoveryCandidates: [{ contributionKey, evidence: { kind: 'attributed_listener' } }],
      localInstallations: [{ contributionKey, status: 'installed_not_running' }],
    });
    expect(enabled.discoveryCandidates).toHaveBeenCalledOnce();
    expect(enabled.localInstallations).toHaveBeenCalledOnce();

    const disabled = harness({ localDiscoveryEnabled: false });
    await expect(disabled.service.describe({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'success', discoveryCandidates: [],
      localInstallations: [],
    });
    expect(disabled.discoveryCandidates).not.toHaveBeenCalled();
    expect(disabled.localInstallations).not.toHaveBeenCalled();

    const managedDisabled = harness({ managedEnabled: false });
    await expect(managedDisabled.service.describe({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'success', localInstallations: [{ managedStartAvailable: true }],
    });
  });

  it('carries describe cancellation through the real installation reader and strict response adapter', async () => {
    let started!: () => void;
    const lookupStarted = new Promise<void>(resolve => { started = resolve; });
    const reader = createProviderLocalInstallationReader({
      resolveSystemTool: async () => { started(); return await new Promise<never>(() => {}); },
      runSystemTool: vi.fn(),
    });
    const h = harness({ localInstallations: request => reader.read(request) });
    const source = contribution();
    h.providersByContributionKey.set(contributionKey, { ...source,
      definition: ProviderContributionV1Schema.parse({ ...source.definition,
        kind: 'local', discovery: { v: 1, listener: { executableBasenames: ['gateway'], defaultPorts: [1234] },
          availabilityProbe: { endpointTemplateId: 'responses', path: '/v1/models', parser: 'openai-models' },
          installedCheck: { lookupNames: ['gateway'] } },
      }),
    });
    // The inventory candidate would suppress its installation check.
    h.discoveryCandidates.mockResolvedValue([]);
    const controller = new AbortController();
    const result = createProviderConnectionRpcAdapter(h.service).describeConnections({ machineId: 'machine-a' }, controller.signal);
    await lookupStarted;
    controller.abort();
    await expect(result).resolves.toMatchObject({ status: 'success', localInstallationsStatus: 'incomplete', localInstallations: [] });
  });

  it('preserves configured connections when advisory local installation projection rejects', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });
    const beforeDescribe = structuredClone(h.getRaw());
    h.localInstallations.mockRejectedValueOnce(new Error('installation projection unavailable'));

    await expect(h.service.describe({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'success',
      connections: [{ connectionId: 'pc_gateway' }],
      localInstallations: [],
    });
    expect(h.getRaw()).toEqual(beforeDescribe);
  });

  it('preserves configured connections when advisory discovery projection rejects', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });
    const beforeDescribe = structuredClone(h.getRaw());
    h.discoveryCandidates.mockRejectedValueOnce(new Error('inventory snapshot unavailable'));

    await expect(h.service.describe({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'success',
      connections: [{ connectionId: 'pc_gateway' }],
      discoveryCandidates: [],
    });
    expect(h.getRaw()).toEqual(beforeDescribe);
  });

  it('retains all valid discovery summaries instead of truncating at an arbitrary count', async () => {
    const h = harness();
    h.discoveryCandidates.mockResolvedValue(Array.from({ length: 257 }, (_, index) => ({
      ...h.discoveryCandidate,
      normalizedEndpointUrl: `http://127.0.0.1:${10_000 + index}/`,
    })));
    await expect(h.service.describe({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'success', discoveryCandidatesTruncated: false,
      discoveryCandidates: expect.any(Array),
    });
    const result = await h.service.describe({ machineId: 'machine-a' });
    expect(result.status === 'success' ? result.discoveryCandidates : []).toHaveLength(257);
  });

  it('connects an IPv6 listener while unrelated installation advice is pending', async () => {
    const { OLLAMA_PROVIDER_CONTRIBUTION } = await import('@happier-dev/plugins-ollama');
    const machineId = 'machine-a';
    const pluginId = 'happier.provider.ollama';
    const ollamaKey = `${pluginId}/ollama`;
    const lookupStarted = Promise.withResolvers<void>();
    const releaseLookup = Promise.withResolvers<void>();
    const connectReadInstallation = Promise.withResolvers<'Connect waited for unrelated installation advice'>();
    const describeController = new AbortController();
    let holdInstallation = false;
    const reader = createProviderLocalInstallationReader({
      resolveSystemTool: async () => {
        if (holdInstallation) {
          lookupStarted.resolve();
          await releaseLookup.promise;
        }
        return { ok: true, command: 'local-server', args: [], source: 'system' };
      },
      runSystemTool: vi.fn(),
    });
    const h = harness({
      localInstallations: (request) => {
        if (holdInstallation && request.signal !== describeController.signal) {
          connectReadInstallation.resolve('Connect waited for unrelated installation advice');
        }
        return reader.read(request);
      },
      dnsEvidence: new Map([
        ['http://127.0.0.1:11434/', ['127.0.0.1']],
        ['http://127.0.0.1:11434/v1', ['127.0.0.1']],
        ['http://[::1]:11434/', ['::1']],
        ['http://[::1]:11434/v1', ['::1']],
      ]),
    });
    const unrelated = localContribution();
    const discovery = unrelated.definition.discovery;
    if (!discovery) throw new Error('Expected local discovery');
    h.providersByContributionKey.set(contributionKey, {
      ...unrelated,
      definition: ProviderContributionV1Schema.parse({
        ...unrelated.definition,
        discovery: {
          ...discovery,
          listener: { ...discovery.listener, defaultPorts: [1234] },
          installedCheck: { lookupNames: ['local-server'] },
        },
      }),
    });
    h.providersByContributionKey.set(ollamaKey, {
      provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
      identity: { pluginId, localId: 'ollama' }, definition: ProviderContributionV1Schema.parse(OLLAMA_PROVIDER_CONTRIBUTION),
    });
    const snapshot = normalizeLocalServiceScan({
      machineId, now: 100, previous: null, workspaces: [],
      listeners: [{ address: '::', port: 11434, protocol: 'tcp' }],
      processes: new Map(),
    });
    h.discoveryCandidates.mockImplementation(({ registry, connections }) =>
      projectProviderDiscoveryCandidates({ snapshot, registry, connections }));

    const rpc = createProviderConnectionRpcAdapter(h.service);
    const described = await rpc.describeConnections({ machineId });
    const candidate = described.status === 'success'
      ? described.discoveryCandidates.find((entry) => entry.contributionKey === ollamaKey)
      : undefined;
    if (!candidate?.candidateId) throw new Error('Expected a detected listener');

    holdInstallation = true;
    const pendingDescription = rpc.describeConnections({ machineId }, describeController.signal);
    let connecting: ReturnType<typeof rpc.mutateConnection> | undefined;
    try {
      await Promise.race([
        lookupStarted.promise,
        pendingDescription.then(() => { throw new Error('Describe settled before starting the installation lookup'); }),
      ]);
      connecting = rpc.mutateConnection({
        action: 'enableDetected', machineId, candidateId: candidate.candidateId,
        displayName: null, savedSecretId: null,
      });
      const result = await Promise.race([connecting, connectReadInstallation.promise]);
      expect(result).toMatchObject({ status: 'success', connection: { authorized: true } });
      const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
      expect(settings.connections[0]?.endpointOverridesByMachineId?.[machineId]).toEqual([
        { endpointTemplateId: 'ollama-native', baseUrl: 'http://[::1]:11434/' },
        { endpointTemplateId: 'ollama-openai-chat', baseUrl: 'http://[::1]:11434/v1' },
        { endpointTemplateId: 'ollama-openai-responses', baseUrl: 'http://[::1]:11434/v1' },
      ]);
    } finally {
      releaseLookup.resolve();
      await Promise.all([pendingDescription, connecting]);
    }
    await expect(pendingDescription).resolves.toMatchObject({
      status: 'success',
      discoveryCandidates: [candidate],
      localInstallationsStatus: 'complete',
      localInstallations: [{ contributionKey, status: 'installed_not_running' }],
    });
  });

  it('atomically creates, machine-overrides, and grants a revalidated detected listener', async () => {
    const h = harness({ dnsEvidence: new Map([['http://127.0.0.1:22434/v1', ['127.0.0.1']]]) });
    h.providersByContributionKey.set(contributionKey, localContribution());
    const currentCandidate = {
      v: 1,
      machineId: 'machine-a',
      contributionKey,
      providerName: 'Local',
      endpointTemplateId: 'chat',
      normalizedEndpointUrl: 'http://127.0.0.1:22434/v1',
      candidateId: createProviderDiscoveryCandidateIdV1({
        machineId: 'machine-a',
        contributionKey,
        endpointTemplateId: 'chat',
        normalizedEndpointUrl: 'http://127.0.0.1:22434/v1',
      }),
      evidence: { kind: 'attributed_listener' },
      ownership: 'adopted',
      connection: { status: 'enable_default' },
    } as const;
    h.discoveryCandidates.mockResolvedValue([currentCandidate]);

    const result = await h.service.enableDetected({
      action: 'enableDetected', machineId: 'machine-a', connectionId: 'pc_local',
      candidateId: currentCandidate.candidateId,
      displayName: null, savedSecretId: null,
    });
    expect(result).toMatchObject({
      status: 'success', connectionId: 'pc_local', authorized: true, scope: 'machine',
    });
    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.connections[0]?.endpointOverridesByMachineId?.['machine-a']).toEqual([
      { endpointTemplateId: 'chat', baseUrl: 'http://127.0.0.1:22434/v1' },
    ]);
    expect(settings.machineGrants).toHaveLength(1);
    expect(settings.accountGrants).toHaveLength(0);
    expect(h.updateProviderSettings).toHaveBeenCalledTimes(1);
  });

  it('reviews and saves a named listener beside the managed default', async () => {
    const h = harness({ dnsEvidence: new Map([['http://127.0.0.1:22434/v1', ['127.0.0.1']]]) });
    const local = localContribution();
    h.providersByContributionKey.set(contributionKey, { ...local,
      definition: ProviderContributionV1Schema.parse({ ...local.definition,
        managedRuntime: { kind: 'managed', endpointTemplateIds: ['chat'] } }),
    });
    const managed = ProviderConnectionV1Schema.parse({
      v: 1, id: 'pc_managed', source: { kind: 'contribution', contributionKey },
      role: 'default', displayName: 'Managed', displayNameMode: 'automatic',
      deployment: { kind: 'managedLocal' }, revision: 1, createdAt: 1, updatedAt: 1,
    });
    h.setRaw({ ...h.getRaw(), providerSettingsV1: { ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [managed] } });
    const machineId = 'machine-a';
    const snapshot = normalizeLocalServiceScan({
      machineId, now: 100, previous: null, workspaces: [],
      listeners: [{ pid: 42, address: '127.0.0.1', port: 22434, protocol: 'tcp' }],
      processes: new Map([[42, { pid: 42, command: '/usr/bin/local-server' }]]),
    });
    h.discoveryCandidates.mockImplementation(({ registry, connections }) =>
      projectProviderDiscoveryCandidates({ snapshot, registry, connections }));
    const rpc = createProviderConnectionRpcAdapter(h.service);
    const described = await rpc.describeConnections({ machineId });
    expect(described).toMatchObject({ status: 'success',
      discoveryCandidates: [{ connection: { status: 'requires_named_connection' } }] });
    const candidate = described.status === 'success' ? described.discoveryCandidates[0] : undefined;
    if (!candidate?.candidateId) throw new Error('Expected a detected listener');
    const draft = { connectionId: ProviderConnectionIdSchema.parse('pc_named'), contributionKey,
      displayName: 'Local listener', selectedCandidateId: candidate.candidateId };
    const reviewed = await rpc.describeConnections({ machineId, authoringPreview: draft });
    if (reviewed.status !== 'success' || reviewed.authoringPreview?.status !== 'resolved') {
      throw new Error('Expected reviewed listener');
    }
    const { candidateId, fingerprint, revision } = reviewed.authoringPreview;
    await expect(rpc.mutateConnection({ action: 'createContribution', machineId,
      connectionId: draft.connectionId, contributionKey, displayName: draft.displayName,
      savedSecretId: null, enable: true, authoringReview: { candidateId, fingerprint, revision },
    })).resolves.toMatchObject({ status: 'success', created: true,
      connection: { connectionId: draft.connectionId, role: 'named', deployment: { kind: 'external' } } });
    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.connections).toEqual([managed, expect.objectContaining({ id: draft.connectionId, role: 'named' })]);
  });

  it('makes the id of a detected connection when none is given, and names it in the answer', async () => {
    const h = harness({ dnsEvidence: new Map([['http://127.0.0.1:22434/v1', ['127.0.0.1']]]) });
    h.providersByContributionKey.set(contributionKey, localContribution());
    const normalizedEndpointUrl = 'http://127.0.0.1:22434/v1';
    const candidateId = createProviderDiscoveryCandidateIdV1({
      machineId: 'machine-a', contributionKey, endpointTemplateId: 'chat', normalizedEndpointUrl,
    });
    const found = { v: 1, machineId: 'machine-a', contributionKey, providerName: 'Local', endpointTemplateId: 'chat',
      normalizedEndpointUrl, candidateId, evidence: { kind: 'attributed_listener' }, ownership: 'adopted' } as const;
    h.discoveryCandidates.mockResolvedValue([{ ...found, connection: { status: 'enable_default' } }]);
    const enable = () => h.service.enableDetected({ action: 'enableDetected', machineId: 'machine-a', candidateId,
      displayName: null, savedSecretId: null });

    const result = await enable();
    expect(result).toMatchObject({ status: 'success', connectionId: expect.stringMatching(/^pc_/), authorized: true });
    if (result.status !== 'success') throw new Error('expected a connection');
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.connections.map(({ id }) => id)).toEqual([result.connectionId]);

    h.discoveryCandidates.mockResolvedValue([{ ...found, connection: { status: 'matched', connectionId: ProviderConnectionIdSchema.parse(result.connectionId) } }]);
    await expect(enable()).resolves.toMatchObject({ status: 'success', connectionId: result.connectionId });
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.connections).toHaveLength(1);
  });

  it('binds a current shared Saved Secret through the detected-listener authoring choke point', async () => {
    const h = harness({
      includeSecret: false,
      savedSecretResources: [sharedSecretResource],
      savedSecretCatalogState: 'ready',
      dnsEvidence: new Map([['http://127.0.0.1:22434/v1', ['127.0.0.1']]]),
    });
    const local = localContribution();
    const requiredCredential = contribution().definition.credential!;
    h.providersByContributionKey.set(contributionKey, {
      ...local,
      definition: ProviderContributionV1Schema.parse({
        ...local.definition,
        credential: {
          ...requiredCredential,
          transports: requiredCredential.transports.map((transport) => ({
            ...transport,
            protocols: ['openai-chat'],
          })),
        },
      }),
    });
    const normalizedEndpointUrl = 'http://127.0.0.1:22434/v1';
    const candidateId = createProviderDiscoveryCandidateIdV1({
      machineId: 'machine-a', contributionKey, endpointTemplateId: 'chat', normalizedEndpointUrl,
    });
    const found: ProviderDiscoveryCandidateV1 = {
      v: 1,
      machineId: 'machine-a',
      contributionKey,
      providerName: 'Local',
      endpointTemplateId: 'chat',
      normalizedEndpointUrl,
      candidateId,
      evidence: { kind: 'attributed_listener' },
      ownership: 'adopted',
      connection: { status: 'enable_default' },
    };
    h.discoveryCandidates.mockResolvedValue([found]);

    await expect(h.service.enableDetected({
      action: 'enableDetected', machineId: 'machine-a', connectionId: 'pc_local_shared',
      candidateId, displayName: null, savedSecretId: sharedSecretRef,
    })).resolves.toMatchObject({ status: 'success', connectionId: 'pc_local_shared', authorized: true });
    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(readOwnRecordValue(settings.secretBindingsByConnectionId, 'pc_local_shared')?.byMachineId)
      .toEqual({ 'machine-a': { apiKey: sharedSecretRef } });

    // Found again as this connection: enabling it without naming a key keeps the one it has.
    h.discoveryCandidates.mockResolvedValue([{ ...found, connection: { status: 'matched', connectionId: ProviderConnectionIdSchema.parse('pc_local_shared') } }]);
    const again = () => h.service.enableDetected({ action: 'enableDetected', machineId: 'machine-a', connectionId: 'pc_local_shared',
      candidateId, displayName: null, savedSecretId: null });
    await expect(again()).resolves.toMatchObject({ status: 'success', authorized: true });
    expect(readOwnRecordValue(readRetainedProviderSettingsFixture(h.getRaw()).settings.secretBindingsByConnectionId, 'pc_local_shared')?.byMachineId)
      .toEqual({ 'machine-a': { apiKey: sharedSecretRef } });

    await h.service.bindSecret({ action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_local_shared',
      credentialSlotId: 'apiKey', savedSecretId: null, scope: 'machine' });
    await expect(again()).resolves.toMatchObject({ status: 'error', error: { code: 'provider_secret_missing' } });
  });

  it('never starts or mutates an adopted aggregator process while enabling and deleting its connection', async () => {
    const h = harness({ dnsEvidence: new Map([['http://127.0.0.1:22434/v1', ['127.0.0.1']]]) });
    h.providersByContributionKey.set(contributionKey, adoptedAggregatorContribution());
    const normalizedEndpointUrl = 'http://127.0.0.1:22434/v1';
    const candidateId = createProviderDiscoveryCandidateIdV1({
      machineId: 'machine-a',
      contributionKey,
      endpointTemplateId: 'chat',
      normalizedEndpointUrl,
    });
    h.discoveryCandidates.mockResolvedValue([{
      v: 1,
      machineId: 'machine-a',
      contributionKey,
      providerName: 'Adopted aggregator',
      endpointTemplateId: 'chat',
      normalizedEndpointUrl,
      candidateId,
      evidence: { kind: 'attributed_listener' },
      ownership: 'adopted',
      connection: { status: 'enable_default' },
    }]);

    await expect(h.service.enableDetected({
      action: 'enableDetected',
      machineId: 'machine-a',
      connectionId: 'pc_adopted',
      candidateId,
      displayName: null,
      savedSecretId: null,
    })).resolves.toMatchObject({ status: 'success', authorized: true });
    await expect(h.service.delete({
      action: 'delete',
      machineId: 'machine-a',
      connectionId: 'pc_adopted',
    })).resolves.toMatchObject({ status: 'success', connectionId: 'pc_adopted' });
    expect(h.startManagedProviderRuntime).not.toHaveBeenCalled();
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.connections).toEqual([]);
  });

  it('rejects a detected-listener candidate whose opaque id does not describe its current facts', async () => {
    const h = harness({ dnsEvidence: new Map([['http://127.0.0.1:22434/v1', ['127.0.0.1']]]) });
    h.providersByContributionKey.set(contributionKey, localContribution());
    h.discoveryCandidates.mockResolvedValue([{
      v: 1,
      machineId: 'machine-a',
      contributionKey,
      providerName: 'Local',
      endpointTemplateId: 'chat',
      normalizedEndpointUrl: 'http://127.0.0.1:22434/v1',
      candidateId: 'discovery-candidate:v1:not-the-current-facts',
      evidence: { kind: 'attributed_listener' },
      ownership: 'adopted',
      connection: { status: 'enable_default' },
    }]);
    const before = structuredClone(h.getRaw());

    await expect(h.service.enableDetected({
      action: 'enableDetected', machineId: 'machine-a', connectionId: 'pc_local',
      candidateId: 'discovery-candidate:v1:not-the-current-facts',
      displayName: null, savedSecretId: null,
    })).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_authorization_changed' },
    });
    expect(h.getRaw()).toEqual(before);
    expect(h.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('rejects an expired detected-listener candidate without writing settings', async () => {
    const h = harness({ dnsEvidence: new Map([['http://127.0.0.1:22434/v1', ['127.0.0.1']]]) });
    h.providersByContributionKey.set(contributionKey, localContribution());
    h.discoveryCandidates.mockResolvedValue([{
      v: 1,
      machineId: 'machine-a',
      contributionKey,
      providerName: 'Local',
      endpointTemplateId: 'chat',
      normalizedEndpointUrl: 'http://127.0.0.1:22435/v1',
      candidateId: 'discovery-candidate:v1:replacement-listener',
      evidence: { kind: 'attributed_listener' },
      ownership: 'adopted',
      connection: { status: 'enable_default' },
    }]);
    const before = structuredClone(h.getRaw());

    await expect(h.service.enableDetected({
      action: 'enableDetected', machineId: 'machine-a', connectionId: 'pc_local',
      candidateId: 'discovery-candidate:v1:expired-listener',
      displayName: null, savedSecretId: null,
    })).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_authorization_changed' },
    });
    expect(h.getRaw()).toEqual(before);
    expect(h.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('starts an installed Provider alongside an external default without changing the saved connection', async () => {
    const external = ProviderConnectionV1Schema.parse({
      v: 1, id: 'pc_external', source: { kind: 'contribution', contributionKey },
      role: 'default', displayName: 'External', displayNameMode: 'automatic',
      deployment: { kind: 'external' }, revision: 1, createdAt: 1, updatedAt: 1,
    });
    const h = harness({ managedEnabled: false, rowBacked: true,
      providerSettings: { ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [external] } });
    const managed = localContribution();
    const withManaged = {
      ...managed,
      definition: ProviderContributionV1Schema.parse({
        ...managed.definition,
        managedRuntime: {
          kind: 'managed',
          endpointTemplateIds: ['chat'],
        },
      }),
    };
    h.providersByContributionKey.set(contributionKey, withManaged);
    await expect(h.service.startLocal({
      action: 'startLocal', machineId: 'machine-a', contributionKey,
    })).resolves.toMatchObject({ status: 'success', contributionKey, phase: 'running' });
    expect(h.discoveryCandidates).not.toHaveBeenCalled();
    expect(h.updateProviderSettings).not.toHaveBeenCalled();
    expect(h.startManagedProviderRuntime).toHaveBeenCalledOnce();
    expect(h.startManagedProviderRuntime).toHaveBeenCalledWith({
      contributionKey,
      identity: { pluginId: 'acme.gateway', localId: 'gateway' },
      request: {
        reason: 'explicitStartLocal',
        endpointTemplateIds: ['chat'],
      },
      purposeBindings: { v: 1, bindings: [] },
      isAuthorizationCurrent: expect.any(Function),
      revalidateAuthorization: expect.any(Function),
    });

    const startInput = h.startManagedProviderRuntime.mock.calls[0]?.[0];
    expect(startInput?.isAuthorizationCurrent()).toBe(true);
    await expect(startInput?.revalidateAuthorization()).resolves.toBe(true);

    h.providersByContributionKey.set(contributionKey, managedContribution());
    await expect(h.service.startLocal({
      action: 'startLocal', machineId: 'machine-a', contributionKey,
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_not_found' } });
    expect(h.startManagedProviderRuntime).toHaveBeenCalledOnce();
  });

  it('keeps the admitted runtime registry lease through local start revalidation', async () => {
    const admittedProvidersByContributionKey = new Map<string, ResolvedProviderContribution>();
    const release = vi.fn(async () => undefined);
    const admittedLease: PluginRuntimeRegistryLease = {
      registry: {
        generation: 7,
        contributes: { providersByContributionKey: admittedProvidersByContributionKey },
      } as unknown as ResolvedExecutablePluginRuntimeRegistry,
      source: 'active',
      durableRevision: -1,
      release,
    };
    const h = harness({
      managedEnabled: false,
      managedRuntimeRegistryLease: admittedLease,
    });
    const managed = localContribution();
    admittedProvidersByContributionKey.set(contributionKey, {
      ...managed,
      definition: ProviderContributionV1Schema.parse({
        ...managed.definition,
        managedRuntime: {
          kind: 'managed',
          endpointTemplateIds: ['chat'],
        },
      }),
    });
    h.startManagedProviderRuntime.mockImplementation(async (request) => {
      await expect(request.revalidateAuthorization()).resolves.toBe(true);
      return { status: 'running' as const };
    });

    await expect(h.service.startLocal({
      action: 'startLocal', machineId: 'machine-a', contributionKey,
    })).resolves.toMatchObject({ status: 'success', phase: 'running' });

    const startInput = h.startManagedProviderRuntime.mock.calls[0]?.[0];
    expect(startInput?.runtimeRegistryLease).toBe(admittedLease);
    expect(release).toHaveBeenCalledOnce();
    expect(h.loadSnapshot).toHaveBeenCalledTimes(2);
    const initialProjection = h.loadSnapshot.mock.calls[0]?.[0];
    const revalidatedProjection = h.loadSnapshot.mock.calls[1]?.[0];
    expect(revalidatedProjection).toBe(initialProjection);
    expect(initialProjection).toMatchObject({ generation: '7' });
    expect(initialProjection?.registry.runtimeRegistryGeneration).toBe(7);
    expect(initialProjection?.registry.providersByContributionKey)
      .toBe(admittedProvidersByContributionKey);
  });

  it.each(['bundled', 'path', 'package'] as const)(
    'passes the canonical selected managed binding snapshot for a %s Provider explicit start',
    async (source) => {
      const h = harness({ managedEnabled: false });
      h.discoveryCandidates.mockResolvedValue([]);
      h.providersByContributionKey.set(
        contributionKey,
        managedContributionForSource(source),
      );
      h.setRaw({
        providerSettingsV1: ProviderSettingsV1Schema.parse({
          ...DEFAULT_PROVIDER_SETTINGS_V1,
          connections: [ProviderConnectionV1Schema.parse({
            v: 1,
            id: 'pc_managed',
            source: { kind: 'contribution', contributionKey },
            role: 'default',
            displayName: 'Managed Gateway',
            displayNameMode: 'automatic',
            deployment: { kind: 'managedLocal' },
            purposeBindingDefaults: {
              upstream: {
                kind: 'account',
                account: {
                  service: {
                    pluginId: 'happier.connected-account.openai',
                    localId: 'openai',
                  },
                  accountId: 'work',
                },
              },
            },
            revision: 4,
            createdAt: 1,
            updatedAt: 4,
          })],
        }),
        secrets: [],
      });

      await expect(h.service.startLocal({
        action: 'startLocal', machineId: 'machine-a', contributionKey,
      })).resolves.toMatchObject({ status: 'success', phase: 'running' });

      expect(h.startManagedProviderRuntime).toHaveBeenCalledWith(expect.objectContaining({
        contributionKey,
        identity: { pluginId: 'acme.gateway', localId: 'gateway' },
        purposeBindings: {
          v: 1,
          bindings: [{
            purpose: {
              consumer: { pluginId: 'acme.gateway', localId: 'gateway' },
              purpose: 'upstream',
            },
            target: {
              kind: 'account',
              account: {
                service: {
                  pluginId: 'happier.connected-account.openai',
                  localId: 'openai',
                },
                accountId: 'work',
              },
            },
          }],
        },
      }));

      const startInput = h.startManagedProviderRuntime.mock.calls[0]?.[0];
      await expect(startInput?.revalidateAuthorization()).resolves.toBe(true);
      const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
      h.setRaw({
        ...h.getRaw(),
        providerSettingsV1: ProviderSettingsV1Schema.parse({
          ...settings,
          connections: settings.connections.map((connection) => (
            connection.id !== 'pc_managed'
              ? connection
              : {
                  ...connection,
                  purposeBindingDefaults: {
                    upstream: {
                      kind: 'account',
                      account: {
                        service: {
                          pluginId: 'happier.connected-account.openai',
                          localId: 'openai',
                        },
                        accountId: 'replacement',
                      },
                    },
                  },
                  revision: connection.revision + 1,
                  updatedAt: connection.updatedAt + 1,
                }
          )),
        }),
      });
      await expect(startInput?.revalidateAuthorization()).resolves.toBe(false);
    },
  );

  it('G1 starts the selected named connection and refuses a different saved gateway machine', async () => {
    const h = harness({ managedEnabled: false });
    h.providersByContributionKey.set(contributionKey, managedContribution());
    const connection = (id: string, role: 'default' | 'named', accountId: string) => ProviderConnectionV1Schema.parse({
      v: 1, id, source: { kind: 'contribution', contributionKey }, role,
      displayName: id, displayNameMode: 'custom', deployment: { kind: 'managedLocal' },
      purposeBindingDefaults: { upstream: { kind: 'account', account: {
        service: { pluginId: 'happier.connected-account.openai', localId: 'openai' }, accountId,
      } } }, revision: 1, createdAt: 1, updatedAt: 1,
    });
    h.setRaw({ providerSettingsV1: ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [connection('pc_default', 'default', 'default-account'), connection('pc_named', 'named', 'selected-account')],
    }), secrets: [] });
    await expect(h.service.startLocal({ action: 'startLocal', machineId: 'machine-a', contributionKey, connectionId: 'pc_named' }))
      .resolves.toMatchObject({ status: 'success', phase: 'running' });
    expect(h.startManagedProviderRuntime.mock.calls[0]?.[0]).toMatchObject({
      connectionId: 'pc_named', purposeBindings: { bindings: [{ target: { account: { accountId: 'selected-account' } } }] },
    });
    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    h.setRaw({ ...h.getRaw(), providerSettingsV1: ProviderSettingsV1Schema.parse({
      ...settings, connections: settings.connections.map(record => record.id === 'pc_named'
        ? { ...record, gatewayPlacement: { kind: 'machine', machineId: 'machine-b' } } : record),
    }) });
    // This is the executable plugin boundary: a refused machine action must
    // never reach runtime.start or allocate a worker-local gateway.
    h.startManagedProviderRuntime.mockImplementation(async () => { throw new Error('wrong-machine runtime must not start'); });
    await expect(h.service.startLocal({ action: 'startLocal', machineId: 'machine-a', contributionKey, connectionId: 'pc_named' }))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_not_enabled_on_machine' } });
  });

  it('keeps explicit managed-start authorization current when equivalent purpose bindings reorder', async () => {
    const h = harness({ managedEnabled: false });
    h.discoveryCandidates.mockResolvedValue([]);
    h.providersByContributionKey.set(
      contributionKey,
      managedContributionWithTwoPurposes(),
    );
    const upstream = {
      kind: 'account' as const,
      account: {
        service: {
          pluginId: 'happier.connected-account.openai',
          localId: 'openai',
        },
        accountId: 'work',
      },
    };
    const secondary = {
      kind: 'account' as const,
      account: {
        service: {
          pluginId: 'happier.connected-account.openai',
          localId: 'openai',
        },
        accountId: 'secondary',
      },
    };
    h.setRaw({
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [ProviderConnectionV1Schema.parse({
          v: 1,
          id: 'pc_managed',
          source: { kind: 'contribution', contributionKey },
          role: 'default',
          displayName: 'Managed Gateway',
          displayNameMode: 'automatic',
          deployment: { kind: 'managedLocal' },
          purposeBindingDefaults: { upstream, secondary },
          revision: 4,
          createdAt: 1,
          updatedAt: 4,
        })],
      }),
      secrets: [],
    });

    await expect(h.service.startLocal({
      action: 'startLocal', machineId: 'machine-a', contributionKey,
    })).resolves.toMatchObject({ status: 'success', phase: 'running' });
    const startInput = h.startManagedProviderRuntime.mock.calls[0]?.[0];
    await expect(startInput?.revalidateAuthorization()).resolves.toBe(true);

    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    h.setRaw({
      ...h.getRaw(),
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...settings,
        connections: settings.connections.map((connection) => (
          connection.id !== 'pc_managed'
            ? connection
            : {
                ...connection,
                purposeBindingDefaults: { secondary, upstream },
              }
        )),
      }),
    });

    await expect(startInput?.revalidateAuthorization()).resolves.toBe(true);
  });

  it('refuses a managed explicit start with connected-account declarations before service supervision when no default connection is configured', async () => {
    const h = harness({ managedEnabled: false });
    h.discoveryCandidates.mockResolvedValue([]);
    h.providersByContributionKey.set(
      contributionKey,
      managedContributionForSource('path'),
    );

    await expect(h.service.startLocal({
      action: 'startLocal', machineId: 'machine-a', contributionKey,
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_not_found' },
    });
    expect(h.startManagedProviderRuntime).not.toHaveBeenCalled();
  });

  it('persists and projects gateway configuration with revision-checked edit, reset and external-mode removal', async () => {
    const h = harness({ managedEnabled: false });
    h.providersByContributionKey.set(contributionKey, managedContribution());
    h.setRaw({
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [ProviderConnectionV1Schema.parse({
          v: 1, id: 'pc_managed', source: { kind: 'contribution', contributionKey },
          role: 'default', displayName: 'Gateway', displayNameMode: 'automatic',
          revision: 0, createdAt: 1, updatedAt: 1,
        })],
        manualModelsByConnectionId: { pc_managed: [{ id: 'fast-model', addedAt: 1 }] },
      }),
      secrets: [],
    });
    const request = {
      action: 'update' as const, machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_managed'), expectedRevision: 0,
      deployment: {
        kind: 'managedLocal' as const,
        purposeBindingDefaults: {
          upstream: { kind: 'group' as const, service: { pluginId: 'happier.connected-account.openai', localId: 'openai' }, groupId: 'pool-a' },
        },
      },
      gatewayPlacement: { kind: 'machine' as const, machineId: 'hub-a' },
      roleModels: { reviewer: 'fast-model' },
    };
    await expect(createProviderConnectionRpcAdapter(h.service).mutateConnection(request)).resolves.toMatchObject({
      status: 'success', action: 'update', connection: {
        revision: 1, gatewayPlacement: request.gatewayPlacement, roleModels: request.roleModels,
      },
    });
    const saved = readRetainedProviderSettingsFixture(h.getRaw()).settings.connections[0];
    expect(saved).toMatchObject({ gatewayPlacement: request.gatewayPlacement, roleModels: request.roleModels });
    await expect(h.service.update({ ...request, expectedRevision: 0, gatewayPlacement: null })).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_connection_changed' },
    });
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.connections[0]).toEqual(saved);
    await expect(h.service.update({
      action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_managed'), expectedRevision: 1,
      roleModels: null,
    })).resolves.toMatchObject({ status: 'success', revision: 2, gatewayPlacement: request.gatewayPlacement });
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.connections[0]?.roleModels).toBeUndefined();
    await expect(h.service.update({ ...request, expectedRevision: 2 })).resolves.toMatchObject({ status: 'success', revision: 3 });
    await expect(h.service.update({
      action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_managed'), expectedRevision: 3, deployment: { kind: 'external' },
    })).resolves.toMatchObject({ status: 'success', revision: 4 });
    const external = readRetainedProviderSettingsFixture(h.getRaw()).settings.connections[0];
    expect(external?.gatewayPlacement).toBeUndefined();
    expect(external?.roleModels).toBeUndefined();
    await expect(h.service.update({
      action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_managed'), expectedRevision: 4, roleModels: request.roleModels,
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_invalid' } });
  });

  it('saves empty gateway slots without permitting an unbound runtime, and refuses invalid vendor targets', async () => {
    const h = harness();
    h.providersByContributionKey.set(contributionKey, managedContribution());
    h.setRaw({
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [ProviderConnectionV1Schema.parse({
          v: 1, id: 'pc_managed', source: { kind: 'contribution', contributionKey },
          role: 'default', displayName: 'Gateway', displayNameMode: 'automatic',
          deployment: { kind: 'managedLocal' },
          purposeBindingDefaults: { upstream: {
            kind: 'group', service: { pluginId: 'happier.connected-account.openai', localId: 'openai' }, groupId: 'pool-a',
          } },
          revision: 1, createdAt: 1, updatedAt: 1,
        })],
      }), secrets: [],
    });
    await expect(h.service.update({
      action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_managed'), expectedRevision: 1,
      deployment: { kind: 'managedLocal', purposeBindingDefaults: {} },
    })).resolves.toMatchObject({ status: 'success', revision: 2, authorized: false });
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.connections[0]?.purposeBindingDefaults).toEqual({});
    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_managed') }))
      .resolves.toMatchObject({ status: 'success', connections: [{ authorized: false,
        authorizationError: { code: 'provider_connection_invalid', action: 'review_connection', retryable: false,
          reason: 'managed_purpose_bindings_missing' },
      }] });
    await expect(h.service.setEnabled({ action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_managed',
      scope: 'machine', enabled: true })).resolves.toMatchObject({ status: 'error', error: {
        code: 'provider_connection_invalid', retryable: false, action: 'review_connection',
        reason: 'managed_purpose_bindings_missing',
      } });
    await expect(h.service.startLocal({ action: 'startLocal', machineId: 'machine-a', contributionKey }))
      .resolves.toMatchObject({ status: 'error', error: {
        code: 'provider_connection_invalid', retryable: false, action: 'review_connection',
        reason: 'managed_purpose_bindings_missing',
      } });
    expect(h.startManagedProviderRuntime).not.toHaveBeenCalled();
    const before = structuredClone(h.getRaw());
    await expect(h.service.update({
      action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_managed'), expectedRevision: 2,
      deployment: { kind: 'managedLocal', purposeBindingDefaults: { upstream: {
        kind: 'group', service: { pluginId: 'other-vendor', localId: 'other' }, groupId: 'wrong-pool',
      } } },
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_invalid' } });
    expect(h.getRaw()).toEqual(before);
  });

  it('authors a managed Provider deployment without depending on the UI Local Services gate', async () => {
    const h = harness({ managedEnabled: false });
    h.providersByContributionKey.set(contributionKey, managedContribution());
    h.setRaw({
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [ProviderConnectionV1Schema.parse({
          v: 1,
          id: 'pc_managed',
          source: { kind: 'contribution', contributionKey },
          role: 'default',
          displayName: 'Gateway',
          displayNameMode: 'automatic',
          revision: 0,
          createdAt: 1,
          updatedAt: 1,
        })],
      }),
      secrets: [],
    });

    await expect(h.service.update({
      action: 'update',
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_managed'),
      expectedRevision: 0,
      deployment: {
        kind: 'managedLocal',
        purposeBindingDefaults: {
          upstream: {
            kind: 'group',
            service: {
              pluginId: 'happier.connected-account.openai',
              localId: 'openai',
            },
            groupId: 'team',
          },
        },
      },
    })).resolves.toMatchObject({
      status: 'success',
      deployment: { kind: 'managedLocal' },
    });
  });

  it('atomically creates, binds, and grants a contribution connection using shared syntax-derived fingerprints', async () => {
    const h = harness();
    const result = await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: true,
    });
    expect(result).toMatchObject({
      status: 'success', connection: {
        connectionId: 'pc_gateway', contributionKey, authorized: false, scope: null,
      },
    });
    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.connections).toHaveLength(1);
    expect(readOwnRecordValue(settings.secretBindingsByConnectionId, 'pc_gateway')?.account).toEqual({ apiKey: 'secret_api' });
    expect(settings.accountGrants).toHaveLength(1);
    expect(settings.machineGrants).toHaveLength(0);
    expect(h.updateProviderSettings).toHaveBeenCalledTimes(1);
    expect(h.collectDnsEvidence).not.toHaveBeenCalled();
  });

  it('treats an existing default as an exact no-op without persisting or binding a prepared secret', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });
    const before = structuredClone(h.getRaw());
    h.updateProviderSettings.mockClear();

    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_unused',
      contributionKey, displayName: null, savedSecretId: 'secret_replacement', enable: false,
      preparedSavedSecret: {
        id: 'secret_replacement',
        record: SavedSecretSchema.parse({
          id: 'secret_replacement', name: 'Replacement', kind: 'apiKey',
          encryptedValue: { _isSecretValue: true, value: 'replacement-secret' },
          createdAt: 100, updatedAt: 100,
        }),
      },
    })).resolves.toMatchObject({
      status: 'success',
      created: false,
      connection: { connectionId: 'pc_gateway' },
    });

    expect(h.getRaw()).toEqual(before);
    expect(h.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('refuses authorization when endpoint fingerprints change between preview and the winning CAS', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_gateway', expectedRevision: 0,
      scope: 'account', endpointTemplateId: 'responses', baseUrl: 'https://1.1.1.1/v1',
    });
    h.beforeNextUpdate((raw) => {
      const current = readRetainedProviderSettingsFixture(raw).settings;
      return {
        ...raw,
        providerSettingsV1: ProviderSettingsV1Schema.parse({
          ...current,
          connections: current.connections.map((connection) => connection.id === 'pc_gateway'
            ? ProviderConnectionV1Schema.parse({
                ...connection,
                endpointOverrides: [{ endpointTemplateId: 'responses', baseUrl: 'https://8.8.8.8/v1' }],
                revision: connection.revision + 1,
                updatedAt: 101,
              })
            : connection),
        }),
      };
    });
    await expect(h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_gateway', enabled: true, scope: 'account',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_changed' } });
    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.accountGrants).toEqual([]);
    expect(settings.connections[0]?.endpointOverrides?.[0]?.baseUrl).toBe('https://8.8.8.8/v1');
  });

  it('refuses a captured default create after a concurrent catalog winner without replay', async () => {
    const h = harness();
    h.beforeNextUpdate((raw) => ({
      ...raw,
      providerSettingsV1: ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [ProviderConnectionV1Schema.parse({
          v: 1, id: 'pc_concurrent', source: { kind: 'contribution', contributionKey }, role: 'default',
          displayName: 'Gateway', displayNameMode: 'automatic', revision: 1, createdAt: 99, updatedAt: 101,
          endpointOverrides: [{ endpointTemplateId: 'responses', baseUrl: 'https://8.8.8.8/v1' }],
        })],
      }),
    }));
    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_allocated',
      contributionKey, displayName: null, savedSecretId: 'secret_race', enable: true,
      preparedSavedSecret: {
        id: 'secret_race',
        record: SavedSecretSchema.parse({
          id: 'secret_race', name: 'Race loser', kind: 'apiKey',
          encryptedValue: { _isSecretValue: true, value: 'race-loser-secret' },
          createdAt: 100, updatedAt: 100,
        }),
      },
    })).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_connection_changed' },
    });
    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.connections.map((entry) => entry.id)).toEqual(['pc_concurrent']);
    expect(settings.accountGrants).toEqual([]);
    expect(settings.secretBindingsByConnectionId).toEqual({});
    expect((h.getRaw().secrets as Array<{ id: string }>).map((secret) => secret.id)).toEqual(['secret_api']);
    expect(h.refreshOnEnable).not.toHaveBeenCalled();
  });

  it('saves an Account grant intent with no credential without authorizing runtime', async () => {
    const h = harness({ includeSecret: false });
    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: null, enable: true,
    })).resolves.toMatchObject({ status: 'success', connection: { authorized: false, credential: { accountBound: false } } });
    expect(h.collectDnsEvidence).not.toHaveBeenCalled();
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.accountGrants).toHaveLength(1);
  });

  it('saves fixed Account endpoint intent without DNS while refusing unresolved local grants', async () => {
    const dnsMissing = harness({ dnsEvidence: new Map() });
    await dnsMissing.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_saved',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });
    await expect(dnsMissing.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_saved', enabled: true, scope: 'account',
    })).resolves.toMatchObject({ status: 'success', authorized: false });
    await expect(dnsMissing.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: 'Named', savedSecretId: 'secret_api', enable: true,
    })).resolves.toMatchObject({ status: 'success', connection: { authorized: false } });
    expect(readRetainedProviderSettingsFixture(dnsMissing.getRaw()).settings.accountGrants).toHaveLength(2);

    const local = harness();
    const localKey = 'acme.gateway/local';
    local.providersByContributionKey.set(localKey, localContribution());
    await expect(local.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_local',
      contributionKey: localKey, displayName: null, savedSecretId: null, enable: true,
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_invalid', action: 'review_connection' } });
    expect(local.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('rejects latent SavedSecret bindings for no-auth custom and contribution connections', async () => {
    const h = harness();
    const publicKey = 'acme.gateway/public';
    h.providersByContributionKey.set(publicKey, noAuthContribution());
    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_public',
      contributionKey: publicKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_credential_transport_unavailable' } });
    await expect(h.service.create({
      action: 'createCustom', machineId: 'machine-a', connectionId: 'pc_custom_public',
      template: {
        v: 1, name: 'Public custom',
        endpointTemplates: [{
          id: 'chat', protocol: 'openai-chat', baseUrl: 'https://public.example/v1',
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
        }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      },
      savedSecretId: 'secret_api', enable: false,
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_credential_transport_unavailable' } });
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.connections).toEqual([]);
    expect(h.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('ignores unused SavedSecret input when reusing an existing no-auth contribution default', async () => {
    const h = harness();
    const publicKey = 'acme.gateway/public';
    h.providersByContributionKey.set(publicKey, noAuthContribution());
    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_public',
      contributionKey: publicKey, displayName: null, savedSecretId: null, enable: false,
    })).resolves.toMatchObject({ status: 'success', created: true });
    const before = structuredClone(h.getRaw());
    h.updateProviderSettings.mockClear();

    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_unused',
      contributionKey: publicKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    })).resolves.toMatchObject({
      status: 'success', created: false, connection: { connectionId: 'pc_public' },
    });

    expect(h.getRaw()).toEqual(before);
    expect(h.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('reports credential transport, not contribution availability, when binding a no-auth contribution', async () => {
    const h = harness();
    const publicKey = 'acme.gateway/public';
    h.providersByContributionKey.set(publicKey, noAuthContribution());
    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_public',
      contributionKey: publicKey, displayName: null, savedSecretId: null, enable: false,
    })).resolves.toMatchObject({ status: 'success', created: true });
    const before = structuredClone(h.getRaw());

    await expect(h.service.bindSecret({
      action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_public',
      credentialSlotId: 'apiKey', savedSecretId: 'secret_api', scope: 'account',
    })).resolves.toMatchObject({
      status: 'error',
      error: {
        code: 'provider_credential_transport_unavailable',
        action: 'review_credential_transport',
      },
    });

    expect(h.getRaw()).toEqual(before);

    h.providersByContributionKey.delete(publicKey);
    await expect(h.service.bindSecret({
      action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_public',
      credentialSlotId: 'apiKey', savedSecretId: 'secret_api', scope: 'account',
    })).resolves.toMatchObject({
      status: 'error',
      error: {
        code: 'provider_contribution_unavailable',
        action: 'restore_plugin',
      },
    });

    expect(h.getRaw()).toEqual(before);
  });

  it('still removes existing bindings when a contribution becomes no-auth or unavailable', async () => {
    for (const sourceState of ['no-auth', 'unavailable'] as const) {
      const h = harness();
      await expect(h.service.create({
        action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
        contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
      })).resolves.toMatchObject({ status: 'success', created: true });
      expect(readOwnRecordValue(
        readRetainedProviderSettingsFixture(h.getRaw()).settings.secretBindingsByConnectionId,
        'pc_gateway',
      )?.account).toEqual({ apiKey: 'secret_api' });

      if (sourceState === 'no-auth') {
        h.providersByContributionKey.set(contributionKey, noAuthContribution({ id: 'gateway', name: 'Gateway' }));
      }
      else h.providersByContributionKey.delete(contributionKey);

      await expect(h.service.bindSecret({
        action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_gateway',
        credentialSlotId: 'apiKey', savedSecretId: null, scope: 'account',
      })).resolves.toMatchObject({ status: 'success', connectionId: 'pc_gateway' });
      expect(readOwnRecordValue(
        readRetainedProviderSettingsFixture(h.getRaw()).settings.secretBindingsByConnectionId,
        'pc_gateway',
      )).toBeUndefined();
    }
  });

  it('persists initial manual models atomically with a custom connection', async () => {
    const h = harness();
    const connectionId = ProviderConnectionIdSchema.parse('pc_anthropic_manual');
    await expect(h.service.create({
      action: 'createCustom', machineId: 'machine-a', connectionId,
      template: {
        v: 1, name: 'Anthropic bridge',
        endpointTemplates: [{
          id: 'anthropic', protocol: 'anthropic', baseUrl: 'https://anthropic.example/v1',
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
        }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      },
      manualModels: [{ id: 'claude-custom', name: 'Custom Claude' }, { id: 'claude-second' }],
      savedSecretId: null, enable: false,
    })).resolves.toMatchObject({ status: 'success', created: true });
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.manualModelsByConnectionId[connectionId])
      .toMatchObject([{ id: 'claude-custom', name: 'Custom Claude' }, { id: 'claude-second' }]);
    expect(h.updateProviderSettings).toHaveBeenCalledTimes(1);
  });

  it('rejects mismatched prepared-secret identity before committing an orphan secret', async () => {
    const h = harness();
    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
      preparedSavedSecret: {
        id: 'secret_prepared',
        record: SavedSecretSchema.parse({
          id: 'secret_prepared', name: 'Prepared', kind: 'apiKey',
          encryptedValue: { _isSecretValue: true, value: 'secret' }, createdAt: 100, updatedAt: 100,
        }),
      },
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_invalid' } });
    expect(h.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('normalizes a Mini schema failure in a prepared secret as an invalid connection', async () => {
    const h = harness();
    const record = SavedSecretSchema.parse({
      id: 'secret_prepared', name: 'Prepared', kind: 'apiKey',
      encryptedValue: { _isSecretValue: true, value: 'secret' }, createdAt: 100, updatedAt: 100,
    });
    Object.defineProperty(record, 'id', { value: 123 });
    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_prepared', enable: false,
      preparedSavedSecret: { id: 'secret_prepared', record },
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_invalid' } });
    expect(h.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('normalizes mutation callback domain errors into stable service results', async () => {
    const h = harness();
    await expect(h.service.update({
      action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_missing'), expectedRevision: 0,
      displayName: 'Missing',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_not_found' } });
  });

  it('describes configured and available contributions without exposing secret ids or header values', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: 'Work', savedSecretId: 'secret_api', enable: true,
    });
    const result = await h.service.describe({ machineId: 'machine-a' });
    expect(result).toMatchObject({
      status: 'success',
      available: [],
      connections: [{
        connectionId: 'pc_gateway', displayName: 'Work', contributionKey,
        probeCapability: 'none', manualModelPolicy: 'allowed', icon: 'sparkles-outline',
        compatibility: [{ agentTargetKey: 'agent:happier.agent.codex/codex', status: 'experimental' }],
        authorized: true, credential: { required: true, accountBound: true, boundMachineIds: [] },
        endpoints: [{
          endpointTemplateId: 'responses', protocol: 'openai-responses',
          baseUrl: 'https://gateway.example/v1', effectiveSource: 'template',
        }],
        runtime: { health: 'available', modelCount: 3 },
      }],
    });
    expect(JSON.stringify(result)).not.toContain('secret_api');
    expect(JSON.stringify(result)).not.toContain('encryptedValue');
    expect(JSON.stringify(result)).not.toContain('Authorization');
  });

  it('projects only declared safe probe capability and never implies a guessed request', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });
    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') }))
      .resolves.toMatchObject({ status: 'success', connections: [{ probeCapability: 'none' }] });

    h.providersByContributionKey.set(contributionKey, localContribution());
    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') }))
      .resolves.toMatchObject({ status: 'success', connections: [{ probeCapability: 'catalog' }] });
  });

  it('projects contribution credential requirements so no-auth providers never render a fake key field', async () => {
    const h = harness();
    h.providersByContributionKey.set('acme.public/public', noAuthContribution());
    const result = await h.service.describe({ machineId: 'machine-a' });
    expect(result).toMatchObject({
      status: 'success',
      available: expect.arrayContaining([
        expect.objectContaining({
          contributionKey,
          websiteUrl: 'https://gateway.example',
          credential: { required: true, keyUrl: 'https://gateway.example/keys' },
        }),
        expect.objectContaining({ contributionKey: 'acme.public/public', credential: null }),
      ]),
    });
  });

  it('re-derives the exact machine scope when enabling and removes only that grant when disabling', async () => {
    const h = harness();
    await h.service.create({
      action: 'createCustom', machineId: 'machine-a', connectionId: 'pc_local',
      template: {
        v: 1, name: 'Local',
        endpointTemplates: [{
          id: 'chat', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:8080/v1',
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
        }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      },
      savedSecretId: null, enable: false,
    });
    await expect(h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_local', enabled: true, scope: 'machine',
    })).resolves.toMatchObject({ status: 'success', authorized: true });
    let settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.machineGrants).toHaveLength(1);
    expect(settings.accountGrants).toHaveLength(0);
    await h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_local', enabled: false, scope: 'machine',
    });
    settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.machineGrants).toHaveLength(0);
  });

  it('saves a custom local endpoint authorized on the Machine that saved it', async () => {
    const h = harness();
    const adapter = createProviderConnectionRpcAdapter(h.service);
    const request = DaemonProviderConnectionMutationRequestV1Schema.parse({
      action: 'createCustom', machineId: 'machine-a', connectionId: 'pc_local_save',
      template: { v: 1, name: 'Local', endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:8080/v1',
        capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
      catalog: { source: 'manual', manualModelPolicy: 'allowed' } }, savedSecretId: null, enable: true,
    });
    const saved = await completeSavedProviderConnectionV1(
      parseProviderActionRequestV1('providers.connections.create_custom', request), await adapter.mutateConnection(request), {
        enable: value => adapter.mutateConnection(value),
        probe: async () => { throw new Error('Enabling refreshes the connection itself'); },
        describe: value => adapter.describeConnections(value),
      });
    expect(saved).toMatchObject({ status: 'success', action: 'createCustom', connection: { authorized: true, authorizationError: null } });
    // What the page reads next is enabled too, not only the receipt.
    expect(await adapter.describeConnections({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_local_save') }))
      .toMatchObject({ status: 'success', connections: [{ scope: 'machine', authorized: true, grants: { machineState: 'valid' } }] });
  });

  it('authorizes a reconsented machine endpoint and retains a changed default endpoint on reload', async () => {
    const h = harness({ rowBacked: true });
    const alpha = 'http://100.64.35.88:44557/alpha';
    const beta = 'http://100.64.35.88:44557/beta';
    await h.service.create({ action: 'createCustom', machineId: 'machine-a', connectionId: 'pc_reconsent',
      template: { v: 1, name: 'Reconsent', endpointTemplates: [{ id: 'responses', protocol: 'openai-responses',
        baseUrl: alpha, capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
      catalog: { source: 'manual', manualModelPolicy: 'allowed' } }, savedSecretId: null, enable: false });
    const enable = () => h.service.setEnabled({ action: 'setEnabled', machineId: 'machine-a',
      connectionId: 'pc_reconsent', scope: 'machine', enabled: true });
    expect(await enable()).toMatchObject({ status: 'success', authorized: true });
    expect(await h.service.setEndpointOverride({ action: 'setEndpointOverride', machineId: 'machine-a',
      connectionId: 'pc_reconsent', expectedRevision: 0, scope: 'machine', endpointTemplateId: 'responses', baseUrl: beta }))
      .toMatchObject({ status: 'success', authorized: false, authorizationError: { code: 'provider_machine_grant_stale' } });
    expect(await enable()).toMatchObject({ status: 'success', authorized: true });
    expect(await h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_reconsent') }))
      .toMatchObject({ status: 'success', connections: [{ authorized: true, endpoints: [{ baseUrl: beta }] }] });
    expect(await h.service.setEndpointOverride({ action: 'setEndpointOverride', machineId: 'machine-a',
      connectionId: 'pc_reconsent', expectedRevision: 1, scope: 'account', endpointTemplateId: 'responses', baseUrl: beta }))
      .toMatchObject({ status: 'success' });
    expect(h.getProviderSettings().connections[0]?.endpointOverrides).toEqual([{ endpointTemplateId: 'responses', baseUrl: beta }]);
    expect(await h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_reconsent') }))
      .toMatchObject({ status: 'success', connections: [{ authorized: true, endpoints: [{ accountOverrideBaseUrl: beta }] }] });
  });

  it('atomically disables every grant for an effective connection toggle while preserving concurrent settings', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: true,
    });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_gateway', expectedRevision: 0,
      scope: 'machine', endpointTemplateId: 'responses', baseUrl: 'http://127.0.0.1:8080/v1',
    });
    await h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_gateway', enabled: true, scope: 'machine',
    });
    let settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.accountGrants).toHaveLength(1);
    expect(settings.machineGrants).toHaveLength(1);
    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') }))
      .resolves.toMatchObject({
        status: 'success',
        connections: [{ grants: {
          accountState: 'valid', machineState: 'valid', effectiveState: 'valid',
        } }],
      });
    h.beforeNextUpdate((current) => {
      const latest = readRetainedProviderSettingsFixture(current).settings;
      return {
        ...current,
        providerSettingsV1: ProviderSettingsV1Schema.parse({
          ...latest,
          manualModelsByConnectionId: {
            ...latest.manualModelsByConnectionId,
            pc_gateway: [{ id: 'concurrent/model', addedAt: 99 }],
          },
        }),
      };
    });
    const disableResult = await h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_gateway', enabled: false, scope: 'connection',
    });
    expect(disableResult).toMatchObject({ status: 'error', error: { code: 'provider_connection_changed' } });
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.accountGrants).toHaveLength(1);
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.machineGrants).toHaveLength(1);
    await expect(h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_gateway', enabled: false, scope: 'connection',
    })).resolves.toMatchObject({ status: 'success' });

    settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.accountGrants).toEqual([]);
    expect(settings.machineGrants).toEqual([]);
    expect(readOwnRecordValue(
      settings.manualModelsByConnectionId,
      ProviderConnectionIdSchema.parse('pc_gateway'),
    )).toEqual([{ id: 'concurrent/model', addedAt: 99 }]);
  });

  it('projects the effective endpoint together with its default, account, and machine hierarchy', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_gateway', expectedRevision: 0,
      scope: 'account', endpointTemplateId: 'responses', baseUrl: 'https://account.example/v1',
    });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_gateway', expectedRevision: 1,
      scope: 'machine', endpointTemplateId: 'responses', baseUrl: 'http://127.0.0.1:8080/v1',
    });

    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') }))
      .resolves.toMatchObject({
        status: 'success',
        connections: [{
          endpoints: [{
            endpointTemplateId: 'responses',
            baseUrl: 'http://127.0.0.1:8080/v1',
            effectiveSource: 'machineOverride',
            defaultBaseUrl: 'https://gateway.example/v1',
            accountOverrideBaseUrl: 'https://account.example/v1',
            machineOverrideBaseUrl: 'http://127.0.0.1:8080/v1',
          }],
        }],
      });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_gateway', expectedRevision: 2,
      scope: 'machine', endpointTemplateId: 'responses', baseUrl: null,
    });
    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') }))
      .resolves.toMatchObject({
        status: 'success',
        connections: [{ endpoints: [{
          baseUrl: 'https://account.example/v1',
          effectiveSource: 'accountOverride',
          defaultBaseUrl: 'https://gateway.example/v1',
          accountOverrideBaseUrl: 'https://account.example/v1',
          machineOverrideBaseUrl: null,
        }] }],
      });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_gateway', expectedRevision: 3,
      scope: 'account', endpointTemplateId: 'responses', baseUrl: null,
    });
    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') }))
      .resolves.toMatchObject({
        status: 'success',
        connections: [{ endpoints: [{
          baseUrl: 'https://gateway.example/v1',
          effectiveSource: 'template',
          defaultBaseUrl: 'https://gateway.example/v1',
          accountOverrideBaseUrl: null,
          machineOverrideBaseUrl: null,
        }] }],
      });
  });

  it('patches and resets addresses and headers independently through Account and Machine writers', async () => {
    const h = harness();
    const declared = contribution();
    h.providersByContributionKey.set(contributionKey, {
      ...declared,
      definition: ProviderContributionV1Schema.parse({
        ...declared.definition,
        endpointTemplates: declared.definition.endpointTemplates.map(endpoint => ({
          ...endpoint, publicHeaders: { 'x-policy': 'template', 'x-routing': 'default' },
        })),
      }),
    });
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: null, enable: false,
    });
    const patch = async (scope: 'account' | 'machine', change: Readonly<{
      baseUrl?: string | null; publicHeaders?: Record<string, string> | null;
    }>) => {
      const expectedRevision = h.getProviderSettings().connections[0]!.revision;
      expect(await h.service.setEndpointOverride({
        action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_gateway',
        expectedRevision, scope, endpointTemplateId: 'responses', ...change,
      })).toMatchObject({ status: 'success' });
    };
    const read = async () => {
      const described = await h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') });
      expect(described.status).toBe('success');
      if (described.status !== 'success') throw new Error('Expected the reloaded endpoint');
      return described.connections[0]!.endpoints[0]!;
    };

    await patch('account', { publicHeaders: { 'X-Policy': 'account' } });
    expect(await read()).toMatchObject({ baseUrl: 'https://gateway.example/v1', effectiveSource: 'template',
      accountOverrideBaseUrl: null, publicHeaders: { 'x-policy': 'account', 'x-routing': 'default' } });
    await patch('account', { baseUrl: 'https://account.example/v1' });
    await patch('machine', { publicHeaders: { 'x-policy': 'machine' } });
    expect(await read()).toMatchObject({ baseUrl: 'https://account.example/v1', machineOverrideBaseUrl: null,
      publicHeaders: { 'x-policy': 'machine', 'x-routing': 'default' }, publicHeaderSources: { 'x-policy': 'machineOverride' } });
    await patch('machine', { baseUrl: 'http://127.0.0.1:8080/v1' });
    expect(await read()).toMatchObject({ baseUrl: 'http://127.0.0.1:8080/v1', publicHeaders: { 'x-policy': 'machine' } });
    await patch('machine', { baseUrl: null });
    expect(h.getProviderSettings().connections[0]!.endpointOverridesByMachineId?.['machine-a'])
      .toEqual([{ endpointTemplateId: 'responses', publicHeaders: { 'x-policy': 'machine' } }]);
    await patch('machine', { publicHeaders: {} });
    expect(h.getProviderSettings().connections[0]!.endpointOverridesByMachineId).toBeUndefined();
    expect(await read()).toMatchObject({ baseUrl: 'https://account.example/v1',
      publicHeaders: { 'x-policy': 'account' }, publicHeaderSources: { 'x-policy': 'accountOverride' } });
    await patch('account', { baseUrl: null });
    expect(await read()).toMatchObject({ baseUrl: 'https://gateway.example/v1', effectiveSource: 'template',
      publicHeaders: { 'x-policy': 'account' } });
    await patch('account', { publicHeaders: null });
    expect(h.getProviderSettings().connections[0]!.endpointOverrides).toEqual([]);
    expect(await read()).toMatchObject({ baseUrl: 'https://gateway.example/v1',
      publicHeaders: { 'x-policy': 'template', 'x-routing': 'default' } });
    const revision = h.getProviderSettings().connections[0]!.revision;
    await patch('machine', {});
    expect(h.getProviderSettings().connections[0]!.revision).toBe(revision);
  });

  it.each(['contribution', 'custom'] as const)('preserves a valid %s Account grant and semantic resolution without daemon DNS', async (source) => {
    const dnsEvidence = new Map<string, readonly string[]>([['https://gateway.example/v1', ['1.1.1.1']]]);
    const h = harness({ dnsEvidence });
    if (source === 'contribution') {
      await h.service.create({
        action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
        contributionKey, displayName: null, savedSecretId: 'secret_api', enable: true,
      });
    } else {
      const definition = contribution().definition;
      await h.service.create({
        action: 'createCustom', machineId: 'machine-a', connectionId: 'pc_gateway',
        template: CustomProviderTemplateV1Schema.parse({ v: 1, name: 'Custom gateway', endpointTemplates: definition.endpointTemplates,
          credential: definition.credential, catalog: { source: 'manual', manualModelPolicy: 'allowed' } }),
        savedSecretId: 'secret_api', enable: true,
      });
    }
    dnsEvidence.clear();
    h.runtimeSummary.mockClear();
    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') }))
      .resolves.toMatchObject({ status: 'success', connections: [{
        grants: { accountEnabled: true, accountState: 'valid', effectiveState: 'valid' },
        authorized: true,
        authorizationError: null,
        runtime: { health: 'available' },
      }] });
  });

  it('projects only effective grants and never renders a stale account grant as enabled', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: true,
    });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_gateway', expectedRevision: 0,
      scope: 'account', endpointTemplateId: 'responses', baseUrl: 'http://127.0.0.1:8080/v1',
    });
    await h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_gateway', enabled: true, scope: 'machine',
    });
    const described = await h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') });
    expect(described).toMatchObject({
      status: 'success',
      connections: [{ grants: {
        accountEnabled: false,
        enabledMachineIds: ['machine-a'],
        accountState: 'stale',
        machineState: 'valid',
        effectiveState: 'valid',
      } }],
    });
    if (described.status !== 'success') throw new Error('Expected successful describe');
    const redactedSourceOffers = described.connections.map(({ teamCredentialSourceOffer: _offer, ...connection }) => connection);
    expect(JSON.stringify(redactedSourceOffers)).not.toContain('Fingerprint');
  });

  it('upserts and removes one endpoint override without replacing siblings', async () => {
    const h = harness();
    await h.service.create({
      action: 'createCustom', machineId: 'machine-a', connectionId: 'pc_multi',
      template: {
        v: 1, name: 'Multi',
        endpointTemplates: [
          {
            id: 'responses', protocol: 'openai-responses', baseUrl: 'https://gateway.example/v1',
            capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
          },
          {
            id: 'anthropic', protocol: 'anthropic', baseUrl: 'https://gateway.example/anthropic',
            capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
          },
        ],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      },
      savedSecretId: null, enable: false,
    });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_multi', expectedRevision: 0,
      scope: 'account', endpointTemplateId: 'responses', baseUrl: 'https://1.1.1.1/v1',
    });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_multi', expectedRevision: 1,
      scope: 'account', endpointTemplateId: 'anthropic', baseUrl: 'https://1.1.1.1/anthropic',
    });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_multi', expectedRevision: 2,
      scope: 'account', endpointTemplateId: 'responses', baseUrl: null,
    });
    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.connections[0]?.endpointOverrides).toEqual([
      { endpointTemplateId: 'anthropic', baseUrl: 'https://1.1.1.1/anthropic' },
    ]);
  });

  it('stores endpoint override identities in locale-independent canonical order', async () => {
    const h = harness();
    await h.service.create({
      action: 'createCustom', machineId: 'machine-a', connectionId: 'pc_order',
      template: {
        v: 1, name: 'Ordered',
        endpointTemplates: [
          {
            id: 'Z', protocol: 'openai-responses', baseUrl: 'https://gateway.example/z',
            capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
          },
          {
            id: 'a', protocol: 'anthropic', baseUrl: 'https://gateway.example/a',
            capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
          },
        ],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      },
      savedSecretId: null, enable: false,
    });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_order', expectedRevision: 0,
      scope: 'account', endpointTemplateId: 'a', baseUrl: 'https://1.1.1.1/a',
    });
    await h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_order', expectedRevision: 1,
      scope: 'account', endpointTemplateId: 'Z', baseUrl: 'https://1.1.1.1/z',
    });
    expect(readRetainedProviderSettingsFixture(h.getRaw()).settings.connections[0]?.endpointOverrides
      ?.map((entry) => entry.endpointTemplateId)).toEqual(['Z', 'a']);
  });

  it('deletes every executable reference but retains a redacted display tombstone', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: true,
    });
    await h.service.delete({ action: 'delete', machineId: 'machine-a', connectionId: 'pc_gateway' });
    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(settings.connections).toEqual([]);
    expect(settings.accountGrants).toEqual([]);
    expect(settings.secretBindingsByConnectionId).toEqual({});
    expect(settings.connectionTombstones).toMatchObject([{ id: 'pc_gateway', lastDisplayName: 'Gateway' }]);
    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') }))
      .resolves.toMatchObject({
        status: 'success', connections: [], diagnostics: [],
        deletedConnection: {
          connectionId: 'pc_gateway', contributionKey, lastDisplayName: 'Gateway', deletedAt: 100,
        },
      });
    await expect(h.service.describe({ machineId: 'machine-a' }))
      .resolves.toMatchObject({ status: 'success', connections: [], diagnostics: [] });
    await expect(h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_never') }))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_not_found' } });
    const deletedDescription = await h.service.describe({ machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway') });
    expect(JSON.stringify(deletedDescription)).not.toContain('secret_api');
    expect(JSON.stringify(deletedDescription.status === 'success'
      ? deletedDescription.deletedConnection
      : null)).not.toContain('endpointTemplates');
  });

  it('recovers valid read siblings with redacted diagnostics but refuses mutations on malformed or future settings', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: null, enable: false,
    });
    const beforeMalformed = h.getRaw();
    const providerSettings = beforeMalformed.providerSettingsV1 as Record<string, unknown>;
    h.setRaw({ ...beforeMalformed, providerSettingsV1: {
      ...providerSettings,
      connections: [...(providerSettings.connections as unknown[]), { invalid: true }],
    } });
    await expect(h.service.describe({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'success', connections: [{ connectionId: 'pc_gateway' }],
      diagnostics: [{ path: 'connections[1]', reason: 'invalid_record' }],
    });
    const malformedSnapshot = structuredClone(h.getRaw());
    await expect(h.service.update({
      action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway'), expectedRevision: 0,
      displayName: 'No write', displayNameMode: 'custom',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_settings_invalid' } });
    expect(h.getRaw()).toEqual(malformedSnapshot);

    h.setRaw({ providerSettingsV1: { v: 2, future: { keep: true } } });
    await expect(h.service.describe({ machineId: 'machine-a' })).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_settings_invalid' },
    });
    const futureSnapshot = structuredClone(h.getRaw());
    await expect(h.service.delete({ action: 'delete', machineId: 'machine-a', connectionId: 'pc_gateway' }))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_settings_invalid' } });
    expect(h.getRaw()).toEqual(futureSnapshot);
  });

  it('retains every redacted read diagnostic without an arbitrary count cutoff', async () => {
    const h = harness();
    h.setRaw({
      providerSettingsV1: {
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        modelVisibilityByRef: Object.fromEntries(
          Array.from({ length: 300 }, (_, index) => [
            index === 0 ? `SECRET_SHOULD_NOT_LEAK_${'x'.repeat(800)}` : `invalid-${index}`,
            'hidden',
          ]),
        ),
      },
    });
    const result = await h.service.describe({ machineId: 'machine-a' });
    expect(result).toMatchObject({ status: 'success', diagnosticsTruncated: false });
    if (result.status === 'success') expect(result.diagnostics).toHaveLength(300);
    expect(JSON.stringify(result)).not.toContain('SECRET_SHOULD_NOT_LEAK');
  });

  it('retains all valid available contributions instead of truncating at an arbitrary count', async () => {
    const h = harness();
    for (let index = 0; index < 257; index += 1) {
      const entry = noAuthContribution();
      h.providersByContributionKey.set(`acme.plugin-${index}/public`, {
        ...entry,
        pluginId: `acme.plugin-${index}`,
        identity: {
          ...entry.identity,
          pluginId: `acme.plugin-${index}`,
        },
        definition: ProviderContributionV1Schema.parse({
          ...entry.definition,
          name: `Provider ${String(index).padStart(3, '0')}`,
        }),
      });
    }
    const result = await h.service.describe({ machineId: 'machine-a' });
    expect(result).toMatchObject({ status: 'success', availableTruncated: false });
    if (result.status === 'success') expect(result.available).toHaveLength(258);
  });

  it('returns stable validation errors for schema-valid mutations and preserves settings', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: 'Named', savedSecretId: null, enable: false,
    });
    const before = structuredClone(h.getRaw());
    await expect(h.service.update({
      action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway'), expectedRevision: 0,
      displayNameMode: 'automatic',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_invalid' } });
    expect(h.getRaw()).toEqual(before);
  });

  it('updates by exact revision, duplicates as a distinct named connection, and binds only existing SavedSecret ids', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: null, enable: false,
    });
    const updated = await h.service.update({
      action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway'), expectedRevision: 0,
      displayName: 'Primary', displayNameMode: 'custom',
    });
    expect(updated).toMatchObject({ status: 'success', connectionId: 'pc_gateway', displayName: 'Primary', revision: 1 });
    await expect(h.service.update({
      action: 'update', machineId: 'machine-a', connectionId: ProviderConnectionIdSchema.parse('pc_gateway'), expectedRevision: 0,
      displayName: 'Stale write', displayNameMode: 'custom',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_changed' } });
    await expect(h.service.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_gateway', expectedRevision: 0,
      scope: 'account', endpointTemplateId: 'responses', baseUrl: 'https://stale.example/v1',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_changed' } });
    const duplicate = await h.service.duplicate({
      action: 'duplicate', machineId: 'machine-a', connectionId: 'pc_gateway',
      newConnectionId: 'pc_work', displayName: 'Work', mode: 'sameSource',
    });
    expect(duplicate).toMatchObject({ status: 'success', connectionId: 'pc_work', displayName: 'Work', role: 'named' });
    expect(await h.service.bindSecret({
      action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_work',
      credentialSlotId: 'apiKey', savedSecretId: 'missing', scope: 'account',
    })).toMatchObject({ status: 'error', error: { code: 'provider_secret_missing' } });
    expect(await h.service.bindSecret({
      action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_work',
      credentialSlotId: 'apiKey', savedSecretId: 'secret_api', scope: 'account',
    })).toMatchObject({ status: 'success', connectionId: 'pc_work' });
    // Deliberately malformed boundary input still reaches the real service validator.
    expect(await Reflect.apply(h.service.bindSecret, undefined, [{
      action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_work',
      credentialSlotId: 'otherKey', savedSecretId: 'secret_api', scope: 'account',
    }])).toMatchObject({ status: 'error', error: { code: 'provider_credential_transport_unavailable' } });
  });

  it('accepts one current shared Saved Secret reference for contribution/custom authoring and an existing binding', async () => {
    const h = harness({
      includeSecret: false,
      savedSecretResources: [sharedSecretResource],
      savedSecretCatalogState: 'ready',
    });

    await expect(h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_shared_contribution',
      contributionKey, displayName: null, savedSecretId: sharedSecretRef, enable: false,
    })).resolves.toMatchObject({ status: 'success', created: true });
    await expect(h.service.create({
      action: 'createCustom', machineId: 'machine-a', connectionId: 'pc_shared_custom',
      template: {
        v: 1, name: 'Shared custom',
        endpointTemplates: [{
          id: 'responses', protocol: 'openai-responses', baseUrl: 'https://custom.example/v1',
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
        }],
        credential: {
          kind: 'apiKey',
          slotId: 'apiKey',
          required: true,
          transports: [{
            id: 'runtime-bearer',
            protocols: ['openai-responses'],
            uses: ['runtime'],
            destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
          }],
        },
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      },
      savedSecretId: sharedSecretRef, enable: false,
    })).resolves.toMatchObject({ status: 'success', created: true });

    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_shared_bind',
      contributionKey, displayName: 'Bind later', savedSecretId: null, enable: false,
    });
    await expect(h.service.bindSecret({
      action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_shared_bind',
      credentialSlotId: 'apiKey', savedSecretId: sharedSecretRef, scope: 'account',
    })).resolves.toMatchObject({ status: 'success', connectionId: 'pc_shared_bind' });

    const settings = readRetainedProviderSettingsFixture(h.getRaw()).settings;
    expect(readOwnRecordValue(settings.secretBindingsByConnectionId, 'pc_shared_contribution')?.account)
      .toEqual({ apiKey: sharedSecretRef });
    expect(readOwnRecordValue(settings.secretBindingsByConnectionId, 'pc_shared_custom')?.account)
      .toEqual({ apiKey: sharedSecretRef });
    expect(readOwnRecordValue(settings.secretBindingsByConnectionId, 'pc_shared_bind')?.account)
      .toEqual({ apiKey: sharedSecretRef });
    expect(h.getRaw().secrets).toEqual([]);
  });

  it('keeps shared Saved Secret catalog outages retryable but refuses authoritative absence', async () => {
    const unavailable = harness({
      includeSecret: false,
      savedSecretResources: [sharedSecretResource],
      savedSecretCatalogState: 'temporarily_unavailable',
    });
    await expect(unavailable.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_shared_unavailable',
      contributionKey, displayName: null, savedSecretId: sharedSecretRef, enable: false,
    })).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_secret_unavailable', retryable: true, action: 'retry' },
    });
    expect(readRetainedProviderSettingsFixture(unavailable.getRaw()).settings.connections).toEqual([]);

    const revoked = harness({
      includeSecret: false,
      savedSecretResources: [],
      savedSecretCatalogState: 'ready',
    });
    await expect(revoked.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_shared_revoked',
      contributionKey, displayName: null, savedSecretId: sharedSecretRef, enable: false,
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_secret_missing', retryable: false } });
    expect(readRetainedProviderSettingsFixture(revoked.getRaw()).settings.connections).toEqual([]);
  });

  it('duplicates as custom without a catalog format only its plugin can read', async () => {
    const h = harness();
    // The plugin implements this format itself; a custom template has no plugin
    // behind it, so copying the id would persist a probe nothing can ever run.
    h.providersByContributionKey.set(contributionKey, catalogFormatContribution('acme-catalog-v3', 'catalog-only'));
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: 'Gateway', savedSecretId: null, enable: false,
    });
    const before = structuredClone(h.getRaw());
    await expect(h.service.duplicate({
      action: 'duplicate', machineId: 'machine-a', connectionId: 'pc_gateway',
      newConnectionId: 'pc_copy', displayName: 'Copy', mode: 'asCustom',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_invalid' } });
    expect(h.getRaw()).toEqual(before);

    const catalogOf = (id: string) => {
      const source = readRetainedProviderSettingsFixture(h.getRaw()).settings.connections.find(row => row.id === id)?.source;
      return source?.kind === 'custom' ? source.template.catalog : null;
    };
    // Where models may be typed in, the copy goes on with typed models only.
    h.providersByContributionKey.set(contributionKey, catalogFormatContribution('acme-catalog-v3', 'allowed'));
    await expect(h.service.duplicate({
      action: 'duplicate', machineId: 'machine-a', connectionId: 'pc_gateway',
      newConnectionId: 'pc_manual_copy', displayName: 'Manual copy', mode: 'asCustom',
    })).resolves.toMatchObject({ status: 'success', connectionId: 'pc_manual_copy' });
    expect(catalogOf('pc_manual_copy')).toEqual({ source: 'manual', manualModelPolicy: 'allowed' });

    h.providersByContributionKey.set(contributionKey, catalogFormatContribution('openai-models', 'catalog-only'));
    await expect(h.service.duplicate({
      action: 'duplicate', machineId: 'machine-a', connectionId: 'pc_gateway',
      newConnectionId: 'pc_copy', displayName: 'Copy', mode: 'asCustom',
    })).resolves.toMatchObject({ status: 'success', connectionId: 'pc_copy' });
    expect(catalogOf('pc_copy')).toMatchObject({ source: 'probe', probes: [{ parser: 'openai-models' }] });
  });

  it('submits prepared material and its binding as one typed mutation without writing Account material', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: false,
    });
    const replacement = SavedSecretSchema.parse({
      id: 'secret_replacement', name: 'Replacement', kind: 'apiKey',
      encryptedValue: { _isSecretValue: true, value: 'sealed replacement' }, createdAt: 100, updatedAt: 100,
    });
    const beforeMaterial = structuredClone(h.getRaw().secrets);
    await expect(h.service.bindSecret({
      action: 'bindSecret', machineId: 'machine-a', connectionId: 'pc_gateway', credentialSlotId: 'apiKey',
      savedSecretId: replacement.id, scope: 'account',
      preparedSavedSecret: { id: replacement.id, record: replacement },
    })).resolves.toMatchObject({ status: 'success' });
    const raw = h.getRaw();
    expect(raw.secrets).toEqual(beforeMaterial);
    expect(readOwnRecordValue(
      readRetainedProviderSettingsFixture(raw).settings.secretBindingsByConnectionId,
      'pc_gateway',
    )?.account)
      .toEqual({ apiKey: replacement.id });
    expect(h.updateProviderSettings).toHaveBeenCalledTimes(2);
    expect(h.updateProviderSettings.mock.calls[1]?.[1]).toEqual({ preparedSavedSecret: { id: replacement.id, record: replacement } });
  });

  it('permits disable and delete when the contribution source is unavailable', async () => {
    const h = harness();
    await h.service.create({
      action: 'createContribution', machineId: 'machine-a', connectionId: 'pc_gateway',
      contributionKey, displayName: null, savedSecretId: 'secret_api', enable: true,
    });
    const snapshot = await h.service.describe({ machineId: 'machine-a' });
    expect(snapshot.status).toBe('success');
    h.providersByContributionKey.delete(contributionKey);
    await expect(h.service.describe({
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
    }))
      .resolves.toMatchObject({
        status: 'success',
        connections: [{
          sourceStatus: 'unavailable',
          teamCredentialSourceOffer: null,
          grants: {
            accountEnabled: false,
            enabledMachineIds: [],
            accountState: 'stale',
            machineState: 'absent',
            effectiveState: 'absent',
          },
        }],
      });
    expect(await h.service.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_gateway', enabled: false, scope: 'account',
    })).toMatchObject({ status: 'success', authorized: false, sourceStatus: 'unavailable' });
    expect(await h.service.delete({
      action: 'delete', machineId: 'machine-a', connectionId: 'pc_gateway',
    })).toEqual({ status: 'success', connectionId: 'pc_gateway' });
  });

  it('revalidates the manual-model connection revision against the CAS winner', async () => {
    const h = harness();
    const connectionId = ProviderConnectionIdSchema.parse('pc_gateway');
    await h.service.create({
      action: 'createContribution',
      machineId: 'machine-a',
      connectionId: 'pc_gateway',
      contributionKey,
      displayName: null,
      savedSecretId: 'secret_api',
      enable: false,
    });
    h.beforeNextUpdate((raw) => {
      const settings = readRetainedProviderSettingsFixture(raw).settings;
      return {
        ...raw,
        providerSettingsV1: ProviderSettingsV1Schema.parse({
          ...settings,
          connections: settings.connections.map((connection) =>
            connection.id === 'pc_gateway'
              ? ProviderConnectionV1Schema.parse({
                  ...connection,
                  revision: connection.revision + 1,
                  updatedAt: 101,
                })
              : connection),
        }),
      };
    });

    await expect(h.service.mutateModelSettings({
      action: 'manualAdd',
      machineId: 'machine-a',
      connectionId,
      expectedConnectionRevision: 0,
      expectedManualSource: { kind: 'contribution', contributionKey },
      models: [{ id: 'vendor/model' }],
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_changed' },
    });
    expect(
      readRetainedProviderSettingsFixture(h.getRaw())
        .settings.manualModelsByConnectionId[connectionId],
    ).toBeUndefined();
  });

  it('revalidates the manual-model source against the CAS winner', async () => {
    const h = harness();
    const connectionId = ProviderConnectionIdSchema.parse('pc_gateway');
    await h.service.create({
      action: 'createContribution',
      machineId: 'machine-a',
      connectionId: 'pc_gateway',
      contributionKey,
      displayName: null,
      savedSecretId: 'secret_api',
      enable: false,
    });
    h.beforeNextUpdate((raw) => {
      const settings = readRetainedProviderSettingsFixture(raw).settings;
      return {
        ...raw,
        providerSettingsV1: ProviderSettingsV1Schema.parse({
          ...settings,
          connections: settings.connections.map((connection) =>
            connection.id === 'pc_gateway'
              ? ProviderConnectionV1Schema.parse({
                  ...connection,
                  source: { kind: 'contribution', contributionKey: 'other.gateway/main' },
                })
              : connection),
        }),
      };
    });

    await expect(h.service.mutateModelSettings({
      action: 'manualAdd',
      machineId: 'machine-a',
      connectionId,
      expectedConnectionRevision: 0,
      expectedManualSource: { kind: 'contribution', contributionKey },
      models: [{ id: 'vendor/model' }],
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_changed' },
    });
    expect(
      readRetainedProviderSettingsFixture(h.getRaw())
        .settings.manualModelsByConnectionId[connectionId],
    ).toBeUndefined();
  });
});
