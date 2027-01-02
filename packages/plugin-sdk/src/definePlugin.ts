import type { PluginCrewContributionV1 } from '@happier-dev/protocol/plugins/contributions/crews';
import { preparePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionContractV1';
import { CONNECTED_ACCOUNT_CONNECTION_TEST_CAPABILITY } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { EXTERNAL_SESSION_HOOKS_CATALOG_METADATA_KEY } from '@happier-dev/protocol/sessions/external/hookManagementV1';
import type { ProtocolCollectionContractRefV1 } from './protocol/collectionContractRef.js';
import { declaresCloudRuntimeBesideAcp } from '@happier-dev/protocol/plugins/contributions/agentCloudRuntimeDeclaration';
import type { PluginDatabaseEngineDefinitionV1 } from './databaseEngines.js';
import type { PluginEventAutomationDeclarationV1 } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import type { PluginServiceLaunchEnvironmentDefinitionV1 } from './serviceLaunchEnvironments.js';
import { COMPOSER_ATTACHMENT_RUNTIME_REGISTRATION_FIELDS_V1 } from '@happier-dev/protocol/plugins/contributions/composer-attachments';
import { declaresHostSynthesizedAgentResumeOnlyExternalSources, findAgentResumeOnlyExternalSourceContractIssue } from '@happier-dev/protocol/plugins/contributions/agent-resume-only-sources';
import { isNormalizedPluginJsonSchema, isOwnedProtocolComposableSchema, normalizePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import {
    normalizeDaemonDatabaseDefinition as normalizeSharedDaemonDatabaseDefinition,
    normalizePluginAccountCollectionMigrationRuntimeProjection as normalizeSharedAccountCollectionMigrationRuntimeProjection,
    normalizePluginDaemonDatabaseRuntimeProjection as normalizeSharedDaemonDatabaseRuntimeProjection,
    readAccountCollectionDefinitions,
    readDaemonDatabaseDefinitions,
} from '@happier-dev/cli-common/plugins/registration/authoringProjections';
import type { PluginDefaultPlacement } from './ui/publicContract.js';

import type { ActionContract, ActionHandler, PluginAccountActionHandler } from './actions/contracts.js';
import {
    attachPluginActionApprovalPreparer,
    attachPluginActionInputParser,
    attachPluginActionResultParser,
} from '@happier-dev/cli-common/plugins/registration/actionInputParser';
import type {
    HookHandler,
    PluginEventHandler,
    PluginMcpDiscoveryHandler,
    PluginMcpServerRuntime,
    PluginNotificationSender,
    PluginRequestInterceptor,
    BackendRuntime,
    HostingProviderRuntime,
    PluginActivationModule,
    PluginApi,
    PluginAccountApi,
    PluginCleanup,
    ComposerAttachmentRuntime,
    ComposerReferenceRuntime,
} from './activation.js';
import type { PluginDynamicResourceContributionV2, PluginDynamicResourceRuntime } from './services/resources.js';
import type { PluginUiSchema } from './ui/publicContract.js';
import type { ProtocolComposerRefV1 } from './protocol/composerRef.js';
import type {
    DaemonDatabaseIncumbentQueryFixture,
    DaemonDatabaseMigration,
    DaemonDatabaseRetentionCallback,
} from './storage/database.js';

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
} from './agentRuntime/index.js';
import type { AgentContribution } from './agents.js';
import type { BackgroundServiceDefinition } from './backgroundServices.js';
import type { PluginCaptureSourceRuntime, PluginCaptureSourceDeclaration } from './captureSources.js';
import type { PluginSecretSourceDefinitionV1 } from './secretSources.js';
import type { PluginProjectNativeAdapterDefinitionV1 } from './projectNativeAdapters.js';
import type { MachineProvisionerAuthorDefinitionV1 } from './machineProvisioners.js';
import type { AccessProviderAuthorDefinitionV1 } from './accessProviders.js';
import type { MachineRecipeV1, MachineSetupPresetContributionV1 } from './machineSetup.js';
import type { EventContribution } from './events.js';
import type { HookContribution } from './hooks.js';
import type {
    JsonValue,
    PluginContributionLocalId,
    PluginJsonSchema,
} from './identity.js';
import type { ActionContribution as PublicActionContribution } from './actions/service.js';
import type { InputPredicate } from './actions/inputHints.js';
import type {
    ManagedProviderRuntime,
    ProviderBatchHandler,
    ProviderCatalogParser,
    ProviderRequestCostParser,
    ProviderUsageParser,
} from './managed-services/contract.js';
import type { ProviderContribution } from './providers/projections.js';
import type {
    McpDiscoverySourceContribution,
    McpServerContribution,
} from './mcp/projections.js';
import type { PromptAssetContribution } from './resources.js';
import type {
    ConnectedAccountRuntime,
    ConnectedAccountPortableRuntime,
    PluginConnectedAccountDescriptorContributionV2,
} from './connectedAccounts.js';
import type {
    PluginAccountCollectionDeclaration,
    PluginAccountCollectionDefinition,
    PluginAccountCollectionMigration,
} from './collections.js';
import {
    readProtocolComposableSchema,
    type ProtocolComposableSchema,
    type ProtocolSchemaInput,
    type ProtocolSchemaOutput,
} from './protocol/protocolFacade.js';
import type {
    ContributionAuthorTargets,
    ContributionPointAuthorDefinition,
    DefinedContributionPointProtocolMap,
    DefinedContributionPoints,
} from './targetedContributionAuthoring.js';
import { isOwnedContributionPointDefinition, projectDefinedTargetedContributionPoints } from './targetedContributionAuthoring.js';
import type { AgentExternalSessionsContribution } from './externalSessions.js';
import type { AgentExternalSessionHooksContribution } from './externalSessionHooks.js';
import type { AgentExternalSessionObservationContribution } from './externalSessionObservation.js';
import type { AgentExternalSessionTakeoverContribution } from './sessions/externalSessionTakeover.js';
import type { VoiceProviderContribution, VoiceProvidersRegistrationApi } from './voice/projections.js';
import {
    type PluginManifest,
    type PluginLocalizedStringV2,
    type PluginLanguageServerContributionV1,
    type PluginSkillContributionV1,
    type PluginBotTemplateContributionV1,
} from './manifest.js';
import {
    projectUiSurfaceDefinitions,
    type UiAuthoringInput,
} from './ui/surface.js';
import type { ComposerOperationV1 } from './ui/hostApi.js';
import type { PluginUiIconTokenV1 } from './ui/publicContract.js';
import type { ReadonlyAuthorDeclaration } from './authorDeclaration.js';

/**
 * One author entry in the discriminated `resources` family. A packaged entry is
 * a pure descriptor; a dynamic entry additionally binds its runtime producer.
 */
export type PluginResourceDefinition =
    | Readonly<{
        source?: 'packaged';
        kind: 'prompt' | 'skill' | 'template' | 'asset' | 'config';
        path: string;
        digest?: string;
        contentType: string;
        metadata?: Readonly<Record<string, JsonValue>>;
    }>
    | Readonly<{
        source: 'dynamic';
        kind: 'prompt' | 'skill' | 'template' | 'asset' | 'config';
        contentType: string;
        scope: 'global' | 'session' | 'surface';
        valueContract?: PluginDynamicResourceContributionV2['valueContract'];
        execution?: Exclude<PluginActionExecutionV2, { target: 'client' }>;
        optionsAction?: string;
        sessionInbox?: import('./resources/sessionInbox.js').PluginSessionInboxResourceBindingV1;
        hostAccess?: readonly string[];
        maxBytes?: number;
        metadata?: Readonly<Record<string, JsonValue>>;
        runtime: PluginDynamicResourceRuntime;
    }>;

type DistributiveOmit<T, TKey extends PropertyKey> = T extends unknown
    ? Omit<T, TKey>
    : never;

type PluginManifestContributes = NonNullable<PluginManifest['contributes']>;
export type PluginCaptureSourceDefinition = Readonly<{
    declaration: PluginCaptureSourceDeclaration;
    runtime: PluginCaptureSourceRuntime;
}>;
type ContributionRow<TFamily extends keyof PluginManifestContributes> =
    NonNullable<PluginManifestContributes[TFamily]> extends readonly (infer TRow)[] ? TRow : never;

type PluginActionSchema = PluginJsonSchema | ProtocolComposableSchema<unknown, JsonValue>;
type PluginActionInputHints = NonNullable<PublicActionContribution['inputHints']>;
type PluginActionAvailability = NonNullable<PublicActionContribution['availability']>;
/** Const author data stays readonly; the canonical contribution owns its field grammar. */
export type PluginActionAuthorConfirmation = Readonly<Omit<NonNullable<PublicActionContribution['confirmation']>, 'inputFields'> & {
    inputFields?: readonly Readonly<NonNullable<NonNullable<PublicActionContribution['confirmation']>['inputFields']>[number]>[];
}>;

/**
 * SDK-owned spelling of the parser-owned Action placement vocabulary. Keeping
 * the finite author contract here prevents `definePlugin` declarations from
 * acquiring the daemon Protocol root as a type dependency.
 */
export type PluginActionPlacement =
    | 'primary'
    | 'secondary'
    | 'rowAction'
    | 'contextMenu'
    | 'commandPalette'
    | 'toolbar'
    | 'detailsPanel'
    | 'composer.primary'
    | 'composer.more'
    | 'composer.slash'
    | 'message.menu';

/**
 * The one public Action execution declaration. The manifest parser requires it;
 * `definePlugin` projects `{ target: 'daemon' }` for an authored Action that
 * supplies a root `run` handler and omits it, so only client Actions spell it.
 */
export type PluginActionExecutionV2 =
    | Readonly<{ target: 'daemon' }>
    | Readonly<{
        target: 'account';
        account: Readonly<{ artifactId: string; exportName: string }>;
        /** Retain ordinary UI authoring on an invoking UI host; headless hosts remain portable. */
        invokingUi?: true;
        /** Uses native HTTP in the App, or the selected Account receiver when invoked in a browser. */
        requiresNativeHttp?: true;
        /** Account Action inputs requiring the Agent’s invoking App for authoring. */
        agentInvokingUi?: Readonly<{
            when: InputPredicate;
            preparation?: Readonly<{
                point: Readonly<{ pointId: string; protocol: Readonly<{ id: string; version: number }> }>;
                role: string;
            }>;
        }>;
        /**
         * This plugin's Machine work that reads its Account data. On a computer without the person's encryption
         * key, their App runs this Action first and sends what it names inside the sealed request.
         */
        requestDataFor?: Readonly<{
            actions?: readonly string[];
            resources?: readonly string[];
            serviceLaunchEnvironments?: readonly string[];
        }>;
    }>
    | Readonly<{
        target: 'client';
        client: Readonly<{
            artifactId: string;
            exportName: string;
        }>;
        platforms: readonly ('web' | 'ios' | 'android')[];
    }>;

/** Host-owned tracked-operation behavior requested by one daemon Action. */
export type ActionOperationDeclarationV1 = Readonly<{
    version: 1;
    visibility: 'activity';
    progress: 'indeterminate' | 'reported';
    presentation: Readonly<{
        onStart: 'current' | 'detail' | 'activity';
    }>;
}>;

export type ActionConfirmationWhen = InputPredicate | Readonly<{
    presentUserUi: boolean | InputPredicate;
    cli?: boolean | InputPredicate;
    default?: InputPredicate;
}>;

/**
 * SDK-owned author projection of one Action declaration. Protocol remains the
 * parser and runtime manifest owner; this structural spelling keeps ordinary
 * `definePlugin` declarations independent of the daemon-only Action service.
 */
type ActionContribution = Readonly<{
    id: string;
    title: PluginLocalizedStringV2;
    personOnly?: true;
    confirmVerb?: PluginLocalizedStringV2;
    irreversible?: true;
    description?: PluginLocalizedStringV2;
    icon?: string;
    scopes: readonly (
        | 'global'
        | 'settings'
        | 'agent'
        | 'session'
        | 'message'
        | 'transcript'
        | 'executionRun'
        | 'toolResult'
        | 'workspace'
        | 'machine'
    )[];
    surfaces: readonly ('cli' | 'mcp' | 'agent' | 'ui' | 'plugin' | 'voice')[];
    approvalScope?: PublicActionContribution['approvalScope'];
    approvalInputCustody?: PublicActionContribution['approvalInputCustody'];
    secretInputPaths?: Readonly<NonNullable<PublicActionContribution['secretInputPaths']>>;
    execution: PluginActionExecutionV2;
    operation?: ActionOperationDeclarationV1;
    placementBindings?: readonly PluginActionPlacement[];
    slash?: Readonly<{ tokens: readonly string[] }>;
    tool?: ReadonlyAuthorDeclaration<NonNullable<PublicActionContribution['tool']>>;
    cli?: ReadonlyAuthorDeclaration<NonNullable<PublicActionContribution['cli']>>;
    toolExposure?: NonNullable<PublicActionContribution['toolExposure']>;
    inputSchema?: PluginJsonSchema;
    inputHints?: PluginActionInputHints;
    connectedAccountPurposeBindings?: readonly Readonly<NonNullable<PublicActionContribution['connectedAccountPurposeBindings']>[number]>[];
    resultSchema?: PluginJsonSchema;
    widgetMetric?: ReadonlyAuthorDeclaration<NonNullable<PublicActionContribution['widgetMetric']>>;
    workflowReading?: ReadonlyAuthorDeclaration<NonNullable<PublicActionContribution['workflowReading']>>;
    availability?: PluginActionAvailability;
    hostAccess?: readonly string[];
    priority?: number;
    dangerLevel: 'safe' | 'writesLocal' | 'writesRemote' | 'externalSideEffect' | 'destructive';
    /** Only matching normalized operands are admitted to a Resource's read-only Action seam. */
    readOnly?: boolean | InputPredicate;
    changesAccount?: boolean | InputPredicate;
    readsAccountContent?: boolean | InputPredicate;
    returnsContent?: PublicActionContribution['returnsContent'];
    /** Conditional default over normalized input, optionally scoped to present-user UI. */
    confirmationWhen?: ActionConfirmationWhen;
    confirmation?: PluginActionAuthorConfirmation;
}>;

export type PluginActionAuthorDefaults = Readonly<{
    scopes?: readonly (
        | 'global'
        | 'settings'
        | 'agent'
        | 'session'
        | 'message'
        | 'transcript'
        | 'executionRun'
        | 'toolResult'
        | 'workspace'
        | 'machine'
    )[];
    /** Immutable schema-derived surface facts are valid Action author input. */
    surfaces?: readonly ('cli' | 'mcp' | 'agent' | 'ui' | 'plugin' | 'voice')[];
    placementBindings?: readonly PluginActionPlacement[];
    dangerLevel?: 'safe' | 'writesLocal' | 'writesRemote' | 'externalSideEffect' | 'destructive';
}>;
/**
 * The manifest declaration for one authored Action. A daemon Action is selected
 * by its root `run` handler (an explicit `execution: { target: 'daemon' }` is
 * accepted and redundant); a client Action names its exact client artifact.
 */
export type PluginActionDeclaration = Readonly<{
    title: PluginLocalizedStringV2;
    /** Records why a UI Action's declared surfaces omit agent access. */
    personOnly?: true;
    confirmVerb?: PluginLocalizedStringV2;
    irreversible?: true;
    approvalScope?: PublicActionContribution['approvalScope'];
    approvalInputCustody?: PublicActionContribution['approvalInputCustody'];
    secretInputPaths?: Readonly<NonNullable<PublicActionContribution['secretInputPaths']>>;
    description?: PluginLocalizedStringV2;
    icon?: string;
    slash?: Readonly<{ tokens: readonly string[] }>;
    tool?: ReadonlyAuthorDeclaration<NonNullable<PublicActionContribution['tool']>>;
    cli?: ReadonlyAuthorDeclaration<NonNullable<PublicActionContribution['cli']>>;
    toolExposure?: NonNullable<PublicActionContribution['toolExposure']>;
    inputSchema?: PluginJsonSchema | ProtocolComposableSchema<unknown, JsonValue>;
    inputHints?: NonNullable<PublicActionContribution['inputHints']>;
    sessionTarget?: NonNullable<PublicActionContribution['sessionTarget']>;
    connectedAccountPurposeBindings?: readonly Readonly<NonNullable<PublicActionContribution['connectedAccountPurposeBindings']>[number]>[];
    resultSchema?: PluginJsonSchema | ProtocolComposableSchema<unknown, JsonValue>;
    widgetMetric?: ReadonlyAuthorDeclaration<NonNullable<PublicActionContribution['widgetMetric']>>;
    workflowReading?: ReadonlyAuthorDeclaration<NonNullable<PublicActionContribution['workflowReading']>>;
    availability?: NonNullable<PublicActionContribution['availability']>;
    hostAccess?: readonly string[];
    priority?: number;
    readOnly?: boolean | InputPredicate;
    /** Declare it when the Action shares, gives access, saves a schedule, sign-in or connection, or changes another
     * thing that belongs to the Account it runs as. In a shared Session it then runs only when the Session owner asks. */
    changesAccount?: boolean | InputPredicate;
    /** Declare it when the Action answers with what the Account keeps outside the Session's Project: its drafts, or a list
     * of everything at a connected service. In a shared Session it then runs only when the Session owner asks. */
    readsAccountContent?: boolean | InputPredicate;
    /** What this Action hands back from a computer: files, clipboard, downloads or screen.
     * It doesn't say whether the result holds encrypted Account content; transcripts and
     * conversation search return `none`. Never use it to decide decryption. */
    returnsContent?: PublicActionContribution['returnsContent'];
    /** Explicit user approval settings take precedence over this conditional default. */
    confirmationWhen?: ActionConfirmationWhen;
    confirmation?: PluginActionAuthorConfirmation;
} & PluginActionAuthorDefaults> & (
    | Readonly<{
        execution?: Extract<PluginActionExecutionV2, Readonly<{ target: 'daemon' }>>;
        operation?: ActionOperationDeclarationV1;
    }>
    | Readonly<{
        execution: Extract<PluginActionExecutionV2, Readonly<{ target: 'account' }>>;
        operation?: never;
    }>
    | Readonly<{
        execution: Extract<PluginActionExecutionV2, Readonly<{ target: 'client' }>>;
        operation?: never;
    }>
);

export type ProtocolActionSchemaInput<TSchema> = TSchema extends ProtocolComposableSchema<unknown, unknown>
    ? ProtocolSchemaInput<TSchema> extends JsonValue ? ProtocolSchemaInput<TSchema> : JsonValue
    : JsonValue;
export type ProtocolActionSchemaOutput<TSchema> = TSchema extends ProtocolComposableSchema<unknown, unknown>
    ? ProtocolSchemaOutput<TSchema> extends JsonValue ? ProtocolSchemaOutput<TSchema> : JsonValue | void
    : JsonValue | void;

export type PluginActionRuntimeDeclaration<TDefinition extends PluginActionDeclaration> =
    TDefinition extends Readonly<{ execution: Readonly<{ target: 'account' }> }>
    ? Readonly<{
        execution: Extract<PluginActionExecutionV2, Readonly<{ target: 'account' }>>;
        run?: PluginAccountActionHandler<
            ProtocolActionSchemaInput<TDefinition extends { inputSchema: infer TSchema } ? TSchema : undefined>,
            ProtocolActionSchemaOutput<TDefinition extends { resultSchema: infer TSchema } ? TSchema : undefined>
        >;
        observeRead?: import('./actions/contracts.js').PluginActionReadObserver<
            ProtocolActionSchemaInput<TDefinition extends { inputSchema: infer TSchema } ? TSchema : undefined>,
            import('./actions/contracts.js').PluginAccountActionContext
        >;
    }>
    : TDefinition extends Readonly<{ execution: Readonly<{ target: 'client' }> }>
    ? Readonly<{ execution: Extract<PluginActionExecutionV2, Readonly<{ target: 'client' }>>; run?: never; observeRead?: never }>
    : Readonly<{
        execution?: Extract<PluginActionExecutionV2, Readonly<{ target: 'daemon' }>>;
        run: ActionHandler<
            ProtocolActionSchemaInput<TDefinition extends { inputSchema: infer TSchema } ? TSchema : undefined>,
            ProtocolActionSchemaOutput<TDefinition extends { resultSchema: infer TSchema } ? TSchema : undefined>
        >;
        observeRead?: import('./actions/contracts.js').PluginActionReadObserver<
            ProtocolActionSchemaInput<TDefinition extends { inputSchema: infer TSchema } ? TSchema : undefined>
        >;
        /** Resolve the private dispatch operands and owner-visible facts before asking. */
        prepareApproval?: (
            input: ProtocolActionSchemaInput<TDefinition extends { inputSchema: infer TSchema } ? TSchema : undefined>,
            context: import('./invocation.js').PluginInvocationContext,
        ) => PluginActionApprovalPreparation | Promise<PluginActionApprovalPreparation>;
    }>;

type PluginActionApprovalPreparation = NonNullable<
    import('@happier-dev/protocol/approvals/targetActionApprovalRequestV1').TargetActionApprovalRequestV1['approvalPreparation']
>;

type ValidatedPluginActionDefinition<TDefinition extends PluginActionDeclaration> = Readonly<
    TDefinition & PluginActionRuntimeDeclaration<TDefinition>
>;

/** Account handlers may be root-authored or registered by a separate portable artifact. */
export type PluginActionDefinition<
    TDefinition extends PluginActionDeclaration = PluginActionDeclaration,
> = ValidatedPluginActionDefinition<TDefinition>;
type ValidatedPluginActionDefinitions<
    TDefinitions extends Readonly<Record<string, PluginActionDeclaration>>,
> = Readonly<{
    [TLocalId in keyof TDefinitions]: ValidatedPluginActionDefinition<TDefinitions[TLocalId]>;
}>;
export type PluginCustomAgentDeclaration = DistributiveOmit<
    Extract<AgentContribution, { runtime: { kind: 'custom' } }>,
    'id' | 'accountSettings'
>;
export type PluginHostOwnedAgentDeclaration = DistributiveOmit<
    Exclude<AgentContribution, { runtime: { kind: 'custom' } }>,
    'id'
>;

export type PluginAgentDefinition = Readonly<{
    terminal?: AgentTerminalSurface;
    externalSessions?: AgentExternalSessionsContribution;
    externalSessionHooks?: AgentExternalSessionHooksContribution;
    externalSessionObservation?: AgentExternalSessionObservationContribution;
    externalSessionTakeover?: AgentExternalSessionTakeoverContribution;
}> & (
    | Readonly<{
        declaration: PluginCustomAgentDeclaration;
        factory: AgentRuntimeFactory;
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
        sessionStartup?: AgentSessionStartupContributionV1;
        vendorResumeSupport?: AgentExperimentalVendorResumeSupportContributionV1;
    }>
    | Readonly<{
        cliAuth?: AgentCliAuthContributionV1;
        connectedAccountLaunch?: AgentConnectedAccountLaunchContributionV1;
    }> & (Readonly<{
        declaration: PluginHostOwnedAgentDeclaration & { runtime: { kind: 'acp'; cloud: true } };
        factory: AgentRuntimeFactory;
        providerBinding?: AgentProviderBindingAdapter;
        sessionRunnerFactory: AgentSessionRunnerFactoryLocatorV1;
    }> | Readonly<{
        declaration: PluginHostOwnedAgentDeclaration;
        factory?: never;
        providerBinding?: never;
        sessionRunnerFactory?: never;
    }>) & Readonly<{
        daemonSpawnHooks?: never;
        providerCliAttach?: never;
        cliSessionCommand?: never;
        accountSettings?: never;
        preflightSessionControls?: never;
        terminalPromptSubmitVerification?: never;
        sessionStartup?: never;
        vendorResumeSupport?: never;
    }>
);

export type PluginPromptAssetDefinition = Omit<PromptAssetContribution, 'id'>;

export type PluginHookDefinition = Readonly<{
    declaration: Omit<HookContribution, 'id'>;
    handler: HookHandler;
}>;

type PluginEventDeclaration = DistributiveOmit<EventContribution, 'id'>;
export type PluginEventDefinition =
    | Readonly<{
        declaration: Extract<PluginEventDeclaration, { kind: 'event' }>;
    }>
    | Readonly<{
        declaration: Extract<PluginEventDeclaration, { kind: 'subscription' }>;
        handler: PluginEventHandler;
    }>;

type PluginMcpServerDeclaration = DistributiveOmit<McpServerContribution, 'id'>;
export type PluginMcpServerDefinition =
    | Readonly<{
        declaration: Extract<PluginMcpServerDeclaration, { kind: 'static' }>;
    }>
    | Readonly<{
        declaration: Extract<PluginMcpServerDeclaration, { kind: 'dynamic' }>;
        runtime: PluginMcpServerRuntime;
    }>;

export type PluginMcpDiscoverySourceDefinition = Readonly<{
    declaration: Omit<McpDiscoverySourceContribution, 'id'>;
    discover: PluginMcpDiscoveryHandler;
}>;

export type PluginMcpDefinition = Readonly<{
    servers?: Readonly<Record<PluginContributionLocalId, PluginMcpServerDefinition>>;
    discoverySources?: Readonly<Record<PluginContributionLocalId, PluginMcpDiscoverySourceDefinition>>;
}>;

type RuntimeContributionDefinition<
    TFamily extends keyof PluginManifestContributes,
    TRuntime,
    TRuntimeField extends string = 'runtime',
    TDeclaration = DistributiveOmit<ContributionRow<TFamily>, 'id'>,
> = Readonly<{
    declaration: TDeclaration;
}> & Readonly<Record<TRuntimeField, TRuntime>>;

type PluginProviderDeclaration = DistributiveOmit<ProviderContribution, 'id'>;
type PluginManagedProviderDeclaration = Readonly<
    Omit<PluginProviderDeclaration, 'managedRuntime'>
    & {
        managedRuntime: NonNullable<PluginProviderDeclaration['managedRuntime']>;
    }
>;
/**
 * Implementations of the catalog wire formats this Provider declares but the
 * host does not bundle, keyed by the `parser` id a declared catalog probe names.
 */
type PluginProviderCatalogParsers = Readonly<Record<string, ProviderCatalogParser>>;
type PluginDescriptorOnlyProviderDefinition = Readonly<{
    declaration: Omit<PluginProviderDeclaration, 'managedRuntime'> & Readonly<{
        managedRuntime?: never;
    }>;
    runtime?: never;
    catalogParsers?: PluginProviderCatalogParsers;
    usageParsers?: Readonly<Record<string, ProviderUsageParser>>;
    requestCostParser?: ProviderRequestCostParser;
    batch?: ProviderBatchHandler;
}>;
export type PluginProviderDefinition = RuntimeContributionDefinition<
    'providers',
    ManagedProviderRuntime,
    'runtime',
    PluginManagedProviderDeclaration
> & Readonly<{ catalogParsers?: PluginProviderCatalogParsers; usageParsers?: Readonly<Record<string, ProviderUsageParser>>; requestCostParser?: ProviderRequestCostParser }>;
type PluginProviderAuthorDefinition =
    | PluginProviderDefinition
    | PluginDescriptorOnlyProviderDefinition;

export type PluginNotificationChannelDefinition = RuntimeContributionDefinition<
    'notificationChannels',
    PluginNotificationSender,
    'sender'
>;
export type PluginScmHostingProviderDefinition = RuntimeContributionDefinition<
    'scmHostingProviders',
    HostingProviderRuntime
>;
export type PluginScmBackendDefinition = RuntimeContributionDefinition<
    'scmBackends',
    BackendRuntime
>;
export type { ReadonlyAuthorDeclaration };
export type PluginConnectedAccountDefinition = RuntimeContributionDefinition<
    'connectedAccountDescriptors',
    ConnectedAccountRuntime,
    'runtime',
    ReadonlyAuthorDeclaration<DistributiveOmit<PluginConnectedAccountDescriptorContributionV2, 'id'>>
> & Readonly<{
    /** Portable callbacks in the declared authentication.account artifact. */
    accountRuntime?: ConnectedAccountPortableRuntime;
}>;
export type PluginRequestInterceptorDefinition = RuntimeContributionDefinition<
    'requestInterceptors',
    PluginRequestInterceptor,
    'interceptor'
>;
export type PluginComposerReferenceDefinition = Readonly<
    Omit<
        NonNullable<NonNullable<PluginManifest['contributes']>['composerReferences']>[number],
        'id'
    >
    & ComposerReferenceRuntime
>;

/** A normalized renderer-chain declaration accepted by Composer author helpers. */
export type ComposerRendererChainAuthorInput =
    | string
    | Readonly<{
        renderer: string;
        fallbackRenderers?: readonly string[];
    }>;
/** Static attachment display declaration before renderer shorthand projection. */
export type ComposerAttachmentAuthorDisplay =
    | Readonly<{ kind: 'badge' }>
    | Readonly<{
        kind: 'media';
        media: 'image' | 'video';
    }>
    | Readonly<{
        kind: 'surface';
        renderer: ComposerRendererChainAuthorInput;
        sizing: 'compact' | 'content';
    }>;
/** Static attachment preview declaration before renderer shorthand projection. */
export type ComposerAttachmentAuthorPreview =
    | Readonly<{
        kind: 'host';
        presentation: 'image' | 'video';
    }>
    | Readonly<{
        kind: 'surface';
        renderer: ComposerRendererChainAuthorInput;
        presentation: 'auto' | 'popover' | 'dialog';
    }>;

/** Static attachment declaration before value schemas/runtime are attached. */
export type ComposerAttachmentAuthorDeclaration = Readonly<{
    title: PluginLocalizedStringV2;
    description?: PluginLocalizedStringV2;
    icon: PluginUiIconTokenV1;
    cardinality: 'one' | 'many';
    picker?: ComposerRendererChainAuthorInput;
    display?: ComposerAttachmentAuthorDisplay;
    preview?: ComposerAttachmentAuthorPreview;
}>;

export interface PluginComposerAttachmentDefinition<
    TDraft extends JsonValue = JsonValue,
    TPrepared extends JsonValue = TDraft,
> extends ComposerAttachmentAuthorDeclaration {
    readonly value: PluginUiSchema<TDraft> & Readonly<{ jsonSchema: PluginJsonSchema }>;
    readonly preparedValue?: PluginUiSchema<TPrepared> & Readonly<{ jsonSchema: PluginJsonSchema }>;
    readonly runtime?: ComposerAttachmentRuntime<TDraft, TPrepared>;
}

/** Closed control interaction declaration before renderer shorthand projection. */
export type ComposerControlAuthorInteraction =
    | Readonly<{
        kind: 'action';
        action: string | Readonly<{ pluginId: string; localId: string }>;
    }>
    | Readonly<{
        kind: 'attachmentPicker';
        attachment: string;
        presentation: 'popover' | 'dialog';
        layout: 'content' | 'list' | 'split';
    }>
    | Readonly<{
        kind: 'choices';
        selection: 'single' | 'multiple';
        options: readonly Readonly<{
            id: string;
            label: PluginLocalizedStringV2;
            description?: PluginLocalizedStringV2;
            icon?: PluginUiIconTokenV1;
            disabled?: boolean;
            effect:
                | Readonly<{
                    kind: 'action';
                    action: string | Readonly<{ pluginId: string; localId: string }>;
                    input?: JsonValue;
                }>
                | Readonly<{
                    kind: 'composerApply';
                    operations: readonly ComposerOperationV1[];
                }>;
        }>[];
    }>
    | Readonly<{
        kind: 'surface';
        renderer: ComposerRendererChainAuthorInput;
        presentation: 'popover' | 'dialog';
        layout: 'content' | 'list' | 'split';
    }>
    | Readonly<{
        kind: 'destination';
        destination: string | Readonly<{ pluginId: string; localId: string }>;
    }>;
export interface PluginComposerControlDefinition {
    readonly label: PluginLocalizedStringV2;
    readonly icon: PluginUiIconTokenV1;
    readonly scopes?: readonly ProtocolComposerRefV1['kind'][];
    readonly order?: number;
    readonly defaultPlacement?: PluginDefaultPlacement;
    /**
     * Chooses the control’s group when shown in the Composer’s + menu, without changing its row
     * placement. Use add for prompt content, controls for how it runs, listing for organization,
     * or start for alternate starts. Omission uses controls.
     */
    readonly placement?: ComposerControlManifestProjection['placement'];
    readonly labelPolicy?: 'always' | 'auto-hide';
    readonly state?: Readonly<{ resource: string }>;
    readonly interaction: ComposerControlAuthorInteraction;
    readonly compactRenderer?: ComposerRendererChainAuthorInput;
    readonly overflow?: Readonly<{
        label: PluginLocalizedStringV2;
        icon: PluginUiIconTokenV1;
        accessibilityLabel?: PluginLocalizedStringV2;
        presentation?: Readonly<{
            presentation: 'popover' | 'dialog';
            layout?: 'content' | 'list' | 'split';
        }>;
    }>;
}
export type PluginComposerRegionDefinition = Readonly<{
    placement: 'beforeComposer' | 'afterComposer' | 'statusStrip';
    /** Match the statusStrip item's ComposerStatusBadge emphasis (default prominent). */
    emphasis?: 'quiet' | 'prominent';
    renderer: ComposerRendererChainAuthorInput;
    scopes?: readonly ProtocolComposerRefV1['kind'][];
    order?: number;
}>;

/**
 * The Composer is one author namespace. Its individual manifest families are
 * projected together so an author cannot select a retired per-family input
 * spelling or make activation own the static declaration families.
 */
export type PluginComposerDefinition = Readonly<{
    references?: Readonly<Record<
        PluginContributionLocalId,
        PluginComposerReferenceDefinition
    >>;
    attachments?: Readonly<Record<
        PluginContributionLocalId,
        PluginComposerAttachmentDefinition
    >>;
    controls?: Readonly<Record<
        PluginContributionLocalId,
        PluginComposerControlDefinition
    >>;
    regions?: Readonly<Record<
        PluginContributionLocalId,
        PluginComposerRegionDefinition
    >>;
}>;

/**
 * Author-owned executable callbacks for one manifest-declared daemon database.
 * The manifest carries only stable migration and fixture identities; the host
 * receives these callbacks as one validated registration projection before activation.
 */
export type PluginDaemonDatabaseDefinition = Readonly<{
    migrations?: readonly DaemonDatabaseMigration[];
    incumbentQueryFixture: DaemonDatabaseIncumbentQueryFixture;
    onRetention?: DaemonDatabaseRetentionCallback;
    /** Defaults to capture retention. Analytics uses the host's analytics window. */
    retentionClass?: PluginDaemonDatabaseDeclaration['retentionClass'];
    retention?: readonly NonNullable<PluginDaemonDatabaseDeclaration['retention']>[number][];
}>;

/**
 * Static declaration for one daemon-local database. Its callback-bearing
 * counterpart is `PluginDaemonDatabaseDefinition`; this descriptor remains
 * the manifest/candidate identity used to bind those callbacks exactly.
 */
export type PluginDaemonDatabaseDeclaration = NonNullable<
    NonNullable<PluginManifest['contributes']>['daemonDatabases']
>[number];

/**
 * Candidate-local executable half of `contributes.daemonDatabases`. This is
 * deliberately separate from `PluginApi`: databases have no activation-time
 * registration right, and the host validates this map against static manifest
 * identities before candidate preparation can use a callback.
 */
export type PluginDaemonDatabaseRuntimeProjection = Readonly<Record<
    PluginContributionLocalId,
    Readonly<{
        migrations: readonly DaemonDatabaseMigration[];
        incumbentQueryFixture: DaemonDatabaseIncumbentQueryFixture;
        onRetention?: DaemonDatabaseRetentionCallback;
    }>
>>;

/**
 * Candidate-local executable half of `contributes.accountCollections`.
 * `definePlugin` validates this map against parsed static identities before a
 * host can use a callback; it never becomes a PluginApi registration family.
 */
export type PluginAccountCollectionMigrationRuntimeProjection = Readonly<Record<
    PluginContributionLocalId,
    readonly PluginAccountCollectionMigration[]
>>;

type DefinePluginFamilyPolicyValue = typeof DEFINE_PLUGIN_FAMILY_POLICY_V2[
    keyof typeof DEFINE_PLUGIN_FAMILY_POLICY_V2
];
type AuthorKeyForInputShape<TPolicy, TShape extends string> = TPolicy extends Readonly<{
    authorKey: infer TAuthorKey;
    inputShape: TShape;
}> ? TAuthorKey : never;
type DefinePluginDescriptorAuthorKey = Extract<
    AuthorKeyForInputShape<DefinePluginFamilyPolicyValue, 'descriptor'>,
    keyof PluginManifestContributes
>;
// Structured authoring may intentionally group several manifest families under
// one public key. `composer` is such a key, so unlike descriptor-only inputs it
// must not be narrowed to a raw `contributes` property here.
type DefinePluginStructuredAuthorKey = AuthorKeyForInputShape<
    DefinePluginFamilyPolicyValue,
    'structured'
>;
export type PluginVoiceProviderDefinition =
    | Readonly<{
        declaration: Extract<
            VoiceProviderContribution extends infer TDeclaration
                ? TDeclaration extends unknown
                    ? Omit<TDeclaration, 'id'>
                    : never
                : never,
            { kind: 'conversation' }
        >;
        runtime: Extract<Parameters<VoiceProvidersRegistrationApi['register']>[1], { kind: 'conversation' }>;
    }>
    | Readonly<{
        /**
         * Conversation providers execute in their declared client artifact.
         * They still project a manifest row, but have no daemon registration.
         */
        declaration: Extract<
            VoiceProviderContribution extends infer TDeclaration
                ? TDeclaration extends unknown
                    ? Omit<TDeclaration, 'id'>
                    : never
                : never,
            { kind: 'conversation' }
        >;
        runtime?: never;
    }>
    | Readonly<{
        declaration: Extract<
            VoiceProviderContribution extends infer TDeclaration
                ? TDeclaration extends unknown
                    ? Omit<TDeclaration, 'id'>
                    : never
                : never,
            { kind: 'speech' }
        >;
        runtime: Extract<Parameters<VoiceProvidersRegistrationApi['register']>[1], { kind: 'speech' }>;
    }>;

type PluginStructuredContributionDefinitions<
    TActions extends Readonly<Record<string, PluginActionDeclaration>>,
    TAgents extends Readonly<Record<string, PluginAgentDefinition>>,
    TPromptAssets extends Readonly<Record<PluginContributionLocalId, PluginPromptAssetDefinition>>,
> = Readonly<{
    contributes?: never;
    actions?: ValidatedPluginActionDefinitions<TActions>;
    agents?: DefinePluginInput<Readonly<Record<string, never>>, TAgents>['agents'];
    promptAssets?: TPromptAssets;
    backgroundServices?: readonly BackgroundServiceDefinition[];
    captureSources?: Readonly<Record<PluginContributionLocalId, PluginCaptureSourceDefinition>>;
    secretSources?: Readonly<Record<PluginContributionLocalId, PluginSecretSourceDefinitionV1>>;
    databaseEngines?: Readonly<Record<PluginContributionLocalId, PluginDatabaseEngineDefinitionV1>>;
    serviceLaunchEnvironments?: Readonly<Record<PluginContributionLocalId, PluginServiceLaunchEnvironmentDefinitionV1>>;
    projectNativeAdapters?: Readonly<Record<PluginContributionLocalId, PluginProjectNativeAdapterDefinitionV1>>;
    deploymentTargets?: Readonly<Record<PluginContributionLocalId, import('./deploymentTargets.js').DeploymentTargetAuthorDefinitionV1>>;
    hooks?: Readonly<Record<PluginContributionLocalId, PluginHookDefinition>>;
    events?: Readonly<Record<PluginContributionLocalId, PluginEventDefinition>>;
    mcp?: PluginMcpDefinition;
    ui?: UiAuthoringInput;
    providers?: Readonly<Record<PluginContributionLocalId, PluginProviderAuthorDefinition>>;
    voiceProviders?: Readonly<Record<PluginContributionLocalId, PluginVoiceProviderDefinition>>;
    notificationChannels?: Readonly<Record<PluginContributionLocalId, PluginNotificationChannelDefinition>>;
    scmHostingProviders?: Readonly<Record<PluginContributionLocalId, PluginScmHostingProviderDefinition>>;
    scmBackends?: Readonly<Record<PluginContributionLocalId, PluginScmBackendDefinition>>;
    connectedAccountDescriptors?: Readonly<Record<PluginContributionLocalId, PluginConnectedAccountDefinition>>;
    requestInterceptors?: Readonly<Record<PluginContributionLocalId, PluginRequestInterceptorDefinition>>;
    composer?: PluginComposerDefinition;
}>;

type PluginStructuredContributionAuthorKey = Exclude<
    keyof PluginStructuredContributionDefinitions<never, never, never>,
    'contributes'
>;
type MissingPluginStructuredContributionType = Exclude<
    DefinePluginStructuredAuthorKey,
    PluginStructuredContributionAuthorKey
>;
type ExtraPluginStructuredContributionType = Exclude<
    PluginStructuredContributionAuthorKey,
    DefinePluginStructuredAuthorKey
>;
type AssertNoPluginStructuredContributionTypeMismatch<TMismatch extends never> = TMismatch;
type PluginStructuredContributionTypeClosure = AssertNoPluginStructuredContributionTypeMismatch<
    MissingPluginStructuredContributionType | ExtraPluginStructuredContributionType
>;

export type DefinePluginInput<
    TActions extends Readonly<Record<string, PluginActionDeclaration>> = Readonly<Record<string, never>>,
    TAgents extends Readonly<Record<string, PluginAgentDefinition>> = Readonly<Record<string, never>>,
    TPromptAssets extends Readonly<Record<PluginContributionLocalId, PluginPromptAssetDefinition>> = Readonly<Record<string, never>>,
    TAccountCollections extends Readonly<Record<
        PluginContributionLocalId,
        PluginAccountCollectionDefinition
    >> = Readonly<Record<PluginContributionLocalId, PluginAccountCollectionDefinition>>,
    TPluginId extends string = string,
    TContributionPoints extends Readonly<Record<
        PluginContributionLocalId,
        ContributionPointAuthorDefinition<readonly unknown[]>
    >> = Readonly<Record<string, never>>,
> = Readonly<
    Omit<
        PluginManifest,
        'schemaVersion' | 'id' | 'displayName' | 'engines' | 'runtime' | 'hostAccess' | 'contributes'
    >
    & Partial<Pick<PluginManifest, 'displayName' | 'engines' | 'runtime' | 'hostAccess'>>
    & Readonly<{
        id: TPluginId;
        contributes?: never;
        resources?: Readonly<Record<PluginContributionLocalId, PluginResourceDefinition>>;
        transcriptActivities?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['transcriptActivities']>[number], 'id'>
        >>;
        sessionInfoSections?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['sessionInfoSections']>[number], 'id'>
        >>;
        sessionHeaderActions?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['sessionHeaderActions']>[number], 'id'>
        >>;
        /**
         * One declarative Universal Search provider per local id. The referenced
         * Action is a same-plugin declared safe, global, UI-origin read that
         * consumes `PluginSearchQueryV1Schema` and returns
         * `PluginSearchResultV1Schema`; nothing else is declared here because
         * every other provider fact already belongs to that Action or to the
         * host's own section presentation.
         */
        searchProviders?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['searchProviders']>[number], 'id'>
        >>;
        /** Search and acquire Actions for the host's media pickers. */
        mediaSource?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['mediaSource']>[number], 'id'>
        >>;
        browserTargets?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['browserTargets']>[number], 'id'>
        >>;
        browserActions?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['browserActions']>[number], 'id'>
        >>;
        requestInterceptors?: Readonly<Record<PluginContributionLocalId, PluginRequestInterceptorDefinition>>;
        settings?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['settings']>[number], 'id'>
        >>;
        executionRunProfiles?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['executionRunProfiles']>[number], 'id'>
        >>;
        roles?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['roles']>[number], 'id'>
        >>;
        workflows?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['workflows']>[number], 'id'>
        >>;
        /** Domain identity declarations; listAction remains an ordinary same-plugin read Action. */
        subjectKinds?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['subjectKinds']>[number], 'id'>
        >>;
        inputTypes?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['inputTypes']>[number], 'id'>
        >>;
        atmospherePictures?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['atmospherePictures']>[number], 'id'>
        >>;
        sounds?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['sounds']>[number], 'id'>
        >>;
        themes?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['themes']>[number], 'id'>
        >>;
        registrySources?: Readonly<Record<
            PluginContributionLocalId,
            NonNullable<NonNullable<PluginManifest['contributes']>['registrySources']>[number] extends infer TSource
                ? TSource extends unknown ? Omit<TSource, 'id'> : never
                : never
        >>;
        skills?: Readonly<Record<PluginContributionLocalId, Omit<PluginSkillContributionV1, 'id'>>>;
        botTemplates?: Readonly<Record<PluginContributionLocalId, Omit<PluginBotTemplateContributionV1, 'id'>>>;
        crews?: Readonly<Record<PluginContributionLocalId, Omit<PluginCrewContributionV1, 'id'>>>;
        dragSources?: Readonly<Record<PluginContributionLocalId, Omit<NonNullable<NonNullable<PluginManifest['contributes']>['dragSources']>[number], 'id'>>>;
        workItems?: Readonly<{ 'work-items'?: Omit<NonNullable<NonNullable<PluginManifest['contributes']>['workItems']>[number], 'id'> }>;
        dropTargets?: Readonly<Record<PluginContributionLocalId, Omit<NonNullable<NonNullable<PluginManifest['contributes']>['dropTargets']>[number], 'id'>>>;
        notifications?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['notifications']>[number], 'id'>
        >>;
        managedDependencies?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['managedDependencies']>[number], 'id'>
        >>;
        languageServers?: Readonly<Record<
            PluginContributionLocalId,
            Omit<PluginLanguageServerContributionV1, 'id'>
        >>;
        machineProvisioners?: Readonly<Record<PluginContributionLocalId, MachineProvisionerAuthorDefinitionV1>>;
        accessProviders?: Readonly<Record<PluginContributionLocalId, AccessProviderAuthorDefinitionV1>>;
        backupDestinations?: Readonly<Record<PluginContributionLocalId, Omit<import('./backupDestinations.js').BackupDestinationContributionV1, 'id'>>>;
        deploymentTargets?: Readonly<Record<PluginContributionLocalId, import('./deploymentTargets.js').DeploymentTargetAuthorDefinitionV1>>;
        healthCheckKinds?: Readonly<Record<PluginContributionLocalId, Omit<import('./healthCheckKinds.js').HealthCheckKindContributionV1, 'id'>>>;
        storeKinds?: Readonly<Record<PluginContributionLocalId, Omit<import('./storeKinds.js').StoreKindContributionV1, 'id'>>>;
        machineRecipes?: Readonly<Record<PluginContributionLocalId, ReadonlyAuthorDeclaration<Omit<MachineRecipeV1, 'id'>>>>;
        machineSetupPresets?: Readonly<Record<PluginContributionLocalId, ReadonlyAuthorDeclaration<Omit<MachineSetupPresetContributionV1, 'id'>>>>;
        systemTools?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['systemTools']>[number], 'id'>
        >>;
        modelPacks?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['modelPacks']>[number], 'id'>
        >>;
        openableContentViewers?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['openableContentViewers']>[number], 'id'>
        >>;
        accountCollections?: TAccountCollections & Readonly<{
            [TLocalId in keyof TAccountCollections]: TLocalId extends string
                ? TAccountCollections[TLocalId] & Readonly<{ id: TLocalId }>
                : never;
        }>;
        daemonDatabases?: Readonly<Record<
            PluginContributionLocalId,
            PluginDaemonDatabaseDefinition
        >>;
        webhooks?: Readonly<Record<
            PluginContributionLocalId,
            DistributiveOmit<import('./webhooks.js').PluginWebhookContribution, 'id'>
        >>;
        /** Machine roles this plugin adds, or (`partOf`) the built-in role its daemon work belongs to. */
        machineRoles?: Readonly<Record<
            PluginContributionLocalId,
            Omit<NonNullable<NonNullable<PluginManifest['contributes']>['machineRoles']>[number], 'id'>
        >>;
        /** Target-owned versioned capability points; raw host `contributes` stays private. */
        contributionPoints?: TContributionPoints;
        /** Contributor role bindings grouped by exact target plugin and point. */
        contributesTo?: ContributionAuthorTargets<Extract<keyof TActions, string>>;
        actions?: TActions & Readonly<{
            [TLocalId in keyof TActions]: Readonly<
                TActions[TLocalId] & PluginActionRuntimeDeclaration<TActions[TLocalId]>
            >;
        }>;
        /**
         * Auxiliary Agent facet rules stay structural at this public
         * boundary: a private helper would become an unnameable dependency of
         * `DefinePluginInput`. The structured internal projection above reads
         * this exact property, keeping one type-level owner for the rule.
         *
         * A hand-authored literal keeps its tuple through `definePlugin`'s
         * `const` type parameters, so each declared surface is visible here. A
         * bundled or JavaScript Agent widens the list, leaving both directions
         * to `assertAgentRunnerAuthoring` at runtime.
         */
        agents?: TAgents & Readonly<{
            [TLocalId in keyof TAgents]: Readonly<
                TAgents[TLocalId] & (
                    TAgents[TLocalId] extends Readonly<{
                        declaration: Readonly<{
                            capabilities: Readonly<{ surfaces?: infer TSurfaces }>;
                        }>;
                    }>
                        ? TSurfaces extends readonly ('terminal' | 'externalSessions')[]
                            ? number extends TSurfaces['length']
                                ? unknown
                                : (
                                    'terminal' extends TSurfaces[number]
                                        ? TAgents[TLocalId] extends Readonly<{
                                            declaration: Readonly<{
                                                runtime: Readonly<{ kind: 'custom' }>;
                                            }>;
                                        }>
                                            // A custom runtime owns its terminal in the
                                            // Agent runtime it returns, so it must not
                                            // also register a contribution.
                                            ? Readonly<{ terminal?: never }>
                                            : Readonly<{ terminal: AgentTerminalSurface }>
                                        : Readonly<{ terminal?: never }>
                                ) & (
                                    'externalSessions' extends TSurfaces[number]
                                        ? TAgents[TLocalId] extends Readonly<{
                                            declaration: Readonly<{
                                                runtime: Readonly<{ kind: 'acp' }>;
                                                surfaces: Readonly<{ externalSession: Readonly<{
                                                    sources: readonly Readonly<{ resumeOnly: true }>[];
                                                }> }>;
                                            }>;
                                        }>
                                            ? Readonly<{
                                                externalSessions?: never;
                                                externalSessionHooks?: never;
                                                externalSessionObservation?: never;
                                                externalSessionTakeover?: never;
                                            }>
                                            : Readonly<{
                                                externalSessions: AgentExternalSessionsContribution;
                                                externalSessionHooks?: AgentExternalSessionHooksContribution;
                                                externalSessionObservation?: AgentExternalSessionObservationContribution;
                                                externalSessionTakeover?: AgentExternalSessionTakeoverContribution;
                                            }>
                                        : Readonly<{
                                        externalSessions?: never;
                                        externalSessionHooks?: never;
                                        externalSessionObservation?: never;
                                        externalSessionTakeover?: never;
                                        }>
                                )
                            : Readonly<{
                                terminal?: never;
                                externalSessions?: never;
                                externalSessionHooks?: never;
                                externalSessionObservation?: never;
                                externalSessionTakeover?: never;
                            }>
                        : unknown
                )
            >;
        }>;
        promptAssets?: TPromptAssets;
        backgroundServices?: readonly BackgroundServiceDefinition[];
        captureSources?: Readonly<Record<PluginContributionLocalId, PluginCaptureSourceDefinition>>;
        secretSources?: Readonly<Record<PluginContributionLocalId, PluginSecretSourceDefinitionV1>>;
        databaseEngines?: Readonly<Record<PluginContributionLocalId, PluginDatabaseEngineDefinitionV1>>;
        serviceLaunchEnvironments?: Readonly<Record<PluginContributionLocalId, PluginServiceLaunchEnvironmentDefinitionV1>>;
        projectNativeAdapters?: Readonly<Record<PluginContributionLocalId, PluginProjectNativeAdapterDefinitionV1>>;
        hooks?: Readonly<Record<PluginContributionLocalId, Readonly<{
            declaration: Omit<HookContribution, 'id'>;
            handler: HookHandler;
        }>>>;
        events?: Readonly<Record<PluginContributionLocalId,
            | Readonly<{
                declaration: Omit<Extract<EventContribution, { kind: 'event' }>, 'id'>;
            }>
            | Readonly<{
                declaration: Omit<Extract<EventContribution, { kind: 'subscription' }>, 'id'>;
                handler: PluginEventHandler;
            }>
        >>;
        mcp?: Readonly<{
            servers?: Readonly<Record<PluginContributionLocalId,
                | Readonly<{
                    declaration: Omit<Extract<McpServerContribution, { kind: 'static' }>, 'id'>;
                }>
                | Readonly<{
                    declaration: Omit<Extract<McpServerContribution, { kind: 'dynamic' }>, 'id'>;
                    runtime: PluginMcpServerRuntime;
                }>
            >>;
            discoverySources?: Readonly<Record<PluginContributionLocalId, Readonly<{
                declaration: Omit<McpDiscoverySourceContribution, 'id'>;
                discover: PluginMcpDiscoveryHandler;
            }>>>;
        }>;
        ui?: UiAuthoringInput;
        providers?: Readonly<Record<PluginContributionLocalId,
            | Readonly<{
                declaration: Omit<ProviderContribution, 'id' | 'managedRuntime'> & Readonly<{
                    managedRuntime: NonNullable<ProviderContribution['managedRuntime']>;
                }>;
                runtime: ManagedProviderRuntime;
                catalogParsers?: Readonly<Record<string, ProviderCatalogParser>>;
                usageParsers?: Readonly<Record<string, ProviderUsageParser>>;
                requestCostParser?: ProviderRequestCostParser;
            }>
            | Readonly<{
                declaration: Omit<ProviderContribution, 'id' | 'managedRuntime'> & Readonly<{
                    managedRuntime?: never;
                }>;
                runtime?: never;
                catalogParsers?: Readonly<Record<string, ProviderCatalogParser>>;
                usageParsers?: Readonly<Record<string, ProviderUsageParser>>;
                requestCostParser?: ProviderRequestCostParser;
                batch?: ProviderBatchHandler;
            }>
        >>;
        voiceProviders?: Readonly<Record<PluginContributionLocalId, PluginVoiceProviderDefinition>>;
        notificationChannels?: Readonly<Record<PluginContributionLocalId, Readonly<{
            declaration: Omit<
                NonNullable<NonNullable<PluginManifest['contributes']>['notificationChannels']>[number],
                'id'
            >;
            sender: PluginNotificationSender;
        }>>>;
        scmHostingProviders?: Readonly<Record<PluginContributionLocalId, Readonly<{
            declaration: Omit<
                NonNullable<NonNullable<PluginManifest['contributes']>['scmHostingProviders']>[number],
                'id'
            >;
            runtime: HostingProviderRuntime;
        }>>>;
        scmBackends?: Readonly<Record<PluginContributionLocalId, Readonly<{
            declaration: Omit<
                NonNullable<NonNullable<PluginManifest['contributes']>['scmBackends']>[number],
                'id'
            >;
            runtime: BackendRuntime;
        }>>>;
        connectedAccountDescriptors?: Readonly<Record<PluginContributionLocalId, PluginConnectedAccountDefinition>>;
        composer?: PluginComposerDefinition;
    }>
    & {
        setup?: (api: PluginApi) => void | PluginCleanup | Promise<void | PluginCleanup>;
    }
>;

/**
 * The manifest `definePlugin` projects.
 *
 * Declared as an interface, not a `Readonly<...>`/intersection type alias, so
 * that it survives declaration emit as a *name*. A type alias whose right-hand
 * side is a utility-type application carries that utility's alias symbol
 * (`Readonly`), not its own, so TypeScript prints the structural expansion
 * instead of the alias when an author writes
 * `export const { manifest, activate } = definePlugin(...)`. That expansion
 * inlines the whole inferred manifest graph into the author's `.d.ts` and
 * then has to name a recursive host type through a private implementation
 * package — a specifier no consumer package can resolve.
 * An interface always prints as a reference to its own exported symbol, so the
 * author's declarations stay portable and reference only public SDK specifiers.
 */
export interface DefinedPluginManifest extends Readonly<
    Omit<PluginManifest, 'displayName' | 'engines' | 'runtime' | 'contributes'>
> {
    readonly displayName: NonNullable<PluginManifest['displayName']>;
    readonly engines?: NonNullable<PluginManifest['engines']>;
    readonly runtime: NonNullable<PluginManifest['runtime']>;
    /**
     * Cold emitted declaration facts. `sourceModule` is the sole parser and
     * normalizer that turns this into a host-consumed manifest.
     */
    readonly contributes: DefinedPluginContributes;
}

/** Every cold contribution family emitted by `definePlugin`, before host ingestion. */
export type DefinedPluginContributes = Readonly<{
    [TKey in keyof NonNullable<PluginManifest['contributes']>]?: NonNullable<
        NonNullable<PluginManifest['contributes']>[TKey]
    >;
}>;

/** Runtime Action references retain schema-derived types only in declarations. */
export type DefinedPluginActionContracts<
    TPluginId extends string = string,
    TActions extends Readonly<Record<string, PluginActionDeclaration>> = Readonly<Record<string, never>>,
> = Readonly<{
    [TLocalId in keyof TActions & string as [TActions[TLocalId]] extends [never] ? never : TLocalId]: ActionContract<
        ProtocolActionSchemaInput<
            TActions[TLocalId] extends { inputSchema: infer TSchema }
                ? TSchema
                : undefined
        >,
        ProtocolActionSchemaOutput<
            TActions[TLocalId] extends { resultSchema: infer TSchema }
                ? TSchema
                : undefined
        >
    > & Readonly<{
        pluginId: TPluginId;
        localId: TLocalId;
    }>;
}>;

export interface DefinedPlugin<
    TPluginId extends string = string,
    TActionContracts extends Readonly<Record<string, ActionContract>> = Readonly<Record<string, never>>,
    TContributionPointProtocols extends Readonly<Record<
        PluginContributionLocalId,
        readonly unknown[]
    >> = Readonly<Record<string, never>>,
> {
    readonly manifest: DefinedPluginManifest;
    /**
     * The compiled activation callback remains structurally identical to the
     * host ABI without making authors inherit its emitted implementation graph.
     */
    readonly activate: (api: PluginApi) => void | PluginCleanup | Promise<void | PluginCleanup>;
    /** Registers only Account Actions for one exact portable activation export. */
    readonly activateAccount: (api: PluginAccountApi, target?: Readonly<{
        artifactId: string; exportName: string;
    }>) => void;
    /**
     * Frozen qualified Action references derived from the same declaration map
     * used for manifest projection and activation. Their declarations retain
     * input/result inference while runtime values carry no schema, parser,
     * handler, or implementation data.
     */
    readonly actionContracts: TActionContracts;
    /**
     * Target-local typed contribution-point refs. These refs contain only the
     * stable point/protocol identity; the host supplies admitted, current
     * contributors through `TargetedContributionsService`.
     */
    readonly contributionPoints: DefinedContributionPoints<TPluginId, TContributionPointProtocols>;
    /**
     * Exact candidate callbacks for manifest-declared daemon databases. Authors
     * export this named value alongside `manifest` and `activate`; it is never
     * made available through PluginApi registration.
     */
    readonly daemonDatabases: PluginDaemonDatabaseRuntimeProjection;
    /**
     * Exact target-artifact callbacks for manifest-declared Collection schema
     * evolution. They remain candidate-local and never become a PluginApi
     * registration or manifest payload.
     */
    readonly collectionMigrations: PluginAccountCollectionMigrationRuntimeProjection;
}

function projectProtocolSchema(value: PluginActionSchema | undefined): PluginJsonSchema | undefined {
    const composableSchema = readProtocolComposableSchema(value);
    if (composableSchema) return composableSchema.jsonSchema;
    if (value === undefined) return undefined;
    // Anything that is not the executable composable surface is the public
    // JSON-schema arm of this union. Protocol's JSON Schema normalizer is the
    // owner that admits or rejects it, so the SDK keeps no near-miss taxonomy
    // of its own: an object that merely resembles a parser fails there as
    // non-strict JSON, exactly as it would at manifest ingestion.
    return normalizePluginJsonSchema(value as object) as PluginJsonSchema;
}

type DaemonPluginActionDefinition = Exclude<
    PluginActionDefinition,
    Readonly<{ execution: Readonly<{ target: 'client' | 'account' }> }>
> & Readonly<{ run: ActionHandler }>;
type AccountPluginActionDefinition = PluginActionDefinition<Extract<
    PluginActionDeclaration,
    Readonly<{ execution: Readonly<{ target: 'account' }> }>
>>;

const DAEMON_ACTION_EXECUTION: PluginActionExecutionV2 = Object.freeze({ target: 'daemon' });

/** The one execution-target reading: an omitted `execution` is the daemon target. */
function readActionExecution(definition: PluginActionDefinition): PluginActionExecutionV2 {
    return definition.execution ?? DAEMON_ACTION_EXECUTION;
}

function isDaemonPluginActionDefinition(
    definition: PluginActionDefinition,
): definition is DaemonPluginActionDefinition {
    return readActionExecution(definition).target === 'daemon' && typeof definition.run === 'function';
}

function assertRootActionHandlerDeclaration(definition: PluginActionDefinition): void {
    if (readActionExecution(definition).target === 'account') {
        if (definition.run !== undefined && typeof definition.run !== 'function') {
            throw new TypeError('Account Action handlers must be callable');
        }
        return;
    }
    if (readActionExecution(definition).target === 'daemon') {
        if (!isDaemonPluginActionDefinition(definition)) {
            throw new TypeError('Daemon Action declarations require a root handler');
        }
        return;
    }
    if (Object.prototype.hasOwnProperty.call(definition, 'run')) {
        throw new TypeError('Client Action declarations cannot define a root handler');
    }
}

function normalizeActionHandler<TContext>(definition: Readonly<{
    inputSchema?: PluginActionSchema;
    resultSchema?: PluginActionSchema;
    run: (input: JsonValue, context: TContext) => JsonValue | void | Promise<JsonValue | void>;
}>): (input: JsonValue, context: TContext) => JsonValue | void | Promise<JsonValue | void> {
    const inputSchema = readProtocolComposableSchema<JsonValue, JsonValue>(definition.inputSchema);
    const resultSchema = readProtocolComposableSchema<JsonValue, JsonValue>(definition.resultSchema);
    if (inputSchema === undefined && resultSchema === undefined) return definition.run;
    const authorHandler = definition.run;
    let handler = (input: JsonValue, context: TContext) => authorHandler(input, context);
    if (resultSchema !== undefined) {
        handler = attachPluginActionResultParser(handler, resultSchema);
    }
    if (inputSchema !== undefined) {
        handler = attachPluginActionInputParser(handler, inputSchema);
    }
    return Object.freeze(handler);
}

/**
 * The Action surfaces a person invokes directly. `plugin`, `voice`, `agent`
 * and `mcp` are discovery or programmatic dispatch, so an Action reachable only
 * through them has nowhere human to be placed.
 */
const HUMAN_INVOCATION_ACTION_SURFACES: ReadonlySet<ActionContribution['surfaces'][number]> =
    new Set(['ui', 'cli']);

function projectAction(localId: string, definition: PluginActionDefinition, isEventSourceSetup: boolean): ActionContribution {
    assertRootActionHandlerDeclaration(definition);
    if ('prepareApproval' in definition) {
        const { prepareApproval: _prepareApproval, ...withoutApprovalPreparation } = definition;
        definition = withoutApprovalPreparation;
    }
    const {
        run: _run,
        observeRead: _observeRead,
        personOnly,
        execution,
        scopes,
        surfaces,
        placementBindings,
        dangerLevel,
        inputSchema,
        resultSchema,
        ...descriptor
    } = definition;
    const defaultScopes: ActionContribution['scopes'] = ['global'];
    const defaultSurfaces: ActionContribution['surfaces'] = ['cli'];
    // Explicit exposure is the author's decision. Omission retains the CLI default.
    const projectedSurfaces: ActionContribution['surfaces'] = surfaces === undefined
        ? defaultSurfaces
        : [...surfaces];
    // A programmatic Action has no human destination, so supplying a human
    // placement binding for it makes the serialized declaration claim a UI
    // destination it cannot use. An author's explicit empty list is the
    // canonical mounted-UI-only decision and is preserved on the wire exactly;
    // only omission on a human-invocable Action takes the author-friendly
    // command-palette default. Event-source setup belongs to Automation authoring
    // and defaults to mounted-only placement. Programmatic omission projects no
    // placement decision at all. The Protocol grammar rejects a raw UI declaration
    // that omitted the decision, so this default is the sole placement inference.
    const projectedPlacementBindings = placementBindings ?? (
        projectedSurfaces.some((surface) => HUMAN_INVOCATION_ACTION_SURFACES.has(surface))
            ? (isEventSourceSetup ? [] : ['commandPalette'])
            : undefined
    );
    return Object.freeze({
        ...descriptor,
        ...(personOnly === true ? { personOnly: true as const } : {}),
        execution: execution ?? { target: 'daemon' as const },
        ...(inputSchema === undefined ? {} : { inputSchema: projectProtocolSchema(inputSchema) }),
        ...(resultSchema === undefined ? {} : { resultSchema: projectProtocolSchema(resultSchema) }),
        scopes: scopes ?? defaultScopes,
        surfaces: projectedSurfaces,
        ...(projectedPlacementBindings === undefined
            ? {}
            : { placementBindings: [...projectedPlacementBindings] }),
        dangerLevel: dangerLevel ?? 'safe',
        id: localId,
    });
}

/**
 * Projects only qualified Action identity. The declaration-only
 * `typeProjection` on `DefinedPlugin.actionContracts` never becomes a runtime
 * property, so no schema, parser, activation module, or implementation value
 * crosses this boundary.
 */
function projectActionContracts(
    pluginId: string,
    definitions: unknown,
): Readonly<Record<string, ActionContract>> {
    if (!definitions || typeof definitions !== 'object' || Array.isArray(definitions)) {
        return Object.freeze({});
    }
    const contracts = Object.fromEntries(
        Object.keys(definitions).map((localId) => [
            localId,
            Object.freeze({ pluginId, localId }) as ActionContract,
        ]),
    );
    return Object.freeze(contracts);
}

function projectAgent(localId: string, definition: PluginAgentDefinition) {
    const sharing = definition.connectedAccountLaunch?.stateSharingDescriptor;
    const continuity = definition.connectedAccountLaunch?.switchContinuity;
    const { [EXTERNAL_SESSION_HOOKS_CATALOG_METADATA_KEY]: _authoredExternalSessionHooks, ...metadata } =
        definition.declaration.metadata ?? {};
    const {
        connectedToNativeSwitchUnsupported: _authoredUnsupported,
        cloudModels: _authoredCloudModels,
        ...capabilities
    } = definition.declaration.capabilities;
    return Object.freeze({ ...definition.declaration, id: localId,
        ...(definition.externalSessionHooks || definition.declaration.metadata ? { metadata: {
            ...metadata,
            ...(definition.externalSessionHooks ? { [EXTERNAL_SESSION_HOOKS_CATALOG_METADATA_KEY]: true } : {}),
        } } : {}),
        ...(definition.accountSettings ? { accountSettings: {
            settingLocalIds: [...definition.accountSettings.settingLocalIds],
        } } : {}),
        capabilities: {
            ...capabilities,
            ...(definition.preflightSessionControls?.cloudModels ? { cloudModels: true as const } : {}),
            // Publish a definite refusal only. Service-specific sharing and
            // restart viability remain decisions of the executable switch owner.
            ...(continuity && !continuity.supportedTransitions?.includes('connected_to_native')
                && !continuity.providerStateSharingRequired?.supportedTransitions.includes('connected_to_native')
                ? { connectedToNativeSwitchUnsupported: true as const } : {}),
            // The executable descriptor is the owner. Publish only its public
            // support and consent facts, never its native-home paths or entries.
            ...(sharing ? { providerStateSharing: {
                config: { supported: sharing.config.supported, modes: [...sharing.config.modes],
                    ...(sharing.config.unavailableReason ? { unavailableReason: sharing.config.unavailableReason } : {}) },
                state: { supported: sharing.state.supported, modes: [...sharing.state.modes],
                    ...(sharing.state.sharedStatePrivacyRiskAcknowledgementRequired === undefined ? {} : {
                        sharedStatePrivacyRiskAcknowledgementRequired: sharing.state.sharedStatePrivacyRiskAcknowledgementRequired,
                    }),
                    ...(sharing.state.unavailableReason ? { unavailableReason: sharing.state.unavailableReason } : {}) },
            } } : {}),
        },
    });
}

function projectPromptAsset(
    localId: PluginContributionLocalId,
    definition: PluginPromptAssetDefinition,
): PromptAssetContribution {
    return Object.freeze({ ...definition, id: localId });
}

/**
 * Absent and explicitly empty stay distinguishable downstream, so only an
 * omitted family projects nothing. A family key the author actually wrote with
 * a non-record container is a malformed declaration, not an empty one: silently
 * collapsing it to `[]` makes it indistinguishable from `{}` after projection,
 * which no later parser can recover.
 */
function projectKeyedDeclarations(
    authorKey: string,
    definitions: unknown,
): readonly Readonly<Record<string, unknown>>[] {
    if (definitions === undefined) return [];
    if (!isDefinePluginAuthorRecord(definitions)) {
        throw new TypeError(
            `Plugin contribution family '${authorKey}' must be an object keyed by contribution id`,
        );
    }
    return Object.entries(definitions).map(([localId, declaration]) => Object.freeze({
        ...(declaration as Readonly<Record<string, unknown>>),
        id: localId,
    }));
}

function assertAccountCollectionDeclarationIds(definitions: unknown): void {
    if (!definitions || typeof definitions !== 'object' || Array.isArray(definitions)) return;
    for (const [localId, declaration] of Object.entries(definitions)) {
        if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) {
            throw new TypeError(`Account Collection '${localId}' must declare matching id '${localId}'`);
        }
        const declaredIdValue = (declaration as Readonly<Record<string, unknown>>).id;
        const declaredId = typeof declaredIdValue === 'string'
            ? declaredIdValue
            : '<missing>';
        if (declaredId !== localId) {
            throw new TypeError(
                `Account Collection '${localId}' id must match its map key; received '${declaredId}'`,
            );
        }
    }
}

