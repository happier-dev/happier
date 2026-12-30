import type { PluginDatabaseEngineRuntimeV1 } from './databaseEngines.js';
import type { PluginServiceLaunchEnvironmentRuntimeV1 } from './serviceLaunchEnvironments.js';
/** @moduleRealm daemon */
import type {
    AgentCliAuthContributionV1,
    AgentConnectedAccountLaunchContributionV1,
    AgentRuntimeFactory,
    AgentRuntimeRegistrationOptions,
    AgentTerminalSurface,
} from './agentRuntime/index.js';
import type {
    ActionHandler,
    PluginClientActionHandler,
    PluginAccountActionHandler,
} from './actions/service.js';
import type {
    JsonValue,
    PluginContributionLocalId,
    PluginJsonValueV2,
    PluginReference,
} from './identity.js';
import type { BackgroundServicesRegistrationApi } from './backgroundServices.js';
import type {
    ComposerReferenceCandidatePageV1,
    ComposerReferenceResolutionV1,
} from './composerReferenceProviders.js';
import type { ComposerStagedMediaContentV1 } from './composer.js';
import type { PluginInvocationContext, PluginScopedInvocationContextV1 } from './invocation.js';
import type { Disposable } from './lifecycle.js';
import type { BackendRuntimeRegistration } from './scm/backend.js';
import type { HostingProviderRuntimeRegistration } from './scm/hostingProvider.js';
import type { ProvidersRegistrationApi } from './managed-services/contract.js';
import type {
    PluginConnectedAccountRegistrationApi,
} from './services/index.js';
import type { ConnectedAccountPortableRuntime } from './connectedAccounts.js';
import type { PluginInterceptedRequest, PluginInterceptorResult } from '@happier-dev/cli-common/plugins/http/contracts';
import type { DetectedMcpServerV1 } from './mcp.js';
import type {
    PluginMcpDiscoveredServer,
    PluginMcpGetPromptResult,
    PluginMcpPromptPage,
    PluginMcpReadResourceResult,
    PluginMcpResourcePage,
    PluginMcpResourceTemplatePage,
    PluginMcpResourceUpdatedEvent,
    PluginMcpTool,
    PluginMcpToolPage,
    PluginNotificationSendResult as NotificationSendResult,
    PluginNotificationAttachment,
    PluginDynamicResourceRuntime,
} from './services/resources.js';
import type { AgentExternalSessionsContribution } from './externalSessions.js';
import type { AgentExternalSessionObservationContribution } from './externalSessionObservation.js';
import type {
    AgentExternalSessionHooksContribution,
} from './externalSessionHooks.js';
import type {
    AgentExternalSessionTakeoverContribution,
} from './sessions/externalSessionTakeover.js';
import type { PluginUiIconTokenV1 } from './ui.js';
import type { VoiceProvidersRegistrationApi } from './voice/projections.js';
import type { PluginCaptureSourceRuntime } from './captureSources.js';
import type { PluginSecretSourceRuntimeV1 } from './secretSources.js';
import type { PluginProjectNativeAdapterRuntimeV1 } from './projectNativeAdapters.js';
import type { DeploymentTargetDatabaseRuntimeV1 } from './deploymentTargets.js';
import type { PluginDragSourceRuntime, PluginDropTargetRuntime } from './entityDragDrop.js';
import type { PluginWorkItemsRuntime } from './workItems.js';

/** SDK author projection of one exact attachment callback instance. */
export type ComposerAttachmentPrepareRequestV1<
    TDraft extends JsonValue = JsonValue,
> = Readonly<{
    sessionId: string;
    localId: string;
    attachments: readonly Readonly<{
        instanceId: string;
        key: string;
        value: TDraft;
        content?: ComposerStagedMediaContentV1;
    }>[];
}>;

/** SDK author projection of one prepare callback outcome. */
export type ComposerAttachmentPrepareOutcomeV1<
    TPrepared extends JsonValue = PluginJsonValueV2,
> =
    | Readonly<{
        instanceId: string;
        status: 'ready';
        value: TPrepared;
        content?: ComposerStagedMediaContentV1;
        presentation?: {
            label: string;
            description?: string;
            icon?: PluginUiIconTokenV1;
            tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
        };
    }>
    | Readonly<{
        instanceId: string;
        status: 'invalid' | 'unavailable' | 'failed';
        retryable: boolean;
        message?: string;
    }>;

