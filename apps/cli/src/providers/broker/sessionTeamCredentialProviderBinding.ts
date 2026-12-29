import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { resolveAgentRoutingId } from '@happier-dev/agents';
import { BackendTargetKeyV2Schema } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ProviderBrokerApplicationBindingV1, ProviderBrokerRuntimeConsumerV1, ProviderBrokerOpenRequestV1, ProviderBrokerOpenResponseV1 } from '@happier-dev/protocol';
import type { AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  SessionTeamCredentialBindingIntentV1,
  TeamCredentialDirectMaterialPayloadV1,
  TeamCredentialProviderModelCatalogEntryV1,
  TeamCredentialResourceCatalogEntryV1,
  TeamCredentialRouteV1,
} from '@happier-dev/protocol/teams';
import { computeTeamCredentialSourceMemberKeyV1, TeamCredentialDirectMaterialPayloadV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';

import { observeCurrentConnectedServiceMaterializationPhase as observePhase } from '@/daemon/connectedServices/materialize/materializationPhase';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import {
  readLeasedAgentProviderRequirements,
  materializeLeasedAgentProviderBinding,
  prepareLeasedAgentProviderBinding,
  readLeasedAgentProviderNativeHome,
} from '@/plugins/runtime/providerBindings/adapter';
import {
  matchesTeamCredentialProviderApplicationV1,
  type TeamCredentialProviderApplicationQueryV1,
  type TeamCredentialProviderApplicationV1,
} from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { composeProviderBindingMaterialization } from '@/providers/spawn/compose';
import { readProviderLaunchCredentialRedactionValues } from '@/providers/spawn/runtimeCredential';
import { resolveProviderCredentialPlaintextAsync } from '@/providers/spawn/credentials';
import { IrohNativeOperationError, MACHINE_HTTP_LOCAL_CAPABILITY_HEADER } from '@happier-dev/iroh-native/node';
import { readMachinesUnreachableCode } from '@/daemon/peer/iroh/machineCarrier';
import { ProviderModelDescriptorV1Schema, type ProviderModelDescriptorV1 } from '@happier-dev/protocol/models/descriptor';
import { formatReasoningEffortTierLabel, isProviderThinkingSwitchValue, PROVIDER_REASONING_EFFORT_OPTION_ID, readProviderReasoningEffortOption } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { SessionTeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { PROVIDER_REQUEST_ROUTING_FORMATS_V1 } from '@happier-dev/protocol/providers/requestRoutingV1';
import { mergeProviderCatalogV1 } from '@happier-dev/protocol/providers/catalog/merge';
import {
  encodeProviderBrokerModelIdHeaders,
  PROVIDER_BROKER_RUNNABLE_EFFORTS_HEADER,
  teamCredentialBrokerLocalCredentialTransport,
} from './providerBrokerPrivateProtocol';
import { createProviderBrokerEndpointDiscovery } from './providerBrokerEndpointDiscovery';
import { bindBackgroundTaskBrokerRequest, type BackgroundTaskBrokerRequest } from './backgroundTaskRequest';
import { startManagedProviderConsumerApplication, type ExposeManagedProviderConsumerEndpoint } from './managedProviderConsumerApplication';
import { createBorrowedPoolWorkerApplication } from './borrowedPoolWorkerApplication';
import type { SessionBrokerApplicationOutcomeRecorder } from './providerBrokerApplicationFailure';
import { assertTeamCredentialModelAdmission, type TeamCredentialModelCompatibilityInput } from './teamCredentialModelCompatibility';
import { resolveTeamCredentialModelCompatibility } from './teamCredentialModelCompatibility';
import { ProviderErrorCodeV1Schema, providerBindingIncompatibilityCodeV1 } from '@happier-dev/protocol/providers/errors';
import { SHARED_MODEL_OWN_ENDPOINT_PHASE_V1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  PROVIDER_BROKER_TEAM_POLICY_REFUSAL_PHASE,
  ProviderBrokerTeamPolicyRefusalV1Schema,
  type SignedProviderBrokerModelRouteGrantV1,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import { readTeamCredentialLaunchReadinessRefusal } from '@/session/services/sessionTeamCredentialReadiness';
import { readSessionTeamCredentialApplications } from '@/session/services/sessionTeamCredentialProviderCatalog';

import type { ProviderBrokerMachineCarrierTunnel as BrokerTunnel } from '@/daemon/peer/iroh/providerBrokerMachineCarrierTunnelOpen';
import { assertSessionTeamCredentialNativeModel, materializeSessionTeamCredentialNativeBinding, type SessionTeamCredentialNativeOpen } from './sessionTeamCredentialNativeBinding';

export type SessionTeamCredentialProviderBinding = Readonly<{
  providerBinding: AgentSessionProviderBinding;
  environmentOverlay: import('@happier-dev/protocol').SessionEnvOverlayV1;
  /** Raw binding-selected bytes for native member projection; never persisted host config. */
  memberNativeConfig?: import('@/providers/spawn/compose').ComposedProviderBindingMaterialization['memberNativeConfig'];
  additionalRedactionValues: readonly string[];
  backgroundTaskRequest?: BackgroundTaskBrokerRequest;
  cleanup(): Promise<void>;
}>;

type BrokeredSessionTeamCredentialProviderSelection = Readonly<{
  resourceId: string;
  brokerMachineId?: string;
  expectedResourceRevision: number;
  agentTargetKey: string;
  modelId: string;
  descriptor: TeamCredentialProviderModelCatalogEntryV1['descriptor'];
  application: ProviderBrokerApplicationBindingV1;
  sourceRevision: string;
  sourceFacts?: TeamCredentialModelCompatibilityInput['sourceFacts'];
}>;

export type ExactSessionTeamCredentialProviderSelection =
  BrokeredSessionTeamCredentialProviderSelection & Readonly<{ brokerMachineId: string }>;

type SessionTeamCredentialProviderBindingOpenDependencies = Readonly<{
  sessionId?: string;
  consumer?: ProviderBrokerRuntimeConsumerV1;
  machineId: string;
  agentId: string;
  lease: PluginRuntimeRegistryLease;
  materializationBaseDir: string;
  signal: AbortSignal;
  exposeEndpoint?: ExposeManagedProviderConsumerEndpoint;
  beginBrokerRequest?: () => SessionBrokerApplicationOutcomeRecorder | undefined;
  openBroker(request: ProviderBrokerOpenRequestV1, signal: AbortSignal): Promise<ProviderBrokerOpenResponseV1>;
  openTunnel(request: Readonly<{
    brokerOpen: Extract<ProviderBrokerOpenResponseV1, { ok: true }>;
    refreshBrokerOpen: (signal?: AbortSignal, priorSessionAuthority?: SignedProviderBrokerModelRouteGrantV1) => Promise<ProviderBrokerOpenResponseV1>;
    openedForThisDial?: true;
    signal?: AbortSignal;
  }>): Promise<BrokerTunnel>;
}>;

type ProviderTeamDirectOpen = NonNullable<
  Parameters<typeof resolveProviderCredentialPlaintextAsync>[0]['openTeamDirect']
>;

export type SessionTeamCredentialDirectOpen = (
  input: Parameters<ProviderTeamDirectOpen>[0] & Readonly<{ consumer: ProviderBrokerRuntimeConsumerV1 }>,
) => ReturnType<ProviderTeamDirectOpen>;

type TeamDirectProviderRuntimeBinding = Extract<TeamCredentialDirectMaterialPayloadV1['material'],
  { kind: 'provider_api_key' }>['runtimeBinding'];

/** Use the sealed connection for matching and for the address that receives the key. */
function findTeamDirectProviderEndpoint(
  runtimeBinding: TeamDirectProviderRuntimeBinding,
  application: TeamCredentialProviderApplicationQueryV1,
): TeamDirectProviderRuntimeBinding['endpoints'][number] | undefined {
  const { provider } = runtimeBinding;
  return runtimeBinding.endpoints.find(endpoint => matchesTeamCredentialProviderApplicationV1(application, {
    agentTargetKey: application.agentTargetKey,
    endpointTemplateId: endpoint.endpointTemplateId,
    protocol: endpoint.protocol,
    ...(provider ? { implementationIdentity: provider.identity } : { kind: 'custom_direct' as const }),
  }));
}

/** One automatic route decision for presentation and fresh launch admission.
 * Home supplies effective allowance; the exact worker supplies compatibility.
 * Neither caller-authored facts nor this projection authorize installation. */
export function selectSessionTeamCredentialProviderModel(input: Readonly<{
  resource: TeamCredentialResourceCatalogEntryV1;
  agentTargetKey: string;
  modelId: string;
  applications?: readonly TeamCredentialProviderApplicationQueryV1[];
}>): TeamCredentialProviderModelCatalogEntryV1 | null {
  const { resource } = input;
  // Older producers retain the incumbent implicit broker route, never a new
  // Direct fallback or native permission. Explicit legacy routes stay exact.
  const order: readonly TeamCredentialRouteV1[] = resource.deliveryPolicy?.preferredAllowedModes ?? ['brokered'];
  const allowed: readonly TeamCredentialRouteV1[] = resource.allowedRoutes ?? ['brokered', 'direct'];
  for (const mode of order) {
    if (!allowed.includes(mode) || readTeamCredentialLaunchReadinessRefusal(resource, mode)) continue;
    const row = resource.providerModels.find(candidate => (
      candidate.selection.deliveryMode === mode
      && candidate.selection.resourceId === resource.id
      && candidate.selection.teamId === resource.teamId
      && candidate.selection.expectedResourceRevision === resource.resourceRevision
      && candidate.selection.agentTargetKey === input.agentTargetKey
      && candidate.selection.modelId === input.modelId
      && candidate.availability === 'available'
      && (!input.applications || input.applications.some(application => matchesTeamCredentialProviderApplicationV1(application, candidate.application)))
      && (candidate.compatibility?.result.status !== 'incompatible')
      && (mode !== 'vendor-native' || Boolean(resource.deliveryPolicy && resource.allowedRoutes && candidate.nativeSource && candidate.compatibility))
    ));
    if (row) return row;
  }
  return null;
}

/** Value-free worker projection. This never reads a personal Provider catalog,
 * probes a source or performs delivery; Home still validates launch authority. */
export async function qualifySessionTeamCredentialProviderModels(input: Readonly<{
  resource: TeamCredentialResourceCatalogEntryV1;
  lease: PluginRuntimeRegistryLease;
  agentId: string;
  signal?: AbortSignal;
}>): Promise<TeamCredentialResourceCatalogEntryV1> {
  const providerModels = await Promise.all(input.resource.providerModels.map(async model => {
    input.signal?.throwIfAborted();
    const { compatibility: _sourceCompatibility, ...sourceModel } = model;
    try {
      const { compatibility, descriptor } = await resolveTeamCredentialModelCompatibility({ model: { ...sourceModel,
        deliveryMode: model.selection.deliveryMode }, lease: input.lease, agentId: input.agentId, signal: input.signal });
      const reason = compatibility.result.status === 'incompatible' ? providerBindingIncompatibilityCodeV1(compatibility.result) : null;
      return { ...sourceModel, descriptor, compatibility, ...(reason ? { availability: 'policy_denied' as const,
        deliveryUnavailableReason: reason } : {}) };
    } catch (error) {
      input.signal?.throwIfAborted();
      const code = ProviderErrorCodeV1Schema.safeParse(error && typeof error === 'object' ? Reflect.get(error, 'code') : null);
      return { ...sourceModel, availability: 'policy_denied' as const,
        deliveryUnavailableReason: code.success ? code.data : 'provider_catalog_unavailable' as const };
    }
  }));
  return { ...input.resource, providerModels };
}

function resolveProviderBrokerConsumer(input: Readonly<{
  sessionId?: string;
  consumer?: ProviderBrokerRuntimeConsumerV1;
}>): ProviderBrokerRuntimeConsumerV1 {
  const sessionId = input.sessionId?.trim();
  if (input.consumer?.kind === 'execution_run') {
    const executionRunId = input.consumer.executionRunId.trim();
    if (!executionRunId) throw new SessionTeamCredentialLaunchUnavailableError();
    return { kind: 'execution_run', executionRunId };
  }
  if (input.consumer?.kind === 'session') {
    const consumerSessionId = input.consumer.sessionId.trim();
    if (!consumerSessionId || (sessionId && consumerSessionId !== sessionId)) {
      throw new SessionTeamCredentialLaunchUnavailableError();
    }
    return { kind: 'session', sessionId: consumerSessionId };
  }
  if (!sessionId) {
    throw new SessionTeamCredentialLaunchUnavailableError();
  }
  return { kind: 'session', sessionId };
}

function brokerOpenFailure(opened: Extract<ProviderBrokerOpenResponseV1, { ok: false }>): Error {
  if (opened.reasonCode === 'resource_forbidden'
    && opened.failureCause?.phase === PROVIDER_BROKER_TEAM_POLICY_REFUSAL_PHASE) {
    const policy = ProviderBrokerTeamPolicyRefusalV1Schema.safeParse(opened.failureCause.errorCode);
    if (policy.success) return new SessionTeamCredentialBindingRejectedError(policy.data);
  }
  return new SessionTeamCredentialLaunchUnavailableError(opened.reasonCode, 'binding', opened.failureCause ? opened : undefined);
}

function assertExactSelectionIsCoherent(input: Readonly<{
  selection: BrokeredSessionTeamCredentialProviderSelection;
  agentId: string;
  lease: PluginRuntimeRegistryLease;
}>): string | null {
  const { selection } = input;
  const target = BackendTargetKeyV2Schema.safeParse(selection.agentTargetKey);
  const parsed = target.success ? parseBackendTargetKeyV2(target.data) : null;
  const declaredIdentity = input.lease.registry.contributes.agentDefinitionsById.get(input.agentId)?.identity;
  const targetMatchesAgent = parsed
    ? parsed.kind === 'backend'
      ? resolveAgentRoutingId(parsed.backendId, [{ id: input.agentId }]) !== null
      : declaredIdentity?.pluginId === parsed.identity.pluginId && declaredIdentity.localId === parsed.identity.localId
    : selection.agentTargetKey === `backend:${input.agentId}:built_in`;
  if (
    selection.resourceId.length === 0
    || selection.brokerMachineId === ''
    || !Number.isSafeInteger(selection.expectedResourceRevision)
    || selection.expectedResourceRevision < 0
    || selection.sourceRevision.length === 0
    || selection.modelId !== selection.descriptor.id
    || selection.agentTargetKey !== selection.application.agentTargetKey
    || !targetMatchesAgent
  ) {
    throw new Error('team_credential_provider_selection_invalid');
  }
  return parsed?.kind === 'agent' ? parsed.identity.pluginId : null;
}

/**
 * Opens one exact, already-authoritative Team credential selection. The caller
 * owns selection/currentness; this owner performs no catalog discovery or
 * replacement selection and only composes the canonical broker/materializer.
 */
export async function openExactSessionTeamCredentialProviderBinding(
  input: SessionTeamCredentialProviderBindingOpenDependencies & Readonly<{
    selection: ExactSessionTeamCredentialProviderSelection;
  }>,
): Promise<SessionTeamCredentialProviderBinding> {
  return await openBrokeredSessionTeamCredentialProviderBinding(input);
}

async function openBrokeredSessionTeamCredentialProviderBinding(
  input: SessionTeamCredentialProviderBindingOpenDependencies & Readonly<{
    selection: BrokeredSessionTeamCredentialProviderSelection;
  }>,
): Promise<SessionTeamCredentialProviderBinding> {
  input.signal.throwIfAborted();
  const selection = input.selection;
  const expectedAgentPluginId = assertExactSelectionIsCoherent(input);
  // Admission activates the exact Agent adapter on demand. A retained runner
  // can reopen against a daemon that only has the Agent declaration loaded.
  const descriptor = await assertTeamCredentialModelAdmission({ lease: input.lease, agentId: input.agentId,
    model: { ...selection, deliveryMode: 'brokered' }, signal: input.signal });
  if (expectedAgentPluginId !== null
    && input.lease.registry.agentRuntimesByAgentId.get(input.agentId)?.pluginId !== expectedAgentPluginId) {
    throw new Error('team_credential_provider_selection_invalid');
  }
  const consumer = resolveProviderBrokerConsumer(input);
  const materializationScopeId = consumer.kind === 'execution_run'
    ? consumer.executionRunId
    : consumer.sessionId;

  const brokerOpenRequest = {
    v: 1,
    resourceId: selection.resourceId,
    expectedResourceRevision: selection.expectedResourceRevision,
    modelId: selection.modelId,
    sourceRevision: selection.sourceRevision,
    initiatorMachineId: input.machineId,
    consumer,
    application: selection.application,
  } as const;
  const opened = await input.openBroker(brokerOpenRequest, input.signal);
  if (!opened.ok) throw brokerOpenFailure(opened);
  const authority = opened.authority.payload;
  if (
    authority.target.machineId !== opened.target.brokerMachineId
    || (selection.brokerMachineId !== undefined && opened.target.brokerMachineId !== selection.brokerMachineId)
  ) {
    throw new Error('team_credential_provider_broker_machine_changed');
  }
  if (
    authority.resourceId !== selection.resourceId
    || authority.sourceRevision !== selection.sourceRevision
    || !isDeepStrictEqual(authority.application, selection.application)
  ) {
    throw new Error('team_credential_provider_selection_changed');
  }
  if (
    authority.initiator.machineId !== input.machineId
    || !isDeepStrictEqual(authority.consumer, consumer)
    || authority.target.custodianAccountId !== opened.target.custodianAccountId
    || authority.target.endpointId !== opened.target.endpointId
  ) {
    throw new Error('team_credential_provider_broker_open_changed');
  }
  input.signal.throwIfAborted();
  const discovery = createProviderBrokerEndpointDiscovery();
  const tunnel = await observePhase('broker_carrier_open', () =>
    discovery.openTunnel(() => input.openTunnel({
      brokerOpen: opened,
      openedForThisDial: true,
      // An established tunnel renews by presenting the prior signed authority it
      // already holds. How the Home first selected this exact target is not a
      // runtime renewal policy, so every established open refreshes the same way.
      refreshBrokerOpen: (signal = input.signal, priorSessionAuthority) => discovery.refreshBrokerOpen(() => input.openBroker({
        ...brokerOpenRequest,
        refreshAuthority: priorSessionAuthority ?? opened.authority,
      }, signal), signal),
      signal: input.signal,
    }), input.signal)).catch((error: unknown) => {
    input.signal.throwIfAborted();
    if (error instanceof IrohNativeOperationError) {
      throw new SessionTeamCredentialLaunchUnavailableError('broker_unavailable', 'binding', {
        failureCause: {
          phase: 'providers.team_credential.tunnel_start',
          errorClass: 'Error',
          errorCode: readMachinesUnreachableCode(opened.target.endpoint, error),
          nativeErrorCode: error.nativeCode,
          ...(error.nativeReason ? { nativeErrorReason: error.nativeReason } : {}),
          httpStatus: null,
        },
      });
    }
    throw error;
  });
  let composed: Awaited<ReturnType<typeof composeProviderBindingMaterialization>> | null = null;
  let exposure: Awaited<ReturnType<ExposeManagedProviderConsumerEndpoint>> | undefined;
  let pool: ReturnType<typeof createBorrowedPoolWorkerApplication> | undefined;
  let poolApplication: Awaited<ReturnType<typeof startManagedProviderConsumerApplication>> | undefined;
  try {
    input.signal.throwIfAborted();
    const localOrigin = `http://127.0.0.1:${tunnel.localPort}`;
    let reasoningEffortDefault: string | undefined;
    const readEndpoint = (signal: AbortSignal) => observePhase('broker_endpoint_resolve', () => discovery.readEndpointUrl({
      localOrigin,
      headers: { [MACHINE_HTTP_LOCAL_CAPABILITY_HEADER]: tunnel.localCapability,
        ...encodeProviderBrokerModelIdHeaders(selection.modelId),
        ...(consumer.kind === 'session' ? { [PROVIDER_BROKER_RUNNABLE_EFFORTS_HEADER]:
          encodeURIComponent(JSON.stringify(readProviderReasoningEffortOption(descriptor)?.options?.map(option => option.value) ?? [])) } : {}),
      },
      onReasoningEffortDefault: value => { reasoningEffortDefault = value; },
      signal,
    }));
    const credentialTransport = teamCredentialBrokerLocalCredentialTransport(selection.application.protocol,
      readLeasedAgentProviderRequirements(input)!);
    let agentCredential = tunnel.localCapability;
    const exposeEndpoint = input.exposeEndpoint;
    let controllerEndpointUrl: string;
    if (!authority.connectedPool && exposeEndpoint) {
      // Exposure binds to the already-known local tunnel origin (127.0.0.1:port),
      // so guest loopback setup overlaps custodian endpoint resolution in one wave.
      const wave = new AbortController();
      const onOuterAbort = () => wave.abort(input.signal.reason);
      input.signal.addEventListener('abort', onOuterAbort, { once: true });
      try {
        const endpointPromise = readEndpoint(wave.signal).then(
          url => ({ ok: true as const, url }),
          (error: unknown) => { wave.abort(error); return { ok: false as const, error }; },
        );
        const exposurePromise = observePhase('broker_consumer_endpoint_expose', () =>
          exposeEndpoint({ endpointUrl: localOrigin, signal: wave.signal })).then(
          value => ({ ok: true as const, value }),
          (error: unknown) => { wave.abort(error); return { ok: false as const, error }; },
        );
        const [endpointResult, exposureResult] = await Promise.all([endpointPromise, exposurePromise]);
        if (exposureResult.ok) exposure = exposureResult.value;
        if (!endpointResult.ok) throw endpointResult.error;
        if (!exposureResult.ok) {
          input.signal.throwIfAborted();
          // This computer failed here, not the one that shares the model: the step says so whatever the error's own cause is.
          throw new SessionTeamCredentialLaunchUnavailableError('provider_endpoint_unavailable', 'consumer_endpoint', {
            failureCause: { ...projectActionFailureCauseV1(exposureResult.error), phase: SHARED_MODEL_OWN_ENDPOINT_PHASE_V1 } });
        }
        controllerEndpointUrl = endpointResult.url;
      } finally {
        input.signal.removeEventListener('abort', onOuterAbort);
      }
    } else {
      controllerEndpointUrl = await readEndpoint(input.signal);
      if (authority.connectedPool) {
        pool = createBorrowedPoolWorkerApplication({
          pool: opened, poolRequest: brokerOpenRequest, tunnel,
          openBroker: input.openBroker, openTunnel: input.openTunnel,
          beginRequest: input.beginBrokerRequest,
        });
        poolApplication = await startManagedProviderConsumerApplication({
          signal: input.signal, endpointUrl: controllerEndpointUrl, credentialTransport,
          agentProtocol: selection.application.protocol, exposeEndpoint, request: pool.request,
        });
        agentCredential = poolApplication.credential;
      }
    }
    input.signal.throwIfAborted();
    const endpointUrl = poolApplication?.endpointUrl ?? (exposure
      ? `${exposure.endpointUrl}${new URL(controllerEndpointUrl).pathname}`
      : controllerEndpointUrl);
    const backgroundTaskRequest = poolApplication?.backgroundTaskRequest ?? bindBackgroundTaskBrokerRequest({
      endpointUrl: controllerEndpointUrl, credentialHeader: MACHINE_HTTP_LOCAL_CAPABILITY_HEADER, credentialValue: tunnel.localCapability,
    });

    composed = await observePhase('broker_agent_materialize', async () => {
      const bindingKey = `team_resource:${selection.resourceId}:revision:${selection.expectedResourceRevision}:route:brokered`;
      const prepared = prepareLeasedAgentProviderBinding({
        lease: input.lease,
        agentId: input.agentId,
        input: { v: 1, agentTargetKey: selection.agentTargetKey, bindingKey },
      });
      // The Agent receives only its scoped loopback endpoint and the tunnel's
      // local capability through the carrier's credential header. The Home-signed cross-Account authority
      // was admitted by the trusted transport owner during the machine/1
      // handshake and never enters Agent configuration, environment or requests.
      const materialization = await materializeLeasedAgentProviderBinding({
        lease: input.lease,
        agentId: input.agentId,
        binding: {
          v: 1,
          agentTargetKey: selection.agentTargetKey,
          selection: { bindingKey, model: descriptor },
          contributionKey: null,
          endpoint: {
            endpointTemplateId: selection.application.endpointTemplateId,
            normalizedUrl: endpointUrl,
            protocol: selection.application.protocol,
            publicHeaders: {},
          },
          runtimeCredentialTransport: credentialTransport,
          compatibilityFingerprint: selection.sourceRevision,
        },
        prepared,
        credential: {
          kind: 'apiKey',
          transport: credentialTransport,
          value: agentCredential,
        },
      });
      return await composeProviderBindingMaterialization({
        materialization,
        materializationBaseDir: join(input.materializationBaseDir, 'team-broker'),
        nativeHome: readLeasedAgentProviderNativeHome({ lease: input.lease, agentId: input.agentId }),
        sessionId: materializationScopeId,
      });
    });
    const retainedCleanup = composed.takeCleanupOwnership();
    let closed = false;
    let materializationReleased = false;
    let cleanupInFlight: Promise<void> | null = null;
    return Object.freeze({
      providerBinding: {
        source: {
          kind: 'team_resource',
          resourceId: selection.resourceId,
          resourceRevision: selection.expectedResourceRevision,
          ...(reasoningEffortDefault === undefined ? {} : { reasoningEffortDefault }),
        },
        model: descriptor,
        upstream: {
          protocol: selection.application.protocol,
          normalizedUrl: endpointUrl,
          credential: 'apiKey',
        },
        materialization: composed.launchMaterialization,
      },
      environmentOverlay: composed.providerEnvironmentOverlay,
      ...(composed.memberNativeConfig ? { memberNativeConfig: composed.memberNativeConfig } : {}),
      // The one-shot carrier capability is a credential, never a public header
      // or engine-config literal; redact it like a direct source credential.
      additionalRedactionValues: Object.freeze([
        ...readProviderLaunchCredentialRedactionValues(agentCredential, credentialTransport),
        ...composed.additionalRedactionValues,
      ]),
      backgroundTaskRequest,
      cleanup() {
        if (closed) return Promise.resolve();
        cleanupInFlight ??= (async () => {
          try {
            if (!materializationReleased) {
              retainedCleanup?.();
              materializationReleased = true;
            }
          } finally {
            // The carrier withdraws the public listener before retirement and
            // retains only the exact signed claim for a private control dial.
            // A failure leaves cleanup retryable, never inference reachable.
            try { await (poolApplication ?? exposure)?.cleanup(); }
            finally {
              await Promise.all([pool?.cleanup(), tunnel.retire()]);
              await tunnel.close();
            }
          }
        })().then(
          () => {
            closed = true;
            cleanupInFlight = null;
          },
          (error: unknown) => {
            cleanupInFlight = null;
            throw error;
          },
        );
        return cleanupInFlight;
      },
    });
  } catch (error) {
    composed?.cleanup?.();
    await (poolApplication ?? exposure)?.cleanup().catch(() => undefined);
    await pool?.cleanup().catch(() => undefined);
    await tunnel.retire().catch(() => undefined);
    await tunnel.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Opens the one Session-lived worker side of a Team credential broker binding.
 * Home remains the selection/currentness owner, the machine carrier owns the
 * tunnel, and the existing Agent adapter remains the sole materializer.
 */
export async function openSessionTeamCredentialProviderBinding(input: Readonly<{
  sessionId?: string;
  consumer?: ProviderBrokerRuntimeConsumerV1;
  machineId: string;
  agentId: string;
  agentTargetKey: string;
  modelId: string;
  binding: SessionTeamCredentialBindingIntentV1;
  lease: PluginRuntimeRegistryLease;
  materializationBaseDir: string;
  signal: AbortSignal;
  readCatalog(signal: AbortSignal, application?: TeamCredentialProviderApplicationV1): Promise<readonly TeamCredentialProviderModelCatalogEntryV1[]>;
  openBroker?: SessionTeamCredentialProviderBindingOpenDependencies['openBroker'];
  openTunnel?: SessionTeamCredentialProviderBindingOpenDependencies['openTunnel'];
  beginBrokerRequest?: SessionTeamCredentialProviderBindingOpenDependencies['beginBrokerRequest'];
  exposeEndpoint?: ExposeManagedProviderConsumerEndpoint;
  openTeamDirect?: SessionTeamCredentialDirectOpen;
  /** Material released by Home for this scoped Session's admitted pick. */
  lentDirectMaterial?: TeamCredentialDirectMaterialPayloadV1;
  openVendorNative?: SessionTeamCredentialNativeOpen;
}>): Promise<SessionTeamCredentialProviderBinding | null> {
  if (input.binding.slot.kind !== 'provider_model' || input.binding.resourceId === null) return null;
  if (input.binding.deliveryMode !== 'brokered' && input.binding.deliveryMode !== 'direct'
    && input.binding.deliveryMode !== 'vendor-native') {
    throw new SessionTeamCredentialLaunchUnavailableError();
  }
  const consumer = resolveProviderBrokerConsumer(input);
  const materializationScopeId = consumer.kind === 'execution_run'
    ? consumer.executionRunId
    : consumer.sessionId;
  input.signal.throwIfAborted();
  if (input.binding.deliveryMode === 'vendor-native') {
    if (!input.openVendorNative || !input.binding.nativeDelivery) throw new SessionTeamCredentialLaunchUnavailableError();
    const opened = await input.openVendorNative({ consumer,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      agentTargetKey: input.agentTargetKey, modelId: input.modelId,
      binding: input.binding, signal: input.signal });
    let row = opened.model;
    try {
      assertSessionTeamCredentialNativeModel({ row, binding: input.binding,
        agentTargetKey: input.agentTargetKey, modelId: input.modelId });
      row = { ...row, descriptor: await assertTeamCredentialModelAdmission({ lease: input.lease, agentId: input.agentId,
        model: { ...row, deliveryMode: 'vendor-native' }, signal: input.signal }) };
    } catch (error) {
      await opened.cleanup();
      throw error;
    }
    return await materializeSessionTeamCredentialNativeBinding({ ...input, consumer, row, binding: input.binding, opened });
  }
  const selection = input.binding.providerModelSelection;
  const allowedProtocols = selection?.directAdmission?.allowedProtocols;
  const admittedEffort = selection?.directAdmission?.reasoningEffort;
  if (input.binding.deliveryMode === 'direct' && input.lentDirectMaterial) {
    const { material, sourceMember, sourceVersion } = input.lentDirectMaterial;
    if (material.kind !== 'provider_api_key') throw new Error('team_credential_direct_material_invalid');
    const { readSealedDirectProviderSourceFacts } = await import('@/providers/modelManagement/directProviderConnectionSourceCatalog');
    const source = readSealedDirectProviderSourceFacts(material, input.lease.registry.contributes);
    const applications = readSessionTeamCredentialApplications(input);
    const exact = input.binding.providerModelSelection?.application;
    const match = applications.map(query => {
      if ((allowedProtocols && !allowedProtocols.includes(query.protocol))
        || (exact && !matchesTeamCredentialProviderApplicationV1(query, exact))) return null;
      const endpoint = findTeamDirectProviderEndpoint(material.runtimeBinding, exact ?? query);
      return endpoint ? { endpoint, application: { ...query, endpointTemplateId: endpoint.endpointTemplateId } } : null;
    }).find(match => match !== null);
    const template = match && source?.facts.endpointTemplates.find(template => template.id === match.endpoint.endpointTemplateId);
    if (!match || !template || !source) throw directEndpointUnavailable();
    const { catalog } = source.facts;
    const knownModel = mergeProviderCatalogV1({
      staticModels: 'staticModels' in catalog ? catalog.staticModels : [],
      manualModels: material.runtimeBinding.custom?.manualModels ?? [],
      probeState: { snapshot: null, staleProbeModels: [] },
    }).rows.find(row => row.descriptor.id === input.modelId)?.descriptor;
    const usesOpenRouterReasoning = source.facts.endpointTemplates.some(endpoint =>
      endpoint.requestRouting?.format === PROVIDER_REQUEST_ROUTING_FORMATS_V1.openRouter);
    const descriptor = await assertTeamCredentialModelAdmission({
      lease: input.lease, agentId: input.agentId, signal: input.signal,
      model: {
        application: match.application,
        descriptor: projectDirectTeamCredentialModel(knownModel ?? { id: input.modelId, name: input.modelId },
          selection, usesOpenRouterReasoning),
        sourceFacts: { endpoint: { id: template.id, protocol: template.protocol, capabilities: template.capabilities,
          modelIdPattern: template.modelIdPattern }, credential: source.facts.credential,
          compatibilityOverrides: source.facts.compatibilityOverrides },
        availability: 'available', deliveryMode: 'direct',
        direct: { sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(sourceMember), sourceVersion },
      },
    });
    return await materializeDirectTeamCredentialBinding({
      ...input, materializationScopeId, resourceId: input.binding.resourceId,
      resourceRevision: input.lentDirectMaterial.resourceRevision,
      descriptor, sourceRevision: sourceVersion, sharedEndpoint: match.endpoint, credentialValue: material.value,
      ...(admittedEffort ? { reasoningEffortAtAdmission: admittedEffort.value } : {}),
    });
  }
  const application = input.binding.deliveryMode === 'direct' ? input.binding.providerModelSelection?.application : undefined;
  const rows = await input.readCatalog(input.signal, application);
  const row = rows.find((candidate) => (
    (!allowedProtocols || allowedProtocols.includes(candidate.application.protocol))
    && (!application || matchesTeamCredentialProviderApplicationV1(application, candidate.application))
    && candidate.selection.resourceId === input.binding.resourceId
    && candidate.selection.deliveryMode === input.binding.deliveryMode
    && candidate.selection.agentTargetKey === input.agentTargetKey
    && candidate.selection.modelId === input.modelId
    && candidate.availability === 'available'
  ));
  if (!row) throw new SessionTeamCredentialLaunchUnavailableError();
  if (input.binding.deliveryMode === 'direct') {
    if (!row.direct) {
      throw new Error('team_credential_direct_material_not_current');
    }
    const descriptor = await assertTeamCredentialModelAdmission({ lease: input.lease, agentId: input.agentId,
      model: { ...row, descriptor: projectDirectTeamCredentialModel(row.descriptor, selection), deliveryMode: 'direct' }, signal: input.signal });
    if (!input.openTeamDirect) throw new Error('team_credential_direct_material_unavailable');
    const direct = row.direct;
    let openedDirectPayload: unknown;
    const resolved = await resolveProviderCredentialPlaintextAsync({
      reference: {
        kind: 'team_direct',
        teamId: row.selection.teamId,
        resourceId: row.selection.resourceId,
        expectedResourceRevision: row.selection.expectedResourceRevision,
        sourceMemberKey: direct.sourceMemberKey,
        sourceVersion: direct.sourceVersion,
      },
      accountSettings: {},
      settingsSecretsReadKeys: [],
      savedSecretMaterializer: null,
      connectionId: row.selection.resourceId,
      machineId: input.machineId,
      openTeamDirect: async (request) => {
        const opened = await input.openTeamDirect!({ ...request, consumer });
        if (opened.ok) openedDirectPayload = opened.payload;
        return opened;
      },
    });
    if (!resolved.ok) throw resolved.error;
    if (resolved.credential.kind !== 'apiKey') throw new Error('team_credential_direct_material_invalid');
    const privatePayload = TeamCredentialDirectMaterialPayloadV1Schema.safeParse(openedDirectPayload);
    if (!privatePayload.success || privatePayload.data.material.kind !== 'provider_api_key') {
      throw new Error('team_credential_direct_material_invalid');
    }
    const sharedEndpoint = findTeamDirectProviderEndpoint(privatePayload.data.material.runtimeBinding, row.application);
    if (!sharedEndpoint) throw directEndpointUnavailable();
    return await materializeDirectTeamCredentialBinding({
      ...input, materializationScopeId, resourceId: row.selection.resourceId,
      resourceRevision: row.selection.expectedResourceRevision,
      descriptor, sourceRevision: row.sourceRevision, sharedEndpoint, credentialValue: resolved.credential.value,
      ...(admittedEffort ? { reasoningEffortAtAdmission: admittedEffort.value } : {}),
    });
  }

  if (!('implementationIdentity' in row.application)) throw new SessionTeamCredentialLaunchUnavailableError();
  // Without the native runtime this computer has no carrier to the sharing computer; name that, not only the refusal.
  if (!input.openBroker || !input.openTunnel) throw new SessionTeamCredentialLaunchUnavailableError('broker_unavailable', 'binding', {
    failureCause: { phase: 'providers.team_credential.tunnel_start', errorClass: 'Error', errorCode: 'native_runtime_absent', httpStatus: null },
  });
  return await openBrokeredSessionTeamCredentialProviderBinding({
    consumer,
    machineId: input.machineId,
    agentId: input.agentId,
    selection: {
      resourceId: row.selection.resourceId,
      expectedResourceRevision: row.selection.expectedResourceRevision,
      agentTargetKey: row.selection.agentTargetKey,
      modelId: row.selection.modelId,
      descriptor: row.descriptor,
      application: row.application,
      sourceRevision: row.sourceRevision,
      sourceFacts: row.sourceFacts,
    },
    lease: input.lease,
    materializationBaseDir: input.materializationBaseDir,
    signal: input.signal,
    openBroker: input.openBroker,
    openTunnel: input.openTunnel,
    ...(input.beginBrokerRequest ? { beginBrokerRequest: input.beginBrokerRequest } : {}),
    ...(input.exposeEndpoint ? { exposeEndpoint: input.exposeEndpoint } : {}),
  });
}

/** Translate Home's decision to native model options, without selecting another effort. */
function projectDirectTeamCredentialModel(
  model: ProviderModelDescriptorV1,
  selection: SessionTeamCredentialProviderModelSelectionV1 | undefined,
  usesOpenRouterReasoning = false,
) {
  const reasoning = selection?.reasoning;
  const admitted = selection?.directAdmission?.reasoningEffort;
  if (!admitted && reasoning === undefined) return ProviderModelDescriptorV1Schema.parse(model);
  const declared = readProviderReasoningEffortOption(model) ?? reasoning?.option;
  const option = admitted ? {
    id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: declared?.name ?? 'Thinking', type: 'select',
    currentValue: admitted.value,
    options: admitted.allowedValues.map(value => declared?.options?.find(choice => choice.value === value)
      ?? { value, name: formatReasoningEffortTierLabel(value) }),
  } : reasoning?.option;
  const thinkingControl = admitted && isProviderThinkingSwitchValue(admitted.value)
    ? usesOpenRouterReasoning ? 'reasoning-enabled' : model.thinkingControl
    : reasoning?.thinkingControl ?? model.thinkingControl;
  return ProviderModelDescriptorV1Schema.parse({
    ...model, thinkingControl,
    capabilities: { ...model.capabilities, reasoningControls: option ? 'supported' : 'unsupported' },
    modelOptions: [
      ...model.modelOptions?.filter(option => option.id !== PROVIDER_REASONING_EFFORT_OPTION_ID) ?? [],
      ...(option ? [option] : []),
    ],
  });
}

function directEndpointUnavailable() {
  return new SessionTeamCredentialLaunchUnavailableError('provider_incompatible_with_agent', 'agent_requirements', undefined,
    'The shared provider has no endpoint this agent can use.');
}

async function materializeDirectTeamCredentialBinding(input: Readonly<{
  lease: PluginRuntimeRegistryLease;
  agentId: string;
  agentTargetKey: string;
  materializationBaseDir: string;
  signal: AbortSignal;
  materializationScopeId: string;
  resourceId: string;
  resourceRevision: number;
  descriptor: TeamCredentialProviderModelCatalogEntryV1['descriptor'];
  sourceRevision: string;
  sharedEndpoint: TeamDirectProviderRuntimeBinding['endpoints'][number];
  credentialValue: string;
  reasoningEffortAtAdmission?: string;
}>): Promise<SessionTeamCredentialProviderBinding> {
  if (input.reasoningEffortAtAdmission !== undefined
    && readProviderReasoningEffortOption(input.descriptor)?.currentValue !== input.reasoningEffortAtAdmission) {
    throw new SessionTeamCredentialLaunchUnavailableError('provider_incompatible_with_agent', 'agent_requirements');
  }
  const { credentialTransport, ...endpoint } = input.sharedEndpoint;

  input.signal.throwIfAborted();

  const bindingKey = `team_resource:${input.resourceId}:revision:${input.resourceRevision}:route:direct`;
  const prepared = prepareLeasedAgentProviderBinding({
    lease: input.lease,
    agentId: input.agentId,
    input: { v: 1, agentTargetKey: input.agentTargetKey, bindingKey },
  });
  const materialization = await materializeLeasedAgentProviderBinding({
    lease: input.lease,
    agentId: input.agentId,
    binding: {
      v: 1,
      agentTargetKey: input.agentTargetKey,
      selection: { bindingKey, model: input.descriptor },
      contributionKey: null,
      endpoint,
      runtimeCredentialTransport: credentialTransport,
      compatibilityFingerprint: input.sourceRevision,
    },
    prepared,
    credential: {
      kind: 'apiKey',
      transport: credentialTransport,
      value: input.credentialValue,
    },
  });
  const composed = await composeProviderBindingMaterialization({
    materialization,
    materializationBaseDir: join(input.materializationBaseDir, 'team-direct'),
    nativeHome: readLeasedAgentProviderNativeHome({ lease: input.lease, agentId: input.agentId }),
    sessionId: input.materializationScopeId,
  });
  const retainedCleanup = composed.takeCleanupOwnership();
  let closed = false;
  return Object.freeze({
    providerBinding: {
      source: {
        kind: 'team_resource',
        resourceId: input.resourceId,
        resourceRevision: input.resourceRevision,
        ...(input.reasoningEffortAtAdmission !== undefined ? { reasoningEffortAtAdmission: input.reasoningEffortAtAdmission } : {}),
      },
      model: input.descriptor,
      upstream: {
        protocol: endpoint.protocol,
        normalizedUrl: endpoint.normalizedUrl,
        credential: 'apiKey',
      },
      materialization: composed.launchMaterialization,
    },
    environmentOverlay: composed.providerEnvironmentOverlay,
    ...(composed.memberNativeConfig ? { memberNativeConfig: composed.memberNativeConfig } : {}),
    additionalRedactionValues: Object.freeze([
      ...readProviderLaunchCredentialRedactionValues(input.credentialValue, credentialTransport),
      ...composed.additionalRedactionValues,
    ]),
    async cleanup() {
      if (closed) return;
      closed = true;
      retainedCleanup?.();
    },
  });
}
