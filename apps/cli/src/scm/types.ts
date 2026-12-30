import type { BackendRuntimeContext, BackendRuntimeHandlers, BackendRuntimeWorktreesEnrichmentResponse, WorkspaceIntegrationHandlers, WorkspaceLocationInspection } from '@happier-dev/plugin-sdk/scm/backend';
import type { ScmCommandRunner } from './runtime';
import type {
    ScmBackendDescribeRequest,
    ScmBackendDescribeResponse,
    ScmBackendCapabilities,
    ScmBranchIntegrationRequest,
    ScmBranchIntegrationResponse,
    ScmBranchCheckoutRequest,
    ScmBranchCheckoutResponse,
    ScmBranchCreateRequest,
    ScmBranchCreateResponse,
    ScmBranchListRequest,
    ScmBranchListResponse,
    ScmBranchOperationControlRequest,
    ScmCapabilities,
    ScmChangeApplyRequest,
    ScmChangeApplyResponse,
    ScmChangeDiscardResponse,
    ScmCommitBackoutRequest,
    ScmCommitBackoutResponse,
    ScmCommitCreateRequest,
    ScmCommitCreateResponse,
    ScmCommitResolveOutcomeRequest,
    ScmCommitResolveOutcomeResponse,
    ScmDiffCommitRequest,
    ScmDiffCommitResponse,
    ScmDiffFileRequest,
    ScmDiffFileResponse,
    ScmLogListRequest,
    ScmLogListResponse,
    ScmHistoryEntriesRequest,
    ScmHistoryEntriesResponse,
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
    ScmHostingRepositoryDescribePublishTargetsRequest,
    ScmHostingRepositoryDescribePublishTargetsResponse,
    ScmHostingRepositoryPublishRequest,
    ScmHostingRepositoryPublishResponse,
    ScmRepositoryCloneInput,
    ScmRepositoryCloneOutput,
    ScmRemoteAddRequest,
    ScmRemoteManagementResponse,
    ScmRemotePublishRequest,
    ScmRemotePublishResponse,
    ScmRemoteRemoveRequest,
    ScmRemoteRequest,
    ScmRemoteResponse,
    ScmRemoteSetUrlRequest,
    ScmRepositoryInitRequest,
    ScmRepositoryInitResponse,
    ScmRepositoryRemoveIndexLockRequest,
    ScmRepositoryRemoveIndexLockResponse,
    ScmRepoMode,
    ScmReviewWorkspaceMaterializePreparedRequest,
    ScmReviewWorkspaceMaterializePreparedResponse,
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
    ScmStatusSnapshotRequest,
    ScmStatusSnapshotResponse,
    ScmWorktreeCreateRequest,
    ScmWorktreeCreateResponse,
    ScmWorktreesEnrichmentRequest,
    ScmWorktreePruneRequest,
    ScmWorktreePruneResponse,
    ScmWorktreeRemoveRequest,
    ScmWorktreeRetireRequest,
    ScmWorktreeReinstateRequest,
    ScmWorktreeRemoveResponse,
    ScmBackendId,
} from '@happier-dev/protocol';
import type { ScmArchivedCleanWorktreeRequest, ScmArchivedCleanWorktreeResult } from '@happier-dev/plugin-sdk/scm';
import type { ScmCommitUndoLastRequest, ScmCommitUndoLastResponse, ScmConflictAcceptSideRequest, ScmConflictMarkResolvedRequest } from '@happier-dev/protocol/scm';
import type { ScmBlameFileRequest, ScmBlameFileResponse, ScmFileAtRevisionRequest, ScmFileAtRevisionResponse } from '@happier-dev/protocol/scm';

