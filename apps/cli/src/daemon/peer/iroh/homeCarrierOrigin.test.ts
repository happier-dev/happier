import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { promisify } from 'node:util';
import { HOME_HTTPS_LOCAL_ADMISSION_HEADER } from '@happier-dev/iroh-native/node';
import { resolveInstalledOrganizationPolicy } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { describe, expect, it, vi } from 'vitest';
import { Server as SocketIoServer } from 'socket.io';
import WebSocket, { WebSocketServer } from 'ws';

import { createHomeSocket } from '@/api/client/createHomeSocket';
import axios from '@/api/client/credentialAxios';
import { classifyActionTransportFailure } from '@/api/client/classifyServerEndpointError';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { closeIdleHomeConnections, fetchHomeConnectionObservation, fetchWithConfiguredHomeTransport, fetchWithRecheckedHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { retainManagedHomeHttpsRoute } from '@/utils/proxy/resolveManagedHomeHttpsTransport';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { getDirectHttpAgents } from '@/utils/proxy/agents';
import { readHomeCarrierAdmissionHeaders } from '@/utils/proxy/homeCarrierAdmission';
import { createHomeCarrierOrigin } from './homeCarrierOrigin';

const native = vi.hoisted(() => ({
  prepareManagedHomeHttps: vi.fn(),
  stopManagedHomeHttps: vi.fn(),
}));

// The OS-held HTTPS forwarder is the boundary. The daemon bridge and its HTTP and WebSocket traffic are real.
vi.mock('@happier-dev/iroh-native/node', async importOriginal => ({
  ...await importOriginal<typeof import('@happier-dev/iroh-native/node')>(),
  resolveIrohNodeAddonPath: () => import.meta.filename,
  loadIrohNodeNativeAtPath: () => ({ available: true, native }),
}));

async function listen(server: Server | ReturnType<typeof createHttpsServer>, protocol = 'http'): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('Missing fixture address'));
      resolve(`${protocol}://127.0.0.1:${address.port}`);
    });
  });
}

