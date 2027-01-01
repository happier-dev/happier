import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import axios from 'axios';
import { Server as SocketServer } from 'socket.io';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

// Real HTTP and socket servers; each case loads a fresh process-lifetime answer.
const SAVED = 'srv_saved';
const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL',
  'HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS', 'HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy']);
const stops: Array<() => Promise<void>> = [];
beforeEach(() => {
  vi.resetModules();
  // Axios itself stays loaded and would keep sending through the connections of the first case.
  axios.interceptors.request.clear();
});
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  env.restore();
  reloadConfiguration();
});

async function listen(identity: string, secrets: readonly string[], port = 0, refusesSockets = false, mount = '') {
  const paths: string[] = [];
  let credentials = 0;
  const record = (value: unknown) => {
    const text = JSON.stringify(value);
    if (secrets.some(secret => text.includes(secret))) credentials += 1;
  };
  const http = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url?.startsWith(`${mount}/v1/features`)) response.end(JSON.stringify({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: identity } } }));
    else response.writeHead(404).end('{}');
  });
  const io = new SocketServer(http, { path: `${mount}/v1/updates` });
  io.use((socket, next) => { record([socket.handshake.auth, socket.handshake.query, socket.handshake.headers]); next(refusesSockets ? new Error('restarting') : undefined); });
  const observe = (request: IncomingMessage) => {
    paths.push(request.url?.split('?')[0] ?? '');
    record([request.url, request.headers]);
    if (request.url?.startsWith(`${mount}/v1/updates`)) return;
    let body = '';
    request.on('data', chunk => { body += String(chunk); }).on('end', () => record(body));
  };
  http.prependListener('request', observe);
  http.prependListener('upgrade', observe);
  const connections = new Set<Socket>();
  http.on('connection', socket => { connections.add(socket); socket.on('close', () => connections.delete(socket)); });
  await new Promise<void>(resolve => http.listen(port, '127.0.0.1', resolve));
  const address = (http.address() as AddressInfo).port;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await new Promise<void>(resolve => { http.close(() => resolve()); for (const socket of connections) socket.destroy(); });
    // This process also has to hear that its connections closed.
    await new Promise(resolve => setTimeout(resolve, 50));
  };
  stops.push(stop);
  return { serverUrl: `http://127.0.0.1:${address}${mount}`, port: address, paths, stop, credentials: () => credentials,
    connections: () => connections.size, retireIdleAfter: (ms: number) => { http.keepAliveTimeout = ms; } };
}

async function saveHome(homeDir: string, serverUrl: string, options: Readonly<{ active?: false; localServerUrl?: string }> = {}) {
  const active = options.active !== false;
  env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
    HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
  const { reloadConfiguration: reload } = await import('@/configuration');
  reload();
  const { setServerProfileEndpointsById } = await import('@/server/serverProfiles');
  const persistence = await import('@/persistence');
  await setServerProfileEndpointsById({ id: 'plain-home', serverUrl, webappUrl: serverUrl, use: active,
    ...(options.localServerUrl ? { localServerUrl: options.localServerUrl } : {}) });
  if (!active) await setServerProfileEndpointsById({ id: 'other', serverUrl: 'https://other.example.test', webappUrl: 'https://other.example.test', use: true });
  reload();
  await persistence.saveHttpHomeIdentityId({ serverId: 'plain-home', serverUrl, homeServerIdentityId: SAVED });
  // An expiring session makes the real renewal owner send its renewal credential.
  const token = [{ alg: 'none' }, { sub: 'made-up', sid: 'sign-in', session: 'made-up', exp: Math.floor(Date.now() / 1000) + 30 }]
    .map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + `.${randomUUID()}`;
  const refreshCredential = randomUUID();
  await persistence.writeStoredCredentialsForServerId('plain-home', { token, refreshCredential, encryption: null });
  return { token, refreshCredential };
}

