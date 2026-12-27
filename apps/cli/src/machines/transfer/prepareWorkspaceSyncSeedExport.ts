import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import type { TransferEndpointCandidate } from '@happier-dev/protocol';
import type { WorkspaceSyncTargetAuthority } from '@/workspaces/sync/workspaceSyncTargetAuthority';
import type { DirectTransferServerLifecycle } from './directTransferServerLifecycle';
import type { DirectPeerOnDemandTransferScope } from './directPeerTransport';
import { createFileTransferPayloadSource, disposeTransferPayloadSource, type TransferPayloadSource } from './transferPayloadSource';

type WorkspaceSyncFileListPublication = Readonly<{
  transferId: string;
  endpointCandidates: readonly TransferEndpointCandidate[];
  expiresAt: number;
  sizeBytes?: number;
  manifestHash?: string;
}>;

/** Publish the source owner's fenced seed and its existing on-demand blobs. */
export async function prepareWorkspaceSyncSeedExport(params: Readonly<{
  lifecycle: Pick<DirectTransferServerLifecycle, 'publishTransferWhenReady'>;
  request: Parameters<WorkspaceSyncTargetAuthority['prepareSourceSeedExport']>[0];
  prepareSourceSeedExport: WorkspaceSyncTargetAuthority['prepareSourceSeedExport'];
}>): Promise<WorkspaceSyncFileListPublication> {
  const prepared = await params.prepareSourceSeedExport(params.request);
  return await publishWorkspaceSyncFileList({ lifecycle: params.lifecycle, operationId: params.request.operationId, prepared });
}

/** The list of a copy's files grows with the project, so it is handed over from a file like the files themselves. */
export async function publishWorkspaceSyncFileList(params: Readonly<{
  lifecycle: Pick<DirectTransferServerLifecycle, 'publishTransferWhenReady'>;
  operationId: string;
  recipientPublicKeyBase64?: string;
  prepared: Readonly<{ payloadSource: TransferPayloadSource; onDemandScope: DirectPeerOnDemandTransferScope }>;
}>): Promise<WorkspaceSyncFileListPublication> {
  const payloadSource = await storeFileList(params.prepared.payloadSource);
  try {
    const published = await params.lifecycle.publishTransferWhenReady({
      transferId: params.operationId,
      payloadSource,
      onDemandScope: params.prepared.onDemandScope,
      ...(params.recipientPublicKeyBase64 === undefined ? {} : { recipientPublicKeyBase64: params.recipientPublicKeyBase64 }),
    });
    return {
      transferId: published.transferId,
      endpointCandidates: published.endpointCandidates,
      expiresAt: published.expiresAt,
      ...(payloadSource.sizeBytes === undefined ? {} : { sizeBytes: payloadSource.sizeBytes }),
      ...(payloadSource.manifestHash === undefined ? {} : { manifestHash: payloadSource.manifestHash }),
    };
  } catch (error) {
    await disposeTransferPayloadSource(payloadSource).catch(() => undefined);
    throw error;
  }
}

async function storeFileList(source: TransferPayloadSource): Promise<TransferPayloadSource> {
  if (source.kind !== 'buffer') return source;
  const directory = createHappierTempDir({ purpose: 'workspace-sync-file-list' });
  const dispose = async () => {
    try { await removeHappierTempDirAsync(directory); }
    finally { await source.dispose?.(); }
  };
  try {
    const filePath = join(directory, 'files.json');
    await writeFile(filePath, source.payload, { flag: 'wx', mode: 0o600 });
    return createFileTransferPayloadSource({ filePath, sizeBytes: source.sizeBytes, manifestHash: source.manifestHash, dispose });
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
}
