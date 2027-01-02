import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, it } from 'vitest';

import { installDatabaseWorkbenchPluginFixture } from './databaseWorkbench';

it('registers Workbench source owned by the test run so checkout edits cannot retire its Actions', async () => {
  const testDir = await realpath(await mkdtemp(join(tmpdir(), 'dbw-plugin-fixture-')));
  const calls: Array<{ path: string | undefined; body: string }> = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({ path: request.url, body: Buffer.concat(chunks).toString('utf8') });
    response.writeHead(503, { 'content-type': 'application/json' }).end('{}');
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture HTTP server has no port');
    await expect(installDatabaseWorkbenchPluginFixture({ testDir, daemonPort: address.port })).rejects.toThrow('status=503');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/plugins/development/control');
    const body = JSON.parse(calls[0]!.body);
    expect(body).toMatchObject({ kind: 'registerExplicit', rootPath: expect.any(String) });
    expect(dirname(body.rootPath)).toBe(testDir);
    const entry = join(body.rootPath, 'src', 'index.ts');
    expect(await realpath(entry)).toBe(entry);
  } finally {
    try {
      if (server.listening) await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    } finally {
      await rm(testDir, { recursive: true, force: true });
    }
  }
});
