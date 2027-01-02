import { createHash } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import type { RpcHandlerInvoker, RpcHandlerRegistrar } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { SessionAttachmentHandleV1 } from '@happier-dev/protocol';
import type { FilesystemEffectFailureDetailsV1 } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { sanitizeAttachmentFileName } from '@happier-dev/protocol/transfers/attachments/attachmentPathV1';

import { TransferSessionStore } from '@happier-dev/transfers/node';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { createFilesystemEffectRpcRegistrar, type FilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import {
  createTransferUploadInitTargetResolver,
  type SessionAttachmentUploadInitRequest,
  type TransferUploadInitRequest,
  type TransferUploadInitAttachmentDeps,
} from '../targets/resolveTransferUploadInitTarget';
import type { ComposerMediaStageUploadTargetDeps } from '../targets/resolveComposerMediaStageUploadTarget';
import { registerUploadTransferLifecycleHandlers, type ResolvedUploadInit } from './registerUploadTransferLifecycleHandlers';
import { createNativeFilesystemTransferRpcRegistrar, type PrepareNativeFilesystemTransfer } from './nativeTransferRpcRegistrar';
import type { WorkspaceFinalizeFileOperationsFactory } from '../targets/resolveWorkspaceFileUploadTarget';
import { sniffSessionMediaMimeTypeFromFile } from '@/session/media/mime';
import { isDeploymentRestoreUploadKind, resolveDeploymentRestoreUploadTarget } from '../targets/deploymentRestoreUpload';
import { hashWorkspaceFile } from '@/scm/workspace/workspaceExportPackaging/hashWorkspaceFile';
import type { ScheduledAttachmentFile } from '@/transfers/staging/composerMediaStageStore';
import { bindWorkspaceSourceRegistrar, currentWorkspaceSource } from '@/workspaces/source/workspaceSource';

type TransferUploadInitResponse =
  | Readonly<{ success: true; uploadId: string; chunkSizeBytes: number; expiresAt?: number }>
  | Readonly<{ success: false; error: string; errorCode?: string; details?: FilesystemEffectFailureDetailsV1 }>;

type TransferUploadFinalizeResponse =
  | Readonly<{ success: true; path: string; sizeBytes: number; sha256: string; result?: unknown; attachmentHandle?: SessionAttachmentHandleV1 }>
  | Readonly<{ success: true; transferId: string; sizeBytes: number; sha256: string }>
  | Readonly<{ success: false; error: string; errorCode?: string; expiresAt?: number }>;

type LocalSessionAttachmentPreparation = Readonly<{
  prepareSessionAttachment: (
    request: SessionAttachmentUploadInitRequest & Readonly<{ relativePath: string }>,
    file: ScheduledAttachmentFile | null,
    signal: AbortSignal,
  ) => Promise<SessionAttachmentHandleV1>;
}>;

export function registerTransferUploadRpcHandlers(
  rpcHandlerManager: RpcHandlerRegistrar,
  deps: Readonly<{
    workingDirectory: string;
    accessPolicy?: FilesystemAccessPolicy;
    effectAdmission?: FilesystemEffectAdmission;
    prepareNativeTransfer?: PrepareNativeFilesystemTransfer;
    finalizeFileOperations?: WorkspaceFinalizeFileOperationsFactory;
    store: TransferSessionStore;
    getAdditionalAllowedWriteDirs?: () => ReadonlyArray<string>;
    sessionRpcTransferMaxBytes?: number | null;
    attachmentUpload?: TransferUploadInitAttachmentDeps;
    composerMediaStage?: ComposerMediaStageUploadTargetDeps;
    /** Fixed by the already admitted native process, never by an upload DTO. */
    requesterAccountId?: string;
    /** Immutable Session namespace; native hosts can fix placement inside the workspace. */
    sessionAttachment?: Readonly<{ sessionId: string; uploadLocation?: 'workspace' }>;
  }>,
): RpcHandlerInvoker & LocalSessionAttachmentPreparation {
  const resolveTransferUploadInitTarget = createTransferUploadInitTargetResolver();

  type ResolvedTarget = Extract<Awaited<ReturnType<typeof resolveTransferUploadInitTarget>>, { success: true }>;
  const issueAttachment = async (request: SessionAttachmentUploadInitRequest, resolved: ResolvedTarget,
    input: Readonly<{ uploadId: string; path: string; sizeBytes: number; sha256: string; mimeType?: string | null }>) => {
    const { uploadId, path, sizeBytes, sha256, mimeType } = input;
    const common = { uploadId, sessionId: request.sessionId, filePath: resolved.target.destPath, displayPath: path,
      ...(request.attachmentId ? { attachmentId: request.attachmentId } : {}) };
    if (resolved.directoryPaths !== undefined) return deps.store.issueDirectoryAttachment({
      ...common, name: basename(resolved.target.destPath), directoryPaths: resolved.directoryPaths,
    });
    return deps.store.issueAttachment({ ...common, name: sanitizeAttachmentFileName(String(request.fileName)),
      sizeBytes, sha256, ...(mimeType ? { mimeType } : {}) });
  };

  const invoker = registerUploadTransferLifecycleHandlers<TransferUploadInitResponse, TransferUploadFinalizeResponse, unknown>({
    rpcHandlerManager: deps.prepareNativeTransfer ? createNativeFilesystemTransferRpcRegistrar(deps.effectAdmission
      ? bindWorkspaceSourceRegistrar(rpcHandlerManager, (context, input) => deps.effectAdmission!.selectWorkspaceSource(context, input))
      : rpcHandlerManager, {
      direction: 'upload', store: deps.store, prepareNativeTransfer: deps.prepareNativeTransfer,
      fallbackAdmission: deps.effectAdmission?.rpc,
    }) : deps.effectAdmission ? createFilesystemEffectRpcRegistrar(rpcHandlerManager, deps.effectAdmission) : rpcHandlerManager,
    store: deps.store,
    methods: {
      init: RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT,
      chunk: RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK,
      finalize: RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE,
      abort: RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT,
    },
    resolveInit: async (data, context): Promise<ResolvedUploadInit<TransferUploadInitResponse, unknown>> => {
      if (data && typeof data === 'object' && 't' in data && isDeploymentRestoreUploadKind(data.t)) {
        if (deps.sessionAttachment) return { kind: 'rejected', response: { success: false, error: 'Restore uploads require Machine scope' } };
        const resolved = resolveDeploymentRestoreUploadTarget({ request: data,
          accountId: deps.requesterAccountId ?? context?.machineAdmission?.actorAccountId,
          store: deps.store, sessionRpcTransferMaxBytes: deps.sessionRpcTransferMaxBytes });
        return resolved.success ? { kind: 'accepted', target: resolved.target,
          diagnosticContext: { transferKind: 'deployment_restore' } }
          : { kind: 'rejected', response: resolved };
      }
      const request = data as TransferUploadInitRequest | null;
      if (!request || typeof request !== 'object') {
        return { kind: 'rejected', response: { success: false, error: 'Invalid request' } };
      }

      const requestKind = request.t ?? 'session_file_upload_v1';
      if (deps.sessionAttachment && requestKind !== 'session_attachment_upload_v1') {
        return { kind: 'rejected', response: { success: false, error: 'Only Session attachment uploads are available' } };
      }
      if (deps.sessionAttachment && request.t === 'session_attachment_upload_v1'
        && request.sessionId !== deps.sessionAttachment.sessionId) {
        return { kind: 'rejected', response: { success: false, error: 'Attachment Session does not match the hosted Session' } };
      }
      if (requestKind === 'session_attachment_upload_v1' && !deps.attachmentUpload) {
        return { kind: 'rejected', response: { success: false, error: 'Attachment uploads are unavailable' } };
      }
      if (requestKind === 'composer_media_stage_upload_v1' && !deps.composerMediaStage) {
        return { kind: 'rejected', response: { success: false, error: 'Composer media staging is unavailable' } };
      }

      const uploadRequest: TransferUploadInitRequest = deps.sessionAttachment && request.t === 'session_attachment_upload_v1'
        ? {
            t: request.t,
            sessionId: deps.sessionAttachment.sessionId,
            messageLocalId: request.messageLocalId,
            fileName: request.fileName,
            ...(request.attachmentId === undefined ? {} : { attachmentId: request.attachmentId }),
            ...(request.relativePath === undefined ? {} : { relativePath: request.relativePath }),
            ...(request.directoryEntries === undefined ? {} : { directoryEntries: request.directoryEntries }),
            sizeBytes: request.sizeBytes,
            uploadLocation: deps.sessionAttachment.uploadLocation ?? request.uploadLocation,
            workspaceRelativeDir: request.workspaceRelativeDir,
            vcsIgnoreStrategy: request.vcsIgnoreStrategy,
            vcsIgnoreWritesEnabled: request.vcsIgnoreWritesEnabled,
          }
        : request;

      const resolved = await resolveTransferUploadInitTarget({
        workingDirectory: deps.workingDirectory,
        accessPolicy: deps.accessPolicy,
        request: uploadRequest,
        requesterAccountId: deps.requesterAccountId ?? context?.machineAdmission?.actorAccountId,
        additionalAllowedWriteDirs: deps.getAdditionalAllowedWriteDirs?.(),
        sessionRpcTransferMaxBytes: deps.sessionRpcTransferMaxBytes ?? null,
        ...(deps.finalizeFileOperations ? { finalizeFileOperations: deps.finalizeFileOperations } : {}),
        ...(deps.attachmentUpload ? { attachmentUpload: deps.attachmentUpload } : {}),
        ...(deps.composerMediaStage ? { composerMediaStage: deps.composerMediaStage } : {}),
      });
      if (!resolved.success) {
        return {
          kind: 'rejected',
          response: resolved,
        };
      }

      return {
        kind: 'accepted',
        target: deps.sessionAttachment && uploadRequest.t === 'session_attachment_upload_v1'
          ? {
              ...resolved.target,
              finalizeUpload: async (input) => {
                const mimeType = resolved.directoryPaths === undefined
                  ? await sniffSessionMediaMimeTypeFromFile(input.tempPath) : null;
                const finalized = await resolved.target.finalizeUpload(input);
                if (finalized.success) await issueAttachment(uploadRequest, resolved, {
                  uploadId: input.uploadId, path: finalized.path, sizeBytes: finalized.sizeBytes, sha256: input.sha256, mimeType,
                });
                return finalized;
              },
            }
          : resolved.target,
        sha256Expected: resolved.sha256Expected,
        diagnosticContext: resolved.diagnosticContext,
      };
    },
    buildInitSuccessResponse: ({ session }) => ({
      success: true,
      uploadId: session.uploadId,
      chunkSizeBytes: session.chunkSizeBytes,
      ...(deps.sessionAttachment ? { expiresAt: session.expiresAt } : {}),
    }),
    buildFinalizeMissingUploadIdResponse: () => ({ success: false, error: 'Missing uploadId' }),
    buildFinalizeMissingSessionResponse: () => ({ success: false, error: 'Upload session not found' }),
    buildFinalizeSizeMismatchResponse: () => ({ success: false, error: 'Upload size mismatch' }),
    buildFinalizeHashMismatchResponse: () => ({ success: false, error: 'Upload hash mismatch' }),
    buildFinalizeErrorResponse: (error) => ({ success: false, error: error instanceof Error ? error.message : 'Upload finalize failed' }),
    buildFinalizeFailureResponse: (error, errorCode, expiresAt) => ({ success: false, error, ...(errorCode ? { errorCode, expiresAt } : {}) }),
    buildFinalizeSuccessResponse: ({ finalized, sha256, uploadId }) => deps.store.readCompletedUpload(uploadId) ? ({
      success: true, transferId: uploadId, sizeBytes: finalized.sizeBytes, sha256,
    }) : ({
      success: true,
      path: finalized.path,
      sizeBytes: finalized.sizeBytes,
      sha256,
      ...(finalized.result === undefined ? {} : { result: finalized.result }),
      ...(deps.sessionAttachment ? { attachmentHandle: { v: 1 as const, sessionId: deps.sessionAttachment.sessionId, id: uploadId } } : {}),
    }),
  });

  return { ...invoker, prepareSessionAttachment: async (request, file, signal) => {
    signal.throwIfAborted();
    if (request.sessionId !== deps.sessionAttachment?.sessionId) throw new Error('Attachment Session is not hosted');
    const resolved = await resolveTransferUploadInitTarget({
      workingDirectory: deps.workingDirectory, accessPolicy: deps.accessPolicy,
      request: { ...request, uploadLocation: deps.sessionAttachment.uploadLocation ?? request.uploadLocation },
      attachmentUpload: deps.attachmentUpload, finalizeFileOperations: deps.finalizeFileOperations,
      createAttachmentFileOnly: true,
    });
    if (!resolved.success) throw new Error(resolved.error);
    const workspace = currentWorkspaceSource();
    const { destPath, destDisplayPath: path } = resolved.target;
    const uploadId = createHash('sha256').update(JSON.stringify([request.sessionId, request.messageLocalId, request.relativePath])).digest('hex');
    if (!file) {
      if (!resolved.directoryPaths) throw new Error('Missing attachment folder target');
      for (const directory of resolved.directoryPaths) {
        signal.throwIfAborted();
        await workspace.mkdir(directory, { recursive: true });
        if (!(await workspace.lstat(directory)).isDirectory()) throw new Error('Invalid attachment folder target');
      }
      return issueAttachment(request, resolved, { uploadId, path, sizeBytes: 0, sha256: '' });
    }
    const verifyDestination = async () => {
      try {
        const stat = await workspace.lstat(destPath);
        if (!stat.isFile() || stat.size !== file.sizeBytes
          || await hashWorkspaceFile({ filePath: destPath, assertCanContinue: () => signal.throwIfAborted() }) !== `sha256:${file.sha256}`) {
          throw new Error('Prepared attachment content changed');
        }
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
        throw error;
      }
    };
    const scratch = await mkdtemp(join(tmpdir(), 'happier-session-attachment-'));
    try {
      const tempPath = join(scratch, 'content');
      if (!await verifyDestination()) {
        const hash = createHash('sha256');
        let sizeBytes = 0;
        const digest = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            hash.update(chunk);
            sizeBytes += chunk.length;
            callback(null, chunk);
          },
        });
        const source = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          if (!(await source.stat()).isFile()) throw new Error('Invalid staged attachment');
          await pipeline(source.createReadStream({ autoClose: false }), digest, createWriteStream(tempPath, { mode: 0o600 }), { signal });
        } finally {
          await source.close();
        }
        if (sizeBytes !== file.sizeBytes || hash.digest('hex') !== file.sha256) throw new Error('Staged attachment content changed');
        const mimeType = await sniffSessionMediaMimeTypeFromFile(tempPath);
        const finalized = await resolved.target.finalizeUpload({ uploadId, tempPath, sizeBytes, sha256: file.sha256 });
        if (finalized.success || (finalized.errorCode === 'expected_file_absent' && await verifyDestination())) {
          return issueAttachment(request, resolved, { uploadId, path, sizeBytes, sha256: file.sha256, mimeType });
        }
        throw new Error(finalized.error);
      }
      // Replay reissues the same handle. MIME sniffing uses the still-held source, like the first attempt.
      const mimeType = await sniffSessionMediaMimeTypeFromFile(file.path);
      return issueAttachment(request, resolved, { uploadId, path, sizeBytes: file.sizeBytes, sha256: file.sha256, mimeType });
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  } };
}
