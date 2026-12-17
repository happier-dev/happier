/** @moduleRealm daemon */
import { ManagedServiceLocalIdSchema as canonicalManagedServiceLocalIdSchema } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ManagedServiceLocalId, PluginContributionLocalId } from '@happier-dev/protocol/plugins/manifest';
import type {
    ManagedExecutableRef,
    ProviderCatalogProbeModelV1,
    ProviderConnectionId,
    ProviderModelLoadStateV1,
} from '@happier-dev/protocol';
import type { PluginContributionIdentity as PluginContributionIdentityV1 } from '../manifest.js';

import type {
    ConnectedAccountMaterializationRequest,
    ConnectedAccountPurposeId,
    ConnectedAccountsService,
} from '../connectedAccounts.js';
import type { PluginDiagnosticData } from '../diagnostics.js';
import type { Disposable, PluginCancellationOptions } from '../lifecycle.js';
import type { AgentNativeLaunchQualifier } from '../exec.js';
import type { PluginExecSpawnRequest } from '../services/io.js';
import type { HttpMethod } from '../services/io.js';
import type { ProviderBatchOperationV1, ProviderBatchResultV1 } from '@happier-dev/protocol/providers/contributions';
import type { JsonValue } from '../identity.js';
import type { PluginInvocationContext } from '../invocation.js';
import type { PluginProjectNativeFailureV1 } from '../projectNativeAdapters.js';
import type { ProviderUsageParseResultInputV1 } from '@happier-dev/protocol/providers/contributions';

export type ProviderLocalId = PluginContributionLocalId;
export const ManagedServiceLocalIdSchema: Readonly<{
    parse(value: unknown): ManagedServiceLocalId;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: ManagedServiceLocalId }>
        | Readonly<{ success: false; error: unknown }>;
}> = canonicalManagedServiceLocalIdSchema;
export type { ManagedServiceLocalId };
/**
 * Canonical admission rule for an endpoint exposed by a managed or attached
 * service. Authors consume this projection instead of carrying a second URL
 * parser alongside the daemon supervisor.
 */
export { readManagedServiceEndpointUrl } from '@happier-dev/protocol/plugins/managedServiceEndpointUrl';
export type {
    ManagedServiceEndpointHostPolicy,
    ManagedServiceEndpointUrlFacts,
    ManagedServiceEndpointUrlRejection,
    ManagedServiceEndpointUrlResult,
} from '@happier-dev/protocol';
export { ManagedDependencyDescriptorSchema } from '../managedDependencies.js';
export type { ManagedDependencyDescriptor } from '../managedDependencies.js';
/** @realm any */
export type {
    ManagedExecutableRef,
    PluginManagedDependencyContributionV2 as ManagedDependencyContribution,
} from '@happier-dev/protocol';
export type { ConnectedAccountMaterializationRequest } from '../connectedAccounts.js';
export type { ConnectedAccountsService } from '../connectedAccounts.js';
export type ExecSpawnRequest = PluginExecSpawnRequest;

export type ManagedDependencyStatus =
    | Readonly<{ state: 'missing'; id: PluginContributionLocalId; supported: true }>
    | Readonly<{
        state: 'ready';
        id: PluginContributionLocalId;
        version: string;
        sourceId: string;
        executable?: ManagedExecutableRef;
    }>
    | Readonly<{
        state: 'updateAvailable';
        id: PluginContributionLocalId;
        version: string;
        availableVersion: string;
        sourceId: string;
        executable?: ManagedExecutableRef;
    }>
    | Readonly<{
        state: 'unsupported' | 'failed';
        id: PluginContributionLocalId;
        code: string;
    }>;

export type ManagedDependencyReady = Extract<
    ManagedDependencyStatus,
    Readonly<{ state: 'ready' }>
>;

export interface ManagedDependenciesService {
    status(
        id: PluginContributionLocalId,
        options?: PluginCancellationOptions,
    ): Promise<ManagedDependencyStatus>;
    ensure(
        id: PluginContributionLocalId,
        options?: PluginCancellationOptions,
    ): Promise<ManagedDependencyReady>;
    update(
        id: PluginContributionLocalId,
        options?: PluginCancellationOptions,
    ): Promise<ManagedDependencyReady>;
    remove(
        id: PluginContributionLocalId,
        options?: PluginCancellationOptions,
    ): Promise<void>;
}

