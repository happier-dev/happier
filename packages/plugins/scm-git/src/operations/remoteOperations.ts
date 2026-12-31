import { randomUUID } from 'node:crypto';
import { redactGitRemotePasswords } from '../remoteListParser.js';
import type { ScmOperationEffect, ScmOperationErrorCode, ScmOperationOutcome, ScmOperationRepositoryState, ScmRemoteRequest, ScmRemoteResponse, ScmWorkingSnapshot } from '@happier-dev/plugin-sdk/scm';
import { normalizeScmOperationOutcome, resolveScmReviewBranchPushTarget, SCM_OPERATION_ERROR_CODES } from '@happier-dev/plugin-sdk/scm';
import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import type { ScmBackendContext } from '../types.js';
import { getScmCommandIndeterminateErrorCode, runScmCommand, type ScmExecResult } from '../runtime.js';
import { buildGitPullCommand, buildGitPushArgs, mapGitErrorCode, normalizeScmRemoteRequest } from '../remote.js';
import { evaluateRemoteMutationPreconditions } from '../remoteGuards.js';
import { resolvePullRequestHeadBranch } from '../reviewBranch.js';
import { resolveForkCheckoutMutation, type ForkCheckoutMutation } from './pullRequestForkBranch.js';
import { invalidatePrStatusCacheAfterSuccessfulScmMutation } from '../hostingProviders/prStatusCacheInvalidation.js';
import { readGitOperationRepositoryState } from './branchOperationState.js';
import { readGitSnapshotForChecks } from './snapshotChecks.js';
import { applyGitStashOid, buildHappierTransientStashMarker, createGitStashPush, dropGitStashOid } from './stashOperations.js';
import { runGitPushWithConnectedAccount, runGitRemoteCommand } from './connectedAccountPush.js';

type RemoteTarget = { remote: string; branch?: string };
type RecoveryStash = NonNullable<ScmOperationOutcome['recoveryStash']>;

function failure(errorCode: ScmOperationErrorCode, error: string): ScmRemoteResponse {
    const message = redactGitRemotePasswords(error);
    return { success: false, errorCode, error: message, outcome: normalizeScmOperationOutcome({ success: false, errorCode, error: message }) };
}

async function git(context: ScmBackendContext, args: string[], timeoutMs = 10_000) {
    return runScmCommand({ bin: 'git', cwd: context.cwd, args, timeoutMs, env: buildScmNonInteractiveEnv() });
}

/** A fetch or pull from one remote: the network owner selects whose credential, if any, authenticates. */
async function gitFetchFrom(context: ScmBackendContext, remote: string | undefined, args: string[]) {
    return runGitRemoteCommand({ remote, direction: 'fetch',
        command: { bin: 'git', cwd: context.cwd, args, timeoutMs: 30_000, env: buildScmNonInteractiveEnv() } });
}

async function refresh(context: ScmBackendContext): Promise<ScmOperationRepositoryState | undefined> {
    try {
        const result = await readGitSnapshotForChecks(context);
        return result.success && result.snapshot ? await readGitOperationRepositoryState(context, result.snapshot) : undefined;
    } catch { return undefined; }
}

