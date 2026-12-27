import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';

import { encodeBase64 } from '@/encryption/base64';
import { canUseSessionRpc, shouldFallbackToSessionRpc } from '@/sync/ops/sessionMachineTarget';
import { createRpcCallError } from '@/sync/runtime/rpcErrors';
import { SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE } from '@/sync/runtime/sessionMachineRpcErrorCodes';
import {
    rebasePathRequestToMachineTarget,
    rebaseTransferRequestPathToMachineTarget,
} from '@/sync/runtime/sessionMachineRpcFallback';
import { createSessionFileTransferRpcCaller } from './sessionFileTransferRpcCaller';
import { mergeTransferChunks } from './mergeTransferChunks';

import {
    type BulkTransferFileDestination,
    downloadBulkPayloadToFile,
} from './downloadBulkPayloadToFile';
import {
    type BulkTransferFailureResponse,
    type BulkTransferFileReader,
    uploadBulkPayloadFromFile,
} from './uploadBulkPayloadFromFile';

type SessionRpcFailure = Readonly<{ success: false; error: string; errorCode?: string }>;

function shouldSkipPreflightStatForSessionRpc(sessionId: string, stat: SessionRpcFailure): boolean {
    if (stat.errorCode === SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE) return canUseSessionRpc(sessionId);
    return shouldFallbackToSessionRpc(sessionId, createRpcCallError(stat));
}

type SessionStatFileRequest = Readonly<{ path: string }>;

type SessionStatFileResponse =
    | Readonly<{
        success: true;
        exists: boolean;
        kind?: 'file' | 'directory' | 'other';
        sizeBytes?: number;
      }>
    | SessionRpcFailure;

type SessionFileDownloadInitResponse =
    | Readonly<{
        success: true;
        downloadId: string;
        chunkSizeBytes: number;
        sizeBytes: number;
        name: string;
    }>
    | SessionRpcFailure;

type SessionFileDownloadChunkResponse =
    | Readonly<{
        success: true;
        payloadBase64?: string;
        encryptedDataKeyEnvelopeBase64?: string;
        contentBase64?: string;
        isLast: boolean;
    }>
    | SessionRpcFailure;

type SessionFileDownloadFinalizeResponse =
    | Readonly<{ success: true }>
    | SessionRpcFailure;

type SessionFileUploadInitRequest = Readonly<{
    path: string;
    sizeBytes: number;
    overwrite?: boolean;
    sha256?: string;
}>;

type SessionFileUploadInitResponse =
    | Readonly<{
        success: true;
        uploadId: string;
        chunkSizeBytes: number;
        recipientPublicKeyBase64: string;
    }>
    | SessionRpcFailure;

type SessionFileUploadChunkResponse =
    | Readonly<{ success: true }>
    | SessionRpcFailure;

type SessionFileUploadFinalizeResponse =
    | Readonly<{ success: true; path: string; sizeBytes: number; sha256: string }>
    | SessionRpcFailure;

type SessionFileUploadAbortResponse =
    | Readonly<{ success: true }>
    | SessionRpcFailure;

export type SessionWriteFileRpcRequest = Readonly<{
    path: string;
    content: string;
    expectedHash?: string | null;
}>;

export type SessionWriteFileRpcResponse =
    | Readonly<{ success: true; hash: string }>
    | SessionRpcFailure;

export async function callDaemonSessionWriteFileRpc(params: Readonly<{
    sessionId: string;
    request: SessionWriteFileRpcRequest;
    contentSizeBytes: number;
}>): Promise<SessionWriteFileRpcResponse> {
    const transferClient = createSessionFileTransferRpcCaller({
        sessionId: params.sessionId,
        sessionRpcTransferSizeBytes: params.contentSizeBytes,
    });

    return await transferClient.call<SessionWriteFileRpcResponse, SessionWriteFileRpcRequest>({
        request: params.request,
        machineMethod: RPC_METHODS.WRITE_FILE,
        sessionMethod: RPC_METHODS.WRITE_FILE,
        toMachineRequest: rebasePathRequestToMachineTarget,
    });
}