type Sender = (input: Readonly<{ serverUrl: string; token: string }>) => Promise<unknown>;
/** Commands first, then what daemon startup and a Session started through local control send to the Home. */
const senders: ReadonlyArray<readonly [string, Sender]> = [
  ['auth logout', async ({ token }) => (await import('@/api/accountSignInLogout')).confirmAccountSignInLogout(token)],
  ['stored sign-in validation', async ({ token }) => (await import('@/auth/validateStoredAuthTokenAgainstActiveServer')).validateStoredAuthTokenAgainstActiveServer(token)],
  ['a one-off socket', async ({ token }) => {
    const { socket, transport } = (await import('@/api/session/sockets')).createUserScopedSocketConnection({ token, connectTimeoutMs: 5_000 });
    try { await transport.connect(); } finally { socket.disconnect(); await transport.destroy(); }
  }],
  ['startup: credential renewal', async () => (await import('@/auth/refreshStoredCredentials')).renewStoredCredentialsForActiveHome()],
  ['startup: approval recovery', async ({ token }) => (await import('@/session/actions/approvals/artifactStore'))
    .createCliApprovalsArtifactStore({ credentials: { token, encryption: null } }).approvalsRecoverExecuting({ machineId: 'machine-1' })],
  ['startup: Project rows', async ({ token }) => (await import('@/workspaces/projectAccountRows')).readProjectAccountRows({
    credentials: { token, encryption: null }, publication: 'installed', serverId: 'plain-home', signal: AbortSignal.timeout(10_000) })],
  ['startup: features store', async ({ serverUrl, token }) => (await import('@/features/serverFeaturesClient')).fetchServerFeaturesSnapshot({ serverUrl, token })],
  ['Account deletion', async ({ serverUrl, token }) => {
    const { createCliAccountLifecycleAction } = await import('@/session/actions/cliActionDeps/accountLifecycle');
    const credentials = await (await import('@/persistence')).readStoredCredentialsForServerId('plain-home');
    if (credentials?.token !== token) throw new Error('Expected the saved sign-in');
    return await createCliAccountLifecycleAction({ credentials, serverId: 'plain-home', serverHttpBaseUrl: () => serverUrl,
      retireLocalSignIn: async () => undefined })({ actionId: 'account.delete',
      input: { accountId: 'made-up', serverId: 'plain-home' }, context: { surface: 'cli', authority: 'present_user' } } as never);
  }],
  ['the backup vault', async ({ serverUrl, token }) => (await import('@/deployments/backups/vaultAccess')).readBackupVaultAccessForHost({
    accountId: 'cmxyys3ne0000nvmbhewwbxpi', token, serverHttpBaseUrl: serverUrl, requestedBytes: 1 })],
  ['the Artifact list', async ({ token }) => (await import('@/api/artifacts/accountArtifactStore'))
    .createCredentialedAccountArtifactStore({ token, encryption: null }).list({ limit: 1 })],
  ['pet import', async ({ serverUrl }) => (await import('@/pets/storage/createAccountPetClient')).createAccountPetViaActiveServer({} as never, { serverUrl })],
  ['the pending-input check', async ({ serverUrl, token }) => (await import('@/api/clientCompatibility/sessionSyncPendingInputServerContract'))
    .createSessionSyncPendingInputServerContractController({ serverUrl, token })
    .resolve({ sessionConnectionEpoch: 1, socket: { connected: true } as never, machineId: 'machine-1' })],
  ['local control: Session creation', async ({ token }) => (await (await import('@/api/api')).ApiClient.create({ token, encryption: null }))
    .getOrCreateSession({ tag: 'made-up', metadata: { path: '/tmp', host: 'host' } as never, state: null })],
];

it.each(senders)('sends nothing signed to another Home for %s', async (_name, send) => {
  await withTempDir('happier-saved-http-home-gate-', async homeDir => {
    const secrets: string[] = [];
    const wrong = await listen('srv_wrong', secrets);
    const { token, refreshCredential } = await saveHome(homeDir, wrong.serverUrl);
    secrets.push(token, refreshCredential);
    await send({ serverUrl: wrong.serverUrl, token }).catch(() => undefined);
    expect(wrong.credentials()).toBe(0);
    expect(new Set(wrong.paths)).toEqual(new Set(['/v1/features']));
  });
}, 120_000);

it.each(senders)('still reaches the saved Home for %s', async (_name, send) => {
  await withTempDir('happier-saved-http-home-gate-right-', async homeDir => {
    const secrets: string[] = [];
    const right = await listen(SAVED, secrets);
    const { token, refreshCredential } = await saveHome(homeDir, right.serverUrl);
    secrets.push(token, refreshCredential);
    await send({ serverUrl: right.serverUrl, token }).catch(() => undefined);
    expect(right.credentials()).toBeGreaterThan(0);
  });
}, 120_000);

it('compares once per process, however many signed requests a command sends', async () => {
  await withTempDir('happier-saved-http-home-gate-once-', async homeDir => {
    const right = await listen(SAVED, []);
    const { token } = await saveHome(homeDir, right.serverUrl);
    const { default: axios } = await import('./credentialAxios');
    const get = () => axios.get(`${right.serverUrl}/v1/anything`, { headers: { Authorization: `Bearer ${token}` }, validateStatus: () => true });
    await Promise.all([get(), get(), get()]);
    await get();
    expect(right.paths.filter(path => path === '/v1/features')).toHaveLength(1);
    expect(right.paths.filter(path => path === '/v1/anything')).toHaveLength(4);
  });
});

it.each(['its only address', 'its public address beside a separate local one'] as const)('covers a saved Home that is not the active one at %s, as `auth logout --all` does', async address => {
  await withTempDir('happier-saved-http-home-gate-other-', async homeDir => {
    const secrets: string[] = [];
    const wrong = await listen('srv_wrong', secrets);
    const { token, refreshCredential } = await saveHome(homeDir, wrong.serverUrl, { active: false,
      ...(address === 'its only address' ? {} : { localServerUrl: 'http://127.0.0.1:9' }) });
    secrets.push(token, refreshCredential);
    const { runWithServerHttpBaseUrl } = await import('./serverHttpBaseUrl');
    const { confirmAccountSignInLogout } = await import('@/api/accountSignInLogout');
    await expect(runWithServerHttpBaseUrl(wrong.serverUrl, () => confirmAccountSignInLogout(token))).resolves.toBe(false);
    expect(wrong.credentials()).toBe(0);
    expect(wrong.paths).toEqual(['/v1/features']);
  });
});