export type ManagedServiceClientAccess =
    | Readonly<{ kind: 'none' }>
    | Readonly<{
        kind: 'hostBearer';
        injectEnvironmentKey: string;
        headerName: string;
        scheme: 'Bearer';
    }>
    | Readonly<{
        kind: 'hostBasic';
        username: string;
        injectPasswordEnvironmentKey: string;
    }>;

/**
 * Client access for a service the host attaches to rather than owns.
 *
 * A host-minted credential is meaningless here: nobody injected it into the
 * listening process. The only credential that can authenticate an attached
 * server is one its operator already chose, which the user records in a
 * settings field declared with `secret: { custody: 'daemon' }`.
 * `declaredSecretBasic` names that field; the host resolves it from the
 * daemon-local secret store, applies it to every request and to the health
 * probe, and never returns it to the plugin. The
 * plugin therefore declares *which* credential authenticates the server and
 * never handles the value, so authenticating to a server stays one host-owned
 * implementation instead of one per calling surface.
 */
export type ManagedServiceAttachClientAccess =
    | Readonly<{ kind: 'none' }>
    | Readonly<{
        kind: 'declaredSecretBasic';
        /** Defaults to `''` — the empty Basic username some servers expect. */
        username?: string;
        passwordSecretId: string;
    }>;

export type ManagedServiceRequest = Readonly<{
    pathAndQuery: string;
    method?: HttpMethod;
    headers?: Readonly<Record<string, string>>;
    body?: Uint8Array;
    /** Open-ended access closes with the owning scope; omitted for finite requests. */
    interactive?: true;
    /**
     * Bounds request establishment through validated response headers. After
     * headers arrive, caller cancellation owns a finite response body.
     * Explicitly interactive bodies also close with the owning scope.
     * Omission leaves establishment under that same caller/handle lifetime;
     * an ordinary native prompt has no implicit managed HTTP deadline.
     */
    timeoutMs?: number;
    signal?: AbortSignal;
}>;

export type ManagedServiceResponse = Readonly<{
    ok: boolean;
    status: number;
    statusText: string;
    headers: Readonly<Record<string, string>>;
    /** Portable reader subset of a native byte stream; no DOM globals required. */
    body: Readonly<{
        cancel(reason?: unknown): Promise<void>;
        getReader(): Readonly<{
            read(): Promise<
                | Readonly<{ done: false; value: Uint8Array }>
                | Readonly<{ done: true; value?: Uint8Array }>
            >;
            cancel(reason?: unknown): Promise<void>;
            releaseLock(): void;
        }>;
    }> | null;
}>;

export type ManagedServiceMaterializationInjection =
    | Readonly<{
        kind: 'environment';
        targetEnvironmentKeysByMaterializedKey: Readonly<Record<string, string>>;
    }>
    | Readonly<{
        kind: 'httpHeaders';
        target: 'healthRequests' | 'providerRequests' | 'healthAndProviderRequests';
    }>
    | Readonly<{
        kind: 'files';
        pathsByFileId: Readonly<
            Record<string, Readonly<{ environmentKey: string }>>
        >;
    }>;

export type ManagedServiceCredentialBinding = Readonly<{
    purpose: ConnectedAccountPurposeId;
    request: ConnectedAccountMaterializationRequest;
    injection: ManagedServiceMaterializationInjection;
}>;

export type ManagedServiceHttpHealthJsonPropertyRequirement =
    | 'true'
    | 'nonEmptyString'
    | 'nonNegativeInteger'
    | 'array'
    | 'object';

export type ManagedServiceHttpHealthResponse = Readonly<{
    kind: 'jsonObject';
    required: Readonly<Record<
        string,
        ManagedServiceHttpHealthJsonPropertyRequirement
    >>;
}>;

export type ManagedServiceHttpHealthAlternative = Readonly<{
    target: Readonly<{ kind: 'servicePath'; path: string }>;
    response: ManagedServiceHttpHealthResponse;
}>;

export type ManagedServiceHealthCheck =
    | Readonly<{ kind: 'none' }>
    | Readonly<{
        kind: 'http';
        target?: Readonly<{ kind: 'servicePath'; path: string }>;
        /**
         * Ordered shaped probes sharing this health check's one timeout and
         * authenticated request context. Mutually exclusive with `target`.
         */
        alternatives?: readonly ManagedServiceHttpHealthAlternative[];
        headers?: Readonly<Record<string, string>>;
        timeoutMs?: number;
    }>
    | Readonly<{
        kind: 'command';
        executable: ManagedExecutableRef;
        args?: readonly string[];
        timeoutMs?: number;
    }>;

