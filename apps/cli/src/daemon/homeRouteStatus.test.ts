import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { join } from 'node:path';
import { withTempDir } from '@/testkit/fs/tempDir';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { formatPublishedDaemonHomeRoute, formatUnregisteredMachine } from './homeRouteStatus';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
afterEach(() => { env.restore(); reloadConfiguration(); });

it.each([
  { entry: 'without a connection record', record: false, commands: ['happier server use saved', 'happier auth logout'] },
  { entry: 'with a connection record', record: true,
    commands: ['happier server remove saved --force', 'happier server set --server-url http://127.0.0.1:3005'] },
])('names the commands that replace an entry $entry', async ({ record, commands }) => {
  await withTempDir('happier-home-route-status-', async homeDir => {
    env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    const serverUrl = 'http://127.0.0.1:3005';
    await setServerProfileEndpointsById({ id: 'saved', serverUrl, webappUrl: serverUrl, use: true });
    if (record) {
      await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: 'saved', observation: 'exact', descriptor: { v: 1,
        homeServerIdentityId: 'srv_old', canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
    }
    reloadConfiguration();
    const text = await formatPublishedDaemonHomeRoute({ carrier: null, waitingReason: 'home_identity_mismatch' });
    expect([...text.matchAll(/"(happier [^"]+)"/gu)].map(match => match[1])).toEqual(commands);
  });
});

it('still names an unregistered computer when this command has no certificate for the Home the daemon reached another way', async () => {
  await withTempDir('happier-home-route-certificate-', async homeDir => {
    env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    const origin = 'https://127.0.0.1:1';
    await addServerProfile({ name: 'Certificate Home', serverUrl: origin, webappUrl: origin, use: true,
      clientCertificate: { origin, certificatePath: join(homeDir, 'gone.crt'), keyPath: join(homeDir, 'gone.key') } });
    reloadConfiguration();
    await expect(formatUnregisteredMachine({ carrier: 'iroh', certificateReason: 'missing' }))
      .resolves.toBe('not registered — this daemon cannot serve machine RPCs');
  });
});

const declared = { accountStoredContentCompatibility: { v: 1, currentProtocolVersion: 4, minimumProtocolVersion: 2, declarationTransport: 'http-header-and-socket-auth-v1' } };
it.each([
  { home: 'an older Home', status: 200, capabilities: {}, older: true },
  { home: 'a current Home', status: 200, capabilities: declared, older: false },
  { home: 'a Home that answers with an error', status: 500, capabilities: {}, older: false },
  { home: 'nothing', status: null, capabilities: {}, older: false },
])('names $home when this computer is not registered', async ({ status, capabilities, older }) => {
  const server = createServer((_request, response) => {
    response.writeHead(status ?? 500, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_status' }, ...capabilities } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const close = () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  if (status === null) await close();
  try {
    const text = await runWithServerHttpBaseUrl(serverUrl, () => formatUnregisteredMachine({ carrier: 'standard' }));
    expect(text).toBe(older ? 'This Home is older than this Happier. Update the Home first, then try again.'
      : 'not registered — this daemon cannot serve machine RPCs');
  } finally {
    if (status !== null) await close();
  }
});