/** Saves the address again under another name and makes that entry the active one. */
async function saveAgain(serverUrl: string, options: Readonly<{ localServerUrl?: string; signedInTo?: string }> = {}) {
  const { setServerProfileEndpointsById } = await import('@/server/serverProfiles');
  await setServerProfileEndpointsById({ id: 'second-name', serverUrl, webappUrl: serverUrl, use: true,
    ...(options.localServerUrl ? { localServerUrl: options.localServerUrl } : {}) });
  (await import('@/configuration')).reloadConfiguration();
  const token = `made-up.${randomUUID()}.second`;
  if (options.signedInTo) {
    const persistence = await import('@/persistence');
    await persistence.saveHttpHomeIdentityId({ serverId: 'second-name', serverUrl, homeServerIdentityId: options.signedInTo });
    await persistence.writeStoredCredentialsForServerId('second-name', { token, encryption: null });
  }
  return token;
}

async function sendSigned(serverUrl: string, token: string): Promise<boolean> {
  const { default: axios } = await import('./credentialAxios');
  return await axios.get(`${serverUrl}/v1/anything`, { headers: { Authorization: `Bearer ${token}` }, validateStatus: () => true })
    .then(() => true, () => false);
}

it.each(['public', 'local'] as const)('compares with the Home another entry saved when the active entry for the same %s address has none', async shared => {
  await withTempDir('happier-saved-http-home-gate-twice-', async homeDir => {
    const secrets: string[] = [];
    const wrong = await listen('srv_wrong', secrets);
    const unused = 'http://127.0.0.1:9';
    const { token } = await saveHome(homeDir, shared === 'public' ? wrong.serverUrl : unused,
      shared === 'public' ? {} : { localServerUrl: wrong.serverUrl });
    secrets.push(token);
    await saveAgain(shared === 'public' ? wrong.serverUrl : 'http://127.0.0.1:10', shared === 'public' ? {} : { localServerUrl: wrong.serverUrl });
    expect(await sendSigned(wrong.serverUrl, token)).toBe(false);
    expect(wrong.credentials()).toBe(0);
    expect(wrong.paths).toEqual(['/v1/features']);

    await wrong.stop();
    const right = await listen(SAVED, [], wrong.port);
    await vi.waitFor(async () => expect(await sendSigned(right.serverUrl, token)).toBe(true));
  });
});

it('sends each sign-in only to its own Home when two entries saved different Homes for one address', async () => {
  await withTempDir('happier-saved-http-home-gate-two-homes-', async homeDir => {
    const secrets: string[] = [];
    const current = await listen('srv_reinstalled', secrets);
    const { token: earlier } = await saveHome(homeDir, current.serverUrl);
    secrets.push(earlier);
    const later = await saveAgain(current.serverUrl, { signedInTo: 'srv_reinstalled' });
    expect(await sendSigned(current.serverUrl, later)).toBe(true);
    expect(await sendSigned(current.serverUrl, earlier)).toBe(false);
    expect(await sendSigned(current.serverUrl, later)).toBe(true);
    expect(current.credentials()).toBe(0);
  });
});

it('lets an entry with a connection descriptor through to its Home beside an older entry for the previous Home', async () => {
  await withTempDir('happier-saved-http-home-gate-descriptor-', async homeDir => {
    const current = await listen('srv_current', []);
    const { token: earlier } = await saveHome(homeDir, current.serverUrl);
    const { adoptServerProfileHomeConnectionDescriptor, useServerProfile } = await import('@/server/serverProfiles');
    const { profile } = await adoptServerProfileHomeConnectionDescriptor({ suggestedName: 'current', observation: 'exact', descriptor: { v: 1,
      homeServerIdentityId: 'srv_current', canonicalServerUrl: current.serverUrl, revision: 1, endpoints: [{ kind: 'https', url: current.serverUrl }] } });
    await useServerProfile(profile.id);
    (await import('@/configuration')).reloadConfiguration();
    const token = `made-up.${randomUUID()}.current`;
    await (await import('@/persistence')).writeStoredCredentialsForServerId(profile.id, { token, encryption: null });
    expect(await sendSigned(current.serverUrl, token)).toBe(true);
    // Having nothing to compare for this entry says nothing about the older one.
    expect(await sendSigned(current.serverUrl, earlier)).toBe(false);
  });
});

it('compares with the Home a connection descriptor names, except through the Iroh tunnel', async () => {
  await withTempDir('happier-saved-http-home-gate-described-', async homeDir => {
    const token = `made-up.${randomUUID()}.described`;
    const right = await listen('srv_described', []);
    env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    const { reloadConfiguration: reload } = await import('@/configuration');
    reload();
    const { adoptServerProfileHomeConnectionDescriptor, useServerProfile } = await import('@/server/serverProfiles');
    const { profile } = await adoptServerProfileHomeConnectionDescriptor({ suggestedName: 'described', observation: 'exact', descriptor: { v: 1,
      homeServerIdentityId: 'srv_described', canonicalServerUrl: right.serverUrl, revision: 1, endpoints: [{ kind: 'https', url: right.serverUrl }] } });
    await useServerProfile(profile.id);
    reload();
    await (await import('@/persistence')).writeStoredCredentialsForServerId(profile.id, { token, encryption: null });
    expect(await sendSigned(right.serverUrl, token)).toBe(true);

    await right.stop();
    const wrong = await listen('srv_wrong', [token], right.port);
    await vi.waitFor(async () => { expect(await sendSigned(wrong.serverUrl, token)).toBe(false); expect(wrong.paths.length).toBeGreaterThan(0); });
    await (await import('@/api/accountSignInLogout')).confirmAccountSignInLogout(token).catch(() => undefined);
    expect(wrong.credentials()).toBe(0);

    const tunnel = await listen('srv_not_asked', []);
    const release = (await import('./serverHttpBaseUrl')).publishServerHttpRuntimeOrigin(tunnel.serverUrl, 'iroh');
    try { expect(await sendSigned(tunnel.serverUrl, token)).toBe(true); } finally { release(); }
    expect(tunnel.paths).toEqual(['/v1/anything']);
  });
});

