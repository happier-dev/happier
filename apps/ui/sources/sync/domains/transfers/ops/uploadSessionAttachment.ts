import type { AttachmentUploadSource } from '@/sync/domains/attachments/attachmentsUploadFileSource';
import { describeAttachmentUploadFileSource } from '@/sync/domains/attachments/attachmentsUploadFileSource';
import { resolveUploadRelativePath } from '@/sync/domains/transfers/uploadRelativePath';
import { randomUUID } from '@/platform/randomUUID';
import { openLocalUploadSourceReader, resolveLocalUploadSourceSizeBytes } from '@/sync/runtime/files/localUploadSourceReader';
import { readMachineControlTargetForSession, type ExactSessionMachineTargetIdentity } from '@/sync/ops/sessionMachineTarget';
import { isMachineStartedByWaitingInput } from '@/sync/domains/session/input/pendingActivationWakeDecision';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storage';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { readRpcErrorCode } from '@/sync/runtime/rpcErrors';
import {
    isTransferFinalizeRecoveryFailure,
    createTransferFinalizeRecovery,
    retainTransferFinalizeRecovery,
    settleTransferFinalizeRecovery,
    type TransferFinalizeRecoveryFailure,
    uploadDaemonSessionAttachmentFromReader,
} from '@/sync/domains/transfers/runtime/transferRuntime';
import type { SessionAttachmentsUploadFinalizeResponse, SessionAttachmentTransferContext } from '@/sync/domains/transfers/runtime/transferRuntime/families/sessionAttachmentTransfers';
import type { SessionAttachmentHandleV1 } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentHandleV1';

export type AttachmentsUploadLocation = 'workspace' | 'os_temp';
export type VcsIgnoreStrategy = 'git_info_exclude' | 'gitignore' | 'none';

export type AttachmentsUploadConfig = Readonly<{
    uploadLocation: AttachmentsUploadLocation;
    workspaceRelativeDir: string;
    vcsIgnoreStrategy: VcsIgnoreStrategy;
    vcsIgnoreWritesEnabled: boolean;
    maxFileBytes: number;
}>;

export type AttachmentsUploadProgress = Readonly<{
    uploadedBytes: number;
    totalBytes: number;
}>;

export type SessionAttachmentsUploadFileResult =
    | Readonly<{ success: true; path: string; sizeBytes: number; sha256: string; attachmentHandle?: SessionAttachmentHandleV1 }>
    | Readonly<{ success: false; error: string; errorCode?: string }>
    | TransferFinalizeRecoveryFailure<SessionAttachmentsUploadFinalizeResponse>;

type SessionAttachmentUploadArgs = Readonly<{
    sessionId: string;
    sessionTarget?: ExactSessionMachineTargetIdentity;
    transferContext?: SessionAttachmentTransferContext;
    file: AttachmentUploadSource;
    /** Tray identity is retained in the issued descriptor and scopes a folder's root. */
    attachmentId?: string;
    relativePath?: string;
    directoryEntries?: readonly string[];
    messageLocalId: string;
    config: AttachmentsUploadConfig;
    onProgress?: (progress: AttachmentsUploadProgress) => void;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
}>;

