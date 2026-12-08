import { afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

const prepareImportSessionMock = vi.hoisted(() => vi.fn());
const resolveMachineCarrierRouteMock = vi.hoisted(() => vi.fn());
const writerActivation = vi.hoisted(() => ({ enabled: false }));
vi.mock('@happier-dev/protocol/crypto/pqcWriterActivation', () => ({
    get pqcWriterActivationEnabled() { return writerActivation.enabled; },
}));

// The Home profile and credential stores are device persistence boundaries;
// captureLazyActionAccountContext and its actual lifetime remain real.
vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
    const { createPartialServerProfilesModuleMock } = await import('@/dev/testkit/mocks/serverProfiles');
    return await createPartialServerProfilesModuleMock(importOriginal, { profiles: [
        { id: 'server-1', serverUrl: 'https://server-1.example.test' },
        { id: 'server-2', serverUrl: 'https://server-2.example.test' },
    ] });
});
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/auth/storage/tokenStorage')>(),
    TokenStorage: { getCredentialsForServerUrl: async () => ({ token: `header.${btoa(JSON.stringify({ sub: 'account-original' }))}.signature` }) },
}));

// Machine RPC and the carrier route/lease are the genuine network and
// transport boundaries of this owner; prepare, chunking, finalize, and the
// finalize-recovery continuation below stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/guardedMachineRpc', () => ({
    callGuardedMachineRpcWithPolicy: async (params: { method: string; payload: { input?: { source?: { sourceId: string } } } }) => {
        const result = await prepareImportSessionMock(params);
        if (params.method === 'daemon.filesystem.upload' && result?.success === true && typeof result.uploadId === 'string') {
            const { success: _success, ...prepared } = result;
            return { success: true, status: 'accepted', operationId: 'upload-operation', sourceId: params.payload.input?.source?.sourceId, prepared };
        }
        return result;
    },
}));
// The carrier copy is restated instead of re-exported from the real module:
// loading it inside the factory rebinds the unmocked route resolution for the
// modules this graph already pulled in.
vi.mock('./machineCarrierHttpLease', () => ({
    MACHINE_CARRIER_INTERRUPTED_TRANSFER_ERROR: 'The direct machine connection was interrupted. Retry the transfer.',
    MACHINE_CARRIER_REQUIRED_TRANSFER_ERROR: 'A machine connection is required.',
    MACHINE_CARRIER_UNAVAILABLE_ERROR_CODE: 'machine_carrier_unavailable',
    MACHINE_CARRIER_TRANSPORT_FAILED_ERROR_CODE: 'machine_carrier_transport_failed',
    rebaseMachineCarrierHttpEndpoint: () => {
        throw new Error('a selected browser stream carrier never rebases a native loopback origin');
    },
    resolveMachineCarrierRoute: (...args: unknown[]) => resolveMachineCarrierRouteMock(...args),
}));

import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { isTransferFinalizeRecoveryFailure } from './directTransferFinalizeRecovery';
import { uploadBulkPayloadFromFileViaMachineCarrier } from './uploadBulkPayloadFromFileViaMachineCarrier';
import { callAdmittedFilesystemTransferActionRpc } from './filesystemTransferActionClient';
import { createFiniteTransferRecipient, openFiniteTransfer } from './transferChunkEncryption';

type FileUploadResponse = Readonly<{
    success: true;
    path: string;
    sizeBytes: number;
    sha256: string;
}>;

