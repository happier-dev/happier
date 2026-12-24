import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import Fastify from 'fastify';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import tweetnacl from 'tweetnacl';

import { decodeBase64, encodeBase64, openBoxBundle } from '@happier-dev/protocol';

import { registerConnectedServiceOauthExchangeRoutes } from './registerConnectedServiceOauthExchangeRoutes';

vi.mock('@/app/net/outboundIdentityFetch', () => import('@/testkit/outboundFetchViaGlobalFetch'));

function createTestApp() {
  const app = Fastify({ logger: false });
  enableSchemaValidation(app);
  const typed = app.withTypeProvider<ZodTypeProvider>() as any;
  typed.decorate('authenticate', async () => {});
  registerConnectedServiceOauthExchangeRoutes(typed);
  return typed;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('registerConnectedServiceOauthExchangeRoutes', () => {
  it('maps a low-order recipient key to the typed exchange failure without contacting the provider', async () => {
    const app = createTestApp();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const res = await app.inject({
      method: 'POST',
      url: '/v2/connect/openai-codex/oauth/exchange',
      payload: {
        publicKey: encodeBase64(new Uint8Array(tweetnacl.box.publicKeyLength), 'base64url'),
        code: 'one-time-code',
        verifier: 'verifier-1',
        redirectUri: 'http://localhost:1455/auth/callback',
      },
    });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: 'connect_oauth_exchange_failed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('exchanges openai-codex tokens and returns a decryptable bundle', async () => {
    const app = createTestApp();

    const fetchMock = vi.fn(async () => Response.json({
      id_token: 'id.token.value',
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 60,
      token_type: 'Bearer',
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const keyPair = tweetnacl.box.keyPair();
    const publicKey = encodeBase64(keyPair.publicKey, 'base64url');

    const res = await app.inject({
      method: 'POST',
      url: '/v2/connect/openai-codex/oauth/exchange',
      payload: {
        publicKey,
        code: 'code-1',
        verifier: 'verifier-1',
        redirectUri: 'http://localhost:1455/auth/callback',
      },
    });

    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body);
    expect(typeof json.bundle).toBe('string');
    const bundleBytes = decodeBase64(String(json.bundle), 'base64url');
    const opened = openBoxBundle({ bundle: bundleBytes, recipientSecretKeyOrSeed: keyPair.secretKey });
    expect(opened).toBeTruthy();
    const payload = JSON.parse(new TextDecoder().decode(opened!));
    expect(payload.serviceId).toBe('openai-codex');
    expect(payload.refreshToken).toBe('refresh-token');
    expect(payload.accessToken).toBe('access-token');
  });

  it('rejects oauth exchange for openai api-key connected service', async () => {
    const app = createTestApp();

    const res = await app.inject({
      method: 'POST',
      url: '/v2/connect/openai/oauth/exchange',
      payload: {
        publicKey: encodeBase64(tweetnacl.box.keyPair().publicKey, 'base64url'),
        code: 'code-1',
        verifier: 'verifier-1',
        redirectUri: 'http://localhost:1455/auth/callback',
      },
    });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: 'connect_oauth_exchange_failed' });
  });

  it('rejects Gemini oauth exchange without contacting Google', async () => {
    const app = createTestApp();

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const res = await app.inject({
      method: 'POST',
      url: '/v2/connect/gemini/oauth/exchange',
      payload: {
        publicKey: encodeBase64(tweetnacl.box.keyPair().publicKey, 'base64url'),
        code: 'code-1',
        verifier: 'verifier-1',
        redirectUri: 'http://localhost:54545/oauth2callback',
      },
    });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: 'connect_oauth_exchange_failed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('exchanges claude-subscription tokens and requires a state', async () => {
    const app = createTestApp();

    const fetchMock = vi.fn(async () => Response.json({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 60,
      token_type: 'Bearer',
      scope: 'email',
      account: { email_address: 'test@example.com', uuid: 'acct-1' },
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const keyPair = tweetnacl.box.keyPair();
    const publicKey = encodeBase64(keyPair.publicKey, 'base64url');

    const okRes = await app.inject({
      method: 'POST',
      url: '/v2/connect/claude-subscription/oauth/exchange',
      payload: {
        publicKey,
        code: 'code-1',
        verifier: 'verifier-1',
        redirectUri: 'https://platform.claude.com/oauth/code/callback',
        state: 'st1',
      },
    });
    expect(okRes.statusCode).toBe(200);
    const okJson = JSON.parse(okRes.body);
    const okBundleBytes = decodeBase64(String(okJson.bundle), 'base64url');
    const okOpened = openBoxBundle({ bundle: okBundleBytes, recipientSecretKeyOrSeed: keyPair.secretKey });
    expect(okOpened).toBeTruthy();
    const okPayload = JSON.parse(new TextDecoder().decode(okOpened!));
    expect(okPayload.serviceId).toBe('claude-subscription');
    expect(okPayload.providerEmail).toBe('test@example.com');
    expect(okPayload.providerAccountId).toBe('acct-1');

    const missingStateRes = await app.inject({
      method: 'POST',
      url: '/v2/connect/claude-subscription/oauth/exchange',
      payload: {
        publicKey,
        code: 'code-1',
        verifier: 'verifier-1',
        redirectUri: 'https://platform.claude.com/oauth/code/callback',
      },
    });
    expect(missingStateRes.statusCode).toBe(400);
    expect(JSON.parse(missingStateRes.body)).toEqual({ error: 'connect_oauth_state_mismatch' });
  });
});
