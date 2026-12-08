import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import * as fs from '@happier-dev/plugin-sdk/fs';

it('allocates a process-owned Happier temp directory and removes its owner marker on cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-sdk-temp-test-'));
  try {
    const allocation = fs.createHappierTempDir({ purpose: 'plugin-test', root });
    expect(allocation).toBeInstanceOf(Promise);
    const directory = await allocation;
    const ownerPath = directory + '.owner.json';
    expect(JSON.parse(await readFile(ownerPath, 'utf8'))).toMatchObject({
      v: 1, purpose: 'plugin-test', pid: process.pid,
    });
    await fs.removeHappierTempDirAsync(directory);
    await expect(readFile(ownerPath)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
