/** @moduleRealm daemon */
import type {
    ScmHostingRepositoryAuthSummary,
    ScmHostingRepositoryPublishTarget,
    ScmHostingRepositorySummary,
    ScmHostingRepositoryVisibility,
    ScmRepositoryCloneTargetDescription,
    ScmPullRequestReference,
    ScmPullRequestState,
    ScmPullRequestSummary,
    ScmRepositoryIdentificationFailureV1,
} from './projections.js';
import type { PluginJsonValueV2 } from '../identity.js';
import type { ConnectedAccountRef } from '../connectedAccounts.js';
import type { ScmHostingOperationActionsV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';

export type { ScmHostingProviderKind, ScmHostingProviderRef } from '../protocol/hostingRepositoryIdentity.js';
import type { ScmHostingProviderKind, ScmHostingProviderRef } from '../protocol/hostingRepositoryIdentity.js';

export type HostingProviderContribution = {
    id: string;
    title: string | { key: string; fallback: string };
    description?: string | { key: string; fallback: string };
    kind: string;
    capabilities: ('detect' | 'clone' | 'fetch' | 'status' | 'diff' | 'commit' | 'push' | 'pullRequest')[];
    authService?: string | Readonly<{ pluginId: string; localId: string }>;
    /**
     * Safe, read-only Account Action accepting `{ repository, ref }`. It returns
     * `{ kind: 'value', value: { repository, branch, headSha } }` for that exact
     * ref, or `{ kind: 'unavailable', failure: { code, ... } }`. The host uses
     * the requester's Account executor and verifies repository/ref provenance.
     */
    resolveRefAction?: string;
    /**
     * Safe, read-only Account Action accepting `{ repository }` and returning
     * `{ repository, ci, security }`, with each fact carrying `status` and `reason`.
     * A fact may offer an existing native `setupSurface` contribution identity.
     * The provider owns current source presence; the host invokes it through the
     * requester's Account executor and verifies the exact repository echo.
     */
    projectReadinessAction?: string;
    /** Finite remote provider methods implemented by declared Account Actions. */
    operationActions?: ScmHostingOperationActionsV1;
    metadata?: Record<string, PluginJsonValueV2>;
};

export type HostingProviderRemoteDetectionInput = Readonly<{
    remoteName: string | null;
    remoteUrl: string;
    /**
     * The host-normalized, credential-free configured service bases owned by the Connected
     * Accounts bound to this hosting provider's `authService`, exactly as the Connected Account
     * owner publishes them (origin plus any path segment the deployment lives beneath).
     *
     * A provider whose deployments have no product-owned hostname — a self-managed install — can
     * only recognize its own remotes by resolving them against these configured bases. The host
     * supplies them; a provider never infers a deployment from a remote's authority, and an
     * absent or empty list simply means no configured deployment is recognizable.
     */
    connectedAccountBases?: readonly string[];
}>;

export type HostingProviderResolvedRemote = Readonly<{
    id: string;
    kind: string;
    displayName: string;
    /** Released-predecessor display field retained during the provider-ref transition. */
    name?: string;
    /** Canonical authored category when the predecessor-safe wire kind is `unknown`. */
    providerKind?: string;
    baseUrl: string;
    repositoryWebUrl?: string;
    nameWithOwner?: string;
    remoteName?: string | null;
    urlSafety?: Readonly<{
        allowedSchemes: readonly string[];
        allowedBaseUrls?: readonly string[];
        allowedOrigins?: readonly string[];
    }>;
}>;

export type HostingProviderUnresolvedRemote = Readonly<{
    id: 'unknown';
    kind: 'unknown';
    displayName: string;
    remoteName?: string | null;
    unsupportedReason: string;
}>;

export type HostingProviderCompareUrlInput = Readonly<{
    provider: ScmHostingProviderRef;
    base: string;
    head: string;
    /**
     * The host-normalized, credential-free configured service bases owned by the Connected
     * Accounts bound to this hosting provider's `authService`, exactly as the Connected Account
     * owner publishes them (origin plus any path segment the deployment lives beneath).
     *
     * A provider whose deployments have no product-owned hostname — a self-managed install — can
     * only recognize its own remotes by resolving them against these configured bases. The host
     * supplies them; a provider never infers a deployment from a remote's authority, and an
     * absent or empty list simply means no configured deployment is recognizable.
     */
    connectedAccountBases?: readonly string[];
}>;

export type HostingProviderRuntimeTokenMaterializationResult =
    | Readonly<{
        kind: 'available';
        token: string;
        profileKey?: string;
        /** Exact admitted binding, absent for native or older-host materialization. */
        account?: ConnectedAccountRef;
    }>
    | Readonly<{
        kind: 'missing';
        reason: string;
    }>;

export type HostingProviderRuntimeBasicAuthMaterializationResult =
    | Readonly<{
        kind: 'available';
        username: string;
        password: string;
        profileKey?: string;
    }>
    | Readonly<{
        kind: 'missing';
        reason: string;
    }>;

export type HostingProviderRuntimeCommandResult = Readonly<{
    ok: boolean;
    stdout: string;
    stderr: string;
    exitCode: number | null;
}>;

export type HostingProviderDescriptor = Readonly<Omit<HostingProviderContribution, 'title'> & {
    pluginId?: string;
    displayName: string;
    urlSafety?: Readonly<{
        allowedSchemes: readonly string[];
        allowedBaseUrls: readonly string[];
        allowedOrigins: readonly string[];
    }>;
}>;

export type HostingProviderRegistryDiagnostic = Readonly<{
    code: string;
    message: string;
    pluginId?: string;
    providerId?: string;
    repositoryIdentificationFailure?: ScmRepositoryIdentificationFailureV1;
}>;

export type HostingProviderResolvedProvider = HostingProviderDescriptor;

export type HostingProviderRemoteDetectionResult =
    | Readonly<{
        kind: 'resolved';
        providerId: string;
        provider: HostingProviderResolvedRemote;
    }>
    | Readonly<{
        kind: 'unknown';
        provider: HostingProviderUnresolvedRemote;
    }>;

export type HostingProviderCompareUrlResult =
    | Readonly<{
        kind: 'resolved';
        url: string;
    }>
    | Readonly<{
        kind: 'unsupported';
        reason: 'unknown_provider' | 'adapter_unavailable' | 'unsupported_by_provider' | string;
        provider: HostingProviderResolvedRemote | HostingProviderUnresolvedRemote;
    }>;

export type HostingProviderResolvedRegistry = Readonly<{
    providers: readonly HostingProviderResolvedProvider[];
    providersById: ReadonlyMap<string, HostingProviderResolvedProvider>;
    diagnostics: readonly HostingProviderRegistryDiagnostic[];
    getProvider: (id: string) => HostingProviderResolvedProvider | undefined;
    getRouting: (id: string) => HostingProviderRoutingCapability | undefined;
    getPullRequests: (id: string) => HostingProviderPullRequestsCapability | undefined;
    getPullRequestCheckout: (id: string) => HostingProviderPullRequestCheckoutCapability | undefined;
    getRepositoryPublishing: (id: string) => HostingProviderRepositoryPublishingCapability | undefined;
    getRepositoryClone: (id: string) => HostingProviderRepositoryCloneCapability | undefined;
    /** Enumerate concrete deployments admitted by their routing owner, never declarations. */
    listDeployments?: (input?: Readonly<{
        providerId?: string;
        providerKind?: string;
        remote?: HostingProviderRemoteDetectionInput;
    }>) => readonly HostingProviderResolvedRemote[];
    detectRemote: (input: HostingProviderRemoteDetectionInput) => HostingProviderRemoteDetectionResult;
    buildCompareUrl: (input: Readonly<{
        provider: HostingProviderResolvedRemote | HostingProviderUnresolvedRemote;
        base: string;
        head: string;
    }>) => HostingProviderCompareUrlResult;
}>;

export type HostingProviderRuntimeServices = Readonly<{
    resolveScmHostingProviderRegistry?: (options?: Readonly<{
        signal?: AbortSignal;
        /** Status only. Discover unselected deployments if a remote cannot be identified otherwise. */
        statusRemotes?: readonly Pick<HostingProviderRemoteDetectionInput, 'remoteName' | 'remoteUrl'>[];
    }>) => Promise<HostingProviderResolvedRegistry>;
    resolveScmHostingTokenMaterialization?: (input: Readonly<{
        kind: 'scm_hosting_token';
        /** Restrict this request to the durable Connected Account binding; do not try native credentials. */
        boundAccountOnly?: true;
        providerId: string;
        host: string;
        provider: ScmHostingProviderRef;
        profileId?: string | null;
    }>, options?: Readonly<{ signal?: AbortSignal }>) => Promise<HostingProviderRuntimeTokenMaterializationResult>;
    resolveScmHostingBasicAuthMaterialization?: (input: Readonly<{
        kind: 'scm_hosting_basic_auth';
        providerId: string;
        host: string;
        provider: ScmHostingProviderRef;
        profileId?: string | null;
    }>, options?: Readonly<{ signal?: AbortSignal }>) => Promise<HostingProviderRuntimeBasicAuthMaterializationResult>;
    executeCommand?: (input: Readonly<{
        executable:
            | Readonly<{
                kind: 'managedDependency';
                id: string | Readonly<{ pluginId: string; localId: string }>;
            }>
            | Readonly<{
                kind: 'systemTool';
                id: string | Readonly<{ pluginId: string; localId: string }>;
            }>
            | Readonly<{
                kind: 'packaged-runtime-binary';
                directorySegments: readonly string[];
                executableBaseName: string;
            }>;
        args: readonly string[];
        timeoutMs: number;
        env?: Readonly<Record<string, string>>;
        maxStdoutBytes?: number;
        maxStderrBytes?: number;
    }>, options?: Readonly<{ signal?: AbortSignal }>) => Promise<HostingProviderRuntimeCommandResult>;
}>;

export {
    readCurrentHostingProviderRuntimeServices,
    runWithHostingProviderRuntimeServices,
} from './hostingProviderRuntimeServices.js';

export type HostingProviderPullRequestListInput = Readonly<{
    runtimeServices?: HostingProviderRuntimeServices;
    signal?: AbortSignal;
    provider: ScmHostingProviderRef;
    base?: string;
    head: string;
    /** Repository of the head branch when it differs from the selected provider repository. */
    headRepositoryNameWithOwner?: string;
    state?: ScmPullRequestState;
}>;

export type HostingProviderPullRequestGetInput = Readonly<{
    runtimeServices?: HostingProviderRuntimeServices;
    signal?: AbortSignal;
    provider: ScmHostingProviderRef;
    reference: ScmPullRequestReference;
}>;

export type HostingProviderPullRequestCreateInput = Readonly<{
    runtimeServices?: HostingProviderRuntimeServices;
    signal?: AbortSignal;
    provider: ScmHostingProviderRef;
    base: string;
    head: string;
    title: string;
    body?: string;
    draft?: boolean;
}>;

export type HostingProviderPullRequestCheckoutReferenceInput = Readonly<{
    runtimeServices?: HostingProviderRuntimeServices;
    signal?: AbortSignal;
    provider: ScmHostingProviderRef;
    reference: ScmPullRequestReference;
}>;

export type HostingProviderPullRequestCheckoutReferenceMetadata = Readonly<{
    pullRequest: ScmPullRequestSummary | null;
    branch?: string;
    remoteRef?: string;
    headSha?: string | null;
    baseSha?: string | null;
}>;

export type HostingProviderRepositoryDescribePublishTargetsInput = Readonly<{
    runtimeServices?: HostingProviderRuntimeServices;
    signal?: AbortSignal;
    provider: ScmHostingProviderRef;
    defaultRepositoryName: string;
}>;

export type HostingProviderRepositoryDescribePublishTargetsResult = Readonly<{
    auth: ScmHostingRepositoryAuthSummary;
    targets: readonly ScmHostingRepositoryPublishTarget[];
}>;

export type HostingProviderRepositoryCreateInput = Readonly<{
    runtimeServices?: HostingProviderRuntimeServices;
    signal?: AbortSignal;
    provider: ScmHostingProviderRef;
    owner: string;
    ownerKind?: 'user' | 'org';
    repositoryName: string;
    visibility: ScmHostingRepositoryVisibility;
    description?: string;
}>;

export type HostingProviderRepositoryGetInput = Readonly<{
    runtimeServices?: HostingProviderRuntimeServices;
    signal?: AbortSignal;
    provider: ScmHostingProviderRef;
    owner: string;
    repositoryName: string;
}>;

export type HostingProviderRepositoryDescribeCloneTargetsInput = Readonly<{
    revision?: 'latest-stable';
    runtimeServices?: HostingProviderRuntimeServices;
    signal?: AbortSignal;
    provider: ScmHostingProviderRef;
    repository: Readonly<{
        nameWithOwner: string;
        webUrl?: string;
        cloneUrl?: string;
        sshUrl?: string;
        defaultBranch?: string | null;
        visibility?: ScmHostingRepositoryVisibility;
    }>;
}>;

export type HostingProviderRoutingCapability = Readonly<{
    detectRemote: (input: HostingProviderRemoteDetectionInput) => HostingProviderResolvedRemote | null;
    buildCompareUrl: (input: HostingProviderCompareUrlInput) => string | null;
    /** Product-owned defaults plus this provider's configured Connected Account service bases. */
    listDeployments?: (input: Readonly<{ connectedAccountBases?: readonly string[] }>) => readonly HostingProviderResolvedRemote[];
}>;

export type HostingProviderPullRequestsCapability = Readonly<{
    supportsDraftCreate?: true;
    getPullRequestAuthProfileKey: (input: Readonly<{ provider: ScmHostingProviderRef }>) => string | null;
    listPullRequests: (input: HostingProviderPullRequestListInput) => Promise<readonly ScmPullRequestSummary[]>;
    getPullRequest: (input: HostingProviderPullRequestGetInput) => Promise<ScmPullRequestSummary | null>;
    createPullRequest: (input: HostingProviderPullRequestCreateInput) => Promise<ScmPullRequestSummary>;
}>;

export type HostingProviderPullRequestCheckoutCapability = Readonly<{
    resolvePullRequestCheckoutReference: (
        input: HostingProviderPullRequestCheckoutReferenceInput
    ) => Promise<HostingProviderPullRequestCheckoutReferenceMetadata>;
}>;

export type HostingProviderRepositoryPublishingCapability = Readonly<{
    describePublishTargets: (
        input: HostingProviderRepositoryDescribePublishTargetsInput
    ) => Promise<HostingProviderRepositoryDescribePublishTargetsResult>;
    createRepository: (
        input: HostingProviderRepositoryCreateInput
    ) => Promise<ScmHostingRepositorySummary>;
    /** Return null for a definitive not-found response. Reject transport, authorization and invalid-response failures. */
    getRepository: (
        input: HostingProviderRepositoryGetInput
    ) => Promise<ScmHostingRepositorySummary | null>;
}>;

export type HostingProviderRepositoryCloneCapability = Readonly<{
    /** Private Git HTTP material shared by clone and target push, never an Account Action result or durable input. */
    resolveCloneAuthentication?: (input: Readonly<{
        provider: ScmHostingProviderRef;
        runtimeServices?: HostingProviderRuntimeServices;
    }>) => Promise<Readonly<{ kind: 'available'; authorizationHeader: string }>
        | Readonly<{ kind: 'missing' }>>;
    describeCloneTargets: (
        input: HostingProviderRepositoryDescribeCloneTargetsInput
    ) => Promise<ScmRepositoryCloneTargetDescription>;
}>;

export type HostingProviderRuntimeAdapter = Readonly<{
    routing?: HostingProviderRoutingCapability;
    pullRequests?: HostingProviderPullRequestsCapability;
    pullRequestCheckout?: HostingProviderPullRequestCheckoutCapability;
    repositoryPublishing?: HostingProviderRepositoryPublishingCapability;
    repositoryClone?: HostingProviderRepositoryCloneCapability;
}>;

export type HostingProviderRuntimeRegistration = Readonly<{
    id: string;
    adapter: HostingProviderRuntimeAdapter;
}>;

/** @realm any */
export {
    ScmHostingProviderKindSchema,
    resolveScmHostingProviderFollowupAllowedBaseUrl,
} from './hostingProviderProjections.js';

export {
    requestScmForgeJson as requestForgeJson,
} from './forgeHttp.js';

export type {
    ScmForgeHttpErrorContext as ForgeHttpErrorContext,
    ScmForgeHttpErrorMapper as ForgeHttpErrorMapper,
    ScmForgeHttpFetcher as ForgeHttpFetcher,
    ScmForgeHttpJsonRequest as ForgeHttpJsonRequest,
    ScmForgeHttpResponse as ForgeHttpResponse,
} from './forgeHttp.js';

export type { HostingProviderRuntime } from '../activation.js';

// Pre-EU-4 source bridge for the still-live experimental SCM consumers. The
// final /scm/hosting inventory excludes these predecessor identities, and no
// final declaration above depends on them.
export type ScmHostingProviderCompareUrlInput = HostingProviderCompareUrlInput;
export type ScmHostingProviderCompareUrlResult = HostingProviderCompareUrlResult;
export type ScmHostingProviderDescriptor = HostingProviderDescriptor;
export type ScmHostingProviderPullRequestCheckoutReferenceInput = HostingProviderPullRequestCheckoutReferenceInput;
export type ScmHostingProviderPullRequestCheckoutReferenceMetadata = HostingProviderPullRequestCheckoutReferenceMetadata;
export type ScmHostingProviderPullRequestCreateInput = HostingProviderPullRequestCreateInput;
export type ScmHostingProviderPullRequestGetInput = HostingProviderPullRequestGetInput;
export type ScmHostingProviderPullRequestListInput = HostingProviderPullRequestListInput;
export type ScmHostingProviderRegistryDiagnostic = HostingProviderRegistryDiagnostic;
export type ScmHostingProviderRemoteDetectionInput = HostingProviderRemoteDetectionInput;
export type ScmHostingProviderRemoteDetectionResult = HostingProviderRemoteDetectionResult;
export type ScmHostingProviderRepositoryCreateInput = HostingProviderRepositoryCreateInput;
export type ScmHostingProviderRepositoryDescribeCloneTargetsInput = HostingProviderRepositoryDescribeCloneTargetsInput;
export type ScmHostingProviderRepositoryDescribePublishTargetsInput = HostingProviderRepositoryDescribePublishTargetsInput;
export type ScmHostingProviderRepositoryDescribePublishTargetsResult = HostingProviderRepositoryDescribePublishTargetsResult;
export type ScmHostingProviderRepositoryGetInput = HostingProviderRepositoryGetInput;
export type ScmHostingProviderResolvedProvider = HostingProviderResolvedProvider;
export type ScmHostingProviderResolvedRegistry = HostingProviderResolvedRegistry;
export type ScmHostingProviderResolvedRemote = HostingProviderResolvedRemote;
export type ScmHostingProviderRuntimeAdapter = HostingProviderRuntimeAdapter;
export type ScmHostingProviderRuntimeBasicAuthMaterializationResult = HostingProviderRuntimeBasicAuthMaterializationResult;
export type ScmHostingProviderRuntimeCommandResult = HostingProviderRuntimeCommandResult;
export type ScmHostingProviderRuntimeRegistration = HostingProviderRuntimeRegistration;
export type ScmHostingProviderRuntimeServices = HostingProviderRuntimeServices;
export type ScmHostingProviderRuntimeTokenMaterializationResult = HostingProviderRuntimeTokenMaterializationResult;
export type ScmHostingProviderUnresolvedRemote = HostingProviderUnresolvedRemote;

export {
    readCurrentHostingProviderRuntimeServices as readCurrentScmHostingProviderRuntimeServices,
    runWithHostingProviderRuntimeServices as runWithScmHostingProviderRuntimeServices,
} from './hostingProviderRuntimeServices.js';
