import { vi } from 'vitest';
import {
    DirectRouteGrantRequestV2Schema, SignedDirectRouteGrantV2Schema,
    createDirectRouteGrantSigningInputV2,
} from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantV2';
import {
    PreparedTransferRpcRequestV1Schema, PreparedTransferRpcResponseV1Schema, resolvePreparedTransferRpcPhaseV1,
} from '@happier-dev/protocol/machines/transfer/preparedTransferRpcV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { FilesystemDownloadInputSchema, FilesystemDownloadOutputSchema, FilesystemReadFileOutputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { FileViewRpcRequest } from './views/sessionFilesViewTestkit';

export const SESSION_FILE_MACHINE_CARRIER_ORIGIN = 'http://127.0.0.1:48126';
const EXPORT_TOKEN = 'preview-export-token';
type ExportPublication = { transferId: string; bytes: Uint8Array; destinationId?: string; manifestHash?: string };
const sdk = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), tunnels: new Map<string, Record<string, unknown>>() }));

// The physical native SDK is replaced; endpoint, admission, grants, encrypted
// transfer, destination and preview lifecycle owners all remain real.
vi.mock('@happier-dev/iroh-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/iroh-native')>();
    const native: import('@happier-dev/iroh-native').NativeIrohModule = {
        getAvailability: () => ({ available: true }),
        createEndpoint: async () => ({ endpointHandle: 'preview-endpoint', endpointId: 'b'.repeat(64), relayPolicy: 'automatic', relayMode: 'custom', capProfile: 'machineBulk', relayUrls: ['https://relay.example.test'] }),
        startMachineTunnel: (input) => sdk.start(input),
        stopMachineTunnel: (leaseId) => sdk.stop(leaseId),
        getTunnelStatus: async (tunnelId) => sdk.tunnels.get(tunnelId) ?? null,
        ensureHomeTunnel: async () => { throw new Error('Test Home uses its HTTPS transport'); },
        releaseHomeTunnel: async () => {},
        shutdownEndpoint: async () => {},
    };
    return { ...actual, getOptionalHappierIrohNativeModule: () => native };
});