function runtimeDefinitionDeclarations<TDefinition extends Readonly<{ declaration: object }>>(
    definitions: Readonly<Record<string, TDefinition>>,
): (Readonly<{ id: string }> & TDefinition['declaration'])[] {
    return Object.entries(definitions).map(([localId, definition]) => Object.freeze({
        ...definition.declaration,
        id: localId,
    }));
}

type ParsedAgentRuntimeFacts = Readonly<{
    customRuntime: boolean;
    cloudRuntime: boolean;
    sessionCapable: boolean;
    terminalCapable: boolean;
    externalSessionsCapable: boolean;
    hostAcpSessionListing: boolean;
    resumeOnlyExternalSourceIssue: string | null;
}>;

function readParsedAgentRuntimeFacts(
    localId: string,
    declaration: unknown,
): ParsedAgentRuntimeFacts {
    if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) {
        throw new TypeError(`Canonical Agent '${localId}' declaration is missing after manifest parsing`);
    }
    const parsedDeclaration = declaration as Readonly<Record<string, unknown>>;
    const capabilities = parsedDeclaration.capabilities;
    if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) {
        throw new TypeError(`Canonical Agent '${localId}' capabilities are missing after manifest parsing`);
    }
    const parsedCapabilities = capabilities as Readonly<Record<string, unknown>>;
    const runtime = parsedDeclaration.runtime;
    const runtimeKind = runtime && typeof runtime === 'object' && !Array.isArray(runtime)
        ? (runtime as Readonly<Record<string, unknown>>).kind
        : undefined;
    const surfaces = parsedCapabilities.surfaces;
    const hostAcpSessionListing = declaresHostSynthesizedAgentResumeOnlyExternalSources(
        parsedDeclaration,
    );
    return {
        customRuntime: runtimeKind === 'custom',
        cloudRuntime: declaresCloudRuntimeBesideAcp(runtime),
        sessionCapable: parsedDeclaration.primary === 'sessions',
        terminalCapable: Array.isArray(surfaces) && surfaces.includes('terminal'),
        externalSessionsCapable: Array.isArray(surfaces) && surfaces.includes('externalSessions'),
        hostAcpSessionListing,
        resumeOnlyExternalSourceIssue: findAgentResumeOnlyExternalSourceContractIssue(
            parsedDeclaration,
        ),
    };
}

