import type { RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { isPidPresent } from '@happier-dev/cli-common/process';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';
import {
  verifyAgentRuntimeSessionBridgeToken,
  type ForegroundAgentRuntimeBootstrapAuthorization,
  type AgentRuntimeDaemonServiceAuthorityRunnerIdentity,
} from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import type {
  BirthPending,
  BirthResult,
  ForegroundPendingBirthRequestV1,
  ForegroundAgentRuntimeAdmissionOwnerRequestV1,
  ForegroundAgentRuntimeAdmissionResponseV1,
  ForegroundAgentRuntimeClaimRequestV1,
  ForegroundAgentRuntimeClaimResponseV1,
  ForegroundAgentRuntimeSessionOptionsRequestV1,
  ForegroundAgentRuntimeSessionOptionsResponseV1,
} from '@/daemon/agentRuntime/foregroundAdmissionContract';
import { pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import type { ProviderErrorV1 } from '@happier-dev/protocol';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import type { AgentSessionRunnerBindingV1 } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import type {
  RunnerManagedDependencyRetentionV1,
} from '@/plugins/runtime/runner/runnerManagedDependencyRetention';
import type { AgentRuntimeDaemonServiceRequestV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import type {
  RunnerAgentInvocationContext, TrackedSession,
} from '@/daemon/types';
import type { SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol/teams';
import type { SessionBirthWorkCapacityDecisionV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { SessionAgentIsolationAccountSource } from '@/daemon/agentIsolation/sessionPreparation';
import type { RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import type { AgentCliSessionCommandBuildInputV1, AgentSessionConnectedAccountSelection } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ProviderSessionRuntimePreferences } from '@/agent/catalog/types';
import { normalizeAgentCliSessionCommandOptions } from '@/plugins/projection/registry/agentCliSessionCommandCatalogEntry';
import { runnerPinnedBundledCustodyCanSupersedeBootstrap } from '@/plugins/runtime/retainedPluginSourceAttestation';
import type { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import type { ConnectedServiceRuntimeTargetInput } from '@/daemon/connectedServices/runtimeRegistry/target';
import type { ConnectedServiceMaterializedStateObservationBinding } from '../connectedServices/materialization/materializer';
import { nativeRealtimeInputAdmissionV1Equal, type NativeRealtimeInputAdmissionV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';

type Cleanup = (outcome?: Readonly<{ processExited: true }>) => void | Promise<void>;

export type ForegroundConnectedServiceRuntimeTarget = Pick<ConnectedServiceRuntimeTargetInput,
  | 'materializationKey'
  | 'connectedServicesBindingsRaw'
  | 'connectedServiceSelectionsEnvRaw'
  | 'sessionDirectory'
  | 'exactPurposeBindingSubjectId'
>;

export type ForegroundRetainedRunner = Readonly<{
  publish(httpPort: number): Promise<void>;
}>;

export type PreparedForegroundAgentRuntimeAdmission = Readonly<{
  /** Present only when this Account positively identified an unassociated folder. */
  consumeLocalBootstrap?(sessionId: string): Promise<import('@/plugins/runtime/invocation/services/exec').HostAgentNativeLaunchPreparation>;
  /** Host-only custody transferred to the existing tracked Session on promotion. */
  requesterSessionRuntimeContext?: RequesterSessionRuntimeContext;
  authorization: ForegroundAgentRuntimeBootstrapAuthorization;
  startRecipe?: Omit<import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1').SessionCreationRecipeInputV1,
    'execution' | 'organization'>;
  startProvenance?: SpawnSessionOptions['startProvenance'];
  initialSessionRolesV1?: import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot').SessionRolesV1;
  initialTriggerDrafts?: readonly SessionInitialTriggerV1[];
  workspaceWrites?: RoleWorkspaceWritesV1;
  sessionMessageCollect?: import('@happier-dev/protocol/teams/leveledSettingsV1').SessionMessageCollectBirthV1;
  agentAccountSettings?: SpawnSessionOptions['agentAccountSettings'];
  initialWorkCapacityLimit?: number | null;
  workCapacityUnavailable?: Extract<SessionBirthWorkCapacityDecisionV1,
    { status: 'unavailable' | 'repair_required' }>;
  /** Team slot bindings admitted for the daemon’s Session birth. */
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
  reservedEnvironmentVariableNames: readonly string[];
  profileSecretRequirementNamesMissingBinding: readonly string[];
  permissionMode?: ForegroundAgentRuntimeAdmissionOwnerRequestV1['permissionMode'];
  permissionModeUpdatedAt?: ForegroundAgentRuntimeAdmissionOwnerRequestV1['permissionModeUpdatedAt'];
  modelSelection?: ForegroundAgentRuntimeAdmissionOwnerRequestV1['selection'];
  nativeHomeSourceEnvironmentKey?: string | string[];
  withholdsHostEnvironment?: true;
  retirementSignal: AbortSignal;
  isCurrent(): boolean;
  resolveSessionRuntimePreferences?(
    input: AgentCliSessionCommandBuildInputV1,
  ): ProviderSessionRuntimePreferences | Promise<ProviderSessionRuntimePreferences>;
  claim(input: Readonly<{
    canonicalSessionId: string;
    httpPort: number | null;
    foregroundSatisfiedProfileSecretRequirementNames: readonly string[];
    nativeHomeSourceEnvironmentValue?: string | null;
  }>): Promise<
    | Readonly<{
        ok: true;
        environment: Readonly<Record<string, string>>;
        ordinaryNativeHome?: string;
        agentLaunchMaterials?: import('../agentIsolation/agentLaunchMaterials').AgentLaunchMaterialization;
        sessionConnectedAccounts?: readonly AgentSessionConnectedAccountSelection[];
        unsetEnvironmentVariableNames: readonly string[];
        sensitiveEnvironmentVariableNames: readonly string[];
        transcriptSecretValues?: readonly string[];
        invocationContext: RunnerAgentInvocationContext;
        spawnOptions?: SpawnSessionOptions;
        materializedStateObservationBinding?: ConnectedServiceMaterializedStateObservationBinding;
        connectedServiceRuntimeTarget?: ForegroundConnectedServiceRuntimeTarget;
        authority: Readonly<{
          retainedAgent: AgentSessionRunnerBindingV1;
          runner: AgentRuntimeDaemonServiceAuthorityRunnerIdentity;
          runnerManagedDependencyRetentionV1?:
            RunnerManagedDependencyRetentionV1;
          capabilityDigest: string;
          publish(httpPort: number): Promise<void>;
          transferCleanupOwnership(): void;
        }>;
      }>
    | Readonly<{
        ok: false;
        error: ProviderErrorV1 | SessionSpawnLaunchErrorV1;
        profileSecretRecovery?: Readonly<{
          requirementNames: readonly string[];
        }>;
      }>
  >;
  cleanup: Cleanup;
}> & (
  | Readonly<{
      sessionCreation?: BirthPending['sessionCreation'];
      pendingBirth?: undefined;
    }>
  | Readonly<{
      sessionCreation: BirthPending['sessionCreation'];
      pendingBirth: Readonly<{
        sessionCreationTag: BirthPending['birth']['sessionCreationTag'];
        projectPlacement?: BirthPending['birth']['projectPlacement'];
        codingSources?: BirthPending['birth']['codingSources'];
        accountSource?: Extract<SessionAgentIsolationAccountSource, { kind: 'freshAccount' }>;
        commit(signal: AbortSignal, waitForHome?: true): Promise<BirthResult>;
      }>;
    }>
);

type Admission = {
  requesterSessionRuntimeContext?: RequesterSessionRuntimeContext;
  request: ForegroundAgentRuntimeAdmissionOwnerRequestV1;
  authorization: ForegroundAgentRuntimeBootstrapAuthorization;
  readonly admittedSessionId?: string;
  pendingBirth?: Omit<NonNullable<PreparedForegroundAgentRuntimeAdmission['pendingBirth']>, 'accountSource'>;
  pendingBirthAccountSource?: { source: NonNullable<NonNullable<PreparedForegroundAgentRuntimeAdmission['pendingBirth']>['accountSource']>; refused: boolean };
  birthPromise?: Promise<BirthResult | null>;
  runtimeSessionId: string | null;
  reservedEnvironmentVariableNames: readonly string[];
  profileSecretRequirementNamesMissingBinding: readonly string[];
  nativeHomeSourceEnvironmentKey?: string | string[];
  retirementSignal: AbortSignal;
  isCurrent(): boolean;
  claim: PreparedForegroundAgentRuntimeAdmission['claim'];
  resolveSessionRuntimePreferences?: PreparedForegroundAgentRuntimeAdmission['resolveSessionRuntimePreferences'];
  claimState: 'available' | 'claiming' | 'claimed';
  claimPromise: ReturnType<PreparedForegroundAgentRuntimeAdmission['claim']> | Promise<void> | null;
  cleanup: Cleanup;
  detachRetirementListener: () => void;
  cancellation: AbortController;
  released: boolean;
  releasePromise: Promise<void> | null;
  connectedServiceRuntimeTargetPid: number | null;
  daemonServiceAuthority: {
    retainedAgent: AgentSessionRunnerBindingV1;
    runner: AgentRuntimeDaemonServiceAuthorityRunnerIdentity;
    capabilityDigest: string;
    invocationContext: RunnerAgentInvocationContext;
    admission: ForegroundDaemonServiceAdmission | null;
    nativeRealtimeAdmission: NativeRealtimeInputAdmissionV1 | null;
  } | null;
};

export type ForegroundDaemonServiceAdmission = Readonly<{
  turnId: string;
  inputId: string;
  userMessageSeq: number | null;
  userMessageSeqs: readonly number[];
}>;

export type ForegroundDaemonServiceSubject = Readonly<{
  retainedAgent: AgentSessionRunnerBindingV1;
  runner: AgentRuntimeDaemonServiceAuthorityRunnerIdentity;
  capabilityDigest: string;
  invocationContext: RunnerAgentInvocationContext;
  readAdmission(): ForegroundDaemonServiceAdmission | null;
  readNativeRealtimeAdmission(): NativeRealtimeInputAdmissionV1 | null;
  admitNativeRealtimeInput(admission: NativeRealtimeInputAdmissionV1): boolean;
  retireNativeRealtimeInput(admission: NativeRealtimeInputAdmissionV1): void;
  recordAdmission(
    admission: ForegroundDaemonServiceAdmission,
  ): Promise<boolean>;
}>;

type PendingAdmission = {
  request: ForegroundAgentRuntimeAdmissionOwnerRequestV1;
  cancellation: AbortController;
  settled: Promise<void>;
  settle(): void;
};

export function createForegroundAgentRuntimeAdmissionOwner(dependencies: Readonly<{
  connectedServiceRuntimeRegistry?: ConnectedServiceRuntimeRegistry;
  prepare(
    request: ForegroundAgentRuntimeAdmissionOwnerRequestV1,
    signal: AbortSignal,
  ): Promise<
    | Readonly<{ ok: true; prepared: PreparedForegroundAgentRuntimeAdmission }>
    | Extract<ForegroundAgentRuntimeAdmissionResponseV1, { ok: false }>
  >;
  isProcessAlive?(pid: number): boolean;
  getHttpPort?(): number;
  onSessionBirthCommitted?(sessionId: string): void;
  /** An invocation with no listener yet takes the one publication for this attempt. */
  onRetained?(runner: ForegroundRetainedRunner): void;
  promoteDaemonServiceAuthority?(input: Readonly<{
    readPendingForegroundLaunch?: TrackedSession['readPendingForegroundLaunch'];
    spawnOptions?: SpawnSessionOptions;
    requesterSessionRuntimeContext?: RequesterSessionRuntimeContext;
    materializedStateObservationBinding?: ConnectedServiceMaterializedStateObservationBinding;
    connectedServiceRuntimeTarget?: ForegroundConnectedServiceRuntimeTarget;
    canonicalSessionId: string;
    foregroundPid: number;
    authorityFilePath: string;
    retainedAgent: AgentSessionRunnerBindingV1;
    runner: AgentRuntimeDaemonServiceAuthorityRunnerIdentity;
    runnerManagedDependencyRetentionV1?:
      RunnerManagedDependencyRetentionV1;
    capabilityDigest: string;
    invocationContext: RunnerAgentInvocationContext;
  }>): Promise<boolean>;
}>) {
  const byAttemptId = new Map<string, Admission>();
  const attemptIdBySessionId = new Map<string, string>();
  const pendingByAttemptId = new Map<string, PendingAdmission>();
  const reservedAttemptIds = new Set<string>();
  let disposed = false;
  const isForegroundOwnerAlive = (admission: Admission) =>
    (dependencies.isProcessAlive ?? isPidPresent)(admission.request.foregroundPid);

  const readCurrentDaemonServiceAdmission = (sessionId: string) => {
    const attemptId = attemptIdBySessionId.get(sessionId);
    const admission = attemptId ? byAttemptId.get(attemptId) : undefined;
    const authority = admission?.daemonServiceAuthority;
    if (
      !admission
      || admission.released
      || admission.runtimeSessionId !== sessionId
      || admission.retirementSignal.aborted
      || !admission.isCurrent()
      || !authority
    ) return null;
    return { admission, authority };
  };

  const releaseSessionReservation = (
    sessionId: string,
    attemptId: string,
  ) => {
    if (attemptIdBySessionId.get(sessionId) === attemptId) {
      attemptIdBySessionId.delete(sessionId);
    }
  };

  const releaseReservation = (
    request: ForegroundAgentRuntimeAdmissionOwnerRequestV1,
    runtimeSessionId?: string | null,
  ) => {
    reservedAttemptIds.delete(request.attemptId);
    releaseSessionReservation(request.sessionId, request.attemptId);
    if (runtimeSessionId && runtimeSessionId !== request.sessionId) {
      releaseSessionReservation(runtimeSessionId, request.attemptId);
    }
  };

  const releaseAdmission = async (admission: Admission, outcome?: Parameters<Cleanup>[0]): Promise<void> => {
    if (admission.releasePromise) {
      await admission.releasePromise;
      return;
    }
    if (admission.released) return;
    admission.released = true;
    delete admission.pendingBirthAccountSource;
    if (admission.daemonServiceAuthority) admission.daemonServiceAuthority.nativeRealtimeAdmission = null;
    admission.cancellation.abort();
    admission.detachRetirementListener();
    const targetPid = admission.connectedServiceRuntimeTargetPid;
    if (targetPid !== null) {
      const connectedServiceRuntimeRegistry = admission.requesterSessionRuntimeContext?.connectedServiceRuntimeRegistry
        ?? dependencies.connectedServiceRuntimeRegistry;
      const target = connectedServiceRuntimeRegistry?.getByPid(targetPid);
      if (target?.sessionId === admission.runtimeSessionId) {
        connectedServiceRuntimeRegistry?.unregisterPid(targetPid);
      }
      admission.connectedServiceRuntimeTargetPid = null;
    }
    byAttemptId.delete(admission.request.attemptId);
    releaseReservation(admission.request, admission.runtimeSessionId);
    const claimPromise = admission.claimPromise;
    const birthPromise = admission.birthPromise;
    admission.releasePromise = (async () => {
      await birthPromise?.catch(() => undefined);
      await claimPromise?.catch(() => undefined);
      await admission.cleanup(outcome);
    })();
    await admission.releasePromise;
  };

  // The runner is still connected to its Session while it waits for the answer to its claim, and the
  // release may wait for that Session to end. So the answer goes first.
  const releaseAfterAnswer = (admission: Admission): void => {
    releaseAdmission(admission).catch((error: unknown) => {
      logger.warn('[foreground admission] Release after a refused claim failed', { error: projectActionFailureCauseV1(error, 'foreground.claim') });
    });
  };

  return Object.freeze({
    pendingBirthSessionIds(): ReadonlySet<string> {
      const sessionIds = new Set<string>();
      for (const admission of byAttemptId.values()) {
        // The local attach can arrive before foreground claim installs its Session lookup.
        if (admission.pendingBirth && admission.admittedSessionId) sessionIds.add(admission.admittedSessionId);
      }
      return sessionIds;
    },
    async admit(
      request: ForegroundAgentRuntimeAdmissionOwnerRequestV1,
      callerSignal?: AbortSignal,
    ): Promise<ForegroundAgentRuntimeAdmissionResponseV1> {
      if (disposed) {
        throw new Error(
          'Foreground Agent runtime admission owner is disposed',
        );
      }
      // A crashed owner's admission blocks its Session until the next heartbeat; the new
      // attempt for that Session is the moment it matters, so release it here.
      const heldAttemptId = attemptIdBySessionId.get(request.sessionId);
      const held = heldAttemptId ? byAttemptId.get(heldAttemptId) : undefined;
      if (held && !isForegroundOwnerAlive(held)) await releaseAdmission(held, { processExited: true });
      callerSignal?.throwIfAborted();
      if (
        reservedAttemptIds.has(request.attemptId)
        || attemptIdBySessionId.has(request.sessionId)
      ) {
        throw new Error('Foreground Agent runtime admission already exists');
      }
      let settlePending!: () => void;
      const pending: PendingAdmission = {
        request,
        cancellation: new AbortController(),
        settled: new Promise<void>((resolve) => {
          settlePending = resolve;
        }),
        settle: () => settlePending(),
      };
      reservedAttemptIds.add(request.attemptId);
      attemptIdBySessionId.set(request.sessionId, request.attemptId);
      pendingByAttemptId.set(request.attemptId, pending);
      const cancelPending = () => pending.cancellation.abort(callerSignal?.reason);
      callerSignal?.addEventListener('abort', cancelPending, { once: true });
      let promoted = false;
      try {
        const result = await dependencies.prepare(request, pending.cancellation.signal);
        if (!result.ok) {
          if (disposed || pending.cancellation.signal.aborted) {
            throw new Error(
              disposed
                ? 'Foreground Agent runtime admission owner is disposed'
                : 'Foreground Agent runtime admission is unavailable',
            );
          }
          return result;
        }
        const prepared = result.prepared;
        if (disposed || pending.cancellation.signal.aborted) {
          await prepared.cleanup();
          throw new Error(
            disposed
              ? 'Foreground Agent runtime admission owner is disposed'
              : 'Foreground Agent runtime admission is unavailable',
          );
        }
        if (
          prepared.retirementSignal.aborted
          || !prepared.isCurrent()
        ) {
          await prepared.cleanup();
          throw new Error(
            'Foreground Agent runtime admission belongs to a retired plugin generation',
          );
        }
        const admission: Admission = {
          ...(prepared.requesterSessionRuntimeContext
            ? { requesterSessionRuntimeContext: prepared.requesterSessionRuntimeContext } : {}),
          request,
          authorization: prepared.authorization,
          admittedSessionId: prepared.sessionCreation?.sessionId,
          pendingBirth: prepared.pendingBirth && {
            sessionCreationTag: prepared.pendingBirth.sessionCreationTag,
            projectPlacement: prepared.pendingBirth.projectPlacement,
            codingSources: prepared.pendingBirth.codingSources,
            commit: prepared.pendingBirth.commit,
          },
          ...(prepared.pendingBirth?.accountSource ? {
            pendingBirthAccountSource: { source: prepared.pendingBirth.accountSource, refused: false },
          } : {}),
          runtimeSessionId: null,
          reservedEnvironmentVariableNames: Object.freeze([
            ...prepared.reservedEnvironmentVariableNames,
          ]),
          profileSecretRequirementNamesMissingBinding: Object.freeze([
            ...prepared.profileSecretRequirementNamesMissingBinding,
          ]),
          ...(prepared.nativeHomeSourceEnvironmentKey
            ? {
                nativeHomeSourceEnvironmentKey:
                  prepared.nativeHomeSourceEnvironmentKey,
              }
            : {}),
          retirementSignal: prepared.retirementSignal,
          isCurrent: prepared.isCurrent,
          claim: prepared.claim,
          ...(prepared.resolveSessionRuntimePreferences
            ? {
                resolveSessionRuntimePreferences:
                  prepared.resolveSessionRuntimePreferences,
              }
            : {}),
          claimState: 'available',
          claimPromise: null,
          cleanup: prepared.cleanup,
          detachRetirementListener: () => {},
          cancellation: pending.cancellation,
          released: false,
          releasePromise: null,
          connectedServiceRuntimeTargetPid: null,
          daemonServiceAuthority: null,
        };
        const retire = () => {
          void releaseAdmission(admission).catch(() => undefined);
        };
        prepared.retirementSignal.addEventListener('abort', retire, {
          once: true,
        });
        admission.detachRetirementListener = () => {
          prepared.retirementSignal.removeEventListener('abort', retire);
        };
        byAttemptId.set(request.attemptId, admission);
        promoted = true;
        return {
          ok: true,
          capability: {
            attemptId: request.attemptId,
            admissionFilePath:
              prepared.authorization.foregroundAdmissionFilePath,
            bootstrapFilePath:
              prepared.authorization.bootstrapFilePath,
            authorityFilePath:
              prepared.authorization.authorityFilePath,
            descriptor: prepared.authorization.descriptor,
          },
          ...(prepared.sessionCreation ? { sessionCreation: prepared.sessionCreation } : {}),
          ...(prepared.pendingBirth ? { birth: {
            kind: 'pending' as const, sessionCreationTag: prepared.pendingBirth.sessionCreationTag,
            ...(prepared.pendingBirth.projectPlacement ? { projectPlacement: prepared.pendingBirth.projectPlacement } : {}),
            ...(prepared.pendingBirth.codingSources ? { codingSources: prepared.pendingBirth.codingSources } : {}),
          } } : {}),
          launchPolicy: {
            ...(prepared.modelSelection === undefined ? {} : { modelSelection: prepared.modelSelection }),
            ...(prepared.permissionMode === undefined ? {} : { permissionMode: prepared.permissionMode }),
            ...(prepared.permissionModeUpdatedAt === undefined ? {} : { permissionModeUpdatedAt: prepared.permissionModeUpdatedAt }),
            reservedEnvironmentVariableNames:
              [...admission.reservedEnvironmentVariableNames],
            profileSecretRequirementNamesMissingBinding:
              [...admission.profileSecretRequirementNamesMissingBinding],
            ...(admission.nativeHomeSourceEnvironmentKey
              ? {
                  nativeHomeSourceEnvironmentKey:
                    admission.nativeHomeSourceEnvironmentKey,
                }
              : {}),
            ...(prepared.withholdsHostEnvironment ? { withholdsHostEnvironment: true as const } : {}),
          },
        };
      } finally {
        callerSignal?.removeEventListener('abort', cancelPending);
        pendingByAttemptId.delete(request.attemptId);
        if (!promoted) releaseReservation(request);
        pending.settle();
      }
    },
    async resolveSessionRuntimePreferences(
      sessionOptionsRequest: ForegroundAgentRuntimeSessionOptionsRequestV1,
    ): Promise<ForegroundAgentRuntimeSessionOptionsResponseV1> {
      const admission = byAttemptId.get(sessionOptionsRequest.attemptId);
      if (
        !admission
        || admission.released
        || admission.request.sessionId !== sessionOptionsRequest.sessionId
        || admission.request.foregroundPid !== sessionOptionsRequest.foregroundPid
        || admission.claimState !== 'available'
      ) {
        throw new Error('Foreground Agent runtime admission is unavailable');
      }
      if (
        admission.retirementSignal.aborted
        || !admission.isCurrent()
      ) {
        await releaseAdmission(admission);
        throw new Error(
          'Foreground Agent runtime admission belongs to a retired plugin generation',
        );
      }
      const resolver = admission.resolveSessionRuntimePreferences;
      if (!resolver) return { ok: true, options: {} };
      let resolvedOptions: ProviderSessionRuntimePreferences;
      try {
        resolvedOptions = await resolver(sessionOptionsRequest.input);
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'invalid_arguments') throw error;
        return { ok: false, error: { kind: 'launch_error', code: error.code, message: error.message } };
      }
      const options = normalizeAgentCliSessionCommandOptions({
        ok: true,
        options: resolvedOptions,
      });
      if (
        admission.released
        || admission.retirementSignal.aborted
        || !admission.isCurrent()
      ) {
        await releaseAdmission(admission);
        throw new Error(
          'Foreground Agent runtime admission belongs to a retired plugin generation',
        );
      }
      return { ok: true, options };
    },
    async commitPendingBirth(
      request: ForegroundPendingBirthRequestV1,
      requestSignal?: AbortSignal,
    ): Promise<BirthResult | null> {
      const admission = byAttemptId.get(request.attemptId);
      const pending = admission?.pendingBirth;
      if (
        !admission || (!pending && !admission.birthPromise) || admission.released
        || !verifyAgentRuntimeSessionBridgeToken({
          providedToken: request.capability,
          expectedTokenHash: admission.authorization.capabilityHash,
        })
      ) {
        return null;
      }
      if (admission.retirementSignal.aborted || !admission.isCurrent() || !isForegroundOwnerAlive(admission)) {
        await releaseAdmission(admission);
        return null;
      }
      if (admission.birthPromise) return await admission.birthPromise;
      if (!pending) return null;
      const signal = requestSignal
        ? AbortSignal.any([admission.cancellation.signal, requestSignal]) : admission.cancellation.signal;
      const birthPromise = pending.commit(signal, request.waitForHome).then(result => {
        if (signal.aborted || result.kind === 'waiting_for_home') {
          admission.birthPromise = undefined;
        } else {
          if (result.kind === 'refused' && admission.pendingBirthAccountSource) {
            admission.pendingBirthAccountSource.refused = true;
          }
          delete admission.pendingBirthAccountSource;
          if (result.kind === 'committed') {
            admission.pendingBirth = undefined;
            dependencies.onSessionBirthCommitted?.(result.sessionCreation.sessionId);
          }
        }
        return signal.aborted ? null : result;
      }, (error: unknown) => {
        admission.birthPromise = undefined;
        if (signal.aborted) return null;
        throw error;
      });
      admission.birthPromise = birthPromise;
      return await birthPromise;
    },
    async claimEnvironment(
      claimRequest: ForegroundAgentRuntimeClaimRequestV1,
    ): Promise<ForegroundAgentRuntimeClaimResponseV1> {
      const admission = byAttemptId.get(claimRequest.attemptId);
      const descriptor = admission?.authorization.descriptor;
      const existingCanonicalAttemptId =
        attemptIdBySessionId.get(claimRequest.canonicalSessionId);
      if (
        !admission
        || admission.released
        || admission.request.sessionId
          !== claimRequest.provisionalSessionId
        || admission.request.foregroundPid
          !== claimRequest.foregroundPid
        || descriptor?.pluginId !== claimRequest.pluginId
        || descriptor.agentId !== claimRequest.agentId
        || descriptor.occurrenceId !== claimRequest.occurrenceId
        || !pluginSourceCustodyV1Equal(
          descriptor.sourceCustody,
          claimRequest.sourceCustody,
        )
        || !verifyAgentRuntimeSessionBridgeToken({
          providedToken: claimRequest.capability,
          expectedTokenHash: admission.authorization.capabilityHash,
        })
        || ((admission.admittedSessionId ?? admission.request.existingSessionId) !== undefined
          && (admission.admittedSessionId ?? admission.request.existingSessionId) !== claimRequest.canonicalSessionId)
        || admission.claimState !== 'available'
        || (
          admission.nativeHomeSourceEnvironmentKey !== undefined
          && claimRequest.nativeHomeSourceEnvironmentValue === undefined
        )
        || (
          existingCanonicalAttemptId !== undefined
          && existingCanonicalAttemptId !== claimRequest.attemptId
        )
      ) {
        throw new Error('Foreground Agent runtime admission is unavailable');
      }
      if (
        admission.retirementSignal.aborted
        || !admission.isCurrent()
      ) {
        await releaseAdmission(admission);
        throw new Error(
          'Foreground Agent runtime admission belongs to a retired plugin generation',
        );
      }
      admission.claimState = 'claiming';
      try {
        const claimPromise = admission.claim({
          canonicalSessionId: claimRequest.canonicalSessionId,
          httpPort: dependencies.onRetained ? null : dependencies.getHttpPort?.() ?? 0,
          foregroundSatisfiedProfileSecretRequirementNames:
            claimRequest
              .foregroundSatisfiedProfileSecretRequirementNames,
          ...(claimRequest.nativeHomeSourceEnvironmentValue === undefined
            ? {}
            : {
                nativeHomeSourceEnvironmentValue:
                  claimRequest.nativeHomeSourceEnvironmentValue,
              }),
        });
        admission.claimPromise = claimPromise;
        const claimed = await claimPromise;
        if (admission.claimPromise === claimPromise) {
          admission.claimPromise = null;
        }
        if (admission.released) {
          throw new Error(
            'Foreground Agent runtime admission is unavailable',
          );
        }
        admission.claimState = 'claimed';
        if (!claimed.ok) {
          releaseAfterAnswer(admission);
          return {
            ok: false,
            error: claimed.error,
            ...(claimed.profileSecretRecovery
              ? {
                  profileSecretRecovery: {
                    requirementNames: [
                      ...claimed.profileSecretRecovery
                        .requirementNames,
                    ],
                  },
                }
              : {}),
          };
        }
        const retainedAgent = claimed.authority.retainedAgent;
        // The binding's `agentId` is the canonical host routing id under both
        // binding kinds (factory and host-declarative ACP); the always-
        // qualified `qualifiedAgentId` is activation/service authority only
        // and is never substituted for it here.
        const expectedDescriptorAgentId = retainedAgent.agentId;
        const invocationContext: RunnerAgentInvocationContext =
          Object.freeze({
            cwd: claimed.invocationContext.cwd,
            // Provider/profile materialization belongs only to the original
            // runner child launch. Daemon PluginServices rematerialize current
            // account/HostAccess authority per operation and must never retain
            // raw launch-time secret bytes as reusable service authority.
            environment: Object.freeze({}),
            commandSecretCustody: claimed.invocationContext.commandSecretCustody,
            ...(claimed.invocationContext.profileId
              ? { profileId: claimed.invocationContext.profileId }
              : {}),
            ...(claimed.invocationContext.secretReferenceOverlay
              ? { secretReferenceOverlay: claimed.invocationContext.secretReferenceOverlay }
              : {}),
            ...(claimed.invocationContext.agentCliLaunch
              ? { agentCliLaunch: claimed.invocationContext.agentCliLaunch }
              : {}),
            // Daemon-held launch material for this Session's runner `configured_acp_launch` fact.
            ...(claimed.invocationContext.configuredAcpLaunch
              ? { configuredAcpLaunch: claimed.invocationContext.configuredAcpLaunch }
              : {}),
            providerBindingActive: false,
          });
        if (
          retainedAgent.pluginId !== descriptor.pluginId
          || expectedDescriptorAgentId !== descriptor.agentId
          || (
            descriptor.agentDeclaration
            && retainedAgent.localAgentId
              !== descriptor.agentDeclaration.definition.id
          )
          || (!runnerPinnedBundledCustodyCanSupersedeBootstrap(
            descriptor.sourceCustody,
            retainedAgent.sourceCustody,
          ) && !pluginSourceCustodyV1Equal(
            retainedAgent.sourceCustody,
            descriptor.sourceCustody,
          ))
        ) {
          await releaseAdmission(admission);
          throw new Error(
            'Foreground Agent runtime authority binding is invalid',
          );
        }
        admission.runtimeSessionId = claimRequest.canonicalSessionId;
        attemptIdBySessionId.set(
          claimRequest.canonicalSessionId,
          claimRequest.attemptId,
        );
        const { authority, materializedStateObservationBinding, spawnOptions } = claimed;
        const { runner, capabilityDigest, runnerManagedDependencyRetentionV1 } = authority;
        const promote = async () => {
          if (dependencies.promoteDaemonServiceAuthority) {
            const pendingAccount = admission.pendingBirthAccountSource;
            const sessionId = claimRequest.canonicalSessionId;
            const proof = pendingAccount && {
              accountSource: pendingAccount.source,
              projectPlacement: admission.pendingBirth?.projectPlacement,
              directory: admission.request.directory,
              isCurrent: () =>
                sessionId === admission.admittedSessionId && sessionId === admission.runtimeSessionId
                && !pendingAccount.refused && !admission.released && !admission.retirementSignal.aborted
                && admission.isCurrent(),
            };
            const promoted = await dependencies.promoteDaemonServiceAuthority({
              ...(proof ? {
                readPendingForegroundLaunch: id =>
                  id === sessionId && admission.pendingBirthAccountSource === pendingAccount
                    && proof.isCurrent() ? proof : undefined,
              } : {}),
              ...(admission.requesterSessionRuntimeContext
                ? { requesterSessionRuntimeContext: admission.requesterSessionRuntimeContext } : {}),
              ...(materializedStateObservationBinding ? { materializedStateObservationBinding } : {}),
              ...(claimed.connectedServiceRuntimeTarget ? { connectedServiceRuntimeTarget: claimed.connectedServiceRuntimeTarget } : {}),
              canonicalSessionId: claimRequest.canonicalSessionId,
              foregroundPid: claimRequest.foregroundPid,
              authorityFilePath: admission.authorization.authorityFilePath,
              retainedAgent,
              runner,
              ...(runnerManagedDependencyRetentionV1 ? { runnerManagedDependencyRetentionV1 } : {}),
              capabilityDigest,
              invocationContext,
              ...(spawnOptions ? { spawnOptions } : {}),
            });
            if (!promoted) {
              throw new Error('Foreground Agent runtime authority promotion is unavailable');
            }
            authority.transferCleanupOwnership();
            admission.daemonServiceAuthority = null;
          } else {
            admission.daemonServiceAuthority = {
              retainedAgent,
              runner,
              capabilityDigest,
              invocationContext,
              admission: null,
              nativeRealtimeAdmission: null,
            };
          }
        };
        if (!dependencies.onRetained) await promote();
        if (admission.released || admission.retirementSignal.aborted || !admission.isCurrent()) {
          throw new Error('Foreground Agent runtime admission is unavailable');
        }
        const connectedServiceRuntimeRegistry = admission.requesterSessionRuntimeContext?.connectedServiceRuntimeRegistry
          ?? dependencies.connectedServiceRuntimeRegistry;
        if ((claimed.connectedServiceRuntimeTarget || claimed.agentLaunchMaterials) && connectedServiceRuntimeRegistry) {
          admission.connectedServiceRuntimeTargetPid = claimRequest.foregroundPid;
          connectedServiceRuntimeRegistry.registerTarget({
            materializationKey: admission.request.sessionId,
            sessionDirectory: admission.request.directory,
            ...claimed.connectedServiceRuntimeTarget,
            ...(claimed.agentLaunchMaterials ? { agentLaunchMaterials: claimed.agentLaunchMaterials } : {}),
            pid: claimRequest.foregroundPid,
            sessionId: claimRequest.canonicalSessionId,
            agentId: retainedAgent.agentId,
          });
        }
        if (dependencies.onRetained) {
          const { publish } = authority;
          dependencies.onRetained({
            async publish(httpPort) {
              if (admission.released || admission.claimPromise) {
                throw new Error('Foreground Agent runtime admission is unavailable');
              }
              const publication = publish(httpPort).then(async () => {
                admission.cancellation.signal.throwIfAborted();
                await promote();
              });
              // Release joins this one publication before cleaning up its file.
              admission.claimPromise = publication;
              await publication;
            },
          });
        }
        return {
          ok: true,
          environment: { ...claimed.environment },
          ...(claimed.ordinaryNativeHome ? { ordinaryNativeHome: claimed.ordinaryNativeHome } : {}),
          ...(claimed.sessionConnectedAccounts
            ? { sessionConnectedAccounts: [...claimed.sessionConnectedAccounts] }
            : {}),
          unsetEnvironmentVariableNames: [
            ...claimed.unsetEnvironmentVariableNames,
          ],
          sensitiveEnvironmentVariableNames: [
            ...claimed.sensitiveEnvironmentVariableNames,
          ],
          ...(claimed.transcriptSecretValues?.length
            ? { transcriptSecretValues: [...claimed.transcriptSecretValues] } : {}),
        };
      } catch (error) {
        admission.claimPromise = null;
        releaseAfterAnswer(admission);
        throw error;
      }
    },
    authorizeDaemonServiceRequest(input: Readonly<{
      request: AgentRuntimeDaemonServiceRequestV1;
      providedCapability: string;
    }>): ForegroundDaemonServiceSubject | null {
      const current = readCurrentDaemonServiceAdmission(input.request.context.sessionId);
      if (!current) return null;
      const { admission, authority } = current;
      if (
        !verifyAgentRuntimeSessionBridgeToken({
          providedToken: input.providedCapability,
          expectedTokenHash: authority.capabilityDigest,
        })
        || !verifyAgentRuntimeSessionBridgeToken({
          providedToken: input.request.context.token,
          expectedTokenHash: authority.capabilityDigest,
        })
      ) {
        return null;
      }
      return Object.freeze({
        retainedAgent: authority.retainedAgent,
        runner: authority.runner,
        capabilityDigest: authority.capabilityDigest,
        invocationContext: authority.invocationContext,
        readAdmission: () => authority.admission,
        readNativeRealtimeAdmission: () => authority.nativeRealtimeAdmission,
        admitNativeRealtimeInput: (next) => {
          if (readCurrentDaemonServiceAdmission(input.request.context.sessionId)?.authority !== authority) return false;
          if (authority.nativeRealtimeAdmission) return nativeRealtimeInputAdmissionV1Equal(authority.nativeRealtimeAdmission, next);
          authority.nativeRealtimeAdmission = Object.freeze({ ...next });
          return true;
        },
        retireNativeRealtimeInput: (previous) => {
          if (nativeRealtimeInputAdmissionV1Equal(authority.nativeRealtimeAdmission, previous)) authority.nativeRealtimeAdmission = null;
        },
        recordAdmission: async (next) => {
          if (
            admission.released
            || admission.retirementSignal.aborted
            || !admission.isCurrent()
            || admission.daemonServiceAuthority !== authority
          ) {
            return false;
          }
          authority.admission = Object.freeze({
            ...next,
            userMessageSeqs: Object.freeze([
              ...next.userMessageSeqs,
            ]),
          });
          return true;
        },
      });
    },
    /** Approval replay rechecks the native Session owner, independently of its original turn. */
    isSessionCurrent(sessionId: string): boolean {
      return readCurrentDaemonServiceAdmission(sessionId) !== null;
    },
    async release(attemptId: string, sessionId: string): Promise<void> {
      const pending = pendingByAttemptId.get(attemptId);
      if (pending?.request.sessionId === sessionId) {
        pending.cancellation.abort();
        await pending.settled;
        return;
      }
      const admission = byAttemptId.get(attemptId);
      if (!admission || admission.request.sessionId !== sessionId) return;
      await releaseAdmission(admission);
    },
    async releaseSession(sessionId: string): Promise<void> {
      const attemptId = attemptIdBySessionId.get(sessionId);
      if (!attemptId) return;
      const pending = pendingByAttemptId.get(attemptId);
      if (pending) {
        pending.cancellation.abort();
        await pending.settled;
        return;
      }
      const admission = byAttemptId.get(attemptId);
      if (admission) await releaseAdmission(admission);
    },
    /**
     * A terminal-started foreground owner is not a daemon child, so its crash has no exit event.
     * The daemon heartbeat, which already observes such processes, calls this once per tick.
     */
    async releaseExitedForegroundOwners(): Promise<void> {
      const released = await Promise.allSettled([...byAttemptId.values()]
        .filter(admission => !isForegroundOwnerAlive(admission))
        .map(admission => releaseAdmission(admission, { processExited: true })));
      const failed = released.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
      if (failed) throw new Error('foreground_admission_release_failed', { cause: failed.reason });
    },
    async dispose(): Promise<void> {
      disposed = true;
      const pending = [...pendingByAttemptId.values()];
      for (const admission of pending) admission.cancellation.abort();
      await Promise.allSettled(
        [
          ...pending.map((admission) => admission.settled),
          ...[...byAttemptId.values()].map(admission => releaseAdmission(admission)),
        ],
      );
    },
  });
}

export type ForegroundAgentRuntimeAdmissionOwner =
  ReturnType<typeof createForegroundAgentRuntimeAdmissionOwner>;
