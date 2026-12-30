import { Platform } from 'react-native';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { socketRpcCodec } from '@happier-dev/sync-client';
import type { FileDownloadResultV1 } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { RegistrySkillFilesPayloadV1Schema } from '@happier-dev/protocol/registries';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE, RpcError } from '@happier-dev/protocol/rpcErrors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { t } from '@/text';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { resetRuntimeFetch, runtimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createBrowserIrohHttpConnectionRequester } from '@/sync/runtime/browserIroh/homeTunnelHttp';
import {
    readRetainedIrohMachineTransferLeaseIds,
    releaseRetainedIrohMachineTransferLeases,
    startIrohMachineTransferTunnel,
} from '@/sync/runtime/nativeIrohTunnels/machineTransferLifecycle';

import { createFiniteTransferRecipient, openFiniteTransfer, startFiniteTransfer } from './finiteTransferCrypto';
import { createBufferedTransferDestination } from '../carriers/createBufferedTransferDestination';
import { downloadBulkPayloadViaDirectExportToDestination as downloadAdmittedBytes, downloadBulkJsonPayloadViaDirectExport as downloadJsonBytes } from './directTransferExportDownload';
import { copyPreparedFilesystemFile as copyAdmittedBytes } from './preparedFilesystemCopy';
import { callAdmittedFilesystemTransferActionRpc } from './filesystemTransferActionClient';
import { resolveDirectTransferRequestTimeoutMs } from './directTransferRequestDeadline';
import { MACHINE_CARRIER_REQUIRED_TRANSFER_ERROR, MACHINE_CARRIER_UNAVAILABLE_ERROR_CODE } from './machineCarrierHttpLease';


const callGuardedMachineRpcWithPolicyMock = vi.hoisted(() => vi.fn());
const runtimeFetchMock = vi.hoisted(() => vi.fn());
const convertedWorkspaceFixtures = vi.hoisted(() => new Set<string>());
const preparedSizes = vi.hoisted(() => new Map<string, number>());
const workspaceCompletionRequests = vi.hoisted(() => new Map<string, unknown>());

// These transport tests start after containing Action admission; UI policy is
// exercised with real Home/Account composition in workspaceFileSystem/actionAdmission.test.ts.
const downloadBulkPayloadViaDirectExportToDestination = (params: Parameters<typeof downloadAdmittedBytes>[0]) =>
    downloadAdmittedBytes({ acquirePreparedCarrier: acquireFiniteCarrier, ...params, callAdmittedAction: callAdmittedFilesystemTransferActionRpc });
const downloadBulkJsonPayloadViaDirectExport: typeof downloadJsonBytes = params =>
    downloadJsonBytes({ acquirePreparedCarrier: acquireFiniteCarrier, ...params });
const copyPreparedFilesystemFile = (params: Parameters<typeof copyAdmittedBytes>[0]) =>
    copyAdmittedBytes({ ...params, callAdmittedAction: callAdmittedFilesystemTransferActionRpc });

const finiteAdmission = { homeId: 'home', accountId: 'account', grantId: 'verified-carrier-grant' };
type ExportRequest = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** What a case's own endpoint says about one chunk, before the daemon seals it. */
const exportChunk = (params: Readonly<{ transferId: string; sequence: number; payload: Uint8Array; recipientPublicKeyBase64?: string | null }>) =>
    ({ payloadBase64: encodeBase64(params.payload, 'base64'), encryptedDataKeyEnvelopeBase64: undefined });

/** Seals a case's plain manifest and chunks the way the exporting daemon does. */
function sealedExportRequest(respond: ExportRequest): ExportRequest {
    let sender: Awaited<ReturnType<typeof startFiniteTransfer>> | undefined;
    return async (input, init) => {
        const response = await respond(input, init);
        const { pathname } = new URL(String(input));
        if (!response.ok || pathname.includes('/imports/') || !/\/(?:open|chunks\/\d+)$/u.test(pathname)) return response;
        const body = await response.json();
        if (pathname.endsWith('/open')) {
            sender = await startFiniteTransfer({ context: { ...finiteAdmission, transferId: body.transferId, direction: 'download' },
                manifest: { transferId: body.transferId, totalChunks: body.totalChunks, sizeBytes: body.sizeBytes ?? preparedSizes.get(body.transferId), manifestHash: body.manifestHash },
                recipientPublicKeyBase64: new Headers(init?.headers).get('x-happier-transfer-recipient-public-key') ?? '' });
            return Response.json({ ...body, ...sender.manifest });
        }
        if (!sender) throw new Error('A chunk was requested before its manifest');
        return Response.json({ ...body, payloadBase64: await sender.sealChunk(body.sequence, decodeBase64(body.payloadBase64, 'base64')) });
    };
}

/** The admitted carrier every ordinary export travels over. */
const acquireFiniteCarrier = async () => ({ kind: 'browser_stream' as const, finiteAdmission, release: async () => {},
    request: sealedExportRequest(async (input, init) => await runtimeFetch(input, init)) });

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/guardedMachineRpc', () => ({
    callGuardedMachineRpcWithPolicy: async (params: { method: string; payload: { input?: { destination?: { destinationId: string } } } }) => {
        const result = await callGuardedMachineRpcWithPolicyMock(params);
        if (typeof result?.transferId === 'string') preparedSizes.set(result.transferId, result.sizeBytes);
        if (params.method === 'daemon.filesystem.download' && result?.success === true && typeof result.transferId === 'string') {
            const { success: _success, ...prepared } = result;
            convertedWorkspaceFixtures.add(prepared.transferId);
            return { success: true, status: 'accepted', operationId: 'download-operation', destinationId: params.payload.input?.destination?.destinationId,
                prepared: { manifestHash: `sha256:${'0'.repeat(64)}`, ...prepared } };
        }
        if (params.method === 'daemon.filesystem.transfer.cancel') return { success: true, aborted: true };
        return result;
    },
}));

beforeEach(() => {
    setRuntimeFetch((input, init) => {
        const url = String(input);
        if (url.includes('/complete') && Array.from(convertedWorkspaceFixtures).some(id => url.includes(id))) {
            const id = Array.from(convertedWorkspaceFixtures).find(id => url.includes(id))!;
            workspaceCompletionRequests.set(id, JSON.parse(String(init?.body)));
            return Promise.resolve(new Response(JSON.stringify({ success: true }), { headers: { 'content-type': 'application/json' } }));
        }
        return runtimeFetchMock(url, init);
    });
});