function assertAgentRunnerAuthoring(
    localId: string,
    definition: PluginAgentDefinition,
    facts: ParsedAgentRuntimeFacts,
): void {
    const declaresFactory = facts.customRuntime || facts.cloudRuntime;
    if (declaresFactory && definition.factory === undefined) {
        throw new TypeError(`Agent '${localId}' requires a runtime factory`);
    }
    if (!declaresFactory && definition.factory !== undefined) {
        throw new TypeError(`Agent '${localId}' requires a custom or Cloud runtime declaration to publish a runtime factory`);
    }
    if (facts.resumeOnlyExternalSourceIssue !== null) {
        throw new TypeError(`Agent '${localId}' declares an unusable source: ${facts.resumeOnlyExternalSourceIssue}`);
    }
    const requiresSessionRunnerFactory = declaresFactory && facts.sessionCapable;
    if (requiresSessionRunnerFactory && definition.sessionRunnerFactory === undefined) {
        throw new TypeError(
            `Session-capable Agent '${localId}' must use a package root with a distinct named runner leaf`,
        );
    }
    if (!requiresSessionRunnerFactory && definition.sessionRunnerFactory !== undefined) {
        throw new TypeError(
            `Agent '${localId}' cannot declare a custom Session runner leaf for this runtime contract`,
        );
    }
    if (facts.externalSessionsCapable && !facts.hostAcpSessionListing && definition.externalSessions === undefined) {
        throw new TypeError(
            `Agent '${localId}' declares the External Sessions surface and requires an External Sessions contribution`,
        );
    }
    if (facts.hostAcpSessionListing && definition.externalSessions !== undefined) {
        throw new TypeError(
            `Agent '${localId}' cannot replace the host-owned ACP session-list contribution`,
        );
    }
    const hasAnyExternalSessionsRuntime = definition.externalSessions !== undefined
        || definition.externalSessionHooks !== undefined
        || definition.externalSessionObservation !== undefined
        || definition.externalSessionTakeover !== undefined;
    if (!facts.externalSessionsCapable && hasAnyExternalSessionsRuntime) {
        throw new TypeError(
            `Agent '${localId}' cannot register External Sessions runtime facets without declaring the External Sessions surface`,
        );
    }
    // A custom runtime owns its terminal inside the Agent runtime it returns
    // (`AgentRuntime.surfaces.terminal`), and the host runtime lease rejects an
    // Agent that carries both that surface and a registered contribution. Only
    // a host-owned runtime contributes the declared terminal by registration.
    // This author-time check mirrors the registration rights the protocol
    // derives in `plugins/contributions/catalog.ts`; activation enforces those
    // rights, so the two must state the same rule.
    const requiresTerminalContribution = facts.terminalCapable && !facts.customRuntime;
    if (requiresTerminalContribution && definition.terminal === undefined) {
        throw new TypeError(
            `Agent '${localId}' declares the terminal surface and requires a terminal contribution`,
        );
    }
    if (!requiresTerminalContribution && definition.terminal !== undefined) {
        throw new TypeError(
            facts.customRuntime
                ? `Custom Agent '${localId}' owns its terminal surface in the runtime it returns and cannot register a terminal contribution`
                : `Agent '${localId}' cannot register a terminal contribution without declaring the terminal surface`,
        );
    }
}

