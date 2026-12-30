import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthStatusEnvelopeSchema, deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol';

import { configuration, reloadConfiguration } from '@/configuration';
import {
  updateSettings,
  writeDaemonState,
  writeCredentialsDataKey,
  writeCredentialsTokenOnly,
} from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

import { handleAuthCommand } from '../auth';

const envKeys = ['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID'] as const;
let envScope = createEnvKeyScope(envKeys);

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('happier auth status --json', () => {
  it('prints a not_authenticated JSON envelope when no credentials exist', async () => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await withTempDir('happier-auth-status-json-missing-', async (home) => {
        const output = captureConsoleText();

        try {
          envScope.patch({ HAPPIER_HOME_DIR: home });
          reloadConfiguration();

          await handleAuthCommand(['status', '--json']);

          const parsed = JSON.parse(output.text().trim()) as {
            v: number;
            ok: boolean;
            kind: string;
            error?: { code?: string; credentialState?: string };
          };
          expect(parsed.v).toBe(1);
          expect(parsed.ok).toBe(false);
          expect(parsed.kind).toBe('auth_status');
          expect(parsed.error?.code).toBe('not_authenticated');
          expect(parsed.error?.credentialState).toBe('missing');
          expect(process.exitCode).toBe(1);
        } finally {
          output.restore();
        }
      });
    } finally {
      envScope.restore();
      envScope = createEnvKeyScope(envKeys);
      reloadConfiguration();
      process.exitCode = prevExitCode;
    }
  });

  it.each(['valid', 'revoked'] as const)('reports the retained sign-in after the refresh owner runs (%s)', async (refresh) => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await withTempDir('happier-auth-status-retained-', async home => {
        const output = captureConsoleText();
        try {
          const origin = 'http://127.0.0.1:39123';
          envScope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: origin,
            HAPPIER_WEBAPP_URL: origin, HAPPIER_ACTIVE_SERVER_ID: 'stack_retained__id_default' });
          reloadConfiguration();
          const tokenAt = (offset: number) => `e30.${Buffer.from(JSON.stringify({
            sub: 'account', sid: 'sign-in', exp: Math.floor(Date.now() / 1000) + offset,
            provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
          })).toString('base64url')}.fixture`;
          const current = tokenAt(3600);
          await writeCredentialsTokenOnly({ token: tokenAt(-300), refreshCredential: 'hpr1.signin.fixture' });
          let refreshRequests = 0;
          vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
            if (String(url) === `${origin}/v1/auth/refresh-credential`) {
              refreshRequests += 1;
              return refresh === 'valid'
                ? Response.json({ token: current, refreshCredential: 'hpr1.signin.rotated' })
                : Response.json({ error: 'invalid_refresh_credential' }, { status: 401 });
            }
            if (String(url).startsWith(`${origin}/v1/account/profile`)) {
              return new Headers(init?.headers).get('Authorization') === `Bearer ${current}`
                ? Response.json({ id: 'account' })
                : new Response(null, { status: 401 });
            }
            return new Response(null, { status: 404 });
          }));
          await handleAuthCommand(['status', '--json']);
          const raw = output.text().trim();
          const result: unknown = JSON.parse(raw);
          if (refresh === 'valid') {
            expect(AuthStatusEnvelopeSchema.parse(result)).toMatchObject({ ok: true, data: { authenticated: true, accountId: 'account' } });
          } else {
            expect(result).toMatchObject({ ok: false, error: { code: 'not_authenticated', credentialState: 'invalid' } });
          }
          expect(raw.includes(current)).toBe(false);
          expect(refreshRequests).toBe(1);
        } finally {
          output.restore();
        }
      });
    } finally {
      envScope.restore();
      envScope = createEnvKeyScope(envKeys);
      reloadConfiguration();
      process.exitCode = prevExitCode;
    }
  });

  it('tells a signed-in computer that is not registered yet to start its daemon', async () => {
    try {
      await withTempDir('happier-auth-status-unregistered-', async (home) => {
        const output = captureConsoleText();
        try {
          envScope.patch({ HAPPIER_HOME_DIR: home });
          reloadConfiguration();
          vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url) => String(url).includes('/v1/account/profile')
            ? Response.json({ id: 'account-1' }) : new Response(null, { status: 404 })));
          await writeCredentialsTokenOnly({ token: `header.${Buffer.from(JSON.stringify({ sub: 'account-1',
            provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature` });

          await handleAuthCommand(['status']);

          const text = output.text();
          expect(text).toContain('Machine not registered');
          expect(text).toContain('happier daemon start');
          expect(text).not.toContain('auth login --force');
        } finally {
          output.restore();
        }
      });
    } finally {
      envScope.restore();
      envScope = createEnvKeyScope(envKeys);
      reloadConfiguration();
    }
  });

  it('prints the token account ID in an auth_status JSON envelope without including the bearer token', async () => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await withTempDir('happier-auth-status-json-ok-', async (home) => {
        const output = captureConsoleText();

        try {
          envScope.patch({ HAPPIER_HOME_DIR: home });
          reloadConfiguration();
          const accountResponse = Promise.withResolvers<Response>();
          const homeRequested = vi.fn();
          const daemonRequested = vi.fn();
          vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
            if ((url instanceof Request ? url.url : String(url)).endsWith('/ping')) {
              daemonRequested();
              return Response.json({ status: 'ok' });
            }
            homeRequested();
            return accountResponse.promise;
          }));

          const machineKey = new Uint8Array(32).fill(8);
          const token = `header.${Buffer.from(JSON.stringify({
            sub: 'account-1',
            provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
          })).toString('base64url')}.signature`;
          await writeCredentialsDataKey({
            token,
            publicKey: deriveBoxPublicKeyFromSeed(machineKey),
            machineKey,
          });
          await updateMachineRegistration(registration => ({
            ...registration,
            machineId: 'mid_123',
            confirmedByServer: true,
          }));

          writeDaemonState({
            pid: process.pid,
            httpPort: 31234,
            startedAt: Date.now(),
            startedWithCliVersion: 'test',
            controlToken: 'status-fixture-daemon',
          });

          await import('@/daemon/controlClient');
          const command = handleAuthCommand(['status', '--json']);
          try {
            await vi.waitFor(() => expect(homeRequested).toHaveBeenCalledOnce(), { timeout: 45_000 });
            await vi.waitFor(() => expect(daemonRequested).toHaveBeenCalledOnce(), { timeout: 4_000 });
          } finally {
            accountResponse.resolve(Response.json({ id: 'account-1' }));
            await command;
          }

          const raw = output.text().trim();
          const parsed = JSON.parse(raw) as {
            ok: boolean;
            kind: string;
            data?: { authenticated?: boolean; accountId?: string | null; machineId?: string; daemonRunning?: boolean; token?: string; serverId?: string };
          };
          expect(parsed.ok).toBe(true);
          expect(parsed.kind).toBe('auth_status');
          expect(parsed.data?.authenticated).toBe(true);
          expect(parsed.data?.accountId).toBe('account-1');
          expect(parsed.data?.machineId).toBe('mid_123');
          expect(parsed.data?.daemonRunning).toBe(true);
          expect(parsed.data?.serverId).toBe(configuration.activeServerId);
          expect(parsed.data?.token).toBeUndefined();
          expect(raw).not.toContain(token);
          expect(process.exitCode).toBe(0);
        } finally {
          output.restore();
        }
      });
    } finally {
      envScope.restore();
      envScope = createEnvKeyScope(envKeys);
      reloadConfiguration();
      process.exitCode = prevExitCode;
    }
  }, 120_000);

  it('reports token-only credentials as authenticated without fabricating encryption material', async () => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await withTempDir('happier-auth-status-json-token-only-', async (home) => {
        const output = captureConsoleText();

        try {
          envScope.patch({ HAPPIER_HOME_DIR: home });
          reloadConfiguration();
          vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'plain-account' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })));

          await writeCredentialsTokenOnly({ token: 'token_plain_account' });

          await handleAuthCommand(['status', '--json']);

          const raw = output.text().trim();
          const parsed = AuthStatusEnvelopeSchema.parse(JSON.parse(raw));
          expect(parsed.ok).toBe(true);
          expect(parsed.kind).toBe('auth_status');
          expect(parsed.data.authenticated).toBe(true);
          expect(parsed.data.accountId).toBeNull();
          expect(parsed.data.encryption).toEqual({ type: 'none' });
          expect(parsed.data.token).toBeUndefined();
          expect(raw).not.toContain('token_plain_account');
          expect(process.exitCode).toBe(0);
        } finally {
          output.restore();
        }
      });
    } finally {
      envScope.restore();
      envScope = createEnvKeyScope(envKeys);
      reloadConfiguration();
      process.exitCode = prevExitCode;
    }
  });

  it('reports validation as unavailable without deleting or declaring stored credentials authenticated', async () => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await withTempDir('happier-auth-status-json-unknown-', async (home) => {
        const output = captureConsoleText();

        try {
          envScope.patch({ HAPPIER_HOME_DIR: home });
          reloadConfiguration();
          vi.stubGlobal('fetch', vi.fn(async () => {
            throw new Error('network unavailable');
          }));

          await writeCredentialsTokenOnly({ token: 'token_kept_offline' });

          await handleAuthCommand(['status', '--json']);

          const raw = output.text().trim();
          const parsed = JSON.parse(raw) as {
            ok: boolean;
            kind: string;
            error?: { code?: string };
            data?: { authenticated?: boolean; token?: string };
          };
          expect(parsed.ok).toBe(false);
          expect(parsed.kind).toBe('auth_status');
          expect(parsed.error?.code).toBe('auth_status_unavailable');
          expect(parsed.data?.authenticated).not.toBe(true);
          expect(raw).not.toContain('token_kept_offline');
          expect(process.exitCode).toBe(1);
        } finally {
          output.restore();
        }
      });
    } finally {
      envScope.restore();
      envScope = createEnvKeyScope(envKeys);
      reloadConfiguration();
      process.exitCode = prevExitCode;
    }
  });

  it('prints a not_authenticated JSON envelope when the selected server rejects the stored token', async () => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await withTempDir('happier-auth-status-json-invalid-token-', async (home) => {
        const output = captureConsoleText();
        const server = createServer((req, res) => {
          if (req.url !== '/v1/account/profile?projection=self') {
            res.statusCode = 404;
            res.end('not-found');
            return;
          }

          expect(req.headers.authorization).toBe('Bearer token_server_rejected');
          res.statusCode = 401;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ code: 'account-not-found', error: 'Invalid token' }));
        });

        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
        const address = server.address();
        if (!address || typeof address === 'string') {
          await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
          throw new Error('failed to resolve stub server address');
        }
        const serverUrl = `http://127.0.0.1:${address.port}`;

        try {
          envScope.patch({
            HAPPIER_HOME_DIR: home,
            HAPPIER_SERVER_URL: serverUrl,
            HAPPIER_WEBAPP_URL: serverUrl,
          });
          reloadConfiguration();

          const machineKey = new Uint8Array(32).fill(10);
          await writeCredentialsDataKey({
            token: 'token_server_rejected',
            publicKey: deriveBoxPublicKeyFromSeed(machineKey),
            machineKey,
          });
          await updateMachineRegistration(registration => ({
            ...registration,
            machineId: 'mid_rejected',
          }));

          await handleAuthCommand(['status', '--json']);

          const parsed = JSON.parse(output.text().trim()) as {
            v: number;
            ok: boolean;
            kind: string;
            error?: { code?: string; credentialState?: string };
          };
          expect(parsed.v).toBe(1);
          expect(parsed.ok).toBe(false);
          expect(parsed.kind).toBe('auth_status');
          expect(parsed.error?.code).toBe('not_authenticated');
          expect(parsed.error?.credentialState).toBe('invalid');
          expect(process.exitCode).toBe(1);
        } finally {
          await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
          output.restore();
        }
      });
    } finally {
      envScope.restore();
      envScope = createEnvKeyScope(envKeys);
      reloadConfiguration();
      process.exitCode = prevExitCode;
    }
  });

  it('honors --server-url passed after the subcommand (server selection) when resolving credentials', async () => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    const extendedEnvKeys = ['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID'] as const;
    const extendedScope = createEnvKeyScope(extendedEnvKeys);
    try {
      await withTempDir('happier-auth-status-json-server-url-', async (home) => {
        const output = captureConsoleText();
        try {
          extendedScope.patch({
            HAPPIER_HOME_DIR: home,
            HAPPIER_SERVER_URL: 'http://example.invalid',
            HAPPIER_ACTIVE_SERVER_ID: 'stale-host-active-server',
          });
          reloadConfiguration();
          const fetchMock = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
            expect(String(input)).toBe('https://api.happier.dev/v1/account/profile?projection=self');
            return new Response(JSON.stringify({ id: 'acc-selected-server' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          });
          vi.stubGlobal('fetch', fetchMock);

          const machineKey = new Uint8Array(32).fill(9);

          extendedScope.patch({
            HAPPIER_HOME_DIR: home,
            HAPPIER_SERVER_URL: 'https://api.happier.dev',
            HAPPIER_ACTIVE_SERVER_ID: undefined,
          });
          reloadConfiguration();
          await writeCredentialsDataKey({
            token: 'token_super_secret',
            publicKey: deriveBoxPublicKeyFromSeed(machineKey),
            machineKey,
          });

          extendedScope.patch({
            HAPPIER_HOME_DIR: home,
            HAPPIER_SERVER_URL: 'http://example.invalid',
            HAPPIER_ACTIVE_SERVER_ID: 'stale-host-active-server',
          });
          reloadConfiguration();

          await handleAuthCommand(['status', '--json', '--server-url', 'https://api.happier.dev']);

          const raw = output.text().trim();
          const parsed = JSON.parse(raw) as { ok: boolean; kind: string; data?: { authenticated?: boolean; token?: string } };
          expect(parsed.ok).toBe(true);
          expect(parsed.kind).toBe('auth_status');
          expect(parsed.data?.authenticated).toBe(true);
          expect(parsed.data?.token).toBeUndefined();
          expect(raw).not.toContain('token_super_secret');
          expect(fetchMock).toHaveBeenCalledTimes(1);
          expect(process.exitCode).toBe(0);
        } finally {
          output.restore();
        }
      });
    } finally {
      extendedScope.restore();
      reloadConfiguration();
      process.exitCode = prevExitCode;
    }
  });

  it('never forwards a Home-supplied error string into the JSON reply', async () => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await withTempDir('happier-auth-status-json-closed-reason-', async (home) => {
        const output = captureConsoleText();
        try {
          envScope.patch({ HAPPIER_HOME_DIR: home });
          reloadConfiguration();
          const daemonResponse = Promise.withResolvers<Response>();
          vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
            if ((url instanceof Request ? url.url : String(url)).endsWith('/ping')) {
              return daemonResponse.promise;
            }
            return Response.json({ code: 'Bearer leaked-home-text' }, { status: 500 });
          }));
          await writeCredentialsTokenOnly({ token: 'token_closed_reason' });
          writeDaemonState({
            pid: process.pid,
            httpPort: 31234,
            startedAt: Date.now(),
            startedWithCliVersion: 'test',
            controlToken: 'status-fixture-daemon',
          });

          await import('@/daemon/controlClient');
          const command = handleAuthCommand(['status', '--json']);
          try {
            await vi.waitFor(() => expect(output.text()).toContain('auth_status_unavailable'), { timeout: 1_000 });
          } finally {
            daemonResponse.resolve(Response.json({ status: 'ok' }));
            await command;
          }

          const raw = output.text().trim();
          expect(JSON.parse(raw)).toMatchObject({
            ok: false,
            kind: 'auth_status',
            error: { code: 'auth_status_unavailable', reason: 'http_error' },
          });
          expect(raw).not.toContain('leaked-home-text');
          expect(process.exitCode).toBe(1);
        } finally {
          output.restore();
        }
      });
    } finally {
      envScope.restore();
      envScope = createEnvKeyScope(envKeys);
      reloadConfiguration();
      process.exitCode = prevExitCode;
    }
  });

  it.each([
    ['missing provenance', {}],
    ['unknown provenance version', { provenance: { v: 99, kind: 'terminal', authority: 'account_automation' } }],
  ])('asks for sign-in again and keeps the credential file (%s)', async (_label, claims) => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await withTempDir('happier-auth-status-json-relogin-', async (home) => {
        const output = captureConsoleText();
        try {
          envScope.patch({ HAPPIER_HOME_DIR: home });
          reloadConfiguration();
          const fetchMock = vi.fn(async () => new Response(null, { status: 401 }));
          vi.stubGlobal('fetch', fetchMock);
          const payload = Buffer.from(JSON.stringify({ sub: 'account-a', ...claims })).toString('base64url');
          mkdirSync(dirname(configuration.privateKeyFile), { recursive: true });
          // cli-v0.2.28's legacy writer uses this exact field order and indentation.
          const stored = JSON.stringify({ secret: Buffer.alloc(32, 7).toString('base64'), token: `hdr.${payload}.sig` }, null, 2);
          writeFileSync(configuration.privateKeyFile, stored, 'utf8');

          await handleAuthCommand(['status', '--json']);

          const raw = output.text().trim();
          expect(JSON.parse(raw)).toMatchObject({
            ok: false,
            kind: 'auth_status',
            error: { code: 'not_authenticated', reason: 'cli_relogin_required' },
          });
          expect(raw).not.toContain(payload);
          expect(readFileSync(configuration.privateKeyFile, 'utf8')).toBe(stored);
          expect(fetchMock).not.toHaveBeenCalled();
          expect(process.exitCode).toBe(1);
        } finally {
          output.restore();
        }
      });
    } finally {
      envScope.restore();
      envScope = createEnvKeyScope(envKeys);
      reloadConfiguration();
      process.exitCode = prevExitCode;
    }
  });

  it('reports the saved Home refusing as another identity, without sending the stored bearer', async () => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    const homeEnvScope = createEnvKeyScope([...envKeys, 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL',
      'HAPPIER_HOME_CARRIER_POLICY'] as const);
    const authorizationHeaders: Array<string | undefined> = [];
    // The Home behind the saved descriptor's address now reports a different identity.
    const server = createServer((req, res) => {
      authorizationHeaders.push(req.headers.authorization);
      if (req.url !== '/v1/features') {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_replacement_home' } } }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const serverUrl = address && typeof address !== 'string' ? `http://127.0.0.1:${address.port}` : '';
    try {
      await withTempDir('happier-auth-status-json-home-refused-', async (home) => {
        const output = captureConsoleText();
        try {
          homeEnvScope.patch({
            HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
            HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined,
            HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_HOME_CARRIER_POLICY: 'automatic',
          });
          writeFileSync(join(home, 'settings.json'), JSON.stringify({
            schemaVersion: 5,
            onboardingCompleted: true,
            activeServerId: 'saved-home',
            servers: {
              'saved-home': {
                id: 'saved-home', name: 'Saved Home', serverUrl, webappUrl: serverUrl,
                homeConnectionDescriptor: {
                  v: 1, homeServerIdentityId: 'srv_saved_home', canonicalServerUrl: serverUrl, revision: 1,
                  endpoints: [{ kind: 'https', url: serverUrl }],
                },
                createdAt: 1, updatedAt: 1, lastUsedAt: 1,
              },
            },
          }), 'utf8');
          mkdirSync(join(home, 'servers', 'saved-home'), { recursive: true });
          writeFileSync(join(home, 'servers', 'saved-home', 'access.key'),
            JSON.stringify({ token: 'token_for_saved_home', encryption: null }), 'utf8');
          reloadConfiguration();

          await handleAuthCommand(['status', '--json']);

          const raw = output.text().trim();
          expect(JSON.parse(raw)).toMatchObject({
            ok: false,
            kind: 'auth_status',
            error: { code: 'auth_status_unavailable', reason: 'identity_mismatch' },
          });
          expect(raw).not.toContain('token_for_saved_home');
          expect(authorizationHeaders.length).toBeGreaterThan(0);
          expect(authorizationHeaders.every((value) => value === undefined)).toBe(true);
          expect(process.exitCode).toBe(1);
        } finally {
          output.restore();
        }
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      homeEnvScope.restore();
      envScope = createEnvKeyScope(envKeys);
      reloadConfiguration();
      process.exitCode = prevExitCode;
    }
  });
});
