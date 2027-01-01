import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { applyEnvValues, restoreEnvValues, snapshotEnvValues } from '@/testkit/env/envSnapshot';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

const token = (exp: number) => `e30.${Buffer.from(JSON.stringify({ sub: 'account', sid: 'sign-in', session: 'paired-terminal', exp })).toString('base64url')}.signature`;

describe('stored CLI refresh credential', () => {
  const env = snapshotEnvValues(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
  let home: string;
  beforeEach(async () => {
    home = await createTempDir('happier-cli-renew-');
    applyEnvValues({ HAPPIER_HOME_DIR: home });
    vi.resetModules();
  });
  afterEach(async () => {
    restoreEnvValues(env);
    vi.resetModules();
    await removeTempDir(home);
  });

  it.each(['ready', 'refused', 'away', 'forbidden'] as const)('handles an early refusal with a saved sign-in (%s)', async (mode) => {
    const now = Math.floor(Date.now() / 1000);
    const old = token(now + 3600);
    const next = token(now + 86400);
    let renewals = 0;
    let available = mode !== 'away';
    const homeServer = createServer((request, response) => {
      const reply = (status: number, body: unknown) =>
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (request.url === '/v1/auth/refresh-credential') {
        renewals++;
        if (!available) return request.socket.destroy();
        if (mode === 'refused') return reply(401, { error: 'invalid_refresh_credential' });
        return reply(200, { token: next, refreshCredential: 'hpr1.signin.next' });
      }
      if (request.headers.authorization === `Bearer ${next}`) return reply(200, { id: 'account' });
      return reply(mode === 'forbidden' ? 403 : 401, { error: 'invalid_token' });
    });
    await new Promise<void>(resolve => homeServer.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(homeServer.address() as AddressInfo).port}`;
    applyEnvValues({ HAPPIER_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin, HAPPIER_ACTIVE_SERVER_ID: 'refusal-home' });
    vi.resetModules();
    try {
      const { readStoredCredentials, writeCredentialsTokenOnly } = await import('@/persistence');
      const { resolveActiveServerAuthReadiness } = await import('./resolveActiveServerAuthReadiness');
      const { createAccountSessionClientTransport } = await import('@/api/client/createAccountSessionClientTransport');
      const { default: axios } = await import('@/api/client/credentialAxios');
      await writeCredentialsTokenOnly({ token: old, refreshCredential: 'hpr1.signin.old' });

      const session = createAccountSessionClientTransport(old);
      const release = session.holdSignIn?.();
      const sessionRequest = () => axios.get(`${origin}/v1/session-fixture`, {
        headers: { Authorization: `Bearer ${old}` },
      }).then(response => response.status, error => error.response?.status ?? error.code);
      try {
        expect((await resolveActiveServerAuthReadiness({ preview: true })).authenticated).toBe(false);
        expect(renewals).toBe(0);
        if (mode === 'ready') {
          const [first, second, readiness] = await Promise.all([
            sessionRequest(), sessionRequest(), resolveActiveServerAuthReadiness(),
          ]);
          expect([first, second, readiness.authenticated]).toEqual([200, 200, true]);
          expect(renewals).toBe(1);
          expect(await session.resolveToken?.() === next).toBe(true);
        } else {
          const readiness = await resolveActiveServerAuthReadiness();
          expect(readiness.credentialState).toBe(mode === 'away' ? 'unknown' : 'invalid');
          expect((await readStoredCredentials())?.token === old).toBe(true);
          if (mode === 'away') {
            available = true;
            expect(await sessionRequest()).toBe(200);
            expect(renewals).toBe(2);
          } else {
            expect(await sessionRequest()).toBe(mode === 'refused' ? 401 : 403);
            expect((await resolveActiveServerAuthReadiness()).credentialState).toBe('invalid');
            if (mode === 'refused') {
              vi.useFakeTimers({ toFake: ['Date'] });
              try {
                vi.setSystemTime((now + 7200) * 1000);
                expect((await resolveActiveServerAuthReadiness()).credentialState).toBe('invalid');
              } finally {
                vi.useRealTimers();
              }
            }
            expect(renewals).toBe(mode === 'refused' ? 1 : 0);
          }
        }
      } finally {
        release?.();
      }
    } finally {
      await new Promise<void>(resolve => { homeServer.close(() => resolve()); homeServer.closeAllConnections(); });
    }
  }, 60_000);

  it('reconnects a running Machine socket with the same Machine ID after an early refusal', async () => {
    const { Server: SocketIoServer } = await import('socket.io');
    const now = Math.floor(Date.now() / 1000);
    const old = token(now + 3600);
    const next = token(now + 86400);
    let refuse = false;
    let renewals = 0;
    let lastMachine: unknown;
    const homeServer = createServer((request, response) => {
      if (request.url !== '/v1/auth/refresh-credential') {
        response.writeHead(404).end();
        return;
      }
      renewals++;
      response.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ token: next, refreshCredential: 'hpr1.signin.next' }));
    });
    const sockets = new SocketIoServer(homeServer, { path: '/v1/updates/' });
    sockets.use((socket, nextMiddleware) => {
      if (refuse && socket.handshake.auth.token !== next) {
        nextMiddleware(Object.assign(new Error('invalid-token'), { data: { statusCode: 401, error: 'invalid-token' } }));
      } else {
        lastMachine = socket.handshake.auth.machineId;
        nextMiddleware();
      }
    });
    await new Promise<void>(resolve => homeServer.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(homeServer.address() as AddressInfo).port}`;
    applyEnvValues({ HAPPIER_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin, HAPPIER_ACTIVE_SERVER_ID: 'refusal-home' });
    vi.resetModules();
    try {
      const { writeCredentialsTokenOnly } = await import('@/persistence');
      const { createMachineSocketTransport } = await import('@/api/machine/connection/createMachineSocketTransport');
      await writeCredentialsTokenOnly({ token: old, refreshCredential: 'hpr1.signin.old' });
      const { transport } = createMachineSocketTransport({
        token: old, machineId: 'same-machine', serverUrl: origin, transports: ['websocket'], env: {},
      });
      try {
        await transport.connect();
        await transport.disconnect({ intentional: true });
        refuse = true;
        await transport.connect();
        expect(lastMachine).toBe('same-machine');
        expect(renewals).toBe(1);
      } finally {
        await transport.destroy();
      }
    } finally {
      homeServer.closeAllConnections();
      await sockets.close();
    }
  }, 60_000);

  it('silently rotates a paired daemon after 60 days and preserves its private file', async () => {
    const { configuration } = await import('@/configuration');
    const { readStoredCredentials, writeCredentialsTokenOnly } = await import('@/persistence');
    const { renewStoredCredentialsForActiveHome } = await import('./refreshStoredCredentials');
    const old = token(Math.floor(Date.now() / 1000) - 60 * 24 * 60 * 60);
    const next = token(Math.floor(Date.now() / 1000) + 24 * 60 * 60);
    await writeCredentialsTokenOnly({ token: old, refreshCredential: 'hpr1.signin.old' });
    const requests: Array<{ path: string; headers: Headers; body: unknown }> = [];
    const result = await renewStoredCredentialsForActiveHome({
      request: async (path, init) => {
        requests.push({ path, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
        return Response.json({ token: next, refreshCredential: 'hpr1.signin.next' });
      },
    });
    expect(result?.token).toBe(next);
    expect(requests).toMatchObject([{ path: '/v1/auth/refresh-credential', body: { refreshCredential: 'hpr1.signin.old' } }]);
    expect(requests[0]?.headers.has('Authorization')).toBe(false);
    await expect(readStoredCredentials()).resolves.toMatchObject({ token: next, refreshCredential: 'hpr1.signin.next',
      encryption: null, credentialProvenance: 'stored_session' });
    if (process.platform !== 'win32') expect((await stat(configuration.privateKeyFile)).mode & 0o077).toBe(0);
  });

  it.each(['abort', 'deadline'] as const)('keeps the saved bearer when paired bootstrap transport stalls (%s)', async (cause) => {
    const { readStoredCredentials, writeCredentialsTokenOnly } = await import('@/persistence');
    const { renewStoredCredentialsForActiveHome } = await import('./refreshStoredCredentials');
    const old = token(Math.floor(Date.now() / 1000) + 3600);
    await writeCredentialsTokenOnly({ token: old });
    const controller = new AbortController();
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => { requestStarted = resolve; });
    const pending = renewStoredCredentialsForActiveHome({
      signal: controller.signal,
      timeoutMs: cause === 'deadline' ? 1_000 : 5_000,
      request: async (_path, init) => await new Promise<Response>((_resolve, reject) => {
        requestStarted();
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }),
    });
    await started;
    if (cause === 'abort') controller.abort();
    const result = await Promise.race([pending, new Promise<'stalled'>((resolve) => setTimeout(() => resolve('stalled'), 1_500))]);
    expect(result).not.toBe('stalled');
    expect(result).toMatchObject({ token: old });
    await expect(readStoredCredentials()).resolves.toMatchObject({ token: old });
  });

  it('renews an expired stored sign-in before a one-shot API client uses it', async () => {
    const { readStoredCredentials, writeCredentialsTokenOnly } = await import('@/persistence');
    const { ApiClient } = await import('@/api/api');
    const old = token(Math.floor(Date.now() / 1000) - 60 * 24 * 60 * 60);
    const next = token(Math.floor(Date.now() / 1000) + 24 * 60 * 60);
    await writeCredentialsTokenOnly({ token: old, refreshCredential: 'hpr1.signin.old' });
    const request = vi.fn(async () => Response.json({ token: next, refreshCredential: 'hpr1.signin.next' }));
    vi.stubGlobal('fetch', request);
    try {
      const current = await readStoredCredentials();
      expect(current).not.toBeNull();
      const api = await ApiClient.create(current!);
      const refreshed = await readStoredCredentials();
      expect(refreshed).toMatchObject({ token: next, refreshCredential: 'hpr1.signin.next' });
      expect(request).toHaveBeenCalledOnce();
      expect(await api.forCredentials(refreshed!)).toBe(api);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 180_000);

  it('bootstraps a token-only one-shot API client before the bearer expires', async () => {
    const { readStoredCredentials, writeCredentialsTokenOnly } = await import('@/persistence');
    const { ApiClient } = await import('@/api/api');
    const old = token(Math.floor(Date.now() / 1000) + 3600);
    const next = token(Math.floor(Date.now() / 1000) + 86400);
    await writeCredentialsTokenOnly({ token: old });
    const request = vi.fn(async (_url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${old}`);
      return Response.json({ token: next, refreshCredential: 'hpr1.signin.first' });
    });
    vi.stubGlobal('fetch', request);
    try {
      const current = await readStoredCredentials();
      const api = await ApiClient.create(current!);
      const refreshed = await readStoredCredentials();
      expect(refreshed).toMatchObject({ token: next, refreshCredential: 'hpr1.signin.first' });
      expect(request).toHaveBeenCalledOnce();
      expect(await api.forCredentials(refreshed!)).toBe(api);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 180_000);

  it.each(['active', 'ended', 'non-expiring'] as const)('resolves readiness with a missing renewal credential (%s)', async (signIn) => {
    const { readStoredCredentials, writeCredentialsLegacy } = await import('@/persistence');
    const { resolveActiveServerAuthReadiness } = await import('./resolveActiveServerAuthReadiness');
    const now = Math.floor(Date.now() / 1000);
    const old = signIn === 'non-expiring'
      ? `e30.${Buffer.from(JSON.stringify({ sub: 'account', sid: 'sign-in', session: 'paired-terminal' })).toString('base64url')}.signature`
      : token(now + 3600);
    const next = token(now + 86400);
    const refreshCredential = 'hpr1.signin.first';
    await writeCredentialsLegacy({ token: old, secret: new Uint8Array(32).fill(5) });
    const bootstrapBearers: (string | null)[] = [];
    vi.stubGlobal('fetch', async (...args: ConstructorParameters<typeof Request>) => {
      const request = new Request(...args);
      const authorization = request.headers.get('authorization');
      switch (new URL(request.url).pathname) {
        case '/v1/auth/refresh/bootstrap':
          bootstrapBearers.push(authorization);
          return signIn === 'active' ? Response.json({ token: next, refreshCredential })
            : Response.json({ error: 'invalid_refresh_credential' }, { status: 401 });
        case '/v1/account/profile':
          return signIn !== 'ended' && (authorization === `Bearer ${old}` || authorization === `Bearer ${next}`)
            ? Response.json({ id: 'account' })
            : Response.json({ error: 'not_authenticated' }, { status: 401 });
        default:
          throw new Error('Unexpected fixture fetch target');
      }
    });
    try {
      const readiness = await resolveActiveServerAuthReadiness();
      expect(readiness).toMatchObject(signIn === 'ended'
        ? { authenticated: false, credentialState: 'invalid', credentialReason: 'not_authenticated' }
        : { authenticated: true, credentialState: 'valid' });
      const stored = await readStoredCredentials();
      expect(stored?.token).toBe(signIn === 'active' ? next : old);
      expect(stored?.refreshCredential).toBe(signIn === 'active' ? refreshCredential : undefined);
      expect(bootstrapBearers).toEqual(signIn === 'non-expiring' ? [] : [`Bearer ${old}`]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not replace a newer credential committed while a refresh request is in flight', async () => {
    const { readStoredCredentials, writeCredentialsTokenOnly } = await import('@/persistence');
    const { renewStoredCredentialsForActiveHome } = await import('./refreshStoredCredentials');
    const old = token(Math.floor(Date.now() / 1000) - 60);
    const other = token(Math.floor(Date.now() / 1000) + 3600);
    await writeCredentialsTokenOnly({ token: old, refreshCredential: 'hpr1.signin.old' });
    const result = await renewStoredCredentialsForActiveHome({ request: async () => {
      await writeCredentialsTokenOnly({ token: other, refreshCredential: 'hpr1.signin.other' });
      return Response.json({ token: token(Math.floor(Date.now() / 1000) + 86400), refreshCredential: 'hpr1.signin.stale' });
    } });
    expect(result?.token).toBe(other);
    await expect(readStoredCredentials()).resolves.toMatchObject({ token: other, refreshCredential: 'hpr1.signin.other' });
  });

  it('claims a separate refresh credential from a still-valid paired bearer on first use', async () => {
    const { readStoredCredentials, writeCredentialsTokenOnly } = await import('@/persistence');
    const { renewStoredCredentialsForActiveHome } = await import('./refreshStoredCredentials');
    const old = token(Math.floor(Date.now() / 1000) + 3600);
    const next = token(Math.floor(Date.now() / 1000) + 86400);
    await writeCredentialsTokenOnly({ token: old });
    let authorization: string | null = null;
    const result = await renewStoredCredentialsForActiveHome({ request: async (path, init) => {
      expect(path).toBe('/v1/auth/refresh/bootstrap');
      authorization = new Headers(init.headers).get('Authorization');
      return Response.json({ token: next, refreshCredential: 'hpr1.signin.first' });
    } });
    expect(authorization).toBe(`Bearer ${old}`);
    expect(result?.refreshCredential).toBe('hpr1.signin.first');
    await expect(readStoredCredentials()).resolves.toMatchObject({ token: next, refreshCredential: 'hpr1.signin.first' });
  });
  it('keeps an email sign-in that saved its recovery key renewable, with all its encryption material', async () => {
    const { readStoredCredentials, writeCredentialsLegacy } = await import('@/persistence');
    const { renewStoredCredentialsForActiveHome } = await import('./refreshStoredCredentials');
    const nowS = Math.floor(Date.now() / 1000);
    // A password sign-in to an encrypted Account gets a 30-day token; here it is about to end.
    const old = token(nowS + 60);
    const issued = [token(nowS + 120), token(nowS + 24 * 60 * 60)];
    const material = { secret: new Uint8Array(32).fill(5), recoveryLocator: new Uint8Array(32).fill(6), legacyContentKey: new Uint8Array(32).fill(7) };
    await writeCredentialsLegacy({ token: old, ...material });
    const paths: string[] = [];
    const request = async (path: string) => {
      paths.push(path);
      return Response.json({ token: issued[paths.length - 1], refreshCredential: `hpr1.signin.${paths.length}` });
    };
    await renewStoredCredentialsForActiveHome({ request });
    await renewStoredCredentialsForActiveHome({ request });
    await renewStoredCredentialsForActiveHome({ request });
    expect(paths).toEqual(['/v1/auth/refresh/bootstrap', '/v1/auth/refresh-credential']);
    await expect(readStoredCredentials()).resolves.toMatchObject({
      token: issued[1], refreshCredential: 'hpr1.signin.2', encryption: { type: 'legacy', ...material },
    });
  });

  it('leaves a recovery-key sign-in without an end date as it is', async () => {
    const { readStoredCredentials, writeCredentialsLegacy } = await import('@/persistence');
    const { renewStoredCredentialsForActiveHome } = await import('./refreshStoredCredentials');
    const lasting = `e30.${Buffer.from(JSON.stringify({ sub: 'account', sid: 'sign-in', session: 'paired-terminal' })).toString('base64url')}.signature`;
    await writeCredentialsLegacy({ token: lasting, secret: new Uint8Array(32).fill(5) });
    const request = vi.fn(async () => Response.json({}));
    await expect(renewStoredCredentialsForActiveHome({ request })).resolves.toMatchObject({ token: lasting });
    expect(request).not.toHaveBeenCalled();
    await expect(readStoredCredentials()).resolves.toMatchObject({ token: lasting });
  });

  it('upgrades a retained terminal on reconnect and keeps the selected Machine and encryption material', async () => {
    const { ACCOUNT_MACHINE_REFRESH_BOOTSTRAP_HTTP_PATH_V1 } = await import('@happier-dev/protocol/auth/refreshCredential');
    const { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } = await import('@happier-dev/protocol');
    const { randomUUID, createHash } = await import('node:crypto');
    const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
    const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
    const { readStoredCredentials, writeCredentialsLegacy } = await import('@/persistence');
    const { renewStoredCredentialsForActiveHome } = await import('./refreshStoredCredentials');
    const issue = (claims: object) => `e30.${Buffer.from(JSON.stringify({ sub: 'account', ...claims })).toString('base64url')}.signature`;
    const old = issue({ session: 'released-pairing' });
    const machineId = randomUUID();
    const identity = await readOrCreateInstallationIdentity();
    await updateMachineRegistration(() => ({ machineId, accountId: 'account' }));
    const secret = new Uint8Array(32).fill(5);
    await writeCredentialsLegacy({ token: old, secret });

    const next = issue({
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
      predecessorMachine: { machineId, installationId: identity.installationId },
    });
    const request = vi.fn(async (path: string, init: RequestInit) => {
      expect(path).toBe(ACCOUNT_MACHINE_REFRESH_BOOTSTRAP_HTTP_PATH_V1);
      expect(JSON.parse(String(init.body))).toEqual({
        legacyCredentialDigest: createHash('sha256').update(old).digest('base64url'),
      });
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe(`Bearer ${old}`);
      const signed = headers.get(PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1);
      expect(JSON.parse(Buffer.from(signed!, 'base64url').toString('utf8')).proof).toMatchObject({
        machineId, installationId: identity.installationId, path,
      });
      return Response.json({ token: next });
    });
    await expect(renewStoredCredentialsForActiveHome({ request })).resolves.toMatchObject({ token: next });
    await expect(readStoredCredentials()).resolves.toMatchObject({ token: next, encryption: { type: 'legacy', secret } });
    await expect(renewStoredCredentialsForActiveHome({ request })).resolves.toMatchObject({ token: next });
    expect(request).toHaveBeenCalledOnce();
  });

  it('lets a live Session reuse its rotated sign-in without adopting another Account', async () => {
    const { writeCredentialsTokenOnly } = await import('@/persistence');
    const { createAccountSessionClientTransport } = await import('@/api/client/createAccountSessionClientTransport');
    const issue = (subject: string, signInId: string, generation: number) => `e30.${Buffer.from(JSON.stringify({ sub: subject,
      sid: signInId, generation, session: 'paired-terminal', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.signature`;
    const original = issue('account-a', 'sign-in-a', 0);
    const rotated = issue('account-a', 'sign-in-a', 1);
    const other = issue('account-b', 'sign-in-b', 0);
    await writeCredentialsTokenOnly({ token: original, refreshCredential: 'hpr1.signin.first' });
    const transport = createAccountSessionClientTransport(original);
    await writeCredentialsTokenOnly({ token: rotated, refreshCredential: 'hpr1.signin.next' });
    await expect(transport.resolveToken?.()).resolves.toBe(rotated);
    await writeCredentialsTokenOnly({ token: other, refreshCredential: 'hpr1.other' });
    await expect(transport.resolveToken?.()).resolves.toBe(original);
  });

  it.each(['sign-in check', 'key removal question'] as const)('renews an idle recovery-key sign-in before the %s', async (reader) => {
    const next = token(Math.floor(Date.now() / 1000) + 24 * 60 * 60);
    const home = createServer((request, response) => {
      const signedIn = request.headers.authorization === `Bearer ${next}`;
      const answer = request.url === '/v1/auth/refresh-credential' ? { token: next, refreshCredential: 'hpr1.signin.next' }
        : signedIn && request.url?.startsWith('/v1/account/profile') ? { id: 'account' }
          : signedIn && request.url === '/v1/account/security' ? { v: 1, encryptionMode: 'e2ee', nativeEmail: 'ada@example.test',
            password: { status: 'enrolled', revision: 1 } } : null;
      response.writeHead(answer ? 200 : signedIn ? 404 : 401, { 'content-type': 'application/json' }).end(JSON.stringify(answer ?? {}));
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(home.address() as AddressInfo).port}`;
    applyEnvValues({ HAPPIER_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin, HAPPIER_ACTIVE_SERVER_ID: 'idle-home' });
    vi.resetModules();
    try {
      const { readStoredCredentials, writeCredentialsLegacy } = await import('@/persistence');
      const secret = new Uint8Array(32).fill(7);
      await writeCredentialsLegacy({ token: token(Math.floor(Date.now() / 1000) - 60), refreshCredential: 'hpr1.signin.old', secret });
      if (reader === 'sign-in check') {
        // `auth login` deletes a sign-in this check calls rejected, and the recovery key with it.
        const { resolveActiveServerAuthReadiness } = await import('./resolveActiveServerAuthReadiness');
        expect(await resolveActiveServerAuthReadiness()).toMatchObject({ credentialState: 'valid', unusableReason: null });
      } else {
        const { confirmSignInRemoval } = await import('@/cli/commands/auth/confirmSignInRemoval');
        // The password also opens these keys, so there is nothing to ask.
        expect(await confirmSignInRemoval({ serverIds: ['idle-home'], yes: false, json: true, question: 'Remove?' })).toBe(true);
      }
      expect(await readStoredCredentials()).toMatchObject({ token: next, encryption: { type: 'legacy', secret } });
    } finally {
      await new Promise<void>(resolve => { home.close(() => resolve()); home.closeAllConnections(); });
    }
  }, 60_000);
});
