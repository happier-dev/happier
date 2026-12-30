import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { isPluginError, isPluginErrorData, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DatabaseDescriptorV1, DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';

import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';

import { validatePath } from '../pathSecurity';
import { authorizeFilesystemPathWithinRoot, resolveNativeFilesystemPathForAuthorization } from './accessPolicy/filesystemPathAuthorization';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { DEFAULT_JSONL_FOLLOW_POLICY } from '@/api/session/fileBackedTranscripts/jsonl/followPolicy';
import type { FilesystemAccessPolicy } from './accessPolicy/filesystemAccessPolicy';
import { assertFilesystemEffectCurrent, closeFilesystemEffectAfterResult, type FilesystemEffectAdmission, type FilesystemEffectPlacement } from './accessPolicy/filesystemEffectAdmission';
import {
  authorizeExactAllowedReadFile,
  type ExactAllowedReadFile,
} from './accessPolicy/exactAllowedReadFile';
import type { RpcActionExecutor, RpcActionExecutorContext } from '../_actionDispatchAdapter';
import type { ActionId } from '@happier-dev/protocol';
import { FilesystemReadFileInputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { readFileRange } from './readFileRange';
import type { FilesystemEffectChannel } from './filesystemEffectChannel';
import { reportRequesterMaterialCleanupFailure } from '@/daemon/connectedServices/purposeBindings/requesterMaterialCleanupFailure';

// Darwin's <sys/fcntl.h> flag rejects symlinks in every component at open time.
// Node does not expose it in fs.constants.
const DARWIN_O_NOFOLLOW_ANY = 0x20000000;

/** One native member file. With no baseline, sample the end of the last existing row. */
export async function readNativeMemberTranscript(
  target: Readonly<{ home: string; path: string }>,
  range: Readonly<{ path: string; offset: number; fileIdentity: string | null }> | undefined,
  signal?: AbortSignal,
) {
  const refuse = () => Object.assign(new Error('Member transcript access denied'), { code: 'access_denied' });
  const platform = process.platform;
  if (platform !== 'linux' && platform !== 'darwin') throw refuse();
  const home = await realpath(target.home);
  const path = resolveNativeFilesystemPathForAuthorization(target.path);
  if (path === home || !isCanonicalAbsolutePathInsideRoot(home, path) || (range && range.path !== path)) throw refuse();
  const noFollow = platform === 'darwin' ? DARWIN_O_NOFOLLOW_ANY : constants.O_NOFOLLOW;
  const file = await open(path, constants.O_RDONLY | noFollow | constants.O_NONBLOCK).catch(error => {
    if (error?.code === 'ENOENT') return null;
    throw refuse();
  });
  if (!file) return { path, fileIdentity: null, sizeBytes: 0, contentBase64: '' };
  try {
    // Linux checks the opened descriptor for parent redirects. On Darwin the
    // kernel already refused redirects in any component of the canonical path.
    if (platform === 'linux' && await realpath(`/proc/self/fd/${file.fd}`).catch(() => null) !== path) throw refuse();
    const stats = await file.stat();
    if (!stats.isFile()) throw refuse();
    const fileIdentity = `${stats.dev}:${stats.ino}`;
    if (range?.fileIdentity && range.fileIdentity !== fileIdentity) {
      return { path, fileIdentity, sizeBytes: stats.size, contentBase64: '' };
    }
    const start = range?.offset ?? Math.max(0, stats.size - 1);
    const length = Math.min(range ? DEFAULT_JSONL_FOLLOW_POLICY.maxDrainBytesPerTick : 1,
      Math.max(0, stats.size - start));
    const content = await readFileRange(file, start, length, () => signal?.throwIfAborted());
    if (content.length !== length) throw refuse();
    return { path, fileIdentity, sizeBytes: stats.size, contentBase64: content.toString('base64') };
  } finally {
    await file.close();
  }
}

type SessionFileReader = NonNullable<import('@happier-dev/plugin-sdk').DatabaseEnginesServiceV1['readSessionFile']>;
export type ResolveRequesterSessionFile = (input: Readonly<{
  read: Parameters<SessionFileReader>[0];
  context: RpcActionExecutorContext;
  requesterAccountId: string;
  signal: AbortSignal;
}>) => ReturnType<SessionFileReader>;

type ReadFileRequest = Readonly<{ rootPath?: string; path: string; offset?: number; length?: number }>;

type ReadFileResponse =
  | Readonly<{ success: true; content: string; sizeBytes?: number; eof?: boolean }>
  | Readonly<{ success: false; error: string; errorCode?: string }>;

export type ReadFileHandlerDeps = Readonly<{
  workingDirectory: string;
  accessPolicy: FilesystemAccessPolicy;
  getAdditionalAllowedReadDirs: () => ReadonlyArray<string>;
  getAdditionalAllowedReadFiles?: () => ReadonlyArray<ExactAllowedReadFile>;
  effectAdmission?: FilesystemEffectAdmission;
}>;

function authorizeRootedRead(path: string, rootPath: string, deps: ReadFileHandlerDeps) {
  return authorizeFilesystemPathWithinRoot({ targetPath: path, rootPath,
    defaultDirectory: deps.workingDirectory, accessPolicy: deps.accessPolicy,
    additionalAllowedDirs: deps.getAdditionalAllowedReadDirs() });
}

function readFileFailure(error: unknown) {
  const errorCode = readRpcErrorCode(error) ?? (error instanceof Error && 'code' in error
    && typeof error.code === 'string' ? error.code : undefined);
  return { success: false as const, error: error instanceof Error ? error.message : 'Failed to read file',
    ...(errorCode ? { errorCode } : {}) };
}

/** A local native reader needs the canonical filename, plus read admission for the files SQLite opens beside it. */
async function admitLocalSqliteFileRead(path: string, rootPath: string, deps: ReadFileHandlerDeps, signal?: AbortSignal) {
  async function admitFile(candidate: string) {
    signal?.throwIfAborted();
    const admitted = authorizeRootedRead(candidate, rootPath, deps);
    if (!admitted.valid) throw new PluginError({ code: admitted.errorCode, message: admitted.error });
    const stats = await stat(admitted.resolvedPath);
    if (stats.isDirectory()) throw new PluginError({ code: 'access_denied', message: 'Path is a directory' });
    if (!stats.isFile()) throw new PluginError({ code: 'access_denied' });
    const file = await open(admitted.resolvedPath, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      return await realpath(admitted.resolvedPath);
    } finally {
      await closeFilesystemEffectAfterResult(() => file.close());
    }
  }

  try {
    const canonicalPath = await admitFile(path);
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const companion = canonicalPath + suffix;
      const present = await lstat(companion).then(() => true, error => {
        if (readFileFailure(error).errorCode === 'ENOENT') return false;
        throw error;
      });
      if (present) await admitFile(companion);
    }
    signal?.throwIfAborted();
    return canonicalPath;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof PluginError) throw error;
    const failure = readFileFailure(error);
    throw new PluginError({ code: failure.errorCode ?? 'access_denied', message: failure.error });
  }
}

