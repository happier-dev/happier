/** @moduleRealm daemon */
import type {
    ScmBranchCheckoutRequest,
    ScmBranchCheckoutResponse,
    ScmBranchCreateRequest,
    ScmBranchCreateResponse,
    ScmBranchIntegrationRequest,
    ScmBranchIntegrationResponse,
    ScmBranchListRequest,
    ScmBranchListResponse,
    ScmBranchOperationControlRequest,
    ScmChangeApplyRequest,
    ScmChangeApplyResponse,
    ScmChangeDiscardRequest,
    ScmChangeDiscardResponse,
    ScmCommitBackoutRequest,
    ScmCommitBackoutResponse,
    ScmCommitUndoLastRequest,
    ScmCommitUndoLastResponse,
    ScmCommitCreateRequest,
    ScmCommitCreateResponse,
    ScmCommitResolveOutcomeRequest,
    ScmCommitResolveOutcomeResponse,
    ScmConflictAcceptSideRequest,
    ScmConflictMarkResolvedRequest,
    ScmCredentialFreeRepositorySelectorV1,
    ScmDiffCommitRequest,
    ScmDiffCommitResponse,
    ScmDiffFileRequest,
    ScmDiffFileResponse,
    ScmBlameFileRequest,
    ScmBlameFileResponse,
    ScmFileAtRevisionRequest,
    ScmFileAtRevisionResponse,
    ScmHostingRepositoryDescribePublishTargetsRequest,
    ScmHostingRepositoryDescribePublishTargetsResponse,
    ScmHostingRepositoryPublishRequest,
    ScmHostingRepositoryPublishResponse,
    ScmLogListRequest,
    ScmLogListResponse,
    ScmHistoryEntriesRequest,
    ScmHistoryEntriesResponse,
    ScmPullRequestErrorResponse,
    ScmPullRequestGetRequest,
    ScmPullRequestGetResponse,
    ScmPullRequestListRequest,
    ScmPullRequestListResponse,
    ScmPullRequestOpenComposeRequest,
    ScmPullRequestOpenComposeResponse,
    ScmPullRequestOpenOrReuseRequest,
    ScmPullRequestOpenOrReuseResponse,
    ScmPullRequestCheckoutRequest,
    ScmPullRequestCheckoutResponse,
    ScmPullRequestPrepareWorktreeRequest,
    ScmPullRequestPrepareWorktreeResponse,
    ScmPullRequestRunStackedRequest,
    ScmPullRequestRunStackedResponse,
    ScmRemoteAddRequest,
    ScmRemoteManagementResponse,
    ScmRemotePublishRequest,
    ScmRemotePublishResponse,
    ScmRemoteRemoveRequest,
    ScmRemoteRequest,
    ScmRemoteResponse,
    ScmRemoteSetUrlRequest,
    ScmRepositoryCloneInput,
    ScmRepositoryCloneOutput,
    ScmRepositoryInitRequest,
    ScmRepositoryInitResponse,
    ScmRepositoryRemoveIndexLockRequest,
    ScmRepositoryRemoveIndexLockResponse,
    ScmReviewWorkspaceCurrentness,
    ScmReviewWorkspaceSourceTip,
    ScmRepoMode,
    ScmStashApplyRequest,
    ScmStashApplyResponse,
    ScmStashDropRequest,
    ScmStashCreateRequest,
    ScmStashCreateResponse,
    ScmStashDropResponse,
    ScmStashListRequest,
    ScmStashListResponse,
    ScmStashPopRequest,
    ScmStashPopResponse,
    ScmStashShowRequest,
    ScmStashShowResponse,
    ScmWorktreeCreateRequest,
    ScmWorktreeCreateResponse,
    ScmWorktreesEnrichmentRequest,
    ScmWorktreesEnrichmentResponse,
    ScmWorktreePruneRequest,
    ScmWorktreePruneResponse,
    ScmWorktreeRemoveRequest,
    ScmArchivedCleanWorktreeRequest,
    ScmArchivedCleanWorktreeResult,
    ScmWorktreeRemoveResponse,
    ScmWorktreeRetireRequest,
    ScmWorktreeReinstateRequest,
    ScmCapabilities,
    ScmOperationErrorCode,
    ScmRefreshPolicy,
    ScmStatusSnapshotRequest,
    ScmStatusSnapshotResponse,
    ScmPullRequestStatusProjection,
    ScmWorkingSnapshot,
} from './projections.js';
import type { PluginJsonValueV2 } from '../identity.js';
import type { PluginLocalizedStringV2 } from '../manifest.js';
import type { ConnectedAccountRef } from '../connectedAccounts.js';
import { SCM_OPERATION_ERROR_CODES, ScmOperationErrorCodeSchema } from './operationError.js';

/** Preserve a thrown backend's typed failure, including an execution refusal. */
export function projectScmBackendFailure(error: unknown): Readonly<{
    success: false;
    error: string;
    errorCode: ScmOperationErrorCode;
    actionErrorCode?: string;
}> {
    const carried = error as { errorCode?: unknown; actionErrorCode?: unknown } | null | undefined;
    const code = ScmOperationErrorCodeSchema.safeParse(carried?.errorCode);
    const actionErrorCode = carried?.actionErrorCode;
    return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        errorCode: code.success ? code.data : SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
        ...(typeof actionErrorCode === 'string' ? { actionErrorCode } : {}),
    };
}

export type ScmReviewWorkspaceMaterializePreparedRequest = Readonly<{
    cwd: string;
    displayName: string;
    sourceTip: ScmReviewWorkspaceSourceTip;
    targetRepository?: ScmReviewWorkspaceSourceTip['repository'];
    connectedAccount?: Readonly<{ providerId: string; account: ConnectedAccountRef }>;
    verification?: Readonly<{ targetPath: string }>;
}>;

export type ScmReviewWorkspaceMaterializePreparedResponse =
    | Readonly<{
        success: true;
        targetPath: string;
        branchName: string;
        created: boolean;
        currentness: ScmReviewWorkspaceCurrentness;
    }>
    | Readonly<{
        success: true;
        verification: Readonly<{
            targetPath: string;
            sourceHeadSha: string;
        }>;
    }>
    | Readonly<{
        success: false;
        error: string;
        errorCode: ScmOperationErrorCode;
    }>;

export type ScmBackendId = string;

export type ScmBackendDescribeRequest = {
    cwd?: string;
    backendPreference?: {
        kind: 'prefer';
        backendId: string;
    };
    outcomeVersion?: 1;
};