describe('uploadBulkPayloadFromFileViaMachineCarrier', () => {
    afterEach(() => {
        prepareImportSessionMock.mockReset();
        resolveMachineCarrierRouteMock.mockReset();
        resetRuntimeFetch();
        writerActivation.enabled = false;
    });

    it.each([
        { kind: 'filesystem', sizeBytes: 0, admitted: false },
        { kind: 'filesystem', sizeBytes: 1, admitted: false },
        { kind: 'filesystem', sizeBytes: 1, admitted: true },
        { kind: 'attachment', sizeBytes: 1, admitted: true },
    ])('refuses a protected $sizeBytes-byte $kind upload with a predecessor recipient (admitted: $admitted)', async ({ kind, sizeBytes, admitted }) => {
        writerActivation.enabled = true;
        let sessionActive = false;
        const effects: string[] = [];
        prepareImportSessionMock.mockImplementation(async ({ method, payload }) => {
            if (kind === 'attachment' && method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_ABORT && payload.uploadId === 'protected-upload') {
                effects.push('abort-via-rpc');
                sessionActive = false;
                return { success: true, aborted: true };
            }
            if (method === (kind === 'filesystem' ? RPC_METHODS.DAEMON_FILESYSTEM_UPLOAD : RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_PREPARE)) {
                sessionActive = true;
                return {
                    success: true, uploadId: 'protected-upload', destDisplayPath: '/repo/protected.bin',
                    expectedSizeBytes: sizeBytes, chunkSizeBytes: 1,
                    recipientPublicKeyBase64: Buffer.alloc(32, 7).toString('base64'), expiresAt: 5_000,
                    endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:46001/machine-transfers/direct/imports/protected-upload', expiresAt: 5_000 }],
                };
            }
            throw new Error(`unexpected Machine action ${method}`);
        });
        resolveMachineCarrierRouteMock.mockResolvedValue({
            kind: 'iroh_peer', serverId: 'server-1', carrierKind: 'browser_stream',
            acquire: async () => ({
                kind: 'browser_stream' as const,
                ...(admitted ? { finiteAdmission: { homeId: 'server-1', accountId: 'account-original', grantId: 'upload' } } : {}),
                request: async (target: RequestInfo | URL) => {
                    const path = new URL(String(target)).pathname;
                    effects.push(path);
                    if (path.endsWith('/abort')) {
                        sessionActive = false;
                        return Response.json({ success: true });
                    }
                    return Response.json(String(target).includes('/finalize')
                        ? { success: true, finalized: { success: true, path: '/repo/protected.bin', sizeBytes }, sha256: 'sha256:accepted' }
                        : { success: true });
                },
                release: async () => { effects.push('release-carrier'); },
            }),
        });

        const result = await uploadBulkPayloadFromFileViaMachineCarrier<FileUploadResponse>({
            callAdmittedAction: callAdmittedFilesystemTransferActionRpc,
            machineId: 'machine-1', serverId: 'server-1',
            fileReader: {
                sizeBytes,
                readBytes: async () => { effects.push('read-bytes'); return Uint8Array.of(7); },
                close: async () => { effects.push('close-reader'); },
            },
            directImportRequest: kind === 'filesystem' ? {
                t: 'session_file_upload_v1', workingDirectory: '/repo',
                path: 'protected.bin', sizeBytes, overwrite: false,
            } : {
                t: 'session_attachment_upload_v1', workingDirectory: '/repo', sessionId: 'session-1',
                messageLocalId: 'message-1', fileName: 'protected.bin', sizeBytes,
                uploadLocation: 'workspace', workspaceRelativeDir: '.happier/attachments',
                vcsIgnoreStrategy: 'none', vcsIgnoreWritesEnabled: false,
            },
        });

        expect.soft(result).toMatchObject({ success: false, errorCode: 'machine_carrier_unavailable' });
        expect.soft(effects).toEqual([
            kind === 'filesystem' ? '/machine-transfers/direct/imports/protected-upload/abort' : 'abort-via-rpc',
            'release-carrier', 'close-reader',
        ]);
        expect(sessionActive).toBe(false);
    });

    it('serves and consumes the protected prepared import in the negotiated format', async () => {
        writerActivation.enabled = true;
        const uploadId = 'finite-browser-import';
        const admission = { homeId: 'server-1', accountId: 'account-original', grantId: 'browser-grant' };
        const recipient = await createFiniteTransferRecipient();
        const bytes = Uint8Array.of(0, 255, 13);
        const forwarded: Uint8Array[] = [];
        let reader: Awaited<ReturnType<typeof openFiniteTransfer>> | undefined;
        prepareImportSessionMock.mockResolvedValue({
            success: true, uploadId, destDisplayPath: '/repo/protected.bin', expectedSizeBytes: bytes.length, chunkSizeBytes: 2,
            recipientPublicKeyBase64: recipient.recipientPublicKeyBase64, expiresAt: 5_000,
            endpointCandidates: [{ kind: 'http', url: `http://127.0.0.1:46001/machine-transfers/direct/imports/${uploadId}`, expiresAt: 5_000 }],
        });
        resolveMachineCarrierRouteMock.mockResolvedValue({
            kind: 'iroh_peer', serverId: 'server-1', carrierKind: 'browser_stream',
            acquire: async () => ({
                kind: 'browser_stream' as const,
                finiteAdmission: admission,
                request: async (target: RequestInfo | URL, init: RequestInit) => {
                    const path = new URL(String(target)).pathname;
                    if (path.endsWith('/finalize')) {
                        expect(Buffer.concat(forwarded)).toEqual(Buffer.from(bytes));
                        return Response.json({ success: true, sha256: 'sha256:accepted',
                            finalized: { success: true, path: '/repo/protected.bin', sizeBytes: bytes.length } });
                    }
                    const sequence = Number(path.split('/').at(-1));
                    const chunk = JSON.parse(String(init.body));
                    if (sequence === 0) {
                        reader = await openFiniteTransfer({
                            context: { ...admission, transferId: uploadId, direction: 'upload' },
                            manifest: { transferId: uploadId, totalChunks: 2, sizeBytes: bytes.length,
                                encryptedDataKeyEnvelopeBase64: chunk.encryptedDataKeyEnvelopeBase64 },
                            recipient,
                        });
                    } else {
                        expect(chunk.encryptedDataKeyEnvelopeBase64).toBeUndefined();
                    }
                    if (!reader) throw new Error('The finite manifest must precede its chunks');
                    forwarded.push(await reader.openChunk(sequence, chunk.payloadBase64));
                    return Response.json({ success: true });
                },
                release: async () => {},
            }),
        });
        const result = await uploadBulkPayloadFromFileViaMachineCarrier<FileUploadResponse>({
            callAdmittedAction: callAdmittedFilesystemTransferActionRpc,
            machineId: 'machine-1', serverId: 'server-1',
            fileReader: {
                sizeBytes: bytes.length,
                readBytes: async (offset, length) => bytes.subarray(offset, offset + length),
                close: async () => {},
            },
            directImportRequest: { t: 'session_file_upload_v1', workingDirectory: '/repo',
                path: 'protected.bin', sizeBytes: bytes.length, overwrite: false },
        });
        expect(result).toMatchObject({ success: true, path: '/repo/protected.bin', sizeBytes: bytes.length });
        expect(forwarded).toHaveLength(2);
    });

    it('scopes the finalize-recovery carrier acquisition to the recovery instead of the completed upload', async () => {
        const batch = new AbortController();
        const acquisitionSignals: Array<AbortSignal | undefined> = [];
        const finalizeCalls: string[] = [];
        const liveLeases = new Set<number>();
        let acquiredCount = 0;

        setRuntimeFetch(async () => {
            throw new Error('native fetch must not carry a selected browser machine transfer');
        });

        resolveMachineCarrierRouteMock.mockResolvedValue({
            kind: 'iroh_peer',
            serverId: 'server-1',
            carrierKind: 'browser_stream',
            acquire: async (input: Readonly<{ operationId: string; signal?: AbortSignal }>) => {
                acquisitionSignals.push(input.signal);
                if (input.signal?.aborted) {
                    // Mirrors the production browser carrier: an already aborted
                    // signal rejects the stream acquisition before admission.
                    throw Object.assign(
                        new Error('The direct machine connection was interrupted. Retry the transfer.'),
                        { errorCode: 'machine_carrier_transport_failed' },
                    );
                }
                acquiredCount += 1;
                const leaseNumber = acquiredCount;
                liveLeases.add(leaseNumber);
                return {
                    kind: 'browser_stream' as const,
                    request: async (requested: RequestInfo | URL) => {
                        if (!liveLeases.has(leaseNumber)) {
                            throw new Error('released browser machine stream');
                        }
                        const url = String(requested);
                        if (!url.includes('/finalize')) {
                            return new Response(JSON.stringify({ success: true }), {
                                status: 200,
                                headers: { 'content-type': 'application/json' },
                            });
                        }
                        finalizeCalls.push(`lease-${leaseNumber} ${url}`);
                        if (finalizeCalls.length === 1) {
                            return new Response(JSON.stringify({
                                success: false,
                                error: 'Finalize recovery is required',
                                errorCode: 'TRANSFER_FINALIZE_RECOVERY_REQUIRED',
                                keepSession: true,
                            }), { status: 500, headers: { 'content-type': 'application/json' } });
                        }
                        return new Response(JSON.stringify({
                            success: true,
                            finalized: { success: true, path: '/repo/browser.bin', sizeBytes: 1 },
                            sha256: 'sha256:browser-recovered',
                        }), { status: 200, headers: { 'content-type': 'application/json' } });
                    },
                    release: async () => {
                        liveLeases.delete(leaseNumber);
                    },
                };
            },
        });

        prepareImportSessionMock.mockResolvedValue({
            success: true,
            uploadId: 'browser-batch-recovery-1',
            destDisplayPath: '/repo/browser.bin',
            expectedSizeBytes: 1,
            chunkSizeBytes: 1,
            recipientPublicKeyBase64: Buffer.alloc(32, 7).toString('base64'),
            expiresAt: 5_000,
            endpointCandidates: [{
                kind: 'http',
                url: 'http://127.0.0.1:46001/machine-transfers/direct/imports/browser-batch-recovery-1?grant=kept',
                expiresAt: 5_000,
            }],
        });

        const result = await uploadBulkPayloadFromFileViaMachineCarrier<FileUploadResponse>({
            // This owner regression exercises an already admitted byte phase.
            callAdmittedAction: callAdmittedFilesystemTransferActionRpc,
            machineId: 'machine-1',
            serverId: 'server-1',
            fileReader: {
                sizeBytes: 1,
                readBytes: async () => new Uint8Array([7]),
                close: async () => undefined,
            },
            directImportRequest: {
                t: 'session_file_upload_v1',
                workingDirectory: '/repo',
                path: '/repo/browser.bin',
                sizeBytes: 1,
                overwrite: true,
            },
            signal: batch.signal,
        });

        if (!isTransferFinalizeRecoveryFailure<FileUploadResponse>(result)) {
            throw new Error(`expected a finalize recovery continuation, received ${JSON.stringify(result)}`);
        }
        const { userRequestLeaseOwner } = await import('@/sync/runtime/connectivity/userRequestLease');
        expect(userRequestLeaseOwner.hasActiveLease()).toBe(false);
        expect(liveLeases.size).toBe(0);

        // Another file of the same workspace batch fails and cancels the shared
        // controller while this continuation still owns the nondismissible
        // recovery modal. The staged session stays actionable.
        batch.abort(new Error('another upload in the batch failed'));
        expect(result.recovery.isActionable()).toBe(true);

        await expect(result.recovery.invoke('retry_finalize')).resolves.toEqual({
            status: 'finalized',
            response: {
                success: true,
                path: '/repo/browser.bin',
                sizeBytes: 1,
                sha256: 'sha256:browser-recovered',
            },
        });
        // The live upload keeps this operation's cancellation; the deferred
        // recovery acquisition never carries the completed batch signal.
        expect(acquisitionSignals[0]?.aborted).toBe(true);
        expect(acquisitionSignals).toHaveLength(2);
        expect(acquisitionSignals[1]).not.toBe(acquisitionSignals[0]);
        expect(acquisitionSignals[1]?.aborted ?? false).toBe(false);
        expect(finalizeCalls).toEqual([
            'lease-1 http://127.0.0.1:46001/machine-transfers/direct/imports/browser-batch-recovery-1/finalize?grant=kept',
            'lease-2 http://127.0.0.1:46001/machine-transfers/direct/imports/browser-batch-recovery-1/finalize?grant=kept',
        ]);
        expect(liveLeases.size).toBe(0);
    });
});
