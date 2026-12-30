import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { ManagedConnectionState, ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { Server as SocketServer } from 'socket.io';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { validateStoredAuthTokenAgainstActiveServer } from '@/auth/validateStoredAuthTokenAgainstActiveServer';
import { configuration, reloadConfiguration } from '@/configuration';
import { readPublishedDaemonHomeRoute, readSavedHttpHomeWait } from '@/daemon/homeRouteStatus';
import { prepareDaemonHomeIrohTransport, resolveCurrentDaemonHomeProfile } from '@/daemon/peer/iroh/daemonHomeIrohTransport';
import { clearCredentials, readStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { adoptServerProfileHomeConnectionDescriptor, getServerProfile, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { logger } from '@/ui/logger';
import { ApiMachineClient } from './apiMachine';
import axios from './client/credentialAxios';
import { createLoopbackReadinessProbe } from './connection/createLoopbackReadinessProbe';

// Real HTTP and socket servers take turns on one plain http address, as machines on a LAN or VPN do.
const PROFILE_ID = 'plain-home';
const RIGHT = 'srv_right';
const WRONG = 'srv_wrong';
const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
const cleanups: Array<() => Promise<unknown>> = [];

type Answers = Readonly<{ identity: string; accepts: string; canonicalServerUrl?: string; limitedUntil?: number } | { device: 'not-found' | 'forbidden-page' | 'redirect' | 'html' | 'no-identity' }>;

async function listen(port: number, answers: Answers, tokens: readonly string[]) {
  const paths: string[] = [];
  let credentials = 0;
  const record = (value: unknown) => {
    const text = JSON.stringify(value);
    if (tokens.some(token => text.includes(token))) credentials += 1;
  };
  const accepted = (request: IncomingMessage) => 'accepts' in answers
    && request.headers.authorization === `Bearer ${answers.accepts}`;
  const http = createServer((request, response) => {
    const path = request.url?.split('?')[0];
    if ('device' in answers) {
      if (answers.device === 'redirect') response.writeHead(302, { location: 'http://127.0.0.1:1/login' }).end();
      else if (answers.device === 'html') response.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>');
      else if (answers.device === 'no-identity') {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: {} } }));
      } else if (answers.device === 'forbidden-page') response.writeHead(403, { 'content-type': 'text/html' }).end('<html>Please sign in</html>');
      else response.writeHead(404).end();
      return;
    }
    response.setHeader('content-type', 'application/json');
    if (path !== '/v1/features' && !accepted(request)) response.writeHead(401).end('{"error":"invalid_token"}');
    else if (path?.startsWith('/v1/features')) {
      const waitMs = (answers.limitedUntil ?? 0) - Date.now();
      if (waitMs > 0) {
        response.writeHead(429, { 'retry-after': String(Math.ceil(waitMs / 1000)) }).end('{}');
        return;
      }
      response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: answers.identity } },
        ...(answers.canonicalServerUrl ? { homeConnectionDescriptor: { v: 1, homeServerIdentityId: answers.identity,
          canonicalServerUrl: answers.canonicalServerUrl, revision: 1,
          endpoints: [{ kind: 'https', url: answers.canonicalServerUrl }] } } : {}) }));
    } else if (path === '/v1/auth/ping') response.end('{}');
    else response.writeHead(404).end('{}');
  });
  const io = 'device' in answers ? null : new SocketServer(http, { path: '/v1/updates' });
  io?.use((socket, next) => {
    record([socket.handshake.auth, socket.handshake.query, socket.handshake.headers]);
    next(answers && 'accepts' in answers && JSON.stringify(socket.handshake.auth).includes(answers.accepts)
      ? undefined : new Error('unauthorized'));
  });
  io?.on('connection', socket => socket.onAny((_event, ...args: unknown[]) => {
    const acknowledge = args.at(-1);
    if (typeof acknowledge === 'function') acknowledge({ v: 1, result: 'success', version: 1, revision: 1 });
  }));
  const observe = (request: IncomingMessage) => {
    paths.push(request.url?.split('?')[0] ?? '');
    record([request.url, request.headers]);
  };
  http.prependListener('request', observe);
  http.prependListener('upgrade', observe);
  http.prependListener('request', request => {
    if (request.url?.startsWith('/v1/updates')) return;
    let body = '';
    request.on('data', chunk => { body += String(chunk); }).on('end', () => record(body));
  });
  await new Promise<void>(resolve => http.listen(port, '127.0.0.1', resolve));
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    io?.disconnectSockets(true);
    await new Promise<void>(resolve => { http.close(() => resolve()); http.closeAllConnections(); });
  };
  cleanups.push(stop);
  return { port: (http.address() as AddressInfo).port, paths, stop, credentials: () => credentials };
}