export type ScmBackendDescribeResponse = {
    success: boolean;
    backendId?: ScmBackendId;
    repoMode?: ScmRepoMode;
    isRepo?: boolean;
    capabilities?: ScmCapabilities;
    error?: string;
    errorCode?: ScmOperationErrorCode;
};

export type ScmBackendCapabilityUnavailableReason =
    | 'not_implemented'
    | 'tool_missing'
    | 'repo_mode_unsupported'
    | 'auth_missing'
    | 'hosting_provider_missing'
    | 'unsafe_worktree_state'
    | 'unknown';

export type ScmBackendCapabilityLeaf = {
    support: 'supported' | 'unsupported' | 'experimental';
    reason?: ScmBackendCapabilityUnavailableReason;
    declaredSupport?: 'supported' | 'unsupported' | 'experimental';
};

export type ScmBackendCapabilities = {
    detection: {
        repository?: ScmBackendCapabilityLeaf;
        repoIdentity?: ScmBackendCapabilityLeaf;
        ignoredPath?: ScmBackendCapabilityLeaf;
        repoMode?: ScmBackendCapabilityLeaf;
        executable?: ScmBackendCapabilityLeaf;
    };
    read: {
        ignoredPaths?: ScmBackendCapabilityLeaf;
        status?: ScmBackendCapabilityLeaf;
        diffFile?: ScmBackendCapabilityLeaf;
        blame?: ScmBackendCapabilityLeaf;
        fileAtRevision?: ScmBackendCapabilityLeaf;
        diffCommit?: ScmBackendCapabilityLeaf;
        log?: ScmBackendCapabilityLeaf;
        historyEntries?: ScmBackendCapabilityLeaf;
        branches?: ScmBackendCapabilityLeaf;
        stash?: ScmBackendCapabilityLeaf;
        defaultBranch?: ScmBackendCapabilityLeaf;
        hostingProvider?: ScmBackendCapabilityLeaf;
        pullRequestStatus?: ScmBackendCapabilityLeaf;
    };
    changeSet: {
        include?: ScmBackendCapabilityLeaf;
        exclude?: ScmBackendCapabilityLeaf;
        discard?: ScmBackendCapabilityLeaf;
        stashCreate?: ScmBackendCapabilityLeaf;
        model: 'index' | 'working-copy';
        diffAreas: ('included' | 'pending' | 'both')[];
    };
    commit: {
        create?: ScmBackendCapabilityLeaf;
        undoLast?: ScmBackendCapabilityLeaf;
        amend?: ScmBackendCapabilityLeaf;
        signOff?: ScmBackendCapabilityLeaf;
        expectedBase?: ScmBackendCapabilityLeaf;
        safePlan?: ScmBackendCapabilityLeaf;
        resolveOutcome?: ScmBackendCapabilityLeaf;
        pathSelection?: ScmBackendCapabilityLeaf;
        lineSelection?: ScmBackendCapabilityLeaf;
        backout?: ScmBackendCapabilityLeaf;
    };
    remote: {
        read?: ScmBackendCapabilityLeaf;
        add?: ScmBackendCapabilityLeaf;
        setUrl?: ScmBackendCapabilityLeaf;
        remove?: ScmBackendCapabilityLeaf;
        fetch?: ScmBackendCapabilityLeaf;
        pull?: ScmBackendCapabilityLeaf;
        push?: ScmBackendCapabilityLeaf;
        publish?: ScmBackendCapabilityLeaf;
        policies?: ScmBackendCapabilityLeaf;
        forceWithLease?: ScmBackendCapabilityLeaf;
    };
    branch: {
        list?: ScmBackendCapabilityLeaf;
        create?: ScmBackendCapabilityLeaf;
        checkout?: ScmBackendCapabilityLeaf;
        merge?: ScmBackendCapabilityLeaf;
        rebase?: ScmBackendCapabilityLeaf;
        operationControl?: ScmBackendCapabilityLeaf;
        operationSkip?: ScmBackendCapabilityLeaf;
        conflictResolution?: ScmBackendCapabilityLeaf;
    };
    worktree: {
        create?: ScmBackendCapabilityLeaf;
        remove?: ScmBackendCapabilityLeaf;
        prune?: ScmBackendCapabilityLeaf;
        prepare?: ScmBackendCapabilityLeaf;
        retire?: ScmBackendCapabilityLeaf;
        reinstate?: ScmBackendCapabilityLeaf;
    };
    lifecycle: {
        init?: ScmBackendCapabilityLeaf;
        clone?: ScmBackendCapabilityLeaf;
        publish?: ScmBackendCapabilityLeaf;
        identityRediscovery?: ScmBackendCapabilityLeaf;
        removeIndexLock?: ScmBackendCapabilityLeaf;
    };
    hosting: {
        providerDetection?: ScmBackendCapabilityLeaf;
        repositoryPublishTargets?: ScmBackendCapabilityLeaf;
        repositoryPublish?: ScmBackendCapabilityLeaf;
        pullRequestRead?: ScmBackendCapabilityLeaf;
        pullRequestStatus?: ScmBackendCapabilityLeaf;
        pullRequestCreate?: ScmBackendCapabilityLeaf;
        pullRequestDraftCreate?: ScmBackendCapabilityLeaf;
        pullRequestReuse?: ScmBackendCapabilityLeaf;
        pullRequestCheckout?: ScmBackendCapabilityLeaf;
        pullRequestPrepareWorktree?: ScmBackendCapabilityLeaf;
        pullRequestRunStacked?: ScmBackendCapabilityLeaf;
    };
    checkpoints: {
        capture?: ScmBackendCapabilityLeaf;
        aliasFinalize?: ScmBackendCapabilityLeaf;
        diff?: ScmBackendCapabilityLeaf;
        cleanup?: ScmBackendCapabilityLeaf;
        backup?: ScmBackendCapabilityLeaf;
        rollbackApply?: ScmBackendCapabilityLeaf;
    };
    workspaceIntegration: {
        inspectLocation?: ScmBackendCapabilityLeaf;
        checkoutMaterialization?: ScmBackendCapabilityLeaf;
        workspaceTransfer?: ScmBackendCapabilityLeaf;
        exportPortability?: ScmBackendCapabilityLeaf;
        portablePathClassification?: ScmBackendCapabilityLeaf;
    };
    tooling: {
        systemCliResolution?: ScmBackendCapabilityLeaf;
        managedCliResolution?: ScmBackendCapabilityLeaf;
        binarySafe?: ScmBackendCapabilityLeaf;
    };
    freshness: {
        observed?: ScmBackendCapabilityLeaf;
        expiry?: ScmBackendCapabilityLeaf;
        state?: {
            source: 'live-local' | 'cached-local' | 'cached-remote' | 'explicit-remote';
            observedAt: number;
            expiresAt?: number;
        };
        refreshPolicy?: ScmRefreshPolicy;
    };
    operationLabels?: {
        commit?: string;
        include?: string;
        exclude?: string;
        backout?: string;
        fetch?: string;
        pull?: string;
        push?: string;
    };
};

