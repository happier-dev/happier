import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';

import { startDaemonAwayFromSavedHttpHome } from '@/daemon/testkit/savedHttpHomeDaemon.composed.testkit';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';

it('waits for a Home with a connection record and says who answers at its address instead of ending', async () => {
  const token = [{ alg: 'none' }, { sub: 'made-up', session: 'made-up' }]
    .map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + `.${randomUUID()}`;
  const paths: string[] = [];
  let credentials = 0;
  let serverIdentity: { serverIdentityId?: string } = { serverIdentityId: 'srv_other' };
  const other = createServer((request, response) => {
    paths.push(request.url?.split('?')[0] ?? '');
    if (JSON.stringify([request.url, request.headers]).includes(token)) credentials += 1;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity } }));
  });
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
  const serverUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  let daemon: Awaited<ReturnType<typeof startDaemonAwayFromSavedHttpHome>> | undefined;
  try {
    daemon = await startDaemonAwayFromSavedHttpHome({ serverUrl, token, startsBeforeLocalControl: true,
      saveHome: async serverId => {
        await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: serverId, observation: 'exact', descriptor: { v: 1,
          homeServerIdentityId: 'srv_saved', canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
      } });
    const readRoute = async () => (await daemon?.readState())?.homeRoute;
    expect(await readRoute()).toEqual({ carrier: null, waitingReason: 'home_identity_mismatch' });
    // The answer changes and the daemon is still there to notice it.
    serverIdentity = {};
    await vi.waitFor(async () => expect(await readRoute()).toEqual({ carrier: null, waitingReason: 'home_unreachable' }),
      { timeout: 30_000, interval: 250 });
    expect(credentials).toBe(0);
    expect(new Set(paths)).toEqual(new Set(['/v1/features']));
  } finally {
    await daemon?.stop();
    await new Promise<void>(resolve => { other.close(() => resolve()); other.closeAllConnections(); });
  }
}, 300_000);
