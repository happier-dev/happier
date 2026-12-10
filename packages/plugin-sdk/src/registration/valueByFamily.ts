import type { PluginServiceLaunchEnvironmentRuntimeV1 } from '../serviceLaunchEnvironments.js';
import type { ActionHandler } from '../actions/service.js';
import type { PluginCaptureSourceRuntime } from '../captureSources.js';
import type { PluginDatabaseEngineRuntimeV1 } from '../databaseEngines.js';
import type { PluginSecretSourceRuntimeV1 } from '../secretSources.js';
import type { PluginProjectNativeAdapterRuntimeV1 } from '../projectNativeAdapters.js';
import type { DeploymentTargetDatabaseRuntimeV1 } from '../deploymentTargets.js';
import type { PluginDragSourceRuntime, PluginDropTargetRuntime } from '../entityDragDrop.js';
import type { PluginWorkItemsRuntime } from '../workItems.js';
import type {
    AgentExternalSessionObservationContribution,
    AgentExternalSessionsContribution,
    HookHandler,
    PluginEventHandler,
    PluginMcpDiscoveryHandler,
    PluginMcpServerRuntime,
    PluginNotificationSender,
    PluginRequestInterceptor,
    BackendRuntime,
    ComposerAttachmentRuntime,
    ComposerReferenceRuntime,
    HostingProviderRuntime,
} from '../activation.js';
import type {
    AgentCliAuthContributionV1,
    AgentAccountSettingsContributionV1,
    AgentCliSessionCommandDeclarationV1,
    AgentConnectedAccountLaunchContributionV1,
    AgentExperimentalVendorResumeSupportContributionV1,
    AgentPreflightSessionControlsContributionV1,
    AgentTerminalPromptSubmitVerificationPolicyV1,
    AgentTerminalSurface,
    AgentProviderBindingAdapter,
    AgentDaemonSpawnHooks,
    AgentProviderCliAttachDeclarationV1,
    AgentRuntimeFactory,
    AgentSessionStartupContributionV1,
    AgentSessionRunnerFactoryLocatorV1,
} from '../agentRuntime/index.js';
import type { BackgroundServiceRunner } from '../backgroundServices.js';
import type { AgentExternalSessionHooksContribution } from '../externalSessionHooks.js';
import type { PluginDynamicResourceRuntime } from '../services/resources.js';
import type { PluginConnectedAccountRuntime } from '../services/index.js';
import type { ConnectedAccountPortableRuntime } from '../connectedAccounts.js';
import type { AgentExternalSessionTakeoverContribution } from '../sessions/externalSessionTakeover.js';
import type {
    ManagedProviderRuntime,
    ProviderBatchHandler,
    ProviderCatalogParser,
    ProviderUsageParser,
    ProviderRequestCostParser,
} from '../managed-services/contract.js';
import type { VoiceProvidersRegistrationApi } from '../voice/projections.js';

/**
 * A committed Action registration has no independently callable realm. The
 * target-owning dispatcher first proves daemon versus client currentness, then
 * adapts this opaque capture to the corresponding public ActionHandler.
 */
type CapturedActionHandler = (input: never, context: never) => ReturnType<ActionHandler>;

/**
 * Canonical value map for every manifest-backed runtime registration family.
 * Host registration and the public testing projection both derive from this
 * owner; adding a second hand-maintained family map is a correctness bug.
 */
