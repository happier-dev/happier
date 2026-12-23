import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createHappierTempDir } from '@happier-dev/cli-common/tempDirs';

let downloadDirectory: string | undefined;

/** Individual payloads are removed by their transfer lifecycle. */
export function createDownloadTransferTempPath(): string {
    downloadDirectory ??= createHappierTempDir({ purpose: 'transfer-downloads', lifetime: 'process' });
    return join(downloadDirectory, randomUUID());
}