export type ScmBackendContribution = {
    id: string;
    title: PluginLocalizedStringV2;
    description?: PluginLocalizedStringV2;
    kind: string;
    capabilities: ('detect' | 'clone' | 'fetch' | 'status' | 'diff' | 'commit' | 'push' | 'pullRequest')[];
    metadata?: Record<string, PluginJsonValueV2>;
};

export type BackendRuntimeContext = Readonly<{
    cwd: string;
    projectKey: string;
    /** Host policy check for backend-derived filesystem targets; throws on refusal. */
    assertFilesystemPathAuthorized?: (targetPath: string) => void;
    /** Trusted host revalidation immediately before a queued filesystem effect; never request input. */
    beforeFilesystemMutation?: (missingWorktree?: Readonly<{
        /** Physical path retained by the backend's worktree registration after external deletion. */
        physicalRootPath: string;
        alreadyAbsent: true;
    }>) => Promise<void>;
    /** Original path retained by host Trash; relative orphan back-references are resolved here under the trusted guard. */
    retainedSourcePath?: string;
    detection: Readonly<{
        isRepo: boolean;
        rootPath: string | null;
        mode: ScmRepoMode | null;
    }>;
}>;

export type BackendRuntimeDetection = Readonly<{
    isRepo: boolean;
    rootPath: string | null;
    mode: ScmRepoMode | null;
}>;

export type BackendRuntimeHandlerInput<TRequest> = Readonly<{
    context: BackendRuntimeContext;
    request: TRequest;
    /** Operation-scoped cancellation; plugin code must forward it across external awaits. */
    signal: AbortSignal;
}>;

export type CheckoutMaterializationRequest = Readonly<{
    targetPath: string;
    sourcePath?: string;
    previousTargetPath?: string;
    workspaceIntegrationMetadata?: WorkspaceTransferMetadata;
}>;

export type CreatableWorkspaceCheckoutKind = 'git_worktree';

export type WorkspaceCheckoutCreationRequest = Readonly<{
    kind: CreatableWorkspaceCheckoutKind;
    sourcePath: string;
    displayName: string;
    baseRef: string | null;
    branchMode: 'new' | 'existing';
    /** For a new checkout at its default path, first try this name if its branch and folder are free. */
    preferredDisplayName?: string;
    /** A named new checkout must keep its displayName and may reopen only for this start. */
    namedStartKey?: string;
}>;

export type WorkspaceCheckoutCreationResult = Readonly<{
    kind: CreatableWorkspaceCheckoutKind;
    targetPath: string;
    branchName: string;
    created: boolean;
    worktreeInclude?: Extract<ScmWorktreeCreateResponse, { success: true }>['worktreeInclude'];
}>;

export type WorkspaceCheckoutMaterializationRequest = Readonly<{
    kind: CreatableWorkspaceCheckoutKind;
    sourcePath: string;
    targetPath: string;
    displayName: string;
    baseRef: string | null;
    branchMode: 'new' | 'existing';
}>;

export type WorkspaceCheckoutMaterializationResult = Readonly<{
    targetPath: string;
    branchName: string;
    created: boolean;
    worktreeInclude?: Extract<ScmWorktreeCreateResponse, { success: true }>['worktreeInclude'];
}>;

export type WorkspaceCheckoutRealizationRequest = WorkspaceCheckoutCreationRequest & Readonly<{
    targetPath: string | null;
}>;

export type WorkspaceCheckoutRealizationResult = Readonly<{
    kind: CreatableWorkspaceCheckoutKind;
    targetPath: string;
    branchName: string;
    created: boolean;
    worktreeInclude?: Extract<ScmWorktreeCreateResponse, { success: true }>['worktreeInclude'];
}>;

export type WorkspaceTransferEntry = Readonly<{
    relativePath: string;
    sourcePath: string;
    /** Backend-generated checkout data rather than a path selected from the project. */
    generatedArtifact?: true;
}>;

export type WorkspaceTransferMetadata = Readonly<Record<string, unknown>>;

export type WorkspaceTransferRequest = Readonly<{
    strategy: 'transfer_snapshot';
    includeIgnoredMode: 'exclude' | 'include_selected';
    ignoredIncludeGlobs: readonly string[];
    /** Include repository-ignored paths before applying the explicit policy overlay. */
    includeAllIgnored?: boolean;
    /** Ordered, bounded Git-ignore patterns supplied by the workspace policy owner. */
    extraIgnorePatterns?: readonly string[];
    /** Known file paths to classify for Git-worktree omissions, including absent baseline files. */
    exclusionCandidates?: readonly string[];
}>;

export type WorkspaceTransferResult = Readonly<{
    entries: readonly WorkspaceTransferEntry[];
    /** Exact omitted file paths, including supplied baseline candidates that remain Git-ignored. */
    excludedPaths?: readonly string[];
    /** The selected project content was empty after the backend skipped unreadable paths. */
    emptyAfterUnreadableSkips?: true;
    metadata?: WorkspaceTransferMetadata | null;
}>;

export type PortableWorkspacePathClassification =
    | 'portable'
    | 'non_portable'
    | 'scm_administrative'
    | 'unknown';

export type PortableWorkspacePathRequest = Readonly<{
    relativePath: string;
}>;

export type WorkspaceLocationInspection = Readonly<{
    rootPath: string;
    scmProvider?: 'git';
    /** Exact committed revision at inspection time, when the SCM can resolve one without mutation. */
    committedRevision?: string;
    checkoutDiscovery?: readonly Readonly<{
        kind: CreatableWorkspaceCheckoutKind;
        path?: string;
        /** Opaque canonical repository identity used to compare related checkouts. */
        repositoryIdentityPath?: string;
        /** Host-proven main checkout or bare repository root for this checkout family. */
        parentRootPath?: string;
    }>[];
    checkoutProviderKinds?: readonly CreatableWorkspaceCheckoutKind[];
}>;

