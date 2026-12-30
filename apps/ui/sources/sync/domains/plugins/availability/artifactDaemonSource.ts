import type { PluginMachineMaterializationV1 } from '@happier-dev/protocol/plugins/availability';
import { readExactZipFilesV1 } from '@happier-dev/protocol/archives/zipEntriesV1';
import {
    DaemonPluginUiArtifactBytesReadRequestSchema,
    DaemonPluginUiArtifactBytesReadResponseSchema,
    PLUGIN_UI_ARTIFACT_JSON_TRANSFER_NAME,
    PLUGIN_UI_ARTIFACT_ZIP_TRANSFER_NAME,
    type DaemonPluginUiArtifactBytesReadResponse,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginUiArtifactDigestV1, PluginUiArtifactFileV1 } from '@happier-dev/protocol/plugins/ui';
import { decodeBase64 } from '@/encryption/base64';
import {
    downloadBulkPayloadViaDirectExportToDestination,
    PLUGIN_UI_ARTIFACT_ZIP_UNSUPPORTED,
} from '@/sync/domains/transfers/runtime/transferRuntime/plumbing/directTransferExportDownload';
import { resolveMachineCarrierRoute } from '@/sync/domains/transfers/runtime/transferRuntime/plumbing/machineCarrierHttpLease';
import { logPluginSurfaceDiagnostic, readPluginSurfaceTransferFailureCodes } from '@/components/plugins/shared/pluginSurfaceDiagnosticLog';

import type {
    PluginArtifactDaemonTransport,
    PluginArtifactFileSet,
    PluginArtifactSourceCandidate,
} from './artifactLease';
import { PluginArtifactSourceError } from './artifactLease';
import type { PluginAccountAvailabilityReader } from './reader';

export type PluginArtifactDaemonFamily = 'reactNative' | 'hostedWeb';

export type PluginArtifactDaemonByteFetcher = (input: Readonly<{
    transport: PluginArtifactDaemonTransport;
    family: PluginArtifactDaemonFamily;
    digest: PluginUiArtifactDigestV1;
    files?: readonly PluginUiArtifactFileV1[];
    signal?: AbortSignal;
}>) => Promise<
    | (DaemonPluginUiArtifactBytesReadResponse & Readonly<{ failureReason?: string }>)
    | Readonly<{ ok: true; fileSet: PluginArtifactFileSet }>
>;

function unavailableArtifactBytes(diagnostic: string): DaemonPluginUiArtifactBytesReadResponse {
    return DaemonPluginUiArtifactBytesReadResponseSchema.parse({
        ok: false,
        code: 'artifact_unavailable',
        diagnostics: [diagnostic],
    });
}

/** The incumbent finite carrier owns route selection, encrypted chunks and cleanup. */
export const fetchPluginArtifactBytesViaMachineTransfer: PluginArtifactDaemonByteFetcher = async (input) => {
    const unavailableTransfer = (failure: unknown) => {
        const transferFailure = readPluginSurfaceTransferFailureCodes(failure);
        const failureReason = transferFailure.outcomeCode ?? transferFailure.osCode;
        logPluginSurfaceDiagnostic({ pluginId: null, contributionId: null, surfaceId: null }, {
            artifactFailure: 'artifact_bytes_fetch_failed',
            artifactDigest: input.digest,
            artifactFamily: input.family,
            transferFailure,
        });
        return { ...unavailableArtifactBytes('artifact_bytes_fetch_failed'), ...(failureReason ? { failureReason } : {}) };
    };
    try {
        const payload = DaemonPluginUiArtifactBytesReadRequestSchema.parse({
            artifactFamily: input.family,
            machineId: input.transport.machineId,
            cacheIdentity: { artifactDigest: input.digest },
        });
        const route = await resolveMachineCarrierRoute(input.transport.machineId, input.transport.serverId, { homeRpcFallback: 'required' });
        if (route.kind === 'unavailable') return unavailableArtifactBytes('artifact_bytes_rpc_unavailable');
        let bytes = new Uint8Array(0);
        let offset = 0;
        const download = (format?: 'zip') => downloadBulkPayloadViaDirectExportToDestination({
            machineId: input.transport.machineId,
            serverId: route.serverId,
            request: { t: 'plugin_ui_artifact_download_v1', request: payload, ...(format ? { format } : {}) },
            // The prepared transfer's declared size owns allocation and validation.
            onInit: async ({ sizeBytes }) => { bytes = new Uint8Array(sizeBytes); offset = 0; },
            destination: {
                writeBytes: async chunk => { bytes.set(chunk, offset); offset += chunk.byteLength; },
                close: async () => {},
                cleanup: async () => { bytes = new Uint8Array(0); offset = 0; },
            },
            acquirePreparedCarrier: async ({ operationId }) => await route.acquire({
                operationId, ...(input.signal ? { signal: input.signal } : {}),
            }),
            ...(input.signal ? { signal: input.signal } : {}),
        });
        let downloaded = await download(input.files ? 'zip' : undefined);
        if (!downloaded.ok && downloaded.errorCode === PLUGIN_UI_ARTIFACT_ZIP_UNSUPPORTED && !input.signal?.aborted) {
            downloaded = await download();
        }
        if (!downloaded.ok) return unavailableTransfer(downloaded);
        try {
            if (downloaded.name === PLUGIN_UI_ARTIFACT_ZIP_TRANSFER_NAME && input.files) {
                const fileSet = await readExactZipFilesV1(bytes, input.files.map(file => ({
                    path: file.relativePath, byteSize: file.byteSize,
                })), input.signal);
                return fileSet ? { ok: true, fileSet } : unavailableArtifactBytes('artifact_bytes_response_invalid');
            }
            if (downloaded.name !== PLUGIN_UI_ARTIFACT_JSON_TRANSFER_NAME) {
                return unavailableArtifactBytes('artifact_bytes_response_invalid');
            }
            const parsed = DaemonPluginUiArtifactBytesReadResponseSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
            return parsed.success ? parsed.data : unavailableArtifactBytes('artifact_bytes_response_invalid');
        } catch {
            return unavailableArtifactBytes('artifact_bytes_response_invalid');
        }
    } catch (error) {
        return unavailableTransfer(error);
    }
};

