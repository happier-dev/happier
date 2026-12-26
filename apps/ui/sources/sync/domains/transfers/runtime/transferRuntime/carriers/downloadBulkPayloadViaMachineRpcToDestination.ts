import { type ChunkDownloadProgress, downloadInChunks } from '../plumbing/chunkTransferClient';
import { type BulkTransferFileDestination } from '../plumbing/bulkTransferFileDestination';
import { createTransferRecipientKeyPair } from '../plumbing/voiceTransferChunkEncryption';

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

type ContentChunk = Readonly<{ contentBase64: string }>;
type VoiceChunk = Readonly<{ payloadBase64: string; encryptedDataKeyEnvelopeBase64: string }>;
type BulkTransferDownloadChunkResponse<TChunk> =
    | (Readonly<{ success: true; isLast: boolean }> & TChunk)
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

type BulkTransferDownloadParams<TChunk> = Readonly<{
    destination: BulkTransferFileDestination;
    init: (signal?: AbortSignal | null) => Promise<BulkTransferDownloadInitResponse>;
    readChunk: (request: Readonly<{ downloadId: string; index: number }>, signal?: AbortSignal | null) => Promise<BulkTransferDownloadChunkResponse<TChunk>>;
    finalize: (request: Readonly<{ downloadId: string }>, signal?: AbortSignal | null) => Promise<BulkTransferDownloadFinalizeResponse>;
    abort?: ((request: Readonly<{ downloadId: string }>) => Promise<unknown>) | null;
    onInit?: ((init: Readonly<{ name: string; sizeBytes: number }>) => Promise<void | BulkTransferFailureResponse>) | null;
    onProgress?: ((progress: ChunkDownloadProgress) => void) | null;
    signal?: AbortSignal | null;
}>;

type BulkTransferDownloadResult =
    | Readonly<{ ok: true; name: string; sizeBytes: number }>
    | Readonly<{ ok: false; error: string; errorCode?: string }>;

type VoiceDownloadParams = Omit<BulkTransferDownloadParams<VoiceChunk>, 'init'> & Readonly<{
    init: (request: Readonly<{ recipientPublicKeyBase64: string }>, signal?: AbortSignal | null) => Promise<BulkTransferDownloadInitResponse>;
}>;

export function downloadVoicePayloadViaMachineRpcToDestination(params: VoiceDownloadParams): Promise<BulkTransferDownloadResult> {
    const { recipientPublicKeyBase64, recipientSecretKeySeed } = createTransferRecipientKeyPair();
    return downloadBulkPayload({
        ...params,
        init: (signal) => params.init({ recipientPublicKeyBase64 }, signal),
    }, recipientSecretKeySeed);
}

export function downloadBulkPayloadViaMachineRpcToDestination(params: BulkTransferDownloadParams<ContentChunk>): Promise<BulkTransferDownloadResult> {
    return downloadBulkPayload(params);
}

async function downloadBulkPayload<TChunk extends ContentChunk | VoiceChunk>(
    params: BulkTransferDownloadParams<TChunk>,
    recipientSecretKeySeed?: Uint8Array,
): Promise<BulkTransferDownloadResult> {
    let init;
    try {
        init = await params.init(params.signal ?? null);
    } catch (error) {
        await cleanupFailedDestination(params.destination);
        return {
            ok: false,
            error: error instanceof Error ? error.message : 'Download init failed',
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
        BulkTransferDownloadChunkResponse<TChunk>,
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
        recipientSecretKeySeed,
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
