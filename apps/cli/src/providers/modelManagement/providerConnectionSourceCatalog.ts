import type { DaemonProviderModelProjectionRequestV1, DaemonProviderModelProjectionResponseV1 } from '@happier-dev/protocol/rpc/providers';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { ProviderModelBindingSourceV1Schema, projectProviderModelSourceStateV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import { matchesTeamCredentialProviderApplicationV1, type TeamCredentialProviderApplicationQueryV1,
  type TeamCredentialProviderApplicationV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ProviderContributionRegistryView } from '@/providers/registry';
import { collectProviderConnectionDnsEvidence } from '@/providers/registry/dnsEvidence';
import { projectProviderModelLoadCapability, resolveProviderSourceFacts } from '@/providers/registry/sourceFacts';
import { readProviderModelNameCatalog } from '@/providers/registry/contributions';
import { readProviderSettingsForCli } from '@/providers/settings/read';
import { readProviderConnectionCatalogPresentation, projectProviderCatalogForPicker } from '@/providers/catalog';
import { awaitWithinProviderOperation, type ProviderOperationLifetime } from '@/providers/operationLifetime';
import { projectProviderCatalogContextRuntimeState, readProviderCatalogObserved, type RuntimeProviderServices, type RuntimeProviderOperationScope } from '@/providers/probe/runtimeServices';
import { projectProviderBrokerApplication } from '@/providers/broker/applicationProjection';
import { projectProviderConnectionBrokerApplication } from '@/providers/broker/providerConnectionBrokerApplication';
import { selectProviderConnectionDirectEndpoints, supportsTeamProviderConnectionDeployment } from '@/providers/broker/providerConnectionSource';
import type { ProviderBrokerSourceApplicationBindingV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { createProviderSourceCatalogRevision, projectCurrentProviderSourceModelCatalogs, type ProviderSourceModelCatalog } from './sourceCatalog';
import { readCurrentManagedSourceModelCatalogs } from './catalog';
import { projectProviderCatalogGatewaySlots, type ProjectedProviderCatalogPresentationRow } from '@/providers/catalog/assemble';

type SourceInput = Readonly<{
  machineId: string;
  source: NonNullable<DaemonProviderModelProjectionRequestV1['providerConnection']>;
  snapshot: ActiveAccountSettingsSnapshot;
  registry: ProviderContributionRegistryView;
  runtime: Pick<RuntimeProviderServices, 'resolveCatalogContext' | 'resolvePresentationCatalogContext' | 'scheduleDemandRefresh' | 'probeInfrastructure' | 'runtimeStore'>;
  /** Re-reads the ambient Account snapshot after the operation admitted its Saved Secret. */
  readAdmittedSnapshot?: () => Promise<ActiveAccountSettingsSnapshot | null>;
  lifetime: ProviderOperationLifetime;
  resolveAddresses?: (hostname: string) => Promise<readonly string[]>;
  refreshPolicy?: 'current_only';
  forceRefresh?: boolean;
  accountScope?: Pick<RuntimeProviderOperationScope, 'getAccountSettingsSnapshot' | 'resolveManagedPurposeBindingIntent'
    | 'isAccountCurrent' | 'savedSecretOperationContext' | 'managedRuntimeAccount' | 'resolveContributedCatalogParsers'>;
}>;

/** The incumbent resolver and catalog merge own grants, DNS, observations and
 * source membership. Source observation has no Agent input. */
export async function readProviderConnectionSourceCatalog(input: SourceInput) {
  const identity = { machineId: input.machineId, connectionId: input.source.connectionId };
  let snapshot = input.snapshot;
  let settingsRead = readProviderSettingsForCli(snapshot);
  const evidence = await collectProviderConnectionDnsEvidence({ ...identity, providerSettings: settingsRead.settings,
    registry: input.registry, resolveAddresses: input.resolveAddresses,
    admitResolution: input.runtime.probeInfrastructure.scheduler.runDns, lifetime: input.lifetime });
  const scopeFor = (basis: ActiveAccountSettingsSnapshot): RuntimeProviderOperationScope => ({ ...input.accountScope,
    registry: input.registry, lifetime: input.lifetime,
    dnsEvidenceByConnectionId: new Map([[identity.connectionId, evidence]]),
    ...(basis.scopeKey ? { accountSettingsBasis: { scopeKey: basis.scopeKey,
      settingsVersion: basis.settingsVersion, providerConnectionsCatalog: basis.providerConnectionsCatalog,
      accountSettings: basis.settings, settingsRead } } : {}),
  });
  const presentContext = async () => awaitWithinProviderOperation(input.runtime.resolvePresentationCatalogContext({ ...identity,
    expectedConnectionSecurityFingerprint: input.source.expectedConnectionSecurityFingerprint },
    await input.runtime.runtimeStore.read(), scopeFor(snapshot), { snapshot, settingsRead,
      resolveManagedPurposeBindingIntent: input.accountScope?.resolveManagedPurposeBindingIntent,
      modelNameCatalog: readProviderModelNameCatalog(input.registry) }), input.lifetime);
  let context = await presentContext();
  // Presentation reads the captured catalog and never admits. An ambient source read
  // admits its credential here, as a binding does, when an overlapping refresh left it withdrawn.
  if (context.status === 'error' && context.error.savedSecretReason !== undefined
    && input.readAdmittedSnapshot && !input.accountScope?.savedSecretOperationContext) {
    const admission = await awaitWithinProviderOperation(input.runtime.resolveCatalogContext(identity, undefined, scopeFor(snapshot)), input.lifetime);
    if (admission.status === 'error') return admission;
    const admitted = await input.readAdmittedSnapshot();
    if (!admitted || admitted.scopeKey !== snapshot.scopeKey) {
      return { status: 'error' as const, error: createProviderErrorV1('provider_authorization_changed', identity) };
    }
    snapshot = admitted;
    settingsRead = readProviderSettingsForCli(snapshot);
    context = await presentContext();
  }
  if (context.status === 'error') return context;
  const scope = scopeFor(snapshot);
  const sourceFingerprints = context.sourceFingerprints!;
  if (!context.connection.authorization.authorized) {
    return { status: 'success' as const, context, sourceFingerprints, presentation: { rows: [], staleRows: [] } };
  }
  const present = () => {
    if (context.status !== 'success') throw new TypeError('Expected admitted source');
    return readProviderConnectionCatalogPresentation({ connection: context.connection, providerSettings: context.providerSettings,
      runtimeState: context.runtimeState, catalogRuntimeKey: context.catalogRuntimeKey, modelNameCatalog: context.modelNameCatalog });
  };
  let presentation = present();
  const cold = presentation.rows.length === 0 && (context.catalogRuntimeRecord?.state.snapshot ?? null) === null;
  if (input.refreshPolicy !== 'current_only' && (input.forceRefresh || cold)) {
    const error = await awaitWithinProviderOperation(input.runtime.scheduleDemandRefresh(identity,
      input.forceRefresh ? 'manual_refresh' : 'picker_open', scope), input.lifetime);
    if (error) return { status: 'error' as const, error };
    context = projectProviderCatalogContextRuntimeState(context, await input.runtime.runtimeStore.read());
    presentation = present();
  }
  return { status: 'success' as const, context, sourceFingerprints, presentation };
}

export const CUSTOM_TEAM_PROVIDER_LABEL = 'Custom provider';

/** Binds source declarations to an application label, never to an Agent
 * compatibility decision. The same result feeds catalog reads and acquisition. */
export function projectProviderConnectionSourceCatalog(input: Readonly<{
  observation: Extract<Awaited<ReturnType<typeof readProviderConnectionSourceCatalog>>, { status: 'success' }>;
  registry: ProviderContributionRegistryView;
  request: DaemonProviderModelProjectionRequestV1;
  delivery: 'direct' | 'brokered' | 'vendor-native';
  localModelManagementEnabled: boolean;
}>): DaemonProviderModelProjectionResponseV1 {
  const { context } = input.observation;
  const record = context.connection;
  const facts = resolveProviderSourceFacts(record);
  const modelLoad = projectProviderModelLoadCapability(record, input.localModelManagementEnabled);
  const groupBase = { connectionId: record.connectionId,
    providerName: record.source.kind === 'custom' ? CUSTOM_TEAM_PROVIDER_LABEL : record.source.definition.name,
    connectionName: record.source.kind === 'custom' ? CUSTOM_TEAM_PROVIDER_LABEL : record.displayName,
    connectionRole: record.connection.role, connectionDisplayNameMode: record.connection.displayNameMode,
    connectionRevision: record.connection.revision,
    modelLoadAction: modelLoad.action,
    modelLoadPreflightPolicy: modelLoad.preflightPolicy,
    manualModelPolicy: facts.catalog.manualModelPolicy, supportsFreeformModelIds: false, suppressedConnectedServiceIds: [] };
  if (!record.authorization.authorized) {
    return DaemonProviderModelProjectionResponseV1Schema.parse({ status: 'success', agentTargetKey: input.request.agentTargetKey,
      groups: [{ ...groupBase, authorization: { authorized: false,
        error: createProviderErrorV1(record.authorization.errorCode, { machineId: input.request.machineId, connectionId: record.connectionId }) }, rows: [] }] });
  }
  const catalogs = projectProviderConnectionSourceModels({ ...input,
    agentTargetKey: input.request.agentTargetKey, application: input.request.application,
    includeDirectMaterialization: input.request.includeDirectMaterialization });
  const managedSourceModelCatalogs = readCurrentManagedSourceModelCatalogs(context.catalogRuntimeRecord);
  const catalogObserved = readProviderCatalogObserved(context);
  // The Home may ask once for an Agent and name no application; no application at all is the same answer.
  if (catalogs.length === 0) {
    return { status: 'error', error: createProviderErrorV1('provider_incompatible_with_agent') };
  }
  return DaemonProviderModelProjectionResponseV1Schema.parse({ status: 'success', agentTargetKey: input.request.agentTargetKey,
    groups: catalogs.map(catalog => {
      const bind = (row: (typeof catalog.rows)[number]) => ({
        ref: { agentTargetKey: input.request.agentTargetKey, providerConnectionId: record.connectionId, modelId: row.descriptor.id },
        descriptor: row.descriptor, sources: row.sources, confidence: row.confidence,
        ...(row.gatewaySlots ? { gatewaySlots: row.gatewaySlots } : {}),
        presentation: { compatibility: row.compatibility, endpointHealth: null, catalog: row.catalog, loadState: row.loadState },
      });
      const visible = projectProviderCatalogForPicker({ catalogs: [{ ...groupBase,
        agentTargetKey: input.request.agentTargetKey, authorization: { authorized: true },
        sourceKind: record.source.kind === 'custom' ? 'custom' : record.source.definition.kind,
        rows: catalog.rows.filter(row => !row.catalog.stale).map(bind), staleRows: catalog.rows.filter(row => row.catalog.stale).map(bind),
      }], mode: 'management', modelVisibilityByRef: {}, currentSelection: input.request.currentSelection,
        favoriteSelections: input.request.favoriteSelections }).groups.flatMap(group => group.rows);
      const sourceRows = new Map(catalog.rows.map(row => [row.descriptor.id, row]));
      return { ...groupBase,
      sourceAuthority: {
        connectionSecurityFingerprint: input.observation.sourceFingerprints.connectionSecurityFingerprint,
        ...(record.source.kind === 'contribution' ? { provider: { identity: { pluginId: record.source.pluginId,
          localId: record.source.definition.id }, definitionRevision: 1 } } : {}),
      },
      sourceRevision: catalog.sourceRevision, authorization: { authorized: true },
      ...(catalogObserved === undefined ? {} : { catalogObserved }),
      ...(managedSourceModelCatalogs === undefined ? {} : { managedSourceModelCatalogs }),
      rows: visible.map(row => ({ ...sourceRows.get(row.descriptor.id)!, ref: row.ref })),
    }; }), currentSelectionRecovery: null });
}

/** The one source model set, shared by worker projection and external routing. */
function projectProviderConnectionSourceModels(input: Readonly<{
  observation: Extract<Awaited<ReturnType<typeof readProviderConnectionSourceCatalog>>, { status: 'success' }>;
  registry: ProviderContributionRegistryView;
  delivery: 'direct' | 'brokered' | 'vendor-native';
  agentTargetKey?: string;
  application?: ProviderBrokerSourceApplicationBindingV1 | TeamCredentialProviderApplicationQueryV1;
  includeDirectMaterialization?: true;
}>): readonly ProviderSourceModelCatalog<ProviderBrokerSourceApplicationBindingV1 | TeamCredentialProviderApplicationV1>[] {
  const { context, presentation } = input.observation;
  const record = context.connection;
  if (!record.authorization.authorized) return [];
  const publishDirect = input.delivery === 'direct' && supportsTeamProviderConnectionDeployment(record.deployment);
  const facts = resolveProviderSourceFacts(record);
  const routes = publishDirect
    ? selectProviderConnectionDirectEndpoints(record).map(direct => ({ protocol: direct.endpoint.protocol, direct }))
    : [...new Set(facts.endpointTemplates.map(endpoint => endpoint.protocol))].map(protocol => ({ protocol, direct: undefined }));
  return routes.flatMap(({ protocol, direct }) => {
    if (input.application && input.application.protocol !== protocol) return [];
    const endpoint = facts.endpointTemplates.find(endpoint => endpoint.protocol === protocol
      && (!direct || endpoint.id === direct.endpoint.endpointTemplateId));
    if (!endpoint) return [];
    const query = input.application;
    const brokerApplication = query && 'implementationIdentity' in query ? query : undefined;
    const application = direct && record.source.kind === 'custom' && input.agentTargetKey
      ? projectCustomDirectProviderApplication(input.agentTargetKey, endpoint)
      : input.delivery === 'brokered'
        ? projectProviderConnectionBrokerApplication({ registry: input.registry, agentTargetKey: input.agentTargetKey,
          protocol, expectedApplication: brokerApplication })
        : projectProviderBrokerApplication({ connection: record, agentTargetKey: input.agentTargetKey,
          protocol, expectedApplication: brokerApplication, endpointTemplateId: direct?.endpoint.endpointTemplateId });
    if (!application || (query && !matchesTeamCredentialProviderApplicationV1(query, application))) return [];
    const sourceFacts = ProviderModelBindingSourceV1Schema.parse({ endpoint: { id: endpoint.id, protocol, capabilities: endpoint.capabilities,
      ...(endpoint.modelIdPattern !== undefined ? { modelIdPattern: endpoint.modelIdPattern } : {}) },
      ...(facts.credential ? { credential: facts.credential } : {}),
      compatibilityOverrides: facts.compatibilityOverrides,
    });
    const transports = facts.credential?.transports.filter(transport => transport.protocols.includes(protocol) && transport.uses.includes('runtime')) ?? [];
    const transport = direct?.credential.transport ?? (transports.length === 1 ? transports[0] : undefined);
    const directEndpoint = direct?.endpoint ?? (record.deployment.kind !== 'managedLocal'
      ? record.endpoints.find(candidate => candidate.endpointTemplateId === endpoint.id) : null);
    return [projectProviderSourceCatalogApplication({
      application, presentation, sourceFacts,
      gatewaySlots: row => projectProviderCatalogGatewaySlots(record, row),
      directMaterialization: 'implementationIdentity' in application && input.includeDirectMaterialization && directEndpoint && transport ? {
        endpoint: { endpointTemplateId: directEndpoint.endpointTemplateId, normalizedUrl: directEndpoint.normalizedUrl,
          protocol: directEndpoint.protocol, publicHeaders: directEndpoint.publicHeaders },
        credentialTransport: transport,
      } : undefined,
      connectionSecurityFingerprint: input.observation.sourceFingerprints.connectionSecurityFingerprint,
      endpointSetFingerprint: record.endpointSetFingerprint,
      activationOccurrenceId: record.source.kind === 'contribution'
        ? input.registry.providerActivationOccurrenceIdsByPluginId?.get(record.source.pluginId) ?? 'no-provider-activation-occurrence'
        : 'custom-provider',
    })];
  });
}

export function projectCustomDirectProviderApplication(
  agentTargetKey: string,
  endpoint: Readonly<{ id: string; protocol: TeamCredentialProviderApplicationV1['protocol'] }>,
): Extract<TeamCredentialProviderApplicationV1, { kind: 'custom_direct' }> {
  return { kind: 'custom_direct', agentTargetKey, endpointTemplateId: endpoint.id, protocol: endpoint.protocol };
}

/** Bind an observed Provider catalog to one application and its effective endpoint. */
export function projectProviderSourceCatalogApplication<Application extends ProviderBrokerSourceApplicationBindingV1 | TeamCredentialProviderApplicationV1>(input: Readonly<{
  application: Application;
  presentation: Readonly<{ rows: readonly ProjectedProviderCatalogPresentationRow[]; staleRows: readonly ProjectedProviderCatalogPresentationRow[] }>;
  sourceFacts: ReturnType<typeof ProviderModelBindingSourceV1Schema.parse>;
  directMaterialization?: ProviderSourceModelCatalog['rows'][number]['directMaterialization'];
  gatewaySlots?: (row: ProjectedProviderCatalogPresentationRow['row']) => ProviderSourceModelCatalog['rows'][number]['gatewaySlots'];
}> & Omit<Parameters<typeof createProviderSourceCatalogRevision>[0], 'rows'>): ProviderSourceModelCatalog<Application> {
  const { application, presentation, sourceFacts, directMaterialization } = input;
  const rows: ProviderSourceModelCatalog<Application>['rows'] = [...presentation.rows, ...presentation.staleRows].map(row => ({
    descriptor: row.row.descriptor, sources: row.row.sources, confidence: row.row.confidence, application,
    ...(input.gatewaySlots ? { gatewaySlots: input.gatewaySlots(row.row) } : {}),
    sourceFacts: { ...sourceFacts, endpoint: { ...sourceFacts.endpoint, id: application.endpointTemplateId } },
    compatibility: projectProviderModelSourceStateV1(sourceFacts, row.row.descriptor),
    endpointHealth: 'not_checked', catalog: row.catalog, loadState: row.loadState, visibility: 'visible',
    ...(directMaterialization ? { directMaterialization } : {}),
  }));
  return { application, rows, sourceRevision: createProviderSourceCatalogRevision({
    connectionSecurityFingerprint: input.connectionSecurityFingerprint,
    endpointSetFingerprint: input.endpointSetFingerprint,
    activationOccurrenceId: input.activationOccurrenceId,
    rows: rows.map(row => ({ descriptor: row.descriptor, catalog: row.catalog,
      compatibilityFingerprint: row.compatibility.compatibilityFingerprint, selectedProtocol: application.protocol })),
  }) };
}

/** The catalog used for both broker source readiness and exact model membership. */
export function projectCurrentProviderConnectionBrokerCatalogs(input: Pick<
  Parameters<typeof projectProviderConnectionSourceModels>[0], 'observation' | 'registry'
> & Readonly<{ application?: ProviderBrokerSourceApplicationBindingV1 }>) {
  const catalogs = projectProviderConnectionSourceModels({
    ...input, delivery: 'brokered', agentTargetKey: input.application?.agentTargetKey, includeDirectMaterialization: true,
  });
  return projectCurrentProviderSourceModelCatalogs(catalogs.filter((catalog): catalog is ProviderSourceModelCatalog =>
    'implementationIdentity' in catalog.application));
}
