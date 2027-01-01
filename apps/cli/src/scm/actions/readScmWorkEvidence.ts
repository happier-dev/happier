import {
    ScmBranchListResponseSchema,
    ScmBranchWorkIdentitySchema,
    hasAnyPendingScmChanges,
    ScmPullRequestListResponseSchema,
    type ScmBranchListResponse,
    type ScmBranchListRequest,
    type ScmBranchWorkEvidence,
    type ScmPullRequestListResponse,
    type ScmPullRequestWorkEvidence,
    type ScmWorkEvidenceReadRequest,
    type ScmWorkEvidenceReadResponse,
    type ScmWorkEvidenceSessionResult,
} from '@happier-dev/protocol/scm';
import { projectScmBackendFailure } from '@happier-dev/plugin-sdk/scm/backend';
import { SCM_OPERATION_ERROR_CODES, ScmNativeOperationRefusalSchema } from '@happier-dev/protocol/scm/operationError';

import { resolveCwd } from '@/scm/runtime';
import { resolveFilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { joinRepositoryCheckpointPullRequestEvidence, readRepositoryCheckpointBranchWork } from '../checkpoints/sessionEvidence';
import { notRepositoryResponse, runScmRoute } from '../rpc/dispatch';
import { executeScmActionOperation, type ExecuteScmActionOperationParams } from './executeScmActionOperation';
import { projectScmLegacyRpcResponse } from './scmRpcCompatibility';

type SourceResult = Readonly<{
    status: 'partial' | 'unsupported' | 'error';
    evidence?: ScmPullRequestWorkEvidence[];
    allPullRequestsEvaluated?: boolean;
    branchEvidence?: ScmBranchWorkEvidence[];
    changedTurnIds?: string[];
    pendingBranch?: ScmWorkEvidenceSessionResult['pendingBranch'];
    errorCode?: string;
    executionRefused?: true;
}>;

function failedSource(errorCode: string | undefined): SourceResult {
    return { status: 'error', errorCode: errorCode ?? 'work_evidence_failed' };
}

function parseWorkReply<T extends { success: boolean }>(
    schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
    wire: unknown,
): { data: T } | { failure: SourceResult } {
    const reply = schema.safeParse(wire);
    if (reply.success && reply.data.success) return { data: reply.data };
    const refusal = ScmNativeOperationRefusalSchema.safeParse(wire);
    if (refusal.success) {
        return { failure: { status: 'error', errorCode: refusal.data.actionErrorCode, executionRefused: true } };
    }
    return reply.success ? { data: reply.data } : { failure: failedSource(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST) };
}

function isNativeFailure(errorCode: string | undefined): boolean {
    return errorCode === SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE
        || errorCode === SCM_OPERATION_ERROR_CODES.COMMAND_FAILED
        || errorCode === SCM_OPERATION_ERROR_CODES.COMMAND_TIMEOUT
        || errorCode === SCM_OPERATION_ERROR_CODES.COMMAND_OUTPUT_LIMIT_EXCEEDED
        || errorCode === SCM_OPERATION_ERROR_CODES.REMOTE_NETWORK_FAILED
        || errorCode === SCM_OPERATION_ERROR_CODES.REPOSITORY_REFRESH_FAILED;
}

/** Combine independent native sources without letting a refusal retain private siblings. */
export function combineScmWorkEvidenceSession(input: Readonly<{
    sessionId: string; turnIds: readonly string[]; branchSource: SourceResult; prSources: readonly SourceResult[];
}>): ScmWorkEvidenceSessionResult {
    const { sessionId } = input;
    const sources: readonly SourceResult[] = [input.branchSource, ...input.prSources].map(source => source.status === 'error' && !source.executionRefused
        && (source.errorCode === SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED || source.errorCode === SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY)
        ? { status: 'unsupported' as const } : source);
    // An unavailable backend can leave independent witnesses usable. An
    // execution refusal, malformed reply or unclassified failure withdraws them.
    const quarantine = sources.find(source => source.status === 'error' && (source.executionRefused || !isNativeFailure(source.errorCode)));
    const errorCode = quarantine?.errorCode ?? sources.find(source => source.errorCode)?.errorCode;
    if (quarantine) {
        return { sessionId, status: 'error', evidence: [], branchEvidence: [], errorCode };
    }
    if (sources.length > 0 && sources.every(source => source.status === 'error')) return { sessionId, status: 'error', errorCode };
    const turns = new Set(input.turnIds);
    const changedTurnIds = input.branchSource.changedTurnIds?.filter(turnId => turns.has(turnId));
    return {
        sessionId,
        status: sources.some(source => source.status === 'partial') ? 'partial'
            : sources.some(source => source.status === 'error') ? 'error' : 'unsupported',
        evidence: sources.flatMap(source => source.evidence ?? []).filter(witness => witness.sessionId === sessionId && turns.has(witness.turnId)),
        branchEvidence: sources.flatMap(source => source.branchEvidence ?? []).filter(witness => witness.sessionId === sessionId && turns.has(witness.turnId)),
        ...(changedTurnIds?.length ? { changedTurnIds } : {}),
        ...(input.branchSource.pendingBranch ? { pendingBranch: input.branchSource.pendingBranch } : {}),
        ...(input.prSources.length > 0 && input.prSources.every(source => source.allPullRequestsEvaluated === true)
            ? { pullRequestsRead: true } : {}),
        ...(errorCode ? { errorCode } : {}),
    };
}

export async function readScmWorkEvidence(input: Readonly<{
    request: ScmWorkEvidenceReadRequest;
    authorizeSession: (sessionId: string) => Promise<boolean>;
    refusalCode: (sessionId: string) => string | undefined;
}> & Pick<ExecuteScmActionOperationParams, 'workingDirectory' | 'accessPolicy' | 'registry' | 'hostingProviderRegistry' | 'signal'>): Promise<ScmWorkEvidenceReadResponse> {
    const accessPolicy = input.accessPolicy ?? resolveFilesystemAccessPolicy();
    const route = {
        workingDirectory: input.workingDirectory, accessPolicy, registry: input.registry,
        hostingProviderRegistry: input.hostingProviderRegistry, signal: input.signal, rpcCompatibility: true as const,
    };
    const discover = async (cwd: string) => {
        let git = false;
        const request = { cwd, ...(input.request.backendPreference ? { backendPreference: input.request.backendPreference } : {}) };
        const states = ['open', 'closed', 'merged'] as const;
        const { prStateReplies, pendingBranch, ...branchReply } = await runScmRoute<ScmBranchListRequest, ScmBranchListResponse & {
            prStateReplies?: readonly ScmPullRequestListResponse[];
            pendingBranch?: NonNullable<ScmWorkEvidenceSessionResult['pendingBranch']>['branch'];
        }>({
            ...route, request, onNonRepository: () => notRepositoryResponse<ScmBranchListResponse>(),
            runWithBackend: async ({ context, selection: { backend } }) => {
                git = context.detection.mode === '.git';
                const branchPromise = backend.branchList
                    ? backend.branchList({ context, request })
                    : Promise.resolve({ success: false as const, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED });
                // The branch list and all three PR states are independent reads on this admitted checkout.
                const prPromise = backend.pullRequestListStates
                    ? backend.pullRequestListStates({ context, request: { states } })
                        .then(({ results }) => results.map(result => result.ok ? result.response : result.error))
                        .catch((error): readonly ScmPullRequestListResponse[] => {
                            const failure = projectScmBackendFailure(error);
                            return states.map(() => failure);
                        })
                    : Promise.resolve(undefined);
                const pending = git
                    ? backend.statusSnapshot({ context, request: { cwd, detail: 'summary' } }).then(reply => {
                        const snapshot = reply.success ? reply.snapshot : undefined;
                        if (!snapshot?.branch.head || snapshot.branch.detached || !hasAnyPendingScmChanges(snapshot)) return undefined;
                        const branch = ScmBranchWorkIdentitySchema.safeParse({
                            ref: `refs/heads/${snapshot.branch.head}`, headSha: snapshot.branch.headOid,
                        });
                        return branch.success ? branch.data : undefined;
                    }).catch(() => undefined)
                    : undefined;
                const [branch, replies, dirty] = await Promise.all([branchPromise, prPromise, pending]);
                if (!branch.success && branch.errorCode === SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY) return branch;
                if (!replies) return { ...branch, pendingBranch: dirty };
                return { ...branch, prStateReplies: replies, pendingBranch: dirty };
            },
        });
        const branch = parseWorkReply(ScmBranchListResponseSchema, branchReply);
        // A real non-repository has no hosting evidence and needs no PR calls.
        if ('data' in branch && !branch.data.success && branch.data.errorCode === SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY) {
            return { branch, pullRequests: [], git };
        }
        const actionId = 'scm.pullRequest.list';
        const pullRequests = await Promise.all(states.map(async (state, index) => {
            const stateRequest = { ...request, state };
            const response = prStateReplies
                ? projectScmLegacyRpcResponse({ actionId, request: stateRequest, response: prStateReplies[index] })
                : await executeScmActionOperation({ ...route, actionId, input: stateRequest });
            return parseWorkReply(ScmPullRequestListResponseSchema, response);
        }));
        return { branch, pullRequests, git, pendingBranch };
    };
    // This request owns discovery sharing; no retained cache or freshness policy.
    const repositories = new Map<string, ReturnType<typeof discover>>();
    const sessions = await Promise.all(input.request.sessions.map(async (session): Promise<ScmWorkEvidenceSessionResult> => {
        const { sessionId } = session;
        if (!await input.authorizeSession(sessionId)) return {
            sessionId, status: 'error', evidence: [], branchEvidence: [],
            errorCode: input.refusalCode(sessionId) ?? SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        };
        const resolved = resolveCwd(session.cwd, input.workingDirectory, accessPolicy);
        if (!resolved.ok) return { sessionId, status: 'error', evidence: [], branchEvidence: [], errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH };
        try {
            let repository = repositories.get(resolved.cwd);
            if (!repository) {
                repository = discover(resolved.cwd);
                repositories.set(resolved.cwd, repository);
            }
            const { branch, pullRequests, git, pendingBranch } = await repository;
            if ('data' in branch && !branch.data.success && branch.data.errorCode === SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY) {
                return { sessionId, status: 'unsupported', evidence: [], branchEvidence: [] };
            }
            const scope = { cwd: resolved.cwd, sessionId, signal: input.signal };
            const branchSource: SourceResult = 'failure' in branch ? branch.failure
                : !branch.data.success ? failedSource(branch.data.errorCode)
                : !git ? { status: 'unsupported' }
                : await readRepositoryCheckpointBranchWork(scope)
                    .then(({ repositoryKey, branchEvidence, changedTurnIds, checkpointMatchedCheckout }) => ({
                        status: 'partial' as const, branchEvidence,
                        changedTurnIds,
                        ...(checkpointMatchedCheckout && pendingBranch ? { pendingBranch: { repositoryKey, branch: pendingBranch } } : {}),
                    }))
                    .catch(() => ({ status: 'unsupported' as const }));
            const prSources = await Promise.all(pullRequests.map(async (response): Promise<SourceResult> => {
                if ('failure' in response) return response.failure;
                if (!response.data.success) return failedSource(response.data.errorCode);
                if (!response.data.pullRequests) return { status: 'unsupported' };
                return joinRepositoryCheckpointPullRequestEvidence({ ...scope, pullRequests: response.data.pullRequests }, true)
                    .then(({ evidence, allEvaluated }) => ({
                        status: 'partial' as const, evidence, allPullRequestsEvaluated: allEvaluated,
                    }))
                    .catch(() => ({ status: 'unsupported' as const }));
            }));
            input.signal?.throwIfAborted();
            return combineScmWorkEvidenceSession({ ...session, branchSource, prSources });
        } catch {
            return { sessionId, status: 'error', evidence: [], branchEvidence: [], errorCode: 'work_evidence_failed' };
        }
    }));
    return { sessions };
}