export async function uploadDaemonSessionFileFromReader(params: Readonly<{
    sessionId: string;
    fileReader: BulkTransferFileReader;
    request: SessionFileUploadInitRequest;
    signal?: AbortSignal | null;
    onProgress?: ((progress: Readonly<{ uploadedBytes: number; totalBytes: number }>) => void) | null;
}>): Promise<SessionFileUploadFinalizeResponse | BulkTransferFailureResponse> {
    const transferClient = createSessionFileTransferRpcCaller({
        sessionId: params.sessionId,
        sessionRpcTransferSizeBytes: params.fileReader.sizeBytes,
    });

    let previousUploadedBytes = 0;
    return await uploadBulkPayloadFromFile<SessionFileUploadFinalizeResponse>({
        fileReader: params.fileReader,
        init: async () =>
            await transferClient.call<
                SessionFileUploadInitResponse,
                SessionFileUploadInitRequest & { t: 'session_file_upload_v1' }
            >({
                request: {
                    ...params.request,
                    t: 'session_file_upload_v1',
                },
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT,
                toMachineRequest: rebaseTransferRequestPathToMachineTarget,
            }),
        sendChunk: async (request) =>
            await transferClient.call<SessionFileUploadChunkResponse, typeof request>({
                request,
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_CHUNK,
            }),
        finalize: async (request) =>
            await transferClient.call<SessionFileUploadFinalizeResponse, typeof request>({
                request,
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_FINALIZE,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_FINALIZE,
            }),
        abort: async (request) =>
            await transferClient.call<SessionFileUploadAbortResponse, typeof request>({
                request,
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_ABORT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_ABORT,
            }),
        onProgress: params.onProgress
            ? (progress) => {
                const delta = progress.uploadedBytes - previousUploadedBytes;
                previousUploadedBytes = progress.uploadedBytes;
                if (delta <= 0) return;
                params.onProgress?.({
                    uploadedBytes: progress.uploadedBytes,
                    totalBytes: progress.totalBytes,
                });
            }
            : null,
        signal: params.signal ?? null,
    });
}

type SessionFileDownloadParams = Readonly<{
    sessionId: string;
    request: Readonly<{ path: string; asZip: boolean }>;
    destination: BulkTransferFileDestination;
    onInit?: ((init: Readonly<{ name: string; sizeBytes: number }>) => Promise<void | BulkTransferFailureResponse>) | null;
    signal?: AbortSignal | null;
    onProgress?: ((progress: Readonly<{ downloadedBytes: number; totalBytes: number }>) => void) | null;
}>;

type SessionFileDownloadFailure = Readonly<{ ok: false; error: string; errorCode?: string }>;
type SessionFileDownloadResult = Readonly<{ ok: true; name: string; sizeBytes: number }> | SessionFileDownloadFailure;

const INLINE_FILE_READ_SIZE_LIMIT_ERROR = 'File exceeds the inline file read size limit';

function readPreflightFileSize(stat: Extract<SessionStatFileResponse, { success: true }>): number | SessionFileDownloadFailure {
    const errorCode = RPC_ERROR_CODES.METHOD_NOT_AVAILABLE;
    if (!stat.exists) return { ok: false, error: 'File does not exist', errorCode };
    if (stat.kind && stat.kind !== 'file') return { ok: false, error: 'Path is not a file', errorCode };
    if (typeof stat.sizeBytes !== 'number' || !Number.isFinite(stat.sizeBytes) || stat.sizeBytes < 0) {
        return { ok: false, error: 'Unable to resolve file size', errorCode };
    }
    return Math.floor(stat.sizeBytes);
}

