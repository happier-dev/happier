import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { createAccountEncryptionCurrentnessFixture, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { createServer as createHttpsServer } from 'node:https';
import { readFile } from 'node:fs/promises';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { Server as SocketIoServer, type Socket as HomeSocket } from 'socket.io';
import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import {
  createSessionRuntimeActivityHomeStub, createSessionTranscriptHomeStub,
} from '@/testkit/backends/apiSessionSocketHarness';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol';
import { createNodeIrohHomeTunnelSession, IrohError } from '@happier-dev/iroh-native/node';

import { configuration, reloadConfiguration } from '@/configuration';
import { readStoredCredentialsForServerId, updateSettings, writeCredentialsTokenOnlyForServerId, writeDaemonState } from '@/persistence';
import axios from '@/api/client/credentialAxios';
import { classifyActionTransportFailure } from '@/api/client/classifyServerEndpointError';
import { createHomeCarrierOrigin } from '@/daemon/peer/iroh/homeCarrierOrigin';
import { forgetSavedHttpHomeAnswer } from '@/api/client/savedHttpHomeAnswer';
import { createAccountSessionClientTransport } from '@/api/client/createAccountSessionClientTransport';
import { resolveServerHttpBaseUrl, resolveServerSocketIoTransports } from '@/api/client/serverHttpBaseUrl';
import { buildDaemonOwnedSpawnChildEnv } from '@/daemon/spawn/daemonOwnedSpawnChildEnvironment';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createRequesterSessionCredentialCustody, readRequesterSessionCredentialsForChild,
  REQUESTER_SESSION_ID_ENV } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { readMcpExecutionSource } from '@/mcp/runtime/mcpExecutionSource';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { seedTestServerProfile } from '@/testkit/serverProfiles';

import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { validateStoredAuthTokenAgainstActiveServer } from '@/auth/validateStoredAuthTokenAgainstActiveServer';

import { runWithRunnerHomeTransport, runWithTypedCommandHomeTransport } from './runWithRunnerHomeTransport';
import { createLoopbackReadinessProbe } from './createLoopbackReadinessProbe';

type NativeModule = NonNullable<Parameters<typeof createNodeIrohHomeTunnelSession>[0]['native']>;
const nativeBoundary = vi.hoisted(() => ({ current: null as NativeModule | null }));

// The addon is the OS/network boundary. Keep the default session factory,
// Home identity verification, carrier policy, and settings resolution real.
vi.mock('@happier-dev/iroh-native/node', async importOriginal => {
  const original = await importOriginal<typeof import('@happier-dev/iroh-native/node')>();
  return { ...original,
    resolveIrohNodeAddonPath: () => import.meta.filename,
    loadIrohNodeNativeAtPath: () => {
      if (!nativeBoundary.current) throw new Error('Native boundary fixture is not installed');
      return { available: true, native: nativeBoundary.current, addonPath: import.meta.filename };
    },
  };
});

const RUNNER_SESSION_CAPABILITIES = {
  ...CURRENT_HOME_CAPABILITIES,
  session: {
    runtimeActivity: { protocolVersion: 2 },
    pendingInput: { protocolVersion: 1 },
    publisherAuthority: { protocolVersion: 1 },
  },
};
const SERVER_ID = 'runner-home';
const DESCRIPTOR = HomeConnectionDescriptorV1Schema.parse({
  v: 1,
  homeServerIdentityId: 'srv_runner_home',
  canonicalServerUrl: 'https://runner-home.example.test',
  revision: 1,
  endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
});

function createNativeBoundary() {
  let route: RequestListener | undefined;
  let attachSocketServer: ((server: Server) => void) | undefined;
  let nextEndpoint = 0;
  let nextTunnel = 0;
  let connectionActive = true;
  let failure: IrohError | null = null;
  let reportedHomeId = DESCRIPTOR.homeServerIdentityId;
  let reportedEndpointId = 'a'.repeat(64);
  const endpoints = new Set<string>();
  const listeners = new Map<string, { server: Server; origin: string; endpointHandle: string }>();
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected native operation'); };
  const closeListener = async (tunnelId: string) => {
    const listener = listeners.get(tunnelId);
    if (!listener) return;
    await new Promise<void>((resolve, reject) => {
      listener.server.close(error => error ? reject(error) : resolve());
      listener.server.closeAllConnections();
    });
    listeners.delete(tunnelId);
  };
  const native = {
    getAvailability: (): never => { throw new Error('Unexpected availability read'); },
    startHomeAcceptor: unexpected, stopHomeAcceptor: unexpected,
    getEndpointStatus: unexpected,
    getTunnelStatus: async (tunnelId) => {
      const listener = listeners.get(tunnelId);
      return listener ? { tunnelId, endpointHandle: listener.endpointHandle, runtimeOrigin: listener.origin,
        homeServerIdentityId: reportedHomeId, carrier: 'iroh', observedPath: 'direct', connectionActive,
        streamsOpened: 0, startedAtMs: 1 } : null;
    },
    startMachineAcceptor: unexpected, stopMachineAcceptor: unexpected,
    getMachineAcceptorStatus: unexpected, startMachineTunnel: unexpected,
    startMachineHttpTunnel: unexpected, stopMachineTunnel: unexpected, getMachineTunnelStatus: unexpected,
    createEndpoint: async (input) => {
      const endpointHandle = `endpoint-${++nextEndpoint}`;
      endpoints.add(endpointHandle);
      return { endpointHandle, endpointId: nextEndpoint.toString(16).padStart(64, '0'),
        relayPolicy: input.relayPolicy ?? 'automatic', relayMode: 'disabled' as const,
        capProfile: 'homeInteractive' as const, relayUrls: [] };
    },
    ensureHomeTunnel: async (input) => {
      if (failure) throw failure;
      // Substitute the native tunnel's loopback listener at the network boundary.
      const server = createServer((request, response) => {
        if (!connectionActive) { request.socket.destroy(); return; }
        if (route && request.url !== '/v1/features') { route(request, response); return; }
        if (request.url === '/v1/auth/ping') { response.writeHead(200).end(); return; }
        if (request.url !== '/v1/features') { response.writeHead(404).end(); return; }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ features: {}, capabilities: {
          ...RUNNER_SESSION_CAPABILITIES, serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
        } }));
      });
      attachSocketServer?.(server);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected native fixture TCP address');
      const runtimeOrigin = `http://127.0.0.1:${address.port}`;
      const tunnelId = `tunnel-${++nextTunnel}`;
      listeners.set(tunnelId, { server, origin: runtimeOrigin, endpointHandle: input.endpointHandle });
      return { tunnelId, endpointHandle: input.endpointHandle,
        homeServerIdentityId: reportedHomeId, homeEndpointId: reportedEndpointId,
        runtimeOrigin, observedPath: 'direct' as const, carrier: 'iroh' as const, startedAtMs: 1 };
    },
    releaseHomeTunnel: closeListener,
    shutdownEndpoint: async ({ endpointHandle }) => {
      for (const [id, listener] of listeners) {
        if (listener.endpointHandle === endpointHandle) await closeListener(id);
      }
      endpoints.delete(endpointHandle);
    },
  } satisfies NativeModule;
  return { native, endpoints, listeners,
    openedTunnels: () => nextTunnel,
    serveAccountRoutes: (handler: RequestListener, attach?: (server: Server) => void) => {
      route = handler;
      attachSocketServer = attach;
    },
    failWith: (error: IrohError) => { failure = error; },
    disconnectHome: () => {
      connectionActive = false;
      for (const listener of listeners.values()) listener.server.closeAllConnections();
      failure = new IrohError('home_unreachable', 'Home no longer answers at the old Iroh address');
    },
    reportHomeId: (id: string) => { reportedHomeId = id; },
    reportEndpointId: (id: string) => { reportedEndpointId = id; },
    close: async () => {
      for (const id of listeners.keys()) await closeListener(id);
      endpoints.clear();
    },
  };
}

