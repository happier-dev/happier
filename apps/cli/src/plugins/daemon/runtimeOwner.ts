import { isDeepStrictEqual } from 'node:util';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { readDeclaringMachineMcpEventSources } from '@/mcp/events/readDeclaringMachineMcpEventSources';
import type { AccountPluginDeclarationCensus } from '@/plugins/availability/accountReads';
import { PluginDiagnosticError } from '@/plugins/runtime/moduleFailure';
import { realpath } from 'node:fs/promises';
import { createDaemonArchivePluginChangePreparer } from '@/plugins/daemon/archiveChangePreparer';
import type { PluginPendingChangeEntry } from './changeContract';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  createDaemonPluginChangeService,
  type DaemonPluginChangeOwner,
  type DaemonPluginChangeService,
} from '@/plugins/daemon/changeService';
import { createDaemonNpmPluginChangePreparer } from '@/plugins/daemon/npmChangePreparer';
import { createMarketplaceIndexService, type MarketplaceRegistrySourcesReaderV1, type MarketplaceRegistryHostV1 } from '@/plugins/store/marketplace/service';
import { createDaemonPathPluginChangePreparer } from '@/plugins/daemon/pathChangePreparer';
import { projectPluginTransactionChangeResult } from '@/plugins/daemon/transactionChangeResult';
import { readServerPluginManagedResources, type PluginManagedResourcePreflightBinding } from '@/plugins/availability/serverPublisher';
import { readCurrentDaemonPluginCatalog, readCurrentDaemonPluginList } from '@/plugins/daemon/currentCatalog';
import { createPluginMachineAvailabilityPublication } from '@/plugins/availability/machineAvailabilityPublication';
import { projectPluginInstalledAvailabilityInventory } from '@/plugins/availability/releaseLessDeclarations';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import { projectPluginFailureText } from '@/plugins/runtime/lifecycle/utils';
import { collectActivationTargets, shouldActivateTargetAtStartup } from '@/plugins/runtime/lifecycle/activation/targets';
import { createDaemonPluginRegistryRuntimeLifecycle } from '@/plugins/runtime/reload/registryRuntimeLifecycle';
import {
  activatePluginRuntimeForReadiness,
} from '@/plugins/runtime/reload/readiness';
import type {
  resolveExecutablePluginRuntimeRegistry,
  PluginRuntimeMachineAdmissionTransport,
  ResolvedExecutablePluginRuntimeRegistry,
} from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { getResolvedContributionRegistry, readCurrentBundledPluginEnablement } from '@/plugins/projection/registry/builtIn/snapshot';
import { applyMachineRoleAdmission } from '@/plugins/projection/registry/builtIn/machineRoles';
import { arePluginEnablementsEqual } from '@/plugins/projection/registry/builtIn/enablement';
import {
  createPluginRegistryStateStore,
  type PluginRegistryAvailabilityInventory,
  type PluginRegistryRuntimeRefresh,
} from '@/plugins/store/registry/currentState';
import type { PluginRegistryCommitRecord } from '@/plugins/store/registry/commitRecord';
import { logger } from '@/ui/logger';
import { seedPluginMcpServerDefaults } from '@/mcp/runtime/seedPluginMcpServerDefaults';
import { seedPluginSkillDefaults } from '@/prompts/skills/library/seedPluginSkillDefaults';
import { readPluginSkills } from '@/prompts/skills/library/readPluginSkills';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { readSkillLibraryCatalog } from '@happier-dev/protocol/prompts/library/skills/readSkillLibraryCatalog';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createCliMcpServerStore } from '@/settings/mcp/mcpServerStore';
import { readStoredCredentials } from '@/persistence';
import type { StablePluginConnectedAccountsOwner } from '@/plugins/runtime/invocation/services/connectedAccounts';
import type {
  ManagedServiceSessionBaseUrlResolver,
  ManagedServiceSessionClientAccessResolver,
} from '@/plugins/runtime/invocation/services/managedServiceEndpointProjection';
import type { ConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { PluginProviderOperationsSource } from '@/plugins/runtime/invocation/services/types';
import type { ManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { PluginAccessSelection } from '@/plugins/store/install/accessScopeRegistry';
import type {
  QualifiedConnectedAccountEstablishedRuntimeOwner,
} from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { cleanupStaleDaemonPluginCandidateRoots } from '@/plugins/daemon/candidateStorage';
import { resolveInstalledPluginUpdate } from '@/plugins/daemon/resolveInstalledUpdate';
import { updateSelectedPluginOptionalAccess } from '@/plugins/daemon/optionalAccessSelections';
import type { StablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';
import type { RuntimeActionExecute, MachineDaemonRightsV1 } from '@happier-dev/protocol';
import type {
  AgentExternalSessionsManagedEndpointReadHost,
} from '@/session/external/agentExternalSessionsInvocation';
import type {
  ExternalSessionPluginAdmissionOwner,
} from '@/session/actions/externalSessions/pluginExternalSessionAdmissionOwner';
import type { ExternalSessionHostOperationOwner } from '@/session/external/hostOperationOwner';
import { usesMachineDaemonDatabaseAllocation, type PluginDaemonDatabaseLimitsPolicy } from '@/plugins/runtime/context/daemonDatabase';
import type { AccountPluginDataStorageHostDependencies } from '@/plugins/runtime/context/accountPluginDataStorage';
import { subscribePluginAccountAvailabilityChanges } from '@/plugins/runtime/context/pluginAccountSettingsChangeBroker';
import { getActiveAccountSettingsSnapshot, subscribeActiveAccountSettingsKeys } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { CliServerFeaturesSnapshot } from '@/features/featureDecisionService';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import type { ExternalActionHomeBinding } from '@/api/externalActionExecutionAuthorization';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { RpcHandlerInvoker } from '@/api/rpc/types';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { ClientContributedActionExecutor } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import type { ResolveSessionResourceAccess } from '@/plugins/runtime/invocation/services/resources';
import type { PluginGenerationCustodyRetirementRemoteDependencies } from '@/plugins/store/registry/generationCustodyRetirement';
import {
  createDaemonPluginDevelopmentRootsOwner,
  type DaemonPluginDevelopmentRootsOwner,
} from '@/plugins/daemon/developmentRoots';

/** One author-readable reason per cold-start readiness step a plugin can fail. */
const COLD_START_READINESS_STAGE_REASONS = Object.freeze({
  activation: 'cold-start activation failed',
  daemonDatabases: 'cold-start daemon database preparation failed',
});

/** Bind plugin file materialization to the current daemon's transfer owner. */
export function createDaemonPluginTransferRpcResolver(
  resolveMachine: () => Pick<ApiMachineClient, 'getHostLocalTransferRpcHandler'> | null,
): () => RpcHandlerInvoker | null {
  return () => {
    const machine = resolveMachine();
    // The public Machine table serves prepared data-plane envelopes after startup.
    // Session/filesystem admission still belongs to the same upload lifecycle.
    return machine?.getHostLocalTransferRpcHandler() ?? null;
  };
}

export type DaemonPluginRuntimeOwner = Readonly<{
  changeService: DaemonPluginChangeOwner;
  initialize: () => Promise<void>;
  prepareMcpEventSources: (prepareCatalog: () => Promise<void>) => Promise<void>;
  /** Retry failed Account admission when the existing Machine transport authenticates. */
  recoverAccountCensusAfterConnect: () => Promise<void>;
  /** Retry Plugin database allocations that had no storage when their volume was unavailable. */
  recoverDaemonDatabaseAllocations: () => Promise<void>;
  /** Replays the exact current install-registry snapshot after transport recovery. */
  reportCurrentAvailability: () => Promise<void>;
  /** Republishes only the plugins whose Machine-role admission changed (no restart). */
  refreshMachineRoleAdmission: () => Promise<void>;
  readCatalog: () => ReturnType<typeof readCurrentDaemonPluginCatalog>;
  hardRevokeRunningSessionsForGenerationIntegrityFailure: (
    input: Readonly<{
      pluginId: string;
      immutableGenerationId: string;
    }>,
  ) => Promise<void>;
}>;

/**
 * The daemon edge adds live Machine/server facts and owns authenticated
 * Availability transport. This runtime owner supplies only exact persisted
 * install-registry facts.
 */
export type DaemonPluginAvailabilityReporter = Readonly<{
  report: (inventory: PluginRegistryAvailabilityInventory) => Promise<void>;
  publishAccountExecutables?: (sources: NonNullable<PluginRegistryAvailabilityInventory['accountExecutableSources']>) => Promise<void>;
}>;

/**
 * The single daemon owner for plugin installation, durable currentness, and the
 * executable registry. Both the full daemon and its restricted packed-author
 * subprocess host this owner; neither caller reimplements G3 decisions.
 */
export function createDaemonPluginRuntimeOwner(params: Readonly<{
  /** Existing observer snapshot, shared by every install/update source. */
  readDaemonRights?: () => MachineDaemonRightsV1;
  agentIsolation?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
  signal?: AbortSignal;
  readSpawnFailureLimits?: import('@/processes/spawnFailure/classifySpawnFailure').SpawnFailureLimitsReader;
  happyHomeDir: string;
  /** Captured daemon Account source owner, shared by staging and review revalidation. */
  readRegistrySources?: MarketplaceRegistrySourcesReaderV1;
  marketplaceRegistryHost?: MarketplaceRegistryHostV1;
  managedResourcePreflight?: PluginManagedResourcePreflightBinding;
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
  /** Host-private custody used to sign nested requests to this Home. */
  externalActionHomeBinding?: ExternalActionHomeBinding;
  deploymentAccountExecution?: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistry>[0]>['deploymentAccountExecution'];
  executeTeamCredentialBrokerAction?: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistry>[0]>['executeTeamCredentialBrokerAction'];
  automationEventWatcherTransport?: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistry>[0]>['automationEventWatcherTransport'];
  connectMcpEventServer?: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistry>[0]>['connectMcpEventServer'];
  /** Existing daemon-local transfer carrier for host-authored Composer media. */
  resolveComposerMediaStageTransferRpcHandler?: () => RpcHandlerInvoker | null;
  publishDocumentListener?: import('@/api/api').ApiClient['publishDocumentListener'];
  openWorktreeCheckout?: import('../runtime/invocation/services/worktreeCheckout').OpenWorktreeCheckout;
  resolveRequesterWorkspaceReader?: import('@/workspaces/projectSetup/projectSetupReadiness').ResolveRequesterWorkspaceReader;
  resolveRequesterSessionFile?: import('@/rpc/handlers/fileSystem/readFileExecution').ResolveRequesterSessionFile;
  executeNativeReviewCount?: import('@/api/apiMachine').ApiMachineClient['executeNativeReviewCount'];
  worktreeReadTransfers?: import('@/transfers/worktreeReadTransfer').WorktreeReadTransfers;
  /** Fresh server/machine identity; never the daemon feature cache. */
  resolveCurrentMachineExecutionOriginContext?: (
    signal?: AbortSignal,
  ) => Promise<CurrentMachineExecutionOriginContext | null>;
  /** Private approval lifecycle reader for this daemon's Account. Packed author hosts have none. */
  approvalStore?: Pick<ReturnType<typeof createCliApprovalsArtifactStore>, 'findOpenPluginDevelopmentApproval' | 'withdrawOpenPluginDevelopmentApproval' | 'readPluginChangeApprovalRetirement'>;
  /** Canonical Account-change exact Session-access proof for Resource admission. */
  resolveSessionResourceAccess?: ResolveSessionResourceAccess;
  /** The Machine connection's server-verified Account id; the one identity owner. */
  resolveAuthenticatedAccountId?: (signal?: AbortSignal) => Promise<string>;
  /** Process-owned Account/system boundary dependencies for the canonical host. */
  accountStorageDependencies?: AccountPluginDataStorageHostDependencies;
  /**
   * The daemon's one retained server features snapshot. The resolved runtime fans
   * it out to Collection admission and to plugin-facing feature decisions, so the
   * host never grows a second features cache.
   */
  resolveServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined;
  staleCandidateCleanup: 'exclusiveHome' | 'disabled';
  reloadController: PluginReloadController;
  connectedAccounts: StablePluginConnectedAccountsOwner;
  actionFormConnectedAccounts?: Pick<
    ConnectedAccountPurposeBindingOwner,
    'resolveBindingIntent'
  > & Partial<Pick<ConnectedAccountPurposeBindingOwner, 'activatePurposeBindings'>>;
  providers?: PluginProviderOperationsSource;
  /** Initial declaration discovery may run before the daemon's Account warmup. */
  awaitAccountSettingsReadiness?: () => Promise<void>;
  onInitialRegistryPublished?: () => void;
  awaitInitialRuntimeActivation?: () => Promise<void>;
  /** Notifies the daemon projection after a registry is durably current. */
  onDurableRegistryApplied?: () => void;
  /** Publishes daemon-state currentness after a live runtime projection changes. */
  onRuntimeProjectionInvalidated?: () => void;
  managedProviderOperationAuthority?: ManagedProviderOperationAuthority;
  qualifiedConnectedAccountEstablishedRuntimeOwner?:
    Pick<QualifiedConnectedAccountEstablishedRuntimeOwner, 'invoke'>;
  reconcileConnectedAccountPurposePublication?: (input: Readonly<{
    previous: ResolvedContributionRegistry | null;
    candidate: ResolvedContributionRegistry;
    candidateActivePluginIds?: ReadonlySet<string>;
    resolveOptionalAccess(pluginId: string): readonly PluginAccessSelection[];
    publish(): void;
  }>) => Promise<void>;
  runtimeActionExecute?: RuntimeActionExecute;
  /** Ordinary Inbox approval producer; candidate custody stays in changeService. */
  publishDevelopmentReview?: (input: Readonly<{
    sourceRootPath: string;
    changeService: DaemonPluginChangeService;
  }>) => Promise<void>;
  managedEndpointRead?: AgentExternalSessionsManagedEndpointReadHost;
  resolveManagedServiceSessionBaseUrl?: ManagedServiceSessionBaseUrlResolver;
  resolveManagedServiceSessionClientAccess?: ManagedServiceSessionClientAccessResolver;
  externalSessionPluginAdmissionOwner?: ExternalSessionPluginAdmissionOwner;
  resolveExternalSessionCurrentMachineId?: () => string | null;
  externalSessionHostOperationOwner?: ExternalSessionHostOperationOwner;
  externalSessionsActiveServerDir?: string;
  externalSessionsActiveServerId?: string;
  /** Daemon startup injects the measured trusted-plugin policy. */
  daemonDatabaseLimits?: PluginDaemonDatabaseLimitsPolicy;
  availabilityReporter?: DaemonPluginAvailabilityReporter;
  /** Explicit operator recovery: external installed plugin code is not executed. */
  startupMode?: 'normal' | 'pluginRecovery';
  /** Authenticated server boundary used by registry generation retirement. */
  generationCustodyRetirement?: PluginGenerationCustodyRetirementRemoteDependencies;
}>): DaemonPluginRuntimeOwner {
  // The controller owns this stable target-local observer across cold startup
  // and prepared registry replacement. Runtime construction only consumes it.
  const targetedContributions =
    params.reloadController.getTargetedContributionsOwner();
  const onTerminalActivationFailure = (): void => {
    params.reloadController.invalidateRuntimeProjection();
    params.onRuntimeProjectionInvalidated?.();
  };
  const beforePublish = params.reconcileConnectedAccountPurposePublication
    ? async (
        registry: ResolvedExecutablePluginRuntimeRegistry,
        publish: () => void,
      ) => {
        const candidateActivePluginIds = new Set(registry.activatedPluginIds);
        await params.reconcileConnectedAccountPurposePublication?.({
          previous: params.reloadController.getState().activeRegistry?.contributes ?? null,
          candidate: registry.contributes,
          candidateActivePluginIds,
          resolveOptionalAccess: (pluginId) => (
            registry.resolveOptionalAccess?.(pluginId) ?? Object.freeze([])
          ),
          publish,
        });
      }
    : undefined;
  let stableEventsBroker: StablePluginEventsBroker | null = null;
  let developmentRoots: DaemonPluginDevelopmentRootsOwner | null = null;
  let unsubscribeAccountAvailability: (() => void) | null = null;
  let unsubscribeMcpEventSources: (() => void) | undefined;
  const resolveDevelopmentSourceAuthority: DaemonPluginDevelopmentRootsOwner['resolveDevelopmentSourceAuthority'] = (
    input,
  ) => developmentRoots?.resolveDevelopmentSourceAuthority(input) ?? null;
  const runtimeLifecycle = createDaemonPluginRegistryRuntimeLifecycle({
    publishDaemonDeclarations: true,
    ...(params.connectMcpEventServer ? { connectMcpEventServer: params.connectMcpEventServer } : {}),
    ...(params.automationEventWatcherTransport ? { automationEventWatcherTransport: params.automationEventWatcherTransport } : {}),
    ...(params.agentIsolation ? { agentIsolation: params.agentIsolation } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.availabilityReporter ? { settleEventWatcherMaterialization } : {}),
    beforeInstallPublish: async (registry, pluginIds, firstInstallPluginIds) => {
      const declarations = (registry.contributes.mcpServers ?? []).filter(entry => entry.pluginId && pluginIds.includes(entry.pluginId));
      const skillDeclarations = (registry.contributes.skills ?? []).filter(entry => firstInstallPluginIds.includes(entry.pluginId));
      if (declarations.length === 0 && skillDeclarations.length === 0) return;
      const credentials = await (params.accountStorageDependencies?.readCredentials ?? readStoredCredentials)();
      if (declarations.length > 0) {
        if (!credentials) throw new Error('mcp_plugin_defaults_account_unavailable');
        await seedPluginMcpServerDefaults({ declarations, store: createCliMcpServerStore({ credentials }) });
      }
      if (skillDeclarations.length > 0) {
        if (!credentials) throw new Error('skill_plugin_defaults_account_unavailable');
        const skills = await readPluginSkills(undefined, undefined, { ...registry.contributes, skills: skillDeclarations });
        const port = createCliApprovalsArtifactStore({ credentials }).skillRules;
        await seedPluginSkillDefaults({ skills, port: { ...port, listSkills: (signal, skillIds) =>
          readSkillLibraryCatalog({ ...createCredentialedAccountArtifactStore(credentials), readPluginSkills: async () => skills }, signal, skillIds) } });
      }
    },
    readSpawnFailureLimits: params.readSpawnFailureLimits,
    happyHomeDir: params.happyHomeDir,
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
    ...(params.executeTeamCredentialBrokerAction
      ? { executeTeamCredentialBrokerAction: params.executeTeamCredentialBrokerAction }
      : {}),
    ...(params.externalActionHomeBinding
      ? { externalActionHomeBinding: params.externalActionHomeBinding }
      : {}),
    ...(params.resolveComposerMediaStageTransferRpcHandler
      ? { resolveComposerMediaStageTransferRpcHandler: params.resolveComposerMediaStageTransferRpcHandler }
      : {}),
    ...(params.publishDocumentListener ? { publishDocumentListener: params.publishDocumentListener } : {}),
    ...(params.openWorktreeCheckout ? { openWorktreeCheckout: params.openWorktreeCheckout } : {}),
    ...(params.resolveRequesterWorkspaceReader ? { resolveRequesterWorkspaceReader: params.resolveRequesterWorkspaceReader } : {}),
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
    accountStorageDependencies: params.accountStorageDependencies,
    ...(params.resolveServerFeaturesSnapshot
      ? { resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot }
      : {}),
    reloadController: params.reloadController,
    onRuntimeProjectionInvalidated: () => {
      void reportCurrentAvailability();
      params.onRuntimeProjectionInvalidated?.();
    },
    resolveDevelopmentSourceAuthority,
    isDevelopmentSourceRegistered: (registeredRootId) => (
      developmentRoots?.isDevelopmentSourceRegistered(registeredRootId) === true
    ),
    onTerminalActivationFailure,
    connectedAccounts: params.connectedAccounts,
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
    ...(beforePublish ? { beforePublish } : {}),
    readStableEventsBroker: () => stableEventsBroker,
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
      ? { externalSessionsActiveServerDir: params.externalSessionsActiveServerDir }
      : {}),
    ...(params.externalSessionsActiveServerId
      ? { externalSessionsActiveServerId: params.externalSessionsActiveServerId }
      : {}),
    ...(params.daemonDatabaseLimits
      ? { daemonDatabaseLimits: params.daemonDatabaseLimits }
      : {}),
    ...(params.startupMode ? { startupMode: params.startupMode } : {}),
  });
  let reportAvailabilityAfterApplied = (_record: PluginRegistryCommitRecord): void => undefined;
  const onRegistryApplied = (record: PluginRegistryCommitRecord): void => {
    reportAvailabilityAfterApplied(record);
    params.onDurableRegistryApplied?.();
  };
  const preparePath = createDaemonPathPluginChangePreparer({
    readDaemonRights: params.readDaemonRights,
    happyHomeDir: params.happyHomeDir,
    readGitPluginPointer: createMarketplaceIndexService({
      happyHomeDir: params.happyHomeDir, registryHost: params.marketplaceRegistryHost, readRegistrySources: params.readRegistrySources,
    }).readGitPluginPointer,
    runtimeLifecycle,
    readActivePluginManifest: (pluginId) => {
      if (!params.reloadController.readCurrentPluginOccurrenceId?.(pluginId)) return null;
      return params.reloadController.getState().activeRegistry?.contributes.pluginDeclarations
        ?.find((declaration) => declaration.pluginId === pluginId)?.manifest ?? null;
    },
    onRegistryApplied(record, uninstalledPluginId) {
      if (uninstalledPluginId) developmentRoots?.recordSourceUninstalled(uninstalledPluginId);
      onRegistryApplied(record);
    },
    ...(params.managedResourcePreflight ? { readManagedResources: (pluginId, dispositions) =>
      readServerPluginManagedResources(params.managedResourcePreflight!, pluginId, dispositions) } : {}),
    ...(params.generationCustodyRetirement
      ? { generationCustodyRetirement: params.generationCustodyRetirement }
      : {}),
  });
  const prepareNpm = createDaemonNpmPluginChangePreparer({
    readDaemonRights: params.readDaemonRights,
    happyHomeDir: params.happyHomeDir,
    readRegistrySources: params.readRegistrySources,
    marketplaceRegistryHost: params.marketplaceRegistryHost,
    runtimeLifecycle,
    onRegistryApplied,
    ...(params.generationCustodyRetirement
      ? { generationCustodyRetirement: params.generationCustodyRetirement }
      : {}),
  });
  const prepareArchive = createDaemonArchivePluginChangePreparer({
    readDaemonRights: params.readDaemonRights,
    happyHomeDir: params.happyHomeDir,
    runtimeLifecycle,
    onRegistryApplied,
    ...(params.generationCustodyRetirement
      ? { generationCustodyRetirement: params.generationCustodyRetirement }
      : {}),
  });
  const approvalStore = params.approvalStore;
  const resolveApprovalOrigin = params.resolveCurrentMachineExecutionOriginContext;
  const baseChangeService = createDaemonPluginChangeService({
    resolveDevelopmentSourceAuthority,
    ...(approvalStore && resolveApprovalOrigin ? {
      findOpenDevelopmentApproval: async (review) => {
        const origin = await resolveApprovalOrigin();
        return origin ? await approvalStore.findOpenPluginDevelopmentApproval({ review, ...origin }) : null;
      },
      withdrawOpenDevelopmentApproval: async (review) => {
        const origin = await resolveApprovalOrigin();
        if (origin) await approvalStore.withdrawOpenPluginDevelopmentApproval({ review, ...origin });
      },
      readApprovalRetirement: async (pendingReview: Extract<PluginPendingChangeEntry, { kind: 'reviewRequired' }>) => {
        const origin = await resolveApprovalOrigin();
        return origin ? await approvalStore.readPluginChangeApprovalRetirement({ pendingReview, ...origin }) : false;
      },
    } : {}),
    prepare: async (request, signal) => {
      if (request.kind === 'update') {
        const installed = (
          await createPluginRegistryStateStore({ happyHomeDir: params.happyHomeDir }).read()
        ).plugins[request.pluginId];
        const update = resolveInstalledPluginUpdate(request.pluginId, installed);
        if (update.kind === 'npm') {
          return await prepareNpm(update.request, {
            signal,
            installedUpdate: {
              pluginId: request.pluginId,
              updatePolicy: update.updatePolicy,
            },
          });
        }
        if (update.kind === 'archive') {
          return await prepareArchive(update.request, {
            signal,
            installedUpdate: { pluginId: request.pluginId },
          });
        }
        return await preparePath(update.request, signal, {
          installedUpdate: { pluginId: request.pluginId },
        });
      }
      if (request.kind === 'installNpm' || request.kind === 'installMarketplace') return await prepareNpm(request, { signal });
      if (request.kind === 'installArchive') return await prepareArchive(request, { signal });
      return await preparePath(request, signal);
    },
    onCleanupFailure: (pluginId, error) => {
      logger.warn('[PLUGIN RUNTIME] Temporary plugin candidate cleanup failed', {
        pluginId,
        error: projectPluginFailureText(error),
      });
    },
    applyDevelopment: async (candidate, decision) => {
      const prepareDevelopment = runtimeLifecycle.prepareDevelopment;
      if (!prepareDevelopment) {
        throw new Error('Plugin development runtime lifecycle is unavailable');
      }
      if (
        candidate.registryRevision === undefined
        || !candidate.priorOptionalAccess
        || !candidate.installReviewPrincipal
      ) {
        throw new Error('Plugin development authority candidate is incomplete');
      }
      const optionalAccess = decision
        ? updateSelectedPluginOptionalAccess({
            pluginId: candidate.pluginId,
            manifest: candidate.manifest,
            existing: candidate.priorOptionalAccess,
            decisions: decision.optionalSelections,
            selectedAtMs: Date.now(),
          })
        : candidate.preservedOptionalAccess ?? null;
      if (!optionalAccess) throw new Error('Plugin development authority requires a fresh review');
      const principal = decision
        ? candidate.installReviewPrincipal
        : candidate.priorInstallReviewPrincipal;
      const authorityCommit = await createPluginRegistryStateStore({
        happyHomeDir: params.happyHomeDir,
        runtimeLifecycle,
        onApplied: onRegistryApplied,
      }).approveDevelopmentAuthorityWithResult({
        pluginId: candidate.pluginId,
        expectedRevision: candidate.registryRevision,
        approvedAuthorityManifest: candidate.manifest,
        catalogRecord: candidate.catalogRecord,
        trust: candidate.trust,
        updatePolicy: candidate.updatePolicy,
        optionalAccess,
        prepareRuntime: async (materializationId, installationState) => {
          const prepared = await prepareDevelopment({
            ...candidate, materializationId, installationState,
          });
          // Reject a failed author update before committing its authority;
          // healthy peers and the incumbent remain available.
          if (prepared.diagnostic) {
            await prepared.abort().catch(() => undefined);
            throw new PluginDiagnosticError(prepared.diagnostic);
          }
          return prepared;
        },
        ...(principal
          ? {
              installReviewPrincipalDigest: principal.digest,
              installReviewPrincipalPresentation: principal.presentation,
            }
          : {}),
      });
      if (!authorityCommit) {
        return Object.freeze({
          kind: 'failed' as const,
          code: 'plugin_dev_conflict',
          message: 'The plugin registry changed while this development candidate was being prepared; re-preparing against the current registry. Any active incumbent is retained.',
        });
      }
      const result = projectPluginTransactionChangeResult({
        pluginId: candidate.pluginId,
        desiredGeneration: null,
        transaction: authorityCommit.transaction,
      });
      if (result.kind === 'committed') {
        const occurrenceId = params.reloadController.readCurrentPluginOccurrenceId?.(candidate.pluginId);
        developmentRoots?.recordSourceCommit({
          sourceRootPath: candidate.sourceAuthority.registeredRootId,
          observedRevision: candidate.sourceAuthority.observedRevision,
          pluginId: candidate.pluginId,
          ...(occurrenceId ? { occurrenceId } : {}),
        });
      }
      return result;
    },
  });
  developmentRoots = createDaemonPluginDevelopmentRootsOwner({
    happyHomeDir: params.happyHomeDir,
    hasPendingSourceChange: baseChangeService.hasPendingDevelopmentSourceChange,
    prepareSourceRemoval: async (input) => {
      const prepared = runtimeLifecycle.prepareDevelopmentRemoval
        ? await runtimeLifecycle.prepareDevelopmentRemoval(input)
        : null;
      return Object.freeze({
        abort: prepared?.abort ?? (async () => undefined),
        adopt: async () => {
          await prepared?.adopt();
          // The durable registry owner already owns source-code trust. Revoke
          // that exact development authority after its process-local
          // occurrence is gone so a deliberate unregister/re-admit may adopt
          // a changed manifest id without leaving the old path identity live.
          await createPluginRegistryStateStore({
            happyHomeDir: params.happyHomeDir,
            runtimeLifecycle,
          }).forgetTrustWithResult(input.pluginId, {
            expectedDevelopmentRootId: input.registeredRootId,
          });
        },
      });
    },
    submitObservation: async (observation, preparation) => {
      const request = {
        kind: 'development' as const,
        ...(observation.request.pluginId ? { pluginId: observation.request.pluginId } : {}),
        sourceRootPath: observation.request.projectRoot,
        observedRevision: observation.request.observedRevision,
        ...(observation.request.changedPaths
          ? { changedPaths: observation.request.changedPaths }
          : {}),
        ...(observation.request.sdkRegistryOrigin
          ? { sdkRegistryOrigin: observation.request.sdkRegistryOrigin }
          : {}),
      };
      const result = await baseChangeService.requestPluginChange(request, preparation);
      if (result.kind === 'reviewRequired') await publishDevelopmentReview(request.sourceRootPath);
      const status = result.kind === 'reviewRequired'
        ? await baseChangeService.statusPluginChange({ pendingChangeId: result.pendingChangeId }) : null;
      // A user-waived install can finish during ordinary Action admission.
      // Project that same owner's terminal result rather than a stale review.
      const outcome = status?.kind === 'terminal' ? status.result : result;
      const pluginId = observation.request.pluginId ?? ('pluginId' in outcome ? outcome.pluginId : undefined);
      const occurrenceId = outcome.kind === 'committed' && pluginId
        ? params.reloadController.readCurrentPluginOccurrenceId?.(pluginId) ?? null
        : null;
      return {
        ...outcome,
        ...(pluginId ? { pluginId } : {}),
        ...(occurrenceId ? { occurrenceId } : {}),
      };
    },
  });
  const projectPendingWorkspaceTrust = (
    pending: ReturnType<DaemonPluginDevelopmentRootsOwner['readPendingProjectTrusts']>[number],
  ) => Object.freeze({
    kind: 'reviewRequired' as const,
    reviewKind: 'projectTrust' as const,
    pendingChangeId: pending.pendingChangeId,
    review: Object.freeze({
      source: Object.freeze({ kind: 'path' as const, locator: pending.projectRoot }),
    }),
  });
  const readPendingWorkspaceTrust = (pendingChangeId: string) => (
    developmentRoots?.readPendingProjectTrusts()
      .find((pending) => pending.pendingChangeId === pendingChangeId) ?? null
  );
  async function publishDevelopmentReview(sourceRootPath: string): Promise<void> {
    try {
      await params.publishDevelopmentReview?.({ sourceRootPath, changeService: baseChangeService });
    } catch (error) {
      // Retain the candidate on transport failure. Rejoining the root or the
      // public install Action republishes its same ordinary approval.
      logger.warnLocalFile('[plugins] Development approval publication failed', {
        sourceRootPath, error: projectPluginFailureText(error),
      });
    }
  }
  const changeService: DaemonPluginChangeOwner = Object.freeze({
    ...baseChangeService,
    async requestPluginChange(request, options) {
      if (request.kind === 'development' && request.observedRevision === undefined) {
        const registeredRootId = await realpath(request.sourceRootPath).catch(() => null);
        if (registeredRootId && !options?.signal?.aborted && !baseChangeService.isQuiescing()
          && !baseChangeService.hasPendingDevelopmentSourceChange(registeredRootId)) {
          // Re-adoption refreshes through the same observation owner as a
          // watched edit before capturing its revision. Preparing directly
          // against the previous observation races that edit's watcher.
          const registration = await developmentRoots!.control(
            developmentRoots!.resolveRegisteredSourceObservation(registeredRootId)
              ? { kind: 'reload', rootPath: registeredRootId }
              : { kind: 'registerExplicit', rootPath: registeredRootId,
                  ...(request.sdkRegistryOrigin ? { sdkRegistryOrigin: request.sdkRegistryOrigin } : {}) },
            options?.signal,
          );
          if (baseChangeService.hasPendingDevelopmentSourceChange(registeredRootId)) {
            return await baseChangeService.requestPluginChange(request, options);
          }
          if (registration.kind === 'failed') {
            return Object.freeze({ kind: 'failed' as const, code: registration.code, message: registration.message });
          }
          const observation = developmentRoots!.resolveRegisteredSourceObservation(registeredRootId);
          if (observation) {
            return await baseChangeService.requestPluginChange({
              ...request,
              sourceRootPath: observation.registeredRootId,
              observedRevision: observation.observedRevision,
            }, options);
          }
        }
      }
      return await baseChangeService.requestPluginChange(request, options);
    },
    async controlPluginDevelopment(request, signal) {
      const sourceRootPath = request.kind === 'registerExplicit' || request.kind === 'reload' || request.kind === 'invalidate'
        ? await realpath(request.rootPath).catch(() => null) : null;
      const rejoinsReview = sourceRootPath !== null && baseChangeService.hasPendingDevelopmentSourceChange(sourceRootPath);
      const result = await developmentRoots!.control(request, signal);
      if (rejoinsReview && sourceRootPath && baseChangeService.hasPendingDevelopmentSourceChange(sourceRootPath)) {
        await publishDevelopmentReview(sourceRootPath);
      }
      return result;
    },
    readPluginList: (display) => readCurrentDaemonPluginList({
      reloadController: params.reloadController,
      happyHomeDir: params.happyHomeDir,
      display,
    }),
    async listPendingPluginChanges() {
      const base = await baseChangeService.listPendingPluginChanges();
      return Object.freeze({
        changes: Object.freeze([
          ...base.changes,
          ...developmentRoots!.readPendingProjectTrusts().map(projectPendingWorkspaceTrust),
        ]),
      });
    },
    async statusPluginChange(request) {
      const pending = readPendingWorkspaceTrust(request.pendingChangeId);
      return pending
        ? projectPendingWorkspaceTrust(pending)
        : await baseChangeService.statusPluginChange(request);
    },
    async decidePluginChange(decision, signal) {
      const pending = readPendingWorkspaceTrust(decision.pendingChangeId);
      if (!pending) return await baseChangeService.decidePluginChange(decision);
      const result = await developmentRoots!.control({
        kind: 'registerWorkspace',
        projectRoot: pending.projectRoot,
        trust: decision.decision === 'cancel' ? 'deny' : 'accept',
      }, signal);
      if (result.kind === 'failed') {
        return Object.freeze({ kind: 'failed' as const, code: result.code, message: result.message });
      }
      return decision.decision === 'cancel'
        ? Object.freeze({ kind: 'cancelled' as const })
        : Object.freeze({ kind: 'projectTrustAccepted' as const, projectRoot: pending.projectRoot });
    },
    async shutdown() {
      unsubscribeAccountAvailability?.();
      unsubscribeAccountAvailability = null;
      unsubscribeMcpEventSources?.();
      unsubscribeMcpEventSources = undefined;
      await developmentRoots.stop();
      await baseChangeService.shutdown();
    },
  });
  const stateStore = createPluginRegistryStateStore({
    happyHomeDir: params.happyHomeDir,
    runtimeLifecycle,
    runHardRevocationCurrentnessChange: baseChangeService.runHardRevocationCurrentnessChange,
    ...(params.startupMode === 'pluginRecovery' ? { pluginRecovery: true } : {}),
    onCommitRecordQuarantined: (info) => {
      logger.warn(
        '[PLUGIN RUNTIME] Recovery startup quarantined an unreadable plugin registry commit record; '
        + 'installed plugins must be reinstalled or the record restored after repair.',
        info,
      );
    },
    onApplied: onRegistryApplied,
    onReconciliationPending: (diagnostic) => {
      logger.warn('[PLUGIN RUNTIME] Plugin registry reconciliation remains pending', diagnostic);
    },
  });
  const reportAvailabilityFailure = (error: unknown, revision: number): void => {
    const failures = error instanceof AggregateError
      ? error.errors.flatMap((failure: unknown) => {
        if (!isPluginError(failure) || !failure.details || typeof failure.details !== 'object'
          || Array.isArray(failure.details) || !('pluginId' in failure.details)
          || typeof failure.details.pluginId !== 'string') return [];
        return [{ pluginId: failure.details.pluginId, code: failure.code }];
      })
      : [];
    logger.debug('[PLUGIN RUNTIME] Plugin availability report failed (non-fatal)', {
      revision,
      error: projectPluginFailureText(error),
      ...(failures.length > 0 ? { failures } : {}),
    });
  };
  const machineAvailability = params.availabilityReporter
    ? createPluginMachineAvailabilityPublication(params.availabilityReporter.report)
    : null;

  async function settleEventWatcherMaterialization(registry: ResolvedExecutablePluginRuntimeRegistry): Promise<void> {
    const lease = params.reloadController.tryAcquireRuntimeRegistry();
    try {
      if (!machineAvailability || lease?.registry !== registry) throw new Error('Serving Machine registry changed');
      await machineAvailability.settle(lease, () => stateStore.readAvailabilityInventory());
    } catch (cause) {
      throw new PluginError({
        code: 'target_unavailable',
        message: 'The Home could not confirm the Event watcher on this Machine.',
        retryable: true,
        effectAttempted: false,
      }, { cause });
    } finally {
      await lease?.release();
    }
  }

  /**
   * The install registry reports what it records. Daemon-selected plugins with
   * a release-less declaration and no registry record (bundled first-party,
   * checkout development roots) are machine materializations only the live
   * runtime knows, so the one report adds them from the serving registry.
   */
  const reportAvailability = async (
    inventory: PluginRegistryAvailabilityInventory | null,
    reporter: DaemonPluginAvailabilityReporter | undefined,
  ): Promise<void> => {
    const lease = params.reloadController.tryAcquireRuntimeRegistry();
    if (!lease) {
      if (inventory) projectPluginInstalledAvailabilityInventory({ inventory, registry: null, registryRevision: null, runtimeMaterializations: [] });
      return;
    }
    let declarationClaims: Promise<void> | undefined;
    try {
      const failures: unknown[] = [];
      if (inventory && reporter && machineAvailability) {
        try {
          const complete = await machineAvailability.publish(lease, async () => inventory);
          if (complete.accountExecutableSources && reporter.publishAccountExecutables) {
            void reporter.publishAccountExecutables(complete.accountExecutableSources)
              .catch((error: unknown) => reportAvailabilityFailure(error, complete.revision));
          }
        } catch (error) { failures.push(error); }
      }
      // Native provisioners need declaration admission before Save/acquire,
      // even when they declare no Account storage capability or Collections.
      // Startup, reload and reconnect reuse this same publication lifecycle.
      // Only Machine materialization publication precedes the configured
      // census. Unrelated Account claims are best effort, not daemon readiness.
      declarationClaims = lease.registry.claimReleaseLessDeclarations()
        .catch((error: unknown) => reportAvailabilityFailure(error, inventory?.revision ?? -1));
      // Unknown publication/read state retains the incumbent eager recovery
      // path. It must not strand configured integrations on an older Home.
      await lease.registry.startConfiguredActivation();
      if (failures.length > 0) throw new AggregateError(failures, 'Plugin Account declaration publication failed');
    } finally {
      if (declarationClaims) {
        // The admitted claim keeps this same registry alive through settlement,
        // including when the serving registry changes while HTTP is in flight.
        void declarationClaims
          .then(async () => await lease.release())
          .catch((error: unknown) => reportAvailabilityFailure(error, inventory?.revision ?? -1));
      } else {
        await lease.release();
      }
    }
  };
  reportAvailabilityAfterApplied = (record) => {
    const reporter = params.availabilityReporter;
    // Runtime application is already durable. Availability is a best-effort
    // consumer: transport failure never changes the local transaction.
    void (reporter ? stateStore.readAvailabilityInventoryForCommit(record).catch((error: unknown) => {
      reportAvailabilityFailure(error, record.revision);
      return null;
    }) : Promise.resolve(null))
      .then(async (inventory) => await reportAvailability(inventory, reporter))
      .catch((error: unknown) => reportAvailabilityFailure(error, record.revision));
  };
  const reportCurrentAvailability = async (): Promise<void> => {
    const reporter = params.availabilityReporter;
    await (reporter ? stateStore.readAvailabilityInventory().catch((error: unknown) => {
      reportAvailabilityFailure(error, -1);
      return null;
    }) : Promise.resolve(null))
      .then(async (inventory) => await reportAvailability(inventory, reporter))
      .catch((error: unknown) => reportAvailabilityFailure(error, -1));
  };

  let runtimeRefresh = Promise.resolve();
  function refreshRuntime(
    readPluginIds: () => readonly string[],
    reason?: PluginRegistryRuntimeRefresh,
  ): Promise<void> {
    // Finish a pre-reconnect refresh before selecting work for the new connection.
    runtimeRefresh = runtimeRefresh.catch(() => undefined).then(async () => {
      if (params.signal?.aborted) return;
      const pluginIds = readPluginIds();
      if (pluginIds.length > 0) await stateStore.refreshRuntime(pluginIds, reason);
    });
    return runtimeRefresh;
  }

  function readUnallocatedDatabasePluginIds(): readonly string[] {
    const registry = params.reloadController.getState().activeRegistry;
    if (!registry) return [];
    return registry.contributes.activationTargets
      .filter(target => registry.activatedPluginIds.has(target.pluginId)
        && usesMachineDaemonDatabaseAllocation(target.manifest.contributes.daemonDatabases))
      .map(target => target.pluginId)
      .filter(pluginId => {
        const capability = registry.readDaemonDatabaseCapability?.(pluginId);
        return capability?.status === 'unavailable' && capability.code === 'daemon_database_policy_unavailable';
      });
  }

  let lastEnablement: ResolvedContributionRegistry['pluginEnablementById'];
  let failedCensusPluginIds: readonly string[] = [];
  function readFailedAccountCensusPluginIds(): readonly string[] {
    const enablement = params.reloadController.getState().activeRegistry?.contributes.pluginEnablementById;
    if (enablement !== lastEnablement) {
      lastEnablement = enablement;
      failedCensusPluginIds = Object.entries(enablement ?? {})
        .filter(([, fact]) => fact.unavailableCode === 'plugin_account_census_failed')
        .map(([pluginId]) => pluginId);
    }
    return failedCensusPluginIds;
  }

  /** Asks again for every plugin that is still failed once earlier refreshes have settled. */
  const readFailedAccountCensusAgain = () => refreshRuntime(readFailedAccountCensusPluginIds, 'accountCensusRecovery')
    .catch(error => {
      // A refresh failure leaves the last typed refusal in service.
      logger.warn('[PLUGIN RUNTIME] Account plugin census recovery failed', projectPluginFailureText(error));
    });
  let accountCensusRecovery: Promise<void> | undefined;
  /** Demands share one read; with a named plugin, only while that one failed. */
  function recoverFailedAccountCensus(pluginId?: string): Promise<void> | undefined {
    const failed = readFailedAccountCensusPluginIds();
    if (!(pluginId === undefined ? failed.length > 0 : failed.includes(pluginId))) return;
    return accountCensusRecovery ??= readFailedAccountCensusAgain().finally(() => { accountCensusRecovery = undefined; });
  }

  return Object.freeze({
    changeService,
    initialize() {
      const machineAllocatedDatabases = new Set<string>();
      const isolateReadinessParticipant = async (
        registry: ResolvedExecutablePluginRuntimeRegistry,
        pluginId: string,
        stage: keyof typeof COLD_START_READINESS_STAGE_REASONS,
        run: () => Promise<void>,
      ): Promise<void> => {
        try {
          params.signal?.throwIfAborted();
          await run();
        } catch (error) {
          params.signal?.throwIfAborted();
          const reason = `${COLD_START_READINESS_STAGE_REASONS[stage]}: ${
            projectPluginFailureText(error)
          }`;
          const failure = stage === 'daemonDatabases' && isPluginError(error)
            ? {
              code: 'plugin_activation_failed' as const,
              message: reason,
              details: { failureCause: projectActionFailureCauseV1(error, 'plugin.activation') },
            }
            : reason;
          await registry.recordPluginActivationFailure(pluginId, failure);
          logger.warn(
            '[PLUGIN RUNTIME] Cold startup fenced a failed plugin readiness participant',
            { pluginId, stage, error: projectPluginFailureText(error) },
          );
        }
      };
      const prepareDaemonDatabase = (registry: ResolvedExecutablePluginRuntimeRegistry, pluginId: string) =>
        isolateReadinessParticipant(registry, pluginId, 'daemonDatabases', async () => {
          await registry.prepareDaemonDatabases({ pluginIds: [pluginId], deferStorageOpen: true });
        });
      const beforeInitialPublish = async (registry: ResolvedExecutablePluginRuntimeRegistry, publish: () => void) => {
        const publishCurrent = () => {
          params.signal?.throwIfAborted();
          publish();
        };
        if (beforePublish) await beforePublish(registry, publishCurrent);
        else publishCurrent();
        params.onInitialRegistryPublished?.();
        await params.awaitInitialRuntimeActivation?.();
        // Registration uses the published registry. The Machine policy is
        // hydrated by its existing binding step before background activation.
        await Promise.all(
          [...machineAllocatedDatabases]
            .filter((pluginId) => registry.activatedPluginIds.has(pluginId))
            .map((pluginId) => prepareDaemonDatabase(registry, pluginId)),
        );
      };

      const initialization = (async () => {
      params.signal?.throwIfAborted();
      if (params.staleCandidateCleanup === 'exclusiveHome') {
        await cleanupStaleDaemonPluginCandidateRoots(params.happyHomeDir);
      }
      await stateStore.initialize();
      params.signal?.throwIfAborted();
      const initialLease = await params.reloadController.acquireRuntimeRegistry({
        resolveRuntimeRegistry: async () => {
          let census: AccountPluginDeclarationCensus | undefined;
          const recoveryContributes = params.startupMode === 'pluginRecovery'
            ? getResolvedContributionRegistry({ pluginEnablementById: await readCurrentBundledPluginEnablement({
                happyHomeDir: params.happyHomeDir, accountStorageDependencies: params.accountStorageDependencies,
                onDeclarationCensus: observed => { census = observed; },
              }) })
            : null;
          const { resolveExecutablePluginRuntimeRegistry } = await import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry');
          const registry = await resolveExecutablePluginRuntimeRegistry({
            ...(params.agentIsolation ? { agentIsolation: params.agentIsolation } : {}),
            ...(params.connectMcpEventServer ? { connectMcpEventServer: params.connectMcpEventServer } : {}),
            ...(params.automationEventWatcherTransport ? { automationEventWatcherTransport: params.automationEventWatcherTransport } : {}),
            ...(params.availabilityReporter ? { settleEventWatcherMaterialization } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
            ...(params.awaitAccountSettingsReadiness
              ? { awaitAccountSettingsReadiness: params.awaitAccountSettingsReadiness }
              : {}),
            readSpawnFailureLimits: params.readSpawnFailureLimits,
            happyHomeDir: params.happyHomeDir,
            declarationPublication: census ? { census } : {},
            ...(recoveryContributes ? { contributes: recoveryContributes } : {}),
            ...(params.executeClientAction ? { executeClientAction: params.executeClientAction } : {}),
            generation: params.reloadController.getState().generation + 1,
            ...(params.resolveCurrentMachineId
              ? { resolveCurrentMachineId: params.resolveCurrentMachineId }
              : {}),
            ...(params.readDaemonRequesterWorkAttribution
              ? { readDaemonRequesterWorkAttribution: params.readDaemonRequesterWorkAttribution }
              : {}),
            ...(params.localInference ? { localInference: params.localInference } : {}),
            ...(params.ensureEnvironmentServices ? { ensureEnvironmentServices: params.ensureEnvironmentServices } : {}),
            ...(params.machineAdmissionTransport
              ? { machineAdmissionTransport: params.machineAdmissionTransport }
              : {}),
            ...(params.machineActionDirectTargetTransport
              ? { machineActionDirectTargetTransport: params.machineActionDirectTargetTransport }
              : {}),
            ...(params.deploymentAccountExecution
              ? { deploymentAccountExecution: params.deploymentAccountExecution }
              : {}),
            ...(params.executeTeamCredentialBrokerAction
              ? { executeTeamCredentialBrokerAction: params.executeTeamCredentialBrokerAction }
              : {}),
            ...(params.externalActionHomeBinding
              ? { externalActionHomeBinding: params.externalActionHomeBinding }
              : {}),
            ...(params.resolveComposerMediaStageTransferRpcHandler
              ? {
                  resolveComposerMediaStageTransferRpcHandler:
                    params.resolveComposerMediaStageTransferRpcHandler,
                }
              : {}),
            ...(params.resolveCurrentMachineExecutionOriginContext
              ? {
                  resolveCurrentMachineExecutionOriginContext:
                    params.resolveCurrentMachineExecutionOriginContext,
                }
              : {}),
            ...(params.publishDocumentListener ? { publishDocumentListener: params.publishDocumentListener } : {}),
            ...(params.openWorktreeCheckout ? { openWorktreeCheckout: params.openWorktreeCheckout } : {}),
            ...(params.resolveRequesterWorkspaceReader ? { resolveRequesterWorkspaceReader: params.resolveRequesterWorkspaceReader } : {}),
            ...(params.resolveRequesterSessionFile ? { resolveRequesterSessionFile: params.resolveRequesterSessionFile } : {}),
            ...(params.executeNativeReviewCount ? { executeNativeReviewCount: params.executeNativeReviewCount } : {}),
            ...(params.worktreeReadTransfers ? { worktreeReadTransfers: params.worktreeReadTransfers } : {}),
            ...(params.resolveSessionResourceAccess
              ? { resolveSessionResourceAccess: params.resolveSessionResourceAccess }
              : {}),
            ...(params.resolveAuthenticatedAccountId
              ? { resolveAuthenticatedAccountId: params.resolveAuthenticatedAccountId }
              : {}),
            accountStorageDependencies: params.accountStorageDependencies,
            ...(params.resolveServerFeaturesSnapshot
              ? { resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot }
              : {}),
            resolveDevelopmentSourceAuthority,
            connectedAccounts: params.connectedAccounts,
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
            ...(params.daemonDatabaseLimits
              ? { daemonDatabaseLimits: params.daemonDatabaseLimits }
              : {}),
            // Required on the controller contract, so this is unconditional.
            // The cold registry is exactly the generation whose long-lived
            // plugin contexts survive the first peer replacement; letting it
            // self-target would pin them to a retired predecessor.
            currentGlobalExternalSessionsRouter:
              params.reloadController.currentGlobalExternalSessions,
            runtimeRegistryController: params.reloadController,
            onTerminalActivationFailure,
            ...(targetedContributions
              ? { targetedContributions }
              : {}),
          });
          // Cold start has no serving incumbent to preserve, so isolate a rejected
          // participant at the canonical activation owner and publish the healthy
          // remainder without advertising the failed plugin. Isolation is keyed on
          // the structural failure, never its provenance: a bundled participant is
          // fenced exactly like an external one. The reload path deliberately keeps
          // the opposite contract — there the changed candidate is discarded whole
          // because the incumbent is still serving.
          try {
            // Same admitted-target contract the lifecycle manager activates from.
            const activationTargets = collectActivationTargets(registry.contributes);
            // The lifecycle manager owns which targets must be live before the
            // daemon can serve. Its demand-ready targets remain dormant until
            // their consumer admits the exact demand; cold-start readiness must
            // not become a second activation policy that eagerly loads them.
            const coldStartActivationTargets = activationTargets.filter(
              shouldActivateTargetAtStartup,
            );
            const readinessPluginIds = [...new Set(
              coldStartActivationTargets.map((target) => target.pluginId),
            )].sort();
            // The lifecycle manager already records ordinary activation and trust
            // failures against the affected plugin; this isolates the exceptional
            // rejections it cannot absorb.
            await Promise.all(readinessPluginIds.map(async (pluginId) => {
              await isolateReadinessParticipant(registry, pluginId, 'activation', async () => {
                await activatePluginRuntimeForReadiness({
                  registry,
                  pluginIds: [pluginId],
                });
              });
            }));
            params.signal?.throwIfAborted();
            const databasesByPlugin = new Map(coldStartActivationTargets
              .filter(target => registry.activatedPluginIds.has(target.pluginId) && target.manifest.contributes.daemonDatabases.length > 0)
              .map(target => [target.pluginId, target.manifest.contributes.daemonDatabases] as const));
            const immediateDaemonDatabasePluginIds: string[] = [];
            for (const [pluginId, declarations] of [...databasesByPlugin].sort(([left], [right]) => left.localeCompare(right))) {
              if (params.awaitInitialRuntimeActivation && usesMachineDaemonDatabaseAllocation(declarations)) {
                machineAllocatedDatabases.add(pluginId);
              } else {
                immediateDaemonDatabasePluginIds.push(pluginId);
              }
            }
            await Promise.all(
              immediateDaemonDatabasePluginIds.map((pluginId) => prepareDaemonDatabase(registry, pluginId)),
            );
            params.signal?.throwIfAborted();
            return registry;
          } catch (error) {
            try {
              await registry.dispose();
            } catch (disposeError) {
              throw new AggregateError(
                [error, disposeError],
                'Initial plugin runtime readiness and registry cleanup failed',
              );
            }
            throw error;
          }
        },
        ...(params.onInitialRegistryPublished || params.awaitInitialRuntimeActivation
          || params.onDurableRegistryApplied || params.signal
          ? { beforePublish: beforeInitialPublish }
          : beforePublish ? { beforePublish } : {}),
      });
      try {
        stableEventsBroker = initialLease.registry
          .stableEventsBroker ?? null;
      } finally {
        await initialLease.release();
      }
      params.onDurableRegistryApplied?.();
      if (params.connectMcpEventServer) {
        unsubscribeMcpEventSources = subscribeActiveAccountSettingsKeys({ facets: ['mcpServerCatalog'] }, (previous, next) => {
          const machineId = params.resolveCurrentMachineId?.();
          const scopeKey = params.accountStorageDependencies?.resolveAccountScopeKey?.() ?? getActiveAccountSettingsSnapshot()?.scopeKey;
          if (!machineId || !next || next.scopeKey !== scopeKey) return;
          const before = readDeclaringMachineMcpEventSources(previous?.scopeKey === next.scopeKey ? previous : null, machineId);
          const after = readDeclaringMachineMcpEventSources(next, machineId);
          if (isDeepStrictEqual(before, after)) return;
          void refreshRuntime(() => [SEP3415_MCP_EVENTS_PLUGIN_ID_V1], 'mcpEventDeclarations').catch(() => {
            logger.debug('[PLUGIN RUNTIME] MCP event declaration refresh unavailable');
          });
        });
      }
      unsubscribeAccountAvailability = subscribePluginAccountAvailabilityChanges((accountScopeKey, pluginIds) => {
        const currentScopeKey = params.accountStorageDependencies?.resolveAccountScopeKey
          ? params.accountStorageDependencies.resolveAccountScopeKey()
          : getActiveAccountSettingsSnapshot()?.scopeKey;
        if (accountScopeKey !== currentScopeKey) return;
        const publish = params.availabilityReporter?.publishAccountExecutables;
        if (publish && pluginIds?.length !== 0) {
          void stateStore.readAccountExecutableSources(pluginIds)
            .then(publish)
            .catch((error: unknown) => reportAvailabilityFailure(error, -1));
        }
        const contributes = params.reloadController.getState().activeRegistry?.contributes;
        const changedPluginIds = [...new Set(pluginIds === null ? [
          ...Object.keys(contributes?.pluginEnablementById ?? {}),
          ...(contributes?.pluginDeclarations ?? []).map(declaration => declaration.pluginId),
        ] : [
          ...pluginIds,
          ...Object.entries(contributes?.pluginEnablementById ?? {})
            .filter(([, enablement]) => enablement.unavailableCode !== undefined)
            .map(([pluginId]) => pluginId),
        ])];
        const relevantPluginIds = changedPluginIds.filter(pluginId => contributes?.pluginEnablementById?.[pluginId]
          || contributes?.pluginDeclarations?.some(declaration => declaration.pluginId === pluginId));
        if (relevantPluginIds.length === 0) return;
        void refreshRuntime(() => relevantPluginIds).catch(error => {
          logger.warn('[PLUGIN RUNTIME] Account availability refresh failed', error);
        });
      });
      // The Home settles this report, however slowly. Starting work needs only the
      // published registry, so the report never belongs to initialization.
      void reportCurrentAvailability();
      await developmentRoots.initialize();
      })();
      // The first authenticated connection can arrive before cold admission settles.
      runtimeRefresh = initialization;
      params.reloadController.setRuntimeInitialization(initialization, recoverFailedAccountCensus);
      return initialization;
    },
    async prepareMcpEventSources(prepareCatalog) {
      // Catalog hydration notifies the declaration subscriber synchronously.
      // Its queued refresh owns when the new declarations can be read.
      await prepareCatalog();
      await runtimeRefresh;
    },
    async recoverAccountCensusAfterConnect() {
      // Never joins a demand's read: that one may have begun on the lost connection.
      await readFailedAccountCensusAgain();
    },
    async recoverDaemonDatabaseAllocations() {
      await refreshRuntime(readUnallocatedDatabasePluginIds, 'daemonDatabaseAllocation')
        .catch(error => logger.warn('[PLUGIN RUNTIME] Daemon database allocation recovery failed', projectPluginFailureText(error)));
    },
    reportCurrentAvailability,
    /**
     * The Machine role set changed: republish only the plugins whose role admission changed,
     * through the same admission refresh an Account enablement change uses (no restart).
     */
    async refreshMachineRoleAdmission() {
      const contributes = params.reloadController.getState().activeRegistry?.contributes;
      const current = contributes?.pluginEnablementById;
      if (!current) return;
      const next = applyMachineRoleAdmission({ pluginEnablementById: current, machineRoles: contributes.machineRoles ?? [] });
      const changedPluginIds = Object.keys(next).filter(pluginId => !arePluginEnablementsEqual(current[pluginId], next[pluginId]));
      if (changedPluginIds.length > 0) await refreshRuntime(() => changedPluginIds);
    },
    readCatalog: async () => await readCurrentDaemonPluginCatalog({
      happyHomeDir: params.happyHomeDir,
      reloadController: params.reloadController,
    }),
    hardRevokeRunningSessionsForGenerationIntegrityFailure:
      stateStore.hardRevokeRunningSessionsForGenerationIntegrityFailure,
  });
}