/**
 * The one reader for authored Agent definitions.
 *
 * The author-facing field carries the compile-time External Sessions facet
 * rule, whose intersection the compiler cannot re-verify against the
 * `PluginAgentDefinition` union generically. Every runtime consumer reads the
 * definitions back through here so the projection, the activation adapter and
 * the authoring assertions share one spelling.
 */
function readAuthoredAgentDefinitions(
    input: Readonly<Record<string, unknown>>,
): Readonly<Record<string, PluginAgentDefinition>> | undefined {
    return input.agents as Readonly<Record<string, PluginAgentDefinition>> | undefined;
}

function assertAgentRunnerDefinitions(
    definitions: Readonly<Record<PluginContributionLocalId, PluginAgentDefinition>> | undefined,
    declarations: readonly Readonly<{ id: string }>[] | undefined,
): void {
    const declarationsByLocalId = new Map((declarations ?? []).map((declaration) => [declaration.id, declaration]));
    for (const [localId, definition] of Object.entries(definitions ?? {})) {
        const declaration = declarationsByLocalId.get(localId);
        assertAgentRunnerAuthoring(
            localId,
            definition,
            readParsedAgentRuntimeFacts(localId, declaration),
        );
    }
}

const normalizeDaemonDatabaseDefinition:
    (value: unknown, localId: string) => Readonly<{
        migrations: readonly DaemonDatabaseMigration[];
        incumbentQueryFixture: DaemonDatabaseIncumbentQueryFixture;
        onRetention?: DaemonDatabaseRetentionCallback;
        retentionClass?: PluginDaemonDatabaseDeclaration['retentionClass'];
        retention?: readonly NonNullable<PluginDaemonDatabaseDeclaration['retention']>[number][];
    }> = normalizeSharedDaemonDatabaseDefinition<
        DaemonDatabaseMigration['up'],
        DaemonDatabaseIncumbentQueryFixture['run'],
        DaemonDatabaseRetentionCallback
    >;

