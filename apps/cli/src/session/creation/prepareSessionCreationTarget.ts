import { createHash, randomUUID } from 'node:crypto';

import { readActionFailureCauseV1, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { DevcontainerChildProjectionV1Schema, readDevcontainerWorkspaceFolderV1 } from '@happier-dev/protocol/machines/managed/devcontainerV1';
import type { MachineMetadataFieldReadV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import type { ScmBackendRegistry } from '@/scm/registry';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import { SessionCreationTargetPreparationRequestV1Schema, SessionCreationTargetPreparationResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import type { ScmWorktreeCreateResponse, SessionCreationTargetPreparationRequestV1, SessionCreationTargetPreparationResultV1 } from '@happier-dev/protocol';

import { realizeWorkspaceCheckoutWithScmWorkspaceSource } from '@/scm/workspace';
import { ensureSessionDirectory } from '@/daemon/startup/ensureSessionDirectory';
import { createManagedSessionDirectories, predictManagedSessionCreationDirectory } from './managedSessionDirectories';
import { resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { DirectoryInCheckoutError, resolveDirectoryInCheckout } from '@/workspaces/activation/resolveDirectoryInCheckout';
import { recordDirectoryPreflightRefusal, type DirectoryPreflightRefusal } from './directoryPreflightDiagnostic';

type SessionCheckoutCreationResult = ScmWorktreeCreateResponse & Readonly<{
  created?: boolean;
}>;

type CreateSessionCheckout = (input: Readonly<{
  sourceDirectory: string;
  displayName: string;
  baseRef: string | null;
  branchMode: 'new' | 'existing';
  namedStartKey?: string;
  signal?: AbortSignal;
}>) => Promise<SessionCheckoutCreationResult>;

async function createSessionCheckoutWithScm(input: Parameters<CreateSessionCheckout>[0], registry?: ScmBackendRegistry): Promise<SessionCheckoutCreationResult> {
  const resolved = await realizeWorkspaceCheckoutWithScmWorkspaceSource({
    sourcePath: input.sourceDirectory, registry,
    checkoutCreation: {
      kind: 'git_worktree',
      displayName: input.displayName,
      baseRef: input.baseRef,
      branchMode: input.branchMode,
      namedStartKey: input.namedStartKey,
    },
  });
  const result = resolved
    ? {
        success: true as const,
        worktreePath: resolved.realization.targetPath,
        branchName: resolved.realization.branchName,
        sourceRootPath: resolved.sourceRootPath,
        created: resolved.realization.created,
        reused: !resolved.realization.created,
        ...(resolved.realization.worktreeInclude ? { worktreeInclude: resolved.realization.worktreeInclude } : {}),
      }
    : {
        success: false as const,
        errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
      };
  return result;
}

function isCheckoutUnavailable(errorCode: string | undefined): boolean {
  return errorCode === SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY
    || errorCode === SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED
    || errorCode === SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE;
}

/**
 * Target-daemon owner for the immutable execution directory. Callers never
 * interpret another machine's home directory or synthesize worktree paths.
 */
export async function prepareSessionCreationTarget(input: Readonly<{
  request: SessionCreationTargetPreparationRequestV1;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Target-daemon configuration boundary; absent uses the active server namespace. */
  activeServerDir?: string;
  /** Already admitted requester placement; predicting a path does not materialize it. */
  managedWorkspaceRoot?: string;
  /** Snapshot of the enrolled Machine receiving the preparation. */
  readMachineMetadataSnapshot?: () => MachineMetadataFieldReadV1;
  signal?: AbortSignal;
  /** Test seam; production always delegates through the canonical SCM owner. */
  createCheckout?: CreateSessionCheckout;
  /** Native worker consumes its already admitted SCM projection. */
  scmRegistry?: ScmBackendRegistry;
  /** Native workers return this observation through their existing private reply. */
  onDirectoryPreflightRefused?: (diagnostic: DirectoryPreflightRefusal) => void;
}>): Promise<SessionCreationTargetPreparationResultV1> {
  const request = SessionCreationTargetPreparationRequestV1Schema.parse(input.request);
  let preparedDirectoryIntent = request.directory;
  let devcontainerWorkspaceUnavailable = false;
  if (preparedDirectoryIntent.kind === 'devcontainerWorkspace') {
    // A requester's private workspace takes precedence over the container owner's folder.
    const snapshot = input.managedWorkspaceRoot ? undefined : input.readMachineMetadataSnapshot?.();
    const child = snapshot?.status === 'ready'
      ? DevcontainerChildProjectionV1Schema.safeParse(snapshot.metadata.devcontainerChild)
      : undefined;
    const workspaceFolder = readDevcontainerWorkspaceFolderV1(child?.data);
    if (workspaceFolder) {
      preparedDirectoryIntent = { kind: 'path', path: workspaceFolder };
    } else {
      preparedDirectoryIntent = { kind: 'managed' };
      devcontainerWorkspaceUnavailable = !input.managedWorkspaceRoot;
    }
  }
  const invalidDirectory = (branch: DirectoryPreflightRefusal['branch'], directory?: string) => {
    try {
      (input.onDirectoryPreflightRefused ?? recordDirectoryPreflightRefusal)({
        branch, directoryKind: preparedDirectoryIntent.kind,
        ...(preparedDirectoryIntent.kind === 'path' ? { requestedDirectory: preparedDirectoryIntent.path } : {}),
        ...(directory ? { directory } : {}),
        ...(process.geteuid ? { effectiveUid: process.geteuid() } : {}),
      });
    } catch { /* File diagnostics never replace the original refusal. */ }
    return { ok: false as const, code: 'invalid_directory' as const };
  };
  if (preparedDirectoryIntent.kind === 'managed') {
    if (!request.sessionCreationTag) return invalidDirectory('managed_tag');
    const target = input.managedWorkspaceRoot
      ? predictManagedSessionCreationDirectory({ root: input.managedWorkspaceRoot,
        sessionCreationTag: request.sessionCreationTag, platform: input.platform })
      : createManagedSessionDirectories({ activeServerDir: input.activeServerDir, platform: input.platform }).prepareForCreation({
        sessionCreationTag: request.sessionCreationTag,
      });
    return SessionCreationTargetPreparationResultV1Schema.parse({
      ok: true, directory: target.directory, directoryKind: 'managed', directoryCreationRequired: false, checkout: null,
      ...(devcontainerWorkspaceUnavailable ? { devcontainerWorkspaceUnavailable: true } : {}),
    });
  }
  const canonicalSource = resolveCanonicalAbsolutePath(preparedDirectoryIntent.path, {
    env: input.env,
    platform: input.platform,
  });
  if (!canonicalSource) {
    return invalidDirectory('canonical_path');
  }

  const prepareFolderItself = async () => {
    input.signal?.throwIfAborted();
    const directoryReadiness = await ensureSessionDirectory({
      directory: canonicalSource.path,
      approvedNewDirectoryCreation: false,
    });
    input.signal?.throwIfAborted();
    if (!directoryReadiness.ok && directoryReadiness.response.type === 'error') {
      const refusal = invalidDirectory('directory_readiness', canonicalSource.path);
      const launchError = directoryReadiness.response.errorDetail;
      return launchError?.kind === 'launch_error' ? { ...refusal, launchError } : refusal;
    }
    return SessionCreationTargetPreparationResultV1Schema.parse({
      ok: true,
      directory: canonicalSource.path,
      directoryKind: 'path',
      directoryCreationRequired: !directoryReadiness.ok,
      checkout: null,
    });
  };
  const draft = request.checkoutCreationDraft;
  if (!draft) return await prepareFolderItself();
  const folderItself = draft.automatic && !draft.required ? await prepareFolderItself() : undefined;
  if (folderItself && (!folderItself.ok || folderItself.directoryCreationRequired)) return folderItself;

  input.signal?.throwIfAborted();
  const startsNewWorktree = draft.branchMode !== 'existing';
  const startKey = startsNewWorktree
    ? createHash('sha256').update(request.sessionCreationTag ?? randomUUID()).digest('hex')
    : undefined;
  let checkoutResult: SessionCheckoutCreationResult;
  try {
    const createCheckout = input.createCheckout ?? (request => createSessionCheckoutWithScm(request, input.scmRegistry));
    checkoutResult = await createCheckout({
      sourceDirectory: canonicalSource.path,
      displayName: draft.automatic && startKey ? `${draft.displayName}-${startKey.slice(0, 8)}` : draft.displayName,
      ...(!draft.automatic && startKey ? { namedStartKey: startKey } : {}),
      baseRef: draft.baseRef ?? null,
      branchMode: draft.branchMode ?? 'new',
      signal: input.signal,
    });
  } catch (error) {
    input.signal?.throwIfAborted();
    // Refused before anything was made: a repository without a commit has nothing a worktree could start from.
    const refUnavailable = error instanceof Error && 'code' in error && error.code === 'ref_unavailable';
    if (folderItself && refUnavailable) return folderItself;
    if (error instanceof Error && 'errorCode' in error && error.errorCode === SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE) {
      throw createRpcCallError({ error: 'checkout_failed', errorCode: 'checkout_failed',
        effectAttempted: 'effectAttempted' in error ? error.effectAttempted : undefined,
        failureCause: readActionFailureCauseV1({ phase: 'session.target_preparation',
          errorClass: 'Error', errorCode: error.errorCode, httpStatus: null }) });
    }
    throw createRpcCallError({ error: 'checkout_failed', errorCode: 'checkout_failed',
      failureCause: projectActionFailureCauseV1(error, 'session.target_preparation', { allowUnknownErrorCode: refUnavailable }) });
  }
  if (!checkoutResult.success) {
    if (folderItself && isCheckoutUnavailable(checkoutResult.errorCode)) return folderItself;
    const code = isCheckoutUnavailable(checkoutResult.errorCode) ? 'checkout_unavailable' : 'checkout_failed';
    throw createRpcCallError({ error: code, errorCode: code,
      failureCause: readActionFailureCauseV1({ phase: 'session.target_preparation', errorClass: 'UnknownThrownValue', errorCode: checkoutResult.errorCode, httpStatus: null }) });
  }

  const canonicalFinal = resolveCanonicalAbsolutePath(checkoutResult.worktreePath, {
    env: input.env,
    platform: input.platform,
  });
  if (!canonicalFinal) {
    return { ok: false, code: 'checkout_failed' };
  }
  let directory: string;
  try {
    directory = await resolveDirectoryInCheckout({
      sourceDirectory: canonicalSource.path,
      sourceRootPath: checkoutResult.sourceRootPath,
      checkoutRootPath: canonicalFinal.path,
      env: input.env,
      platform: input.platform,
    });
  } catch (error) {
    if (error instanceof DirectoryInCheckoutError) return invalidDirectory('checkout_directory', canonicalFinal.path);
    throw error;
  }
  return SessionCreationTargetPreparationResultV1Schema.parse({
    ok: true,
    directoryKind: 'path',
    directory,
    // SCM owns worktree materialization. A worktree request never delegates a
    // raw directory mkdir to the Session-spawn authorization path.
    directoryCreationRequired: false,
    checkout: {
      kind: 'git_worktree',
      finalDirectory: canonicalFinal.path,
      baseRef: draft.baseRef ?? null,
      branchMode: draft.branchMode ?? 'new',
      branchName: checkoutResult.branchName,
      ...(checkoutResult.worktreeInclude ? { worktreeInclude: checkoutResult.worktreeInclude } : {}),
      ...(typeof checkoutResult.created === 'boolean'
        ? { created: checkoutResult.created }
        : {}),
    },
  });
}