export type ManagedServiceSpec = Readonly<{
    id: ManagedServiceLocalId;
    credentialBindings?: readonly ManagedServiceCredentialBinding[];
    healthCheck?: ManagedServiceHealthCheck;
    startupTimeoutMs?: number;
    healthPolicy?: Readonly<{
        intervalMs: number;
        consecutiveFailures: number;
    }>;
}> & (
    | Readonly<{
        mode: Readonly<{
            kind: 'spawn';
            launch: ExecSpawnRequest;
            endpoint:
                | Readonly<{ kind: 'none' }>
                | Readonly<{
                    kind: 'detectAfterLaunch';
                    minimumConfidence?: 'high' | 'medium' | 'low';
                }>
                | Readonly<{
                    kind: 'assignAndInject';
                    host?: '127.0.0.1' | '::1';
                    port:
                        | Readonly<{
                            kind: 'fixed';
                            port: number;
                            onCollision?: 'fail' | 'fallback';
                        }>
                        | Readonly<{
                            kind: 'allocated';
                            preferredPort?: number;
                            onCollision?: 'fail' | 'fallback';
                        }>;
                    inject?: Readonly<{
                        argument?: string;
                        portEnvironmentKey?: string;
                        baseUrlEnvironmentKey?: string;
                    }>;
                }>;
        }>;
        /**
         * Injects a host-owned Connected Account request-auth document path.
         * Capability mode binds one operation. Consumer-access mode gives a
         * connection-machine shared service a current census of independent
         * opaque bearers and their exact capability paths. The author declares
         * `managedRuntime.sharing: 'connectionMachine'` for this mode. The
         * private census is `{v:1, consumers:[{token, capabilityPath, purposes}]}`;
         * purposes are qualified Connected Account purpose references. Read
         * current authority for every request; the process hostBearer is only
         * management/health access, never a consumer grant. After removing a
         * consumer, the host POSTs `{token}` to
         * `/_happier/consumer-access/settle` with that management bearer. Return
         * 200 only after cancelling and settling that consumer's complete
         * HTTP, streaming and WebSocket lifetimes; retained tokens return 409.
         * The author declares only the child environment destination; the host owns all authority
         * and releases each consumer independently.
         */
        requestAuth?: Readonly<{
            kind: 'connectedAccountCapabilityPath' | 'connectedAccountConsumerAccessPath';
            injectEnvironmentKey: string;
        }>;
        clientAccess?: ManagedServiceClientAccess;
        durableLog?: Readonly<{ enabled: boolean; keepCount?: number }>;
    }>
    | Readonly<{
        mode: Readonly<{
            kind: 'native';
            launch: ExecSpawnRequest;
            instance: ManagedServiceNativeInstanceV1;
        }>;
        clientAccess?: never;
        durableLog?: never;
    }>
    | Readonly<{
        mode: Readonly<{ kind: 'attach'; baseUrl: string }>;
        clientAccess?: ManagedServiceAttachClientAccess;
        durableLog?: never;
    }>
);

export type ManagedServiceNativeInstanceV1 = Readonly<{
    adapter: PluginContributionIdentityV1;
    nativeResourceId: string;
}>;

export type ManagedServiceNativeObservationV1 = Readonly<import('@happier-dev/protocol/local/services/nativeStateV1').ManagedServiceNativeStateV1 & {
    endpoint: string | null;
    /** Source-reported clocks/counters, never host process totals or synthesized uptime. */
    accounting?: import('@happier-dev/protocol').MachineServiceNativeRuntimeFactsV1['accounting'];
    healthSince?: import('@happier-dev/protocol').MachineServiceNativeRuntimeFactsV1['healthSince'];
}>;

export type { ManagedServiceNativeLogCursorV1, ManagedServiceNativeLogPageV1, ManagedServiceNativeLogReadV1,
    ManagedServiceNativeLogResultV1, ManagedServiceUnavailableReasonV1 } from '@happier-dev/protocol';

/** Native push owned by one visible host demand; dispose joins native settlement. */
export type ManagedServiceNativeLogWatchV1 = Readonly<{
    kind: 'watch';
    maxBytes: number;
    cursor?: import('@happier-dev/protocol').ManagedServiceNativeLogCursorV1;
    signal?: AbortSignal;
    emit(result: import('@happier-dev/protocol').ManagedServiceNativeLogResultV1): void;
}>;

