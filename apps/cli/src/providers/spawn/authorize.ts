import { readSessionModelSelectionProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logProviderUnexpectedFailure } from '@/providers/diagnostics';
import { randomUUID } from 'node:crypto';
import { assessProviderEndpoint } from '@happier-dev/protocol/providers/safety/url';
import { createProviderErrorV1, ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { ConnectedServiceBindingsV2Schema, readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { AgentProviderBindingMaterializationV1, ConnectedServiceBindingsV2, ProviderErrorV1, PluginExecutionScopeV1, QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol';
import type {
  AgentProviderBindingCredential,
  AgentProviderBindingResolvedFacts,
} from '@happier-dev/plugin-sdk/agents/runtime';

import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { materializeLeasedAgentProviderBinding, readLeasedAgentProviderBindingAdapter, readLeasedAgentProviderNativeHome } from '@/plugins/runtime/providerBindings/adapter';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ProviderRuntimeStateStore } from '../runtimeState';
import { evaluateProviderModelLoadPreflight } from '../modelManagement/load';
import { resolveProviderRuntimeCatalogSelectionObservation } from './runtimeCatalog';
import type { ProviderRuntimeCatalogSelectionObservation, ProviderRuntimeModelProjectionReader } from './runtimeCatalog';
import type { ProviderManagedSourceModelCatalogV1 } from '@happier-dev/protocol/rpc/providers';

import {
  composeProviderBindingMaterialization,
  type ComposedProviderBindingMaterialization,
  type ProviderBindingNativeHomeContext,
} from './compose';
import type { ProviderCredentialPlaintextResultForSpawn } from './credentials';
import { createProviderRedactionLease, type ProviderRedactionLease } from './redaction';
import type {
  ProviderSpawnAuthorization,
  ProviderSpawnAuthorizationResult,
} from './resolve';
import {
  prepareProviderSpawnAuthorization,
  resolveProviderSpawnDefinitiveRejection,
  selectProviderSpawnRoleModels,
  type ResolveProviderSpawnAuthorizationInput,
} from './resolve';
import {
  awaitAbortableWithinProviderOperation,
  awaitWithinProviderOperation,
  createProviderOperationLifetime,
  ProviderOperationAbandonedError,
} from '../operationLifetime';
import { resolveProviderConnectionForMachine } from '../registry/resolve';
import { resolveProviderModelLoadTarget } from '../registry/sourceFacts';
import { collectProviderConnectionDnsEvidence } from '../registry/dnsEvidence';
import { isRemoteProviderGatewayPlacement } from '../managed/gatewayPlacement';
import { createProviderCatalogAdmissionError, readProviderSettingsForCli } from '../settings/read';
import { prepareProviderConnectionsCatalogForCli } from '../settings/hydrate';
import { resolveProviderCredentialPlaintext } from './credentials';
import { createAccountBoundProviderSnapshotReader } from '../lifecycle/currentAccountSettingsSnapshot';
import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import {
  providerManagedPurposeBindingError,
  resolveManagedProviderPurposeBindingSnapshot,
  type ResolveManagedProviderPurposeBindingIntent,
} from '../managed/resolvePurposeBindingSnapshot';
import {
  createRetainedManagedProviderAuthorizationCurrentness,
  isRetainedManagedProviderSettingsGrantCurrent,
  type RetainedManagedProviderAuthorizationCurrentnessCheck,
} from '../sessions/retainedManagedProviderPolicy';
import { projectProviderRuntimeBindingBasis } from './runtimeBindingBasis';
import { admitRuntimeProviderSavedSecret, providerSavedSecretAdmissionError, readProviderLaunchCredentialRedactionValues, resolveRuntimeProviderCredential, type RuntimeProviderSavedSecretAdmission } from './runtimeCredential';
import { bindExternalBackgroundTaskBrokerRequest, createHeaderlessBackgroundTaskCredentialLease } from '../broker/backgroundTaskExternalRequest';
import type { BackgroundTaskBrokerRequest } from '../broker/backgroundTaskRequest';
import { createSavedSecretMaterializerFromSnapshotV1, type SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import { readProviderSpawnCatalogSnapshot } from './catalogAdmission';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { acquireSavedSecretMaterializerForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { logger } from '@/ui/logger';
import { readNativeStartupFailureDetail } from '@/agent/runtime/session/errors/nativeStartupFailureDetail';

type ExternalProviderSpawnAuthorization = Extract<
  ProviderSpawnAuthorization,
  { deployment: { kind: 'external' } }
>;
type ManagedProviderSpawnAuthorization = Extract<
  ProviderSpawnAuthorization,
  { deployment: { kind: 'managedLocal' } }
>;



function isExternalProviderSpawnAuthorization(
  authorization: ProviderSpawnAuthorization,
): authorization is ExternalProviderSpawnAuthorization {
  return authorization.deployment.kind === 'external';
}

function isManagedProviderSpawnAuthorization(
  authorization: ProviderSpawnAuthorization,
): authorization is ManagedProviderSpawnAuthorization {
  return authorization.deployment.kind === 'managedLocal';
}

/** The accounts a Provider replaces, by service key. Every start and every change of a running Session reads them here. */
export function readSuppressedConnectedServiceKeys(suppressConnectedServiceIds: readonly string[]): ReadonlyMap<string, string> {
  return new Map(
    suppressConnectedServiceIds.flatMap((serviceId) => {
      const serviceKey = readBuiltInLegacyConnectedAccountServiceKeyIngress(serviceId);
      return serviceKey ? [[serviceKey, serviceId] as const] : [];
    }),
  );
}

/** Whether a Session's saved accounts include one that a Provider with this list replaces. */
export function hasConnectedAccountSuppressedBy(saved: unknown, suppressConnectedServiceIds: readonly string[]): boolean {
  const bindings = ConnectedServiceBindingsV2Schema.safeParse(saved);
  const suppressed = readSuppressedConnectedServiceKeys(suppressConnectedServiceIds);
  return bindings.success && Object.entries(bindings.data.bindingsByServiceId)
    .some(([serviceKey, binding]) => binding.source === 'connected' && suppressed.has(serviceKey));
}

export function filterSuppressedConnectedServiceBindings(input: Readonly<{
  bindings: ConnectedServiceBindingsV2;
  suppressConnectedServiceIds: readonly string[];
}>): Readonly<{
  bindings: ConnectedServiceBindingsV2 | null;
  suppressedServiceIds: readonly string[];
}> {
  const parsed = ConnectedServiceBindingsV2Schema.parse(input.bindings);
  const suppressionByServiceKey = readSuppressedConnectedServiceKeys(input.suppressConnectedServiceIds);
  const suppressedServiceIds = Object.keys(parsed.bindingsByServiceId)
    .flatMap((serviceKey) => {
      const serviceId = suppressionByServiceKey.get(serviceKey);
      return serviceId ? [serviceId] : [];
    });
  const bindingsByServiceId = Object.fromEntries(
    Object.entries(parsed.bindingsByServiceId)
      .filter(([serviceKey]) => !suppressionByServiceKey.has(serviceKey)),
  );
  return {
    // Only Provider suppression that actually clears selected native intent
    // means explicit none. An originally empty selection keeps its distinct
    // Account-defaulting semantics.
    bindings: suppressedServiceIds.length > 0 && Object.keys(bindingsByServiceId).length === 0
      ? null
      : ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId }),
    suppressedServiceIds: Object.freeze(suppressedServiceIds),
  };
}

export type ProviderSpawnMaterializationResult =
  | Readonly<{
      ok: true;
      materialization: ComposedProviderBindingMaterialization;
      redactionLease: ProviderRedactionLease;
      sessionBindingMetadata: ProviderSpawnAuthorization['sessionBindingMetadata'];
    }>
  | Readonly<{ ok: false; error: ProviderErrorV1 }>;

type ProviderSpawnAuthorizationAttemptCommon<TAuthorization extends ProviderSpawnAuthorization> = Readonly<{
  authorization: TAuthorization;
  isRetainedAuthorizationCurrent: (
    input: RetainedManagedProviderAuthorizationCurrentnessCheck,
  ) => boolean;
  revalidateBeforeEffect: (signal?: AbortSignal) => Promise<Readonly<{ ok: true } | { ok: false; error: ProviderErrorV1 }>>;
  revalidateBeforeCommit: (signal?: AbortSignal) => Promise<Readonly<{ ok: true } | { ok: false; error: ProviderErrorV1 }>>;
  cleanupOnFailure: () => void;
  takeCleanupOnExit: () => (() => void) | null;
  transferLaunchMaterializationCleanupOwnership: () => void;
}>;

export type ProviderSpawnAuthorizationAttempt =
  | Readonly<
      ProviderSpawnAuthorizationAttemptCommon<ExternalProviderSpawnAuthorization>
      & {
        deployment: ExternalProviderSpawnAuthorization['deployment'];
        materializeAfterHooks: (sessionId?: string, isolatedNativeHomeSourceRoot?: string | null) => Promise<ProviderSpawnMaterializationResult>;
        backgroundTaskRequest?: BackgroundTaskBrokerRequest;
      }
    >
  | Readonly<
      ProviderSpawnAuthorizationAttemptCommon<ManagedProviderSpawnAuthorization>
      & {
        deployment: ManagedProviderSpawnAuthorization['deployment'];
        materializeManagedEndpoint: (input: Readonly<{
          normalizedUrl: string;
          downstreamBearer: string | null;
        }>) => Promise<ProviderSpawnMaterializationResult>;
      }
    >;

type ProviderSpawnAuthorizationAttemptInput<TAuthorization extends ProviderSpawnAuthorization> = Readonly<{
  initial: TAuthorization;
  signal?: AbortSignal;
  resolveCredential: () => ProviderCredentialPlaintextResultForSpawn;
  createBackgroundTaskRequest?: (authorization: ExternalProviderSpawnAuthorization) => BackgroundTaskBrokerRequest;
  materialize: (input: Readonly<{
    authorization: TAuthorization;
    binding: AgentProviderBindingResolvedFacts;
    credential: AgentProviderBindingCredential;
  }>) => Promise<AgentProviderBindingMaterializationV1>;
  materializationBaseDir: string;
  sessionId?: string;
  scope?: PluginExecutionScopeV1;
  isRetainedPolicyCurrent?: () => boolean;
  createRedactionLease?: typeof createProviderRedactionLease;
  nativeHome?: ProviderBindingNativeHomeContext;
}>;

export function createProviderSpawnAuthorizationAttempt(
  input: ProviderSpawnAuthorizationAttemptInput<ExternalProviderSpawnAuthorization>,
): Extract<ProviderSpawnAuthorizationAttempt, { deployment: { kind: 'external' } }>;
export function createProviderSpawnAuthorizationAttempt(
  input: ProviderSpawnAuthorizationAttemptInput<ManagedProviderSpawnAuthorization>,
): Extract<ProviderSpawnAuthorizationAttempt, { deployment: { kind: 'managedLocal' } }>;
export function createProviderSpawnAuthorizationAttempt(
  input: ProviderSpawnAuthorizationAttemptInput<ProviderSpawnAuthorization>,
): ProviderSpawnAuthorizationAttempt;
export function createProviderSpawnAuthorizationAttempt<
  TAuthorization extends ProviderSpawnAuthorization,
>(
  input: ProviderSpawnAuthorizationAttemptInput<TAuthorization>,
): ProviderSpawnAuthorizationAttempt {
  let composed: ComposedProviderBindingMaterialization | null = null;
  let exitComposed: ComposedProviderBindingMaterialization | null = null;
  let redactionLease: ProviderRedactionLease | null = null;
  let cleaned = false;
  let transferred = false;

  const isRetainedAuthorizationCurrent =
    createRetainedManagedProviderAuthorizationCurrentness({
      isRetainedPolicyCurrent: input.isRetainedPolicyCurrent ?? (() => false),
    });

  const cleanup = () => {
    if (cleaned || transferred) return;
    cleaned = true;
    const failures: unknown[] = [];
    try { composed?.cleanup?.(); } catch (error) { failures.push(error); }
    try { redactionLease?.close(); } catch (error) { failures.push(error); }
    composed = null;
    redactionLease = null;
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw Object.assign(
      new AggregateError(failures, 'Provider binding cleanup failed', { cause: failures[0] }),
      { failureCause: projectActionFailureCauseV1(failures[0]) },
    );
  };

  const cleanupAfterFailure = () => {
    try { cleanup(); }
    catch (error) { logProviderUnexpectedFailure('launch', error); }
  };

  // Admission decided authorization once. Later effect and commit points only
  // stop on the local cancel signal; a revocation applies to the next launch.
  const revalidate = async (signal?: AbortSignal): Promise<Readonly<{ ok: true } | { ok: false; error: ProviderErrorV1 }>> => {
    if (input.signal?.aborted || signal?.aborted) throw new ProviderOperationAbandonedError('cancelled');
    return { ok: true as const };
  };

  const materialize = async (params: Readonly<{
    binding: AgentProviderBindingResolvedFacts;
    credential: AgentProviderBindingCredential;
    sessionId?: string;
    isolatedNativeHomeSourceRoot?: string | null;
  }>): Promise<ProviderSpawnMaterializationResult> => {
    if (composed || redactionLease || cleaned || transferred) {
      throw new Error('Provider binding materialization attempt is single-use');
    }
    redactionLease = (input.createRedactionLease ?? createProviderRedactionLease)({
      values: [
        ...(params.credential.kind === 'apiKey'
          ? [...readProviderLaunchCredentialRedactionValues(
              params.credential.value,
              params.binding.runtimeCredentialTransport,
            ), ...(params.credential.additionalCredentials ?? []).flatMap(credential => readProviderLaunchCredentialRedactionValues(
              credential.value, params.binding.runtimeCredentialTransport?.additionalCredentials?.find(row => row.slotId === credential.slotId) ?? null,
            ))]
          : []),
      ],
    });
    try {
      const rawMaterialization = await input.materialize({
        authorization: input.initial,
        binding: params.binding,
        credential: params.credential,
      });
      composed = await composeProviderBindingMaterialization({
        materialization: rawMaterialization,
        materializationBaseDir: input.materializationBaseDir,
        // A fresh daemon launch commits its Session after authorization. Use
        // that identity at materialization, before the native child can write.
        sessionId: input.scope?.kind === 'session' ? input.scope.sessionId : input.sessionId ?? params.sessionId,
        nativeHome: input.nativeHome,
        isolatedNativeHomeSourceRoot: params.isolatedNativeHomeSourceRoot,
      });
      redactionLease.add(composed.additionalRedactionValues);
      return {
        ok: true as const,
        materialization: composed,
        redactionLease,
        sessionBindingMetadata: input.initial.sessionBindingMetadata,
      };
    } catch (error) {
      cleanupAfterFailure();
      if (error instanceof ProviderOperationAbandonedError || error instanceof Error && error.name === 'AbortError') throw error;
      const providerError = ProviderErrorV1Schema.safeParse(error);
      if (providerError.success) return { ok: false as const, error: providerError.data };
      return {
        ok: false as const,
        error: createProviderErrorV1('provider_materialization_failed', {
          connectionId: input.initial.ticket.connectionId,
          machineId: input.initial.ticket.machineId,
        }, error),
      };
    }
  };

  const common = {
    isRetainedAuthorizationCurrent,
    revalidateBeforeEffect: revalidate,
    revalidateBeforeCommit: revalidate,
    cleanupOnFailure: cleanup,
    transferLaunchMaterializationCleanupOwnership: () => {
      (composed ?? exitComposed)?.takeCleanupOwnership();
    },
    takeCleanupOnExit: () => {
      if (cleaned || transferred || (!composed && !redactionLease)) return null;
      transferred = true;
      const transferredComposed = composed;
      exitComposed = transferredComposed;
      const transferredRedaction = redactionLease;
      composed = null;
      redactionLease = null;
      let exitCleaned = false;
      return () => {
        if (exitCleaned) return;
        exitCleaned = true;
        const failures: unknown[] = [];
        try { transferredComposed?.cleanup?.(); } catch (error) { failures.push(error); }
        exitComposed = null;
        try { transferredRedaction?.close(); } catch (error) { failures.push(error); }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1) throw Object.assign(
          new AggregateError(failures, 'Provider binding cleanup failed', { cause: failures[0] }),
          { failureCause: projectActionFailureCauseV1(failures[0]) },
        );
      };
    },
  } satisfies Omit<
    ProviderSpawnAuthorizationAttemptCommon<ProviderSpawnAuthorization>,
    'authorization'
  >;

  if (isExternalProviderSpawnAuthorization(input.initial)) {
    const authorization = input.initial;
    return Object.freeze({
      ...common,
      deployment: authorization.deployment,
      authorization,
      ...(input.createBackgroundTaskRequest ? { backgroundTaskRequest: input.createBackgroundTaskRequest(authorization) } : {}),
      materializeAfterHooks: async (sessionId?: string, isolatedNativeHomeSourceRoot?: string | null) => {
      const current = await revalidate();
      if (!current.ok) return current;
      let resolvedCredential: ProviderCredentialPlaintextResultForSpawn;
      try {
        resolvedCredential = input.resolveCredential();
      } catch (error) {
        if (error instanceof ProviderOperationAbandonedError || error instanceof Error && error.name === 'AbortError') throw error;
        return {
          ok: false as const,
          error: createProviderErrorV1('provider_secret_missing', {
            connectionId: input.initial.ticket.connectionId,
            machineId: input.initial.ticket.machineId,
          }, error),
        };
      }
      if (!resolvedCredential.ok) return resolvedCredential;
      const credential: AgentProviderBindingCredential = resolvedCredential.credential.kind === 'none'
        ? { kind: 'none' }
        : {
            kind: 'apiKey',
            transport: authorization.binding.runtimeCredentialTransport!,
            value: resolvedCredential.credential.value,
            ...(resolvedCredential.credential.additionalCredentials ? { additionalCredentials: resolvedCredential.credential.additionalCredentials } : {}),
          };
        return materialize({ binding: authorization.binding, credential, sessionId, isolatedNativeHomeSourceRoot });
      },
    });
  }

  if (!isManagedProviderSpawnAuthorization(input.initial)) {
    throw new Error('Unknown Provider deployment kind');
  }
  const authorization = input.initial;
  return Object.freeze({
    ...common,
    deployment: authorization.deployment,
    authorization,
    materializeManagedEndpoint: async ({ normalizedUrl, downstreamBearer }) => {
      const current = await revalidate();
      if (!current.ok) return current;
      const runtimeCredentialTransport =
        authorization.binding.runtimeCredentialTransport;
      if (
        (runtimeCredentialTransport === null && downstreamBearer !== null)
        || (runtimeCredentialTransport !== null && !downstreamBearer)
      ) {
        return {
          ok: false as const,
          error: createProviderErrorV1('provider_materialization_failed', {
            connectionId: input.initial.ticket.connectionId,
            machineId: input.initial.ticket.machineId,
          }),
        };
      }
      let assessed: ReturnType<typeof assessProviderEndpoint>;
      try {
        assessed = assessProviderEndpoint(normalizedUrl);
      } catch (error) {
        return {
          ok: false as const,
          error: createProviderErrorV1('provider_endpoint_unavailable', {
            connectionId: input.initial.ticket.connectionId,
            machineId: input.initial.ticket.machineId,
          }, error),
        };
      }
      if (assessed.locality !== 'loopback') {
        return {
          ok: false as const,
          error: createProviderErrorV1('provider_endpoint_unavailable', {
            connectionId: input.initial.ticket.connectionId,
            machineId: input.initial.ticket.machineId,
          }),
        };
      }
      const binding: AgentProviderBindingResolvedFacts = {
        ...authorization.binding,
        endpoint: {
          ...authorization.binding.endpoint,
          normalizedUrl: assessed.normalizedUrl,
        },
      };
      return materialize({
        binding,
        credential: runtimeCredentialTransport === null
          ? { kind: 'none' }
          : {
              kind: 'apiKey',
              transport: runtimeCredentialTransport,
              value: downstreamBearer!,
            },
      });
    },
  });
}

export async function createRuntimeProviderSpawnAuthorizationAttempt(input: Readonly<{
  selection: ResolveProviderSpawnAuthorizationInput['selection'];
  sessionConfigOptionOverrides?: ResolveProviderSpawnAuthorizationInput['sessionConfigOptionOverrides'];
  reopensSession?: ResolveProviderSpawnAuthorizationInput['reopensSession'];
  machineId: string;
  agentTargetKey: string;
  agentId: string;
  lease: PluginRuntimeRegistryLease;
  getAccountSettingsSnapshot: () => ActiveAccountSettingsSnapshot | null;
  backgroundTaskDirect?: true;
  readBackgroundTaskUnavailable?: () => ProviderErrorV1 | null;
  /** A retained native runner has no startup authority for a new managed gateway. */
  externalDeploymentOnly?: true;
  localCandidateUrlsByConnectionId?: ResolveProviderSpawnAuthorizationInput['localCandidateUrlsByConnectionId'];
  runtimeModelDescriptor?:
    ResolveProviderSpawnAuthorizationInput['runtimeModelDescriptor'];
  runtimeStateStore?: Pick<ProviderRuntimeStateStore, 'read'>;
  readModelProjection?: ProviderRuntimeModelProjectionReader;
  materializationBaseDir: string;
  sessionId?: string;
  scope?: PluginExecutionScopeV1;
  resolveAddresses?: (hostname: string) => Promise<readonly string[]>;
  resolveManagedPurposeBindingIntent?: ResolveManagedProviderPurposeBindingIntent;
  managedPurposeBindingSnapshot?: QualifiedConnectedAccountPurposeBindingsV1;
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  /** Keys by reference which the Session itself is granted. They arrive with its birth, after this authorization. */
  sessionGrantedSecrets?: ReadonlyMap<string, string>;
  signal?: AbortSignal;
}>): Promise<Readonly<
  | { ok: true; attempt: ProviderSpawnAuthorizationAttempt; managedSourceModelCatalogs?: readonly ProviderManagedSourceModelCatalogV1[] }
  | { ok: false; error: ProviderErrorV1 }
>> {
  // Session/Run admission must not borrow an endpoint probe's wall cap. The
  // containing launch and transport owners retain their own lifetime policy.
  let admissionLifetime = createProviderOperationLifetime({ signal: input.signal });
  const authorizationId = randomUUID();
  const authorizationStartedAt = performance.now();
  const observePhase = async <T>(phase: 'catalog' | 'agent_activation' | 'dns' | 'purpose_bindings' | 'managed_runtime' | 'model_projection', work: () => Promise<T>): Promise<T> => {
    const startedAt = performance.now();
    const record = (status: 'started' | 'completed' | 'failed', reason?: string, detail?: ReturnType<typeof readNativeStartupFailureDetail>) => logger.infoFile('[PROVIDER] Spawn authorization phase', {
      authorizationId, connectionId: readSessionModelSelectionProviderConnectionId(input.selection), machineId: input.machineId,
      phase, status, durationMs: Math.round(performance.now() - startedAt),
      elapsedMs: Math.round(performance.now() - authorizationStartedAt), ...(reason ? { reason } : {}),
      ...detail,
    });
    record('started');
    try {
      const result = await work();
      record('completed');
      return result;
    } catch (error) {
      const parsed = ProviderErrorV1Schema.safeParse(error);
      record('failed', error instanceof ProviderOperationAbandonedError ? error.reason
        : parsed.success ? parsed.data.code : 'unclassified', readNativeStartupFailureDetail(error));
      throw error;
    }
  };
  // Reject only cold, locally definitive facts before activation can create an
  // executable plugin runtime or any downstream launch state.  A later fresh
  // resolution still owns dynamic prerequisites and can legitimately fail.
  const getAccountSettingsSnapshot = createAccountBoundProviderSnapshotReader(
    input.getAccountSettingsSnapshot,
  );
  let initialSnapshot = getAccountSettingsSnapshot();
  if (!initialSnapshot?.scopeKey) {
    return {
      ok: false,
      error: createProviderErrorV1('provider_connection_not_found', {
        connectionId: readSessionModelSelectionProviderConnectionId(input.selection) ?? undefined,
        machineId: input.machineId,
      }),
    };
  }
  const initialScopeKey = initialSnapshot.scopeKey;
  const catalog = initialSnapshot.providerConnectionsCatalog?.status === 'ready'
    ? initialSnapshot.providerConnectionsCatalog
    : await observePhase('catalog', () => awaitWithinProviderOperation(
        prepareProviderConnectionsCatalogForCli({
          expectedScopeKey: initialScopeKey, operationContext: input.savedSecretOperationContext, signal: input.signal,
        }), admissionLifetime));
  initialSnapshot = getAccountSettingsSnapshot();
  if (catalog.status !== 'ready' || !initialSnapshot) return { ok: false, error: createProviderCatalogAdmissionError(
    !initialSnapshot ? { status: 'unavailable', reason: 'scope-retired' } : catalog,
    { connectionId: readSessionModelSelectionProviderConnectionId(input.selection) ?? undefined, machineId: input.machineId },
  ) };
  const definitive = resolveProviderSpawnDefinitiveRejection({
    selection: input.selection.ref,
    agentTargetKey: input.agentTargetKey,
    agentId: input.agentId,
    providerSettings: readProviderSettingsForCli(initialSnapshot).settings,
    registry: input.lease.registry.contributes,
  });
  if (!definitive.ok) return definitive;

  const activationResults = await observePhase('agent_activation', () => awaitWithinProviderOperation(
    activateAgentRuntimeContributionOnDemand(
      input.lease.registry,
      input.agentId,
    ),
    admissionLifetime,
  ));
  const activationFailures = activationResults.filter((result) => (
    result.diagnostics.length > 0
    && !input.lease.registry.activatedPluginIds.has(result.pluginId)
  ));
  if (activationFailures.length > 0) {
    logger.warnLocalFile('[PROVIDER] Agent activation refused', {
      agentId: input.agentId,
      failures: activationFailures.map(result => ({
        pluginId: result.pluginId,
        diagnosticCodes: result.diagnostics.map(diagnostic => diagnostic.code),
      })),
    });
    return {
      ok: false,
      error: createProviderErrorV1('agent_error', {
        connectionId: readSessionModelSelectionProviderConnectionId(input.selection) ?? undefined,
        machineId: input.machineId,
      }),
    };
  }
  const registry = {
    providersByContributionKey:
      input.lease.registry.contributes.providersByContributionKey ?? new Map(),
  };
  const retirementSignal = input.lease.registry.agentRuntimesByAgentId.get(input.agentId)?.retirementSignal;
  if (retirementSignal) {
    admissionLifetime = createProviderOperationLifetime({
      signal: input.signal ? AbortSignal.any([input.signal, retirementSignal]) : retirementSignal,
    });
  }
  let managedPurposeBindingSnapshot = input.managedPurposeBindingSnapshot;
  let admittedSnapshot: ActiveAccountSettingsSnapshot | null = null;
  const resolveCurrent = async (): Promise<ProviderSpawnAuthorizationResult & Readonly<{
    managedSourceModelCatalogs?: readonly ProviderManagedSourceModelCatalogV1[];
  }>> => {
    const admittedCatalog = await readProviderSpawnCatalogSnapshot({
      readSnapshot: getAccountSettingsSnapshot, expectedScopeKey: initialScopeKey, lifetime: admissionLifetime,
      connectionId: readSessionModelSelectionProviderConnectionId(input.selection), machineId: input.machineId,
    });
    if (!admittedCatalog.ok) return admittedCatalog;
    let snapshot = admittedCatalog.snapshot;
    let admittedSavedSecretCatalog: RuntimeProviderSavedSecretAdmission | undefined;
    const providerSettings = readProviderSettingsForCli(snapshot).settings;
    const connectionId = readSessionModelSelectionProviderConnectionId(input.selection);
    if (connectionId === null) {
      return { ok: false, error: createProviderErrorV1('provider_connection_not_found') };
    }
    // The canonical collector skips Account-consented public configuration;
    // Machine consent still needs its named-private endpoint classification.
    const dnsEvidenceByEndpointUrl = await observePhase('dns', () => collectProviderConnectionDnsEvidence({
        connectionId, machineId: input.machineId, providerSettings, registry,
        ...(input.resolveAddresses ? { resolveAddresses: input.resolveAddresses } : {}), lifetime: admissionLifetime,
      }));
    const connectionResolution = resolveProviderConnectionForMachine({
      connectionId,
      machineId: input.machineId,
      providerSettings,
      registry,
      dnsEvidenceByEndpointUrl,
      requiresMachineGrant: snapshot.requiresMachineGrant,
      ...(input.localCandidateUrlsByConnectionId
        ? {
            localCandidateUrlsByConnectionId:
              input.localCandidateUrlsByConnectionId,
          }
        : {}),
    });
    if (connectionResolution.status === 'resolved') {
      const { record } = connectionResolution;
      if (input.externalDeploymentOnly && record.deployment.kind === 'managedLocal') {
        return { ok: false, error: createProviderErrorV1(record.authorization.authorized
          ? 'provider_switch_unsupported' : record.authorization.errorCode, { connectionId, machineId: input.machineId }) };
      }
      const admitted = await admitRuntimeProviderSavedSecret({
        connection: connectionResolution.record,
        providerSettings,
        snapshot,
        getAccountSettingsSnapshot,
        lifetime: admissionLifetime,
        grantedToSession: input.sessionGrantedSecrets !== undefined,
        ...(input.savedSecretOperationContext ? { operationContext: input.savedSecretOperationContext } : {}),
      });
      if (!admitted.ok) return admitted;
      snapshot = admitted.snapshot;
      admittedSavedSecretCatalog = admitted;
    }
    if (
      connectionResolution.status === 'resolved'
      && connectionResolution.record.deployment.kind === 'managedLocal'
    ) {
      const { authorization } = connectionResolution.record;
      if (!authorization.authorized) {
        return { ok: false, error: createProviderErrorV1(authorization.errorCode, { connectionId, machineId: input.machineId }) };
      }
      if (
        !input.resolveManagedPurposeBindingIntent
        && !managedPurposeBindingSnapshot
      ) {
        return {
          ok: false,
          error: createProviderErrorV1('provider_connection_invalid', {
            connectionId,
            machineId: input.machineId,
          }),
        };
      }
      if (!managedPurposeBindingSnapshot && input.resolveManagedPurposeBindingIntent) {
        const deployment = connectionResolution.record.deployment;
        const resolveBindingIntent = input.resolveManagedPurposeBindingIntent;
        try {
          managedPurposeBindingSnapshot =
            await observePhase('purpose_bindings', () => awaitAbortableWithinProviderOperation(signal => resolveManagedProviderPurposeBindingSnapshot({
              implementationIdentity:
                deployment.implementationIdentity,
              connectedAccounts:
                deployment.managedRuntime
                  .connectedAccounts,
              purposeBindingIntents:
                deployment.purposeBindingIntents,
              resolveBindingIntent,
              signal,
            }), admissionLifetime));
        } catch (error) {
          return {
            ok: false,
            error: providerManagedPurposeBindingError(error, {
              connectionId,
              machineId: input.machineId,
            }),
          };
        }
      }
    }
    let managedProviderRuntime:
      ResolveProviderSpawnAuthorizationInput['managedProviderRuntime'];
    if (
      connectionResolution.status === 'resolved'
      && connectionResolution.record.deployment.kind === 'managedLocal'
    ) {
      const acquireManagedProviderRuntime =
        input.lease.registry.acquireManagedProviderRuntime;
      const deployment = connectionResolution.record.deployment;
      if (!acquireManagedProviderRuntime) {
        return {
          ok: false,
          error: createProviderErrorV1('provider_connection_invalid', {
            connectionId,
            machineId: input.machineId,
          }),
        };
      }
      try {
        managedProviderRuntime =
          await observePhase('managed_runtime', () => awaitWithinProviderOperation(acquireManagedProviderRuntime(
            deployment.implementationIdentity,
          ), admissionLifetime)) ?? undefined;
      } catch (error) {
        if (error instanceof ProviderOperationAbandonedError || error instanceof Error && error.name === 'AbortError') throw error;
        return { ok: false, error: createProviderErrorV1('provider_connection_invalid', {
          connectionId, machineId: input.machineId,
        }, error) };
      }
      if (!managedProviderRuntime?.isCurrent()) {
        return {
          ok: false,
          error: createProviderErrorV1('provider_connection_invalid', {
            connectionId,
            machineId: input.machineId,
          }),
        };
      }
    }
    let additionalModelIds: readonly string[] | undefined;
    if (connectionResolution.status === 'resolved'
      && connectionResolution.record.deployment.kind === 'managedLocal') {
      try {
        additionalModelIds = Object.values(selectProviderSpawnRoleModels({
          adapter: readLeasedAgentProviderBindingAdapter({ lease: input.lease, agentId: input.agentId })?.adapter,
          configuredModels: connectionResolution.record.connection.roleModels,
        }) ?? {});
      } catch (error) {
        return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', {
          connectionId, machineId: input.machineId,
        }, error) };
      }
    }
    let runtimeModelObservation: ProviderRuntimeCatalogSelectionObservation | null;
    const readModelProjection = input.readModelProjection;
    try {
      runtimeModelObservation = await observePhase('model_projection', () => awaitAbortableWithinProviderOperation(signal => resolveProviderRuntimeCatalogSelectionObservation({
          selection: input.selection,
          machineId: input.machineId,
          accountSettings: snapshot.settings,
          accountSettingsScopeKey: snapshot.scopeKey,
          savedSecretResources: snapshot.savedSecretResources,
          savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot, {
            isCurrent: () => !admissionLifetime.signal?.aborted,
          }),
          providerSettings,
          registry,
          dnsEvidenceByEndpointUrl,
          ...(input.runtimeStateStore ? { runtimeStateStore: input.runtimeStateStore } : {}),
          ...(readModelProjection ? { readModelProjection: (request, signal) =>
            readModelProjection(request, signal, admittedSavedSecretCatalog) } : {}),
          signal,
          ...(additionalModelIds ? { additionalModelIds } : {}),
          ...(input.resolveManagedPurposeBindingIntent
            ? {
                resolveManagedPurposeBindingIntent:
                  input.resolveManagedPurposeBindingIntent,
              }
            : {}),
          ...(managedPurposeBindingSnapshot
            ? { managedPurposeBindingSnapshot }
            : {}),
          ...(input.localCandidateUrlsByConnectionId
            ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
            : {}),
        }), admissionLifetime));
    } catch (error) {
      if (error instanceof ProviderOperationAbandonedError || error instanceof Error && error.name === 'AbortError') throw error;
      const parsed = ProviderErrorV1Schema.safeParse(error);
      return { ok: false, error: parsed.success ? parsed.data : createProviderErrorV1('provider_endpoint_unavailable', {
        connectionId, machineId: input.machineId,
      }, error) };
    }
    const remotePlacement = connectionResolution.status === 'resolved'
      && connectionResolution.record.deployment.kind === 'managedLocal'
      && isRemoteProviderGatewayPlacement(connectionResolution.record.connection.gatewayPlacement, input.machineId);
    const runtimeModelDescriptor =
      remotePlacement ? runtimeModelObservation?.model ?? null
        : input.runtimeModelDescriptor ?? runtimeModelObservation?.model ?? null;
    const authorizationInput: Parameters<typeof prepareProviderSpawnAuthorization>[0] = {
      selection: input.selection,
      ...(input.sessionConfigOptionOverrides ? { sessionConfigOptionOverrides: input.sessionConfigOptionOverrides } : {}),
      ...(input.reopensSession ? { reopensSession: true } : {}),
      machineId: input.machineId,
      agentTargetKey: input.agentTargetKey,
      agentId: input.agentId,
      accountSettings: snapshot.settings,
      savedSecretResources: snapshot.savedSecretResources,
      providerSettings,
      registry,
      dnsEvidenceByEndpointUrl,
      requiresMachineGrant: snapshot.requiresMachineGrant,
      lease: input.lease,
      ...(managedProviderRuntime ? { managedProviderRuntime } : {}),
      ...(managedPurposeBindingSnapshot ? { managedPurposeBindingSnapshot } : {}),
      ...(input.localCandidateUrlsByConnectionId
        ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
        : {}),
      ...(runtimeModelDescriptor ? { runtimeModelDescriptor } : {}),
      ...(runtimeModelObservation?.additionalModels
        ? { runtimeAdditionalModelDescriptors: runtimeModelObservation.additionalModels }
        : {}),
      ...(runtimeModelObservation?.catalogObserved
        ? { runtimeCatalogSnapshotExists: true }
        : {}),
    };
    const prepared = prepareProviderSpawnAuthorization(authorizationInput);
    if (!prepared.ok) return prepared;
    if (prepared.companion) {
      const admitted = await admitRuntimeProviderSavedSecret({
        ...prepared.companion, providerSettings, snapshot, getAccountSettingsSnapshot, lifetime: admissionLifetime,
        grantedToSession: input.sessionGrantedSecrets !== undefined,
        ...(admittedSavedSecretCatalog ? { admittedPrimaryCredential: admittedSavedSecretCatalog } : {}),
        ...(input.savedSecretOperationContext ? { operationContext: input.savedSecretOperationContext } : {}),
      });
      if (!admitted.ok) return admitted;
      snapshot = admitted.snapshot;
    }
    const authorization = prepared.authorize({
      accountSettings: snapshot.settings, savedSecretResources: snapshot.savedSecretResources,
      savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot, {
        isCurrent: () => !admissionLifetime.signal?.aborted,
      }) });
    if (!authorization.ok) return authorization;
    admittedSnapshot = snapshot;
    const modelLoadTarget = connectionResolution.status === 'resolved'
      ? resolveProviderModelLoadTarget(connectionResolution.record)
      : null;
    const modelLoadPreflight = evaluateProviderModelLoadPreflight({
      descriptor: modelLoadTarget?.status === 'available' ? modelLoadTarget.descriptor : null,
      loadState: runtimeModelObservation?.loadState ?? 'unknown',
    });
    if (modelLoadPreflight.status === 'blocked') {
      return {
        ok: false,
        error: createProviderErrorV1('provider_model_unloaded', {
          connectionId,
          machineId: input.machineId,
          modelLoadAvailable: true,
        }),
      };
    }
    const managedSourceModelCatalogs = runtimeModelObservation?.managedSourceModelCatalogs;
    return managedSourceModelCatalogs === undefined ? authorization : { ...authorization, managedSourceModelCatalogs };
  };
  const initial = await resolveCurrent();
  if (!initial.ok) return initial;
  const credentialReference = initial.authorization.credentialReference;
  let savedSecretMaterializer: SavedSecretMaterializerV1 | undefined;
  try {
    savedSecretMaterializer = admittedSnapshot && credentialReference.kind === 'apiKey' && !input.sessionGrantedSecrets
      ? await acquireSavedSecretMaterializerForOperation({
      snapshot: admittedSnapshot,
      references: [{ ref: credentialReference.secretId }, ...(credentialReference.additionalCredentials ?? []).map(row => ({ ref: row.secretId }))],
      operationContext: input.savedSecretOperationContext,
      secretSources: input.lease.registry.secretSources,
      signal: admissionLifetime.signal,
      isCurrent: () => getAccountSettingsSnapshot()?.scopeKey === initialScopeKey && !admissionLifetime.signal?.aborted,
      }) : undefined;
  } catch (error) {
    if (error instanceof ProviderOperationAbandonedError || error instanceof Error && error.name === 'AbortError') throw error;
    return { ok: false, error: providerSavedSecretAdmissionError(error, {
      connectionId: initial.authorization.ticket.connectionId, machineId: input.machineId,
    }) };
  }
  const retainedManagedRuntimeBindingBasis =
    isManagedProviderSpawnAuthorization(initial.authorization)
      ? projectProviderRuntimeBindingBasis(initial.authorization)
      : null;
  const isManagedRetainedAuthorizationCurrent = (): boolean => {
    if (!isManagedProviderSpawnAuthorization(initial.authorization)) {
      return false;
    }
    const snapshot = getAccountSettingsSnapshot();
    if (snapshot?.providerConnectionsCatalog?.status !== 'ready' || !retainedManagedRuntimeBindingBasis) return false;
    const providerSettings = readProviderSettingsForCli(snapshot).settings;
    return isRetainedManagedProviderSettingsGrantCurrent({
      machineId: input.machineId,
      providerSettings,
      runtimeBindingBasis: retainedManagedRuntimeBindingBasis,
    });
  };
  return {
    ok: true,
    ...(initial.managedSourceModelCatalogs === undefined ? {} : { managedSourceModelCatalogs: initial.managedSourceModelCatalogs }),
    attempt: createProviderSpawnAuthorizationAttempt({
      initial: initial.authorization,
      nativeHome: readLeasedAgentProviderNativeHome({ lease: input.lease, agentId: input.agentId }),
      signal: admissionLifetime.signal,
      ...(input.backgroundTaskDirect ? { createBackgroundTaskRequest: authorization => bindExternalBackgroundTaskBrokerRequest({
        authorization, signal: admissionLifetime.signal,
        isCurrent: () => getAccountSettingsSnapshot()?.scopeKey === initialScopeKey && !admissionLifetime.signal?.aborted,
        readUnavailable: input.readBackgroundTaskUnavailable,
        acquireRequestCredential: async signal => {
          if (authorization.credentialReference.kind === 'none') return createHeaderlessBackgroundTaskCredentialLease();
          const transport = authorization.binding.runtimeCredentialTransport;
          if (!transport || !savedSecretMaterializer) throw createProviderErrorV1('provider_credential_transport_unavailable');
          const result = await resolveRuntimeProviderCredential({
            credentialRef: { connectionId: authorization.ticket.connectionId, machineId: input.machineId,
              reference: authorization.credentialReference, transport, protocol: authorization.binding.endpoint.protocol,
              admittedSnapshot: admittedSnapshot ?? undefined },
            getAccountSettingsSnapshot, signal, resolveSavedSecretMaterializer: async () => savedSecretMaterializer,
          });
          if (!result.ok) throw result.error;
          return result.lease;
        },
      }) } : {}),
      resolveCredential: () => {
        const snapshot = admittedSnapshot;
        if (!snapshot || getAccountSettingsSnapshot()?.scopeKey !== initialScopeKey) {
          return {
            ok: false,
            error: createProviderErrorV1('provider_authorization_changed', {
              connectionId: initial.authorization.ticket.connectionId,
              machineId: input.machineId,
            }),
          };
        }
        const { sessionGrantedSecrets } = input;
        if (sessionGrantedSecrets && credentialReference.kind === 'apiKey') {
          const value = sessionGrantedSecrets.get(credentialReference.secretId);
          const additional = (credentialReference.additionalCredentials ?? []).map(({ slotId, secretId }) =>
            ({ slotId, value: sessionGrantedSecrets.get(secretId) ?? '' }));
          if (!value || additional.some(row => !row.value)) return { ok: false, error: createProviderErrorV1('provider_secret_missing', {
            connectionId: initial.authorization.ticket.connectionId, machineId: input.machineId }) };
          return { ok: true, credential: { kind: 'apiKey', value, ...(additional.length ? { additionalCredentials: additional } : {}) } };
        }
        return resolveProviderCredentialPlaintext({
          reference: initial.authorization.credentialReference,
          accountSettings: snapshot.settings,
          savedSecretResources: snapshot.savedSecretResources,
          settingsSecretsReadKeys: snapshot.settingsSecretsReadKeys,
          savedSecretMaterializer: savedSecretMaterializer ?? null,
          connectionId: initial.authorization.ticket.connectionId,
          machineId: input.machineId,
        });
      },
      materialize: ({ authorization, binding, credential }) => materializeLeasedAgentProviderBinding({
        lease: input.lease,
        agentId: input.agentId,
        binding,
        prepared: authorization.prepared,
        credential,
      }),
      materializationBaseDir: input.materializationBaseDir,
      ...(input.scope ? { scope: input.scope } : { sessionId: input.sessionId }),
      isRetainedPolicyCurrent: isManagedRetainedAuthorizationCurrent,
    }),
  };
}