async function createManifestHash(payloadBytes: Uint8Array): Promise<string> {
    const digestSource = new Uint8Array(new ArrayBuffer(payloadBytes.byteLength));
    digestSource.set(payloadBytes);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', digestSource.buffer);
    return `sha256:${Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

describe('directTransferExportDownload', () => {
    afterEach(() => {

    });

    it.each(['native_http', 'browser_stream', 'server_rpc'] as const)('opens the finite export format served over a %s lease', async kind => {

        const transferId = 'finite-export';
        const admission = { homeId: 'home', accountId: 'account', grantId: 'verified-carrier-grant' };
        const payload = new TextEncoder().encode('{"finite":true}');
        const manifest = { transferId, totalChunks: 2, sizeBytes: payload.length, manifestHash: await createManifestHash(payload) };
        let sender: Awaited<ReturnType<typeof startFiniteTransfer>> | undefined;
        const phases: string[] = [];
        const expiresAt = Date.now() + 60_000;
        callGuardedMachineRpcWithPolicyMock.mockResolvedValue({ success: true, transferId, sizeBytes: payload.length,
            expiresAt, endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:46001/machine-transfers/direct/ZmluaXRlLWV4cG9ydA',
                authorizationToken: 'export-token', expiresAt }] });
        const request = async (target: RequestInfo | URL, init?: RequestInit) => {
            const phase = new URL(String(target)).pathname.split('/').pop()!;
            phases.push(phase);
            const recipient = new Headers(init?.headers).get('x-happier-transfer-recipient-public-key');
            if (phase === 'open') {
                sender = await startFiniteTransfer({ context: { ...admission, transferId, direction: 'download' }, manifest,
                    recipientPublicKeyBase64: recipient ?? '' });
                return Response.json(sender.manifest);
            }
            expect(recipient).toBeNull();
            if (!sender) throw new Error('Missing finite manifest');
            const sequence = Number(phase);
            const bytes = sequence === 0 ? payload.subarray(0, 5) : payload.subarray(5);
            return Response.json({ transferId, sequence, kind: 'chunk', payloadBase64: await sender.sealChunk(sequence, bytes) });
        };
        if (kind === 'native_http') runtimeFetchMock.mockImplementation(request);
        const lease = { finiteAdmission: admission, release: async () => {} };
        await expect(downloadBulkJsonPayloadViaDirectExport({ machineId: 'machine', request: { t: 'prompt_asset_download_v1', path: '/finite' },
            parsePayload: value => value, acquirePreparedCarrier: async () => kind === 'native_http'
                ? { ...lease, kind, localOrigin: 'http://127.0.0.1:46001' }
                : { ...lease, kind, request } })).resolves.toEqual({ ok: true, payload: { finite: true } });
        expect(phases).toEqual(['open', '0', '1']);
    });

    it.each(['web', 'android'] as const)('opens a finite manifest through the admitted worker policy on %s', async (platform) => {
        const originalPlatform = Platform.OS;
        Platform.OS = platform;
        vi.stubGlobal('__DEV__', false);
        try {

            const transferId = 'finite-export';
            const admission = { homeId: 'home', accountId: 'account', grantId: 'verified-carrier-grant' };
            const payload = new TextEncoder().encode('{"finite":true}');
            const manifest = { transferId, totalChunks: 2, sizeBytes: payload.length, manifestHash: await createManifestHash(payload) };
            let sender: Awaited<ReturnType<typeof startFiniteTransfer>> | undefined;
            const phases: string[] = [];
            const expiresAt = Date.now() + 60_000;
            callGuardedMachineRpcWithPolicyMock.mockResolvedValue({ success: true, transferId, sizeBytes: payload.length,
                expiresAt, endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:46001/machine-transfers/direct/ZmluaXRlLWV4cG9ydA',
                    authorizationToken: 'export-token', expiresAt }] });
            const result = await downloadBulkJsonPayloadViaDirectExport({ machineId: 'machine', request: { t: 'prompt_asset_download_v1', path: '/finite' },
                parsePayload: value => value, acquirePreparedCarrier: async () => ({ kind: 'browser_stream', finiteAdmission: admission,
                    release: async () => {}, request: async (target: RequestInfo | URL, init?: RequestInit) => {
                        const phase = new URL(String(target)).pathname.split('/').pop()!;
                        phases.push(phase);
                        const recipient = new Headers(init?.headers).get('x-happier-transfer-recipient-public-key');
                        if (phase === 'open') {
                            sender = await startFiniteTransfer({ context: { ...admission, transferId, direction: 'download' }, manifest,
                                recipientPublicKeyBase64: recipient ?? '' });
                            return Response.json(sender.manifest);
                        }
                        expect(recipient).toBeNull();
                        if (!sender) throw new Error('Missing finite manifest');
                        const sequence = Number(phase);
                        const bytes = sequence === 0 ? payload.subarray(0, 5) : payload.subarray(5);
                        return Response.json({ transferId, sequence, kind: 'chunk', payloadBase64: await sender.sealChunk(sequence, bytes) });
                    } }) });
            if (platform === 'android') {
                expect(result).toEqual({ ok: false, error: 'Native crypto worker is unavailable', errorCode: 'native_crypto_worker_unavailable' });
                expect(phases).toEqual(['open']);
            } else {
                expect(result).toEqual({ ok: true, payload: { finite: true } });
                expect(phases).toEqual(['open', '0', '1']);
            }

        } finally {
            Platform.OS = originalPlatform;
            vi.unstubAllGlobals();
        }
    });

    it('refuses to open protected export bytes without finite carrier admission', async () => {
        const expiresAt = Date.now() + 60_000;
        const request = vi.fn(async () => new Response(null, { status: 403 }));
        const release = vi.fn(async () => {});
        callGuardedMachineRpcWithPolicyMock.mockResolvedValue({
            success: true, transferId: 'missing-admission', sizeBytes: 1, expiresAt,
            endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:46001/machine-transfers/direct/bWlzc2luZy1hZG1pc3Npb24',
                authorizationToken: 'export-token', expiresAt }],
        });

        await expect(downloadBulkJsonPayloadViaDirectExport({
            machineId: 'machine', request: { t: 'prompt_asset_download_v1', path: '/finite' },
            parsePayload: value => value,
            acquirePreparedCarrier: async () => ({ kind: 'browser_stream', request, release }),
        })).resolves.toEqual({ ok: false, error: MACHINE_CARRIER_REQUIRED_TRANSFER_ERROR, errorCode: MACHINE_CARRIER_UNAVAILABLE_ERROR_CODE });
        expect(request).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledTimes(1);
    });

    it.each(['completed', 'integrity', 'cancelled', 'unknown'] as const)(
        'consumes an accepted contributed download receipt with destination settlement: %s', async outcome => {
            const bytes = new Uint8Array([0, 255, 128, 10]);
            const manifestHash = await createManifestHash(bytes);
            const expiresAt = Date.now() + 60_000;
            const cancellation = new AbortController();
            const events: string[] = [];
            const written: number[] = [];
            let encrypted: Awaited<ReturnType<typeof exportChunk>>;
            const receipt = { success: true, status: 'accepted', operationId: 'provider-operation', destinationId: 'held-destination',
                prepared: { transferId: 'provider-export', name: 'logs.zip', sizeBytes: bytes.length, manifestHash, expiresAt,
                    endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:46001/machine-transfers/direct/provider-export',
                        authorizationToken: 'held-token', expiresAt }] } } satisfies Extract<FileDownloadResultV1, { status: 'accepted' }>;
            const acquire = async () => ({ kind: 'browser_stream' as const, finiteAdmission, release: async () => { events.push('release'); },
                request: sealedExportRequest(async (input, init) => {
                    const url = new URL(String(input));
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer held-token');
                    if (url.pathname.endsWith('/complete')) {
                        const settlement: unknown = JSON.parse(String(init?.body));
                        expect(settlement).toMatchObject({ destinationId: receipt.destinationId, success: outcome === 'completed' || outcome === 'unknown' });
                        events.push('ack');
                        if (outcome === 'unknown') throw new Error('ACK lost');
                        return Response.json({ success: true });
                    }
                    if (url.pathname.endsWith('/open')) {
                        encrypted = await exportChunk({ transferId: receipt.prepared.transferId, sequence: 0,
                            payload: bytes, recipientPublicKeyBase64: new Headers(init?.headers).get('x-happier-transfer-recipient-public-key')! });
                        return Response.json({ transferId: receipt.prepared.transferId, totalChunks: 1, sizeBytes: bytes.length,
                            manifestHash: outcome === 'integrity' ? `sha256:${'0'.repeat(64)}` : manifestHash });
                    }
                    return Response.json({ transferId: receipt.prepared.transferId, kind: 'chunk', sequence: 0, ...encrypted! });
                }) });
            if (outcome === 'cancelled') cancellation.abort();
            const result = await downloadAdmittedBytes({ machineId: 'exact-machine', acceptedReceipt: receipt,
                destination: { writeBytes: async chunk => { written.push(...chunk); }, close: async () => { events.push('close'); },
                    cleanup: async () => { events.push('cleanup'); written.length = 0; } },
                acquirePreparedCarrier: acquire, acquireCleanupCarrier: acquire, signal: cancellation.signal });
            expect(callGuardedMachineRpcWithPolicyMock).not.toHaveBeenCalled();
            if (outcome === 'completed' || outcome === 'unknown') {
                expect(written).toEqual(Array.from(bytes));
                expect(events).toEqual(['close', 'ack', 'release']);
                expect(result).toMatchObject(outcome === 'completed' ? { ok: true, name: 'logs.zip', sizeBytes: bytes.length }
                    : { ok: false, errorCode: 'indeterminate' });
            } else {
                expect(result).toMatchObject({ ok: false });
                expect(written).toEqual([]);
                expect(events).toEqual(['cleanup', 'ack', 'release']);
            }
        });
    it('releases a caller-owned revision export when its download was cancelled before it starts', async () => {
        const cancellation = new AbortController(); cancellation.abort();
        callGuardedMachineRpcWithPolicyMock.mockResolvedValue({ success: true });
        const destination = createBufferedTransferDestination(4);
        const result = await downloadBulkPayloadViaDirectExportToDestination({ machineId: 'machine',
            request: { t: 'workspace_file_download_v1', workingDirectory: '/workspace', path: 'image.png', asZip: false },
            preparedExport: { transferId: 'revision-export', name: 'image.png', sizeBytes: 4,
                manifestHash: `sha256:${'a'.repeat(64)}`, expiresAt: Date.now() + 60_000, endpointCandidates: [] },
            releasePreparedExport: true, destination: destination.destination, signal: cancellation.signal });
        expect(result).toMatchObject({ ok: false });
        expect(callGuardedMachineRpcWithPolicyMock).toHaveBeenCalledWith(expect.objectContaining({
            method: 'daemon.directTransfer.export.release', payload: { transferId: 'revision-export' } }));
    });
    it('retains a typed Found source rejection through the existing prepare transport', async () => {
        callGuardedMachineRpcWithPolicyMock.mockResolvedValue({ success: false, error: 'Skill no longer found', code: 'not_found' });
        expect(await downloadBulkJsonPayloadViaDirectExport({ machineId: 'machine', request: {
            t: 'prompt_asset_download_v1', path: '/native/skills/removed',
        }, parsePayload: value => value })).toEqual({ ok: false, error: 'Skill no longer found', errorCode: 'not_found' });
    });
    it.each([
        { name: 'reopens only the original file capabilities after cancellation', cancelled: true },
        { name: 'keeps file copy completion when the native destination stop fails', cancelled: false },
    ])('$name', async ({ cancelled }) => {
        const cancellation = new AbortController();
        const bytes = new Uint8Array([0, 255, 128, 10]);
        const manifestHash = await createManifestHash(bytes);
        const recipient = await createFiniteTransferRecipient();
        const expiresAt = Date.now() + 60_000;
        let transferred: Uint8Array | undefined;
        let sourceClosed = false;
        let destinationAborted = false;
        let finalizedDestination = false;
        let stopAttempts = 0;
        const leaseId = 'file-copy-destination-lease';
        callGuardedMachineRpcWithPolicyMock.mockImplementation(async (params: { method: string; payload: { input: { destination?: { destinationId: string } } } }) => {
            if (params.method === 'daemon.filesystem.download') return { success: true, status: 'accepted', operationId: 'source-operation',
                destinationId: params.payload.input.destination!.destinationId,
                prepared: { transferId: 'file-export', name: 'binary', sizeBytes: bytes.length, manifestHash, expiresAt,
                    endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:46001/machine-transfers/direct/ZmlsZS1leHBvcnQ',
                        authorizationToken: 'file-export-token', expiresAt }] } };
            if (params.method !== 'daemon.filesystem.copy') throw new Error('Cleanup must not request another Action');
            return { success: true, status: 'accepted', operationId: 'destination-operation', sourceId: 'captured-source',
                prepared: { uploadId: 'file-import', destDisplayPath: '/destination/copy', expectedSizeBytes: bytes.length,
                    chunkSizeBytes: bytes.length, recipientPublicKeyBase64: recipient.recipientPublicKeyBase64, expiresAt,
                    endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:46001/machine-transfers/direct/imports/file-import', expiresAt }] } };
        });
        let encrypted: Awaited<ReturnType<typeof exportChunk>>;
        const respond: ExportRequest = async (input, init) => {
            const url = new URL(String(input));
            let response: unknown;
            if (url.pathname.endsWith('/open')) {
                encrypted = await exportChunk({ transferId: 'file-export', sequence: 0, payload: bytes,
                    recipientPublicKeyBase64: new Headers(init?.headers).get('x-happier-transfer-recipient-public-key')! });
                response = { transferId: 'file-export', totalChunks: 1, sizeBytes: bytes.length, manifestHash };
            } else if (url.pathname.includes('/imports/') && url.pathname.endsWith('/chunks/0')) {
                const body: unknown = JSON.parse(String(init?.body));
                if (!body || typeof body !== 'object' || !('payloadBase64' in body) || typeof body.payloadBase64 !== 'string'
                    || !('encryptedDataKeyEnvelopeBase64' in body) || typeof body.encryptedDataKeyEnvelopeBase64 !== 'string') throw new Error('Invalid byte envelope');
                const opened = await openFiniteTransfer({ context: { ...finiteAdmission, transferId: 'file-import', direction: 'upload' },
                    manifest: { transferId: 'file-import', totalChunks: 1, sizeBytes: bytes.length,
                        encryptedDataKeyEnvelopeBase64: body.encryptedDataKeyEnvelopeBase64 }, recipient });
                transferred = await opened.openChunk(0, body.payloadBase64);
                if (cancelled) cancellation.abort();
                response = { success: true };
            } else if (url.pathname.endsWith('/chunks/0')) response = { transferId: 'file-export', kind: 'chunk', sequence: 0, ...encrypted! };
            else if (url.pathname.endsWith('/finalize') && !cancelled) {
                finalizedDestination = true;
                response = { success: true, finalized: { success: true, path: '/destination/copy', sizeBytes: bytes.length },
                    sha256: manifestHash.slice('sha256:'.length) };
            }
            else if (url.pathname.endsWith('/abort')) { destinationAborted = true; response = { success: true, aborted: true }; }
            else if (url.pathname.endsWith('/complete')) {
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer file-export-token');
                expect(JSON.parse(String(init?.body))).toMatchObject({ success: !cancelled }); sourceClosed = true; response = { success: true };
            } else throw new Error('Unexpected file copy request');
            return Response.json(response);
        };
        const acquire = async ({ signal }: Readonly<{ signal?: AbortSignal }>) => {
            signal?.throwIfAborted();
            return { kind: 'browser_stream' as const, finiteAdmission, release: async () => {}, request: sealedExportRequest(async (input, init) => {
                signal?.throwIfAborted();
                return respond(input, init);
            }) };
        };
        const acquireNativeDestination = async () => {
            const lease = await startIrohMachineTransferTunnel({ endpointId: 'a'.repeat(64), handshakeJson: '{}' });
            return { kind: 'native_http' as const, ...lease, finiteAdmission };
        };
        if (!cancelled) {
            runtimeFetchMock.mockImplementation(respond);
            vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string) => {
                if (command === 'iroh_start_machine_tunnel') return { leaseId, localPort: 46002 };
                if (command !== 'iroh_stop_machine_tunnel') throw new Error(`Unexpected desktop command: ${command}`);
                stopAttempts++;
                if (stopAttempts === 1) throw new Error('Native destination stop failed');
            } });
        }
        try {
            const result = await copyPreparedFilesystemFile({ input: { kind: 'prepared_transfer',
                source: { kind: 'file', serverId: 'source-home', machineId: 'source', rootPath: '/source', path: 'binary',
                    sourceId: 'captured-source', sizeBytes: bytes.length, sha256: manifestHash.slice('sha256:'.length) },
                destination: { serverId: 'destination-home', machineId: 'destination', rootPath: '/destination', path: 'copy' },
                recursive: false, overwrite: false }, signal: cancellation.signal, acquireSourceCarrier: acquire,
                acquireDestinationCarrier: cancelled ? acquire : acquireNativeDestination });
            expect(transferred, JSON.stringify(result)).toEqual(bytes);
            expect(destinationAborted).toBe(cancelled);
            expect(sourceClosed).toBe(true);
            expect(finalizedDestination).toBe(!cancelled);
            expect(callGuardedMachineRpcWithPolicyMock.mock.calls.map(([call]) => call.method)).toEqual(['daemon.filesystem.download', 'daemon.filesystem.copy']);
            if (cancelled) {
                expect(result).toMatchObject({ success: false, status: 'cancelled' });
            } else {
                expect(readRetainedIrohMachineTransferLeaseIds()).toContain(leaseId);
                expect(result).toMatchObject({ success: true, status: 'completed', path: '/destination/copy', sizeBytes: bytes.length });
                await releaseRetainedIrohMachineTransferLeases();
                expect(readRetainedIrohMachineTransferLeaseIds()).not.toContain(leaseId);
            }
        } finally {
            if (!cancelled) {
                await releaseRetainedIrohMachineTransferLeases();
                vi.unstubAllGlobals();
            }
        }
    });
    it('settles a partial browser copy once when the source deadline closes the shared stream', async () => {
        const bytes = new Uint8Array([0, 255, 128, 10]);
        const manifestHash = await createManifestHash(bytes);
        const recipient = await createFiniteTransferRecipient();
        const expiresAt = Date.now() + 60_000;
        const endpointPath = '/machine-transfers/direct/ZmlsZS1leHBvcnQ';
        const sourceEndpoints = [`http://127.0.0.1:46001${endpointPath}`, `https://machine.example.ts.net/__happier/transfer${endpointPath}`];
        const imports: string[] = [];
        const releasedImports: string[] = [];
        const abortedImports: string[] = [];
        callGuardedMachineRpcWithPolicyMock.mockImplementation(async (params: { method: string; payload: { input: { destination?: { destinationId: string } } } }) => {
            if (params.method === 'daemon.filesystem.download') return { success: true, status: 'accepted', operationId: 'source-operation',
                destinationId: params.payload.input.destination!.destinationId,
                prepared: { transferId: 'file-export', name: 'binary', sizeBytes: bytes.length, manifestHash, expiresAt,
                    endpointCandidates: sourceEndpoints.map((url, index) => ({ kind: index === 0 ? 'http' : 'https', url,
                        authorizationToken: 'file-export-token', expiresAt })) } };
            if (params.method !== 'daemon.filesystem.copy') throw new Error('Unexpected copy Action');
            const uploadId = `file-import-${imports.length + 1}`;
            imports.push(uploadId);
            return { success: true, status: 'accepted', operationId: uploadId, sourceId: 'captured-source',
                prepared: { uploadId, destDisplayPath: '/destination/copy', expectedSizeBytes: bytes.length,
                    chunkSizeBytes: 2, recipientPublicKeyBase64: recipient.recipientPublicKeyBase64, expiresAt,
                    endpointCandidates: [{ kind: 'http', url: `http://127.0.0.1:46002/machine-transfers/direct/imports/${uploadId}`, expiresAt }] } };
        });
        const respond = sealedExportRequest(async input => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/open')) return Response.json({ transferId: 'file-export', totalChunks: 2, sizeBytes: bytes.length, manifestHash });
            if (path.endsWith('/chunks/0')) return Response.json({ transferId: 'file-export', kind: 'chunk', sequence: 0,
                ...exportChunk({ transferId: 'file-export', sequence: 0, payload: bytes.subarray(0, 2) }) });
            throw new Error(`Unexpected source wire request: ${path}`);
        });
        const prefix = createDeferred<Uint8Array>();
        const prefetch = createDeferred<void>();
        const eof = createDeferred<void>();
        const sourceRequests: string[] = [];
        const wireRequests: string[] = [];
        const endpointId = 'a'.repeat(64);
        let queued = new Uint8Array(0);
        const cancel = vi.fn(async () => { eof.resolve(); });
        const close = vi.fn(async () => {});
        const browser = createBrowserIrohHttpConnectionRequester({ expectedRemoteEndpointId: endpointId, stream: {
            streamId: 'stream', remoteEndpointId: endpointId, observedPath: 'relay', cancel, close, finishWrite: async () => {},
            read: async maxBytes => {
                if (!queued.length) { await eof.promise; return { bytes: queued, done: true }; }
                const next = queued.subarray(0, maxBytes);
                queued = queued.subarray(maxBytes);
                return { bytes: next, done: false };
            },
            write: async chunk => {
                const [head, ...lines] = new TextDecoder().decode(chunk).trim().split('\r\n');
                const [, path] = head!.split(' ');
                wireRequests.push(path!);
                if (path!.endsWith('/chunks/1')) { prefetch.resolve(); return; }
                const headers = new Headers(lines.map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]));
                const body = await (await respond(`http://127.0.0.1:46001${path}`, { headers })).text();
                queued = new TextEncoder().encode(`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${new TextEncoder().encode(body).length}\r\n\r\n${body}`);
            },
        } });
        const releaseSource = vi.fn(browser.close);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const pending = copyPreparedFilesystemFile({ input: { kind: 'prepared_transfer',
                source: { kind: 'file', serverId: 'source-home', machineId: 'source', rootPath: '/source', path: 'binary',
                    sourceId: 'captured-source', sizeBytes: bytes.length, sha256: manifestHash.slice('sha256:'.length) },
                destination: { serverId: 'destination-home', machineId: 'destination', rootPath: '/destination', path: 'copy' },
                recursive: false, overwrite: false }, acquireSourceCarrier: async () => ({ kind: 'browser_stream', finiteAdmission,
                    release: releaseSource, request: async (input, init) => {
                        sourceRequests.push(String(input));
                        return await browser.request(input, init);
                    } }), acquireDestinationCarrier: async ({ operationId: uploadId }) => ({ kind: 'browser_stream', finiteAdmission,
                    release: async () => { releasedImports.push(uploadId); }, request: async (input, init) => {
                        const path = new URL(String(input)).pathname;
                        if (path.endsWith('/chunks/0')) {
                            const body = JSON.parse(String(init?.body));
                            const opened = await openFiniteTransfer({ context: { ...finiteAdmission, transferId: uploadId, direction: 'upload' },
                                manifest: { transferId: uploadId, totalChunks: 2, sizeBytes: bytes.length,
                                    encryptedDataKeyEnvelopeBase64: body.encryptedDataKeyEnvelopeBase64 }, recipient });
                            prefix.resolve(await opened.openChunk(0, body.payloadBase64));
                            return Response.json({ success: true });
                        }
                        if (path.endsWith('/abort')) {
                            abortedImports.push(uploadId);
                            return Response.json({ success: false });
                        }
                        throw new Error(`Unexpected destination request: ${path}`);
                    } }) });
            const [written] = await Promise.race([Promise.all([prefix.promise, prefetch.promise]), pending.then(result => {
                throw new Error(`Copy settled before writing its prefix: ${JSON.stringify(result)}`);
            })]);
            expect(written).toEqual(bytes.subarray(0, 2));
            await vi.advanceTimersByTimeAsync(resolveDirectTransferRequestTimeoutMs(undefined));
            expect.soft(await pending).toMatchObject({ success: false, status: 'failed', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE });
            expect.soft(sourceRequests.filter(url => url.endsWith('/open'))).toEqual([`${sourceEndpoints[0]}/open`]);
            expect.soft(wireRequests).toEqual([`${endpointPath}/open`, `${endpointPath}/chunks/0`, `${endpointPath}/chunks/1`]);
            expect.soft(imports).toEqual(['file-import-1']);
            expect.soft(abortedImports).toEqual(['file-import-1']);
            expect.soft(releasedImports).toEqual(['file-import-1']);
            expect.soft(releaseSource).toHaveBeenCalledTimes(1);
            expect.soft(cancel).toHaveBeenCalledTimes(1);
            expect.soft(close).toHaveBeenCalledTimes(1);
            expect.soft(warn).toHaveBeenCalledWith('[filesystem-copy] Failed to clean up the destination import');
        } finally {
            vi.useRealTimers();
            warn.mockRestore();
        }
    });

    it('closes the original tree export and every prepared import capability after user cancellation without a second Action', async () => {
        const cancellation = new AbortController();
        const recipient = await createFiniteTransferRecipient();
        const expiresAt = Date.now() + 60_000;
        const imports = ['manifest-import', 'blob-import'];
        const aborted: string[] = [];
        let sourceClosed = false;
        const preparedImport = (uploadId: string) => ({ uploadId, destDisplayPath: '/destination/copy', expectedSizeBytes: 4,
            chunkSizeBytes: 4, recipientPublicKeyBase64: recipient.recipientPublicKeyBase64, expiresAt,
            endpointCandidates: [{ kind: 'http', url: `http://127.0.0.1:46001/machine-transfers/direct/imports/${uploadId}`, expiresAt }] });
        callGuardedMachineRpcWithPolicyMock.mockImplementation(async (params: { method: string; payload: { input: { destination?: { destinationId: string } } } }) => {
            if (params.method === 'daemon.filesystem.download') return { success: true, status: 'accepted', operationId: 'source-operation',
                destinationId: params.payload.input.destination!.destinationId,
                prepared: { transferId: 'source-export', name: 'tree', sizeBytes: 4, manifestHash: `sha256:${'0'.repeat(64)}`, expiresAt,
                    endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:46001/machine-transfers/direct/c291cmNlLWV4cG9ydA',
                        authorizationToken: 'original-export-token', expiresAt }] },
                entryTree: { operationId: 'manifest', expectation: { kind: 'directory', fingerprint: '1'.repeat(64) },
                    blobs: [{ transferId: 'blob', sizeBytes: 4, manifestHash: `sha256:${'2'.repeat(64)}` }] } };
            if (params.method !== 'daemon.filesystem.copy') throw new Error('Cleanup must not request another semantic Action');
            cancellation.abort();
            return { success: true, status: 'accepted', operationId: 'destination-operation', sourceId: 'source-export',
                prepared: { manifest: preparedImport(imports[0]!), blobs: [{ transferId: 'blob', prepared: preparedImport(imports[1]!) }] } };
        });
        const acquire = async (prepared: Readonly<{ signal?: AbortSignal }>) => {
            prepared.signal?.throwIfAborted();
            return { kind: 'browser_stream' as const, finiteAdmission, release: async () => {}, request: async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = new URL(String(input));
                if (url.pathname.endsWith('/complete')) {
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer original-export-token');
                    expect(JSON.parse(String(init?.body))).toMatchObject({ success: false });
                    sourceClosed = true;
                } else if (url.pathname.endsWith('/abort')) aborted.push(url.pathname.split('/').at(-2)!);
                else throw new Error('Cancelled copy must not write bytes');
                return new Response(JSON.stringify({ success: true, aborted: true }), { headers: { 'content-type': 'application/json' } });
            } };
        };
        expect(await copyPreparedFilesystemFile({ input: { kind: 'target_copy',
            source: { serverId: 'source-home', machineId: 'source', rootPath: '/source', path: 'tree' },
            destination: { serverId: 'destination-home', machineId: 'destination', rootPath: '/destination', path: 'copy' },
            recursive: true, overwrite: false }, signal: cancellation.signal,
            acquireSourceCarrier: acquire, acquireDestinationCarrier: acquire }))
            .toMatchObject({ success: false, status: 'cancelled' });
        expect(sourceClosed).toBe(true);
        expect(aborted.sort()).toEqual(imports.sort());
        expect(callGuardedMachineRpcWithPolicyMock.mock.calls.map(([call]) => call.method)).toEqual(['daemon.filesystem.download', 'daemon.filesystem.copy']);
    });
    it.each(['completed', 'lost_ack', 'wrong_source', 'lost_failure_ack'] as const)('acknowledges only the admitted Action-owned binary source after the real destination closes (%s)', async (outcome) => {
        const bytes = new Uint8Array([0, 255, 128, 10]);
        const manifestHash = await createManifestHash(bytes);
        let destinationClosed = false;
        const sourceRejected = outcome === 'wrong_source' || outcome === 'lost_failure_ack';
        const received: number[] = [];
        callGuardedMachineRpcWithPolicyMock.mockImplementation(async (params: { payload: { input: { destination?: { destinationId: string } } } }) => ({
            success: true, status: 'accepted', operationId: 'download-operation',
            destinationId: params.payload.input.destination!.destinationId,
            prepared: { transferId: 'binary-transfer', name: 'binary.dat', sizeBytes: bytes.length, manifestHash, expiresAt: 5000,
                endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:46001/machine-transfers/direct/YmluYXJ5LXRyYW5zZmVy',
                    authorizationToken: 'export-token', expiresAt: 5000 }] },
        }));
        let encrypted: Awaited<ReturnType<typeof exportChunk>>;
        runtimeFetchMock.mockImplementation(async (url: string, init: RequestInit) => {
            if (url.includes('/open')) {
                const publicKey = new Headers(init.headers).get('x-happier-transfer-recipient-public-key')!;
                encrypted = await exportChunk({ transferId: 'binary-transfer', sequence: 0, payload: bytes, recipientPublicKeyBase64: publicKey });
                return new Response(JSON.stringify({ transferId: 'binary-transfer', sizeBytes: bytes.length, totalChunks: 1,
                    manifestHash: sourceRejected ? `sha256:${'0'.repeat(64)}` : manifestHash }),
                    { headers: { 'content-type': 'application/json' } });
            }
            if (url.includes('/complete')) {
                expect(destinationClosed).toBe(!sourceRejected);
                expect(JSON.parse(String(init.body))).toMatchObject(sourceRejected ? { success: false } : { success: true, sizeBytes: bytes.length, manifestHash });
                expect(new Headers(init.headers).get('authorization')).toBe('Bearer export-token');
                if (outcome === 'lost_ack' || outcome === 'lost_failure_ack') throw new TypeError('Completion acknowledgement lost');
                return new Response(JSON.stringify({ success: true }), { headers: { 'content-type': 'application/json' } });
            }
            return new Response(JSON.stringify({ transferId: 'binary-transfer', kind: 'chunk', sequence: 0,
                payloadBase64: encrypted.payloadBase64, encryptedDataKeyEnvelopeBase64: encrypted.encryptedDataKeyEnvelopeBase64 }),
                { headers: { 'content-type': 'application/json' } });
        });
        await expect(downloadBulkPayloadViaDirectExportToDestination({ machineId: 'machine-one', serverId: 'home-one',
            request: { t: 'workspace_file_download_v1', workingDirectory: '/repo', path: 'binary.dat', asZip: false },
            destination: { writeBytes: async chunk => { received.push(...chunk); }, close: async () => { destinationClosed = true; }, cleanup: async () => { received.length = 0; } },
        })).resolves.toEqual(sourceRejected ? { ok: false, error: 'Direct export open returned invalid metadata' } : outcome === 'lost_ack'
            ? { ok: false, error: 'Download completed but its operation outcome could not be confirmed', errorCode: 'indeterminate' }
            : { ok: true, name: 'binary.dat', sizeBytes: bytes.length });
        expect(received).toEqual(sourceRejected ? [] : Array.from(bytes));
        expect(callGuardedMachineRpcWithPolicyMock.mock.calls.some(([call]) => call.method === 'daemon.filesystem.transfer.cancel')).toBe(false);
    });
    afterEach(() => {
        resetRuntimeFetch();
        callGuardedMachineRpcWithPolicyMock.mockReset();
        runtimeFetchMock.mockReset();
        convertedWorkspaceFixtures.clear();
        workspaceCompletionRequests.clear();
    });

    it('downloads and verifies a direct-export JSON payload through a machine-carrier origin override', async () => {
        const payload = {
            assetTypeId: 'agents.skill',
            scope: 'user',
            externalRef: { skillName: 'reviewer' },
            title: 'Reviewer',
            libraryKind: 'bundle',
            bundleSchemaId: 'skills.skill_md_v1',
            digest: 'digest-a',
            displayPath: '~/.agents/skills/reviewer',
            bundleBody: {
                v: 1,
                entries: [],
                createdAtMs: 1,
                updatedAtMs: 1,
            },
        };
        const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
        const manifestHash = await createManifestHash(payloadBytes);

        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-1',
            expiresAt: 5_000,
            sizeBytes: payloadBytes.byteLength,
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://10.44.0.8:46001/machine-transfers/direct/transfer-1?grant=kept',
                    authorizationToken: 'token-1',
                    expiresAt: 5_000,
                },
            ],
        });

        runtimeFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
            expect(url).toBe('http://127.0.0.1:48126/machine-transfers/direct/transfer-1/open?grant=kept');
            expect(init?.headers).toMatchObject({
                authorization: 'Bearer token-1',
                'x-happier-transfer-recipient-public-key': expect.any(String),
            });
            expect(init?.body).toBeUndefined();
            const openHeaders = new Headers(init?.headers);
            const envelope = await exportChunk({
                transferId: 'transfer-1',
                sequence: 0,
                payload: payloadBytes,
                recipientPublicKeyBase64: openHeaders.get('x-happier-transfer-recipient-public-key') ?? '',
            });

            runtimeFetchMock.mockImplementationOnce(async (chunkUrl: string, chunkInit?: RequestInit) => {
                expect(chunkUrl).toBe('http://127.0.0.1:48126/machine-transfers/direct/transfer-1/chunks/0?grant=kept');
                expect(chunkInit?.headers).toMatchObject({
                    authorization: 'Bearer token-1',
                });
                return new Response(JSON.stringify({
                    transferId: 'transfer-1',
                    kind: 'chunk',
                    sequence: 0,
                    payloadBase64: envelope.payloadBase64,
                    encryptedDataKeyEnvelopeBase64: envelope.encryptedDataKeyEnvelopeBase64,
                }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            });

            return new Response(JSON.stringify({
                transferId: 'transfer-1',
                manifestHash,
                totalChunks: 1,
            }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });

        const result = await downloadBulkJsonPayloadViaDirectExport({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'prompt_asset_download_v1',
                path: '/native/skills/reviewer',
            },
            parsePayload: (value) => value as typeof payload,
            httpOriginOverride: 'http://127.0.0.1:48126',
        });

        expect(result).toEqual({
            ok: true,
            payload,
        });
        expect(callGuardedMachineRpcWithPolicyMock).toHaveBeenLastCalledWith(expect.objectContaining({
            method: 'daemon.directTransfer.export.release',
            payload: { transferId: 'transfer-1' },
        }));
    });

    it('carries download requests through a browser machine stream and preserves integrity', async () => {
        const payload = { browser: true };
        const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
        const manifestHash = await createManifestHash(payloadBytes);
        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'browser-transfer-1',
            sizeBytes: payloadBytes.byteLength,
            expiresAt: 5_000,
            endpointCandidates: [{
                kind: 'http',
                url: 'http://127.0.0.1:46001/machine-transfers/direct/browser-transfer-1?grant=kept',
                authorizationToken: 'token-browser',
                expiresAt: 5_000,
            }],
        });
        runtimeFetchMock.mockRejectedValue(new Error('native fetch must not carry browser machine bytes'));
        const requests: string[] = [];
        const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            requests.push(url);
            if (url.includes('/open')) {
                return new Response(JSON.stringify({
                    transferId: 'browser-transfer-1',
                    manifestHash,
                    totalChunks: 1,
                    sizeBytes: payloadBytes.byteLength,
                }), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            const headers = new Headers(init?.headers);
            const envelope = await exportChunk({
                transferId: 'browser-transfer-1',
                sequence: 0,
                payload: payloadBytes,
                recipientPublicKeyBase64: headers.get('x-happier-transfer-recipient-public-key') ?? '',
            });
            return new Response(JSON.stringify({
                transferId: 'browser-transfer-1',
                kind: 'chunk',
                sequence: 0,
                payloadBase64: envelope.payloadBase64,
                encryptedDataKeyEnvelopeBase64: envelope.encryptedDataKeyEnvelopeBase64,
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        });
        const release = vi.fn(async () => undefined);

        const result = await downloadBulkJsonPayloadViaDirectExport({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'prompt_asset_download_v1',
                path: '/native/skills/browser',
            },
            parsePayload: (value) => value as typeof payload,
            acquirePreparedCarrier: async () => ({ kind: 'browser_stream', finiteAdmission, request: sealedExportRequest(request), release }),
        });

        expect(result).toEqual({ ok: true, payload });
        expect(requests).toEqual([
            'http://127.0.0.1:46001/machine-transfers/direct/browser-transfer-1/open?grant=kept',
            'http://127.0.0.1:46001/machine-transfers/direct/browser-transfer-1/chunks/0?grant=kept',
        ]);
        expect(release).toHaveBeenCalledTimes(1);
        expect(callGuardedMachineRpcWithPolicyMock).toHaveBeenLastCalledWith(expect.objectContaining({
            method: 'daemon.directTransfer.export.release',
            payload: { transferId: 'browser-transfer-1' },
        }));
    });

    it.each(['file', 'json', 'direct', 'caller-cancel'] as const)(
        'keeps Home RPC export lifetime with its owner, not the direct HTTP timer: %s', async mode => {
            const payload = { hostedHelper: true };
            const bytes = new TextEncoder().encode(JSON.stringify(payload));
            const manifestHash = await createManifestHash(bytes);
            const transferId = 'home-rpc-deadline';
            callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({ success: true, transferId,
                name: 'helper.json', sizeBytes: bytes.length, expiresAt: Date.now() + 60_000,
                endpointCandidates: [{ kind: 'http', url: `http://127.0.0.1:46001/machine-transfers/direct/${transferId}`,
                    expiresAt: Date.now() + 60_000 }] });
            const caller = new AbortController();
            let releaseOpen!: () => void;
            const open = new Promise<void>(resolve => { releaseOpen = resolve; });
            let phaseSignal: AbortSignal | null | undefined;
            const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
                if (String(input).includes('/open')) {
                    phaseSignal = init?.signal;
                    await Promise.race([open, new Promise<never>((_resolve, reject) => {
                        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
                    })]);
                    return Response.json({ transferId, manifestHash, totalChunks: 1, sizeBytes: bytes.length });
                }
                const encrypted = await exportChunk({ transferId, sequence: 0, payload: bytes,
                    recipientPublicKeyBase64: new Headers(init?.headers).get('x-happier-transfer-recipient-public-key') ?? '' });
                return Response.json({ transferId, kind: 'chunk', sequence: 0, payloadBase64: encrypted.payloadBase64,
                    encryptedDataKeyEnvelopeBase64: encrypted.encryptedDataKeyEnvelopeBase64 });
            });
            const release = vi.fn(async () => {});
            const common = { machineId: 'machine-1', serverId: 'server-a', signal: caller.signal,
                request: { t: 'prompt_asset_download_v1' as const, path: '/owned/helper' },
                acquirePreparedCarrier: async () => ({ kind: mode === 'direct' ? 'browser_stream' as const : 'server_rpc' as const,
                    finiteAdmission, request: sealedExportRequest(request), release }) };
            const destination = createBufferedTransferDestination(bytes.length);
            vi.useFakeTimers();
            const result = mode === 'json' ? downloadBulkJsonPayloadViaDirectExport({ ...common,
                parsePayload: value => value as typeof payload }) : downloadBulkPayloadViaDirectExportToDestination({ ...common,
                destination: destination.destination });
            try {
                await vi.waitFor(() => expect(phaseSignal).toBeDefined());
                if (mode === 'caller-cancel') caller.abort(new Error('Owned surface retired'));
                else await vi.advanceTimersByTimeAsync(5_001);
                expect(phaseSignal?.aborted).toBe(mode === 'direct' || mode === 'caller-cancel');
                releaseOpen();
                vi.useRealTimers();
                if (mode === 'json') await expect(result).resolves.toEqual({ ok: true, payload });
                else if (mode === 'file') await expect(result).resolves.toMatchObject({ ok: true, sizeBytes: bytes.length });
                else await expect(result).resolves.toMatchObject({ ok: false });
                expect(release).toHaveBeenCalledTimes(1);
            } finally {
                releaseOpen();
                vi.useRealTimers();
                await result;
            }
        },
    );

    it('owns the terminal selected-Iroh result after a browser export request fails', async () => {
        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'browser-transfer-failed',
            sizeBytes: 1,
            name: 'failed.bin',
            expiresAt: 5_000,
            endpointCandidates: [{
                kind: 'http',
                url: 'http://127.0.0.1:46001/machine-transfers/direct/browser-transfer-failed',
                expiresAt: 5_000,
            }],
        });
        const release = vi.fn(async () => undefined);
        const destination = createBufferedTransferDestination(1);

        const result = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: 'failed.bin',
                asZip: false,
            },
            destination: destination.destination,
            acquirePreparedCarrier: async () => ({
                kind: 'browser_stream',
                finiteAdmission,
                request: async () => { throw new TypeError('Failed to fetch'); },
                release,
            }),
        });

        expect(result).toEqual({
            ok: false,
            error: 'The direct machine connection was interrupted. Retry the transfer.',
            errorCode: 'machine_carrier_transport_failed',
        });
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('names the missing carrier for a null route and keeps an untyped acquisition failure as it was', async () => {
        const prepare = {
            success: true,
            transferId: 'standard-transfer-failed',
            sizeBytes: 1,
            name: 'failed.bin',
            expiresAt: 5_000,
            endpointCandidates: [{
                kind: 'http',
                url: 'http://127.0.0.1:46001/machine-transfers/direct/standard-transfer-failed',
                expiresAt: 5_000,
            }],
        } as const;
        callGuardedMachineRpcWithPolicyMock.mockResolvedValue(prepare);
        runtimeFetchMock.mockRejectedValue(new Error('direct endpoint unavailable'));
        const destination = createBufferedTransferDestination(1);

        const nullCarrier = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: 'failed.bin',
                asZip: false,
            },
            destination: destination.destination,
            acquirePreparedCarrier: async () => null,
        });
        const untypedAcquisitionFailure = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: 'failed.bin',
                asZip: false,
            },
            destination: destination.destination,
            acquirePreparedCarrier: async () => { throw new Error('route resolution unavailable'); },
        });

        expect(nullCarrier).toEqual({ ok: false, error: MACHINE_CARRIER_REQUIRED_TRANSFER_ERROR, errorCode: MACHINE_CARRIER_UNAVAILABLE_ERROR_CODE });
        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(untypedAcquisitionFailure).toEqual({ ok: false, error: 'route resolution unavailable' });
    });

    it('owns the terminal selected-Iroh result for JSON exports too', async () => {
        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'browser-json-failed',
            sizeBytes: 1,
            expiresAt: 5_000,
            endpointCandidates: [{
                kind: 'http',
                url: 'http://127.0.0.1:46001/machine-transfers/direct/browser-json-failed',
                expiresAt: 5_000,
            }],
        });
        const release = vi.fn(async () => undefined);

        const result = await downloadBulkJsonPayloadViaDirectExport({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'prompt_asset_download_v1',
                path: '/native/skills/failed',
            },
            parsePayload: (value) => value,
            acquirePreparedCarrier: async () => ({
                kind: 'browser_stream',
                finiteAdmission,
                request: async () => { throw new TypeError('Failed to fetch'); },
                release,
            }),
        });

        expect(result).toEqual({
            ok: false,
            error: 'The direct machine connection was interrupted. Retry the transfer.',
            errorCode: 'machine_carrier_transport_failed',
        });
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('reports a completed JSON download successful when the carrier release fails and hands custody back once', async () => {
        const payload = { ok: true };
        const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
        const manifestHash = await createManifestHash(payloadBytes);
        const release = vi.fn(async () => {
            throw new Error('native machine tunnel stop failed');
        });

        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-cleanup-failure',
            sizeBytes: payloadBytes.byteLength,
            expiresAt: 5_000,
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-cleanup-failure',
                    authorizationToken: 'token-1',
                    expiresAt: 5_000,
                },
            ],
        });

        const respond = vi.fn<ExportRequest>();
        runtimeFetchMock.mockImplementation(sealedExportRequest(respond));
        respond.mockImplementationOnce(async (_url, init?: RequestInit) => {
            const openHeaders = new Headers(init?.headers);
            const envelope = await exportChunk({
                transferId: 'transfer-cleanup-failure',
                sequence: 0,
                payload: payloadBytes,
                recipientPublicKeyBase64: openHeaders.get('x-happier-transfer-recipient-public-key') ?? '',
            });
            respond.mockImplementationOnce(async () => new Response(JSON.stringify({
                transferId: 'transfer-cleanup-failure',
                kind: 'chunk',
                sequence: 0,
                payloadBase64: envelope.payloadBase64,
                encryptedDataKeyEnvelopeBase64: envelope.encryptedDataKeyEnvelopeBase64,
            }), { status: 200, headers: { 'content-type': 'application/json' } }));
            return new Response(JSON.stringify({
                transferId: 'transfer-cleanup-failure',
                manifestHash,
                totalChunks: 1,
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

        const result = await downloadBulkJsonPayloadViaDirectExport({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'prompt_asset_download_v1',
                path: '/native/skills/reviewer',
            },
            parsePayload: (value) => value as typeof payload,
            acquirePreparedCarrier: async () => ({
                kind: 'native_http' as const,
                finiteAdmission,
                localOrigin: 'http://127.0.0.1:48126',
                release,
            }),
        });

        // Cleanup custody returns to the lease owner; the completed download is
        // not downgraded and this helper does not retry the release.
        expect(result).toEqual({ ok: true, payload });
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('accepts https direct-export endpoint candidates with a Serve path prefix', async () => {
        const payload = RegistrySkillFilesPayloadV1Schema.parse([{ path: 'SKILL.md', unixMode: 0o644,
            contentBase64: Buffer.from('# Review').toString('base64') }]);
        const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
        const manifestHash = await createManifestHash(payloadBytes);

        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-https',
            expiresAt: 5_000,
            sizeBytes: payloadBytes.byteLength,
            endpointCandidates: [
                {
                    kind: 'https',
                    url: 'https://example.ts.net/__happier/transfer/machine-transfers/direct/transfer-https',
                    authorizationToken: 'token-https',
                    expiresAt: 5_000,
                },
            ],
        });

        runtimeFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
            expect(url).toBe('https://example.ts.net/__happier/transfer/machine-transfers/direct/transfer-https/open');
            expect(init?.headers).toMatchObject({
                authorization: 'Bearer token-https',
                'x-happier-transfer-recipient-public-key': expect.any(String),
            });
            expect(init?.body).toBeUndefined();
            const openHeaders = new Headers(init?.headers);
            const envelope = await exportChunk({
                transferId: 'transfer-https',
                sequence: 0,
                payload: payloadBytes,
                recipientPublicKeyBase64: openHeaders.get('x-happier-transfer-recipient-public-key') ?? '',
            });

            runtimeFetchMock.mockImplementationOnce(async (chunkUrl: string, chunkInit?: RequestInit) => {
                expect(chunkUrl).toBe('https://example.ts.net/__happier/transfer/machine-transfers/direct/transfer-https/chunks/0');
                expect(chunkInit?.headers).toMatchObject({
                    authorization: 'Bearer token-https',
                });
                return new Response(JSON.stringify({
                    transferId: 'transfer-https',
                    kind: 'chunk',
                    sequence: 0,
                    payloadBase64: envelope.payloadBase64,
                    encryptedDataKeyEnvelopeBase64: envelope.encryptedDataKeyEnvelopeBase64,
                }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            });

            return new Response(JSON.stringify({
                transferId: 'transfer-https',
                manifestHash,
                totalChunks: 1,
            }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });

        const result = await downloadBulkJsonPayloadViaDirectExport({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'prompt_registry_download_v1',
                kind: 'skill',
                sourceId: 'skills_sh:featured',
                itemId: 'skills_sh:featured:item-1',
                version: 'a'.repeat(40),
            },
            parsePayload: value => { const parsed = RegistrySkillFilesPayloadV1Schema.safeParse(value); return parsed.success ? parsed.data : null; },
        });

        expect(result).toEqual({
            ok: true,
            payload,
        });
    });

    it('never fetches a predecessor LAN HTTP candidate and continues with HTTPS', async () => {
        const payload = { source: 'https' };
        const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
        const manifestHash = await createManifestHash(payloadBytes);

        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-safe-candidate',
            expiresAt: 5_000,
            sizeBytes: payloadBytes.byteLength,
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://192.168.1.20:46001/machine-transfers/direct/transfer-safe-candidate',
                    authorizationToken: 'remote-dev-shaped-token',
                    expiresAt: 5_000,
                },
                {
                    kind: 'https',
                    url: 'https://machine.example.test/machine-transfers/direct/transfer-safe-candidate',
                    authorizationToken: 'safe-token',
                    expiresAt: 5_000,
                },
            ],
        });

        runtimeFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
            expect(url).toBe('https://machine.example.test/machine-transfers/direct/transfer-safe-candidate/open');
            const openHeaders = new Headers(init?.headers);
            const envelope = await exportChunk({
                transferId: 'transfer-safe-candidate',
                sequence: 0,
                payload: payloadBytes,
                recipientPublicKeyBase64: openHeaders.get('x-happier-transfer-recipient-public-key') ?? '',
            });
            runtimeFetchMock.mockImplementationOnce(async (chunkUrl: string) => {
                expect(chunkUrl).toBe('https://machine.example.test/machine-transfers/direct/transfer-safe-candidate/chunks/0');
                return new Response(JSON.stringify({
                    transferId: 'transfer-safe-candidate',
                    kind: 'chunk',
                    sequence: 0,
                    payloadBase64: envelope.payloadBase64,
                    encryptedDataKeyEnvelopeBase64: envelope.encryptedDataKeyEnvelopeBase64,
                }), { status: 200, headers: { 'content-type': 'application/json' } });
            });
            return new Response(JSON.stringify({
                transferId: 'transfer-safe-candidate',
                manifestHash,
                totalChunks: 1,
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

        const result = await downloadBulkJsonPayloadViaDirectExport({
            machineId: 'machine-1',
            request: {
                t: 'prompt_asset_download_v1',
                path: '/native/skills/safe',
            },
            parsePayload: (value) => value as typeof payload,
        });

        expect(result).toEqual({ ok: true, payload });
        expect(runtimeFetchMock).toHaveBeenCalledTimes(2);
        expect(runtimeFetchMock.mock.calls.every(([url]) => !String(url).includes('192.168.1.20'))).toBe(true);
    });

    it('downloads a direct-export payload into a destination sink', async () => {
        const payloadBytes = new TextEncoder().encode('hello');
        const manifestHash = await createManifestHash(payloadBytes);

        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-2',
            manifestHash,
            expiresAt: 5_000,
            name: 'hello.txt',
            sizeBytes: payloadBytes.byteLength,
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-2',
                    authorizationToken: 'token-2',
                    expiresAt: 5_000,
                },
            ],
        });

        runtimeFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
            expect(url).toBe('http://127.0.0.1:46001/machine-transfers/direct/transfer-2/open');
            expect(init?.headers).toMatchObject({
                authorization: 'Bearer token-2',
                'x-happier-transfer-recipient-public-key': expect.any(String),
            });
            expect(init?.body).toBeUndefined();
            const openHeaders = new Headers(init?.headers);
            const envelope = await exportChunk({
                transferId: 'transfer-2',
                sequence: 0,
                payload: payloadBytes,
                recipientPublicKeyBase64: openHeaders.get('x-happier-transfer-recipient-public-key') ?? '',
            });

            runtimeFetchMock.mockImplementationOnce(async (chunkUrl: string, chunkInit?: RequestInit) => {
                expect(chunkUrl).toBe('http://127.0.0.1:46001/machine-transfers/direct/transfer-2/chunks/0');
                expect(chunkInit?.headers).toMatchObject({
                    authorization: 'Bearer token-2',
                });
                return new Response(JSON.stringify({
                    transferId: 'transfer-2',
                    kind: 'chunk',
                    sequence: 0,
                    payloadBase64: envelope.payloadBase64,
                    encryptedDataKeyEnvelopeBase64: envelope.encryptedDataKeyEnvelopeBase64,
                }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            });

            return new Response(JSON.stringify({
                transferId: 'transfer-2',
                manifestHash,
                totalChunks: 1,
            }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });

        const writes: Uint8Array[] = [];
        const result = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/hello.txt',
                asZip: false,
            },
            destination: {
                writeBytes: async (bytes) => {
                    writes.push(bytes);
                },
                close: async () => {},
                cleanup: async () => {
                    writes.length = 0;
                },
            },
        });

        expect(result).toEqual({
            ok: true,
            name: 'hello.txt',
            sizeBytes: payloadBytes.byteLength,
        });
        expect(new TextDecoder().decode(Buffer.concat(writes.map((chunk) => Buffer.from(chunk))))).toBe('hello');
    });

    it('restarts a destination after a prefetched chunk fails with HTTP 503', async () => {
        const transferId = 'transfer-prefetch-503';
        const bytes = new TextEncoder().encode('hello');
        const manifestHash = await createManifestHash(bytes);
        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId,
            manifestHash,
            expiresAt: 5_000,
            name: 'hello.txt',
            sizeBytes: bytes.length,
            endpointCandidates: ['first.example', 'second.example'].map(host => ({
                kind: 'https',
                url: `https://${host}/machine-transfers/direct/${transferId}`,
                authorizationToken: 'export-token',
                expiresAt: 5_000,
            })),
        });

        const firstWrite = createDeferred<void>();
        const destination = createBufferedTransferDestination(bytes.length);
        const firstChunkFailed = vi.fn();
        let sender: Awaited<ReturnType<typeof startFiniteTransfer>> | undefined;
        const request: ExportRequest = async (input, init) => {
            const { hostname, pathname } = new URL(String(input));
            if (pathname.endsWith('/open')) {
                sender ??= await startFiniteTransfer({
                    context: { ...finiteAdmission, transferId, direction: 'download' },
                    manifest: { transferId, manifestHash, totalChunks: 2, sizeBytes: bytes.length },
                    recipientPublicKeyBase64: new Headers(init?.headers).get('x-happier-transfer-recipient-public-key') ?? '',
                });
                return Response.json(sender.manifest);
            }
            if (pathname.endsWith('/complete')) {
                workspaceCompletionRequests.set(transferId, JSON.parse(String(init?.body)));
                return Response.json({ success: true });
            }
            const sequence = Number(pathname.split('/').at(-1));
            if (hostname === 'first.example' && sequence === 1) {
                await firstWrite.promise;
                firstChunkFailed(Array.from(destination.toBytes()));
                return Response.json({ ok: false }, { status: 503 });
            }
            return Response.json({
                transferId, kind: 'chunk', sequence,
                payloadBase64: await sender!.sealChunk(sequence, sequence === 0 ? bytes.subarray(0, 2) : bytes.subarray(2)),
            });
        };

        const result = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            acquirePreparedCarrier: async () => ({ ...await acquireFiniteCarrier(), request }),
            request: { t: 'workspace_file_download_v1', workingDirectory: '/repo', path: 'hello.txt', asZip: false },
            destination: {
                ...destination.destination,
                writeBytes: async chunk => {
                    await destination.destination.writeBytes(chunk);
                    firstWrite.resolve();
                },
            },
        });

        expect(firstChunkFailed).toHaveBeenCalledWith(Array.from(bytes.subarray(0, 2)));
        expect(result).toEqual({ ok: true, name: 'hello.txt', sizeBytes: bytes.length });
        expect(destination.toBytes()).toEqual(bytes);
        expect(workspaceCompletionRequests.get(transferId)).toMatchObject({ success: true });
    });

    it('treats a manifest mismatch as terminal instead of trying the next candidate', async () => {
        const badPayload = new TextEncoder().encode('bad');
        const goodPayload = new TextEncoder().encode('good');
        const goodManifestHash = await createManifestHash(goodPayload);
        const envelopes = new Map<string, Awaited<ReturnType<typeof exportChunk>>>();

        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-candidate-reset',
            manifestHash: goodManifestHash,
            expiresAt: 5_000,
            name: 'payload.txt',
            sizeBytes: goodPayload.byteLength,
            endpointCandidates: [
                {
                    kind: 'https',
                    url: 'https://first.example/machine-transfers/direct/transfer-candidate-reset',
                    authorizationToken: 'first-token',
                    expiresAt: 5_000,
                },
                {
                    kind: 'https',
                    url: 'https://second.example/machine-transfers/direct/transfer-candidate-reset',
                    authorizationToken: 'second-token',
                    expiresAt: 5_000,
                },
            ],
        });

        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const host = new URL(url).host;
            if (url.endsWith('/open')) {
                const headers = new Headers(init?.headers);
                const payload = host === 'first.example' ? badPayload : goodPayload;
                envelopes.set(host, await exportChunk({
                    transferId: 'transfer-candidate-reset',
                    sequence: 0,
                    payload,
                    recipientPublicKeyBase64: headers.get('x-happier-transfer-recipient-public-key') ?? '',
                }));
                return new Response(JSON.stringify({
                    transferId: 'transfer-candidate-reset',
                    manifestHash: host === 'first.example' ? 'sha256:wrong' : goodManifestHash,
                    totalChunks: 1,
                }), { status: 200, headers: { 'content-type': 'application/json' } });
            }

            const envelope = envelopes.get(host);
            expect(envelope).toBeDefined();
            return new Response(JSON.stringify({
                transferId: 'transfer-candidate-reset',
                kind: 'chunk',
                sequence: 0,
                payloadBase64: envelope?.payloadBase64,
                encryptedDataKeyEnvelopeBase64: envelope?.encryptedDataKeyEnvelopeBase64,
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

        let active = false;
        const writes: Uint8Array[] = [];
        const onInit = vi.fn(async () => {
            active = true;
            writes.length = 0;
        });
        const cleanup = vi.fn(async () => {
            active = false;
            writes.length = 0;
        });

        await expect(downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/payload.txt',
                asZip: false,
            },
            destination: {
                writeBytes: async (bytes) => {
                    if (!active) throw new Error('destination is not initialized');
                    writes.push(bytes);
                },
                close: async () => {},
                cleanup,
            },
            onInit,
        })).resolves.toEqual({ ok: false, error: 'Direct export open returned invalid metadata' });

        // The admitted source hash rejects the first open before any chunk or
        // alternative endpoint is consumed; cleanup acknowledges that failure.
        expect(runtimeFetchMock).toHaveBeenCalledTimes(1);
        expect(onInit).toHaveBeenCalledTimes(1);
        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(writes).toEqual([]);
        expect(workspaceCompletionRequests.get('transfer-candidate-reset')).toMatchObject({ success: false });
    });

    it('cleans up the destination and returns an error when the init callback throws', async () => {
        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-init-throws',
            expiresAt: 5_000,
            name: 'hello.txt',
            sizeBytes: 5,
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-init-throws',
                    authorizationToken: 'token-throws',
                    expiresAt: 5_000,
                },
            ],
        });

        const cleanup = vi.fn(async () => {});
        const close = vi.fn(async () => {});
        let initializationFailed = false;
        const cleanupRequests: Readonly<{ destinationId: string; success: boolean; error: string }>[] = [];

        const resultPromise = downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/hello.txt',
                asZip: false,
            },
            destination: {
                writeBytes: async () => {},
                close,
                cleanup,
            },
            onInit: async () => {
                initializationFailed = true;
                throw new Error('init callback exploded');
            },
            acquirePreparedCarrier: async () => { throw new Error('Failed initialization must not open a byte carrier'); },
            acquireCleanupCarrier: async ({ operationId }) => {
                expect(initializationFailed).toBe(true);
                expect(operationId).toBe('transfer-init-throws');
                return { kind: 'browser_stream', release: async () => {}, request: async (input, init) => {
                    expect(new URL(String(input)).pathname).toBe('/machine-transfers/direct/transfer-init-throws/complete');
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token-throws');
                    cleanupRequests.push(JSON.parse(String(init?.body)));
                    return Response.json({ success: true });
                } };
            },
        });

        await expect(resultPromise).resolves.toEqual({
            ok: false,
            error: 'init callback exploded',
        });
        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(close).not.toHaveBeenCalled();
        expect(cleanupRequests).toEqual([{ destinationId: expect.any(String), success: false, error: 'init callback exploded' }]);
        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(callGuardedMachineRpcWithPolicyMock.mock.calls.map(([call]) => call.method)).toEqual(['daemon.filesystem.download']);
    });

    it('does not acquire the finite-transfer carrier until destination initialization completes', async () => {
        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-deferred-init',
            expiresAt: 5_000,
            name: 'hello.txt',
            sizeBytes: 5,
            endpointCandidates: [{
                kind: 'http',
                url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-deferred-init',
                expiresAt: 5_000,
            }],
        });
        let finishInit!: () => void;
        const initPending = new Promise<void>((resolve) => {
            finishInit = resolve;
        });
        const acquirePreparedCarrier = vi.fn(async () => {
            throw new Error('stop after acquisition');
        });

        const resultPending = downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/hello.txt',
                asZip: false,
            },
            destination: {
                writeBytes: async () => {},
                close: async () => {},
                cleanup: async () => {},
            },
            onInit: async () => await initPending,
            acquirePreparedCarrier,
        });

        await vi.waitFor(() => expect(callGuardedMachineRpcWithPolicyMock).toHaveBeenCalled());
        expect(acquirePreparedCarrier).not.toHaveBeenCalled();
        finishInit();
        await expect(resultPending).resolves.toMatchObject({ ok: false });
        expect(acquirePreparedCarrier).toHaveBeenCalledWith({ operationId: 'transfer-deferred-init' });
    });

    it('fails closed when a streamed direct-export payload manifest does not match the downloaded bytes', async () => {
        const payloadBytes = new TextEncoder().encode('hello');
        const advertisedManifestHash = await createManifestHash(new TextEncoder().encode('another file'));

        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-3',
            manifestHash: advertisedManifestHash,
            expiresAt: 5_000,
            name: 'hello.txt',
            sizeBytes: payloadBytes.byteLength,
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-3',
                    authorizationToken: 'token-3',
                    expiresAt: 5_000,
                },
            ],
        });

        runtimeFetchMock.mockImplementationOnce(async (_url: string, init?: RequestInit) => {
            expect(init?.body).toBeUndefined();
            const openHeaders = new Headers(init?.headers);
            const envelope = await exportChunk({
                transferId: 'transfer-3',
                sequence: 0,
                payload: payloadBytes,
                recipientPublicKeyBase64: openHeaders.get('x-happier-transfer-recipient-public-key') ?? '',
            });

            runtimeFetchMock.mockImplementationOnce(async () => {
                return new Response(JSON.stringify({
                    transferId: 'transfer-3',
                    kind: 'chunk',
                    sequence: 0,
                    payloadBase64: envelope.payloadBase64,
                    encryptedDataKeyEnvelopeBase64: envelope.encryptedDataKeyEnvelopeBase64,
                }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            });

            return new Response(JSON.stringify({
                transferId: 'transfer-3',
                manifestHash: advertisedManifestHash,
                totalChunks: 1,
            }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });

        const cleanup = vi.fn(async () => {});
        const close = vi.fn(async () => {});
        const result = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/hello.txt',
                asZip: false,
            },
            destination: {
                writeBytes: async () => {},
                close,
                cleanup,
            },
        });

        expect(result).toEqual({
            ok: false,
            error: 'Direct export file manifest mismatch',
        });
        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(close).not.toHaveBeenCalled();
        expect(workspaceCompletionRequests.get('transfer-3')).toMatchObject({ success: false });
        expect(callGuardedMachineRpcWithPolicyMock.mock.calls.map(([call]) => call.method)).toEqual(['daemon.filesystem.download']);
    });

    it('returns a failure instead of throwing when direct-export prepare is unavailable for destination downloads', async () => {
        callGuardedMachineRpcWithPolicyMock.mockRejectedValueOnce(new RpcError(
            'RPC method not available',
            RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        ));

        const cleanup = vi.fn(async () => {});
        const close = vi.fn(async () => {});
        const result = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/hello.txt',
                asZip: false,
            },
            destination: {
                writeBytes: async () => {},
                close,
                cleanup,
            },
        });

        expect(result).toEqual({
            ok: false,
            error: 'RPC method not available',
        });
        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(close).not.toHaveBeenCalled();
        expect(runtimeFetchMock).not.toHaveBeenCalled();
    });

    it.each(['transport error', 'Action failure'] as const)('reports a forwarded Machine diagnostic carried as %s', async carrier => {
        const refusal = await socketRpcCodec.decodeResult({ mode: 'plain' }, {
            ok: false,
            error: 'RPC target unavailable',
            errorCode: 'target_unavailable',
            effectAttempted: false,
            machineAvailabilityDiagnostic: { reason: 'machine_suspended', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
        }, 'daemon.filesystem.download').catch((error: unknown) => error);
        if (carrier === 'transport error') {
            callGuardedMachineRpcWithPolicyMock.mockRejectedValueOnce(refusal);
        } else {
            callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce(readActionFailureEnvelope(refusal));
        }

        const result = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: { t: 'workspace_file_download_v1', workingDirectory: '/repo', path: '/repo/hello.txt', asZip: false },
            destination: createBufferedTransferDestination(128).destination,
        });

        expect(result).toEqual({ ok: false, errorCode: 'target_unavailable', error: t('errors.machineSuspended') });
    });

    it('returns a failure instead of throwing when direct-export prepare is unavailable for JSON downloads', async () => {
        callGuardedMachineRpcWithPolicyMock.mockRejectedValueOnce(new RpcError(
            'RPC method not available',
            RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        ));

        const result = await downloadBulkJsonPayloadViaDirectExport({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'prompt_asset_download_v1',
                path: '/native/skills/reviewer',
            },
            parsePayload: (value) => value as { ok: true } | null,
        });

        expect(result).toEqual({
            ok: false,
            error: 'RPC method not available',
        });
        expect(runtimeFetchMock).not.toHaveBeenCalled();
    });

    it('passes the configured timeout through to direct-export prepare', async () => {
        callGuardedMachineRpcWithPolicyMock.mockImplementationOnce(async (input: { timeoutMs?: number }) => {
            expect(input.timeoutMs).toBe(10);
            throw new Error('prepare timed out');
        });

        const cleanup = vi.fn(async () => {});
        const close = vi.fn(async () => {});
        const result = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            serverId: 'server-a',
            timeoutMs: 10,
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/hello.txt',
                asZip: false,
            },
            destination: {
                writeBytes: async () => {},
                close,
                cleanup,
            },
        });

        expect(result).toEqual({
            ok: false,
            error: 'prepare timed out',
        });
        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(close).not.toHaveBeenCalled();
    });

    it('forwards caller cancellation to a stalled direct-export prepare', async () => {
        const controller = new AbortController();
        let guardedSignal: AbortSignal | undefined;
        callGuardedMachineRpcWithPolicyMock.mockImplementationOnce((input: { signal?: AbortSignal }) => {
            guardedSignal = input.signal;
            return new Promise((_resolve, reject) => {
                input.signal?.addEventListener('abort', () => {
                    reject(input.signal?.reason);
                }, { once: true });
            });
        });

        const cleanup = vi.fn(async () => {});
        const close = vi.fn(async () => {});
        const resultPromise = downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/hello.txt',
                asZip: false,
            },
            destination: {
                writeBytes: async () => {},
                close,
                cleanup,
            },
            signal: controller.signal,
        });

        expect(guardedSignal).toBe(controller.signal);
        controller.abort(new Error('prepare canceled'));

        await expect(resultPromise).resolves.toEqual({
            ok: false,
            error: 'prepare canceled',
        });
        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(close).not.toHaveBeenCalled();
    });


    it('abandons a timed-out direct-export candidate and retries the next destination endpoint', async () => {
        vi.useFakeTimers();
        const previousTimeout = process.env.EXPO_PUBLIC_HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_REQUEST_TIMEOUT_MS;
        process.env.EXPO_PUBLIC_HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_REQUEST_TIMEOUT_MS = '10';

        try {
            const payloadBytes = new TextEncoder().encode('hello');
            const manifestHash = await createManifestHash(payloadBytes);

            callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
                success: true,
                transferId: 'transfer-timeout',
                manifestHash,
                expiresAt: 5_000,
                name: 'hello.txt',
                sizeBytes: payloadBytes.byteLength,
                endpointCandidates: [
                    {
                        kind: 'http',
                        url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-timeout',
                        authorizationToken: 'token-timeout',
                        expiresAt: 5_000,
                    },
                    {
                        kind: 'http',
                        url: 'http://127.0.0.1:46002/machine-transfers/direct/transfer-timeout',
                        authorizationToken: 'token-fallback',
                        expiresAt: 5_000,
                    },
                ],
            });

            let timedOut = false;
            runtimeFetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
                const signal = init?.signal;
                if (!signal) {
                    return;
                }
                signal.addEventListener('abort', () => {
                    timedOut = true;
                    reject(new Error('timed out'));
                }, { once: true });
            }));

            runtimeFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
                expect(url).toBe('http://127.0.0.1:46002/machine-transfers/direct/transfer-timeout/open');
                expect(init?.headers).toMatchObject({
                    authorization: 'Bearer token-fallback',
                    'x-happier-transfer-recipient-public-key': expect.any(String),
                });
                expect(init?.body).toBeUndefined();
                const openHeaders = new Headers(init?.headers);
                const envelope = await exportChunk({
                    transferId: 'transfer-timeout',
                    sequence: 0,
                    payload: payloadBytes,
                    recipientPublicKeyBase64: openHeaders.get('x-happier-transfer-recipient-public-key') ?? '',
                });

                runtimeFetchMock.mockImplementationOnce(async (chunkUrl: string, chunkInit?: RequestInit) => {
                    expect(chunkUrl).toBe('http://127.0.0.1:46002/machine-transfers/direct/transfer-timeout/chunks/0');
                    expect(chunkInit?.headers).toMatchObject({
                        authorization: 'Bearer token-fallback',
                    });
                    return new Response(JSON.stringify({
                        transferId: 'transfer-timeout',
                        kind: 'chunk',
                        sequence: 0,
                        payloadBase64: envelope.payloadBase64,
                        encryptedDataKeyEnvelopeBase64: envelope.encryptedDataKeyEnvelopeBase64,
                    }), {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                    });
                });

                return new Response(JSON.stringify({
                    transferId: 'transfer-timeout',
                    manifestHash,
                    totalChunks: 1,
                }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            });

            const writes: Uint8Array[] = [];
            const cleanup = vi.fn(async () => {
                writes.length = 0;
            });
            const close = vi.fn(async () => {});
            const resultPromise = downloadBulkPayloadViaDirectExportToDestination({
                machineId: 'machine-1',
                serverId: 'server-a',
                request: {
                    t: 'workspace_file_download_v1',
                    workingDirectory: '/repo',
                    path: '/repo/hello.txt',
                    asZip: false,
                },
                destination: {
                    writeBytes: async (bytes) => {
                        writes.push(bytes);
                    },
                    close,
                    cleanup,
                },
            });

            await vi.advanceTimersByTimeAsync(10);
            expect(timedOut).toBe(true);
            const result = await resultPromise;

            expect(result).toEqual({
                ok: true,
                name: 'hello.txt',
                sizeBytes: payloadBytes.byteLength,
            });
            expect(close).toHaveBeenCalledTimes(1);
            expect(cleanup).toHaveBeenCalledTimes(1);
            expect(new TextDecoder().decode(Buffer.concat(writes.map((chunk) => Buffer.from(chunk))))).toBe('hello');
            expect(runtimeFetchMock).toHaveBeenCalledTimes(3);
        } finally {
            if (previousTimeout === undefined) {
                delete process.env.EXPO_PUBLIC_HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_REQUEST_TIMEOUT_MS;
            } else {
                process.env.EXPO_PUBLIC_HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_REQUEST_TIMEOUT_MS = previousTimeout;
            }
            vi.useRealTimers();
        }
    });

    it('does not retry another direct-export candidate after the caller cancels', async () => {
        const controller = new AbortController();
        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-canceled',
            expiresAt: 5_000,
            name: 'hello.txt',
            sizeBytes: 5,
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-canceled',
                    authorizationToken: 'token-first',
                    expiresAt: 5_000,
                },
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46002/machine-transfers/direct/transfer-canceled',
                    authorizationToken: 'token-second',
                    expiresAt: 5_000,
                },
            ],
        });
        runtimeFetchMock.mockImplementationOnce(async () => {
            controller.abort();
            throw new DOMException('The operation was aborted', 'AbortError');
        });

        const cleanup = vi.fn(async () => {});
        const onInit = vi.fn(async () => {});
        const result = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/hello.txt',
                asZip: false,
            },
            destination: {
                writeBytes: async () => {},
                close: async () => {},
                cleanup,
            },
            cleanupOnFailure: false,
            onInit,
            signal: controller.signal,
        });

        expect(result).toEqual({ ok: false, error: 'Download canceled' });
        expect(runtimeFetchMock).toHaveBeenCalledTimes(1);
        expect(onInit).toHaveBeenCalledTimes(1);
        expect(cleanup).not.toHaveBeenCalled();
        expect(workspaceCompletionRequests.get('transfer-canceled')).toMatchObject({ success: false });
        expect(callGuardedMachineRpcWithPolicyMock.mock.calls.map(([call]) => call.method)).toEqual(['daemon.filesystem.download']);
    });

    it('abandons a 500 direct-export open response and retries the next destination endpoint', async () => {
        const payloadBytes = new TextEncoder().encode('hello');
        const manifestHash = await createManifestHash(payloadBytes);

        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-open-500',
            manifestHash,
            expiresAt: 5_000,
            name: 'hello.txt',
            sizeBytes: payloadBytes.byteLength,
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-open-500',
                    authorizationToken: 'token-bad',
                    expiresAt: 5_000,
                },
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46002/machine-transfers/direct/transfer-open-500',
                    authorizationToken: 'token-good',
                    expiresAt: 5_000,
                },
            ],
        });

        runtimeFetchMock.mockImplementationOnce(async (url: string) => {
            expect(url).toBe('http://127.0.0.1:46001/machine-transfers/direct/transfer-open-500/open');
            return new Response(JSON.stringify({
                ok: false,
                error: 'Internal Server Error',
            }), {
                status: 500,
                headers: { 'content-type': 'application/json' },
            });
        });

        runtimeFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
            expect(url).toBe('http://127.0.0.1:46002/machine-transfers/direct/transfer-open-500/open');
            expect(init?.headers).toMatchObject({
                authorization: 'Bearer token-good',
                'x-happier-transfer-recipient-public-key': expect.any(String),
            });
            expect(init?.body).toBeUndefined();
            const openHeaders = new Headers(init?.headers);
            const envelope = await exportChunk({
                transferId: 'transfer-open-500',
                sequence: 0,
                payload: payloadBytes,
                recipientPublicKeyBase64: openHeaders.get('x-happier-transfer-recipient-public-key') ?? '',
            });

            runtimeFetchMock.mockImplementationOnce(async (chunkUrl: string, chunkInit?: RequestInit) => {
                expect(chunkUrl).toBe('http://127.0.0.1:46002/machine-transfers/direct/transfer-open-500/chunks/0');
                expect(chunkInit?.headers).toMatchObject({
                    authorization: 'Bearer token-good',
                });
                return new Response(JSON.stringify({
                    transferId: 'transfer-open-500',
                    kind: 'chunk',
                    sequence: 0,
                    payloadBase64: envelope.payloadBase64,
                    encryptedDataKeyEnvelopeBase64: envelope.encryptedDataKeyEnvelopeBase64,
                }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            });

            return new Response(JSON.stringify({
                transferId: 'transfer-open-500',
                manifestHash,
                totalChunks: 1,
            }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });

        const writes: Uint8Array[] = [];
        let closed = false;
        const close = vi.fn(async () => {
            closed = true;
        });
        const result = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            serverId: 'server-a',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/hello.txt',
                asZip: false,
            },
            destination: {
                writeBytes: async (bytes) => {
                    if (closed) {
                        throw new Error('destination closed');
                    }
                    writes.push(bytes);
                },
                close,
            },
        });

        expect(result).toEqual({
            ok: true,
            name: 'hello.txt',
            sizeBytes: payloadBytes.byteLength,
        });
        expect(close).toHaveBeenCalledTimes(1);
        expect(new TextDecoder().decode(Buffer.concat(writes.map((chunk) => Buffer.from(chunk))))).toBe('hello');
        expect(runtimeFetchMock).toHaveBeenCalledTimes(3);
    });

    it('rejects cumulative plaintext beyond the prepared file size before writing it', async () => {
        const payloadBytes = new TextEncoder().encode('too-large');
        callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
            success: true,
            transferId: 'transfer-prewrite-bound',
            manifestHash: `sha256:${'0'.repeat(64)}`,
            expiresAt: 5_000,
            name: 'small.bin',
            sizeBytes: 2,
            endpointCandidates: [{
                kind: 'http',
                url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-prewrite-bound',
                authorizationToken: 'token-prewrite-bound',
                expiresAt: 5_000,
            }],
        });
        runtimeFetchMock.mockImplementationOnce(async (_url: string, init?: RequestInit) => {
            const openHeaders = new Headers(init?.headers);
            const envelope = await exportChunk({
                transferId: 'transfer-prewrite-bound',
                sequence: 0,
                payload: payloadBytes,
                recipientPublicKeyBase64: openHeaders.get('x-happier-transfer-recipient-public-key') ?? '',
            });
            runtimeFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
                transferId: 'transfer-prewrite-bound',
                kind: 'chunk',
                sequence: 0,
                payloadBase64: envelope.payloadBase64,
                encryptedDataKeyEnvelopeBase64: envelope.encryptedDataKeyEnvelopeBase64,
            }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }));
            return new Response(JSON.stringify({
                transferId: 'transfer-prewrite-bound',
                manifestHash: `sha256:${'0'.repeat(64)}`,
                totalChunks: 1,
            }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });

        const writeBytes = vi.fn(async () => {});
        const cleanup = vi.fn(async () => {});
        const result = await downloadBulkPayloadViaDirectExportToDestination({
            machineId: 'machine-1',
            request: {
                t: 'workspace_file_download_v1',
                workingDirectory: '/repo',
                path: '/repo/small.bin',
                asZip: false,
            },
            destination: {
                writeBytes,
                close: async () => {},
                cleanup,
            },
        });

        expect(result).toEqual({ ok: false, error: 'Downloaded size exceeded expected size' });
        expect(writeBytes).not.toHaveBeenCalled();
        expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it('rejects a declared JSON aggregate beyond its byte budget before requesting chunks', async () => {
        const previousMaxBytes = process.env.EXPO_PUBLIC_HAPPIER_BULK_TRANSFER_JSON_MAX_BYTES;
        process.env.EXPO_PUBLIC_HAPPIER_BULK_TRANSFER_JSON_MAX_BYTES = '5';
        try {
            callGuardedMachineRpcWithPolicyMock.mockResolvedValueOnce({
                success: true,
                transferId: 'transfer-json-aggregate',
                // The computer understates the size when it prepares the export.
                sizeBytes: 1,
                expiresAt: 5_000,
                endpointCandidates: [{
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-json-aggregate',
                    authorizationToken: 'token-json-aggregate',
                    expiresAt: 5_000,
                }],
            });
            runtimeFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
                transferId: 'transfer-json-aggregate',
                manifestHash: 'sha256:none',
                totalChunks: 1,
                sizeBytes: 6,
            }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }));

            const result = await downloadBulkJsonPayloadViaDirectExport({
                machineId: 'machine-1',
                request: {
                    t: 'prompt_asset_download_v1',
                    path: '/native/skills/aggregate',
                },
                parsePayload: (value) => value,
            });

            expect(result).toEqual({
                ok: false,
                error: 'Downloaded JSON payload exceeds max allowed bytes (5)',
            });
            expect(runtimeFetchMock).toHaveBeenCalledTimes(1);
        } finally {
            if (previousMaxBytes === undefined) {
                delete process.env.EXPO_PUBLIC_HAPPIER_BULK_TRANSFER_JSON_MAX_BYTES;
            } else {
                process.env.EXPO_PUBLIC_HAPPIER_BULK_TRANSFER_JSON_MAX_BYTES = previousMaxBytes;
            }
        }
    });

});
