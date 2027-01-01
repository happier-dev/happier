import { SCM_OPERATION_ERROR_CODES, type ScmPullRequestCheckoutResponse, type ScmRemoteRequest,
    type ScmWorkingSnapshot } from '@happier-dev/plugin-sdk/scm';

import { readCurrentBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';

import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { mapGitErrorCode, sameGitRemoteTarget } from '../remote.js';
import { runScmCommand } from '../runtime.js';
import { trackFetchedRemoteBranch, validateRemoteCheckoutRef } from './fetchRemoteCheckoutRef.js';

function checkoutBaseRemoteKey(branch: string) {
    return `branch.${branch}.happierPullRequestBaseRemote`;
}

function git(cwd: string, args: string[], timeoutMs = 10_000) {
    return runScmCommand({ bin: 'git', cwd, args, timeoutMs, env: buildScmNonInteractiveEnv() });
}

export function createCheckoutBranch(cwd: string, branch: string, startPoint: string) {
    return git(cwd, ['branch', '--', branch, startPoint], 30_000);
}

/** Native remote/merge identify the source. This existing key identifies the repository that owns the PR. */
export async function readForkCheckoutBaseRemote(cwd: string, branch: string) {
    const read = await git(cwd, ['config', '--get', checkoutBaseRemoteKey(branch)]);
    return read.success ? read.stdout.trim() || undefined : undefined;
}

export function readPullRequestCloneUrl(deployment: string, repository: string): string | null {
    if (!/^[\w.-]+(?:\/[\w.-]+)+$/.test(repository) || repository.split('/').some(part => part === '.' || part === '..')) return null;
    const url = URL.canParse(deployment) ? new URL(deployment) : null;
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    return `${url.href.replace(/\/+$/, '')}/${repository}.git`;
}

type CheckoutFailure = Extract<ScmPullRequestCheckoutResponse, { success: false }>;
type SourceTracking = Readonly<{ remote: string; branch: string }>;
export type ForkCheckoutMutation = (SourceTracking & Readonly<{ localBranch: string }>) | CheckoutFailure | null;

function upstreamRequired(): CheckoutFailure {
    return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_UPSTREAM_REQUIRED,
        error: 'The pull request source branch no longer has a usable fork upstream' };
}

async function readSourceTracking(cwd: string, localBranch: string): Promise<SourceTracking | null> {
    const ref = `refs/heads/${localBranch}`;
    const refs = await git(cwd, ['for-each-ref', '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)', ref]);
    const exact = refs.success && refs.stdout.split('\n').map(line => line.split('\0')).find(([name]) => name === ref);
    if (!exact) return null;
    const [, remote, upstreamRef] = exact;
    const prefix = 'refs/heads/';
    return remote && remote !== '.' && !remote.startsWith('-') && upstreamRef.startsWith(prefix)
        && validateRemoteCheckoutRef(upstreamRef).ok
        ? { remote, branch: upstreamRef.slice(prefix.length) } : null;
}

/** Only this checkout's explicit mark changes how PR readers interpret a branch. */
export async function readForkCheckoutTarget(cwd: string, branch: string | null) {
    if (!branch || !readCurrentBackendRuntimeServices()) return null;
    const baseRemote = await readForkCheckoutBaseRemote(cwd, branch);
    return baseRemote ? { baseRemote, source: await readSourceTracking(cwd, branch) } : null;
}

/** The marks of every branch in one read, for checkouts that share `cwd`'s configuration. */
export async function readSharedForkCheckoutTargets(cwd: string): Promise<typeof readForkCheckoutTarget> {
    const marks = new Map<string, string>();
    const read = readCurrentBackendRuntimeServices()
        ? await git(cwd, ['config', '-z', '--get-regexp', String.raw`^branch\..*\.happierpullrequestbaseremote$`]) : null;
    // Git exits 1 when no branch has a mark. After any other failure each checkout asks for itself.
    if (read && !read.success && read.exitCode !== 1) return readForkCheckoutTarget;
    for (const entry of read?.success ? read.stdout.split('\0') : []) {
        const [, branch, baseRemote] = /^branch\.([^\n]*)\.[^.\n]*(?:\n(.*))?$/s.exec(entry) ?? [];
        // As for a single read, the last value counts, also when it is empty.
        if (branch) marks.set(branch, baseRemote?.trim() ?? '');
    }
    return async (checkout, branch) => {
        const baseRemote = branch ? marks.get(branch) : undefined;
        return branch && baseRemote ? { baseRemote, source: await readSourceTracking(checkout, branch) } : null;
    };
}

function checkoutCommandFailure(stderr: string): CheckoutFailure {
    return { success: false, errorCode: mapGitErrorCode(stderr), error: stderr };
}

async function removeFailedCheckoutBranch(cwd: string, branch: string, headSha: string, stderr: string) {
    // Remove only the exact ref created by this attempt.
    const removed = await git(cwd, ['update-ref', '-d', `refs/heads/${branch}`, headSha]);
    return checkoutCommandFailure([stderr, removed.success ? '' : removed.stderr].filter(Boolean).join('\n'));
}

