import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';

import { validatePath } from '../pathSecurity';
import { authorizeFilesystemPathWithinRoot } from './accessPolicy/filesystemPathAuthorization';
import type { FilesystemAccessPolicy } from './accessPolicy/filesystemAccessPolicy';
import type { GuardedFileReplaceResult } from './commitGuardedFileReplace';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';

export type WriteFileRequest = Readonly<{ rootPath?: string; path: string; content: string; expectedHash?: string | null }>;
export type WriteFileResponse = GuardedFileReplaceResult | Readonly<{ success: false; error: string; errorCode?: 'filesystem_identity_custody_unavailable' | 'access_denied' }>;
export type WriteFileHandlerDeps = Readonly<{
  workingDirectory: string;
  accessPolicy: FilesystemAccessPolicy;
  getAdditionalAllowedWriteDirs: () => ReadonlyArray<string>;
  assertCurrentAuthority?: () => Promise<void>;
}>;

export function readInlineFilesystemWriteLimit(): number {
  return Math.min(configuration.filesReadMaxBytes, configuration.filesTransferChunkBytes);
}

/** Admits inline bytes then delegates guarded publication to the shared workspace writer. */
export async function writeFileForRpc(data: WriteFileRequest | undefined, deps: WriteFileHandlerDeps): Promise<WriteFileResponse> {
  const path = typeof data?.path === 'string' ? data.path : '';
  const validation = data?.rootPath === undefined
    ? validatePath(path, deps.workingDirectory, deps.getAdditionalAllowedWriteDirs(), deps.accessPolicy)
    : authorizeFilesystemPathWithinRoot({ targetPath: path, rootPath: data.rootPath,
      defaultDirectory: deps.workingDirectory, accessPolicy: deps.accessPolicy,
      additionalAllowedDirs: deps.getAdditionalAllowedWriteDirs() });
  if (!validation.valid) return { success: false, error: validation.error, errorCode: validation.errorCode };
  const resolvedPath = validation.resolvedPath;
  try {
    const contentBase64 = typeof data?.content === 'string' ? data.content : '';
    const decodedByteLength = Buffer.byteLength(contentBase64, 'base64');
    if (decodedByteLength > readInlineFilesystemWriteLimit()) return { success: false, error: 'File content is too large to write' };
    await deps.assertCurrentAuthority?.();
    return await currentWorkspaceSource().replaceFile({ destPath: resolvedPath, expectation: data?.expectedHash, projectFile: true,
      source: { kind: 'bytes', bytes: Buffer.from(contentBase64, 'base64') }, prepareCommit: deps.assertCurrentAuthority });
  } catch (error) {
    logger.debug('Failed to write file:', readRpcErrorCode(error));
    return { success: false, error: error instanceof Error ? error.message : 'Failed to write file',
      ...(error instanceof Error && 'code' in error && error.code === 'filesystem_identity_custody_unavailable'
        ? { errorCode: error.code } : {}) };
  }
}