function projectPluginAccountCollectionMigrationRuntimeProjection(
    value: unknown,
): Readonly<Record<string, unknown>> {
    const definitions = readAccountCollectionDefinitions(value);
    return Object.freeze(Object.fromEntries(Object.entries(definitions).map(([localId, definition]) => {
        if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
            return [localId, definition] as const;
        }
        return [localId, (definition as Readonly<Record<string, unknown>>).migrations ?? []] as const;
    })));
}

/**
 * Canonical callback normalization is private host machinery shared with author
 * composition; these internal aliases preserve the SDK's exact author types.
 */
export const normalizePluginAccountCollectionMigrationRuntimeProjection:
    (value: unknown, declarations: readonly PluginAccountCollectionDeclaration[]) =>
        PluginAccountCollectionMigrationRuntimeProjection =
            normalizeSharedAccountCollectionMigrationRuntimeProjection<PluginAccountCollectionMigration['migrate']>;

export const normalizePluginDaemonDatabaseRuntimeProjection:
    (
        value: unknown,
        declarations: readonly Readonly<{
            id: PluginDaemonDatabaseDeclaration['id'];
            migrations: readonly Readonly<PluginDaemonDatabaseDeclaration['migrations'][number]>[];
            incumbentQueryFixtureId: PluginDaemonDatabaseDeclaration['incumbentQueryFixtureId'];
        }>[],
    ) => PluginDaemonDatabaseRuntimeProjection =
        normalizeSharedDaemonDatabaseRuntimeProjection<
            DaemonDatabaseMigration['up'],
            DaemonDatabaseIncumbentQueryFixture['run'],
            DaemonDatabaseRetentionCallback
        >;

function projectDaemonDatabaseDeclarations(
    input: Readonly<Record<string, unknown>>,
): DefinePluginFamilyProjection {
    const definitions = readDaemonDatabaseDefinitions(input.daemonDatabases);
    const declarations = Object.entries(definitions).map(([localId, rawDefinition]) => {
        const definition = normalizeDaemonDatabaseDefinition(rawDefinition, localId);
        return Object.freeze({
            id: localId,
            migrations: Object.freeze(definition.migrations.map((migration) => Object.freeze({
                version: migration.version,
                id: migration.id,
            }))),
            incumbentQueryFixtureId: definition.incumbentQueryFixture.id,
            ...(definition.retentionClass === undefined ? {} : { retentionClass: definition.retentionClass }),
            ...(definition.retention === undefined ? {} : { retention: definition.retention }),
        });
    });
    return { daemonDatabases: Object.freeze(declarations) } as DefinePluginFamilyProjection;
}

type DefinePluginFamilyProjection = Partial<PluginManifestContributes>;
type DefinePluginFamilyAdapter = Readonly<{
    authorKey: string;
    /** Author-key-relative executable receivers; `*` is one contribution id. */
    runtimeReceiverPaths?: readonly (readonly string[])[];
    project(input: Readonly<Record<string, unknown>>): DefinePluginFamilyProjection;
    activate?(input: Readonly<Record<string, unknown>>, api: PluginApi): void;
}>;

function descriptorFamilyAdapter<TFamily extends keyof PluginManifestContributes>(
    authorKey: TFamily,
    omitEmpty = false,
): DefinePluginFamilyAdapter {
    return Object.freeze({
        authorKey,
        project(input: Readonly<Record<string, unknown>>): DefinePluginFamilyProjection {
            const declarations = projectKeyedDeclarations(authorKey, input[authorKey]);
            if (omitEmpty && declarations.length === 0) return {};
            return { [authorKey]: declarations } as unknown as DefinePluginFamilyProjection;
        },
    });
}

const ACTIONS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'actions',
    project(input) {
        const definitions = input.actions as Readonly<Record<string, PluginActionDefinition>> | undefined;
        const events = input.events as Readonly<Record<string, PluginEventDefinition>> | undefined;
        const eventSourceSetupIds = new Set(Object.values(events ?? {}).flatMap(({ declaration }) => {
            // The input-schema projection erases this nested type; the Event
            // declaration owner supplies its canonical author contract.
            const automation = declaration.kind === 'event'
                ? declaration.automation as PluginEventAutomationDeclarationV1 | undefined
                : undefined;
            const setupActionRef = automation?.source.setupActionRef;
            return setupActionRef && setupActionRef.pluginId === input.id ? [setupActionRef.localId] : [];
        }));
        return {
            actions: Object.entries(definitions ?? {}).map(([localId, definition]) => (
                projectAction(localId, definition, eventSourceSetupIds.has(localId))
            )),
        };
    },
    activate(input, api) {
        const definitions = input.actions as Readonly<Record<string, PluginActionDefinition>> | undefined;
        for (const [localId, definition] of Object.entries(definitions ?? {})) {
            if (readActionExecution(definition).target !== 'daemon') continue;
            if (!isDaemonPluginActionDefinition(definition)) {
                throw new TypeError('Daemon Action declarations require a root handler');
            }
            const handler = normalizeActionHandler(definition);
            api.actions.register(localId, definition.prepareApproval
                ? attachPluginActionApprovalPreparer(handler, definition.prepareApproval) : handler,
                definition.observeRead ? { observeRead: definition.observeRead } : undefined);
        }
    },
});

const AGENTS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'agents',
    runtimeReceiverPaths: [
        'providerBinding', 'sessionRunnerFactory', 'daemonSpawnHooks', 'providerCliAttach',
        'cliSessionCommand', 'cliAuth', 'connectedAccountLaunch', 'accountSettings', 'preflightSessionControls',
        'terminalPromptSubmitVerification', 'sessionStartup', 'vendorResumeSupport',
        'terminal',
        'externalSessions', 'externalSessionHooks', 'externalSessionObservation', 'externalSessionTakeover',
    ].map((key) => ['*', key]),
    project(input) {
        const definitions = readAuthoredAgentDefinitions(input);
        return {
            agents: Object.entries(definitions ?? {}).map(([localId, definition]) => (
                projectAgent(localId, definition)
            )),
        };
    },
    activate(input, api) {
        const definitions = readAuthoredAgentDefinitions(input);
        for (const [localId, definition] of Object.entries(definitions ?? {})) {
            if (definition.factory !== undefined) {
                api.agents.register(
                    localId,
                    definition.factory,
                    definition.providerBinding === undefined
                        && definition.sessionRunnerFactory === undefined
                        && definition.daemonSpawnHooks === undefined
                        && definition.providerCliAttach === undefined
                        && definition.cliSessionCommand === undefined
                        && definition.cliAuth === undefined
                        && definition.connectedAccountLaunch === undefined
                        && definition.accountSettings === undefined
                        && definition.preflightSessionControls === undefined
                        && definition.terminalPromptSubmitVerification === undefined
                        && definition.sessionStartup === undefined
                        && definition.vendorResumeSupport === undefined
                        ? undefined
                        : {
                            ...(definition.providerBinding === undefined
                                ? {}
                                : { providerBinding: definition.providerBinding }),
                            ...(definition.sessionRunnerFactory === undefined
                                ? {}
                                : { sessionRunnerFactory: definition.sessionRunnerFactory }),
                            ...(definition.daemonSpawnHooks === undefined
                                ? {}
                                : { daemonSpawnHooks: definition.daemonSpawnHooks }),
                            ...(definition.providerCliAttach === undefined
                                ? {}
                                : { providerCliAttach: definition.providerCliAttach }),
                            ...(definition.cliSessionCommand === undefined
                                ? {}
                                : { cliSessionCommand: definition.cliSessionCommand }),
                            ...(definition.cliAuth === undefined
                                ? {}
                                : { cliAuth: definition.cliAuth }),
                            ...(definition.connectedAccountLaunch === undefined
                                ? {}
                                : { connectedAccountLaunch: definition.connectedAccountLaunch }),
                            ...(definition.accountSettings === undefined
                                ? {}
                                : { accountSettings: definition.accountSettings }),
                            ...(definition.preflightSessionControls === undefined
                                ? {}
                                : { preflightSessionControls: definition.preflightSessionControls }),
                            ...(definition.terminalPromptSubmitVerification === undefined
                                ? {}
                                : {
                                    terminalPromptSubmitVerification:
                                        definition.terminalPromptSubmitVerification,
                                }),
                            ...(definition.sessionStartup === undefined
                                ? {}
                                : { sessionStartup: definition.sessionStartup }),
                            ...(definition.vendorResumeSupport === undefined
                                ? {}
                                : { vendorResumeSupport: definition.vendorResumeSupport }),
                        },
                );
            } else {
                if (definition.cliAuth !== undefined) {
                    api.agents.registerCliAuth(localId, definition.cliAuth);
                }
                if (definition.connectedAccountLaunch !== undefined) {
                    api.agents.registerConnectedAccountLaunch(localId, definition.connectedAccountLaunch);
                }
            }
            if (definition.terminal !== undefined) {
                api.agents.registerTerminal(localId, definition.terminal);
            }
            if (definition.externalSessions !== undefined) {
                api.agents.registerExternalSessions(localId, definition.externalSessions);
            }
            if (definition.externalSessionHooks !== undefined) {
                api.agents.registerExternalSessionHooks(localId, definition.externalSessionHooks);
            }
            if (definition.externalSessionObservation !== undefined) {
                api.agents.registerExternalSessionObservation(localId, definition.externalSessionObservation);
            }
            if (definition.externalSessionTakeover !== undefined) {
                api.agents.registerExternalSessionTakeover(localId, definition.externalSessionTakeover);
            }
        }
    },
});

const PROMPT_ASSETS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'promptAssets',
    project(input) {
        const definitions = input.promptAssets as Readonly<
            Record<PluginContributionLocalId, PluginPromptAssetDefinition>
        > | undefined;
        return {
            promptAssets: Object.entries(definitions ?? {}).map(([localId, definition]) => (
                projectPromptAsset(localId, definition)
            )),
        };
    },
});

const BACKGROUND_SERVICES_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'backgroundServices',
    project(input) {
        const definitions = input.backgroundServices as readonly BackgroundServiceDefinition[] | undefined;
        return { backgroundServices: (definitions ?? []).map((definition) => definition.declaration) };
    },
    activate(input, api) {
        const definitions = input.backgroundServices as readonly BackgroundServiceDefinition[] | undefined;
        for (const definition of definitions ?? []) {
            api.backgroundServices.register(definition.declaration.id, definition.runner);
        }
    },
});

const CAPTURE_SOURCES_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'captureSources',
    runtimeReceiverPaths: [['*', 'runtime']],
    project(input) {
        const definitions = input.captureSources as Readonly<Record<PluginContributionLocalId, PluginCaptureSourceDefinition>> | undefined;
        return { captureSources: Object.entries(definitions ?? {}).map(([id, definition]) => ({ ...definition.declaration,
            supportedCodecs: [...definition.declaration.supportedCodecs], id })) };
    },
    activate(input, api) {
        const definitions = input.captureSources as Readonly<Record<PluginContributionLocalId, PluginCaptureSourceDefinition>> | undefined;
        for (const [id, definition] of Object.entries(definitions ?? {})) api.captureSources.register(id, definition.runtime);
    },
});

const SECRET_SOURCES_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'secretSources',
    runtimeReceiverPaths: [['*', 'runtime']],
    project(input) {
        const definitions = input.secretSources as Readonly<Record<PluginContributionLocalId, PluginSecretSourceDefinitionV1>> | undefined;
        return { secretSources: Object.entries(definitions ?? {}).map(([id, definition]) => ({
            ...definition.declaration, id,
            ...(definition.runtime.list || definition.runtime.store || definition.runtime.verify ? { capabilities: {
                ...(definition.runtime.list ? { list: true as const } : {}),
                ...(definition.runtime.store ? { store: true as const } : {}),
                ...(definition.runtime.verify ? { verify: true as const } : {}),
            } } : {}),
        })) };
    },
    activate(input, api) {
        const definitions = input.secretSources as Readonly<Record<PluginContributionLocalId, PluginSecretSourceDefinitionV1>> | undefined;
        for (const [id, definition] of Object.entries(definitions ?? {})) api.secretSources.register(id, definition.runtime);
    },
});

const DATABASE_ENGINES_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'databaseEngines', runtimeReceiverPaths: [['*', 'runtime']],
    project(input) {
        const definitions = input.databaseEngines as Readonly<Record<string, PluginDatabaseEngineDefinitionV1>> | undefined;
        return { databaseEngines: Object.entries(definitions ?? {}).map(([id, definition]) => ({ id, ...definition.declaration,
            capabilities: definition.declaration.capabilities.map(capability => ({ ...capability })),
        })) };
    },
    activate(input, api) {
        const definitions = input.databaseEngines as Readonly<Record<string, PluginDatabaseEngineDefinitionV1>> | undefined;
        for (const [id, definition] of Object.entries(definitions ?? {})) api.databaseEngines.register(id, definition.runtime);
    },
});

const SERVICE_LAUNCH_ENVIRONMENTS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'serviceLaunchEnvironments', runtimeReceiverPaths: [['*', 'runtime']],
    project(input) {
        const definitions = input.serviceLaunchEnvironments as Readonly<Record<string, PluginServiceLaunchEnvironmentDefinitionV1>> | undefined;
        return { serviceLaunchEnvironments: Object.entries(definitions ?? {}).map(([id, definition]) => ({
            id, environmentNames: [...definition.declaration.environmentNames],
        })) };
    },
    activate(input, api) {
        const definitions = input.serviceLaunchEnvironments as Readonly<Record<string, PluginServiceLaunchEnvironmentDefinitionV1>> | undefined;
        for (const [id, definition] of Object.entries(definitions ?? {})) api.serviceLaunchEnvironments.register(id, definition.runtime);
    },
});

const PROJECT_NATIVE_ADAPTERS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'projectNativeAdapters',
    runtimeReceiverPaths: [['*', 'runtime']],
    project(input) {
        const definitions = input.projectNativeAdapters as Readonly<Record<string, PluginProjectNativeAdapterDefinitionV1>> | undefined;
        return { projectNativeAdapters: Object.entries(definitions ?? {}).map(([id, definition]) => ({
            ...definition.declaration, id, files: [...definition.declaration.files], roles: [...definition.declaration.roles],
        })) };
    },
    activate(input, api) {
        const definitions = input.projectNativeAdapters as Readonly<Record<string, PluginProjectNativeAdapterDefinitionV1>> | undefined;
        for (const [id, definition] of Object.entries(definitions ?? {})) api.projectNativeAdapters.register(id, definition.runtime);
    },
});

const HOOKS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'hooks',
    project(input) {
        const definitions = input.hooks as Readonly<Record<PluginContributionLocalId, PluginHookDefinition>> | undefined;
        return {
            hooks: Object.entries(definitions ?? {}).map(([localId, definition]) => ({
                ...definition.declaration,
                id: localId,
            })),
        };
    },
    activate(input, api) {
        const definitions = input.hooks as Readonly<Record<PluginContributionLocalId, PluginHookDefinition>> | undefined;
        for (const [localId, definition] of Object.entries(definitions ?? {})) {
            api.hooks.register(localId, definition.handler);
        }
    },
});

/**
 * The discriminated `resources` family (§3.6.1). Packaged entries stay pure
 * descriptors; a dynamic entry additionally carries its runtime producer, which
 * is stripped from the projected manifest and bound at activation. Exactly one
 * family, one author key, one projection.
 */
const RESOURCES_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'resources',
    runtimeReceiverPaths: [['*', 'runtime']],
    project(input) {
        return {
            resources: projectKeyedDeclarations('resources', input.resources).map((declaration) => {
                const { runtime: _runtime, ...rest } = declaration as Readonly<Record<string, unknown>> & {
                    runtime?: unknown;
                };
                return Object.freeze(rest);
            }),
        } as unknown as DefinePluginFamilyProjection;
    },
    activate(input, api) {
        const definitions = input.resources as Readonly<
            Record<PluginContributionLocalId, Readonly<Record<string, unknown>>>
        > | undefined;
        for (const [localId, definition] of Object.entries(definitions ?? {})) {
            if (definition.source !== 'dynamic') continue;
            const execution = definition.execution as PluginActionExecutionV2 | undefined;
            if (execution?.target === 'account') continue;
            api.resources.registerDynamicResource(
                localId,
                definition.runtime as PluginDynamicResourceRuntime,
            );
        }
    },
});

const EVENTS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'events',
    project(input) {
        const definitions = input.events as Readonly<Record<PluginContributionLocalId, PluginEventDefinition>> | undefined;
        return {
            events: Object.entries(definitions ?? {}).map(([localId, definition]) => ({
                ...definition.declaration,
                id: localId,
            })),
        };
    },
    activate(input, api) {
        const definitions = input.events as Readonly<Record<PluginContributionLocalId, PluginEventDefinition>> | undefined;
        for (const [localId, definition] of Object.entries(definitions ?? {})) {
            if ('handler' in definition) api.events.register(localId, definition.handler);
        }
    },
});

