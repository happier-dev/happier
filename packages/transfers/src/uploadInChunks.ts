import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { withActionFailureCauseDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';

export type ChunkUploadProgress = Readonly<{ uploadedBytes: number; totalBytes: number }>;
type TransferResult = Readonly<{ success: boolean; error?: string; errorCode?: string }>;
type UploadInit = TransferResult & Readonly<{ uploadId?: string; chunkSizeBytes?: number }>;

/** One finite-upload sender; transport and encryption adapters only encode each chunk. */
export async function uploadInChunks<TInit extends UploadInit, TChunk extends TransferResult,
    TFinalize extends TransferResult, TRequest>(params: Readonly<{
    totalBytes: number;
    initialChunkIndex?: number;
    readBytes(offset: number, length: number): Promise<Uint8Array>;
    init(): Promise<TInit>;
    prepareChunk(input: Readonly<{ uploadId: string; index: number; bytes: Uint8Array; init: TInit }>): Promise<TRequest>;
    sendChunk(request: TRequest, signal?: AbortSignal | null): Promise<TChunk>;
    finalize(request: Readonly<{ uploadId: string }>, signal?: AbortSignal | null): Promise<TFinalize>;
    abort?: ((request: Readonly<{ uploadId: string }>) => Promise<unknown>) | null;
    retainUploadAfterFinalize?: (response: TFinalize) => boolean;
    onProgress?: ((progress: ChunkUploadProgress) => void) | null;
    signal?: AbortSignal | null;
}>): Promise<TFinalize | Readonly<{ success: false; error: string; errorCode?: string }>> {
    type PreparedChunk =
        | Readonly<{ ok: true; request: TRequest; byteLength: number }>
        | Readonly<{ ok: false; failure: Readonly<{ success: false; error: string; errorCode?: string }> }>;

    let uploadId: string | null = null;
    let nextPrepared: Promise<PreparedChunk> | null = null;
    try {
        const init = await params.init();
        if (!init || init.success !== true) return { success: false, error: init?.error ?? 'Upload init failed',
            ...(init?.errorCode ? { errorCode: init.errorCode } : {}) };
        if (typeof init.uploadId !== 'string' || !init.uploadId.trim()) return { success: false, error: 'Upload init returned no uploadId' };
        const chunkSizeBytes = init.chunkSizeBytes;
        if (typeof chunkSizeBytes !== 'number' || !Number.isFinite(chunkSizeBytes) || chunkSizeBytes <= 0) {
            return { success: false, error: 'Upload init returned invalid chunkSizeBytes' };
        }
        const initialChunkIndex = params.initialChunkIndex ?? 0;
        if (!Number.isSafeInteger(initialChunkIndex) || initialChunkIndex < 0 || initialChunkIndex > Math.ceil(params.totalBytes / chunkSizeBytes)) {
            return { success: false, error: 'Upload resume state is invalid' };
        }
        uploadId = init.uploadId;
        const activeUploadId = uploadId;
        let uploadedBytes = Math.min(params.totalBytes, initialChunkIndex * chunkSizeBytes);
        const prepareAt = async (chunkIndex: number, offset: number): Promise<PreparedChunk> => {
            if (params.signal?.aborted) return { ok: false, failure: { success: false, error: 'Upload canceled' } };
            const length = Math.min(chunkSizeBytes, params.totalBytes - offset);
            let bytes: Uint8Array;
            try {
                bytes = await params.readBytes(offset, length);
            } catch (error) {
                const message = error instanceof Error && error.message
                    ? redactBugReportSensitiveText(error.message) : 'Failed to read upload chunk';
                const errorCode = readActionErrorCodeV1(error);
                return {
                    ok: false,
                    failure: withActionFailureCauseDiagnostic({
                        success: false as const, error: message, ...(errorCode ? { errorCode } : {}),
                    }, error, 'transfer.upload.read_chunk'),
                };
            }
            if (bytes.byteLength !== length) return { ok: false, failure: { success: false, error: 'Failed to read upload chunk' } };
            try {
                const request = await params.prepareChunk({ uploadId: activeUploadId, index: chunkIndex, bytes, init });
                return { ok: true, request, byteLength: bytes.byteLength };
            } catch (error) {
                // Public prose stays fixed; only the canonical closed cause (class, known code, phase) rides the private carrier.
                return {
                    ok: false,
                    failure: withActionFailureCauseDiagnostic({ success: false as const, error: 'Upload chunk encryption failed' },
                        error, 'transfer.upload.prepare_chunk'),
                };
            }
        };

        let index = initialChunkIndex;
        let offset = uploadedBytes;
        nextPrepared = offset < params.totalBytes ? prepareAt(index, offset) : null;
        while (nextPrepared !== null) {
            const prepared = await nextPrepared;
            nextPrepared = null;
            if (params.signal?.aborted) return { success: false, error: 'Upload canceled' };
            if (!prepared.ok) return prepared.failure;
            const nextOffset = offset + chunkSizeBytes;
            const nextIndex = index + 1;
            // Overlap reading & encrypting chunk N+1 while chunk N is in flight on the wire (1-chunk lookahead).
            nextPrepared = nextOffset < params.totalBytes && !params.signal?.aborted
                ? prepareAt(nextIndex, nextOffset)
                : null;
            const chunk = params.signal ? await params.sendChunk(prepared.request, params.signal) : await params.sendChunk(prepared.request);
            if (!chunk || chunk.success !== true) {
                return { success: false, error: chunk?.error ?? 'Upload chunk failed',
                    ...(chunk?.errorCode ? { errorCode: chunk.errorCode } : {}) };
            }
            uploadedBytes += prepared.byteLength;
            try { params.onProgress?.({ uploadedBytes, totalBytes: params.totalBytes }); } catch { /* Progress observers do not own the transfer. */ }
            offset = nextOffset;
            index = nextIndex;
        }
        if (params.signal?.aborted) return { success: false, error: 'Upload canceled' };
        const finalized = params.signal ? await params.finalize({ uploadId }, params.signal) : await params.finalize({ uploadId });
        if (params.retainUploadAfterFinalize?.(finalized)) { uploadId = null; return finalized; }
        if (!finalized || finalized.success !== true) return { success: false, error: finalized?.error ?? 'Upload finalize failed',
            ...(finalized?.errorCode ? { errorCode: finalized.errorCode } : {}) };
        uploadId = null;
        return finalized;
    } finally {
        // A send may fail while the next chunk still uses the source.
        if (nextPrepared) await nextPrepared;
        if (uploadId) {
            try { await params.abort?.({ uploadId }); } catch { /* Receiver lifecycle retains abandoned temporary-file cleanup custody. */ }
        }
    }
}
