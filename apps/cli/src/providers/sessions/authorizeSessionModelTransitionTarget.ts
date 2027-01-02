import { join } from 'node:path';

import { projectAgentSessionProviderBindingV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { isModelRefGrantedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { CallerInputConstraintsV1, ModelSelectionApplyPolicy, ProviderBoundModelRef, ProviderModelDescriptorV1, ProviderRuntimeBindingBasisV1, QualifiedConnectedAccountPurposeBindingsV1, SessionModelSelectionV1, SessionProviderBindingMetadataV1 } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { SessionModelRefSchema, projectSessionModelRefToExecutionModelSelection, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';

import { configuration } from '@/configuration';
import { readStoredCredentials } from '@/persistence';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountScopedProviderModelProjectionReader } from '../modelManagement/remoteProjection';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import {
  getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createProviderRuntimeStateStore } from '@/providers/runtimeState';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { LentProviderAuthorization } from '@/daemon/providers/lentProvider';
import { createRuntimeProviderSpawnAuthorizationAttempt } from '@/providers/spawn/authorize';
import { resolveProviderRuntimeCatalogSelectionObservation, type ProviderRuntimeModelProjectionReader } from '../spawn/runtimeCatalog';
import { readProviderSettingsForCli } from '../settings/read';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ProviderManagedSourceModelCatalogV1 } from '@happier-dev/protocol/rpc/providers';

import {
  activeProviderBindingMetadataMatchesRuntimeBasis,
  resolveProviderAuthorizationApplyPolicyForActiveBinding,
  sameProviderRuntimeBindingBasis,
} from './providerAuthorizationApplyPolicy';
import { projectProviderRuntimeBindingBasis } from '../spawn/runtimeBindingBasis';
import type { AuthorizedSessionModelTransitionTarget } from './sessionModelTransitionCoordinator';

function modelSelection(ref: ProviderBoundModelRef): SessionModelSelectionV1 {
  return { v: 1, updatedAt: Date.now(), ref };
}

export type SessionModelTransitionAuthorizationRoute =
  | Readonly<{ kind: 'restart' }>
  | Readonly<{
      kind: 'authorize_same_binding';
      managedPurposeBindingSnapshot?:
        NonNullable<
          AuthorizedSessionModelTransitionTarget['sessionBindingMetadata']
        >['managedPurposeBindings'];
    }>;

export type SessionModelTransitionAuthorizer = ((
  selection: ProviderBoundModelRef,
  callerInputConstraints?: CallerInputConstraintsV1,
  signal?: AbortSignal,
) => Promise<AuthorizedSessionModelTransitionTarget>) & Readonly<{
  bindCurrentAuthorizationProof: (
    target: AuthorizedSessionModelTransitionTarget,
  ) => AuthorizedSessionModelTransitionTarget;
}>;

export type SessionModelTransitionProviderTargetAuthorization = Readonly<{
  selection: ProviderBoundModelRef & Readonly<{ providerConnectionId: string }>;
  policy: ModelSelectionApplyPolicy;
  model: ProviderModelDescriptorV1;
  sessionBindingMetadata: SessionProviderBindingMetadataV1;
  runtimeBindingBasis: ProviderRuntimeBindingBasisV1;
  managedSourceModelCatalogs?: readonly ProviderManagedSourceModelCatalogV1[];
}>;

export type SessionModelTransitionProviderTargetAuthorizer = ((
  input: Readonly<{
    selection: ProviderBoundModelRef & Readonly<{ providerConnectionId: string }>;
    activeSelection: ProviderBoundModelRef;
    activeSessionBindingMetadata: SessionProviderBindingMetadataV1;
    managedPurposeBindingSnapshot?: QualifiedConnectedAccountPurposeBindingsV1;
  }>,
  signal?: AbortSignal,
) => Promise<SessionModelTransitionProviderTargetAuthorization>) & Readonly<{
  refresh?: (
    input: Pick<Extract<import('@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol').AgentRuntimeDaemonServiceOperationV1,
      { kind: 'model_transition.refresh' }>, 'selection' | 'connectedAccountBinding'>,
    signal?: AbortSignal,
  ) => Promise<'accepted' | 'unchanged'>;
}>;

export function resolveDaemonSessionModelTransitionAuthority(params: Readonly<{
  trackedAgentId: string | null;
  authorizedAgentId?: string | null;
  trackedSelection: SessionModelRef | null;
  trackedSessionBindingMetadata:
    SessionProviderBindingMetadataV1 | null;
  requestAgentId: string;
  requestedSelection:
    Parameters<SessionModelTransitionProviderTargetAuthorizer>[0]['selection'];
}>): Readonly<{
  agentId: string;
  agentTargetKey: string;
  input: Parameters<SessionModelTransitionProviderTargetAuthorizer>[0];
}> {
  const trackedAgentId = params.trackedAgentId
    ?? params.authorizedAgentId
    ?? null;
  // Spawn intent can be V1 or V2; this same-binding operation is Account-only.
  // The canonical projection keeps Team custody separate from its native tuple.
  const trackedSelection = params.trackedSelection === null ? null
    : projectSessionModelRefToExecutionModelSelection(
      SessionModelRefSchema.parse(params.trackedSelection),
    ).modelSelection ?? null;
  const trackedMetadata = params.trackedSessionBindingMetadata;
  if (
    trackedAgentId === null
    || trackedAgentId !== params.requestAgentId
    || trackedSelection === null
    || !('providerConnectionId' in trackedSelection)
    || trackedSelection.providerConnectionId === null
    || params.requestedSelection.agentTargetKey
      !== trackedSelection.agentTargetKey
    || params.requestedSelection.providerConnectionId
      !== trackedSelection.providerConnectionId
    || trackedMetadata === null
    || !activeProviderBindingMetadataMatchesRuntimeBasis({
      activeSelection: trackedSelection,
      activeSessionBindingMetadata: trackedMetadata,
    })
  ) {
    const code = 'session_model_transition_daemon_authority_mismatch';
    throw Object.assign(new Error(code), { code });
  }
  return {
    agentId: trackedAgentId,
    agentTargetKey: trackedSelection.agentTargetKey,
    input: {
      selection: {
        ...trackedSelection,
        modelId: params.requestedSelection.modelId,
      },
      activeSelection: trackedSelection,
      activeSessionBindingMetadata: trackedMetadata,
      ...(trackedMetadata.managedPurposeBindings
        ? {
            managedPurposeBindingSnapshot:
              trackedMetadata.managedPurposeBindings,
          }
        : {}),
    },
  };
}

export async function authorizeDaemonSessionModelTransitionProviderTarget(
  params: Parameters<typeof resolveDaemonSessionModelTransitionAuthority>[0]
    & Readonly<{
      authorizeProviderTarget(
        authority: ReturnType<
          typeof resolveDaemonSessionModelTransitionAuthority
        >,
      ): Promise<SessionModelTransitionProviderTargetAuthorization>;
    }>,
): Promise<Omit<SessionModelTransitionProviderTargetAuthorization, 'managedSourceModelCatalogs'>> {
  const authority = resolveDaemonSessionModelTransitionAuthority(params);
  // What a gateway's sources listed serves the daemon's own launch; the runner's closed answer has no such field.
  const { managedSourceModelCatalogs: _managedSourceModelCatalogs, ...authorization } =
    await params.authorizeProviderTarget(authority);
  return authorization;
}

export async function authorizeSessionModelTransitionProviderTargetWithLease(
  params: Readonly<{
    sessionId: string;
    machineId: string;
    agentId: string;
    agentTargetKey: string;
    lease: PluginRuntimeRegistryLease;
    signal?: AbortSignal;
    savedSecretOperationContext?: SavedSecretOperationContextV1;
    readModelProjection?: ProviderRuntimeModelProjectionReader;
    /** The person's sign-in isn't here: what they lent is the whole answer, and no Account is read. */
    lent?: LentProviderAuthorization;
    input: Parameters<SessionModelTransitionProviderTargetAuthorizer>[0];
  }>,
): Promise<SessionModelTransitionProviderTargetAuthorization> {
  const runtimeStateStore = createProviderRuntimeStateStore({
    happyHomeDir: configuration.happyHomeDir,
    machineId: params.machineId,
  });
  const requester = params.savedSecretOperationContext;
  const { lent } = params;
  const readSnapshot = lent ? () => lent.accountSettingsSnapshot : requester?.readSnapshot ?? getActiveAccountSettingsSnapshot;
  const accountLifetime = requester ? undefined : getActiveAccountSettingsSnapshotLifetimeToken();
  const result = await createRuntimeProviderSpawnAuthorizationAttempt({
    signal: params.signal,
    selection: modelSelection(params.input.selection),
    machineId: params.machineId,
    agentTargetKey: params.agentTargetKey,
    agentId: params.agentId,
    lease: params.lease,
    getAccountSettingsSnapshot: readSnapshot,
    ...(requester ? { savedSecretOperationContext: requester } : {}),
    ...(lent ? { sessionGrantedSecrets: lent.grantedProviderSecrets } : {}),
    runtimeStateStore,
    readModelProjection: lent ? undefined : params.readModelProjection ?? createAccountScopedProviderModelProjectionReader({
      serverUrl: requester?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
      readCredentials: requester ? async () => requester.credentials : readStoredCredentials,
      readAccountSettingsSnapshot: async () => readSnapshot(),
      isCurrent: requester ? () => requester.isCurrent(params.signal)
        : () => getActiveAccountSettingsSnapshotLifetimeToken() === accountLifetime,
    }),
    materializationBaseDir: join(
      configuration.happyHomeDir,
      'providers',
      'materialized',
    ),
    sessionId: params.sessionId,
    ...(params.input.managedPurposeBindingSnapshot
      ? {
          managedPurposeBindingSnapshot:
            params.input.managedPurposeBindingSnapshot,
        }
      : {}),
  });
  if (!result.ok) {
    throw Object.assign(new Error(result.error.code), result.error);
  }
  try {
    const authorization = result.attempt.authorization;
    return {
      selection: {
        agentTargetKey: authorization.binding.agentTargetKey,
        providerConnectionId: ProviderConnectionIdSchema.parse(
          authorization.binding.selection.connectionId,
        ),
        modelId: authorization.binding.selection.model.id,
      },
      policy: resolveProviderAuthorizationApplyPolicyForActiveBinding({
        activeSelection: params.input.activeSelection,
        activeSessionBindingMetadata:
          params.input.activeSessionBindingMetadata,
        next: authorization,
      }),
      model: authorization.binding.selection.model,
      sessionBindingMetadata: authorization.sessionBindingMetadata,
      runtimeBindingBasis:
        projectProviderRuntimeBindingBasis(authorization),
      ...(result.managedSourceModelCatalogs === undefined ? {} : { managedSourceModelCatalogs: result.managedSourceModelCatalogs }),
    };
  } finally {
    result.attempt.cleanupOnFailure();
  }
}

/** An adopted local Gateway opens a new consumer using only its current stored observation. */
export async function readRetainedSessionManagedSourceModelCatalogs(input: Readonly<{
  selection: Parameters<typeof resolveProviderRuntimeCatalogSelectionObservation>[0]['selection'];
  machineId: string;
  lease: PluginRuntimeRegistryLease;
  snapshot: ActiveAccountSettingsSnapshot | null;
  runtimeBindingBasis: ProviderRuntimeBindingBasisV1;
  signal: AbortSignal;
}>): Promise<readonly ProviderManagedSourceModelCatalogV1[] | undefined> {
  const { snapshot, runtimeBindingBasis, machineId, signal } = input;
  if (snapshot?.providerConnectionsCatalog?.status !== 'ready'
    || runtimeBindingBasis.deployment.kind !== 'managedLocal') return undefined;
  signal.throwIfAborted();
  const observation = await resolveProviderRuntimeCatalogSelectionObservation({
    selection: input.selection,
    machineId,
    accountSettings: snapshot.settings,
    accountSettingsScopeKey: snapshot.scopeKey,
    savedSecretResources: snapshot.savedSecretResources,
    savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot),
    providerSettings: readProviderSettingsForCli(snapshot).settings,
    registry: { providersByContributionKey: input.lease.registry.contributes.providersByContributionKey ?? new Map() },
    dnsEvidenceByEndpointUrl: new Map(),
    runtimeStateStore: createProviderRuntimeStateStore({ happyHomeDir: configuration.happyHomeDir, machineId }),
    managedPurposeBindingSnapshot: runtimeBindingBasis.deployment.purposeBindings,
    retainedManagedBindingBasis: runtimeBindingBasis,
    signal,
  });
  signal.throwIfAborted();
  return observation?.managedSourceModelCatalogs;
}

