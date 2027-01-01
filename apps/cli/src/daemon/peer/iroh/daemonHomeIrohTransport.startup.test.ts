import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import { createIrohNodeNativeModule, IrohError } from '@happier-dev/iroh-native/node';
import { createServer, type RequestListener } from 'node:http';
import { createServer as createHttpsServer, type ServerOptions } from 'node:https';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import type { ServerProfile } from '@/server/serverProfiles';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor, getServerProfile, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { configuration, reloadConfiguration } from '@/configuration';
import { buildDaemonOwnedSpawnChildEnv } from '@/daemon/spawn/daemonOwnedSpawnChildEnvironment';
import { readStoredCredentials, writeCredentialsTokenOnly } from '@/persistence';
import { resolveCurrentCliHomeTargetWithIroh, resolveCurrentCliHomeTargetWithProfile } from '@/server/homeTarget';
import { applyEphemeralServerSelectionFromPrefixArgs, applyServerSelectionFromArgs } from '@/server/serverSelection';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { resolveServerProfileApiUrl } from '@/configuration/serverSelection';
import { captureServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { readHomeCarrierAdmissionHeaders } from '@/utils/proxy/homeCarrierAdmission';
import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

const axiosGet = vi.hoisted(() => vi.fn());
// Axios is the HTTP boundary; its public defaults also back the credential wrapper.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, get: axiosGet } };
});

import { prepareDaemonHomeIrohTransport, resolveCurrentDaemonHomeProfile } from './daemonHomeIrohTransport';
import { createDaemonMachineIrohRuntime } from './daemonMachineIrohRuntime';

const profile: ServerProfile = {
  id: 'home', name: 'Home', serverUrl: 'https://home.example.test',
  webappUrl: 'https://home.example.test', createdAt: 0, updatedAt: 0, lastUsedAt: 0,
  homeConnectionDescriptor: {
    v: 1, homeServerIdentityId: 'srv_expected', canonicalServerUrl: 'https://home.example.test', revision: 1,
    endpoints: [{ kind: 'https', url: 'https://ingress.example.test' }],
  },
};

function features(identity = 'srv_expected') {
  return new Response(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: identity } } }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
}

let homeDir: string;
let envScope: ReturnType<typeof createEnvKeyScope>;
beforeEach(async () => {
  homeDir = await createTempDir('happier-daemon-startup-profile-');
  envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID']);
  envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
    HAPPIER_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined,
    HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
  reloadConfiguration();
});

async function saveHomeProfile(saved: ServerProfile) {
  // Reconnect reads the real saved profile; HTTP and native adapters stay the only substituted boundaries.
  const previous = await getServerProfile(saved.id).catch(() => null);
  await setServerProfileEndpointsById({ id: saved.id, name: saved.name,
    serverUrl: saved.homeConnectionDescriptor?.canonicalServerUrl ?? saved.serverUrl, localServerUrl: saved.localServerUrl,
    webappUrl: saved.webappUrl, use: true });
  if (saved.homeConnectionDescriptor) {
    await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: saved.id,
      descriptor: { ...saved.homeConnectionDescriptor,
        revision: Math.max(saved.homeConnectionDescriptor.revision, (previous?.homeConnectionDescriptor?.revision ?? 0) + 1) },
      observation: 'exact' });
  }
  reloadConfiguration();
}

async function prepareSavedHomeTransport(input: Parameters<typeof prepareDaemonHomeIrohTransport>[0] & { profile: ServerProfile }) {
  await saveHomeProfile(input.profile);
  return await prepareDaemonHomeIrohTransport(input);
}

async function startHomeListener(upstreamAttempt: number, tls?: ServerOptions) {
  const reply: RequestListener = (_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_expected' } }, upstreamAttempt }));
  };
  const server = tls ? createHttpsServer(tls, reply) : createServer(reply);
  const websocket = new WebSocketServer({ server });
  websocket.on('connection', socket => {
    socket.send(String(upstreamAttempt));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback listener');
  return { server, runtimeOrigin: `${tls ? 'https' : 'http'}://127.0.0.1:${address.port}` };
}

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  axiosGet.mockReset();
  envScope.restore();
  reloadConfiguration();
  await removeTempDir(homeDir);
});