type SessionSqliteRead = Readonly<{
  read: Parameters<SessionFileReader>[0];
  placement: DatabaseDescriptorV1['placement'];
  rootPath: string;
}>;

/** Read and open in the same Files process, including when that process is the member's. */
export async function executeLocalSessionSqliteRead(input: SessionSqliteRead, deps: ReadFileHandlerDeps, signal?: AbortSignal) {
  const { read, rootPath, placement } = input;
  if (read.input.target.kind !== 'session_file') throw new PluginError({ code: 'database_target_unavailable' });
  const path = await admitLocalSqliteFileRead(read.input.target.path, rootPath, deps, signal);
  const { executeAdmittedSessionSqliteRead } = await import('@happier-dev/plugins-database-workbench/daemon');
  return executeAdmittedSessionSqliteRead(read, { path, placement, signal, onCleanupFailure: () => reportRequesterMaterialCleanupFailure() });
}

/** Preserve the Files refusal over the private native worker's result frame. */
export async function executeNativeSessionSqliteRead(input: SessionSqliteRead, deps: ReadFileHandlerDeps, signal?: AbortSignal) {
  try {
    return { result: await executeLocalSessionSqliteRead(input, deps, signal) };
  } catch (error) {
    signal?.throwIfAborted();
    if (isPluginError(error)) return { failure: error.data };
    throw error;
  }
}

export const resolveLocalSessionSqliteFile = async (input: Parameters<ResolveRequesterSessionFile>[0], deps: ReadFileHandlerDeps & Readonly<{
  effectAdmission: FilesystemEffectAdmission;
  placement: SessionSqliteRead['placement'];
  readWorkspace: () => ReturnType<typeof import('@/session/machineControlLocality').readOwnSessionMachineWorkspace>;
  openNative: (placement: Extract<FilesystemEffectPlacement, { kind: 'native' }>) => Promise<FilesystemEffectChannel>;
}>): ReturnType<ResolveRequesterSessionFile> => {
  const { read, context, signal } = input;
  const target = read.input.target;
  const { runWithWorkspaceSource, selectWorkspaceSource, workspaceTargetUnavailable } = await import('@/workspaces/source/workspaceSource');
  if (target.kind !== 'session_file') throw workspaceTargetUnavailable();
  const workspace = await deps.readWorkspace();
  if (!workspace) throw workspaceTargetUnavailable();
  const { resolveSessionTargetWorkspace } = await import('@/daemon/sessions/sessionTargetWorkspaces');
  const source = await selectWorkspaceSource({ sessionId: target.sessionId, rootPath: workspace.rootPath, workspace: workspace.workspace },
    resolveSessionTargetWorkspace, async () => workspace);
  if (source.kind !== 'local') throw workspaceTargetUnavailable();
  const request = { read, rootPath: workspace.rootPath, placement: deps.placement };

  const execution = await deps.effectAdmission.resolveActionEffectPlacement?.({ ...context, signal });
  if (!execution) throw workspaceTargetUnavailable();
  if (execution.kind === 'unavailable') {
    const { errorCode, error, details } = execution.failure;
    throw new PluginError({ code: errorCode, message: error, details });
  }
  let result: DatabaseOperationResultV1;
  if (execution.kind === 'daemon') {
    result = await runWithWorkspaceSource(source, () => executeLocalSessionSqliteRead(request, deps, signal));
  } else {
    const channel = await deps.openNative(execution);
    try {
      const response = await channel.request({ kind: 'session.sqlite.read', ...request });
      if (response && typeof response === 'object' && 'failure' in response && isPluginErrorData(response.failure)) {
        throw new PluginError(response.failure);
      }
      const { DatabaseOperationResultV1Schema } = await import('@happier-dev/plugin-sdk/database');
      result = DatabaseOperationResultV1Schema.parse(response && typeof response === 'object' && 'result' in response ? response.result : undefined);
    } finally {
      await closeFilesystemEffectAfterResult(channel.dispose, context.actionRequestId);
    }
  }
  return result;
};