export function createSessionFileNativeTransferBoundary(input: Readonly<{
    bytes?: Uint8Array;
    name?: string;
    owner?: Readonly<{ homeId: string; accountId: string }>;
}> = {}) {
    let bytes = input.bytes ?? new Uint8Array([97, 98, 99]);
    let name = input.name ?? 'file.png';
    let nextGate: ReturnType<typeof createDeferred<void>> | null = null;
    let completeGate: ReturnType<typeof createDeferred<void>> | null = null;
    let expireOpen = false;
    let failChunk = false;
    let counter = 0;
    let tunnelCounter = 0;
    const exports = new Map<string, ExportPublication>();
    // The carrier the Home admitted for this transfer: its grant and Account, and the Home that issued it.
    let lastGrant: { grantId: string; accountId: string } | null = null;
    const finiteSenders = new Map<string, Awaited<ReturnType<typeof import('@/sync/domains/transfers/runtime/transferRuntime/plumbing/finiteTransferCrypto').startFiniteTransfer>>>();
    const prepares: FileViewRpcRequest[] = [];
    const preparedPaths: string[] = [];
    const httpRequests: Array<{ url: string; signal: AbortSignal | null | undefined }> = [];
    const grantRequests: Array<ReturnType<typeof DirectRouteGrantRequestV2Schema.parse>> = [];
    sdk.start.mockReset();
    sdk.stop.mockReset();
    sdk.tunnels.clear();
    sdk.stop.mockImplementation(async (leaseId: string) => { sdk.tunnels.delete(leaseId); });
    sdk.start.mockImplementation(async (input: { handshakeJson: string }) => {
        const [{ IrohMachineHandshakeV1Schema}, { verifyPeerRouteEphemeralProofV2}] = await Promise.all([import('@happier-dev/protocol/connectivity/iroh/machineHandshakeV1'), import('@happier-dev/protocol/machines/peer/mediation/ephemeralPeerRouteProofSignature')]);
        const handshake = IrohMachineHandshakeV1Schema.parse(JSON.parse(input.handshakeJson));
        const proof = verifyPeerRouteEphemeralProofV2({ grant: handshake.grant, proof: handshake.proof });
        if (!proof.valid) throw new Error(`Invalid client proof: ${proof.reasonCode}`);
        lastGrant = { grantId: handshake.grant.payload.grantId, accountId: handshake.grant.payload.accountId };
        const lease = { machineTunnelId: `preview-lease-${++tunnelCounter}`, endpointHandle: 'preview-endpoint', localPort: 48126,
            connectionActive: true, remoteEndpointId: handshake.target.endpointId, observedPath: 'relay', startedAtMs: Date.now(), lastErrorCode: null };
        sdk.tunnels.set(lease.machineTunnelId, lease);
        return lease;
    });
    const registerExport = (entry: ExportPublication) => {
        const key = Buffer.from(entry.transferId).toString('base64url');
        exports.set(key, entry);
        return { kind: 'http' as const, url: `${SESSION_FILE_MACHINE_CARRIER_ORIGIN}/machine-transfers/direct/${key}`,
            authorizationToken: EXPORT_TOKEN, expiresAt: Date.now() + 60_000 };
    };
    // Both carriers use the exact same published daemon phases and encrypted byte responses.
    async function preparedExportResponse(carrier: 'native' | 'rpc', path: string, recipientPublicKeyBase64: string, body?: unknown): Promise<Response> {
        preparedPaths.push(path);
        const exported = exports.get(path.split('/')[3]);
        if (!exported) return new Response('{}', { status: 404 });
        if (path.endsWith('/complete')) {
            const gate = completeGate; completeGate = null;
            if (gate) await gate.promise;
            const outcome = body as { destinationId?: string; success?: boolean; manifestHash?: string; sizeBytes?: number };
            if (outcome.destinationId !== exported.destinationId || (outcome.success === true
                && (outcome.manifestHash !== exported.manifestHash || outcome.sizeBytes !== exported.bytes.byteLength))) {
                return Response.json({ success: false }, { status: 400 });
            }
            return Response.json({ success: true });
        }
        if (path.endsWith('/open')) {
            const gate = nextGate; nextGate = null;
            if (gate) await gate.promise;
            if (expireOpen) {
                expireOpen = false;
                return Response.json({ error: 'Prepared transfer expired' }, { status: 410 });
            }
            const { createTransferManifestHasher } = await import('@/sync/domains/transfers/runtime/transferRuntime/plumbing/transferManifestHasher');
            const hasher = createTransferManifestHasher(); hasher.update(exported.bytes);
            // The producer side of the finite envelope the client binds to its verified carrier admission.
            const { startFiniteTransfer } = await import('@/sync/domains/transfers/runtime/transferRuntime/plumbing/finiteTransferCrypto');
            const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
            const { resolvePortableServerIdentityForRoutingId } = await import('@/sync/domains/server/resolvePortableServerIdentityForRoutingId');
            const homeId = input.owner?.homeId ?? resolvePortableServerIdentityForRoutingId(getActiveServerSnapshot().serverId);
            // The native tunnel is admitted by its handshake grant; the Home RPC carrier by the operation it carries.
            const admitted = carrier === 'native' ? lastGrant : await (async () => {
                const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
                const accountId = input.owner?.accountId ?? captureActiveServerAccountScopeLifetime()?.scope.accountId;
                return accountId ? { accountId, grantId: exported.transferId } : null;
            })();
            if (!homeId || !admitted) return Response.json({ error: 'Fixture carrier admission unavailable' }, { status: 503 });
            const manifest = { transferId: exported.transferId, totalChunks: 1, sizeBytes: exported.bytes.byteLength, manifestHash: hasher.digestManifestHash() };
            const sender = finiteSenders.get(exported.transferId) ?? await startFiniteTransfer({
                context: { homeId, accountId: admitted.accountId, grantId: admitted.grantId, transferId: exported.transferId, direction: 'download' },
                manifest, recipientPublicKeyBase64 });
            finiteSenders.set(exported.transferId, sender);
            return Response.json(sender.manifest);
        }
        if (path.endsWith('/chunks/0')) {
            if (failChunk) {
                failChunk = false;
                return Response.json({ error: 'Fixture transfer interrupted' }, { status: 503 });
            }
            const sender = finiteSenders.get(exported.transferId);
            if (!sender) return Response.json({ error: 'Fixture transfer was not opened' }, { status: 409 });
            return Response.json({ transferId: exported.transferId, kind: 'chunk', sequence: 0,
                payloadBase64: await sender.sealChunk(0, exported.bytes) });
        }
        return new Response('{}', { status: 404 });
    }
    return {
        origin: SESSION_FILE_MACHINE_CARRIER_ORIGIN, prepares, preparedPaths, httpRequests, grantRequests,
        nativeStarts: sdk.start, nativeStops: sdk.stop,
        get activeNativeTunnelIds() { return [...sdk.tunnels.keys()]; },
        setPayload(nextBytes: Uint8Array, nextName = name) { bytes = nextBytes; name = nextName; },
        deferNextOpen() { const gate = createDeferred<void>(); nextGate = gate; return gate; },
        expireNextOpen() { expireOpen = true; },
        failNextChunk() { failChunk = true; },
        /** Holds the next transfer after its bytes arrived, before the daemon confirms it. */
        deferNextComplete() { const gate = createDeferred<void>(); completeGate = gate; return gate; },
        rpc(request: FileViewRpcRequest) {
            if (request.method === RPC_METHODS.STAT_FILE) return { success: true, exists: true, kind: 'file', sizeBytes: bytes.byteLength };
            if (request.method === getActionSpec('daemon.filesystem.readFile').bindings?.rpcMethod) {
                return FilesystemReadFileOutputSchema.parse({ success: true, content: Buffer.from(bytes).toString('base64') });
            }
            if (request.method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE) return { success: true };
            if (request.method === RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT || request.method === RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK
                || request.method === RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE || request.method === RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT) {
                return (async () => {
                    const phase = PreparedTransferRpcRequestV1Schema.parse(request.payload);
                    if (resolvePreparedTransferRpcPhaseV1(phase.path, phase.httpMethod, phase.body) !== request.method
                        || phase.authorizationToken !== EXPORT_TOKEN) throw new Error('Wrong prepared transfer capability or phase');
                    const response = await preparedExportResponse('rpc', phase.path, phase.recipientPublicKeyBase64 ?? '', phase.body);
                    return PreparedTransferRpcResponseV1Schema.parse({ status: response.status,
                        contentType: 'application/json', body: await response.text() });
                })();
            }
            const isFilesystemDownload = request.method === getActionSpec('daemon.filesystem.download').bindings?.rpcMethod;
            if (!isFilesystemDownload && request.method !== RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE) return undefined;
            prepares.push(request);
            if (isFilesystemDownload) {
                return (async () => {
                    // The Account Action supplies its input directly to the native effect.
                    const download = FilesystemDownloadInputSchema.parse(request.payload);
                    const transferId = `preview-transfer-${++counter}`;
                    const exportedBytes = new Uint8Array(bytes);
                    const exportedName = name;
                    const { createTransferManifestHasher } = await import('@/sync/domains/transfers/runtime/transferRuntime/plumbing/transferManifestHasher');
                    const hasher = createTransferManifestHasher(); hasher.update(exportedBytes);
                    const manifestHash = hasher.digestManifestHash();
                    const endpoint = registerExport({ transferId, bytes: exportedBytes, destinationId: download.destination.destinationId, manifestHash });
                    return FilesystemDownloadOutputSchema.parse({ success: true, status: 'accepted', operationId: transferId,
                        destinationId: download.destination.destinationId,
                        prepared: { transferId, name: exportedName, sizeBytes: exportedBytes.byteLength, manifestHash, expiresAt: Date.now() + 60_000,
                            endpointCandidates: [endpoint] },
                    });
                })();
            }
            // This is the external daemon wire bag, not an internal parser.
            const payload = request.payload as { t?: string; handle?: { name: string } };
            const transferId = `preview-transfer-${++counter}`;
            const exportedName = payload.t === 'composer_media_stage_inspect_v1' ? payload.handle?.name ?? name : name;
            const endpoint = registerExport({ transferId, bytes: new Uint8Array(bytes) });
            return { success: true, transferId, name: exportedName, sizeBytes: bytes.byteLength, expiresAt: Date.now() + 60_000,
                endpointCandidates: [endpoint] };
        },
        async request(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/machines/peer/mediation/route-grants') {
                const request = DirectRouteGrantRequestV2Schema.parse(JSON.parse(String(init?.body)));
                grantRequests.push(request);
                const payload = { v: 2 as const, grantId: `preview-grant-${grantRequests.length}`, accountId: input.owner?.accountId ?? 'alice', machineId: request.machineId,
                    flowKind: request.flowKind, routeKind: request.routeKind, scope: request.scope, iat: Date.now(), exp: Date.now() + request.ttlMs,
                    aud: 'happier-daemon-route-grant' as const, endpointFingerprint: request.endpointFingerprint,
                    proofKind: 'ephemeral_ml_dsa_65' as const, ephemeralPublicKeyBase64Url: request.ephemeralPublicKeyBase64Url, iroh: request.iroh };
                const serverKey = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(6)), secretKey: new Uint8Array(32).fill(6) };
                const signature = signMlDsa65(new TextEncoder().encode(createDirectRouteGrantSigningInputV2(payload)), serverKey.secretKey);
                const grant = SignedDirectRouteGrantV2Schema.parse({ payload, signature: { keyId: 'preview-home-signing-key', alg: 'ml-dsa-65', valueBase64Url: Buffer.from(signature).toString('base64url') } });
                return Response.json({ ok: true, grant });
            }
            if (parsed.origin !== SESSION_FILE_MACHINE_CARRIER_ORIGIN) return new Response('{}', { status: 404 });
            httpRequests.push({ url: parsed.href, signal: init?.signal });
            const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
            const recipient = new Headers(init?.headers).get('x-happier-transfer-recipient-public-key') ?? '';
            return preparedExportResponse('native', parsed.pathname, recipient, body);
        },
    };
}