function madeUpToken(): string {
  return [{ alg: 'none' }, { sub: 'made-up-account', session: 'made-up' }].map(part => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.') + `.${randomUUID()}`;
}

async function savedIdentity(homeDir: string): Promise<unknown> {
  const raw = await readFile(join(homeDir, 'server-profile-observations.json'), 'utf8').catch(() => '{}');
  return JSON.parse(raw)[PROFILE_ID]?.homeServerIdentityId;
}

async function useHome(homeDir: string, port: number, token: string) {
  const serverUrl = `http://127.0.0.1:${port}`;
  env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
    HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
  reloadConfiguration();
  await setServerProfileEndpointsById({ id: PROFILE_ID, serverUrl, webappUrl: serverUrl, use: true });
  reloadConfiguration();
  expect(configuration.activeServerId).toBe(PROFILE_ID);
  await writeStoredCredentialsForServerId(PROFILE_ID, { token, encryption: null });
  return serverUrl;
}

async function startTransport(token: string, observeUnavailable?: (readiness: ReadinessProbeResult) => void) {
  const cancellation = new AbortController();
  cleanups.push(async () => cancellation.abort());
  const transport = await prepareDaemonHomeIrohTransport({ runtime: null, token, signal: cancellation.signal,
    profile: await resolveCurrentDaemonHomeProfile(), observeUnavailable });
  cleanups.push(() => transport.release());
  return transport;
}

/** The first request after a server swap can meet the closed keep-alive socket, which is an outage and not an answer. */
async function askUntilAnswered(probe: () => Promise<ReadinessProbeResult>): Promise<void> {
  await vi.waitFor(async () => expect(await probe()).toMatchObject(mismatch), { timeout: 10_000 });
}

const mismatch = { status: 'server_unreachable', failure: { code: 'home_identity_mismatch', retryable: true } };

beforeEach(() => { vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', 'false'); });
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
  env.restore();
  reloadConfiguration();
});

it('sends nothing to another Home that took the address, then reconnects when the saved Home is back', async () => {
  await withTempDir('happier-saved-http-home-', async homeDir => {
    const token = madeUpToken();
    const first = await listen(0, { identity: RIGHT, accepts: token }, [token]);
    const serverUrl = await useHome(homeDir, first.port, token);
    const settings = await readFile(join(homeDir, 'settings.json'), 'utf8');
    const transport = await startTransport(token);
    await expect(transport.verifyAuthenticated(token)).resolves.toEqual({ status: 'ready' });

    const client = new ApiMachineClient(token, { id: 'machine-1', encryptionMode: 'plain', metadata: null,
      metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, { runtimeId: 'runtime', cliVersion: '0.0.0-test',
      publicReleaseChannel: 'dev', startupSource: 'manual', serviceManaged: false });
    cleanups.push(() => client.shutdown());
    let state: ManagedConnectionState | undefined;
    client.onConnectionStateChange(next => { state = next; });
    client.connect({ prepareServerTransportForReconnect: () => transport.reacquire() });
    await vi.waitFor(() => expect(state?.phase).toBe('online'), { timeout: 10_000 });
    expect(first.credentials()).toBeGreaterThan(0);

    await first.stop();
    const wrong = await listen(first.port, { identity: WRONG, accepts: 'another-account' }, [token]);
    await vi.waitFor(() => expect(wrong.paths.length).toBeGreaterThan(1), { timeout: 20_000 });
    // The other connection probes share this address: Session, registration and stored sign-in validation.
    const session = await createLoopbackReadinessProbe({ serverUrl, token })();
    const validation = await validateStoredAuthTokenAgainstActiveServer(token);
    expect(wrong.credentials()).toBe(0);
    expect(new Set(wrong.paths)).toEqual(new Set(['/v1/features']));
    expect(state).toMatchObject({ phase: 'offline', failure: mismatch.failure });
    expect(session).toMatchObject(mismatch);
    expect(validation).toEqual({ state: 'unknown', httpStatus: null, reasonCode: 'identity_mismatch' });
    expect(await savedIdentity(homeDir)).toBe(RIGHT);
    expect((await readStoredCredentialsForServerId(PROFILE_ID))?.token === token).toBe(true);
    expect(await readFile(join(homeDir, 'settings.json'), 'utf8')).toBe(settings);

    await wrong.stop();
    const back = await listen(first.port, { identity: RIGHT, accepts: token }, [token]);
    await vi.waitFor(() => expect(state?.phase).toBe('online'), { timeout: 30_000 });
    expect(back.credentials()).toBeGreaterThan(0);
  });
}, 90_000);

// Nothing is saved about this address, as for an https Home: no hold names the Home that should answer.
it.each(['forbidden-page', 'not-found', 'html'] as const)('goes on after a proxy answered with a page for a while (%s)', async device => {
  await withTempDir('happier-proxy-page-', async homeDir => {
    const token = madeUpToken();
    const first = await listen(0, { identity: RIGHT, accepts: token }, [token]);
    await useHome(homeDir, first.port, token);
    const client = new ApiMachineClient(token, { id: 'machine-1', encryptionMode: 'plain', metadata: null,
      metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, { runtimeId: 'runtime', cliVersion: '0.0.0-test',
      publicReleaseChannel: 'dev', startupSource: 'manual', serviceManaged: false });
    cleanups.push(() => client.shutdown());
    let state: ManagedConnectionState | undefined;
    client.onConnectionStateChange(next => { state = next; });
    client.connect();
    await vi.waitFor(() => expect(state?.phase).toBe('online'), { timeout: 10_000 });

    await first.stop();
    const proxy = await listen(first.port, { device }, [token]);
    await vi.waitFor(() => expect(proxy.paths.length).toBeGreaterThan(1), { timeout: 20_000 });
    expect(state?.phase).toBe('offline');

    await proxy.stop();
    await listen(first.port, { identity: RIGHT, accepts: token }, [token]);
    await vi.waitFor(() => expect(state?.phase).toBe('online'), { timeout: 30_000 });
  });
}, 90_000);

it('is back when the wait a busy Home named is over, after asking it once however many requests are signed meanwhile', async () => {
  await withTempDir('happier-saved-http-home-limited-', async homeDir => {
    const token = madeUpToken();
    const first = await listen(0, { identity: RIGHT, accepts: token }, [token]);
    const serverUrl = await useHome(homeDir, first.port, token);
    const transport = await startTransport(token);
    await expect(transport.verifyAuthenticated(token)).resolves.toEqual({ status: 'ready' });
    const client = new ApiMachineClient(token, { id: 'machine-1', encryptionMode: 'plain', metadata: null,
      metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, { runtimeId: 'runtime', cliVersion: '0.0.0-test',
      publicReleaseChannel: 'dev', startupSource: 'manual', serviceManaged: false });
    cleanups.push(() => client.shutdown());
    let state: ManagedConnectionState | undefined;
    client.onConnectionStateChange(next => { state = next; });
    client.connect({ prepareServerTransportForReconnect: () => transport.reacquire() });
    await vi.waitFor(() => expect(state?.phase).toBe('online'), { timeout: 10_000 });

    const log = vi.spyOn(logger, 'infoFile');
    cleanups.push(async () => log.mockRestore());
    await first.stop();
    // Far enough from the steps of the retry ladder (0.25, 2, 4 and 8 s) to tell the two apart.
    const limitedUntil = Date.now() + 8_000;
    const busy = await listen(first.port, { identity: RIGHT, accepts: token, limitedUntil }, [token]);
    await vi.waitFor(() => expect(state?.lastErrorMessage).toBe('Home identity probe returned 429'), { timeout: 5_000 });
    for (let request = 0; request < 10; request += 1) {
      await expect(axios.get(`${serverUrl}/v1/anything`, { headers: { Authorization: `Bearer ${token}` } })).rejects.toThrow('429');
    }
    expect(busy.paths).toEqual(['/v1/features']);
    expect(log).toHaveBeenCalledWith('[API MACHINE] Home connection state', expect.objectContaining({
      phase: 'offline', nextRetryAt: expect.any(Number), lastErrorMessage: 'Home identity probe returned 429' }));

    await vi.waitFor(() => expect(state?.phase).toBe('online'), { timeout: 30_000 });
    expect(Date.now() - limitedUntil).toBeLessThan(2_000);
  });
}, 60_000);

it.each([
  ['another Home', { identity: WRONG, accepts: 'another-account' }],
  ['a Home that gives no identity', { device: 'no-identity' }],
  ['a device without the features route', { device: 'not-found' }],
  ['a device answering with a page', { device: 'html' }],
] as const)('keeps the daemon and Sessions of a Home with a connection record waiting while %s answers, and ends only when that Home refuses the sign-in', async (_name, answers) => {
  await withTempDir('happier-saved-http-home-record-', async homeDir => {
    const token = madeUpToken();
    const placeholder = await listen(0, { device: 'not-found' }, []);
    const canonicalServerUrl = `http://127.0.0.1:${placeholder.port}`;
    await placeholder.stop();
    const home = { identity: RIGHT, accepts: token, canonicalServerUrl };
    const first = await listen(placeholder.port, home, [token]);
    const serverUrl = await useHome(homeDir, first.port, token);
    await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: PROFILE_ID, observation: 'exact', descriptor: {
      v: 1, homeServerIdentityId: RIGHT, canonicalServerUrl, revision: 1, endpoints: [{ kind: 'https', url: canonicalServerUrl }] } });
    const transport = await startTransport(token);
    await expect(transport.verifyAuthenticated(token)).resolves.toEqual({ status: 'ready' });

    const client = new ApiMachineClient(token, { id: 'machine-1', encryptionMode: 'plain', metadata: null,
      metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, { runtimeId: 'runtime', cliVersion: '0.0.0-test',
      publicReleaseChannel: 'dev', startupSource: 'manual', serviceManaged: false });
    cleanups.push(() => client.shutdown());
    let state: ManagedConnectionState | undefined;
    client.onConnectionStateChange(next => { state = next; });
    // The daemon ends itself here.
    const onAuthFailed = vi.fn();
    client.connect({ onAuthFailed, prepareServerTransportForReconnect: () => transport.reacquire() });
    await vi.waitFor(() => expect(state?.phase).toBe('online'), { timeout: 10_000 });

    await first.stop();
    const other = await listen(first.port, answers, [token]);
    // Asked more than once: the daemon is still trying.
    await vi.waitFor(() => {
      expect(onAuthFailed).not.toHaveBeenCalled();
      expect(other.paths.length).toBeGreaterThan(1);
    }, { timeout: 20_000 });
    // A running Session asks through this probe; a refusal it may not retry would end its connection for good.
    const session = await createLoopbackReadinessProbe({ serverUrl, token })();
    expect(session.status).toBe('server_unreachable');
    expect(session).not.toMatchObject({ failure: { retryable: false } });
    expect(other.credentials()).toBe(0);
    expect(new Set(other.paths)).toEqual(new Set(['/v1/features']));

    await other.stop();
    const back = await listen(first.port, home, [token]);
    await vi.waitFor(() => expect(state?.phase).toBe('online'), { timeout: 30_000 });
    expect(back.credentials()).toBeGreaterThan(0);

    await back.stop();
    await listen(first.port, { ...home, accepts: 'another-account' }, [token]);
    await vi.waitFor(() => expect(onAuthFailed).toHaveBeenCalledOnce(), { timeout: 40_000 });
    expect(state?.phase).toBe('auth_failed');
  });
}, 120_000);

it.each([
  ['another Home', { identity: WRONG, accepts: 'another-account' }, 'home_identity_mismatch'],
  ['a device without the features route', { device: 'not-found' }, 'home_unreachable'],
  ['a redirecting device', { device: 'redirect' }, 'home_unreachable'],
  ['a device answering with a page', { device: 'html' }, 'home_unreachable'],
  ['a Home that gives no identity', { device: 'no-identity' }, 'home_unreachable'],
  ['nothing', null, 'home_unreachable'],
] as const)('starts without holding local control while %s answers, says why, and connects when the saved Home is back', async (_name, answers, waitingReason) => {
  await withTempDir('happier-saved-http-home-start-', async homeDir => {
    const token = madeUpToken();
    const first = await listen(0, { identity: RIGHT, accepts: token }, [token]);
    await useHome(homeDir, first.port, token);
    await (await startTransport(token)).release();
    expect(await savedIdentity(homeDir)).toBe(RIGHT);
    await first.stop();

    const wrong = answers && await listen(first.port, answers, [token]);
    const refusals: ReadinessProbeResult[] = [];
    const transport = await startTransport(token, readiness => refusals.push(readiness));
    const refusal = await transport.verifyAuthenticated(token);
    if (wrong) {
      expect(wrong.credentials()).toBe(0);
      expect(new Set(wrong.paths)).toEqual(new Set(['/v1/features']));
    }
    expect(refusals).toHaveLength(1);
    if (refusal.status === 'ready') throw new Error('Expected a refusal');
    expect(refusal.status === 'server_unreachable' && refusal.failure?.retryable === false).toBe(false);
    const route = readSavedHttpHomeWait(refusal);
    expect(readPublishedDaemonHomeRoute(route)).toEqual({ carrier: null, waitingReason });

    await wrong?.stop();
    await listen(first.port, { identity: RIGHT, accepts: token }, [token]);
    await vi.waitFor(async () => expect(await transport.reacquire()).toEqual({ status: 'ready' }), { timeout: 10_000 });
    expect(await savedIdentity(homeDir)).toBe(RIGHT);
  });
}, 60_000);

it('teaches an older install its Home only after that Home accepts the sign-in, and never replaces it from a public answer', async () => {
  await withTempDir('happier-saved-http-home-older-', async homeDir => {
    const token = madeUpToken();
    const refusing = await listen(0, { identity: WRONG, accepts: 'another-account' }, [token]);
    const serverUrl = `http://127.0.0.1:${refusing.port}`;
    // 0.2 persistence.ts Settings.servers: no descriptor, no identity, no observation file.
    await writeFile(join(homeDir, 'settings.json'), JSON.stringify({ schemaVersion: 6, onboardingCompleted: true,
      activeServerId: PROFILE_ID, servers: { [PROFILE_ID]: { id: PROFILE_ID, name: 'Older', serverUrl, webappUrl: serverUrl,
        createdAt: 1, updatedAt: 1, lastUsedAt: 1 } } }));
    env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    await writeStoredCredentialsForServerId(PROFILE_ID, { token, encryption: null });

    await expect(startTransport(token)).rejects.toMatchObject({ code: 'invalid_token', response: { status: 401 } });
    expect(await savedIdentity(homeDir)).toBeUndefined();
    await refusing.stop();

    const right = await listen(refusing.port, { identity: RIGHT, accepts: token }, [token]);
    await (await startTransport(token)).release();
    expect(await savedIdentity(homeDir)).toBe(RIGHT);
    await right.stop();

    const wrong = await listen(refusing.port, { identity: WRONG, accepts: token }, [token]);
    await askUntilAnswered(createLoopbackReadinessProbe({ serverUrl, token }));
    expect(wrong.credentials()).toBe(0);
    expect(await savedIdentity(homeDir)).toBe(RIGHT);
  });
}, 60_000);

it('protects a second saved http address whose Home keeps its descriptor on the first saved record', async () => {
  await withTempDir('happier-saved-http-home-second-', async homeDir => {
    const token = madeUpToken();
    // Loopback names stand in for two addresses of one Home; only the first record can own the descriptor.
    const canonicalServerUrl = 'http://first-address.localhost:1';
    const home = { identity: RIGHT, accepts: token, canonicalServerUrl };
    const second = await listen(0, home, [token]);
    const serverUrl = await useHome(homeDir, second.port, token);
    await setServerProfileEndpointsById({ id: 'first-address', serverUrl: canonicalServerUrl, webappUrl: canonicalServerUrl });
    await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: 'first-address', observation: 'exact', descriptor: {
      v: 1, homeServerIdentityId: RIGHT, canonicalServerUrl, revision: 1, endpoints: [{ kind: 'https', url: canonicalServerUrl }] } });
    await (await startTransport(token)).release();
    expect((await getServerProfile(PROFILE_ID)).homeConnectionDescriptor).toBeUndefined();
    expect((await getServerProfile('first-address')).homeConnectionDescriptor?.homeServerIdentityId).toBe(RIGHT);
    await second.stop();

    const wrong = await listen(second.port, { identity: WRONG, accepts: 'another-account' }, [token]);
    await askUntilAnswered(createLoopbackReadinessProbe({ serverUrl, token }));
    expect(wrong.credentials()).toBe(0);
    expect(new Set(wrong.paths)).toEqual(new Set(['/v1/features']));
    expect(await savedIdentity(homeDir)).toBe(RIGHT);
  });
}, 60_000);

it('keeps comparing with the Home a running process started with after another process signs out', async () => {
  await withTempDir('happier-saved-http-home-held-', async homeDir => {
    const token = madeUpToken();
    const right = await listen(0, { identity: RIGHT, accepts: token }, [token]);
    const serverUrl = await useHome(homeDir, right.port, token);
    await (await startTransport(token)).release();
    const probe = createLoopbackReadinessProbe({ serverUrl, token });
    await expect(probe()).resolves.toEqual({ status: 'ready' });
    await right.stop();

    // What `auth logout` in another process leaves on disk; this process still holds the sign-in.
    const path = join(homeDir, 'server-profile-observations.json');
    const observations = JSON.parse(await readFile(path, 'utf8'));
    delete observations[PROFILE_ID].homeServerIdentityId;
    await writeFile(path, JSON.stringify(observations));
    await rm(join(homeDir, 'servers', PROFILE_ID, 'access.key'));

    const wrong = await listen(right.port, { identity: WRONG, accepts: 'another-account' }, [token]);
    await vi.waitFor(async () => { await probe(); expect(wrong.paths.length).toBeGreaterThan(0); }, { timeout: 10_000 });
    expect(wrong.credentials()).toBe(0);
    await askUntilAnswered(probe);
    expect(new Set(wrong.paths)).toEqual(new Set(['/v1/features']));
  });
}, 60_000);

it('accepts a reinstalled Home once the person signs in again', async () => {
  await withTempDir('happier-saved-http-home-reinstalled-', async homeDir => {
    const oldToken = madeUpToken();
    const newToken = madeUpToken();
    const first = await listen(0, { identity: RIGHT, accepts: oldToken }, [oldToken]);
    const serverUrl = await useHome(homeDir, first.port, oldToken);
    await (await startTransport(oldToken)).release();
    await first.stop();

    const reinstalled = await listen(first.port, { identity: 'srv_reinstalled', accepts: newToken }, [oldToken]);
    await askUntilAnswered(createLoopbackReadinessProbe({ serverUrl, token: oldToken }));
    // `auth login --force` forgets the old sign-in through this owner before it stores the new one.
    await clearCredentials();
    await writeStoredCredentialsForServerId(PROFILE_ID, { token: newToken, encryption: null });
    await expect((await startTransport(newToken)).verifyAuthenticated(newToken)).resolves.toEqual({ status: 'ready' });
    expect(await savedIdentity(homeDir)).toBe('srv_reinstalled');
    expect(reinstalled.credentials()).toBe(0);
  });
}, 60_000);
