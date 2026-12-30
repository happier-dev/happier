import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { readOwnRecordValue } from '@happier-dev/protocol/providers/ownRecordValue';
import { resolveProviderGrantV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import { resolveProviderManagedRuntimeFromContributionV1 } from '@happier-dev/protocol/providers/contributions';
import { providerEndpointPolicySecurityFactsV1 } from '@happier-dev/protocol/providers/contributions';
import { resolveEffectiveProviderEndpointV1 } from '@happier-dev/protocol/providers/connections/v1';
import { projectAvailableProviderContributionsV1, projectProviderCredentialBindingViewV1, projectProviderManagedConnectedAccountPurposeV1 as projectManagedConnectedAccountPurpose } from '@happier-dev/protocol/providers/connections/sourceFactsV1';
import { describeAccountProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { projectProviderConnectionTombstoneV1 } from '@happier-dev/protocol/providers/connections/tombstoneV1';
import type { ProviderErrorV1, ProviderRuntimeStateFileV1 } from '@happier-dev/protocol';
import type { DaemonProviderConnectionsDescribeRequestV1 } from '@happier-dev/protocol/rpc/providers';

import {
  getProviderContribution,
  resolveProviderContributionRegistryEntry,
} from '@/providers/registry/lookup';
import type { ProviderEndpointDnsEvidence } from '@/providers/registry/types';
import { readProviderModelNameCatalog } from '@/providers/registry/contributions';
import { parseProviderError, redactProviderSettingsDiagnostic } from './settings';
import type {
  LoadProviderConnectionDescribeProjection,
  ProviderConnectionDescription,
  ProviderConnectionRuntimeProjection,
  ProviderConnectionRuntimeSummary,
  ProviderConnectionServiceDeps,
  ProviderConnectionServiceResult,
  ProviderConnectionServiceSnapshot,
  ProviderConnectionView,
} from './types';
import {
  createProviderOperationLifetime,
  type ProviderOperationLifetime,
} from '@/providers/operationLifetime';
import type { ProviderConnectionRegistryProjection } from './types';
import type { ProviderLocalInstallationReadResult } from '@/providers/discovery/installations';
import { isRemoteProviderGatewayPlacement } from '@/providers/managed/gatewayPlacement';
import { errorForProviderResolution } from '@/providers/registry/resolutionError';
import { supportsTeamProviderConnectionDeployment } from '@/providers/broker/providerConnectionSource';

const EMPTY_RUNTIME_SUMMARY: ProviderConnectionRuntimeSummary = Object.freeze({
  health: 'not_checked', modelCount: null, checkedAt: null, endpoints: [],
});
const EMPTY_RUNTIME_PROJECTION = Object.freeze({
  summary: EMPTY_RUNTIME_SUMMARY,
  probeObservationIdentity: null,
});

async function readAdvisoryProjection<T>(read: () => Promise<readonly T[]>): Promise<readonly T[]> {
  try {
    return await read();
  } catch {
    return [];
  }
}

type ProviderConnectionDescriptionInput = Readonly<{
  machineId: string;
  connectionId?: string;
  authoringPreview?: DaemonProviderConnectionsDescribeRequestV1['authoringPreview'];
  registryProjection?: ProviderConnectionRegistryProjection;
  lifetime?: ProviderOperationLifetime;
  admitSavedSecrets?: boolean;
  loadDescribeProjection?: LoadProviderConnectionDescribeProjection;
  onConnection?: (view: ProviderConnectionView) => void;
}>;

type ProviderConnectionDiscoveryProjection = Omit<ProviderConnectionDescription, 'localInstallations' | 'localInstallationsStatus'> & Readonly<{
  installationRegistry: ProviderConnectionRegistryProjection['registry'] | null;
  lifetime: ProviderOperationLifetime;
}>;

export async function describeProviderConnections(
  deps: ProviderConnectionServiceDeps,
  input: ProviderConnectionDescriptionInput,
  admittedSnapshot?: ProviderConnectionServiceSnapshot,
): Promise<ProviderConnectionServiceResult<ProviderConnectionDescription>> {
  const projection = await readProviderConnectionDiscoveryProjection(deps, input, admittedSnapshot);
  if (projection.status === 'error') return projection;
  const { installationRegistry, lifetime, ...description } = projection;

  const localInstallationsReader = deps.localInstallations;
  let installationRead: ProviderLocalInstallationReadResult = {
    status: description.discoveryCandidatesTruncated || installationRegistry !== null ? 'incomplete' : 'complete', installations: [],
  };
  if (installationRegistry !== null && localInstallationsReader) {
    try {
      installationRead = await localInstallationsReader({
        machineId: input.machineId,
        registry: installationRegistry,
        candidates: description.discoveryCandidates,
        signal: lifetime.signal,
      });
    } catch {
      installationRead = { status: 'incomplete', installations: [] };
    }
  }
  const localInstallations = installationRead.installations.map((installation) => ({
    ...installation,
    managedStartAvailable: installation.managedStartAvailable
      && deps.startManagedProviderRuntime !== undefined,
  }));
  return {
    ...description,
    localInstallations,
    localInstallationsStatus: installationRead.status,
  };
}

export async function readProviderConnectionDiscoveryProjection(
  deps: ProviderConnectionServiceDeps,
  input: ProviderConnectionDescriptionInput,
  admittedSnapshot?: ProviderConnectionServiceSnapshot,
): Promise<ProviderConnectionServiceResult<ProviderConnectionDiscoveryProjection>> {
  if (!deps.featureGate.isEnabled('providers')) {
    return {
      status: 'error',
      error: createProviderErrorV1('provider_feature_disabled', {
        ...(input.connectionId ? { connectionId: input.connectionId } : {}), machineId: deps.machineId,
      }),
    };
  }
  if (input.machineId !== deps.machineId) {
    return {
      status: 'error',
      error: createProviderErrorV1('provider_not_enabled_on_machine', {
        ...(input.connectionId ? { connectionId: input.connectionId } : {}), machineId: input.machineId,
      }),
    };
  }

  // A standalone description is an admission boundary. Mutations pass their
  // already-started lifetime and registry projection so their final read never
  // restarts DNS or switches contribution generations.
  const lifetime = input.lifetime ?? createProviderOperationLifetime({});
  const admission = input.loadDescribeProjection
    ? { scoped: true as const, read: await input.loadDescribeProjection() }
    : { scoped: false as const, read: admittedSnapshot ?? await deps.loadSnapshot(input.registryProjection,
      input.admitSavedSecrets ? { ...(input.connectionId ? { connectionId: input.connectionId } : {}) } : undefined,
      lifetime.signal, 'settled') };
  const { providerSettings: settings, providerSettingsDiagnostics: diagnostics = [], registry } = admission.read;
  if (diagnostics.some((diagnostic) => diagnostic.path === 'providerSettingsV1')) {
    return { status: 'error', error: createProviderErrorV1('provider_settings_invalid', { machineId: input.machineId }) };
  }
  const connectionId = input.connectionId;
  const onConnection = connectionId === undefined && input.authoringPreview === undefined && !admission.scoped
    ? input.onConnection : undefined;
  const selected = connectionId !== undefined
    ? settings.connections.filter((connection) => connection.id === connectionId)
    : settings.connections;
  const deletedConnection = connectionId !== undefined
    ? projectProviderConnectionTombstoneV1(settings.connectionTombstones, connectionId)
    : undefined;
  if (input.authoringPreview === undefined && connectionId !== undefined && selected.length === 0 && !deletedConnection) {
    return { status: 'error', error: createProviderErrorV1('provider_connection_not_found', {
      machineId: input.machineId, connectionId,
    }) };
  }
  const accountDefinitions = [...registry.providersByContributionKey].map(([contributionKey, contribution]) => ({
    contributionKey, definition: contribution.definition, provenance: contribution.provenance,
  }));
  let modelNameCatalog: ReturnType<typeof readProviderModelNameCatalog> | undefined;
  const readModelNameCatalog = () => modelNameCatalog ??= readProviderModelNameCatalog(registry);
  // One point-in-time description reads and indexes machine-wide runtime state once,
  // giving each connection only its own rows instead of rescanning the full file N times.
  let runtimeStateForConnectionPromise: Promise<(targetConnectionId: string) => ProviderRuntimeStateFileV1> | undefined;
  const readRuntimeStateForConnection = (targetConnectionId: string) => (read: () => Promise<ProviderRuntimeStateFileV1>) => (
    runtimeStateForConnectionPromise ??= read().then((state) => {
      const endpointHealthByConnectionId = new Map<string, ProviderRuntimeStateFileV1['endpointHealth'][number][]>();
      const catalogsByConnectionId = new Map<string, ProviderRuntimeStateFileV1['catalogs'][number][]>();
      const modelLoadStatesByConnectionId = new Map<string, ProviderRuntimeStateFileV1['modelLoadStates'][number][]>();
      const append = <T>(index: Map<string, T[]>, id: string, value: T) => {
        const rows = index.get(id);
        if (rows) rows.push(value);
        else index.set(id, [value]);
      };
      for (const row of state.endpointHealth) append(endpointHealthByConnectionId, row.key.connectionId, row);
      for (const row of state.catalogs) append(catalogsByConnectionId, row.key.connectionId, row);
      for (const row of state.modelLoadStates) append(modelLoadStatesByConnectionId, row.key.connectionId, row);
      return (id: string): ProviderRuntimeStateFileV1 => ({
        ...state,
        endpointHealth: endpointHealthByConnectionId.get(id) ?? [],
        catalogs: catalogsByConnectionId.get(id) ?? [],
        modelLoadStates: modelLoadStatesByConnectionId.get(id) ?? [],
      });
    })
  ).then((selectForConnection) => selectForConnection(targetConnectionId));
  // Compatibility is advisory presentation data. A broken plugin runtime must
  // not block Provider connection reads or mutations; resolution and
  // authorization below remain independently fail-closed.
  let compatibilityProjection: ReturnType<NonNullable<typeof deps.acquireCompatibilityProjection>> = null;
  try {
    compatibilityProjection = deps.acquireCompatibilityProjection?.() ?? null;
  } catch {
    compatibilityProjection = null;
  }
  let views: ProviderConnectionView[];
  try {
    const projectConnection = async (
      connection: (typeof selected)[number],
      dnsEvidence: ProviderEndpointDnsEvidence,
    ): Promise<ProviderConnectionView> => {
      const contribution = connection.source.kind === 'contribution'
        ? getProviderContribution(registry, connection.source.contributionKey)
        : null;
      const providerName = connection.source.kind === 'custom'
        ? connection.source.template.name
        : contribution?.definition.name ?? connection.displayName;
      const credentialDefinition = connection.source.kind === 'custom'
        ? connection.source.template.credential
        : contribution?.definition.credential;
      const catalogDefinition = connection.source.kind === 'custom'
        ? connection.source.template.catalog
        : contribution?.definition.catalog;
      const managedRuntimeDeclaration = contribution?.definition.managedRuntime
        ? resolveProviderManagedRuntimeFromContributionV1({
            implementationIdentity: contribution.identity,
            definition: { ...contribution.definition, managedRuntime: contribution.definition.managedRuntime },
            connectedAccountDeclarations: contribution.connectedAccountDeclarations,
          })
        : null;
      const managedLocalOption =
        managedRuntimeDeclaration
          ? {
              targetMachineId: input.machineId,
              connectedAccountPurposes:
                managedRuntimeDeclaration.connectedAccounts.map(
                  projectManagedConnectedAccountPurpose,
                ),
              ...(managedRuntimeDeclaration.connectedAccountPurposeBindingPolicy === undefined
                ? {}
                : {
                    connectedAccountPurposeBindingPolicy:
                      managedRuntimeDeclaration.connectedAccountPurposeBindingPolicy,
                  }),
            }
          : null;
      const probeCapability: ProviderConnectionView['probeCapability'] = catalogDefinition
        && 'probes' in catalogDefinition && catalogDefinition.probes.length > 0
        ? 'catalog'
        : connection.source.kind === 'contribution' && contribution?.definition.discovery
          ? 'availability'
          : 'none';
      const credentialBindings = readOwnRecordValue(settings.secretBindingsByConnectionId, connection.id);
      const endpointTemplates = connection.source.kind === 'custom'
        ? connection.source.template.endpointTemplates
        : contribution?.definition.endpointTemplates ?? [];
      const endpointHierarchy = (template: (typeof endpointTemplates)[number]) => {
        const { ready: _ready, reason: _reason, ...effective } = resolveEffectiveProviderEndpointV1({ connection, template, machineId: input.machineId });
        return { ...effective, ...providerEndpointPolicySecurityFactsV1(template),
          ...(template.publicHeaderHints ? { publicHeaderHints: template.publicHeaderHints } : {}) };
      };
      const resolution = deps.resolveConnection({
        providerSettings: settings,
        connectionId: connection.id,
        machineId: input.machineId,
        registry,
        dnsEvidence,
        ...(admission.scoped ? { requiresMachineGrant: 'without_account_sign_in' as const, additionalEndpointTemplateIds: admission.read.additionalEndpointTemplateIdsByConnectionId.get(connection.id) } : {}),
      });
      const resolved = resolution.status === 'resolved' ? resolution : null;
      const accountView = describeAccountProviderConnectionV1(settings, connection, accountDefinitions);
      const machineGrant = settings.machineGrants.find((grant) =>
        grant.connectionId === connection.id && grant.machineId === input.machineId);
      const machineGrantResolution = resolved
        ? resolveProviderGrantV1(settings, {
            scope: 'machine',
            connectionId: connection.id,
            machineId: input.machineId,
            connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
            endpointSetFingerprint: resolved.record.endpointSetFingerprint,
            ...(resolved.record.legacyGrantFingerprints ? { legacyGrantFingerprints: resolved.record.legacyGrantFingerprints } : {}),
          })
        : null;
      const effectiveGrantResolution = resolved
        ? resolveProviderGrantV1(settings, {
            scope: resolved.record.scope,
            connectionId: connection.id,
            machineId: input.machineId,
            connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
            endpointSetFingerprint: resolved.record.endpointSetFingerprint,
            ...(resolved.record.accountGrantCoversMachine ? { accountGrantCoversMachine: true } : {}),
            ...(resolved.record.legacyGrantFingerprints ? { legacyGrantFingerprints: resolved.record.legacyGrantFingerprints } : {}),
          })
        : null;
      // Saved Account enablement is syntax-derived at the Account owner. DNS
      // readiness cannot revoke it; runtime admission still uses resolution.
      const accountState = accountView.grants.accountState;
      const machineState = machineGrantResolution?.state ?? (machineGrant ? 'stale' as const : 'absent' as const);
      const effectiveState = effectiveGrantResolution?.state
        ?? (resolution.status === 'endpoint_unresolved'
          && (readOwnRecordValue(connection.endpointOverridesByMachineId, input.machineId)?.length ?? 0) === 0
          ? accountState : 'absent' as const);
      let runtimeProjection: ProviderConnectionRuntimeProjection = EMPTY_RUNTIME_PROJECTION;
      let runtimeError: ProviderErrorV1 | null = null;
      if (!admission.scoped && resolved && resolved.record.authorization.authorized) {
        const snapshot = admission.read;
        try {
          runtimeProjection = await deps.runtimeSummary({
            connectionId: connection.id,
            machineId: input.machineId,
            accountSettings: snapshot.accountSettings,
            accountSettingsScopeKey: snapshot.accountSettingsScopeKey,
            providerSettings: settings,
            savedSecretResources: snapshot.savedSecretResources,
            savedSecretMaterializer: snapshot.savedSecretMaterializer,
            registry,
            dnsEvidence,
            resolution: resolved,
            readRuntimeState: readRuntimeStateForConnection(connection.id),
            modelNameCatalog: readModelNameCatalog(),
            refreshOnDetailOpen: Boolean(input.connectionId && input.admitSavedSecrets),
            lifetime,
          });
        } catch (error) {
          runtimeError = parseProviderError(error);
          if (!runtimeError) throw error;
          runtimeProjection = {
            ...EMPTY_RUNTIME_PROJECTION,
            summary: { ...EMPTY_RUNTIME_SUMMARY, health: 'needs_attention' },
          };
        }
      }
      const gatewayRuntime = connection.deployment.kind === 'managedLocal'
        && managedRuntimeDeclaration && managedRuntimeDeclaration.connectedAccounts.length > 0
        ? admission.scoped || isRemoteProviderGatewayPlacement(connection.gatewayPlacement, input.machineId)
          ? { status: 'not_checked' as const, reachability: 'not_checked' as const }
          : await deps.readSharedGatewayRuntime?.({ connectionId: connection.id, machineId: input.machineId })
            ?? { status: 'not_checked' as const, reachability: 'not_checked' as const }
        : null;
      const compatibility = resolved && compatibilityProjection
        ? [...compatibilityProjection.project(resolved.record, settings)]
        : [];
      const resolvedManagedDeployment = resolved?.record.deployment.kind === 'managedLocal'
        ? resolved.record.deployment
        : null;
      const deployment: ProviderConnectionView['deployment'] = connection.deployment.kind === 'managedLocal'
        ? {
            kind: 'managedLocal',
            targetMachineId: input.machineId,
            effects: resolvedManagedDeployment
              ? {
                  implementationIdentity: resolvedManagedDeployment.implementationIdentity,
                  protocols: resolvedManagedDeployment.managedRuntime.endpointTemplateIds.map(
                    (endpointTemplateId) => {
                      const endpointTemplate = endpointTemplates.find(
                        (candidate) => candidate.id === endpointTemplateId,
                      );
                      if (!endpointTemplate) {
                        throw new Error(
                          `Resolved managed Provider endpoint template is unavailable: ${endpointTemplateId}`,
                        );
                      }
                      return endpointTemplate.protocol;
                    },
                  ),
                  connectedAccountPurposes:
                    resolvedManagedDeployment.managedRuntime.connectedAccounts.flatMap((declaration) => {
                      const binding = resolvedManagedDeployment.purposeBindingIntents.bindings.find((candidate) =>
                        candidate.purpose.consumer.pluginId
                          === resolvedManagedDeployment.implementationIdentity.pluginId
                        && candidate.purpose.consumer.localId
                          === resolvedManagedDeployment.implementationIdentity.localId
                        && candidate.purpose.purpose === declaration.purpose);
                      return binding
                        ? [{
                            ...projectManagedConnectedAccountPurpose(declaration),
                            target: binding.target,
                          }]
                        : [];
                    }),
                  ...(resolvedManagedDeployment.managedRuntime.connectedAccountPurposeBindingPolicy === undefined
                    ? {}
                    : {
                        connectedAccountPurposeBindingPolicy:
                          resolvedManagedDeployment.managedRuntime.connectedAccountPurposeBindingPolicy,
                      }),
                }
              : null,
          }
        : { kind: 'external' };
      const endpoints: ProviderConnectionView['endpoints'] =
        connection.deployment.kind === 'external' ? endpointTemplates.map(template => {
          const hierarchy = endpointHierarchy(template);
          const endpoint = resolved?.record.endpoints.find(value => value.endpointTemplateId === template.id);
          return { endpointTemplateId: template.id, protocol: template.protocol, ...hierarchy,
            baseUrl: endpoint?.normalizedUrl ?? hierarchy.baseUrl };
        }) : [];
      return {
        connectionId: connection.id,
        contributionKey: connection.source.kind === 'contribution' ? connection.source.contributionKey : null,
        provenance: connection.source.kind === 'custom'
          ? 'custom' as const
          : contribution?.provenance ?? 'first_party' as const,
        displayName: connection.displayName,
        providerName,
        icon: connection.source.kind === 'contribution' ? contribution?.definition.icon ?? null : null,
        ...(connection.source.kind === 'contribution' && contribution?.definition.websiteUrl
          ? { websiteUrl: contribution.definition.websiteUrl }
          : {}),
        role: connection.role,
        displayNameMode: connection.displayNameMode,
        sourceStatus: resolution.status === 'source_unavailable' ? 'unavailable' : 'available',
        probeCapability,
        manualModelPolicy: catalogDefinition?.manualModelPolicy ?? 'catalog-only',
        compatibility,
        grants: {
          accountEnabled: accountState === 'valid',
          enabledMachineIds: machineState === 'valid' ? [input.machineId] : [],
          accountState,
          machineState,
          effectiveState,
        },
        credential: connection.deployment.kind === 'external' && credentialDefinition
          ? projectProviderCredentialBindingViewV1(credentialDefinition, credentialBindings)
          : null,
        teamCredentialSourceOffer: resolved && supportsTeamProviderConnectionDeployment(resolved.record.deployment) && credentialDefinition
          ? {
              connectionId: connection.id,
              connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
              credentialSlotId: credentialDefinition.slotId,
              label: connection.displayName,
            }
          : null,
        deployment,
        ...(connection.gatewayPlacement !== undefined
          ? { gatewayPlacement: connection.gatewayPlacement }
          : {}),
        ...(connection.roleModels !== undefined
          ? { roleModels: connection.roleModels }
          : {}),
        managedLocalOption,
        endpoints,
        scope: resolved?.record.scope ?? null,
        authorized: resolved?.record.authorization.authorized === true && runtimeError === null,
        authorizationError: runtimeError ?? (resolved?.record.authorization.authorized === true
          ? null
          : errorForProviderResolution(resolution, input.machineId)),
        revision: connection.revision,
        probeObservationIdentity: runtimeProjection.probeObservationIdentity,
        runtime: gatewayRuntime ? { ...runtimeProjection.summary, gateway: gatewayRuntime } : runtimeProjection.summary,
      };
    };
    const selectedById = new Map<string, (typeof selected)[number]>(selected.map(connection => [connection.id, connection]));
    const pendingViews = new Map<string, Promise<ProviderConnectionView>>();
    await deps.collectDnsEvidenceForConnections({
      providerSettings: settings,
      connectionIds: [...selectedById.keys()],
      machineId: input.machineId,
      registry,
      lifetime,
      onConnectionResolved: (connectionId, { evidence, error }) => {
        if (error) throw error;
        const pending = projectConnection(selectedById.get(connectionId)!, evidence).then(view => {
          if (!lifetime.signal?.aborted) onConnection?.(view);
          return view;
        });
        // Another connection can still be resolving DNS when this view rejects.
        void pending.catch(() => {});
        pendingViews.set(connectionId, pending);
      },
    });
    views = await Promise.all(selected.map(connection => pendingViews.get(connection.id)!));
  } finally {
    const projection = compatibilityProjection;
    compatibilityProjection = null;
    await projection?.release();
  }

  const available = admission.scoped ? [] : projectAvailableProviderContributionsV1({
    connections: settings.connections, definitions: accountDefinitions,
  });
  const selectedSource = !admission.scoped && input.connectionId ? selected[0]?.source : undefined;
  const selectedDiscovery = selectedSource?.kind === 'contribution'
    ? resolveProviderContributionRegistryEntry(registry, selectedSource.contributionKey)
    : null;
  const discoveryRegistry = admission.scoped ? null : !input.connectionId ? registry
    : selectedDiscovery?.contribution.definition.discovery
      ? { ...registry, providersByContributionKey: new Map([[selectedDiscovery.contributionKey, selectedDiscovery.contribution]]) }
      : null;
  const discoveryEnabled = discoveryRegistry !== null && deps.featureGate.isEnabled('providers.localDiscovery');
  const discoveryCandidatesReader = deps.discoveryCandidates;
  const discoveryCandidates = discoveryEnabled && discoveryCandidatesReader
    ? await readAdvisoryProjection(() => discoveryCandidatesReader({
        machineId: input.machineId,
        registry: discoveryRegistry,
        connections: views,
      }))
    : [];
  return {
    status: 'success', connections: views, available,
    discoveryCandidates: [...discoveryCandidates],
    discoveryCandidatesTruncated: admission.scoped,
    installationRegistry: discoveryEnabled ? discoveryRegistry : null,
    lifetime,
    diagnostics: diagnostics.map(redactProviderSettingsDiagnostic),
    diagnosticsTruncated: false,
    availableTruncated: admission.scoped,
    ...(deletedConnection !== undefined ? { deletedConnection } : {}),
  };
}