export interface ManagedServiceNativeLifecycleV1 {
    /** Explicit host adoption only. Original native source coordinates, never reconstructed YAML or values. */
    composeSource?(instance: ManagedServiceNativeInstanceV1, options?: PluginCancellationOptions,
        context?: PluginInvocationContext): Promise<Readonly<{ kind: 'ready'; source: Readonly<{
            projectName: string; engineId: string; workingDirectory: string;
            configFiles: readonly string[]; containerIds: readonly string[];
        }> }> | PluginProjectNativeFailureV1>;
    /** Passive, demand-owned discovery on this exact Machine; no Project root is implied. */
    discover?(machine: Readonly<{ serverId: string; machineId: string }>, options?: PluginCancellationOptions,
        context?: PluginInvocationContext): Promise<Readonly<{
        kind: 'ready' | 'partial';
        candidates: readonly Readonly<{
            instance: ManagedServiceNativeInstanceV1;
            name: string;
            observation: ManagedServiceNativeObservationV1;
        }>[];
        failures: readonly PluginProjectNativeFailureV1[];
    }> | PluginProjectNativeFailureV1>;
    /** Project-native hosts supply admitted services as the additive third argument.
     * Existing resource-only adapters may ignore it; it is never serialized or plugin-supplied.
     */
    inspect(instance: ManagedServiceNativeInstanceV1, options?: PluginCancellationOptions, context?: PluginInvocationContext): Promise<ManagedServiceNativeObservationV1>;
    /** The adapter's own control admission for this exact instance. Hosts offer
     * start/stop/restart only where it answers true; omission means every
     * declared control method applies to every instance. */
    controls?(instance: ManagedServiceNativeInstanceV1): Readonly<{ start: boolean; stop: boolean; restart: boolean }>;
    /** Controls the existing admitted resource; never recreates it or runs a Project launcher. */
    start?(instance: ManagedServiceNativeInstanceV1, options?: PluginCancellationOptions,
        context?: PluginInvocationContext): Promise<ManagedServiceNativeObservationV1 | PluginProjectNativeFailureV1>;
    restart?(instance: ManagedServiceNativeInstanceV1, options?: PluginCancellationOptions,
        context?: PluginInvocationContext): Promise<ManagedServiceNativeObservationV1 | PluginProjectNativeFailureV1>;
    /** One requested batch, not a sampler. Unknown native facts remain null. */
    accounting?(instances: readonly ManagedServiceNativeInstanceV1[], options?: PluginCancellationOptions,
        context?: PluginInvocationContext): Promise<Readonly<{
        kind: 'sample';
        samples: readonly Readonly<{
            instance: ManagedServiceNativeInstanceV1;
            cpuPercent: number | null;
            memoryBytes: number | null;
        }>[];
    }> | PluginProjectNativeFailureV1>;
    /** Bounded on-demand output for this admitted generation. Healthy/unchanged
     * inspection never reads logs. Omission leaves native lifecycle intact.
     * Caller cancellation/final release cancels the watch; disposal joins native settlement.
     */
    logs?: {
        (instance: ManagedServiceNativeInstanceV1, request: import('@happier-dev/protocol').ManagedServiceNativeLogReadV1,
            context?: PluginInvocationContext): Promise<import('@happier-dev/protocol').ManagedServiceNativeLogResultV1>;
        (instance: ManagedServiceNativeInstanceV1, request: ManagedServiceNativeLogWatchV1,
            context?: PluginInvocationContext): Promise<Disposable>;
    };
    /** Person-requested command or interactive shell inside one member of this
     * exact resource. The adapter validates `service` against the resource's
     * own members (required when it has several) and returns the literal launch;
     * the host admits, authorizes and spawns it. Omission leaves exec/shell unsupported.
     */
    serviceExec?(instance: ManagedServiceNativeInstanceV1, request: Readonly<
        | { kind: 'command'; service?: string; argv: readonly string[] }
        | { kind: 'shell'; service?: string }>,
        options?: PluginCancellationOptions, context?: PluginInvocationContext,
    ): Promise<Readonly<{ kind: 'ready'; launch: ExecSpawnRequest }> | PluginProjectNativeFailureV1>;
    /** Refusals use the same typed failure as Start and Restart. */
    stop(instance: ManagedServiceNativeInstanceV1, options?: PluginCancellationOptions, context?: PluginInvocationContext): Promise<Readonly<{
        status: 'stopped' | 'accepted' | 'termination_incomplete';
    }> | PluginProjectNativeFailureV1>;
}