describe('runWithRunnerHomeTransport', () => {
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL',
    'HAPPIER_HOME_CARRIER_POLICY', 'HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS', 'NO_PROXY', 'no_proxy',
    'HAPPIER_IROH_RELAY_POLICY', 'HAPPIER_IROH_RELAY_URLS', 'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID']);
  let homeDir: string;
  let boundary: ReturnType<typeof createNativeBoundary>;

  beforeEach(async () => {
    homeDir = await createTempDir('happier-runner-home-');
    env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: SERVER_ID,
      HAPPIER_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
      HAPPIER_HOME_CARRIER_POLICY: 'automatic', HAPPIER_IROH_RELAY_POLICY: 'disabled',
      HAPPIER_IROH_RELAY_URLS: undefined, HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: undefined, NO_PROXY: '127.0.0.1,nas.lan', no_proxy: '127.0.0.1,nas.lan' });
    reloadConfiguration();
    await seedTestServerProfile({ id: SERVER_ID, homeId: DESCRIPTOR.homeServerIdentityId,
      serverUrl: DESCRIPTOR.canonicalServerUrl });
    await updateSettings(settings => ({ ...settings, activeServerId: SERVER_ID,
      servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], homeConnectionDescriptor: DESCRIPTOR,
      } } }));
    reloadConfiguration();
    boundary = createNativeBoundary();
    nativeBoundary.current = boundary.native;
  });

  afterEach(async () => {
    await boundary?.close();
    nativeBoundary.current = null;
    env.restore();
    reloadConfiguration();
    await removeTempDir(homeDir);
    vi.unstubAllGlobals();
  });

  describe('saved Home connections', () => {
    async function saveHomeAt(canonicalServerUrl: string) {
      await seedTestServerProfile({ id: SERVER_ID, homeId: DESCRIPTOR.homeServerIdentityId, serverUrl: canonicalServerUrl });
      await updateSettings(settings => ({ ...settings, activeServerId: SERVER_ID, servers: { ...settings.servers,
        [SERVER_ID]: { ...settings.servers![SERVER_ID], homeConnectionDescriptor: { ...DESCRIPTOR, canonicalServerUrl } } } }));
      reloadConfiguration();
    }
    async function typeCommand(...args: string[]) {
      const { dispatchCli } = await import('@/cli/dispatch');
      const output = captureStdoutJsonOutput();
      const exitCode = process.exitCode;
      try {
        await dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
        return output.json();
      } finally {
        process.exitCode = exitCode;
        output.restore();
      }
    }

    async function listenAsHttpsHome(identity: string, trusted: boolean, clientCa?: Buffer, slowFirstProbe = false) {
      const fixture = await createEphemeralTlsServerFixture({ keys: 'P-384' });
      const [key, cert, ca] = await Promise.all([readFile(fixture.privateKeyPath),
        readFile(fixture.leafCertificatePath), readFile(fixture.caCertificatePath, 'utf8')]);
      const roots = getCACertificates('default');
      if (trusted) setDefaultCACertificates([...roots, ca]);
      const requests: { path: string; signed: boolean }[] = [];
      let featuresUnavailable = false;
      const server = createHttpsServer({ key, cert,
        ...(clientCa ? { ca: clientCa, requestCert: true, rejectUnauthorized: true } : {}),
      }, (request, response) => {
        const path = new URL(request.url ?? '/', 'http://home').pathname;
        requests.push({ path, signed: Boolean(request.headers.authorization) });
        if (featuresUnavailable && path === '/v1/features') { response.writeHead(503).end(); return; }
        if (slowFirstProbe && requests.length === 1 && path === '/v1/features') return;
        const body = path === '/v1/features' ? { features: {}, capabilities: {
          ...RUNNER_SESSION_CAPABILITIES, serverIdentity: { serverIdentityId: identity },
        } } : path === '/v2/account/settings' ? { content: null, version: 0 }
          : path === '/v1/account/encryption/currentness' ? createAccountEncryptionCurrentnessFixture({ mode: 'plain' })
            : path === '/v1/machines' ? []
            : path.startsWith('/v1/access-keys/') ? { accessKey: { data: 'fixture' } }
              : path === '/v1/auth/ping' ? {} : undefined;
        response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      return { server, requests, disableFeatures: () => { featuresUnavailable = true; }, origin: `https://127.0.0.1:${(server.address() as AddressInfo).port}`, close: async () => {
        setDefaultCACertificates(roots);
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
        await fixture.cleanup();
      } };
    }

    async function listenAsHome(identity: string) {
      const requests: string[] = [];
      const server = createServer((request, response) => {
        requests.push(String(request.url));
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ features: {}, capabilities: {
          ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: identity } } }));
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
      return { requests, origin: `http://127.0.0.1:${address.port}`,
        close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
    }

    async function saveRelayHome(url: string) {
      await seedTestServerProfile({ id: SERVER_ID, homeId: DESCRIPTOR.homeServerIdentityId, serverUrl: url,
        endpoints: [{ kind: 'https', url }, ...DESCRIPTOR.endpoints] });
      reloadConfiguration();
    }

    it('moves a running Session from HTTPS to Iroh and back with its queued message and captured URL', async () => {
      const direct = await listenAsHttpsHome(DESCRIPTOR.homeServerIdentityId, true);
      const directPort = new URL(direct.origin).port;
      const transcript = createSessionTranscriptHomeStub();
      const activity = createSessionRuntimeActivityHomeStub({ machineId: 'fixture-machine' });
      const sessionId = 'carrier-switch-session';
      const token = 'fixture-session-sign-in';
      const queuedText = 'message queued during the cut';
      const signedIrohPaths: string[] = [];
      const deliveries: string[] = [];
      const directSockets: HomeSocket[] = [];
      const irohSockets: HomeSocket[] = [];
      const socketServers: SocketIoServer[] = [];
      const attach = (server: Server, route: string, sockets: HomeSocket[]) => {
        const io = new SocketIoServer(server, { path: '/v1/updates/' });
        socketServers.push(io);
        io.on('connection', socket => {
          if (socket.handshake.auth.sessionId !== sessionId || socket.handshake.auth.token !== token) return;
          sockets.push(socket);
          socket.onAny((event, payload, ack) => {
            if (typeof ack !== 'function') return;
            const answer = transcript.answer(event, payload) ?? activity.answer(event, payload);
            if (answer !== null) {
              if (JSON.stringify(payload).includes(queuedText)) deliveries.push(route);
              ack(answer);
            }
          });
        });
      };
      attach(direct.server, 'HTTPS', directSockets);
      boundary.serveAccountRoutes((request, response) => {
        if (request.headers.authorization === `Bearer ${token}`) signedIrohPaths.push(request.url ?? '');
        if (request.url === '/v1/auth/ping') response.writeHead(200).end();
        else response.writeHead(404).end();
      }, server => attach(server, 'Iroh', irohSockets));
      const cutDirect = async () => {
        const closed = new Promise<void>(resolve => direct.server.close(() => resolve()));
        direct.server.closeAllConnections();
        for (const socket of socketServers[0]!.sockets.sockets.values()) socket.conn.close();
        await closed;
      };

      try {
        await saveRelayHome(direct.origin);
        env.patch(buildDaemonOwnedSpawnChildEnv());
        reloadConfiguration();
        await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token });
        await runWithRunnerHomeTransport(async () => {
          const held = createAccountSessionClientTransport(token);
          const client = createTestApiSessionClient(ApiSessionClient, token, createPlainSessionFixture({ id: sessionId }), {
            localMachineId: 'fixture-machine', transport: held,
          });
          const readiness = createLoopbackReadinessProbe({ serverUrl: held.serverUrl, token });
          const waitForSocket = (sockets: HomeSocket[], count: number) =>
            expect.poll(() => sockets.length, { timeout: 5_000 }).toBe(count);
          try {
            await waitForSocket(directSockets, 1);
            expect(boundary.openedTunnels()).toBe(0);
            await expect(readiness()).resolves.toEqual({ status: 'ready' });
            expect(direct.requests).toContainEqual({ path: '/v1/auth/ping', signed: true });

            await cutDirect();
            const now = Date.now();
            const queued = await client.enqueueUserTextMessageCommitted(queuedText, {
              localId: 'held-carrier-queue', createdAt: now, updatedAt: now,
              provenance: { kind: 'non_dependent', source: 'history' },
            });
            expect(queued.persisted).toBe(true);
            expect(deliveries).toEqual([]);

            await waitForSocket(irohSockets, 1);
            expect(resolveServerHttpBaseUrl()).toBe(held.serverUrl);
            expect(signedIrohPaths).toContain('/v1/auth/ping');
            await expect.poll(() => deliveries, { timeout: 5_000 }).toEqual(['Iroh']);

            await new Promise<void>(resolve => direct.server.listen(Number(directPort), '127.0.0.1', resolve));
            irohSockets[0]!.conn.close();
            await waitForSocket(irohSockets, 2);
            expect(directSockets).toHaveLength(1);

            boundary.disconnectHome();
            irohSockets[1]!.conn.close();
            await waitForSocket(directSockets, 2);
            expect(resolveServerHttpBaseUrl()).toBe(held.serverUrl);
            const signedDirectPings = () => direct.requests.filter(r => r.signed && r.path === '/v1/auth/ping').length;
            const before = signedDirectPings();
            await expect(readiness()).resolves.toEqual({ status: 'ready' });
            expect(signedDirectPings()).toBeGreaterThan(before);
            expect(deliveries).toEqual(['Iroh']);
          } finally {
            await client.close();
            for (const io of socketServers) io.engine.close();
          }
        });
      } finally {
        for (const io of socketServers) io.engine.close();
        await direct.close();
      }
    }, 25_000);

    it('retries a refused HTTP exchange while the Session socket stays connected', async () => {
      const direct = await listenAsHttpsHome(DESCRIPTOR.homeServerIdentityId, true);
      const io = new SocketIoServer(direct.server, { path: '/v1/updates/' });
      const sessionId = 'carrier-retry-session';
      const token = 'fixture-session-retry';
      const transcript = createSessionTranscriptHomeStub();
      const activity = createSessionRuntimeActivityHomeStub({ machineId: 'fixture-machine' });
      const sockets: HomeSocket[] = [];
      io.on('connection', socket => {
        if (socket.handshake.auth.sessionId !== sessionId || socket.handshake.auth.token !== token) return;
        sockets.push(socket);
        socket.onAny((event, payload, ack) => {
          if (typeof ack !== 'function') return;
          const answer = transcript.answer(event, payload) ?? activity.answer(event, payload);
          if (answer !== null) ack(answer);
        });
      });
      const unavailable = createTcpServer();
      await new Promise<void>(resolve => unavailable.listen(0, '127.0.0.1', resolve));
      const refusedPort = (unavailable.address() as AddressInfo).port;
      await new Promise<void>(resolve => unavailable.close(() => resolve()));
      const carrier = await createHomeCarrierOrigin(`https://127.0.0.1:${refusedPort}`);
      try {
        await saveRelayHome(direct.origin);
        env.patch(buildDaemonOwnedSpawnChildEnv());
        reloadConfiguration();
        await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token });
        await runWithRunnerHomeTransport(async () => {
          const client = createTestApiSessionClient(ApiSessionClient, token, createPlainSessionFixture({ id: sessionId }), {
            localMachineId: 'fixture-machine', transport: createAccountSessionClientTransport(token),
          });
          try {
            await expect.poll(() => sockets.length, { timeout: 5_000 }).toBe(1);
            const [socket] = sockets;
            const path = '/v1/access-keys/carrier-retry';
            let refused: unknown;
            await client.repeatUntilHomeAnswers('refused-carrier-exchange', async signal => {
              try {
                await axios.post(`${carrier.origin}${path}`, {}, {
                  signal, headers: { authorization: `Bearer ${token}` },
                });
              } catch (error) {
                refused = error;
                carrier.setVerifiedUpstream(direct.origin);
                throw error;
              }
            });
            expect(socket?.connected).toBe(true);
            expect(refused).toMatchObject({ code: 'ECONNREFUSED', cause: { code: 'ECONNREFUSED' } });
            expect(classifyActionTransportFailure(refused, {
              mutation: true, requestIssued: true, cancelled: false,
            })).toBe('network');
            expect(direct.requests.filter(r => r.signed && r.path === path)).toHaveLength(1);
            expect(sockets).toHaveLength(1);
          } finally {
            await client.close();
          }
        });
      } finally {
        await carrier.release();
        io.engine.close();
        await direct.close();
      }
    }, 20_000);

    it('sends a signed request through a verified HTTPS bridge while features is unavailable', async () => {
      const direct = await listenAsHttpsHome(DESCRIPTOR.homeServerIdentityId, true);
      try {
        await saveRelayHome(direct.origin);
        await runWithRunnerHomeTransport(async () => {
          const url = resolveServerHttpBaseUrl();
          expect(url).toMatch(/^http:/u);
          direct.disableFeatures();
          const response = await fetchWithConfiguredHomeTransport(url + '/v1/features');
          expect(response.status).toBe(503);
          await response.text();
          forgetSavedHttpHomeAnswer(url);
          await expect(axios.get(url + '/v1/machines', {
            headers: { authorization: 'Bearer fixture-sign-in' },
          })).resolves.toMatchObject({ status: 200 });
          expect(direct.requests).toContainEqual({ path: '/v1/machines', signed: true });
        });
      } finally {
        await direct.close();
      }
    });

    it.each(['missing', 'expired', 'key_mismatch', 'rejected', 'handshake_closed',
      'explicit', 'standard_only', 'Home identity', 'credential destination'] as const)(
      'refuses a private carrier after a direct Session Host start for %s', async mode => {
        const origin = DESCRIPTOR.canonicalServerUrl;
        await saveRelayHome(origin);
        if (mode === 'explicit') {
          env.patch({ HAPPIER_SERVER_URL: origin });
          reloadConfiguration();
        }
        if (mode === 'standard_only') env.patch({ HAPPIER_HOME_CARRIER_POLICY: 'standard_only' });
        const fetchHome = globalThis.fetch;
        let directChanged = false;
        vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          if (String(input) !== origin + '/v1/features') return await fetchHome(input, init);
          expect(new Headers(init?.headers).get('authorization')).toBeNull();
          if (!directChanged) return new Response(JSON.stringify({ features: {}, capabilities: {
            ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
          } }));
          if (mode === 'explicit' || mode === 'standard_only' || mode === 'Home identity' || mode === 'credential destination') {
            throw new TypeError('fetch failed');
          }
          throw new HomeClientCertificateUnavailableError(mode);
        });
        if (mode === 'Home identity') boundary.reportHomeId('srv_other_home');
        if (mode === 'credential destination') boundary.reportEndpointId('f'.repeat(64));
        const privateRequests: string[] = [];
        boundary.serveAccountRoutes((request, response) => {
          privateRequests.push(request.url ?? '');
          response.writeHead(404).end();
        });

        await runWithRunnerHomeTransport(async () => {
          const held = createAccountSessionClientTransport('fixture-session-sign-in');
          directChanged = true;
          const answer = await createLoopbackReadinessProbe({ serverUrl: held.serverUrl, token: 'fixture-session-sign-in' })();
          if (mode === 'explicit' || mode === 'standard_only') {
            expect(held.serverUrl).toBe(origin);
            expect(answer.status).toBe('server_unreachable');
            expect(boundary.openedTunnels()).toBe(0);
          } else if (mode === 'Home identity' || mode === 'credential destination') {
            expect(answer.status).toBe('auth_failed');
            expect(boundary.openedTunnels()).toBe(1);
            expect(boundary.listeners.size).toBe(0);
          } else {
            expect(answer).toMatchObject({
              status: 'server_unreachable', failure: { code: 'client_certificate_unavailable', reason: mode },
            });
            expect(boundary.openedTunnels()).toBe(0);
          }
          expect(privateRequests).toEqual([]);
          expect(resolveServerHttpBaseUrl()).toBe(held.serverUrl);
        });
        expect(boundary.endpoints.size).toBe(0);
      },
    );

    it('a leaf Home selection keeps the command read budget', async () => {
      const ambient = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      const selected = await listenAsHttpsHome('srv_selected_home', true);
      const { resolveHomeAnswerTimeoutMs } = await import('@/api/client/silentHomeWait');
      const budgets: (number | undefined)[] = [];
      selected.server.on('request', () => budgets.push(resolveHomeAnswerTimeoutMs(60_000)));
      try {
        await saveRelayHome(ambient.origin);
        await seedTestServerProfile({ id: 'selected-home', homeId: 'srv_selected_home', serverUrl: selected.origin });
        await writeCredentialsTokenOnlyForServerId('selected-home', { token: 'fixture-selected-command' });
        await expect(typeCommand('machines', 'list', '--server-id=selected-home', '--json'))
          .resolves.toMatchObject({ ok: true, kind: 'machines_list' });
        expect(budgets.length).toBeGreaterThan(0);
        expect(budgets.every(budget => budget !== undefined && budget < 60_000)).toBe(true);
        expect(resolveHomeAnswerTimeoutMs(60_000)).toBe(60_000);
      } finally {
        await selected.close();
        await ambient.close();
      }
    });

    it('uses the ambient HTTP carrier when the leaf server ID names the active Home', async () => {
      const away = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      await away.close();
      await saveRelayHome(away.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      const signedReads: string[] = [];
      boundary.serveAccountRoutes((request, response) => {
        const path = new URL(request.url ?? '/', 'http://home').pathname;
        if (request.headers.authorization) signedReads.push(path);
        const body = path === '/v1/account/encryption/currentness' ? createAccountEncryptionCurrentnessFixture({ mode: 'plain' })
          : path === '/v2/account/settings' ? { content: null, version: 0 }
            : path === '/v1/machines' ? [] : undefined;
        response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
      });
      const output = await typeCommand('session', 'create', '--server-id', SERVER_ID, '--path', process.cwd(), '--json');
      expect(output).toMatchObject({ kind: 'session_create', error: { code: 'machine_offline' } });
      expect(signedReads, JSON.stringify(output)).toContain('/v1/machines');
    });

    it('keeps the saved LAN pairing route when the announced HTTP route is away', async () => {
      const announced = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      await announced.close();
      const saved = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      try {
        await saveRelayHome(announced.origin);
        await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [SERVER_ID]: {
          ...settings.servers![SERVER_ID], serverUrl: saved.origin,
        } } }));
        env.patch({ HAPPIER_HOME_CARRIER_POLICY: 'standard_only' });
        reloadConfiguration();
        await expect(runWithTypedCommandHomeTransport(async () => resolveServerHttpBaseUrl())).resolves.toBe(saved.origin);
        expect(saved.requests).toContain('/v1/features');
        expect(boundary.openedTunnels()).toBe(0);
      } finally {
        await saved.close();
      }
    });

    it('an already-running typed command recovers through the updated Home profile', async () => {
      const away = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      await away.close();
      const replacement = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      const { readServerHttpRuntimeHomeRecovery } = await import('@/api/client/serverHttpBaseUrl');
      try {
        await saveRelayHome(away.origin);
        await runWithTypedCommandHomeTransport(async () => {
          expect(boundary.openedTunnels()).toBe(1);
          const origin = resolveServerHttpBaseUrl();
          const recovery = readServerHttpRuntimeHomeRecovery(origin);
          boundary.disconnectHome();
          await seedTestServerProfile({ id: SERVER_ID, homeId: DESCRIPTOR.homeServerIdentityId,
            serverUrl: replacement.origin });
          expect(await recovery?.recover('closed')).toMatchObject({ status: 'ready' });
          await expect(fetchWithConfiguredHomeTransport(origin + '/v1/features')).resolves.toMatchObject({ status: 200 });
          expect(replacement.requests).toContain('/v1/features');
        });
      } finally {
        await replacement.close();
      }
    });

    it('uses an HTTP LAN hostname when that Home answers directly', async () => {
      const listener = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      try {
        await saveRelayHome(listener.origin);
        const named = listener.origin.replace('127.0.0.1', 'nas.lan');
        env.patch({ HAPPIER_LOCAL_SERVER_URL: named });
        reloadConfiguration();
        const actualFetch = globalThis.fetch;
        const requests: string[] = [];
        vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          if (String(input) !== named + '/v1/features') return await actualFetch(input, init);
          requests.push(String(input));
          return await actualFetch(listener.origin + '/v1/features', init);
        });
        await expect(runWithTypedCommandHomeTransport(async () => resolveServerHttpBaseUrl())).resolves.toBe(named);
        expect(requests).toEqual([named + '/v1/features']);
        expect(boundary.openedTunnels()).toBe(0);
      } finally {
        await listener.close();
      }
    });

    it('lists profiles when a different Home answers at the saved HTTPS address', async () => {
      const listener = await listenAsHttpsHome('srv_other_home', true);
      try {
        await saveRelayHome(listener.origin);
        await expect(typeCommand('profiles', 'list', '--json')).resolves.toMatchObject({
          ok: true, kind: 'profiles_list', data: { authenticated: false },
        });
        expect(listener.requests.filter(request => request.signed)).toEqual([]);
        expect(boundary.openedTunnels()).toBe(0);
      } finally {
        await listener.close();
      }
    });

    it('sends and reads Session history at a saved HTTPS Home through the private carrier', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      const origin = listener.origin.replace(/^http:/, 'https:');
      await saveRelayHome(origin);
      const fetchHome = globalThis.fetch;
      let directProbes = 0;
      vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (String(input) === origin + '/v1/features') directProbes++;
        return await fetchHome(input, init);
      });
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      const sessionId = 'cm12345678901234567890123';
      const session = createSessionRecordFixture({ id: sessionId, active: false, encryptionMode: 'plain', metadata: '{}' });
      const routes: string[] = [];
      boundary.serveAccountRoutes((request, response) => {
        const path = new URL(request.url ?? '/', 'http://home').pathname;
        if (!request.headers.authorization) { response.writeHead(401).end(); return; }
        routes.push(`${request.method} ${path}`);
        const body = path === '/v1/account/encryption/currentness' ? createAccountEncryptionCurrentnessFixture({ mode: 'plain' })
          : path === `/v2/sessions/${sessionId}` ? { session }
            : path === `/v2/sessions/${sessionId}/messages` ? { didWrite: true,
              message: { id: 'm1', seq: 2, localId: 'fixture-note', createdAt: 123 } }
              : path === `/v1/sessions/${sessionId}/messages` ? { messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null }
                : path === '/v2/account/settings' ? { content: null, version: 0 } : undefined;
        response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
      });

      await expect(typeCommand('session', 'send', '--input-json',
        JSON.stringify({ sessionId, message: 'A note', kind: 'notice' }), '--local-id', 'fixture-note', '--json'))
        .resolves.toMatchObject({ ok: true, kind: 'session_send' });
      await expect(typeCommand('session', 'history', sessionId, '--json'))
        .resolves.toMatchObject({ ok: true, kind: 'session_history' });
      expect(routes).toContain(`POST /v2/sessions/${sessionId}/messages`);
      expect(routes).toContain(`GET /v1/sessions/${sessionId}/messages`);
      expect(directProbes).toBe(2);
      expect(boundary.openedTunnels()).toBe(2);
      expect(boundary.endpoints.size).toBe(0);
    });

    it('shows the local daemon’s Session list while the HTTPS Home and private peer are away', async () => {
      const home = await listenAsHome('srv_other_home');
      await home.close();
      await saveRelayHome(home.origin.replace(/^http:/, 'https:'));
      boundary.failWith(new IrohError('home_unreachable', 'Home is off'));
      const accountId = 'acc_local_session_list';
      const claims = { sub: accountId, tokenEpoch: 1, provenance: { v: 1, kind: 'account', authority: 'present_user' } };
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, {
        token: `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`,
      });
      const controlToken = 'local-session-control';
      const localSessions = [{ id: 'sess-local-daemon', active: true }];
      const executedActions: string[] = [];
      const daemon = createServer(async (request, response) => {
        response.setHeader('content-type', 'application/json');
        if (request.headers['x-happier-daemon-token'] === controlToken) {
          if (request.url === '/ping') { response.end(JSON.stringify({ status: 'ok' })); return; }
          if (request.url === '/actions/root/execute') {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            executedActions.push(JSON.parse(Buffer.concat(chunks).toString()).actionId);
            response.end(JSON.stringify({ ok: true, result: { notice: 'Showing Sessions on this computer.', localSessions } }));
            return;
          }
        }
        response.writeHead(404).end('{}');
      });
      await new Promise<void>(resolve => daemon.listen(0, '127.0.0.1', resolve));
      try {
        writeDaemonState({ pid: process.pid, httpPort: 0, startedAt: Date.now(),
          startedWithCliVersion: configuration.currentCliVersion, accountId,
          startedWithPublicReleaseChannel: 'dev', startupSource: 'manual', machineControlReady: false,
          localSessionControl: { httpPort: (daemon.address() as AddressInfo).port, controlToken } });
        const output = await typeCommand('session', 'list', '--json');
        expect(output, JSON.stringify(output)).toMatchObject({
          ok: true, kind: 'session_list', data: { sessions: localSessions, partial: true },
        });
        expect(executedActions).toEqual(['session.list']);
      } finally {
        daemon.closeAllConnections();
        await new Promise<void>(resolve => daemon.close(() => resolve()));
      }
    });

    it.each([
      { scenario: 'direct', trusted: true, identity: DESCRIPTOR.homeServerIdentityId, signed: true },
      { scenario: 'TLS refusal', trusted: false, identity: DESCRIPTOR.homeServerIdentityId, signed: false },
    ])('uses the saved HTTPS origin according to its answer: $scenario', async ({ trusted, identity, signed }) => {
      const listener = await listenAsHttpsHome(identity, trusted);
      try {
        await saveRelayHome(listener.origin);
        await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
        await typeCommand('server', 'list', '--json');
        await typeCommand('session', '--help', '--json');
        expect(listener.requests).toEqual([]);
        expect(boundary.openedTunnels()).toBe(0);
        const output = await typeCommand('machines', 'list', '--json');
        expect(boundary.openedTunnels()).toBe(0);
        const signedPaths = listener.requests.filter(request => request.signed).map(request => request.path);
        expect(signedPaths.includes('/v1/machines'), JSON.stringify(output)).toBe(signed);
        if (signed) expect(output).toMatchObject({ ok: true, kind: 'machines_list' });
        if (trusted) expect(listener.requests.filter(request => request.path === '/v1/features')).toEqual([
          { path: '/v1/features', signed: false },
        ]);
        if (!signed) {
          expect(signedPaths).toEqual([]);
          expect(output).toMatchObject({ ok: false, kind: 'machines_list' });
        }
      } finally {
        await listener.close();
      }
    });

    it('sends signed reads to a healthy HTTPS Home after the initial probe times out', async () => {
      const listener = await listenAsHttpsHome(DESCRIPTOR.homeServerIdentityId, true, undefined, true);
      try {
        await saveRelayHome(listener.origin);
        env.patch({ HAPPIER_HOME_CARRIER_POLICY: 'standard_only', HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '30000' });
        await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });

        await expect(typeCommand('machines', 'list', '--json')).resolves.toMatchObject({
          ok: true, kind: 'machines_list',
        });
        expect(listener.requests).toContainEqual({ path: '/v1/machines', signed: true });
        expect(boundary.openedTunnels()).toBe(0);
      } finally {
        await listener.close();
      }
    }, 45_000);

    it('lists Sessions from the local daemon without contacting the Home', async () => {
      const home = await listenAsHttpsHome(DESCRIPTOR.homeServerIdentityId, true);
      const children = [{ sessionId: 'sess-daemon-list' }];
      const controlToken = 'fixture-daemon-list';
      const daemon = createServer((request, response) => {
        if (request.url === '/list' && request.headers['x-happier-daemon-token'] === controlToken) {
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ children }));
          return;
        }
        response.writeHead(404).end();
      });
      await new Promise<void>(resolve => daemon.listen(0, '127.0.0.1', resolve));
      const heading = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        await saveRelayHome(home.origin);
        await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
        writeDaemonState({ pid: process.pid, httpPort: (daemon.address() as AddressInfo).port,
          controlToken, startedAt: Date.now(), startedWithCliVersion: configuration.currentCliVersion });
        await expect(typeCommand('daemon', 'list')).resolves.toEqual(children);
        expect(home.requests).toEqual([]);
        expect(boundary.openedTunnels()).toBe(0);
      } finally {
        heading.mockRestore();
        daemon.closeAllConnections();
        await new Promise<void>(resolve => daemon.close(() => resolve()));
        await home.close();
      }
    });

    it('runs the command on its direct route after rejecting a different private peer', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveRelayHome(listener.origin.replace(/^http:/, 'https:'));
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      boundary.reportHomeId('srv_other_home');
      const signedRequests: string[] = [];
      boundary.serveAccountRoutes((request, response) => {
        if (request.headers.authorization) signedRequests.push(request.url ?? '/');
        response.writeHead(404).end();
      });

      await expect(typeCommand('machines', 'list', '--json')).resolves.toMatchObject({
        ok: false, kind: 'machines_list',
      });
      expect(signedRequests).toEqual([]);
      expect(boundary.endpoints.size).toBe(0);
    });

    it.each(['missing', 'rejected', 'expired', 'key_mismatch', 'explicit', 'standard_only'] as const)(
      'selects a carrier through dispatch after an HTTPS Home answer: %s', async mode => {
        const listener = await listenAsHome('srv_other_home');
        await listener.close();
        const origin = listener.origin.replace(/^http:/, 'https:');
        await saveRelayHome(origin);
        await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
        const requests: string[] = [];
        const fetchHome = globalThis.fetch;
        vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          if (String(input) !== origin + '/v1/features') return await fetchHome(input, init);
          expect(new Headers(init?.headers).get('authorization')).toBeNull();
          requests.push(String(input));
          if (mode === 'explicit' || mode === 'standard_only') throw new TypeError('fetch failed');
          throw new HomeClientCertificateUnavailableError(mode);
        });
        if (mode === 'explicit') {
          env.patch({ HAPPIER_SERVER_URL: origin });
          reloadConfiguration();
        }
        if (mode === 'standard_only') env.patch({ HAPPIER_HOME_CARRIER_POLICY: 'standard_only' });
        const output = await typeCommand('machines', 'list', '--json');
        expect(requests).toEqual([origin + '/v1/features']);
        expect(boundary.openedTunnels()).toBe(0);
        expect(output).toMatchObject({ ok: false, kind: 'machines_list' });
      },
    );

    it('keeps a typed HTTPS command direct when the saved pairing handshake closes', async () => {
      const announced = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      const paired = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      await Promise.all([announced.close(), paired.close()]);
      const announcedOrigin = announced.origin.replace(/^http:/, 'https:');
      const pairingOrigin = paired.origin.replace(/^http:/, 'https:');
      await saveRelayHome(announcedOrigin);
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], serverUrl: pairingOrigin,
      } } }));
      reloadConfiguration();
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });

      const probes: string[] = [];
      const fetchHome = globalThis.fetch;
      vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = String(input);
        if (url === announcedOrigin + '/v1/features' || url === pairingOrigin + '/v1/features') probes.push(url);
        if (url === pairingOrigin + '/v1/features') throw new HomeClientCertificateUnavailableError('handshake_closed');
        return await fetchHome(input, init);
      });

      const output = await typeCommand('machines', 'list', '--json');
      expect(probes.slice(0, 2)).toEqual([announcedOrigin + '/v1/features', pairingOrigin + '/v1/features']);
      expect(boundary.openedTunnels()).toBe(0);
      expect(output).toMatchObject({ ok: false, kind: 'machines_list' });
    });

    it.each(['missing', 'rejected'])('reports a %s client certificate without sending a signed request', async failure => {
      const expectedClient = await createEphemeralTlsServerFixture({ keys: 'P-384', usage: 'client' });
      const refusedClient = await createEphemeralTlsServerFixture({ keys: 'P-384', usage: 'client' });
      const listener = await listenAsHttpsHome(DESCRIPTOR.homeServerIdentityId, true,
        await readFile(expectedClient.caCertificatePath));
      let connections = 0;
      listener.server.on('connection', () => { connections++; });
      try {
        await saveRelayHome(listener.origin);
        if (failure === 'rejected') {
          await updateSettings(settings => ({
            ...settings, servers: { ...settings.servers, [SERVER_ID]: {
              ...settings.servers![SERVER_ID],
              clientCertificate: { origin: listener.origin, certificatePath: refusedClient.leafCertificatePath,
                keyPath: refusedClient.privateKeyPath },
            } },
          }));
          reloadConfiguration();
        }
        await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });

        const output = await typeCommand('machines', 'list', '--json');
        expect(connections).toBeGreaterThan(0);
        expect(listener.requests).toEqual([]);
        expect(boundary.openedTunnels()).toBe(0);
        expect(output).toMatchObject({ ok: false, kind: 'machines_list' });
      } finally {
        await listener.close();
        await expectedClient.cleanup();
        await refusedClient.cleanup();
      }
    });

    it('leaves the default HTTPS Home alone when a command names a different Home', async () => {
      const ambient = await listenAsHttpsHome('srv_other_home', true);
      const selected = await listenAsHttpsHome('srv_selected_home', true);
      try {
        await saveRelayHome(ambient.origin);
        await seedTestServerProfile({ id: 'selected-home', homeId: 'srv_selected_home', serverUrl: selected.origin,
          endpoints: [{ kind: 'https', url: selected.origin }, ...DESCRIPTOR.endpoints] });
        await writeCredentialsTokenOnlyForServerId('selected-home', { token: 'fixture-selected-command' });

        for (const args of [
          ['machines', 'list', '--server-id=selected-home', '--json'],
          ['--server', 'selected-home', 'machines', 'list', '--json'],
        ]) {
          selected.requests.length = 0;
          const output = await typeCommand(...args);
          expect(output, JSON.stringify(output)).toMatchObject({ ok: true, kind: 'machines_list' });
          expect(selected.requests).toContainEqual({ path: '/v1/machines', signed: true });
          expect(ambient.requests).toEqual([]);
          expect(boundary.openedTunnels()).toBe(0);
        }
      } finally {
        await selected.close();
        await ambient.close();
      }
    });

    it.each(['nothing', 'another Home'] as const)('uses the private connection where %s answers at the Home’s own address', async (there) => {
      const listener = await listenAsHome('srv_other_home');
      if (there === 'nothing') await listener.close();
      await saveHomeAt(listener.origin);
      try {
        const answered = await runWithTypedCommandHomeTransport(async () => {
          expect(resolveServerHttpBaseUrl()).not.toBe(listener.origin);
          const features = await (await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/v1/features`)).json() as {
            capabilities: { serverIdentity: { serverIdentityId: string } } };
          return features.capabilities.serverIdentity.serverIdentityId;
        });
        expect(answered).toBe(DESCRIPTOR.homeServerIdentityId);
        expect(boundary.endpoints.size).toBe(0);
        expect(resolveServerHttpBaseUrl()).toBe(listener.origin);
      } finally {
        if (there !== 'nothing') await listener.close();
      }
    });

    it('carries a typed command that reads the Account, and leaves one that only manages this computer alone', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      const read: string[] = [];
      boundary.serveAccountRoutes((request, response) => {
        if (request.headers.authorization === 'Bearer fixture-typed-command') read.push(String(request.url).split('?')[0]!);
        response.writeHead(request.url === '/v1/auth/ping' ? 200 : 404, { 'content-type': 'application/json' }).end('{}');
      });
      const { dispatchCli } = await import('@/cli/dispatch');
      const type = async (...args: string[]) => {
        const output = captureStdoutJsonOutput();
        const exitCode = process.exitCode;
        try {
          await dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
        } finally {
          process.exitCode = exitCode;
          output.restore();
        }
      };

      await type('server', 'list', '--json');
      expect(boundary.openedTunnels()).toBe(0);
      await type('machines', 'list', '--json');
      expect(read.filter(path => path.startsWith('/v1/machines'))).not.toEqual([]);
      expect(boundary.endpoints.size).toBe(0);
    }, 60_000);

    it('says that the Home did not answer when an installed Agent can’t be started because of it', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      boundary.failWith(new IrohError('home_unreachable', 'Home is off'));
      const { dispatchCli } = await import('@/cli/dispatch');
      const output = captureStdoutJsonOutput<{ ok: boolean; error: { code: string } }>();
      const exitCode = process.exitCode;
      try {
        await dispatchCli({ args: ['claude', '--json'], rawArgv: ['happier', 'claude', '--json'], terminalRuntime: null });
        expect(output.json()).toMatchObject({ ok: false, error: { code: 'plugin_account_census_failed', command: 'claude' } });
      } finally {
        process.exitCode = exitCode;
        output.restore();
      }
    }, 60_000);

    it('serves other programs from the focused Home, never through the Home of the environment', async () => {
      const away = await listenAsHome('srv_other_home');
      await away.close();
      await saveHomeAt(away.origin);
      const focused = await listenAsHome('srv_focused_home');
      await seedTestServerProfile({ id: 'focused-home', homeId: 'srv_focused_home', serverUrl: focused.origin });
      await updateSettings(settings => ({ ...settings, activeServerId: 'focused-home' }));
      reloadConfiguration();
      await writeCredentialsTokenOnlyForServerId('focused-home', { token: 'fixture-focused' });
      const { dispatchCli } = await import('@/cli/dispatch');
      const { disableMcpStdioConsolePatch } = await import('@/mcp/server/mcpStdioConsolePatch');
      const ended = Object.getOwnPropertyDescriptor(process.stdin, 'readableEnded');
      const exitCode = process.exitCode;
      // The other program has already closed the stream, so the command ends after its first reads.
      Object.defineProperty(process.stdin, 'readableEnded', { configurable: true, value: true });
      try {
        await dispatchCli({ args: ['mcp', 'serve'], rawArgv: ['happier', 'mcp', 'serve'], terminalRuntime: null });
        expect(focused.requests).not.toEqual([]);
        expect(boundary.openedTunnels()).toBe(0);
      } finally {
        if (ended) Object.defineProperty(process.stdin, 'readableEnded', ended);
        else Reflect.deleteProperty(process.stdin, 'readableEnded');
        process.exitCode = exitCode;
        disableMcpStdioConsolePatch();
        await focused.close();
      }
    }, 60_000);

    it('serves other programs over the private connection until they close the stream', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      const { handleMcpCommand } = await import('@/cli/commands/mcp');
      const { disableMcpStdioConsolePatch } = await import('@/mcp/server/mcpStdioConsolePatch');
      const served: string[] = [];
      try {
        await handleMcpCommand(['serve'], {
          bootstrapAccountSettingsContext: vi.fn(async () => ({ settings: {} }) as any),
          ensureMachineIdForCredentials: async () => ({ machineId: 'machine-1' }),
          connectMcpStdio: async () => {
            const features = await (await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/v1/features`)).json() as {
              capabilities: { serverIdentity: { serverIdentityId: string } } };
            served.push(features.capabilities.serverIdentity.serverIdentityId);
          },
        });
      } finally {
        disableMcpStdioConsolePatch();
      }
      expect(served).toEqual([DESCRIPTOR.homeServerIdentityId]);
      expect(boundary.endpoints.size).toBe(0);
    }, 60_000);

    it.each([
      { where: 'in a terminal', isTTY: true, waitingLine: true, shown: true },
      { where: 'for a program that reads the answer', isTTY: true, waitingLine: false, shown: false },
      { where: 'in a pipe', isTTY: false, waitingLine: true, shown: false },
    ])('names the Home it waits for $where: $shown', async ({ isTTY, waitingLine, shown }) => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      const ensureHomeTunnel = boundary.native.ensureHomeTunnel;
      let reached = () => {};
      let answer = () => {};
      const waiting = new Promise<void>(resolve => { reached = resolve; });
      const answered = new Promise<void>(resolve => { answer = resolve; });
      vi.spyOn(boundary.native, 'ensureHomeTunnel').mockImplementation(async input => {
        reached();
        await answered;
        return await ensureHomeTunnel(input);
      });
      const terminals = [process.stdout, process.stderr].map(stream => ({ stream, isTTY: Object.getOwnPropertyDescriptor(stream, 'isTTY') }));
      for (const { stream } of terminals) Object.defineProperty(stream, 'isTTY', { configurable: true, value: isTTY });
      const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const lines = () => written.mock.calls.map(([text]) => String(text)).join('').split('Connecting to').length - 1;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const command = runWithTypedCommandHomeTransport(async () => 'done', { waitingLine });
        await waiting;
        await vi.advanceTimersByTimeAsync(1_900);
        expect(lines()).toBe(0);
        await vi.advanceTimersByTimeAsync(200);
        expect(lines()).toBe(shown ? 1 : 0);
        vi.useRealTimers();
        answer();
        expect(await command).toBe('done');
        expect(lines()).toBe(shown ? 1 : 0);
      } finally {
        vi.useRealTimers();
        answer();
        written.mockRestore();
        for (const { stream, isTTY: saved } of terminals) {
          if (saved) Object.defineProperty(stream, 'isTTY', saved);
          else Reflect.deleteProperty(stream, 'isTTY');
        }
      }
    });

    it.each(['same address', 'different address', 'older daemon', 'no daemon', 'other command'] as const)(
      'uses the running daemon’s Home observation only for an eligible start at the same address: %s', async mode => {
        const home = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
        const controlToken = 'fixture-daemon-home-observation';
        const controlPaths: string[] = [];
        const daemon = createServer((request, response) => {
          if (request.headers['x-happier-daemon-token'] !== controlToken) {
            response.writeHead(401).end();
            return;
          }
          controlPaths.push(String(request.url));
          const silentHome = mode === 'same address' ? home.origin
            : mode === 'different address' ? `${home.origin}/another-home` : undefined;
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
            status: 'ok', ...(silentHome ? { silentHome } : {}),
          }));
        });
        await new Promise<void>(resolve => daemon.listen(0, '127.0.0.1', resolve));
        try {
          await saveHomeAt(home.origin);
          if (mode !== 'no daemon') writeDaemonState({
            pid: process.pid, httpPort: (daemon.address() as AddressInfo).port, controlToken,
            startedAt: Date.now(), startedWithCliVersion: configuration.currentCliVersion,
          });
          const routed = await runWithTypedCommandHomeTransport(async () => resolveServerHttpBaseUrl(), {
            isDaemonForegroundStart: async () => mode !== 'other command' && mode !== 'no daemon',
          });
          expect(controlPaths).toEqual(mode === 'other command' || mode === 'no daemon' ? [] : ['/ping']);
          expect(home.requests).toEqual(mode === 'same address' ? [] : ['/v1/features']);
          expect(boundary.openedTunnels()).toBe(mode === 'same address' ? 1 : 0);
          if (mode === 'same address') expect(routed).not.toBe(home.origin);
          else expect(routed).toBe(home.origin);
        } finally {
          daemon.closeAllConnections();
          await new Promise<void>(resolve => daemon.close(() => resolve()));
          await home.close();
        }
      },
    );

    it('uses the private connection, and says what it waits for, where the own address accepts and stays silent', async () => {
      const connections = new Set<Socket>();
      const silent = createTcpServer(socket => { connections.add(socket); socket.resume().on('error', () => {}).on('close', () => connections.delete(socket)); });
      await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
      await saveHomeAt(`http://127.0.0.1:${(silent.address() as AddressInfo).port}`);
      const patience = new AbortController();
      const timeLimit = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(patience.signal);
      const terminals = [process.stdout, process.stderr].map(stream => ({ stream, isTTY: Object.getOwnPropertyDescriptor(stream, 'isTTY') }));
      for (const { stream } of terminals) Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
      const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      try {
        const command = runWithTypedCommandHomeTransport(async () => 'done', { waitingLine: true });
        await vi.waitFor(() => expect(connections.size).toBe(1), { timeout: 5_000 });
        await vi.waitFor(() => expect(written.mock.calls.flat().join('')).toContain('Connecting to'), { timeout: 5_000 });
        patience.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
        expect(await command).toBe('done');
        expect(boundary.openedTunnels()).toBe(1);
        await vi.waitFor(() => expect(connections.size).toBe(0));
      } finally {
        patience.abort();
        written.mockRestore();
        timeLimit.mockRestore();
        for (const { stream, isTTY } of terminals) {
          if (isTTY) Object.defineProperty(stream, 'isTTY', isTTY);
          else Reflect.deleteProperty(stream, 'isTTY');
        }
        for (const socket of connections) socket.destroy();
        await new Promise<void>(resolve => silent.close(() => resolve()));
      }
    }, 30_000);

    it('tells the person at once that the Home is off when they list Sessions', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      boundary.failWith(new IrohError('home_unreachable', 'Home is off'));
      const { dispatchCli } = await import('@/cli/dispatch');
      const exitCode = process.exitCode;
      const output = captureStdoutJsonOutput<{ ok: boolean; error: { code: string } }>();
      try {
        await dispatchCli({ args: ['session', 'list', '--json'], rawArgv: ['happier', 'session', 'list', '--json'], terminalRuntime: null });
        // Not `timeout`: the command doesn't keep asking a Home that already failed to answer.
        expect(output.json()).toMatchObject({ ok: false, error: { code: 'server_unreachable' } });
      } finally {
        output.restore();
      }
      const written = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        await dispatchCli({ args: ['session', 'list'], rawArgv: ['happier', 'session', 'list'], terminalRuntime: null });
        expect(written.mock.calls.flat().join('\n')).toContain(`Home ${new URL(listener.origin).host} could not be reached`);
      } finally {
        written.mockRestore();
        process.exitCode = exitCode;
      }
    }, 150_000);

    it('ends instead of serving other programs without a connection when the Home is off', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      const { runMcpServeCommand } = await import('@/cli/commands/mcp/serve');
      const { resolveMcpCommandDeps } = await import('@/cli/commands/mcp/deps');
      const { disableMcpStdioConsolePatch } = await import('@/mcp/server/mcpStdioConsolePatch');
      const connectMcpStdio = vi.fn(async () => undefined);
      const serve = async () => await runMcpServeCommand(['serve'], resolveMcpCommandDeps({
        bootstrapAccountSettingsContext: vi.fn(async () => ({ settings: {} }) as any),
        ensureMachineIdForCredentials: async () => ({ machineId: 'machine-1' }),
        connectMcpStdio,
      }));
      try {
        boundary.failWith(new IrohError('home_unreachable', 'Home is off'));
        await expect(serve()).rejects.toMatchObject({ code: 'home_unreachable' });
        // A refusal is not an outage: its own cause stays.
        boundary.failWith(new IrohError('identity_mismatch', 'Not this Home'));
        await expect(serve()).rejects.toMatchObject({ code: 'identity_mismatch' });
      } finally {
        disableMcpStdioConsolePatch();
      }
      expect(connectMcpStdio).not.toHaveBeenCalled();
      expect(boundary.endpoints.size).toBe(0);
    }, 60_000);

    it('checks the stored sign-in for the status report over the private connection', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: 'fixture-typed-command' });
      boundary.serveAccountRoutes((request, response) => {
        const signedIn = request.headers.authorization === 'Bearer fixture-typed-command';
        response.writeHead(signedIn ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'account-a' }));
      });
      const { resolveDoctorRepairAuthContext } = await import('@/diagnostics/doctorRepair/resolveDoctorRepairAuthContext');
      for (const targetServerId of [null, SERVER_ID]) {
        const { authSignals } = await runWithTypedCommandHomeTransport(() => resolveDoctorRepairAuthContext({ targetServerId }));
        expect(authSignals.find(signal => signal.serverId === SERVER_ID)).toMatchObject({ isActive: true, credentialState: 'valid' });
      }
    }, 60_000);

    it('stays at the Home’s own address on the Home’s own computer', async () => {
      const listener = await listenAsHome(DESCRIPTOR.homeServerIdentityId);
      await saveHomeAt(listener.origin);
      try {
        expect(await runWithTypedCommandHomeTransport(async () => resolveServerHttpBaseUrl())).toBe(listener.origin);
        expect(boundary.openedTunnels()).toBe(0);
      } finally {
        await listener.close();
      }
    });

    it('still runs, and reports the outage itself, when the private connection fails too', async () => {
      const listener = await listenAsHome('srv_other_home');
      await listener.close();
      await saveHomeAt(listener.origin);
      boundary.failWith(new IrohError('home_unreachable', 'Home is off'));

      expect(await runWithTypedCommandHomeTransport(async () => resolveServerHttpBaseUrl())).toBe(listener.origin);
      expect(boundary.endpoints.size).toBe(0);
    });
  });

  it.each(['private connection', 'private connection beside an unreachable address', 'saved local address', 'native cleanup failure'] as const)(
    'approves a saved Home sign-in with a %s',
    async (scenario) => {
      const { writeFile } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const { randomBytes } = await import('node:crypto');
      const { default: tweetnacl } = await import('tweetnacl');
      const { openTerminalProvisioningV3Response } = await import('@happier-dev/protocol');
      const { createAccountEncryptionCurrentnessFixture } = await import('@/testkit/backends/sessionFixtures');
      const { writeCredentialsTokenOnlyForServerId } = await import('@/persistence');
      const { captureStdoutJsonOutput } = await import('@/testkit/logger/captureOutput');
      const descriptor = scenario === 'private connection beside an unreachable address'
        ? HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR,
          endpoints: [{ kind: 'https', url: DESCRIPTOR.canonicalServerUrl }, ...DESCRIPTOR.endpoints] })
        : DESCRIPTOR;
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers,
        [SERVER_ID]: { ...settings.servers![SERVER_ID], homeConnectionDescriptor: descriptor } } }));
      reloadConfiguration();
      const token = 'fixture-approval-controller';
      await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token });
      const requester = tweetnacl.box.keyPair();
      const publicKey = Buffer.from(requester.publicKey).toString('base64');
      const pairingSecret = randomBytes(32);
      const createdAtMs = Date.now();
      const expiresAtMs = createdAtMs + 60_000;
      const pairing = { secretB64Url: pairingSecret.toString('base64url'), createdAtMs, expiresAtMs };
      const path = join(homeDir, 'request.json');
      await writeFile(path, JSON.stringify({ publicKey, supportsTokenOnly: true, pairing }), { mode: 0o600 });

      let receivedProvisioning = false;
      const serveApproval: import('node:http').RequestListener = (request, response) => {
        response.setHeader('content-type', 'application/json');
        const features = { features: {}, capabilities: {
          ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
        } };
        if (request.url === '/v1/features') {
          response.end(JSON.stringify(features));
          return;
        }
        if (request.headers.authorization !== `Bearer ${token}`) {
          response.writeHead(401).end('{}');
          return;
        }
        if (request.url === '/v1/features/authenticated' && scenario !== 'saved local address') {
          response.end(JSON.stringify({ ...features, homeConnectionDescriptor: descriptor }));
        } else if (request.url === '/v1/account/encryption/currentness') {
          response.end(JSON.stringify(createAccountEncryptionCurrentnessFixture({ mode: 'plain' })));
        } else if (request.url === '/v1/auth/response' && request.method === 'POST') {
          const chunks: Buffer[] = [];
          request.on('data', chunk => chunks.push(chunk));
          request.on('end', () => {
            const approval = JSON.parse(Buffer.concat(chunks).toString());
            const provisioning = openTerminalProvisioningV3Response({
              recipientSecretKey: requester.secretKey, terminalEphemeralPublicKey: requester.publicKey,
              pairingSecret, createdAtMs, expiresAtMs, nowMs: Date.now(), payload: Buffer.from(approval.response, 'base64'),
            });
            receivedProvisioning = approval.publicKey === publicKey && provisioning?.type === 'tokenOnly';
            response.end(JSON.stringify({ success: true }));
          });
        } else {
          response.writeHead(404).end('{}');
        }
      };
      const local = scenario === 'saved local address' ? createServer(serveApproval) : undefined;
      const ensureHomeTunnel = boundary.native.ensureHomeTunnel;
      const tunnel = vi.spyOn(boundary.native, 'ensureHomeTunnel').mockImplementation(async (input) => {
        const lease = await ensureHomeTunnel(input);
        const server = boundary.listeners.get(lease.tunnelId)!.server;
        server.removeAllListeners('request');
        server.on('request', serveApproval);
        return lease;
      });
      const shutdownEndpoint = boundary.native.shutdownEndpoint;
      const shutdown = scenario === 'native cleanup failure'
        ? vi.spyOn(boundary.native, 'shutdownEndpoint').mockImplementation(async (input) => {
          await shutdownEndpoint(input);
          throw new Error('Fixture reports a failed endpoint shutdown');
        })
        : undefined;
      const output = captureStdoutJsonOutput();
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
      const processExit = vi.spyOn(process, 'exit').mockImplementation((code): never => { throw new Error(`process.exit:${code}`); });
      try {
        if (local) {
          await new Promise<void>((resolve, reject) => {
            local.once('error', reject);
            local.listen(0, '127.0.0.1', resolve);
          });
          const address = local.address();
          if (!address || typeof address === 'string') throw new Error('Expected HTTP fixture TCP address');
          const origin = `http://127.0.0.1:${address.port}`;
          await seedTestServerProfile({ id: SERVER_ID, homeId: DESCRIPTOR.homeServerIdentityId,
            serverUrl: DESCRIPTOR.canonicalServerUrl, localServerUrl: origin, endpoints: DESCRIPTOR.endpoints });
          reloadConfiguration();
          expect(resolveServerHttpBaseUrl()).toBe(origin);
        } else {
          expect(resolveServerHttpBaseUrl()).toBe(DESCRIPTOR.canonicalServerUrl);
        }

        if (shutdown) {
          // Existing descriptor-based callers reach the approval owner even before
          // ordinary request-file approval learns to acquire its own connection.
          const { approveTerminalAuthRequest } = await import('@/auth/terminalAuthApproval');
          const { resolveCurrentCliHomeTarget } = await import('@/server/homeTarget');
          const outcome = await approveTerminalAuthRequest({
            publicKey, pairing, supportsTokenOnly: true, target: await resolveCurrentCliHomeTarget(),
          }).then(() => 'approved', () => 'failed');
          expect(receivedProvisioning).toBe(true);
          expect(outcome).toBe('approved');
          expect(stderr).toHaveBeenCalledWith(expect.anything(), 'Failed to release the Home connection after terminal approval.');
        } else {
          const { handleAuthApprove } = await import('@/cli/commands/auth/approve');
          const outcome = await handleAuthApprove([
            '--json', ...(local ? [] : ['--server', SERVER_ID]), '--public-key', publicKey, '--request-json-file', path,
          ]).then(() => 'approved', () => 'failed');
          expect(outcome).toBe('approved');
          expect(output.json()).toEqual({ success: true });
          expect(receivedProvisioning).toBe(true);
        }
        expect(tunnel).toHaveBeenCalledTimes(local ? 0 : 1);
        expect(boundary.listeners.size).toBe(0);
        expect(boundary.endpoints.size).toBe(0);
      } finally {
        if (local) {
          local.closeAllConnections();
          await new Promise<void>(resolve => { local.close(() => resolve()); });
        }
        shutdown?.mockRestore();
        tunnel.mockRestore();
        processExit.mockRestore();
        stderr.mockRestore();
        output.restore();
      }
    },
  );

  it('keeps the runner Home reachable after the daemon tunnel closes and a replacement daemon acquires its own tunnel', async () => {
    // Separate sessions model the process-local native ownership. This proves
    // tunnel lifetime isolation; it does not claim a real daemon/session resume.
    const daemon = await createNodeIrohHomeTunnelSession({ keylessEndpoint: 'fixture', native: boundary.native });
    let replacement: Awaited<ReturnType<typeof createNodeIrohHomeTunnelSession>> | undefined;
    const daemonLease = await daemon.ensureHomeTunnel({ descriptor: DESCRIPTOR });
    try {
      const result = await runWithRunnerHomeTransport(async () => {
        const runnerOrigin = resolveServerHttpBaseUrl();
        expect(runnerOrigin).not.toBe(daemonLease.runtimeOrigin);
        expect(resolveServerSocketIoTransports()).toEqual(['websocket']);
        expect(configuration.serverUrl).toBe(DESCRIPTOR.canonicalServerUrl);
        const readHome = async () => await (await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/v1/features`)).json();
        expect(await readHome()).toHaveProperty('capabilities.serverIdentity.serverIdentityId', DESCRIPTOR.homeServerIdentityId);
        await daemon.shutdown();
        expect(await readHome()).toHaveProperty('capabilities.serverIdentity.serverIdentityId', DESCRIPTOR.homeServerIdentityId);
        replacement = await createNodeIrohHomeTunnelSession({ keylessEndpoint: 'fixture', native: boundary.native });
        const replacementLease = await replacement.ensureHomeTunnel({ descriptor: DESCRIPTOR });
        expect(replacementLease.runtimeOrigin).not.toBe(runnerOrigin);
        expect(resolveServerHttpBaseUrl()).toBe(runnerOrigin);
        expect(await readHome()).toHaveProperty('capabilities.serverIdentity.serverIdentityId', DESCRIPTOR.homeServerIdentityId);
        return 'runner-finished';
      });
      expect(result).toBe('runner-finished');
      expect(resolveServerHttpBaseUrl()).toBe(DESCRIPTOR.canonicalServerUrl);
    } finally {
      await daemon.shutdown();
      await replacement?.shutdown();
    }
    expect(boundary.listeners.size).toBe(0);
    expect(boundary.endpoints.size).toBe(0);
  });

  it.each(['socket reconnect', 'new Session', 'new Session with unreadable native state'] as const)('recovers the Session Host bridge when %s reaches it first after Home returns', async (first) => {
    let serving = false;
    const web = createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      if (!serving) { response.writeHead(503).end('{}'); return; }
      if (request.url === '/v1/auth/ping') { response.writeHead(200).end('{}'); return; }
      response.end(JSON.stringify({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES,
        serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
      } }));
  });
    await new Promise<void>((resolve, reject) => {
      web.once('error', reject);
      web.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = web.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP test address');
      const homeUrl = `http://127.0.0.1:${address.port}`;
      const descriptor = HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR, canonicalServerUrl: homeUrl,
        endpoints: [...DESCRIPTOR.endpoints, { kind: 'https', url: homeUrl }] });
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], serverUrl: homeUrl, homeConnectionDescriptor: descriptor,
      } } }));
      const probe = (serverUrl: string) => createLoopbackReadinessProbe({ serverUrl, token: 'fixture-session-token' });
      await runWithRunnerHomeTransport(async () => {
        const runningSession = createAccountSessionClientTransport('fixture-session-token');
        const readiness = probe(runningSession.serverUrl);
        expect(await readiness()).toEqual({ status: 'ready' });
        boundary.disconnectHome();
        expect(await readiness()).toMatchObject({ status: 'server_unreachable' });
        serving = true;
        const statusRead = first === 'new Session with unreadable native state'
          ? vi.spyOn(boundary.native, 'getTunnelStatus').mockRejectedValue(new Error('Cannot read tunnel status'))
          : null;
        if (first === 'socket reconnect') expect(await readiness()).toEqual({ status: 'ready' });

        const startSession = () => runAddedHostedSession({ environment: {}, workingDirectory: homeDir, end: () => undefined }, async () => {
          await runWithRunnerHomeTransport(async () => {
            const nextSession = createAccountSessionClientTransport('fixture-session-token');
            expect(nextSession.serverUrl).toBe(runningSession.serverUrl);
            expect((await fetchWithConfiguredHomeTransport(`${nextSession.serverUrl}/v1/features`)).status).toBe(200);
          });
        });
        try {
          await startSession();
          expect(boundary.listeners.size).toBe(0);
          await startSession();
          if (statusRead) expect(statusRead).toHaveBeenCalledOnce();
          expect(await readiness()).toEqual({ status: 'ready' });
        } finally {
          statusRead?.mockRestore();
        }
      });
      await runWithRunnerHomeTransport(async () => {
        expect(resolveServerHttpBaseUrl()).toBe(`http://127.0.0.1:${address.port}`);
        expect(boundary.endpoints.size).toBe(0);
      });
    } finally {
      web.closeAllConnections();
      await new Promise<void>(resolve => { web.close(() => resolve()); });
    }
    });

  it.each(['plain', 'e2ee'] as const)('admits %s requester MCP on an added Session with an independent Home carrier', async mode => {
    const sessionId = 'crunnerhomesession01';
    const machineId = 'runner-machine';
    const token = 'runner-requester-token';
    const daemon = await createNodeIrohHomeTunnelSession({ keylessEndpoint: 'fixture', native: boundary.native });
    try {
      const daemonLease = await daemon.ensureHomeTunnel({ descriptor: DESCRIPTOR });
      await runWithRunnerHomeTransport(async () => {
        const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: homeDir, sessionId,
          attribution: { serverId: SERVER_ID, accountId: 'runner-requester', machineId, installationId: 'runner-installation' },
          machineAdmission: { custodianAccountId: 'runner-requester' },
          credentials: { token, encryption: mode === 'e2ee' ? { type: 'legacy', secret: new Uint8Array(32).fill(23) } : null },
          homeServerIdentityId: DESCRIPTOR.homeServerIdentityId,
        });
        try {
          await runAddedHostedSession({ environment: { [REQUESTER_SESSION_ID_ENV]: sessionId },
            workingDirectory: homeDir, end: () => undefined }, async () => {
            const credentials = await readRequesterSessionCredentialsForChild(custody.path);
            if (!credentials?.requesterSessionCredentialScope?.requesterSession) throw new Error('Requester custody did not open');

            await runWithRunnerHomeTransport(async () => {
              const transport = createAccountSessionClientTransport(token);
              expect(credentials.encryption?.type ?? null).toBe(mode === 'e2ee' ? 'dataKey' : null);
              expect(transport.serverUrl).not.toBe(daemonLease.runtimeOrigin);
              const input = { credentials, catalogCredentials: credentials, sessionId, machineId, serverHttpBaseUrl: transport.serverUrl };
              const daemonHome = { kind: 'session_home' as const, homeServerIdentityId: DESCRIPTOR.homeServerIdentityId,
                serverHttpBaseUrl: daemonLease.runtimeOrigin };
              // The authenticated daemon service is the process boundary. Both carriers and private custody above are real.
              await expect(readMcpExecutionSource({ ...input, readAdmittedSessionHome: async () => ({
                ...daemonHome, serverHttpBaseUrl: transport.serverUrl,
              }) })).resolves.toMatchObject({ kind: 'requester' });
              await expect(readMcpExecutionSource({ ...input, readAdmittedSessionHome: async () => daemonHome }))
                .resolves.toMatchObject({ kind: 'requester', hostHomeServerIdentityId: DESCRIPTOR.homeServerIdentityId });
              await expect(readMcpExecutionSource({ ...input, readAdmittedSessionHome: async () => ({
                ...daemonHome, homeServerIdentityId: 'srv_other_home',
              }) })).rejects.toMatchObject({ details: { reason: 'session_requester_unavailable' } });
              await expect(readMcpExecutionSource({ ...input, serverHttpBaseUrl: daemonLease.runtimeOrigin,
                readAdmittedSessionHome: async () => daemonHome }))
                .rejects.toMatchObject({ details: { reason: 'session_requester_unavailable' } });
            });
            expect(resolveServerHttpBaseUrl()).toBe(credentials.requesterSessionCredentialScope.serverHttpBaseUrl);
          });
        } finally {
          await custody.cleanup();
        }
      });
    } finally {
      await daemon.shutdown();
    }
    expect(boundary.listeners.size).toBe(0);
    expect(boundary.endpoints.size).toBe(0);
  });

  it.each(['Home', 'EndpointId'] as const)('rejects a native tunnel for a different %s before running credential-bearing work', async identity => {
    if (identity === 'Home') boundary.reportHomeId('srv_other_home');
    else boundary.reportEndpointId('f'.repeat(64));
    const run = vi.fn(async () => 'must-not-run');
    await expect(runWithRunnerHomeTransport(run)).rejects.toMatchObject({ code: 'identity_mismatch' });
    expect(run).not.toHaveBeenCalled();
    expect(resolveServerHttpBaseUrl()).toBe(DESCRIPTOR.canonicalServerUrl);
    expect(boundary.listeners.size).toBe(0);
    expect(boundary.endpoints.size).toBe(0);
  });

  it.each(['missing', 'expired', 'key_mismatch', 'rejected'] as const)(
    'stops a fresh Session Host on a protected certificate failure (%s) before dialing', async reason => {
      const descriptor = HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR, endpoints: [
        { kind: 'https', url: DESCRIPTOR.canonicalServerUrl }, ...DESCRIPTOR.endpoints,
      ] });
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], homeConnectionDescriptor: descriptor,
      } } }));
      reloadConfiguration();
      vi.stubGlobal('fetch', vi.fn(async input => {
        if (String(input) === DESCRIPTOR.canonicalServerUrl + '/v1/features') {
          throw new HomeClientCertificateUnavailableError(reason);
        }
        return new Response(JSON.stringify({ features: {}, capabilities: {
          serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
        } }));
      }));
      const run = vi.fn(async () => 'must-not-run');

      await expect(runWithRunnerHomeTransport(run)).rejects.toMatchObject({
        probe: { failure: { code: 'client_certificate_unavailable', reason } },
      });
      expect(run).not.toHaveBeenCalled();
      expect(boundary.openedTunnels()).toBe(0);
    },
  );

  it('settles an unavailable Iroh-only Home with its typed error and releases the endpoint', async () => {
    const unavailable = new IrohError('home_unreachable', 'Home unavailable at native boundary');
    boundary.failWith(unavailable);
    const run = vi.fn(async () => 'must-not-run');
    await expect(runWithRunnerHomeTransport(run)).rejects.toBe(unavailable);
    expect(run).not.toHaveBeenCalled();
    expect(boundary.endpoints.size).toBe(0);
    expect(boundary.listeners.size).toBe(0);
  });

  it('unpublishes and closes the runner tunnel when the command throws', async () => {
    const commandError = new Error('Command failed');
    await expect(runWithRunnerHomeTransport(async () => {
      expect(resolveServerHttpBaseUrl()).not.toBe(DESCRIPTOR.canonicalServerUrl);
      throw commandError;
    })).rejects.toBe(commandError);
    expect(resolveServerHttpBaseUrl()).toBe(DESCRIPTOR.canonicalServerUrl);
    expect(boundary.listeners.size).toBe(0);
    expect(boundary.endpoints.size).toBe(0);
  });

  it('proves the selected Home on the configured application route before using it', async () => {
    const observations: string[] = [];
    const listen = async (label: string, homeId: string) => {
      const server = createServer((request, response) => {
        observations.push(`${label} ${request.url}`);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } } }));
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP test address');
      return { server, origin: `http://127.0.0.1:${address.port}` };
    };
    const advertised = await listen('advertised', 'srv_other_home');
    const configured = await listen('configured', DESCRIPTOR.homeServerIdentityId);
    const wrong = await listen('wrong', 'srv_other_home');
    try {
      const descriptor = HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR,
        canonicalServerUrl: advertised.origin, endpoints: [{ kind: 'https', url: advertised.origin }] });
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], serverUrl: advertised.origin, homeConnectionDescriptor: descriptor,
      } } }));
      const select = (origin: string) => {
        env.patch({ HAPPIER_SERVER_URL: advertised.origin, HAPPIER_PUBLIC_SERVER_URL: advertised.origin,
          HAPPIER_LOCAL_SERVER_URL: origin });
        reloadConfiguration();
      };
      select(configured.origin);
      await expect(runWithRunnerHomeTransport(async () => resolveServerHttpBaseUrl())).resolves.toBe(configured.origin);
      select(wrong.origin);
      const run = vi.fn(async () => 'must-not-run');
      await expect(runWithRunnerHomeTransport(run)).rejects.toMatchObject({ code: 'identity_mismatch' });
      expect(run).not.toHaveBeenCalled();
      expect(observations).toEqual(['configured /v1/features', 'wrong /v1/features']);
    } finally {
      for (const { server } of [advertised, configured, wrong]) {
        server.closeAllConnections();
        await new Promise<void>(resolve => { server.close(() => resolve()); });
      }
    }
  });

  it('renews a saved sign-in inside the cold private Home connection used by auth status', async () => {
    const { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } = await import('@happier-dev/protocol/auth/refreshCredential');
    const { handleAuthStatus } = await import('@/cli/commands/auth/status');
    const accountId = 'fixture-account';
    const bearer = (exp: number) => `fixture.${Buffer.from(JSON.stringify({
      sub: accountId,
      sid: 'fixture-sign-in',
      exp,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.fixture`;
    const expired = bearer(1);
    const renewed = bearer(Math.floor(Date.now() / 1000) + 3600);
    const oldRefresh = `hpr1.fixture.${'a'.repeat(43)}`;
    const newRefresh = `hpr1.fixture.${'b'.repeat(43)}`;
    await writeCredentialsTokenOnlyForServerId(SERVER_ID, { token: expired, refreshCredential: oldRefresh });
    const observed: string[] = [];
    boundary.serveAccountRoutes((request, response) => {
      response.setHeader('content-type', 'application/json');
      if (request.url === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
        const chunks: Buffer[] = [];
        request.on('data', chunk => chunks.push(chunk));
        request.on('end', () => {
          if (Buffer.concat(chunks).toString() !== JSON.stringify({ refreshCredential: oldRefresh })) {
            response.writeHead(401).end('{}');
            return;
          }
          observed.push('renewal');
          response.end(JSON.stringify({ token: renewed, refreshCredential: newRefresh }));
        });
        return;
      }
      if (request.headers.authorization !== `Bearer ${renewed}`) {
        response.writeHead(401).end('{}');
        return;
      }
      if (request.url === '/v1/features/authenticated') {
        observed.push('authenticated features');
        response.end(JSON.stringify({ features: {}, homeConnectionDescriptor: DESCRIPTOR, capabilities: {
          ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: DESCRIPTOR.homeServerIdentityId },
        } }));
      } else if (request.url?.startsWith('/v1/account/profile')) {
        observed.push('profile');
        response.end(JSON.stringify({ id: accountId }));
      } else {
        response.writeHead(404).end('{}');
      }
    });
    const output = captureStdoutJsonOutput();
    try {
      await handleAuthStatus(['--json']);
      expect(observed).toEqual(['renewal', 'authenticated features', 'profile']);
      expect(output.json()).toMatchObject({ ok: true, data: { authenticated: true, accountId } });
      const saved = await readStoredCredentialsForServerId(SERVER_ID);
      expect(saved?.token === renewed && saved.refreshCredential === newRefresh).toBe(true);
      expect(boundary.openedTunnels()).toBe(1);
      expect(boundary.listeners.size).toBe(0);
    } finally {
      output.restore();
    }
  });

  it('validates stored sign-in and requests enrollment through the configured authorized application route', async () => {
    const authenticatedRoutes: string[] = [];
    const enrollmentRoutes: string[] = [];
    let descriptor: ReturnType<typeof HomeConnectionDescriptorV1Schema.parse>;
    const listen = async (label: string, homeId: string) => {
      const server = createServer((request, response) => {
        if (request.headers.authorization) authenticatedRoutes.push(label);
        response.setHeader('content-type', 'application/json');
        if (request.method === 'POST' && request.url === '/v1/auth/request') {
          enrollmentRoutes.push(label);
          request.resume();
          response.end('{}');
          return;
        }
        if (request.url?.startsWith('/v1/account/profile')) {
          response.end(JSON.stringify({ id: 'configured-account' }));
          return;
        }
        response.end(JSON.stringify({ features: {}, homeConnectionDescriptor: descriptor,
          capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } } }));
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP test address');
      return { server, origin: `http://127.0.0.1:${address.port}` };
    };
    const advertised = await listen('advertised', 'srv_other_home');
    const configured = await listen('configured', DESCRIPTOR.homeServerIdentityId);
    try {
      descriptor = HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR, canonicalServerUrl: advertised.origin,
        endpoints: [{ kind: 'https', url: advertised.origin }, { kind: 'https', url: configured.origin }] });
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [SERVER_ID]: {
        ...settings.servers![SERVER_ID], serverUrl: advertised.origin, homeConnectionDescriptor: descriptor,
      } } }));
      env.patch({ HAPPIER_SERVER_URL: advertised.origin, HAPPIER_PUBLIC_SERVER_URL: advertised.origin,
        HAPPIER_LOCAL_SERVER_URL: configured.origin });
      reloadConfiguration();
      await expect(validateStoredAuthTokenAgainstActiveServer('fixture-sign-in')).resolves.toMatchObject({
        state: 'valid', accountId: 'configured-account',
      });
      expect(authenticatedRoutes).toEqual(['configured', 'configured']);

      const { handleAuthRequest } = await import('@/cli/commands/auth/request');
      const output = vi.spyOn(process.stdout, 'write').mockImplementation((
        _chunk: string | Uint8Array,
        encoding?: BufferEncoding | ((error?: Error | null) => void),
        callback?: (error?: Error | null) => void,
      ) => {
        const written = typeof encoding === 'function' ? encoding : callback;
        queueMicrotask(() => written?.());
        return true;
      });
      try {
        await handleAuthRequest(['--json']);
      } finally {
        output.mockRestore();
      }
      expect(enrollmentRoutes).toEqual(['configured']);
    } finally {
      for (const { server } of [advertised, configured]) {
        server.closeAllConnections();
        await new Promise<void>(resolve => { server.close(() => resolve()); });
      }
    }
  });

  it('preserves a released URL-only profile without acquiring a native endpoint or probing features', async () => {
    await updateSettings(settings => {
      const { homeConnectionDescriptor: _descriptor, homeConnectionDescriptorAuthority: _authority,
        ...profile } = settings.servers![SERVER_ID];
      return { ...settings, servers: { ...settings.servers, [SERVER_ID]: profile } };
    });
    const fetchBoundary = vi.fn<typeof fetch>(async () => { throw new Error('Unexpected URL-only Home probe'); });
    vi.stubGlobal('fetch', fetchBoundary);
    expect(await runWithRunnerHomeTransport(async () => resolveServerHttpBaseUrl())).toBe(DESCRIPTOR.canonicalServerUrl);
    expect(fetchBoundary).not.toHaveBeenCalled();
    expect(boundary.endpoints.size).toBe(0);
    expect(boundary.listeners.size).toBe(0);
  });
});