describe('daemon saved sign-in route', () => {
  const announced = 'https://ingress.example.test';
  const saved = 'http://127.0.0.1:38001';
  const nativeOrigin = 'http://127.0.0.1:38002';
  const token = 'paired-home-token';

  async function signInAt(address: string, withIroh = false, clientCertificate?: ServerProfile['clientCertificate']) {
    if (clientCertificate) {
      await addServerProfile({ name: 'Saved Home', serverUrl: address, webappUrl: address, use: true, clientCertificate });
      reloadConfiguration();
    } else {
      await applyServerSelectionFromArgs(['--server-url', address, '--persist']);
    }
    const id = configuration.activeServerId;
    await writeCredentialsTokenOnly({ token });
    await adoptServerProfileHomeConnectionDescriptor({
      expectedProfileId: id,
      observation: 'exact',
      descriptor: { v: 1, revision: 1, homeServerIdentityId: 'srv_expected',
        canonicalServerUrl: profile.serverUrl, endpoints: [
          { kind: 'https', url: announced },
          ...(withIroh ? [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }] : []),
        ],
      },
    });
    envScope.patch({ HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    return id;
  }

  it('uses the announced route when the named saved route is offline', async () => {
    const id = await signInAt(saved);
    envScope.patch({ HAPPIER_SERVER_URL: saved });
    reloadConfiguration();

    expect(configuration.activeServerId).toBe(id);
    const credentials = await readStoredCredentials();
    expect(credentials?.token).toBe(token);
    const fetchBoundary = vi.fn<typeof fetch>(async url => {
      if (String(url) === announced + '/v1/features') return features();
      throw new TypeError('Connection refused');
    });
    vi.stubGlobal('fetch', fetchBoundary);
    axiosGet.mockResolvedValue({ status: 200 });
    const transport = await prepareDaemonHomeIrohTransport({
      runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token: credentials?.token,
    });
    try {
      expect(resolveServerHttpBaseUrl()).toBe(announced);
      expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([
        saved + '/v1/features', announced + '/v1/features',
      ]);
      expect(axiosGet.mock.calls.map(([url]) => url)).toEqual([announced + '/v1/auth/ping']);
      const env = buildDaemonOwnedSpawnChildEnv();
      expect(env.HAPPIER_PUBLIC_SERVER_URL).toBe(profile.serverUrl);
      expect(env.HAPPIER_LOCAL_SERVER_URL).toBe(announced);
    } finally {
      await transport.release();
    }
  });

  it('withholds authentication and fallback when an explicitly named saved address answers for a different Home', async () => {
    const id = await signInAt(saved);
    const { rest } = await applyEphemeralServerSelectionFromPrefixArgs(['--server-url', saved, 'daemon', 'start-sync']);
    expect(rest).toEqual(['daemon', 'start-sync']);
    expect(configuration.activeServerId).toBe(id);
    const credentials = await readStoredCredentials();
    expect(credentials?.token).toBe(token);

    const fetchBoundary = vi.fn<typeof fetch>(async url =>
      String(url) === announced + '/v1/features' ? features() : features('srv_wrong'));
    vi.stubGlobal('fetch', fetchBoundary);
    axiosGet.mockResolvedValue({ status: 200 });
    const cancellation = new AbortController();
    const observeUnavailable = vi.fn(() => cancellation.abort());
    const publishRuntimeOrigin = vi.fn(() => () => {});
    const startup = prepareDaemonHomeIrohTransport({
      runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token: credentials?.token,
      signal: cancellation.signal, observeUnavailable, publishRuntimeOrigin,
    });

    await expect(startup.then(transport => transport.release())).rejects.toThrow('Home transport is released');
    expect(observeUnavailable).toHaveBeenCalled();
    expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([saved + '/v1/features']);
    expect(axiosGet).not.toHaveBeenCalled();
    expect(publishRuntimeOrigin).not.toHaveBeenCalled();
  });

  it.each(['environment', 'prefix'] as const)(
    'reports missing files at the named saved route and retries there (%s)',
    async source => {
      const address = 'https://saved.example.test';
      await signInAt(address);
      if (source === 'environment') {
        envScope.patch({ HAPPIER_SERVER_URL: address });
        reloadConfiguration();
      } else {
        await applyEphemeralServerSelectionFromPrefixArgs(['--server-url', address, 'daemon', 'start-sync']);
      }

      let filesAvailable = true;
      const fetchBoundary = vi.fn<typeof fetch>(async url => {
        if (String(url) === address + '/v1/features' && !filesAvailable) {
          throw new HomeClientCertificateUnavailableError('missing');
        }
        return features();
      });
      vi.stubGlobal('fetch', fetchBoundary);
      axiosGet.mockResolvedValue({ status: 200 });
      const transport = await prepareDaemonHomeIrohTransport({
        runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token,
      });
      try {
        expect(resolveServerHttpBaseUrl()).toBe(address);
        filesAvailable = false;
        fetchBoundary.mockClear();
        await expect(transport.reacquire()).resolves.toMatchObject({
          status: 'server_unreachable',
          failure: { code: 'client_certificate_unavailable', reason: 'missing', retryable: true },
        });
        expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([address + '/v1/features']);
        expect(resolveServerHttpBaseUrl()).toBe(address);

        filesAvailable = true;
        await expect(transport.reacquire()).resolves.toEqual({ status: 'ready' });
        expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([
          address + '/v1/features', address + '/v1/features',
        ]);
        expect(resolveServerHttpBaseUrl()).toBe(address);
      } finally {
        await transport.release();
      }
    },
  );

  it('tries the announced endpoint first when the environment names the saved canonical address', async () => {
    await signInAt(profile.serverUrl);
    envScope.patch({ HAPPIER_SERVER_URL: profile.serverUrl });
    reloadConfiguration();

    const fetchBoundary = vi.fn<typeof fetch>(async () => features());
    vi.stubGlobal('fetch', fetchBoundary);
    axiosGet.mockResolvedValue({ status: 200 });
    const transport = await prepareDaemonHomeIrohTransport({
      runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token,
    });
    try {
      expect(resolveServerHttpBaseUrl()).toBe(announced);
      expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([announced + '/v1/features']);
      expect(axiosGet.mock.calls.map(([url]) => url)).toEqual([announced + '/v1/auth/ping']);
    } finally {
      await transport.release();
    }
  });

  it('hands the verified saved route to a Session Host that reconnects over the announced address', async () => {
    await signInAt(saved);
    const credentials = await readStoredCredentials();
    expect(credentials?.token).toBe(token);
    const cancellation = new AbortController();
    const fetchBoundary = vi.fn<typeof fetch>(async url => {
      if (String(url) === saved + '/v1/features') return features();
      if (fetchBoundary.mock.calls.length > 1 && !fetchBoundary.mock.calls.some(([previous]) => previous === saved + '/v1/features')) {
        cancellation.abort(); // Without a second candidate, stop at the next startup attempt.
      }
      throw new TypeError('Connection refused');
    });
    vi.stubGlobal('fetch', fetchBoundary);
    axiosGet.mockResolvedValue({ status: 200 });
    const startup = prepareDaemonHomeIrohTransport({
      runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token: credentials?.token, signal: cancellation.signal,
    });
    try {
      const transport = await startup.catch((error: unknown) => {
        expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([announced + '/v1/features', saved + '/v1/features']);
        throw error;
      });
      expect(resolveServerHttpBaseUrl()).toBe(saved);
      await expect(transport.reacquire()).resolves.toEqual({ status: 'ready' });
      expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([
        announced + '/v1/features', saved + '/v1/features', announced + '/v1/features', saved + '/v1/features',
      ]);
      const childEnv = buildDaemonOwnedSpawnChildEnv();
      expect(childEnv.HAPPIER_LOCAL_SERVER_URL).toBe(saved);
      envScope.patch(childEnv);
      reloadConfiguration();
      const { profile: runnerProfile } = await resolveCurrentCliHomeTargetWithProfile();
      if (!runnerProfile) throw new Error('Expected the Session Host to select the daemon Home');
      const runner = await prepareDaemonHomeIrohTransport({ runtime: null, profile: runnerProfile, runner: true });
      try {
        expect(fetchBoundary.mock.calls.at(-1)?.[0]).toBe(saved + '/v1/features');
        expect(resolveServerHttpBaseUrl()).toBe(saved);
        fetchBoundary.mockImplementation(async url => {
          if (String(url) === announced + '/v1/features') return features();
          throw new TypeError('Connection refused');
        });
        fetchBoundary.mockClear();
        await expect(runner.reacquire()).resolves.toEqual({ status: 'ready' });
        expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([
          saved + '/v1/features', announced + '/v1/features',
        ]);
        expect(resolveServerHttpBaseUrl()).toBe(announced);
      } finally {
        await runner.release();
      }
    } finally {
      cancellation.abort();
      await startup.then(transport => transport.release(), () => undefined);
    }
  });

  it('retries bare startup with the announced failure when the saved route answers for a different Home', async () => {
    await signInAt(saved);
    const observeUnavailable = vi.fn();
    const fetchBoundary = vi.fn<typeof fetch>(async url => {
      if (String(url) === saved + '/v1/features') return features('srv_wrong');
      return observeUnavailable.mock.calls.length > 0 ? features() : new Response('', { status: 503 });
    });
    vi.stubGlobal('fetch', fetchBoundary);
    axiosGet.mockResolvedValue({ status: 200 });
    const transport = await prepareDaemonHomeIrohTransport({
      runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token, observeUnavailable,
    });
    try {
      expect(observeUnavailable).toHaveBeenCalledWith(expect.objectContaining({
        status: 'retry_later', errorMessage: expect.stringContaining('503'),
      }));
      expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([
        announced + '/v1/features', saved + '/v1/features', announced + '/v1/features',
      ]);
      expect(axiosGet.mock.calls.map(([url]) => url)).toEqual([announced + '/v1/auth/ping']);
    } finally {
      await transport.release();
    }
  });

  it.each(['different Home', 'offline'] as const)(
    'uses Iroh when bare startup finds the announced route down and the saved route fails with %s',
    async failure => {
      const address = failure === 'different Home' ? saved : 'https://saved.example.test';
      await signInAt(address, true);
      const fetchBoundary = vi.fn<typeof fetch>(async url => {
        if (String(url) === announced + '/v1/features') return new Response('', { status: 503 });
        if (String(url) === address + '/v1/features') {
          if (failure === 'different Home') return features('srv_wrong');
          throw new TypeError('Connection refused');
        }
        expect(String(url)).toBe(nativeOrigin + '/v1/features');
        return features();
      });
      vi.stubGlobal('fetch', fetchBoundary);
      axiosGet.mockResolvedValue({ status: 200 });
      const transport = await prepareDaemonHomeIrohTransport({
        token, applicationCarrierEligibility: 'automatic', profile: await resolveCurrentDaemonHomeProfile(),
        runtime: { ensureHomeTunnel: async () => ({
          runtimeOrigin: nativeOrigin, observedPath: 'direct',
          homeServerIdentityId: 'srv_expected', endpointId: 'a'.repeat(64), status: 'ready',
          isConnectionActive: async () => true, release: async () => {},
        }) },
      });
      try {
        expect(transport.carrier).toBe('iroh');
        const candidates = failure === 'different Home' ? [announced, address] : [address, announced];
        expect(fetchBoundary.mock.calls.slice(0, 2).map(([url]) => url)).toEqual(
          candidates.map(origin => origin + '/v1/features'),
        );
        expect(axiosGet.mock.calls.map(([url]) => url)).toEqual([nativeOrigin + '/v1/auth/ping']);
      } finally {
        await transport.release();
      }
    },
  );

  it.each([
    ['expired', new HomeClientCertificateUnavailableError('expired')],
    ['key mismatch', new HomeClientCertificateUnavailableError('key_mismatch')],
    ['rejected', new HomeClientCertificateUnavailableError('rejected')],
  ] as const)('reports a protected saved gateway failure at bare startup (%s) and retries there', async (_label, refusal) => {
    const address = 'https://saved.example.test';
    await signInAt(address, true);
    const observeUnavailable = vi.fn();
    const fetchBoundary = vi.fn<typeof fetch>(async url => {
      if (String(url) === address + '/v1/features' && !observeUnavailable.mock.calls.length) throw refusal;
      return features();
    });
    vi.stubGlobal('fetch', fetchBoundary);
    axiosGet.mockResolvedValue({ status: 200 });
    const ensureHomeTunnel = vi.fn(async () => ({
      runtimeOrigin: nativeOrigin, observedPath: 'direct' as const,
      homeServerIdentityId: 'srv_expected', endpointId: 'a'.repeat(64), status: 'ready' as const,
      isConnectionActive: async () => true, release: async () => {},
    }));
    const transport = await prepareDaemonHomeIrohTransport({
      token, applicationCarrierEligibility: 'automatic', profile: await resolveCurrentDaemonHomeProfile(),
      runtime: { ensureHomeTunnel }, observeUnavailable,
    });
    try {
      expect(observeUnavailable).toHaveBeenCalledWith(expect.objectContaining({
        failure: expect.objectContaining({ code: refusal.code, reason: refusal.reason }),
      }));
      expect(transport.carrier).toBe('standard');
      expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([
        address + '/v1/features', address + '/v1/features',
      ]);
      expect(ensureHomeTunnel).not.toHaveBeenCalled();
      expect(axiosGet.mock.calls.map(([url]) => url)).toEqual([address + '/v1/auth/ping']);
    } finally {
      await transport.release();
    }
  });

  it.each([400, 401, 403, 'different Home'] as const)(
    'stays at the configured saved HTTPS address on bare startup refusal (%s)',
    async reply => {
      const fixture = await createEphemeralTlsServerFixture();
      onTestFinished(fixture.cleanup);
      const originalCAs = getCACertificates('default');
      const [key, cert, ca] = await Promise.all([
        readFile(fixture.privateKeyPath),
        readFile(fixture.leafCertificatePath),
        readFile(fixture.caCertificatePath, 'utf8'),
      ]);
      setDefaultCACertificates([...originalCAs, ca]);
      onTestFinished(() => setDefaultCACertificates(originalCAs));
      const savedRequests: string[] = [];
      const listener = createHttpsServer({ key, cert }, (request, response) => {
        savedRequests.push(request.url ?? '');
        if (typeof reply === 'number') {
          response.writeHead(reply, { 'content-type': 'text/plain' }).end('Gateway refusal');
        } else {
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
            features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_wrong' } },
          }));
        }
      });
      await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
      onTestFinished(() => new Promise<void>((resolve, reject) => {
        listener.close(error => error ? reject(error) : resolve());
        listener.closeAllConnections();
      }));
      const bound = listener.address();
      if (!bound || typeof bound === 'string') throw new Error('Expected the saved HTTPS listener');
      const address = `https://127.0.0.1:${bound.port}`;
      await signInAt(address, true, {
        origin: address, certificatePath: fixture.leafCertificatePath, keyPath: fixture.privateKeyPath,
      });
      const fetchBoundary = vi.fn<typeof fetch>(async url => String(url) === announced + '/v1/features'
        ? new Response('', { status: 503 }) : features());
      vi.stubGlobal('fetch', fetchBoundary);
      axiosGet.mockResolvedValue({ status: 200 });
      const ensureHomeTunnel = vi.fn(async () => ({
        runtimeOrigin: nativeOrigin, observedPath: 'direct' as const,
        homeServerIdentityId: 'srv_expected', endpointId: 'a'.repeat(64), status: 'ready' as const,
        isConnectionActive: async () => true, release: async () => {},
      }));
      const cancellation = new AbortController();
      const observeUnavailable = vi.fn<NonNullable<Parameters<typeof prepareDaemonHomeIrohTransport>[0]['observeUnavailable']>>((readiness) => {
        if (readiness.status === 'server_unreachable' && readiness.failure?.code === 'home_readiness_refused') cancellation.abort();
      });
      const startup = prepareDaemonHomeIrohTransport({
        token, applicationCarrierEligibility: 'automatic', profile: await resolveCurrentDaemonHomeProfile(),
        runtime: { ensureHomeTunnel }, signal: cancellation.signal, observeUnavailable,
      });
      void startup.then(transport => { onTestFinished(transport.release); }, () => {});
      if (typeof reply === 'number') {
        await expect(startup).rejects.toThrow('Home transport is released');
        expect(observeUnavailable).toHaveBeenCalledWith(expect.objectContaining({
          failure: expect.objectContaining({ code: 'home_readiness_refused', status: reply, retryable: true }),
        }));
      } else {
        await expect(startup).rejects.toMatchObject({
          probe: { status: 'auth_failed', reasonCode: 'home_identity_mismatch' },
        });
      }
      expect(savedRequests).toEqual(['/v1/features']);
      expect(fetchBoundary).not.toHaveBeenCalled();
      expect(ensureHomeTunnel).not.toHaveBeenCalled();
      expect(axiosGet).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])('stays at a saved HTTPS address with missing files on startup (explicit: %s)', async named => {
    const address = 'https://saved.example.test';
    await signInAt(address, true, {
      origin: address, certificatePath: join(homeDir, 'missing.crt'), keyPath: join(homeDir, 'missing.key'),
    });
    if (named) {
      await applyEphemeralServerSelectionFromPrefixArgs(['--server-url', address, 'daemon', 'start-sync']);
    }

    const fetchBoundary = vi.fn<typeof fetch>(async () => features());
    vi.stubGlobal('fetch', fetchBoundary);
    axiosGet.mockResolvedValue({ status: 200 });
    const ensureHomeTunnel = vi.fn(async () => ({
      runtimeOrigin: nativeOrigin, observedPath: 'direct' as const,
      homeServerIdentityId: 'srv_expected', endpointId: 'a'.repeat(64), status: 'ready' as const,
      isConnectionActive: async () => true, release: async () => {},
    }));
    const cancellation = new AbortController();
    const observeUnavailable = vi.fn(() => cancellation.abort());
    const starting = prepareDaemonHomeIrohTransport({
      token, applicationCarrierEligibility: 'automatic', profile: await resolveCurrentDaemonHomeProfile(),
      runtime: { ensureHomeTunnel }, signal: cancellation.signal, observeUnavailable,
    });

    await expect(starting.then(running => running.release())).rejects.toThrow('Home transport is released');
    expect(observeUnavailable).toHaveBeenCalledWith(expect.objectContaining({
      failure: { code: 'client_certificate_unavailable', reason: 'missing', retryable: true },
    }));
    expect(fetchBoundary.mock.calls.length).toBe(0);
    expect(ensureHomeTunnel.mock.calls.length).toBe(0);
    expect(axiosGet.mock.calls.length).toBe(0);
  });

  it('waits for named HTTPS certificate files at startup even when the announced address and peer are available', async () => {
    const address = 'https://saved.example.test';
    await signInAt(address, true);
    envScope.patch({ HAPPIER_SERVER_URL: address });
    reloadConfiguration();

    const observeUnavailable = vi.fn();
    const fetchBoundary = vi.fn<typeof fetch>(async url => {
      if (String(url) === address + '/v1/features' && !observeUnavailable.mock.calls.length) {
        throw new HomeClientCertificateUnavailableError('missing');
      }
      return features();
    });
    vi.stubGlobal('fetch', fetchBoundary);
    axiosGet.mockResolvedValue({ status: 200 });
    const ensureHomeTunnel = vi.fn(async () => ({
      runtimeOrigin: nativeOrigin, observedPath: 'direct' as const,
      homeServerIdentityId: 'srv_expected', endpointId: 'a'.repeat(64), status: 'ready' as const,
      isConnectionActive: async () => true, release: async () => {},
    }));
    const transport = await prepareDaemonHomeIrohTransport({
      token, applicationCarrierEligibility: 'automatic', profile: await resolveCurrentDaemonHomeProfile(),
      runtime: { ensureHomeTunnel }, observeUnavailable,
    });
    try {
      expect(observeUnavailable).toHaveBeenCalledWith(expect.objectContaining({
        status: 'server_unreachable',
        failure: { code: 'client_certificate_unavailable', reason: 'missing', retryable: true },
      }));
      expect(fetchBoundary.mock.calls.map(([url]) => url)).toEqual([
        address + '/v1/features', address + '/v1/features',
      ]);
      expect(ensureHomeTunnel).not.toHaveBeenCalled();
      expect(axiosGet.mock.calls.map(([url]) => url)).toEqual([address + '/v1/auth/ping']);
      expect(transport.carrier).toBe('standard');
      expect(resolveServerHttpBaseUrl()).toBe(address);
    } finally {
      await transport.release();
    }
  });

  it('keeps Iroh for request approval and for a missing certificate at the announced gateway', async () => {
    await signInAt(saved, true);
    await expect(resolveCurrentCliHomeTargetWithIroh()).resolves.toMatchObject({
      homeServerIdentityId: 'srv_expected',
      applicationUrl: announced,
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
      if (String(url) === announced + '/v1/features') throw new HomeClientCertificateUnavailableError('missing');
      return features();
    }));
    axiosGet.mockResolvedValue({ status: 200 });
    const transport = await prepareDaemonHomeIrohTransport({
      token, applicationCarrierEligibility: 'automatic', profile: await resolveCurrentDaemonHomeProfile(),
      runtime: { ensureHomeTunnel: vi.fn(async () => ({
        runtimeOrigin: nativeOrigin, observedPath: 'direct' as const,
        homeServerIdentityId: 'srv_expected', endpointId: 'a'.repeat(64), status: 'ready' as const,
        isConnectionActive: async () => true, release: async () => {},
      })) },
    });
    try {
      expect(transport.carrier).toBe('iroh');
      expect(transport.selectionReason).toBe('client_certificate_missing');
      expect(axiosGet.mock.calls.map(([url]) => url)).toEqual([nativeOrigin + '/v1/auth/ping']);
      expect(buildDaemonOwnedSpawnChildEnv().HAPPIER_LOCAL_SERVER_URL).toBe(configuration.apiServerUrl);
    } finally {
      await transport.release();
    }
  });
});