async function resolveTarget(context: ScmBackendContext, request: ScmRemoteRequest, snapshot: ScmWorkingSnapshot, kind: 'push' | 'pull'): Promise<RemoteTarget | undefined> {
    if (request.branch) return { remote: request.remote ?? 'origin', branch: request.branch.replace(/^refs\/heads\//, '') };
    const head = snapshot.branch.head;
    if (!head) return request.remote ? { remote: request.remote } : undefined;
    const metadata = await git(context, ['for-each-ref', `--format=%(${kind === 'push' ? 'push' : 'upstream'}:remotename)%00%(${kind === 'push' ? 'push' : 'upstream'}:remoteref)`, `refs/heads/${head}`]);
    const [configuredRemote, configuredRef] = metadata.success ? metadata.stdout.trim().split('\0') : [];
    let remote: string | undefined = request.remote ?? configuredRemote;
    if (!remote && kind === 'push') {
        for (const key of [`branch.${head}.pushRemote`, 'remote.pushDefault', `branch.${head}.remote`]) {
            const config = await git(context, ['config', '--get', key]);
            if (!config.success && config.exitCode !== 1) return undefined;
            if (config.success && config.stdout.trim()) { remote = config.stdout.trim(); break; }
        }
        remote ||= snapshot.repo.remotes?.find((entry) => entry.name === 'origin')?.name;
        if (!remote && snapshot.repo.remotes?.length === 1) remote = snapshot.repo.remotes[0].name;
    }
    if (!remote) return undefined;
    if (kind === 'push' && !request.remote && !configuredRef) {
        const pushRef = await git(context, ['rev-parse', '--symbolic-full-name', '@{push}']);
        const prefix = `refs/remotes/${remote}/`;
        if (pushRef.success && pushRef.stdout.trim().startsWith(prefix)) return { remote, branch: pushRef.stdout.trim().slice(prefix.length) };
    }
    return { remote, ...(remote === configuredRemote && configuredRef?.startsWith('refs/heads/') ? { branch: configuredRef.slice('refs/heads/'.length) } : {}) };
}

// Ordinary Git configuration remains authoritative except for unapproved rewriting.
export async function evaluateGitPushConfiguration(input: { context: ScmBackendContext; remote: string; hasExplicitRefspec: boolean }): Promise<ScmRemoteResponse | null> {
    const mirror = await git(input.context, ['config', '--bool', '--get', `remote.${input.remote}.mirror`]);
    const refspec = await git(input.context, ['config', '--get-all', `remote.${input.remote}.push`]);
    if ((!mirror.success && mirror.exitCode !== 1) || (!refspec.success && refspec.exitCode !== 1)) return failure(SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, 'Failed to inspect Git push configuration');
    if (mirror.stdout.trim() === 'true' || (!input.hasExplicitRefspec && refspec.stdout.split(/\r?\n/).some((line) => line.trim().startsWith('+')))) {
        const error = 'Configured history rewriting requires an explicit expected-OID lease.';
        return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, error, outcome: { v: 1, kind: 'needs_input', errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, message: error, nextActions: [] } };
    }
    return null;
}

function commandCode(command: ScmExecResult) {
    return command.errorCode ?? getScmCommandIndeterminateErrorCode(command) ?? mapGitErrorCode(`${command.stderr}\n${command.stdout}`);
}

function warning(input: { command: ScmExecResult; effect: ScmOperationEffect; errorCode: ScmOperationErrorCode; error: string; repositoryState?: ScmOperationRepositoryState; recoveryStash?: RecoveryStash }): ScmRemoteResponse {
    return { success: true, stdout: redactGitRemotePasswords(input.command.stdout), stderr: redactGitRemotePasswords(input.command.stderr), errorCode: input.errorCode, error: redactGitRemotePasswords(input.error), outcome: { v: 1, kind: 'effect_applied_with_warning', effect: input.effect, errorCode: input.errorCode, message: redactGitRemotePasswords(input.error), repositoryState: input.repositoryState, recoveryStash: input.recoveryStash, nextActions: [{ kind: 'refresh' }] } };
}

export async function finalizeGitRemoteMutation(input: { context: ScmBackendContext; kind: 'fetch' | 'pull' | 'push'; command: ScmExecResult; target?: RemoteTarget; effect?: ScmOperationEffect; recoveryStash?: RecoveryStash }): Promise<ScmRemoteResponse> {
    const { context, target, effect, recoveryStash } = input;
    const command = { ...input.command, stdout: redactGitRemotePasswords(input.command.stdout),
        stderr: redactGitRemotePasswords(input.command.stderr) };
    const errorCode = commandCode(command);
    let remoteRefreshFailed = false;
    if (!command.success && input.kind === 'push' && errorCode === SCM_OPERATION_ERROR_CODES.REMOTE_NON_FAST_FORWARD && target) {
        const fetched = await gitFetchFrom(context, target.remote, ['fetch', '--prune', target.remote, ...(target.branch ? [`refs/heads/${target.branch}`] : [])]);
        remoteRefreshFailed = !fetched.success;
    }
    const repositoryState = await refresh(context);
    const common = { v: 1 as const, repositoryState, recoveryStash };
    const error = command.stderr || command.stdout || `${input.kind} failed`;
    const uncertainEffect = getScmCommandIndeterminateErrorCode(command) !== null || (!command.success && input.kind === 'push' && errorCode === SCM_OPERATION_ERROR_CODES.REMOTE_NETWORK_FAILED);
    if (uncertainEffect) {
        const unknownCode = errorCode;
        return { success: false, stdout: command.stdout, stderr: command.stderr, errorCode: unknownCode, error, outcome: { ...common, kind: 'outcome_unknown', errorCode: unknownCode, message: error, reconciliation: input.kind === 'push' && target ? { kind: 'remote_ref', ...target } : { kind: 'repository_status', cwd: context.cwd }, nextActions: [{ kind: 'refresh' }] } };
    }
    if (input.kind === 'pull' && repositoryState?.hasConflicts) {
        return { success: false, stdout: command.stdout, stderr: command.stderr, errorCode: SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE, error, outcome: { ...common, kind: 'conflicted', errorCode: SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE, repositoryState, nextActions: [{ kind: 'resolve_conflicts' }] } };
    }
    if (!command.success) {
        const response = failure(errorCode, error);
        if (input.kind === 'pull' && errorCode === SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE) return { ...response, stdout: command.stdout, stderr: command.stderr, outcome: { ...common, kind: 'needs_input', errorCode, nextActions: [{ kind: 'choose_dirty_policy' }] } };
        const outcome = normalizeScmOperationOutcome(response);
        if (input.kind === 'push' && errorCode === SCM_OPERATION_ERROR_CODES.REMOTE_NON_FAST_FORWARD) {
            return { ...response, stdout: command.stdout, stderr: command.stderr, outcome: {
                ...outcome, ...common, repositoryState: repositoryState!, nextActions: [{ kind: 'refresh' }, { kind: 'choose_reconcile' }],
                ...(remoteRefreshFailed ? { message: `${error}\nRemote refresh failed; refresh before reconciling.` } : {}),
            } };
        }
        return { ...response, stdout: command.stdout, stderr: command.stderr, outcome: { ...outcome, ...common, repositoryState: repositoryState!, ...(remoteRefreshFailed ? { message: `${error}\nRemote refresh failed; refresh before reconciling.` } : {}) } };
    }
    if (!repositoryState) {
        if (effect) return warning({ command, effect, errorCode: SCM_OPERATION_ERROR_CODES.REPOSITORY_REFRESH_FAILED, error: 'Mutation applied, but repository refresh failed', recoveryStash });
        const message = 'Mutation applied, but repository refresh failed';
        return { success: true, stdout: command.stdout, stderr: command.stderr, errorCode: SCM_OPERATION_ERROR_CODES.REPOSITORY_REFRESH_FAILED, error: message, outcome: { ...common, kind: 'succeeded', message, nextActions: [{ kind: 'refresh' }] } };
    }
    return { success: true, stdout: command.stdout, stderr: command.stderr, outcome: { ...common, kind: 'succeeded', effect: effect?.kind === 'branch' ? { ...effect, headOid: repositoryState.headOid } : effect, nextActions: [] } };
}

export async function gitRemoteFetch(input: { context: ScmBackendContext; request: ScmRemoteRequest }): Promise<ScmRemoteResponse> {
    const normalized = normalizeScmRemoteRequest(input.request);
    if (!normalized.ok) return failure(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, normalized.error);
    const command = await gitFetchFrom(input.context, normalized.request.remote, ['fetch', '--prune', ...(normalized.request.remote ? [normalized.request.remote] : [])]);
    const response = await finalizeGitRemoteMutation({ context: input.context, kind: 'fetch', command });
    invalidatePrStatusCacheAfterSuccessfulScmMutation({ response, context: input.context });
    return response;
}

export async function gitRemotePull(input: { context: ScmBackendContext; request: ScmRemoteRequest }): Promise<ScmRemoteResponse> {
    const { context } = input;
    const normalized = normalizeScmRemoteRequest(input.request);
    if (!normalized.ok) return failure(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, normalized.error);
    const request = normalized.request;
    const snapshotResponse = await readGitSnapshotForChecks(context);
    if (!snapshotResponse.success || !snapshotResponse.snapshot) return failure(snapshotResponse.errorCode ?? SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, snapshotResponse.error || 'Failed to evaluate repository state');
    const snapshot = snapshotResponse.snapshot;
    const fork = await resolveForkCheckoutMutation({ cwd: context.cwd, localBranch: snapshot.branch.head, request, direction: 'fetch' });
    if (fork && 'success' in fork) return failure(fork.errorCode ?? SCM_OPERATION_ERROR_CODES.REMOTE_UPSTREAM_REQUIRED, fork.error ?? '');
    const guard = evaluateRemoteMutationPreconditions({ kind: 'pull', snapshot, request, hasExplicitRemoteOrBranch: Boolean(fork || request.remote || request.branch) });
    if (!guard.ok) {
        const response = failure(guard.errorCode, guard.error);
        if (guard.errorCode === SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE && !snapshot.hasConflicts && !snapshot.operationState) response.outcome = { v: 1, kind: 'needs_input', errorCode: guard.errorCode, nextActions: [{ kind: 'choose_dirty_policy' }] };
        return response;
    }
    let recoveryStash: RecoveryStash | undefined;
    if (request.dirtyPolicy === 'autostash' && snapshot.entries.length > 0) {
        const stash = await createGitStashPush({ context, message: `${buildHappierTransientStashMarker(snapshot.branch.head ?? 'HEAD')} pull ${randomUUID()}` });
        if (!stash.ok) return { ...failure(stash.errorCode, stash.error), stdout: stash.stdout, stderr: stash.stderr, ...(stash.outcome ? { outcome: stash.outcome } : {}) };
        if (stash.stashCreated && stash.stashOid) recoveryStash = { stashOid: stash.stashOid, ...(stash.stashRef ? { stashRef: stash.stashRef } : {}) };
    }
    const pull = buildGitPullCommand(fork ? { ...request, remote: fork.remote, branch: `refs/heads/${fork.branch}` } : request);
    const command = await gitFetchFrom(context, pull.remote, pull.args);
    const effect: ScmOperationEffect = { kind: 'branch', name: snapshot.branch.head ?? 'HEAD' };
    if (command.success) invalidatePrStatusCacheAfterSuccessfulScmMutation({ response: { success: true }, context, headBranch: fork?.branch ?? snapshot.branch.head });
    if (command.success && recoveryStash) {
        const restored = await applyGitStashOid({ context, stashOid: recoveryStash.stashOid, restoreIndex: true });
        if (!restored.success) {
            const repositoryState = await refresh(context);
            if (repositoryState?.hasConflicts) return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.STASH_APPLY_FAILED, error: restored.stderr, outcome: { v: 1, kind: 'conflicted', errorCode: SCM_OPERATION_ERROR_CODES.STASH_APPLY_FAILED, repositoryState, recoveryStash, nextActions: [{ kind: 'resolve_conflicts' }] } };
            return warning({ command, effect: { ...effect, headOid: repositoryState?.headOid }, errorCode: SCM_OPERATION_ERROR_CODES.STASH_APPLY_FAILED, error: restored.stderr || 'Pull applied, but saved work could not be restored', repositoryState, recoveryStash });
        }
    }
    const response = await finalizeGitRemoteMutation({ context, kind: 'pull', command, effect, recoveryStash });
    if (response.outcome?.kind === 'succeeded' && recoveryStash) {
        const dropped = await dropGitStashOid({ context, stashOid: recoveryStash.stashOid });
        if (!dropped.ok) return warning({ command, effect: response.outcome.effect ?? effect, errorCode: SCM_OPERATION_ERROR_CODES.STASH_DROP_FAILED, error: dropped.error, repositoryState: response.outcome.repositoryState, recoveryStash });
        const { recoveryStash: _recovery, ...outcome } = response.outcome;
        return { ...response, outcome };
    }
    return response;
}

