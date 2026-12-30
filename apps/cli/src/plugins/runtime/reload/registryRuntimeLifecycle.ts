import { isDeepStrictEqual } from 'node:util';

import type { AccountPluginDeclarationCensus } from '@/plugins/availability/accountReads';
import { collectBlockingPluginReloadDiagnostics } from './diagnostics';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import { createMergedContributionRegistry, selectPluginContributionInputs } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { getResolvedContributionRegistry, readCurrentBundledPluginEnablement } from '@/plugins/projection/registry/builtIn/snapshot';
import { arePluginEnablementsEqual } from '@/plugins/projection/registry/builtIn/enablement';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { loadPluginsFromState } from '@/plugins/discovery/load/installed';
import { readGeneratedPluginUiArtifactsManifest } from '@/plugins/install/ui/generatedArtifacts';
import {
  createPluginOptionalAccessResolver,
  isPluginGenerationMissingOrDamaged,
  projectRejectedPluginGeneration,
  readPreparedImmutablePluginGeneration,
  type CurrentCommittedPluginGeneration,
} from '@/plugins/store/registry/generationStore';
import type {
  PluginDevelopmentRuntimeCandidate,
  PluginDevelopmentRuntimeRemoval,
  PluginRegistryRuntimeCandidate,
  PluginRegistryRuntimeLifecycle,
} from '@/plugins/store/registry/currentState';
import { createPluginRegistryStateStore, readDevelopmentInstallationState, resolveBundledPluginMachineEnablement } from '@/plugins/store/registry/currentState';
import { admitPluginContributionGraph } from '@/plugins/projection/registry/normalize/admission';
import { developmentSourceAuthorityEqual } from '@/plugins/runtime/sourceAuthority';
import type { PluginRegistryCommitRecord } from '@/plugins/store/registry/commitRecord';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import type {
  resolveExecutablePluginRuntimeRegistry,
  PluginRuntimeGenerationAuthority,
  PluginRuntimeMachineAdmissionTransport,
  ResolvedExecutablePluginRuntimeRegistry,
} from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PluginRuntimeActivationRegistryLease } from '@/plugins/runtime/composition/activationAssembly';
import type { StablePluginConnectedAccountsOwner } from '@/plugins/runtime/invocation/services/connectedAccounts';
import type { ConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { PluginProviderOperationsSource } from '@/plugins/runtime/invocation/services/types';
import type { ManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import type {
  QualifiedConnectedAccountEstablishedRuntimeOwner,
} from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { logger } from '@/ui/logger';
import { projectPluginFailureText } from '../lifecycle/utils';
import { collectActivationTargets, shouldActivateTargetAtStartup } from '../lifecycle/activation/targets';
import type { StablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';
import type { RuntimeActionExecute } from '@happier-dev/protocol';
import type {
  AgentExternalSessionsManagedEndpointReadHost,
} from '@/session/external/agentExternalSessionsInvocation';
import type {
  ManagedServiceSessionBaseUrlResolver,
  ManagedServiceSessionClientAccessResolver,
} from '@/plugins/runtime/invocation/services/managedServiceEndpointProjection';
import type {
  ExternalSessionPluginAdmissionOwner,
} from '@/session/actions/externalSessions/pluginExternalSessionAdmissionOwner';
import type { ExternalSessionHostOperationOwner } from '@/session/external/hostOperationOwner';
import type {
  PluginDaemonDatabaseLimitsPolicy,
  PluginDaemonDatabaseQuiescence,
} from '@/plugins/runtime/context/daemonDatabase';
import type { AccountPluginDataStorageHostDependencies } from '@/plugins/runtime/context/accountPluginDataStorage';
import type { CliServerFeaturesSnapshot } from '@/features/featureDecisionService';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import type { ExternalActionHomeBinding } from '@/api/externalActionExecutionAuthorization';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { RpcHandlerInvoker } from '@/api/rpc/types';
import type { ClientContributedActionExecutor } from '../invocation/actions/executeContributedAction';
import type { ResolveSessionResourceAccess } from '@/plugins/runtime/invocation/services/resources';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type {
  DevelopmentPluginSourceCustody,
  PluginRuntimeSourceAuthority,
} from '@/plugins/runtime/sourceAuthority';

import {
  type PluginRuntimeRegistryBeforePublish,
  type PluginReloadController,
} from './controller';
import {
  activatePluginRuntimeForReadiness,
  settlePluginRuntimeReadiness,
} from './readiness';

async function projectDevelopmentContributes(
  candidate: PluginDevelopmentRuntimeCandidate,
  active: ResolvedContributionRegistry,
): Promise<ResolvedContributionRegistry> {
  const generatedUiArtifactsManifest = await readGeneratedPluginUiArtifactsManifest(
    candidate.preparedActivationGraph.rootPath,
  );
  const loadResult = {
      loadedPlugins: [Object.freeze({
        pluginId: candidate.pluginId,
        pluginRootPath: candidate.preparedActivationGraph.rootPath,
        manifestPath: candidate.preparedActivationGraph.entryPath,
        daemonEntryPath: null,
        devDaemonEntryPath: candidate.preparedActivationGraph.entryPath,
        ...(generatedUiArtifactsManifest ? { generatedUiArtifactsManifest } : {}),
        manifest: candidate.manifest,
        sourceSpec: Object.freeze({
          kind: 'path' as const,
          locator: candidate.sourceAuthority.registeredRootId,
          trustPolicy: 'local_trusted' as const,
          installPolicy: 'link' as const,
          resolvedVersion: candidate.manifest.version,
          devWatch: true,
        }),
      })],
      materializationIdsByPluginId: candidate.materializationId
        ? { ...active.materializationIdsByPluginId, [candidate.pluginId]: candidate.materializationId }
        : active.materializationIdsByPluginId,
      diagnosticsByPluginId: Object.freeze({}),
    };
  const referenceGraph = { loadedPlugins: active.pluginDeclarations ?? [], diagnosticsByPluginId: active.pluginDiagnosticsByPluginId };
  const replacement = projectLoadedPluginContributes({
    loadResult,
    admittedGraph: admitPluginContributionGraph({ loadedPlugins: loadResult.loadedPlugins, referenceGraph,
      pluginEnablementById: active.pluginEnablementById }),
    provenance: 'external',
    referenceGraph,
    existingAgentIds: new Set(active.agents
      .filter((agent) => agent.pluginId !== candidate.pluginId)
      .map((agent) => agent.id)),
  });
  return createMergedContributionRegistry(
    replacement,
    active,
  );
}

async function createCandidateGenerationAuthority(params: Readonly<{
  happyHomeDir: string;
  candidate: PluginRegistryRuntimeCandidate;
  isValid: () => boolean;
}>): Promise<PluginRuntimeGenerationAuthority> {
  const paths = resolvePluginStorePaths({ happyHomeDir: params.happyHomeDir });
  const generations = new Map<string, CurrentCommittedPluginGeneration>();
  const rejectedGenerations = new Map<string, ReturnType<typeof projectRejectedPluginGeneration>>();
  const changedPluginIds = new Set(params.candidate.changedPluginIds);
  for (const [pluginId, reference] of Object.entries(params.candidate.pluginOccurrenceIds)) {
    const installation = params.candidate.installationState.plugins[pluginId];
    if (!installation) {
      throw new Error(`Prepared plugin generation is missing installation authority for '${pluginId}'`);
    }
    if (
      !installation.enabled
      || params.candidate.runtimeCatalog.plugins[pluginId]?.state.enabled === false
    ) continue;
    let prepared: Awaited<ReturnType<typeof readPreparedImmutablePluginGeneration>>;
    try {
      prepared = await readPreparedImmutablePluginGeneration({
        paths,
        immutableGenerationId: reference.immutableGenerationId,
      });
    } catch (error) {
      if (changedPluginIds.has(pluginId) || !isPluginGenerationMissingOrDamaged(error)) throw error;
      rejectedGenerations.set(pluginId, projectRejectedPluginGeneration(pluginId, reference.immutableGenerationId, error));
      continue;
    }
    if (JSON.stringify(prepared.reference) !== JSON.stringify(reference)) {
      throw new Error(`Prepared plugin generation reference changed for '${pluginId}'`);
    }
    const catalogTrust = params.candidate.runtimeCatalog.plugins[pluginId]?.install.trust;
    if (!installation.trust || !catalogTrust) continue;
    if (JSON.stringify(installation.trust) !== JSON.stringify(catalogTrust)) {
      throw new Error(`Prepared plugin generation catalog trust identity mismatch for '${pluginId}'`);
    }
    generations.set(pluginId, Object.freeze({
      pluginId,
      immutableGenerationId: prepared.record.immutableGenerationId,
      rootPath: prepared.rootPath,
      record: prepared.record,
      installation,
    }));
  }
  return Object.freeze({
    commit: null,
    generations,
    rejectedGenerations,
    resolveOptionalAccess: createPluginOptionalAccessResolver(params.candidate.installationState.plugins),
    isCurrent: async () => params.isValid(),
  });
}

async function resolveCandidateContributes(
  candidate: PluginRegistryRuntimeCandidate,
  startupMode: 'normal' | 'pluginRecovery',
  happyHomeDir: string,
  accountStorageDependencies: AccountPluginDataStorageHostDependencies | undefined,
  onDeclarationCensus: NonNullable<Parameters<typeof readCurrentBundledPluginEnablement>[0]>['onDeclarationCensus'],
  incumbentEnablement: ResolvedContributionRegistry['pluginEnablementById'],
) {
  const recoveringNamedPlugins = candidate.runtimeRefresh === 'accountCensusRecovery' && incumbentEnablement;
  const enablement = await readCurrentBundledPluginEnablement({
    happyHomeDir, machineEnabledById: resolveBundledPluginMachineEnablement({ state: candidate.runtimeCatalog,
      bundledPluginEnabledById: candidate.installationState.bundledPluginEnabledById }), accountStorageDependencies,
    ...(onDeclarationCensus ? { onDeclarationCensus } : {}),
    ...(recoveringNamedPlugins ? { pluginIds: candidate.changedPluginIds } : {
      installedPluginIds: Object.entries(candidate.installationState.plugins).flatMap(([id, installation]) => installation.enabled ? [id] : []),
    }),
  });
  const builtIn = getResolvedContributionRegistry({
    pluginEnablementById: recoveringNamedPlugins ? Object.freeze({ ...incumbentEnablement, ...enablement }) : enablement,
  });
  if (startupMode === 'pluginRecovery') return builtIn;
  const materializationIdsByPluginId = Object.freeze(Object.fromEntries(
    Object.entries(candidate.installationState.plugins).flatMap(([pluginId, installation]) => (
      installation.materializationId === undefined
        ? []
        : [[pluginId, installation.materializationId] as const]
    )),
  ));
  const loadResult = await loadPluginsFromState(
    candidate.runtimeCatalog,
    materializationIdsByPluginId,
    Object.fromEntries(Object.entries(candidate.installationState.plugins).flatMap(([pluginId, installation]) => (
      installation.approvedAuthorityManifest === undefined
        ? []
        : [[pluginId, installation.approvedAuthorityManifest] as const]
    ))),
  );
  const plugin = projectLoadedPluginContributes({
    loadResult,
    admittedGraph: admitPluginContributionGraph({ loadedPlugins: loadResult.loadedPlugins,
      referenceGraph: { loadedPlugins: builtIn.pluginDeclarations ?? [], diagnosticsByPluginId: builtIn.pluginDiagnosticsByPluginId },
      pluginEnablementById: builtIn.pluginEnablementById }),
    provenance: 'external',
    referenceGraph: { loadedPlugins: builtIn.pluginDeclarations ?? [], diagnosticsByPluginId: builtIn.pluginDiagnosticsByPluginId },
    existingAgentIds: new Set(builtIn.agents.map((agent) => agent.id)),
  });
  return createMergedContributionRegistry(plugin, builtIn);
}

export function createDaemonPluginRegistryRuntimeLifecycle(params: Readonly<{
  agentIsolation?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
  signal?: AbortSignal;
  readSpawnFailureLimits?: import('@/processes/spawnFailure/classifySpawnFailure').SpawnFailureLimitsReader;
  happyHomeDir: string;
  publishDaemonDeclarations?: true;
  connectMcpEventServer?: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistry>[0]>['connectMcpEventServer'];
  automationEventWatcherTransport?: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistry>[0]>['automationEventWatcherTransport'];
  /** Daemon-owned live machine identity for host-stamped nested Action callers. */
  resolveCurrentMachineId?: () => string | null;
  localInference?: import('@/daemon/inference/createLocalInferenceService').DaemonLocalInferenceService;
  readDaemonRequesterWorkAttribution?: () => RequesterWorkAttributionV1 | null;
  ensureEnvironmentServices?: import('@/plugins/runtime/invocation/services/environmentServiceRecovery').EnsureEnvironmentServices;
  acquireServiceExportForward?: import('@/deployments/targets/ownServer/ownServerDeploymentHostRuntime').OwnServerDeploymentRuntimeHostInput['acquireServiceExportForward'];
  executeClientAction?: ClientContributedActionExecutor;
  /** Existing authenticated Machine admission authority for protected Session input. */
  machineAdmissionTransport?: PluginRuntimeMachineAdmissionTransport;
  machineActionDirectTargetTransport?: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistry>[0]>['machineActionDirectTargetTransport'];
  externalActionHomeBinding?: ExternalActionHomeBinding;
  settleEventWatcherMaterialization?: (registry: ResolvedExecutablePluginRuntimeRegistry) => Promise<void>;
  deploymentAccountExecution?: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistry>[0]>['deploymentAccountExecution'];
  /** Existing daemon-local transfer carrier for host-authored Composer media. */
  resolveComposerMediaStageTransferRpcHandler?: () => RpcHandlerInvoker | null;
  openWorktreeCheckout?: import('../invocation/services/worktreeCheckout').OpenWorktreeCheckout;
  resolveRequesterWorkspaceReader?: import('@/workspaces/projectSetup/projectSetupReadiness').ResolveRequesterWorkspaceReader;
  publishDocumentListener?: import('@/api/api').ApiClient['publishDocumentListener'];
  resolveRequesterSessionFile?: import('@/rpc/handlers/fileSystem/readFileExecution').ResolveRequesterSessionFile;
  executeNativeReviewCount?: import('@/api/apiMachine').ApiMachineClient['executeNativeReviewCount'];
  worktreeReadTransfers?: import('@/transfers/worktreeReadTransfer').WorktreeReadTransfers;
  /** Fresh server/machine identity; never a retained feature snapshot. */
  resolveCurrentMachineExecutionOriginContext?: (
    signal?: AbortSignal,
  ) => Promise<CurrentMachineExecutionOriginContext | null>;
  resolveSessionResourceAccess?: ResolveSessionResourceAccess;
  resolveAuthenticatedAccountId?: (signal?: AbortSignal) => Promise<string>;
  /** Process-owned Account/system boundary dependencies for the canonical host. */
  accountStorageDependencies?: AccountPluginDataStorageHostDependencies;
  /** The daemon's one retained server features snapshot, forwarded unchanged. */
  resolveServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined;
  reloadController: PluginReloadController;
  onTerminalActivationFailure?: (pluginId: string) => void;
  /** Publishes currentness after a runtime-only registry adoption. */
  onRuntimeProjectionInvalidated?: () => void;
  connectedAccounts?: StablePluginConnectedAccountsOwner;
  actionFormConnectedAccounts?: Pick<
    ConnectedAccountPurposeBindingOwner,
    'resolveBindingIntent'
  > & Partial<Pick<ConnectedAccountPurposeBindingOwner, 'activatePurposeBindings' | 'resolveBindingIntentSelection'>>;
  executeTeamCredentialBrokerAction?: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistry>[0]>['executeTeamCredentialBrokerAction'];
  providers?: PluginProviderOperationsSource;
  managedProviderOperationAuthority?: ManagedProviderOperationAuthority;
  qualifiedConnectedAccountEstablishedRuntimeOwner?:
    Pick<QualifiedConnectedAccountEstablishedRuntimeOwner, 'invoke'>;
  readStableEventsBroker?: () => StablePluginEventsBroker | null;
  runtimeActionExecute?: RuntimeActionExecute;
  managedEndpointRead?: AgentExternalSessionsManagedEndpointReadHost;
  resolveManagedServiceSessionBaseUrl?: ManagedServiceSessionBaseUrlResolver;
  resolveManagedServiceSessionClientAccess?: ManagedServiceSessionClientAccessResolver;
  externalSessionPluginAdmissionOwner?: ExternalSessionPluginAdmissionOwner;
  resolveExternalSessionCurrentMachineId?: () => string | null;
  externalSessionHostOperationOwner?: ExternalSessionHostOperationOwner;
  externalSessionsActiveServerDir?: string;
  externalSessionsActiveServerId?: string;
  /** Injected only after Data's measured per-plugin and protocol limits exist. */
  daemonDatabaseLimits?: PluginDaemonDatabaseLimitsPolicy;
  /** Explicit operator mode: retain daemon administration while external plugin code is skipped. */
  startupMode?: 'normal' | 'pluginRecovery';
  beforePublish?: PluginRuntimeRegistryBeforePublish;
  beforeInstallPublish?: (registry: ResolvedExecutablePluginRuntimeRegistry, pluginIds: readonly string[], firstInstallPluginIds: readonly string[]) => Promise<void>;
  resolveDevelopmentSourceAuthority?: (input: Readonly<{
    pluginId: string;
    rootPath: string;
  }>) => Extract<PluginRuntimeSourceAuthority, DevelopmentPluginSourceCustody> | null;
  isDevelopmentSourceRegistered?: (registeredRootId: string) => boolean;
}>): PluginRegistryRuntimeLifecycle {
  type PreparedActivationCustody = Readonly<{
    pluginId: string;
    immutableGenerationId: string;
    lease: PluginRuntimeActivationRegistryLease;
  }>;
  // A committed candidate remains desired while its short publication is in
  // flight. Keep only its already-prepared per-plugin component so a newer
  // desired graph can retain that exact activation instead of executing it
  // again; durable currentness remains owned by the registry commit.
  const committedPreparedActivationCustodyByPluginId =
    new Map<string, PreparedActivationCustody>();

  async function assertDevelopmentPluginEnabled(pluginId: string, phase: 'prepare' | 'adopt'): Promise<void> {
    const catalog = await createPluginRegistryStateStore({ happyHomeDir: params.happyHomeDir }).read();
    const state = readDevelopmentInstallationState(catalog.plugins[pluginId]);
    // The approved reinstallation prepares before the registry commits its enablement.
    if (state === 'disabled' || (phase === 'adopt' && state === 'reviewRequired')) {
      throw new Error(`Plugin '${pluginId}' is disabled`);
    }
  }

  function isDevelopmentCandidateCurrent(candidate: PluginDevelopmentRuntimeCandidate): boolean {
    const current = params.resolveDevelopmentSourceAuthority?.({
      pluginId: candidate.pluginId,
      rootPath: candidate.sourceAuthority.registeredRootId,
    });
    return developmentSourceAuthorityEqual(candidate.sourceAuthority, current);
  }

  async function prepareCandidate(
    candidate: PluginRegistryRuntimeCandidate | null,
    preparedActivationRegistryLeases: readonly PluginRuntimeActivationRegistryLease[] = Object.freeze([]),
    developmentCandidate?: PluginDevelopmentRuntimeCandidate,
    developmentRemoval?: PluginDevelopmentRuntimeRemoval,
  ): Promise<Omit<Awaited<ReturnType<PluginRegistryRuntimeLifecycle['prepare']>>, 'adopt'> & Readonly<{
    diagnostic?: PluginCompatibilityDiagnostic;
    adopt: (
      record?: Parameters<Awaited<ReturnType<PluginRegistryRuntimeLifecycle['prepare']>>['adopt']>[0],
    ) => Promise<Readonly<Record<string, string | null>> | void>;
  }>> {
      if (!candidate && !developmentCandidate && !developmentRemoval) {
        throw new Error('Plugin runtime candidate is required');
      }
      if (developmentCandidate) {
        await assertDevelopmentPluginEnabled(developmentCandidate.pluginId, 'prepare');
        // Refuse a candidate with no adoptable source before the caller commits
        // installation authority. Publication repeats this same source check.
        if (!isDevelopmentCandidateCurrent(developmentCandidate)) {
          throw new PluginError({
            code: 'plugin_change_superseded',
            message: 'Prepared plugin development candidate was superseded before preparation',
          });
        }
      }
      let valid = true;
      let disposed = false;
      let adopted = false;
      let appliedGenerationsByPluginId:
        Readonly<Record<string, string | null>> | undefined;
      const activeRegistry = params.reloadController.getState().activeRegistry;
      const installedBefore = candidate?.mutationKind === 'install'
        ? await createPluginRegistryStateStore({ happyHomeDir: params.happyHomeDir }).read() : null;
      const firstInstallPluginIds = candidate?.mutationKind === 'install'
        ? candidate.changedPluginIds.filter(pluginId => !installedBefore?.plugins[pluginId]) : [];
      let census: AccountPluginDeclarationCensus | undefined;
      const candidateContributes = developmentCandidate
        ? await projectDevelopmentContributes(
            developmentCandidate,
            activeRegistry?.declarationContributes ?? getResolvedContributionRegistry(),
          )
        : developmentRemoval
          ? createMergedContributionRegistry(
              Object.freeze({}),
              selectPluginContributionInputs(
                activeRegistry?.declarationContributes ?? getResolvedContributionRegistry(),
                (pluginId) => pluginId !== developmentRemoval.pluginId,
              ),
            )
          // The runtime builds fresh Machine event declarations from the active
          // catalog. Retain the serving graph for every other plugin.
          : candidate?.runtimeRefresh === 'mcpEventDeclarations' && activeRegistry
            ? createMergedContributionRegistry(Object.freeze({}), selectPluginContributionInputs(
                activeRegistry.declarationContributes ?? activeRegistry.contributes,
                pluginId => pluginId === undefined || !candidate.changedPluginIds.includes(pluginId),
              ))
          : await resolveCandidateContributes(candidate!, params.startupMode ?? 'normal', params.happyHomeDir,
              params.accountStorageDependencies, params.publishDaemonDeclarations ? observed => { census = observed; } : undefined,
              activeRegistry?.contributes.pluginEnablementById);
      const directlyChangedPluginIds = developmentCandidate
        ? Object.freeze([developmentCandidate.pluginId])
        : developmentRemoval
          ? Object.freeze([developmentRemoval.pluginId])
        : (candidate!.runtimeRefresh === 'admission' || candidate!.runtimeRefresh === 'accountCensusRecovery') && activeRegistry
          ? [...new Set([
              ...candidate!.changedPluginIds,
              ...Object.keys(activeRegistry.contributes.pluginEnablementById ?? {}),
              ...Object.keys(candidateContributes.pluginEnablementById ?? {}),
            ])].filter(pluginId => {
              const before = activeRegistry.contributes.pluginEnablementById?.[pluginId];
              const after = candidateContributes.pluginEnablementById?.[pluginId];
              return !arePluginEnablementsEqual(before, after);
            })
          : candidate!.changedPluginIds;
      const changedPluginIds = new Set(directlyChangedPluginIds);
      // A rebuilt admission graph can change a peer's declarations even when its
      // source and enablement are unchanged. Its previous component cannot serve those declarations.
      if (candidate && activeRegistry && candidate.changedPluginIds.length > 0
        && candidate.runtimeRefresh !== 'mcpEventDeclarations') {
        const previousDeclarations = new Map((activeRegistry.declarationContributes ?? activeRegistry.contributes)
          .pluginDeclarations?.map(({ pluginId, manifest }) => [pluginId, manifest.contributes]));
        for (const { pluginId, manifest } of candidateContributes.pluginDeclarations ?? []) {
          const previous = previousDeclarations.get(pluginId);
          if (previous && !isDeepStrictEqual(previous, manifest.contributes)) changedPluginIds.add(pluginId);
        }
      }
      const changedPluginIdList = [...changedPluginIds];
      if (candidate?.runtimeRefresh && activeRegistry && changedPluginIdList.length === 0) {
        return Object.freeze({
          abort: async () => undefined,
          adopt: async () => undefined,
        });
      }
      const generationAuthority = developmentCandidate || developmentRemoval
        ? Object.freeze({
            commit: null,
            generations: new Map(),
            rejectedGenerations: new Map(),
            resolveOptionalAccess: developmentCandidate?.installationState
              ? createPluginOptionalAccessResolver(developmentCandidate.installationState.plugins)
              : activeRegistry?.resolveOptionalAccess,
            isCurrent: async () => valid,
          })
        : await createCandidateGenerationAuthority({
            happyHomeDir: params.happyHomeDir,
            candidate: candidate!,
            isValid: () => valid,
          });
      const candidatePluginGenerations: PluginRegistryRuntimeCandidate['pluginOccurrenceIds'] =
        candidate?.pluginOccurrenceIds ?? Object.freeze({});
      const retainedPreparedPeerActivationLeases: PluginRuntimeActivationRegistryLease[] = [];
      const retainedPreparedPeerPluginIds = new Set<string>();
      for (const [pluginId, reference] of Object.entries(candidatePluginGenerations)) {
        if (changedPluginIds.has(pluginId) || generationAuthority.rejectedGenerations.has(pluginId)) continue;
        const custody = committedPreparedActivationCustodyByPluginId.get(pluginId);
        if (
          !custody
          || custody.immutableGenerationId !== reference.immutableGenerationId
          || candidate?.installationState.plugins[pluginId]?.enabled !== true
          || candidate?.runtimeCatalog.plugins[pluginId]?.state.enabled !== true
        ) {
          continue;
        }
        retainedPreparedPeerActivationLeases.push(custody.lease.retain());
        retainedPreparedPeerPluginIds.add(pluginId);
      }
      const replacedPluginIds = new Set([
        ...changedPluginIds,
        ...retainedPreparedPeerPluginIds,
        ...generationAuthority.rejectedGenerations.keys(),
      ]);
      // Unchanged serving slots keep their activation components. An active
      // plugin whose component cannot serve a successor (fenced by a durable
      // commit whose publication failed) is prepared again on its own; its
      // peers are never re-activated for it.
      const servingSlots: ReturnType<NonNullable<PluginReloadController['retainServingSlots']>> = (activeRegistry
        ? params.reloadController.retainServingSlots?.(replacedPluginIds)
        : undefined)
        ?? Object.freeze({
          occurrencesByPluginId: new Map(),
          leases: Object.freeze([]),
          unretainedActivePluginIds: Object.freeze([]),
        });
      // Retaining an occurrence also retains its declaration graph. In particular,
      // a development-authority commit has no changed slots: its newly approved
      // manifest cannot lend new declarations to the incumbent's registrations.
      // The prepared development candidate publishes both together on adoption.
      const retainedPluginIds = new Set([...servingSlots.occurrencesByPluginId.keys()]
        .filter((pluginId) => !servingSlots.unretainedActivePluginIds.includes(pluginId)));
      const contributes = activeRegistry && retainedPluginIds.size > 0
        ? createMergedContributionRegistry(
            selectPluginContributionInputs(
              activeRegistry.declarationContributes ?? activeRegistry.contributes,
              (pluginId) => pluginId !== undefined && retainedPluginIds.has(pluginId),
            ),
            selectPluginContributionInputs(
              candidateContributes,
              (pluginId) => pluginId === undefined || !retainedPluginIds.has(pluginId),
            ),
          )
        : candidateContributes;
      const canPrepareOnlyChangedPlugins = Boolean(
        preparedActivationRegistryLeases.length > 0
        || retainedPreparedPeerActivationLeases.length > 0
        || activeRegistry
        || Object.keys(candidatePluginGenerations).every((pluginId) => changedPluginIdList.includes(pluginId))
      );
      const activationOccurrenceId = typeof activeRegistry?.generation === 'number'
        ? activeRegistry.generation
        : params.reloadController.getState().generation + 1;
      const retainedActivationRegistryLeases = [
        ...servingSlots.leases,
        ...retainedPreparedPeerActivationLeases,
        ...preparedActivationRegistryLeases,
      ];
      let registry: ResolvedExecutablePluginRuntimeRegistry;
      try {
        // Dormant peers do not have activation leases. Their retained occurrences
        // still carry the already admitted immutable generations into this successor.
        const retainedManagedGenerations = candidate ? undefined
          : activeRegistry?.readRetainedManagedGenerations?.(servingSlots.occurrencesByPluginId);
        const stableEventsBroker =
          params.readStableEventsBroker?.() ?? null;
        const targetedContributions =
          params.reloadController.getTargetedContributionsOwner();
        const { resolveExecutablePluginRuntimeRegistry } = await import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry');
        registry = await resolveExecutablePluginRuntimeRegistry({
          ...(params.agentIsolation ? { agentIsolation: params.agentIsolation } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
          readSpawnFailureLimits: params.readSpawnFailureLimits,
            happyHomeDir: params.happyHomeDir,
            contributes,
            ...(params.connectMcpEventServer ? { connectMcpEventServer: params.connectMcpEventServer } : {}),
            ...(params.automationEventWatcherTransport ? { automationEventWatcherTransport: params.automationEventWatcherTransport } : {}),
            ...(params.publishDaemonDeclarations ? { declarationPublication: census ? { census } : {} } : {}),
            generation: activationOccurrenceId,
          ...(params.settleEventWatcherMaterialization
            ? { settleEventWatcherMaterialization: params.settleEventWatcherMaterialization }
            : {}),
          ...(params.executeClientAction ? { executeClientAction: params.executeClientAction } : {}),
          ...(params.resolveCurrentMachineId
            ? { resolveCurrentMachineId: params.resolveCurrentMachineId }
            : {}),
          ...(params.readDaemonRequesterWorkAttribution
            ? { readDaemonRequesterWorkAttribution: params.readDaemonRequesterWorkAttribution }
            : {}),
          ...(params.localInference ? { localInference: params.localInference } : {}),
          ...(params.ensureEnvironmentServices ? { ensureEnvironmentServices: params.ensureEnvironmentServices } : {}),
          ...(params.acquireServiceExportForward ? { acquireServiceExportForward: params.acquireServiceExportForward } : {}),
          ...(params.machineAdmissionTransport
            ? { machineAdmissionTransport: params.machineAdmissionTransport }
            : {}),
          ...(params.machineActionDirectTargetTransport
            ? { machineActionDirectTargetTransport: params.machineActionDirectTargetTransport }
            : {}),
          ...(params.deploymentAccountExecution
            ? { deploymentAccountExecution: params.deploymentAccountExecution }
            : {}),
          ...(params.externalActionHomeBinding
            ? { externalActionHomeBinding: params.externalActionHomeBinding }
            : {}),
          ...(params.executeTeamCredentialBrokerAction
            ? { executeTeamCredentialBrokerAction: params.executeTeamCredentialBrokerAction }
            : {}),
          ...(params.resolveComposerMediaStageTransferRpcHandler
            ? {
                resolveComposerMediaStageTransferRpcHandler:
                  params.resolveComposerMediaStageTransferRpcHandler,
              }
            : {}),
          ...(params.openWorktreeCheckout ? { openWorktreeCheckout: params.openWorktreeCheckout } : {}),
          ...(params.resolveRequesterWorkspaceReader ? { resolveRequesterWorkspaceReader: params.resolveRequesterWorkspaceReader } : {}),
          ...(params.publishDocumentListener ? { publishDocumentListener: params.publishDocumentListener } : {}),
          ...(params.resolveRequesterSessionFile ? { resolveRequesterSessionFile: params.resolveRequesterSessionFile } : {}),
          ...(params.executeNativeReviewCount ? { executeNativeReviewCount: params.executeNativeReviewCount } : {}),
          ...(params.worktreeReadTransfers ? { worktreeReadTransfers: params.worktreeReadTransfers } : {}),
          ...(params.resolveCurrentMachineExecutionOriginContext
            ? {
                resolveCurrentMachineExecutionOriginContext:
                  params.resolveCurrentMachineExecutionOriginContext,
              }
            : {}),
          ...(params.resolveSessionResourceAccess
            ? { resolveSessionResourceAccess: params.resolveSessionResourceAccess }
            : {}),
          ...(params.resolveAuthenticatedAccountId
            ? { resolveAuthenticatedAccountId: params.resolveAuthenticatedAccountId }
            : {}),
          ...(params.accountStorageDependencies
            ? { accountStorageDependencies: params.accountStorageDependencies }
            : {}),
          ...(params.resolveServerFeaturesSnapshot
            ? { resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot }
            : {}),
          generationAuthority,
          ...(retainedManagedGenerations?.size ? { retainedManagedGenerations } : {}),
          ...(params.resolveDevelopmentSourceAuthority
            ? { resolveDevelopmentSourceAuthority: params.resolveDevelopmentSourceAuthority }
            : {}),
          ...(stableEventsBroker
            ? { stableEventsBroker }
            : {}),
          ...(targetedContributions
            ? { targetedContributions }
            : {}),
          ...(params.runtimeActionExecute
            ? { runtimeActionExecute: params.runtimeActionExecute }
            : {}),
          ...(params.managedEndpointRead
            ? { managedEndpointRead: params.managedEndpointRead }
            : {}),
          ...(params.resolveManagedServiceSessionBaseUrl
            ? { resolveManagedServiceSessionBaseUrl: params.resolveManagedServiceSessionBaseUrl }
            : {}),
          ...(params.resolveManagedServiceSessionClientAccess
            ? { resolveManagedServiceSessionClientAccess: params.resolveManagedServiceSessionClientAccess }
            : {}),
          ...(params.externalSessionPluginAdmissionOwner
            ? {
                externalSessionPluginAdmissionOwner:
                  params.externalSessionPluginAdmissionOwner,
              }
            : {}),
          ...(params.resolveExternalSessionCurrentMachineId
            ? {
                resolveExternalSessionCurrentMachineId:
                  params.resolveExternalSessionCurrentMachineId,
              }
            : {}),
          ...(params.externalSessionHostOperationOwner
            ? {
                externalSessionHostOperationOwner:
                  params.externalSessionHostOperationOwner,
              }
            : {}),
          ...(params.externalSessionsActiveServerDir
            ? {
                externalSessionsActiveServerDir:
                  params.externalSessionsActiveServerDir,
              }
            : {}),
          ...(params.externalSessionsActiveServerId
            ? {
                externalSessionsActiveServerId:
                  params.externalSessionsActiveServerId,
              }
            : {}),
          // Required on the controller contract, so this is unconditional: a
          // registry that silently self-targeted would reintroduce predecessor
          // routing for every long-lived plugin context it builds.
          currentGlobalExternalSessionsRouter:
            params.reloadController.currentGlobalExternalSessions,
          runtimeRegistryController: params.reloadController,
          ...(params.onTerminalActivationFailure
            ? { onTerminalActivationFailure: params.onTerminalActivationFailure }
            : {}),
          ...(candidate?.preparedActivationGraphsByPluginId
            ? {
                preparedActivationGraphsByPluginId:
                  candidate.preparedActivationGraphsByPluginId,
              }
            : {}),
          ...(developmentCandidate
            ? {
                preparedDevelopmentActivationGraphsByPluginId: new Map([
                  [developmentCandidate.pluginId, developmentCandidate.preparedActivationGraph],
                ]),
              }
            : {}),
          ...(params.daemonDatabaseLimits
            ? { daemonDatabaseLimits: params.daemonDatabaseLimits }
            : {}),
          ...(canPrepareOnlyChangedPlugins ? {
            pluginIds: preparedActivationRegistryLeases.length > 0
              ? Object.freeze([])
              : Object.freeze([...new Set([...changedPluginIdList, ...servingSlots.unretainedActivePluginIds])]),
          } : {}),
          ...(retainedActivationRegistryLeases.length > 0
            ? {
                retainedActivationRegistryLeases:
                  Object.freeze(retainedActivationRegistryLeases),
              }
            : {}),
          ...(servingSlots.occurrencesByPluginId.size > 0
            ? { servingPluginOccurrences: servingSlots.occurrencesByPluginId }
            : {}),
          ...(preparedActivationRegistryLeases.length > 0
            ? { preparedActivationRegistryLeases }
            : {}),
          ...(params.connectedAccounts ? { connectedAccounts: params.connectedAccounts } : {}),
          ...(params.actionFormConnectedAccounts
            ? { actionFormConnectedAccounts: params.actionFormConnectedAccounts }
            : {}),
          ...(params.providers ? { providers: params.providers } : {}),
          ...(params.managedProviderOperationAuthority
            ? {
                managedProviderOperationAuthority:
                  params.managedProviderOperationAuthority,
              }
            : {}),
            ...(params.qualifiedConnectedAccountEstablishedRuntimeOwner
              ? {
                  qualifiedConnectedAccountEstablishedRuntimeOwner:
                    params.qualifiedConnectedAccountEstablishedRuntimeOwner,
                }
              : {}),
        });
      } catch (error) {
        const cleanup = await Promise.allSettled(
          retainedActivationRegistryLeases.map(async (lease) => await lease.release()),
        );
        const cleanupFailures = cleanup.flatMap((result) => (
          result.status === 'rejected' ? [result.reason] : []
        ));
        if (cleanupFailures.length > 0) {
          throw new AggregateError(
            [error, ...cleanupFailures],
            'Plugin runtime candidate construction and retained component cleanup failed',
          );
        }
        throw error;
      }
      let incumbentDatabaseQuiescence: PluginDaemonDatabaseQuiescence | null = null;
      let retirePreparedCollections: (() => Promise<void>) | undefined;
      const resumeIncumbentDatabases = async (): Promise<void> => {
        const quiescence = incumbentDatabaseQuiescence;
        incumbentDatabaseQuiescence = null;
        await quiescence?.resume();
      };
      const disposeOnce = async () => {
        if (disposed) return;
        disposed = true;
        valid = false;
        try {
          if (!adopted) await retirePreparedCollections?.();
          await registry.dispose();
        } finally {
          if (!adopted) await resumeIncumbentDatabases();
        }
      };
      try {
        const startupPluginIds = [...new Set(collectActivationTargets(registry.contributes)
          .filter(target => changedPluginIds.has(target.pluginId)
            && (target.pluginId === developmentCandidate?.pluginId || shouldActivateTargetAtStartup(target)))
          .map(target => target.pluginId))];
        await activatePluginRuntimeForReadiness({
          registry,
          pluginIds: startupPluginIds,
        });
        const candidateDaemonDatabasePluginIds = changedPluginIdList.filter((pluginId) => (
          registry.contributes.activationTargets.some((target) => (
            target.pluginId === pluginId
            && target.manifest.contributes.daemonDatabases.length > 0
          ))
        ));
        // A registered cold owner can start its first open while replacement
        // is preparing. Quiesce it even before it has a prepared fixture.
        const incumbentDaemonDatabasePluginIds = changedPluginIdList.filter((pluginId) => (
          activeRegistry?.readDaemonDatabaseCapability?.(pluginId).status === 'available'
          || (activeRegistry?.readPreparedDaemonDatabaseContracts?.(pluginId)?.length ?? 0) > 0
        ));
        const daemonDatabasePluginIds = [...new Set([
          ...candidateDaemonDatabasePluginIds,
          ...incumbentDaemonDatabasePluginIds,
        ])].sort();
        if (daemonDatabasePluginIds.length > 0) {
          if (incumbentDaemonDatabasePluginIds.length > 0) {
            incumbentDatabaseQuiescence = await activeRegistry?.quiesceDaemonDatabases(
              incumbentDaemonDatabasePluginIds,
            ) ?? null;
          }
          if (candidateDaemonDatabasePluginIds.length > 0) {
            await registry.prepareDaemonDatabases({
              pluginIds: candidateDaemonDatabasePluginIds,
              incumbentContractsByPluginId: new Map(candidateDaemonDatabasePluginIds.map((pluginId) => [
                pluginId,
                activeRegistry?.readPreparedDaemonDatabaseContracts?.(pluginId) ?? Object.freeze([]),
              ])),
            });
          }
        }
        if (candidate?.runtimeRefresh === 'daemonDatabaseAllocation'
          && !candidateDaemonDatabasePluginIds.some(pluginId =>
            registry.readDaemonDatabaseCapability?.(pluginId).status === 'available')) {
          // If capacity is still unknown, preserve the serving refusal and occurrence.
          await disposeOnce();
          return Object.freeze({ abort: async () => undefined, adopt: async () => undefined });
        }
        const unavailablePluginIds = await settlePluginRuntimeReadiness(registry);
        if (developmentCandidate && params.reloadController.readCurrentPluginOccurrenceId?.(developmentCandidate.pluginId)
          && !unavailablePluginIds.includes(developmentCandidate.pluginId)) {
          retirePreparedCollections = await registry.prepareDevelopmentCollectionMigration?.(developmentCandidate.pluginId);
        }
        // Default seeding can fail. The install candidate must still be
        // discardable when it runs, before the durable registry selects it.
        if (candidate?.mutationKind === 'install' && params.beforeInstallPublish) {
          try {
            await params.beforeInstallPublish(registry, candidate.changedPluginIds, firstInstallPluginIds);
          } catch (cause) {
            throw new PluginError({
              code: 'plugin_install_defaults_failed',
              message: 'Could not apply plugin installation defaults',
            }, { cause });
          }
        }
      } catch (error) {
        await disposeOnce().catch((cleanupError: unknown) => {
          logger.warnLocalFile('[PLUGIN RUNTIME] Could not dispose the rejected plugin candidate', {
            error: projectPluginFailureText(cleanupError),
          });
        });
        throw error;
      }

      if (developmentCandidate || developmentRemoval) {
        const candidateToAdopt = developmentCandidate;
        return Object.freeze({
          ...(developmentCandidate ? { diagnostic: collectBlockingPluginReloadDiagnostics(registry, [developmentCandidate.pluginId])[0]?.diagnostics[0] } : {}),
          abort: disposeOnce,
          async adopt(record?: PluginRegistryCommitRecord) {
            if (adopted) return;
            if (candidateToAdopt) {
              try {
                await assertDevelopmentPluginEnabled(candidateToAdopt.pluginId, 'adopt');
              } catch (error) {
                await disposeOnce();
                throw error;
              }
            }
            const adoption = await params.reloadController.adoptPreparedRuntimeRegistry({
              registry,
              changedPluginIds: changedPluginIdList,
              ...(record ? { durableRevision: record.revision } : {}),
              runningSessionDisposition: 'retainRunningSessions',
              isDevelopmentCandidateCurrent: () => {
                if (!valid) return false;
                if (developmentRemoval) {
                  return params.isDevelopmentSourceRegistered?.(
                    developmentRemoval.registeredRootId,
                  ) === false;
                }
                return isDevelopmentCandidateCurrent(candidateToAdopt!);
              },
              ...(params.beforePublish ? { beforePublish: params.beforePublish } : {}),
            });
            if (!adoption.ok || !adoption.registry) {
              throw new Error('Prepared plugin development runtime adoption did not publish');
            }
            adopted = true;
            retirePreparedCollections = undefined;
            if (!record) params.onRuntimeProjectionInvalidated?.();
          },
        });
      }

      const durableCandidate = candidate!;

      return Object.freeze({
        abort: disposeOnce,
        notifyDurableRunningSessionDisposition(record: PluginRegistryCommitRecord) {
          // The durable commit is the point after which the predecessor can
          // never become current again, even when publication reconciliation
          // later fails. Fence only the changed plugin occurrences here;
          // lease-safe resource retirement remains owned by adoption.
          params.reloadController.getState().activeRegistry
            ?.fencePluginConsumers?.(durableCandidate.changedPluginIds);
          params.reloadController.publishDurableRunningSessionDisposition({
            durableRevision: record.revision,
            changedPluginIds: durableCandidate.changedPluginIds,
            runningSessionDisposition:
              durableCandidate.runningSessionDisposition,
            ...(durableCandidate.runningSessionRevocationScope
              ? {
                  runningSessionRevocationScope:
                    durableCandidate.runningSessionRevocationScope,
                }
              : {}),
          });
        },
        async rebase(nextCandidate: PluginRegistryRuntimeCandidate) {
          const retainedPreparedActivations = registry.retainPreparedActivationRegistryComponents?.() ?? [];
          if (retainedPreparedActivations.length === 0) {
            throw new Error('Prepared plugin activation cannot be retained across a registry base retry');
          }
          try {
            const rebased = await prepareCandidate(nextCandidate, retainedPreparedActivations);
            await disposeOnce();
            return rebased;
          } catch (error) {
            await Promise.all(retainedPreparedActivations.map((lease) => (
              lease.release().catch(() => undefined)
            )));
            throw error;
          }
        },
        async adopt(record?: PluginRegistryCommitRecord) {
          if (adopted) return appliedGenerationsByPluginId;
          if (!record) throw new Error('Durable plugin runtime adoption requires a commit record');
          if (JSON.stringify(record.pluginOccurrenceIds) !== JSON.stringify(durableCandidate.pluginOccurrenceIds)) {
            await disposeOnce();
            throw new Error('Committed plugin generations differ from the prepared runtime candidate');
          }
          const custodyEntries: PreparedActivationCustody[] = [];
          const releasePreparedCustody = async (): Promise<void> => {
            for (const custody of custodyEntries) {
              if (committedPreparedActivationCustodyByPluginId.get(custody.pluginId) === custody) {
                committedPreparedActivationCustodyByPluginId.delete(custody.pluginId);
              }
            }
            await Promise.all(custodyEntries.map(async (custody) => await custody.lease.release()));
          };
          try {
            for (const lease of registry.retainPreparedActivationRegistryComponents?.() ?? []) {
              const pluginIds = [...lease.pluginIds];
              const pluginId = pluginIds.length === 1 ? pluginIds[0] : undefined;
              const immutableGenerationId = pluginId
                ? durableCandidate.pluginOccurrenceIds[pluginId]?.immutableGenerationId
                : undefined;
              if (
                !pluginId
                || !immutableGenerationId
                || !changedPluginIds.has(pluginId)
              ) {
                await lease.release();
                continue;
              }
              if (committedPreparedActivationCustodyByPluginId.has(pluginId)) {
                await lease.release();
                throw new Error(
                  `Committed plugin activation custody already exists for '${pluginId}'`,
                );
              }
              const custody = Object.freeze({
                pluginId,
                immutableGenerationId,
                lease,
              });
              committedPreparedActivationCustodyByPluginId.set(pluginId, custody);
              custodyEntries.push(custody);
            }
            const adoption = await params.reloadController.adoptPreparedRuntimeRegistry({
              registry,
              changedPluginIds: changedPluginIdList,
              durableRevision: record.revision,
              ...(durableCandidate.runtimeRefresh ? { admissionRefresh: true } : {}),
              runningSessionDisposition: durableCandidate.runningSessionDisposition,
              beforePublish: async (candidateRegistry, publish) => {
                if (params.beforePublish) await params.beforePublish(candidateRegistry, publish);
                else publish();
              },
            });
            if (!adoption.ok || !adoption.registry) {
              throw new Error('Prepared plugin runtime registry adoption did not publish');
            }
            adopted = true;
            // Runtime-only changes publish through the existing runtime push.
            if (durableCandidate.runtimeRefresh) params.onRuntimeProjectionInvalidated?.();
            await releasePreparedCustody().catch((error) => {
              logger.warn('[PLUGIN RUNTIME] Adopted plugin activation custody release failed', {
                error: projectPluginFailureText(error),
              });
            });
            appliedGenerationsByPluginId = Object.freeze(
              Object.fromEntries(durableCandidate.changedPluginIds.map((pluginId) => {
                const current = adoption.registry
                  .pluginFinalPolicyCurrentRuntimesById
                  ?.get(pluginId);
                return [
                  pluginId,
                  current?.applied === true
                    && current.sourceCustody.kind === 'managed'
                    ? current.sourceCustody.immutableGenerationId
                    : null,
                ];
              })),
            );
            return appliedGenerationsByPluginId;
          } catch (error) {
            await releasePreparedCustody().catch(() => undefined);
            await disposeOnce();
            throw error;
          }
        },
      });
  }

  return Object.freeze({
    prepare: async (candidate) => await prepareCandidate(candidate),
    async prepareDevelopment(candidate) {
      const prepared = await prepareCandidate(null, Object.freeze([]), candidate);
      return Object.freeze({
        ...(prepared.diagnostic ? { diagnostic: prepared.diagnostic } : {}),
        abort: prepared.abort,
        adopt: async (record) => { await prepared.adopt(record); },
      });
    },
    async prepareDevelopmentRemoval(removal) {
      const custody = params.reloadController.readCurrentPluginSourceCustody?.(removal.pluginId);
      if (
        custody?.kind !== 'development'
        || custody.registeredRootId !== removal.registeredRootId
      ) return null;
      const prepared = await prepareCandidate(
        null,
        Object.freeze([]),
        undefined,
        removal,
      );
      return Object.freeze({
        abort: prepared.abort,
        adopt: async () => { await prepared.adopt(); },
      });
    },
  });
}
