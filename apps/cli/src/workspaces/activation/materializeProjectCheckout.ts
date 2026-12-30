import { privateProjectCheckoutRefusal } from './privateProjectCheckout';
import { isHostRequesterUnrestrictedOwner, type HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { stat, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ScmRepositoryCloneInputSchema, ScmRepositoryContainedSubdirV1Schema } from '@happier-dev/protocol/scm/repositoryClone';
import { ScmCommitOidSchema } from '@happier-dev/protocol/scm/commitPublication';
import type { ScmBranchCheckoutResponse } from '@happier-dev/protocol/scm/branches';
import { readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { readScmHostingRepositoryIdentity, type ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import type { OpenProjectResultV1, WorkspaceActivationRequestV1 } from '@happier-dev/protocol/projects/openProjectV1';
import type { ProjectSourceRepositorySelectorV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { isScmRequesterAccountWithheld } from '@/scm/accountScope';
import type { ScmBackendRegistry } from '@/scm/registry';
import type { ScmRepositoryCloneAccountSelection } from '@/scm/rpc/repositoryProvisioningDispatch';
import type { WorkspaceSyncHandoffAdapter, PrepareWorkspaceSyncHandoffInput } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { isCanonicalAbsolutePathInsideRoot, resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { resolveDirectoryInCheckout } from './resolveDirectoryInCheckout';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { WorkspaceManifest } from '@happier-dev/protocol/workspaces/manifestSchema';

export type MaterializedProjectCheckout = Readonly<{
  /** Finite facts produced in the captured native checkout process, never a controller readback. */
  cloneSource?: import('@happier-dev/protocol/scm/repositoryClone').ScmRepositoryCloneSourceV1;
  noRepository?: true;
  rootPath: string;
  directory: string;
  created?: boolean;
  worktreeInclude?: Extract<OpenProjectResultV1, { kind: 'opened' }>['worktreeInclude'];
  repositoryIdentity?: ScmHostingRepositoryIdentityV1;
  copyOnceBaseline?: WorkspaceManifest;
  copyOnceExcludedPaths?: readonly string[];
  copyCleanupFailure?: Extract<OpenProjectResultV1, { kind: 'opened' }>['copyCleanupFailure'];
}>;

export type MaterializeProjectCheckoutInput = Readonly<{
  materialization: WorkspaceActivationRequestV1;
  requesterIdentity?: HostRequesterExecutionIdentity;
  sourceDirectory?: string;
  sourceRootPath?: string;
  selector?: ProjectSourceRepositorySelectorV1;
  ref?: string;
  subdir?: string;
  registry?: ScmBackendRegistry;
  cloneAccountSelection?: ScmRepositoryCloneAccountSelection;
  acquireGitHubAppCloneToken?: (selection: NonNullable<Extract<WorkspaceActivationRequestV1, { kind: 'clone' }>['gitHubApp']>, signal: AbortSignal) => Promise<string>;
  /** Captured private member workspace root; never inferred from a destination path. */
  managedRepositoryParentPath?: string;
  signal?: AbortSignal;
  /** Called at the owning materializer's effect boundary, never at draft admission. */
  onEffectsIssued?: () => void;
  /** Existing Sync custody, admitted by the containing Open owner. */
  sync?: Readonly<{
    adapter: WorkspaceSyncHandoffAdapter;
    request: Omit<PrepareWorkspaceSyncHandoffInput, 'action' | 'targetRootPath' | 'signal'>;
    context?: RpcHandlerContext;
  }>;
}>;

const ENCRYPTED_REQUESTER_CLONE_REFUSAL = 'Your Account is encrypted, so your Git account can’t be used on someone else’s computer. Use a computer of your own, or ask its owner to open this repository there.';

function refused(code: string, message = code,
  failure?: Pick<Extract<OpenProjectResultV1, { kind: 'refused' }>, 'retryNotBeforeMs' | 'remediation' | 'failureCause'>): never {
  const { failureCause, retryNotBeforeMs, remediation } = failure ?? {};
  throw new PluginError({ code, message, failureCause,
    ...(retryNotBeforeMs !== undefined || remediation !== undefined
      ? { details: projectNativeJsonValueForTransport({ checkout: { retryNotBeforeMs, remediation } }) } : {}),
  });
}

async function existingDirectory(path: string | undefined): Promise<string> {
  const normalized = path ? resolveCanonicalAbsolutePath(path) : null;
  if (!normalized) return refused('invalid_directory');
  try {
    if (!(await stat(normalized.path)).isDirectory()) return refused('invalid_directory');
    return await realpath(normalized.path);
  } catch {
    return refused('invalid_directory');
  }
}

/** The physical parent when it exists. A missing one stays as chosen: the clone owner creates it when the clone runs. */
async function cloneParentDirectory(path: string): Promise<string> {
  const normalized = resolveCanonicalAbsolutePath(path);
  const missing = normalized && await stat(normalized.path).then(() => false,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
  return normalized && missing ? normalized.path : existingDirectory(path);
}

async function containedDirectory(root: string, directory: string): Promise<string> {
  const physicalDirectory = await existingDirectory(directory);
  if (!isCanonicalAbsolutePathInsideRoot(root, physicalDirectory)) return refused('invalid_directory');
  return physicalDirectory;
}

async function explicitSubdirectory(root: string, subdir: string): Promise<string> {
  const parsed = ScmRepositoryContainedSubdirV1Schema.safeParse(subdir);
  if (!parsed.success) return refused('invalid_directory');
  const requested = resolve(root, parsed.data.replaceAll('\\', '/'));
  // The checkout is there and this folder isn't in it; a path that escapes the checkout stays invalid_directory.
  if (!await stat(requested).then(entry => entry.isDirectory(), () => false)) return refused('repository_subfolder_missing');
  const selected = await containedDirectory(root, requested);
  return resolveDirectoryInCheckout({ sourceDirectory: selected, sourceRootPath: root, checkoutRootPath: root });
}

/** Neutral realization only: SCM owns Git effects and Sync owns copying/links. */
export async function materializeProjectCheckout(input: MaterializeProjectCheckoutInput): Promise<MaterializedProjectCheckout> {
  input.signal?.throwIfAborted();
  // A daemon-side Account/Workspace reference is not permission to realize a
  // member checkout. The containing Open owner uses the selected native child.
  if (input.requesterIdentity && !isHostRequesterUnrestrictedOwner(input.requesterIdentity))
    throw privateProjectCheckoutRefusal();
  const choice = input.materialization;
  if (choice.kind === 'clone') {
    if (choice.initialCheckout && input.ref !== undefined && (!('commit' in choice.initialCheckout) || input.ref !== choice.initialCheckout.commit)) return refused('invalid_materialization');
    const commit = ScmCommitOidSchema.safeParse(input.ref);
    const initialCheckout = choice.initialCheckout ?? (commit.success ? { branch: null, commit: commit.data } : undefined);
    if (!input.selector) return refused('source_unavailable');
    const { runScmRepositoryCloneRoute, managedRepositoryDirectoryName, managedSessionBranchName } = await import('@/scm/rpc/repositoryProvisioningDispatch');
    const parent = await cloneParentDirectory(choice.destinationParentPath);
    input.signal?.throwIfAborted();
    // A folder already at the destination is never taken over, not even a checkout of this same repository: another
    // Open, lane or person may own it (COR4B 11-15: a new deploy adopted another lane's checkout and fetched in it).
    // The person picks another folder name, or opens that folder as it is (a folder Open with attach).
    const destination = join(parent, choice.destinationDirectoryName);
    const managedCheckout = choice.managedSessionCheckout && input.managedRepositoryParentPath
      ? { targetPath: destination, sessionBranchName: managedSessionBranchName(destination),
          branch: choice.initialCheckout && 'branch' in choice.initialCheckout && choice.initialCheckout.branch
            ? choice.initialCheckout.branch : input.ref }
      : undefined;
    if (managedCheckout && !managedCheckout.branch)
      return refused('invalid_materialization');
    if (!managedCheckout && await stat(destination).then(() => true, () => false)) return refused('destination_exists', `${destination} already exists`);
    const cloneParent = managedCheckout ? await cloneParentDirectory(input.managedRepositoryParentPath!) : parent;
    const cloneDirectoryName = managedCheckout
      ? managedRepositoryDirectoryName(input.selector) : choice.destinationDirectoryName;
    const appToken = choice.gitHubApp
      ? await input.acquireGitHubAppCloneToken?.(choice.gitHubApp, input.signal ?? new AbortController().signal)
      : undefined;
    if (choice.gitHubApp && !appToken) return refused('requester_unavailable');
    const clone = await runScmRepositoryCloneRoute({
      request: ScmRepositoryCloneInputSchema.parse({ ...input.selector, destinationParentPath: cloneParent, destinationDirectoryName: cloneDirectoryName,
        ...(initialCheckout ? { initialCheckout } : {}),
        ...(managedCheckout ? { managedCheckout } : {}),
        ...(choice.authentication ? { authentication: choice.authentication } : {}),
        confirmed: true, authorizationToken: 'clone-repository' }),
      workingDirectory: cloneParent, registry: input.registry, signal: input.signal, accountSelection: input.cloneAccountSelection,
      ...(appToken ? { gitHubAppCloneToken: appToken } : {}),
      ...(managedCheckout ? { managedCheckoutAuthorizedRoot: input.managedRepositoryParentPath } : {}),
    }).catch(error => { input.onEffectsIssued?.(); throw error; });
    if (!clone.success) {
      if (clone.destinationPath || !clone.outcome || clone.outcome.kind === 'outcome_unknown' || clone.outcome.kind === 'effect_applied_with_warning') input.onEffectsIssued?.();
      const failureCause = clone.failureCause ?? (clone.errorCode ? {
        phase: 'projects.open', errorClass: 'Error' as const, errorCode: clone.errorCode, httpStatus: null,
      } : undefined);
      return refused(clone.errorCode ?? 'checkout_failed', clone.error,
        { failureCause,
          // Connecting an account doesn't help somebody whose account can't be read on this computer.
          ...(clone.errorCode === 'REMOTE_AUTH_REQUIRED' && isScmRequesterAccountWithheld()
            ? { remediation: { kind: 'auth_required' as const, label: ENCRYPTED_REQUESTER_CLONE_REFUSAL } }
            : clone.remediation ? { remediation: clone.remediation } : {}),
          ...(clone.errorCode === 'REMOTE_RATE_LIMITED' ? { retryNotBeforeMs: clone.retryNotBeforeMs } : {}) });
    }
    input.onEffectsIssued?.();
    if (managedCheckout && (clone.destinationPath !== destination
      || clone.repositoryReused === undefined || clone.worktreeReused === undefined)) {
      return refused('FEATURE_UNSUPPORTED', 'The selected Git backend cannot create managed Session checkouts.');
    }
    const rootPath = await existingDirectory(clone.destinationPath);
    if (input.ref && !initialCheckout) {
      input.onEffectsIssued?.();
      const { runScmRoute, notRepositoryResponse } = await import('@/scm/rpc/dispatch');
      const checkout = await runScmRoute({
        request: { cwd: rootPath, name: input.ref, strategy: 'bring_changes' as const },
        workingDirectory: rootPath, registry: input.registry, signal: input.signal,
        onNonRepository: () => notRepositoryResponse<ScmBranchCheckoutResponse>(),
        runWithBackend: ({ context, selection }) => selection.backend.workspaceIntegration?.checkoutRef
          ? selection.backend.workspaceIntegration.checkoutRef({ context, ref: input.ref!,
            ...(input.signal ? { signal: input.signal } : {}) })
          : selection.backend.branchCheckout({
            context, request: { cwd: rootPath, name: input.ref!, strategy: 'bring_changes' },
          }),
      });
      if (!checkout.success) {
        const code = checkout.errorCode ?? 'ref_unavailable';
        // Only the SCM owner's terminal result establishes a known refusal.
        if (!('outcome' in checkout) || checkout.outcome?.kind !== 'failed') return refused(code, checkout.error);
        const failure = Object.assign(new Error(checkout.error ?? code), { code });
        throw new PluginError({ code, message: failure.message,
          failureCause: readActionFailureCauseV1({ phase: 'project_open.checkout_ref', errorClass: 'Error', errorCode: code, httpStatus: null }) });
      }
    }
    const directory = input.subdir ? await explicitSubdirectory(rootPath, input.subdir) : rootPath;
    const repositoryIdentity = readScmHostingRepositoryIdentity(
      { ...clone.repository.provider, nameWithOwner: clone.repository.nameWithOwner });
    return { rootPath, directory: await containedDirectory(rootPath, directory), created: true,
      ...(repositoryIdentity ? { repositoryIdentity } : {}) };
  }

  if (choice.kind === 'sync') {
    if (!input.sync) return refused('workspace_sync_unavailable');
    const request: PrepareWorkspaceSyncHandoffInput = {
      ...input.sync.request, action: choice.workspaceAction, targetRootPath: choice.targetPath, signal: input.signal,
      onEffectsIssued: input.onEffectsIssued,
    };
    const { materializeWorkspaceSyncForOpen } = await import('@/workspaces/sync/workspaceSyncHandoffAdapter');
    const copyFacts = await materializeWorkspaceSyncForOpen(input.sync.adapter, request, input.sync.context);
    const rootPath = await existingDirectory(choice.targetPath);
    const sourceDirectory = input.sourceDirectory ?? request.sourceRootPath;
    // Managed Project Copy once starts from the accepted source root. Its
    // pathname is meaningful in the guest only; resolve any subdir on the copy.
    const mapped = request.managedCopySource ? rootPath
      : await resolveDirectoryInCheckout({ sourceDirectory, sourceRootPath: request.sourceRootPath, checkoutRootPath: rootPath });
    return { rootPath, directory: await containedDirectory(rootPath, input.subdir ? await explicitSubdirectory(rootPath, input.subdir) : mapped),
      ...copyFacts };
  }

  const sourceRoot = await existingDirectory(input.sourceRootPath ?? input.sourceDirectory);
  const sourceDirectory = await containedDirectory(sourceRoot, input.sourceDirectory ?? sourceRoot);
  if (choice.kind === 'attach') {
    const directory = input.subdir ? await explicitSubdirectory(sourceRoot, input.subdir) : sourceDirectory;
    return { rootPath: sourceRoot, directory: await containedDirectory(sourceRoot, directory), created: false };
  }

  const { realizeWorkspaceCheckoutWithScmWorkspaceSource } = await import('@/scm/workspace/workspaceCheckoutOperations');
  input.signal?.throwIfAborted();
  const checkout = await realizeWorkspaceCheckoutWithScmWorkspaceSource({
    sourcePath: sourceDirectory, targetPath: choice.targetPath, registry: input.registry,
    checkoutCreation: { ...choice.checkout, baseRef: input.ref ?? choice.checkout.baseRef, branchMode: choice.checkout.branchMode ?? 'new' },
  }).catch(error => {
    // The SCM materializer emits ref_unavailable only during its no-effect
    // admission. Every other exception remains conservatively uncertain.
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ref_unavailable') input.onEffectsIssued?.();
    throw error;
  });
  if (!checkout) return refused('checkout_unavailable');
  input.onEffectsIssued?.();
  const rootPath = await existingDirectory(checkout.realization.targetPath);
  const mapped = await resolveDirectoryInCheckout({
    sourceDirectory, sourceRootPath: checkout.sourceRootPath, checkoutRootPath: rootPath,
  });
  return {
    rootPath, directory: await containedDirectory(rootPath, input.subdir ? await explicitSubdirectory(rootPath, input.subdir) : mapped),
    created: checkout.realization.created,
    ...(checkout.realization.worktreeInclude ? { worktreeInclude: checkout.realization.worktreeInclude } : {}),
  };
}