/** SDK author projection of the exact prepare callback result batch. */
export type ComposerAttachmentPrepareResultV1<
    TPrepared extends JsonValue = PluginJsonValueV2,
> = Readonly<{
    attachments: readonly ComposerAttachmentPrepareOutcomeV1<TPrepared>[];
}>;

/** SDK author projection of one fresh pre-dispatch attachment batch. */
export type ComposerAttachmentResolveRequestV1<
    TPrepared extends JsonValue = JsonValue,
> = Readonly<{
    sessionId: string;
    localId: string;
    attachments: readonly Readonly<{
        instanceId: string;
        key: string;
        value: TPrepared;
    }>[];
}>;

/** Additive run-capable resolution payload; Session-only V1 remains unchanged. */
export type ComposerAttachmentResolveRequestV2<
    TPrepared extends JsonValue = JsonValue,
> = Readonly<{
    scope:
        | Readonly<{ kind: 'session'; sessionId: string }>
        | Readonly<{ kind: 'execution_run'; executionRunId: string }>;
    localId: string;
    attachments: readonly Readonly<{
        instanceId: string;
        key: string;
        value: TPrepared;
    }>[];
}>;

/** SDK author projection of the exact pre-dispatch resolution result batch. */
export type ComposerAttachmentResolveResultV1 = Readonly<{
    attachments: readonly (
        | Readonly<{
            instanceId: string;
            status: 'ready';
            context?: string;
            /** Host resolver guidance authored by the plugin. Put user, reference, and file content in context. */
            instruction?: string;
            data?: PluginJsonValueV2;
        }>
        | Readonly<{
            instanceId: string;
            status: 'unavailable' | 'notFound' | 'invalid' | 'failed';
            retryable: boolean;
            message?: string;
        }>
    )[];
}>;

/** SDK author projection of the post-durable-admission attachment notification batch. */
export type ComposerAttachmentMessageAcceptedV1<
    TPrepared extends JsonValue = JsonValue,
> = Readonly<{
    sessionId: string;
    localId: string;
    attachments: readonly Readonly<{
        instanceId: string;
        key: string;
        value: TPrepared;
    }>[];
}>;
export type {
    AgentExternalSessionCandidate,
    AgentExternalSessionLinkData,
    AgentExternalSessionLinkDataValue,
    AgentExternalSessionSource,
    AgentExternalSessionTranscriptItem,
    AgentExternalSessionsContribution,
    AgentExternalSessionsFailureCode,
    AgentExternalSessionsInvocation,
    AgentExternalSessionsHydrateCandidatesRequest,
    AgentExternalSessionsHydrateCandidatesResult,
    AgentExternalSessionsListCandidatesRequest,
    AgentExternalSessionsListCandidatesResult,
    AgentExternalSessionsPageTranscriptRequest,
    AgentExternalSessionsReadAfterTranscriptRequest,
    AgentExternalSessionsResult,
    AgentExternalSessionsResolvedIdentity,
    AgentExternalSessionsResolveLinkedIdentityRequest,
    AgentExternalSessionsResolveLinkIdentityRequest,
    AgentExternalSessionsResolveSourceRequest,
    AgentExternalSessionsResolveSourceResult,
    AgentExternalSessionsTranscriptPage,
} from './externalSessions.js';
export type {
    AgentExternalSessionObservationContribution,
    AgentExternalSessionObservationDescribeResourceRequest,
    AgentExternalSessionObservationObserveResourceRequest,
    AgentExternalSessionObservationReconcileLink,
    AgentExternalSessionObservationReconcileResourceRequest,
} from './externalSessionObservation.js';
export type { ActionHandler } from './actions/service.js';
export type HookHandler<TPayload extends JsonValue = JsonValue, TResult extends JsonValue | void = JsonValue | void> =
    (payload: TPayload, context: PluginInvocationContext) => TResult | Promise<TResult>;
/** @realm any */
export type PluginEventHandler<TPayload extends JsonValue = JsonValue> =
    (payload: TPayload, context: PluginInvocationContext) => void | Promise<void>;
