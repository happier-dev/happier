import { reopenManagedPurposeSession, type ManagedPurposeLaunchContext } from '@/providers/lifecycle/managedPurposeLaunch';
import { ConnectedAccountProviderSessionAdmissionV1Schema } from '@/providers/lifecycle/connectedAccountProviderSessionAdmission';
import { areConnectedAccountSessionModelRefsEqual } from '@happier-dev/protocol/providers/selection/v2';
import { createManagedProviderAuthorityError } from './managedProviderAuthorityError';
import { randomUUID } from 'node:crypto';
import { resolveModelSelectionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { isRetainedManagedProviderInvocationCurrent } from "@/providers/broker/invocationCurrentness";
import { createAgentIsolationSessionContext } from "@/daemon/agentIsolation/agentIsolationSessionContext";
import { resolveAgentLaunchNativeHome } from '@/daemon/agentIsolation/agentLaunchNativeHome';
import { requireAgentIsolationMaterialNativeIdentity } from '@/daemon/agentIsolation/agentLaunchMaterials';
import { isDeepStrictEqual } from "node:util";
import { createSharedManagedProviderSessionAccess, createSharedManagedProviderSessionStart } from "@/daemon/startup/sharedManagedProviderSessionAccess";
import { createRemoteManagedProviderSessionProjection } from "@/daemon/startup/remoteManagedProviderSession";
import { isRemoteProviderGatewayPlacement } from "@/providers/managed/gatewayPlacement";
import type { ApiMachineClient } from "@/api/apiMachine";
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from "@/configuration";
import type { RequesterSessionRuntimeContext, RequesterSessionRuntimeContextPorts } from "@/daemon/sessionEncryption/requesterSessionCredentials";
import type { StoredCredentials } from '@/persistence';
import type { ManagedProviderInvocationAccountAuthority } from '@/plugins/runtime/providerBindings/runtimeTypes';
import { createRunnerIsolationIdentity } from '@/daemon/agentRuntime/runnerIsolationIdentity';
import { createRunnerAgentProjectLaunchInvocation } from "@/daemon/agentRuntime/runnerAgentProjectLaunch";
import { createRunSetupQuestion } from "@/agent/runtime/bridges/executionRun/executionRunProjectSetup";
import type { ProjectSetupAnswers } from '@/workspaces/projectSetup/projectAgentNativeLaunch';
import { readRetainedExecutionRunRecord, reconcileRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunStopResponseSchema } from "@happier-dev/protocol/execution/runs/responseSchemas";
import { getActiveAccountSettingsSnapshot } from "@/settings/accountSettings/activeAccountSettingsSnapshot";
import { SESSION_RPC_METHODS } from "@happier-dev/protocol/rpc/methods";
import type { RunnerDaemonPluginServicesPreparationCauseV1 } from "@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol";
import { logger } from "@/ui/logger";
import { assessProviderEndpoint } from "@happier-dev/protocol/providers/safety/url";
import { projectSessionModelRefToExecutionModelSelection } from "@happier-dev/protocol/providers/selection/v2";
import type { ProviderRuntimeBindingBasisV1 } from "@happier-dev/protocol";
import { pluginSourceCustodyV1Equal } from "@happier-dev/protocol/plugins/runtime/sourceCustody";
import { acquireAuthoritativePluginRuntimeRegistryLease } from "@/plugins/runtime/reload/runtimeLease";
import { authorizeSessionModelTransitionProviderTargetWithLease, readRetainedSessionManagedSourceModelCatalogs, resolveDaemonSessionModelTransitionAuthority } from "@/providers/sessions/authorizeSessionModelTransitionTarget";
import { sameProviderRuntimeBindingBasis } from "@/providers/sessions/providerAuthorizationApplyPolicy";
import { isRetainedManagedProviderSettingsGrantCurrent } from "@/providers/sessions/retainedManagedProviderPolicy";
import { prepareProviderSettingsForCli } from "@/providers/settings/hydrate";
import { createProviderCatalogAdmissionError } from "@/providers/settings/read";
import type { CurrentMachineExecutionOriginContext } from "@/api/machine/resolveCurrentMachineExecutionOriginContext";
import { createRunnerExecutionRunSnapshots } from "@/daemon/agentRuntime/runnerExecutionRunSnapshots";
import { createRunnerManagedServicesClient, type RunnerManagedServicesCustodyDispatchV1, type RunnerManagedProviderCustodyScopeV1 } from "@/agent/runtime/session/process/runnerManagedServicesCustody";
import { withAdmittedAgentAccountSettings } from '@/plugins/runtime/agentPluginSettings';
import { openRequesterAccountSettings, readSessionRequesterPluginSettingsSource } from '@/daemon/sessionEncryption/requesterPluginSettings';
import { deferSessionRpcEncryption } from "@/session/services/resolveSessionTransportContext";
import { callSessionRpc } from "@/session/transport/rpc/sessionRpc";
import { startPublicManagedProviderRuntime } from "@/providers/lifecycle/publicManagedProviderRuntimeStart";
import { createProviderLaunchResourceScope } from "@/providers/lifecycle/resourceScope";
import { createDaemonShutdownCancellationDomains } from "@/daemon/startup/shutdownCancellationDomains";
import { resolveTrackedSessionCatalogAgentId } from "@/daemon/sessions/resolveTrackedSessionCatalogAgentId";
import { currentAgentBindingMatchesRetainedRunner } from "@/plugins/runtime/retainedPluginSourceAttestation";
import { readExecutionRunFactoryBinding } from '@/plugins/runtime/lifecycle/contributions/targetAgents';
import { isActivatedExecutionRunFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { createRunnerDaemonPluginServicesHost, createRunnerDaemonPluginServicesPreparationError, type RunnerDaemonCurrentGlobalActionExecutor, type RunnerDaemonCurrentGlobalExternalSessionsOwner, type RunnerDaemonCurrentGlobalMcpOwner } from "@/daemon/agentRuntime/runnerDaemonPluginServicesHost";
import { materializeRunnerManagedProviderAgentBinding } from "@/daemon/agentRuntime/materializeRunnerManagedProviderAgentBinding";
import { authorizeTrackedRunnerAgentDaemonServiceOperation } from "@/daemon/agentRuntime/authorizeTrackedRunnerAgentDaemonServiceOperation";
import { readLeasedAgentProviderBindingAdapter } from "@/plugins/runtime/providerBindings/adapter";
import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import { resolvePluginStorePaths } from "@/plugins/store/paths";
import { readCurrentPluginHardRevocationRevision, readCurrentPluginImmutableGenerationIntegrityCurrentness, readCurrentPluginRevocationAuthority } from "@/plugins/store/registry/generationStore";
import { projectRunnerManagedProviderServerLaunchAuthority, type RunnerManagedProviderServerLaunchAuthority } from "@/plugins/runtime/invocation/services/runnerManagedServiceSupervisionAuthorization";
import { PluginError } from "@happier-dev/cli-common/plugins/errors";
import type { ManagedServiceSpec } from "@happier-dev/plugin-sdk/managed-services";
import type { TrackedSession } from "@/daemon/types";
import { ConnectedServiceRuntimeRegistry } from "@/daemon/connectedServices/runtimeRegistry/registry";

import { readRunnerConnectedAccountBinding } from './runnerConnectedAccountBinding';
import { readLeasedAgentProviderNativeHome } from '@/plugins/runtime/providerBindings/adapter';
import { readProviderOwnedEnvironmentKeys } from '@/plugins/runtime/providerBindings/invocationAccess';
import { createExecutionRunNativeOperationOwner, type ExecutionRunLaunchInput, type ExecutionRunNativeOperationOwner } from './executionRunNativeOperation';
import { isCurrentTrackedSession, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import { noConnectedAccountsOwner } from '@/daemon/connectedServices/sessionGrants/sessionGrantConnectedAccounts';
import { isAnotherAccountsSession, readOtherWorkAccountId, readSessionAccountId, readTrackedRequester, keepsAccountContentClosed } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import type { RunnerDaemonProviderTransitionPreparationV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { readScopedSessionLaunchProject } from '../spawn/readScopedSessionStartProject';
import { listSecretReferenceOverlayV1BindingNames } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { recordRunningModelBinding, startedOnManagedModel, type AdmittedSessionProviderDelivery } from './runningModelBinding';

type RunnerProviderTransitionInput = NonNullable<Parameters<
  Parameters<typeof createRunnerDaemonPluginServicesHost>[0]['createInvocation']
>[0]['providerTransition']>;

type OpenAccountConnectionProviderBrokerAccess = import('@/providers/broker/accountConnectionClient').OpenAccountConnectionProviderBrokerAccess;
type ManagedProviderRequesterBrokerContext = Pick<RequesterSessionRuntimeContext, 'api' | 'bootstrap'>
  & Readonly<{ homeId: string }>;
export type OpenRunnerAccountConnectionProviderBrokerAccess = (
  input: Parameters<OpenAccountConnectionProviderBrokerAccess>[0],
  requester?: ManagedProviderRequesterBrokerContext,
) => ReturnType<OpenAccountConnectionProviderBrokerAccess>;

export function createDaemonRunnerInvocationServices({
  prepareProviderTransition,
  readConnectedAccountProviderPorts,
  managedProviderAccountAuthorityFor, createRequesterLaunchModelProjectionReader, params, runnerExecutionRunSnapshots, acquireDaemonPluginRuntimeRegistryLease, createSessionManagedProviderCustodyDispatch, createSessionManagedProviderCustodyClient, resolveSessionAccountContext, withSessionAccountHome, shutdownCancellationDomains, releaseSessionAccountContext, connectedServiceRuntimeRegistry, readSessionMetadata, readLentRunAccounts,
}: Readonly<{
  params: Readonly<{
agentIsolation?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
machineId: string;
serverId: string;
serverBaseUrl: string;
credentials: StoredCredentials;
externalActionAccountId?: string | null;
openAccountConnectionProviderBrokerAccess?: OpenRunnerAccountConnectionProviderBrokerAccess;
resolveCurrentMachineExecutionOriginContext?: (
      signal?: AbortSignal,
    ) => Promise<CurrentMachineExecutionOriginContext | null>;
trackedSessionsByKey: TrackedSessionMap;
getApiMachineForSessions: () => ApiMachineClient | null;
}> & Pick<RequesterSessionRuntimeContextPorts, 'resolveRequesterSessionRuntimeContext'>;
  readConnectedAccountProviderPorts(input: Readonly<{
    requester: RequesterSessionRuntimeContext | null;
    tracked: TrackedSession;
    lease: ManagedPurposeLaunchContext['lease'];
    admission: import('@/providers/lifecycle/connectedAccountProviderSessionAdmission').ConnectedAccountProviderSessionAdmissionV1;
    sessionId: string;
    signal: AbortSignal;
  }>): Promise<Pick<ManagedPurposeLaunchContext, 'happyHomeDir' | 'accountAuthority' | 'purposeBindings' |
      'connectedAccountRequestAuth' | 'resolveManagedPurposeBindingIntentSelection' |
      'readModelProjection' | 'observeConnectedAccountSourceModels'>>;
  prepareProviderTransition: (input: RunnerProviderTransitionInput & Readonly<{
    sessionId: string;
    tracked: TrackedSession;
    requester: RequesterSessionRuntimeContext | null;
    agentId: CatalogAgentId;
    lease: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>>;
    launchResourceScope: ReturnType<typeof createProviderLaunchResourceScope>;
  }>) => Promise<Readonly<{
    preparation: RunnerDaemonProviderTransitionPreparationV1;
    delivery?: AdmittedSessionProviderDelivery;
  }>>;
  runnerExecutionRunSnapshots: ReturnType<typeof createRunnerExecutionRunSnapshots>;
  acquireDaemonPluginRuntimeRegistryLease: () => ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>;
  createSessionManagedProviderCustodyDispatch: (scope: RunnerManagedProviderCustodyScopeV1) => Promise<RunnerManagedServicesCustodyDispatchV1>;
  createSessionManagedProviderCustodyClient: (scope: RunnerManagedProviderCustodyScopeV1, dependencies: Parameters<
      typeof createRunnerManagedServicesClient
    >[0]['dependencies']) => Promise<ReturnType<typeof createRunnerManagedServicesClient>>;
  managedProviderAccountAuthorityFor: (requester: RequesterSessionRuntimeContext) => ManagedProviderInvocationAccountAuthority | null | undefined;
  createRequesterLaunchModelProjectionReader(requester: RequesterSessionRuntimeContext): import('@/providers/spawn/runtimeCatalog').ProviderRuntimeModelProjectionReader;
  resolveSessionAccountContext: (sessionId: string | null, retainedAttribution?: TrackedSession['requesterWorkAttributionV1'], signal?: AbortSignal) => Promise<RequesterSessionRuntimeContext | null>;
  withSessionAccountHome: <T>(context: RequesterSessionRuntimeContext | null, operation: () => Promise<T>) => Promise<T>;
  shutdownCancellationDomains: ReturnType<typeof createDaemonShutdownCancellationDomains>;
  releaseSessionAccountContext: (context: RequesterSessionRuntimeContext | null) => Promise<void>;
  connectedServiceRuntimeRegistry: ConnectedServiceRuntimeRegistry;
  readSessionMetadata(sessionId: string): Promise<Record<string, unknown> | null>;
  readLentRunAccounts: import('@/daemon/connectedServices/runs/executionRunMaterialization').ExecutionRunConnectedServicesBridge['readLentRunAccounts'];
}>): ReturnType<typeof createRunnerDaemonPluginServicesHost> {
  const setupAnswers: ProjectSetupAnswers = new Map();
  return createRunnerDaemonPluginServicesHost({
    createInvocation: async ({
      sessionId,
      trackedSession: tracked,
      runner,
      retainedAgent,
      executionRunSnapshotId,
      runnerRetainedAgent,
      correlationId,
      executionRunCwd,
      presetAgentCliEnvironment,
      witness,
      managedProviderRetention,
      providerTransition,
      signal,
    }) => {
      let preparationStage: RunnerDaemonPluginServicesPreparationCauseV1['stage'] = 'runner_authority';
      let preserveProviderError = Boolean(providerTransition);
      try {
        const runSnapshot = executionRunSnapshotId && runnerRetainedAgent
          ? runnerExecutionRunSnapshots.read(executionRunSnapshotId, { sessionId, runner, retainedAgent: runnerRetainedAgent })
          : null;
        const admittedRunnerAgent = runSnapshot ? runnerRetainedAgent! : retainedAgent;
        if (runSnapshot?.provider.request && runSnapshot.provider.request.runId !== correlationId) {
          throw new PluginError({ code: 'credential_scope_denied', retryable: false,
            message: 'Execution Run Provider material belongs to a different Run' });
        }
        if (executionRunSnapshotId && (!runSnapshot || !isDeepStrictEqual(runSnapshot.projection.agent?.binding, retainedAgent))) {
          throw new PluginError({ code: 'execution_run_contribution_snapshot_unavailable',
            message: 'Execution Run executable snapshot is unavailable' });
        }
        // Preparation may have waited for a prior invocation to dispose. Keep the
        // runner selected by the authenticated request and verify its tracking key.
        if (
          !tracked || !isCurrentTrackedSession(params.trackedSessionsByKey, tracked)
          || isActivatedExecutionRunFactoryBinding(admittedRunnerAgent) ||
          !authorizeTrackedRunnerAgentDaemonServiceOperation({
            tracked,
            sessionId,
            runner,
            retainedAgent: admittedRunnerAgent,
            witness: undefined,
            allowIdleCurrentGeneration: true,
          })
        ) {
          throw new PluginError({
            code: 'plugin_services_runner_authority_unavailable',
            message:
              'Runner PluginServices exact runner authority is unavailable',
          });
        }
        preparationStage = 'invocation_context';
        const trackedInvocationContext = tracked.runnerAgentInvocationContext;
        // The tracked context owns ordinary Session launch. A snapshot-backed
        // child Run has its own host-authored cwd, supplied by the runner's
        // invocation constructor, before Project membership or Exec resolution.
        if (runSnapshot ? !executionRunCwd?.trim() : executionRunCwd !== undefined) {
          throw new PluginError({ code: 'plugin_services_invocation_context_unavailable',
            message: 'Runner PluginServices invocation context is unavailable' });
        }
        const invocationContext = trackedInvocationContext
          ? Object.freeze({
              cwd: runSnapshot ? executionRunCwd! : trackedInvocationContext.cwd,
              ...(trackedInvocationContext.profileId ? { profileId: trackedInvocationContext.profileId } : {}),
              ...(trackedInvocationContext.secretReferenceOverlay ? { secretReferenceOverlay: trackedInvocationContext.secretReferenceOverlay } : {}),
              environment: Object.freeze({}),
              ...(!runSnapshot && trackedInvocationContext.agentCliLaunch
                ? {
                    agentCliLaunch: trackedInvocationContext.agentCliLaunch,
                  }
                : {}),
              providerBindingActive:
                runSnapshot ? false : trackedInvocationContext.providerBindingActive,
            })
          : null;
        if (!invocationContext) {
          throw new PluginError({
            code: 'plugin_services_invocation_context_unavailable',
            message: 'Runner PluginServices invocation context is unavailable',
          });
        }
        const connectedAdmission = tracked.spawnOptions?.connectedAccountProviderAdmissionV1;
        const requesterAttribution = (providerTransition || connectedAdmission ? readTrackedRequester(tracked, params.serverId) : undefined)
          ?? tracked.requesterWorkAttributionV1
          ?? tracked.spawnOptions?.requesterWorkAttributionV1
          ?? tracked.requesterSessionRuntimeContext?.bootstrap.attribution;
        // Who asked for this Run, when its start named them; `null` where nobody is known.
        const runAccountId = runSnapshot?.nativeRequester === undefined ? undefined : runSnapshot.nativeRequester?.requester.accountId ?? null;
        const connectedAccountBinding = readRunnerConnectedAccountBinding({
          sessionId,
          ...(runSnapshot ? { runKey: correlationId, lentRunAccounts: readLentRunAccounts({ runId: correlationId, runnerIdentity: tracked }) } : {}),
          connectedServiceRuntimeRegistry,
          requester: tracked.requesterSessionRuntimeContext,
          requesterWorkAttribution: requesterAttribution,
          // Where the person's settings stay closed, an account the start didn't lend is none, not a failed read of those settings.
          lentConnectedAccountsOwner: tracked.lentConnectedAccountsOwner
            ?? (keepsAccountContentClosed(tracked, params.externalActionAccountId) ? noConnectedAccountsOwner : undefined),
          sessionAccountId: readSessionAccountId(tracked) ?? params.externalActionAccountId ?? undefined,
          ...(runAccountId !== undefined ? { runAccountId } : {}),
          installedAccountId: params.externalActionAccountId ?? undefined,
        });
        preparationStage = 'registry_acquisition';
        const lease = runSnapshot ? { ...runSnapshot.snapshot.runtimeRegistryLease, release: async () => {} }
          : await acquireDaemonPluginRuntimeRegistryLease();
        let releaseLease = true;
        let providerRequester: RequesterSessionRuntimeContext | null = null;
        const providerTransitionScope = providerTransition ? createProviderLaunchResourceScope() : null;
        const supervisionLaunchAuthorities = new Map<
          string,
          RunnerManagedProviderServerLaunchAuthority
        >();
        const readSupervisionLaunchAuthority = (
          serverId: string,
        ): RunnerManagedProviderServerLaunchAuthority | null =>
          supervisionLaunchAuthorities.get(serverId) ?? null;
        const stampSupervisionLaunchAuthority = (
          spec: ManagedServiceSpec,
        ): void => {
          const expected =
            projectRunnerManagedProviderServerLaunchAuthority(spec);
          if (!expected) return;
          const existing = supervisionLaunchAuthorities.get(expected.serverId);
          if (existing) {
            if (!isDeepStrictEqual(existing, expected)) {
              throw new PluginError({
                code: 'plugin_managed_service_spec_conflict',
                message:
                  'A different managed-service specification already owns this exact lifecycle scope',
              });
            }
            return;
          }
          supervisionLaunchAuthorities.set(expected.serverId, expected);
        };
        const managedProviderCleanup: {
          current: (() => void | Promise<void>) | null;
        } = { current: null };
        const cleanupManagedProvider = async () => {
          supervisionLaunchAuthorities.clear();
          const cleanup = managedProviderCleanup.current;
          managedProviderCleanup.current = null;
          await cleanup?.();
        };
        try {
          const authorizeOperation = (
            operationWitness: typeof witness,
            options?: Readonly<{
              requireActiveTurn?: boolean;
              recordRefusal?: boolean;
            }>,
          ): boolean =>
            authorizeTrackedRunnerAgentDaemonServiceOperation({
              runSnapshotCurrent: !runSnapshot || runnerExecutionRunSnapshots.read(executionRunSnapshotId!, {
                sessionId, runner, retainedAgent: admittedRunnerAgent }) === runSnapshot,
              tracked,
              sessionId,
              runner,
              retainedAgent: admittedRunnerAgent,
              witness: runSnapshot ? undefined : operationWitness,
              allowIdleCurrentGeneration: runSnapshot ? true : options?.requireActiveTurn !== true,
              onRefused: options?.recordRefusal ? predicate => logger.debug(
                '[PluginExec] Native launch runner authority refusal', { predicate, sessionId,
                  ...(runSnapshot ? { executionRunId: correlationId } : {}) }) : undefined,
            });
          preparationStage = 'turn_authority';
          if (!authorizeOperation(witness)) {
            throw new PluginError({
              code: 'plugin_services_turn_authority_unavailable',
              message: 'Runner PluginServices turn authority is unavailable',
            });
          }
          preparationStage = 'current_registration';
          let registration = lease.registry.agentRuntimesByAgentId.get(retainedAgent.agentId);
          if (!registration && providerTransition && !runSnapshot && !managedProviderRetention) {
            // A reattached runner can request its first replacement before the
            // new daemon has activated the Agent's current Provider adapter.
            await activateAgentRuntimeContributionOnDemand(lease.registry, retainedAgent.agentId);
            registration = lease.registry.agentRuntimesByAgentId.get(retainedAgent.agentId);
          }
          let isCurrent = false;
          try {
            isCurrent = registration?.isCurrent() === true;
          } catch {
            isCurrent = false;
          }
          const binding = runSnapshot ? readExecutionRunFactoryBinding(registration) : registration?.sessionRunnerFactoryBinding;
          const currentRegistrationIsExact = Boolean(
            registration &&
            registration.hasPrimaryRuntime &&
            binding &&
            isCurrent &&
            registration.pluginId === retainedAgent.pluginId &&
            registration.agentId === retainedAgent.agentId &&
            registration.sourceCustody &&
            pluginSourceCustodyV1Equal(
              registration.sourceCustody,
              binding.sourceCustody,
            ) &&
            currentAgentBindingMatchesRetainedRunner({
              runnerSnapshotIdentity: runner.snapshotIdentity,
              currentBinding: binding,
              retainedBinding: retainedAgent,
            }),
          );
          const capturedAgentRegistration = currentRegistrationIsExact
            ? registration!
            : null;
          const capturedAgentProviderBinding = capturedAgentRegistration
            ? readLeasedAgentProviderBindingAdapter({
                lease,
                agentId: capturedAgentRegistration.agentId,
              })
            : null;
          const isCapturedAgentRegistrationCurrent = (): boolean => {
            if (
              !capturedAgentRegistration ||
              !capturedAgentProviderBinding ||
              capturedAgentRegistration.providerBinding !==
                capturedAgentProviderBinding.adapter ||
              capturedAgentRegistration.pluginId !==
                capturedAgentProviderBinding.pluginId
            ) {
              return false;
            }
            try {
              return capturedAgentRegistration.isCurrent() === true;
            } catch {
              return false;
            }
          };
          preparationStage = providerTransition ? 'invocation_projection' : 'managed_provider';
          if (providerTransition) {
            const incumbentDeployment = tracked.spawnOptions?.providerBindingMetadataV1?.runtimeBindingBasis?.deployment.kind;
            if (runSnapshot || managedProviderRetention || !capturedAgentRegistration
              || !isCapturedAgentRegistrationCurrent()
              || (invocationContext.providerBindingActive && incumbentDeployment === 'managedLocal')) {
              throw createProviderErrorV1('provider_switch_unsupported');
            }
            providerRequester = await resolveSessionAccountContext(sessionId, requesterAttribution, providerTransition.signal);
            if (tracked.scopedSessionRequester && !providerRequester) {
              throw new PluginError({ code: 'requester_session_not_current', retryable: false });
            }
          } else if (!runSnapshot && !(connectedAdmission && (tracked.lentConnectedAccountsOwner
            || keepsAccountContentClosed(tracked, params.externalActionAccountId))) && (
            connectedAdmission || managedProviderRetention
            || tracked.spawnOptions?.providerBindingMetadataV1?.runtimeBindingBasis?.deployment.kind === 'managedLocal')) {
            providerRequester = await resolveSessionAccountContext(sessionId, requesterAttribution, signal);
          }
          const requesterOrigin = providerRequester
            ? await params.resolveCurrentMachineExecutionOriginContext?.(providerTransition?.signal ?? signal) : undefined;
          let brokerRequester: ManagedProviderRequesterBrokerContext | undefined;
          if (providerRequester) {
            if (!requesterOrigin || providerRequester.bootstrap.homeServerIdentityId !== requesterOrigin.serverIdentityId) {
              throw new PluginError({ code: 'requester_session_not_current' });
            }
            brokerRequester = {
              homeId: requesterOrigin.serverIdentityId,
              api: providerRequester.api,
              bootstrap: providerRequester.bootstrap,
            };
          }
          const preparedProviderTransition = providerTransition && providerTransitionScope
            ? await prepareProviderTransition({
              ...providerTransition, sessionId, tracked, requester: providerRequester,
              agentId: retainedAgent.agentId, lease, launchResourceScope: providerTransitionScope,
            }) : null;
          const providerTransitionPreparation = preparedProviderTransition?.preparation ?? null;
          preparationStage = 'managed_provider';
          const savedSecretOperationContext = providerRequester?.bootstrap.savedSecretOperationContext;
          const requireRequesterProviderAuthority = () => {
            if (!providerRequester) return undefined;
            const accountAuthority = managedProviderAccountAuthorityFor(providerRequester);
            if (!accountAuthority) throw createManagedProviderAuthorityError('runtime_invocation_services');
            return accountAuthority;
          };
          const revalidateManagedProviderBindingGrant = async (
            runtimeBindingBasis: ProviderRuntimeBindingBasisV1,
          ): Promise<boolean> => {
            const trackedRef = tracked.spawnOptions?.modelSelection?.ref;
            const trackedSelection = trackedRef && projectSessionModelRefToExecutionModelSelection(trackedRef).modelSelection;
            const trackedMetadata =
              tracked.spawnOptions?.providerBindingMetadataV1 ?? null;
            if (
              !trackedSelection ||
              !('providerConnectionId' in trackedSelection) ||
              trackedSelection.providerConnectionId === null ||
              !trackedMetadata
            )
              return false;
            resolveDaemonSessionModelTransitionAuthority({
              trackedAgentId: resolveTrackedSessionCatalogAgentId(tracked),
              authorizedAgentId: retainedAgent.agentId,
              trackedSelection,
              trackedSessionBindingMetadata: trackedMetadata,
              requestAgentId: retainedAgent.agentId,
              requestedSelection: {
                ...trackedSelection,
                providerConnectionId: trackedSelection.providerConnectionId,
              },
            });
            const providerSettings = await prepareProviderSettingsForCli({
              readSnapshot: getActiveAccountSettingsSnapshot,
              operationContext: savedSecretOperationContext,
              credentials: params.credentials,
              signal,
            });
            if (!providerSettings) {
              throw new PluginError(createProviderCatalogAdmissionError({ status: 'unavailable', reason: 'scope-retired' }));
            }
            return isRetainedManagedProviderSettingsGrantCurrent({
              machineId: params.machineId,
              providerSettings,
              runtimeBindingBasis,
            });
          };
          const resolveSharedGatewayBinding = async (
            basis: ProviderRuntimeBindingBasisV1,
          ) => {
            const origin = requesterOrigin ?? await params.resolveCurrentMachineExecutionOriginContext?.(signal);
            const accountId = providerRequester ? providerRequester.bootstrap.attribution.accountId : params.externalActionAccountId;
            if (!origin) throw createManagedProviderAuthorityError('gateway_execution_identity', 'execution_origin');
            if (origin.machineId !== params.machineId) {
              throw createManagedProviderAuthorityError('gateway_execution_identity', 'machine_identity');
            }
            if (!accountId) throw createManagedProviderAuthorityError('gateway_execution_identity', 'account_identity');
            return Object.freeze({
              homeId: origin.serverIdentityId,
              accountId,
              connectionId: basis.connectionId,
              machineId: params.machineId,
              consumerId: sessionId,
            });
          };
          const createSharedManagedProjection = (
            created: import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry').ResolvedManagedProviderRuntimeInvocationServices,
            basis: ProviderRuntimeBindingBasisV1,
            metadata: NonNullable<NonNullable<typeof tracked.spawnOptions>['providerBindingMetadataV1']>,
            isCurrent: () => Promise<boolean>,
            revalidateStart?: () => Promise<boolean>,
          ) => {
            if (basis.deployment.kind !== 'managedLocal' || created.lifetime !== 'sharedConsumer') {
              throw createManagedProviderAuthorityError('gateway_shared_custody');
            }
            const deployment = basis.deployment;
            const gatewayRuntime = created.sharedGatewayRuntime;
            const lifetimeScope = createProviderLaunchResourceScope();
            lifetimeScope.register(created.cleanup);
            let currentLaunchScope: ReturnType<typeof createProviderLaunchResourceScope> | null = null;
            lifetimeScope.register(async () => await currentLaunchScope?.retire());
            managedProviderCleanup.current = () => lifetimeScope.release();
            let captured: Pick<Parameters<NonNullable<typeof created.materializeManagedProviderAgentBinding>>[0], 'service' | 'projection'> | null = null;
            const start = createSharedManagedProviderSessionStart({
              readProjection: () => captured,
              start: async () => {
                // Failure retires only this establishment attempt. The
                // Session's admitted invocation remains available to retry.
                await currentLaunchScope?.retire();
                await revalidateStart?.();
                const launchScope = createProviderLaunchResourceScope();
                currentLaunchScope = launchScope;
                const started = await startPublicManagedProviderRuntime({
                  identity: created.bootstrap.identity,
                  request: {
                    reason: 'sessionDemand',
                    connectionId: basis.connectionId,
                    connectionRevision: metadata.connectionRevision,
                    endpointTemplateIds: deployment.managedRuntime.endpointTemplateIds,
                  },
                  acquireRuntime: async () => gatewayRuntime,
                  connectedAccounts: created.connectedAccounts,
                  custody: {
                    ...created,
                    async projectEndpointAccess(input) {
                      const projection = await created.projectEndpointAccess(input);
                      if (projection) captured = { service: input.service, projection };
                      return projection;
                    },
                  },
                  isAuthorizationCurrent: () => !signal.aborted && authorizeOperation(undefined),
                  revalidateAuthorization: isCurrent,
                  signal,
                  launchResourceScope: launchScope,
                });
                if (!started.ok) throw new PluginError({
                  code: started.code,
                  message: 'Managed gateway Session runtime start failed',
                  ...(started.startupFailure ? { failureCause: started.startupFailure.failureCause } : {}),
                });
                launchScope.transfer();
              },
            });
            return Object.freeze({
              start,
              reportSharedGatewayOutage: (report: import('@/plugins/runtime/invocation/services/managedProviderRequestOutage').ManagedProviderRequestOutageReport) =>
                captured?.projection.reportRequestOutage?.(report) ?? false,
              readSharedGatewayAccess: createSharedManagedProviderSessionAccess({
                start,
                readProjection: () => captured,
                ...(created.materializeManagedProviderAgentBinding ? { materialize: created.materializeManagedProviderAgentBinding } : {}),
                endpointTemplateId: basis.endpoint.endpointTemplateId,
                revalidate: isCurrent,
              }),
            });
          };
          const createRemoteManagedProjection = async (
            basis: ProviderRuntimeBindingBasisV1,
            metadata: NonNullable<NonNullable<typeof tracked.spawnOptions>['providerBindingMetadataV1']>,
            hardRevocationRevision: number,
            readsAuthorityCurrent: () => boolean,
            retainedScope?: import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry').RetainedManagedProviderRuntimeInvocationScope,
          ) => await createRemoteManagedProviderSessionProjection({
            sessionId, machineId: params.machineId, basis, metadata, hardRevocationRevision,
            registry: lease.registry, ...(retainedScope ? { retainedScope } : {}), signal,
            isBootstrapCurrent: () => !signal.aborted && authorizeOperation(undefined),
            isCurrent: async () => readsAuthorityCurrent(),
            revalidateAdmission: async scope => await revalidateManagedProviderBindingGrant(basis)
              && await readCurrentPluginHardRevocationRevision({
                paths: resolvePluginStorePaths({ happyHomeDir: configuration.happyHomeDir }), pluginId: scope.pluginId,
              }) === hardRevocationRevision
              && (scope.sourceCustody.kind !== 'managed' || await readCurrentPluginImmutableGenerationIntegrityCurrentness({
                paths: resolvePluginStorePaths({ happyHomeDir: configuration.happyHomeDir }),
                pluginId: scope.pluginId, immutableGenerationId: scope.sourceCustody.immutableGenerationId,
              })) && readsAuthorityCurrent(),
            openBroker: params.openAccountConnectionProviderBrokerAccess
              ? request => params.openAccountConnectionProviderBrokerAccess!(request, brokerRequester)
              : undefined,
            installConsumerCleanup: cleanup => { managedProviderCleanup.current = cleanup; },
            cleanup: cleanupManagedProvider, readSupervisionLaunchAuthority,
            capturedAgentProviderBinding, isCapturedAgentRegistrationCurrent,
          });
          const managedProvider = providerTransition ? null : await (async () => {
            // Snapshot-backed Runs prepare their own Provider binding through
            // execution_run.provider.prepare_v1. The tracked Session's binding
            // belongs to its parent and cannot supply a second Run authority.
            if (runSnapshot) return null;
            if (connectedAdmission) {
              preserveProviderError = true;
              const selection = tracked.spawnOptions?.modelSelection;
              const admission = ConnectedAccountProviderSessionAdmissionV1Schema.parse(connectedAdmission);
              if (selection?.v !== 2 || selection.ref.source !== 'connected_account'
                || !areConnectedAccountSessionModelRefsEqual(selection.ref, admission.selection)) {
                throw createProviderErrorV1('provider_authorization_changed');
              }
              const connectedAccount = { sessionId, admission, requester: requesterAttribution ?? null };
              const pluginId = admission.binding.purpose.consumer.pluginId;
              const storePaths = resolvePluginStorePaths({ happyHomeDir: configuration.happyHomeDir });
              const revision = await readCurrentPluginHardRevocationRevision({ paths: storePaths, pluginId });
              if (managedProviderRetention && (
                managedProviderRetention.custody !== 'daemonShared' ||
                !('connectedAccount' in managedProviderRetention) ||
                JSON.stringify(managedProviderRetention.connectedAccount) !== JSON.stringify(connectedAccount) ||
                managedProviderRetention.providerPluginHardRevocationRevisionAtAdmission !== revision
              )) throw createProviderErrorV1('provider_authorization_changed');
              const isCurrent = () => !signal.aborted && authorizeOperation(undefined);
              const reopened = reopenManagedPurposeSession({
                ...await readConnectedAccountProviderPorts({ requester: providerRequester, tracked, lease, admission, sessionId, signal }),
                admission: connectedAdmission, lease, agentId: retainedAgent.agentId, machineId: params.machineId, signal,
              });
              if (!reopened) throw createProviderErrorV1('provider_authorization_changed');
              const lifetime = createProviderLaunchResourceScope();
              managedProviderCleanup.current = () => lifetime.release();
              let gateway: Awaited<ReturnType<typeof reopened.openGateway>> | undefined;
              return Object.freeze({
                bootstrap: { v: 1 as const, custody: 'daemonShared' as const, connectedAccount, requestAuth: null,
                  providerPluginHardRevocationRevisionAtAdmission: revision },
                connectedAccounts: null,
                isCurrent,
                readSupervisionLaunchAuthority,
                async start() {
                  const result = await withSessionAccountHome(providerRequester, () => reopened.openGateway({ kind: 'session', sessionId }));
                  if (!result.ok) throw createRunnerDaemonPluginServicesPreparationError(result.error, 'managed_provider', { preserveProviderError: true });
                  gateway = result;
                  lifetime.register(result.cleanup);
                },
                async readSharedGatewayAccess() {
                  if (!gateway?.ok) throw createProviderErrorV1('provider_endpoint_unavailable');
                  return gateway.access;
                },
                materializeAgentBinding: reopened.materializeAgentBinding,
              });
            }
            if (managedProviderRetention) {
              const retained = managedProviderRetention;
              if (!('scope' in retained) || retained.scope.sessionId !== sessionId) {
                throw new PluginError({
                  code: 'plugin_services_managed_provider_retention_mismatch',
                  message:
                    'Retained managed Provider authority belongs to another Session',
                });
              }
              const scope = retained.scope;
              const createRetainedInvocation =
                lease.registry
                  .createRetainedManagedProviderRuntimeInvocationServices;
              if (!createRetainedInvocation) {
                throw createManagedProviderAuthorityError('retained_invocation_services');
              }
              const storePaths = resolvePluginStorePaths({
                happyHomeDir: configuration.happyHomeDir,
              });
              const readsRetainedAuthorityCurrent = (): boolean => {
                const currentBasis =
                  tracked.spawnOptions?.providerBindingMetadataV1
                    ?.runtimeBindingBasis;
                return (
                  !signal.aborted &&
                  authorizeTrackedRunnerAgentDaemonServiceOperation({
                    tracked,
                    sessionId,
                    runner,
                    retainedAgent: admittedRunnerAgent,
                    witness: undefined,
                    allowIdleCurrentGeneration: true,
                  }) &&
                  currentBasis !== undefined &&
                  sameProviderRuntimeBindingBasis(
                    currentBasis,
                    scope.runtimeBindingBasis,
                  )
                );
              };
              const retainedCustodyDispatch =
                retained.custody === 'daemonShared' ? null
                  : await createSessionManagedProviderCustodyDispatch(scope);
              let runnerReportedNoProvider = false;
              const readAdoptedPublicOutcome = async () => {
                if (!retainedCustodyDispatch) return null;
                const outcome = await retainedCustodyDispatch({
                  v: 1,
                  kind: 'readAdoptedPublicOutcome',
                  claim: scope,
                });
                if (outcome.kind !== 'adoptedPublicOutcome') {
                  throw createManagedProviderAuthorityError('retained_public_outcome');
                }
                runnerReportedNoProvider = outcome.outcome === null;
                return outcome.outcome;
              };
              const { revision: currentHardRevocationRevision, installed } =
                await readCurrentPluginRevocationAuthority({ paths: storePaths, pluginId: scope.pluginId });
              if (currentHardRevocationRevision !== retained.providerPluginHardRevocationRevisionAtAdmission
                || (scope.sourceCustody.kind === 'managed' && !installed)) {
                throw createManagedProviderAuthorityError('retained_hard_revocation');
              }
              const retainedBasis = scope.runtimeBindingBasis;
              if (retainedBasis.deployment.kind === 'managedLocal'
                && isRemoteProviderGatewayPlacement(retainedBasis.deployment.gatewayPlacement, params.machineId)) {
                const metadata = tracked.spawnOptions?.providerBindingMetadataV1;
                if (retained.custody !== 'daemonShared' || !metadata || !readsRetainedAuthorityCurrent()) {
                  throw createManagedProviderAuthorityError('retained_remote_authority');
                }
                return await createRemoteManagedProjection(retainedBasis, metadata, currentHardRevocationRevision,
                  readsRetainedAuthorityCurrent, {
                    sessionId: scope.sessionId, runtimeBindingBasis: retainedBasis,
                    identity: { pluginId: scope.pluginId, localId: scope.providerLocalId }, occurrenceId: scope.occurrenceId,
                    sourceCustody: scope.sourceCustody, manifestAuthority: scope.manifestAuthority, operationClaimId: scope.operationClaimId,
                    runnerSnapshotIdentity: runner.snapshotIdentity,
                  });
              }
              const retainedSelection = tracked.spawnOptions?.modelSelection;
              const modelCatalogs = retained.custody === 'daemonShared' && retainedSelection
                ? await readRetainedSessionManagedSourceModelCatalogs({
                  selection: retainedSelection,
                  machineId: params.machineId,
                  lease,
                  snapshot: savedSecretOperationContext ? savedSecretOperationContext.readSnapshot() : getActiveAccountSettingsSnapshot(),
                  runtimeBindingBasis: retainedBasis,
                  signal,
                }) : undefined;
              const created = await createRetainedInvocation({
                accountAuthority: requireRequesterProviderAuthority(),
                ...(modelCatalogs === undefined ? {} : { modelCatalogs }),
                ...(retained.custody === 'daemonShared'
                  ? { sharedGateway: await resolveSharedGatewayBinding(scope.runtimeBindingBasis) }
                  : {}),
                scope: {
                  sessionId: scope.sessionId,
                  runtimeBindingBasis: scope.runtimeBindingBasis,
                  identity: {
                    pluginId: scope.pluginId,
                    localId: scope.providerLocalId,
                  },
                  occurrenceId: scope.occurrenceId,
                  sourceCustody: scope.sourceCustody,
                  manifestAuthority: scope.manifestAuthority,
                  operationClaimId: scope.operationClaimId,
                  runnerSnapshotIdentity: runner.snapshotIdentity,
                },
                signal,
                isCurrent: readsRetainedAuthorityCurrent,
                readAdoptedPublicOutcome,
                revalidatePolicy: () => revalidateManagedProviderBindingGrant(retainedBasis),
              });
              // The runner may have already fenced its own projected Provider.
              // That confirmed absence still permits its Agent services to rebind.
              if (!created && runnerReportedNoProvider) return null;
              if (created) managedProviderCleanup.current = () => created.cleanup();
              if (!created || (retained.custody === 'daemonShared') !== (created.lifetime === 'sharedConsumer')) {
                throw createManagedProviderAuthorityError('retained_reauthorization');
              }
              const bootstrap = created.bootstrap;
              const isRetainedProviderCurrent = async () =>
                await isRetainedManagedProviderInvocationCurrent({
                  readsRetainedAuthorityCurrent,
                });
              const retainedSessionBindingMetadata =
                tracked.spawnOptions?.providerBindingMetadataV1;
              if (!retainedSessionBindingMetadata) {
                throw new PluginError({
                  code: 'plugin_services_managed_provider_materialization_authority_changed',
                  message:
                    'Retained managed Provider binding metadata is unavailable',
                });
              }
              const sharedProjection = created.lifetime === 'sharedConsumer'
                ? createSharedManagedProjection(
                    created,
                    scope.runtimeBindingBasis,
                    retainedSessionBindingMetadata,
                    isRetainedProviderCurrent,
                  )
                : null;
              return Object.freeze({
                bootstrap: Object.freeze({
                  v: 1 as const,
                  ...(sharedProjection ? { custody: 'daemonShared' as const } : {}),
                  scope,
                  requestAuth: sharedProjection ? null : bootstrap.requestAuth,
                  providerPluginHardRevocationRevisionAtAdmission:
                    currentHardRevocationRevision,
                  sessionBindingMetadata: retainedSessionBindingMetadata,
                }),
                connectedAccounts: created.connectedAccounts,
                readSupervisionLaunchAuthority,
                ...(sharedProjection ? {
                  readSharedGatewayAccess: sharedProjection.readSharedGatewayAccess,
                  reportSharedGatewayOutage: sharedProjection.reportSharedGatewayOutage,
                } : {}),
                start: async () => {
                  if (sharedProjection) return await sharedProjection.start();
                  const outcome = await readAdoptedPublicOutcome();
                  if (
                    !outcome ||
                    outcome.operationClaimId !== scope.operationClaimId ||
                    !outcome.endpointTemplateIds.includes(
                      scope.runtimeBindingBasis.endpoint.endpointTemplateId,
                    ) ||
                    !(await isRetainedProviderCurrent())
                  ) {
                    throw createManagedProviderAuthorityError('retained_public_outcome');
                  }
                },
                materializeAgentBinding: async ({
                  endpointUrl,
                  credentialPlaceholder,
                }: Readonly<{
                  endpointUrl: string;
                  credentialPlaceholder: string | null;
                }>) => {
                  const basis = scope.runtimeBindingBasis;
                  const metadata =
                    tracked.spawnOptions?.providerBindingMetadataV1;
                  const outcome = await readAdoptedPublicOutcome();
                  const sharedEndpoint = sharedProjection
                    ? await sharedProjection.readSharedGatewayAccess()
                    : null;
                  const endpoint = outcome?.endpoints.find(
                    (entry) =>
                      entry.endpointTemplateId ===
                      basis.endpoint.endpointTemplateId,
                  );
                  let assessed: ReturnType<typeof assessProviderEndpoint> | null =
                    null;
                  try {
                    assessed = assessProviderEndpoint(endpointUrl);
                  } catch {
                    assessed = null;
                  }
                  if (
                    !capturedAgentProviderBinding ||
                    (credentialPlaceholder === null) !==
                      (basis.runtimeCredentialTransport === null) ||
                    !metadata?.model ||
                    !assessed ||
                    (sharedEndpoint ? (
                      assessed.locality !== 'loopback'
                      || new URL(assessed.normalizedUrl).hostname !== '127.0.0.1'
                      || new URL(assessed.normalizedUrl).protocol !== 'http:'
                      || new URL(assessed.normalizedUrl).pathname
                        !== new URL(sharedEndpoint.endpointUrl).pathname
                    ) : (!endpoint || assessed.normalizedUrl !== endpoint.endpointUrl))
                  ) {
                    await cleanupManagedProvider().catch(() => undefined);
                    throw new PluginError({
                      code: 'plugin_services_managed_provider_materialization_authority_changed',
                      message:
                        'Retained managed Provider pre-open materialization authority is unavailable',
                    });
                  }
                  return await materializeRunnerManagedProviderAgentBinding({
                    capturedAgentBinding: capturedAgentProviderBinding,
                    isCapturedAgentRegistrationCurrent:
                      isCapturedAgentRegistrationCurrent,
                    isManagedProviderCurrent: isRetainedProviderCurrent,
                    cleanup: cleanupManagedProvider,
                    runtimeBindingBasis: basis,
                    model: metadata.model,
                    modelSettings: metadata.modelSettings,
                    endpointUrl: assessed.normalizedUrl,
                    compatibilityFingerprint: metadata.compatibilityFingerprint,
                    credential:
                      credentialPlaceholder === null
                        ? { kind: 'none' }
                        : {
                            kind: 'apiKey',
                            transport: basis.runtimeCredentialTransport!,
                            value: credentialPlaceholder,
                          },
                  });
                },
                isCurrent: isRetainedProviderCurrent,
              });
            }
            const trackedRef = tracked.spawnOptions?.modelSelection?.ref;
            const trackedSelection = trackedRef && projectSessionModelRefToExecutionModelSelection(trackedRef).modelSelection;
            const trackedBindingMetadata =
              tracked.spawnOptions?.providerBindingMetadataV1 ?? null;
            const trackedRuntimeBindingBasis =
              trackedBindingMetadata?.runtimeBindingBasis ?? null;
            if (
              !trackedSelection ||
              !('providerConnectionId' in trackedSelection) ||
              trackedSelection.providerConnectionId === null ||
              !trackedRuntimeBindingBasis ||
              trackedRuntimeBindingBasis.deployment.kind !== 'managedLocal'
            ) {
              return null;
            }
            const requestedRef = resolveModelSelectionIntentFromSessionMetadata(
              await readSessionMetadata(sessionId),
              trackedSelection.agentTargetKey,
            )?.selection ?? trackedSelection;
            const requestedModelSelection = projectSessionModelRefToExecutionModelSelection(requestedRef).modelSelection;
            if (!requestedModelSelection || !('providerConnectionId' in requestedModelSelection)
              || requestedModelSelection.providerConnectionId === null) {
              throw createManagedProviderAuthorityError('authorization_binding');
            }
            const authority = resolveDaemonSessionModelTransitionAuthority({
              trackedAgentId: resolveTrackedSessionCatalogAgentId(tracked),
              authorizedAgentId: retainedAgent.agentId,
              trackedSelection,
              trackedSessionBindingMetadata: trackedBindingMetadata,
              requestAgentId: retainedAgent.agentId,
              requestedSelection: {
                ...requestedModelSelection,
                providerConnectionId: requestedModelSelection.providerConnectionId,
              },
            });
            const authorization =
              await authorizeSessionModelTransitionProviderTargetWithLease({
                signal,
                sessionId,
                machineId: params.machineId,
                agentId: authority.agentId,
                agentTargetKey: authority.agentTargetKey,
                lease,
                savedSecretOperationContext,
                ...(providerRequester ? { readModelProjection: createRequesterLaunchModelProjectionReader(providerRequester) } : {}),
                input: authority.input,
              });
            const runtimeBindingBasis = authorization.runtimeBindingBasis;
            if (runtimeBindingBasis.deployment.kind !== 'managedLocal') {
              throw createManagedProviderAuthorityError('authorization_deployment');
            }
            if (
              !sameProviderRuntimeBindingBasis(
                trackedRuntimeBindingBasis,
                runtimeBindingBasis,
              )
            ) {
              throw createManagedProviderAuthorityError('authorization_binding');
            }
            const identity =
              runtimeBindingBasis.deployment.implementationIdentity;
            const createInvocation =
              lease.registry.createManagedProviderRuntimeInvocationServices;
            if (!createInvocation) {
              throw createManagedProviderAuthorityError('runtime_invocation_services');
            }
            const storePaths = resolvePluginStorePaths({
              happyHomeDir: configuration.happyHomeDir,
            });
            const providerPluginHardRevocationRevisionAtAdmission =
              await readCurrentPluginHardRevocationRevision({
                paths: storePaths,
                pluginId: identity.pluginId,
              });
            let readAdoptedPublicOutcome:
              | ReturnType<
                  typeof createRunnerManagedServicesClient
                >['readAdoptedPublicOutcome']
              | null = null;
            const readsSessionProviderAuthorityCurrent = (): boolean => {
              const currentBasis =
                tracked.spawnOptions?.providerBindingMetadataV1
                  ?.runtimeBindingBasis;
              return (
                !signal.aborted &&
                authorizeTrackedRunnerAgentDaemonServiceOperation({
                  tracked,
                  sessionId,
                  runner,
                  retainedAgent: admittedRunnerAgent,
                  witness: undefined,
                  allowIdleCurrentGeneration: true,
                }) &&
                currentBasis !== undefined &&
                sameProviderRuntimeBindingBasis(currentBasis, runtimeBindingBasis)
              );
            };
            if (isRemoteProviderGatewayPlacement(runtimeBindingBasis.deployment.gatewayPlacement, params.machineId)) {
              return await createRemoteManagedProjection(runtimeBindingBasis, authorization.sessionBindingMetadata,
                providerPluginHardRevocationRevisionAtAdmission, readsSessionProviderAuthorityCurrent);
            }
            const createdManagedProviderInvocation = await createInvocation({
              identity,
              accountAuthority: requireRequesterProviderAuthority(),
              purposeBindings: runtimeBindingBasis.deployment.purposeBindings,
              ...(authorization.managedSourceModelCatalogs === undefined ? {} : {
                modelCatalogs: authorization.managedSourceModelCatalogs,
              }),
              ...(runtimeBindingBasis.deployment.managedRuntime.sharing === 'connectionMachine'
                ? { sharedGateway: await resolveSharedGatewayBinding(runtimeBindingBasis) }
                : {}),
              operationClaim: {
                kind: 'sessionDemand',
                sessionId,
                runtimeBindingBasis,
                bindSessionCustody: async (custodyScope, dependencies) => {
                  const runnerCustodyScope: RunnerManagedProviderCustodyScopeV1 =
                    Object.freeze({
                      v: 1,
                      sessionId: custodyScope.sessionId,
                      runtimeBindingBasis: custodyScope.runtimeBindingBasis,
                      pluginId: custodyScope.identity.pluginId,
                      providerLocalId: custodyScope.identity.localId,
                      occurrenceId: custodyScope.occurrenceId,
                      sourceCustody: custodyScope.sourceCustody,
                      manifestAuthority: custodyScope.manifestAuthority,
                      operationClaimId: custodyScope.operationClaimId,
                    });
                  const custodyClient =
                    await createSessionManagedProviderCustodyClient(
                      runnerCustodyScope,
                      dependencies,
                    );
                  readAdoptedPublicOutcome =
                    custodyClient.readAdoptedPublicOutcome;
                  return Object.freeze({
                    managedServices: Object.freeze({
                      observeWorkload: custodyClient.services.observeWorkload,
                      dependencies: custodyClient.services.dependencies,
                      supervise(
                        spec: Parameters<
                          typeof custodyClient.services.supervise
                        >[0],
                        options?: Parameters<
                          typeof custodyClient.services.supervise
                        >[1],
                      ) {
                        stampSupervisionLaunchAuthority(spec);
                        return custodyClient.services.supervise(spec, options);
                      },
                    }),
                    projectEndpointAccess: custodyClient.projectEndpointAccess,
                    adoptService: async (serviceId) => {
                      await custodyClient.commitAdoption(serviceId);
                    },
                    readAdoptedPublicOutcome:
                      custodyClient.readAdoptedPublicOutcome,
                  });
                },
              },
              signal,
              isCurrent: readsSessionProviderAuthorityCurrent,
            });
            if (!createdManagedProviderInvocation) {
              throw createManagedProviderAuthorityError('runtime_invocation_preparation');
            }
            managedProviderCleanup.current = () =>
              createdManagedProviderInvocation.cleanup();
            const bootstrap = createdManagedProviderInvocation.bootstrap;
            if (bootstrap.identity.pluginId !== identity.pluginId || bootstrap.identity.localId !== identity.localId) {
              throw createManagedProviderAuthorityError('runtime_authority_changed', 'bootstrap_identity');
            }
            if (await readCurrentPluginHardRevocationRevision({ paths: storePaths, pluginId: identity.pluginId })
                !== providerPluginHardRevocationRevisionAtAdmission) {
              throw createManagedProviderAuthorityError('runtime_authority_changed', 'hard_revocation_revision');
            }
            if (bootstrap.sourceCustody.kind === 'managed' && !await readCurrentPluginImmutableGenerationIntegrityCurrentness({
              paths: storePaths, pluginId: identity.pluginId, immutableGenerationId: bootstrap.sourceCustody.immutableGenerationId,
            })) {
              throw createManagedProviderAuthorityError('runtime_authority_changed', 'source_integrity');
            }
            const managedRuntimeDeclaration =
              lease.registry.contributes.providers?.find(
                (provider) =>
                  provider.identity.pluginId === identity.pluginId &&
                  provider.identity.localId === identity.localId,
              )?.definition.managedRuntime;
            if (
              managedRuntimeDeclaration?.kind !== 'managed' ||
              !lease.registry.acquireManagedProviderRuntime
            ) {
              throw createManagedProviderAuthorityError('public_runtime_declaration');
            }
            const providerConnectionRevision =
              authorization.sessionBindingMetadata.connectionRevision;
            const revalidateSessionProviderStart = async () => {
              if (!await revalidateManagedProviderBindingGrant(runtimeBindingBasis)) {
                throw createManagedProviderAuthorityError('retained_reauthorization');
              }
              if (await readCurrentPluginHardRevocationRevision({
                paths: storePaths, pluginId: identity.pluginId,
              }) !== providerPluginHardRevocationRevisionAtAdmission) {
                throw createManagedProviderAuthorityError('retained_hard_revocation');
              }
              return true;
            };
            const sharedProjection = createdManagedProviderInvocation.lifetime === 'sharedConsumer'
              ? createSharedManagedProjection(
                  createdManagedProviderInvocation,
                  runtimeBindingBasis,
                  authorization.sessionBindingMetadata,
                  async () => readsSessionProviderAuthorityCurrent(),
                  revalidateSessionProviderStart,
                )
              : null;
            let startPromise: Promise<void> | null = null;
            const start = (): Promise<void> => {
              startPromise ??= (async () => {
                if (sharedProjection) {
                  await sharedProjection.start();
                  return;
                }
                const launchResourceScope = createProviderLaunchResourceScope();
                const started = await startPublicManagedProviderRuntime({
                  identity,
                  request: Object.freeze({
                    reason: 'sessionDemand' as const,
                    connectionId: trackedSelection.providerConnectionId,
                    connectionRevision: providerConnectionRevision,
                    endpointTemplateIds: Object.freeze([
                      ...managedRuntimeDeclaration.endpointTemplateIds,
                    ]),
                  }),
                  acquireRuntime: async (requestedIdentity) =>
                    await lease.registry.acquireManagedProviderRuntime!(
                      requestedIdentity,
                    ),
                  connectedAccounts:
                    createdManagedProviderInvocation.connectedAccounts,
                  custody: createdManagedProviderInvocation,
                  isAuthorizationCurrent: readsSessionProviderAuthorityCurrent,
                  revalidateAuthorization: revalidateSessionProviderStart,
                  signal,
                  launchResourceScope,
                });
                if (!started.ok) {
                  throw new PluginError({
                    code: started.code,
                    message: 'Managed Provider Session runtime start failed',
                    ...(started.startupFailure ? { failureCause: started.startupFailure.failureCause } : {}),
                  });
                }
                const retire = launchResourceScope.transfer();
                const cleanupInvocation = managedProviderCleanup.current;
                managedProviderCleanup.current = async () => {
                  await retire?.();
                  await cleanupInvocation?.();
                };
              })();
              return startPromise;
            };
            const isManagedProviderCurrent = () => isRetainedManagedProviderInvocationCurrent({
              readsRetainedAuthorityCurrent: readsSessionProviderAuthorityCurrent,
            });
            return Object.freeze({
              bootstrap: Object.freeze({
                v: 1 as const,
                ...(sharedProjection ? { custody: 'daemonShared' as const } : {}),
                scope: Object.freeze({
                  v: 1 as const,
                  sessionId: sessionId,
                  runtimeBindingBasis,
                  pluginId: identity.pluginId,
                  providerLocalId: identity.localId,
                  occurrenceId: bootstrap.occurrenceId,
                  sourceCustody: bootstrap.sourceCustody,
                  manifestAuthority: bootstrap.manifestAuthority,
                  operationClaimId: bootstrap.operationClaimId,
                }),
                requestAuth: sharedProjection ? null : bootstrap.requestAuth,
                providerPluginHardRevocationRevisionAtAdmission,
                sessionBindingMetadata: authorization.sessionBindingMetadata,
              }),
              connectedAccounts:
                createdManagedProviderInvocation.connectedAccounts,
              readSupervisionLaunchAuthority,
              start,
              ...(sharedProjection ? {
                readSharedGatewayAccess: sharedProjection.readSharedGatewayAccess,
                reportSharedGatewayOutage: sharedProjection.reportSharedGatewayOutage,
              } : {}),
              materializeAgentBinding: async ({
                endpointUrl,
                credentialPlaceholder,
              }: Readonly<{
                endpointUrl: string;
                credentialPlaceholder: string | null;
              }>) => {
                if (
                  !startPromise ||
                  !capturedAgentProviderBinding ||
                  (!sharedProjection && !readAdoptedPublicOutcome) ||
                  (credentialPlaceholder === null) !==
                    (runtimeBindingBasis.runtimeCredentialTransport === null)
                ) {
                  await cleanupManagedProvider().catch(() => undefined);
                  throw new PluginError({
                    code: 'plugin_services_managed_provider_materialization_authority_changed',
                    message:
                      'Managed Provider pre-open materialization authority is unavailable',
                  });
                }
                await startPromise;
                let assessed: ReturnType<typeof assessProviderEndpoint>;
                try {
                  assessed = assessProviderEndpoint(endpointUrl);
                } catch {
                  await cleanupManagedProvider().catch(() => undefined);
                  throw new PluginError({
                    code: 'plugin_services_managed_provider_materialization_authority_changed',
                    message:
                      'Managed Provider materialization endpoint is invalid',
                  });
                }
                const adopted = await readAdoptedPublicOutcome?.();
                const sharedEndpoint = sharedProjection
                  ? await sharedProjection.readSharedGatewayAccess()
                  : null;
                const adoptedEndpoint = adopted?.endpoints.find(
                  (entry) =>
                    entry.endpointTemplateId ===
                    runtimeBindingBasis.endpoint.endpointTemplateId,
                );
                if (
                  assessed.locality !== 'loopback' ||
                  (sharedEndpoint ? (
                    new URL(assessed.normalizedUrl).hostname !== '127.0.0.1'
                    || new URL(assessed.normalizedUrl).protocol !== 'http:'
                    || new URL(assessed.normalizedUrl).pathname
                      !== new URL(sharedEndpoint.endpointUrl).pathname
                  ) : (!adopted ||
                  adopted.operationClaimId !== bootstrap.operationClaimId ||
                  !adoptedEndpoint ||
                  assessed.normalizedUrl !== adoptedEndpoint.endpointUrl))
                ) {
                  await cleanupManagedProvider().catch(() => undefined);
                  throw new PluginError({
                    code: 'plugin_services_managed_provider_materialization_authority_changed',
                    message:
                      'Managed Provider adopted endpoint materialization facts are unavailable',
                  });
                }
                return await materializeRunnerManagedProviderAgentBinding({
                  capturedAgentBinding: capturedAgentProviderBinding,
                  isCapturedAgentRegistrationCurrent:
                    isCapturedAgentRegistrationCurrent,
                  isManagedProviderCurrent,
                  cleanup: cleanupManagedProvider,
                  runtimeBindingBasis,
                  model: authorization.model,
                  modelSettings: authorization.sessionBindingMetadata.modelSettings,
                  endpointUrl: assessed.normalizedUrl,
                  compatibilityFingerprint: authorization.sessionBindingMetadata.compatibilityFingerprint,
                  credential:
                    credentialPlaceholder === null
                      ? { kind: 'none' }
                      : {
                          kind: 'apiKey',
                          transport:
                            runtimeBindingBasis.runtimeCredentialTransport!,
                          value: credentialPlaceholder,
                        },
                });
              },
              isCurrent: isManagedProviderCurrent,
            });
          })();
          preparationStage = 'retained_agent_services';
          const createRetained =
            lease.registry.createRetainedRunnerAgentInvocationServices;
          if (!createRetained) {
            throw new PluginError({
              code: 'plugin_services_retained_generation_unavailable',
              message: 'Retained Runner Agent PluginServices are unavailable',
            });
          }
          // Account/Session custody is independent of whether this Machine has
          // an optional native isolation policy/transport port installed.
          const isolationOrigin = await params.resolveCurrentMachineExecutionOriginContext?.(signal) ?? null;
          const { resolve: resolveIsolationIdentity, isCurrent: isolationStillCurrent, prefetch: prefetchIsolationIdentity } = createRunnerIsolationIdentity({
            signal, serverId: params.serverId, serverBaseUrl: params.serverBaseUrl, machineId: params.machineId,
            sessionId, credentials: params.credentials, custodianAccountId: params.externalActionAccountId,
            tracked, origin: isolationOrigin, readOrigin: params.resolveCurrentMachineExecutionOriginContext,
            nativeRequester: runSnapshot?.nativeRequester,
            isCurrent: () => authorizeOperation(undefined) && isCurrentTrackedSession(params.trackedSessionsByKey, tracked)
              && tracked.reportMarkerCustody?.retiring !== true,
            ...(params.resolveRequesterSessionRuntimeContext ? { resolveRuntime: (requestSignal: AbortSignal) =>
              resolveSessionAccountContext(sessionId, requesterAttribution, requestSignal) } : {}),
            releaseRuntime: releaseSessionAccountContext,
          });
          // Every native launch of this invocation (the Agent at open, Git, tools) consumes it.
          prefetchIsolationIdentity();
          let runNativeOperation: ExecutionRunNativeOperationOwner | undefined;
          const providerEnvironmentKeys = capturedAgentProviderBinding
            ? readProviderOwnedEnvironmentKeys(capturedAgentProviderBinding.support.authIsolation) : [];
          const providerNativeHome = runSnapshot ? readLeasedAgentProviderNativeHome({ lease, agentId: retainedAgent.agentId }) : undefined;
          const prepareNativeOperation = runSnapshot ? async (nativeSignal: AbortSignal, cwd?: string,
            launch?: ExecutionRunLaunchInput) => {
            // A Connected Account/combined Run retains its canonical selected
            // material and state descriptor. Missing material there stays a
            // typed refusal; a second empty generation must not replace it.
            if (connectedAccountBinding.hasRunAccounts) return undefined;
            if (!params.agentIsolation) return undefined;
            if (!runNativeOperation) {
              const machine = params.getApiMachineForSessions();
              if (!machine) throw new PluginError({ code: 'agent_isolation_unavailable',
                message: 'Run native execution is unavailable', retryable: false });
              runNativeOperation = createExecutionRunNativeOperationOwner({
                machine, agentIsolation: params.agentIsolation, ingress: { signal },
                resolveRequesterIdentity: () => resolveIsolationIdentity(nativeSignal),
                providerEnvironmentKeys,
                pickedSecretNames: runSnapshot.pickedSecretNames,
                sessionAccountId: (tracked.requesterWorkAttributionV1 ?? tracked.spawnOptions?.requesterWorkAttributionV1
                  ?? tracked.scopedSessionRequester?.attribution)?.accountId ?? params.externalActionAccountId,
                ...(runSnapshot.provider.preparation
                  ? { providerLaunch: { agentId: retainedAgent.agentId,
                      descriptor: providerNativeHome?.descriptor,
                      read: async () => await runSnapshot.provider.preparation } } : {}),
              });
            }
            return await runNativeOperation.prepareNativeOperation(cwd ?? invocationContext.cwd, nativeSignal, correlationId, launch);
          } : undefined;
          const agentIsolation = createAgentIsolationSessionContext({
            machine: params.agentIsolation, managedHappierBinaryPath: params.agentIsolation?.managedHappierBinaryPath,
            ...(runSnapshot?.nativeRequester !== undefined
              ? { requesterIdentity: runSnapshot.nativeRequester ?? { kind: 'unknown', reason: 'session_requester_unavailable' } }
              : { sessionRequester: tracked.requesterWorkAttributionV1,
                  sessionRequesterHomeServerIdentityId: tracked.requesterSessionRuntimeContext?.bootstrap.homeServerIdentityId }),
            sessionCustodianAccountId: params.externalActionAccountId,
            hostHomeServerIdentityId: isolationOrigin?.machineId === params.machineId ? isolationOrigin.serverIdentityId : null,
            resolveRequesterIdentity: resolveIsolationIdentity,
            providerEnvironmentKeys,
            readMaterial: () => (runSnapshot ? connectedAccountBinding.readTarget()
              : connectedServiceRuntimeRegistry.getBySessionId(sessionId))?.agentLaunchMaterials,
          });
          const invocationProjection = await createRetained({
            binding: retainedAgent,
            runnerSnapshotIdentity: runner.snapshotIdentity,
            sessionId,
            requesterAccountId: readOtherWorkAccountId(tracked, runSnapshot?.nativeRequester, params.externalActionAccountId),
            ...connectedAccountBinding.binding,
            managedDependencyRetention:
              tracked.runnerManagedDependencyRetentionV1 ?? {
                v: 1 as const,
                sourceCustodies: [],
                qualifiedDependencyIds: [],
              },
            correlationId,
            cwd: invocationContext.cwd,
            environment: invocationContext.environment,
            ...(invocationContext.agentCliLaunch
              ? {
                  agentCliLaunch: invocationContext.agentCliLaunch,
                }
              : {}),
            ...(runSnapshot && presetAgentCliEnvironment ? { presetAgentCliEnvironment } : {}),
            agentIsolation,
            prepareNativeOperation,
            providerBindingActive: invocationContext.providerBindingActive,
            signal,
            isOccurrenceCurrent: () => authorizeOperation(undefined),
          });
          preparationStage = 'invocation_projection';
          const executeCurrentGlobalAction: RunnerDaemonCurrentGlobalActionExecutor =
            async (actionOrRef, actionInput, options, operationWitness) => {
              if (typeof actionOrRef !== 'string') {
                throw new PluginError({
                  code: 'plugin_action_generation_private_unavailable',
                  message:
                    'A retained Runner cannot substitute the current plugin generation for an exact generation-private action handler',
                });
              }
              const currentLease =
                await acquireDaemonPluginRuntimeRegistryLease();
              try {
                const createCurrentActions =
                  currentLease.registry
                    .createRetainedRunnerAgentCurrentGlobalActionsService;
                if (!createCurrentActions) {
                  throw new PluginError({
                    code: 'plugin_services_retained_generation_unavailable',
                    message:
                      'Retained Runner current-global Actions are unavailable',
                  });
                }
                const currentActions = await createCurrentActions({
                  binding: retainedAgent,
                  runnerSnapshotIdentity: runner.snapshotIdentity,
                  sessionId,
                  correlationId,
                  signal,
                  readActiveTurnAdmissionWitness: () => operationWitness ?? null,
                  isOccurrenceCurrent: () =>
                    authorizeOperation(operationWitness, {
                      requireActiveTurn: true,
                    }),
                });
                if (
                  !authorizeOperation(operationWitness, {
                    requireActiveTurn: true,
                  })
                ) {
                  throw new PluginError({
                    code: 'plugin_services_turn_authority_unavailable',
                    message:
                      'Runner PluginServices Action lost its exact active-turn authority before execution',
                  });
                }
                // This is the runtime parse boundary: the
                // canonical ActionsService validates the
                // action-specific input and output schemas.
                const executeCurrentAction = currentActions.execute as (
                  action: Parameters<RunnerDaemonCurrentGlobalActionExecutor>[0],
                  actionInput: Parameters<RunnerDaemonCurrentGlobalActionExecutor>[1],
                  actionOptions: Parameters<RunnerDaemonCurrentGlobalActionExecutor>[2],
                ) => Promise<unknown>;
                return await executeCurrentAction(
                  actionOrRef,
                  actionInput,
                  options,
                );
              } finally {
                await currentLease.release();
              }
            };
          const currentGlobalMcp: RunnerDaemonCurrentGlobalMcpOwner =
            Object.freeze({
              async list(query) {
                const currentLease =
                  await acquireDaemonPluginRuntimeRegistryLease();
                try {
                  const createCurrentMcp =
                    currentLease.registry
                      .createRetainedRunnerAgentCurrentGlobalMcpService;
                  if (!createCurrentMcp) {
                    throw new PluginError({
                      code: 'plugin_services_retained_generation_unavailable',
                      message:
                        'Retained Runner current-global MCP is unavailable',
                    });
                  }
                  return await (
                    await createCurrentMcp({
                      binding: retainedAgent,
                      runnerSnapshotIdentity: runner.snapshotIdentity,
                      sessionId,
                      correlationId,
                      signal,
                      isOccurrenceCurrent: () => authorizeOperation(undefined),
                    })
                  ).list(query);
                } finally {
                  await currentLease.release();
                }
              },
              async discover(provider, query, options) {
                const currentLease =
                  await acquireDaemonPluginRuntimeRegistryLease();
                try {
                  const createCurrentMcp =
                    currentLease.registry
                      .createRetainedRunnerAgentCurrentGlobalMcpService;
                  if (!createCurrentMcp) {
                    throw new PluginError({
                      code: 'plugin_services_retained_generation_unavailable',
                      message:
                        'Retained Runner current-global MCP is unavailable',
                    });
                  }
                  return await (
                    await createCurrentMcp({
                      binding: retainedAgent,
                      runnerSnapshotIdentity: runner.snapshotIdentity,
                      sessionId,
                      correlationId,
                      signal,
                      isOccurrenceCurrent: () => authorizeOperation(undefined),
                    })
                  ).discover(provider, query, options);
                } finally {
                  await currentLease.release();
                }
              },
              async connect(ref, options) {
                const currentLease =
                  await acquireDaemonPluginRuntimeRegistryLease();
                let releaseCurrentLease = true;
                try {
                  const createCurrentMcp =
                    currentLease.registry
                      .createRetainedRunnerAgentCurrentGlobalMcpService;
                  if (!createCurrentMcp) {
                    throw new PluginError({
                      code: 'plugin_services_retained_generation_unavailable',
                      message:
                        'Retained Runner current-global MCP is unavailable',
                    });
                  }
                  const selectedClient = await (
                    await createCurrentMcp({
                      binding: retainedAgent,
                      runnerSnapshotIdentity: runner.snapshotIdentity,
                      sessionId,
                      correlationId,
                      signal,
                      isOccurrenceCurrent: () => authorizeOperation(undefined),
                    })
                  ).connect(ref, options);
                  let disposed = false;
                  let disposal: Promise<void> | null = null;
                  const dispose = () => {
                    disposal ??= (async () => {
                      if (disposed) return;
                      disposed = true;
                      signal.removeEventListener('abort', disposeOnAbort);
                      const results = await Promise.allSettled([
                        selectedClient.dispose(),
                        currentLease.release(),
                      ]);
                      const failures = results.flatMap((result) =>
                        result.status === 'rejected' ? [result.reason] : [],
                      );
                      if (failures.length === 1) {
                        throw failures[0];
                      }
                      if (failures.length > 1) {
                        throw new AggregateError(
                          failures,
                          'Retained Runner MCP client cleanup failed',
                        );
                      }
                    })();
                    return disposal;
                  };
                  const disposeOnAbort = () => {
                    void dispose().catch(() => {});
                  };
                  if (signal.aborted) disposeOnAbort();
                  else
                    signal.addEventListener('abort', disposeOnAbort, {
                      once: true,
                    });
                  releaseCurrentLease = false;
                  return Object.freeze({
                    listTools: selectedClient.listTools,
                    callTool: selectedClient.callTool,
                    listResources: selectedClient.listResources,
                    listResourceTemplates: selectedClient.listResourceTemplates,
                    readResource: selectedClient.readResource,
                    subscribeResource: selectedClient.subscribeResource,
                    listPrompts: selectedClient.listPrompts,
                    getPrompt: selectedClient.getPrompt,
                    dispose,
                  });
                } finally {
                  if (releaseCurrentLease) {
                    await currentLease.release();
                  }
                }
              },
            });
          const withCurrentGlobalExternalSessions = async <T>(
            operation: (
              service: RunnerDaemonCurrentGlobalExternalSessionsOwner,
            ) => Promise<T>,
          ): Promise<T> => {
            const currentLease =
              await acquireDaemonPluginRuntimeRegistryLease();
            try {
              const createCurrentExternalSessions =
                currentLease.registry
                  .createRetainedRunnerAgentCurrentGlobalExternalSessionsService;
              if (!createCurrentExternalSessions) {
                throw new PluginError({
                  code: 'plugin_services_retained_generation_unavailable',
                  message:
                    'Retained Runner current-global External Sessions are unavailable',
                });
              }
              return await operation(
                await createCurrentExternalSessions({
                  binding: retainedAgent,
                  runnerSnapshotIdentity: runner.snapshotIdentity,
                  sessionId,
                  correlationId,
                  signal,
                  isOccurrenceCurrent: () => authorizeOperation(undefined),
                }),
              );
            } finally {
              await currentLease.release();
            }
          };
          const currentGlobalExternalSessions: RunnerDaemonCurrentGlobalExternalSessionsOwner =
            Object.freeze({
              async capabilities(options) {
                return await withCurrentGlobalExternalSessions(
                  async (service) => await service.capabilities(options),
                );
              },
              async list(query, options) {
                return await withCurrentGlobalExternalSessions(
                  async (service) => await service.list(query, options),
                );
              },
              async closeList(cursor, options) {
                await withCurrentGlobalExternalSessions(
                  async (service) => await service.closeList(cursor, options),
                );
              },
              async attach(ref, options) {
                return await withCurrentGlobalExternalSessions(
                  async (service) => await service.attach(ref, options),
                );
              },
              async readTranscript(ref, query, options) {
                return await withCurrentGlobalExternalSessions(
                  async (service) =>
                    await service.readTranscript(ref, query, options),
                );
              },
              async followTranscript(ref, options, listener) {
                const currentLease =
                  await acquireDaemonPluginRuntimeRegistryLease();
                let releaseCurrentLease = true;
                try {
                  const createCurrentExternalSessions =
                    currentLease.registry
                      .createRetainedRunnerAgentCurrentGlobalExternalSessionsService;
                  if (!createCurrentExternalSessions) {
                    throw new PluginError({
                      code: 'plugin_services_retained_generation_unavailable',
                      message:
                        'Retained Runner current-global External Sessions are unavailable',
                    });
                  }
                  const followed = await (
                    await createCurrentExternalSessions({
                      binding: retainedAgent,
                      runnerSnapshotIdentity: runner.snapshotIdentity,
                      sessionId,
                      correlationId,
                      signal,
                      isOccurrenceCurrent: () => authorizeOperation(undefined),
                    })
                  ).followTranscript(ref, options, listener);
                  if (followed.status === 'unavailable') {
                    return followed;
                  }
                  let disposal: Promise<void> | null = null;
                  const dispose = () => {
                    disposal ??= (async () => {
                      signal.removeEventListener('abort', disposeOnAbort);
                      const results = await Promise.allSettled([
                        followed.subscription.dispose(),
                        currentLease.release(),
                      ]);
                      const failures = results.flatMap((result) =>
                        result.status === 'rejected' ? [result.reason] : [],
                      );
                      if (failures.length === 1) {
                        throw failures[0];
                      }
                      if (failures.length > 1) {
                        throw new AggregateError(
                          failures,
                          'Retained Runner External Sessions follow cleanup failed',
                        );
                      }
                    })();
                    return disposal;
                  };
                  const disposeOnAbort = () => {
                    void dispose().catch(() => {});
                  };
                  if (signal.aborted) disposeOnAbort();
                  else
                    signal.addEventListener('abort', disposeOnAbort, {
                      once: true,
                    });
                  releaseCurrentLease = false;
                  return Object.freeze({
                    status: 'following' as const,
                    startingCursor: followed.startingCursor,
                    subscription: Object.freeze({
                      dispose,
                    }),
                  });
                } finally {
                  if (releaseCurrentLease) {
                    await currentLease.release();
                  }
                }
              },
              async takeover(ref, request, options) {
                return await withCurrentGlobalExternalSessions(
                  async (service) =>
                    await service.takeover(ref, request, options),
                );
              },
            });
          const invocationRetainsRegistryLease = managedProvider !== null || providerTransitionPreparation !== null;
          const nativeLaunchOperation = runSnapshot ? undefined : tracked.projectSetupOperation;
          let projectLaunchInvocation: ReturnType<typeof createRunnerAgentProjectLaunchInvocation> | undefined;
          let projectPrepared = false;
          let agentProjectPreparation: import('@/plugins/runtime/invocation/services/exec').AgentProjectPreparation = null;
          const setupQuestion = runSnapshot ? createRunSetupQuestion() : undefined;
          const prepareProjectLaunch: ReturnType<typeof createRunnerAgentProjectLaunchInvocation>['prepareAgentNativeLaunch'] = async (...args) => {
            if (!projectLaunchInvocation) {
              // Resume and Account refresh may leave no current context on the
              // tracked runner. The existing Session resolver owns recovery;
              // demand it only when an actual native launch is authorized.
              const requester = params.resolveRequesterSessionRuntimeContext && !keepsAccountContentClosed(tracked, params.externalActionAccountId)
                ? await resolveSessionAccountContext(sessionId, requesterAttribution, args[0])
                : tracked.requesterSessionRuntimeContext;
              try {
                signal.throwIfAborted();
                if (!isCurrentTrackedSession(params.trackedSessionsByKey, tracked) || tracked.reportMarkerCustody?.retiring === true
                  || requester && tracked.requesterSessionRuntimeContext !== requester) {
                  throw new PluginError({ code: 'project_requester_credentials_unavailable', message: 'Run controller custody is unavailable' });
                }
                let installedAccountRuntime: Awaited<ReturnType<ApiMachineClient['resolveProjectFiniteRuntime']>> = null;
                let installedHomeConnection: ApiMachineClient['homeReadConnection'] | undefined;
                const scoped = tracked.scopedSessionRequester;
                const callRunControl = async (method: string) => {
                  if (requester && !await requester.isCurrent()) throw new PluginError({
                    code: 'project_requester_credentials_unavailable', message: 'Run controller custody is unavailable' });
                  const account = requester?.bootstrap ?? installedAccountRuntime;
                  const credentials = account?.credentials;
                  if (!account || !credentials) throw new PluginError({
                    code: 'project_requester_credentials_unavailable', message: 'Run controller custody is unavailable' });
                  // This is the existing Session's Run controller, under the
                  // requester or already-qualified installed Account Home and
                  // encryption owner. No Run lifecycle decision is copied here.
                  return await runWithServerHttpBaseUrl(account.serverHttpBaseUrl, async () => {
                    const daemonSignal = shutdownCancellationDomains.daemonWorkSignal;
                    const controlSignal = runSnapshot ? AbortSignal.any([daemonSignal, runSnapshot.runnerEnded.signal]) : daemonSignal;
                    return await callSessionRpc({ token: credentials.token, sessionId, method: `${sessionId}:${method}`,
                      request: { runId: correlationId }, signal: controlSignal, timeoutMs: null,
                      ...deferSessionRpcEncryption({ reason: 'session-control', credentials, idOrPrefix: sessionId, signal: controlSignal,
                        unavailable: () => new PluginError({
                          code: 'execution_run_target_unavailable', message: 'Run controller transport is unavailable' }) }) });
                  });
                };
                // Once the Run's process has ended, its kept record says how the Run ended.
                const readRun = async () => {
                  const ended = runSnapshot?.runnerEnded.signal;
                  try {
                    ended?.throwIfAborted();
                    return ExecutionRunGetResponseAnswerSchema.parse(await callRunControl(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).run;
                  } catch (error) {
                    const kept = ended?.aborted ? await reconcileRetainedExecutionRunRecord(correlationId, { nowMs: Date.now() }) : null;
                    if (!kept || kept === 'unavailable') throw error;
                    return kept.state;
                  }
                };
                projectLaunchInvocation ??= createRunnerAgentProjectLaunchInvocation({
                  cwd: invocationContext.cwd, sessionId, setupAnswers,
                  // A question about the setup steps ends with the process that asked it.
                  signal: runSnapshot ? AbortSignal.any([signal, runSnapshot.runnerEnded.signal]) : signal,
                  ...(runSnapshot ? { executionRun: { runId: correlationId,
                    read: readRun,
                    stop: async () => ExecutionRunStopResponseSchema.parse(await callRunControl(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)),
                    ...(setupQuestion ? { onSetupQuestion: setupQuestion.set } : {}),
                  },
                  // The runner keeps the admitted launch before any process of the Run starts.
                  readRunRequest: async () => (await readRetainedExecutionRunRecord(correlationId))?.state.launch?.actionRequestAttributionV1,
                  } : { followsSessionTurns: true,
                    readAdmittedProjectPlacement: () => {
                      const birth = tracked.readPendingForegroundLaunch?.(sessionId);
                      if (!birth || birth.directory !== invocationContext.cwd) return undefined;
                      return () => birth.isCurrent() ? birth.projectPlacement : undefined;
                    },
                    // The operation goes when the Agent opened. From then on, and in a Session that starts again by itself, nobody waits for a question.
                    reopensUnasked: () => !tracked.projectSetupOperation
                      && Boolean(tracked.agentRuntimeDaemonServiceSessionOpenAttestation || tracked.reopensSession) }),
                  ...(nativeLaunchOperation ? { operation: nativeLaunchOperation } : {}),
                  ...(requester ? { requester } : {}),
                  ...(scoped ? { scopedSession: { accountId: scoped.attribution.accountId,
                    gitIdentity: scoped.startValues?.gitIdentity,
                    ...(scoped.startValues?.project ? {
                      startNames: [...Object.keys(tracked.spawnOptions?.environmentVariables ?? {}), ...scoped.startValues.secretEnvironmentNames ?? [],
                        ...invocationContext.secretReferenceOverlay ? listSecretReferenceOverlayV1BindingNames(invocationContext.secretReferenceOverlay) : []],
                      readProject: async (projectSignal: AbortSignal) => {
                        const project = await readScopedSessionLaunchProject({
                          token: params.credentials.token, serverId: params.serverId, serverHttpBaseUrl: params.serverBaseUrl,
                        }, sessionId, scoped, projectSignal);
                        if (!project || project.projectWorkspaceRef) return null;
                        const host = await params.getApiMachineForSessions()?.resolveProjectFiniteRuntime({ signal: projectSignal });
                        if (!host) throw new PluginError({ code: 'project_finite_execution_unavailable', message: 'Project native launch context is unavailable' });
                        return { host, requesterIdentity: await resolveIsolationIdentity(projectSignal), ...project };
                      },
                    } : {}) } } : {}),
                  references: {
                    ...(invocationContext.profileId ? { profileId: invocationContext.profileId } : {}),
                    ...(invocationContext.secretReferenceOverlay ? { secretReferenceOverlay: invocationContext.secretReferenceOverlay } : {}),
                  },
                  isCurrent: () => authorizeOperation(undefined, { recordRefusal: true }),
                  readInstalledHomeConnection: () => installedHomeConnection,
                  ...(!requester ? { resolveInstalledAccountRuntime: async (requestSignal: AbortSignal) => {
                    const refuse = (reason: 'requester_unknown' | 'requester_separated' | 'machine_client_unavailable'
                      | 'finite_runtime_unavailable' | 'account_mismatch' | 'machine_mismatch'): null => {
                      try { logger.warnLocalFile(JSON.stringify({ kind: 'plugin_exec_installed_account_refused',
                        phase: 'installed_account_qualification', reason, sessionId })); } catch { /* Logging cannot mask the typed refusal. */ }
                      return null;
                    };
                    const identity = await resolveIsolationIdentity(requestSignal);
                    if (identity.kind !== 'isolated') return refuse('requester_unknown');
                    if (identity.separationRequired) return refuse('requester_separated');
                    const machine = params.getApiMachineForSessions();
                    if (!machine) return refuse('machine_client_unavailable');
                    const runtime = await machine.resolveProjectFiniteRuntime({ signal: requestSignal });
                    if (!runtime) return refuse('finite_runtime_unavailable');
                    if (runtime.accountId !== identity.requester.accountId) return refuse('account_mismatch');
                    if (runtime.machineId !== identity.requester.machineId) return refuse('machine_mismatch');
                    installedAccountRuntime = { ...runtime, requesterIdentity: identity };
                    installedHomeConnection = machine.homeReadConnection;
                    return installedAccountRuntime;
                  } } : {}),
                  resolveRuntime: async ingress => {
                    const machine = params.getApiMachineForSessions();
                    if (!machine) {
                      logger.debug('[ProjectFinite] Runtime resolution refused', { reason: 'machine_client_unavailable', sessionId });
                      return null;
                    }
                    return await machine.resolveProjectFiniteRuntime(ingress);
                  },
                });
                runSnapshot?.runnerEnded.signal.addEventListener('abort', () => {
                  void projectLaunchInvocation?.disposeProjectAgentLaunch().catch(error => {
                    logger.debug('[DAEMON RUN] Project launch cleanup after the runner ended failed', error);
                  });
                }, { once: true });
              } finally {
                await releaseSessionAccountContext(requester ?? null);
              }
            }
            const prepared = await projectLaunchInvocation.prepareAgentNativeLaunch(...args);
            projectPrepared = true;
            if (prepared?.setupLeftOut || prepared?.setupHold) agentProjectPreparation = {
              ...(prepared.setupLeftOut ? { setupLeftOut: true } : {}),
              ...(prepared.setupHold ? { setupHold: prepared.setupHold } : {}),
            };
            return prepared;
          };
          const prepareAgentNativeLaunch: typeof prepareProjectLaunch = async (...args) => {
            if (runSnapshot || projectPrepared || !tracked.readPendingForegroundLaunch?.(sessionId)) {
              return await prepareProjectLaunch(...args);
            }
            // The first native preparation continues the service-admitted foreground birth.
            const { runWithAdmissionHomeWait } = await import('@/api/client/savedHttpHomeAnswer');
            const { result } = await runWithAdmissionHomeWait(params.serverBaseUrl, () => prepareProjectLaunch(...args));
            return result;
          };
          const readMemberTranscriptFilesystem = runSnapshot ? async () => {
            const operation = await prepareNativeOperation?.(signal);
            const target = connectedAccountBinding.readTarget()?.agentLaunchMaterials;
            const member = target?.memberIdentity ?? operation?.memberIdentity;
            const runtimeHome = target?.runtimeHome ?? operation?.agentIsolation.read()?.launch?.runtimeHome;
            if (!member || !runtimeHome) return undefined;
            const nativeHome = resolveAgentLaunchNativeHome(runtimeHome, providerNativeHome?.descriptor, 'provider_binding');
            if (!nativeHome) return undefined;
            const environment = target?.environment ?? operation?.agentIsolation.read()?.launch?.environment;
            if (!Object.entries(nativeHome.environment).every(([key, value]) => environment?.[key] === value)) return undefined;
            const requesterIdentity = operation?.requesterIdentity ?? await resolveIsolationIdentity(signal);
            if (requesterIdentity.kind !== 'isolated') return undefined;
            const requester = { ...requesterIdentity, homeServerIdentityId: member.homeServerIdentityId };
            requireAgentIsolationMaterialNativeIdentity(member, requester);
            const machine = params.getApiMachineForSessions();
            if (!machine) throw new PluginError({ code: 'agent_isolation_unavailable', retryable: false,
              message: 'Run member journal is unavailable' });
            const preparedIdentity = { kind: 'member' as const, identity: member, requesterIdentity: requester,
              snapshot: operation?.agentIsolation.read() ?? params.agentIsolation?.read() };
            return { home: member.home, nativeHome: nativeHome.directory,
              async open(configuration: import('@/rpc/handlers/fileSystem/filesystemEffectOperation').FilesystemEffectConfiguration,
                openSignal: AbortSignal) {
                const path = configuration.memberTranscript?.path;
                if (!path) throw new PluginError({ code: 'filesystem_effect_operation_invalid', message: 'Run journal path is unavailable' });
                return await machine.prepareNativeSessionFilesystemEffect({ preparedIdentity, operationKey: randomUUID(),
                  signal: openSignal, memberTranscript: { home: nativeHome.directory, path } });
              },
            };
          } : undefined;
          const handoff = providerTransitionPreparation?.handoff;
          const releaseRunningModelBinding = providerTransition && 'providerConnectionId' in providerTransition.selection
            && handoff?.sessionBindingMetadata
            ? await recordRunningModelBinding(tracked, providerTransition.selection, handoff.sessionBindingMetadata,
              preparedProviderTransition?.delivery)
            // Another person's stopped Session starts again from what is kept here.
            : tracked.scopedSessionRequester && handoff?.selection && !startedOnManagedModel(tracked)
              ? await recordRunningModelBinding(tracked, handoff.selection) : undefined;
          if (!invocationRetainsRegistryLease) {
            await lease.release();
          }
          releaseLease = false;
          const bindHostEventsForAccount = invocationProjection.bindHostEventsForAccount;
          const ownerAccountId = params.externalActionAccountId ?? undefined;
          // A Run asked for by somebody else than the Session's person follows who asked. Nothing of theirs was opened for it here.
          const othersRun = runAccountId !== undefined && runAccountId !== (readSessionAccountId(tracked) ?? ownerAccountId);
          const settingsClosed = othersRun || keepsAccountContentClosed(tracked, params.externalActionAccountId);
          const readsOwnSettings = othersRun ? runAccountId !== ownerAccountId
            : settingsClosed || isAnotherAccountsSession(tracked, params.externalActionAccountId ?? null);
          const machineSettings = invocationProjection.services.settings;
          const agentSettings = runSnapshot ? undefined : tracked.agentAccountSettings;
          return {
            ...invocationProjection,
            ...(readsOwnSettings || agentSettings ? { services: { ...invocationProjection.services, settings: {
              forScope: scope => {
                if (scope.kind !== 'account') return machineSettings.forScope(scope);
                const own = readsOwnSettings ? openRequesterAccountSettings({
                  registry: lease.registry, pluginId: retainedAgent.pluginId, signal,
                  source: settingsClosed ? null : readSessionRequesterPluginSettingsSource(tracked.requesterSessionRuntimeContext, signal),
                }) : machineSettings.forScope(scope);
                return withAdmittedAgentAccountSettings(own, {
                  pluginId: retainedAgent.pluginId, localId: retainedAgent.localAgentId,
                }, agentSettings);
              },
            } satisfies typeof machineSettings } } : {}),
            prepareAgentNativeLaunch,
            ...(nativeLaunchOperation || !runSnapshot && tracked.reopensSession ? {
              readAgentProjectToPrepare: () => projectPrepared ? undefined : prepareAgentNativeLaunch, readAgentProjectPreparation: () => agentProjectPreparation } : {}),
            ...(setupQuestion ? { watchProjectSetupQuestion: setupQuestion.watch } : {}),
            ...(prepareNativeOperation ? { prepareNativeOperation } : {}),
            ...(readMemberTranscriptFilesystem ? { readMemberTranscriptFilesystem } : {}),
            agentIsolation,
            ...(managedProvider ? { managedProvider } : {}),
            ...(providerTransitionPreparation ? { providerTransition: providerTransitionPreparation } : {}),
            ...(bindHostEventsForAccount ? {
              // The bridge has authorized the open. Snapshot-backed Runs own their
              // requester independently of the parent runner's active Turn.
              bindDiscussionHostEvents: (operationWitness: typeof witness) =>
                bindHostEventsForAccount(runSnapshot
                  ? runSnapshot.nativeRequester?.requester
                  : operationWitness?.actionRequestAttributionV1?.requester ?? undefined),
            } : {}),
            authorizeOperation,
            authorizeManagedProviderMaterialization:
              isCapturedAgentRegistrationCurrent,
            executeCurrentGlobalAction,
            currentGlobalMcp,
            currentGlobalExternalSessions,
            dispose: async () => {
              const failures: unknown[] = [];
              for (const release of [
                () => projectLaunchInvocation?.disposeProjectAgentLaunch(),
                () => runNativeOperation?.disposeNativeOperation(),
                cleanupManagedProvider,
                // The runner outlives a stopping daemon and still runs this model for the next one.
                () => shutdownCancellationDomains.daemonWorkSignal.aborted ? undefined : releaseRunningModelBinding?.(),
                () => providerTransitionScope?.retire(),
                () => invocationRetainsRegistryLease ? lease.release() : undefined,
                () => releaseSessionAccountContext(providerRequester),
              ]) {
                try { await release(); } catch (error) { failures.push(error); }
              }
              if (failures.length === 1) throw failures[0];
              if (failures.length) throw new AggregateError(failures, 'Runner invocation cleanup failed');
            },
          };
        } catch (error) {
          const releaseAfterRefusal = async (
            resource: 'managed_provider' | 'provider_transition' | 'registry_lease' | 'requester_context',
            release: () => void | Promise<void>,
          ) => {
            try {
              await release();
            } catch {
              try {
                logger.warnLocalFile(JSON.stringify({ kind: 'runner_plugin_services_cleanup_failed',
                  stage: preparationStage, resource }));
              } catch { /* Diagnostics must preserve the preparation result. */ }
            }
          };
          await releaseAfterRefusal('managed_provider', cleanupManagedProvider);
          if (providerTransitionScope) await releaseAfterRefusal('provider_transition', providerTransitionScope.retire);
          if (releaseLease) await releaseAfterRefusal('registry_lease', () => lease.release());
          await releaseAfterRefusal('requester_context', () => releaseSessionAccountContext(providerRequester));
          throw error;
        }
      } catch (error) {
        throw createRunnerDaemonPluginServicesPreparationError(error, preparationStage,
          preserveProviderError ? { preserveProviderError } : undefined);
      }
    },
  });
}