export interface PluginRegistrationValueByFamily {
    workItems: PluginWorkItemsRuntime;
    dragSources: PluginDragSourceRuntime;
    dropTargets: PluginDropTargetRuntime;
    captureSources: PluginCaptureSourceRuntime;
    secretSources: PluginSecretSourceRuntimeV1;
    databaseEngines: PluginDatabaseEngineRuntimeV1;
    serviceLaunchEnvironments: PluginServiceLaunchEnvironmentRuntimeV1;
    projectNativeAdapters: PluginProjectNativeAdapterRuntimeV1;
    deploymentTargets: DeploymentTargetDatabaseRuntimeV1;
    devicePools: unknown;
    actions: CapturedActionHandler;
    agents: Readonly<{
        factory?: AgentRuntimeFactory;
        providerBinding?: AgentProviderBindingAdapter;
        sessionRunnerFactory?: AgentSessionRunnerFactoryLocatorV1;
        daemonSpawnHooks?: AgentDaemonSpawnHooks;
        providerCliAttach?: AgentProviderCliAttachDeclarationV1;
        cliSessionCommand?: AgentCliSessionCommandDeclarationV1;
        cliAuth?: AgentCliAuthContributionV1;
        connectedAccountLaunch?: AgentConnectedAccountLaunchContributionV1;
        accountSettings?: AgentAccountSettingsContributionV1;
        preflightSessionControls?: AgentPreflightSessionControlsContributionV1;
        terminalPromptSubmitVerification?: AgentTerminalPromptSubmitVerificationPolicyV1;
        terminal?: AgentTerminalSurface;
        sessionStartup?: AgentSessionStartupContributionV1;
        vendorResumeSupport?: AgentExperimentalVendorResumeSupportContributionV1;
        externalSessions?: AgentExternalSessionsContribution;
        externalSessionHooks?: AgentExternalSessionHooksContribution;
        externalSessionObservation?: AgentExternalSessionObservationContribution;
        externalSessionTakeover?: AgentExternalSessionTakeoverContribution;
    }>;
    hooks: HookHandler;
    events: PluginEventHandler;
    notificationChannels: PluginNotificationSender;
    connectedAccountDescriptors: PluginConnectedAccountRuntime;
    /**
     * The Provider family registers separately-declared fields for one Provider
     * id: its managed runtime, and the catalog wire formats it contributes.
     */
    providers: Readonly<{
        managedRuntime?: ManagedProviderRuntime;
        catalogParsers?: Readonly<Record<string, ProviderCatalogParser>>;
        usageParsers?: Readonly<Record<string, ProviderUsageParser>>;
        requestCostParser?: ProviderRequestCostParser;
        batch?: ProviderBatchHandler;
    }>;
    scmHostingProviders: HostingProviderRuntime;
    scmBackends: BackendRuntime;
    'mcp.servers': PluginMcpServerRuntime;
    'mcp.discoverySources': PluginMcpDiscoveryHandler;
    requestInterceptors: PluginRequestInterceptor;
    voiceProviders: Parameters<VoiceProvidersRegistrationApi['register']>[1];
    backgroundServices: BackgroundServiceRunner;
    /**
     * The dynamic arm of the discriminated `resources` contribution family
     * (§3.6.1). Packaged resources are package bytes and deliberately have no
     * entry here: only a family carrying a real runtime callback needs exact
     * registration (§8.1).
     */
    resources: PluginDynamicResourceRuntime;
    composerReferences: ComposerReferenceRuntime;
    composerAttachments: ComposerAttachmentRuntime;
}

export type PluginAgentRuntimeRegistration = PluginRegistrationValueByFamily['agents'];

export type PluginRegistrationFamily = keyof PluginRegistrationValueByFamily;

type PluginRuntimeRegistrationFor<TFamily extends PluginRegistrationFamily, TRealm extends 'daemon' | 'account'> = Readonly<{
    family: TFamily;
    localId: string;
    value: TFamily extends 'connectedAccountDescriptors'
        ? TRealm extends 'account' ? ConnectedAccountPortableRuntime : PluginRegistrationValueByFamily[TFamily]
        : PluginRegistrationValueByFamily[TFamily];
}>;

export type PluginRuntimeRegistration<TRealm extends 'daemon' | 'account' = 'daemon'> = {
    [TFamily in PluginRegistrationFamily]: PluginRuntimeRegistrationFor<TFamily, TRealm>;
}[PluginRegistrationFamily];
