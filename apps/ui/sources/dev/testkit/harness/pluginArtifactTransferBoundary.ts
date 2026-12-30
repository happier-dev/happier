import {
    DaemonPluginUiArtifactBytesReadResponseSchema,
    DaemonPluginUiArtifactDownloadRequestV1Schema,
    PLUGIN_UI_ARTIFACT_JSON_TRANSFER_NAME,
    PLUGIN_UI_ARTIFACT_ZIP_TRANSFER_NAME,
    type DaemonPluginUiArtifactBytesReadRequest,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { writeZipEntriesV1 } from '@happier-dev/protocol/archives/zipEntriesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { MachinePublishedDaemonStateV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { PreparedTransferRpcRequestV1Schema, PreparedTransferRpcResponseV1Schema } from '@happier-dev/protocol/machines/transfer/preparedTransferRpcV1';
import { startFiniteTransfer } from '@happier-dev/transfers/node';
import { createTransferManifestHasher } from '@/sync/domains/transfers/runtime/transferRuntime/plumbing/transferManifestHasher';

/** Real finite-transfer declaration, without an Iroh/native transport dependency. */
export const pluginArtifactTransferDaemonState = MachinePublishedDaemonStateV1Schema.parse({
    status: 'running', transfer: { supported: { import: true, export: true }, listenerClasses: {
        loopback_http: { enabled: false, configured: false, active: false },
        tailscale_serve_https: { enabled: false, configured: false, active: false },
    }, lifecycle: { mode: 'lazy_idle_shutdown', version: 1 } },
});

type BoundaryRequest = Readonly<{ method: string; machineId: string; payload: unknown }>;

const methods = new Set<string>([
    RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE,
    RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE,
    RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT,
    RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK,
    RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE,
    RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT,
]);
const methodName = (method: string) => method.slice(method.lastIndexOf(':') + 1);

export function isPluginArtifactTransferRpc(method: string): boolean {
    return methods.has(methodName(method));
}

/**
 * External daemon boundary for composed Artifact consumers. Preparation carries
 * only a capability; the real downloader, Home phase adapter and chunk codec run.
 */
export function createPluginArtifactTransferBoundary(readArtifact: (
    request: Readonly<{ method: string; machineId: string; payload: DaemonPluginUiArtifactBytesReadRequest }>,
) => unknown | Promise<unknown>, finiteHome: Readonly<{ homeId: string; accountId: string }>) {
    // Match transferRuntimeConfig's prepared direct-export default, including large bundles.
    const chunkSizeBytes = 256 * 1024;
    const transfers = new Map<string, {
        bytes: Uint8Array;
        manifestHash: string;
        authorizationToken: string;
        finiteSender?: ReturnType<typeof startFiniteTransfer>;
    }>();
    const requests: BoundaryRequest[] = [];
    let nextTransferId = 0;
    return {
        requests,
        handles: isPluginArtifactTransferRpc,
        request: async (request: BoundaryRequest): Promise<unknown> => {
            requests.push(request);
            const method = methodName(request.method);
            if (method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE) {
                if (request.payload && typeof request.payload === 'object' && 'transferId' in request.payload
                    && typeof request.payload.transferId === 'string') transfers.delete(request.payload.transferId);
                return { success: true };
            }
            if (method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE) {
                const payload = DaemonPluginUiArtifactDownloadRequestV1Schema.parse(request.payload);
                const response = DaemonPluginUiArtifactBytesReadResponseSchema.parse(await readArtifact({ ...request, payload: payload.request }));
                const zip = payload.format === 'zip' && response.ok;
                const bytes = zip
                    ? await writeZipEntriesV1(response.files.map(file => ({ path: file.relativePath, bytes: Buffer.from(file.bytesBase64, 'base64') })),
                        { compression: 'deflate' })
                    : new TextEncoder().encode(JSON.stringify(response));
                const hash = createTransferManifestHasher();
                hash.update(bytes);
                const transferId = `plugin-artifact-fixture-${++nextTransferId}`;
                const authorizationToken = `artifact-token-${nextTransferId}`;
                const manifestHash = hash.digestManifestHash();
                transfers.set(transferId, { bytes, manifestHash, authorizationToken });
                const expiresAt = Date.now() + DIRECT_ROUTE_GRANT_TTL_MS.finiteTransferCarrier;
                return { success: true, transferId, name: zip ? PLUGIN_UI_ARTIFACT_ZIP_TRANSFER_NAME : PLUGIN_UI_ARTIFACT_JSON_TRANSFER_NAME,
                    sizeBytes: bytes.length, expiresAt,
                    endpointCandidates: [{ kind: 'http',
                        url: `http://127.0.0.1:46001/machine-transfers/direct/${Buffer.from(transferId).toString('base64url')}`,
                        authorizationToken, expiresAt }] };
            }
            const phase = PreparedTransferRpcRequestV1Schema.parse(request.payload);
            const encodedId = phase.path.split('/')[3];
            const transferId = Buffer.from(encodedId ?? '', 'base64url').toString();
            const transfer = transfers.get(transferId);
            if (!transfer || phase.authorizationToken !== transfer.authorizationToken) throw new Error('Unknown Artifact transfer capability');
            let body: unknown;
            if (method === RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT) {
                const manifest = { transferId, totalChunks: Math.ceil(transfer.bytes.length / chunkSizeBytes),
                    sizeBytes: transfer.bytes.length, manifestHash: transfer.manifestHash };
                if (!phase.recipientPublicKeyBase64) throw new Error('Missing finite Artifact transfer recipient');
                transfer.finiteSender ??= startFiniteTransfer({
                    context: { ...finiteHome, grantId: transferId, transferId, direction: 'download' },
                    manifest, recipientPublicKeyBase64: phase.recipientPublicKeyBase64,
                });
                body = (await transfer.finiteSender).manifest;
            } else if (method === RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK) {
                const sequence = Number(phase.path.split('/').at(-1));
                const chunk = transfer.bytes.subarray(sequence * chunkSizeBytes, (sequence + 1) * chunkSizeBytes);
                if (!transfer.finiteSender || phase.recipientPublicKeyBase64) throw new Error('Invalid finite Artifact transfer chunk request');
                const sender = await transfer.finiteSender;
                body = { transferId, kind: 'chunk', sequence, payloadBase64: await sender.sealChunk(sequence, chunk) };
            } else {
                body = { success: true };
                transfers.delete(transferId);
            }
            return PreparedTransferRpcResponseV1Schema.parse({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        },
    };
}