it.each(senders)('sends %s only to the path a Home is mounted under', async (_name, send) => {
  await withTempDir('happier-saved-http-home-gate-mounted-', async homeDir => {
    const secrets: string[] = [];
    const right = await listen(SAVED, secrets, 0, false, '/home');
    const { token, refreshCredential } = await saveHome(homeDir, right.serverUrl);
    secrets.push(token, refreshCredential);
    await send({ serverUrl: right.serverUrl, token }).catch(() => undefined);
    expect(right.credentials()).toBeGreaterThan(0);
    // Something else can answer at the root of the host.
    expect(right.paths.filter(path => !path.startsWith('/home/'))).toEqual([]);
  });
}, 120_000);

it('compares a Home mounted under a path at its own address, not at the address of the host', async () => {
  await withTempDir('happier-saved-http-home-gate-path-', async homeDir => {
    const secrets: string[] = [];
    const right = await listen(SAVED, [], 0, false, '/home');
    const { token } = await saveHome(homeDir, right.serverUrl);
    secrets.push(token);
    expect(await sendSigned(right.serverUrl, token)).toBe(true);
    expect(right.paths).toEqual(['/home/v1/features', '/home/v1/anything']);

    await right.stop();
    const wrong = await listen('srv_wrong', secrets, right.port, false, '/home');
    await vi.waitFor(async () => { expect(await sendSigned(wrong.serverUrl, token)).toBe(false); expect(wrong.paths.length).toBeGreaterThan(0); });
    expect(wrong.credentials()).toBe(0);
    expect(new Set(wrong.paths)).toEqual(new Set(['/home/v1/features']));
  });
});

it.each(['disconnect', 'destroy'] as const)('asks again after this process ended its own connection (%s)', async end => {
  await withTempDir('happier-saved-http-home-gate-own-close-', async homeDir => {
    const right = await listen(SAVED, []);
    const { token } = await saveHome(homeDir, right.serverUrl);
    const { transport } = (await import('@/api/session/sockets')).createUserScopedSocketConnection({ token, connectTimeoutMs: 5_000 });
    await transport.connect();
    await transport[end]();
    await right.stop();
    const wrong = await listen('srv_wrong', [token], right.port);
    // The first request can still meet the closed keep-alive connection.
    await vi.waitFor(async () => { await sendSigned(wrong.serverUrl, token); expect(wrong.paths.length).toBeGreaterThan(0); });
    expect(wrong.credentials()).toBe(0);
    expect(new Set(wrong.paths)).toEqual(new Set(['/v1/features']));
  });
});

it('reads no stored sign-in to tell entries apart when they all expect the same Home', async () => {
  await withTempDir('happier-saved-http-home-gate-same-', async homeDir => {
    const right = await listen(SAVED, []);
    const { token } = await saveHome(homeDir, right.serverUrl);
    const { adoptServerProfileHomeConnectionDescriptor, setServerProfileEndpointsById } = await import('@/server/serverProfiles');
    await setServerProfileEndpointsById({ id: 'described', serverUrl: right.serverUrl, webappUrl: right.serverUrl });
    await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: 'described', observation: 'exact', descriptor: { v: 1,
      homeServerIdentityId: SAVED, canonicalServerUrl: right.serverUrl, revision: 1, endpoints: [{ kind: 'https', url: right.serverUrl }] } });
    const reads = vi.spyOn(await import('@/persistence'), 'readStoredCredentialsForServerId');
    const { assertSavedHttpHomeAnswering } = await import('./savedHttpHomeAnswer');
    for (let request = 0; request < 3; request += 1) await assertSavedHttpHomeAnswering(`${right.serverUrl}/v1/anything`, { token });
    expect(reads).not.toHaveBeenCalled();
    expect(right.paths).toEqual(['/v1/features']);
    reads.mockRestore();
  });
});

it('preserves the saved Home refusal through machines list JSON', async () => {
  await withTempDir('happier-saved-http-home-machines-', async homeDir => {
    const home = await listen(SAVED, []);
    await saveHome(homeDir, home.serverUrl);
    await home.stop();
    const { dispatchCli } = await import('@/cli/dispatch');
    const { captureStdout } = await import('@/testkit/logger/captureOutput');
    const stdout = captureStdout();
    const exitCode = process.exitCode;
    try {
      const args = ['machines', 'list', '--json'];
      await dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
      expect(process.exitCode).toBe(1);
      expect(JSON.parse(stdout.text())).toMatchObject({
        ok: false, kind: 'machines_list', error: { code: 'server_unreachable' },
      });
    } finally {
      process.exitCode = exitCode;
      stdout.restore();
    }
  });
});