export function resolveSessionModelTransitionAuthorizationRoute(
  active: AuthorizedSessionModelTransitionTarget,
  selection: ProviderBoundModelRef,
): SessionModelTransitionAuthorizationRoute {
  if (
    selection.providerConnectionId === null
    || active.selection.providerConnectionId === null
    || active.selection.providerConnectionId
      !== selection.providerConnectionId
  ) {
    return { kind: 'restart' };
  }
  const metadata = active.sessionBindingMetadata;
  const basis = metadata?.runtimeBindingBasis;
  if (
    !metadata
    || !basis
    || active.runtimeBindingBasis === null
    || !sameProviderRuntimeBindingBasis(
      active.runtimeBindingBasis,
      basis,
    )
    || basis.agentTargetKey !== active.selection.agentTargetKey
    || basis.connectionId !== active.selection.providerConnectionId
  ) {
    return { kind: 'restart' };
  }
  if (basis.deployment.kind === 'external') {
    return { kind: 'authorize_same_binding' };
  }
  const snapshot = metadata.managedPurposeBindings;
  if (!snapshot) return { kind: 'restart' };
  return {
    kind: 'authorize_same_binding',
    managedPurposeBindingSnapshot: snapshot,
  };
}

export function createSessionModelTransitionAuthorizer(params: Readonly<{
  signal?: AbortSignal;
  sessionId: string;
  machineId: string;
  agentId: string;
  agentTargetKey: string;
  nativeModelApplyPolicy: Extract<
    AuthorizedSessionModelTransitionTarget['policy'],
    'live' | 'restart_session' | 'unsupported'
  >;
  readActiveTarget: () => AuthorizedSessionModelTransitionTarget;
  authorizeProviderTarget?: SessionModelTransitionProviderTargetAuthorizer;
}>): SessionModelTransitionAuthorizer {
  const authorizeProviderTargetLocally:
    SessionModelTransitionProviderTargetAuthorizer = async (input, signal) => {
      const lease = await acquireAuthoritativePluginRuntimeRegistryLease({
        happyHomeDir: configuration.happyHomeDir,
      });
      try {
        return await authorizeSessionModelTransitionProviderTargetWithLease({
          signal,
          sessionId: params.sessionId,
          machineId: params.machineId,
          agentId: params.agentId,
          agentTargetKey: params.agentTargetKey,
          lease,
          input,
        });
      } finally {
        await lease.release();
      }
    };
  const authorizeProviderTarget =
    params.authorizeProviderTarget ?? authorizeProviderTargetLocally;
  const authorizationSignal = (inputSignal?: AbortSignal): AbortSignal | undefined =>
    params.signal && inputSignal ? AbortSignal.any([params.signal, inputSignal]) : inputSignal ?? params.signal;

  const bindCurrentAuthorizationProof = (
    target: AuthorizedSessionModelTransitionTarget,
  ): AuthorizedSessionModelTransitionTarget => {
    if (target.providerBinding?.source?.kind === 'connected_account') return target;
    if (target.selection.providerConnectionId === null) {
      return {
        ...target,
        revalidateBeforeEffect: async () => true,
      };
    }
    const metadata = target.sessionBindingMetadata;
    const managedPurposeBindingSnapshot =
      metadata?.managedPurposeBindings;
    return {
      ...target,
      revalidateBeforeEffect: async (signal) => {
        if (
          target.providerBinding === null
          || metadata === null
          || target.runtimeBindingBasis === null
        ) {
          return false;
        }
        const refreshed = await authorizeProviderTarget({
          selection: target.selection as ProviderBoundModelRef & Readonly<{
            providerConnectionId: string;
          }>,
          activeSelection: target.selection,
          activeSessionBindingMetadata: metadata,
          ...(managedPurposeBindingSnapshot
            ? { managedPurposeBindingSnapshot }
            : {}),
        }, authorizationSignal(signal));
        // The apply policy describes switching to a new target, also for an Agent
        // that can't switch at all; it says nothing about this materialized route.
        return refreshed.selection.agentTargetKey
            === target.selection.agentTargetKey
          && refreshed.selection.providerConnectionId
            === target.selection.providerConnectionId
          && refreshed.selection.modelId === target.selection.modelId
          && sameProviderRuntimeBindingBasis(target.runtimeBindingBasis, refreshed.runtimeBindingBasis)
          && metadata.bindingSecurityFingerprint
            === refreshed.sessionBindingMetadata.bindingSecurityFingerprint;
      },
    };
  };

  const authorizeSelection = async (
    selection: ProviderBoundModelRef,
    callerInputConstraints?: CallerInputConstraintsV1,
    signal?: AbortSignal,
  ): Promise<AuthorizedSessionModelTransitionTarget> => {
    if (callerInputConstraints && !isModelRefGrantedV1(callerInputConstraints, selection)) {
      throw new Error('model_not_granted');
    }
    const active = params.readActiveTarget();
    const restartTarget = (): AuthorizedSessionModelTransitionTarget => ({
      selection,
      policy: 'restart_session',
      providerBinding: null,
      sessionBindingMetadata: null,
      runtimeBindingBasis: null,
      revalidateBeforeEffect: async () => false,
    });
    // A source-backed native ref keeps the custody admitted for this Session.
    // A different model needs a fresh launch to acquire its managed endpoint.
    if (active.providerBinding?.source?.kind === 'connected_account') {
      return active.selection.agentTargetKey === selection.agentTargetKey
        && active.selection.providerConnectionId === selection.providerConnectionId
        && active.selection.modelId === selection.modelId
        ? active : restartTarget();
    }
    if (selection.providerConnectionId === null) {
      const appliedTeamModel = active.readAppliedTeamCredentialModel ? active.readAppliedTeamCredentialModel() : null;
      return bindCurrentAuthorizationProof({
        selection,
        policy: active.selection.providerConnectionId === null && appliedTeamModel === null
          ? params.nativeModelApplyPolicy
          : 'restart_session',
        providerBinding: null,
        sessionBindingMetadata: null,
        runtimeBindingBasis: null,
        revalidateBeforeEffect: async () => true,
      });
    }

    const route = resolveSessionModelTransitionAuthorizationRoute(
      active,
      selection,
    );
    if (route.kind === 'restart') return restartTarget();
    const activeBindingMetadata = active.sessionBindingMetadata!;
    const managedPurposeBindingSnapshot =
      route.managedPurposeBindingSnapshot;

    let nextAuthorization:
      SessionModelTransitionProviderTargetAuthorization;
    try {
      nextAuthorization = await authorizeProviderTarget({
        selection: selection as ProviderBoundModelRef & Readonly<{
          providerConnectionId: string;
        }>,
        activeSelection: active.selection,
        activeSessionBindingMetadata: activeBindingMetadata,
        ...(managedPurposeBindingSnapshot
          ? { managedPurposeBindingSnapshot }
          : {}),
      }, authorizationSignal(signal));
    } catch (error) {
      if (
        error instanceof Error
        && (error.message === 'provider_connection_invalid'
          // No Agent is open, as after a refused reopen: opening it again authorizes the selection.
          || (error as { code?: unknown }).code === 'RUNNER_AGENT_SESSION_RUNTIME_SOURCE_MISSING')
      ) {
        return restartTarget();
      }
      throw error;
    }

    if (
      nextAuthorization.selection.agentTargetKey
        !== selection.agentTargetKey
      || nextAuthorization.selection.providerConnectionId
        !== selection.providerConnectionId
      || nextAuthorization.selection.modelId !== selection.modelId
    ) {
      throw new Error(
        'session_model_transition_authorized_selection_mismatch',
      );
    }
    const policy = nextAuthorization.policy;
    const nextBasis = nextAuthorization.runtimeBindingBasis;
    const activeProviderBinding = active.providerBinding;
    const activeMetadataRuntimeBindingBasis =
      activeBindingMetadata.runtimeBindingBasis;
    const exactActiveSelection =
      active.selection.agentTargetKey === selection.agentTargetKey
      && active.selection.providerConnectionId
        === selection.providerConnectionId
      && active.selection.modelId === selection.modelId;
    const retainExactActivePublishedBindingFacts =
      exactActiveSelection
      && activeProviderBinding !== null
      && activeProviderBinding.connectionId
        === selection.providerConnectionId
      && activeProviderBinding.model.id === selection.modelId
      && active.runtimeBindingBasis !== null
      && activeMetadataRuntimeBindingBasis !== undefined
      && sameProviderRuntimeBindingBasis(
        active.runtimeBindingBasis,
        nextBasis,
      );
    const activeMaterialization =
      activeProviderBinding?.materialization ?? null;
    let sessionBindingMetadata =
      nextAuthorization.sessionBindingMetadata;
    if (retainExactActivePublishedBindingFacts) {
      const retainedMetadata = {
        ...nextAuthorization.sessionBindingMetadata,
        runtimeBindingBasis: activeMetadataRuntimeBindingBasis,
      };
      if (activeBindingMetadata.managedPurposeBindings) {
        retainedMetadata.managedPurposeBindings =
          activeBindingMetadata.managedPurposeBindings;
      } else {
        delete retainedMetadata.managedPurposeBindings;
      }
      sessionBindingMetadata = retainedMetadata;
    }
    return bindCurrentAuthorizationProof({
      selection,
      policy,
      providerBinding: (
        policy === 'live'
        || retainExactActivePublishedBindingFacts
      ) && activeMaterialization
        ? projectAgentSessionProviderBindingV1({
            metadata: sessionBindingMetadata,
            materialization: activeMaterialization,
          })
        : null,
      sessionBindingMetadata,
      runtimeBindingBasis: retainExactActivePublishedBindingFacts
        ? active.runtimeBindingBasis
        : nextBasis,
      revalidateBeforeEffect: async () => false,
    });
  };

  return Object.assign(authorizeSelection, {
    bindCurrentAuthorizationProof,
  });
}