export type PluginNotificationSendRequest = Readonly<{
    clientRequestId: string;
    deliveryId: string;
    /** Qualified plugin category for plugin-originated sends; absent for host Activity notifications. */
    categoryId?: string;
    channelId: string;
    title: string;
    body?: string;
    html?: string;
    attachments?: readonly PluginNotificationAttachment[];
    data?: JsonValue;
    /** Provider-owned saved destination, separate from notification content. */
    destination?: JsonValue;
}>;
export type PluginNotificationSendResult = NotificationSendResult;
export type PluginNotificationSender = (
    request: PluginNotificationSendRequest,
    context: PluginInvocationContext,
) => PluginNotificationSendResult | Promise<PluginNotificationSendResult>;
export interface PluginNotificationRegistrationApi {
    registerChannel(id: string, sender: PluginNotificationSender): void;
}

/** @realm daemon */
export type ComposerReferenceRuntime = Readonly<{
    search(query: string, context: PluginInvocationContext): Promise<ComposerReferenceCandidatePageV1>;
    resolve(candidateId: string, context: PluginInvocationContext): Promise<ComposerReferenceResolutionV1>;
}>;
/** @realm daemon */
export interface ComposerReferencesRegistrationApi {
    register(id: string, runtime: ComposerReferenceRuntime): void;
}

/** @realm daemon */
export type ComposerAttachmentRuntime<
    TDraft extends JsonValue = JsonValue,
    TPrepared extends JsonValue = TDraft,
> = Readonly<{
    prepareForSend?(
        request: ComposerAttachmentPrepareRequestV1<TDraft>,
        context: PluginInvocationContext,
    ): Promise<ComposerAttachmentPrepareResultV1<TPrepared>>;
    resolveForDispatch?(
        request: ComposerAttachmentResolveRequestV1<TPrepared>,
        context: PluginInvocationContext,
    ): Promise<ComposerAttachmentResolveResultV1>;
    resolveForDispatchV2?(
        request: ComposerAttachmentResolveRequestV2<TPrepared>,
        context: PluginScopedInvocationContextV1,
    ): Promise<ComposerAttachmentResolveResultV1>;
    /** Best-effort post-durable-admission notification; it receives only sessionId plus localId. */
    afterMessageAccepted?(
        event: ComposerAttachmentMessageAcceptedV1<TPrepared>,
        context: PluginInvocationContext,
    ): Promise<void>;
}>;
/** @realm daemon */
export interface ComposerAttachmentsRegistrationApi {
    register(id: string, runtime: ComposerAttachmentRuntime): void;
}

export type HostingProviderRuntime = Omit<HostingProviderRuntimeRegistration, 'id'>;
export type BackendRuntime = Omit<BackendRuntimeRegistration, 'id'>;
export interface PluginScmRegistrationApi {
    registerHostingProvider(id: string, runtime: HostingProviderRuntime): void;
    registerBackend(id: string, runtime: BackendRuntime): void;
}

export type PluginMcpListToolsRequest = Readonly<{ cursor?: string; limit?: number }>;
export type PluginMcpListToolsResult = PluginMcpToolPage;
export type PluginMcpToolCallRequest = Readonly<{ name: string; input: JsonValue }>;
export type PluginMcpPageRequest = Readonly<{ cursor?: string }>;
export type PluginMcpReadResourceRequest = Readonly<{ uri: string }>;
export type PluginMcpSubscribeResourceRequest = Readonly<{ uri: string }>;
export type PluginMcpGetPromptRequest = Readonly<{ name: string; args?: Readonly<Record<string, string>> }>;
export type PluginMcpToolCallContent =
    | Readonly<{ kind: 'text'; text: string }>
    | Readonly<{ kind: 'resource'; resource: PluginReference; contentType?: string }>
    | Readonly<{ kind: 'json'; value: JsonValue }>;