it('says that a silent Home is unreachable, without a second wait or an open connection afterwards', async () => {
  await withTempDir('happier-saved-http-home-gate-silent-', async homeDir => {
    const connections = new Set<Socket>();
    const silent = createTcpServer(socket => { connections.add(socket); socket.resume().on('error', () => {}).on('close', () => connections.delete(socket)); });
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    stops.push(async () => { for (const socket of connections) socket.destroy(); await new Promise<void>(resolve => silent.close(() => resolve())); });
    const { token } = await saveHome(homeDir, `http://127.0.0.1:${(silent.address() as AddressInfo).port}`);
    const { assertSavedHttpHomeAnswering } = await import('./savedHttpHomeAnswer');
    const { runWithTypedCommandHomeTransport } = await import('@/api/connection/runWithRunnerHomeTransport');
    const { observeServerFeaturesSnapshot } = await import('@/features/serverFeaturesClient');
    env.patch({ HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '1000' });
    const url = `http://127.0.0.1:${(silent.address() as AddressInfo).port}/v1/anything`;
    const unreachable = { name: 'SavedHttpHomeUnavailableError', readiness: { status: 'server_unreachable' } };
    await runWithTypedCommandHomeTransport(async () => {
      await expect(assertSavedHttpHomeAnswering(url, { token })).rejects.toMatchObject(unreachable);
      const askedAgain = Date.now();
      // Later requests of the same command don't wait again, however patient they are.
      await expect(assertSavedHttpHomeAnswering(url, { token, timeoutMs: 20_000 })).rejects.toMatchObject(unreachable);
      expect(await observeServerFeaturesSnapshot({ serverUrl: new URL(url).origin })).toEqual({ status: 'error', reason: 'timeout' });
      expect(Date.now() - askedAgain).toBeLessThan(750);
      await expect(assertSavedHttpHomeAnswering(url, { token, signal: AbortSignal.abort(new Error('stopped')) })).rejects.toThrow('stopped');
    });
    await vi.waitFor(() => expect(connections.size).toBe(0));
    // A request without a limit of its own ends as well.
    await expect(assertSavedHttpHomeAnswering(url, { token })).rejects.toMatchObject(unreachable);
  });
});


