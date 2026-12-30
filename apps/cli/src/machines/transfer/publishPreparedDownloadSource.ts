import { rm } from 'node:fs/promises';
import type { DownloadTransferSource } from '@happier-dev/transfers/node';

import { logger } from '@/ui/logger';
import type { DirectTransferServerLifecycle } from './directTransferServerLifecycle';
import { createFileTransferPayloadSource, disposeTransferPayloadSource } from './transferPayloadSource';

/** Transfer ownership of a prepared download file to the registry after publication. */
export async function publishPreparedDownloadSource(input: Readonly<{
  lifecycle: Pick<DirectTransferServerLifecycle, 'publishTransferWhenReady'>;
  transferId: string;
  source: DownloadTransferSource;
}>) {
  const { lifecycle, transferId, source } = input;
  const payloadSource = createFileTransferPayloadSource({
    filePath: source.filePath,
    sizeBytes: source.sizeBytes,
    name: source.name,
    dispose: source.deleteFileOnClose ? async () => { await rm(source.filePath, { force: true }); } : undefined,
    ...(source.sourceOffsetBytes !== undefined ? { sourceOffsetBytes: source.sourceOffsetBytes } : {}),
  });
  const published = await lifecycle.publishTransferWhenReady({ transferId, payloadSource }).catch(async error => {
    await disposeTransferPayloadSource(payloadSource).catch(() => {
      logger.warnLocalFile('[Direct Transfer] Could not dispose the unpublished download payload');
    });
    throw error;
  });
  return { transferId: published.transferId, endpointCandidates: published.endpointCandidates,
    expiresAt: published.expiresAt, name: source.name, sizeBytes: source.sizeBytes };
}