export type WorkspaceIntegrationHandlers = Readonly<{
    /** Materialize a selected ref in this checkout through the SCM owner, including refs absent from the clone's default fetch. */
    checkoutRef?: (input: Readonly<{
        context: BackendRuntimeContext;
        ref: string;
        signal?: AbortSignal;
    }>) => Promise<ScmBranchCheckoutResponse>;
    /** Fetch one ref through an existing configured repository remote and verify its approved immutable commit, without changing the checkout. */
    fetchCommitRef?: (input: Readonly<{
        context: BackendRuntimeContext;
        cloneUrl: string;
        ref: string;
        expectedCommitSha: string;
        useConnectedAccount?: boolean;
        signal?: AbortSignal;
    }>) => Promise<void>;
    /**
     * Resolve the selected ref to one committed object without moving or repairing the checkout. With `cloneUrl`, a
     * branch pushed there since the checkout last fetched wins, unless the checkout's own branch holds unpushed commits.
     * If that remote can't be read, a branch it is known to have is refused with the cause, never resolved locally.
     * With `published`, only that remote's own head answers, whatever the checkout holds.
     */
    resolveCommitRef?: (input: Readonly<{
        context: BackendRuntimeContext;
        ref: string;
        cloneUrl?: string;
        published?: true;
        signal?: AbortSignal;
    }>) => Promise<string>;
    /** Immutable commit objects only; never reads index/worktree bytes or changes the checkout. */
    exportCommit?: (input: Readonly<{
        context: BackendRuntimeContext;
        commitSha: string;
        artifactDirectory: string;
        signal?: AbortSignal;
    }>) => Promise<Readonly<{
        commitSha: string;
        /** Display-only subject of this exact exported commit, never the checkout HEAD. */
        commitSubject?: string;
        entries: readonly (WorkspaceTransferEntry & Readonly<{ disposeSource?: () => Promise<void> | void }>)[];
        dispose(): Promise<void>;
    }>>;
    /** Optional read classification; raw directory listings remain available when absent. */
    classifyDirectoryIgnores?: (input: Readonly<{
        cwd: string;
        entries: readonly Readonly<{ name: string; type: 'file' | 'directory' | 'other' }>[];
    }>) => Promise<ReadonlySet<string>>;
    /** Inputs whose native changes invalidate a presented workspace's SCM projection. */
    watchInputs?: (input: Readonly<{ context: BackendRuntimeContext }>) => Promise<Readonly<{
        /** Config and HEAD paths whose changes can alter both watched inputs and ignore rules. */
        paths: readonly string[];
        /** Optional ignore-rule or index paths whose changes can alter ignore filtering without changing watched inputs. */
        ignorePaths?: readonly string[];
        /** Optional volatile status-only paths whose changes invalidate SCM status without altering ignore rules or watched inputs. */
        statusPaths?: readonly string[];
        workspaceFileNames: readonly string[];
    }>>;
    /**
     * Last observed pull request of each listed worktree, projected from this snapshot's
     * repository facts and the backend's retained observations. Starts no network read; only a
     * checkout with its own remote configuration has its remotes read.
     */
    readWorktreePullRequestStatuses?: (input: Readonly<{
        context: BackendRuntimeContext;
        snapshot: ScmWorkingSnapshot;
        worktrees: readonly Readonly<{ projectKey: string; path: string; branch: string | null; upstream: string | null }>[];
    }>) => Promise<readonly Readonly<{
        path: string;
        pullRequestStatus: Pick<ScmPullRequestStatusProjection, 'openPullRequest' | 'authState'>;
    }>[]>;
    inspectWorkspaceLocation?: (
        input: Readonly<{ context: BackendRuntimeContext }>
    ) => Promise<WorkspaceLocationInspection | null> | WorkspaceLocationInspection | null;
    reconcilePostMaterialization?: (
        input: Readonly<{
            context: BackendRuntimeContext;
            checkoutMaterialization: CheckoutMaterializationRequest;
            sourcePath?: string;
            previousTargetPath?: string;
            workspaceIntegrationMetadata?: WorkspaceTransferMetadata;
        }>
    ) => Promise<void> | void;
    /**
     * Materializes an already-authorized pull-request source tip at one exact
     * local root. The caller supplies no backend/provider selector here: the
     * selected backend owns remote verification, fetch, safe movement and the
     * resulting local-head currentness.
     */
    prepareReviewWorkspace?: (
        input: Readonly<{
            context: BackendRuntimeContext;
            request: ScmReviewWorkspaceMaterializePreparedRequest;
            /** Operation-scoped cancellation; forward it across external awaits. */
            signal: AbortSignal;
        }>
    ) => Promise<ScmReviewWorkspaceMaterializePreparedResponse> | ScmReviewWorkspaceMaterializePreparedResponse;
    /**
     * Reads the current local HEAD of one already-prepared review workspace.
     * This leaf must not fetch, repair, move, or rematerialize the checkout.
     */
    verifyPreparedReviewWorkspace?: (
        input: Readonly<{
            context: BackendRuntimeContext;
            request: ScmReviewWorkspaceMaterializePreparedRequest & Readonly<{
                verification: Readonly<{ targetPath: string }>;
            }>;
            /** Operation-scoped cancellation; forward it across external awaits. */
            signal: AbortSignal;
        }>
    ) => Promise<ScmReviewWorkspaceMaterializePreparedResponse> | ScmReviewWorkspaceMaterializePreparedResponse;
    realizeWorkspaceCheckout?: (
        input: Readonly<{
            context: BackendRuntimeContext;
            workspaceCheckoutRealization: WorkspaceCheckoutRealizationRequest;
        }>
    ) => Promise<WorkspaceCheckoutRealizationResult> | WorkspaceCheckoutRealizationResult;
    createWorkspaceCheckout?: (
        input: Readonly<{
            context: BackendRuntimeContext;
            workspaceCheckoutCreation: WorkspaceCheckoutCreationRequest;
        }>
    ) => Promise<WorkspaceCheckoutCreationResult> | WorkspaceCheckoutCreationResult;
    materializeWorkspaceCheckout?: (
        input: Readonly<{
            context: BackendRuntimeContext;
            workspaceCheckoutMaterialization: WorkspaceCheckoutMaterializationRequest;
        }>
    ) => Promise<WorkspaceCheckoutMaterializationResult | void> | WorkspaceCheckoutMaterializationResult | void;
    /**
     * Resolves the transfer entries and their metadata together from one
     * observation of the workspace. Prefer this over the separate
     * entries/metadata leaves: those are invoked independently, so a backend
     * that stages an artifact while listing entries cannot guarantee the
     * metadata describing that artifact came from the same repository state.
     * The host uses this handler when present and falls back to the separate
     * callbacks otherwise.
     */
    resolveWorkspaceTransfer?: (
        input: Readonly<{
            context: BackendRuntimeContext;
            workspaceTransfer: WorkspaceTransferRequest;
            artifactDirectory?: string;
        }>
    ) => Promise<WorkspaceTransferResult | null> | WorkspaceTransferResult | null;
    /** Compatibility leaf for backends that do not implement `resolveWorkspaceTransfer`. */
    resolveWorkspaceTransferEntries?: (
        input: Readonly<{
            context: BackendRuntimeContext;
            workspaceTransfer: WorkspaceTransferRequest;
            artifactDirectory?: string;
        }>
    ) => Promise<readonly WorkspaceTransferEntry[] | null> | readonly WorkspaceTransferEntry[] | null;
    /** Compatibility leaf for backends that do not implement `resolveWorkspaceTransfer`. */
    resolveWorkspaceTransferMetadata?: (
        input: Readonly<{
            context: BackendRuntimeContext;
            workspaceTransfer: WorkspaceTransferRequest;
            artifactDirectory?: string;
        }>
    ) => Promise<WorkspaceTransferMetadata | null> | WorkspaceTransferMetadata | null;
    assertPortableWorkspaceEntries?: (
        input: Readonly<{ entries: readonly Readonly<{ relativePath: string }>[] }>
    ) => Promise<void> | void;
    classifyPortableWorkspaceTransferEntry?: (
        input: WorkspaceTransferEntry
    ) => PortableWorkspacePathClassification;
    isAdministrativeWorkspacePath?: (
        input: Readonly<{ relativePath: string }>
    ) => boolean;
    classifyPortableWorkspacePath?: (
        input: PortableWorkspacePathRequest
    ) => PortableWorkspacePathClassification;
}>;

