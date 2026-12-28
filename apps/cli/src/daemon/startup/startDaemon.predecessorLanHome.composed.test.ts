import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';

import { startDaemonAwayFromSavedHttpHome } from '@/daemon/testkit/savedHttpHomeDaemon.composed.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';

it('opens daemon control with the unmodified 0.2 saved LAN profile', async () => {
  const address = 'http://10.200.94.10:53288';
  const baseFetch = globalThis.fetch;
  // No packets leave the fixture. The predecessor Home is temporarily unavailable.
  const proxy = createServer((_request, response) => response.writeHead(502).end());
  const keys = ['http_proxy', 'HTTP_PROXY', 'no_proxy', 'NO_PROXY'];
  const env = createEnvKeyScope(keys);
  let daemon: Awaited<ReturnType<typeof startDaemonAwayFromSavedHttpHome>> | undefined;
  let settingsFile = '';
  let profileId = '';
  const token = Buffer.from('{"alg":"none"}').toString('base64url') + '.'
    + Buffer.from('{"sub":"predecessor-account","session":"predecessor-terminal"}').toString('base64url') + '.fixture';
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const proxyAddress = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  env.patch({ http_proxy: proxyAddress, HTTP_PROXY: proxyAddress, no_proxy: '127.0.0.1', NO_PROXY: '127.0.0.1' });
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if ((input instanceof Request ? input.url : String(input)).startsWith(address)) {
      throw new TypeError('Fixture Home is unavailable');
    }
    return baseFetch(input, init);
  });
  const profile = (id: string) => ({
    id, name: 'Existing Home', serverUrl: address, webappUrl: 'https://app.happier.dev',
    createdAt: 1, updatedAt: 2, lastUsedAt: 3,
  });
  try {
    daemon = await startDaemonAwayFromSavedHttpHome({
      serverUrl: address, token,
      async writePredecessorSettings(file, id) {
        settingsFile = file;
        profileId = id;
        await writeFile(file, JSON.stringify({
          schemaVersion: 6, onboardingCompleted: true, activeServerId: id, servers: { [id]: profile(id) },
        }));
      },
    });
    expect(await daemon.list()).toMatchObject({ children: [] });
    const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
    expect(settings.activeServerId).toBe(profileId);
    expect(settings.servers[profileId]).toEqual(profile(profileId));
  } finally {
    await daemon?.stop();
    fetch.mockRestore();
    env.restore();
    await new Promise<void>(resolve => { proxy.close(() => resolve()); proxy.closeAllConnections(); });
  }
}, 300_000);