export async function prepareDeletedForkCheckoutBranch(input: Readonly<{
    cwd: string;
    branch: string;
    headSha: string;
    number: number;
    baseRemote: string;
    authorizeBranch?: (branch: string) => Promise<void>;
}>): Promise<string | CheckoutFailure> {
    const { cwd, headSha, baseRemote } = input;
    const branch = `pr-${input.number}/${input.branch}`;
    const existing = await git(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    if (existing.success) {
        const checkout = await readForkCheckoutTarget(cwd, branch);
        if (checkout?.baseRemote !== baseRemote || checkout.source) {
            return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE,
                error: 'The pull request local branch already exists with different tracking' };
        }
        await input.authorizeBranch?.(branch);
        return branch;
    }
    await input.authorizeBranch?.(branch);
    const created = await git(cwd, ['branch', '--no-track', '--', branch, headSha], 30_000);
    if (!created.success) return checkoutCommandFailure(created.stderr);
    const marked = await git(cwd, ['config', checkoutBaseRemoteKey(branch), baseRemote]);
    return marked.success ? branch : removeFailedCheckoutBranch(cwd, branch, headSha, marked.stderr);
}

async function readRemoteUrls(cwd: string, remote: string, direction: 'fetch' | 'push') {
    const result = await git(cwd, ['remote', 'get-url', ...(direction === 'push' ? ['--push'] : []), '--all', '--', remote]);
    return result.success ? result.stdout.trim().split(/\r?\n/).filter(Boolean) : [];
}

async function hasForkDestination(cwd: string, remote: string, baseRemote: string, direction: 'fetch' | 'push') {
    if (remote === baseRemote) return false;
    const [source, target, targetPush, push] = await Promise.all([
        readRemoteUrls(cwd, remote, 'fetch'),
        readRemoteUrls(cwd, baseRemote, 'fetch'),
        readRemoteUrls(cwd, baseRemote, 'push'),
        direction === 'push' ? readRemoteUrls(cwd, remote, 'push') : undefined,
    ]);
    // A provider can select a target through a split fetch/push remote. Git pushes to every push URL.
    return Boolean(source[0] && target[0] && targetPush.length > 0
        && ![target[0], ...targetPush].some(url => sameGitRemoteTarget(source[0], url))
        && (push === undefined || (push.length === 1 && sameGitRemoteTarget(push[0], source[0]))));
}

