import type { ConnectedAccountSessionModelRefV2, SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { join } from 'node:path';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createProviderErrorV1, providerBindingIncompatibilityCodeV1, ProviderErrorV1Schema, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { projectActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/metadataOverridesV1';
import { resolveProviderBindingCompatibilityFromSourceFactsV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import type { ConnectedServiceBindingsV2, PluginExecutionScopeV1, SessionEnvOverlayV1 } from '@happier-dev/protocol';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { qualifiedPurposeKey, type QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import type { AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import { scopeConnectedAccountPurposeBindingLease, type ConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { ConnectedAccountRequestAuthError, type ConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { openConnectedAccountProviderTransport } from '@/providers/broker/connectedAccountTransport';
import type { ProviderConnectionHttpTransport } from '@/providers/broker/providerConnectionHttpTransport';
import { bindBackgroundTaskGeneration, bindManagedBackgroundTaskBrokerRequest, type GenerateBackgroundTaskText } from '@/providers/broker/backgroundTaskRequest';
import { readProviderBrokerGenerationRouteV1 } from '@/providers/broker/requestPolicyV1';
import type { resolveProviderAddresses } from '@/providers/registry/dnsEvidence';
import { readLeasedAgentProviderBindingAdapter, prepareLeasedAgentProviderBinding, materializeLeasedAgentProviderBinding, readLeasedAgentProviderNativeHome } from '@/plugins/runtime/providerBindings/adapter';
import { resolveProviderContributionRegistryView } from '@/providers/registry/contributions';
import { MODEL_NOT_IN_PROVIDER_LIST_CAUSE } from './presentProviderCliRefusal';
import { readConnectedAccountModelCatalog, readProviderConnectedAccountSessionBindings, type ResolveManagedProviderPurposeBindingIntentSelection } from '@/providers/modelManagement/connectedAccountCatalog';
import { resolveProviderManagedRuntimeFromContributionV1 } from '@happier-dev/protocol/providers/contributions';
import { resolveManagedProviderPurposeBindingSnapshot } from '@/providers/managed/resolvePurposeBindingSnapshot';
import { createManagedProviderExplicitStartCustody } from '@/providers/connections/publicManagedRuntimeStart';
import { acquireBrokerSourceOperation } from '@/providers/broker/brokerSourceOperationAcquisition';
import { startManagedProviderConsumerApplication, type ExposeManagedProviderConsumerEndpoint } from '@/providers/broker/managedProviderConsumerApplication';
import { resolveProviderBrokerLocalCredential } from '@/providers/broker/providerBrokerPrivateProtocol';
import { filterSuppressedConnectedServiceBindings } from '@/providers/spawn/authorize';
import { composeProviderBindingMaterialization, type ComposedProviderBindingMaterialization } from '@/providers/spawn/compose';
import { resolveProviderCompatibilityConfirmation } from '@/providers/catalog/compatibility';
import type { ProviderSettingsV1 } from '@happier-dev/protocol';
import { createProviderLaunchResourceScope, type ProviderLaunchCleanup, type ProviderLaunchResourceScope } from './resourceScope';
import type { ProviderRuntimeModelProjectionReader } from '@/providers/spawn/runtimeCatalog';
import { createConnectedAccountModelObserver, projectManagedConnectedAccountModelCatalogs, type ObserveConnectedAccountSourceModels } from '@/providers/modelManagement/connectedAccountModelObservation';
import { logger } from '@/ui/logger';

export type ManagedPurposeLaunchContext = Readonly<{
  lease: PluginRuntimeRegistryLease;
  happyHomeDir: string;
  readProviderSettings?: () => ProviderSettingsV1 | null | Promise<ProviderSettingsV1 | null>;
  readModelProjection?: ProviderRuntimeModelProjectionReader;
  accountAuthority?: import('@/plugins/runtime/providerBindings/runtimeTypes').ManagedProviderInvocationAccountAuthority | null;
  signal?: AbortSignal;
  resolveManagedPurposeBindingIntentSelection?: ResolveManagedProviderPurposeBindingIntentSelection;
  purposeBindings?: Pick<ConnectedAccountPurposeBindingOwner, 'activatePurposeBindings'>;
  connectedAccountRequestAuth?: Pick<ConnectedAccountRequestAuthService, 'lookupRequestAuth' | 'refreshAfterAuthFailure' | 'reportQuotaFailure'>;
  restartCredentialAdmission?: Readonly<{
    operationId: string;
    /** Whether the Session's own person picked it. Another person's account runs, but isn't saved with the Session. */
    joinsSavedAccounts: boolean;
    binding: QualifiedConnectedAccountPurposeBindingV1;
    signal?: AbortSignal;
    requestAuth: Pick<ConnectedAccountRequestAuthService, 'validateRequestAuth'>;
  }>;
  providerConnectionHttpTransport?: ProviderConnectionHttpTransport;
  observeConnectedAccountSourceModels?: ObserveConnectedAccountSourceModels;
  resolveProviderAddresses?: typeof resolveProviderAddresses;
}>;

export type MaterializedManagedPurposeLaunch = Readonly<{
  ok: true;
  kind: 'managedPurpose';
  agentTargetKey: string;
  providerBinding: AgentSessionProviderBinding;
  memberNativeConfig?: ComposedProviderBindingMaterialization['memberNativeConfig'];
  isolatedNativeHome?: ComposedProviderBindingMaterialization['isolatedNativeHome'];
  environmentOverlay: SessionEnvOverlayV1;
  additionalRedactionValues: readonly string[];
  revalidateBeforeCommit(signal?: AbortSignal): Promise<Readonly<{ ok: true } | { ok: false; error: ProviderErrorV1 }>>;
  cleanup(): Promise<void>;
}>;

type BackgroundManagedPurposeLaunch = Readonly<{
  ok: true;
  generateBackgroundTaskText: GenerateBackgroundTaskText;
  cleanup: ProviderLaunchCleanup | null;
}>;
type ManagedPurposeScope = Extract<PluginExecutionScopeV1, { kind: 'session' | 'execution_run' }>;
type ManagedPurposeRefusal = Readonly<{ ok: false; error: ProviderErrorV1 }>;

export type PreparedManagedPurposeLaunch = Readonly<{
  ok: true;
  kind: 'managedPurpose';
  agentTargetKey: string;
  selection: ConnectedAccountSessionModelRefV2;
  connectedAccountBinding: import('@happier-dev/protocol/connect/connectedAccountPurposeBindings').QualifiedConnectedAccountPurposeBindingV1;
  model: AgentSessionProviderBinding['model'];
  connectedServices: ConnectedServiceBindingsV2;
  /** When a restart added its account to them. */
  connectedServicesUpdatedAt?: number;
  /** Agent-side selection after the Provider takes custody of its source binding. */
  agentConnectedServices: ConnectedServiceBindingsV2 | null;
  materialize(
    scope: ManagedPurposeScope,
    exposeEndpoint?: ExposeManagedProviderConsumerEndpoint,
    isolatedNativeHomeSourceRoot?: string,
  ): Promise<MaterializedManagedPurposeLaunch | ManagedPurposeRefusal>;
  backgroundTaskRoute: ReturnType<typeof readProviderBrokerGenerationRouteV1>;
  prepareBackgroundTask(scope: ManagedPurposeScope, configOptions?: AcpConfigOptionOverridesV1): Promise<BackgroundManagedPurposeLaunch | ManagedPurposeRefusal>;
}>;

/** An account picked for a running Session joins its saved accounts, so a later start finds it. */
function withPickedModelAccount(saved: ConnectedServiceBindingsV2 | null, { target }: QualifiedConnectedAccountPurposeBindingV1): ConnectedServiceBindingsV2 {
  const service = buildQualifiedPluginContributionKey(target.kind === 'group' ? target.service : target.account.service);
  return ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: { ...saved?.bindingsByServiceId,
    [service]: target.kind === 'group'
      ? { source: 'connected', selection: 'group', groupId: target.groupId }
      : { source: 'connected', selection: 'profile', profileId: target.account.accountId } } });
}

/** Admits the selected Provider source through the shared catalog, purpose and broker custody. */
export async function prepareManagedPurposeLaunch(input: ManagedPurposeLaunchContext & Readonly<{
  agentId: string;
  featureEnabled: import('./prepareLaunch').PrepareProviderLaunchInput['featureEnabled'];
  machineId?: string;
  selection?: SessionModelSelection;
  resolveSelectionTarget(): Readonly<{ agentTargetKey: string; selection: SessionModelSelection }> | null;
  connectedServices: ConnectedServiceBindingsV2 | null;
}>): Promise<PreparedManagedPurposeLaunch | Readonly<{ ok: false; error: ProviderErrorV1 }> | null> {
  const requested = input.selection;
  if (requested?.v !== 2 || requested.ref.source !== 'connected_account') return null;
  const connectedRef = requested.ref;
  const refuse = (code: Parameters<typeof createProviderErrorV1>[0], cause?: unknown) => ({ ok: false as const,
    error: createProviderErrorV1(code, input.machineId ? { machineId: input.machineId } : {}, cause) });
  if ((typeof input.featureEnabled === 'function' ? await input.featureEnabled() : input.featureEnabled) !== true) return refuse('provider_feature_disabled');
  const selectedTarget = input.resolveSelectionTarget();
  if (!selectedTarget) return refuse('provider_incompatible_with_agent');
  const { agentTargetKey } = selectedTarget;
  if (!input.machineId || !input.resolveManagedPurposeBindingIntentSelection) return refuse('provider_endpoint_unavailable');
  const machineId = input.machineId;
  const signal = input.signal ?? new AbortController().signal;
  const registry = resolveProviderContributionRegistryView(input.lease.registry.contributes, undefined);
  const restart = input.restartCredentialAdmission;
  const exactProvider = restart && registry.providersByContributionKey.get(buildQualifiedPluginContributionKey(connectedRef.purpose.consumer));
  const candidates = restart
    ? exactProvider && qualifiedPurposeKey(restart.binding.purpose) === qualifiedPurposeKey(connectedRef.purpose)
      ? [{ provider: exactProvider, binding: restart.binding }] : []
    : readProviderConnectedAccountSessionBindings({ registry, connectedServices: input.connectedServices, purpose: connectedRef.purpose });
  if (!candidates.length) return refuse('provider_authorization_changed');
  await activateAgentRuntimeContributionOnDemand(input.lease.registry, input.agentId);
  const adapter = readLeasedAgentProviderBindingAdapter(input);
  if (!adapter) return refuse('provider_incompatible_with_agent');
  const observeModels = input.observeConnectedAccountSourceModels
    ? createConnectedAccountModelObserver({ registry, observe: input.observeConnectedAccountSourceModels,
      resolveContributedCatalogParsers: async identity => {
        const acquired = await input.lease.registry.acquireProviderCatalogParsers?.(identity);
        return acquired ? { pluginId: identity.pluginId, parsersByFormat: acquired.parsersByFormat } : null;
      } })
    : undefined;
  const admitted = [];
  let unconfirmed = false;
  // The model is known to be missing only when every usable source has a list and none names it.
  let everySourceListed: boolean | undefined;
  let modelListed = false;
  let catalogError: ProviderErrorV1 | undefined;
  for (const candidate of candidates) {
    const { provider, binding } = candidate;
    if (binding.target.kind !== 'account' && binding.target.kind !== 'group') return refuse('provider_authorization_changed');
    const catalog = await readConnectedAccountModelCatalog({ registry, provider, purpose: binding.purpose.purpose,
      endpointTemplateId: connectedRef.endpointTemplateId,
      request: { machineId, agentTargetKey, connectedAccountTarget: binding.target, mode: 'management',
        includeDirectMaterialization: true, sourceCatalog: true },
      resolveSelection: input.resolveManagedPurposeBindingIntentSelection, readModelProjection: input.readModelProjection,
      observeModels: provider.definition.managedRuntime ? undefined : observeModels, signal });
    if (catalog.error) { catalogError ??= catalog.error; continue; }
    const modelId = connectedRef.modelId;
    for (const group of catalog.groups) {
      const { selection } = group.source;
      if (selection === null) continue;
      const row = group.rows.find(row => row.descriptor.id === modelId || row.descriptor.aliases?.includes(modelId));
      if (row) modelListed = true;
      if (!adapter.support.acceptsProtocols.includes(group.application.protocol)) continue;
      everySourceListed = everySourceListed !== false
        && (group.catalogObserved === true || group.source.family.staticModels !== undefined);
      if (!row?.sourceFacts) continue;
      const brokerCredential = resolveProviderBrokerLocalCredential(group.application.protocol, adapter.support);
      if (!brokerCredential.ok) { catalogError ??= refuse(brokerCredential.error.code).error; continue; }
      const { credential } = brokerCredential;
      const transport = credential.transports[0];
      const compatibility = resolveProviderBindingCompatibilityFromSourceFactsV1({
        agentTargetKey: agentTargetKey, agent: adapter.support, adapterVersion: adapter.adapter.adapterVersion,
        endpoints: [row.sourceFacts.endpoint], credential,
        compatibilityOverrides: row.sourceFacts.compatibilityOverrides, model: row.descriptor });
      if (compatibility.result.status === 'incompatible') {
        const code = providerBindingIncompatibilityCodeV1(compatibility.result);
        if (code !== 'provider_incompatible_with_agent') catalogError ??= refuse(code).error;
        continue;
      }
      const confirmed = resolveProviderCompatibilityConfirmation({ compatibility,
        declaredManagedModel: group.catalogObserved === true || group.source.family.staticModels?.some(model => model.id === row.descriptor.id) === true,
        providerSettings: compatibility.result.status === 'experimental' ? await input.readProviderSettings?.() : undefined,
        confirmationSource: row.confirmationSource!, agentTargetKey, modelId: row.descriptor.id });
      if (!confirmed.confirmed) { unconfirmed = true; continue; }
      admitted.push({ candidate, provider, group, row, selection, catalog, transport, compatibility });
    }
  }
  const chosen = admitted[0];
  if (!chosen) return catalogError ? { ok: false, error: catalogError }
    : unconfirmed ? refuse('provider_compatibility_unverified')
      : { ok: false, error: createProviderErrorV1('provider_model_not_found', { machineId,
        ...(everySourceListed && !modelListed ? { failureCause: MODEL_NOT_IN_PROVIDER_LIST_CAUSE } : {}) }) };
  const { candidate, provider, group, row, selection, catalog, transport, compatibility } = chosen;
  if (input.restartCredentialAdmission) {
    const { purposeBindings } = input;
    if (!purposeBindings) return refuse('provider_endpoint_unavailable');
    const purpose = candidate.binding.purpose;
    const use = group.source.requestAuthUses.find(use => use.purpose === purpose.purpose);
    if (!use) return refuse('provider_authorization_changed');
    const { operationId, requestAuth } = input.restartCredentialAdmission;
    const admissionSignal = input.restartCredentialAdmission.signal ?? signal;
    // The remaining Session still belongs to the incumbent. Validate the incoming
    // exact source as a finite requester operation before publishing a broker.
    const credentialLease = purposeBindings.activatePurposeBindings({
      subject: { kind: 'managed_provider_operation', operationId, pluginId: provider.identity.pluginId,
        providerLocalId: provider.identity.localId, isCurrent: () => !admissionSignal.aborted },
      purposes: [purpose], bindings: [selection.binding], bindingSelections: [selection],
    });
    try {
      const subject = scopeConnectedAccountPurposeBindingLease({ lease: credentialLease,
        subjectId: credentialLease.subjectId, uses: [{ purpose, materialization: use.materialization }],
        registerRedaction: () => undefined });
      await requestAuth.validateRequestAuth({ subject, purpose, signal: admissionSignal });
    } catch (error) {
      admissionSignal.throwIfAborted();
      if (!(error instanceof ConnectedAccountRequestAuthError)) throw error;
      return refuse('provider_authorization_changed', { failureCause: projectActionFailureCauseV1(
        error, 'providers.restart_credential_admission', { allowUnknownErrorCode: true }) });
    } finally { credentialLease.dispose(); }
  }
  const joinedAccountAt = restart?.joinsSavedAccounts ? requested.updatedAt : undefined;
  const connectedServices = joinedAccountAt !== undefined ? withPickedModelAccount(input.connectedServices, candidate.binding)
    : input.connectedServices ?? { v: 2 as const, bindingsByServiceId: {} };
  const agentConnectedServices = filterSuppressedConnectedServiceBindings({
    bindings: connectedServices,
    suppressConnectedServiceIds: [buildQualifiedPluginContributionKey(group.source.family.service)],
  }).bindings;
  const selectedModelRef = { ...connectedRef, agentTargetKey, modelId: row.descriptor.id };
  type Source = NonNullable<Awaited<ReturnType<ProviderConnectionHttpTransport['open']>>>;
  const withSource = async <T>(scope: ManagedPurposeScope,
    prepare: (source: Source, endpointUrl: string, resources: ProviderLaunchResourceScope) => T | Promise<T>,
  ): Promise<T | ManagedPurposeRefusal> => {
    // A pool stays the binding's target, so each request asks for its current member.
    const { binding } = selection;
    const { purpose } = binding;
    const resources = createProviderLaunchResourceScope();
    try {
      const managedRuntime = provider.definition.managedRuntime;
      let source: Source;
      const carrierEndpointTemplateId = group.application.endpointTemplateId;
      if (managedRuntime) {
        const custody = createManagedProviderExplicitStartCustody({ machineId, happyHomeDir: input.happyHomeDir,
          runtimeRegistryLease: input.lease, accountAuthority: input.accountAuthority });
        const runtime = resolveProviderManagedRuntimeFromContributionV1({ implementationIdentity: provider.identity,
          definition: { ...provider.definition, managedRuntime }, connectedAccountDeclarations: provider.connectedAccountDeclarations });
        const purposeBindings = await resolveManagedProviderPurposeBindingSnapshot({ implementationIdentity: provider.identity,
          connectedAccounts: [group.source.family], purposeBindingIntents: { v: 1, bindings: [binding] },
          resolveBindingIntent: async () => binding, signal });
        const acquired = await acquireBrokerSourceOperation({ custody, identity: provider.identity,
          contributionKey: buildQualifiedPluginContributionKey(provider.identity), endpointTemplateId: carrierEndpointTemplateId,
          operationClaim: { kind: 'providerBroker', operation: scope }, purposeBindings,
          modelCatalogs: projectManagedConnectedAccountModelCatalogs([
            { purpose, sourceRevision: group.sourceRevision, catalogObserved: group.catalogObserved, rows: group.rows },
          ]),
          sourceEnvelopeTransport: runtime.sourceEnvelopeTransport,
          isSourceCurrent: async currentSignal => !currentSignal.aborted && await catalog.isCurrent(),
          callerSignal: signal, rejoinsEndedGateway: true });
        if (!acquired) return refuse('provider_endpoint_unavailable');
        if ('unavailable' in acquired) return refuse('provider_endpoint_unavailable', acquired.failureCause ? acquired : undefined);
        source = { ...acquired.projection, retire: acquired.retire };
      } else {
        const { connectedAccountRequestAuth, purposeBindings } = input;
        const { endpoint, requestAuthUses, family } = group.source;
        if (!connectedAccountRequestAuth || !purposeBindings || !endpoint.baseUrl) return refuse('provider_endpoint_unavailable');
        const use = requestAuthUses.find(use => use.purpose === family.purpose);
        if (!use) return refuse('provider_authorization_changed');
        const lease = purposeBindings.activatePurposeBindings({
          subject: { kind: 'operation', operationId: scope.kind === 'session' ? scope.sessionId : scope.executionRunId,
            consumer: provider.identity, ...(scope.kind === 'session' ? { sessionId: scope.sessionId } : {}),
            isCurrent: () => !signal.aborted },
          purposes: [purpose], bindings: [binding],
        });
        resources.register(() => lease.dispose());
        const opened = await openConnectedAccountProviderTransport({
          endpoint, purpose, materialization: use.materialization, bindingLease: lease,
          ...(scope.kind === 'session' ? { parentSessionId: scope.sessionId } : {}),
          requestAuth: connectedAccountRequestAuth, signal,
          isCurrent: async currentSignal => !currentSignal?.aborted && await catalog.isCurrent(),
          resolveAddresses: input.resolveProviderAddresses, transport: input.providerConnectionHttpTransport,
        });
        if (!opened) return refuse('provider_endpoint_unavailable');
        source = opened;
      }
      resources.register(source.retire);
      resources.register(source.cleanup);
      const endpointUrl = source.access.endpointUrl(carrierEndpointTemplateId);
      if (!endpointUrl) return refuse('provider_endpoint_unavailable');
      return await prepare(source, endpointUrl, resources);
    } catch (error) {
      const typed = ProviderErrorV1Schema.safeParse(error);
      return typed.success ? { ok: false, error: typed.data } : refuse('provider_materialization_failed', error);
    } finally {
      try {
        await resources.release();
      } catch (error) {
        const { errorClass, errorCode } = readUnexpectedActionErrorDiagnosticV1(error);
        try {
          logger.warnLocalFile('[Provider] Managed purpose launch rollback failed', { errorClass, errorCode });
        } catch {
          // The materialization result survives a failure to write its diagnostics.
        }
      }
    }
  };
  const route = readProviderBrokerGenerationRouteV1(group.application.protocol);
  return { ok: true, kind: 'managedPurpose', agentTargetKey, selection: selectedModelRef, backgroundTaskRoute: route,
    model: row.descriptor, connectedAccountBinding: candidate.binding, connectedServices, agentConnectedServices,
    ...(joinedAccountAt !== undefined ? { connectedServicesUpdatedAt: joinedAccountAt } : {}),
    async prepareBackgroundTask(scope, configOptions) {
      if (!route) return refuse('provider_incompatible_with_agent');
      return await withSource<BackgroundManagedPurposeLaunch>(scope, (source, endpointUrl, resources) => {
        const request = bindManagedBackgroundTaskBrokerRequest({ endpointUrl, signal, request: source.access.request });
        const generateBackgroundTaskText = bindBackgroundTaskGeneration({ route, request, modelId: row.descriptor.id,
          thinkingControl: row.descriptor.thinkingControl, configOptions });
        return { ok: true, generateBackgroundTaskText, cleanup: resources.transfer() };
      });
    },
    materialize: (scope, exposeEndpoint, isolatedNativeHomeSourceRoot) => withSource<MaterializedManagedPurposeLaunch>(scope, async (source, endpointUrl, resources) => {
      const consumer = await startManagedProviderConsumerApplication({ signal, endpointUrl, credentialTransport: transport, exposeEndpoint,
        request: async request => ({ ok: true, response: await source.access.request(request) }) });
      resources.register(consumer.cleanup);
      const bindingKey = 'connected_account:' + JSON.stringify(candidate.binding.purpose);
      const prepared = prepareLeasedAgentProviderBinding({ ...input,
        input: { v: 1, agentTargetKey: agentTargetKey, bindingKey } });
      const materialization = await materializeLeasedAgentProviderBinding({ ...input, prepared,
        binding: { v: 1, agentTargetKey: agentTargetKey,
          selection: { bindingKey, model: row.descriptor }, contributionKey: buildQualifiedPluginContributionKey(provider.identity),
          endpoint: { endpointTemplateId: group.application.endpointTemplateId, normalizedUrl: consumer.endpointUrl,
            protocol: group.application.protocol, publicHeaders: {} }, runtimeCredentialTransport: transport,
          compatibilityFingerprint: compatibility.compatibilityFingerprint },
        credential: { kind: 'apiKey', transport, value: consumer.credential } });
      const composed = await composeProviderBindingMaterialization({ materialization,
        materializationBaseDir: join(input.happyHomeDir, 'providers', 'materialized'),
        nativeHome: readLeasedAgentProviderNativeHome(input),
        isolatedNativeHomeSourceRoot,
        sessionId: scope.kind === 'session' ? scope.sessionId : scope.executionRunId });
      resources.register(composed.takeCleanupOwnership() ?? (() => {}));
      const cleanup = resources.transfer() ?? (async () => {});
      return { ok: true, kind: 'managedPurpose', agentTargetKey: agentTargetKey,
        providerBinding: { source: { kind: 'connected_account', purpose: candidate.binding.purpose, account: selection.resolved.account },
          model: row.descriptor, upstream: { protocol: group.application.protocol, normalizedUrl: consumer.endpointUrl, credential: 'apiKey' },
          materialization: composed.launchMaterialization }, environmentOverlay: composed.providerEnvironmentOverlay,
        memberNativeConfig: composed.memberNativeConfig,
        isolatedNativeHome: composed.isolatedNativeHome,
        additionalRedactionValues: [consumer.credential, consumer.renderedCredential, ...composed.additionalRedactionValues],
        cleanup: async () => { await cleanup(); },
        revalidateBeforeCommit: async currentSignal => !currentSignal?.aborted && consumer.isCurrent()
          && source.isCurrent()
          ? { ok: true } : refuse('provider_authorization_changed') };
    }) };
}