export type BackendRuntimeWorktreesEnrichmentResponse = ScmWorktreesEnrichmentResponse & Readonly<{
    /** Host only: registered checkouts confirmed missing during the retention read. */
    gitMissingWorktreePaths?: readonly string[];
}>;

export type BackendRuntimeHandlers = Readonly<{
    detection?: Readonly<{
        /** Retained-worktree inspection may resolve an orphan to its live repository anchor. */
        detectRepo?: (input: Readonly<{ cwd: string; includeRetainedWorktrees?: boolean }>) => Promise<BackendRuntimeDetection> | BackendRuntimeDetection;
        describeBackend?: (
            input: BackendRuntimeHandlerInput<ScmBackendDescribeRequest>
        ) => Promise<ScmBackendDescribeResponse> | ScmBackendDescribeResponse;
    }>;
    read?: Readonly<{
        ignoredPaths?: (input: BackendRuntimeHandlerInput<Readonly<{ cwd?: string }>>) =>
            Promise<Readonly<{ success: boolean; paths?: readonly string[]; error?: string; errorCode?: ScmOperationErrorCode }>>
            | Readonly<{ success: boolean; paths?: readonly string[]; error?: string; errorCode?: ScmOperationErrorCode }>;
        statusSnapshot?: (
            input: BackendRuntimeHandlerInput<ScmStatusSnapshotRequest>
        ) => Promise<ScmStatusSnapshotResponse> | ScmStatusSnapshotResponse;
        worktreesEnrichment?: (
            input: BackendRuntimeHandlerInput<ScmWorktreesEnrichmentRequest> & Readonly<{
                /** Host only: statuses already read with `GIT_WORKTREE_CHANGES_STATUS_ARGS`, by requested path. */
                gitWorktreeChangeStatuses?: ReadonlyMap<string, string>;
            }>
        ) => Promise<BackendRuntimeWorktreesEnrichmentResponse> | BackendRuntimeWorktreesEnrichmentResponse;
        diffFile?: (
            input: BackendRuntimeHandlerInput<ScmDiffFileRequest>
        ) => Promise<ScmDiffFileResponse> | ScmDiffFileResponse;
        blameFile?: (
            input: BackendRuntimeHandlerInput<ScmBlameFileRequest>
        ) => Promise<ScmBlameFileResponse> | ScmBlameFileResponse;
        fileAtRevision?: (
            input: BackendRuntimeHandlerInput<ScmFileAtRevisionRequest> & Readonly<{
                /** Host-selected demand for a pinned commit, using the active repository transport. */
                fetchMissingCommit?: true;
            }>
        ) => Promise<ScmFileAtRevisionResponse> | ScmFileAtRevisionResponse;
        diffCommit?: (
            input: BackendRuntimeHandlerInput<ScmDiffCommitRequest>
        ) => Promise<ScmDiffCommitResponse> | ScmDiffCommitResponse;
        logList?: (
            input: BackendRuntimeHandlerInput<ScmLogListRequest>
        ) => Promise<ScmLogListResponse> | ScmLogListResponse;
        historyEntries?: (
            input: BackendRuntimeHandlerInput<ScmHistoryEntriesRequest>
        ) => Promise<ScmHistoryEntriesResponse> | ScmHistoryEntriesResponse;
        stashList?: (
            input: BackendRuntimeHandlerInput<ScmStashListRequest>
        ) => Promise<ScmStashListResponse> | ScmStashListResponse;
    }>;
    changeSet?: Readonly<{
        include?: (input: BackendRuntimeHandlerInput<ScmChangeApplyRequest>) => Promise<ScmChangeApplyResponse> | ScmChangeApplyResponse;
        exclude?: (input: BackendRuntimeHandlerInput<ScmChangeApplyRequest>) => Promise<ScmChangeApplyResponse> | ScmChangeApplyResponse;
        discard?: (input: BackendRuntimeHandlerInput<ScmChangeDiscardRequest>) => Promise<ScmChangeDiscardResponse> | ScmChangeDiscardResponse;
    }>;
    commit?: Readonly<{
        /** Commit admission witness supplied by the backend that owns publication. */
        captureTarget?: (input: Readonly<{ context: BackendRuntimeContext }>) =>
            | Promise<
                | Readonly<{ success: true; target: Readonly<{ headOid: string | null; ref: string | null; baseTreeOid: string }> }>
                | Readonly<{ success: false; errorCode?: ScmOperationErrorCode; error?: string }>
            >
            | Readonly<{ success: true; target: Readonly<{ headOid: string | null; ref: string | null; baseTreeOid: string }> }>
            | Readonly<{ success: false; errorCode?: ScmOperationErrorCode; error?: string }>;
        create?: (input: BackendRuntimeHandlerInput<ScmCommitCreateRequest>) => Promise<ScmCommitCreateResponse> | ScmCommitCreateResponse;
        resolveOutcome?: (input: BackendRuntimeHandlerInput<ScmCommitResolveOutcomeRequest>) => Promise<ScmCommitResolveOutcomeResponse> | ScmCommitResolveOutcomeResponse;
        backout?: (input: BackendRuntimeHandlerInput<ScmCommitBackoutRequest>) => Promise<ScmCommitBackoutResponse> | ScmCommitBackoutResponse;
        undoLast?: (input: BackendRuntimeHandlerInput<ScmCommitUndoLastRequest>) => Promise<ScmCommitUndoLastResponse> | ScmCommitUndoLastResponse;
    }>;
    remote?: Readonly<{
        add?: (input: BackendRuntimeHandlerInput<ScmRemoteAddRequest>) => Promise<ScmRemoteManagementResponse> | ScmRemoteManagementResponse;
        setUrl?: (input: BackendRuntimeHandlerInput<ScmRemoteSetUrlRequest>) => Promise<ScmRemoteManagementResponse> | ScmRemoteManagementResponse;
        remove?: (input: BackendRuntimeHandlerInput<ScmRemoteRemoveRequest>) => Promise<ScmRemoteManagementResponse> | ScmRemoteManagementResponse;
        fetch?: (input: BackendRuntimeHandlerInput<ScmRemoteRequest>) => Promise<ScmRemoteResponse> | ScmRemoteResponse;
        pull?: (input: BackendRuntimeHandlerInput<ScmRemoteRequest>) => Promise<ScmRemoteResponse> | ScmRemoteResponse;
        push?: (input: BackendRuntimeHandlerInput<ScmRemoteRequest>) => Promise<ScmRemoteResponse> | ScmRemoteResponse;
        publish?: (input: BackendRuntimeHandlerInput<ScmRemotePublishRequest>) => Promise<ScmRemotePublishResponse> | ScmRemotePublishResponse;
    }>;
    branch?: Readonly<{
        list?: (input: BackendRuntimeHandlerInput<ScmBranchListRequest>) => Promise<ScmBranchListResponse> | ScmBranchListResponse;
        create?: (input: BackendRuntimeHandlerInput<ScmBranchCreateRequest>) => Promise<ScmBranchCreateResponse> | ScmBranchCreateResponse;
        checkout?: (input: BackendRuntimeHandlerInput<ScmBranchCheckoutRequest>) => Promise<ScmBranchCheckoutResponse> | ScmBranchCheckoutResponse;
        merge?: (input: BackendRuntimeHandlerInput<ScmBranchIntegrationRequest>) => Promise<ScmBranchIntegrationResponse> | ScmBranchIntegrationResponse;
        rebase?: (input: BackendRuntimeHandlerInput<ScmBranchIntegrationRequest>) => Promise<ScmBranchIntegrationResponse> | ScmBranchIntegrationResponse;
        operationContinue?: (input: BackendRuntimeHandlerInput<ScmBranchOperationControlRequest>) => Promise<ScmBranchIntegrationResponse> | ScmBranchIntegrationResponse;
        operationSkip?: (input: BackendRuntimeHandlerInput<ScmBranchOperationControlRequest>) => Promise<ScmBranchIntegrationResponse> | ScmBranchIntegrationResponse;
        operationAbort?: (input: BackendRuntimeHandlerInput<ScmBranchOperationControlRequest>) => Promise<ScmBranchIntegrationResponse> | ScmBranchIntegrationResponse;
        conflictAcceptSide?: (input: BackendRuntimeHandlerInput<ScmConflictAcceptSideRequest>) => Promise<ScmBranchIntegrationResponse> | ScmBranchIntegrationResponse;
        conflictMarkResolved?: (input: BackendRuntimeHandlerInput<ScmConflictMarkResolvedRequest>) => Promise<ScmBranchIntegrationResponse> | ScmBranchIntegrationResponse;
    }>;
    worktree?: Readonly<{
        create?: (input: BackendRuntimeHandlerInput<ScmWorktreeCreateRequest>) => Promise<ScmWorktreeCreateResponse> | ScmWorktreeCreateResponse;
        remove?: (input: BackendRuntimeHandlerInput<ScmWorktreeRemoveRequest>) => Promise<ScmWorktreeRemoveResponse> | ScmWorktreeRemoveResponse;
        removeArchivedClean?: (input: BackendRuntimeHandlerInput<ScmArchivedCleanWorktreeRequest>) => Promise<ScmArchivedCleanWorktreeResult> | ScmArchivedCleanWorktreeResult;
        prune?: (input: BackendRuntimeHandlerInput<ScmWorktreePruneRequest>) => Promise<ScmWorktreePruneResponse> | ScmWorktreePruneResponse;
        retire?: (input: BackendRuntimeHandlerInput<ScmWorktreeRetireRequest>) => Promise<ScmWorktreeRemoveResponse> | ScmWorktreeRemoveResponse;
        reinstate?: (input: BackendRuntimeHandlerInput<ScmWorktreeReinstateRequest>) => Promise<ScmWorktreeRemoveResponse> | ScmWorktreeRemoveResponse;
    }>;
    lifecycle?: Readonly<{
        init?: (input: BackendRuntimeHandlerInput<ScmRepositoryInitRequest>) => Promise<ScmRepositoryInitResponse> | ScmRepositoryInitResponse;
        clone?: (input: BackendRuntimeHandlerInput<ScmRepositoryCloneInput>) => Promise<ScmRepositoryCloneOutput> | ScmRepositoryCloneOutput;
        removeIndexLock?: (input: BackendRuntimeHandlerInput<ScmRepositoryRemoveIndexLockRequest>) => Promise<ScmRepositoryRemoveIndexLockResponse> | ScmRepositoryRemoveIndexLockResponse;
    }>;
    hosting?: Readonly<{
        repositoryDescribePublishTargets?: (
            input: BackendRuntimeHandlerInput<ScmHostingRepositoryDescribePublishTargetsRequest>
        ) => Promise<ScmHostingRepositoryDescribePublishTargetsResponse> | ScmHostingRepositoryDescribePublishTargetsResponse;
        repositoryPublish?: (
            input: BackendRuntimeHandlerInput<ScmHostingRepositoryPublishRequest>
        ) => Promise<ScmHostingRepositoryPublishResponse> | ScmHostingRepositoryPublishResponse;
        pullRequestList?: (input: BackendRuntimeHandlerInput<ScmPullRequestListRequest>) => Promise<ScmPullRequestListResponse> | ScmPullRequestListResponse;
        /**
         * Read states in input order using one observation of the admitted checkout.
         * Each entry retains the outcome of its ordinary state listing.
         */
        pullRequestListStates?: (input: BackendRuntimeHandlerInput<Readonly<{
            states: readonly NonNullable<ScmPullRequestListRequest['state']>[];
        }>>) => Promise<Readonly<{
            results: readonly (
                | Readonly<{ ok: true; response: Extract<ScmPullRequestListResponse, { success: true }> }>
                | Readonly<{ ok: false; error: ScmPullRequestErrorResponse & { actionErrorCode?: string } }>
            )[];
        }>>;
        pullRequestGet?: (input: BackendRuntimeHandlerInput<ScmPullRequestGetRequest>) => Promise<ScmPullRequestGetResponse> | ScmPullRequestGetResponse;
        pullRequestOpenCompose?: (
            input: BackendRuntimeHandlerInput<ScmPullRequestOpenComposeRequest>
        ) => Promise<ScmPullRequestOpenComposeResponse> | ScmPullRequestOpenComposeResponse;
        pullRequestOpenOrReuse?: (
            input: BackendRuntimeHandlerInput<ScmPullRequestOpenOrReuseRequest>
        ) => Promise<ScmPullRequestOpenOrReuseResponse> | ScmPullRequestOpenOrReuseResponse;
        pullRequestCheckout?: (
            input: BackendRuntimeHandlerInput<ScmPullRequestCheckoutRequest>
        ) => Promise<ScmPullRequestCheckoutResponse> | ScmPullRequestCheckoutResponse;
        pullRequestPrepareWorktree?: (
            input: BackendRuntimeHandlerInput<ScmPullRequestPrepareWorktreeRequest>
        ) => Promise<ScmPullRequestPrepareWorktreeResponse> | ScmPullRequestPrepareWorktreeResponse;
        pullRequestRunStacked?: (
            input: BackendRuntimeHandlerInput<ScmPullRequestRunStackedRequest>
        ) => Promise<ScmPullRequestRunStackedResponse> | ScmPullRequestRunStackedResponse;
    }>;
    stash?: Readonly<{
        create?: (input: BackendRuntimeHandlerInput<ScmStashCreateRequest>) => Promise<ScmStashCreateResponse> | ScmStashCreateResponse;
        drop?: (input: BackendRuntimeHandlerInput<ScmStashDropRequest>) => Promise<ScmStashDropResponse> | ScmStashDropResponse;
        pop?: (input: BackendRuntimeHandlerInput<ScmStashPopRequest>) => Promise<ScmStashPopResponse> | ScmStashPopResponse;
        apply?: (input: BackendRuntimeHandlerInput<ScmStashApplyRequest>) => Promise<ScmStashApplyResponse> | ScmStashApplyResponse;
        show?: (input: BackendRuntimeHandlerInput<ScmStashShowRequest>) => Promise<ScmStashShowResponse> | ScmStashShowResponse;
    }>;
    workspaceIntegration?: WorkspaceIntegrationHandlers;
}>;