async function downloadDaemonSessionFile(
    params: SessionFileDownloadParams,
    inlineMaxBytes?: number,
): Promise<SessionFileDownloadResult> {
    const transfer = createSessionFileTransferRpcCaller({ sessionId: params.sessionId });
    let sizeBytes: number | null = null;
    if (!params.request.asZip) {
        const stat = await transfer.call<SessionStatFileResponse, SessionStatFileRequest>({
            request: { path: params.request.path },
            machineMethod: RPC_METHODS.STAT_FILE,
            sessionMethod: RPC_METHODS.STAT_FILE,
            toMachineRequest: rebasePathRequestToMachineTarget,
        });
        if (stat.success === false) {
            if (!shouldSkipPreflightStatForSessionRpc(params.sessionId, stat)) {
                return { ok: false, error: stat.error, ...(stat.errorCode ? { errorCode: stat.errorCode } : {}) };
            }
        } else {
            const preflightSize = readPreflightFileSize(stat);
            if (typeof preflightSize !== 'number') return preflightSize;
            if (inlineMaxBytes !== undefined && preflightSize > inlineMaxBytes) {
                return { ok: false, error: INLINE_FILE_READ_SIZE_LIMIT_ERROR, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
            }
            sizeBytes = preflightSize;
        }
    }

    const abort = async (request: Readonly<{ downloadId: string }>) => await transfer.call<
        SessionFileDownloadFinalizeResponse, typeof request
    >({
        request,
        machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
        sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT,
    });

    return await downloadBulkPayloadToFile({
        destination: params.destination,
        init: async ({ recipientPublicKeyBase64 }) => {
            const request = {
                t: 'session_file_download_v1',
                path: params.request.path,
                asZip: params.request.asZip,
                recipientPublicKeyBase64,
            } as const;
            const init = await transfer.call<SessionFileDownloadInitResponse, typeof request>({
                request,
                machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
                sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT,
                toMachineRequest: rebaseTransferRequestPathToMachineTarget,
                sessionRpcTransferSizeBytes: sizeBytes,
            });
            if (!init.success) return init;
            sizeBytes = init.sizeBytes;
            let accepted = false;
            try {
                if (inlineMaxBytes !== undefined && sizeBytes > inlineMaxBytes) {
                    return { success: false, error: INLINE_FILE_READ_SIZE_LIMIT_ERROR, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
                }
                const sideEffect = await params.onInit?.({ name: init.name, sizeBytes });
                if (sideEffect?.success === false) return sideEffect;
                accepted = true;
                return init;
            } finally {
                if (!accepted) await abort({ downloadId: init.downloadId }).catch(() => undefined);
            }
        },
        readChunk: async (request) => await transfer.call<SessionFileDownloadChunkResponse, typeof request>({
            request,
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK,
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_CHUNK,
            sessionRpcTransferSizeBytes: sizeBytes,
        }),
        finalize: async (request) => await transfer.call<SessionFileDownloadFinalizeResponse, typeof request>({
            request,
            machineMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE,
            sessionMethod: RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_FINALIZE,
            sessionRpcTransferSizeBytes: sizeBytes,
        }),
        abort,
        signal: params.signal ?? null,
        onProgress: params.onProgress ?? null,
    });
}

export async function downloadDaemonSessionFileToDestination(params: SessionFileDownloadParams): Promise<
    Readonly<{ ok: true; name: string; sizeBytes: number }> | Readonly<{ ok: false; error: string }>
> {
    const result = await downloadDaemonSessionFile(params);
    return result.ok ? result : { ok: false, error: result.error };
}

export async function downloadDaemonSessionFileToBase64(params: Readonly<{
    sessionId: string;
    path: string;
    maxBytes: number;
    signal?: AbortSignal | null;
}>): Promise<Readonly<{ ok: true; contentBase64: string }> | SessionFileDownloadFailure> {
    const chunks: Uint8Array[] = [];
    let bufferedBytes = 0;
    const cleanup = () => {
        bufferedBytes = 0;
        chunks.length = 0;
    };
    try {
        const download = await downloadDaemonSessionFile({
            sessionId: params.sessionId,
            request: { path: params.path, asZip: false },
            destination: {
                writeBytes: async (bytes) => {
                    bufferedBytes += bytes.byteLength;
                    if (bufferedBytes > params.maxBytes) throw new Error(INLINE_FILE_READ_SIZE_LIMIT_ERROR);
                    chunks.push(bytes);
                },
                close: async () => {},
                cleanup: async () => { cleanup(); },
            },
            signal: params.signal,
        }, params.maxBytes);
        if (!download.ok) return download;
        return { ok: true, contentBase64: encodeBase64(mergeTransferChunks(chunks), 'base64') };
    } catch (error) {
        cleanup();
        return {
            ok: false,
            error: error instanceof Error ? error.message : 'Unknown error',
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        };
    }
}