import type { ScmWorkspaceIntegrationCheckoutMaterializationRequest } from './workspace/checkoutMaterialization';
import type {
    ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest,
    ScmWorkspaceIntegrationWorkspaceCheckoutCreationResult,
} from './workspace/workspaceCheckoutCreation';
import type {
    ScmWorkspaceIntegrationPortableWorkspacePathClassification,
    ScmWorkspaceIntegrationPortableWorkspacePathRequest,
} from './workspace/portableWorkspacePath';
import type {
    ScmWorkspaceIntegrationWorkspaceCheckoutRealizationRequest,
    ScmWorkspaceIntegrationWorkspaceCheckoutRealizationResult,
} from './workspace/workspaceCheckoutRealization';
import type { ScmWorkspaceIntegrationWorkspaceCheckoutMaterializationRequest } from './workspace/workspaceCheckoutMaterialization';
import type { ScmWorkspaceIntegrationWorkspaceCheckoutMaterializationResult } from './workspace/workspaceCheckoutMaterialization';
import type {
    ScmWorkspaceIntegrationWorkspaceTransferEntry,
    ScmWorkspaceIntegrationWorkspaceTransferMetadata,
    ScmWorkspaceIntegrationWorkspaceTransferRequest,
    ScmWorkspaceIntegrationWorkspaceTransferResult,
} from './workspace/workspaceTransfer';

export type ScmRepoDetection = {
    isRepo: boolean;
    rootPath: string | null;
    mode: ScmRepoMode | null;
};

export type ScmCommitTargetCaptureResponse = Awaited<ReturnType<NonNullable<NonNullable<BackendRuntimeHandlers['commit']>['captureTarget']>>>;

type PullRequestListStatesHandler = NonNullable<NonNullable<BackendRuntimeHandlers['hosting']>['pullRequestListStates']>;

export type ScmBackendContext = {
    cwd: string;
    projectKey: string;
    detection: ScmRepoDetection;
    signal?: AbortSignal;
    /** Bound by the host to the current Session's admitted Exec authority. */
    scmCommandRunner?: ScmCommandRunner;
    /** Host policy check for backend-derived filesystem mutation targets. */
    assertFilesystemPathAuthorized?: (targetPath: string) => void;
    beforeFilesystemMutation?: BackendRuntimeContext['beforeFilesystemMutation'];
};

export type ScmBackendSelection = {
    modeSelectionScores: Partial<Record<ScmRepoMode, number>>;
    preferenceAllowedModes?: readonly ScmRepoMode[];
};

export type ScmWorkspaceIntegrationWorkspaceLocationInspection = WorkspaceLocationInspection;

export type ScmWorkspaceIntegrationCheckoutDiscovery = NonNullable<WorkspaceLocationInspection['checkoutDiscovery']>[number];

export type ScmWorkspaceIntegrationPostMaterializationInput = Readonly<{
    context: ScmBackendContext;
    checkoutMaterialization: ScmWorkspaceIntegrationCheckoutMaterializationRequest;
    sourcePath?: string;
    previousTargetPath?: string;
    workspaceIntegrationMetadata?: ScmWorkspaceIntegrationWorkspaceTransferMetadata;
}>;

export type ScmWorkspaceIntegrationWorkspaceTransferInput = Readonly<{
  context: ScmBackendContext;
  workspaceTransfer: ScmWorkspaceIntegrationWorkspaceTransferRequest;
  artifactDirectory?: string;
}>;

export type ScmWorkspaceIntegrationWorkspaceTransferEntryInput = ScmWorkspaceIntegrationWorkspaceTransferEntry;

export type ScmWorkspaceIntegrationWorkspaceCheckoutMaterializationInput = Readonly<{
    context: ScmBackendContext;
    workspaceCheckoutMaterialization: ScmWorkspaceIntegrationWorkspaceCheckoutMaterializationRequest;
}>;

export type ScmWorkspaceIntegrationWorkspaceCheckoutCreationInput = Readonly<{
    context: ScmBackendContext;
    workspaceCheckoutCreation: ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest;
}>;

export type { ScmWorkspaceIntegrationWorkspaceCheckoutCreationResult };

export type ScmWorkspaceIntegrationWorkspaceCheckoutRealizationInput = Readonly<{
    context: ScmBackendContext;
    workspaceCheckoutRealization: ScmWorkspaceIntegrationWorkspaceCheckoutRealizationRequest;
}>;

