import {
  SCM_OPERATION_ERROR_CODES,
  normalizeScmOperationOutcome,
  parseScmRemoteUrl,
  type ScmHostingRepositoryAuthSummary,
  type ScmHostingRepositorySummary,
  type ScmOperationErrorCode,
  type ScmRepositoryCloneInput,
  type ScmRepositoryCloneOutput,
  type ScmRepositoryCloneTarget,
  type ScmRepositoryCloneTargetDescription,
  type ScmWorkingSnapshot,
  type ScmCloneProtocol as SourceControlCloneProtocol,
} from '@happier-dev/plugin-sdk/scm';
import {
  ScmHostingProviderKindSchema,
  type HostingProviderRepositoryCloneCapability } from '@happier-dev/plugin-sdk/scm/hosting';
import { type HostingProviderRuntimeServices as ScmHostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting';
import { readCurrentHostingProviderRuntimeServices as readCurrentScmHostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting/runtime';

import type { ScmBackendContext } from '../types.js';
import { getScmCommandIndeterminateErrorCode, runScmCommand, type ScmExecResult } from '../runtime.js';
import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { mapGitErrorCode } from '../remote.js';
import { detectGitRepo, getGitSnapshot } from '../repository.js';
import type { ResolvedScmHostingProviderRegistry } from '../hostingProviders/types.js';
import { classifyHostingProviderError } from '../hostingProviders/providerFailure.js';
import {
    readScmHostingProviderRuntimeDescriptor,
    type ScmHostingProviderRuntimeDescriptor,
} from '../hostingProviders/runtimeDescriptor.js';
import {
    cleanupPrivateCloneDestination,
    preflightDestination,
    publishPrivateCloneDestination,
    reserveCloneDestination,
} from './repositoryCloneDestination.js';
import { readClonedSnapshot } from './repositoryCloneSnapshotReadback.js';
import { checkoutInitialClone } from './repositoryCloneCheckout.js';
import { readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { repositoryDirname as dirname, repositoryIsAbsolute as isAbsolute, repositoryResolve as resolve } from '../repositoryPath.js';
import { inspectGitCheckoutIdentity } from '../checkoutIdentity.js';
import { materializeGitWorkspaceCheckoutAtPath } from './materializeGitWorkspaceCheckout.js';
import { readCurrentBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { GIT_INSTALLABLE_DEP_ID } from '../installables/gitInstallable.js';

const GIT_REPOSITORY_CLONE_TIMEOUT_MS = 120_000;

type CloneProviderRef = ScmRepositoryCloneInput['provider'];
type CloneProviderUrlSafety = CloneProviderRef['urlSafety'];

type CloneProviderDescriptor = ScmHostingProviderRuntimeDescriptor & Readonly<{ kind: CloneProviderRef['kind'] }>;

type HostingRepositoryRegistry = Pick<ResolvedScmHostingProviderRegistry, 'getRepositoryClone' | 'getProvider' | 'detectRemote'>;

type GitRepositoryCloneOperationDeps = Readonly<{
    registry?: HostingRepositoryRegistry;
    runtimeServices?: ScmHostingProviderRuntimeServices;
    runCommand?: typeof runScmCommand;
    detectRepo?: typeof detectGitRepo;
    readSnapshot?: (input: Readonly<{ context: ScmBackendContext }>) => Promise<ScmWorkingSnapshot | null>;
}>;

export type GitRepositoryCloneOperation = Readonly<{
    clone(input: Readonly<{
        context: ScmBackendContext;
        request: ScmRepositoryCloneInput;
        signal?: AbortSignal;
    }>): Promise<ScmRepositoryCloneOutput>;
}>;

type CloneTargetSelectionResult =
    | Readonly<{
        ok: true;
        repository: ScmHostingRepositorySummary;
        initialCheckout?: { branch: string | null; commit?: string };
        /** The host's relay carries this repository's Git traffic, with the header when there is one. */
        relay?: Readonly<{ authorizationHeader?: string }>;
        target: ScmRepositoryCloneTarget & { protocol: 'ssh' | 'https' };
    }>
    | Readonly<{ ok: false; response: ScmRepositoryCloneOutput }>;

function errorResponse(
    error: string,
    errorCode: ScmOperationErrorCode,
    extra?: Omit<Partial<Extract<ScmRepositoryCloneOutput, { success: false }>>, 'success' | 'error' | 'errorCode'>,
): ScmRepositoryCloneOutput {
    return {
        success: false,
        error,
        errorCode,
        outcome: normalizeScmOperationOutcome({ success: false, error, errorCode }),
        ...extra,
    };
}

function unpublishedCloneFailure(response: ScmRepositoryCloneOutput): ScmRepositoryCloneOutput {
    return response.success ? response : {
        ...response, outcome: normalizeScmOperationOutcome(response),
    };
}

function unconfirmedPublishedClone(response: ScmRepositoryCloneOutput, cwd: string): ScmRepositoryCloneOutput {
    return response.success ? response : { ...response, outcome: {
        v: 1, kind: 'outcome_unknown', errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_OUTCOME_UNKNOWN,
        reconciliation: { kind: 'repository_status', cwd }, nextActions: [{ kind: 'refresh' }], message: response.error,
    } };
}

function sanitizeRepositorySelector(
    repository: ScmRepositoryCloneInput['repository'],
): ScmRepositoryCloneInput['repository'] {
    return {
        nameWithOwner: repository.nameWithOwner,
        ...(repository.webUrl ? { webUrl: repository.webUrl } : {}),
        visibility: repository.visibility,
        ...(repository.defaultBranch !== undefined ? { defaultBranch: repository.defaultBranch } : {}),
    };
}

function cloneProviderUrlSafety(urlSafety: CloneProviderDescriptor['urlSafety']): CloneProviderUrlSafety {
    return {
        ...(urlSafety ?? {}),
        allowedSchemes: [...(urlSafety?.allowedSchemes ?? ['https:'])],
    };
}

function cloneProviderRef(provider: CloneProviderDescriptor): CloneProviderRef {
    return {
        id: provider.id,
        kind: provider.kind,
        displayName: provider.displayName,
        baseUrl: provider.baseUrl,
        urlSafety: cloneProviderUrlSafety(provider.urlSafety),
    };
}

function resolveCloneProvider(input: Readonly<{
    registry: HostingRepositoryRegistry;
    request: ScmRepositoryCloneInput;
}>): CloneProviderRef | null {
    // A registered provider is a declaration, not a deployment. Resolve the captured
    // base and repository through the same routing owner used for existing remotes.
    const detected = input.registry.detectRemote({
        remoteName: null,
        remoteUrl: `${input.request.provider.baseUrl.replace(/\/+$/, '')}/${input.request.repository.nameWithOwner}`,
    });
    if (detected.kind !== 'resolved' || detected.providerId !== input.request.provider.id
        || detected.provider.nameWithOwner !== input.request.repository.nameWithOwner) return null;
    const registered = readScmHostingProviderRuntimeDescriptor(detected.provider);
    if (!registered) return null;
    const kind = ScmHostingProviderKindSchema.safeParse(registered.kind);
    if (!kind.success) return null;
    return cloneProviderRef({ ...registered, kind: kind.data });
}

function isAuthReady(auth: ScmHostingRepositoryAuthSummary | undefined): boolean {
    if (!auth) return false;
    return auth.state === 'authenticated' || auth.profileKind === 'no_auth';
}

function validateCloneTargetUrl(input: Readonly<{
    provider: CloneProviderRef;
    target: ScmRepositoryCloneTarget & { protocol: 'ssh' | 'https' };
}>): { ok: true } | { ok: false; response: ScmRepositoryCloneOutput } {
    if (input.target.url.includes('\0') || input.target.url.startsWith('-')) {
        return {
            ok: false,
            response: errorResponse(
                'Repository clone target URL is not safe to pass to Git.',
                SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            ),
        };
    }

    if (input.target.protocol === 'ssh') {
        const parsed = parseScmRemoteUrl(input.target.url);
        if (parsed && (parsed.syntax === 'scp' || parsed.protocol === 'ssh:')) return { ok: true };
        return {
            ok: false,
            response: errorResponse(
                'Repository clone target URL is invalid.',
                SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            ),
        };
    }

    try {
        const parsed = new URL(input.target.url);
        const allowedSchemes = input.provider.urlSafety?.allowedSchemes?.length
            ? input.provider.urlSafety.allowedSchemes
            : ['https:'];
        if (!allowedSchemes.includes(parsed.protocol)) {
            return {
                ok: false,
                response: errorResponse(
                    'Repository clone target URL uses a scheme that is not allowed by the hosting provider.',
                    SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
                ),
            };
        }
        if (parsed.password || parsed.username) {
            return {
                ok: false,
                response: errorResponse(
                    'Repository clone target URL must not contain embedded credentials.',
                    SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
                ),
            };
        }
        return { ok: true };
    } catch {
        return {
            ok: false,
            response: errorResponse(
                'Repository clone target URL is invalid.',
                SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            ),
        };
    }
}

function selectCloneTarget(
    description: ScmRepositoryCloneTargetDescription,
    protocol: SourceControlCloneProtocol,
    provider: CloneProviderRef,
): CloneTargetSelectionResult {
    if (!isAuthReady(description.auth)) {
        return {
            ok: false,
            response: errorResponse(
                'Repository clone requires an authenticated or explicitly no-auth hosting provider state.',
                SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED,
                { remediation: { kind: 'auth_required', ...description.auth?.remediation,
                    label: description.auth?.remediation?.label
                        ?? 'The hosting provider has no usable clone authentication. Connect an account with repository access on the selected machine.' },
                    failureCause: { phase: 'scm.repository_auth.target_state', errorClass: 'Error', errorCode: null, httpStatus: null } },
            ),
        };
    }

    const targets = description.targets.filter((target): target is ScmRepositoryCloneTarget & { protocol: 'ssh' | 'https' } =>
        target.protocol === 'ssh' || target.protocol === 'https');
    const target = protocol === 'auto'
        ? targets.find((entry) => entry.isDefault) ?? targets[0]
        : targets.find((entry) => entry.protocol === protocol);

    if (!target) {
        return {
            ok: false,
            response: errorResponse(
                `The selected repository does not provide a ${protocol} clone target.`,
                SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
            ),
        };
    }

    const safety = validateCloneTargetUrl({ provider, target });
    if (!safety.ok) return safety;

    return {
        ok: true,
        repository: description.repository,
        target,
    };
}

async function readRegistry(deps?: GitRepositoryCloneOperationDeps): Promise<HostingRepositoryRegistry | null> {
    if (deps?.registry) return deps.registry;
    const { resolveDefaultPullRequestStatusProjectionRegistry } = await import('./pullRequestStatusProjection.js');
    return await resolveDefaultPullRequestStatusProjectionRegistry();
}

async function readRuntimeServices(
    deps: GitRepositoryCloneOperationDeps | undefined,
): Promise<ScmHostingProviderRuntimeServices> {
    if (deps?.runtimeServices) return deps.runtimeServices;
    const runtimeServices = readCurrentScmHostingProviderRuntimeServices();
    if (!runtimeServices) {
        throw new Error('Git repository clone operations require host-injected SCM hosting provider runtime services.');
    }
    return runtimeServices;
}

async function describeCloneTargets(input: Readonly<{
    request: ScmRepositoryCloneInput;
    deps?: GitRepositoryCloneOperationDeps;
}>): Promise<CloneTargetSelectionResult> {
    const registry = await readRegistry(input.deps);
    const adapter: HostingProviderRepositoryCloneCapability | undefined =
        registry?.getRepositoryClone(input.request.provider.id);
    const providerDisplayName = input.request.provider.displayName;
    const remediation = { kind: 'unsupported_provider' as const, providerDisplayName };
    if (!registry?.getProvider(input.request.provider.id)) {
        return {
            ok: false,
            response: errorResponse(
                `The selected hosting provider "${providerDisplayName}" (${input.request.provider.id}) is not registered.`,
                SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE,
                { remediation },
            ),
        };
    }
    if (!adapter) {
        return {
            ok: false,
            response: errorResponse(
                `The selected hosting provider "${providerDisplayName}" does not support repository clone target discovery.`,
                SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                { remediation },
            ),
        };
    }
    const registeredProvider = resolveCloneProvider({ registry, request: input.request });
    if (!registeredProvider) {
        return {
            ok: false,
            response: errorResponse(
                `The selected hosting provider "${providerDisplayName}" does not recognize this repository deployment.`,
                SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
                { remediation },
            ),
        };
    }

    try {
        const description = await adapter.describeCloneTargets({
            provider: registeredProvider,
            ...(input.request.initialCheckout && 'revision' in input.request.initialCheckout
                ? { revision: input.request.initialCheckout.revision } : {}),
            repository: sanitizeRepositorySelector(input.request.repository),
            runtimeServices: await readRuntimeServices(input.deps),
        });
        // Another person's request on this Machine authenticates only with their own connected account, over HTTPS.
        const requesterAccountOnly = readCurrentBackendRuntimeServices()?.repositoryTransport?.requesterAccountOnly === true;
        let selected = selectCloneTarget(description, requesterAccountOnly && input.request.protocol === 'auto'
            ? 'https' : input.request.protocol, registeredProvider);
        if (!selected.ok) return selected;
        // Someone with no account for this host reads a repository the provider saw as public through the
        // host relay, without any sign-in. That also covers an encrypted
        // Account, whose saved Git accounts can't be opened on somebody else's computer. A chosen account never gets here.
        const withoutSignIn = requesterAccountOnly && selected.target.protocol === 'https'
            && input.request.authentication !== 'connected_account' && description.auth?.profileKind === 'no_auth';
        const requiresBoundAccount = (requesterAccountOnly && !withoutSignIn) || input.request.authentication === 'connected_account'
            || (selected.target.protocol === 'https' && description.auth?.profileKind === 'connected_account');
        if (withoutSignIn) selected = { ...selected, relay: {} };
        if (requiresBoundAccount) {
            const authentication = selected.target.protocol === 'https'
                ? await adapter.resolveCloneAuthentication?.({ provider: registeredProvider,
                    runtimeServices: await readRuntimeServices(input.deps) }) : undefined;
            if (authentication?.kind !== 'available') return { ok: false, response: errorResponse(
                'Repository clone requires a connected Git account with repository access.',
                SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED,
                { remediation: { kind: 'auth_required', label: 'Connect a Git account with repository access and use HTTPS.' },
                    failureCause: { phase: 'scm.repository_auth.connected_account', errorClass: 'Error', errorCode: null, httpStatus: null } },
            ) };
            selected = { ...selected, relay: { authorizationHeader: authentication.authorizationHeader } };
        }
        const requested = input.request.initialCheckout;
        if (!requested) return selected;
        if (!('commit' in requested) && !('revision' in requested)) {
            return { ...selected, initialCheckout: { branch: requested.branch.replace(/^refs\/heads\//, '') } };
        }
        const commit = 'commit' in requested ? requested.commit : description.initialCheckoutRef;
        if (!commit) {
            return { ok: false, response: errorResponse('The hosting provider cannot resolve latest stable releases.', SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED) };
        }
        return { ...selected, initialCheckout: { branch: requested.branch, commit } };
    } catch (error) {
        const failure = classifyHostingProviderError(error);
        return {
            ok: false,
            response: errorResponse(
                failure.message, failure.code, failure.details,
            ),
        };
    }
}

function isFailureResponse(value: ScmWorkingSnapshot | ScmRepositoryCloneOutput): value is ScmRepositoryCloneOutput {
    return 'success' in value;
}

function mapCloneCommandFailure(result: ScmExecResult, privateOutput = false): ScmRepositoryCloneOutput {
    const errorCode = mapGitErrorCode(result.stderr);
    return errorResponse(
        privateOutput ? 'Authenticated repository clone failed.' : result.stderr || 'Failed to clone repository.',
        errorCode,
        {
            ...(!privateOutput ? { stdout: result.stdout, stderr: result.stderr } : {}),
            ...(errorCode === SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED ? {
                failureCause: { phase: 'scm.repository_auth.git', errorClass: 'Error' as const, errorCode: null, httpStatus: null },
                remediation: { kind: 'auth_required' as const,
                    label: 'Git could not authenticate the clone. Connect a Git account with repository access, or check the selected machine’s Git credential helper or SSH login.' },
            } : {}),
        },
    );
}

export function createGitRepositoryCloneOperation(
    deps?: GitRepositoryCloneOperationDeps,
): GitRepositoryCloneOperation {
    const runCommand = deps?.runCommand ?? runScmCommand;
    const detectRepo = deps?.detectRepo ?? detectGitRepo;
    const readSnapshot = deps?.readSnapshot ?? (async ({ context }) => {
        const response = await getGitSnapshot({ context });
        return response.success ? response.snapshot ?? null : null;
    });

    return Object.freeze({
        async clone({ context, request, signal }) {
            if (request.managedCheckout) {
                const managed = request.managedCheckout;
                const destination = await preflightDestination(request, { allowExistingDirectory: true });
                if (!destination.ok) return destination.response;
                const repositoryRoot = destination.destinationPath;
                if (!isAbsolute(managed.targetPath) || resolve(managed.targetPath) !== managed.targetPath
                    || managed.targetPath === repositoryRoot) return errorResponse(
                    'Managed checkout target is invalid.', SCM_OPERATION_ERROR_CODES.INVALID_PATH);
                const fs = readRepositoryFileSystem();
                const exists = await fs.lstat(repositoryRoot).then(() => true, error => {
                    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false;
                    throw error;
                });
                let cloned: Extract<ScmRepositoryCloneOutput, { success: true }> | undefined;
                if (!exists) {
                    const ordinary = await createGitRepositoryCloneOperation(deps).clone({ context,
                        request: { ...request, managedCheckout: undefined }, signal });
                    if (!ordinary.success) return ordinary;
                    cloned = ordinary;
                }
                const selected = await describeCloneTargets({ request, deps });
                if (!selected.ok) return selected.response;
                const transport = readCurrentBackendRuntimeServices()?.repositoryTransport;
                if (selected.relay && !transport) return errorResponse(
                    'Host-authenticated Git transport is unavailable.', SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE);
                const origin = await runCommand({ bin: 'git', cwd: repositoryRoot, args: ['remote', 'get-url', 'origin'],
                    timeoutMs: GIT_REPOSITORY_CLONE_TIMEOUT_MS, env: buildScmNonInteractiveEnv(), signal });
                if (!origin.success || origin.stdout.trim() !== selected.target.url) return errorResponse(
                    'The managed repository path belongs to a different source.', SCM_OPERATION_ERROR_CODES.INVALID_PATH);
                // Archiving removes a clean checkout and keeps its branch: the Session gets that branch back, even when
                // the branch it started from no longer exists.
                const sessionBranch = await runCommand({ bin: 'git', cwd: repositoryRoot,
                    args: ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/heads/${managed.sessionBranchName}^{commit}`],
                    timeoutMs: GIT_REPOSITORY_CLONE_TIMEOUT_MS, env: buildScmNonInteractiveEnv(), signal });
                const branch = managed.branch.replace(/^refs\/heads\//, '');
                const command = { command: 'git', installableKey: GIT_INSTALLABLE_DEP_ID, cwd: repositoryRoot,
                    args: ['fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--',
                        selected.target.url, `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
                    timeoutMs: GIT_REPOSITORY_CLONE_TIMEOUT_MS, env: buildScmNonInteractiveEnv(), signal };
                if (!sessionBranch.success) {
                    const fetched = selected.relay && transport
                        ? await transport.run({ repositories: [{ url: selected.target.url, ...selected.relay }], command })
                        : await runCommand({ ...command, bin: 'git' });
                    if (!fetched.success) return mapCloneCommandFailure(fetched, Boolean(selected.relay));
                }
                const revision = sessionBranch.success ? sessionBranch : await runCommand({ bin: 'git', cwd: repositoryRoot,
                    args: ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/remotes/origin/${branch}^{commit}`],
                    timeoutMs: GIT_REPOSITORY_CLONE_TIMEOUT_MS, env: buildScmNonInteractiveEnv(), signal });
                if (!revision.success) return errorResponse('Selected branch is unavailable.', SCM_OPERATION_ERROR_CODES.NOT_FOUND);
                const targetExists = await fs.lstat(managed.targetPath).then(() => true, error => {
                    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false;
                    throw error;
                });
                if (targetExists) {
                    const [rootIdentity, targetIdentity] = await Promise.all([
                        inspectGitCheckoutIdentity({ cwd: repositoryRoot }), inspectGitCheckoutIdentity({ cwd: managed.targetPath }),
                    ]);
                    const targetBranch = await runCommand({ bin: 'git', cwd: managed.targetPath,
                        args: ['symbolic-ref', '--quiet', '--short', 'HEAD'], timeoutMs: GIT_REPOSITORY_CLONE_TIMEOUT_MS,
                        env: buildScmNonInteractiveEnv(), signal });
                    if (!rootIdentity || !targetIdentity || targetIdentity.commonDirPath !== rootIdentity.commonDirPath
                        || !targetBranch.success || targetBranch.stdout.trim() !== managed.sessionBranchName) return errorResponse(
                        'Managed checkout target is already occupied.', SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE);
                } else await fs.mkdir(dirname(managed.targetPath), { recursive: true });
                const worktree = await materializeGitWorkspaceCheckoutAtPath({ repoRoot: repositoryRoot,
                    targetPath: managed.targetPath, displayName: managed.sessionBranchName,
                    baseRef: revision.stdout.trim(), branchMode: sessionBranch.success ? 'existing' : 'new' });
                const snapshot = await readSnapshot({ context: { ...context, cwd: worktree.targetPath,
                    detection: { ...context.detection, isRepo: true, rootPath: worktree.targetPath } } });
                return { success: true, destinationPath: worktree.targetPath, cloneProtocol: selected.target.protocol,
                    cloneUrl: selected.target.url, repository: selected.repository,
                    ...(snapshot ? { snapshot } : {}), repositoryReused: !cloned, worktreeReused: worktree.reused };
            }
            try { readRepositoryFileSystem(); } catch {
                return errorResponse('SCM workspace filesystem is unavailable.', SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE);
            }
            const destination = await preflightDestination(request);
            if (!destination.ok) return unpublishedCloneFailure(destination.response);

            const cloneTarget = await describeCloneTargets({
                request,
                deps,
            });
            if (!cloneTarget.ok) return cloneTarget.response;
            const transport = readCurrentBackendRuntimeServices()?.repositoryTransport;
            if (cloneTarget.relay && !transport) return errorResponse(
                'Host-authenticated Git transport is unavailable.', SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE);

            const finalDestination = await preflightDestination(request);
            if (!finalDestination.ok) return unpublishedCloneFailure(finalDestination.response);
            const reservedDestination = await reserveCloneDestination(finalDestination);
            if (!reservedDestination.ok) return unpublishedCloneFailure(reservedDestination.response);

            const runOriginCommand = (cwd: string, args: string[]) => {
                const command = {
                    cwd,
                    args,
                    timeoutMs: GIT_REPOSITORY_CLONE_TIMEOUT_MS,
                    env: buildScmNonInteractiveEnv(), signal,
                };
                return cloneTarget.relay && transport
                    ? transport.run({ repositories: [{ url: cloneTarget.target.url, ...cloneTarget.relay }],
                        command: { ...command, command: 'git', installableKey: GIT_INSTALLABLE_DEP_ID } })
                    : runCommand({ ...command, bin: 'git' });
            };
            const requested = request.initialCheckout;
            const publishStarter = requested && 'revision' in requested;
            let clone;
            try {
                clone = await runOriginCommand(reservedDestination.parentPath,
                    ['clone', ...(publishStarter ? ['--origin', 'origin'] : []), '--', cloneTarget.target.url, reservedDestination.cloneDestinationPath]);
            } catch (error) {
                await reservedDestination.privateTempHandle.close();
                if (cloneTarget.relay) return errorResponse('Authenticated repository clone failed.', SCM_OPERATION_ERROR_CODES.COMMAND_FAILED);
                throw error;
            }
            if (!clone.success) {
                await reservedDestination.privateTempHandle.close();
                await cleanupPrivateCloneDestination({
                    path: reservedDestination.privateTempPath,
                    identity: reservedDestination.privateTempIdentity,
                });
                return mapCloneCommandFailure(clone, Boolean(cloneTarget.relay));
            }

            if (cloneTarget.initialCheckout) {
                let checkout: ScmExecResult;
                let originFetchFailed = false;
                try {
                    const path = reservedDestination.cloneDestinationPath;
                    const initial = { ...cloneTarget.initialCheckout, path, runCommand, signal, timeoutMs: GIT_REPOSITORY_CLONE_TIMEOUT_MS };
                    checkout = await checkoutInitialClone(initial);
                    if (checkout.success && publishStarter) {
                        // This checkout will publish to a new origin. Drop the starter origin
                        // and its tracking before handing the private clone to publication.
                        checkout = await runCommand({
                            bin: 'git', cwd: path, args: ['remote', 'remove', 'origin'],
                            timeoutMs: GIT_REPOSITORY_CLONE_TIMEOUT_MS, env: buildScmNonInteractiveEnv(), signal,
                        });
                    }
                    if (!checkout.success && !getScmCommandIndeterminateErrorCode(checkout) && requested && 'commit' in requested) {
                        signal?.throwIfAborted();
                        const present = await runCommand({ bin: 'git', cwd: path, args: ['cat-file', '-e', `${requested.commit}^{commit}`],
                            timeoutMs: GIT_REPOSITORY_CLONE_TIMEOUT_MS, env: buildScmNonInteractiveEnv(), signal });
                        // A normal clone can omit a reviewed commit that the same origin still serves by object ID.
                        if (!present.success && !getScmCommandIndeterminateErrorCode(present)) {
                            signal?.throwIfAborted();
                            originFetchFailed = true;
                            const acquired = await runOriginCommand(path, ['fetch', '--no-tags', '--no-write-fetch-head',
                                '--no-recurse-submodules', '--', cloneTarget.target.url, requested.commit]);
                            originFetchFailed = !acquired.success;
                            checkout = acquired.success ? await checkoutInitialClone(initial) : acquired;
                        }
                    }
                } catch (error) {
                    await reservedDestination.privateTempHandle.close();
                    await cleanupPrivateCloneDestination({ path: reservedDestination.privateTempPath, identity: reservedDestination.privateTempIdentity });
                    signal?.throwIfAborted();
                    if (originFetchFailed && cloneTarget.relay) {
                        return errorResponse('Authenticated repository clone failed.', SCM_OPERATION_ERROR_CODES.COMMAND_FAILED);
                    }
                    throw error;
                }
                if (!checkout.success) {
                    await reservedDestination.privateTempHandle.close();
                    await cleanupPrivateCloneDestination({
                        path: reservedDestination.privateTempPath,
                        identity: reservedDestination.privateTempIdentity,
                    });
                    return mapCloneCommandFailure(checkout, originFetchFailed && Boolean(cloneTarget.relay));
                }
            }

            const publishResult = await publishPrivateCloneDestination(reservedDestination);
            if (!publishResult.ok) return unconfirmedPublishedClone(publishResult.response, reservedDestination.finalDestinationPath);

            const snapshot = await readClonedSnapshot({
                context,
                destinationPath: reservedDestination.finalDestinationPath,
                destinationIdentity: publishResult.destinationIdentity,
                detectRepo,
                readSnapshot,
            });
            if (isFailureResponse(snapshot)) return unconfirmedPublishedClone(snapshot, reservedDestination.finalDestinationPath);

            return {
                success: true,
                destinationPath: reservedDestination.finalDestinationPath,
                cloneProtocol: cloneTarget.target.protocol,
                cloneUrl: cloneTarget.target.url,
                repository: cloneTarget.repository,
                snapshot,
                ...(!cloneTarget.relay ? { stdout: clone.stdout, stderr: clone.stderr } : {}),
            };
        },
    });
}

export const gitRepositoryClone = createGitRepositoryCloneOperation().clone;
