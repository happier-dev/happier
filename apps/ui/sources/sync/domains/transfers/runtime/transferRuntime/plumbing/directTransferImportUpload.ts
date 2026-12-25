import type { BulkTransferFailureResponse, BulkTransferFileReader } from './uploadBulkPayloadFromFile';
import { uploadInChunks } from '@happier-dev/transfers';
import {
    createDirectTransferFinalizeRecovery,
    type TransferFinalizeRecoveryFailure,
} from './directTransferFinalizeRecovery';
import {
    abortOwnedDirectImportSession,
    createDirectImportChunkWriter,
    DIRECT_IMPORT_FINALIZE_OUTCOME_INDETERMINATE_ERROR_CODE,
    DIRECT_IMPORT_REMOTE_COMMITTED_RESULT_UNUSABLE_ERROR_CODE,
    finalizeDirectImportSession,
    prepareDirectImportSession,
    sendDirectImportChunk,
    TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE,
    type DirectTransferImportFinalizeResponse,
    type DirectTransferImportOpenRequest,
} from './directTransferImportClient';
import {
    createMachineCarrierTransportFailure,
} from './machineCarrierHttpLease';
import type { MachineCarrierHttpLease } from './machineCarrierHttpLease';
import { isRetryableDirectTransferEndpointError } from './directTransferEndpointRetry';
import { readTransferFailureCode } from './transferFailureCode';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type { DirectTransferImportOpenRequest } from './directTransferImportClient';
export type {
    TransferFinalizeRecoveryAction,
    TransferFinalizeRecoveryActionResult,
    TransferFinalizeRecoveryContinuation,
    TransferFinalizeRecoveryFailure,
} from './directTransferFinalizeRecovery';

