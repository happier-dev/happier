import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@/encryption/base64';
import { createMachineCarrierServerRpcRequester } from './machineCarrierServerRpc';
import { prepareDirectImportSession, sendDirectImportChunk } from './directTransferImportClient';
import { downloadBulkJsonPayloadViaDirectExport } from './directTransferExportDownload';
import { createTransferManifestHasher } from './transferManifestHasher';
import { createFiniteTransferRecipient, startFiniteTransfer } from './transferChunkEncryption';

const mocks = vi.hoisted(() => ({
    callGuardedMachineRpcWithPolicy: vi.fn(),
    machineRpcWithServerScope: vi.fn(),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/guardedMachineRpc', () => ({
    callGuardedMachineRpcWithPolicy: (...args: unknown[]) => mocks.callGuardedMachineRpcWithPolicy(...args),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (...args: unknown[]) => mocks.machineRpcWithServerScope(...args),
}));

describe('overlapped prepare + server_rpc / acquireHome capability id binding (BL232b Blocking #2)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('rebinds server_rpc capability id to the daemon-minted uploadId for overlapped directTransferImportClient', async () => {
        const daemonUploadId = 'upload-daemon-123';
        mocks.callGuardedMachineRpcWithPolicy.mockResolvedValue({
            success: true,
            uploadId: daemonUploadId,
            destDisplayPath: '/tmp/file.txt',
            expectedSizeBytes: 5,
            chunkSizeBytes: 1024,
            recipientPublicKeyBase64: (await createFiniteTransferRecipient()).recipientPublicKeyBase64,
            expiresAt: Date.now() + 60_000,
            endpointCandidates: [
                {
                    kind: 'http',
                    url: `http://127.0.0.1:48123/machine-transfers/direct/imports/${encodeURIComponent(daemonUploadId)}`,
                    expiresAt: Date.now() + 60_000,
                },
            ],
        });
        mocks.machineRpcWithServerScope.mockResolvedValue({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true }),
        });

        // Simulates both resolveMachineCarrierRoute server_rpc and iroh_peer -> acquireHome fallback.
        const acquirePreparedCarrier = vi.fn(async ({ operationId }: Readonly<{ operationId: string }>) => {
            let boundOperationId = operationId;
            return {
                kind: 'server_rpc' as const,
                get finiteAdmission() { return { homeId: 'server-1', accountId: 'account-1', grantId: boundOperationId }; },
                request: createMachineCarrierServerRpcRequester({
                    machineId: 'machine-1',
                    serverId: 'server-1',
                    operationId: boundOperationId,
                    resolveOperationId: () => boundOperationId,
                }),
                bindOperationId: (id: string) => { boundOperationId = id; },
                release: async () => undefined,
            };
        });

        const prepared = await prepareDirectImportSession({
            machineId: 'machine-1',
            serverId: 'server-1',
            request: {
                t: 'session_attachment_upload_v1',
                workingDirectory: '/repo',
                workspaceRootPath: '/repo',
                sessionId: 'hosted-session',
                messageLocalId: 'msg-1',
                fileName: 'file.txt',
                sizeBytes: 5,
                uploadLocation: 'workspace',
                workspaceRelativeDir: '.happier/uploads',
                vcsIgnoreStrategy: 'none',
                vcsIgnoreWritesEnabled: false,
            },
            acquirePreparedCarrier,
        });

        expect(prepared.success).toBe(true);
        if (!prepared.success) return;

        // Chunk request succeeds against the real daemon-minted uploadId.
        const chunkRes = await sendDirectImportChunk({
            baseUrl: prepared.session.baseUrls[0]!,
            index: 0,
            payloadBase64: Buffer.from('hello').toString('base64'),
            encryptedDataKeyEnvelopeBase64: Buffer.alloc(16, 1).toString('base64'),
            request: prepared.session.request,
            carrierKind: prepared.session.carrierKind,
        });
        expect(chunkRes).toEqual({ success: true });
        expect(acquirePreparedCarrier).toHaveBeenCalledTimes(1);

        // Genuine capability mismatch is still strictly rejected!
        await expect(sendDirectImportChunk({
            baseUrl: 'http://127.0.0.1:48123/machine-transfers/direct/imports/wrong-upload-id',
            index: 0,
            payloadBase64: Buffer.from('hello').toString('base64'),
            encryptedDataKeyEnvelopeBase64: Buffer.alloc(16, 1).toString('base64'),
            request: prepared.session.request,
            carrierKind: prepared.session.carrierKind,
        })).rejects.toThrow('Prepared transfer phase does not match its capability');
    });

    it('rebinds server_rpc capability id to the daemon-minted transferId for overlapped directTransferExportDownload', async () => {
        const daemonTransferId = 'transfer-daemon-456';
        const encodedTransferId = encodeBase64(new TextEncoder().encode(daemonTransferId), 'base64url');
        const payloadBytes = new TextEncoder().encode(JSON.stringify({ ok: true, value: 42 }));
        const hasher = createTransferManifestHasher();
        hasher.update(payloadBytes);
        const manifestHash = hasher.digestManifestHash();

        mocks.callGuardedMachineRpcWithPolicy.mockResolvedValue({
            success: true,
            transferId: daemonTransferId,
            sizeBytes: payloadBytes.byteLength,
            expiresAt: Date.now() + 60_000,
            endpointCandidates: [
                {
                    kind: 'http',
                    url: `http://127.0.0.1:48123/machine-transfers/direct/${encodedTransferId}`,
                    authorizationToken: 'export-token-1',
                    expiresAt: Date.now() + 60_000,
                },
            ],
        });

        let sender: Awaited<ReturnType<typeof startFiniteTransfer>> | undefined;
        mocks.machineRpcWithServerScope.mockImplementation(async ({ payload }: { payload: { path: string; recipientPublicKeyBase64?: string } }) => {
            if (payload.path.endsWith('/open')) {
                sender = await startFiniteTransfer({
                    context: { homeId: 'server-1', accountId: 'account-1', grantId: daemonTransferId, transferId: daemonTransferId, direction: 'download' },
                    manifest: { transferId: daemonTransferId, manifestHash, totalChunks: 1, sizeBytes: payloadBytes.byteLength },
                    recipientPublicKeyBase64: payload.recipientPublicKeyBase64!,
                });
                return {
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify(sender.manifest),
                };
            }
            if (!sender) throw new Error('The export must be opened before its chunk');
            return {
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    kind: 'chunk',
                    transferId: daemonTransferId,
                    sequence: 0,
                    payloadBase64: await sender.sealChunk(0, payloadBytes),
                }),
            };
        });

        // Simulates resolveMachineCarrierRoute server_rpc / acquireHome fallback with bindOperationId.
        const release = vi.fn(async () => undefined);
        const acquirePreparedCarrier = vi.fn(async ({ operationId }: Readonly<{ operationId: string }>) => {
            let boundOperationId = operationId;
            return {
                kind: 'server_rpc' as const,
                get finiteAdmission() { return { homeId: 'server-1', accountId: 'account-1', grantId: boundOperationId }; },
                request: createMachineCarrierServerRpcRequester({
                    machineId: 'machine-1',
                    serverId: 'server-1',
                    operationId: boundOperationId,
                    resolveOperationId: () => boundOperationId,
                }),
                bindOperationId: (id: string) => { boundOperationId = id; },
                release,
            };
        });

        const result = await downloadBulkJsonPayloadViaDirectExport<{ ok: boolean; value: number }>({
            machineId: 'machine-1',
            serverId: 'server-1',
            request: { t: 'prompt_asset_download_v1', path: '/repo/prompt.json' },
            parsePayload: (v) => v as { ok: boolean; value: number },
            acquirePreparedCarrier,
        });

        expect(result).toEqual({ ok: true, payload: { ok: true, value: 42 } });
        expect(acquirePreparedCarrier).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledTimes(1);
    });
});