export type { ScmWorkspaceIntegrationWorkspaceCheckoutRealizationResult };

export type ScmWorkspaceIntegrationPrepareReviewWorkspaceInput = Readonly<{
    context: ScmBackendContext;
    request: ScmReviewWorkspaceMaterializePreparedRequest;
}>;

export type ScmWorkspaceIntegrationVerifyPreparedReviewWorkspaceInput = Readonly<{
    context: ScmBackendContext;
    request: ScmReviewWorkspaceMaterializePreparedRequest & Readonly<{
        verification: Readonly<{ targetPath: string }>;
    }>;
}>;

export type ScmWorkspaceIntegrationPortableWorkspaceEntriesInput = Readonly<{
    entries: readonly Readonly<{
        relativePath: string;
    }>[];
}>;

export type ScmWorkspaceIntegrationAdministrativePathInput = Readonly<{
    relativePath: string;
}>;

export type ScmWorkspaceIntegrationPortableWorkspacePathInput = ScmWorkspaceIntegrationPortableWorkspacePathRequest;

export type ScmWorkspaceIntegration = Readonly<{
    checkoutRef?: WorkspaceIntegrationHandlers['checkoutRef'];
    fetchCommitRef?: WorkspaceIntegrationHandlers['fetchCommitRef'];
    resolveCommitRef?: WorkspaceIntegrationHandlers['resolveCommitRef'];
    exportCommit?: WorkspaceIntegrationHandlers['exportCommit'];
    classifyDirectoryIgnores?: WorkspaceIntegrationHandlers['classifyDirectoryIgnores'];
    watchInputs?: WorkspaceIntegrationHandlers['watchInputs'];
    readWorktreePullRequestStatuses?: WorkspaceIntegrationHandlers['readWorktreePullRequestStatuses'];
    inspectWorkspaceLocation?: (input: Readonly<{
        context: ScmBackendContext;
    }>) => Promise<ScmWorkspaceIntegrationWorkspaceLocationInspection | null>;
    reconcilePostMaterialization?: (input: ScmWorkspaceIntegrationPostMaterializationInput) => Promise<void>;
    prepareReviewWorkspace?: (
        input: ScmWorkspaceIntegrationPrepareReviewWorkspaceInput,
    ) => Promise<ScmReviewWorkspaceMaterializePreparedResponse>;
    verifyPreparedReviewWorkspace?: (
        input: ScmWorkspaceIntegrationVerifyPreparedReviewWorkspaceInput,
    ) => Promise<ScmReviewWorkspaceMaterializePreparedResponse>;
    realizeWorkspaceCheckout?: (
        input: ScmWorkspaceIntegrationWorkspaceCheckoutRealizationInput,
    ) => Promise<ScmWorkspaceIntegrationWorkspaceCheckoutRealizationResult>;
    createWorkspaceCheckout?: (
        input: ScmWorkspaceIntegrationWorkspaceCheckoutCreationInput,
    ) => Promise<ScmWorkspaceIntegrationWorkspaceCheckoutCreationResult>;
    materializeWorkspaceCheckout?: (
        input: ScmWorkspaceIntegrationWorkspaceCheckoutMaterializationInput,
    ) => Promise<ScmWorkspaceIntegrationWorkspaceCheckoutMaterializationResult | void>;
    resolveWorkspaceTransfer?: (input: ScmWorkspaceIntegrationWorkspaceTransferInput) => Promise<ScmWorkspaceIntegrationWorkspaceTransferResult | null>;
    resolveWorkspaceTransferEntries?: (input: ScmWorkspaceIntegrationWorkspaceTransferInput) => Promise<readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[] | null>;
    resolveWorkspaceTransferMetadata?: (input: ScmWorkspaceIntegrationWorkspaceTransferInput) => Promise<ScmWorkspaceIntegrationWorkspaceTransferMetadata | null>;
    assertPortableWorkspaceEntries?: (input: ScmWorkspaceIntegrationPortableWorkspaceEntriesInput) => Promise<void>;
    classifyPortableWorkspaceTransferEntry?: (
        input: ScmWorkspaceIntegrationWorkspaceTransferEntryInput,
    ) => ScmWorkspaceIntegrationPortableWorkspacePathClassification;
    isAdministrativeWorkspacePath?: (input: ScmWorkspaceIntegrationAdministrativePathInput) => boolean;
    classifyPortableWorkspacePath?: (input: ScmWorkspaceIntegrationPortableWorkspacePathInput) => ScmWorkspaceIntegrationPortableWorkspacePathClassification;
}>;

