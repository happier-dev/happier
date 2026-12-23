import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHappierTempDir } from '@happier-dev/cli-common/tempDirs';

let downloadDirectory: string | undefined;

/** Individual payloads are removed by their transfer lifecycle. */
export function createDownloadTransferTempPath(): string {
    // The operating system may clean a temp folder that a long-running process hasn't used for days.
    if (!downloadDirectory || !existsSync(downloadDirectory)) {
        downloadDirectory = createHappierTempDir({ purpose: 'transfer-downloads', lifetime: 'process' });
    }
    return join(downloadDirectory, randomUUID());
}