function decodeDaemonFileSet(
    response: DaemonPluginUiArtifactBytesReadResponse,
    family: PluginArtifactDaemonFamily,
    digest: PluginUiArtifactDigestV1,
): PluginArtifactFileSet | null {
    if (
        !response.ok
        || response.artifactFamily !== family
        || response.artifact.digest !== digest
        || !response.files?.length
    ) {
        return null;
    }
    const files = new Map<string, Uint8Array>();
    for (const file of response.files) {
        if (files.has(file.relativePath)) return null;
        try {
            files.set(file.relativePath, decodeBase64(file.bytesBase64, 'base64'));
        } catch {
            return null;
        }
    }
    return files;
}

/**
 * The daemon byte source for every Artifact family and consumer: it asks the
 * admitted byte suppliers for the selected digest's file set. It decides
 * nothing about currentness or admission; the lease verifies the returned bytes.
 */
export function createPluginArtifactDaemonSource(input: Readonly<{
    family: PluginArtifactDaemonFamily;
    fetchArtifactBytes?: PluginArtifactDaemonByteFetcher;
    /** Current Account advertisements supply byte routes, never execution authority. */
    availability?: Readonly<{ reader: PluginAccountAvailabilityReader; serverId: string }>;
} & (
    | { transport: PluginArtifactDaemonTransport; transports?: never }
    | { transports: readonly PluginArtifactDaemonTransport[]; transport?: never }
)>): PluginArtifactSourceCandidate {
    const fetchArtifactBytes = input.fetchArtifactBytes ?? fetchPluginArtifactBytesViaMachineTransfer;
    return Object.freeze({
        kind: 'daemon' as const,
        fetch: async ({ artifact, files: expectedFiles, signal }) => {
            const availability = input.availability;
            const inventory = availability?.reader.readMaterializations();
            const advertised = (rows: readonly PluginMachineMaterializationV1[], serverId: string) => rows
                .filter(row => row.pluginId === artifact.pluginId && row.uiArtifacts.some(slot =>
                    slot.artifactId === artifact.artifactId && slot.tier === artifact.tier
                    && slot.platform === artifact.platform && slot.artifactDigest === artifact.digest))
                .map(row => ({ machineId: row.machineId, serverId }));
            const seen = new Set<string>();
            let failure: PluginArtifactSourceError | undefined;
            const tryTransports = async (transports: readonly PluginArtifactDaemonTransport[]) => {
                for (const transport of transports) {
                    if (signal?.aborted) return null;
                    const key = JSON.stringify([transport.serverId, transport.machineId]);
                    if (seen.has(key)) continue;
                    seen.add(key);
                    const response = await fetchArtifactBytes({
                        transport,
                        family: input.family,
                        digest: artifact.digest,
                        ...(expectedFiles ? { files: expectedFiles } : {}),
                        ...(signal ? { signal } : {}),
                    });
                    if (signal?.aborted) return null;
                    if (!response.ok) {
                        for (const diagnostic of response.diagnostics) {
                            switch (diagnostic) {
                                case 'artifact_bytes_rpc_unavailable':
                                case 'artifact_bytes_response_invalid':
                                case 'plugin_host_access_disclosure_mismatch':
                                    failure ??= new PluginArtifactSourceError(diagnostic);
                                    break;
                                case 'artifact_bytes_fetch_failed':
                                    failure ??= new PluginArtifactSourceError(diagnostic, response.failureReason);
                                    break;
                            }
                        }
                        continue;
                    }
                    const files = 'fileSet' in response ? response.fileSet : decodeDaemonFileSet(response, input.family, artifact.digest);
                    if (files) return files;
                }
                return null;
            };
            const known = availability && inventory?.kind === 'available'
                ? advertised(inventory.materializations, availability.serverId) : [];
            const files = await tryTransports([...(input.transports ?? [input.transport]), ...known]);
            if (files || signal?.aborted) return files;

            if (availability && inventory?.kind === 'available' && inventory.materializations.some(row =>
                row.pluginId === artifact.pluginId && row.uiArtifactSetDigest !== undefined)) {
                try {
                    const rows = await availability.reader.readExactMaterializations(artifact.pluginId, signal ?? new AbortController().signal);
                    const replica = await tryTransports(advertised(rows, availability.serverId));
                    if (replica || signal?.aborted) return replica;
                } catch (error) {
                    if (signal?.aborted) return null;
                    throw failure ?? error;
                }
            }
            if (failure) throw failure;
            return null;
        },
    });
}
