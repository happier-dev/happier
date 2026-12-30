import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';
import { sealTerminalProvisioningV3Payload } from '@happier-dev/protocol';
import { createHash } from 'node:crypto';
import tweetnacl from 'tweetnacl';

import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { setStdioTtyForTest } from '@/testkit/process/stdio';

function sha256Base64Url(input: Buffer): string {
  return createHash('sha256').update(input).digest('base64url');
}

const HOME_ID = 'srv_auth_claim_home';
const HOME_URL = 'https://happier-auth.test:9499';
const APP_URL = 'https://happier-auth.test:9501';

type ClaimRequestRow = { claimSecretHash: string; response: string | null; statusChecks: number };

function parseAuthRequestBody(body: unknown): { publicKey: string; claimSecretHash: string } | null {
  if (!body || typeof body !== 'object') return null;
  const publicKey = (body as { publicKey?: unknown }).publicKey;
  const claimSecretHash = (body as { claimSecretHash?: unknown }).claimSecretHash;
  if (typeof publicKey !== 'string') return null;
  if (typeof claimSecretHash !== 'string' || !claimSecretHash.trim()) return null;
  return { publicKey, claimSecretHash };
}

describe('authAndSetupMachineIfNeeded (non-TTY) (status+claim)', () => {
  const envKeys = [
    'HAPPIER_HOME_DIR',
    'HAPPIER_NO_BROWSER_OPEN',
    'HAPPIER_AUTH_METHOD',
    'HAPPIER_AUTH_POLL_INTERVAL_MS',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
  ] as const;

  let restoreTty: (() => void) | null = null;
  let homeDir = '';
  let envScope = createEnvKeyScope(envKeys);

  beforeEach(async () => {
    vi.useRealTimers();
    envScope = createEnvKeyScope(envKeys);
    homeDir = await createTempDir('happier-cli-auth-nontty-');
    envScope.patch({
      HAPPIER_HOME_DIR: homeDir,
      HAPPIER_NO_BROWSER_OPEN: '1',
      HAPPIER_AUTH_METHOD: 'web',
      HAPPIER_AUTH_POLL_INTERVAL_MS: '1',
      HAPPIER_SERVER_URL: 'https://happier-auth.test',
      HAPPIER_WEBAPP_URL: 'http://example.test',
    });
    restoreTty = setStdioTtyForTest({ stdin: false, stdout: false });
    // Every Home names itself in its features answer; sign-in asks for that before it shows a link.
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      features: {},
      capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: HOME_ID } },
    })));
  });

  afterEach(async () => {
    restoreTty?.();
    restoreTty = null;
    envScope.restore();
    vi.resetModules();
    vi.unstubAllGlobals();
    await removeTempDir(homeDir);
  });

  it.each([
    { name: 'the announced App', expected: APP_URL, advertised: APP_URL },
    { name: 'the Home when no App is announced', expected: HOME_URL },
    { name: 'an explicit App', expected: HOME_URL, advertised: APP_URL, override: HOME_URL, prefix: true },
    { name: 'the saved App with --persist', expected: 'https://saved.example.test', advertised: APP_URL, saved: 'https://saved.example.test' },
    { name: 'an explicit App with --persist', expected: 'https://chosen.example.test', advertised: APP_URL,
      saved: 'https://saved.example.test', override: 'https://chosen.example.test' },
  ])('prints $name and reports a consumed approval from auth login', async ({ expected, advertised, override, prefix, saved }) => {
    envScope.patch({ HAPPIER_SERVER_URL: HOME_URL });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      features: {},
      capabilities: {
        ...CURRENT_HOME_CAPABILITIES,
        serverIdentity: { serverIdentityId: HOME_ID },
        server: { webappUrl: advertised },
      },
    })));
    const requests = new Map<string, ClaimRequestRow>();
    const app = fastify({ logger: false });

    app.post('/v1/auth/request', async (req, reply) => {
      const parsed = parseAuthRequestBody(req.body);
      if (!parsed) return reply.code(400).send({ error: 'claim_required' });

      if (!requests.has(parsed.publicKey)) {
        requests.set(parsed.publicKey, {
          claimSecretHash: parsed.claimSecretHash,
          response: null,
          statusChecks: 0,
        });
      }
      return reply.send({ state: 'requested' });
    });

    app.get('/v1/auth/request/status', async (req, reply) => {
      const query = req.query as { publicKey?: unknown } | undefined;
      const publicKey = typeof query?.publicKey === 'string' ? query.publicKey : '';
      const row = requests.get(publicKey);
      if (!row) return reply.send({ status: 'not_found', supportsV2: false });

      return reply.send({ status: 'authorized', supportsV2: true });
    });

    app.post('/v1/auth/request/claim', async (_req, reply) => {
      return reply.code(410).send({ error: 'consumed' });
    });

    await app.ready();
    const restoreAxios = installAxiosFastifyAdapter({
      app,
      origin: process.env.HAPPIER_SERVER_URL ?? '',
    });
    vi.resetModules();
    const { dispatchCli } = await import('@/cli/dispatch');
    const { addServerProfile, getServerProfile } = await import('@/server/serverProfiles');
    const output = captureConsoleLogAndMuteStdout();
    const reportError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error('login exited');
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw failure; });
    try {
      const profile = saved ? await addServerProfile({ name: 'Test Home', serverUrl: HOME_URL, webappUrl: saved }) : null;
      const selection = ['--server-url', HOME_URL, ...(override ? ['--webapp-url', override] : [])];
      const args = prefix ? [...selection, 'auth', 'login'] : ['auth', 'login', ...selection, ...(saved ? ['--persist'] : [])];
      await expect(dispatchCli({ args, terminalRuntime: null, rawArgv: args })).rejects.toBe(failure);
      expect(output.logs.join('\n').toLowerCase()).toContain('claimed');
      const approval = /https?:\S+\/terminal\/connect#/u.exec(output.logs.join('\n').replace(/\u001b\[[0-9;]*m/gu, ''))?.[0];
      expect(approval ? new URL(approval).origin : null).toBe(expected);
      if (profile) expect((await getServerProfile(profile.id)).webappUrl).toBe(override ?? saved);
    } finally {
      exit.mockRestore();
      reportError.mockRestore();
      output.restore();
      restoreAxios();
      await app.close().catch(() => {});
    }
  });

  it('takes the Account key from a response sealed with the pairing this terminal printed', async () => {
    const requests = new Map<string, ClaimRequestRow>();
    const privateKey = new Uint8Array(32).fill(9);
    let output = { logs: [] as string[], restore: () => {} };
    const app = fastify({ logger: false });

    app.post('/v1/auth/request', async (req, reply) => {
      const parsed = parseAuthRequestBody(req.body);
      if (!parsed) return reply.code(400).send({ error: 'claim_required' });

      if (!requests.has(parsed.publicKey)) {
        requests.set(parsed.publicKey, {
          claimSecretHash: parsed.claimSecretHash,
          response: null,
          statusChecks: 0,
        });
      }
      return reply.send({ state: 'requested' });
    });

    app.get('/v1/auth/request/status', async (req, reply) => {
      const query = req.query as { publicKey?: unknown } | undefined;
      const publicKey = typeof query?.publicKey === 'string' ? query.publicKey : '';
      const row = requests.get(publicKey);
      if (!row) return reply.send({ status: 'not_found', supportsV2: false });

      row.statusChecks += 1;
      if (!row.response && row.statusChecks >= 1) {
        const link = /https?:\S+\/terminal\/connect#(\S+)/u.exec(output.logs.join('\n').replace(/\u001b\[[0-9;]*m/gu, ''))?.[1];
        const printed = new URLSearchParams(link ?? '');
        row.response = Buffer.from(sealTerminalProvisioningV3Payload({
          terminalEphemeralPublicKey: new Uint8Array(Buffer.from(publicKey, 'base64')),
          contentPrivateKey: privateKey,
          contentRoot: new Uint8Array(32).fill(91),
          pairingSecret: new Uint8Array(Buffer.from(printed.get('pairingSecret') ?? '', 'base64url')),
          createdAtMs: Number(printed.get('createdAt')),
          expiresAtMs: Number(printed.get('expiresAt')),
          randomBytes: (length) => new Uint8Array(length).fill(19),
        })).toString('base64');
      }

      if (row.response) return reply.send({ status: 'authorized', supportsV2: true });
      return reply.send({ status: 'pending', supportsV2: true });
    });

    app.post('/v1/auth/request/claim', async (req, reply) => {
      const body = req.body as { publicKey?: unknown; claimSecret?: unknown } | undefined;
      const publicKey = typeof body?.publicKey === 'string' ? body.publicKey : '';
      const row = requests.get(publicKey);
      if (!row) return reply.code(410).send({ error: 'expired' });

      const claimSecret = typeof body?.claimSecret === 'string' ? body.claimSecret : '';
      const claimBytes = Buffer.from(claimSecret, 'base64url');
      if (sha256Base64Url(claimBytes) !== row.claimSecretHash) {
        return reply.code(401).send({ error: 'unauthorized' });
      }
      if (!row.response) return reply.send({ state: 'requested' });
      return reply.send({ state: 'authorized', token: 'token-1', response: row.response, serverIdentityId: HOME_ID });
    });

    await app.ready();
    const restoreAxios = installAxiosFastifyAdapter({
      app,
      origin: process.env.HAPPIER_SERVER_URL ?? '',
    });
    vi.resetModules();
    const { doAuth } = await import('./auth');
    output = captureConsoleLogAndMuteStdout();

    try {
      const result = await doAuth();
      expect(result, output.logs.join('\n')).toMatchObject({ token: 'token-1', encryption: {
        type: 'dataKey',
        machineKey: privateKey,
        publicKey: tweetnacl.box.keyPair.fromSecretKey(privateKey).publicKey,
      } });
    } finally {
      output.restore();
      restoreAxios();
      await app.close().catch(() => {});
    }
  }, 15_000);
});
