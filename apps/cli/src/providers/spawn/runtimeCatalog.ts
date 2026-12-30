import { readSessionModelRefProviderConnectionId, readSessionModelSelectionProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import { ProviderModelDescriptorV1Schema } from '@happier-dev/protocol/models/descriptor';
import { projectProviderCatalogProbeModelDescriptorV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { DaemonProviderModelProjectionResponseV1Schema, type DaemonProviderModelProjectionRequestV1, type DaemonProviderModelProjectionResponseV1, type ProviderManagedSourceModelCatalogV1 } from '@happier-dev/protocol/rpc/providers';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { createAccountConnectionModelProjectionRequest } from '../broker/applicationProjection';
import { createProviderManagedPurposeBindingsEqualityKeyV1, createProviderManagedRuntimeDeclarationEqualityKeyV1, resolveProviderManagedRuntimeFromContributionV1 } from '@happier-dev/protocol/providers/contributions';
import { createProviderManagedProbeRequestFingerprintV1, createProviderProbeRequestFingerprintV1 } from '@happier-dev/protocol/providers/securityFingerprintsV1';
import type { ProviderCatalogFingerprintV1, ProviderModelDescriptorV1, ProviderModelLoadStateV1, ProviderObservationAuthorizationFingerprintV1, ProviderRuntimeBindingBasisV1, ProviderRuntimeStateFileV1, ProviderSettingsV1, QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol';

import { readCurrentManagedSourceModelCatalogs, selectCurrentProviderCatalogRuntimeRecord } from '../modelManagement/catalog';
import type { ProviderRuntimeStateStore } from '../runtimeState';
import {
  resolveProviderConnectionForMachine,
  resolveProviderConnectionSecurityFingerprintMatch,
  type ProviderContributionRegistryView,
  type ProviderEndpointDnsEvidence,
  type ResolvedProviderConnectionRecord,
} from '../registry';
import {
  resolveProviderProbeAuthorization,
  type ResolveProviderSpawnAuthorizationInput,
} from './resolve';
import {
  providerManagedPurposeBindingError,
  resolveManagedProviderPurposeBindingSnapshot,
  type ResolveManagedProviderPurposeBindingIntent,
} from '../managed/resolvePurposeBindingSnapshot';
import { createProviderCatalogRefreshFingerprint } from '../probe/catalog';
import { resolveProviderSourceCatalog } from '../registry/sourceFacts';
import { isRemoteProviderGatewayPlacement } from '../managed/gatewayPlacement';
import type { SavedSecretCatalogResourceInputV1, SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import type { RuntimeProviderSavedSecretAdmission } from './runtimeCredential';

export type ProviderRuntimeCatalogModelObservation = Readonly<{
  model: ProviderModelDescriptorV1;
  loadState: ProviderModelLoadStateV1;
}>;

export type ProviderRuntimeCatalogSelectionObservation = Readonly<{
  model: ProviderModelDescriptorV1 | null;
  catalogObserved: boolean;
  loadState: ProviderModelLoadStateV1;
  additionalModels?: readonly ProviderModelDescriptorV1[];
  managedSourceModelCatalogs?: readonly ProviderManagedSourceModelCatalogV1[];
}>;

/** Host-private exact Home/Account Machine RPC read; no credentials enter the
 * catalog domain and the containing Provider operation owns cancellation. */
export type ProviderRuntimeModelProjectionReader = (
  request: DaemonProviderModelProjectionRequestV1,
  signal: AbortSignal,
  admittedPrimaryCredential?: RuntimeProviderSavedSecretAdmission,
) => Promise<DaemonProviderModelProjectionResponseV1>;

type SelectProviderRuntimeCatalogModelInput = Readonly<{
  runtimeState: ProviderRuntimeStateFileV1;
  machineId: string;
  connectionId: string;
  catalogFingerprint: ProviderCatalogFingerprintV1 | string;
  currentObservationAuthorizationFingerprints: ReadonlySet<string>;
  modelId: string;
  additionalModelIds?: readonly string[];
}>;

export function selectProviderRuntimeCatalogSelectionObservation(
  input: SelectProviderRuntimeCatalogModelInput,
): ProviderRuntimeCatalogSelectionObservation | null {
  if (input.runtimeState.machineId !== input.machineId) return null;
  const record = selectCurrentProviderCatalogRuntimeRecord({
    state: input.runtimeState,
    machineId: input.machineId,
    connectionId: input.connectionId,
    catalogFingerprint: input.catalogFingerprint,
    allowedObservationAuthorizationFingerprints: [...input.currentObservationAuthorizationFingerprints],
  });
  if (!record || !('catalogObservationId' in record.state)) return null;
  const state = record.state;
  const additionalModelIds = input.additionalModelIds;
  const model = state.snapshot.models.find((candidate) => candidate.id === input.modelId);
  const modelLoadState = state.snapshot.stale === false
    && model !== undefined
    ? input.runtimeState.modelLoadStates.find((candidate) => (
        candidate.key.machineId === input.machineId
        && candidate.key.connectionId === input.connectionId
        && candidate.key.catalogObservationId === state.catalogObservationId
        && candidate.key.modelId === input.modelId
      ))?.loadState ?? 'unknown'
    : 'unknown';
  const managedSourceModelCatalogs = readCurrentManagedSourceModelCatalogs(record);
  return {
    model: model
      ? projectProviderCatalogProbeModelDescriptorV1(model)
      : null,
    loadState: modelLoadState,
    catalogObserved: true,
    ...(managedSourceModelCatalogs === undefined ? {} : { managedSourceModelCatalogs }),
    ...(additionalModelIds ? {
      additionalModels: state.snapshot.models
        .filter((candidate) => additionalModelIds.includes(candidate.id))
        .map(projectProviderCatalogProbeModelDescriptorV1),
    } : {}),
  };
}

export function selectProviderRuntimeCatalogModelObservation(
  input: SelectProviderRuntimeCatalogModelInput,
): ProviderRuntimeCatalogModelObservation | null {
  const selected = selectProviderRuntimeCatalogSelectionObservation(input);
  return selected?.model
    ? { model: selected.model, loadState: selected.loadState }
    : null;
}

export function selectProviderRuntimeCatalogModel(
  input: SelectProviderRuntimeCatalogModelInput,
): ProviderModelDescriptorV1 | null {
  return selectProviderRuntimeCatalogModelObservation(input)?.model ?? null;
}

type ResolveProviderRuntimeCatalogModelInput = Readonly<{
  selection: ResolveProviderSpawnAuthorizationInput['selection'];
  machineId: string;
  accountSettingsScopeKey?: string;
  accountSettings: unknown;
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretMaterializer: SavedSecretMaterializerV1;
  providerSettings: ProviderSettingsV1;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  localCandidateUrlsByConnectionId?: ResolveProviderSpawnAuthorizationInput['localCandidateUrlsByConnectionId'];
  runtimeStateStore?: Pick<ProviderRuntimeStateStore, 'read'>;
  resolveManagedPurposeBindingIntent?: ResolveManagedProviderPurposeBindingIntent;
  managedPurposeBindingSnapshot?: QualifiedConnectedAccountPurposeBindingsV1;
  retainedManagedBindingBasis?: ProviderRuntimeBindingBasisV1;
  additionalModelIds?: readonly string[];
  readModelProjection?: ProviderRuntimeModelProjectionReader;
  signal?: AbortSignal;
}>;

async function readProviderRuntimeCatalogSelectionProjection(
  input: ResolveProviderRuntimeCatalogModelInput,
  record: ResolvedProviderConnectionRecord,
  machineId: string,
  localPurposeBindings?: QualifiedConnectedAccountPurposeBindingsV1,
): Promise<ProviderRuntimeCatalogSelectionObservation | null> {
  const connectionId = record.connectionId;
  const local = machineId === input.machineId;
  const managed = record.deployment.kind === 'managedLocal';
  const unavailable = () => createProviderErrorV1('provider_endpoint_unavailable', { connectionId, machineId });
  if (!input.readModelProjection || !input.signal) throw unavailable();
  input.signal.throwIfAborted();
  // The source Machine owns catalog membership and currentness. The selected worker's
  // outer spawn authorization chooses its Agent application/compatibility.
  const response = DaemonProviderModelProjectionResponseV1Schema.parse(await input.readModelProjection(
    { ...createAccountConnectionModelProjectionRequest({ machineId,
      connectionId: record.connectionId, expectedConnectionSecurityFingerprint: record.connectionSecurityFingerprint,
      agentTargetKey: input.selection.ref.agentTargetKey, refreshPolicy: 'current_only' }),
    // Another Machine may lack this Agent. This one has it, and only its Agent projection covers a Provider without a key.
    ...(local ? {} : { sourceCatalog: true as const }) }, input.signal,
  ));
  input.signal.throwIfAborted();
  if (response.status === 'error') {
    const { code, v: _version, retryable: _retryable, action: _action, ...details } = response.error;
    // Only the saved remote Gateway placement reads a projection from another machine.
    if (!local && (code === 'machine_offline' || code === 'provider_machine_unavailable')) {
      throw createProviderErrorV1('provider_gateway_machine_offline', { ...details, connectionId, machineId });
    }
    throw response.error;
  }
  if (response.agentTargetKey !== input.selection.ref.agentTargetKey) throw unavailable();
  const group = response.groups.find(candidate => candidate.connectionId === connectionId
    && (record.source.kind !== 'contribution' || (candidate.sourceAuthority?.connectionSecurityFingerprint === record.connectionSecurityFingerprint
      && candidate.sourceAuthority.provider !== undefined
      && pluginJsonValuesEqual(candidate.sourceAuthority.provider.identity, { pluginId: record.source.pluginId, localId: record.source.definition.id }))));
  if (!group) throw unavailable();
  if (!group.authorization.authorized) throw group.authorization.error;
  const requestedIds = new Set([input.selection.ref.modelId, ...(input.additionalModelIds ?? [])]);
  // Active aged rows carry the observation time. Removed rows only carry the
  // time they were marked stale, and recovery rows represent selection intent.
  const selected = group.rows.filter(row => requestedIds.has(row.ref.modelId)
    && (!managed || !local || (!row.catalog.selectionRecovery
      && (!row.catalog.stale || row.catalog.observedAt !== undefined))));
  const primary = selected.find(row => row.ref.modelId === input.selection.ref.modelId);
  const catalogObserved = group.catalogObserved !== false;
  if (!primary && catalogObserved && managed) {
    throw createProviderErrorV1('provider_model_not_found', { connectionId, machineId });
  }
  for (const row of selected) {
    if (row.ref.agentTargetKey !== input.selection.ref.agentTargetKey || readSessionModelRefProviderConnectionId(row.ref) !== connectionId
      || row.descriptor.id !== row.ref.modelId || managed && !local && row.catalog.stale) throw unavailable();
  }
  // The local source projection and the admitted runtime must refer to the
  // same saved purpose targets, including the account behind each purpose.
  const managedSourceModelCatalogs = localPurposeBindings
    && record.deployment.kind === 'managedLocal'
    && group.connectionRevision === record.connection.revision
    && matchesManagedPurposeBindings(record.deployment.purposeBindingIntents, localPurposeBindings)
    ? group.managedSourceModelCatalogs : undefined;
  return {
    model: primary ? ProviderModelDescriptorV1Schema.parse(primary.descriptor) : null,
    loadState: primary?.loadState ?? 'unknown',
    catalogObserved,
    ...(managedSourceModelCatalogs === undefined ? {} : { managedSourceModelCatalogs }),
    ...(input.additionalModelIds ? { additionalModels: selected.filter(row => input.additionalModelIds!.includes(row.ref.modelId))
      .map(row => ProviderModelDescriptorV1Schema.parse(row.descriptor)) } : {}),
  };
}

function matchesManagedPurposeBindings(
  current: QualifiedConnectedAccountPurposeBindingsV1,
  admitted: QualifiedConnectedAccountPurposeBindingsV1,
): boolean {
  return createProviderManagedPurposeBindingsEqualityKeyV1(current)
    === createProviderManagedPurposeBindingsEqualityKeyV1(admitted);
}

export async function resolveProviderRuntimeCatalogSelectionObservation(
  input: ResolveProviderRuntimeCatalogModelInput,
): Promise<ProviderRuntimeCatalogSelectionObservation | null> {
  const connectionId = readSessionModelSelectionProviderConnectionId(input.selection);
  if (connectionId === null) return null;
  const resolution = resolveProviderConnectionForMachine({
    connectionId,
    machineId: input.machineId,
    providerSettings: input.providerSettings,
    registry: input.registry,
    dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
    ...(input.localCandidateUrlsByConnectionId
      ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
      : {}),
  });
  if (resolution.status !== 'resolved' || !resolution.record.authorization.authorized) return null;
  const record = resolution.record;
  const retained = input.retainedManagedBindingBasis;
  if (retained && (retained.deployment.kind !== 'managedLocal'
    || record.deployment.kind !== 'managedLocal'
    || !resolveProviderConnectionSecurityFingerprintMatch(record, retained.credentialAuthorization.connectionSecurityFingerprint).matches
    || !matchesManagedPurposeBindings(record.deployment.purposeBindingIntents, retained.deployment.purposeBindings))) {
    return null;
  }
  const catalog = resolveProviderSourceCatalog(record);
  if (!('probes' in catalog) || catalog.probes.length === 0) return null;

  if (record.deployment.kind === 'managedLocal') {
    if (record.source.kind !== 'contribution') return null;
    const contributionSource = record.source;
    const managedDeployment = record.deployment;
    const contribution = input.registry.providersByContributionKey.get(
      contributionSource.contributionKey,
    );
    const sourceRegistryVersion = 'sourceRegistryVersion' in catalog
      ? catalog.sourceRegistryVersion
      : undefined;
    const catalogFallback = contributionSource.definition.discovery?.catalogFallback;
    const endpointTemplateIds = new Set(
      catalog.probes.map((probe) => probe.endpointTemplateId),
    );
    if (catalogFallback) endpointTemplateIds.add(catalogFallback.endpointTemplateId);
    const endpointTemplates = [...endpointTemplateIds].map((endpointTemplateId) =>
      contributionSource.definition.endpointTemplates.find(
        (candidate) => candidate.id === endpointTemplateId,
      ));
    const contributionManagedRuntime = contribution?.definition.managedRuntime
      ? resolveProviderManagedRuntimeFromContributionV1({
          implementationIdentity: contribution.identity,
          definition: { ...contribution.definition, managedRuntime: contribution.definition.managedRuntime },
          connectedAccountDeclarations: contribution.connectedAccountDeclarations,
        })
      : null;
    if (
      !contribution
      || !contribution.definition.managedRuntime
      || !contributionManagedRuntime
      || sourceRegistryVersion === undefined
      || endpointTemplates.some((endpointTemplate) => !endpointTemplate)
      || endpointTemplates.some((endpointTemplate) =>
        !managedDeployment.managedRuntime.endpointTemplateIds.includes(
          endpointTemplate!.id,
        ))
      || createProviderManagedRuntimeDeclarationEqualityKeyV1({
        implementationIdentity: contribution.identity,
        managedRuntime: contributionManagedRuntime,
      })
        !== createProviderManagedRuntimeDeclarationEqualityKeyV1({
          implementationIdentity: managedDeployment.implementationIdentity,
          managedRuntime: managedDeployment.managedRuntime,
        })
    ) {
      return null;
    }
    let purposeBindings = input.managedPurposeBindingSnapshot;
    if (!purposeBindings) {
      if (!input.resolveManagedPurposeBindingIntent) return null;
      try {
        purposeBindings =
          await resolveManagedProviderPurposeBindingSnapshot({
            implementationIdentity: managedDeployment.implementationIdentity,
            connectedAccounts:
              managedDeployment.managedRuntime.connectedAccounts ?? [],
            purposeBindingIntents: managedDeployment.purposeBindingIntents,
            resolveBindingIntent: input.resolveManagedPurposeBindingIntent,
          });
      } catch (error) {
        throw providerManagedPurposeBindingError(error, { connectionId, machineId: input.machineId });
      }
    }
    const placement = record.connection.gatewayPlacement;
    if (isRemoteProviderGatewayPlacement(placement, input.machineId)) {
      const unavailable = () => createProviderErrorV1('provider_endpoint_unavailable', {
        connectionId, machineId: placement.machineId,
      });
      if (managedDeployment.managedRuntime.sharing !== 'connectionMachine') throw unavailable();
      return readProviderRuntimeCatalogSelectionProjection(input, record, placement.machineId);
    }
    if (input.readModelProjection) {
      return readProviderRuntimeCatalogSelectionProjection(input, record, input.machineId, purposeBindings);
    }
    const managedSources = endpointTemplates.map((endpointTemplate) => ({
      implementationIdentity: managedDeployment.implementationIdentity,
      managedRuntime: managedDeployment.managedRuntime,
      purposeBindings,
      endpointTemplateId: endpointTemplate!.id,
      protocol: endpointTemplate!.protocol,
      sourceRegistryVersion,
      publicHeaders: endpointTemplate!.publicHeaders ?? {},
    } as const));
    if (!input.runtimeStateStore) return null;
    const managedSourceByEndpointTemplateId = new Map(
      managedSources.map((source) => [source.endpointTemplateId, source] as const),
    );
    const catalogFingerprint = createProviderCatalogRefreshFingerprint({
      endpoints: [],
      probes: catalog.probes,
      ...(catalogFallback ? { catalogFallback } : {}),
      managedSources,
    });
    const currentAuthorizations = new Set<ProviderObservationAuthorizationFingerprintV1>();
    for (const probe of catalog.probes) {
      const managedSource = managedSourceByEndpointTemplateId.get(probe.endpointTemplateId);
      if (!managedSource) return null;
      const requestFingerprint = createProviderManagedProbeRequestFingerprintV1({
        ...managedSource,
        method: 'GET',
        path: probe.path,
        parser: probe.parser,
      });
      const authorization = resolveProviderProbeAuthorization({
        request: {
          deployment: 'managedLocal',
          connectionId,
          machineId: input.machineId,
          implementationIdentity: record.deployment.implementationIdentity,
          managedRuntime: record.deployment.managedRuntime,
          purposeBindings,
          endpointTemplateId: managedSource.endpointTemplateId,
          protocol: managedSource.protocol,
          sourceRegistryVersion,
          path: probe.path,
          parser: probe.parser,
          probeRequestFingerprint: requestFingerprint,
        },
        managedPurposeBindingSnapshot: purposeBindings,
        accountSettings: input.accountSettings,
        accountSettingsScopeKey: input.accountSettingsScopeKey,
        savedSecretResources: input.savedSecretResources,
        savedSecretMaterializer: input.savedSecretMaterializer,
        providerSettings: input.providerSettings,
        registry: input.registry,
        dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
        ...(input.localCandidateUrlsByConnectionId
          ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
          : {}),
      });
      if (!authorization.ok) return null;
      currentAuthorizations.add(authorization.observationAuthorizationFingerprint);
    }
    return selectProviderRuntimeCatalogSelectionObservation({
      runtimeState: await input.runtimeStateStore.read(),
      machineId: input.machineId,
      connectionId,
      catalogFingerprint,
      currentObservationAuthorizationFingerprints: currentAuthorizations,
      modelId: input.selection.ref.modelId,
      ...(input.additionalModelIds ? { additionalModelIds: input.additionalModelIds } : {}),
    });
  }

  // Account-scoped source projection owns probe facts even when this launch's
  // requester Home has no local observation. Keep adapter compatibility local.
  if (input.readModelProjection) return readProviderRuntimeCatalogSelectionProjection(input, record, input.machineId);
  if (!input.runtimeStateStore) return null;
  const requestFingerprints = catalog.probes.map((probe) => {
    const endpoint = record.endpoints.find((candidate) => candidate.endpointTemplateId === probe.endpointTemplateId);
    if (!endpoint) throw new TypeError('Provider catalog probe endpoint is absent from the resolved connection');
    return {
      probe,
      endpoint,
      fingerprint: createProviderProbeRequestFingerprintV1({
        method: 'GET',
        endpointUrl: endpoint.normalizedUrl,
        path: probe.path,
        parser: probe.parser,
        publicHeaders: endpoint.publicHeaders,
      }),
    };
  });
  const catalogFallback = record.source.kind === 'contribution'
    ? record.source.definition.discovery?.catalogFallback
    : undefined;
  const catalogFingerprint = createProviderCatalogRefreshFingerprint({
    endpoints: record.endpoints,
    probes: catalog.probes,
    ...(catalogFallback ? { catalogFallback } : {}),
  });
  const currentAuthorizations = new Set<ProviderObservationAuthorizationFingerprintV1>();
  for (const request of requestFingerprints) {
    const authorization = resolveProviderProbeAuthorization({
      request: {
        connectionId,
        machineId: input.machineId,
        endpointTemplateId: request.endpoint.endpointTemplateId,
        endpointUrl: request.endpoint.normalizedUrl,
        protocol: request.endpoint.protocol,
        path: request.probe.path,
        parser: request.probe.parser,
        probeRequestFingerprint: request.fingerprint,
      },
      accountSettings: input.accountSettings,
      accountSettingsScopeKey: input.accountSettingsScopeKey,
      savedSecretResources: input.savedSecretResources,
      savedSecretMaterializer: input.savedSecretMaterializer,
      providerSettings: input.providerSettings,
      registry: input.registry,
      dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
      ...(input.localCandidateUrlsByConnectionId
        ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
        : {}),
    });
    if (authorization.ok) currentAuthorizations.add(authorization.observationAuthorizationFingerprint);
  }
  if (currentAuthorizations.size === 0) return null;
  return selectProviderRuntimeCatalogSelectionObservation({
    runtimeState: await input.runtimeStateStore.read(),
    machineId: input.machineId,
    connectionId,
    catalogFingerprint,
    currentObservationAuthorizationFingerprints: currentAuthorizations,
    modelId: input.selection.ref.modelId,
    ...(input.additionalModelIds ? { additionalModelIds: input.additionalModelIds } : {}),
  });
}

export async function resolveProviderRuntimeCatalogObservation(
  input: ResolveProviderRuntimeCatalogModelInput,
): Promise<ProviderRuntimeCatalogModelObservation | null> {
  const selected = await resolveProviderRuntimeCatalogSelectionObservation(input);
  return selected?.model
    ? { model: selected.model, loadState: selected.loadState }
    : null;
}

export async function resolveProviderRuntimeCatalogModel(
  input: ResolveProviderRuntimeCatalogModelInput,
): Promise<ProviderModelDescriptorV1 | null> {
  return (await resolveProviderRuntimeCatalogObservation(input))?.model ?? null;
}