const MCP_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'mcp',
    runtimeReceiverPaths: [['servers', '*', 'runtime']],
    project(input) {
        const definitions = input.mcp as PluginMcpDefinition | undefined;
        return {
            mcp: {
                servers: Object.entries(definitions?.servers ?? {}).map(([localId, definition]) => ({
                    ...definition.declaration,
                    id: localId,
                })),
                discoverySources: Object.entries(definitions?.discoverySources ?? {}).map(([
                    localId,
                    definition,
                ]) => ({
                    ...definition.declaration,
                    id: localId,
                })),
            },
        };
    },
    activate(input, api) {
        const definitions = input.mcp as PluginMcpDefinition | undefined;
        for (const [localId, definition] of Object.entries(definitions?.servers ?? {})) {
            if ('runtime' in definition) api.mcp.registerServer(localId, definition.runtime);
        }
        for (const [localId, definition] of Object.entries(definitions?.discoverySources ?? {})) {
            api.mcp.registerDiscoverySource(localId, definition.discover);
        }
    },
});

const UI_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'ui',
    project(input) {
        return input.ui === undefined
            ? {}
            : { ui: projectUiSurfaceDefinitions(input.ui as UiAuthoringInput) };
    },
});

function runtimeDefinitionAdapter<
    TDefinition extends Readonly<{ declaration: object }>,
>(input: Readonly<{
    authorKey: keyof PluginManifestContributes;
    runtimeReceiverPaths?: readonly (readonly string[])[];
    register(api: PluginApi, localId: string, definition: TDefinition): void;
}>): DefinePluginFamilyAdapter {
    return Object.freeze({
        authorKey: input.authorKey,
        runtimeReceiverPaths: input.runtimeReceiverPaths,
        project(authorInput) {
            const definitions = authorInput[input.authorKey] as Readonly<Record<string, TDefinition>> | undefined;
            return {
                [input.authorKey]: runtimeDefinitionDeclarations(definitions ?? {}),
            } as unknown as DefinePluginFamilyProjection;
        },
        activate(authorInput, api) {
            const definitions = authorInput[input.authorKey] as Readonly<Record<string, TDefinition>> | undefined;
            for (const [localId, definition] of Object.entries(definitions ?? {})) {
                input.register(api, localId, definition);
            }
        },
    });
}

const NOTIFICATION_CHANNELS_ADAPTER = runtimeDefinitionAdapter<PluginNotificationChannelDefinition>({
    authorKey: 'notificationChannels',
    register: (api, localId, definition) => api.notifications.registerChannel(localId, definition.sender),
});
const SCM_HOSTING_PROVIDERS_ADAPTER = runtimeDefinitionAdapter<PluginScmHostingProviderDefinition>({
    authorKey: 'scmHostingProviders',
    runtimeReceiverPaths: [['*', 'runtime']],
    register: (api, localId, definition) => api.scm.registerHostingProvider(localId, definition.runtime),
});
const SCM_BACKENDS_ADAPTER = runtimeDefinitionAdapter<PluginScmBackendDefinition>({
    authorKey: 'scmBackends',
    runtimeReceiverPaths: [['*', 'runtime']],
    register: (api, localId, definition) => api.scm.registerBackend(localId, definition.runtime),
});
const CONNECTED_ACCOUNTS_RUNTIME_ADAPTER = runtimeDefinitionAdapter<PluginConnectedAccountDefinition>({
    authorKey: 'connectedAccountDescriptors',
    runtimeReceiverPaths: [['*', 'runtime'], ['*', 'accountRuntime']],
    register: (api, localId, definition) => api.connectedAccounts.register(localId, definition.runtime),
});
/** A runtime that can test a connection declares it, so an app offers the test only where it can answer. */
const CONNECTED_ACCOUNTS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    ...CONNECTED_ACCOUNTS_RUNTIME_ADAPTER,
    project(input) {
        const definitions = input.connectedAccountDescriptors as Readonly<Record<string, PluginConnectedAccountDefinition>> | undefined;
        return {
            connectedAccountDescriptors: runtimeDefinitionDeclarations(definitions ?? {}).map(declaration => {
                const definition = definitions![declaration.id]!;
                return definition.runtime?.testConnection || definition.accountRuntime?.testConnection
                    ? Object.freeze({ ...declaration,
                        capabilities: [...new Set([...declaration.capabilities ?? [], CONNECTED_ACCOUNT_CONNECTION_TEST_CAPABILITY])] })
                    : declaration;
            }),
        } as unknown as DefinePluginFamilyProjection;
    },
});
const REQUEST_INTERCEPTORS_ADAPTER = runtimeDefinitionAdapter<PluginRequestInterceptorDefinition>({
    authorKey: 'requestInterceptors',
    register: (api, localId, definition) => api.interceptors.register(localId, definition.interceptor),
});

const PROVIDERS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'providers',
    runtimeReceiverPaths: [['*', 'runtime']],
    project(input) {
        const definitions = input.providers as Readonly<
            Record<PluginContributionLocalId, PluginProviderAuthorDefinition>
        > | undefined;
        return {
            providers: Object.entries(definitions ?? {}).map(([localId, definition]) => Object.freeze({
                ...definition.declaration,
                id: localId,
            })),
        };
    },
    activate(input, api) {
        const definitions = input.providers as Readonly<
            Record<PluginContributionLocalId, PluginProviderAuthorDefinition>
        > | undefined;
        for (const [localId, definition] of Object.entries(definitions ?? {})) {
            if ('batch' in definition && definition.batch !== undefined) {
                api.providers.registerBatch(localId, definition.batch);
            }
            if (definition.requestCostParser !== undefined) {
                api.providers.registerRequestCostParser(localId, definition.requestCostParser);
            }
            if ('runtime' in definition && definition.runtime !== undefined) {
                api.providers.register(localId, definition.runtime);
            }
            for (const [format, parse] of Object.entries(definition.catalogParsers ?? {})) {
                api.providers.registerCatalogParser(localId, format, parse);
            }
            for (const [id, parse] of Object.entries(definition.usageParsers ?? {})) {
                api.providers.registerUsageParser(localId, id, parse);
            }
        }
    },
});
const VOICE_PROVIDERS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'voiceProviders',
    runtimeReceiverPaths: [['*', 'runtime']],
    project(input) {
        const definitions = input.voiceProviders as Readonly<
            Record<PluginContributionLocalId, PluginVoiceProviderDefinition>
        > | undefined;
        return {
            voiceProviders: runtimeDefinitionDeclarations(definitions ?? {}),
        };
    },
    activate(input, api) {
        const definitions = input.voiceProviders as Readonly<
            Record<PluginContributionLocalId, PluginVoiceProviderDefinition>
        > | undefined;
        for (const [localId, definition] of Object.entries(definitions ?? {})) {
            const declaration: unknown = definition.declaration;
            if (typeof declaration === 'object'
                && declaration !== null
                && 'kind' in declaration
                && declaration.kind === 'speech'
                && definition.runtime === undefined) {
                throw new TypeError(`invalid Voice provider runtime for speech '${localId}'`);
            }
            if (definition.runtime !== undefined) {
                api.voiceProviders.register(localId, definition.runtime);
            }
        }
    },
});

type ComposerAttachmentRuntimeDescriptor = NonNullable<
    ContributionRow<'composerAttachments'>['runtime']
>;
type ComposerAttachmentManifestProjection = NonNullable<
    PluginManifestContributes['composerAttachments']
>[number];
type ComposerControlManifestProjection = NonNullable<
    PluginManifestContributes['composerControls']
>[number];
type ComposerRegionManifestProjection = NonNullable<
    PluginManifestContributes['composerRegions']
>[number];

/**
 * Renderer-chain strings are ergonomic author sugar only. Every manifest
 * consumer receives the one Protocol-owned binding object; validation remains
 * at that manifest boundary rather than being copied into the SDK.
 */
function projectComposerRendererChain(
    renderer: ComposerRendererChainAuthorInput,
): Readonly<{
    renderer: string;
    fallbackRenderers?: readonly string[];
}> {
    return typeof renderer === 'string'
        ? Object.freeze({ renderer })
        : renderer;
}

function projectComposerAttachmentDisplay(
    display: ComposerAttachmentAuthorDisplay,
): Readonly<Record<string, unknown>> {
    if (display.kind !== 'surface') return display;
    return Object.freeze({
        ...display,
        renderer: projectComposerRendererChain(display.renderer),
    });
}

function projectComposerAttachmentPreview(
    preview: ComposerAttachmentAuthorPreview,
): Readonly<Record<string, unknown>> {
    if (preview.kind !== 'surface') return preview;
    return Object.freeze({
        ...preview,
        renderer: projectComposerRendererChain(preview.renderer),
    });
}

function projectComposerControlInteraction(
    interaction: ComposerControlAuthorInteraction,
): Readonly<Record<string, unknown>> {
    if (interaction.kind !== 'surface') return interaction;
    return Object.freeze({
        ...interaction,
        renderer: projectComposerRendererChain(interaction.renderer),
    });
}

function projectComposerAttachmentRuntimeDescriptor(
    runtime: ComposerAttachmentRuntime,
): ComposerAttachmentRuntimeDescriptor {
    const descriptor: {
        -readonly [TField in keyof ComposerAttachmentRuntimeDescriptor]:
            ComposerAttachmentRuntimeDescriptor[TField];
    } = {};
    if (runtime.prepareForSend !== undefined) descriptor.prepareForSend = true;
    if (runtime.resolveForDispatch !== undefined) descriptor.resolveForDispatch = true;
    if (runtime.resolveForDispatchV2 !== undefined) descriptor.resolveForDispatchV2 = true;
    if (runtime.afterMessageAccepted !== undefined) descriptor.afterMessageAccepted = true;
    return Object.freeze(descriptor);
}

function projectComposerAttachmentDefinition(
    localId: string,
    definition: PluginComposerAttachmentDefinition,
): ComposerAttachmentManifestProjection {
    const {
        runtime,
        value,
        preparedValue,
        picker,
        display,
        preview,
        ...declaration
    } = definition;
    return Object.freeze({
        ...declaration,
        id: localId,
        valueSchema: value.jsonSchema,
        ...(preparedValue === undefined ? {} : { preparedValueSchema: preparedValue.jsonSchema }),
        ...(picker === undefined ? {} : { picker: projectComposerRendererChain(picker) }),
        ...(display === undefined ? {} : { display: projectComposerAttachmentDisplay(display) }),
        ...(preview === undefined ? {} : { preview: projectComposerAttachmentPreview(preview) }),
        ...(runtime === undefined
            ? {}
            : { runtime: projectComposerAttachmentRuntimeDescriptor(runtime) }),
    });
}

function projectComposerControlDefinition(
    localId: string,
    definition: PluginComposerControlDefinition,
): ComposerControlManifestProjection {
    const { compactRenderer, interaction, ...declaration } = definition;
    return Object.freeze({
        ...declaration,
        id: localId,
        interaction: projectComposerControlInteraction(interaction),
        ...(compactRenderer === undefined
            ? {}
            : { compactRenderer: projectComposerRendererChain(compactRenderer) }),
    });
}

function projectComposerRegionDefinition(
    localId: string,
    definition: PluginComposerRegionDefinition,
): ComposerRegionManifestProjection {
    const { renderer, ...declaration } = definition;
    return Object.freeze({
        ...declaration,
        id: localId,
        renderer: projectComposerRendererChain(renderer),
    });
}

const COMPOSER_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'composer',
    runtimeReceiverPaths: [['references', '*'], ['attachments', '*', 'runtime']],
    project(input) {
        const composer = input.composer as PluginComposerDefinition | undefined;
        return {
            composerAttachments: Object.entries(composer?.attachments ?? {}).map(([localId, definition]) => (
                projectComposerAttachmentDefinition(localId, definition)
            )),
            composerControls: Object.entries(composer?.controls ?? {}).map(([localId, definition]) => (
                projectComposerControlDefinition(localId, definition)
            )),
            composerRegions: Object.entries(composer?.regions ?? {}).map(([localId, definition]) => (
                projectComposerRegionDefinition(localId, definition)
            )),
        };
    },
    activate(input, api) {
        const composer = input.composer as PluginComposerDefinition | undefined;
        for (const [localId, definition] of Object.entries(composer?.references ?? {})) {
            api.composerReferences.register(localId, definition);
        }
        for (const [localId, definition] of Object.entries(composer?.attachments ?? {})) {
            if (definition.runtime !== undefined) {
                api.composerAttachments.register(localId, definition.runtime);
            }
        }
    },
});

const TRANSCRIPT_ACTIVITIES_ADAPTER = descriptorFamilyAdapter('transcriptActivities');
const SESSION_INFO_SECTIONS_ADAPTER = descriptorFamilyAdapter('sessionInfoSections');
const SESSION_HEADER_ACTIONS_ADAPTER = descriptorFamilyAdapter('sessionHeaderActions');
const SUBJECT_KINDS_ADAPTER = descriptorFamilyAdapter('subjectKinds');
const SEARCH_PROVIDERS_ADAPTER = descriptorFamilyAdapter('searchProviders');
const MEDIA_SOURCE_ADAPTER = descriptorFamilyAdapter('mediaSource');
const BROWSER_TARGETS_ADAPTER = descriptorFamilyAdapter('browserTargets');
const BROWSER_ACTIONS_ADAPTER = descriptorFamilyAdapter('browserActions');
const SETTINGS_ADAPTER = descriptorFamilyAdapter('settings');
const EXECUTION_RUN_PROFILES_ADAPTER = descriptorFamilyAdapter('executionRunProfiles');
const ROLES_ADAPTER = descriptorFamilyAdapter('roles');
const WORKFLOWS_ADAPTER = descriptorFamilyAdapter('workflows');
const INPUT_TYPES_ADAPTER = descriptorFamilyAdapter('inputTypes');
const ATMOSPHERE_PICTURES_ADAPTER = descriptorFamilyAdapter('atmospherePictures');
const SOUNDS_ADAPTER = descriptorFamilyAdapter('sounds');
const THEMES_ADAPTER = descriptorFamilyAdapter('themes');
const REGISTRY_SOURCES_ADAPTER = descriptorFamilyAdapter('registrySources');
const BACKUP_DESTINATIONS_ADAPTER = descriptorFamilyAdapter('backupDestinations');
const DEPLOYMENT_TARGETS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'deploymentTargets',
    runtimeReceiverPaths: [['*', 'dataV1', 'database', 'runtime']],
    project(input) {
        const definitions = input.deploymentTargets as Readonly<Record<string,
            import('./deploymentTargets.js').DeploymentTargetAuthorDefinitionV1>> | undefined;
        return { deploymentTargets: Object.entries(definitions ?? {}).map(([id, definition]) => {
            if (definition.role !== 'data' || !definition.dataV1?.database) return { ...definition, id };
            const { runtime: _runtime, ...database } = definition.dataV1.database;
            return { ...definition, id, dataV1: { ...definition.dataV1, database } };
        }) };
    },
    activate(input, api) {
        const definitions = input.deploymentTargets as Readonly<Record<string,
            import('./deploymentTargets.js').DeploymentTargetAuthorDefinitionV1>> | undefined;
        for (const [id, definition] of Object.entries(definitions ?? {})) {
            if (definition.role === 'data' && definition.dataV1?.database?.runtime) {
                api.deploymentTargets.register(id, definition.dataV1.database.runtime);
            }
        }
    },
});
const HEALTH_CHECK_KINDS_ADAPTER = descriptorFamilyAdapter('healthCheckKinds');
const STORE_KINDS_ADAPTER = descriptorFamilyAdapter('storeKinds');
const MACHINE_RECIPES_ADAPTER = descriptorFamilyAdapter('machineRecipes');
const MACHINE_SETUP_PRESETS_ADAPTER = descriptorFamilyAdapter('machineSetupPresets');
const SKILLS_ADAPTER = descriptorFamilyAdapter('skills');
const BOT_TEMPLATES_ADAPTER = descriptorFamilyAdapter('botTemplates');
const CREWS_ADAPTER = descriptorFamilyAdapter('crews', true);
const DRAG_SOURCES_ADAPTER = descriptorFamilyAdapter('dragSources');
const WORK_ITEMS_ADAPTER = descriptorFamilyAdapter('workItems');
const DROP_TARGETS_ADAPTER = descriptorFamilyAdapter('dropTargets');
const NOTIFICATIONS_ADAPTER = descriptorFamilyAdapter('notifications');
const MANAGED_DEPENDENCIES_ADAPTER = descriptorFamilyAdapter('managedDependencies');
const LANGUAGE_SERVERS_ADAPTER = descriptorFamilyAdapter('languageServers');
const MACHINE_PROVISIONERS_ADAPTER = descriptorFamilyAdapter('machineProvisioners');
const ACCESS_PROVIDERS_ADAPTER = descriptorFamilyAdapter('accessProviders');
const SYSTEM_TOOLS_ADAPTER = descriptorFamilyAdapter('systemTools');
const MODEL_PACKS_ADAPTER = descriptorFamilyAdapter('modelPacks');
const OPENABLE_CONTENT_VIEWERS_ADAPTER = descriptorFamilyAdapter('openableContentViewers');
function isPluginAccountCollectionAuthorRecord(
    value: unknown,
): value is Readonly<Record<string, unknown>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Projects one executable Account Collection author definition into its static
 * manifest declaration. This is deliberately a projection only: callers keep
 * Protocol manifest admission and contract normalization at their existing
 * owners after the callback-bearing author value has been made JSON-safe.
 */
export function projectPluginAccountCollectionDeclaration(
    localId: string,
    definition: unknown,
): Readonly<Record<string, unknown>> {
    if (!isPluginAccountCollectionAuthorRecord(definition)) {
        return Object.freeze({ id: localId });
    }
    const { schema, migrations, ...declaration } = definition;
    return Object.freeze({
        ...declaration,
        id: localId,
        ...(migrations === undefined ? {} : {
            migrations: Array.isArray(migrations)
                ? migrations.map((migration) => {
                    if (!isPluginAccountCollectionAuthorRecord(migration)) return migration;
                    return Object.freeze({
                        id: migration.id,
                        fromSchemaVersion: migration.fromSchemaVersion,
                        toSchemaVersion: migration.toSchemaVersion,
                    });
                })
                : migrations,
        }),
        ...(schema === undefined ? {} : {
            schema: schema !== null && typeof schema === 'object'
                ? projectProtocolSchema(schema)
                : schema,
        }),
    });
}

/** Resolve the exact reader contract for an authored Account Collection. */
export function projectPluginAccountCollectionContractRef(
    pluginId: string,
    definition: Readonly<{ id: string }>,
): ProtocolCollectionContractRefV1 {
    const { normalized } = preparePluginAccountCollectionContractV1({
        pluginId,
        contribution: projectPluginAccountCollectionDeclaration(definition.id, definition),
    });
    const { pluginId: ownerId, collectionId, schemaVersion, contractDigest } = normalized;
    return { pluginId: ownerId, collectionId, schemaVersion, contractDigest };
}

function projectPluginAccountCollectionDeclarations(
    definitions: unknown,
): readonly Readonly<Record<string, unknown>>[] {
    if (!definitions || typeof definitions !== 'object' || Array.isArray(definitions)) return [];
    return Object.entries(definitions).map(([localId, definition]) => (
        projectPluginAccountCollectionDeclaration(localId, definition)
    ));
}
const ACCOUNT_COLLECTIONS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'accountCollections',
    project(input) {
        assertAccountCollectionDeclarationIds(input.accountCollections);
        return {
            accountCollections: projectPluginAccountCollectionDeclarations(input.accountCollections),
        } as unknown as DefinePluginFamilyProjection;
    },
});
const DAEMON_DATABASES_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'daemonDatabases',
    project: projectDaemonDatabaseDeclarations,
});
const WEBHOOKS_ADAPTER = descriptorFamilyAdapter('webhooks');
const MACHINE_ROLES_ADAPTER = descriptorFamilyAdapter('machineRoles');
const CONTRIBUTION_POINTS_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'contributionPoints',
    project(input) {
        return {
            pluginContributionPoints: projectKeyedDeclarations('contributionPoints', input.contributionPoints),
        } as unknown as DefinePluginFamilyProjection;
    },
});