export async function sessionAttachmentsUploadFile(args: SessionAttachmentUploadArgs): Promise<SessionAttachmentsUploadFileResult> {
    const isCurrent = () => !args.signal?.aborted && (args.isCurrent?.() ?? true);
    const assertCurrent = () => {
        if (!isCurrent()) throw new Error('Upload canceled');
    };
    try {
        assertCurrent();
        // That Machine runs the Session without the person's sign-in, so a file for it would only be refused there.
        const machineId = readMachineControlTargetForSession(args.sessionTarget ?? args.sessionId)?.machineId;
        if (machineId && isMachineStartedByWaitingInput(
            resolveServerScopedMachine(storage.getState(), args.sessionTarget?.serverId ?? null, machineId))) {
            return { success: false, error: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1, errorCode: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 };
        }
        if (args.file.kind === 'folder') {
            const folder = args.file;
            const root = resolveUploadRelativePath(args.attachmentId ?? randomUUID(), folder.name);
            if (!root) return { success: false, error: 'Invalid attachment relativePath', errorCode: 'attachment_source_unavailable' };
            const entries = folder.entries.map(entry => ({ ...entry, path: resolveUploadRelativePath(root, entry.relativePath) }));
            if (entries.some(entry => !entry.path)) return { success: false, error: 'Invalid attachment relativePath', errorCode: 'attachment_source_unavailable' };
            const FOLDER_PREFLIGHT_CONCURRENCY = 16;
            const sizes = new Array<number>(entries.length);
            let nextIndex = 0;
            let preflightFailure: Readonly<{ index: number; result: SessionAttachmentsUploadFileResult }> | null = null;
            const workerCount = Math.min(FOLDER_PREFLIGHT_CONCURRENCY, entries.length);
            await Promise.all(Array.from({ length: workerCount }, async () => {
                while (true) {
                    const index = nextIndex;
                    if (index >= entries.length || (preflightFailure !== null && index > preflightFailure.index)) return;
                    nextIndex += 1;
                    assertCurrent();
                    const size = await resolveLocalUploadSourceSizeBytes(entries[index]!.source);
                    assertCurrent();
                    if (size == null || size < 0) {
                        if (preflightFailure === null || index < preflightFailure.index) {
                            preflightFailure = {
                                index,
                                result: { success: false, error: 'Unknown attachment size', errorCode: 'attachment_source_unavailable' },
                            };
                        }
                        return;
                    }
                    if (size > args.config.maxFileBytes) {
                        if (preflightFailure === null || index < preflightFailure.index) {
                            preflightFailure = {
                                index,
                                result: { success: false, error: 'File exceeds maximum allowed size', errorCode: 'attachment_too_large' },
                            };
                        }
                        return;
                    }
                    sizes[index] = size;
                }
            }));
            assertCurrent();
            if (preflightFailure !== null) {
                return (preflightFailure as Readonly<{ index: number; result: SessionAttachmentsUploadFileResult }>).result;
            }
            let totalBytes = 0;
            for (let index = 0; index < sizes.length; index += 1) {
                totalBytes += sizes[index]!;
            }
            const directories = folder.directories ?? [];
            if (directories.some(directory => !resolveUploadRelativePath(root, directory))) return { success: false, error: 'Invalid attachment directory path', errorCode: 'attachment_source_unavailable' };
            let completedBytes = 0;
            const uploadNext = async (start: number, recovered?: SessionAttachmentsUploadFinalizeResponse): Promise<SessionAttachmentsUploadFileResult> => {
                for (let index = start; index <= entries.length; index += 1) {
                    const entry = entries[index];
                    const result = recovered ?? await sessionAttachmentsUploadFile({ ...args,
                        file: entry ? entry.source : { kind: 'memory', name: folder.name, bytes: new Uint8Array(0) },
                        attachmentId: entry ? undefined : args.attachmentId,
                        relativePath: entry ? entry.path! : root,
                        ...(entry ? {} : { directoryEntries: directories }),
                        onProgress: progress => args.onProgress?.({ uploadedBytes: completedBytes + progress.uploadedBytes, totalBytes }) });
                    recovered = undefined;
                    assertCurrent();
                    if (!result.success) {
                        if (!isTransferFinalizeRecoveryFailure<SessionAttachmentsUploadFinalizeResponse>(result)) return result;
                        let activeRecovery = result.recovery;
                        let resumeIndex: number | null = index;
                        return { ...result, recovery: createTransferFinalizeRecovery<SessionAttachmentsUploadFinalizeResponse>({
                            expiresAt: activeRecovery.expiresAt,
                            retryFinalize: async (signal) => {
                                const outcome = await activeRecovery.invoke('retry_finalize', signal);
                                if (outcome.status !== 'finalized' || resumeIndex === null) return activeRecovery.isActionable()
                                    ? retainTransferFinalizeRecovery(outcome) : settleTransferFinalizeRecovery(outcome);
                                const remaining = await uploadNext(resumeIndex, outcome.response);
                                if (remaining.success) return settleTransferFinalizeRecovery({ status: 'finalized', response: remaining });
                                if (isTransferFinalizeRecoveryFailure<SessionAttachmentsUploadFinalizeResponse>(remaining)) {
                                    activeRecovery = remaining.recovery;
                                    resumeIndex = null;
                                    return retainTransferFinalizeRecovery({ status: 'recovery_required', error: remaining.error });
                                }
                                return settleTransferFinalizeRecovery({ status: 'unavailable', reason: 'session_unavailable', error: remaining.error });
                            },
                            discard: async (signal) => {
                                const outcome = await activeRecovery.invoke('discard_staged', signal);
                                return activeRecovery.isActionable() ? retainTransferFinalizeRecovery(outcome) : settleTransferFinalizeRecovery(outcome);
                            },
                        }) };
                    }
                    if (!entry) return { ...result, path: result.path, sizeBytes: completedBytes, sha256: '' };
                    completedBytes += result.sizeBytes;
                }
                throw new Error('Directory upload did not finalize');
            };
            return await uploadNext(0);
        }
        const sourceDescription = describeAttachmentUploadFileSource(args.file);
        let described = { ...sourceDescription, sizeBytes: sourceDescription.sizeBytes ?? -1 };
        if (described.sizeBytes < 0) {
            let sizeBytes: number | null;
            try {
                sizeBytes = await resolveLocalUploadSourceSizeBytes(args.file);
            } catch (error) {
                assertCurrent();
                return { success: false,
                    error: error instanceof Error ? error.message : 'Upload preflight failed to resolve file size',
                    errorCode: 'attachment_source_unavailable' };
            }
            assertCurrent();
            if (sizeBytes != null) {
                described = { ...described, sizeBytes };
            }
        }

        if (described.sizeBytes < 0) {
            return { success: false, error: 'Unknown attachment size', errorCode: 'attachment_source_unavailable' };
        }
        if (described.sizeBytes > args.config.maxFileBytes) {
            return { success: false, error: 'File exceeds maximum allowed size', errorCode: 'attachment_too_large' };
        }

        const reader = await openLocalUploadSourceReader(args.file);
        let readerClosed = false;
        const closeReaderOnce = async () => {
            if (readerClosed) {
                return;
            }
            readerClosed = true;
            await reader.close();
        };
        try {
            assertCurrent();
            const transferContext = args.transferContext
                ?? (await import('@/sync/sync')).sync.getSessionAttachmentTransferContext(args.sessionId,
                    args.sessionTarget ? { purpose: 'attachmentUpload', target: args.sessionTarget } : undefined);
            assertCurrent();
            if (args.sessionTarget && !transferContext) {
                return { success: false, error: 'Session attachment scope is unavailable', errorCode: 'attachment_session_unavailable' };
            }
            const bulkUpload = await uploadDaemonSessionAttachmentFromReader({
                session: args.sessionTarget ?? args.sessionId,
                transferContext,
                fileReader: {
                    sizeBytes: described.sizeBytes,
                    readBytes: async (offset, length) => {
                        assertCurrent();
                        const bytes = await reader.readBytes(offset, length);
                        assertCurrent();
                        return bytes;
                    },
                    close: async () => await closeReaderOnce(),
                },
                request: {
                    messageLocalId: args.messageLocalId,
                    fileName: described.name,
                    ...(args.attachmentId === undefined ? {} : { attachmentId: args.attachmentId }),
                    ...(args.relativePath === undefined ? {} : { relativePath: args.relativePath }),
                    ...(args.directoryEntries === undefined ? {} : { directoryEntries: [...args.directoryEntries] }),
                    sizeBytes: described.sizeBytes,
                    uploadLocation: args.config.uploadLocation,
                    workspaceRelativeDir: args.config.workspaceRelativeDir,
                    vcsIgnoreStrategy: args.config.vcsIgnoreStrategy,
                    vcsIgnoreWritesEnabled: args.config.vcsIgnoreWritesEnabled,
                },
                onProgress: args.onProgress
                    ? (progress) => {
                        if (!isCurrent()) return;
                        try {
                            args.onProgress?.(progress);
                        } catch {
                            // ignore
                        }
                    }
                    : null,
                ...(args.signal ? { signal: args.signal } : {}),
            });
            assertCurrent();

            if (bulkUpload.success !== true) {
                if (isTransferFinalizeRecoveryFailure<SessionAttachmentsUploadFinalizeResponse>(bulkUpload)) {
                    return bulkUpload;
                }
                return { success: false, error: bulkUpload.error ?? 'Upload failed', errorCode: bulkUpload.errorCode };
            }

            return { success: true, path: bulkUpload.path, sizeBytes: bulkUpload.sizeBytes, sha256: bulkUpload.sha256,
                ...(bulkUpload.attachmentHandle ? { attachmentHandle: bulkUpload.attachmentHandle } : {}) };
        } finally {
            try {
                await closeReaderOnce();
            } catch {
                // ignore
            }
        }
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
            errorCode: readRpcErrorCode(error),
        };
    }
}
