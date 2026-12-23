import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { handleAuthRequest } from './request';

// Part of what a released Home 0.2.29 answers to GET /v1/features.
const released = { serverIdentity: { serverIdentityId: 'srv_released_02' }, machines: { transfer: { serverRouted: { maxBytes: 2147483648 } } },
  session: { messages: { role: true, turns: true }, runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 2 } } };

it.each([
  { home: 'a released 0.2 Home', capabilities: released, asked: false },
  { home: 'a current Home', capabilities: { ...released, ...CURRENT_HOME_CAPABILITIES }, asked: true },
])('asks for approval at $home only when it can pair', async ({ capabilities, asked }) => {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url?.split('?')[0] ?? '');
    response.setHeader('content-type', 'application/json');
    if (request.url?.startsWith('/v1/features')) response.end(JSON.stringify({ features: {}, capabilities }));
    else response.writeHead(503).end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
  try {
    await withTempDir('happier-older-home-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      const refusal = await handleAuthRequest(['--json']).catch((error: unknown) => error);
      const older = { code: 'HOME_TOO_OLD', message: 'This Home is older than this Happier. Update the Home first, then try again.' };
      if (asked) expect(refusal).not.toMatchObject(older);
      else expect(refusal).toMatchObject(older);
      expect(paths.includes('/v1/auth/request')).toBe(asked);
    });
  } finally {
    env.restore();
    reloadConfiguration();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
});