/**
 * The targeted-contribution adapter is the sole boundary from helper-produced
 * author objects to the cold manifest. Trusted author values use ordinary
 * property access; the canonical manifest parser owns strict data admission
 * after this projection. Symbol-keyed helper evidence stays process-local.
 */
function projectTargetedContributionColdDeclaration(
    record: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
    return Object.fromEntries(Object.entries(record));
}

const CONTRIBUTES_TO_ADAPTER: DefinePluginFamilyAdapter = Object.freeze({
    authorKey: 'contributesTo',
    project(input) {
        const targets = input.contributesTo;
        if (targets === undefined) {
            return { targetedPluginContributions: [] } as unknown as DefinePluginFamilyProjection;
        }
        if (!isDefinePluginAuthorRecord(targets)) {
            throw new TypeError(
                "Plugin contribution family 'contributesTo' must be an object keyed by target plugin id",
            );
        }
        const contributions = Object.entries(targets).flatMap(([
            targetPluginId,
            points,
        ]) => {
            if (!isDefinePluginAuthorRecord(points)) {
                throw new TypeError(`Targeted contribution target '${targetPluginId}' must be an object keyed by contribution point id`);
            }
            return Object.entries(points).flatMap(([pointId, definitions]) => {
                if (!isDefinePluginAuthorRecord(definitions)) {
                    throw new TypeError(`Targeted contribution point '${targetPluginId}/${pointId}' must be an object keyed by contribution id`);
                }
                return Object.entries(definitions).map(([
                    localId,
                    definition,
                ]) => {
                    if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
                        throw new TypeError(`Targeted contribution '${targetPluginId}/${pointId}/${localId}' must be an object`);
                    }
                    const record = definition as Readonly<Record<string, unknown>>;
                    if (Object.hasOwn(record, 'id') || Object.hasOwn(record, 'target')) {
                        throw new TypeError(`Targeted contribution '${targetPluginId}/${pointId}/${localId}' must derive id and target from its author path`);
                    }
                    return Object.freeze({
                        ...projectTargetedContributionColdDeclaration(record),
                        id: localId,
                        target: Object.freeze({ pluginId: targetPluginId, pointId }),
                    });
                });
            });
        });
        return {
            targetedPluginContributions: Object.freeze(contributions),
        } as unknown as DefinePluginFamilyProjection;
    },
});

type DefinePluginActiveFamilyPolicy = Readonly<{
    classification: 'adapter' | 'descriptor-only';
    authorKey: string;
    inputShape: 'structured' | 'descriptor';
    adapter: DefinePluginFamilyAdapter;
}>;
type DefinePluginFamilyPolicy = DefinePluginActiveFamilyPolicy | Readonly<{
    classification: 'adapter';
    hostPrivate: true;
    authorKey?: never;
    inputShape?: never;
    adapter?: never;
}>;

/**
 * The one definePlugin family policy. Its keys are closed against the Protocol
 * catalog below; values also own accepted author keys, type classification,
 * cold projection, and generated activation.
 */
export const DEFINE_PLUGIN_FAMILY_POLICY_V2 = Object.freeze({
    actions: { classification: 'adapter', authorKey: 'actions', inputShape: 'structured', adapter: ACTIONS_ADAPTER },
    agents: { classification: 'adapter', authorKey: 'agents', inputShape: 'structured', adapter: AGENTS_ADAPTER },
    promptAssets: { classification: 'descriptor-only', authorKey: 'promptAssets', inputShape: 'structured', adapter: PROMPT_ASSETS_ADAPTER },
    backgroundServices: { classification: 'adapter', authorKey: 'backgroundServices', inputShape: 'structured', adapter: BACKGROUND_SERVICES_ADAPTER },
    captureSources: { classification: 'adapter', authorKey: 'captureSources', inputShape: 'structured', adapter: CAPTURE_SOURCES_ADAPTER },
    secretSources: { classification: 'adapter', authorKey: 'secretSources', inputShape: 'structured', adapter: SECRET_SOURCES_ADAPTER },
    databaseEngines: { classification: 'adapter', authorKey: 'databaseEngines', inputShape: 'structured', adapter: DATABASE_ENGINES_ADAPTER },
    serviceLaunchEnvironments: { classification: 'adapter', authorKey: 'serviceLaunchEnvironments', inputShape: 'structured', adapter: SERVICE_LAUNCH_ENVIRONMENTS_ADAPTER },
    projectNativeAdapters: { classification: 'adapter', authorKey: 'projectNativeAdapters', inputShape: 'structured', adapter: PROJECT_NATIVE_ADAPTERS_ADAPTER },
    hooks: { classification: 'adapter', authorKey: 'hooks', inputShape: 'structured', adapter: HOOKS_ADAPTER },
    events: { classification: 'adapter', authorKey: 'events', inputShape: 'structured', adapter: EVENTS_ADAPTER },
    'mcp.servers': { classification: 'adapter', authorKey: 'mcp', inputShape: 'structured', adapter: MCP_ADAPTER },
    'mcp.discoverySources': { classification: 'adapter', authorKey: 'mcp', inputShape: 'structured', adapter: MCP_ADAPTER },
    'ui.views': { classification: 'adapter', authorKey: 'ui', inputShape: 'structured', adapter: UI_ADAPTER },
    'ui.renderers': { classification: 'adapter', authorKey: 'ui', inputShape: 'structured', adapter: UI_ADAPTER },
    'ui.settingsGroups': { classification: 'adapter', authorKey: 'ui', inputShape: 'structured', adapter: UI_ADAPTER },
    'ui.settingsPages': { classification: 'adapter', authorKey: 'ui', inputShape: 'structured', adapter: UI_ADAPTER },
    'ui.listExtensions': { classification: 'adapter', authorKey: 'ui', inputShape: 'structured', adapter: UI_ADAPTER },
    'ui.translations': { classification: 'adapter', authorKey: 'ui', inputShape: 'structured', adapter: UI_ADAPTER },
    notificationChannels: { classification: 'adapter', authorKey: 'notificationChannels', inputShape: 'structured', adapter: NOTIFICATION_CHANNELS_ADAPTER },
    scmHostingProviders: { classification: 'adapter', authorKey: 'scmHostingProviders', inputShape: 'structured', adapter: SCM_HOSTING_PROVIDERS_ADAPTER },
    scmBackends: { classification: 'adapter', authorKey: 'scmBackends', inputShape: 'structured', adapter: SCM_BACKENDS_ADAPTER },
    connectedAccountDescriptors: { classification: 'adapter', authorKey: 'connectedAccountDescriptors', inputShape: 'structured', adapter: CONNECTED_ACCOUNTS_ADAPTER },
    requestInterceptors: { classification: 'adapter', authorKey: 'requestInterceptors', inputShape: 'structured', adapter: REQUEST_INTERCEPTORS_ADAPTER },
    'settings.fields': { classification: 'adapter', authorKey: 'settings', inputShape: 'descriptor', adapter: SETTINGS_ADAPTER },
    providers: { classification: 'adapter', authorKey: 'providers', inputShape: 'structured', adapter: PROVIDERS_ADAPTER },
    voiceProviders: { classification: 'adapter', authorKey: 'voiceProviders', inputShape: 'structured', adapter: VOICE_PROVIDERS_ADAPTER },
    composerReferences: { classification: 'adapter', authorKey: 'composer', inputShape: 'structured', adapter: COMPOSER_ADAPTER },
    composerAttachments: { classification: 'adapter', authorKey: 'composer', inputShape: 'structured', adapter: COMPOSER_ADAPTER },
    composerControls: { classification: 'descriptor-only', authorKey: 'composer', inputShape: 'structured', adapter: COMPOSER_ADAPTER },
    composerRegions: { classification: 'descriptor-only', authorKey: 'composer', inputShape: 'structured', adapter: COMPOSER_ADAPTER },
    resources: { classification: 'adapter', authorKey: 'resources', inputShape: 'descriptor', adapter: RESOURCES_ADAPTER },
    transcriptActivities: { classification: 'descriptor-only', authorKey: 'transcriptActivities', inputShape: 'descriptor', adapter: TRANSCRIPT_ACTIVITIES_ADAPTER },
    sessionInfoSections: { classification: 'descriptor-only', authorKey: 'sessionInfoSections', inputShape: 'descriptor', adapter: SESSION_INFO_SECTIONS_ADAPTER },
    sessionHeaderActions: { classification: 'descriptor-only', authorKey: 'sessionHeaderActions', inputShape: 'descriptor', adapter: SESSION_HEADER_ACTIONS_ADAPTER },
    searchProviders: { classification: 'descriptor-only', authorKey: 'searchProviders', inputShape: 'descriptor', adapter: SEARCH_PROVIDERS_ADAPTER },
    mediaSource: { classification: 'descriptor-only', authorKey: 'mediaSource', inputShape: 'descriptor', adapter: MEDIA_SOURCE_ADAPTER },
    browserTargets: { classification: 'descriptor-only', authorKey: 'browserTargets', inputShape: 'descriptor', adapter: BROWSER_TARGETS_ADAPTER },
    browserActions: { classification: 'descriptor-only', authorKey: 'browserActions', inputShape: 'descriptor', adapter: BROWSER_ACTIONS_ADAPTER },
    settings: { classification: 'descriptor-only', authorKey: 'settings', inputShape: 'descriptor', adapter: SETTINGS_ADAPTER },
    executionRunProfiles: { classification: 'descriptor-only', authorKey: 'executionRunProfiles', inputShape: 'descriptor', adapter: EXECUTION_RUN_PROFILES_ADAPTER },
    roles: { classification: 'descriptor-only', authorKey: 'roles', inputShape: 'descriptor', adapter: ROLES_ADAPTER },
    workflows: { classification: 'descriptor-only', authorKey: 'workflows', inputShape: 'descriptor', adapter: WORKFLOWS_ADAPTER },
    subjectKinds: { classification: 'descriptor-only', authorKey: 'subjectKinds', inputShape: 'descriptor', adapter: SUBJECT_KINDS_ADAPTER },
    inputTypes: { classification: 'descriptor-only', authorKey: 'inputTypes', inputShape: 'descriptor', adapter: INPUT_TYPES_ADAPTER },
    atmospherePictures: { classification: 'descriptor-only', authorKey: 'atmospherePictures', inputShape: 'descriptor', adapter: ATMOSPHERE_PICTURES_ADAPTER },
    sounds: { classification: 'descriptor-only', authorKey: 'sounds', inputShape: 'descriptor', adapter: SOUNDS_ADAPTER },
    themes: { classification: 'descriptor-only', authorKey: 'themes', inputShape: 'descriptor', adapter: THEMES_ADAPTER },
    registrySources: { classification: 'descriptor-only', authorKey: 'registrySources', inputShape: 'descriptor', adapter: REGISTRY_SOURCES_ADAPTER },
    backupDestinations: { classification: 'descriptor-only', authorKey: 'backupDestinations', inputShape: 'descriptor', adapter: BACKUP_DESTINATIONS_ADAPTER },
    deploymentTargets: { classification: 'adapter', authorKey: 'deploymentTargets', inputShape: 'structured', adapter: DEPLOYMENT_TARGETS_ADAPTER },
    devicePools: { classification: 'adapter', hostPrivate: true, authorKey: undefined, inputShape: undefined, adapter: undefined },
    healthCheckKinds: { classification: 'descriptor-only', authorKey: 'healthCheckKinds', inputShape: 'descriptor', adapter: HEALTH_CHECK_KINDS_ADAPTER },
    storeKinds: { classification: 'descriptor-only', authorKey: 'storeKinds', inputShape: 'descriptor', adapter: STORE_KINDS_ADAPTER },
    machineRecipes: { classification: 'descriptor-only', authorKey: 'machineRecipes', inputShape: 'descriptor', adapter: MACHINE_RECIPES_ADAPTER },
    machineSetupPresets: { classification: 'descriptor-only', authorKey: 'machineSetupPresets', inputShape: 'descriptor', adapter: MACHINE_SETUP_PRESETS_ADAPTER },
    skills: { classification: 'descriptor-only', authorKey: 'skills', inputShape: 'descriptor', adapter: SKILLS_ADAPTER },
    botTemplates: { classification: 'descriptor-only', authorKey: 'botTemplates', inputShape: 'descriptor', adapter: BOT_TEMPLATES_ADAPTER },
    crews: { classification: 'descriptor-only', authorKey: 'crews', inputShape: 'descriptor', adapter: CREWS_ADAPTER },
    dragSources: { classification: 'adapter', authorKey: 'dragSources', inputShape: 'descriptor', adapter: DRAG_SOURCES_ADAPTER },
    workItems: { classification: 'adapter', authorKey: 'workItems', inputShape: 'descriptor', adapter: WORK_ITEMS_ADAPTER },
    dropTargets: { classification: 'adapter', authorKey: 'dropTargets', inputShape: 'descriptor', adapter: DROP_TARGETS_ADAPTER },
    notifications: { classification: 'descriptor-only', authorKey: 'notifications', inputShape: 'descriptor', adapter: NOTIFICATIONS_ADAPTER },
    managedDependencies: { classification: 'descriptor-only', authorKey: 'managedDependencies', inputShape: 'descriptor', adapter: MANAGED_DEPENDENCIES_ADAPTER },
    languageServers: { classification: 'descriptor-only', authorKey: 'languageServers', inputShape: 'descriptor', adapter: LANGUAGE_SERVERS_ADAPTER },
    machineProvisioners: { classification: 'descriptor-only', authorKey: 'machineProvisioners', inputShape: 'descriptor', adapter: MACHINE_PROVISIONERS_ADAPTER },
    accessProviders: { classification: 'descriptor-only', authorKey: 'accessProviders', inputShape: 'descriptor', adapter: ACCESS_PROVIDERS_ADAPTER },
    systemTools: { classification: 'descriptor-only', authorKey: 'systemTools', inputShape: 'descriptor', adapter: SYSTEM_TOOLS_ADAPTER },
    modelPacks: { classification: 'descriptor-only', authorKey: 'modelPacks', inputShape: 'descriptor', adapter: MODEL_PACKS_ADAPTER },
    openableContentViewers: { classification: 'descriptor-only', authorKey: 'openableContentViewers', inputShape: 'descriptor', adapter: OPENABLE_CONTENT_VIEWERS_ADAPTER },
    accountCollections: { classification: 'descriptor-only', authorKey: 'accountCollections', inputShape: 'descriptor', adapter: ACCOUNT_COLLECTIONS_ADAPTER },
    daemonDatabases: { classification: 'descriptor-only', authorKey: 'daemonDatabases', inputShape: 'descriptor', adapter: DAEMON_DATABASES_ADAPTER },
    webhooks: { classification: 'descriptor-only', authorKey: 'webhooks', inputShape: 'descriptor', adapter: WEBHOOKS_ADAPTER },
    machineRoles: { classification: 'descriptor-only', authorKey: 'machineRoles', inputShape: 'descriptor', adapter: MACHINE_ROLES_ADAPTER },
    pluginContributionPoints: { classification: 'descriptor-only', authorKey: 'contributionPoints', inputShape: 'descriptor', adapter: CONTRIBUTION_POINTS_ADAPTER },
    targetedPluginContributions: { classification: 'descriptor-only', authorKey: 'contributesTo', inputShape: 'descriptor', adapter: CONTRIBUTES_TO_ADAPTER },
} as const satisfies Readonly<Record<string, DefinePluginFamilyPolicy>>);

type DefinePluginCatalogClosureEntry = Readonly<{
    manifestKey: string;
    allowedRuntimeRegistration: string | null;
}>;
type DefinePluginCatalogClosurePolicy = Readonly<Record<string, Readonly<{
    classification: string;
    authorKey?: string;
    inputShape?: string;
}>>>;

export function assertDefinePluginCatalogFamilyPolicyClosure(
    catalog: readonly DefinePluginCatalogClosureEntry[],
    policy: DefinePluginCatalogClosurePolicy,
): void {
    const catalogFamilies = catalog.map((entry) => entry.manifestKey);
    const policyFamilies = Object.keys(policy);
    const missingPolicies = catalogFamilies.filter((family) => !(family in policy));
    const extraPolicies = policyFamilies.filter((family) => !catalogFamilies.includes(family));
    const runtimeBearingOrNested = new Set(catalog.flatMap((entry) => (
        entry.allowedRuntimeRegistration !== null || entry.manifestKey.includes('.')
            ? [entry.manifestKey]
            : []
    )));
    const expectedAdapters = [...runtimeBearingOrNested];
    const actualAdapters = policyFamilies.filter((family) => policy[family]?.classification === 'adapter');
    const missingAdapters = expectedAdapters.filter((family) => !actualAdapters.includes(family));
    const extraAdapters = actualAdapters.filter((family) => !runtimeBearingOrNested.has(family));
    const expectedDescriptors = catalogFamilies.filter((family) => !runtimeBearingOrNested.has(family));
    const actualDescriptors = policyFamilies.filter((family) => policy[family]?.classification === 'descriptor-only');
    const missingDescriptors = expectedDescriptors.filter((family) => !actualDescriptors.includes(family));
    const extraDescriptors = actualDescriptors.filter((family) => !expectedDescriptors.includes(family));
    const duplicateCatalogFamilies = catalogFamilies.filter((family, index) => (
        catalogFamilies.indexOf(family) !== index
    ));
    if (missingPolicies.length > 0
        || extraPolicies.length > 0
        || missingAdapters.length > 0
        || extraAdapters.length > 0
        || missingDescriptors.length > 0
        || extraDescriptors.length > 0
        || duplicateCatalogFamilies.length > 0) {
        throw new Error([
            'definePlugin family policy does not close over the Protocol contribution catalog',
            ...(missingPolicies.length > 0 ? [`missing family policies: ${missingPolicies.join(', ')}`] : []),
            ...(extraPolicies.length > 0 ? [`extra family policies: ${extraPolicies.join(', ')}`] : []),
            ...(missingAdapters.length > 0 ? [`missing adapters: ${missingAdapters.join(', ')}`] : []),
            ...(extraAdapters.length > 0 ? [`extra adapters: ${extraAdapters.join(', ')}`] : []),
            ...(missingDescriptors.length > 0 ? [`missing descriptor-only policies: ${missingDescriptors.join(', ')}`] : []),
            ...(extraDescriptors.length > 0 ? [`extra descriptor-only policies: ${extraDescriptors.join(', ')}`] : []),
            ...(duplicateCatalogFamilies.length > 0
                ? [`duplicate catalog families: ${[...new Set(duplicateCatalogFamilies)].join(', ')}`]
                : []),
        ].join('; '));
    }
}

