import * as z from 'zod/mini';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { realpathSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readlink, rm } from 'fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from 'path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import type { ZodMiniType as ZodType } from 'zod/mini';

import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1 } from '@happier-dev/protocol/plugins/openableContent';
import type { WorkspaceStatFileRequestV1, WorkspaceStatFileRequestV2, WorkspaceStatFileResponse } from '@happier-dev/protocol/rpc';

import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { logger } from '@/ui/logger';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import {
  FilesystemCreateDirectoryInputSchema,
  FilesystemRenameInputSchema,
  FilesystemDeleteInputSchema,
  FilesystemLocalCopyInputSchema,
  type FilesystemMutationActionId,
  type FilesystemCreateDirectoryInput,
  type FilesystemRenameInput,
  type FilesystemDeleteInput,
  type FilesystemLocalCopyInput,
  type FilesystemMutationOutput,
  type FilesystemCopyOutput,
} from '@happier-dev/protocol/actions/filesystemActionFamily';

import { validatePath } from '../pathSecurity';
import { filesystemPathComparisonKey, type FilesystemAccessPolicy } from './accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath, authorizeFilesystemPathWithinRoot } from './accessPolicy/filesystemPathAuthorization';
import { assertFilesystemEffectCurrent } from './accessPolicy/filesystemEffectAdmission';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { installWorkspaceTree, replaceWorkspaceEntry } from '@/workspaces/source/copyWorkspaceTree';

type StatFileRequest = WorkspaceStatFileRequestV1 | WorkspaceStatFileRequestV2;

export type FilesystemMutationDeps = Readonly<{
  workingDirectory: string;
  accessPolicy: FilesystemAccessPolicy;
  getAdditionalAllowedReadDirs: () => ReadonlyArray<string>;
  getAdditionalAllowedWriteDirs: () => ReadonlyArray<string>;
}>;

export type FilesystemMutationExecutionDeps = FilesystemMutationDeps & Readonly<{
  /** Host-derived only for historical unrooted incumbent RPC aliases; never wire input. */
  incumbentPolicyScope?: true;
  signal?: AbortSignal;
  /** Existing canonical operation identity when this effect is runner-owned. */
  operationId?: string;
  /** Current admitted host invocation; private, never a mutation input field. */
  assertCurrentAuthority?: () => Promise<void>;
}>;

function resolveRealPathBestEffort(path: string): string {
  const resolved = resolvePath(path);
  // This Machine's links say nothing about a target; the target source confines its own paths.
  if (currentWorkspaceSource().kind !== 'local') return resolved;
  try {
    return realpathSync(resolved);
  } catch {
    try {
      const parent = realpathSync(dirname(resolved));
      return resolvePath(parent, basename(resolved));
    } catch {
      return resolved;
    }
  }
}

function pathIdentity(path: string): string {
  return filesystemPathComparisonKey(resolveRealPathBestEffort(path));
}

export function isFilesystemMutationRootPath(resolvedPath: string, rootPath: string | undefined, deps: FilesystemMutationDeps): boolean {
  const roots = [deps.workingDirectory, ...(rootPath ? [rootPath] : []),
    ...(deps.accessPolicy.kind === 'restrictedRoots' ? deps.accessPolicy.roots : [])];
  const target = pathIdentity(resolvedPath);
  return roots.some((root) => {
    const suffix = relative(target, pathIdentity(root));
    return suffix === '' || (suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix));
  });
}

function isRootPath(resolvedPath: string, rootPath: string | undefined, deps: FilesystemMutationExecutionDeps): boolean {
  if (!deps.incumbentPolicyScope) return isFilesystemMutationRootPath(resolvedPath, rootPath, deps);
  const policyRoots = deps.accessPolicy.kind === 'restrictedRoots' && deps.accessPolicy.roots.length > 0
    ? deps.accessPolicy.roots : [deps.workingDirectory];
  const target = pathIdentity(resolvedPath);
  return policyRoots.some((root) => target === pathIdentity(root));
}

function pathsOverlap(source: string, destination: string): boolean {
  const contains = (parent: string, child: string) => {
    const suffix = relative(parent, child);
    return suffix === '' || (suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix));
  };
  return contains(source, destination) || contains(destination, source);
}

