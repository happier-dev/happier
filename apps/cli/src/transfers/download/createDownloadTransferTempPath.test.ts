import { rmSync } from 'node:fs';
import { writeFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect, it } from 'vitest';

import { createDownloadTransferTempPath } from './createDownloadTransferTempPath';

it('prepares a download after the system cleaned its temp folder', async () => {
    rmSync(dirname(createDownloadTransferTempPath()), { recursive: true });
    const next = createDownloadTransferTempPath();
    try {
        await expect(writeFile(next, 'payload')).resolves.toBeUndefined();
    } finally {
        await rm(dirname(next), { recursive: true, force: true });
    }
});
