import { SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1, SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ScmRepositoryFilesCurrentBranchInputV1, ScmRepositoryFilesPullRequestInputV1 } from '@happier-dev/protocol/scm/repositoryFilesPullRequest';
import {
    commitRepositoryFilesOnCurrentBranch, hasConcurrentSafePaths, openRepositoryFilesPullRequest, prepareRepositoryFilesPullRequest,
    type RepositoryFilesPullRequestHost,
} from './repositoryFilesPullRequest';
import { runWithScmBackendRegistryLease } from '@/scm/scmBackendCatalog';
import { resolveIsAdministrativeWorkspacePathWithScmWorkspace } from '@/scm/workspace/workspacePortability';
import { writeFileForRpc } from '@/rpc/handlers/fileSystem/writeFileForRpc';
import { executeFilesystemMutationAction } from '@/rpc/handlers/fileSystem/pathMutationHandlers';
import { relative, resolve } from 'node:path';
import { projectVerifiedExternalActionRequesterContext, selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readScmRequestGitIdentity, runWithGitIdentity } from '@/scm/gitIdentity';
import type { ScmBackendContext } from '@/scm/types';
import { runWithScmHostingActionExecutor } from '../hostingProviders/executionAuthority';
import { discoverScmRepositories } from '../repositoryDiscovery';
import type { ScmRepositoryDiscoverRequest } from '@happier-dev/protocol/scm/repositoryDiscovery';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionExecuteFailureSchema, isActionExecuteFailure, projectActionFailureCauseV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { FileReviewNoteV1, FileReviewNoteOperationV1 } from '@happier-dev/protocol/messages/structured/fileReviewNoteV1';
import { scmPathMatchesScopePath } from '@happier-dev/protocol/scm/pathScope';
import { ScmSelectedMutationPathSchema } from '@happier-dev/protocol/scm/selectedMutationPath';
import { logger } from '@/ui/logger';
import type { ScmHistoryEntriesRequest, ScmHistoryEntriesResponse } from '@happier-dev/protocol/scm/entriesHistoryV1';
import { SCM_OPERATION_ERROR_CODES, ScmOperationErrorCodeSchema } from '@happier-dev/protocol/scm/operationError';
import { ScmDiffSummaryErrorCodeSchema, ScmDiffSummaryGenerateInputSchema } from '@happier-dev/protocol/scm/diffSummary';
import type { ScmComparisonCaptureActionInput, ScmDiffSummaryGenerateOutput } from '@happier-dev/protocol/scm/diffSummary';
import type { ScmDiffSummaryResult } from '@happier-dev/protocol/scm/diffSummaryResult';
import { ScmDiffSummaryResultClearInputSchema, ScmDiffSummaryResultListInputSchema, ScmDiffSummaryResultReadInputSchema } from '@happier-dev/protocol/scm/diffSummaryResult';
import { executeScmDiffSummaryClear } from '@happier-dev/protocol/scm';
import { buildReviewUnits } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { readScmLiveReviewedMarksSource, type ScmReviewedMarksSource, type ScmReviewedUnmarkInput } from '@happier-dev/protocol/scm/reviewedMarks';
import type { ScmActionExecute, ActionExecutorContext, ScmComparison, ScmReviewedMarkInput, ScmReviewedMarkResponse, ScmActionId, ScmHostingRepositoryDescribePublishTargetsRequest, ScmHostingRepositoryDescribePublishTargetsResponse, ScmHostingRepositoryPublishRequest, ScmHostingRepositoryPublishResponse, ScmPullRequestCheckoutRequest, ScmPullRequestCheckoutResponse, ScmPullRequestGetRequest, ScmPullRequestGetResponse, ScmPullRequestListRequest, ScmPullRequestListResponse, ScmPullRequestOpenComposeRequest, ScmPullRequestOpenComposeResponse, ScmPullRequestOpenOrReuseRequest, ScmPullRequestOpenOrReuseResponse, ScmPullRequestPrepareWorktreeRequest, ScmPullRequestPrepareWorktreeResponse, ScmPullRequestRunStackedRequest, ScmPullRequestRunStackedResponse, ScmReviewWorkspaceMaterializePreparedRequest, ScmReviewWorkspaceMaterializePreparedResponse, ScmRepositoryCloneInput, ScmRepositoryCloneOutput, ScmRepositoryInitRequest, ScmRepositoryInitResponse, ScmRepositoryRemoveIndexLockRequest, ScmRepositoryRemoveIndexLockResponse } from '@happier-dev/protocol';
import { admitScmRemotePolicy } from '@happier-dev/protocol/scm/remotePolicy';
import { parseScmPatchPaths } from '@happier-dev/protocol/scm';
import { admitScmCommitPolicy, admitScmCommitUndoLast } from '@happier-dev/protocol/scm/capabilities';
import { normalizeScmOperationOutcome, ScmOperationOutcomeSchema } from '@happier-dev/protocol/scm/operationOutcome';
import type * as scm from '@happier-dev/protocol/scm';
import { parseScmRepositoryCloneRpcRequest, projectScmLegacyRpcResponse } from './scmRpcCompatibility';
import { isStoredScmReviewEvidenceAction } from './placement';
import { prepareDiscardAgainstComparison, type PreparedComparisonDiscard } from './discard/discardAgainstComparison';
import { applySuggestions } from './applySuggestions';
import { WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/machines/workspaceFiles';

import { resolveFilesystemAccessPolicy, type FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import type { ScmBackendRegistry } from '@/scm/registry';
import { resolveCwd, describeScmGitIdentity, normalizeRepoRootRelativePath, runScmCommand } from '@/scm/runtime';
import { createNonRepositoryScmSnapshotResponse, notRepositoryResponse, runScmRoute } from '@/scm/rpc/dispatch';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { captureScmComparison, readCapturedScmComparison, readCapturedScmComparisonFile, readCapturedScmComparisonPage, readCurrentWholeWorkingTreeComparison } from '@/scm/comparisons/captureScmComparison';
import { findCapturedComparisonFile, projectCapturedComparison, projectCapturedScmOutput } from '@/scm/comparisons/projectCapturedComparison';
import { readGitComparisonChangedPaths } from '@/scm/comparisons/readGitComparisonFiles';
import type { ReadRepositoryCheckpointTranscriptPage } from '@/scm/checkpoints/readRepositoryCheckpointTranscriptPage';
import { readPullRequestComparisonHead, type ReadPullRequestComparisonPage } from '@/scm/comparisons/readPullRequestComparisonPage';
import { executeScmDiffSummaryResultAction } from './executeScmDiffSummaryResultAction';
import { isScmDiffSummarySevenDayCostRecord, summarizeScmDiffSummarySevenDayCost } from './scmDiffSummarySevenDayCost';
import { executeScmCommitPlanAction } from '../commitPlans/executeScmCommitPlanAction';
import { readRepositoryCheckpointBranchEvidence, readRepositoryCheckpointPullRequestEvidence } from '../checkpoints/sessionEvidence';
import { scmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import { configuration } from '@/configuration';
import { readActionPrincipalAccountId } from '@/session/actions/actionPrincipalAccount';
import { readScmAccountScope, runWithScmAccountScope } from '@/scm/accountScope';
import { scmRpcOperationContextStorage } from '@/scm/rpc/operationContext';
import { isExecutionRunInRequesterAccountScope } from '@/agent/runtime/bridges/executionRun/requesterScope';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { resolveScmHostingRepositoryAddress } from '@/scm/hostingProviders/resolveAddress';
import { readScmHostingRepository } from '@/scm/hostingProviders/readRepository';
import type { ResolvedScmHostingProviderRegistry } from '@/scm/hostingProviders/registry';
import type { ScmHostingRepositoryResolveAddressRequestV1 } from '@happier-dev/protocol/scm/repositoryClone';
import type { ScmHostingRepositoryGetRequestV1 } from '@happier-dev/protocol/scm/repositoryClone';
import { withRepositoryAccountSelection } from '@/scm/withRepositoryAccountSelection';
import {
    runScmHostingRepositoryDescribePublishTargetsRoute,
    runScmHostingRepositoryPublishRoute,
    runScmRepositoryCloneRoute,
    runScmRepositoryInitRoute,
    runScmRepositoryRemoveIndexLockRoute,
} from '@/scm/rpc/repositoryProvisioningDispatch';

type ScmDiffSummaryActionId = Extract<ScmActionId, 'scm.diffSummary.generate' | 'scm.diffSummary.draftPullRequest'>;
type LocalScmActionId = Exclude<ScmActionId, ScmDiffSummaryActionId>;

type RunMutation = <T>(operation: () => Promise<T>) => Promise<T>;

/**
 * Every list of files counts its paths from the repository's own folder, so a write does too, also for a Session in a
 * folder inside it. A caller that may only write in its own folder is refused for a path outside it; the Machine's owner is not.
 */
function atRepositoryRoot(context: ScmBackendContext, paths: readonly string[] = []): ScmBackendContext {
    const cwd = context.detection.rootPath ?? context.cwd;
    for (const path of paths) context.assertFilesystemPathAuthorized?.(resolve(cwd, path));
    return { ...context, cwd };
}

/** A request on Windows may name a file with `\\`; the changed files of the repository never do. */
const isWithinRequestedPath = (changedPath: string, requestedPath: string) => {
    const requested = normalizeRepoRootRelativePath(requestedPath);
    return scmPathMatchesScopePath({ changedPath, scopePath: requested.ok ? requested.relativePath : requestedPath });
};
const namedChangePaths = ({ paths = [], patch }: scm.ScmChangeApplyRequest) => [...paths, ...(patch ? parseScmPatchPaths(patch) : [])];

/** The Session's own folder as the repository names it; empty at the repository's own folder. */
function folderInRepository({ cwd, detection }: ScmBackendContext): string {
    const folder = relative(detection.rootPath ?? cwd, cwd).replace(/\\/g, '/');
    return folder.startsWith('..') ? '' : folder;
}

type PlainOrComparisonDiscard = scm.ScmChangeDiscardRequest['entries'][number];

/** Sorts out what changed after the list was made. A renamed file is one file under two names, listed one after the other. */
async function selectUnchangedSince(context: ScmBackendContext, listed: readonly PlainOrComparisonDiscard[], since: number) {
    const root = context.detection.rootPath ?? context.cwd;
    const changedAt = await Promise.all(listed.map(async ({ path }) => {
        try { return (await currentWorkspaceSource().lstat(resolve(root, path))).ctimeMs; }
        catch (error) {
            if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
            throw error;
        }
    }));
    const newer = changedAt.map(at => at !== null && at > since);
    let files = 0;
    listed.forEach(({ kind }, index) => {
        const pair = kind === 'renamed' && listed[index + 1]?.kind === 'deleted';
        if (pair) newer[index] = newer[index + 1] = newer[index]! || newer[index + 1]!;
        if (newer[index] && !(kind === 'deleted' && listed[index - 1]?.kind === 'renamed')) files += 1;
    });
    return {
        kept: listed.filter((_, index) => newer[index]),
        // A new file that is gone already needs nothing more.
        entries: listed.filter(({ kind }, index) => !newer[index] && !(kind === 'untracked' && changedAt[index] === null)),
        sentence: files === 1 ? '1 file changed after it was listed and was kept.' : `${files} files changed after they were listed and were kept.`,
    };
}

export type ExecuteScmDiffSummaryAction = (input: Readonly<{
    request: unknown;
}>) => Promise<unknown>;

export type ExecuteScmActionOperationParams = Readonly<{
    emitFileReviewNote?: (note: FileReviewNoteV1 & Readonly<{ sessionId: string }>) => Promise<void>;
    actionId: ScmActionId;
    input: unknown;
    workingDirectory: string;
    accessPolicy?: FilesystemAccessPolicy;
    repositoryPolicy?: FilesystemAccessPolicy;
    signal?: AbortSignal;
    registry?: ScmBackendRegistry;
    hostingProviderRegistry?: ResolvedScmHostingProviderRegistry;
    runMutation?: RunMutation;
    executeDiffSummary?: ExecuteScmDiffSummaryAction;
    readComparisonTranscriptPage?: ReadRepositoryCheckpointTranscriptPage;
    readPullRequestComparisonPage?: ReadPullRequestComparisonPage;
    sessionId?: string;
    /** Host admission for stored provenance; undefined explicitly asks for unscoped access. */
    authorizeSession?: (sessionId: string | undefined) => Promise<boolean>;
    executeCanonicalAction?: Parameters<ScmActionExecute>[0]['executeCanonicalAction'];
    executeHostingProviderAction?: Parameters<ScmActionExecute>[0]['executeHostingProviderAction'];
    /** Exact host-stamped caller context, never parsed from SCM Action input. */
    actionContext?: ActionExecutorContext;
    /** Installed lifecycle owner; RPC adapters delegate rather than emitting removal. */
    removeWorktree?: (input: Readonly<{ worktreePath: string; request: scm.ScmWorktreeRemoveRequest;
        remove(beforeEffect: NonNullable<ScmBackendContext['beforeFilesystemMutation']>): Promise<scm.ScmWorktreeRemoveResponse> }>) => Promise<scm.ScmWorktreeRemoveResponse>;
    executeReviewedMarks?: (evidence: ScmComparison | ScmReviewedMarksSource, request: ScmReviewedUnmarkInput, reviewed: boolean) => Promise<ScmReviewedMarkResponse>;
    /** Released RPC readers have a closed outer error-code vocabulary. */
    rpcCompatibility?: true;
    deliverFileAtRevision?: (request: scm.ScmFileAtRevisionRequest, response: scm.ScmFileAtRevisionResponse, signal?: AbortSignal) => Promise<scm.ScmFileReadResponse>;
    prepareFileBytesExport?: (input: import('./deliverScmFileAtRevision').ScmFileBytesExportInput) => ReturnType<typeof import('./deliverScmFileAtRevision').prepareScmFileBytesExport>;
}>;

async function admitReviewScope(params: ExecuteScmActionOperationParams,
    scope: Readonly<{ cwd: string; sessionId?: string; sourceSessionId?: string }>): Promise<boolean> {
    if (params.actionContext?.serverId
        && !await isServerProfileHomeIdentity(configuration.activeServerId, params.actionContext.serverId)) return false;
    if (!resolveCwd(scope.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy()).ok) return false;
    const sessionIds = new Set([scope.sessionId, scope.sourceSessionId].filter((id): id is string => Boolean(id)));
    // Empty provenance is still protected scope: a Session/shared caller must
    // not skip the same host decision consumed by every retained-result effect.
    if (sessionIds.size === 0 && params.authorizeSession
        && isStoredScmReviewEvidenceAction(params.actionId, params.input as Readonly<Record<string, unknown>>)) {
        return params.authorizeSession(undefined).catch(() => false);
    }
    for (const sessionId of sessionIds) {
        if (!params.authorizeSession || !await params.authorizeSession(sessionId).catch(() => false)) return false;
    }
    return true;
}

const reviewUnavailable = { success: false as const, errorCode: 'result_unavailable' as const, error: 'Saved result is unavailable for this caller.' };
const workEvidenceUnavailable = { success: false as const, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
    error: 'Session evidence is unavailable for this caller.' };

async function runLocalScmAction(params: ExecuteScmActionOperationParams & Readonly<{
    actionId: LocalScmActionId;
}>): Promise<unknown> {
    const folderRoute = {
        workingDirectory: params.workingDirectory,
        ...(params.accessPolicy ? { accessPolicy: params.accessPolicy } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.registry ? { registry: params.registry } : {}),
    } as const;
    const routeBase = {
        ...folderRoute,
        ...(params.repositoryPolicy ? { repositoryPolicy: params.repositoryPolicy } : {}),
    } as const;
    const runMutation: RunMutation = params.runMutation ?? (async (operation) => await operation());

    if (params.actionId === 'scm.diffSummary.result.read') {
        try {
            const request = ScmDiffSummaryResultReadInputSchema.parse(params.input);
            const authorized = resolveCwd(request.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy());
            if (!authorized.ok) return reviewUnavailable;
            return await scmDiffSummaryResultStore.read({ ...request, cwd: authorized.cwd,
                ...(params.sessionId ? { sessionId: params.sessionId } : {}) }, { admitScope: scope => admitReviewScope(params, scope) });
        } catch { return reviewUnavailable; }
    }

    // Scope comes from protected retained state. Input selectors never grant Session access.
    const capturedMarks = (params.actionId === 'scm.diffSummary.reviewed.mark' || params.actionId === 'scm.diffSummary.reviewed.unmark')
        && 'v' in (params.input as ScmReviewedMarkInput);
    if (params.actionId.startsWith('scm.diffSummary.') && params.actionId !== 'scm.diffSummary.capture'
        && params.actionId !== 'scm.diffSummary.result.list' && params.actionId !== 'scm.diffSummary.result.clear' && !capturedMarks) {
        const request = params.input as { cwd: string; resultId: string };
        const scope = await scmDiffSummaryResultStore.readStoredScope({ cwd: request.cwd, resultId: request.resultId,
            ...(params.sessionId ? { sessionId: params.sessionId } : {}) }).catch(() => null);
        if (!scope || !await admitReviewScope(params, scope)) return reviewUnavailable;
    }

    switch (params.actionId) {
        case 'scm.suggestion.apply':
            return runMutation(() => applySuggestions(params.input as scm.ScmSuggestionApplyRequest, folderRoute));
        case 'scm.hostingRepository.get':
            return readScmHostingRepository({
                selector: (params.input as ScmHostingRepositoryGetRequestV1).selector,
                registry: params.hostingProviderRegistry, signal: params.signal,
            });
        case 'scm.hostingRepository.resolveAddress':
            return resolveScmHostingRepositoryAddress({
                address: (params.input as ScmHostingRepositoryResolveAddressRequestV1).address,
                includeDefaultBranch: true,
                registry: params.hostingProviderRegistry, signal: params.signal,
            });
        case 'scm.diffSummary.result.list': {
            try {
                const input = ScmDiffSummaryResultListInputSchema.parse(params.input);
                const query = input.query;
                const authorized = query ? resolveCwd(query.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy()) : null;
                if (authorized && !authorized.ok) return reviewUnavailable;
                const inventory = await scmDiffSummaryResultStore.list({ admitScope: scope => admitReviewScope(params, scope),
                    ...(query && authorized?.ok ? { query: { ...query, cwd: authorized.cwd } } : {}),
                    ...(params.signal ? { signal: params.signal } : {}) });
                if (!input.includeUsage) return { success: true, ...inventory };
                const results = inventory.results;
                const untilMs = Date.now();
                const { readRetainedExecutionRunRecords } = await import('@/daemon/executionRunRegistry');
                const records = await readRetainedExecutionRunRecords().catch(() => null);
                // Permission-filter costs too: unrelated workspace usage is not this caller's data.
                const allowedRecords = [];
                const requesterAccountId = readScmAccountScope();
                for (const record of records ?? []) {
                    if (!isExecutionRunInRequesterAccountScope(record, requesterAccountId)) continue;
                    if (!isScmDiffSummarySevenDayCostRecord(record.state, untilMs)) continue;
                    const cwd = record.state.launch?.cwd;
                    const sessionId = record.state.sessionId;
                    if (cwd && await admitReviewScope(params, { cwd, ...(sessionId ? { sessionId } : {}) })) allowedRecords.push(record);
                }
                return { success: true, results, count: results.length, bytes: results.reduce((sum, item) => sum + item.bytes, 0),
                    sevenDayCost: summarizeScmDiffSummarySevenDayCost(allowedRecords.map(record => record.state), untilMs) };
            } catch {
                return reviewUnavailable;
            }
        }
        case 'scm.diffSummary.result.clear': {
            return executeScmDiffSummaryClear({ input: ScmDiffSummaryResultClearInputSchema.parse(params.input),
                assertCurrent: () => { if (params.signal?.aborted) throw new Error('Clear was cancelled.'); },
                list: async () => ({ success: true, ...await scmDiffSummaryResultStore.list({
                    admitScope: scope => admitReviewScope(params, scope),
                    ...(params.signal ? { signal: params.signal } : {}),
                }) }),
                read: async item => {
                    const authorized = resolveCwd(item.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy());
                    if (!authorized.ok) return { ...reviewUnavailable, error: authorized.error };
                    return scmDiffSummaryResultStore.read({ cwd: authorized.cwd, resultId: item.resultId,
                        ...(item.sessionId ? { sessionId: item.sessionId } : {}) }, { admitScope: scope => admitReviewScope(params, scope) });
                },
                delete: async item => {
                    const authorized = resolveCwd(item.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy());
                    if (!authorized.ok) return { ...reviewUnavailable, error: authorized.error };
                    return executeScmDiffSummaryResultAction({ actionId: 'scm.diffSummary.result.delete',
                        input: { cwd: authorized.cwd, resultId: item.resultId, expectedRevision: item.expectedRevision }, cwd: authorized.cwd,
                        ...(item.sessionId ? { sessionId: item.sessionId } : {}), ...(params.signal ? { signal: params.signal } : {}),
                    });
                },
                clearReviewedMarks: (comparison, reset) => params.executeReviewedMarks
                    ? params.executeReviewedMarks(comparison, reset, false)
                    : Promise.resolve({ success: false, errorCode: 'reviewed_marks_unavailable', error: 'Captured Account credentials are required for personal reviewed marks.' }),
            });
        }
        case 'scm.diffSummary.commitPlan.accept':
        case 'scm.diffSummary.commitPlan.stop':
        case 'scm.diffSummary.commitPlan.includeHookChanges':
        case 'scm.diffSummary.commitPlan.cancel':
        case 'scm.diffSummary.commitPlan.recover': {
            const request = params.input as { cwd: string; resultId: string };
            const authorized = resolveCwd(request.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy());
            if (!authorized.ok) return { success: false, errorCode: 'result_unavailable', error: authorized.error };
            return executeScmCommitPlanAction({ actionId: params.actionId, input: params.input, cwd: authorized.cwd,
                ...(params.sessionId ? { sessionId: params.sessionId } : {}),
                ...(params.registry ? { registry: params.registry } : {}),
                ...(params.accessPolicy ? { accessPolicy: params.accessPolicy } : {}),
                ...(params.signal ? { signal: params.signal } : {}),
            });
        }
        case 'scm.commit.resolveOutcome': {
            const request = params.input as scm.ScmCommitResolveOutcomeRequest;
            const response = await runScmRoute<scm.ScmCommitResolveOutcomeRequest, scm.ScmCommitResolveOutcomeResponse>({ request, ...routeBase,
                onNonRepository: () => ({ ...notRepositoryResponse<scm.ScmCommitResolveOutcomeResponse>(),
                    publication: { state: 'unknown' as const, candidateOid: request.candidateOid, expectedHeadOid: request.expectedHeadOid,
                        expectedRef: request.expectedRef, indexReconciliation: 'pending' as const } }),
                runWithBackend: ({ context, selection }) => selection.backend.commitResolveOutcome
                    ? selection.backend.commitResolveOutcome({ context, request })
                    : Promise.resolve({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                        publication: { state: 'unknown' as const, candidateOid: request.candidateOid, expectedHeadOid: request.expectedHeadOid,
                            expectedRef: request.expectedRef, indexReconciliation: 'pending' as const },
                        error: 'This backend cannot resolve commit publication.' }),
            });
            return { ...response, publication: response.publication ?? { state: 'unknown', candidateOid: request.candidateOid,
                expectedHeadOid: request.expectedHeadOid, expectedRef: request.expectedRef, indexReconciliation: 'pending' } };
        }
        case 'scm.diffSummary.reviewed.mark':
        case 'scm.diffSummary.reviewed.unmark': {
            const request = params.input as ScmReviewedUnmarkInput;
            const authorized = resolveCwd(request.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy());
            if (!authorized.ok) return { success: false, errorCode: 'result_unavailable', error: authorized.error };
            if ('v' in request) {
                if (params.sessionId && request.sessionId && params.sessionId !== request.sessionId) return reviewUnavailable;
                const sessionId = params.sessionId ?? request.sessionId;
                const scope = { cwd: authorized.cwd, ...(sessionId ? { sessionId } : {}) };
                if (!await admitReviewScope(params, scope)) return reviewUnavailable;
                try {
                    if (!request.comparisonId) {
                        if (request.source.kind !== 'workingTree' || !params.executeReviewedMarks) return reviewUnavailable;
                        return runScmRoute({ request: { cwd: authorized.cwd }, ...routeBase,
                            onNonRepository: () => reviewUnavailable,
                            runWithBackend: async ({ context, selection }) => {
                                const status = await selection.backend.statusSnapshot({ context, request: { cwd: authorized.cwd } });
                                if (!status.success || !status.snapshot?.repo.rootPath || status.snapshot.repo.rootPath !== authorized.cwd) return reviewUnavailable;
                                if ('reset' in request) return params.executeReviewedMarks!({ repositoryRootPath: status.snapshot.repo.rootPath,
                                    source: request.source, changeKeys: [] }, request, false);
                                const source = await readScmLiveReviewedMarksSource({
                                    repositoryRootPath: status.snapshot.repo.rootPath, source: request.source, snapshot: status.snapshot,
                                    readDiff: async (entry, area) => {
                                        const diff = await selection.backend.diffFile({ context, request: {
                                            cwd: authorized.cwd, path: entry.path, previousPath: entry.previousPath ?? undefined, area,
                                        } });
                                        if (!diff.success) throw new Error('Live change evidence is unavailable');
                                        return diff.diff ?? '';
                                    },
                                });
                                if ('changeKeys' in request && request.changeKeys.some(key => !source.changeKeys.includes(key))) return { success: false, errorCode: 'reviewed_marks_invalid_selection', error: 'Content keys no longer belong to the live diff.' };
                                return params.executeReviewedMarks!(source, request, params.actionId === 'scm.diffSummary.reviewed.mark');
                            },
                        });
                    }
                    const captured = await readCapturedScmComparison({ ...scope, comparisonId: request.comparisonId, source: request.source });
                    const sourceSessionId = typeof captured.comparison.source.sessionId === 'string' ? captured.comparison.source.sessionId : undefined;
                    if (!await admitReviewScope(params, { ...scope, ...(sourceSessionId ? { sourceSessionId } : {}) })) return reviewUnavailable;
                    if (!params.executeReviewedMarks) return { success: false, errorCode: 'reviewed_marks_unavailable', error: 'Authenticated personal reviewed marks are unavailable' };
                    return await params.executeReviewedMarks(captured.comparison, request, params.actionId === 'scm.diffSummary.reviewed.mark');
                } catch {
                    return reviewUnavailable;
                }
            }
            const saved = await scmDiffSummaryResultStore.read({ cwd: authorized.cwd, resultId: request.resultId,
                ...(params.sessionId ? { sessionId: params.sessionId } : {}) });
            if (!saved.success) return saved;
            if (!saved.result.output.comparison || !params.executeReviewedMarks) return { success: false, errorCode: 'reviewed_marks_unavailable', error: 'Authenticated personal reviewed marks are unavailable' };
            return params.executeReviewedMarks(saved.result.output.comparison, request, params.actionId === 'scm.diffSummary.reviewed.mark');
        }
        case 'scm.diffSummary.result.edit':
        case 'scm.diffSummary.result.undo':
        case 'scm.diffSummary.result.delete':
        case 'scm.diffSummary.refine':
        case 'scm.diffSummary.addOutputs':
        case 'scm.diffSummary.discuss': {
            const request = params.input as { cwd: string; resultId: string };
            const authorized = resolveCwd(request.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy());
            if (!authorized.ok) return { success: false, errorCode: 'result_unavailable', error: authorized.error };
            try {
                return await executeScmDiffSummaryResultAction({ actionId: params.actionId, input: params.input, cwd: authorized.cwd,
                    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
                    ...(params.executeCanonicalAction ? { executeCanonicalAction: params.executeCanonicalAction } : {}),
                    ...(params.actionContext ? { actionContext: params.actionContext } : {}),
                    ...(params.signal ? { signal: params.signal } : {}),
                });
            } catch (error) {
                return { success: false, errorCode: 'result_unavailable', error: error instanceof Error ? error.message : 'Saved result is unavailable' };
            }
        }
        case 'scm.diffSummary.capture': {
            const request = params.input as ScmComparisonCaptureActionInput;
            const authorized = resolveCwd(request.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy());
            if (!authorized.ok) return { success: false, errorCode: 'DIFF_UNAVAILABLE', error: authorized.error };
            const unavailable = { success: false as const, errorCode: 'DIFF_UNAVAILABLE' as const,
                error: 'Comparison evidence is unavailable for this caller.' };
            const admitSource = (source: ScmComparison['source']) => admitReviewScope(params, { cwd: authorized.cwd,
                ...(request.sessionId ? { sessionId: request.sessionId } : {}),
                ...(typeof source.sessionId === 'string' ? { sourceSessionId: source.sessionId } : {}) });
            const opensEndpoints = request.projection?.kind === 'index' && request.projection.openEndpoints === true;
            if ((!request.comparisonId || opensEndpoints) && (!request.source || !await admitSource(request.source))) return unavailable;
            const admittedSourceRead = scmRpcOperationContextStorage.getStore()?.context.localActionContext?.scmPullRequestComparisonRead;
            const readPullRequestComparisonPage = admittedSourceRead && !request.comparisonId && request.source?.kind === 'pullRequest'
                && sameStrictJsonValue(admittedSourceRead.sourceAction, request.source.locator.sourceAction)
                ? admittedSourceRead.readPage : params.readPullRequestComparisonPage;
            try {
                if (request.projection?.kind === 'changedPaths') {
                    if (request.comparisonId || request.source?.kind !== 'revisionRange') return unavailable;
                    const changedPaths = await readGitComparisonChangedPaths({ cwd: authorized.cwd, range: request.source,
                        paths: request.projection.paths, signal: params.signal });
                    return { success: true, changedPaths };
                }
                if (request.projection?.kind === 'pullRequestHead') {
                    if (request.comparisonId || request.source?.kind !== 'pullRequest') return unavailable;
                    const observation = await readPullRequestComparisonHead({ source: request.source, readPage: readPullRequestComparisonPage });
                    return { success: true, observation };
                }
                if (request.comparisonId && request.projection) {
                    const page = await readCapturedScmComparisonPage({ ...request, comparisonId: request.comparisonId,
                        cwd: authorized.cwd, projection: request.projection });
                    if (page.success && !opensEndpoints && !await admitSource(page.comparison.source)) return unavailable;
                    return page;
                }
                const captured = request.comparisonId
                    ? await readCapturedScmComparison({ ...request, comparisonId: request.comparisonId, cwd: authorized.cwd })
                    : await captureScmComparison({ ...request, cwd: authorized.cwd,
                    source: request.source!, // The fresh-capture schema requires a source.
                    signal: params.signal,
                    ...(params.registry ? { registry: params.registry } : {}),
                    ...(params.readComparisonTranscriptPage ? { readTranscriptPage: params.readComparisonTranscriptPage } : {}),
                    ...(readPullRequestComparisonPage ? { readPullRequestComparisonPage } : {}),
                });
                if (request.comparisonId && !await admitSource(captured.comparison.source)) return unavailable;
                return projectCapturedComparison(captured, request.projection);
            } catch (error) {
                const code = error && typeof error === 'object' && 'code' in error
                    ? ScmDiffSummaryErrorCodeSchema.safeParse(error.code) : null;
                return { success: false, errorCode: code?.success ? code.data : 'DIFF_UNAVAILABLE',
                    error: error instanceof Error ? error.message : 'Comparison evidence is unavailable',
                    // The forge's own refusal reaches the caller unchanged beside this closed code.
                    ...(isActionExecuteFailure(error) ? { failureCause: {
                        ...projectActionFailureCauseV1(error, 'scm.comparison.source'),
                        ...(readActionErrorCodeV1(error) ? { errorCode: readActionErrorCodeV1(error) } : {}),
                    } } : {}) };
            }
        }
        case 'scm.backend.describe': {
            const request = params.input as scm.ScmBackendDescribeRequest;
            return runScmRoute<scm.ScmBackendDescribeRequest, scm.ScmBackendDescribeResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => ({ success: true, isRepo: false }),
                runWithBackend: async ({ context, selection }) => {
                    if (!selection.backend.describeBackend) return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' };
                    const result = await selection.backend.describeBackend({ context, request });
                    const identity = await describeScmGitIdentity(context.cwd);
                    return identity ? { ...result, gitIdentity: identity.identity,
                        gitIdentityResolution: { source: identity.source, identity: identity.identity } } : result;
                },
            });
        }
        case 'scm.status.snapshot': {
            const request = params.input as scm.ScmStatusSnapshotRequest;
            return runScmRoute<scm.ScmStatusSnapshotRequest, scm.ScmStatusSnapshotResponse>({
                request,
                ...routeBase,
                onNonRepository: async ({ cwd }) => createNonRepositoryScmSnapshotResponse({ workingDirectory: params.workingDirectory, cwd }),
                runWithBackend: async ({ context, selection }) => {
                    atRepositoryRoot(context, request.mayWrite);
                    if (!selection.backend.statusSnapshot) {
                        return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' };
                    }
                    const status = await selection.backend.statusSnapshot({ context, request });
                    if (!status.success || !request.worktreeComparison || context.detection.mode !== '.git') return status;
                    const comparison = await readCurrentWholeWorkingTreeComparison({ cwd: context.cwd, registry: params.registry });
                    return { ...status, worktreeComparisonMatches: comparison?.id === request.worktreeComparison.id };
                },
            });
        }
        case 'scm.worktrees.enrichment': {
            const request = params.input as scm.ScmWorktreesEnrichmentRequest;
            return runScmRoute<scm.ScmWorktreesEnrichmentRequest, scm.ScmWorktreesEnrichmentResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmWorktreesEnrichmentResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.worktreesEnrichment
                    ? await selection.backend.worktreesEnrichment({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            });
        }
        case 'scm.file.read': {
            const request = params.input as scm.ScmFileAtRevisionRequest;
            const response = await runScmRoute<scm.ScmFileAtRevisionRequest, scm.ScmFileAtRevisionResponse>({
                request, ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmFileAtRevisionResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.fileAtRevision
                    ? await selection.backend.fileAtRevision({ context, request })
                    : { success: false, errorCode: 'unsupported' },
            });
            return params.deliverFileAtRevision ? await params.deliverFileAtRevision(request, response, params.signal) : response;
        }
        case 'scm.diff.file': {
            const request = params.input as scm.ScmDiffFileActionRequest;
            if ('captured' in request && request.captured) {
                const authorized = resolveCwd(request.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy());
                const unavailable = { success: false as const, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                    error: 'Captured file evidence is unavailable for this caller, source or file.' };
                if (!authorized.ok) return unavailable;
                const sourceSessionId = typeof request.captured.source.sessionId === 'string' ? request.captured.source.sessionId : undefined;
                if (!await admitReviewScope(params, { cwd: authorized.cwd,
                    ...(request.captured.sessionId ? { sessionId: request.captured.sessionId } : {}),
                    ...(sourceSessionId ? { sourceSessionId } : {}) })) return unavailable;
                try {
                    const captured = await readCapturedScmComparisonFile({ cwd: authorized.cwd, ...request.captured });
                    const file = findCapturedComparisonFile(captured, request.captured.path);
                    if (!file || typeof file.evidence.unifiedDiff !== 'string') return unavailable;
                    const tooLarge = { success: false as const, errorCode: SCM_OPERATION_ERROR_CODES.TOO_LARGE,
                        error: 'Captured file evidence exceeds the socket response limit.' };
                    if (Buffer.byteLength(file.evidence.unifiedDiff, 'utf8') * 2 > WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES) {
                        return tooLarge;
                    }
                    const response = { success: true, diff: file.evidence.unifiedDiff, capturedFile: file };
                    return Buffer.byteLength(JSON.stringify(response), 'utf8') <= WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES
                        ? response : tooLarge;
                } catch { return unavailable; }
            }
            let liveRequest: scm.ScmDiffFileRequest;
            if ('renamed' in request && request.renamed) {
                const { renamed, ...base } = request;
                liveRequest = { ...base, ...renamed };
            } else liveRequest = request;
            const response = await runScmRoute<scm.ScmDiffFileRequest, scm.ScmDiffFileResponse>({
                request: liveRequest,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmDiffFileResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.diffFile
                    ? await selection.backend.diffFile({ context: atRepositoryRoot(context), request: liveRequest })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            });
            if (!response.success || response.diff === undefined || liveRequest.area !== 'both') return response;
            return {
                ...response,
                reviewUnits: buildReviewUnits(liveRequest.path, 'combined', response.diff).map(({ key, hunkIndex, runIndex, hunk }) => ({
                    key, hunkIndex, runIndex,
                    oldStart: hunk.oldStart, oldLines: hunk.oldLines,
                    newStart: hunk.newStart, newLines: hunk.newLines,
                })),
            };
        }
        case 'scm.blame.get': {
            const request = params.input as scm.ScmBlameFileRequest;
            return runScmRoute<scm.ScmBlameFileRequest, scm.ScmBlameFileResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBlameFileResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.blameFile
                    ? await selection.backend.blameFile({ context, request, ...(params.signal ? { signal: params.signal } : {}) })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            });
        }
        case 'scm.diff.commit': {
            const request = params.input as scm.ScmDiffCommitRequest;
            return runScmRoute<scm.ScmDiffCommitRequest, scm.ScmDiffCommitResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmDiffCommitResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.diffCommit
                    ? await selection.backend.diffCommit({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            });
        }
        case 'scm.change.include': {
            const request = params.input as scm.ScmChangeApplyRequest;
            return runMutation(async () => runScmRoute<scm.ScmChangeApplyRequest, scm.ScmChangeApplyResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmChangeApplyResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.changeInclude
                    ? await selection.backend.changeInclude({ context: atRepositoryRoot(context, namedChangePaths(request)), request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.change.exclude': {
            const request = params.input as scm.ScmChangeApplyRequest;
            return runMutation(async () => runScmRoute<scm.ScmChangeApplyRequest, scm.ScmChangeApplyResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmChangeApplyResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.changeExclude
                    ? await selection.backend.changeExclude({ context: atRepositoryRoot(context, namedChangePaths(request)), request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.change.discard': {
            const request = params.input as scm.ScmChangeDiscardRequest;
            // The Action's executor lists the files before anybody is asked; nothing is listed here any more.
            if (!request.entries) return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, error: 'A discard needs its list of files.' };
            const headNoteEvidence: { changedPaths: readonly string[] | null } = { changedPaths: null };
            let pending: readonly PlainOrComparisonDiscard[] = request.entries;
            let kept: readonly PlainOrComparisonDiscard[] = [];
            let keptSentence = '';
            const discarded = await runMutation(async () => runScmRoute<scm.ScmChangeDiscardRequest, scm.ScmChangeDiscardResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmChangeDiscardResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    const folder = folderInRepository(context);
                    if ((params.emitFileReviewNote || folder) && request.entries.some(entry => entry.kind !== 'comparison')) {
                        // HEAD discard's success reply does not distinguish no-op paths. Use
                        // the existing status owner before mutation, never command stdout.
                        const before = await selection.backend.statusSnapshot({ context, request: { cwd: context.cwd } }).catch(() => null);
                        if (before?.success && before.snapshot) headNoteEvidence.changedPaths = before.snapshot.entries.flatMap(entry =>
                            entry.previousPath ? [entry.path, entry.previousPath] : [entry.path]);
                    }
                    const { changedPaths } = headNoteEvidence;
                    if (folder && changedPaths) {
                        // Whoever counted from the Session's folder means another file: never discard on a guess.
                        const isChanged = (scopePath: string) => changedPaths.some(changedPath => isWithinRequestedPath(changedPath, scopePath));
                        const misread = request.entries.find(({ path, kind }) => kind !== 'comparison' && !isChanged(path) && isChanged(`${folder}/${path}`));
                        if (misread) return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.NOT_FOUND,
                            error: `Paths count from the repository's folder, and ${misread.path} has no changes there. ${folder}/${misread.path} has.` };
                    }
                    if (request.unchangedSince !== undefined) {
                        const selected = await selectUnchangedSince(context, pending, request.unchangedSince);
                        ({ entries: pending, kept } = selected);
                        keptSentence = selected.sentence;
                        if (!pending.length) return { success: true };
                    }
                    if (pending.every(entry => entry.kind !== 'comparison')) return selection.backend.changeDiscard
                        ? await selection.backend.changeDiscard({ context: atRepositoryRoot(context, pending.map(entry => entry.path)),
                            request: { ...request, entries: [...pending] } })
                        : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' };
                    // Admit every retained Session namespace before any entry can mutate the tree.
                    for (const entry of pending) {
                        if (entry.kind !== 'comparison') continue;
                        const sourceSessionId = entry.against.source.kind === 'session' || entry.against.source.kind === 'turnCheckpoint'
                            ? entry.against.source.sessionId : undefined;
                        for (const sessionId of new Set([params.sessionId, entry.against.sessionId, sourceSessionId])) {
                            if (!await admitReviewScope(params, { cwd: context.cwd, ...(sessionId ? { sessionId } : {}) })) {
                                return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMPARISON_UNAVAILABLE,
                                    error: 'Comparison evidence is unavailable for this caller.' };
                            }
                        }
                    }
                    const prepared: PreparedComparisonDiscard[] = [];
                    for (const entry of pending) {
                        if (entry.kind === 'comparison') {
                            const sessionId = entry.against.sessionId
                                ?? (entry.against.source.kind === 'session' || entry.against.source.kind === 'turnCheckpoint'
                                    ? entry.against.source.sessionId : undefined)
                                ?? params.sessionId;
                            prepared.push(await prepareDiscardAgainstComparison({ entry, context, backend: selection.backend,
                                ...(sessionId ? { sessionId } : {}) }));
                        } else {
                            prepared.push({ result: { path: entry.path, status: 'discarded', hashBefore: null, hashAfter: null },
                                commit: async () => {
                                    const result = await selection.backend.changeDiscard({ context: atRepositoryRoot(context, [entry.path]), request: { ...request, entries: [entry] } });
                                    return { path: entry.path, status: result.success ? 'discarded' : 'refused', hashBefore: null, hashAfter: null,
                                        ...(result.errorCode ? { errorCode: result.errorCode } : {}), ...(result.error ? { error: result.error } : {}) };
                                } });
                        }
                    }
                    // Size the actual containing success reply, including all entries, hashes,
                    // outcome and note receipt, before admitting the first filesystem effect.
                    const projectedResponse = () => {
                        const entries = prepared.map(item => item.result);
                        const failure = entries.find(item => item.status === 'refused');
                        return { success: !failure, entries, outcome: normalizeScmOperationOutcome({ success: !failure,
                            ...(failure?.errorCode ? { errorCode: failure.errorCode } : {}) }),
                            ...(failure?.errorCode ? { errorCode: failure.errorCode } : {}), ...(failure?.error ? { error: failure.error } : {}),
                            ...(params.emitFileReviewNote ? { noteDelivery: { status: 'queued' } } : {}) };
                    };
                    const undoPayloads = prepared.flatMap(item => {
                        const previous = item.result.previous;
                        if (previous && 'inlineBase64' in previous) return [{ item, bytes: Buffer.from(previous.inlineBase64, 'base64'), weight: previous.inlineBase64.length }];
                        if (item.result.inverseEdits && item.undoPreimage) return [{ item, bytes: Buffer.from(item.undoPreimage),
                            weight: Buffer.byteLength(JSON.stringify(item.result.inverseEdits), 'utf8') }];
                        return [];
                    }).sort((a, b) => b.weight - a.weight);
                    const exceedsReplyBudget = () => Buffer.byteLength(JSON.stringify(projectedResponse()), 'utf8') > WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES;
                    while (exceedsReplyBudget() && undoPayloads.length) {
                        const { item, bytes } = undoPayloads.shift()!;
                        if (!params.prepareFileBytesExport) return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMPARISON_UNAVAILABLE,
                            error: 'Prepared Undo delivery is unavailable' };
                        try {
                            item.result.previous = { export: await params.prepareFileBytesExport({ bytes,
                                name: item.result.path.split(/[\\/]/).at(-1) || 'content', signal: context.signal }) };
                            delete item.result.inverseEdits;
                        } catch { return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMPARISON_UNAVAILABLE,
                            error: 'Prepared Undo delivery is unavailable' }; }
                    }
                    if (exceedsReplyBudget()) {
                        return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMPARISON_UNAVAILABLE,
                            error: 'Prepared Undo delivery is unavailable' };
                    }
                    const entries: scm.ScmChangeDiscardResultEntry[] = [];
                    for (const item of prepared) entries.push(await item.commit());
                    const failure = entries.find(entry => entry.status === 'refused');
                    return { success: !failure, entries, ...(failure?.errorCode ? { errorCode: failure.errorCode } : {}),
                        ...(failure?.error ? { error: failure.error } : {}) };
                },
            }));
            const result: scm.ScmChangeDiscardResponse = !kept.length ? discarded : { ...discarded,
                entries: [...(discarded.entries ?? []), ...kept.map(({ path }) => ({ path, status: 'kept_edited' as const, hashBefore: null, hashAfter: null }))],
                ...(discarded.success ? { outcome: { v: 1, kind: 'succeeded', nextActions: [], message: keptSentence } } : {}) };
            if (params.emitFileReviewNote) {
                const bySession = new Map<string, FileReviewNoteOperationV1[]>();
                let noteDeliveryFailed = false;
                for (const [index, entry] of pending.entries()) {
                    const outcome = discarded.entries?.[index];
                    if (outcome ? outcome.status === 'refused' || outcome.status === 'kept_edited' : !result.success) continue;
                    const source = entry.kind === 'comparison' ? entry.against.source : undefined;
                    const sessionId = (entry.kind === 'comparison' ? entry.against.sessionId : undefined)
                        ?? (source?.kind === 'session' || source?.kind === 'turnCheckpoint' ? source.sessionId : undefined)
                        ?? params.sessionId ?? params.actionContext?.defaultSessionId;
                    if (!sessionId) continue;
                    if (entry.kind !== 'comparison') {
                        if (headNoteEvidence.changedPaths === null) {
                            // Missing note evidence cannot undo or replay the successful write.
                            noteDeliveryFailed = true;
                            continue;
                        }
                        if (!headNoteEvidence.changedPaths.some(changedPath => isWithinRequestedPath(changedPath, entry.path))) continue;
                    }
                    const restore = entry.kind === 'comparison' && !entry.changeKeys && !entry.changeRefs;
                    // Captured refs select Git hunks, which may contain several review runs.
                    const count = entry.kind === 'comparison' ? entry.changeKeys?.length : undefined;
                    const turnId = source?.kind === 'turnCheckpoint' ? source.turnId : undefined;
                    const operations = bySession.get(sessionId) ?? [];
                    const action = restore ? 'restore' : 'discard';
                    const previous = operations.find(operation => operation.action === action && operation.turnId === turnId);
                    if (previous) {
                        previous.paths.push(entry.path);
                        previous.changeCount = previous.changeCount === undefined || count === undefined
                            ? undefined : previous.changeCount + count;
                    } else {
                        operations.push({ action, paths: [entry.path], ...(count !== undefined ? { changeCount: count } : {}),
                            ...(turnId ? { turnId } : {}) });
                    }
                    bySession.set(sessionId, operations);
                }
                for (const [sessionId, operations] of bySession) {
                    try {
                        const normalized = operations.map(operation => ({ ...operation, paths: [...new Set(operation.paths)] }));
                        const note: FileReviewNoteV1 = normalized.length === 1 ? normalized[0]! : { action: 'mixed', operations: normalized };
                        await params.emitFileReviewNote({ sessionId, ...note });
                    } catch {
                        // A note transport failure must never replay an already successful file write.
                        noteDeliveryFailed = true;
                        logger.warn('[scm] File review note delivery failed after discard');
                    }
                }
                if (bySession.size > 0 || noteDeliveryFailed) return { ...result, noteDelivery: { status: noteDeliveryFailed ? 'failed' as const : 'queued' as const } };
            }
            return result;
        }
        case 'scm.commit.create': {
            const request = params.input as scm.ScmCommitCreateRequest;
            return runMutation(async () => runScmRoute<scm.ScmCommitCreateRequest, scm.ScmCommitCreateResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmCommitCreateResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    const admission = admitScmCommitPolicy(request, selection.backend.getCapabilities({ mode: selection.mode }));
                    if (!admission.success) return admission;
                    const { scope, patches } = request;
                    const named = [...(scope?.kind === 'paths' ? scope.include : []), ...(patches ?? []).map(({ path }) => path)];
                    return selection.backend.commitCreate
                        ? await selection.backend.commitCreate({ context: atRepositoryRoot(context, named), request })
                        : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' };
                },
            }));
        }
        case 'scm.commit.backout': {
            const request = params.input as scm.ScmCommitBackoutRequest;
            return runMutation(async () => runScmRoute<scm.ScmCommitBackoutRequest, scm.ScmCommitBackoutResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmCommitBackoutResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.commitBackout
                    ? await selection.backend.commitBackout({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.commit.undoLast': {
            const request = params.input as scm.ScmCommitUndoLastRequest;
            return runMutation(async () => runScmRoute<scm.ScmCommitUndoLastRequest, scm.ScmCommitUndoLastResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmCommitUndoLastResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    const admission = admitScmCommitUndoLast(selection.backend.getCapabilities({ mode: selection.mode }));
                    if (!admission.success) return admission;
                    return selection.backend.commitUndoLast
                        ? await selection.backend.commitUndoLast({ context, request })
                        : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM undo is unavailable' };
                },
            }));
        }
        case 'scm.log.list': {
            const request = params.input as scm.ScmLogListRequest;
            return runScmRoute<scm.ScmLogListRequest, scm.ScmLogListResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmLogListResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.logList
                    ? await selection.backend.logList({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            });
        }
        case 'scm.history.entries': {
            const request = params.input as ScmHistoryEntriesRequest;
            return runScmRoute<ScmHistoryEntriesRequest, ScmHistoryEntriesResponse>({ request, ...routeBase,
                onNonRepository: () => notRepositoryResponse<ScmHistoryEntriesResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.historyEntries
                    ? await selection.backend.historyEntries({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'Entry history is unavailable for this backend' },
            });
        }
        case 'scm.branch.list': {
            const request = params.input as scm.ScmBranchListRequest;
            if (request.workEvidence && !await admitReviewScope(params, {
                cwd: request.cwd ?? params.workingDirectory, sessionId: request.workEvidence.sessionId,
            })) return workEvidenceUnavailable;
            return runScmRoute<scm.ScmBranchListRequest, scm.ScmBranchListResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBranchListResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    const result = selection.backend.branchList ? await selection.backend.branchList({ context, request })
                        : { success: false as const, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' };
                    if (!result.success || !request.workEvidence) return result;
                    const scope = { cwd: context.cwd, sessionId: request.workEvidence.sessionId };
                    const branchEvidence = context.detection.mode === '.git'
                        ? await readRepositoryCheckpointBranchEvidence({ ...scope, signal: params.signal }).catch(() => null) : null;
                    params.signal?.throwIfAborted();
                    if (!await admitReviewScope(params, scope)) return workEvidenceUnavailable;
                    return { ...result, branchEvidence: branchEvidence ?? [],
                        branchEvidenceStatus: branchEvidence ? 'partial' as const : 'unavailable' as const };
                },
            });
        }
        case 'scm.branch.create': {
            const request = params.input as scm.ScmBranchCreateRequest;
            return runMutation(async () => runScmRoute<scm.ScmBranchCreateRequest, scm.ScmBranchCreateResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBranchCreateResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.branchCreate
                    ? await selection.backend.branchCreate({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.branch.checkout': {
            const request = params.input as scm.ScmBranchCheckoutRequest;
            return runMutation(async () => runScmRoute<scm.ScmBranchCheckoutRequest, scm.ScmBranchCheckoutResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBranchCheckoutResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.branchCheckout
                    ? await selection.backend.branchCheckout({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.branch.merge': {
            const request = params.input as scm.ScmBranchIntegrationRequest;
            return runMutation(async () => runScmRoute<scm.ScmBranchIntegrationRequest, scm.ScmBranchIntegrationResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBranchIntegrationResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.branchMerge
                    ? await selection.backend.branchMerge({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.branch.rebase': {
            const request = params.input as scm.ScmBranchIntegrationRequest;
            return runMutation(async () => runScmRoute<scm.ScmBranchIntegrationRequest, scm.ScmBranchIntegrationResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBranchIntegrationResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.branchRebase
                    ? await selection.backend.branchRebase({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.branch.operation.continue': {
            const request = params.input as scm.ScmBranchOperationControlRequest;
            return runMutation(async () => runScmRoute<scm.ScmBranchOperationControlRequest, scm.ScmBranchIntegrationResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBranchIntegrationResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.branchOperationContinue
                    ? await selection.backend.branchOperationContinue({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.branch.operation.skip': {
            const request = params.input as scm.ScmBranchOperationControlRequest;
            return runMutation(async () => runScmRoute<scm.ScmBranchOperationControlRequest, scm.ScmBranchIntegrationResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBranchIntegrationResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.branchOperationSkip
                    ? await selection.backend.branchOperationSkip({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.branch.operation.abort': {
            const request = params.input as scm.ScmBranchOperationControlRequest;
            return runMutation(async () => runScmRoute<scm.ScmBranchOperationControlRequest, scm.ScmBranchIntegrationResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBranchIntegrationResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.branchOperationAbort
                    ? await selection.backend.branchOperationAbort({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.conflict.acceptSide': {
            const request = params.input as scm.ScmConflictAcceptSideRequest;
            return runMutation(async () => runScmRoute<scm.ScmConflictAcceptSideRequest, scm.ScmBranchIntegrationResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBranchIntegrationResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.conflictAcceptSide
                    ? await selection.backend.conflictAcceptSide({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.conflict.markResolved': {
            const request = params.input as scm.ScmConflictMarkResolvedRequest;
            return runMutation(async () => runScmRoute<scm.ScmConflictMarkResolvedRequest, scm.ScmBranchIntegrationResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmBranchIntegrationResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.conflictMarkResolved
                    ? await selection.backend.conflictMarkResolved({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.worktree.create': {
            const request = params.input as scm.ScmWorktreeCreateRequest;
            return runMutation(async () => runScmRoute<scm.ScmWorktreeCreateRequest, scm.ScmWorktreeCreateResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmWorktreeCreateResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.worktreeCreate
                    ? await selection.backend.worktreeCreate({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.worktree.remove': {
            const request = params.input as scm.ScmWorktreeRemoveRequest;
            return runMutation(async () => {
                let removalFailure: unknown;
                const result = await runScmRoute<scm.ScmWorktreeRemoveRequest, scm.ScmWorktreeRemoveResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmWorktreeRemoveResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    const target = authorizeFilesystemPath({
                        targetPath: request.worktreePath,
                        defaultDirectory: context.cwd,
                        accessPolicy: routeBase.accessPolicy ?? resolveFilesystemAccessPolicy(),
                    });
                    if (!target.valid) {
                        return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH, error: target.error };
                    }
                    const remove = selection.backend.worktreeRemove;
                    if (!remove) return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' };
                    const run = (beforeEffect?: NonNullable<ScmBackendContext['beforeFilesystemMutation']>) => remove({ context: { ...context,
                        ...(beforeEffect ? { beforeFilesystemMutation: async missingWorktree => {
                            await context.beforeFilesystemMutation?.(missingWorktree); await beforeEffect(missingWorktree);
                        } } : {}) }, request: { ...request, worktreePath: target.resolvedPath } });
                    if (!params.removeWorktree) return run();
                    try { return await params.removeWorktree({ worktreePath: target.resolvedPath,
                        request, remove: run }); }
                    catch (error) { removalFailure = error; throw error; }
                },
                });
                // The SCM adapter's closed error vocabulary cannot flatten a
                // Project cleanup refusal or cancellation into COMMAND_FAILED.
                if (removalFailure !== undefined) throw removalFailure;
                return result;
            });
        }
        case 'scm.worktree.prune': {
            const request = params.input as scm.ScmWorktreePruneRequest;
            return runMutation(async () => runScmRoute<scm.ScmWorktreePruneRequest, scm.ScmWorktreePruneResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmWorktreePruneResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.worktreePrune
                    ? await selection.backend.worktreePrune({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.remote.add': {
            const request = params.input as scm.ScmRemoteAddRequest;
            return runMutation(async () => runScmRoute<scm.ScmRemoteAddRequest, scm.ScmRemoteManagementResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmRemoteManagementResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.remoteAdd
                    ? await selection.backend.remoteAdd({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.remote.setUrl': {
            const request = params.input as scm.ScmRemoteSetUrlRequest;
            return runMutation(async () => runScmRoute<scm.ScmRemoteSetUrlRequest, scm.ScmRemoteManagementResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmRemoteManagementResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.remoteSetUrl
                    ? await selection.backend.remoteSetUrl({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.remote.remove': {
            const request = params.input as scm.ScmRemoteRemoveRequest;
            return runMutation(async () => runScmRoute<scm.ScmRemoteRemoveRequest, scm.ScmRemoteManagementResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmRemoteManagementResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.remoteRemove
                    ? await selection.backend.remoteRemove({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.remote.fetch': {
            const request = params.input as scm.ScmRemoteRequest;
            return runMutation(async () => runScmRoute<scm.ScmRemoteRequest, scm.ScmRemoteResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmRemoteResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    const admission = admitScmRemotePolicy(request, selection.backend.getCapabilities({ mode: selection.mode }));
                    if (!admission.success) return admission;
                    return selection.backend.remoteFetch
                        ? await selection.backend.remoteFetch({ context, request })
                        : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' };
                },
            }));
        }
        case 'scm.remote.pull': {
            const request = params.input as scm.ScmRemoteRequest;
            return runMutation(async () => runScmRoute<scm.ScmRemoteRequest, scm.ScmRemoteResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmRemoteResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    const admission = admitScmRemotePolicy(request, selection.backend.getCapabilities({ mode: selection.mode }));
                    if (!admission.success) return admission;
                    return selection.backend.remotePull
                        ? await selection.backend.remotePull({ context, request })
                        : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' };
                },
            }));
        }
        case 'scm.remote.push': {
            if (scmRpcOperationContextStorage.getStore()?.managedProject?.kind === 'missing') {
                const errorCode = SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED;
                return { success: false, errorCode, outcome: {
                    v: 1, kind: 'needs_input', errorCode, nextActions: [{ kind: 'connect_repository' }],
                } } satisfies scm.ScmRemoteResponse;
            }
            const request = params.input as scm.ScmRemoteRequest;
            return runMutation(async () => runScmRoute<scm.ScmRemoteRequest, scm.ScmRemoteResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmRemoteResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    const admission = admitScmRemotePolicy(request, selection.backend.getCapabilities({ mode: selection.mode }));
                    if (!admission.success) return admission;
                    return selection.backend.remotePush
                        ? await selection.backend.remotePush({ context, request })
                        : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' };
                },
            }));
        }
        case 'scm.remote.publish': {
            const request = params.input as scm.ScmRemotePublishRequest;
            return runMutation(async () => runScmRoute<scm.ScmRemotePublishRequest, scm.ScmRemotePublishResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmRemotePublishResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.remotePublish
                    ? await selection.backend.remotePublish({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.stash.list': {
            const request = params.input as scm.ScmStashListRequest;
            return runScmRoute<scm.ScmStashListRequest, scm.ScmStashListResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmStashListResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.stashList
                    ? await selection.backend.stashList({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            });
        }
        case 'scm.stash.show': {
            const request = params.input as scm.ScmStashShowRequest;
            return runScmRoute<scm.ScmStashShowRequest, scm.ScmStashShowResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmStashShowResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.stashShow
                    ? await selection.backend.stashShow({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            });
        }
        case 'scm.stash.create': {
            const request = params.input as scm.ScmStashCreateRequest;
            return runMutation(async () => runScmRoute<scm.ScmStashCreateRequest, scm.ScmStashCreateResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmStashCreateResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.stashCreate
                    ? await selection.backend.stashCreate({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.stash.apply': {
            const request = params.input as scm.ScmStashApplyRequest;
            return runMutation(async () => runScmRoute<scm.ScmStashApplyRequest, scm.ScmStashApplyResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmStashApplyResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.stashApply
                    ? await selection.backend.stashApply({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.stash.pop': {
            const request = params.input as scm.ScmStashPopRequest;
            return runMutation(async () => runScmRoute<scm.ScmStashPopRequest, scm.ScmStashPopResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmStashPopResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.stashPop
                    ? await selection.backend.stashPop({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.stash.drop': {
            const request = params.input as scm.ScmStashDropRequest;
            return runMutation(async () => runScmRoute<scm.ScmStashDropRequest, scm.ScmStashDropResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<scm.ScmStashDropResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.stashDrop
                    ? await selection.backend.stashDrop({ context, request })
                    : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'SCM backend operation is unavailable' },
            }));
        }
        case 'scm.pullRequest.list': {
            const request = params.input as ScmPullRequestListRequest;
            if (request.workEvidence && !await admitReviewScope(params, {
                cwd: request.cwd ?? params.workingDirectory, sessionId: request.workEvidence.sessionId,
            })) return workEvidenceUnavailable;
            return runScmRoute<ScmPullRequestListRequest, ScmPullRequestListResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<ScmPullRequestListResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    const result = selection.backend.pullRequestList
                        ? await selection.backend.pullRequestList({ context, request })
                        : notRepositoryResponse<ScmPullRequestListResponse>();
                    if (!result.success || !request.workEvidence) return result;
                    const scope = { cwd: context.cwd, sessionId: request.workEvidence.sessionId };
                    const workEvidence = await readRepositoryCheckpointPullRequestEvidence({ ...scope,
                        pullRequests: result.pullRequests, signal: params.signal }).catch(() => null);
                    params.signal?.throwIfAborted();
                    if (!await admitReviewScope(params, scope)) return workEvidenceUnavailable;
                    // Listing is branch-scoped. Exact rows do not imply complete repository history.
                    return { ...result, workEvidence: workEvidence ?? [], workEvidenceStatus: workEvidence ? 'partial' as const : 'unavailable' as const };
                },
            });
        }
        case 'scm.pullRequest.get': {
            const request = params.input as ScmPullRequestGetRequest;
            if (request.workEvidence && !await admitReviewScope(params, {
                cwd: request.cwd ?? params.workingDirectory, sessionId: request.workEvidence.sessionId,
            })) return workEvidenceUnavailable;
            return runScmRoute<ScmPullRequestGetRequest, ScmPullRequestGetResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<ScmPullRequestGetResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    const result = selection.backend.pullRequestGet
                        ? await selection.backend.pullRequestGet({ context, request })
                        : notRepositoryResponse<ScmPullRequestGetResponse>();
                    if (!result.success || !request.workEvidence) return result;
                    const scope = { cwd: context.cwd, sessionId: request.workEvidence.sessionId };
                    const workEvidence = await readRepositoryCheckpointPullRequestEvidence({ ...scope,
                        pullRequests: result.pullRequest ? [result.pullRequest] : [], signal: params.signal }).catch(() => null);
                    params.signal?.throwIfAborted();
                    if (!await admitReviewScope(params, scope)) return workEvidenceUnavailable;
                    return { ...result, workEvidence: workEvidence ?? [], workEvidenceStatus: workEvidence ? 'partial' as const : 'unavailable' as const };
                },
            });
        }
        case 'scm.pullRequest.openCompose': {
            const request = params.input as ScmPullRequestOpenComposeRequest;
            return runScmRoute<ScmPullRequestOpenComposeRequest, ScmPullRequestOpenComposeResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<ScmPullRequestOpenComposeResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.pullRequestOpenCompose
                    ? await selection.backend.pullRequestOpenCompose({ context, request })
                    : notRepositoryResponse<ScmPullRequestOpenComposeResponse>(),
            });
        }
        case SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1:
        case SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1: {
            const request = params.input as ScmRepositoryFilesPullRequestInputV1 | ScmRepositoryFilesCurrentBranchInputV1;
            const currentBranch = params.actionId === SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1;
            return runMutation(async () => {
                const accessPolicy = params.accessPolicy ?? resolveFilesystemAccessPolicy();
                const approvedPath = resolveCwd(request.cwd, params.workingDirectory, accessPolicy);
                if (!approvedPath.ok) {
                    return { kind: 'partial', stage: currentBranch ? 'write' : 'worktree', errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH };
                }
                const filesystem = {
                    workingDirectory: approvedPath.cwd,
                    accessPolicy,
                    getAdditionalAllowedReadDirs: () => [],
                    getAdditionalAllowedWriteDirs: () => [],
                };
                const createHost = (registry = params.registry): RepositoryFilesPullRequestHost => ({
                    executeScm: (actionId, input) => {
                        params.signal?.throwIfAborted();
                        return executeScmActionOperation({ ...params, actionId, input, registry, runMutation: undefined, rpcCompatibility: undefined });
                    },
                    checkCommitIdentity: async cwd => {
                        const checked = await runScmRoute<scm.ScmRequestBase, scm.ScmCommitCreateResponse>({
                            ...routeBase,
                            request: { cwd },
                            registry,
                            onNonRepository: async () => notRepositoryResponse<scm.ScmCommitCreateResponse>(),
                            runWithBackend: async ({ context }) => {
                                const identity = await describeScmGitIdentity(context.cwd);
                                if (identity?.identity && (identity.source !== 'native' || (
                                    await runScmCommand({ bin: 'git', cwd: context.cwd, args: ['var', 'GIT_AUTHOR_IDENT'] })
                                ).success)) return { success: true };
                                return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMMIT_IDENTITY_REQUIRED };
                            },
                        });
                        return checked.success ? null : checked.errorCode ?? SCM_OPERATION_ERROR_CODES.COMMAND_FAILED;
                    },
                    writeFile: input => {
                        params.signal?.throwIfAborted();
                        return writeFileForRpc(input, filesystem);
                    },
                    deleteFile: input => executeFilesystemMutationAction({
                        ...filesystem, signal: params.signal, actionId: 'daemon.filesystem.delete', input,
                    }),
                });
                if (currentBranch) {
                    const direct = request as ScmRepositoryFilesCurrentBranchInputV1;
                    const invalidPath = () => ({ kind: 'partial', stage: 'write', errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH });
                    if (!hasConcurrentSafePaths(direct.files)) return invalidPath();
                    return runWithScmBackendRegistryLease(params.registry, async registry => {
                        for (const { path } of direct.files) {
                            const normalized = normalizeRepoRootRelativePath(path);
                            if (!normalized.ok || normalized.relativePath !== path || !ScmSelectedMutationPathSchema.safeParse(path).success
                                || path.split('/').some(segment => segment === '.' || /[\\:]/.test(segment))
                                || await resolveIsAdministrativeWorkspacePathWithScmWorkspace({ relativePath: path, registry })) return invalidPath();
                        }
                        return commitRepositoryFilesOnCurrentBranch({ ...direct, cwd: approvedPath.cwd }, createHost(registry), filesystem, params.signal);
                    }, { includeHostingProviders: false });
                }
                const host = createHost();
                const pullRequest = request as ScmRepositoryFilesPullRequestInputV1;
                let reviewed;
                try {
                    reviewed = await prepareRepositoryFilesPullRequest({ ...pullRequest, cwd: approvedPath.cwd }, host);
                } catch (error) {
                    return { kind: 'partial', stage: 'worktree', errorCode: readActionErrorCodeV1(error) ?? 'COMMAND_FAILED' };
                }
                let leftoverWorktreePath: string | undefined;
                const opened = await openRepositoryFilesPullRequest(reviewed, host, pullRequest.continuation, {
                    requireFreshWorktree: true, reportLeftover: path => { leftoverWorktreePath = path; },
                });
                return opened.kind === 'pullRequest' && leftoverWorktreePath ? { ...opened, leftoverWorktreePath } : opened;
            });
        }
        case 'scm.pullRequest.openOrReuse': {
            const request = params.input as ScmPullRequestOpenOrReuseRequest;
            return runMutation(async () => await runScmRoute<ScmPullRequestOpenOrReuseRequest, ScmPullRequestOpenOrReuseResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<ScmPullRequestOpenOrReuseResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.pullRequestOpenOrReuse
                    ? await selection.backend.pullRequestOpenOrReuse({ context, request })
                    : notRepositoryResponse<ScmPullRequestOpenOrReuseResponse>(),
            }));
        }
        case 'scm.pullRequest.checkout': {
            const request = params.input as ScmPullRequestCheckoutRequest;
            return runMutation(async () => await runScmRoute<ScmPullRequestCheckoutRequest, ScmPullRequestCheckoutResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<ScmPullRequestCheckoutResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.pullRequestCheckout
                    ? await selection.backend.pullRequestCheckout({ context, request })
                    : notRepositoryResponse<ScmPullRequestCheckoutResponse>(),
            }));
        }
        case 'scm.pullRequest.prepareWorktree': {
            const request = params.input as ScmPullRequestPrepareWorktreeRequest;
            return runMutation(async () => await runScmRoute<ScmPullRequestPrepareWorktreeRequest, ScmPullRequestPrepareWorktreeResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<ScmPullRequestPrepareWorktreeResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.pullRequestPrepareWorktree
                    ? await selection.backend.pullRequestPrepareWorktree({ context, request })
                    : notRepositoryResponse<ScmPullRequestPrepareWorktreeResponse>(),
            }));
        }
        case 'scm.reviewWorkspace.materializePrepared': {
            const request = params.input as ScmReviewWorkspaceMaterializePreparedRequest;
            const materialize = (registry = params.registry) => runScmRoute<
                ScmReviewWorkspaceMaterializePreparedRequest,
                ScmReviewWorkspaceMaterializePreparedResponse
            >({
                request,
                ...routeBase,
                registry,
                onNonRepository: async () => notRepositoryResponse<ScmReviewWorkspaceMaterializePreparedResponse>(),
                runWithBackend: async ({ context, selection }) => {
                    if (request.verification !== undefined) {
                        const verifiedTarget = resolveCwd(
                            request.verification.targetPath,
                            params.workingDirectory,
                            params.accessPolicy,
                        );
                        if (!verifiedTarget.ok) {
                            return {
                                success: false,
                                error: verifiedTarget.error,
                                errorCode: 'INVALID_PATH',
                            };
                        }
                        const verifyPreparedReviewWorkspace = selection.backend.workspaceIntegration
                            ?.verifyPreparedReviewWorkspace;
                        if (!verifyPreparedReviewWorkspace) {
                            return {
                                success: false,
                                error: 'SCM prepared review-workspace verification is unavailable',
                                errorCode: 'FEATURE_UNSUPPORTED',
                            };
                        }
                        return await verifyPreparedReviewWorkspace({
                            context,
                            request: {
                                ...request,
                                verification: { targetPath: verifiedTarget.cwd },
                            },
                        });
                    }
                    const prepareReviewWorkspace = selection.backend.workspaceIntegration?.prepareReviewWorkspace;
                    if (!prepareReviewWorkspace) {
                        return {
                            success: false,
                            error: 'SCM review-workspace materialization is unavailable',
                            errorCode: 'FEATURE_UNSUPPORTED',
                        };
                    }
                    return await prepareReviewWorkspace({ context, request });
                },
            });
            return runMutation(async () => {
                if (!request.connectedAccount || request.verification !== undefined) return await materialize();
                return await withRepositoryAccountSelection({
                    ...request.connectedAccount,
                    operationId: params.actionContext?.actionRequestId ?? undefined,
                    signal: params.signal,
                }, materialize) ?? {
                    success: false,
                    errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED,
                    error: 'The selected connected account is unavailable for this repository.',
                };
            });
        }
        case 'scm.pullRequest.runStacked': {
            const request = params.input as ScmPullRequestRunStackedRequest;
            return runMutation(async () => await runScmRoute<ScmPullRequestRunStackedRequest, ScmPullRequestRunStackedResponse>({
                request,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<ScmPullRequestRunStackedResponse>(),
                runWithBackend: async ({ context, selection }) => selection.backend.pullRequestRunStacked
                    ? await selection.backend.pullRequestRunStacked({ context, request })
                    : notRepositoryResponse<ScmPullRequestRunStackedResponse>(),
            }));
        }
        case 'scm.repository.discover':
            return discoverScmRepositories({ request: params.input as ScmRepositoryDiscoverRequest,
                ...routeBase, hostingProviderRegistry: params.hostingProviderRegistry });
        case 'scm.repository.init':
            return runMutation(async () => await runScmRepositoryInitRoute({
                request: params.input as ScmRepositoryInitRequest,
                ...routeBase,
            }) satisfies ScmRepositoryInitResponse);
        case 'scm.repository.clone':
            return runMutation(async () => await runScmRepositoryCloneRoute({
                request: params.input as ScmRepositoryCloneInput,
                ...routeBase,
            }) satisfies ScmRepositoryCloneOutput);
        case 'scm.repository.removeIndexLock':
            return runMutation(async () => await runScmRepositoryRemoveIndexLockRoute({
                request: params.input as ScmRepositoryRemoveIndexLockRequest,
                ...routeBase,
            }) satisfies ScmRepositoryRemoveIndexLockResponse);
        case 'scm.hostingRepository.describePublishTargets':
            return runScmHostingRepositoryDescribePublishTargetsRoute({
                request: params.input as ScmHostingRepositoryDescribePublishTargetsRequest,
                ...routeBase,
            }) satisfies Promise<ScmHostingRepositoryDescribePublishTargetsResponse>;
        case 'scm.hostingRepository.publish':
            return runMutation(async () => await runScmHostingRepositoryPublishRoute({
                request: params.input as ScmHostingRepositoryPublishRequest,
                ...routeBase,
            }) satisfies ScmHostingRepositoryPublishResponse);
    }
}

/** Canonical semantic owner shared by Action execution and SCM RPC transport bindings. */
export async function executeScmActionOperation(
    params: ExecuteScmActionOperationParams,
): Promise<unknown> {
    const accountId = readActionPrincipalAccountId(params.actionContext) ?? readScmAccountScope();
    return accountId ? runWithScmAccountScope(accountId, () => executeScmActionOperationInAccountScope(params),
        params.actionContext?.externalActionExecutionAuthorization)
        : executeScmActionOperationInAccountScope(params);
}

async function executeScmActionOperationInAccountScope(params: ExecuteScmActionOperationParams): Promise<unknown> {
    const spec = getActionSpec(params.actionId);
    const parsed = params.rpcCompatibility && params.actionId === 'scm.repository.clone'
        ? parseScmRepositoryCloneRpcRequest(params.input)
        : spec.inputSchema.safeParse(params.input);
    if (!parsed.success) {
        if (params.rpcCompatibility) return projectScmLegacyRpcResponse({
            actionId: params.actionId, request: params.input,
            response: { success: false, errorCode: 'INVALID_REQUEST', error: 'Invalid SCM request' },
        });
        throw parsed.error;
    }
    let request = parsed.data;
    if (params.actionId === 'scm.diffSummary.generate' || params.actionId === 'scm.diffSummary.draftPullRequest') {
        const parsedRequest = ScmDiffSummaryGenerateInputSchema.parse(request);
        // One spelling from here on: the capture, the saved result and the Run each look this folder up.
        const authorized = resolveCwd(parsedRequest.cwd, params.workingDirectory, params.accessPolicy ?? resolveFilesystemAccessPolicy());
        const scopedRequest = authorized.ok ? { ...parsedRequest, cwd: authorized.cwd } : parsedRequest;
        const sourceSessionId = typeof scopedRequest.source.sessionId === 'string' ? scopedRequest.source.sessionId : undefined;
        if (!authorized.ok || !await admitReviewScope(params, { cwd: scopedRequest.cwd,
            ...(params.sessionId ?? scopedRequest.sessionId ? { sessionId: params.sessionId ?? scopedRequest.sessionId } : {}),
            ...(sourceSessionId ? { sourceSessionId } : {}) })) {
            return { success: false, errorCode: 'DIFF_UNAVAILABLE', error: 'Comparison evidence is unavailable for this caller.' };
        }
        request = params.actionId === 'scm.diffSummary.draftPullRequest'
            ? { ...scopedRequest, pullRequestDraft: scopedRequest.pullRequestDraft ?? {}, outputs: ['summary'] } : scopedRequest;
    }
    const localActionId = params.actionId;
    const requesterContext = params.actionContext && projectVerifiedExternalActionRequesterContext(params.actionContext);
    const root = requesterContext?.verifiedExternalActionRequester?.authorization.binding;
    const local = requesterContext?.authenticatedLocalRootCustody ?? requesterContext?.localActionContext?.authenticatedLocalRootCustody
        ?? requesterContext?.inheritedLocalActionContext?.authenticatedLocalRootCustody;
    const admission = requesterContext?.machineAdmission;
    const custodianAccountId = admission?.custodianAccountId ?? root?.custodianAccountId ?? local?.accountId;
    const target = admission ?? root ?? local;
    const requester = selectHostRequesterExecutionIdentity({ actionContext: requesterContext,
        hostHomeServerIdentityId: root?.serverIdentityId ?? local?.serverIdentityId,
        hostCustodianAccountId: custodianAccountId,
        ...(target ? { hostExecutionTarget: { machineId: target.machineId, installationId: target.installationId } } : {}) });
    const isCustodian = !params.actionContext || !!custodianAccountId && requester.kind !== 'unknown'
        && isCustodianMachineAdmission({ actorAccountId: requester.requester.accountId, custodianAccountId });
    const result = localActionId === 'scm.diffSummary.generate' || localActionId === 'scm.diffSummary.draftPullRequest'
        ? await params.executeDiffSummary?.({ request })
        : await runWithGitIdentity(
            // Private root custody is established by ingress; Manage is not custodian identity.
            await readScmRequestGitIdentity(request as scm.ScmRequestBase, isCustodian), () => runWithScmHostingActionExecutor(params.executeHostingProviderAction, () => runLocalScmAction({
            ...params,
            actionId: localActionId,
            input: request,
        })));
    if (result === undefined) {
        throw new Error(`SCM action operation is unavailable: ${params.actionId}`);
    }
    // A delegated Action can refuse before this SCM operation begins. Its
    // existing failure envelope is distinct from the operation's result schema.
    if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
        return ActionExecuteFailureSchema.parse(result);
    }
    if (!spec.outputSchema) {
        throw new Error(`SCM action operation has no output schema: ${params.actionId}`);
    }
    // Released read RPCs pass through backend-owned additive projection fields.
    // Action callers still settle against the registry's exact result schema.
    let settled = params.rpcCompatibility && spec.sideEffectClass === 'read'
        ? result : spec.outputSchema.parse(result);
    if (settled && typeof settled === 'object' && !Array.isArray(settled)) {
        const response = settled as Record<string, unknown>;
        // The Action schema above owns the result shape. Project only outward
        // replies; model context, refinements and Undo retain complete evidence.
        if (params.actionId.startsWith('scm.diffSummary.') && 'result' in response) {
            const saved = response.result as ScmDiffSummaryResult;
            settled = { ...response, result: { ...saved, output: projectCapturedScmOutput(saved.output) } };
        } else if (params.actionId === 'scm.diffSummary.generate' || params.actionId === 'scm.diffSummary.draftPullRequest') {
            settled = projectCapturedScmOutput(settled as ScmDiffSummaryGenerateOutput);
        }
        // Prepared workspaces publish their closed currentness/verification result, not a Git operation outcome.
        if (!params.actionId.startsWith('scm.diffSummary.') && params.actionId !== 'scm.reviewWorkspace.materializePrepared'
            && spec.sideEffectClass !== 'read' && typeof response.success === 'boolean') {
            const code = ScmOperationErrorCodeSchema.safeParse(response.errorCode);
            const withOutcome = spec.outputSchema.safeParse({ ...response, outcome: normalizeScmOperationOutcome({
                success: response.success,
                ...(response.outcome ? { outcome: ScmOperationOutcomeSchema.parse(response.outcome) } : {}),
                ...(code.success ? { errorCode: code.data } : {}),
                ...(typeof response.error === 'string' ? { error: response.error } : {}),
                ...(typeof response.commitSha === 'string' ? { commitSha: response.commitSha } : {}),
            }) });
            // The declared result owns its envelope. Closed operations such as
            // prepared-workspace materialization do not carry SCM outcomes.
            if (withOutcome.success) settled = withOutcome.data;
        }
    }
    return params.rpcCompatibility && !params.actionId.startsWith('scm.diffSummary.')
        ? projectScmLegacyRpcResponse({ actionId: params.actionId, request: params.input, response: settled })
        : settled;
}