export type BackendRuntimeRegistration = Readonly<{
    id: string;
    runtime?: Readonly<{
        repoModes: readonly ScmRepoMode[];
        capabilities: ScmBackendCapabilities;
        commands: readonly Readonly<{
            installableKey: string;
            command: string;
        }>[];
    }>;
    handlers: BackendRuntimeHandlers;
}>;

export type BackendCommandRunInput = Readonly<{
    installableKey: string;
    command: string;
    cwd: string;
    args: readonly string[];
    timeoutMs?: number;
    stdin?: string;
    /** Keep stdin open until this exact stdout line, then send the response and close it. */
    stdinInteraction?: Readonly<{
        readyLine: string;
        respond(): string | Promise<string>;
    }>;
    maxOutputBytes?: number;
    env?: Readonly<Record<string, string | undefined>>;
    signal?: AbortSignal;
}>;

export type BackendCommandStreamInput = BackendCommandRunInput & Readonly<{
    /** Consume admitted stdout bytes without buffering; stop acknowledges a settled read. */
    stdoutConsumer(chunk: Uint8Array): 'continue' | 'stop';
}>;

export type BackendCommandRunResult = Readonly<{
    success: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
    timedOut?: boolean;
    outputLimitExceeded?: boolean;
    /** Host executable resolution found no installed command; no process was started. */
    executableMissing?: true;
    /** The spawn failed and the host confirmed its cwd is missing or is not a directory. */
    workingDirectoryMissing?: true;
    /** The consumer settled its read and the host completed owned process cleanup. */
    stoppedEarly?: boolean;
}>;