function listDefinePluginAuthorAdapters(): readonly DefinePluginFamilyAdapter[] {
    const adapters = new Map<string, DefinePluginFamilyAdapter>();
    for (const familyPolicy of Object.values(DEFINE_PLUGIN_FAMILY_POLICY_V2)) {
        if (!familyPolicy.adapter) continue;
        if (familyPolicy.adapter.authorKey !== familyPolicy.authorKey) {
            throw new Error(`definePlugin adapter for '${familyPolicy.authorKey}' declares a different author key`);
        }
        const existing = adapters.get(familyPolicy.authorKey);
        if (existing !== undefined && existing !== familyPolicy.adapter) {
            throw new Error(`definePlugin author key '${familyPolicy.authorKey}' has competing adapters`);
        }
        adapters.set(familyPolicy.authorKey, familyPolicy.adapter);
    }
    return Object.freeze([...adapters.values()]);
}

const DEFINE_PLUGIN_AUTHOR_ADAPTERS = listDefinePluginAuthorAdapters();

const DEFINE_PLUGIN_COMPOSER_COLD_FAMILY_AUTHOR_KEYS = Object.freeze({
    composerReferences: 'references',
    composerAttachments: 'attachments',
    composerControls: 'controls',
    composerRegions: 'regions',
} as const);

function isDefinePluginAuthorRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasDefinedDefinePluginAuthorFact(
    input: Readonly<Record<string, unknown>>,
    key: string,
): boolean {
    return Object.hasOwn(input, key) && input[key] !== undefined;
}

function hasDefinedDefinePluginComposerFact(
    input: Readonly<Record<string, unknown>>,
    family: keyof typeof DEFINE_PLUGIN_COMPOSER_COLD_FAMILY_AUTHOR_KEYS,
): boolean {
    const composer = input.composer;
    return isDefinePluginAuthorRecord(composer)
        && hasDefinedDefinePluginAuthorFact(
            composer,
            DEFINE_PLUGIN_COMPOSER_COLD_FAMILY_AUTHOR_KEYS[family],
        );
}

function hasDefinedDefinePluginColdContributionFact(
    input: Readonly<Record<string, unknown>>,
    family: string,
): boolean {
    if (family in DEFINE_PLUGIN_COMPOSER_COLD_FAMILY_AUTHOR_KEYS) {
        return hasDefinedDefinePluginComposerFact(
            input,
            family as keyof typeof DEFINE_PLUGIN_COMPOSER_COLD_FAMILY_AUTHOR_KEYS,
        );
    }
    const policy = DEFINE_PLUGIN_FAMILY_POLICY_V2[
        family as keyof typeof DEFINE_PLUGIN_FAMILY_POLICY_V2
    ];
    return policy?.authorKey !== undefined && hasDefinedDefinePluginAuthorFact(input, policy.authorKey);
}

function omitUndeclaredDefinePluginColdArrayFacts(
    projected: Readonly<Record<string, unknown>>,
    authorInput: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
    return Object.fromEntries(Object.entries(projected).filter(([family, value]) => (
        !Array.isArray(value)
        || value.length > 0
        || hasDefinedDefinePluginAuthorFact(authorInput, family)
    )));
}

/**
 * The Protocol schema normalizes omitted contribution families to empty arrays.
 * Cold manifest bytes deliberately retain the author-declared shape instead, so
 * exact manifest inspection can distinguish an omitted family from an explicit
 * empty declaration before sourceModule performs that normalization.
 */
function projectDefinePluginColdContributes(
    authorInput: Readonly<Record<string, unknown>>,
    composerReferences: readonly (Omit<PluginComposerReferenceDefinition, 'search' | 'resolve'> & { id: string })[],
): DefinedPluginContributes {
    const projected = Object.assign(
        { composerReferences },
        ...DEFINE_PLUGIN_AUTHOR_ADAPTERS.map((adapter) => adapter.project(authorInput)),
    ) as Readonly<Record<string, unknown>>;

    return Object.fromEntries(Object.entries(projected).flatMap(([family, value]) => {
        if (family === 'mcp' || family === 'ui') {
            const authorValue = authorInput[family];
            if (!isDefinePluginAuthorRecord(authorValue) || !isDefinePluginAuthorRecord(value)) {
                return [];
            }
            return [[family, omitUndeclaredDefinePluginColdArrayFacts(value, authorValue)]];
        }
        if (Array.isArray(value)
            && value.length === 0
            && !hasDefinedDefinePluginColdContributionFact(authorInput, family)) {
            return [];
        }
        return [[family, value]];
    })) as DefinedPluginContributes;
}

export function deriveDefinePluginDescriptorOnlyContributionFamilies(
    catalog: readonly DefinePluginCatalogClosureEntry[],
): readonly (keyof PluginManifestContributes)[] {
    assertDefinePluginCatalogFamilyPolicyClosure(catalog, DEFINE_PLUGIN_FAMILY_POLICY_V2);
    return Object.freeze([
        ...new Set(Object.values(DEFINE_PLUGIN_FAMILY_POLICY_V2).flatMap((familyPolicy) => (
            familyPolicy.inputShape === 'descriptor'
                ? [familyPolicy.authorKey as keyof PluginManifestContributes]
                : []
        ))),
    ]);
}

const DEFINE_PLUGIN_BASE_KEYS = Object.freeze([
    'id',
    'version',
    'displayName',
    'description',
    'engines',
    'runtime',
    'entrypoints',
    'brand',
    'executionTarget',
    'activation',
    'hostAccess',
    'secrets',
    'metadata',
    'setup',
] as const);
const DEFINE_PLUGIN_ALLOWED_KEYS = new Set<string>([
    ...DEFINE_PLUGIN_BASE_KEYS,
    ...DEFINE_PLUGIN_AUTHOR_ADAPTERS.map((adapter) => adapter.authorKey),
]);

function assertDefinePluginOwnKeys(input: object): void {
    for (const key of Object.keys(input)) {
        if (key === 'contributes') {
            throw new TypeError("Raw contributes is host-generated projection output and is not accepted as definePlugin author input");
        }
        if (!DEFINE_PLUGIN_ALLOWED_KEYS.has(key)) {
            throw new TypeError(`definePlugin input contains unknown field '${key}'`);
        }
    }
}

const RUNTIME_RECEIVER_PATHS_BY_AUTHOR_KEY: ReadonlyMap<string, readonly (readonly string[])[]> = (() => {
    const map = new Map<string, (readonly string[])[]>();
    for (const adapter of DEFINE_PLUGIN_AUTHOR_ADAPTERS) {
        if (!adapter.runtimeReceiverPaths?.length) continue;
        const existing = map.get(adapter.authorKey);
        if (existing) existing.push(...adapter.runtimeReceiverPaths);
        else map.set(adapter.authorKey, [...adapter.runtimeReceiverPaths]);
    }
    return map;
})();

function matchesRuntimeReceiverPath(
    receiverPaths: readonly (readonly string[])[],
    path: readonly string[],
): boolean {
    const tailLen = path.length - 1;
    for (let p = 0; p < receiverPaths.length; p += 1) {
        const receiverPath = receiverPaths[p]!;
        if (receiverPath.length !== tailLen) continue;
        let matched = true;
        for (let i = 0; i < tailLen; i += 1) {
            const segment = receiverPath[i]!;
            if (segment !== '*' && segment !== path[i + 1]) {
                matched = false;
                break;
            }
        }
        if (matched) return true;
    }
    return false;
}

function captureDefinePluginAuthorValue(
    value: unknown,
    seen = new WeakMap<object, unknown>(),
    path: string[] = [],
    receiverPaths: readonly (readonly string[])[] | undefined = undefined,
): unknown {
    if (value === null || typeof value !== 'object') return value;
    // Protocol already captured and recursively froze this schema. Keep its
    // admitted identity across author graphs rather than copying and then
    // re-admitting a complete schema for each plugin definition.
    if (isNormalizedPluginJsonSchema(value) || isOwnedProtocolComposableSchema(value)
        || isOwnedContributionPointDefinition(value)) return value;
    // Declaration data is captured here; executable receiver identity remains
    // untouched until the single registration-commit snapshot boundary.
    if (receiverPaths !== undefined && matchesRuntimeReceiverPath(receiverPaths, path)) return value;
    if (Array.isArray(value)) {
        const incumbent = seen.get(value);
        if (incumbent !== undefined) return incumbent;
        const len = value.length;
        const captured = new Array<unknown>(len);
        seen.set(value, captured);
        if (receiverPaths !== undefined) {
            for (let index = 0; index < len; index += 1) {
                path.push(String(index));
                captured[index] = captureDefinePluginAuthorValue(value[index], seen, path, receiverPaths);
                path.pop();
            }
        } else {
            for (let index = 0; index < len; index += 1) {
                captured[index] = captureDefinePluginAuthorValue(value[index], seen, path, undefined);
            }
        }
        return Object.freeze(captured);
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        // Executable class instances are opaque author receivers. Their methods
        // are captured by the owning registration boundary rather than cloned.
        return value;
    }
    const incumbent = seen.get(value);
    if (incumbent !== undefined) return incumbent;
    const captured: Record<string, unknown> = Object.create(prototype);
    seen.set(value, captured);
    const keys = Object.keys(value);
    const atRoot = path.length === 0;
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const nextReceiverPaths = atRoot ? RUNTIME_RECEIVER_PATHS_BY_AUTHOR_KEY.get(key) : receiverPaths;
        let childValue: unknown;
        if (nextReceiverPaths !== undefined) {
            path.push(key);
            childValue = captureDefinePluginAuthorValue(Reflect.get(value, key), seen, path, nextReceiverPaths);
            path.pop();
        } else {
            childValue = captureDefinePluginAuthorValue(Reflect.get(value, key), seen, path, undefined);
        }
        Object.defineProperty(captured, key, {
            value: childValue,
            enumerable: true,
            configurable: true,
            writable: true,
        });
    }
    return Object.freeze(captured);
}

function definePluginImplementation<
    const TActions extends Readonly<Record<string, PluginActionDeclaration>> = Readonly<Record<string, never>>,
    const TAgents extends Readonly<Record<string, PluginAgentDefinition>> = Readonly<Record<string, never>>,
    const TPromptAssets extends Readonly<Record<PluginContributionLocalId, PluginPromptAssetDefinition>> = Readonly<
        Record<string, never>
    >,
    const TAccountCollections extends Readonly<Record<
        PluginContributionLocalId,
        PluginAccountCollectionDefinition
    >> = Readonly<Record<PluginContributionLocalId, PluginAccountCollectionDefinition>>,
    const TPluginId extends string = string,
    const TContributionPoints extends Readonly<Record<
        PluginContributionLocalId,
        ContributionPointAuthorDefinition<readonly unknown[]>
    >> = Readonly<Record<string, never>>,
>(input: DefinePluginInput<
    TActions,
    TAgents,
    TPromptAssets,
    TAccountCollections,
    TPluginId,
    TContributionPoints
>): DefinedPlugin<
    TPluginId,
    DefinedPluginActionContracts<TPluginId, TActions>,
    DefinedContributionPointProtocolMap<TContributionPoints>
> {
    assertDefinePluginOwnKeys(input);
    const capturedInput = captureDefinePluginAuthorValue(input) as typeof input;
    const authorInput = capturedInput as Readonly<Record<string, unknown>>;
    const composerReferences = Object.entries(capturedInput.composer?.references ?? {}).map(([id, definition]) => {
        const { search: _search, resolve: _resolve, ...declaration } = definition;
        return Object.freeze({ ...captureDefinePluginAuthorValue(declaration) as typeof declaration, id });
    });
    // Capture author input now, but project descriptor bytes only when a host
    // requests them. Runtime activation does not consume a manifest projection.
    let manifest: DefinedPluginManifest | undefined;
    const readManifest = (): DefinedPluginManifest => {
        if (manifest !== undefined) return manifest;
        const contributes = projectDefinePluginColdContributes(authorInput, composerReferences);
        const projected = {
            schemaVersion: 2,
            id: capturedInput.id,
            version: capturedInput.version,
            displayName: capturedInput.displayName ?? capturedInput.id,
            ...(capturedInput.description === undefined ? {} : { description: capturedInput.description }),
            ...(capturedInput.engines === undefined ? {} : { engines: capturedInput.engines }),
            runtime: capturedInput.runtime ?? { apiVersion: 1 },
            ...(capturedInput.entrypoints === undefined ? {} : { entrypoints: capturedInput.entrypoints }),
            ...(capturedInput.brand === undefined ? {} : { brand: capturedInput.brand }),
            ...(capturedInput.executionTarget === undefined ? {} : { executionTarget: capturedInput.executionTarget }),
            ...(capturedInput.activation === undefined ? {} : { activation: capturedInput.activation }),
            ...(capturedInput.hostAccess === undefined ? {} : { hostAccess: capturedInput.hostAccess }),
            ...(capturedInput.secrets === undefined ? {} : { secrets: capturedInput.secrets }),
            contributes,
            ...(capturedInput.metadata === undefined ? {} : { metadata: capturedInput.metadata }),
        } satisfies DefinedPluginManifest;
        assertAgentRunnerDefinitions(readAuthoredAgentDefinitions(authorInput), projected.contributes.agents);
        manifest = projected;
        return manifest;
    };
    let daemonDatabases: PluginDaemonDatabaseRuntimeProjection | undefined;
    let collectionMigrations: PluginAccountCollectionMigrationRuntimeProjection | undefined;
    const readDaemonDatabases = () => daemonDatabases ??= normalizePluginDaemonDatabaseRuntimeProjection(
        authorInput.daemonDatabases,
        manifest?.contributes.daemonDatabases ?? DAEMON_DATABASES_ADAPTER.project(authorInput).daemonDatabases ?? [],
    );
    const readCollectionMigrations = () => collectionMigrations ??= normalizePluginAccountCollectionMigrationRuntimeProjection(
        projectPluginAccountCollectionMigrationRuntimeProjection(authorInput.accountCollections),
        manifest?.contributes.accountCollections ?? ACCOUNT_COLLECTIONS_ADAPTER.project(authorInput).accountCollections ?? [],
    );
    const actionContracts = projectActionContracts(capturedInput.id, authorInput.actions) as DefinedPlugin<
        TPluginId,
        DefinedPluginActionContracts<TPluginId, TActions>,
        DefinedContributionPointProtocolMap<TContributionPoints>
    >['actionContracts'];
    const contributionPoints = projectDefinedTargetedContributionPoints(
        capturedInput.id,
        capturedInput.contributionPoints,
    );
    const activate: PluginActivationModule['activate'] = async (api) => {
        for (const adapter of DEFINE_PLUGIN_AUTHOR_ADAPTERS) {
            adapter.activate?.(authorInput, api);
        }
        return await capturedInput.setup?.(api);
    };
    const activateAccount: DefinedPlugin['activateAccount'] = (api, selectedTarget) => {
        const definitions = authorInput.actions as Readonly<Record<string, PluginActionDefinition>> | undefined;
        const accountDefinitions = Object.entries(definitions ?? {}).filter(
            (entry): entry is [string, AccountPluginActionDefinition] => readActionExecution(entry[1]).target === 'account',
        );
        const targets = new Map(accountDefinitions.map(([, definition]) => [
            JSON.stringify([definition.execution.account.artifactId, definition.execution.account.exportName]), definition.execution.account,
        ]));
        const resourceDefinitions = Object.entries(capturedInput.resources ?? {}).filter(
            (entry): entry is [string, Extract<PluginResourceDefinition, { source: 'dynamic' }> & Readonly<{
                execution: Extract<PluginActionExecutionV2, { target: 'account' }>;
            }>] => entry[1].source === 'dynamic' && entry[1].execution?.target === 'account',
        );
        for (const [, definition] of resourceDefinitions) {
            const account = definition.execution.account;
            targets.set(JSON.stringify([account.artifactId, account.exportName]), account);
        }
        const authenticationDefinitions = Object.entries(capturedInput.connectedAccountDescriptors ?? {})
            .filter(([, definition]) => definition.declaration.authentication.account !== undefined);
        for (const [, definition] of authenticationDefinitions) {
            const account = definition.declaration.authentication.account!;
            targets.set(JSON.stringify([account.artifactId, account.exportName]), account);
        }
        if (!selectedTarget && targets.size > 1) {
            throw new TypeError('Multiple Account activation targets require an exact artifactId and exportName');
        }
        const target = selectedTarget ?? targets.values().next().value;
        for (const [localId, definition] of accountDefinitions) {
            if (definition.execution.account.artifactId !== target?.artifactId
                || definition.execution.account.exportName !== target.exportName) continue;
            if (typeof definition.run !== 'function') {
                throw new TypeError(`Account Action '${localId}' requires its separately declared portable activation handler`);
            }
            api.actions.register(localId, normalizeActionHandler({ ...definition, run: definition.run }),
                definition.observeRead ? { observeRead: definition.observeRead } : undefined);
        }
        for (const [localId, definition] of resourceDefinitions) {
            if (definition.execution.account.artifactId !== target?.artifactId
                || definition.execution.account.exportName !== target.exportName) continue;
            api.resources.registerDynamicResource(localId, definition.runtime);
        }
        for (const [localId, definition] of authenticationDefinitions) {
            const account = definition.declaration.authentication.account!;
            if (account.artifactId !== target?.artifactId || account.exportName !== target.exportName) continue;
            if (!definition.accountRuntime) {
                throw new TypeError(`Connected Account '${localId}' requires its separately declared portable authentication runtime`);
            }
            api.connectedAccounts.register(localId, definition.accountRuntime);
        }
    };

    return Object.freeze({
        get manifest() { return readManifest(); },
        activate,
        activateAccount,
        actionContracts,
        contributionPoints,
        get daemonDatabases() { return readDaemonDatabases(); },
        get collectionMigrations() { return readCollectionMigrations(); },
    });
}

export function definePlugin<
    const TActions extends Readonly<Record<string, PluginActionDeclaration>> = Readonly<Record<string, never>>,
    const TAgents extends Readonly<Record<string, PluginAgentDefinition>> = Readonly<Record<string, never>>,
    const TPromptAssets extends Readonly<Record<PluginContributionLocalId, PluginPromptAssetDefinition>> = Readonly<
        Record<string, never>
    >,
    const TAccountCollections extends Readonly<Record<
        PluginContributionLocalId,
        PluginAccountCollectionDefinition
    >> = Readonly<Record<PluginContributionLocalId, PluginAccountCollectionDefinition>>,
    const TPluginId extends string = string,
    const TContributionPoints extends Readonly<Record<
        PluginContributionLocalId,
        ContributionPointAuthorDefinition<readonly unknown[]>
    >> = Readonly<Record<string, never>>,
>(
    input: DefinePluginInput<
        TActions,
        TAgents,
        TPromptAssets,
        TAccountCollections,
        TPluginId,
        TContributionPoints
    >,
): DefinedPlugin<
    TPluginId,
    DefinedPluginActionContracts<TPluginId, TActions>,
    DefinedContributionPointProtocolMap<TContributionPoints>
> {
    return definePluginImplementation<
        TActions,
        TAgents,
        TPromptAssets,
        TAccountCollections,
        TPluginId,
        TContributionPoints
    >(input);
}
