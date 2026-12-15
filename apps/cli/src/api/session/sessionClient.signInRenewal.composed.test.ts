import { createServer, type Server as HttpServer } from 'node:http';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEnvValues, restoreEnvValues, snapshotEnvValues } from '@/testkit/env/envSnapshot';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import { Server } from 'socket.io';

const DAY_MS = 24 * 60 * 60 * 1_000;
const SESSION_ID = 'renewed-session';
type SignIn = Readonly<{ account: string; signInId: string }>;
const owner: SignIn = { account: 'account-a', signInId: 'sign-in-a' };

/** A Home-shaped bearer; only the fixture Home below decides whether it is accepted. */
function issue(signIn: SignIn, generation: number, expiresAtMs = Date.now() + DAY_MS): string {
  return `e30.${Buffer.from(JSON.stringify({ sub: signIn.account, sid: signIn.signInId, session: 'paired-terminal',
    generation, exp: Math.floor(expiresAtMs / 1_000) })).toString('base64url')}.signature`;
}

/** The network boundary: a Home that refuses expired and revoked bearers and rotates refresh credentials. */
async function startHome() {
  const requests: Array<{ path: string; token: string | null; status: number }> = [];
  const revoked = new Set<string>();
  let refresh = { current: 'hpr1.sign-in-a.0', previous: null as string | null, rotatedAt: 0, generation: 0, token: '' };
  let renewalGate: Promise<void> = Promise.resolve();
  const server: HttpServer = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += String(chunk); });
    request.on('end', () => { void (async () => {
      const path = (request.url ?? '').split('?')[0]!;
      const token = request.headers.authorization?.replace(/^Bearer /u, '') ?? null;
      const reply = (status: number, value: unknown) => {
        requests.push({ path, token, status });
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(value));
      };
      if (path === '/v1/auth/refresh-credential') {
        await renewalGate;
        const presented = (JSON.parse(body) as { refreshCredential: string }).refreshCredential;
        if (revoked.has(owner.signInId)) return reply(401, { error: 'revoked' });
        if (presented === refresh.current) {
          const generation = refresh.generation + 1;
          refresh = { previous: presented, current: `hpr1.sign-in-a.${generation}`, rotatedAt: Date.now(), generation, token: issue(owner, generation) };
        } else if (presented !== refresh.previous || Date.now() - refresh.rotatedAt > 60_000) {
          revoked.add(owner.signInId);
          return reply(401, { error: 'revoked' });
        }
        return reply(200, { token: refresh.token, refreshCredential: refresh.current });
      }
      const claims = token ? JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { sid: string; exp: number } : null;
      if (!claims || revoked.has(claims.sid) || claims.exp * 1_000 <= Date.now()) return reply(401, { error: 'unauthorized' });
      if (path.startsWith('/v1/access-keys/')) return reply(200, { accessKey: { id: 'existing-key' } });
      return path.endsWith('/pending') ? reply(200, { pending: [{ localId: 'queued-1' }] }) : reply(404, {});
    })(); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Home fixture did not listen');
  return {
    url: `http://127.0.0.1:${address.port}`, requests, revoked, server,
    renewedToken: () => refresh.token,
    holdRenewals() { let open!: () => void; renewalGate = new Promise(resolve => { open = resolve; }); return open; },
    sent: (path: string) => requests.filter(request => request.path.endsWith(path)),
    async close() {
      if (!server.listening) return;
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

describe('a Session that outlives its launch token', () => {
  const env = snapshotEnvValues(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL']);
  let homeDir: string;
  let home: Awaited<ReturnType<typeof startHome>>;
  const closing: Array<() => Promise<void>> = [];

  // Compile the Session client once, so the first case measures renewal, not a cold source transform.
  beforeAll(async () => {
    await Promise.all([import('./sessionClient'), import('@/testkit/backends/createTestApiSessionClient'),
      import('@/api/client/createAccountSessionClientTransport'), import('@/api/client/credentialAxios'), import('@/persistence')]);
  }, 120_000);

  beforeEach(async () => {
    home = await startHome();
    homeDir = await createTempDir('happier-session-renewal-');
    applyEnvValues({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: home.url, HAPPIER_PUBLIC_SERVER_URL: home.url });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.resetModules();
  });
  afterEach(async () => {
    for (const close of closing.splice(0)) await close();
    vi.useRealTimers();
    restoreEnvValues(env);
    vi.resetModules();
    await home.close();
    await removeTempDir(homeDir);
  });

  async function startSession(token: string) {
    const { ApiSessionClient } = await import('./sessionClient');
    const { createTestApiSessionClient } = await import('@/testkit/backends/createTestApiSessionClient');
    const { createApiSessionSocketStub } = await import('@/testkit/backends/apiSessionSocketHarness');
    const { createAccountSessionClientTransport } = await import('@/api/client/createAccountSessionClientTransport');
    const transport = createAccountSessionClientTransport(token);
    const socket = createApiSessionSocketStub({ connected: true });
    const client = createTestApiSessionClient(ApiSessionClient, token, createPlainSessionFixture({ id: SESSION_ID }), {
      durableMutationDeliveryInitiallyActive: false,
      // Live sockets are a separate boundary; this file proves the Session's HTTP calls.
      transport: { ...transport,
        createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }),
        createAccountUpdatesSocket: () => createApiSessionSocketStub({ connected: false }) as never },
    });
    let closed = false;
    const close = async () => { if (!closed) { closed = true; await client.close(); } };
    closing.push(close);
    return { client, close };
  }
  async function signIn(token: string, refreshCredential?: string) {
    const { writeCredentialsTokenOnly } = await import('@/persistence');
    await writeCredentialsTokenOnly({ token, ...(refreshCredential ? { refreshCredential } : {}) });
  }
  const advanceOneDay = () => vi.setSystemTime(Date.now() + DAY_MS + 60_000);

  it('renews the installed sign-in on reconnect while another requester keeps its own identity', async () => {
    const launch = issue(owner, 0);
    await signIn(launch, 'hpr1.sign-in-a.0');
    const requester = issue({ account: 'account-b', signInId: 'sign-in-b' }, 0, Date.now() + 2 * DAY_MS);
    const { createAccountSessionClientTransport } = await import('@/api/client/createAccountSessionClientTransport');
    const installed = createAccountSessionClientTransport(launch)
      .createSessionSocketTransport({ sessionId: SESSION_ID, machineId: 'machine' });
    const guest = createAccountSessionClientTransport(requester)
      .createSessionSocketTransport({ sessionId: 'guest-session', machineId: 'machine' });
    const io = new Server(home.server, { path: '/v1/updates/' });
    io.use((socket, next) => {
      const { sessionId, token } = socket.handshake.auth;
      const expected = sessionId === SESSION_ID ? home.renewedToken() || launch : requester;
      next(token === expected ? undefined : new Error('wrong sign-in'));
    });
    io.on('connection', socket => {
      socket.on('ping', (ack: (sessionId: unknown) => void) => ack(socket.handshake.auth.sessionId));
    });
    try {
      await Promise.all([installed.transport.connect(), guest.transport.connect()]);
      await expect(installed.socket.emitWithAck('ping')).resolves.toBe(SESSION_ID);
      await expect(guest.socket.emitWithAck('ping')).resolves.toBe('guest-session');
      const dropped = [installed, guest].map(({ socket }) =>
        new Promise<void>(resolve => socket.once('disconnect', () => resolve())));
      io.disconnectSockets(true);
      await Promise.all(dropped);
      expect(home.sent('/refresh-credential')).toHaveLength(0);
      const reconnectStart = home.requests.length;
      advanceOneDay();

      await installed.transport.connect();
      await expect(installed.socket.emitWithAck('ping')).resolves.toBe(SESSION_ID);
      await guest.transport.connect();
      await expect(guest.socket.emitWithAck('ping')).resolves.toBe('guest-session');
      expect(home.sent('/refresh-credential')).toHaveLength(1);
      expect(home.requests.slice(reconnectStart)).toEqual(expect.arrayContaining([
        { path: `/v1/access-keys/${SESSION_ID}/machine`, token: home.renewedToken(), status: 200 },
        { path: '/v1/access-keys/guest-session/machine', token: requester, status: 200 },
      ]));
    } finally {
      await Promise.all([installed.transport.destroy(), guest.transport.destroy()]);
      await io.close();
    }
  });

  it('keeps its ordinary calls working on one shared renewal, held in memory', async () => {
    const launch = issue(owner, 0);
    await signIn(launch, 'hpr1.sign-in-a.0');
    const { client } = await startSession(launch);
    await expect(client.listPendingMessageQueueV2LocalIds()).resolves.toEqual(['queued-1']);
    expect(home.sent('/pending').at(-1)).toMatchObject({ token: launch, status: 200 });

    advanceOneDay();
    const { default: axios } = await import('@/api/client/credentialAxios');
    const call = (name: string) => axios.get(`${home.url}/v1/${name}/pending`, { headers: { Authorization: `Bearer ${launch}` } });
    const burst = await Promise.all([client.listPendingMessageQueueV2LocalIds(), call('one'), call('two'), call('three')]);
    expect(burst[0]).toEqual(['queued-1']);
    expect(home.sent('/refresh-credential')).toHaveLength(1);
    const renewed = home.sent('/pending').at(-1)!.token;
    expect(renewed).not.toBe(launch);
    expect(home.sent('/pending').slice(1).map(request => request.token)).toEqual([renewed, renewed, renewed, renewed]);

    // Later calls need neither the Home nor the credential file again.
    const { rm } = await import('node:fs/promises');
    const { configuration } = await import('@/configuration');
    await rm(configuration.privateKeyFile);
    await expect(client.listPendingMessageQueueV2LocalIds()).resolves.toEqual(['queued-1']);
    expect(home.sent('/refresh-credential')).toHaveLength(1);
  });

  it.each([
    ['another Account', { account: 'account-b', signInId: 'sign-in-b' }],
    ['another sign-in of the same Account', { account: 'account-a', signInId: 'sign-in-later' }],
  ] as const)('never sends the token of %s', async (_name, stored) => {
    const launch = issue(owner, 0);
    await signIn(launch, 'hpr1.sign-in-a.0');
    const { client } = await startSession(launch);
    advanceOneDay();
    const other = issue(stored, 0);
    await signIn(other, 'hpr1.other.0');
    await expect(client.listPendingMessageQueueV2LocalIds()).rejects.toBeDefined();
    expect(home.sent('/pending').length).toBeGreaterThan(0);
    expect(home.sent('/pending').every(request => request.token === launch && request.status === 401)).toBe(true);
    expect(home.requests.some(request => request.token === other)).toBe(false);
  });

  it('lets a revoked sign-in fail once per call instead of retrying it', async () => {
    const launch = issue(owner, 0);
    await signIn(launch, 'hpr1.sign-in-a.0');
    const { client } = await startSession(launch);
    advanceOneDay();
    home.revoked.add(owner.signInId);
    const { default: axios } = await import('@/api/client/credentialAxios');
    await expect(axios.get(`${home.url}/v1/one/pending`, { headers: { Authorization: `Bearer ${launch}` } })).rejects.toBeDefined();
    expect(home.sent('/one/pending')).toEqual([{ path: '/v1/one/pending', token: launch, status: 401 }]);
    expect(home.sent('/refresh-credential')).toHaveLength(1);
    await expect(client.listPendingMessageQueueV2LocalIds()).rejects.toBeDefined();
  });

  /** A Session started for another person, with someone else signed in on this Machine. */
  async function startRequesterSession() {
    const { createRequesterSessionCredentialCustody } = await import('@/daemon/sessionEncryption/requesterSessionCredentials');
    const { runInHostedSessionScope } = await import('@/agent/runtime/lifecycle/hostedSessionScope');
    const { configuration } = await import('@/configuration');
    const machineOwner = issue({ account: 'account-b', signInId: 'sign-in-b' }, 0);
    await signIn(machineOwner, 'hpr1.machine-owner.0');
    // The daemon writes this file at birth and again when the person sends their sign-in again.
    const deliver = (token: string) => createRequesterSessionCredentialCustody({ happyHomeDir: configuration.happyHomeDir,
      sessionId: SESSION_ID, credentials: { token, encryption: null }, attribution: { serverId: configuration.activeServerId,
        accountId: owner.account, machineId: 'machine-b', installationId: 'installation-b' } });
    const launch = issue(owner, 0);
    const { path } = await deliver(launch);
    const inSession = <T>(work: () => Promise<T>) => runInHostedSessionScope({ environment: {
      HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: path, HAPPIER_SESSION_REQUESTER_SESSION_ID: SESSION_ID } }, work);
    const { client } = await inSession(() => startSession(launch));
    const neverBorrowed = () => {
      expect(home.requests.some(request => request.token === machineOwner)).toBe(false);
      expect(home.requests.filter(request => request.path.startsWith('/v1/auth/'))).toEqual([]);
    };
    return { launch, deliver, call: () => inSession(() => client.listPendingMessageQueueV2LocalIds()), neverBorrowed };
  }

  it('sends a requester Session the renewed sign-in its own private file holds', async () => {
    const { deliver, call, neverBorrowed } = await startRequesterSession();
    const renewed = issue(owner, 1, Date.now() + 2 * DAY_MS);
    await deliver(renewed);
    advanceOneDay();

    await expect(call()).resolves.toEqual(['queued-1']);
    expect(home.sent('/pending').at(-1)?.token).toBe(renewed);
    neverBorrowed();
  });

  it('never sends a requester Session another sign-in, nor the Machine’s', async () => {
    const { launch, deliver, call, neverBorrowed } = await startRequesterSession();
    await deliver(issue({ ...owner, signInId: 'later-sign-in' }, 0, Date.now() + 2 * DAY_MS));
    advanceOneDay();

    await expect(call()).rejects.toBeDefined();
    expect(home.sent('/pending').length).toBeGreaterThan(0);
    expect(home.sent('/pending').every(request => request.token === launch)).toBe(true);
    neverBorrowed();
  });

  it('swaps only for its own Home, and only while one of its Sessions is open', async () => {
    const elsewhere = await startHome();
    closing.push(() => elsewhere.close());
    const launch = issue(owner, 0);
    await signIn(launch, 'hpr1.sign-in-a.0');
    const first = await startSession(launch);
    const second = await startSession(launch);
    advanceOneDay();
    const { default: axios } = await import('@/api/client/credentialAxios');
    const call = (url: string) => axios.get(`${url}/v1/one/pending`, { headers: { Authorization: `Bearer ${launch}` }, validateStatus: () => true });
    expect((await call(elsewhere.url)).status).toBe(401);
    expect(elsewhere.requests.map(request => request.token)).toEqual([launch]);

    await first.close();
    expect((await call(home.url)).status).toBe(200);
    await second.close();
    expect((await call(home.url)).status).toBe(401);
    expect(home.sent('/one/pending').at(-1)?.token).toBe(launch);
  });

  it('lets a cancelled call stop waiting without cancelling the renewal others share', async () => {
    const launch = issue(owner, 0);
    await signIn(launch, 'hpr1.sign-in-a.0');
    await startSession(launch);
    advanceOneDay();
    const { default: axios } = await import('@/api/client/credentialAxios');
    const release = home.holdRenewals();
    const cancel = new AbortController();
    const headers = { Authorization: `Bearer ${launch}` };
    const cancelled = axios.get(`${home.url}/v1/cancelled/pending`, { headers, signal: cancel.signal });
    const kept = axios.get(`${home.url}/v1/kept/pending`, { headers });
    cancel.abort();
    await expect(cancelled).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    release();
    expect((await kept).status).toBe(200);
    expect(home.sent('/cancelled/pending')).toHaveLength(0);
    expect(home.sent('/refresh-credential')).toHaveLength(1);
  });

  it('keeps the sign-in alive when two processes renew it at once', async () => {
    const launch = issue(owner, 0);
    await signIn(launch, 'hpr1.sign-in-a.0');
    const release = home.holdRenewals();
    // Each module graph stands for one process: no shared memory, one credential file.
    const processes: Array<() => Promise<number>> = [];
    for (let index = 0; index < 2; index += 1) {
      vi.resetModules();
      await startSession(launch);
      const { default: axios } = await import('@/api/client/credentialAxios');
      processes.push(async () => (await axios.get(`${home.url}/v1/p${index}/pending`,
        { headers: { Authorization: `Bearer ${launch}` }, validateStatus: () => true })).status);
    }
    advanceOneDay();
    const first = Promise.all(processes.map(call => call()));
    release();
    expect(await first).toEqual([200, 200]);
    advanceOneDay();
    expect([await processes[0]!(), await processes[1]!()]).toEqual([200, 200]);
    expect(home.revoked.size).toBe(0);
  });
});