type FilesystemLocalMutationInput = Readonly<{ rootPath?: string }> & (
  Omit<FilesystemCreateDirectoryInput, 'rootPath'>
  | Omit<FilesystemRenameInput, 'rootPath'>
  | Omit<FilesystemDeleteInput, 'rootPath'>
  | Omit<FilesystemLocalCopyInput, 'rootPath'>
);

export function filesystemMutationSchema(
  actionId: FilesystemMutationActionId,
  incumbentPolicyScope = false,
): ZodType<FilesystemLocalMutationInput> {
  switch (actionId) {
    case 'daemon.filesystem.createDirectory': return incumbentPolicyScope ? lazyZodSchema(() => z.omit(FilesystemCreateDirectoryInputSchema, { rootPath: true })) : FilesystemCreateDirectoryInputSchema;
    case 'daemon.filesystem.rename': return incumbentPolicyScope ? lazyZodSchema(() => z.omit(FilesystemRenameInputSchema, { rootPath: true })) : FilesystemRenameInputSchema;
    case 'daemon.filesystem.delete': return incumbentPolicyScope ? lazyZodSchema(() => z.omit(FilesystemDeleteInputSchema, { rootPath: true })) : FilesystemDeleteInputSchema;
    case 'daemon.filesystem.copy': return FilesystemLocalCopyInputSchema;
  }
}

export function filesystemMutationFailure(error: string, errorCode: string): FilesystemMutationOutput {
  return { success: false, error, errorCode };
}

export function authorizeFilesystemMutationPath(path: string, rootPath: string, mode: 'read' | 'write', deps: FilesystemMutationDeps) {
  return authorizeMutationPath(path, rootPath, mode, deps);
}

function authorizeMutationPath(path: string, rootPath: string | undefined, mode: 'read' | 'write', deps: FilesystemMutationExecutionDeps) {
  const allowances = mode === 'read' ? deps.getAdditionalAllowedReadDirs() : deps.getAdditionalAllowedWriteDirs();
  if (deps.incumbentPolicyScope) {
    return authorizeFilesystemPath({
      targetPath: path, defaultDirectory: deps.workingDirectory, accessPolicy: deps.accessPolicy,
      additionalAllowedDirs: allowances,
    });
  }
  return authorizeFilesystemPathWithinRoot({
    targetPath: path, rootPath: rootPath ?? '', defaultDirectory: deps.workingDirectory,
    accessPolicy: deps.accessPolicy, additionalAllowedDirs: allowances,
  });
}