export type PluginMcpToolCallResult = Readonly<{
    content: readonly PluginMcpToolCallContent[];
    isError?: boolean;
}>;
export interface PluginMcpServerRuntime extends Disposable {
    listTools(request: PluginMcpListToolsRequest, context: PluginInvocationContext, options?: { signal?: AbortSignal }): Promise<PluginMcpToolPage>;
    callTool(request: PluginMcpToolCallRequest, context: PluginInvocationContext, options?: { signal?: AbortSignal }): Promise<PluginMcpToolCallResult>;
    listResources(request: PluginMcpPageRequest, context: PluginInvocationContext, options?: { signal?: AbortSignal }): Promise<PluginMcpResourcePage>;
    listResourceTemplates(request: PluginMcpPageRequest, context: PluginInvocationContext, options?: { signal?: AbortSignal }): Promise<PluginMcpResourceTemplatePage>;
    readResource(request: PluginMcpReadResourceRequest, context: PluginInvocationContext, options?: { signal?: AbortSignal }): Promise<PluginMcpReadResourceResult>;
    subscribeResource(
        request: PluginMcpSubscribeResourceRequest,
        listener: (event: PluginMcpResourceUpdatedEvent) => void | Promise<void>,
        context: PluginInvocationContext,
        options?: { signal?: AbortSignal },
    ): Promise<Disposable>;
    listPrompts(request: PluginMcpPageRequest, context: PluginInvocationContext, options?: { signal?: AbortSignal }): Promise<PluginMcpPromptPage>;
    getPrompt(request: PluginMcpGetPromptRequest, context: PluginInvocationContext, options?: { signal?: AbortSignal }): Promise<PluginMcpGetPromptResult>;
}
export type PluginMcpDiscoveryRequest = Readonly<{
    query?: string;
    cursor?: string;
    limit?: number;
    sessionId?: string;
    accountId?: string | null;
    workspaceId?: string | null;
    directory?: string | null;
}>;
export type PluginMcpDiscoveredEndpoint = Readonly<{
    id: string;
    name: string;
    kind: 'http' | 'sse';
    url: string;
}>;
export type PluginMcpDiscoveryResult = Readonly<{
    items: readonly PluginMcpDiscoveredServer[];
    nextCursor?: string;
    endpoints?: readonly PluginMcpDiscoveredEndpoint[];
    /** Native configuration for Found/adoption; values are never returned. */
    detectedServers?: readonly DetectedMcpServerV1[];
    warnings?: readonly Readonly<{
        code: 'read_failed' | 'parse_failed' | 'unsupported';
        path?: string;
        detail?: string;
    }>[];
}>;
export type PluginMcpDiscoveryHandler = (
    request: PluginMcpDiscoveryRequest,
    context: PluginInvocationContext,
) => PluginMcpDiscoveryResult | Promise<PluginMcpDiscoveryResult>;
export interface PluginMcpRegistrationApi {
    registerServer(id: string, runtime: PluginMcpServerRuntime): void;
    registerDiscoverySource(
        id: string,
        discover: PluginMcpDiscoveryHandler,
    ): void;
}

export type { PluginInterceptedRequest, PluginInterceptorResult } from '@happier-dev/cli-common/plugins/http/contracts';
export type PluginRequestInterceptor = (request: PluginInterceptedRequest, context: PluginInvocationContext) =>
    PluginInterceptorResult | Promise<PluginInterceptorResult>;
export interface PluginInterceptorRegistrationApi { register(id: string, interceptor: PluginRequestInterceptor): void }

/** @realm any */
export interface ResourcesRegistrationApi {
    /**
     * Bind the runtime producer for one manifest-declared dynamic resource
     * (`contributes.resources[].source === 'dynamic'`). Packaged resources are
     * package bytes and must not be registered.
     */
    registerDynamicResource(
        localId: PluginContributionLocalId,
        runtime: PluginDynamicResourceRuntime,
    ): void;
}

export type PluginCleanup = () => void | Promise<void>;

