import { type ChunkDownloadProgress, downloadInChunks } from '../plumbing/chunkTransferClient';
import { type BulkTransferFileDestination } from '../plumbing/bulkTransferFileDestination';
import { readTransferFailureCode } from '../plumbing/transferFailureCode';

type BulkTransferFailureResponse = Readonly<{
    success: false;
    error: string;
    errorCode?: string;
}>;

type BulkTransferDownloadInitSuccess = Readonly<{
    success: true;
    downloadId: string;
    chunkSizeBytes: number;
    sizeBytes: number;
    name: string;
}>;

type BulkTransferDownloadChunkResponse =
    | Readonly<{ success: true; isLast: boolean; contentBase64: string }>
    | BulkTransferFailureResponse;
type BulkTransferDownloadInitResponse = BulkTransferDownloadInitSuccess | BulkTransferFailureResponse;

type BulkTransferDownloadFinalizeResponse = Readonly<{
    success: boolean;
    error?: string;
}>;

async function cleanupFailedDestination(destination: BulkTransferFileDestination): Promise<void> {
    if (destination.cleanup) {
        await destination.cleanup();
        return;
    }

    await destination.close();
}

type BulkTransferDownloadParams = Readonly<{
    destination: BulkTransferFileDestination;
    init: (signal?: AbortSignal | null) => Promise<BulkTransferDownloadInitResponse>;
    readChunk: (request: Readonly<{ downloadId: string; index: number }>, signal?: AbortSignal | null) => Promise<BulkTransferDownloadChunkResponse>;
    finalize: (request: Readonly<{ downloadId: string }>, signal?: AbortSignal | null) => Promise<BulkTransferDownloadFinalizeResponse>;
    abort?: ((request: Readonly<{ downloadId: string }>) => Promise<unknown>) | null;
    onInit?: ((init: Readonly<{ name: string; sizeBytes: number }>) => Promise<void | BulkTransferFailureResponse>) | null;
    onProgress?: ((progress: ChunkDownloadProgress) => void) | null;
    signal?: AbortSignal | null;
}>;

type BulkTransferDownloadResult =
    | Readonly<{ ok: true; name: string; sizeBytes: number }>
    | Readonly<{ ok: false; error: string; errorCode?: string }>;

export async function downloadBulkPayloadViaMachineRpcToDestination(
    params: BulkTransferDownloadParams,
): Promise<BulkTransferDownloadResult> {
    let init;
    try {
        init = await params.init(params.signal ?? null);
    } catch (error) {
        await cleanupFailedDestination(params.destination);
        const errorCode = readTransferFailureCode(error);
        return {
            ok: false,
            error: error instanceof Error ? error.message : 'Download init failed',
            ...(errorCode ? { errorCode } : {}),
        };
    }

    if (init.success !== true) {
        await cleanupFailedDestination(params.destination);
        return {
            ok: false,
            error: init.error,
            ...(typeof init.errorCode === 'string' ? { errorCode: init.errorCode } : {}),
        };
    }

    if (params.onInit) {
        try {
            const sideEffect = await params.onInit({ name: init.name, sizeBytes: init.sizeBytes });
            if (sideEffect && sideEffect.success === false) {
                try {
                    await params.abort?.({ downloadId: init.downloadId });
                } catch {
                    // Best-effort only.
                }
                await cleanupFailedDestination(params.destination);
                return {
                    ok: false,
                    error: sideEffect.error,
                    ...(typeof sideEffect.errorCode === 'string' ? { errorCode: sideEffect.errorCode } : {}),
                };
            }
        } catch (error) {
            try {
                await params.abort?.({ downloadId: init.downloadId });
            } catch {
                // Best-effort only.
            }
            await cleanupFailedDestination(params.destination);
            return {
                ok: false,
                error: error instanceof Error ? error.message : 'Download init failed',
            };
        }
    }

    const totalChunks = Number.isSafeInteger(init.chunkSizeBytes) && init.chunkSizeBytes > 0
        && Number.isSafeInteger(init.sizeBytes) && init.sizeBytes > 0
        ? Math.ceil(init.sizeBytes / init.chunkSizeBytes)
        : null;
    const download = await downloadInChunks<
        BulkTransferDownloadInitResponse,
        BulkTransferDownloadChunkResponse,
        BulkTransferDownloadFinalizeResponse
    >({
        init: async () => init,
        totalChunks,
        readChunk: async (request, signal) => signal
            ? await params.readChunk(request, signal)
            : await params.readChunk(request),
        finalize: async (request, signal) => signal
            ? await params.finalize(request, signal)
            : await params.finalize(request),
        abort: params.abort ?? null,
        writeBytes: async (bytes) => await params.destination.writeBytes(bytes),
        onProgress: params.onProgress ?? null,
        signal: params.signal ?? null,
    });

    if (!download.ok) {
        await cleanupFailedDestination(params.destination);
        return download;
    }

    await params.destination.close();
    return {
        ok: true,
        name: init.name,
        sizeBytes: download.sizeBytes,
    };
}