export async function uploadBulkPayloadFromFileViaDirectImport<TResponse>(params: Readonly<{
    machineId: string;
    serverId?: string | null;
    accountId?: string;
    callAdmittedAction?: Parameters<typeof prepareDirectImportSession>[0]['callAdmittedAction'];
    accountLifetime?: ServerAccountScopeLifetime;
    onRecoverySettled?: () => void;
    fileReader: BulkTransferFileReader;
    request?: DirectTransferImportOpenRequest;
    preparedImport?: Parameters<typeof prepareDirectImportSession>[0]['preparedImport'];
    parseFinalizeResponse?: ((response: Extract<DirectTransferImportFinalizeResponse, { success: true }>) => TResponse | null) | null;
    timeoutMs?: number | null;
    signal?: AbortSignal | null;
    onProgress?: ((progress: Readonly<{ uploadedBytes: number; totalBytes: number }>) => void) | null;
    httpOriginOverride?: string | null;
    /**
     * Carrier acquisition pinned to the caller's selected machine/server route.
     * Its cancellation scope travels with each invocation: the live prepare
     * passes this operation's signal, the deferred finalize recovery passes
     * none.
     */
    acquirePreparedCarrier?: ((prepared: Readonly<{ operationId: string; signal?: AbortSignal }>) => Promise<MachineCarrierHttpLease | null>) | null;
}>): Promise<TResponse | BulkTransferFailureResponse | TransferFinalizeRecoveryFailure<TResponse>> {
    const prepared = await prepareDirectImportSession({
        machineId: params.machineId,
        ...(typeof params.serverId === 'string' ? { serverId: params.serverId } : {}),
        ...(params.accountId ? { accountId: params.accountId } : {}),
        request: params.request,
        preparedImport: params.preparedImport,
        callAdmittedAction: params.callAdmittedAction,
        timeoutMs: params.timeoutMs ?? null,
        signal: params.signal ?? null,
        httpOriginOverride: params.httpOriginOverride ?? null,
        acquirePreparedCarrier: params.acquirePreparedCarrier ?? null,
    });
    if (prepared.success !== true) {
        if (prepared.error === 'Direct import endpoints unavailable') {
            return { success: false, error: 'Direct import upload unavailable' };
        }
        return prepared;
    }

    try {
    let lastFailure: BulkTransferFailureResponse | null = null;
    let didFinalizeSession = false;
    let nextChunkIndex = 0;
    const writer = createDirectImportChunkWriter(prepared.session);
    try {
        for (const [candidateIndex, baseUrl] of prepared.session.baseUrls.entries()) {
            const hasMoreCandidates = candidateIndex + 1 < prepared.session.baseUrls.length;
            let requestingPeer = false;
            try {
                let finalizeRecoveryFailure: TransferFinalizeRecoveryFailure<TResponse> | null = null;
                const result = await uploadInChunks<
                    Readonly<{
                        success: true;
                        uploadId: string;
                        chunkSizeBytes: number;
                        recipientPublicKeyBase64: string;
                        expiresAt: number;
                    }>,
                    Readonly<{ success: boolean; error?: string }>,
                    Readonly<{ success: true; parsedResponse: TResponse }> | BulkTransferFailureResponse,
                    Readonly<{ index: number; payloadBase64: string; encryptedDataKeyEnvelopeBase64?: string }>
                >({
                    totalBytes: params.fileReader.sizeBytes,
                    initialChunkIndex: nextChunkIndex,
                    readBytes: async (offset, length) => {
                        requestingPeer = false;
                        return await params.fileReader.readBytes(offset, length);
                    },
                    init: async () => ({
                        success: true,
                        uploadId: prepared.session.uploadId,
                        chunkSizeBytes: prepared.session.chunkSizeBytes,
                        recipientPublicKeyBase64: prepared.session.recipientPublicKeyBase64,
                        expiresAt: prepared.session.expiresAt,
                    }),
                    prepareChunk: async ({ index, bytes }) => ({ index, ...await writer.prepareChunk(index, bytes) }),
                    sendChunk: async (request) => {
                        requestingPeer = true;
                        const response = await sendDirectImportChunk({
                            baseUrl,
                            index: request.index,
                            payloadBase64: request.payloadBase64,
                            encryptedDataKeyEnvelopeBase64: request.encryptedDataKeyEnvelopeBase64,
                            timeoutMs: params.timeoutMs ?? null,
                            signal: params.signal ?? null,
                            request: prepared.session.request,
                            carrierKind: prepared.session.carrierKind,
                        });
                        requestingPeer = false;
                        if (response.success === true) {
                            nextChunkIndex = request.index + 1;
                        }
                        return response;
                    },
                    finalize: async () => {
                        const start = await writer.prepareFinalize();
                        requestingPeer = true;
                        const finalizeResponse = await finalizeDirectImportSession({
                            baseUrl,
                            ...(start ? { start } : {}),
                            timeoutMs: params.timeoutMs ?? null,
                            signal: params.signal ?? null,
                            request: prepared.session.request,
                            carrierKind: prepared.session.carrierKind,
                        });
                        requestingPeer = false;
                        if (finalizeResponse.success !== true) {
                            if (
                                finalizeResponse.errorCode
                                === DIRECT_IMPORT_REMOTE_COMMITTED_RESULT_UNUSABLE_ERROR_CODE
                            ) {
                                didFinalizeSession = true;
                            }
                            if (
                                finalizeResponse.errorCode
                                === TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE
                                && finalizeResponse.keepSession === true
                            ) {
                                const parseFinalizeResponse = (
                                    response: Extract<DirectTransferImportFinalizeResponse, { success: true }>,
                                ): TResponse | null => {
                                    if (params.parseFinalizeResponse) {
                                        return params.parseFinalizeResponse(response);
                                    }
                                    return {
                                        success: true,
                                        path: response.finalized.path,
                                        sizeBytes: response.finalized.sizeBytes,
                                        sha256: response.sha256,
                                    } as TResponse;
                                };
                                finalizeRecoveryFailure = {
                                    success: false,
                                    error: finalizeResponse.error,
                                    errorCode: TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE,
                                    recovery: createDirectTransferFinalizeRecovery({
                                        machineId: params.machineId,
                                        accountId: params.accountId,
                                        accountLifetime: params.accountLifetime,
                                        onSettled: params.onRecoverySettled,
                                        ...(typeof params.serverId === 'string'
                                            ? { serverId: params.serverId }
                                            : {}),
                                        uploadId: prepared.session.uploadId,
                                        filesystemRootPath: prepared.session.filesystemRootPath,
                                        preparedCapabilityOnly: prepared.session.preparedCapabilityOnly,
                                        baseUrl,
                                        // Custody is handed back below, so every
                                        // retry reacquires the same pinned
                                        // machine/server carrier for itself.
                                        acquireCarrier: params.acquirePreparedCarrier ?? null,
                                        expiresAt: finalizeResponse.expiresAt
                                            ?? prepared.session.expiresAt,
                                        timeoutMs: params.timeoutMs ?? null,
                                        parseFinalizeResponse,
                                    }),
                                } satisfies TransferFinalizeRecoveryFailure<TResponse>;
                                return finalizeRecoveryFailure;
                            }
                            return {
                                success: false,
                                error: finalizeResponse.error ?? 'Direct import finalize failed',
                                ...(typeof finalizeResponse.errorCode === 'string'
                                    ? { errorCode: finalizeResponse.errorCode }
                                    : {}),
                            } as BulkTransferFailureResponse;
                        }
                        didFinalizeSession = true;

                        let parsedResponse: TResponse | null;
                        try {
                            parsedResponse = params.parseFinalizeResponse
                                ? params.parseFinalizeResponse(finalizeResponse)
                                : {
                                    success: true,
                                    path: finalizeResponse.finalized.path,
                                    sizeBytes: finalizeResponse.finalized.sizeBytes,
                                    sha256: finalizeResponse.sha256,
                                } as TResponse;
                        } catch {
                            parsedResponse = null;
                        }
                        if (parsedResponse === null) {
                            return {
                                success: false,
                                error: 'Direct import finalize committed but returned an unusable result',
                                errorCode: DIRECT_IMPORT_REMOTE_COMMITTED_RESULT_UNUSABLE_ERROR_CODE,
                            } satisfies BulkTransferFailureResponse;
                        }

                        return {
                            success: true,
                            parsedResponse,
                        };
                    },
                    onProgress: params.onProgress ?? null,
                    signal: params.signal ?? null,
                });

                if (result.success === true) {
                    return result.parsedResponse;
                }
                if (
                    result.errorCode === TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE
                    && finalizeRecoveryFailure
                ) {
                    return finalizeRecoveryFailure;
                }
                lastFailure = result;
                if (
                    result.errorCode
                    === DIRECT_IMPORT_REMOTE_COMMITTED_RESULT_UNUSABLE_ERROR_CODE
                    || result.errorCode
                    === TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE
                ) {
                    return result;
                }
                if (
                    result.errorCode
                    === DIRECT_IMPORT_FINALIZE_OUTCOME_INDETERMINATE_ERROR_CODE
                ) {
                    break;
                }
                // A valid application response is authoritative for this
                // prepared transfer. Trying another transport endpoint cannot
                // turn authorization, protocol, or integrity rejection into a
                // success and risks replaying work the peer already accepted.
                break;
            } catch (error) {
                // Endpoint retryability only identifies transport failure while
                // requesting the peer. Local readers/crypto can throw the same
                // error text, and authoritative responses retain their own cause.
                const transportFailure = requestingPeer && isRetryableDirectTransferEndpointError(error);
                const cause = prepared.session.releaseCarrier && !params.signal?.aborted && transportFailure
                    ? createMachineCarrierTransportFailure(error) : error;
                const causeCode = readTransferFailureCode(cause);
                lastFailure = {
                    success: false,
                    error: cause instanceof Error ? cause.message : 'Direct import upload unavailable',
                    ...(causeCode ? { errorCode: causeCode } : {}),
                };
                if (
                    params.signal?.aborted
                    || !hasMoreCandidates
                    || !transportFailure
                ) {
                    break;
                }
            }
        }

        lastFailure ??= {
            success: false,
            error: 'Direct import upload unavailable',
        };
    } catch (error) {
        const errorCode = readTransferFailureCode(error);
        lastFailure = {
            success: false,
            error: error instanceof Error ? error.message : 'Direct import upload unavailable',
            ...(errorCode ? { errorCode } : {}),
        };
    }

    if (!didFinalizeSession) {
        // The prepared session expires on its own, so a cleanup that also fails never replaces the failure the
        // person needs: why the upload ended, not why its cleanup did.
        const cleanup = await abortOwnedDirectImportSession({
            machineId: params.machineId,
            ...(typeof params.serverId === 'string' ? { serverId: params.serverId } : {}),
            ...(params.accountId ? { accountId: params.accountId } : {}),
            uploadId: prepared.session.uploadId,
            preparedSession: prepared.session,
            filesystemRootPath: prepared.session.filesystemRootPath,
            preparedCapabilityOnly: prepared.session.preparedCapabilityOnly,
            timeoutMs: params.timeoutMs ?? null,
        });
        if (cleanup && lastFailure) lastFailure = { ...lastFailure, cleanupError: cleanup.error };
    }

    return lastFailure ?? {
        success: false,
        error: 'Direct import upload unavailable',
    };
    } finally {
        // Hand carrier custody back to the native transfer lease owner. A failed
        // release stays retained and retryable there, so this helper neither
        // retries it nor downgrades an already completed upload.
        await Promise.resolve(prepared.session.releaseCarrier?.()).catch(() => undefined);
    }
}