async function readFileForRpc(data: ReadFileRequest | undefined, deps: ReadFileHandlerDeps, context?: RpcActionExecutorContext): Promise<ReadFileResponse> {
  // Rootless predecessor reads retain their policy and exact-file grants below;
  // the same current schema owns byte-range admission for both RPC carriers.
  const parsed = FilesystemReadFileInputSchema.safeParse({ ...data,
    rootPath: data?.rootPath === undefined ? deps.workingDirectory : data.rootPath });
  if (!parsed.success) {
    return { success: false, errorCode: 'invalid_request', error: 'Invalid file read request' };
  }
  const path = typeof data?.path === 'string' ? data.path : '';
  logger.debug('Read file request:', path);
  const validation = data?.rootPath === undefined
    ? validatePath(path, deps.workingDirectory, deps.getAdditionalAllowedReadDirs(), deps.accessPolicy)
    : authorizeRootedRead(path, data.rootPath, deps);
  let resolvedPath: string;
  if (validation.valid) {
    resolvedPath = validation.resolvedPath;
  } else {
    if (data?.rootPath !== undefined) return { success: false, error: validation.error, errorCode: validation.errorCode };
    const exactFileValidation = authorizeExactAllowedReadFile({
      targetPath: path,
      workingDirectory: deps.workingDirectory,
      allowedFiles: deps.getAdditionalAllowedReadFiles?.(),
    });
    if (!exactFileValidation.valid) {
      return { success: false, error: exactFileValidation.error, errorCode: exactFileValidation.errorCode };
    }
    resolvedPath = exactFileValidation.resolvedPath;
  }

  const source = currentWorkspaceSource();
  try {
    await assertFilesystemEffectCurrent(context);
    const stats = await source.stat(resolvedPath);
    if (stats.isDirectory()) {
      return { success: false, error: 'Path is a directory' };
    }
    const length = parsed.data.length;
    if (length !== undefined) {
      if (length > configuration.filesReadMaxBytes) {
        return { success: false, error: 'Requested range is too large to read' };
      }
      await assertFilesystemEffectCurrent(context);
      const file = await source.open(resolvedPath);
      try {
        const sizeBytes = (await file.stat()).size;
        const offset = parsed.data.offset ?? 0;
        const requestedBytes = Math.min(length, Math.max(0, sizeBytes - offset));
        const buffer = await readFileRange(file, offset, requestedBytes, () => assertFilesystemEffectCurrent(context));
        if ((await file.stat()).size !== sizeBytes || buffer.length !== requestedBytes) {
          return { success: false, error: 'File changed during download. Try again' };
        }
        await assertFilesystemEffectCurrent(context);
        return { success: true, content: buffer.toString('base64'), sizeBytes, eof: offset + buffer.length >= sizeBytes };
      } finally {
        await file.close();
      }
    }
    if (stats.size > configuration.filesReadMaxBytes) {
      return { success: false, error: 'File is too large to read' };
    }

    await assertFilesystemEffectCurrent(context);
    const buffer = await source.readFile(resolvedPath);
    await assertFilesystemEffectCurrent(context);
    return { success: true, content: buffer.toString('base64') };
  } catch (error) {
    logger.debug('Failed to read file:', error);
    return readFileFailure(error);
  }
}

export function createReadFileRpcActionExecutor(deps: ReadFileHandlerDeps): RpcActionExecutor {
  return {
    async execute(actionId: ActionId, input: unknown, context) {
      if (actionId !== 'daemon.filesystem.readFile') {
        return { ok: false, errorCode: 'unsupported_action', error: `Unsupported action: ${actionId}` };
      }
      return {
        ok: true,
        result: await readFileForRpc(input as ReadFileRequest | undefined, deps, context),
      };
    },
  };
}