function targetsUpstream(branch: ScmWorkingSnapshot['branch'], target: RemoteTarget | undefined): boolean {
    if (!target?.branch) return false;
    const { upstream, upstreamTarget } = branch;
    return upstreamTarget
        ? upstreamTarget.remote === target.remote && upstreamTarget.branch === target.branch
        : upstream === `${target.remote}/${target.branch}`;
}

/**
 * A request that names the branch the checked-out one follows means the checked-out work, also when the two
 * names differ. Git would read the bare name as a local branch. Following the default branch stays as it was:
 * a branch started from it must not land there.
 */
function resolveFollowedBranchPushTarget(snapshot: ScmWorkingSnapshot, request: ScmRemoteRequest) {
    const { detached, head } = snapshot.branch;
    const { remote } = request;
    const branch = request.branch?.replace(/^refs\/heads\//, '');
    if (detached || !head || !remote || !branch || branch === head || request.pushMode === 'force_with_lease') return null;
    const target = { remote, branch };
    return branch !== snapshot.repo.defaultBranch && targetsUpstream(snapshot.branch, target) ? target : null;
}

export async function gitRemotePush(input: { context: ScmBackendContext; request: ScmRemoteRequest; signal?: AbortSignal }): Promise<ScmRemoteResponse> {
    const { context } = input;
    const normalized = normalizeScmRemoteRequest(input.request);
    if (!normalized.ok) return failure(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, normalized.error);
    const request = normalized.request;
    const snapshotResponse = await readGitSnapshotForChecks(context);
    if (!snapshotResponse.success || !snapshotResponse.snapshot) return failure(snapshotResponse.errorCode ?? SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, snapshotResponse.error || 'Failed to evaluate repository state');
    const snapshot = snapshotResponse.snapshot;
    const fork = await resolveForkCheckoutMutation({ cwd: context.cwd, localBranch: snapshot.branch.head, request, direction: 'push' });
    return pushGitBranch({ ...input, request, snapshot, fork });
}

export async function pushGitBranch(input: {
    context: ScmBackendContext;
    request: ScmRemoteRequest;
    snapshot: ScmWorkingSnapshot;
    signal?: AbortSignal;
    fork: ForkCheckoutMutation;
}): Promise<ScmRemoteResponse> {
    const { context, request, snapshot, fork } = input;
    if (fork && 'success' in fork) return failure(fork.errorCode ?? SCM_OPERATION_ERROR_CODES.REMOTE_UPSTREAM_REQUIRED, fork.error ?? '');
    const headTarget = fork ?? resolveScmReviewBranchPushTarget(snapshot, request) ?? resolveFollowedBranchPushTarget(snapshot, request);
    // The reported effect admits only remote and branch; a fork's target also names its local branch.
    const target = headTarget ? { remote: headTarget.remote, branch: headTarget.branch } : await resolveTarget(context, request, snapshot, 'push');
    const sourceIsCurrent = !fork || fork.localBranch === snapshot.branch.head;
    const guard = evaluateRemoteMutationPreconditions({ kind: 'push', snapshot, request, hasExplicitRemoteOrBranch: Boolean(fork || request.remote || request.branch), behindAppliesToTarget: sourceIsCurrent && (Boolean(fork) || targetsUpstream(snapshot.branch, target)) });
    if (!guard.ok) return failure(guard.errorCode, guard.error);
    if (request.pushMode !== 'force_with_lease') {
        if (!target) return failure(SCM_OPERATION_ERROR_CODES.REMOTE_UPSTREAM_REQUIRED, 'Cannot resolve configured push remote');
        const rejected = await evaluateGitPushConfiguration({ context, remote: target.remote, hasExplicitRefspec: Boolean(headTarget || request.branch) });
        if (rejected) return rejected;
    }
    const forkSource = fork && !sourceIsCurrent ? `refs/heads/${fork.localBranch}` : 'HEAD';
    const pushRequest = fork ? { ...request, remote: fork.remote,
        branch: request.pushMode === 'force_with_lease' ? fork.branch : `${forkSource}:refs/heads/${fork.branch}` }
        : headTarget ? { remote: headTarget.remote, branch: `HEAD:refs/heads/${headTarget.branch}` } : request;
    const args = buildGitPushArgs(pushRequest);
    if (fork && request.pushMode !== 'force_with_lease') args.splice(1, 0, '--no-follow-tags');
    const command = await runGitPushWithConnectedAccount({ remote: target?.remote,
        command: { bin: 'git', cwd: context.cwd, args, timeoutMs: 30_000,
            env: buildScmNonInteractiveEnv(), signal: input.signal } });
    const response = await finalizeGitRemoteMutation({ context, kind: 'push', command, target, effect: target ? { kind: 'remote', ...target } : undefined });
    invalidatePrStatusCacheAfterSuccessfulScmMutation({ response, context, headBranch: fork?.branch ?? resolvePullRequestHeadBranch(snapshot) });
    return response;
}