it('resumes a long-lived command Home read after its silent mark expires', async () => {
  let answering = false;
  const home = createServer((_request, response) => {
    if (answering) response.writeHead(200).end();
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  stops.push(async () => await new Promise<void>(resolve => {
    home.close(() => resolve());
    home.closeAllConnections();
  }));
  const base = `http://127.0.0.1:${(home.address() as AddressInfo).port}`;
  env.patch({ HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '1000' });
  const { waitOnceForSilentHomes, readWithCommandHomeWait } = await import('./silentHomeWait');
  const endCommand = waitOnceForSilentHomes();
  const read = () => readWithCommandHomeWait(base, {}, timeout => axios.get(base, { timeout }));
  try {
    await expect(read()).rejects.toMatchObject({ code: 'ECONNABORTED' });
    answering = true;
    const advanceClock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000);
    try {
      await expect(read()).resolves.toMatchObject({ status: 200 });
    } finally { advanceClock.mockRestore(); }
  } finally { endCommand(); }
});

it('preserves the caller deadline for ordinary command credentialed Home reads', async () => {
  const home = createServer((_request, response) => {
    const timer = setTimeout(() => response.writeHead(200).end(), 1300);
    response.once('close', () => clearTimeout(timer));
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  stops.push(async () => await new Promise<void>(resolve => {
    home.close(() => resolve());
    home.closeAllConnections();
  }));
  const base = `http://127.0.0.1:${(home.address() as AddressInfo).port}`;
  env.patch({ HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '1000' });
  const { waitOnceForSilentHomes } = await import('./silentHomeWait');
  const { default: credentialAxios } = await import('./credentialAxios');
  const endCommand = waitOnceForSilentHomes();
  try {
    await expect(credentialAxios.get(`${base}/v2/sessions`, { timeout: 4000 }))
      .resolves.toMatchObject({ status: 200 });
  } finally { endCommand(); }
});

it('waits once for a silent Home across reads until the command startup ends', async () => {
  const sockets = new Set<Socket>();
  let accepted = 0;
  let answering = false;
  const home = createTcpServer(socket => {
    sockets.add(socket);
    accepted++;
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.once('data', () => {
      if (answering) socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    });
    socket.resume();
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  stops.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => home.close(() => resolve()));
  });
  const base = `http://127.0.0.1:${(home.address() as AddressInfo).port}`;
  env.patch({ HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '1000' });
  const { beginSessionStartHomeWaits, waitOnceForSilentHomes, readWithCommandHomeWait } = await import('./silentHomeWait');
  const { default: credentialAxios } = await import('./credentialAxios');
  const endStartup = waitOnceForSilentHomes();
  beginSessionStartHomeWaits();
  try {
    await expect(readWithCommandHomeWait(base, {}, timeout => axios.get(`${base}/v2/account/settings`, { timeout })))
      .rejects.toMatchObject({ code: 'ECONNABORTED' });
    const advanceClock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000);
    try {
      await expect(credentialAxios.get(`${base}/v1/account/entity-rows/prompt-library`))
        .rejects.toThrow();
      expect(accepted).toBe(1);
    } finally { advanceClock.mockRestore(); }
    answering = true;
  } finally { endStartup(); }
  await expect(credentialAxios.get(`${base}/v1/account/entity-rows/prompt-library`, { timeout: 1000 }))
    .rejects.toMatchObject({ response: { status: 403 } });
  expect(accepted).toBe(2);
});

it('keeps silence scoped to a Home and clears it on a real refusal during startup', async () => {
  let completePendingRequest!: () => void;
  let receivedPendingRequest!: () => void;
  const pendingRequestReceived = new Promise<void>(resolve => { receivedPendingRequest = resolve; });
  let firstRequests = 0;
  let recovered = false;
  const primary = createServer((request, response) => {
    firstRequests++;
    if (request.method === 'POST') {
      completePendingRequest = () => {
        recovered = true;
        response.writeHead(403).end();
      };
      receivedPendingRequest();
    } else if (recovered) response.writeHead(200).end();
  });
  const second = await listen(SAVED, []);
  await new Promise<void>(resolve => primary.listen(0, '127.0.0.1', resolve));
  stops.push(async () => await new Promise<void>(resolve => {
    primary.close(() => resolve());
    primary.closeAllConnections();
  }));
  const base = `http://127.0.0.1:${(primary.address() as AddressInfo).port}`;
  env.patch({ HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '1000' });
  const { beginSessionStartHomeWaits, waitOnceForSilentHomes } = await import('./silentHomeWait');
  const { default: credentialAxios } = await import('./credentialAxios');
  const endStartup = waitOnceForSilentHomes();
  beginSessionStartHomeWaits();
  try {
    const pending = credentialAxios.post(`${base}/held-request`, {}, { validateStatus: () => true });
    await pendingRequestReceived;
    await expect(credentialAxios.get(`${base}/first-read`)).rejects.toMatchObject({ code: 'ECONNABORTED' });
    await expect(credentialAxios.get(`${second.serverUrl}/v1/features`)).resolves.toMatchObject({ status: 200 });
    await expect(credentialAxios.get(`${base}/skipped-read`)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(firstRequests).toBe(2);

    completePendingRequest();
    await expect(pending).resolves.toMatchObject({ status: 403 });
    await expect(credentialAxios.get(`${base}/read-after-refusal`)).resolves.toMatchObject({ status: 200 });
    expect(firstRequests).toBe(3);
  } finally { endStartup(); }
});

it('uses a Home that answers after five seconds during startup', async () => {
  const slow = createServer((_request, response) => {
    const timer = setTimeout(() => response.writeHead(200).end(), 5_000);
    response.once('close', () => clearTimeout(timer));
  });
  await new Promise<void>(resolve => slow.listen(0, '127.0.0.1', resolve));
  const port = (slow.address() as AddressInfo).port;
  const stop = async () => {
    if (slow.listening) await new Promise<void>(resolve => {
      slow.close(() => resolve());
      slow.closeAllConnections();
    });
  };
  stops.push(stop);
  env.patch({ HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '10000' });
  const { beginSessionStartHomeWaits, waitOnceForSilentHomes } = await import('./silentHomeWait');
  const { default: credentialAxios } = await import('./credentialAxios');
  const endStartup = waitOnceForSilentHomes();
  beginSessionStartHomeWaits();
  try {
    const url = `http://127.0.0.1:${port}/v2/account/settings`;
    await expect(credentialAxios.get(url)).resolves.toMatchObject({ status: 200 });
    await expect(credentialAxios.get(url, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    await stop();
    // A kept connection can close under the request instead of refusing it.
    await expect(credentialAxios.get(url)).rejects.toMatchObject({ code: expect.stringMatching(/^ECONN(REFUSED|RESET)$/) });
  } finally { endStartup(); }
}, 15_000);

it.each([401, 403, 503])('ends known-silent admission reads at once, until HTTP %i answers', async status => {
  await withTempDir('happier-saved-home-admission-', async homeDir => {
    let responses = false;
    let requests = 0;
    const home = createServer((_request, response) => {
      requests++;
      if (responses) response.writeHead(status).end();
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    stops.push(async () => await new Promise<void>(resolve => {
      home.close(() => resolve());
      home.closeAllConnections();
    }));
    const base = `http://127.0.0.1:${(home.address() as AddressInfo).port}`;
    await saveHome(homeDir, base);
    env.patch({ HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '1000' });
    const { default: credentialAxios } = await import('./credentialAxios');
    const { createLoopbackHomeIdentityProbe } = await import('@/api/connection/createLoopbackReadinessProbe');
    const owner = await import('./savedHttpHomeAnswer');
    const read = () => credentialAxios.get(`${base}/v2/account/settings`, { timeout: 1000 });
    await expect(createLoopbackHomeIdentityProbe({ serverUrl: base, savedServerIdentityIds: [SAVED] })())
      .resolves.toMatchObject({ status: 'server_unreachable' });
    const start = () => read().catch((error: unknown) => error);
    const taken = await owner.runWithAdmissionHomeWait(base, start);
    expect(taken.result).toMatchObject({ code: 'ECONNREFUSED' });
    expect(taken.silentHome).toBe(base);
    expect(requests).toBe(1);

    responses = true;
    await expect(credentialAxios.get(`${base}/v1/features`)).rejects.toMatchObject({ response: { status } });
    const recovered = await owner.runWithAdmissionHomeWait(base, start);
    expect(recovered.result).toMatchObject({ response: { status } });
    expect(recovered.silentHome).toBeUndefined();
    expect(requests).toBe(3);
  });
});

it('keeps simultaneous foreground admission waits independent of each other and daemon work', async () => {
  let requests = 0;
  const home = createServer((request, response) => {
    requests++;
    if (request.url === '/alive') response.writeHead(200).end();
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  stops.push(async () => await new Promise<void>(resolve => {
    home.close(() => resolve());
    home.closeAllConnections();
  }));
  const base = `http://127.0.0.1:${(home.address() as AddressInfo).port}`;
  env.patch({ HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '1000' });
  const { default: credentialAxios } = await import('./credentialAxios');
  const owner = await import('./savedHttpHomeAnswer');
  const timedOut = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const first = owner.runWithAdmissionHomeWait(base, async () => {
    await expect(credentialAxios.get(`${base}/silent`)).rejects.toMatchObject({ code: 'ECONNABORTED' });
    timedOut.resolve();
    await finish.promise;
  });
  await Promise.race([first, timedOut.promise]);
  try {
    const second = owner.runWithAdmissionHomeWait(base, () => credentialAxios.get(`${base}/alive`));
    await expect(credentialAxios.get(`${base}/alive`)).resolves.toMatchObject({ status: 200 });
    await expect(second).resolves.toMatchObject({ result: { status: 200 } });
    expect(requests).toBe(3);
  } finally {
    finish.resolve();
    await expect(first).resolves.toMatchObject({ silentHome: undefined });
  }
});

it('compares with an entry saved while the process runs once its connection is lost', async () => {
  await withTempDir('happier-saved-http-home-gate-added-', async homeDir => {
    const first = await listen(SAVED, []);
    await saveHome(homeDir, 'http://127.0.0.1:9');
    // This process starts with an entry that never learned its Home.
    const token = await saveAgain(first.serverUrl);
    expect(await sendSigned(first.serverUrl, token)).toBe(true);
    const { setServerProfileEndpointsById } = await import('@/server/serverProfiles');
    await setServerProfileEndpointsById({ id: 'added-later', serverUrl: first.serverUrl, webappUrl: first.serverUrl, use: false });
    await (await import('@/persistence')).saveHttpHomeIdentityId({ serverId: 'added-later', serverUrl: first.serverUrl, homeServerIdentityId: SAVED });
    await first.stop();
    const wrong = await listen('srv_wrong', [token], first.port);
    await vi.waitFor(async () => { await sendSigned(wrong.serverUrl, token); expect(wrong.paths.length).toBeGreaterThan(0); });
    expect(wrong.credentials()).toBe(0);
    expect(new Set(wrong.paths)).toEqual(new Set(['/v1/features']));
  });
});

it.each([
  ['after a dropped connection', { refusesSockets: false, signedOutElsewhere: false }],
  ['after another process signed out', { refusesSockets: false, signedOutElsewhere: true }],
  ['after its Home answered but refused the socket', { refusesSockets: true, signedOutElsewhere: false }],
] as const)('asks again before the Account updates socket reconnects to an address another Home took, %s', async (_name, { refusesSockets, signedOutElsewhere }) => {
  await withTempDir('happier-saved-http-home-gate-socket-', async homeDir => {
    const right = await listen(SAVED, [], 0, refusesSockets);
    const { token, refreshCredential } = await saveHome(homeDir, right.serverUrl);
    const { openAccountUpdatesSocket } = await import('@/api/session/sharedAccountUpdatesSocket');
    const { createUserScopedSocketConnection } = await import('@/api/session/sockets');
    const updates = openAccountUpdatesSocket('made-up', () => createUserScopedSocketConnection({ token, connectTimeoutMs: 5_000 }));
    updates.connect();
    try {
      if (refusesSockets) await vi.waitFor(() => expect(right.paths).toContain('/v1/updates/'), { timeout: 10_000 });
      else await vi.waitFor(() => expect(updates.connected).toBe(true), { timeout: 10_000 });
      if (signedOutElsewhere) {
        // What `auth logout` in another process leaves on disk; this socket still holds the sign-in.
        const path = join(homeDir, 'server-profile-observations.json');
        const observations = JSON.parse(await readFile(path, 'utf8'));
        delete observations['plain-home'].homeServerIdentityId;
        await writeFile(path, JSON.stringify(observations));
        await rm(join(homeDir, 'servers', 'plain-home', 'access.key'));
      }
      await right.stop();
      const wrong = await listen('srv_wrong', [token, refreshCredential], right.port);
      await vi.waitFor(() => expect(wrong.paths.length).toBeGreaterThan(1), { timeout: 20_000 });
      expect(wrong.credentials()).toBe(0);
      expect(new Set(wrong.paths)).toEqual(new Set(['/v1/features']));
    } finally {
      updates.disconnect();
    }
  });
}, 60_000);

it('sends nothing signed through a plain HTTP bridge after another Home takes the address', async () => {
  await withTempDir('happier-saved-http-home-carrier-', async homeDir => {
    const secrets: string[] = [];
    const right = await listen(SAVED, secrets);
    const { token } = await saveHome(homeDir, right.serverUrl);
    secrets.push(token);
    const { createHomeCarrierOrigin } = await import('@/daemon/peer/iroh/homeCarrierOrigin');
    const carrier = await createHomeCarrierOrigin(right.serverUrl);
    try {
      expect(await sendSigned(carrier.origin, token)).toBe(true);
      expect(right.credentials()).toBeGreaterThan(0);
      await right.stop();
      const wrong = await listen('srv_wrong', secrets, right.port);
      await sendSigned(carrier.origin, token);
      expect(wrong.credentials()).toBe(0);
      expect(new Set(wrong.paths)).toEqual(new Set(['/v1/features']));
    } finally {
      await carrier.release();
    }
  });
});

it('closes again when a reconnect finds another Home, and reopens when the saved one is back', async () => {
  await withTempDir('happier-saved-http-home-gate-reconnect-', async homeDir => {
    const right = await listen(SAVED, []);
    const { token } = await saveHome(homeDir, right.serverUrl);
    const { default: axios } = await import('./credentialAxios');
    const answer = await import('./savedHttpHomeAnswer');
    const get = () => axios.get(`${right.serverUrl}/v1/anything`, { headers: { Authorization: `Bearer ${token}` }, validateStatus: () => true });
    await get();
    answer.recordSavedHttpHomeAnswer(right.serverUrl, undefined);
    await get();
    expect(right.paths.filter(path => path === '/v1/features')).toHaveLength(2);
  });
});

/** A CONNECT proxy on another network: every name leads to the server that has the port now. */
async function listenProxy(port: number) {
  let tunnels = 0;
  const proxy = createServer((_request, response) => response.writeHead(400).end());
  proxy.on('connect', (_request, client: Socket) => {
    tunnels += 1;
    const upstream = connect(port, '127.0.0.1', () => { client.write('HTTP/1.1 200 OK\r\n\r\n'); upstream.pipe(client); client.pipe(upstream); });
    for (const [socket, other] of [[client, upstream], [upstream, client]] as const) {
      socket.on('error', () => other.destroy());
      socket.on('close', () => other.destroy());
    }
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  stops.push(() => new Promise<void>(resolve => { proxy.close(() => resolve()); proxy.closeAllConnections(); }));
  return { url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, tunnels: () => tunnels };
}

it.each(['directly', 'through a proxy'] as const)('asks who answers after a process that only sends HTTP lost its connection %s', async route => {
  await withTempDir('happier-saved-http-home-gate-http-only-', async homeDir => {
    const right = await listen(SAVED, []);
    const proxy = await listenProxy(right.port);
    const serverUrl = route === 'directly' ? right.serverUrl : `http://home.example.test:${right.port}`;
    const { token, refreshCredential } = await saveHome(homeDir, serverUrl);
    env.patch({ HTTP_PROXY: route === 'directly' ? undefined : proxy.url, http_proxy: undefined, HTTPS_PROXY: undefined,
      https_proxy: undefined, NO_PROXY: undefined, no_proxy: undefined });
    expect(await sendSigned(serverUrl, token)).toBe(true);
    expect(right.paths).toEqual(['/v1/features', '/v1/anything']);

    await right.stop();
    const wrong = await listen('srv_wrong', [token, refreshCredential], right.port);
    // The first request can still meet the closed keep-alive connection.
    await vi.waitFor(async () => { expect(await sendSigned(serverUrl, token)).toBe(false); expect(wrong.paths.length).toBeGreaterThan(0); });
    expect(wrong.credentials()).toBe(0);
    expect(new Set(wrong.paths)).toEqual(new Set(['/v1/features']));
    expect(proxy.tunnels() > 0).toBe(route === 'through a proxy');
  });
});

it('works on with the same Home after a pause and asks it once more', async () => {
  await withTempDir('happier-saved-http-home-gate-pause-', async homeDir => {
    const secrets: string[] = [];
    const right = await listen(SAVED, secrets);
    right.retireIdleAfter(2_000);
    const { token } = await saveHome(homeDir, right.serverUrl);
    secrets.push(token);
    // Four parallel connections retire together, so the pause costs one question.
    const together = () => Promise.all([1, 2, 3, 4].map(() => sendSigned(right.serverUrl, token)));
    expect(await together()).toEqual([true, true, true, true]);
    await vi.waitFor(() => expect(right.connections()).toBe(0), { timeout: 10_000 });
    expect(await together()).toEqual([true, true, true, true]);
    expect(right.credentials()).toBe(8);
    expect(right.paths.filter(path => path === '/v1/features')).toHaveLength(2);
  });
}, 20_000);

it('keeps the Home a person signs in to while they take longer than an idle connection lives', async () => {
  await withTempDir('happier-saved-http-home-gate-sign-in-', async homeDir => {
    const secrets: string[] = [];
    const reinstalled = await listen('srv_reinstalled', secrets);
    reinstalled.retireIdleAfter(2_000);
    const { token } = await saveHome(homeDir, reinstalled.serverUrl);
    secrets.push(token);
    (await import('./savedHttpHomeAnswer')).acceptSignInHome(reinstalled.serverUrl);
    expect(await sendSigned(reinstalled.serverUrl, token)).toBe(true);
    await vi.waitFor(() => expect(reinstalled.connections()).toBe(0), { timeout: 10_000 });
    expect(await sendSigned(reinstalled.serverUrl, token)).toBe(true);
    expect(reinstalled.credentials()).toBe(2);
  });
}, 20_000);
