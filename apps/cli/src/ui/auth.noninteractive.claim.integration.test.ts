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

  it('returns null with a clear message when claim returns 410 consumed', async () => {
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
    const { doAuth } = await import('./auth');

    const output = captureConsoleLogAndMuteStdout();
    try {
      const result = await doAuth();
      expect(result).toBeNull();
      expect(output.logs.join('\n').toLowerCase()).toContain('claimed');
    } finally {
      output.restore();
      restoreAxios();
      await app.close().catch(() => {});
    }
  }, 15_000);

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
