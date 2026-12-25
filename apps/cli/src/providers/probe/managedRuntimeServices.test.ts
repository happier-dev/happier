import type { ProviderManagedSourceModelCatalogV1 } from '@happier-dev/protocol/rpc/providers';
import { createUnavailableManagedServices } from '@/plugins/runtime/invocation/services/managedServicesAdapter';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import type {
  ManagedProviderRuntime } from '@happier-dev/plugin-sdk/providers';
import type {
  ManagedServiceHandle,
  ManagedServices,
} from '@happier-dev/plugin-sdk/managed-services';
import {
  AccountSettingsSchema,
  DEFAULT_PROVIDER_SETTINGS_V1,
  ProviderConnectionIdSchema,
  ProviderContributionV1Schema,
  ProviderSettingsV1Schema,
  resolveProviderManagedRuntimeFromContributionV1,
} from '@happier-dev/protocol';

import type { ResolvedManagedProviderRuntime } from '@/plugins/projection/registry/types';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { ProviderProbeTransportRequest } from './client';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';

import {
  createProviderProbeHttpClient,
} from './client';
import { createProviderManagedCatalogRuntimePort } from './managedRuntime';
import { createRuntimeProviderServices } from './runtimeServices';
import { createRuntimeProviderModelManagementServices } from '../modelManagement/runtimeServices';
import { resolveProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';
import { createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { createAgentProviderCatalogObservationService } from './agentCatalogObservation';
import { createProviderProbeScheduler } from './scheduler';
import { parseProviderCatalogResponse } from './parsers';

const temporaryPaths: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) =>
    rm(path, { recursive: true, force: true })));
});