export type ManagedServiceSnapshot = Readonly<{
    id: ManagedServiceLocalId;
    state:
        | 'starting'
        | 'running'
        | 'detecting'
        | 'healthy'
        | 'unhealthy'
        | 'stopping'
        | 'stopped'
        | 'failed';
    mode: 'spawn' | 'attach' | 'native';
    /** Native readiness is independent of an observed HTTP address. */
    readiness?: ManagedServiceNativeObservationV1['readiness'];
    nativePhase?: ManagedServiceNativeObservationV1['phase'];
    nativeDisplayName?: ManagedServiceNativeObservationV1['displayName'];
    nativeComposeServices?: ManagedServiceNativeObservationV1['composeServices'];
    /**
     * The validated base URL required by endpoint-producing contracts such as
     * MCP discovery: a loopback `http:` address for a service the host spawned,
     * or the `http:`/`https:` address the user declared for a server they run
     * themselves. Authentication and process custody are never encoded in this
     * value.
     */
    baseUrl: string | null;
    startedAtMs: number | null;
    lastHealthyAtMs: number | null;
    diagnostics: readonly PluginDiagnosticData[];
    diagnosticsTruncated: boolean;
}>;

export interface ManagedServiceHandle extends Disposable {
    snapshot(): ManagedServiceSnapshot;
    observe(listener: (snapshot: ManagedServiceSnapshot) => void): Disposable;
    waitUntilHealthy(
        options?: Readonly<{ timeoutMs?: number; signal?: AbortSignal }>,
    ): Promise<ManagedServiceSnapshot>;
    request(request: ManagedServiceRequest): Promise<ManagedServiceResponse>;
    stop(
        options?: PluginCancellationOptions,
    ): Promise<Readonly<{ status: 'stopped' | 'accepted' | 'unsupported' | 'termination_incomplete' | 'detached' }>>;
    dispose(): Promise<void>;
}

/** Existing Machine Services projection, after host resource/Machine disclosure. */
export type ManagedWorkloadObservationV1 = import('@happier-dev/protocol').MachineServiceRowV1;

export type ManagedWorkloadControlResultV1 =
    | Readonly<{ kind: 'observed'; state: ManagedServiceSnapshot['state'] }>
    | Readonly<{ kind: 'accepted' }>
    | Readonly<{ kind: 'unsupported'; reason: 'unsupported' }>
    | Readonly<{ kind: 'outcome_unknown' }>;

/** Host-created, exact native generation. Contains no source or teardown custody. */
export interface ManagedWorkloadHandleV1 extends Disposable {
    snapshot(): ManagedWorkloadObservationV1;
    observe(listener: (observation: ManagedWorkloadObservationV1) => void): Disposable;
    control(operation: 'start' | 'stop' | 'restart', options?: PluginCancellationOptions): Promise<ManagedWorkloadControlResultV1>;
    readLogs(options?: Readonly<{
        cursor?: import('@happier-dev/protocol').ManagedServiceNativeLogCursorV1;
        signal?: AbortSignal;
    }>): Promise<import('@happier-dev/protocol').ManagedServiceNativeLogResultV1>;
    watchLogs(options: Omit<ManagedServiceNativeLogWatchV1, 'kind' | 'maxBytes'>): Promise<Disposable>;
    /** Detaches this observation and log watches; never stops the native workload. */
    dispose(): Promise<void>;
}

export type ManagedWorkloadResultV1 =
    | Readonly<{ kind: 'ready'; workload: ManagedWorkloadHandleV1 }>
    | Readonly<{ kind: 'unavailable'; reason: import('@happier-dev/protocol').ManagedServiceUnavailableReasonV1 }>;

export interface ManagedServices {
    readonly dependencies: ManagedDependenciesService;
    /** Attach only within the invocation's host-admitted retained resource. */
    observeWorkload(input: Readonly<{ serviceId: string }>, options?: PluginCancellationOptions): Promise<ManagedWorkloadResultV1>;
    supervise(
        spec: ManagedServiceSpec,
        options?: PluginCancellationOptions & Readonly<{ nativeLaunch?: AgentNativeLaunchQualifier }>,
    ): Promise<ManagedServiceHandle>;
}

export type ManagedServiceErrorCode =
    | 'plugin_managed_service_spec_invalid'
    | 'plugin_managed_service_spec_conflict'
    | 'plugin_managed_service_capacity_exceeded'
    | 'plugin_managed_service_not_reusable'
    | 'plugin_managed_service_unavailable'
    | 'plugin_managed_service_request_too_large'
    | 'plugin_managed_service_establishment_failed'
    | 'plugin_managed_service_health_timeout'
    | 'plugin_managed_server_termination_incomplete'
    | 'plugin_operation_aborted'
    | 'plugin_managed_provider_result_invalid';