/** The daemon/root activation API. */
export interface PluginApi {
    readonly actions: {
        register<I extends JsonValue = JsonValue, O extends JsonValue | void = JsonValue | void>(
            id: string,
            handler: ActionHandler<I, O>,
            options?: Readonly<{ observeRead?: import('./actions/contracts.js').PluginActionReadObserver<I> }>,
        ): void;
    };
    readonly hooks: { register(id: string, handler: HookHandler): void };
    readonly events: { register<TPayload extends JsonValue = JsonValue>(subscriptionId: string, handler: PluginEventHandler<TPayload>): void };
    readonly agents: {
        register(
            id: string,
            factory: AgentRuntimeFactory,
            options?: AgentRuntimeRegistrationOptions,
        ): void;
        /**
         * Registers the focused auth interpretation for a declarative Agent
         * whose runtime remains host-owned (for example an ACP Agent).
         */
        registerCliAuth(id: string, contribution: AgentCliAuthContributionV1): void;
        /** Registers launch and continuity facts for a host-owned Agent runtime. */
        registerConnectedAccountLaunch(id: string, contribution: AgentConnectedAccountLaunchContributionV1): void;
        registerTerminal(id: string, contribution: AgentTerminalSurface): void;
        registerExternalSessions(id: string, contribution: AgentExternalSessionsContribution): void;
        registerExternalSessionHooks(
            id: string,
            contribution: AgentExternalSessionHooksContribution,
        ): void;
        registerExternalSessionObservation(
            id: string,
            contribution: AgentExternalSessionObservationContribution,
        ): void;
        registerExternalSessionTakeover(
            id: string,
            contribution: AgentExternalSessionTakeoverContribution,
        ): void;
    };
    readonly notifications: PluginNotificationRegistrationApi;
    readonly connectedAccounts: PluginConnectedAccountRegistrationApi;
    readonly providers: ProvidersRegistrationApi;
    readonly scm: PluginScmRegistrationApi;
    readonly mcp: PluginMcpRegistrationApi;
    readonly interceptors: PluginInterceptorRegistrationApi;
    readonly voiceProviders: VoiceProvidersRegistrationApi;
    readonly composerReferences: ComposerReferencesRegistrationApi;
    readonly composerAttachments: ComposerAttachmentsRegistrationApi;
    readonly resources: ResourcesRegistrationApi;
    readonly backgroundServices: BackgroundServicesRegistrationApi;
    readonly captureSources: { register(id: string, runtime: PluginCaptureSourceRuntime): void };
    readonly secretSources: { register(id: string, runtime: PluginSecretSourceRuntimeV1): void };
    readonly databaseEngines: { register<TConnection>(id: string, runtime: PluginDatabaseEngineRuntimeV1<TConnection>): void };
    readonly serviceLaunchEnvironments: { register(id: string, runtime: PluginServiceLaunchEnvironmentRuntimeV1): void };
    readonly projectNativeAdapters: { register(id: string, runtime: PluginProjectNativeAdapterRuntimeV1): void };
    readonly deploymentTargets: { register(id: string, runtime: DeploymentTargetDatabaseRuntimeV1): void };
}

/**
 * The client-artifact activation API. Client targets may register only the
 * two manifest families the catalog authorizes in a client realm.
 * @realm client
 */
export interface PluginClientApi {
    readonly workItems: { register(id: 'work-items', runtime: PluginWorkItemsRuntime): void };
    readonly dragSources: { register(id: string, runtime: PluginDragSourceRuntime): void };
    readonly dropTargets: { register(id: string, runtime: PluginDropTargetRuntime): void };
    readonly actions: {
        register<I extends JsonValue = JsonValue, O extends JsonValue | void = JsonValue | void>(
            id: string,
            handler: PluginClientActionHandler<I, O>,
        ): void;
    };
    readonly voiceProviders: VoiceProvidersRegistrationApi;
}

/** Portable Account artifact uses the same activate(api) registration ABI. @realm any */
export interface PluginAccountApi {
    readonly providers: Pick<ProvidersRegistrationApi, 'registerCatalogParser' | 'registerUsageParser'>;
    readonly resources: ResourcesRegistrationApi;
    readonly connectedAccounts: {
        register(id: string, runtime: ConnectedAccountPortableRuntime): void;
    };
    readonly actions: {
        register<I extends JsonValue = JsonValue, O extends JsonValue | void = JsonValue | void>(
            id: string, handler: PluginAccountActionHandler<I, O>,
            options?: Readonly<{ observeRead?: import('./actions/contracts.js').PluginActionReadObserver<I, import('./actions/contracts.js').PluginAccountActionContext> }>,
        ): void;
    };
}

/** @realm any */
export type PluginAccountActivationModule = Readonly<{
    activate(api: PluginAccountApi): void | PluginCleanup | Promise<void | PluginCleanup>;
}>;

/** @realm any */
export type PluginActivationModule = Readonly<{
    activate(api: PluginApi): void | PluginCleanup | Promise<void | PluginCleanup>;
}>;

/**
 * The ordinary activation ABI for one exact client artifact/module target.
 * It names only `PluginClientApi`, so it shares that owner's client realm
 * rather than this module's daemon default.
 * @realm client
 */
export type PluginClientActivationModule = Readonly<{
    activate(api: PluginClientApi): void | PluginCleanup | Promise<void | PluginCleanup>;
}>;