export interface ScmBackend {
    id: ScmBackendId;
    localId?: ScmBackendId;
    kind?: string;
    declaredCapabilities?: ScmBackendCapabilities;
    selection: ScmBackendSelection;
    workspaceIntegration?: ScmWorkspaceIntegration;
    detectRepo(input: { cwd: string; includeRetainedWorktrees?: boolean }): Promise<ScmRepoDetection>;
    getCapabilities(input: {
        mode: ScmRepoMode | null;
        executableAvailable?: boolean;
    }): ScmCapabilities;
    describeBackend(input: {
        context: ScmBackendContext;
        request: ScmBackendDescribeRequest;
    }): Promise<ScmBackendDescribeResponse>;
    statusSnapshot(input: {
        context: ScmBackendContext;
        request: ScmStatusSnapshotRequest;
    }): Promise<ScmStatusSnapshotResponse>;
    worktreesEnrichment?(input: {
        context: ScmBackendContext;
        request: ScmWorktreesEnrichmentRequest;
        /** Host only: statuses already read with `GIT_WORKTREE_CHANGES_STATUS_ARGS`, by requested path. */
        gitWorktreeChangeStatuses?: ReadonlyMap<string, string>;
    }): Promise<BackendRuntimeWorktreesEnrichmentResponse>;
    ignoredPaths?(input: { context: ScmBackendContext; request: { cwd?: string }; signal?: AbortSignal }):
        Promise<Awaited<ReturnType<NonNullable<NonNullable<BackendRuntimeHandlers['read']>['ignoredPaths']>>>>;
    diffFile(input: {
        context: ScmBackendContext;
        request: ScmDiffFileRequest;
    }): Promise<ScmDiffFileResponse>;
    blameFile?(input: {
        context: ScmBackendContext;
        request: ScmBlameFileRequest;
        signal?: AbortSignal;
    }): Promise<ScmBlameFileResponse>;
    fileAtRevision?(input: {
        context: ScmBackendContext;
        request: ScmFileAtRevisionRequest;
        fetchMissingCommit?: true;
        signal?: AbortSignal;
    }): Promise<ScmFileAtRevisionResponse>;
    diffCommit(input: {
        context: ScmBackendContext;
        request: ScmDiffCommitRequest;
    }): Promise<ScmDiffCommitResponse>;
    changeInclude(input: {
        context: ScmBackendContext;
        request: ScmChangeApplyRequest;
    }): Promise<ScmChangeApplyResponse>;
    changeExclude(input: {
        context: ScmBackendContext;
        request: ScmChangeApplyRequest;
    }): Promise<ScmChangeApplyResponse>;
    changeDiscard(input: {
        context: ScmBackendContext;
        request: Parameters<NonNullable<NonNullable<BackendRuntimeHandlers['changeSet']>['discard']>>[0]['request'];
    }): Promise<ScmChangeDiscardResponse>;
    commitCreate(input: {
        context: ScmBackendContext;
        request: ScmCommitCreateRequest;
    }): Promise<ScmCommitCreateResponse>;
    commitUndoLast?(input: { context: ScmBackendContext; request: ScmCommitUndoLastRequest }): Promise<ScmCommitUndoLastResponse>;
    commitResolveOutcome?(input: { context: ScmBackendContext; request: ScmCommitResolveOutcomeRequest }): Promise<ScmCommitResolveOutcomeResponse>;
    commitCaptureTarget?: NonNullable<BackendRuntimeHandlers['commit']>['captureTarget'];
    commitBackout(input: {
        context: ScmBackendContext;
        request: ScmCommitBackoutRequest;
    }): Promise<ScmCommitBackoutResponse>;
    logList(input: {
        context: ScmBackendContext;
        request: ScmLogListRequest;
    }): Promise<ScmLogListResponse>;
    historyEntries?(input: {
        context: ScmBackendContext;
        request: ScmHistoryEntriesRequest;
    }): Promise<ScmHistoryEntriesResponse>;
    branchList(input: {
        context: ScmBackendContext;
        request: ScmBranchListRequest;
    }): Promise<ScmBranchListResponse>;
    branchCreate(input: {
        context: ScmBackendContext;
        request: ScmBranchCreateRequest;
    }): Promise<ScmBranchCreateResponse>;
    branchCheckout(input: {
        context: ScmBackendContext;
        request: ScmBranchCheckoutRequest;
    }): Promise<ScmBranchCheckoutResponse>;
    branchMerge(input: {
        context: ScmBackendContext;
        request: ScmBranchIntegrationRequest;
    }): Promise<ScmBranchIntegrationResponse>;
    branchRebase(input: {
        context: ScmBackendContext;
        request: ScmBranchIntegrationRequest;
    }): Promise<ScmBranchIntegrationResponse>;
    branchOperationContinue(input: {
        context: ScmBackendContext;
        request: ScmBranchOperationControlRequest;
    }): Promise<ScmBranchIntegrationResponse>;
    branchOperationAbort(input: {
        context: ScmBackendContext;
        request: ScmBranchOperationControlRequest;
    }): Promise<ScmBranchIntegrationResponse>;
    branchOperationSkip?(input: {
        context: ScmBackendContext;
        request: ScmBranchOperationControlRequest;
    }): Promise<ScmBranchIntegrationResponse>;
    conflictAcceptSide?(input: {
        context: ScmBackendContext;
        request: ScmConflictAcceptSideRequest;
    }): Promise<ScmBranchIntegrationResponse>;
    conflictMarkResolved?(input: {
        context: ScmBackendContext;
        request: ScmConflictMarkResolvedRequest;
    }): Promise<ScmBranchIntegrationResponse>;
    worktreeCreate(input: {
        context: ScmBackendContext;
        request: ScmWorktreeCreateRequest;
    }): Promise<ScmWorktreeCreateResponse>;
    worktreeRemove(input: {
        context: ScmBackendContext;
        request: ScmWorktreeRemoveRequest;
    }): Promise<ScmWorktreeRemoveResponse>;
    worktreeRetire?(input: { context: ScmBackendContext; request: ScmWorktreeRetireRequest }): Promise<ScmWorktreeRemoveResponse>;
    worktreeRemoveArchivedClean?(input: { context: ScmBackendContext; request: ScmArchivedCleanWorktreeRequest }): Promise<ScmArchivedCleanWorktreeResult>;
    worktreeReinstate?(input: { context: ScmBackendContext; request: ScmWorktreeReinstateRequest }): Promise<ScmWorktreeRemoveResponse>;
    worktreePrune(input: {
        context: ScmBackendContext;
        request: ScmWorktreePruneRequest;
    }): Promise<ScmWorktreePruneResponse>;
    remoteAdd(input: {
        context: ScmBackendContext;
        request: ScmRemoteAddRequest;
    }): Promise<ScmRemoteManagementResponse>;
    remoteSetUrl(input: {
        context: ScmBackendContext;
        request: ScmRemoteSetUrlRequest;
    }): Promise<ScmRemoteManagementResponse>;
    remoteRemove(input: {
        context: ScmBackendContext;
        request: ScmRemoteRemoveRequest;
    }): Promise<ScmRemoteManagementResponse>;
    remoteFetch(input: {
        context: ScmBackendContext;
        request: ScmRemoteRequest;
    }): Promise<ScmRemoteResponse>;
    remotePull(input: {
        context: ScmBackendContext;
        request: ScmRemoteRequest;
    }): Promise<ScmRemoteResponse>;
    remotePush(input: {
        context: ScmBackendContext;
        request: ScmRemoteRequest;
    }): Promise<ScmRemoteResponse>;
    remotePublish(input: {
        context: ScmBackendContext;
        request: ScmRemotePublishRequest;
    }): Promise<ScmRemotePublishResponse>;
    pullRequestList?(input: {
        context: ScmBackendContext;
        request: ScmPullRequestListRequest;
    }): Promise<ScmPullRequestListResponse>;
    pullRequestListStates?(input: {
        context: ScmBackendContext;
        request: Parameters<PullRequestListStatesHandler>[0]['request'];
    }): ReturnType<PullRequestListStatesHandler>;
    pullRequestGet?(input: {
        context: ScmBackendContext;
        request: ScmPullRequestGetRequest;
    }): Promise<ScmPullRequestGetResponse>;
    pullRequestOpenCompose?(input: {
        context: ScmBackendContext;
        request: ScmPullRequestOpenComposeRequest;
    }): Promise<ScmPullRequestOpenComposeResponse>;
    pullRequestOpenOrReuse?(input: {
        context: ScmBackendContext;
        request: ScmPullRequestOpenOrReuseRequest;
    }): Promise<ScmPullRequestOpenOrReuseResponse>;
    pullRequestCheckout?(input: {
        context: ScmBackendContext;
        request: ScmPullRequestCheckoutRequest;
    }): Promise<ScmPullRequestCheckoutResponse>;
    pullRequestPrepareWorktree?(input: {
        context: ScmBackendContext;
        request: ScmPullRequestPrepareWorktreeRequest;
    }): Promise<ScmPullRequestPrepareWorktreeResponse>;
    pullRequestRunStacked?(input: {
        context: ScmBackendContext;
        request: ScmPullRequestRunStackedRequest;
    }): Promise<ScmPullRequestRunStackedResponse>;
    hostingRepositoryDescribePublishTargets?(input: {
        context: ScmBackendContext;
        request: ScmHostingRepositoryDescribePublishTargetsRequest;
    }): Promise<ScmHostingRepositoryDescribePublishTargetsResponse>;
    repositoryInit?(input: {
        context: ScmBackendContext;
        request: ScmRepositoryInitRequest;
    }): Promise<ScmRepositoryInitResponse>;
    hostingRepositoryPublish?(input: {
        context: ScmBackendContext;
        request: ScmHostingRepositoryPublishRequest;
    }): Promise<ScmHostingRepositoryPublishResponse>;
    repositoryClone?(input: {
        context: ScmBackendContext;
        request: ScmRepositoryCloneInput;
    }): Promise<ScmRepositoryCloneOutput>;
    removeIndexLock?(input: {
        context: ScmBackendContext;
        request: ScmRepositoryRemoveIndexLockRequest;
    }): Promise<ScmRepositoryRemoveIndexLockResponse>;
    stashList(input: {
        context: ScmBackendContext;
        request: ScmStashListRequest;
    }): Promise<ScmStashListResponse>;
    stashCreate?(input: {
        context: ScmBackendContext;
        request: ScmStashCreateRequest;
    }): Promise<ScmStashCreateResponse>;
    stashDrop(input: {
        context: ScmBackendContext;
        request: ScmStashDropRequest;
    }): Promise<ScmStashDropResponse>;
    stashPop(input: {
        context: ScmBackendContext;
        request: ScmStashPopRequest;
    }): Promise<ScmStashPopResponse>;
    stashApply(input: {
        context: ScmBackendContext;
        request: ScmStashApplyRequest;
    }): Promise<ScmStashApplyResponse>;
    stashShow(input: {
        context: ScmBackendContext;
        request: ScmStashShowRequest;
    }): Promise<ScmStashShowResponse>;
}