/** GitLab's compose and create inputs contain a branch name but no source project. */
export async function isGitLabForkCheckout(cwd: string, snapshot: Pick<ScmWorkingSnapshot, 'branch'>,
    providerKind: string, branch: string | null | undefined) {
    if (providerKind !== 'gitlab') return false;
    const localBranch = snapshot.branch.detached ? null : snapshot.branch.head;
    const requestedBranch = branch?.replace(/^refs\/heads\//, '');
    if (requestedBranch && requestedBranch !== localBranch
        && await readForkCheckoutBaseRemote(cwd, requestedBranch)) return true;
    const fork = await readForkCheckoutTarget(cwd, localBranch);
    // The form can use the upstream branch name as the head of the current checkout.
    return Boolean(fork && (!requestedBranch || requestedBranch === localBranch
        || requestedBranch === fork.source?.branch || localBranch?.endsWith(`/${requestedBranch}`)));
}

/** The one mutation routing decision for a prepared fork branch, independent of status projection. */
export async function resolveForkCheckoutMutation(input: Readonly<{
    cwd: string;
    localBranch: string | null;
    request: Pick<ScmRemoteRequest, 'remote' | 'branch' | 'pushMode'>;
    direction: 'fetch' | 'push';
}>): Promise<ForkCheckoutMutation> {
    const { cwd, request, direction } = input;
    const branch = request.branch?.replace(/^refs\/heads\//, '');
    // The branch argument selects a local source only for a normal Push.
    let namedSource = direction === 'push' && request.pushMode !== 'force_with_lease' ? branch : undefined;
    if (namedSource && request.branch?.startsWith('heads/')) {
        const ref = await git(cwd, ['rev-parse', '--symbolic-full-name', '--verify', namedSource]);
        namedSource = ref.success ? /^refs\/heads\/(.+)$/.exec(ref.stdout.trim())?.[1] : undefined;
    }
    const namedMarker = namedSource && namedSource !== 'HEAD' && namedSource !== input.localBranch
        ? await git(cwd, ['config', '--get', checkoutBaseRemoteKey(namedSource)]) : undefined;
    if (namedMarker && !namedMarker.success && namedMarker.exitCode !== 1) return upstreamRequired();
    const localBranch = namedMarker?.success ? namedSource : input.localBranch;
    if (!localBranch) return null;
    const marker = namedMarker?.success ? namedMarker : await git(cwd, ['config', '--get', checkoutBaseRemoteKey(localBranch)]);
    if (!marker.success && marker.exitCode === 1) return null;
    if (!marker.success || !marker.stdout.trim()) return upstreamRequired();
    const source = await readSourceTracking(cwd, localBranch);
    const requestedBranch = namedSource ?? branch;
    if (!source || (request.remote && request.remote !== source.remote)
        || (requestedBranch && requestedBranch !== source.branch && (request.pushMode === 'force_with_lease' || requestedBranch !== localBranch))
        || !await hasForkDestination(cwd, source.remote, marker.stdout.trim(), direction)) return upstreamRequired();
    return { ...source, localBranch };
}

async function remoteMatches(cwd: string, remote: string, cloneUrl: string) {
    const fetch = await git(cwd, ['config', '--get-all', `remote.${remote}.url`]);
    return fetch.success && sameGitRemoteTarget(fetch.stdout.trim(), cloneUrl);
}

export async function prepareForkCheckoutBranch(input: Readonly<{
    cwd: string;
    branch: string;
    headSha: string;
    repository: string;
    source: Readonly<{
        deployment: string;
        remotes: ScmWorkingSnapshot['repo']['remotes'];
        fetchTip: (cloneUrl: string) => Promise<string | null>;
    }> | Readonly<{ cloneUrl: string; verify: () => Promise<string> }>;
    baseRemote: string;
    /** A Review can advance a checkout it owns, so it only adopts already marked branches. */
    review?: boolean;
    authorizeBranch?: (branch: string) => Promise<void>;
}>): Promise<string | CheckoutFailure> {
    const { cwd, repository, branch, headSha, baseRemote, source } = input;
    const owner = repository.slice(0, repository.lastIndexOf('/'));
    const alias = `${owner}/${branch}`;
    const cloneUrl = 'cloneUrl' in source ? source.cloneUrl : readPullRequestCloneUrl(source.deployment, repository);
    if (!cloneUrl || !validateRemoteCheckoutRef(`refs/heads/${alias}`).ok) {
        return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            error: 'The pull request source repository or branch is invalid' };
    }
    const exists = async (name: string) => (await git(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`])).success;
    const matches = async (name: string, requiresMarker: boolean) => {
        const tracking = await readSourceTracking(cwd, name);
        if (!tracking || tracking.branch !== branch || !await remoteMatches(cwd, tracking.remote, cloneUrl)
            || !await hasForkDestination(cwd, tracking.remote, baseRemote, 'push')) return false;
        const marker = await readForkCheckoutBaseRemote(cwd, name);
        return requiresMarker ? marker === baseRemote : !marker || marker === baseRemote;
    };
    const aliasExists = await exists(alias);
    if (aliasExists && await readForkCheckoutBaseRemote(cwd, alias) === baseRemote) {
        if (!await matches(alias, true)) return upstreamRequired();
        await input.authorizeBranch?.(alias);
        if ('verify' in source) await source.verify();
        return alias;
    }
    const bareExists = await exists(branch);
    const adoptBare = bareExists && await matches(branch, input.review === true);
    const localBranch = !bareExists || adoptBare ? branch : alias;
    if (localBranch === alias && aliasExists) {
        return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE,
            error: 'The fork-qualified local branch already exists with different tracking' };
    }
    await input.authorizeBranch?.(localBranch);
    const setMarker = () => git(cwd, ['config', checkoutBaseRemoteKey(localBranch), baseRemote]);
    if (adoptBare) {
        if ('verify' in source) await source.verify();
        if (input.review) return localBranch;
        const marked = await setMarker();
        return marked.success ? localBranch : checkoutCommandFailure(marked.stderr);
    }

    // Use the namespace as the remote name when available. Git remote add refuses an occupied name.
    const configured = 'remotes' in source ? source.remotes.find(({ fetchUrl }) => fetchUrl && sameGitRemoteTarget(fetchUrl, cloneUrl)) : undefined;
    const remote = 'verify' in source ? await source.verify() : configured?.name ?? owner.replaceAll('/', '-');
    if (!await remoteMatches(cwd, remote, cloneUrl)) {
        if ('verify' in source) return upstreamRequired();
        const added = await git(cwd, ['remote', 'add', '--', remote, cloneUrl]);
        if (!added.success) return checkoutCommandFailure(added.stderr);
    }
    if (!await hasForkDestination(cwd, remote, baseRemote, 'push')) return upstreamRequired();

    // The target's PR ref supplies the checkout commit, not the current value of the fork's branch.
    const forkTip = 'fetchTip' in source ? await source.fetchTip(cloneUrl) : headSha;
    if (!forkTip) return upstreamRequired();
    const created = await createCheckoutBranch(cwd, localBranch, headSha);
    if (!created.success) return checkoutCommandFailure(created.stderr);
    const tracked = await trackFetchedRemoteBranch({ cwd, remoteName: remote, branch, localBranch, commitSha: forkTip, preserveNewerTip: true });
    const marked = tracked.success ? await setMarker() : tracked;
    if (marked.success) return localBranch;
    return removeFailedCheckoutBranch(cwd, localBranch, headSha, marked.stderr);
}