describe('managed Provider catalog runtime composition', () => {
  it.each([
    ['bundled', 'first_party', { kind: 'bundled' }],
    ['development path', 'external', { kind: 'path' }],
    ['external package', 'external', { kind: 'package' }],
    ['observed-only upstream', 'first_party', { kind: 'bundled' }, true],
    ['observed empty upstream', 'first_party', { kind: 'bundled' }, true, true],
  ] as const)(
    'single-flights the exact public runtime for a %s declaration through the canonical scheduler and store',
    async (_label, provenance, source, observedOnly?: true, observedEmpty?: true) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-managed-catalog-'));
    temporaryPaths.push(happyHomeDir);
    const connectionId = ProviderConnectionIdSchema.parse('pc_cliproxyapi');
    const contributionKey = 'happier.provider.cliproxyapi/cliproxyapi';
    const observationIdentity = { pluginId: 'happier.provider.cliproxyapi', localId: 'upstream-catalog' };
    const definition = ProviderContributionV1Schema.parse({
      v: 1,
      id: 'cliproxyapi',
      name: 'CLIProxyAPI',
      kind: 'aggregator',
      endpointTemplates: [{
        id: 'responses',
        protocol: 'openai-responses',
        localUrlCandidates: ['http://127.0.0.1:8317/v1'],
        capabilities: {
          streaming: 'supported',
          toolRoundTrips: 'supported',
          statefulResponses: 'unknown',
          reasoningControls: 'supported',
        },
      }],
      catalog: {
        source: 'probe',
        manualModelPolicy: 'allowed',
        sourceRegistryVersion: 'cliproxyapi-sdk:v7.2.95',
        probes: [{
          endpointTemplateId: 'responses',
          path: '/v1/models',
          parser: 'openai-models',
        }],
      },
      connectedAccounts: [{
        purpose: 'upstream',
        ...(observedOnly ? { endpointTemplateIds: ['responses'], catalogObservation: { provider: observationIdentity } }
          : {}),
        service: {
          pluginId: 'happier.connected-account.example',
          localId: 'example',
        },
        required: true,
        materializationKinds: ['httpHeaders'],
      }],
      requestAuthUses: [{
        purpose: 'upstream',
        materialization: {
          kind: 'httpHeaders',
          origin: 'https://api.example.test',
          headerNames: ['authorization'],
        },
      }],
      managedRuntime: {
        kind: 'managed',
        endpointTemplateIds: ['responses'],
      },
      discovery: {
        v: 1,
        listener: {
          executableBasenames: ['cliproxyapi-managed'],
          defaultPorts: [8317],
        },
        availabilityProbe: {
          endpointTemplateId: 'responses',
          path: '/v1/models',
          parser: 'openai-models',
        },
      },
    });
    if (!definition.managedRuntime) {
      throw new Error('Expected public managed Provider declaration');
    }
    const managedRuntime = resolveProviderManagedRuntimeFromContributionV1({
      implementationIdentity: {
        pluginId: 'happier.provider.cliproxyapi',
        localId: 'cliproxyapi',
      },
      definition: { ...definition, managedRuntime: definition.managedRuntime },
    });
    const contribution = {
      provenance,
      source,
      pluginId: 'happier.provider.cliproxyapi',
      identity: {
        pluginId: 'happier.provider.cliproxyapi',
        localId: 'cliproxyapi',
      },
      definition,
    };
    const directCatalogDefinition = ProviderContributionV1Schema.parse({
      v: 1, id: observationIdentity.localId, name: 'Real upstream catalog declaration', kind: 'aggregator',
      endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'https://api.example.test/v1',
        capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
      catalog: { source: 'probe', manualModelPolicy: 'catalog-only', sourceRegistryVersion: 'upstream-v1',
        probes: [{ endpointTemplateId: 'chat', path: '/models/user', parser: 'upstream-models' }] },
    });
    const registry = {
      providersByContributionKey: new Map([[contributionKey, {
        ...contribution, connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1(contribution),
      }], [`${observationIdentity.pluginId}/${observationIdentity.localId}`, {
        ...contribution, identity: observationIdentity, definition: directCatalogDefinition,
      }]]),
      runtimeRegistryGeneration: 7,
      providerActivationOccurrenceIdsByPluginId: new Map([
        ['happier.provider.cliproxyapi', 'activation-7'],
      ]),
    };
    const base = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
        v: 1,
        id: connectionId,
        source: { kind: 'contribution', contributionKey },
        deployment: { kind: 'managedLocal' },
        role: 'default',
        displayName: 'CLIProxyAPI',
        displayNameMode: 'automatic',
        purposeBindingDefaults: {
          upstream: {
            kind: 'group',
            service: managedRuntime.connectedAccounts[0]!.service,
            groupId: 'upstream-pool',
          },
        },
        revision: 0,
        createdAt: 1,
        updatedAt: 1,
      }],
    });
    const initial = resolveProviderConnectionForMachine({
      connectionId,
      machineId: 'machine-a',
      providerSettings: base,
      registry,
      dnsEvidenceByEndpointUrl: new Map(),
    });
    if (initial.status !== 'resolved') {
      throw new Error('Expected managed Provider connection');
    }
    const settings = ProviderSettingsV1Schema.parse({
      ...base,
      machineGrants: [{
        v: 1,
        machineId: 'machine-a',
        connectionId,
        endpointSetFingerprint: initial.record.endpointSetFingerprint,
        connectionSecurityFingerprint:
          initial.record.connectionSecurityFingerprint,
        confirmedAt: 1,
      }],
    });
    let currentSettings = settings;
    let currentSnapshot = {
      source: 'cache' as const,
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: 'account-a',
      providerConnectionsCatalog: { status: 'ready' as const, revision: 1,
        catalog: splitProviderSettingsV1(currentSettings).catalog },
    };
    let invalidateAuthorizationDuringStart = false;
    let switchRuntimeDuringStart = false;
    let runtimeRetired = false;
    let returnSuccessorRegistry = false;
    let runtimeUnavailable = false;
    let releaseTransport!: () => void;
    const transportGate = new Promise<void>((resolve) => {
      releaseTransport = resolve;
    });
    let signalTransportStarted!: () => void;
    const transportStarted = new Promise<void>((resolve) => {
      signalTransportStarted = resolve;
    });
    const disposeService = vi.fn(async () => undefined);
    const serviceSnapshot = Object.freeze({
      id: 'cliproxyapi',
      state: 'healthy' as const,
      mode: 'spawn' as const,
      baseUrl: 'http://127.0.0.1:45123',
      startedAtMs: 10,
      lastHealthyAtMs: 11,
      diagnostics: Object.freeze([]),
      diagnosticsTruncated: false,
    });
    const service = Object.freeze({
      snapshot: () => serviceSnapshot,
      observe(listener: Parameters<ManagedServiceHandle['observe']>[0]) {
        listener(serviceSnapshot);
        return Object.freeze({ dispose() {} });
      },
      async waitUntilHealthy() { return serviceSnapshot; },
      async request() { throw new Error('Unexpected managed service request'); },
      async stop() { return Object.freeze({ status: 'stopped' as const }); },
      dispose: disposeService,
    }) satisfies ManagedServiceHandle;
    const start = vi.fn<ManagedProviderRuntime['start']>(async (request, _context) => {
      expect(request).toEqual({
        reason: 'catalogProbe',
        connectionId,
        connectionRevision: 0,
        endpointTemplateIds: ['responses'],
      });
      if (invalidateAuthorizationDuringStart) {
        currentSettings = ProviderSettingsV1Schema.parse({
          ...currentSettings,
          connections: currentSettings.connections.map((connection) => (
            connection.id === connectionId
              ? { ...connection, revision: 1, updatedAt: 2 }
              : connection
          )),
        });
        currentSnapshot = { ...currentSnapshot,
          providerConnectionsCatalog: { status: 'ready', revision: currentSnapshot.providerConnectionsCatalog.revision + 1,
            catalog: splitProviderSettingsV1(currentSettings).catalog } };
      }
      if (switchRuntimeDuringStart) runtimeRetired = true;
      return Object.freeze({
        service,
        endpoints: Object.freeze([Object.freeze({
          endpointTemplateId: 'responses',
          endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
        })]),
      });
    });
    const resolvedRuntime = Object.freeze({
      runtime: Object.freeze({ start }),
      activationOccurrenceId: 'activation-7',
      sourceCustody: createManagedPluginSourceCustody('immutable-7'),
      isCurrent: () => !runtimeRetired,
    }) satisfies ResolvedManagedProviderRuntime;
    const successorStart = vi.fn<ManagedProviderRuntime['start']>();
    const successorRuntime = Object.freeze({
      runtime: Object.freeze({ start: successorStart }),
      activationOccurrenceId: 'activation-8',
      sourceCustody: createManagedPluginSourceCustody('immutable-8'),
      isCurrent: () => true,
    }) satisfies ResolvedManagedProviderRuntime;
    const acquireManagedProviderRuntime = vi.fn(async () => {
      if (runtimeUnavailable) return null;
      return resolvedRuntime;
    });
    const connectedAccounts = Object.freeze({
      async getBinding() { return null; },
      async requestSelection() {
        throw new Error('selection is unavailable during managed Provider activation');
      },
      async materialize() { throw new Error('not used by catalog test'); },
      listAccounts: async () => {
          throw new Error('Connected Account listing is outside this fixture');
      },
      materializeListedAccount: async () => {
          throw new Error('Exact-listed Connected Account materialization is outside this fixture');
      },
      watch() { return Object.freeze({ dispose() {} }); },
    }) satisfies ConnectedAccountsService;
    const unavailable = async (): Promise<never> => {
      throw new Error('not used by catalog test');
    };
    const managedServices = Object.freeze({
        ...createUnavailableManagedServices(),
      dependencies: Object.freeze({
        status: unavailable,
        ensure: unavailable,
        update: unavailable,
        remove: unavailable,
      }),
      supervise: unavailable,
    }) satisfies ManagedServices;
    const endpointAccessCleanup = vi.fn(async () => undefined);
    const invocationCleanup = vi.fn();
    const createManagedProviderRuntimeInvocationServices: NonNullable<
      ResolvedExecutablePluginRuntimeRegistry[
        'createManagedProviderRuntimeInvocationServices'
      ]
    > = vi.fn(async (input) => {
      expect(input.identity).toEqual(contribution.identity);
      expect(input.operationClaim).toBeUndefined();
      expect(input.purposeBindings).toEqual({
        v: 1,
        bindings: [expect.objectContaining({
          purpose: {
            consumer: contribution.identity,
            purpose: 'upstream',
          },
        })],
      });
      return Object.freeze({
        connectedAccounts,
        managedServices,
        projectEndpointAccess: async () => Object.freeze({
          access: Object.freeze({
            endpointUrl: (endpointTemplateId: string) => (
              endpointTemplateId === 'responses'
                ? 'http://127.0.0.1:45123/v1'
                : null
            ),
            request: async () => {
              signalTransportStarted();
              await transportGate;
              return Object.freeze({
                ok: true,
                status: 200,
                statusText: 'OK',
                headers: Object.freeze({ 'content-type': 'application/json' }),
                body: new Response(
                  observedOnly ? JSON.stringify({ object: 'list', data: (input.modelCatalogs ?? []).flatMap((catalog: ProviderManagedSourceModelCatalogV1) =>
                    catalog.models.map(model => ({ id: model.id, object: 'model', happier_connected_account_purposes: [catalog.purpose] }))) })
                    : '{"object":"list","data":[{"id":"gpt-5-codex","object":"model"}]}',
                ).body,
              });
            },
          }),
          isCurrent: () => true,
          cleanup: endpointAccessCleanup,
        }),
        bootstrap: Object.freeze({
          identity: contribution.identity,
          occurrenceId: createPluginRuntimeOccurrenceId(contribution.identity.pluginId),
          sourceCustody: resolvedRuntime.sourceCustody,
          manifestAuthority: 'bundled_first_party',
          operationClaimId: 'managed-provider-bounded:catalog-test',
          requestAuth: null,
        }),
        cleanup: invocationCleanup,
      });
    });
    // Boundary fixture exposes only the two registry capabilities this real
    // catalog operation consumes; every internal launch owner remains real.
    let successorProviderOccurrenceId = 'activation-7';
    const runtimeRegistry = {
      generation: 7,
      readPluginOccurrenceId: () => 'activation-7',
      acquireManagedProviderRuntime,
      createManagedProviderRuntimeInvocationServices,
      acquireProviderCatalogParsers: async (identity: typeof observationIdentity) =>
        identity.pluginId === observationIdentity.pluginId && identity.localId === observationIdentity.localId
          ? { parsersByFormat: { 'upstream-models': (body: unknown) => parseProviderCatalogResponse('openai-models', body) } }
          : null,
    } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    const successorRegistry = {
      generation: 8,
      readPluginOccurrenceId: () => successorProviderOccurrenceId,
      acquireManagedProviderRuntime: vi.fn(async () => (
        successorProviderOccurrenceId === 'activation-7'
          ? resolvedRuntime
          : successorRuntime
      )),
      createManagedProviderRuntimeInvocationServices,
    } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    const releaseRegistryLease = vi.fn(async () => undefined);
    const acquireRegistryLease = async () => Object.freeze({
      registry: returnSuccessorRegistry ? successorRegistry : runtimeRegistry,
      source: 'active' as const,
      durableRevision: -1,
      release: releaseRegistryLease,
    });
    const managedCatalogRuntimePort = createProviderManagedCatalogRuntimePort({ acquireRegistryLease });
    const startupAdmissions: { reads: number }[] = [];
    const managedCatalogRuntime: typeof managedCatalogRuntimePort = {
      launch: async input => {
        const admission = { reads: 0 };
        startupAdmissions.push(admission);
        return await managedCatalogRuntimePort.launch({ ...input,
          revalidateBeforeEffect: async () => {
            admission.reads += 1;
            return await input.revalidateBeforeEffect();
          },
        });
      },
    };
    const transport = vi.fn(async () => {
      throw new Error('managed catalog must use opaque endpoint access');
    });
    let poolAvailable = true;
    const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const bindingOwner = createConnectedAccountPurposeBindingOwner({
      store: {
        read: async () => ({ v: 1, bindings: [] }),
        update: async (mutate) => mutate({ v: 1, bindings: [] }),
        subscribe: () => ({ dispose() {} }),
      },
      selectTarget: unavailable,
      // Account inventory is the external data boundary. Keep the binding
      // owner's admission and immutable snapshot construction real.
      resolveTarget: async () => poolAvailable ? {
        displayName: 'Upstream pool',
        account: { service: managedRuntime.connectedAccounts[0]!.service, accountId: 'account-a' },
        group: { groupId: 'upstream-pool', generation: 1 },
      } : null,
      resolveCredentialRevision: async () => credentialRevision,
      materializeAccount: observedOnly ? async ({ credentialRevisionBasis }) => {
        credentialRevisionBasis?.captureCredentialRevision(credentialRevision);
        return { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-upstream' } };
      } : unavailable,
      projectTargetAccounts: unavailable,
      assertTargetAccountMaterializable: unavailable,
    });
    const requestAuth = createConnectedAccountRequestAuthService({
      resolveCurrentBinding: input => input.subject.bindingAuthority?.resolveCurrentBinding(input) ?? unavailable(),
      materializeHeaders: input => input.subject.bindingAuthority?.materializeHeaders(input) ?? unavailable(),
      refreshAfterAuthFailure: unavailable, reportQuotaFailure: unavailable,
    });
    const upstreamTransport = vi.fn(async (request: ProviderProbeTransportRequest) => {
      expect(request.url).toBe('https://api.example.test/models/user');
      expect(request.headers.authorization).toBe('Bearer fixture-upstream');
      return { status: 200, headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode(JSON.stringify({ object: 'list',
          data: observedEmpty ? [] : [{ id: 'observed-model', object: 'model' }] })) };
    });
    const observation = createAgentProviderCatalogObservationService({
      activatePurposeBindings: bindingOwner.activatePurposeBindings, readBindingObservation: bindingOwner.readBindingObservation,
      requestAuth, client: createProviderProbeHttpClient({ resolveAddresses: async () => ['1.1.1.1'], transport: upstreamTransport }),
      scheduler: createProviderProbeScheduler(), createRedactionLease: () => createProviderRedactionLease({ values: [] }),
    });
    const services = createRuntimeProviderServices({
      machineId: 'machine-a',
      happyHomeDir,
      registry,
      featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => currentSnapshot,
      client: createProviderProbeHttpClient({
        resolveAddresses: async () => ['127.0.0.1'],
        transport,
      }),
      managedCatalogRuntime,
      resolveManagedPurposeBindingIntent: bindingOwner.resolveBindingIntent,
      createObservationId: () => 'managed-observation',
    });
    const identity = { connectionId, machineId: 'machine-a' };

    const management = createRuntimeProviderModelManagementServices({
      machineId: 'machine-a', happyHomeDir, registry,
      featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => currentSnapshot,
      resolveManagedPurposeBindingIntent: bindingOwner.resolveBindingIntent,
      resolveManagedPurposeBindingIntentSelection: bindingOwner.resolveBindingIntentSelection,
      modelSettingsMutation: unavailable,
      ...(observedOnly ? { observeConnectedAccountSourceModels: observation.observe } : {}),
      ...(observedOnly ? { managedCatalogRuntime, acquireRuntimeLease: acquireRegistryLease } : {}),
    });
    if (observedOnly) {
      const listing = management.models(identity);
      await expect(Promise.race([
        transportStarted.then(() => 'started' as const),
        listing.then(() => 'completed' as const),
      ])).resolves.toBe('started');
      releaseTransport();
      const expectedModels = observedEmpty ? [] : [{ id: 'observed-model' }];
      await expect(listing).resolves.toMatchObject({ status: 'success', catalogObserved: true,
        models: expectedModels,
        sourceCatalogs: [{ purpose: 'upstream', catalogObserved: true, models: expectedModels }] });
      expect(upstreamTransport).toHaveBeenCalledTimes(1);
      return;
    }
    const first = services.probe(identity);
    await expect(Promise.race([
      transportStarted.then(() => 'started' as const),
      first.then(() => 'completed' as const),
    ])).resolves.toBe('started');
    const second = services.probe(identity);
    releaseTransport();
    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ status: 'success' }),
      expect.objectContaining({ status: 'success' }),
    ]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(startupAdmissions).toEqual([{ reads: 1 }]);
    expect(acquireManagedProviderRuntime).toHaveBeenCalledTimes(1);
    expect(await management.models(identity)).toMatchObject({
      status: 'success',
      catalogObserved: true,
      sourceCatalogs: [{ purpose: 'upstream', catalogObserved: false }],
    });
    expect(createManagedProviderRuntimeInvocationServices).toHaveBeenCalledTimes(1);
    expect(transport).not.toHaveBeenCalled();
    expect(endpointAccessCleanup).toHaveBeenCalledTimes(1);
    expect(invocationCleanup).toHaveBeenCalledTimes(1);
    expect(releaseRegistryLease).toHaveBeenCalledTimes(1);
    expect(disposeService).toHaveBeenCalledTimes(1);

    // An unrelated registry replacement keeps the Provider plugin occurrence
    // current, so the admitted operation may continue through the new lease.
    returnSuccessorRegistry = true;
    await expect(services.probe(identity)).resolves.toMatchObject({ status: 'success' });
    successorProviderOccurrenceId = 'activation-8';
    await expect(services.probe(identity)).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_authorization_changed' },
    });
    returnSuccessorRegistry = false;
    successorProviderOccurrenceId = 'activation-7';
    expect(successorRegistry.acquireManagedProviderRuntime).toHaveBeenCalledTimes(1);

    switchRuntimeDuringStart = true;
    await expect(services.probe(identity)).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_authorization_changed' },
    });
    switchRuntimeDuringStart = false;
    runtimeRetired = false;
    expect(start).toHaveBeenCalledTimes(3);
    expect(successorStart).not.toHaveBeenCalled();
    expect(acquireManagedProviderRuntime).toHaveBeenCalledTimes(2);
    expect(createManagedProviderRuntimeInvocationServices).toHaveBeenCalledTimes(3);
    expect(endpointAccessCleanup).toHaveBeenCalledTimes(2);
    expect(invocationCleanup).toHaveBeenCalledTimes(3);
    expect(releaseRegistryLease).toHaveBeenCalledTimes(4);
    expect(disposeService).toHaveBeenCalledTimes(3);

    invalidateAuthorizationDuringStart = true;
    await expect(services.probe(identity)).resolves.toMatchObject({
      status: 'success',
    });
    expect(start).toHaveBeenCalledTimes(4);
    expect(successorStart).not.toHaveBeenCalled();
    expect(acquireManagedProviderRuntime).toHaveBeenCalledTimes(3);
    expect(createManagedProviderRuntimeInvocationServices).toHaveBeenCalledTimes(4);
    expect(endpointAccessCleanup).toHaveBeenCalledTimes(3);
    expect(invocationCleanup).toHaveBeenCalledTimes(4);
    expect(releaseRegistryLease).toHaveBeenCalledTimes(5);
    expect(disposeService).toHaveBeenCalledTimes(4);
    runtimeUnavailable = true;
    await expect(services.probe(identity)).resolves.toMatchObject({
      status: 'error',
      error: {
        code: 'provider_contribution_unavailable',
        action: 'restore_plugin',
        retryable: false,
      },
    });
    runtimeUnavailable = false;

    poolAvailable = false;
    const startsBeforeUnavailablePool = start.mock.calls.length;
    for (const read of [services.probe, services.models]) {
      await expect(read(identity)).resolves.toMatchObject({
        status: 'error',
        error: { code: 'provider_connection_invalid', action: 'review_connection' },
      });
    }
    expect(start).toHaveBeenCalledTimes(startsBeforeUnavailablePool);

    const state = await services.runtimeStore.read();
    expect(state.catalogs).toHaveLength(1);
    expect(state.endpointHealth).toEqual([]);
    },
  );
});