export type ManagedProviderStartRequest =
    | Readonly<{
        reason: 'explicitStartLocal';
        endpointTemplateIds: readonly ProviderLocalId[];
    }>
    | Readonly<{
        reason: 'catalogProbe' | 'sessionDemand';
        connectionId: ProviderConnectionId;
        connectionRevision: number;
        endpointTemplateIds: readonly ProviderLocalId[];
    }>;

export type ManagedProviderRuntimeContext = Readonly<{
    connectedAccounts: ConnectedAccountsService;
    managedServices: ManagedServices;
    signal: AbortSignal;
}>;

export type ManagedProviderEndpoint = Readonly<{
    service: ManagedServiceHandle;
    endpoints: readonly Readonly<{
        endpointTemplateId: ProviderLocalId;
        endpoint: Readonly<{ kind: 'servicePath'; path: string }>;
    }>[];
}>;

export interface ManagedProviderRuntime {
    start(
        request: ManagedProviderStartRequest,
        context: ManagedProviderRuntimeContext,
    ): Promise<ManagedProviderEndpoint>;
}

/**
 * One model row a catalog format produced. The host still normalizes, bounds,
 * and de-duplicates these rows: a contributed format decides shape, never the
 * catalog's safety limits.
 */
export type ProviderCatalogParsedModel = ProviderCatalogProbeModelV1;

export type ProviderCatalogParsedModelLoadState = Readonly<{
    modelId: string;
    loadState: ProviderModelLoadStateV1;
    /** The vendor reported this exact ID as a loaded instance. */
    loadedInstance?: true;
}>;

export type ProviderCatalogParseResult = Readonly<{
    models: readonly ProviderCatalogParsedModel[];
    /**
     * Per-model load state, for formats whose probe declares
     * `reportsModelLoadState`. Omit it when the format carries no load state.
     */
    loadStates?: readonly ProviderCatalogParsedModelLoadState[];
}>;

/**
 * Maps one decoded catalog response body onto model rows. Throwing rejects the
 * response as invalid; it never falls back to another format's parser.
 */
export type ProviderCatalogParser = (body: unknown) => ProviderCatalogParseResult;

/** Maps decoded upstream usage onto Q1 facts; the host owns snapshot identity and clocks. */
export type ProviderUsageParseResult = Readonly<ProviderUsageParseResultInputV1>;
export type ProviderUsageParser = (body: unknown) => ProviderUsageParseResult;
/** Decodes the terminal usage block's charged USD amount; null means unavailable.
 * The host owns request correlation, completion, accounting and deduplication. */
export type ProviderRequestCostParser = (usage: unknown) => number | null;

type ProviderBatchRefusal = Extract<ProviderBatchResultV1, { status: 'vendor_refused' }>;
type ProviderBatchHandlerResult =
    | Exclude<ProviderBatchResultV1, ProviderBatchRefusal>
    | (Omit<ProviderBatchRefusal, 'refreshedBatch'> & Readonly<{ cancellationStatusUnconfirmed?: true }>);

/** A Provider Batch codec may send only through the host's admitted Connection.
 * The host reads current job status when the vendor's cancel refusal leaves it unconfirmed.
 */
export type ProviderBatchHandler = (operation: ProviderBatchOperationV1, context: Readonly<{
    signal: AbortSignal;
    request(input: Readonly<{ method: 'GET' | 'POST'; path: string; body?: JsonValue }>): Promise<Response>;
}>) => Promise<ProviderBatchHandlerResult>;

export interface ProvidersRegistrationApi {
    registerBatch(localId: ProviderLocalId, batch: ProviderBatchHandler): void;
    registerRequestCostParser(localId: ProviderLocalId, parse: ProviderRequestCostParser): void;
    registerUsageParser(localId: ProviderLocalId, parserId: string, parse: ProviderUsageParser): void;
    register(localId: ProviderLocalId, runtime: ManagedProviderRuntime): void;
    /**
     * Contributes the implementation of one catalog wire format this plugin's
     * Provider declares. The format id is the `parser` a declared catalog probe
     * names; bundled format ids are implemented by the host and must not be
     * re-registered.
     */
    registerCatalogParser(
        localId: ProviderLocalId,
        format: string,
        parse: ProviderCatalogParser,
    ): void;
}
