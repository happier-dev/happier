import type { StoredCredentials } from '@/persistence';
import { isDeepStrictEqual } from 'node:util';
import { composeProviderSettingsV1, providerSettingsForDescribeProjectionV1, splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { resolveProviderSecretBindingIdV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import { readOwnRecordValue } from '@happier-dev/protocol/providers/ownRecordValue';
import { createProviderErrorV1, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { DaemonProviderConnectionsDescribeRequestV1, DaemonProviderConnectionsDescribeResponseV1 } from '@happier-dev/protocol/rpc/providers';
import type { ProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliAccountProviderActionExecuteV1 } from './accountActions';
import {
  resolveProviderContributionRegistryView,
  resolveProviderConnectionForMachine,
  type ProviderContributionRegistryView,
} from '@/providers/registry';
import { collectProviderConnectionDnsEvidence, collectProviderConnectionsDnsEvidence } from '@/providers/registry/dnsEvidence';
import { readProviderProjectionSnapshot, readProviderSettingsForCli } from '@/providers/settings/read';
import { createCliProviderConnectionsStore, createCliProviderConnectionsStoreForOperation } from '@/providers/settings/catalogStore';
import { prepareProviderConnectionsCatalogForCli, refreshActiveProviderConnectionsCatalog, refreshProviderConnectionsCatalogForCli } from '@/providers/settings/hydrate';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { refreshAccountSettingsForMinimumVersion } from '@/settings/accountSettings/refreshAccountSettingsForMinimumVersion';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { promoteSavedSecretWithProviderConnectionsCatalog } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { readSavedSecretCatalogForOperation, SavedSecretOperationAdmissionError } from '@/settings/secrets/savedSecretCatalogRead';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { createLaunchSecretReferenceOverlayProviderErrorV1 } from '@/settings/secrets/secretReferenceOverlay';
import { createProviderConnectionRpcAdapter } from './rpcAdapter';
import { createPublicManagedProviderRuntimeStartOperation } from './publicManagedRuntimeStart';
import {
  createProviderConnectionService,
  type ProviderConnectionRuntimeProjection,
  type ProviderConnectionRegistryProjection,
  type ProviderConnectionRuntimeSummary,
  type ProviderConnectionRuntimeSummaryInput,
} from './service';
import { projectProviderConnectionCompatibility } from './compatibility';
import {
  acquireAuthoritativePluginRuntimeRegistryLease,
  tryAcquireAuthoritativePluginRuntimeRegistryLease,
} from '@/plugins/runtime/reload/runtimeLease';
import type { ProviderDiscoveryCandidateV1 } from '@happier-dev/protocol';
import type { ProviderConnectionServiceDeps } from './service/types';
import type { ProviderConnectionView } from './service';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { RuntimeRequesterProviderDescribe } from '@/providers/runtimeServices';

export type RuntimeProviderConnectionServices = Readonly<
  {
    service: ReturnType<typeof createProviderConnectionService>;
    describeConnections(request: DaemonProviderConnectionsDescribeRequestV1, signal?: AbortSignal,
      onConnection?: (view: ProviderConnectionView) => void): Promise<DaemonProviderConnectionsDescribeResponseV1>;
    describeForRequester: RuntimeRequesterProviderDescribe;
  } & Pick<ReturnType<typeof createProviderConnectionRpcAdapter>, 'mutateConnection'>
>;

/**
 * Daemon composition for provider connections. Canonical row CAS,
 * Account mutations delegate to the same Protocol semantics as standalone CLI
 * Actions. DNS, machine grants, discovery and executable state stay here.
 */
export function createRuntimeProviderConnectionServices(input: Readonly<{
  machineId: string;
  credentials: StoredCredentials;
  operationContext?: SavedSecretOperationContextV1;
  happyHomeDir: string;
  resolveSharedGateway?: import('@/plugins/runtime/invocation/services/managedServicesAdapter').ResolveSharedManagedProviderGatewayBinding;
  featureGate: Readonly<{ isEnabled(featureId: 'providers' | 'providers.localDiscovery'): boolean }>;
  runtimeSummary(input: ProviderConnectionRuntimeSummaryInput): Promise<
    | Readonly<{
        status: 'success';
        summary: ProviderConnectionRuntimeSummary;
        probeObservationIdentity: NonNullable<ProviderConnectionRuntimeProjection['probeObservationIdentity']>;
      }>
    | Readonly<{ status: 'error'; error: ProviderErrorV1 }>
  >;
  now?: () => number;
  resolveAddresses?: (hostname: string) => Promise<readonly string[]>;
  resolveRegistry?: () => Promise<ProviderContributionRegistryView>;
  discoveryCandidates?: (input: Readonly<{
    machineId: string;
    registry: ProviderContributionRegistryView;
    connections: readonly ProviderConnectionView[];
  }>) => Promise<readonly ProviderDiscoveryCandidateV1[]>;
  localInstallations?: ProviderConnectionServiceDeps['localInstallations'];
  startManagedProviderRuntime?: NonNullable<
    Parameters<typeof createProviderConnectionService>[0]['startManagedProviderRuntime']
  >;
  resolveManagedPurposeBindingIntent?: Parameters<
    typeof createProviderConnectionService
  >[0]['resolveManagedPurposeBindingIntent'];
  refreshOnEnable?: (
    input: Readonly<{ connectionId: string; machineId: string }>,
    trigger: 'enable',
  ) => Promise<unknown>;
}>): RuntimeProviderConnectionServices {
  // A requester's selected connection is their own row for this one operation. Only their device saves it.
  let selectedSnapshot = input.operationContext?.selectedProviderConnection
    ? readProviderProjectionSnapshot(input.operationContext) : null;
  const readSnapshot = selectedSnapshot ? () => selectedSnapshot
    : input.operationContext?.readSnapshot ?? getActiveAccountSettingsSnapshot;
  const captureStore = (signal?: AbortSignal) => input.operationContext
    ? createCliProviderConnectionsStoreForOperation({ operationContext: input.operationContext, signal })
    : createCliProviderConnectionsStore({ credentials: input.credentials, signal });
  const loadRegistryProjection = input.resolveRegistry
    ? async (): Promise<ProviderConnectionRegistryProjection> => Object.freeze({
        registry: await input.resolveRegistry!(),
      })
    : async (): Promise<ProviderConnectionRegistryProjection> => {
        const lease = await acquireAuthoritativePluginRuntimeRegistryLease({
          happyHomeDir: input.happyHomeDir,
        });
        try {
          if (typeof lease.registry.generation !== 'number') {
            throw new Error('Authoritative Provider registry is missing its immutable generation tag');
          }
          return Object.freeze({
            registry: resolveProviderContributionRegistryView(
              lease.registry.contributes,
              lease.registry.generation,
              lease.registry.readPluginOccurrenceId,
            ),
            generation: String(lease.registry.generation),
          });
        } finally {
          await lease.release();
        }
      };
  const startManagedProviderRuntime = input.startManagedProviderRuntime
    ?? createPublicManagedProviderRuntimeStartOperation({
      ...(input.resolveSharedGateway ? { resolveSharedGateway: input.resolveSharedGateway } : {}),
      machineId: input.machineId,
      happyHomeDir: input.happyHomeDir,
    });
  // The injected registry and start functions are test seams. Production
  // explicit starts retain the actual canonical lease from admission through
  // runtime execution rather than combining their projections with a later
  // registry acquisition.
  const useAuthoritativeManagedStartLease = !input.resolveRegistry
    && !input.startManagedProviderRuntime;
  const serverHttpBaseUrl = input.operationContext?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const executeAccount = async (request: ProviderActionRequestV1,
    preparedSavedSecret?: Parameters<typeof createCliAccountProviderActionExecuteV1>[0]['preparedSavedSecret']) => {
    if (!input.featureGate.isEnabled('providers')) return { ok: false as const, errorCode: 'provider_feature_disabled',
      error: 'provider_feature_disabled', details: createProviderErrorV1('provider_feature_disabled', { machineId: input.machineId }) };
    if ('machineId' in request.input && request.input.machineId !== input.machineId) {
      return { ok: false as const, errorCode: 'provider_not_enabled_on_machine', error: 'provider_not_enabled_on_machine',
        details: createProviderErrorV1('provider_not_enabled_on_machine', { machineId: request.input.machineId }) };
    }
    return createCliAccountProviderActionExecuteV1({ credentials: input.credentials, serverHttpBaseUrl,
      ...(input.operationContext ? { operationContext: input.operationContext } : {}),
      preparedSavedSecret, now: input.now,
      readDefinitions: async () => [...(await loadRegistryProjection()).registry.providersByContributionKey]
        .map(([contributionKey, contribution]) => ({ contributionKey, definition: contribution.definition,
          provenance: contribution.provenance })),
    })(request, { surface: 'cli' });
  };
  const service = createProviderConnectionService({
    accountProviderActionExecute: executeAccount,
    machineId: input.machineId,
    featureGate: input.featureGate,
    loadSnapshot: async (registryProjection, secretSelection, signal, catalogObservation) => {
      const scopeKey = resolveAccountSettingsScopeKey(input.credentials);
      const current = readSnapshot();
      let active = current?.scopeKey === scopeKey
        ? current
        : input.operationContext ? null : await refreshAccountSettingsForMinimumVersion({
          credentials: input.credentials,
          minSettingsVersion: null,
          mode: 'blocking',
        });
      if (!active) throw createProviderErrorV1('provider_catalog_unavailable');
      // A selected connection brings its whole catalog; the Account's own is not here to read.
      const capturedStore = selectedSnapshot ? null : captureStore(signal);
      // The Account-change observer invalidates settled presentation rows.
      // Operations that need a fresh row still read it through the same owner.
      const reuseSettled = input.operationContext || catalogObservation === 'settled';
      const settled = active.providerConnectionsCatalog;
      const catalog = reuseSettled && (settled?.status === 'ready' || !input.operationContext && settled?.status === 'partial')
        ? settled
        : await (reuseSettled ? prepareProviderConnectionsCatalogForCli : refreshProviderConnectionsCatalogForCli)({
          expectedScopeKey: scopeKey, credentials: input.credentials,
          ...(input.operationContext ? { operationContext: input.operationContext } : {}),
          ...(signal ? { signal } : {}),
        });
      capturedStore?.assertCurrent();
      if (catalog.status !== 'ready' && catalog.status !== 'partial') throw createProviderErrorV1('provider_catalog_unavailable');
      const refreshed = readSnapshot();
      if (!refreshed || refreshed.scopeKey !== scopeKey) throw createProviderErrorV1('provider_settings_invalid');
      if (refreshed.providerConnectionsCatalog?.status !== 'ready' && refreshed.providerConnectionsCatalog?.status !== 'partial') {
        throw createProviderErrorV1('provider_catalog_unavailable');
      }
      active = refreshed;
      const providerRead = readProviderSettingsForCli(active, { purpose: 'display' });
      if (secretSelection) {
        const references = providerRead.settings.connections.flatMap(connection => {
          if (secretSelection.connectionId && connection.id !== secretSelection.connectionId) return [];
          const bindings = readOwnRecordValue(providerRead.settings.secretBindingsByConnectionId, connection.id);
          const machineBindings = readOwnRecordValue(bindings?.byMachineId, input.machineId);
          const slots = new Set([...Object.keys(bindings?.account ?? {}), ...Object.keys(machineBindings ?? {})]);
          return [...slots].flatMap(slot => {
            const ref = resolveProviderSecretBindingIdV1(providerRead.settings, connection.id, input.machineId, slot);
            return ref === null ? [] : [ref];
          });
        });
        try {
          // Standalone describe is a new acquisition boundary. The
          // Saved Secret owner opens current Home material; consumers retain
          // their existing typed missing/unavailable presentation decisions.
          const admitted = await readSavedSecretCatalogForOperation({
            ...(input.operationContext ? { operationContext: input.operationContext } : {}),
            expectedScopeKey: resolveAccountSettingsScopeKey(input.credentials),
            references: [...new Set(references)].map(ref => ({ ref, required: false })),
            ...(signal ? { signal } : {}),
          });
          active = { ...active, savedSecretResources: admitted.savedSecretResources,
            savedSecretCatalogState: admitted.savedSecretCatalogState };
        } catch (error) {
          if (signal?.aborted) throw error;
          throw createLaunchSecretReferenceOverlayProviderErrorV1(error instanceof SavedSecretOperationAdmissionError
            ? error : 'reference_unavailable', { machineId: input.machineId,
              ...(secretSelection.connectionId ? { connectionId: secretSelection.connectionId } : {}) });
        }
      }
      const projection = registryProjection ?? await loadRegistryProjection();
      capturedStore?.assertCurrent();
      return {
        accountSettings: active.settings,
        accountSettingsScopeKey: active.scopeKey,
        providerSettings: providerRead.settings,
        providerSettingsDiagnostics: providerRead.diagnostics,
        rawAccountSettings: active.rawSettings ?? active.settings,
        savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(active, {
          isCurrent: () => !signal?.aborted,
        }),
        registry: projection.registry,
        ...(projection.generation ? { registryGeneration: projection.generation } : {}),
        ...(active.savedSecretResources ? { savedSecretResources: active.savedSecretResources } : {}),
        ...(active.savedSecretCatalogState ? { savedSecretCatalogState: active.savedSecretCatalogState } : {}),
      };
    },
    updateProviderSettings: async (mutate, options) => {
      if (selectedSnapshot?.providerConnectionsCatalog?.status === 'ready') {
        const next = mutate(readProviderSettingsForCli(selectedSnapshot).settings);
        selectedSnapshot = { ...selectedSnapshot, providerConnectionsCatalog: {
          ...selectedSnapshot.providerConnectionsCatalog, catalog: splitProviderSettingsV1(next).catalog } };
        return next;
      }
      const store = captureStore();
      const captured = await store.readCatalog();
      if (captured.status !== 'ready') throw createProviderErrorV1('provider_settings_invalid');
      const active = readSnapshot();
      store.assertCurrent();
      if (!active) throw createProviderErrorV1('provider_settings_invalid');
      const basis = composeProviderSettingsV1(captured.catalog, active.settings.providerDefaultModelSelectionsByAgentTargetKeyV1);
      const next = mutate(basis);
      const { catalog } = splitProviderSettingsV1(next);
      if (isDeepStrictEqual(catalog, captured.catalog)) return basis;
      try {
        if (options?.preparedSavedSecret) {
          const result = await promoteSavedSecretWithProviderConnectionsCatalog({
            credentials: input.credentials, preparedSavedSecret: options.preparedSavedSecret,
            ...(input.operationContext ? { operationContext: input.operationContext } : {}),
            providerConnections: { expectedRevision: captured.revision, catalog },
          });
          if (result.status !== 'applied') {
            const code = result.status === 'outcome_unknown' ? 'provider_rpc_mutation_outcome_unknown'
              : result.status === 'conflict' ? 'provider_connection_changed'
              : result.status === 'unavailable' ? 'provider_secret_unavailable' : 'provider_connection_invalid';
            throw createProviderErrorV1(code, { machineId: input.machineId });
          }
        } else {
          const result = await store.mutateCatalog({
            expectedRevision: captured.revision, catalog, selectedMachineSavedSecretId: options?.selectedSavedSecretId,
          });
          if (result.status === 'conflict' || result.status === 'settings-conflict') {
            throw createProviderErrorV1('provider_connection_changed', { machineId: input.machineId });
          }
          if (result.status === 'invalid-reference') throw createProviderErrorV1('provider_secret_missing', { machineId: input.machineId });
          if (result.status !== 'updated') throw createProviderErrorV1('provider_settings_invalid');
        }
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'outcome_unknown') {
          throw createProviderErrorV1('provider_rpc_mutation_outcome_unknown', { machineId: input.machineId });
        }
        throw error;
      }
      try {
        await refreshActiveProviderConnectionsCatalog({ credentials: input.credentials,
          ...(input.operationContext ? { operationContext: input.operationContext } : {}) }, { afterChange: true });
      } catch { /* The acknowledged catalog mutation supplies its own result. */ }
      return next;
    },
    collectDnsEvidence: ({ providerSettings, connectionId, machineId, registry, lifetime }) =>
      collectProviderConnectionDnsEvidence({
        providerSettings,
        connectionId, machineId, registry,
        ...(input.resolveAddresses ? { resolveAddresses: input.resolveAddresses } : {}),
        lifetime,
      }),
    collectDnsEvidenceForConnections: (request) => collectProviderConnectionsDnsEvidence({
      ...request,
      ...(input.resolveAddresses ? { resolveAddresses: input.resolveAddresses } : {}),
    }),
    resolveConnection: ({ providerSettings, connectionId, machineId, registry, dnsEvidence, additionalEndpointTemplateIds, requiresMachineGrant }) =>
      resolveProviderConnectionForMachine({
        providerSettings, connectionId, machineId, registry, additionalEndpointTemplateIds,
        requiresMachineGrant: requiresMachineGrant ?? readSnapshot()?.requiresMachineGrant,
        dnsEvidenceByEndpointUrl: dnsEvidence,
      }),
    runtimeSummary: async (request) => {
      const result = await input.runtimeSummary(request);
      if (result.status === 'error') throw result.error;
      return { summary: result.summary, probeObservationIdentity: result.probeObservationIdentity };
    },
    readSharedGatewayRuntime: async ({ connectionId, machineId }) => {
      const unchecked = { status: 'not_checked', reachability: 'not_checked' } as const;
      const readIdentity = input.resolveSharedGateway?.readIdentity;
      if (!readIdentity || machineId !== input.machineId) return unchecked;
      const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease({ happyHomeDir: input.happyHomeDir });
      if (!lease) return unchecked;
      try {
        const identity = await readIdentity({ connectionId });
        if (identity.connectionId !== connectionId || identity.machineId !== machineId) return unchecked;
        return lease.registry.readSharedProviderGatewayRuntime?.(identity) ?? unchecked;
      } catch {
        return unchecked;
      } finally {
        await lease.release();
      }
    },
    acquireCompatibilityProjection: () => {
      // Settings may read current executable facts, but must never start runtime
      // activation for advisory compatibility presentation.
      const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease({ happyHomeDir: input.happyHomeDir });
      if (!lease) return null;
      return {
        project: (connection, providerSettings) => projectProviderConnectionCompatibility({ lease, connection, providerSettings }),
        release: lease.release,
      };
    },
    discoveryCandidates: input.discoveryCandidates ?? (async () => []),
    localInstallations: input.localInstallations,
    ...(useAuthoritativeManagedStartLease
      ? {
          acquireManagedProviderRuntimeRegistryLease: () =>
            acquireAuthoritativePluginRuntimeRegistryLease({ happyHomeDir: input.happyHomeDir }),
        }
      : {}),
    startManagedProviderRuntime,
    ...(input.resolveManagedPurposeBindingIntent
      ? { resolveManagedPurposeBindingIntent: input.resolveManagedPurposeBindingIntent }
      : {}),
    ...(input.refreshOnEnable ? { refreshOnEnable: input.refreshOnEnable } : {}),
    now: input.now ?? Date.now,
  });
  const rpc = createProviderConnectionRpcAdapter(service);
  const describeConnections: RuntimeProviderConnectionServices['describeConnections'] = (request, signal, onConnection) =>
    rpc.describeConnections(request, signal, undefined, onConnection);
  const describeForRequester: RuntimeRequesterProviderDescribe = (machineId, projection, signal) =>
    rpc.describeConnections({ machineId, connectionId: projection.connectionId }, signal, async () => ({
      providerSettings: providerSettingsForDescribeProjectionV1(projection),
      additionalEndpointTemplateIdsByConnectionId: new Map(projection.rows.map(row =>
        [row.connectionId, row.additionalEndpointTemplateIds ?? []])),
      registry: (await loadRegistryProjection()).registry,
    }));
  const mutateConnection: typeof rpc.mutateConnection = async (request, preparedSavedSecret) => {
    const result = await rpc.mutateConnection(request, preparedSavedSecret);
    if (!selectedSnapshot || result.status !== 'success' || result.action !== 'setEnabled') return result;
    const machineGrant = readProviderSettingsForCli(selectedSnapshot).settings.machineGrants
      .find(grant => grant.connectionId === result.connection.connectionId && grant.machineId === input.machineId);
    return machineGrant ? { ...result, machineGrant } : result;
  };
  return Object.freeze({ service, describeConnections, mutateConnection, describeForRequester });
}