/** The refusal for the first entry of private material that may not stand at `path`, links by their target. */
export async function refuseFilesystemMaterial(
  material: string, path: string, rootPath: string, mode: 'read' | 'write', deps: FilesystemMutationDeps,
): Promise<Extract<ReturnType<typeof authorizeFilesystemMutationPath>, { valid: false }> | null> {
  const admitted = authorizeFilesystemMutationPath(path, rootPath, mode, deps);
  if (!admitted.valid) return admitted;
  const stats = await lstat(material);
  if (stats.isSymbolicLink()) {
    // A symlink's tilde is literal. Resolve it before the canonical user-path
    // helper so it cannot be mistaken for home expansion at this boundary.
    const target = authorizeFilesystemMutationPath(resolvePath(dirname(path), await readlink(material)), rootPath, mode, deps);
    return target.valid ? null : target;
  }
  if (!stats.isDirectory()) return null;
  for (const name of await readdir(material)) {
    const refused = await refuseFilesystemMaterial(join(material, name), join(path, name), rootPath, mode, deps);
    if (refused) return refused;
  }
  return null;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await currentWorkspaceSource().lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** The local filesystem effect owner shared by captured Actions and incumbent RPC adapters. */
export async function executeFilesystemMutationAction(
  params: FilesystemMutationExecutionDeps & Readonly<{ actionId: FilesystemMutationActionId; input: unknown }>,
): Promise<FilesystemMutationOutput | FilesystemCopyOutput> {
  const { actionId } = params;
  const parsed = filesystemMutationSchema(actionId, params.incumbentPolicyScope).safeParse(params.input);
  if (!parsed.success) return filesystemMutationFailure('Invalid filesystem mutation input', 'invalid_input');
  const input = parsed.data;
  const rootPath = 'rootPath' in input ? input.rootPath : undefined;
  const source = currentWorkspaceSource();
  try {
    params.signal?.throwIfAborted();
    await params.assertCurrentAuthority?.();
    params.signal?.throwIfAborted();
    if ('path' in input) {
      const path = authorizeMutationPath(input.path, rootPath, 'write', params);
      if (!path.valid) return filesystemMutationFailure(path.error, path.errorCode);
      if (actionId === 'daemon.filesystem.createDirectory') {
        await params.assertCurrentAuthority?.();
        await source.mkdir(path.resolvedPath, { recursive: true });
        return { success: true };
      }
      if (isRootPath(path.resolvedPath, rootPath, params)) return filesystemMutationFailure('Cannot delete the working directory root', 'root_refused');
      if (!await pathExists(path.resolvedPath)) return { success: true };
      const stats = await source.lstat(path.resolvedPath);
      if (stats.isDirectory() && (!('recursive' in input) || !input.recursive)) {
        return filesystemMutationFailure('Refusing to delete a directory without recursive=true', 'recursive_required');
      }
      await params.assertCurrentAuthority?.();
      await source.rm(path.resolvedPath, { recursive: true, force: true });
      return { success: true };
    }

    const from = authorizeMutationPath(input.from, rootPath, actionId === 'daemon.filesystem.copy' ? 'read' : 'write', params);
    const to = authorizeMutationPath(input.to, rootPath, 'write', params);
    if (!from.valid) return filesystemMutationFailure(from.error, from.errorCode);
    if (!to.valid) return filesystemMutationFailure(to.error, to.errorCode);
    if (isRootPath(from.resolvedPath, rootPath, params) || isRootPath(to.resolvedPath, rootPath, params)) {
      return filesystemMutationFailure('Cannot mutate the working directory root', 'root_refused');
    }
    const fromIdentity = pathIdentity(from.resolvedPath);
    const toIdentity = pathIdentity(to.resolvedPath);
    const overlap = pathsOverlap(fromIdentity, toIdentity);
    const fromName = basename(from.resolvedPath);
    const toName = basename(to.resolvedPath);
    const foldedName = fromName.toLowerCase();
    const caseOnlyRename = actionId === 'daemon.filesystem.rename'
      && dirname(from.resolvedPath) === dirname(to.resolvedPath)
      && fromName !== toName && foldedName === toName.toLowerCase();
    if (overlap && !(caseOnlyRename && fromIdentity === toIdentity)) {
      return filesystemMutationFailure('Source and destination paths overlap', 'paths_overlap');
    }
    // Establish source existence before any destructive overwrite of the destination.
    const sourceEntry = await source.lstat(from.resolvedPath);
    const destinationEntry = await source.lstat(to.resolvedPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    // Two case spellings can resolve to one directory entry. Hard links share
    // the same inode too, so require a single matching entry in the parent.
    const sameEntry = caseOnlyRename && destinationEntry !== null
      && sourceEntry.dev === destinationEntry.dev && sourceEntry.ino === destinationEntry.ino
      && (await source.readdir(dirname(from.resolvedPath))).filter(entry => entry.name.toLowerCase() === foldedName).length === 1;
    if (destinationEntry && !sameEntry) {
      if (overlap) return filesystemMutationFailure('Source and destination paths overlap', 'paths_overlap');
      if (!input.overwrite) return filesystemMutationFailure('Destination already exists', 'destination_exists');
    }
    if (actionId === 'daemon.filesystem.copy') {
      const recursive = 'recursive' in input && input.recursive;
      if (sourceEntry.isDirectory() && !recursive) return filesystemMutationFailure('Refusing to copy a directory without recursive=true', 'recursive_required');
      // The capture/restore custody below is this Machine's confined disk owner;
      // a target copies inside itself through the port with the same install/restore outcome.
      if (source.kind !== 'local') {
        const installed = await installWorkspaceTree({ from: { source, path: from.resolvedPath }, to: { source, path: to.resolvedPath },
          overwrite: input.overwrite, signal: params.signal, assertCurrentAuthority: params.assertCurrentAuthority });
        return installed.status === 'installed' ? { success: true }
          : filesystemMutationFailure('Copy failed and the previous destination was restored', 'filesystem_copy_restored');
      }
      if (!rootPath) return filesystemMutationFailure('The filesystem root is required', 'invalid_input');
      // Resolve after this owner is initialized: the shared destination port
      // consumes these canonical admission helpers, not a second effect path.
      const [{ observeWorkspaceSyncEntryAtRoot }, { captureWorkspaceSyncEntryAtRoot },
        { createPreparedFilesystemEntryCopyDestination }] = await Promise.all([
        import('@/workspaces/sync/workspaceSyncFileRead'),
        import('@/workspaces/sync/workspaceSyncConflicts'),
        import('@/machines/transfer/preparedFilesystemEntryCopyDestination'),
      ]);
      const assertCurrentAuthority = async () => {
        params.signal?.throwIfAborted();
        await params.assertCurrentAuthority?.();
        params.signal?.throwIfAborted();
        const currentSource = authorizeMutationPath(from.resolvedPath, rootPath, 'read', params);
        const currentDestination = authorizeMutationPath(to.resolvedPath, rootPath, 'write', params);
        const denied = !currentSource.valid ? currentSource : !currentDestination.valid ? currentDestination : null;
        if (denied) throw Object.assign(new Error(denied.error), { code: denied.errorCode });
      };
      const custody = await mkdtemp(join(tmpdir(), 'filesystem-copy-'));
      const operationId = params.operationId ?? basename(custody);
      let retainCustody = false;
      try {
        const captureDirectory = join(custody, 'capture');
        const recoveryDirectory = join(custody, 'recovery');
        await Promise.all([mkdir(captureDirectory), mkdir(recoveryDirectory)]);
        const expectation = await observeWorkspaceSyncEntryAtRoot({ rootPath, relativePath: relative(rootPath, from.resolvedPath), assertCurrentAuthority });
        const captured = await captureWorkspaceSyncEntryAtRoot({ rootPath,
          relativePath: relative(rootPath, from.resolvedPath), expected: expectation,
          captureDirectory, operationId, assertCurrentAuthority });
        const refused = captured.materialPath === null ? null
          : await refuseFilesystemMaterial(captured.materialPath, from.resolvedPath, rootPath, 'read', params);
        if (refused) throw Object.assign(new Error(refused.error), { code: refused.errorCode });
        const outcome = await createPreparedFilesystemEntryCopyDestination(params)({ operationId, rootPath,
          path: to.resolvedPath, overwrite: input.overwrite, recursive, expectation: captured.expectation,
          stagingDirectory: join(custody, 'stage'), recoveryDirectory, assertCurrentAuthority, signal: params.signal,
          materialPath: captured.materialPath,
        });
        if (outcome.status === 'recovery_needed') {
          retainCustody = true;
          return { success: false, status: 'unknown', errorCode: 'indeterminate',
            error: `Copy outcome is unknown; private recovery custody is retained at ${custody}` };
        }
        return outcome.status === 'installed' ? { success: true }
          : filesystemMutationFailure('Copy failed and the previous destination was restored', 'filesystem_copy_restored');
      } finally {
        if (!retainCustody) await rm(custody, { recursive: true, force: true });
      }
    }
    await params.assertCurrentAuthority?.();
    await source.mkdir(dirname(to.resolvedPath), { recursive: true });
    await params.assertCurrentAuthority?.();
    // The system replaces a file by a file in one step, on Windows too, but not where a folder is involved.
    if (destinationEntry && !sameEntry && (sourceEntry.isDirectory() || destinationEntry.isDirectory())) {
      const outcome = await replaceWorkspaceEntry(source, from.resolvedPath, to.resolvedPath);
      if (outcome.status === 'restored') throw outcome.error;
    } else await source.rename(from.resolvedPath, to.resolvedPath);
    return { success: true };
  } catch (error) {
    if (params.signal?.aborted) return filesystemMutationFailure('Filesystem mutation cancelled before commit', 'cancelled');
    if (error instanceof Error && 'code' in error && (error.code === 'filesystem_action_owner_unavailable'
      || error.code === 'filesystem_identity_custody_unavailable' || error.code === 'access_denied')) {
      return filesystemMutationFailure(error.message, error.code);
    }
    return filesystemMutationFailure(error instanceof Error ? error.message : 'Filesystem mutation failed', 'filesystem_error');
  }
}

/** Hash the bytes read from one open file within the opt-in revision limit. */
async function hashFileWithinContentHashLimit(
  path: string,
  observedSizeBytes: number,
  assertCurrentAuthority: () => Promise<void>,
): Promise<Readonly<{ sizeBytes: number; contentHash: string }> | null> {
  await assertCurrentAuthority();
  const handle = await currentWorkspaceSource().open(path);
  try {
    const limit = HARD_OPENABLE_CONTENT_MAX_BYTES_V1 + 1;
    const hash = createHash('sha256');
    // Include a growth byte so an unchanged file keeps one body read and one EOF check.
    let bytes = Buffer.alloc(observedSizeBytes + 1);
    let sizeBytes = 0;
    for (;;) {
      await assertCurrentAuthority();
      const { bytesRead } = await handle.read(bytes, 0, Math.min(bytes.byteLength, limit - sizeBytes), sizeBytes);
      if (bytesRead === 0) return { sizeBytes, contentHash: hash.digest('hex') };
      sizeBytes += bytesRead;
      if (sizeBytes === limit) return null;
      hash.update(bytes.subarray(0, bytesRead));
      if (sizeBytes > observedSizeBytes && bytes.byteLength < limit - sizeBytes) {
        bytes = Buffer.alloc(limit - sizeBytes);
      }
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export function registerFilesystemStatFileHandler(
  rpcHandlerManager: RpcHandlerRegistrar,
  deps: FilesystemMutationDeps,
): void {
  rpcHandlerManager.registerHandler<StatFileRequest, WorkspaceStatFileResponse>(RPC_METHODS.STAT_FILE, async (data, context) => {
    const managed = data && typeof data === 'object' && 'workspace' in data;
    const file = managed ? data.file : data;
    const rootPath = managed ? data.workspace.rootPath : data?.rootPath;
    const path = typeof file?.path === 'string' ? file.path : '';
    logger.debug('Stat file request:', path);

    const validation = rootPath === undefined
      ? validatePath(path, deps.workingDirectory, deps.getAdditionalAllowedReadDirs(), deps.accessPolicy)
      : authorizeFilesystemPathWithinRoot({
          targetPath: path, rootPath: typeof rootPath === 'string' ? rootPath : '',
          defaultDirectory: deps.workingDirectory, accessPolicy: deps.accessPolicy,
          additionalAllowedDirs: deps.getAdditionalAllowedReadDirs(),
        });
    if (!validation.valid) {
      return { success: false, error: validation.error, errorCode: validation.errorCode };
    }

    try {
      await assertFilesystemEffectCurrent(context);
      const stats = await currentWorkspaceSource().stat(validation.resolvedPath);
      const kind = stats.isDirectory() ? 'directory' : stats.isFile() ? 'file' : 'other';
      let contentHash: string | undefined;
      let sizeBytes = stats.size;
      if (file?.includeContentHash === true && kind === 'file' && stats.size <= HARD_OPENABLE_CONTENT_MAX_BYTES_V1) {
        const snapshot = await hashFileWithinContentHashLimit(
          validation.resolvedPath, stats.size, () => assertFilesystemEffectCurrent(context),
        );
        // A growth race past the inline boundary has no readable revision.
        if (snapshot) {
          ({ sizeBytes, contentHash } = snapshot);
        }
      }
      await assertFilesystemEffectCurrent(context);
      return {
        success: true,
        exists: true,
        kind,
        sizeBytes,
        modifiedMs: stats.mtimeMs,
        changedMs: stats.ctimeMs,
        ...(contentHash ? { contentHash } : {}),
      };
    } catch (error) {
      const nodeError = error as NodeJS.ErrnoException;
      if (nodeError.code === 'ENOENT') {
        return { success: true, exists: false };
      }
      const errorCode = readRpcErrorCode(error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to stat path',
        ...(errorCode ? { errorCode } : {}) };
    }
  });
}