export type BackendRuntimeServices = Readonly<{
    /** Host-recorded Project files clone source; guest Git configuration cannot replace it. */
    projectFilesSource?: ScmCredentialFreeRepositorySelectorV1;
    /** Host-private authentication; only credential-free HTTP reaches workspace Git. */
    repositoryTransport?: Readonly<{
        readonly requiresConnectedAccount: boolean;
        /** Another person's request on this Machine: every Git network command uses only their connected account,
         * through `run`, against the repository's own configured remote. Nothing else may authenticate. */
        readonly requesterAccountOnly?: true;
        run(input: Readonly<{ repositories: readonly Readonly<{ url: string; authorizationHeader?: string }>[];
            command: BackendCommandRunInput }>): Promise<BackendCommandRunResult>;
    }>;
    /** Optional host operation: every path addresses the admitted workspace's filesystem. */
    repositoryFileSystem?: Readonly<{
        lstat(path: string): Promise<Readonly<{ dev: number; ino: number; birthtimeMs?: number;
            mtimeMs?: number; size?: number;
            isFile?(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }>>;
        realpath(path: string): Promise<string>;
        readlink?(path: string): Promise<string>;
        readFile(path: string): Promise<Uint8Array>;
        writeFile(path: string, contents: Uint8Array): Promise<void>;
        stat(path: string): Promise<Readonly<{ isDirectory(): boolean; isFile?(): boolean;
            size?: number; mtimeMs?: number }>>;
        commandPaths?: Readonly<{ toCommandPath(path: string): string; fromCommandPath(path: string): string }>;
        /** Exclusive files, durable writes, and metadata stay in the same workspace as commands. */
        filePublication?: Readonly<{
            copyFileExclusive(from: string, to: string): Promise<Readonly<{ atime: Date; mtime: Date }>>;
            setFileTimes(path: string, atime: Date, mtime: Date): Promise<void>;
            accessExecutable(path: string): Promise<void>;
            openExclusiveFile(path: string): Promise<Readonly<{
                mode: number;
                writeFrom(sourcePath: string, mode?: number): Promise<void>;
                close(): Promise<void>;
            }>>;
        }>;
        mkdir(path: string, options?: Readonly<{ recursive?: boolean; mode?: number }>): Promise<unknown>;
        mkdtemp(prefix: string): Promise<string>;
        rm(path: string, options?: Readonly<{ recursive?: boolean; force?: boolean }>): Promise<void>;
        /** Local hosts may retain a directory inode across publication; targets use their metadata identity. */
        openDirectory?(path: string): Promise<Readonly<{ close(): Promise<void> }>>;
        readdir(path: string): Promise<string[]>;
        rename(from: string, to: string): Promise<void>;
        rmdir(path: string): Promise<void>;
        unlink(path: string): Promise<void>;
        writeExclusiveFile(path: string, contents: string): Promise<void>;
    }>;
    /** Environment inherited by this admitted SCM operation; absence makes environment-dependent operations unavailable. */
    readEnvironment?(): Readonly<Record<string, string | undefined>>;
    runCommand(input: BackendCommandRunInput): Promise<BackendCommandRunResult>;
    /** Optional operation: a buffered-only host cannot silently satisfy a streamed read. */
    runCommandStreaming?(input: BackendCommandStreamInput): Promise<BackendCommandRunResult>;
    /** Feed Git output to `git patch-id --verbatim` at the admitted workspace placement. */
    runGitPatchId?(input: BackendCommandRunInput): Promise<BackendCommandRunResult>;
    /** Host OS boundary: same-volume rename with no replacement, fenced to the reviewed source identity. */
    renamePathNoReplace?(input: Readonly<{ sourcePath: string; targetPath: string;
        expectedIdentity: Readonly<{ dev: string; ino: string }>; signal?: AbortSignal }>): Promise<void>;
    /** Storage's shared deletion boundary; callers retain SCM proof and their trusted pre-effect check. */
    removeRetainedPath?(input: Readonly<{ path: string; expectedIdentity: Readonly<{ dev: string; ino: string }>;
        beforeEffect(): Promise<void> }>): Promise<void>;
}>;

export {
    readCurrentBackendRuntimeServices,
    runWithBackendRuntimeServices,
} from './backendRuntimeServices.js';

/** @realm any */
export {
    ScmBackendCapabilitiesSchema,
    ScmBackendContributionSchema,
    createScmCapabilitiesFromBackendCapabilities,
    mapGitScmErrorCode,
    readGitScmSshFailure,
    mapSaplingScmErrorCode,
    supportedCapability,
    unsupportedCapability,
    resolveScmBackendCapabilities,
} from './backendProjections.js';

export {
    resolveScmBackendCommandMaxOutputBytes as resolveBackendCommandMaxOutputBytes,
    runScmBackendCommand as runBackendCommand,
} from './command.js';

export type {
    ScmBackendCommandInput as BackendCommandInput,
    ScmBackendCommandSpec as BackendCommandSpec,
} from './command.js';

export type { BackendRuntime } from '../activation.js';

// Pre-EU-4 source bridge for the still-live experimental SCM consumers. The
// final /scm/backend inventory excludes these predecessor identities, and no
// final declaration above depends on them.
export type ScmBackendCommandRunInput = BackendCommandRunInput;
export type ScmBackendCommandRunResult = BackendCommandRunResult;
export type ScmBackendRuntimeContext = BackendRuntimeContext;
export type ScmBackendRuntimeDetection = BackendRuntimeDetection;
export type ScmBackendRuntimeHandlerInput<TRequest> = BackendRuntimeHandlerInput<TRequest>;
export type ScmBackendRuntimeHandlers = BackendRuntimeHandlers;
export type ScmBackendRuntimeRegistration = BackendRuntimeRegistration;
export type ScmBackendRuntimeServices = BackendRuntimeServices;
export type ScmBackendRuntimeWorkspaceIntegrationHandlers = WorkspaceIntegrationHandlers;
export type ScmWorkspaceIntegrationCheckoutMaterializationRequest = CheckoutMaterializationRequest;
export type ScmWorkspaceIntegrationPortableWorkspacePathClassification = PortableWorkspacePathClassification;
export type ScmWorkspaceIntegrationPortableWorkspacePathRequest = PortableWorkspacePathRequest;
export type ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest = WorkspaceCheckoutCreationRequest;
export type ScmWorkspaceIntegrationWorkspaceCheckoutCreationResult = WorkspaceCheckoutCreationResult;
export type ScmWorkspaceIntegrationWorkspaceCheckoutKind = CreatableWorkspaceCheckoutKind;
export type ScmWorkspaceIntegrationWorkspaceCheckoutMaterializationRequest = WorkspaceCheckoutMaterializationRequest;
export type ScmWorkspaceIntegrationWorkspaceCheckoutMaterializationResult = WorkspaceCheckoutMaterializationResult;
export type ScmWorkspaceIntegrationWorkspaceCheckoutRealizationRequest = WorkspaceCheckoutRealizationRequest;
export type ScmWorkspaceIntegrationWorkspaceCheckoutRealizationResult = WorkspaceCheckoutRealizationResult;
export type ScmWorkspaceIntegrationWorkspaceLocationInspection = WorkspaceLocationInspection;
export type ScmWorkspaceIntegrationWorkspaceTransferEntry = WorkspaceTransferEntry;
export type ScmWorkspaceIntegrationWorkspaceTransferMetadata = WorkspaceTransferMetadata;
export type ScmWorkspaceIntegrationWorkspaceTransferRequest = WorkspaceTransferRequest;
export type ScmWorkspaceIntegrationWorkspaceTransferResult = WorkspaceTransferResult;

export {
    readCurrentBackendRuntimeServices as readCurrentScmBackendRuntimeServices,
    runWithBackendRuntimeServices as runWithScmBackendRuntimeServices,
} from './backendRuntimeServices.js';
