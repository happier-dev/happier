// CLI release QA runs this file on Linux with HAPPIER_M11_FIXTURE_ROOT pointing to the disposable PKCS#11 and nginx fixture.
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type Server as HttpsServer } from 'node:https';
import { createConnection, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { TLSSocket } from 'node:tls';

import { loadIrohNodeNative } from '@happier-dev/iroh-native/node';
import { resolveInstalledOrganizationPolicy } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { Server } from 'socket.io';
import { expect, it } from 'vitest';

import credentialAxios from '@/api/client/credentialAxios';
import { createMachineSocketTransport } from '@/api/machine/connection/createMachineSocketTransport';
import { configuration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import { fetchWithConfiguredHomeTransport, resolveConfiguredHomeTransportForUrl } from './resolveHomeTransportForUrl';

const fixtureRoot = process.env.HAPPIER_M11_FIXTURE_ROOT;

async function listen(server: HttpsServer): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

function peer(socket: Socket): Buffer | undefined {
  if (!(socket instanceof TLSSocket)) throw new Error('Expected the HTTPS fixture to observe the TLS peer');
  return socket.getPeerCertificate().raw;
}

it.skipIf(process.platform !== 'linux' || !fixtureRoot)('uses the selected PKCS#11 identity through CLI HTTP, CONNECT, polling and WebSocket upgrade', async () => {
  if (!fixtureRoot) throw new Error('Missing fixture root');
  const loaded = loadIrohNodeNative();
  expect(loaded.available && typeof loaded.native.prepareManagedHomeHttps === 'function').toBe(true);
  const fixture = (name: string) => readFileSync(join(fixtureRoot, name));
  const ca = fixture('client-ca.pem');
  const tls = { key: fixture('server-key.pem'), cert: fixture('server-cert.pem'), ca, requestCert: true };
  const gatewayRequests: { path: string; peer: Buffer | undefined }[] = [];
  const otherPeers: (Buffer | undefined)[] = [];
  const proxyRequests: { authorized: boolean; peer: Buffer | undefined }[] = [];
  const proxyConnections = new Set<Duplex>();
  const originalPolicy = configuration.organizationPolicy;
  const env = createEnvKeyScope([
    'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  ]);

  const other = createServer({ ...tls, rejectUnauthorized: false }, (request, response) => {
    otherPeers.push(peer(request.socket));
    response.writeHead(200).end('control');
  });
  const otherPort = await listen(other);
  const otherUrl = `https://localhost:${otherPort}/control`;
  const gateway = createServer({ ...tls, rejectUnauthorized: true }, (request, response) => {
    const path = request.url ?? '';
    gatewayRequests.push({ path, peer: peer(request.socket) });
    if (path === '/home/redirect') {
      response.writeHead(307, { location: otherUrl }).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ path }));
  });
  const sockets = new Server(gateway, { path: '/home/v1/updates/' });
  sockets.engine.on('headers', (_headers, request) => {
    const path = request.url ?? '';
    if (path.includes('transport=polling')) gatewayRequests.push({ path, peer: peer(request.socket) });
  });
  gateway.on('upgrade', request => {
    gatewayRequests.push({ path: request.url ?? '', peer: peer(request.socket) });
  });
  const gatewayPort = await listen(gateway);
  const endpoint = `https://localhost:${gatewayPort}/home`;
  const proxy = createServer({ ...tls, rejectUnauthorized: false });
  proxy.on('connection', socket => {
    proxyConnections.add(socket);
    socket.once('close', () => proxyConnections.delete(socket));
  });
  proxy.on('connect', (request, socket, head) => {
    const authorized = request.headers['proxy-authorization'] === `Basic ${Buffer.from('fixture:fixture').toString('base64')}`;
    proxyRequests.push({ authorized, peer: peer(request.socket) });
    if (!authorized || request.url !== `localhost:${gatewayPort}`) {
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      return;
    }
    const upstream = createConnection(gatewayPort, '127.0.0.1');
    socket.once('close', () => upstream.destroy());
    upstream.once('error', () => socket.destroy());
    upstream.once('close', () => socket.destroy());
    upstream.once('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
  });
  const proxyPort = await listen(proxy);
  env.patch({
    HTTPS_PROXY: `https://fixture:fixture@localhost:${proxyPort}`,
    https_proxy: undefined, HTTP_PROXY: undefined, http_proxy: undefined,
    NO_PROXY: `localhost:${otherPort}`, no_proxy: undefined,
    // The test runner isolates XDG configuration before it imports this test.
    XDG_CONFIG_HOME: join(fixtureRoot, 'config'),
    XDG_DATA_HOME: join(fixtureRoot, 'share'),
  });

  const observeCarrier = async (referenceFile: string, certificate: string) => {
    const policy = resolveInstalledOrganizationPolicy({ file: { status: 'present', raw: JSON.stringify({
      schemaVersion: 4, organization: 'SoftHSM2 fixture',
      home: { url: endpoint, locked: true, clientCertificate: { reference: fixture(referenceFile).toString('utf8'), locked: true } },
    }) } });
    Object.defineProperty(configuration, 'organizationPolicy', { value: policy });
    const start = gatewayRequests.length;
    expect(await (await fetchWithConfiguredHomeTransport(`${endpoint}/v1/features`)).json()).toEqual({ path: '/home/v1/features' });
    expect((await credentialAxios.get(`${endpoint}/v1/machines`)).data).toEqual({ path: '/home/v1/machines' });
    const { transport } = createMachineSocketTransport({
      serverUrl: endpoint, token: 'fixture-token', machineId: 'fixture-machine', transports: ['polling', 'websocket'], env: process.env,
    });
    const upgrade = once(sockets.engine, 'connection', { signal: AbortSignal.timeout(10_000) })
      .then(([engine]) => once(engine, 'upgrade', { signal: AbortSignal.timeout(10_000) }));
    try {
      const [, [upgraded]] = await Promise.all([transport.connect(), upgrade]);
      expect(upgraded.name).toBe('websocket');
    } finally {
      await transport.disconnect();
    }
    const observed = gatewayRequests.slice(start);
    const expectedLeaf = fixture(certificate);
    expect(observed.length).toBeGreaterThanOrEqual(4);
    expect(observed.every(entry => entry.peer?.equals(expectedLeaf))).toBe(true);
    const polling = observed.filter(entry => entry.path.includes('transport=polling')).length;
    const websocket = observed.filter(entry => entry.path.includes('transport=websocket')).length;
    expect(polling).toBeGreaterThan(0);
    expect(websocket).toBeGreaterThan(0);
    return { https: observed.length - polling - websocket, polling, websocket };
  };

  try {
    const throughProxy = await observeCarrier('reference', 'client-1.der');
    expect(proxyRequests.length).toBeGreaterThan(0);
    expect(proxyRequests.every(entry => entry.authorized && entry.peer === undefined)).toBe(true);
    const connect = proxyRequests.length;

    env.patch({ NO_PROXY: `localhost:${gatewayPort},localhost:${otherPort}` });
    const direct = await observeCarrier('other-reference', 'client-2.der');
    expect(proxyRequests).toHaveLength(connect);
    const redirect = await fetchWithConfiguredHomeTransport(`${endpoint}/redirect`);
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get('location')).toBe(otherUrl);
    expect(otherPeers).toEqual([]);
    expect(await resolveConfiguredHomeTransportForUrl(otherUrl)).toBeUndefined();
    expect(await (await fetchWithConfiguredHomeTransport(otherUrl)).text()).toBe('control');
    expect(otherPeers).toEqual([undefined]);
    console.info(JSON.stringify({ pkcs11: { throughProxy, direct, connect, redirect: 307, controlWithoutCertificate: 1 } }));
  } finally {
    Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy });
    env.restore();
    await resolveConfiguredHomeTransportForUrl(endpoint);
    for (const socket of proxyConnections) socket.destroy();
    proxy.closeAllConnections();
    other.closeAllConnections();
    await Promise.all([sockets.close(), new Promise<void>(resolve => proxy.close(() => resolve())),
      new Promise<void>(resolve => other.close(() => resolve()))]);
  }
});