describe('daemon Home startup verification', () => {
  beforeEach(async () => { await saveHomeProfile(profile); });

  it('makes authenticated direct Home transport ready without waiting for an optional native dial', async () => {
    const fetchBoundary = vi.fn<typeof fetch>(async () => features());
    vi.stubGlobal('fetch', fetchBoundary);
    axiosGet.mockResolvedValue({ status: 200 });
    let rejectDial!: (error: Error) => void;
    const pendingDial = new Promise<never>((_resolve, reject) => { rejectDial = reject; });
    void pendingDial.catch(() => undefined);
    let dialStarted!: () => void;
    const nativeDialStarted = new Promise<undefined>(resolve => { dialStarted = () => resolve(undefined); });
    const ensureHomeTunnel = vi.fn(() => { dialStarted(); return pendingDial; });
    // Only the native OS and HTTP boundaries are substituted. The real runtime,
    // carrier policy, identity/authentication probes and publication run together.
    const runtime = await createDaemonMachineIrohRuntime({ happyHomeDir: '/unused-native-fixture',
      identity: 'ephemeral', relayConfig: { relayPolicy: 'disabled', relayUrls: [] }, native: {
        createEndpoint: async () => ({ endpointHandle: 'pending-home', endpointId: 'b'.repeat(64) }),
        getEndpointStatus: async () => ({ active: true, endpointId: 'b'.repeat(64), relayUrls: [], directAddresses: [] }),
        ensureHomeTunnel,
        shutdownEndpoint: async () => undefined,
      } as never });
    if (!runtime.available) throw new Error('Expected fixture endpoint');
    const cancellation = new AbortController();
    const startup = prepareDaemonHomeIrohTransport({ runtime, token: 'fixture-home-token', signal: cancellation.signal,
      applicationCarrierEligibility: 'automatic', profile: { ...profile,
        homeConnectionDescriptor: { ...profile.homeConnectionDescriptor!, endpoints: [
          { kind: 'iroh', endpointId: 'a'.repeat(64) }, { kind: 'https', url: 'https://ingress.example.test' },
        ] } } });
    try {
      const transport = await Promise.race([startup, nativeDialStarted]);
      expect(transport?.carrier).toBe('standard');
      expect(transport?.authenticatedHomeServerIdentityId).toBe('srv_expected');
      expect(resolveServerHttpBaseUrl()).toBe('https://ingress.example.test');
      expect(ensureHomeTunnel).not.toHaveBeenCalled();
      expect(axiosGet).toHaveBeenCalledOnce();
    } finally {
      cancellation.abort();
      rejectDial(new IrohError('transport_timeout', 'Fixture optional native dial unavailable'));
      await startup.then(value => value.release(), () => undefined);
      await runtime.shutdown();
    }
  });

  it('publishes the authenticated identity of a URL-only Home before any feature refresh', async () => {
    const { homeConnectionDescriptor: _descriptor, ...baseProfile } = profile;
    const urlOnly = { ...baseProfile, id: 'url-only-home' };
    const fetchBoundary = vi.fn<typeof fetch>(async () => features());
    vi.stubGlobal('fetch', fetchBoundary);
    const transport = await prepareSavedHomeTransport({ runtime: null, profile: urlOnly });
    try {
      expect(transport.authenticatedHomeServerIdentityId ?? null).toBeNull();
      await expect(transport.verifyAuthenticated('fixture-home-token')).resolves.toMatchObject({ status: 'ready' });
      expect(transport.authenticatedHomeServerIdentityId).toBe('srv_expected');
      expect((await getServerProfile(urlOnly.id)).homeConnectionDescriptor).toBeUndefined();
      expect(fetchBoundary).toHaveBeenCalledOnce();
    } finally {
      await transport.release();
    }
    expect(transport.authenticatedHomeServerIdentityId).toBeNull();
  });

  it('preserves the authenticated refusal of a URL-only Home', async () => {
    const { homeConnectionDescriptor: _descriptor, ...baseProfile } = profile;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () =>
      Response.json({ error: 'not-eligible' }, { status: 403 })));
    const transport = await prepareSavedHomeTransport({ runtime: null, profile: { ...baseProfile, id: 'url-only-home' } });
    try {
      await expect(transport.verifyAuthenticated('fixture-home-token')).resolves.toMatchObject({
        status: 'auth_failed', statusCode: 403, reasonCode: 'not-eligible',
      });
      expect(transport.authenticatedHomeServerIdentityId ?? null).toBeNull();
    } finally {
      await transport.release();
    }
  });

  it.each([
    [200, 'HOME_FEATURES_UNREADABLE', '{"features":"unreadable"}'],
    [404, 'HOME_FEATURES_ENDPOINT_MISSING', '{"error":"Not found"}'],
  ] as const)('settles unsupported HTTP %s Home verification without authentication, publication or automatic retries', async (status, code, body) => {
    vi.useFakeTimers();
    const fetchBoundary = vi.fn<typeof fetch>(async () => new Response(body, { status }));
    vi.stubGlobal('fetch', fetchBoundary);
    const shutdown = new AbortController();
    const previousOrigin = resolveServerHttpBaseUrl();
    const startup = prepareSavedHomeTransport({ runtime: null, token: 'fixture-home-token', profile, signal: shutdown.signal });
    let failure: unknown;
    const completed = startup.then(() => { throw new Error('Unsupported Home must not become ready'); }, error => { failure = error; });
    try {
      await vi.waitFor(() => expect(failure).toMatchObject({ code, probe: {
        status: 'server_unreachable', failure: { code, retryable: false },
      } }));
      const requestsAtRefusal = fetchBoundary.mock.calls.length;
      await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMaxMs);
      expect(fetchBoundary).toHaveBeenCalledTimes(requestsAtRefusal);
      expect(axiosGet).not.toHaveBeenCalled();
      expect(resolveServerHttpBaseUrl()).toBe(previousOrigin);
    } finally {
      shutdown.abort();
      await completed;
    }
  });

  it('retains an unreadable Iroh Home refusal without falling back to HTTPS', async () => {
    vi.useFakeTimers();
    const fetchBoundary = vi.fn<typeof fetch>(async url => String(url).startsWith('https://ingress.example.test/')
      ? new Response('', { status: 503 }) : new Response('{"features":"unreadable"}'));
    vi.stubGlobal('fetch', fetchBoundary);
    const runtime = await createDaemonMachineIrohRuntime({ happyHomeDir: '/unused-native-fixture',
      identity: 'ephemeral', relayConfig: { relayPolicy: 'disabled', relayUrls: [] }, native: {
        createEndpoint: async () => ({ endpointHandle: 'unreadable-home', endpointId: 'b'.repeat(64) }),
        getEndpointStatus: async () => ({ active: true, endpointId: 'b'.repeat(64), relayUrls: [], directAddresses: [] }),
        ensureHomeTunnel: async () => ({ tunnelId: 'unreadable-home', runtimeOrigin: 'http://127.0.0.1:48123', observedPath: 'relay' as const }),
        releaseHomeTunnel: async () => undefined,
        shutdownEndpoint: async () => undefined,
      } as never });
    if (!runtime.available) throw new Error('Expected fixture endpoint');
    const shutdown = new AbortController();
    const startup = prepareSavedHomeTransport({ runtime, token: 'fixture-home-token', signal: shutdown.signal,
      applicationCarrierEligibility: 'automatic', profile: { ...profile, homeConnectionDescriptor: { ...profile.homeConnectionDescriptor!,
        endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }, { kind: 'https', url: 'https://ingress.example.test' }],
      } } });
    let failure: unknown;
    const completed = startup.then(() => { throw new Error('Unsupported Home must not become ready'); }, error => { failure = error; });
    try {
      await vi.waitFor(() => expect(failure).toMatchObject({ code: 'HOME_FEATURES_UNREADABLE', probe: {
        failure: { code: 'HOME_FEATURES_UNREADABLE', retryable: false },
      } }));
      expect(fetchBoundary.mock.calls.map(([url]) => String(url))).toEqual(['https://ingress.example.test/v1/features', 'http://127.0.0.1:48123/v1/features']);
      expect(axiosGet).not.toHaveBeenCalled();
    } finally {
      shutdown.abort();
      await completed;
      await runtime.shutdown();
    }
  });

  it('reconsiders Iroh on the existing startup wake when the declared application origin stays unreachable', async () => {
    vi.useFakeTimers();
    const declaredAddress = 'https://ingress.example.test';
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => String(url).startsWith(declaredAddress + '/')
      ? new Response('', { status: 503 }) : features()));
    axiosGet.mockResolvedValue({ status: 200 });
    let dials = 0;
    // Substitute only the native OS boundary; startup selection, verification,
    // backoff, and publication use the production composition.
    const runtime = await createDaemonMachineIrohRuntime({ happyHomeDir: '/unused-native-fixture',
      identity: 'ephemeral', relayConfig: { relayPolicy: 'disabled', relayUrls: [] }, native: {
        createEndpoint: async () => ({ endpointHandle: 'startup-recovery', endpointId: 'b'.repeat(64) }),
        getEndpointStatus: async () => ({ active: true, endpointId: 'b'.repeat(64), relayUrls: [], directAddresses: [] }),
        ensureHomeTunnel: async () => {
          dials += 1;
          if (dials === 1) throw new IrohError('transport_timeout', 'Fixture boot-time transport unavailable');
          return { tunnelId: 'recovered', runtimeOrigin: 'http://127.0.0.1:48123', observedPath: 'relay' as const };
        },
        releaseHomeTunnel: async () => undefined,
        shutdownEndpoint: async () => undefined,
      } as never });
    if (!runtime.available) throw new Error('Expected fixture endpoint');
    const shutdown = new AbortController();
    const publish = vi.fn(() => () => undefined);
    const startup = prepareDaemonHomeIrohTransport({ runtime, token: 'fixture-home-token', signal: shutdown.signal,
      applicationCarrierEligibility: 'automatic', publishRuntimeOrigin: publish, profile: { ...profile,
        homeConnectionDescriptor: { ...profile.homeConnectionDescriptor!, endpoints: [
          { kind: 'iroh', endpointId: 'a'.repeat(64) }, { kind: 'https', url: declaredAddress },
        ] } } });
    // Observe completion without waiting forever if carrier selection gets stuck on HTTPS.
    let transport: Awaited<typeof startup> | undefined;
    void startup.then(value => { transport = value; }, () => undefined);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(publish).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.initialFastRetryDelayMs);
      expect(dials).toBe(2);
      await vi.waitFor(() => expect(transport?.carrier).toBe('iroh'));
      expect(publish).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMaxMs);
      expect(dials).toBe(2);
    } finally {
      shutdown.abort();
      await startup.then(value => value.release(), () => undefined);
      await runtime.shutdown();
    }
  });

  it.each(['iroh', 'https'] as const)('keeps the process-captured Home origin serving after its upstream listener closes (%s replacement)', async replacement => {
    const servers: Awaited<ReturnType<typeof startHomeListener>>['server'][] = [];
    const fixture = replacement === 'https' ? await createEphemeralTlsServerFixture() : null;
    const originalCAs = getCACertificates('default');
    let cleanup = async () => {};
    let fallback: Awaited<ReturnType<typeof startHomeListener>> | null = null;
    onTestFinished(async () => {
      await cleanup();
      try {
        const listener = fallback?.server;
        if (listener) await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
      } finally {
        if (fixture) {
          setDefaultCACertificates(originalCAs);
          await fixture.cleanup();
        }
      }
    });
    if (fixture) {
      // The HTTPS descriptor must actually declare TLS when its canonical address is HTTPS.
      const [key, cert, ca] = await Promise.all([
        readFile(fixture.privateKeyPath),
        readFile(fixture.leafCertificatePath),
        readFile(fixture.caCertificatePath, 'utf8'),
      ]);
      setDefaultCACertificates([...originalCAs, ca]);
      fallback = await startHomeListener(2, { key, cert });
    }
    let dials = 0;
    const native = {
      createEndpoint: async () => ({ endpointHandle: 'bridge-owner', endpointId: 'b'.repeat(64) }),
      getEndpointStatus: async () => ({ active: true, endpointId: 'b'.repeat(64), relayUrls: ['https://relay.test/'], directAddresses: [] }),
      ensureHomeTunnel: async () => {
        dials += 1;
        if (dials > 1 && fallback) throw new IrohError('unavailable', 'Fixture Iroh connection closed');
        const { server, runtimeOrigin } = await startHomeListener(dials);
        servers.push(server);
        return { tunnelId: String(servers.length - 1), runtimeOrigin, observedPath: 'relay' as const };
      },
      releaseHomeTunnel: async (id: string) => {
        const server = servers[Number(id)];
        if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      },
      shutdownEndpoint: async () => undefined,
    };
    // Native is the OS boundary. Runtime custody, carrier selection, fresh
    // identity probes, publication, and the captured reader remain real.
    const runtime = await createDaemonMachineIrohRuntime({ happyHomeDir: '/unused-native-fixture',
      identity: 'ephemeral', relayConfig: { relayPolicy: 'automatic', relayUrls: ['https://relay.test/'] }, native: native as never });
    if (!runtime.available) throw new Error('Expected fixture endpoint');
    axiosGet.mockResolvedValue({ status: 200 });
    const tunnelProfile = { ...profile,
      homeConnectionDescriptor: { ...profile.homeConnectionDescriptor!, endpoints: [
        { kind: 'iroh' as const, endpointId: 'a'.repeat(64), relayUrls: ['https://relay.test/'] },
        ...(fallback ? [{ kind: 'https' as const, url: fallback.runtimeOrigin }] : []),
      ] } };
    const networkFetch = globalThis.fetch;
    if (fallback) {
      const fallbackOrigin = fallback.runtimeOrigin;
      vi.stubGlobal('fetch', ((...args: Parameters<typeof fetch>) =>
        String(args[0]).startsWith(fallbackOrigin) && servers.length === 0
          ? Promise.resolve(new Response('', { status: 503 })) : networkFetch(...args)) satisfies typeof fetch);
    }
    cleanup = async () => { await runtime.shutdown(); };
    const home = await prepareDaemonHomeIrohTransport({ runtime, token: 'fixture-token', profile: tunnelProfile,
      readProfile: async () => tunnelProfile });
    const retainedOrigin = resolveServerHttpBaseUrl();
    try {
      const readHome = captureServerHttpBaseUrl();
      const initialOrigin = readHome();
      // In-process requester Account consumers retain this origin for later
      // settings requests across verified carrier replacement.
      if (!retainedOrigin) throw new Error('Expected published process route');
      expect(await (await fetchWithConfiguredHomeTransport(`${retainedOrigin}/v1/features`)).json()).toMatchObject({ upstreamAttempt: 1 });
      await expect(home.reacquire()).resolves.toEqual({ status: 'ready' });
      expect(dials).toBe(1);
      expect(readHome()).toBe(initialOrigin);
      await native.releaseHomeTunnel('0');
      const verification = home.verifyAuthenticated('fixture-token');
      await vi.waitFor(() => expect(home.carrier).toBe(replacement === 'iroh' ? 'iroh' : 'standard'));
      await expect(verification).resolves.toEqual({ status: 'ready' });
      expect(dials).toBe(replacement === 'https' ? 1 : 2);
      expect(home.carrier).toBe(replacement === 'iroh' ? 'iroh' : 'standard');
      expect(readHome()).toBe(initialOrigin);
      expect(resolveServerHttpBaseUrl()).toBe(retainedOrigin);
      if (fallback) expect(buildDaemonOwnedSpawnChildEnv().HAPPIER_LOCAL_SERVER_URL).toBe(fallback.runtimeOrigin);
      expect(await (await fetchWithConfiguredHomeTransport(`${retainedOrigin}/v1/features`)).json()).toMatchObject({ upstreamAttempt: 2 });
      expect((await fetchWithConfiguredHomeTransport(`${initialOrigin}/v2/account/settings`)).status).toBe(200);
      await expect(home.verifyAuthenticated('fixture-token')).resolves.toEqual({ status: 'ready' });
      expect(dials).toBe(replacement === 'https' ? 1 : 2);
      const socket = new WebSocket(retainedOrigin, { headers: readHomeCarrierAdmissionHeaders(retainedOrigin) });
      try {
        const [message] = await once(socket, 'message');
        expect(String(message)).toBe('2');
        const closed = once(socket, 'close');
        await home.release();
        await closed;
      } finally {
        socket.terminate();
      }
    } finally {
      await home.release();
    }
    await expect(fetch(`${retainedOrigin}/v1/features`)).rejects.toThrow();
  });

  it.each(['transport_closed', 'future_native_closure', 'probe-timeout', 'health-unavailable', 'features-network-unavailable'] as const)('recovers on the startup wake when both carriers initially fail (%s)', async code => {
    let applicationProbes = 0;
    const fetchMock = vi.fn<typeof fetch>(async url => {
      if (String(url).startsWith('https://ingress.example.test/') && ++applicationProbes === 1) return new Response('', { status: 503 });
      if (String(url).startsWith('http://127.0.0.1:48123/')) {
        if (code === 'probe-timeout') throw new DOMException('timed out', 'AbortError');
        if (code === 'health-unavailable') return new Response('', { status: 503 });
        throw new TypeError('fetch failed');
      }
      return features();
    });
    vi.stubGlobal('fetch', fetchMock);
    axiosGet.mockResolvedValue({ status: 200 });
    const warnings = vi.spyOn(logger, 'warnLocalFile');
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('Unexpected daemon exit'); });
    let dials = 0;
    const ok = (result: unknown) => JSON.stringify({ ok: true, result });
    const endpoint = { endpointHandle: 'startup-endpoint', endpointId: 'b'.repeat(64),
      relayPolicy: 'disabled', relayMode: 'disabled', capProfile: 'machineBulk', relayUrls: [] };
    // The raw native addon is an OS boundary. Its real ABI parser, runtime
    // factory, selection policy, readiness probes and origin publisher run.
    const addon = new Proxy({} as Parameters<typeof createIrohNodeNativeModule>[0], {
      get: (_target, operation) => async () => {
        if (operation === 'createEndpoint') return ok(endpoint);
        if (operation === 'getEndpointStatus') return ok({ ...endpoint, active: true, directAddresses: [] });
        if (operation === 'ensureHomeTunnel') {
          dials += 1;
          if (code !== 'transport_closed' && code !== 'future_native_closure') {
            return ok({ tunnelId: 'startup-tunnel', endpointHandle: endpoint.endpointHandle,
              homeServerIdentityId: 'srv_expected', homeEndpointId: 'a'.repeat(64), carrier: 'iroh',
              runtimeOrigin: 'http://127.0.0.1:48123', observedPath: 'relay', startedAtMs: 1 });
          }
          return JSON.stringify({ ok: false, error: { code, message: 'private-native-closure-detail' } });
        }
        if (operation === 'releaseHomeTunnel') return ok(null);
        if (operation === 'shutdownEndpoint') return ok(null);
        throw new Error(`Unexpected native operation: ${String(operation)}`);
      },
    });
    const runtime = await createDaemonMachineIrohRuntime({ happyHomeDir: '/unused-native-fixture',
      identity: 'ephemeral', relayConfig: { relayPolicy: 'disabled', relayUrls: [] }, native: createIrohNodeNativeModule(addon) });
    if (!runtime.available) throw new Error('Fixture endpoint must initialize');
    try {
      const transport = await prepareSavedHomeTransport({ runtime, token: 'fixture-home-token',
        applicationCarrierEligibility: 'automatic', profile: { ...profile,
          homeConnectionDescriptor: { ...profile.homeConnectionDescriptor!, endpoints: [
            { kind: 'iroh', endpointId: 'a'.repeat(64) }, { kind: 'https', url: 'https://ingress.example.test' },
          ] } } });
      try {
        expect(transport.carrier).toBe('standard');
        expect(resolveServerHttpBaseUrl()).toBe('https://ingress.example.test');
        await expect(transport.verifyAuthenticated('fixture-home-token')).resolves.toEqual({ status: 'ready' });
        expect(axiosGet).toHaveBeenCalledWith('https://ingress.example.test/v1/auth/ping', expect.anything());
        if (code === 'transport_closed' || code === 'future_native_closure') {
          expect(warnings).toHaveBeenCalledWith(expect.any(String), { reason: 'transport_closed_unknown' });
        } else {
          expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('http://127.0.0.1:48123/'))).toHaveLength(1);
        }
        expect(dials).toBe(1);
        expect(exit).not.toHaveBeenCalled();
      } finally { await transport.release(); }
    } finally {
      await runtime.shutdown();
      warnings.mockRestore();
      exit.mockRestore();
    }
  });

  it.each(['automatic', 'standard_only'] as const)('verifies and publishes the same-Home profile API origin under %s', async (applicationCarrierEligibility) => {
    const forwardedProfile: ServerProfile = {
      ...profile,
      serverUrl: 'https://HOME.example.test:443/',
      localServerUrl: ' http://127.0.0.1:50259/ ',
    };
    const apiUrl = resolveServerProfileApiUrl(forwardedProfile);
    const fetchMock = vi.fn<typeof fetch>(async (url) => features(
      url === `${apiUrl}/v1/features` ? 'srv_expected' : 'srv_wrong',
    ));
    vi.stubGlobal('fetch', fetchMock);
    axiosGet.mockResolvedValue({ status: 200 });

    const transport = await prepareSavedHomeTransport({
      runtime: null, profile: forwardedProfile, applicationCarrierEligibility,
    });
    try {
      expect(transport.carrier).toBe('standard');
      expect(resolveServerHttpBaseUrl()).toBe(apiUrl);
      expect(axiosGet).not.toHaveBeenCalled();
      await expect(transport.verifyAuthenticated('fixture-home-token')).resolves.toEqual({ status: 'ready' });
      expect(axiosGet).toHaveBeenCalledWith(`${apiUrl}/v1/auth/ping`, expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer fixture-home-token' }),
      }));
      expect(fetchMock.mock.calls.every(([url]) => url === `${apiUrl}/v1/features`)).toBe(true);
    } finally {
      await transport.release();
    }
  });

  it('reacquires the refreshed same-Home local API origin without changing credential authority', async () => {
    const forwardedProfile: ServerProfile = { ...profile, localServerUrl: 'http://127.0.0.1:50259' };
    let currentProfile = forwardedProfile;
    vi.stubGlobal('fetch', vi.fn(async () => features()));
    axiosGet.mockResolvedValue({ status: 200 });
    const transport = await prepareDaemonHomeIrohTransport({
      runtime: null, profile: forwardedProfile, token: 'fixture-home-token',
      readProfile: async () => currentProfile,
    });
    try {
      expect(resolveServerHttpBaseUrl()).toBe(forwardedProfile.localServerUrl);
      currentProfile = { ...forwardedProfile, localServerUrl: 'http://127.0.0.1:50260' };
      await expect(transport.reacquire()).resolves.toEqual({ status: 'ready' });
      expect(resolveServerHttpBaseUrl()).toBe(currentProfile.localServerUrl);
      expect(axiosGet).toHaveBeenLastCalledWith(`${currentProfile.localServerUrl}/v1/auth/ping`, expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer fixture-home-token' }),
      }));
    } finally {
      await transport.release();
    }
  });

  it('keeps the descriptor endpoint when the local URL belongs to a different Home profile', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) => features(
      url === 'https://ingress.example.test/v1/features' ? 'srv_expected' : 'srv_wrong',
    ));
    vi.stubGlobal('fetch', fetchMock);
    axiosGet.mockResolvedValue({ status: 200 });
    const transport = await prepareDaemonHomeIrohTransport({
      runtime: null, token: 'fixture-home-token',
      profile: { ...profile, serverUrl: 'https://other-home.example.test', localServerUrl: 'http://127.0.0.1:50259' },
    });
    try {
      expect(resolveServerHttpBaseUrl()).toBe('https://ingress.example.test');
      expect(axiosGet).toHaveBeenCalledWith('https://ingress.example.test/v1/auth/ping', expect.anything());
    } finally {
      await transport.release();
    }
  });

  it.each(['timeout', 'connection_refused', '503'] as const)('waits through %s before publishing a verified Home', async (failure) => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        if (failure === '503') return new Response('', { status: 503 });
        throw failure === 'timeout'
          ? new DOMException('timed out', 'AbortError')
          : new TypeError('connection refused');
      })
      .mockImplementation(async () => features());
    vi.stubGlobal('fetch', fetchMock);
    axiosGet.mockResolvedValue({ status: 200 });
    const publish = vi.fn(() => vi.fn());
    const startup = prepareDaemonHomeIrohTransport({ runtime: null, profile, token: 'home-token', publishRuntimeOrigin: publish });
    const settled = vi.fn();
    void startup.then(settled, settled);

    await vi.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(axiosGet).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.initialFastRetryDelayMs);
    const transport = await startup;
    expect(transport.carrier).toBe('standard');
    expect(publish).toHaveBeenCalledWith('https://ingress.example.test', 'https', undefined, profile.id);
    expect(fetchMock.mock.calls.every(([url]) => url === 'https://ingress.example.test/v1/features')).toBe(true);
    await transport.release();
    const verifiedAttempts = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMaxMs);
    expect(fetchMock).toHaveBeenCalledTimes(verifiedAttempts);
  });

  it.each([undefined, 'http://127.0.0.1:50259'])('refuses a mismatched Home before sending the credential or publishing an origin (local URL: %s)', async (localServerUrl) => {
    const fetchMock = vi.fn(async () => features('srv_wrong'));
    vi.stubGlobal('fetch', fetchMock);
    const publish = vi.fn(() => vi.fn());
    await expect(prepareDaemonHomeIrohTransport({ runtime: null, profile: { ...profile, localServerUrl }, token: 'home-token', publishRuntimeOrigin: publish }))
      .rejects.toThrow(/identity/i);
    expect(fetchMock).toHaveBeenCalledWith(`${localServerUrl ?? 'https://ingress.example.test'}/v1/features`, expect.anything());
    expect(axiosGet).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it.each([2_000, 5_000, 9_000])(
    'settles startup with the accepted sign-in after two Home reads at %i ms each',
    async delayMs => {
      vi.useFakeTimers();
      const exactProfile = { ...profile, homeConnectionDescriptorAuthority: 'exact' as const };
      const answer = async <T>(value: T): Promise<T> => {
        await new Promise<void>(resolve => setTimeout(resolve, delayMs));
        return value;
      };
      vi.stubGlobal('fetch', vi.fn(async () => await answer(features())));
      axiosGet.mockImplementation(async () => await answer({ status: 200 }));

      const started = Date.now();
      const preparation = prepareDaemonHomeIrohTransport({
        runtime: null, profile: exactProfile, token: 'home-token',
        readProfile: async () => exactProfile, publishRuntimeOrigin: () => () => undefined,
      });
      await vi.advanceTimersByTimeAsync(delayMs * 2);
      const transport = await preparation;
      try {
        let startupElapsedMs: number | undefined;
        const startup = transport.verifyAuthenticated('home-token', { reuseStartupVerification: true })
          .then(result => {
            startupElapsedMs = Date.now() - started;
            return result;
          });
        await vi.advanceTimersByTimeAsync(delayMs * 2);
        await expect(startup).resolves.toEqual({ status: 'ready' });
        expect(startupElapsedMs).toBe(delayMs * 2);

        let renewedElapsedMs: number | undefined;
        const beforeRenewedVerification = Date.now();
        const renewed = transport.verifyAuthenticated('renewed-token', { reuseStartupVerification: true })
          .then(result => {
            renewedElapsedMs = Date.now() - beforeRenewedVerification;
            return result;
          });
        await vi.advanceTimersByTimeAsync(delayMs * 2);
        await expect(renewed).resolves.toEqual({ status: 'ready' });
        expect(renewedElapsedMs).toBe(delayMs * 2);
        expect(axiosGet.mock.lastCall?.[1].headers.Authorization).toBe('Bearer renewed-token');
      } finally {
        await transport.release();
      }
    },
  );

  it('retries transient authenticated verification after preparing a pre-auth transport', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => features()));
    const transport = await prepareDaemonHomeIrohTransport({ runtime: null, profile, publishRuntimeOrigin: () => () => undefined });
    let observeAuthenticatedAttempt: () => void = () => undefined;
    const authenticatedAttempt = new Promise<void>(resolve => { observeAuthenticatedAttempt = resolve; });
    let acceptingAuthentication = false;
    axiosGet.mockImplementation(async () => {
      if (acceptingAuthentication) return { status: 200 };
      observeAuthenticatedAttempt();
      throw new Error('timeout');
    });
    const verification = transport.verifyAuthenticated('fresh-token');
    const settled = vi.fn();
    void verification.then(settled, settled);
    await authenticatedAttempt;
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    acceptingAuthentication = true;
    await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.initialFastRetryDelayMs);
    await expect(verification).resolves.toEqual({ status: 'ready' });
    await transport.release();
    const authenticatedAttempts = axiosGet.mock.calls.length;
    await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMaxMs);
    expect(axiosGet).toHaveBeenCalledTimes(authenticatedAttempts);
  });

  it('refuses rejected Account authentication without publishing the Home origin', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => features()));
    axiosGet.mockResolvedValue({ status: 403, data: { error: 'account-disabled' } });
    const publish = vi.fn(() => vi.fn());
    await expect(prepareDaemonHomeIrohTransport({ runtime: null, profile, token: 'home-token', publishRuntimeOrigin: publish }))
      .rejects.toThrow(/403/);
    expect(publish).not.toHaveBeenCalled();
  });

  it('refuses an expired Home TLS certificate before authenticating or publishing the origin', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed', {
      cause: Object.assign(new Error('untrusted certificate'), { code: 'CERT_HAS_EXPIRED' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const publish = vi.fn(() => vi.fn());

    await expect(prepareDaemonHomeIrohTransport({ runtime: null, profile, token: 'home-token', publishRuntimeOrigin: publish }))
      .rejects.toMatchObject({
        code: 'home_tls_failed',
        probe: { status: 'server_unreachable', failure: { retryable: false } },
      });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it('cancels an in-flight identity request on shutdown without publishing its late success', async () => {
    vi.useFakeTimers();
    let respond: (response: Response) => void = () => undefined;
    const requestSignals: NonNullable<NonNullable<Parameters<typeof fetch>[1]>['signal']>[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => await new Promise<Response>((resolve) => {
      if (init?.signal) requestSignals.push(init.signal);
      respond = resolve;
    })));
    const shutdown = new AbortController();
    const publish = vi.fn(() => vi.fn());
    const startup = prepareDaemonHomeIrohTransport({ runtime: null, profile, token: 'home-token', signal: shutdown.signal, publishRuntimeOrigin: publish });
    const rejected = expect(startup).rejects.toThrow(/released/);
    await vi.advanceTimersByTimeAsync(0);
    shutdown.abort();
    await rejected;
    // This network boundary deliberately ignores abort and supplies a late reply.
    // Neither that reply nor a stopped supervisor may publish the runtime origin.
    expect(requestSignals[0]?.aborted).toBe(true);
    respond(features());
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).not.toHaveBeenCalled();
    expect(axiosGet).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMaxMs);
    expect(publish).not.toHaveBeenCalled();
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it('settles pending authenticated verification and stops backoff when the transport is released', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => features()));
    const unpublish = vi.fn();
    const transport = await prepareDaemonHomeIrohTransport({ runtime: null, profile, publishRuntimeOrigin: () => unpublish });
    axiosGet.mockRejectedValue(new Error('connection refused'));
    const verification = transport.verifyAuthenticated('fresh-token');
    await vi.advanceTimersByTimeAsync(0);
    await transport.release();
    await expect(verification).resolves.toMatchObject({ status: 'server_unreachable' });
    expect(unpublish).toHaveBeenCalledOnce();
    const authenticatedAttempts = axiosGet.mock.calls.length;
    await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMaxMs);
    expect(axiosGet).toHaveBeenCalledTimes(authenticatedAttempts);
  });
});
