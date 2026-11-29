import * as z from 'zod/mini';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { realpathSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from 'path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import type { ZodMiniType as ZodType } from 'zod/mini';

import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1 } from '@happier-dev/protocol/plugins/openableContent';
import type { WorkspaceStatFileRequestV1, WorkspaceStatFileRequestV2 } from '@happier-dev/protocol/rpc';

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
import { writeTransferPayloadSourceToFile } from '@/machines/transfer/transferPayloadFileSink';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { installWorkspaceTree } from '@/workspaces/source/copyWorkspaceTree';

type StatFileRequest = WorkspaceStatFileRequestV1 | WorkspaceStatFileRequestV2;
type StatFileResponse =
  | Readonly<{
      success: true;
      exists: boolean;
      kind?: 'file' | 'directory' | 'other';
      sizeBytes?: number;
      modifiedMs?: number;
      /** Metadata status-change time, retained for older metadata consumers. */
      changedMs?: number;
      /** SHA-256 of the current bytes when the file is within the inline read ceiling. */
      contentHash?: string;
    }>
  | Readonly<{ success: false; error: string; errorCode?: string }>;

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

function pathsOverlap(from: string, to: string): boolean {
  const source = pathIdentity(from);
  const destination = pathIdentity(to);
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
    if (pathsOverlap(from.resolvedPath, to.resolvedPath)) {
      return filesystemMutationFailure('Source and destination paths overlap', 'paths_overlap');
    }
    // Establish source existence before any destructive overwrite of the destination.
    const sourceEntry = await source.lstat(from.resolvedPath);
    if (await pathExists(to.resolvedPath) && !input.overwrite) return filesystemMutationFailure('Destination already exists', 'destination_exists');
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
        { createWorkspaceSyncEntryExport }, { createPreparedFilesystemEntryCopyDestination }] = await Promise.all([
        import('@/workspaces/sync/workspaceSyncFileRead'),
        import('@/workspaces/sync/workspaceSyncConflicts'),
        import('@/workspaces/sync/workspaceSyncEntryTransfer'),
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
        const exported = await createWorkspaceSyncEntryExport({ operationId, ...captured,
          assertEntryAllowed: entry => {
            const sourcePath = join(from.resolvedPath, ...entry.relativePath.split('/').slice(1));
            const admitted = authorizeMutationPath(sourcePath, rootPath, 'read', params);
            if (!admitted.valid) throw Object.assign(new Error(admitted.error), { code: admitted.errorCode });
            if (entry.kind === 'symlink') {
              const target = authorizeMutationPath(resolvePath(dirname(sourcePath), entry.target), rootPath, 'read', params);
              if (!target.valid) throw Object.assign(new Error(target.error), { code: target.errorCode });
            }
          },
        });
        const outcome = await createPreparedFilesystemEntryCopyDestination(params)({ operationId, rootPath,
          path: to.resolvedPath, overwrite: input.overwrite, recursive, expectation: captured.expectation,
          stagingDirectory: join(custody, 'stage'), recoveryDirectory, assertCurrentAuthority, signal: params.signal,
          requestPayload: async ({ transferId, destinationPath }) => {
            const payload = transferId === operationId ? exported.payloadSource
              : await exported.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: null });
            if (payload.kind === 'buffer') await writeFile(destinationPath, payload.payload);
            else if (payload.kind === 'file') await copyFile(payload.filePath, destinationPath);
            else await writeTransferPayloadSourceToFile({ source: payload, destinationPath });
          },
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
    if (input.overwrite && await pathExists(to.resolvedPath)) {
      await params.assertCurrentAuthority?.();
      await source.rm(to.resolvedPath, { recursive: true, force: true });
    }
    await params.assertCurrentAuthority?.();
    await source.mkdir(dirname(to.resolvedPath), { recursive: true });
    await params.assertCurrentAuthority?.();
    await source.rename(from.resolvedPath, to.resolvedPath);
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

/** Read one exact, bounded candidate buffer for an opt-in content revision. */
async function readFileWithinContentHashLimit(path: string, assertCurrentAuthority: () => Promise<void>): Promise<Buffer> {
  await assertCurrentAuthority();
  const handle = await currentWorkspaceSource().open(path);
  try {
    const bytes = Buffer.alloc(HARD_OPENABLE_CONTENT_MAX_BYTES_V1 + 1);
    let offset = 0;
    while (offset < bytes.byteLength) {
      await assertCurrentAuthority();
      const { bytesRead } = await handle.read(bytes, offset, bytes.byteLength - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return bytes.subarray(0, offset);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export function registerFilesystemStatFileHandler(
  rpcHandlerManager: RpcHandlerRegistrar,
  deps: FilesystemMutationDeps,
): void {
  rpcHandlerManager.registerHandler<StatFileRequest, StatFileResponse>(RPC_METHODS.STAT_FILE, async (data, context) => {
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
        const bytes = await readFileWithinContentHashLimit(validation.resolvedPath, () => assertFilesystemEffectCurrent(context));
        // Name the exact buffer hashed, rather than pairing a pre-read stat
        // size with post-read bytes if a concurrent write changed the length.
        // A growth race that crosses the existing inline boundary is not
        // hashed; the next stat can truthfully report it as unsupported.
        if (bytes.byteLength <= HARD_OPENABLE_CONTENT_MAX_BYTES_V1) {
          sizeBytes = bytes.byteLength;
          contentHash = createHash('sha256').update(bytes).digest('hex');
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