describe('Home carrier client lifetime', () => {
  it('uses the loopback connection lifetime instead of forwarding upstream hints', async () => {
    const upstream = createServer((_request, response) => {
      response.writeHead(200, { connection: 'keep-alive', 'keep-alive': 'timeout=72' }).end('upstream');
    });
    const origin = await listen(upstream);
    const carrier = await createHomeCarrierOrigin(origin);
    try {
      const response = await fetchWithConfiguredHomeTransport(carrier.origin);
      expect(await response.text()).toBe('upstream');
      expect(response.headers.get('keep-alive')).not.toBe('timeout=72');
    } finally {
      await carrier.release();
      await new Promise<void>(resolve => { upstream.close(() => resolve()); upstream.closeAllConnections(); });
    }
  });

  it('ends a response whose upstream disappears after headers', async () => {
    let source: Socket | undefined;
    const upstream = createServer((request, response) => {
      source = request.socket;
      response.writeHead(200, { 'content-length': '100' }).write('partial');
    });
    const carrier = await createHomeCarrierOrigin(await listen(upstream));
    try {
      const response = await fetchWithConfiguredHomeTransport(carrier.origin);
      expect(response.status).toBe(200);
      let result: 'complete' | 'interrupted' | undefined;
      const reading = response.text().then(() => { result = 'complete'; }, () => { result = 'interrupted'; });
      source!.destroy();
      try {
        await vi.waitFor(() => expect(result).toBe('interrupted'));
      } finally {
        await carrier.release();
        await reading;
      }
    } finally {
      await new Promise<void>(resolve => upstream.close(() => resolve()));
    }
  });

  it('classifies a refused upstream connection as a mutation that was not sent', async () => {
    const upstream = createHttpsServer();
    const origin = await listen(upstream, 'https');
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    const carrier = await createHomeCarrierOrigin(origin);
    try {
      const error = await axios.post(carrier.origin, { requested: true }).catch((failure: unknown) => failure);
      expect(classifyActionTransportFailure(error, {
        mutation: true, requestIssued: true, cancelled: false,
      })).toBe('network');
      await expect(fetchWithConfiguredHomeTransport(carrier.origin)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    } finally {
      await carrier.release();
    }
  });

  it.each(['fetch', 'shared agent'] as const)('answers the first %s request after the upstream was replaced', async client => {
    const upstreams = ['first', 'second'].map(name => createServer((_request, response) => response.end(name)));
    const [first, second] = await Promise.all(upstreams.map(upstream => listen(upstream)));
    const carrier = await createHomeCarrierOrigin(first!);
    const read = async () => client === 'fetch'
      ? await (await fetchWithConfiguredHomeTransport(carrier.origin)).text()
      // Axios sends through this agent. Asking it directly leaves the closed connection no turn to announce itself.
      : await new Promise<string>((resolve, reject) => {
        httpRequest(carrier.origin, { agent: getDirectHttpAgents().httpAgent, headers: readHomeCarrierAdmissionHeaders(carrier.origin) }, response => {
          response.setEncoding('utf8').once('data', resolve).once('error', reject);
        }).once('error', reject).end();
      });
    try {
      expect(await read()).toBe('first');
      // The connection of that request is free again and waits for the next one.
      await new Promise(resolve => setTimeout(resolve, 20));
      carrier.setVerifiedUpstream(second!);
      expect(await read()).toBe('second');
    } finally {
      await carrier.release();
      await Promise.all(upstreams.map(upstream => new Promise<void>(resolve => {
        upstream.close(() => resolve());
        upstream.closeAllConnections();
      })));
    }
  });

  it('uses the interactive managed identity after verified HTTPS replaces Iroh', async () => {
    const initial = createServer((_request, response) => response.end('iroh'));
    const admitted = (request: IncomingMessage) =>
      request.headers[HOME_HTTPS_LOCAL_ADMISSION_HEADER] === 'fixture-admission';
    const nativeListener = createServer((request, response) => {
      response.writeHead(admitted(request) ? 200 : 403).end(request.url);
    });
    const websocket = new WebSocketServer({ noServer: true });
    websocket.on('connection', (socket, request) => socket.send(request.url ?? ''));
    nativeListener.on('upgrade', (request, socket, head) => {
      if (admitted(request)) websocket.handleUpgrade(request, socket, head, client => websocket.emit('connection', client, request));
      else socket.destroy();
    });
    const [initialOrigin, listenerOrigin] = await Promise.all([listen(initial), listen(nativeListener)]);
    const carrier = await createHomeCarrierOrigin(initialOrigin);
    const originalPolicy = configuration.organizationPolicy;
    const env = createEnvKeyScope(['NO_PROXY', 'no_proxy', 'HAPPIER_DAEMON_STARTUP_SOURCE', 'HAPPIER_DAEMON_SERVICE_LABEL']);
    const protectedHome = 'https://managed-home.invalid:8443/home';
    try {
      native.prepareManagedHomeHttps.mockResolvedValue({
        handle: 'fixture', port: Number(new URL(listenerOrigin).port), capability: 'fixture-admission',
      });
      native.stopManagedHomeHttps.mockResolvedValue(undefined);
      env.patch({
        NO_PROXY: 'managed-home.invalid:8443,127.0.0.1', no_proxy: undefined,
        HAPPIER_DAEMON_STARTUP_SOURCE: 'manual', HAPPIER_DAEMON_SERVICE_LABEL: undefined,
      });
      Object.defineProperty(configuration, 'organizationPolicy', { value: resolveInstalledOrganizationPolicy({ file: { status: 'present', raw: JSON.stringify({
        schemaVersion: 4, organization: 'Example',
        home: { url: protectedHome, locked: true, clientCertificate: { reference: 'interactive-grant', locked: true } },
      }) } }) });
      const verified = await fetchWithRecheckedHomeTransport(`${protectedHome}/verify`);
      expect(await verified.text()).toBe('/home/verify');
      expect(await (await fetchWithConfiguredHomeTransport(carrier.origin)).text()).toBe('iroh');

      carrier.setVerifiedUpstream(protectedHome);
      const client = new WebSocket(`${carrier.origin.replace(/^http:/u, 'ws:')}/socket`, {
          headers: readHomeCarrierAdmissionHeaders(carrier.origin),
        });
      const message = once(client, 'message').then(([data]) => String(data));
      try {
        const [response, frame] = await Promise.allSettled([
          fetchWithConfiguredHomeTransport(`${carrier.origin}/features`).then(result => result.text()),
          message,
        ]);
        expect(response).toEqual({ status: 'fulfilled', value: '/home/features' });
        expect(frame).toEqual({ status: 'fulfilled', value: '/home/socket' });
      } finally {
        client.terminate();
      }
    } finally {
      Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy });
      env.restore();
      retainManagedHomeHttpsRoute('home', () => false);
      await Promise.all([
        carrier.release(),
        new Promise<void>(resolve => websocket.close(() => resolve())),
        ...[initial, nativeListener].map(server => new Promise<void>(resolve => {
          server.close(() => resolve());
          server.closeAllConnections();
        })),
      ]);
    }
  });

  it('reuses idle upstream TLS connections until Home connection cleanup', async () => {
    const identity = await createEphemeralTlsServerFixture();
    const roots = getCACertificates('default');
    const upstream = createHttpsServer({
      key: await readFile(identity.privateKeyPath),
      cert: await readFile(identity.leafCertificatePath),
    }, (_request, response) => response.end('ok'));
    const connections = new Set<Socket>();
    upstream.on('secureConnection', socket => connections.add(socket));
    const carrier = await createHomeCarrierOrigin(await listen(upstream, 'https'));
    try {
      setDefaultCACertificates([...roots, await readFile(identity.caCertificatePath, 'utf8')]);
      for (let request = 0; request < 3; request++) {
        expect(await (await fetchWithConfiguredHomeTransport(carrier.origin)).text()).toBe('ok');
      }
      expect(connections.size).toBe(1);
      closeIdleHomeConnections(carrier.origin);
      expect(await (await fetchWithConfiguredHomeTransport(carrier.origin)).text()).toBe('ok');
      expect(connections.size).toBe(2);
    } finally {
      setDefaultCACertificates(roots);
      await carrier.release();
      await new Promise<void>(resolve => { upstream.close(() => resolve()); upstream.closeAllConnections(); });
      await identity.cleanup();
    }
  });

  it.each([
    { proxied: false, bun: false },
    { proxied: true, bun: false },
    ...(process.env.HAPPIER_TEST_BUN_HOME_BRIDGE ? [{ proxied: true, bun: true }] : []),
  ])('uses the saved Home certificate (CONNECT proxy: $proxied, Bun bridge: $bun)', async ({ proxied, bun }) => {
    await withTempDir('home-origin-mtls-', async homeDir => {
      const [serverIdentity, clientIdentity] = await Promise.all([
        createEphemeralTlsServerFixture(),
        createEphemeralTlsServerFixture({ usage: 'client' }),
      ]);
      const [key, cert, ca, serverCa, leaf] = await Promise.all([
        readFile(serverIdentity.privateKeyPath),
        readFile(serverIdentity.leafCertificatePath),
        readFile(clientIdentity.caCertificatePath),
        readFile(serverIdentity.caCertificatePath, 'utf8'),
        readFile(clientIdentity.leafCertificatePath),
      ]);
      const originalCAs = getCACertificates('default');
      const env = createEnvKeyScope([
        'HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'NO_PROXY', 'no_proxy', 'HTTPS_PROXY', 'https_proxy',
      ]);
      let receivedStall = false;
      const observed: Array<{ transport: string; path: string | undefined; peer: string }> = [];
      const record = (transport: string, path: string | undefined, socket: Socket) => {
        if (socket instanceof TLSSocket && socket.authorized) {
          observed.push({ transport, path, peer: socket.getPeerCertificate().fingerprint256 });
        }
      };
      const protectedServer = createHttpsServer({ key, cert, ca, requestCert: true, rejectUnauthorized: true }, (request, response) => {
        record('http', request.url, request.socket);
        if (request.url === '/home/gateway') {
          response.writeHead(403).end('gateway refusal');
          return;
        }
        if (request.url === '/home/stall') {
          receivedStall = true;
          return;
        }
        response.end('protected');
      });
      const otherServer = createHttpsServer({ key, cert, ca, requestCert: true, rejectUnauthorized: false }, (request, response) => {
        record('other-origin', request.url, request.socket);
        response.end('other');
      });
      const sockets = new WebSocketServer({ server: protectedServer });
      sockets.on('connection', (socket, request) => {
        record('websocket', request.url, request.socket);
        socket.send('protected');
      });
      const initial = createServer((_request, response) => response.end('initial'));
      const [initialOrigin, protectedOrigin, otherOrigin] = await Promise.all([
        listen(initial),
        listen(protectedServer, 'https'),
        listen(otherServer, 'https'),
      ]);
      const proxy = createServer();
      const proxySockets = new Set<Socket>();
      const connects: string[] = [];
      proxy.on('connect', (request, socket) => {
        connects.push(request.url ?? '');
        const target = new URL(protectedOrigin);
        const remote = connect(Number(target.port), target.hostname, () => {
          socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          socket.pipe(remote).pipe(socket);
        });
        proxySockets.add(remote);
        remote.on('error', () => socket.destroy()).once('close', () => proxySockets.delete(remote));
        socket.on('error', () => remote.destroy()).once('close', () => remote.destroy());
      });
      const proxyOrigin = await listen(proxy);
      const carrier = await createHomeCarrierOrigin(initialOrigin);
      try {
        setDefaultCACertificates([...originalCAs, serverCa]);
        const profileId = 'home-proxy-fixture';
        const protectedHome = `${protectedOrigin}/home`;
        env.patch({
          HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: profileId, HAPPIER_SERVER_URL: protectedHome,
          HAPPIER_LOCAL_SERVER_URL: undefined, NO_PROXY: '127.0.0.1',
        });
        await writeFile(join(homeDir, 'settings.json'), JSON.stringify({
          schemaVersion: 6, activeServerId: profileId, servers: {
            [profileId]: { id: profileId, serverUrl: protectedHome, webappUrl: protectedHome, clientCertificate: {
              origin: protectedOrigin, certificatePath: clientIdentity.leafCertificatePath, keyPath: clientIdentity.privateKeyPath,
            } },
          },
        }));
        reloadConfiguration();
        const expectedPeer = new X509Certificate(leaf).fingerprint256;
        const control = await axios.get(`${protectedHome}/control`);
        expect(control.data).toBe('protected');
        expect(observed).toEqual([{ transport: 'http', path: '/home/control', peer: expectedPeer }]);
        expect(await (await fetchWithConfiguredHomeTransport(carrier.origin)).text()).toBe('initial');

        carrier.setVerifiedUpstream(protectedHome);
        const settled = observed.length;
        expect((await fetch(`${carrier.origin}/features`, { method: 'POST', body: '{}' })).status).toBe(403);
        const stranger = new WebSocket(`${carrier.origin.replace(/^http:/u, 'ws:')}/socket`);
        await expect(once(stranger, 'open')).rejects.toThrow();
        expect(observed).toHaveLength(settled);
        if (proxied) env.patch({ HTTPS_PROXY: proxyOrigin, https_proxy: undefined, NO_PROXY: '', no_proxy: undefined });
        if (bun) {
          // Keep the TLS peer on Node to verify the certificate's actual fingerprint.
          // Bun runs the production bridge and loads its trust roots at startup.
          const { stdout } = await promisify(execFile)(process.env.HAPPIER_TEST_BUN_HOME_BRIDGE!, [
            '--conditions=happier-source', '--tsconfig-override', 'tsconfig.json', '-e', `
              import { once } from 'node:events';
              import WebSocket from 'ws';
              import { createHomeCarrierOrigin } from './src/daemon/peer/iroh/homeCarrierOrigin.ts';
              import { readHomeCarrierAdmissionHeaders } from './src/utils/proxy/homeCarrierAdmission.ts';
              const carrier = await createHomeCarrierOrigin(process.env.HAPPIER_SERVER_URL);
              const socket = new WebSocket(carrier.origin.replace(/^http:/u, 'ws:') + '/socket', {
                headers: readHomeCarrierAdmissionHeaders(carrier.origin),
              });
              try {
                const [data] = await once(socket, 'message');
                console.log(JSON.stringify({ bun: process.versions.bun, message: String(data) }));
              } finally {
                socket.terminate();
                await carrier.release();
              }
            `,
          ], { env: { ...process.env, NODE_EXTRA_CA_CERTS: serverIdentity.caCertificatePath }, timeout: 10_000 });
          expect(stdout.trim()).toMatch(/"bun":"[^"]+","message":"protected"/u);
          expect(connects).toEqual([new URL(protectedOrigin).host]);
          expect(observed.slice(1)).toEqual([
            { transport: 'websocket', path: '/home/socket', peer: expectedPeer },
          ]);
          return;
        }
        const socket = new WebSocket(`${carrier.origin.replace(/^http:/u, 'ws:')}/socket`, {
          headers: readHomeCarrierAdmissionHeaders(carrier.origin),
        });
        const readMessage = once(socket, 'message').then(([data]) => String(data));
        try {
          await expect(readMessage).resolves.toBe('protected');
          if (proxied) expect(connects).toEqual([new URL(protectedOrigin).host]);
          expect(observed.slice(1)).toEqual([
            { transport: 'websocket', path: '/home/socket', peer: expectedPeer },
          ]);
          expect(await (await fetchWithConfiguredHomeTransport(`${carrier.origin}/features`)).text()).toBe('protected');
          expect(observed.at(-1)).toEqual({ transport: 'http', path: '/home/features', peer: expectedPeer });
        } finally {
          socket.terminate();
        }
        env.patch({ NO_PROXY: '127.0.0.1' });
        await expect.soft(axios.get(`${carrier.origin}/gateway`)).rejects.toMatchObject({ code: 'home_readiness_refused' });
        let abandonedStall = false;
        void fetchWithConfiguredHomeTransport(`${carrier.origin}/stall`).catch(() => { abandonedStall = true; });
        await vi.waitFor(() => expect(receivedStall).toBe(true));
        carrier.setVerifiedUpstream(otherOrigin);
        await vi.waitFor(() => expect(abandonedStall).toBe(true));
        expect(await (await fetchWithConfiguredHomeTransport(carrier.origin)).text()).toBe('other');
        expect(observed.some(({ transport }) => transport === 'other-origin')).toBe(false);
        carrier.setVerifiedUpstream(protectedHome);
        await unlink(clientIdentity.privateKeyPath);
        const refusal = { name: 'HomeClientCertificateUnavailableError', reason: 'missing' };
        await expect(axios.get(carrier.origin)).rejects.toMatchObject(refusal);
        await expect(fetchWithConfiguredHomeTransport(carrier.origin)).rejects.toMatchObject(refusal);
      } finally {
        setDefaultCACertificates(originalCAs);
        env.restore();
        reloadConfiguration();
        try {
          await carrier.release();
        } finally {
          sockets.close();
          for (const socket of proxySockets) socket.destroy();
          await Promise.all([initial, protectedServer, otherServer, proxy].map(server => new Promise<void>(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
          })));
          await Promise.all([serverIdentity.cleanup(), clientIdentity.cleanup()]);
        }
      }
    });
  }, 30_000);

  it('serves only the requests of this process and keeps their admission from every server', async () => {
    const received: Array<{ server: string; url: string; upgrade: boolean; headers: string }> = [];
    const record = (server: string) => (request: IncomingMessage) => {
      received.push({ server, url: request.url ?? '', upgrade: Boolean(request.headers.upgrade), headers: JSON.stringify(request.headers) });
    };
    const elsewhere = createServer((_request, response) => response.end('elsewhere'));
    const home = createServer((request, response) => {
      if (request.url?.startsWith('/home/v1/updates')) return;
      if (request.url === '/home/moved') response.writeHead(302, { location: `${elsewhereOrigin}/target` }).end();
      else response.end('home');
    });
    elsewhere.on('request', record('elsewhere'));
    home.on('request', record('home'));
    home.on('upgrade', record('home'));
    const io = new SocketIoServer(home, { path: '/home/v1/updates/' });
    const [homeOrigin, elsewhereOrigin] = await Promise.all([listen(home), listen(elsewhere)]);
    const carrier = await createHomeCarrierOrigin(`${homeOrigin}/home`);
    const admission = Object.values(readHomeCarrierAdmissionHeaders(carrier.origin) ?? {})[0] ?? '';
    const homeSocket = createHomeSocket({ endpoint: carrier.origin, token: 'fixture', clientType: 'user-scoped' }, () => process.env);
    try {
      expect((await fetch(`${carrier.origin}/v1/features`)).status).toBe(403);
      const stranger = new WebSocket(`${carrier.origin.replace(/^http:/u, 'ws:')}/v1/updates/?EIO=4&transport=websocket`);
      await expect(once(stranger, 'open')).rejects.toThrow();
      expect(received).toEqual([]);

      expect(await (await fetchWithConfiguredHomeTransport(`${carrier.origin}/v1/features`)).text()).toBe('home');
      expect((await axios.get(`${carrier.origin}/v1/account`)).data).toBe('home');
      expect((await axios.get(`${carrier.origin}/moved`)).data).toBe('elsewhere');
      await homeSocket.transport.connect();
      await vi.waitFor(() => expect(received.some(({ upgrade }) => upgrade)).toBe(true));
      expect(received.map(({ server, url }) => `${server} ${url.split('?')[0]}`)).toEqual(expect.arrayContaining([
        'home /home/v1/features', 'home /home/v1/account', 'elsewhere /target', 'home /home/v1/updates/',
      ]));
      expect(admission.length).toBeGreaterThanOrEqual(32);
      expect(received.filter(({ headers }) => headers.includes(admission))).toEqual([]);
      expect(carrier.origin).not.toContain(admission);
    } finally {
      await homeSocket.transport.destroy();
      await carrier.release();
      await io.close();
      await new Promise<void>(resolve => { elsewhere.close(() => resolve()); elsewhere.closeAllConnections(); });
    }
    expect(readHomeCarrierAdmissionHeaders(carrier.origin)).toBeUndefined();
  });

  it('takes readiness, Axios and sockets directly to the exact registered carrier', async () => {
    const home = createServer((request, response) => {
      if (!request.url?.startsWith('/v1/updates')) response.end('home');
    });
    const io = new SocketIoServer(home, { path: '/v1/updates/' });
    const connectAuthorities: string[] = [];
    const proxy = createServer();
    proxy.on('connect', (request, socket) => {
      connectAuthorities.push(request.url ?? '');
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
    const [homeOrigin, proxyOrigin] = await Promise.all([listen(home), listen(proxy)]);
    const carrier = await createHomeCarrierOrigin(homeOrigin);
    const env = createEnvKeyScope(['HTTP_PROXY', 'NO_PROXY', 'no_proxy']);
    const client = createHomeSocket({
      endpoint: carrier.origin, token: 'fixture', clientType: 'user-scoped', transports: ['websocket'],
    }, () => process.env);
    try {
      env.patch({ HTTP_PROXY: proxyOrigin, NO_PROXY: '', no_proxy: '' });
      const outcomes = await Promise.allSettled([
        fetchHomeConnectionObservation(`${carrier.origin}/v1/features`).then(response => response.text()),
        axios.get(`${carrier.origin}/v1/account`).then(response => response.data),
        client.transport.connect(),
      ]);
      expect(outcomes.map(outcome => outcome.status === 'fulfilled' ? outcome.value : 'failed'))
        .toEqual(['home', 'home', undefined]);
      expect(connectAuthorities).toEqual([]);
      // An ordinary request to another port on the same host still takes CONNECT.
      await expect(fetchHomeConnectionObservation(homeOrigin)).rejects.toThrow();
      expect(connectAuthorities).toEqual([new URL(homeOrigin).host]);
    } finally {
      env.restore();
      await client.transport.destroy();
      await carrier.release();
      await io.close();
      await new Promise<void>(resolve => proxy.close(() => resolve()));
    }
  });

  it.each(['resets', 'closes'] as const)('survives a client that %s before the Home has answered its WebSocket request', async leaving => {
    const upgrading = Promise.withResolvers<Duplex>();
    const home = createServer((_request, response) => response.end('home'));
    home.on('upgrade', (_request, socket) => {
      socket.on('error', () => { /* The carrier may drop this request with its client. */ });
      upgrading.resolve(socket);
    });
    const homeOrigin = await listen(home);
    const carrier = await createHomeCarrierOrigin(homeOrigin);
    const escaped: unknown[] = [];
    const onEscaped = (error: unknown) => { escaped.push(error); };
    process.on('uncaughtException', onEscaped);
    try {
      const client = connect(Number(new URL(carrier.origin).port), '127.0.0.1');
      client.on('error', () => { /* The client resets its own connection. */ });
      client.write(['GET /v1/updates/ HTTP/1.1', 'host: 127.0.0.1', 'connection: Upgrade', 'upgrade: websocket',
        ...Object.entries(readHomeCarrierAdmissionHeaders(carrier.origin) ?? {}).map(([name, value]) => `${name}: ${value}`),
        '', ''].join('\r\n'));
      const waiting = await upgrading.promise;
      if (leaving === 'resets') client.resetAndDestroy(); else client.destroy();
      await once(client, 'close');
      // The late refusal goes to a client that no longer reads.
      waiting.write('HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\n\r\nrestarting');
      await delay(50);
      waiting.end('restarting');
      await once(waiting, 'close');
      expect(await (await fetchWithConfiguredHomeTransport(`${carrier.origin}/v1/features`)).text()).toBe('home');
      expect(escaped).toEqual([]);
    } finally {
      process.removeListener('uncaughtException', onEscaped);
      await carrier.release();
      await new Promise<void>(resolve => { home.close(() => resolve()); home.closeAllConnections(); });
    }
  });

  it.each(['upload', 'waiting-response', 'partial-response'] as const)(
    'closes the upstream TCP socket when the client aborts during %s',
    async phase => {
      const sockets = new Set<Socket>();
      let stalledSocket: Socket | undefined;
      let upstreamClosed = false;
      let resetCode: string | undefined;
      let received!: () => void;
      const admitted = new Promise<void>(resolve => { received = resolve; });
      const upstream = createServer((request, response) => {
        request.resume();
        if (request.url === '/control') {
          response.end('healthy');
          return;
        }
        stalledSocket = request.socket;
        stalledSocket.once('close', () => { upstreamClosed = true; });
        if (phase === 'partial-response') {
          response.writeHead(200);
          response.write('partial');
        }
        received();
      });
      upstream.on('connection', socket => {
        sockets.add(socket);
        socket.on('error', (error: NodeJS.ErrnoException) => { resetCode = error.code; });
        socket.once('close', () => sockets.delete(socket));
      });
      const target = await listen(upstream);
      const carrier = await createHomeCarrierOrigin(target);
      const client = httpRequest(`${carrier.origin}/stall`, {
        method: phase === 'upload' ? 'POST' : 'GET',
        agent: false,
        headers: readHomeCarrierAdmissionHeaders(carrier.origin),
      });
      client.on('error', () => { /* An intentional abort resets this boundary. */ });
      try {
        // A complete inbound GET closes IncomingMessage normally; it must
        // still receive its response rather than be mistaken for an abort.
        const control = await new Promise<string>((resolve, reject) => {
          const request = httpRequest(`${carrier.origin}/control`, { agent: false, headers: readHomeCarrierAdmissionHeaders(carrier.origin) }, response => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', chunk => { body += chunk; });
            response.on('end', () => resolve(body));
            response.on('error', reject);
          });
          request.on('error', reject);
          request.end();
        });
        expect(control).toBe('healthy');
        const responseStarted = new Promise<void>(resolve => {
          client.once('response', response => {
            response.on('error', () => { /* Intentional client-side disconnect. */ });
            response.resume();
            resolve();
          });
        });
        if (phase === 'upload') client.write('unfinished-request-body');
        else client.end();
        await admitted;
        expect(stalledSocket).toBeDefined();
        expect(upstreamClosed).toBe(false);
        if (phase === 'partial-response') await responseStarted;
        client.destroy();
        // Observe the upstream before carrier.release(): lease teardown must
        // not be what makes this assertion pass.
        await vi.waitFor(() => expect(upstreamClosed).toBe(true));
        expect(resetCode).toBe('ECONNRESET');
      } finally {
        client.destroy();
        await carrier.release();
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
      }
    },
  );
});
