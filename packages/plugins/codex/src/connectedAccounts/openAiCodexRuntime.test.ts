import { describe, expect, it, vi } from 'vitest';

import type { ConnectedAccountRuntime as PluginConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import type { AgentSessionControlContext } from '@happier-dev/plugin-sdk/agents/runtime';

import {
  parseQualifiedConnectedAccountCredentialPlaintextV1,
  projectQualifiedConnectedAccountCredentialPlaintextV1,
} from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { ConnectedServiceCredentialRecordV1Schema } from '@happier-dev/protocol/connect/connectedServiceSchemas';

import { activate } from '../activate.js';
import { extractOpenAiAccountIdFromIdToken } from '../agent/auth/services/openai/cloud/oauth.js';
import { createCodexUsageLimitRecoveryControl } from '../agent/runtime/controls.js';
import { PLUGIN_MANIFEST } from '../manifest.js';

function credentialStore(values = new Map<string, string>()) {
  return {
    values,
    store: {
      async get(key: string) { return values.get(key) ?? null; },
      async set(key: string, value: string) { values.set(key, value); },
      async delete(key: string) { values.delete(key); },
    },
  };
}

function activateConnectedAccountRuntime(): PluginConnectedAccountRuntime {
  const registrations: Array<Readonly<{ id: string; runtime: PluginConnectedAccountRuntime }>> = [];
  activate({
    actions: { register() {} },
    resources: { registerDynamicResource() {} },
    agents: {
      register() {},
      registerExternalSessions() {},
      registerExternalSessionTakeover() {},
      registerExternalSessionHooks() {},
      registerExternalSessionObservation() {},
    },
    hooks: { register() {} },
    mcp: { registerDiscoverySource() {} },
    connectedAccounts: {
      register(id: string, runtime: PluginConnectedAccountRuntime) {
        registrations.push({ id, runtime });
      },
    },
  } as Parameters<typeof activate>[0]);
  const registration = registrations.find(({ id }) => id === 'openai-codex');
  if (!registration) throw new Error('OpenAI Codex Connected Account runtime was not registered');
  return registration.runtime;
}

function jwt(payload: Readonly<Record<string, unknown>>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

function materializationContext(
  credentials: ReturnType<typeof credentialStore>['store'],
): Parameters<PluginConnectedAccountRuntime['materialize']>[1] {
  const account = {
    service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
    accountId: 'chatgpt-account-1',
  };
  return {
    account,
    configuration: {
      target: { kind: 'account', account, modeId: 'oauth' },
      revision: 'configuration-1',
      values: {},
      async getSecret() { return null; },
    },
    signal: new AbortController().signal,
    services: {},
    credentials,
  } as Parameters<PluginConnectedAccountRuntime['materialize']>[1];
}

describe('OpenAI Codex Connected Account', () => {
  it('materializes the selected ChatGPT account headers for the Codex Cloud origin', async () => {
    const runtime = activateConnectedAccountRuntime();
    const { store } = credentialStore(new Map([
      ['accessToken', 'fixture-access-token'],
      ['providerAccountId', 'selected-chatgpt-account'],
    ]));
    const request = { kind: 'httpHeaders', origin: 'https://codex-cloud-backend.chatgpt.com',
      headerNames: ['authorization', 'chatgpt-account-id'] } as const;
    await expect(runtime.materialize(request, materializationContext(store))).resolves.toMatchObject({
      kind: 'httpHeaders',
      headers: { Authorization: 'Bearer fixture-access-token', 'ChatGPT-Account-Id': 'selected-chatgpt-account' },
    });
    await store.delete('providerAccountId');
    await expect(runtime.materialize(request, materializationContext(store))).rejects.toMatchObject({
      code: 'provider_endpoint_auth_required',
    });
  });

  it.each([
    { expiresIn: undefined, lifetimeMs: 900_000 },
    { expiresIn: 72.5, lifetimeMs: 72_500 },
    { expiresIn: 0, lifetimeMs: 0 },
  ])('publishes access-token expiry after device authorization and refresh (expires_in=$expiresIn)', async ({ expiresIn, lifetimeMs }) => {
    const runtime = activateConnectedAccountRuntime();
    const now = Date.parse('2026-11-02T12:00:00Z');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const accessToken = jwt({ exp: (now + 900_000) / 1000 });
    const idToken = jwt({ exp: 1, chatgpt_account_id: 'expiry-account' });
    const attempted = credentialStore(new Map([
      ['deviceAuthId', 'synthetic-device'], ['deviceUserCode', 'synthetic-code'], ['devicePollIntervalMs', '5000'],
    ]));
    const services = { http: { async request(input: Readonly<{ url: string }>) {
      return { status: 200, finalUrl: input.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(
        input.url.endsWith('/api/accounts/deviceauth/token')
          ? { authorization_code: 'synthetic-authorization', code_verifier: 'synthetic-verifier' }
          : { access_token: accessToken, refresh_token: 'synthetic-refresh', id_token: idToken,
              ...(expiresIn === undefined ? {} : { expires_in: expiresIn }) },
      )) };
    } } };
    try {
      const mode = runtime.authentication.modes.device;
      if (!mode || mode.kind !== 'oauthDeviceCode') throw new Error('Device mode unavailable');
      await expect(mode.poll({
        signal: new AbortController().signal, services, attemptCredentials: attempted.store,
      } as Parameters<typeof mode.poll>[0])).resolves.toMatchObject({ status: 'connected', expiresAt: now + lifetimeMs });
      expect(attempted.values.get('expiresAtMs')).toBe(String(now + lifetimeMs));
      await expect(runtime.status(materializationContext(attempted.store))).resolves.toMatchObject({
        status: lifetimeMs === 0 ? 'expired' : 'connected', expiresAt: now + lifetimeMs,
      });

      clock.mockReturnValue(now + 30_000);
      const staged = credentialStore();
      const refreshedExpiry = expiresIn === undefined ? now + 900_000 : now + 30_000 + lifetimeMs;
      await expect(runtime.refresh({
        ...materializationContext(attempted.store), services, stagedCredentials: staged.store,
        operation: { operationId: 'expiry-refresh', configurationRevision: 'configuration-1' },
      } as Parameters<typeof runtime.refresh>[0])).resolves.toMatchObject({ status: 'connected', expiresAt: refreshedExpiry });
      expect(staged.values.get('expiresAtMs')).toBe(String(refreshedExpiry));
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    { accessToken: jwt({ exp: 4_102_444_800 }), storedExpiry: undefined, expiresAt: 4_102_444_800_000 },
    { accessToken: jwt({ exp: 4_102_444_800 }), storedExpiry: '1', expiresAt: 1 },
    { accessToken: jwt({ exp: 1 }), storedExpiry: undefined, expiresAt: 1000 },
    { accessToken: 'malformed-access', storedExpiry: undefined, expiresAt: undefined },
    { accessToken: jwt({ exp: '4102444800' }), storedExpiry: undefined, expiresAt: undefined },
  ])('reports stored or access-JWT expiry without borrowing ID-token expiry ($expiresAt)', async ({ accessToken, storedExpiry, expiresAt }) => {
    const credentials = credentialStore(new Map([
      ['accessToken', accessToken], ['idToken', jwt({ exp: 1 })],
      ...(storedExpiry === undefined ? [] : [['expiresAtMs', storedExpiry] as [string, string]]),
    ]));
    const runtime = activateConnectedAccountRuntime();
    const context = materializationContext(credentials.store);
    const status = await runtime.status(context);
    const expired = expiresAt !== undefined && expiresAt <= Date.now();
    expect(status.status).toBe(expired ? 'expired' : 'connected');
    expect(status.expiresAt).toBe(expiresAt);
    const headers = runtime.materialize({ kind: 'httpHeaders', origin: 'https://api.openai.com', headerNames: ['Authorization'] }, context);
    if (expired) await expect(headers).rejects.toThrow('credentials are unavailable');
    else {
      const materialized = await headers;
      expect(materialized.kind).toBe('httpHeaders');
      if (expiresAt === undefined) expect(materialized).not.toHaveProperty('expiresAt');
      else expect(materialized).toHaveProperty('expiresAt', expiresAt);
    }
  });

  it('materializes native auth within one round of independent credential reads', async () => {
    const values = new Map([
      ['accessToken', 'codex-access'], ['idToken', 'codex-id'],
      ['providerAccountId', 'account-1'], ['lastRefreshAtMs', '2000000000000'],
      ['refreshToken', 'host-only-refresh'],
    ]);
    const context = materializationContext(credentialStore(values).store);
    vi.useFakeTimers();
    const materialization = activateConnectedAccountRuntime().materialize({ kind: 'files', fileIds: ['auth.json'] }, {
      ...context,
      // Credential transport is external; the real plugin serializer and admission stay intact.
      credentials: { async get(key, options) {
        await new Promise(resolve => setTimeout(resolve, 50));
        options?.signal?.throwIfAborted();
        return values.get(key) ?? null;
      } },
    }, { signal: context.signal });
    try {
      await vi.advanceTimersByTimeAsync(50);
      const ready = await Promise.race([materialization, Promise.resolve(null)]);
      expect(ready).toEqual({ kind: 'files', files: { 'auth.json': expect.any(Uint8Array) } });
      if (ready?.kind !== 'files') throw new Error('Expected native auth');
      expect(JSON.parse(new TextDecoder().decode(ready.files['auth.json']))).toMatchObject({
        auth_mode: 'chatgptAuthTokens',
        tokens: { access_token: 'codex-access', id_token: 'codex-id', account_id: 'account-1', refresh_token: '' },
        last_refresh: new Date(2000000000000).toISOString(),
      });
      expect(new TextDecoder().decode(ready.files['auth.json'])).not.toContain('host-only-refresh');
    } finally {
      try {
        await vi.runAllTimersAsync();
        await materialization;
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it.each([
    { status: 401, headers: {}, code: 'auth_failure', retryAfterMs: null, resetAtMs: null },
    { status: 403, headers: {}, code: 'auth_failure', retryAfterMs: null, resetAtMs: null },
    { status: 429, headers: { 'Retry-After': '45' }, code: 'provider_backoff', retryAfterMs: 45_000, resetAtMs: null },
    { status: 429, headers: { 'retry-after': 'Sun, 17 May 2026 12:00:45 GMT' }, code: 'provider_backoff', retryAfterMs: 45_000, resetAtMs: Date.parse('2026-05-17T12:00:45Z') },
  ])('preserves typed quota failure $status and its retry facts', async ({ status, headers, code, retryAfterMs, resetAtMs }) => {
    const runtime = activateConnectedAccountRuntime();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-05-17T12:00:00Z'));
    try {
      const context = materializationContext(credentialStore(new Map([
        ['accessToken', 'codex-access'], ['providerAccountId', 'chatgpt-account-1'],
      ])).store);
      const request = vi.fn(async () => ({ status, finalUrl: 'https://chatgpt.com/backend-api/wham/usage',
        headers, body: new TextEncoder().encode('{}') }));
      await expect(runtime.quota?.({
        ...context,
        services: { http: { request } },
      } as Parameters<NonNullable<PluginConnectedAccountRuntime['quota']>>[0])).rejects.toMatchObject({
        name: 'ConnectedServiceQuotaFetchError', status, quotaFetchErrorCode: code, retryAfterMs, resetAtMs,
      });
      expect(request).toHaveBeenCalledOnce();
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    [429, 'outcomeUnknown'], [503, 'outcomeUnknown'], [200, 'outcomeUnknown'], [401, 'outcomeUnknown'],
  ] as const)('preserves stored credentials without staging when refresh returns %s (%s)', async (status, outcome) => {
    const runtime = activateConnectedAccountRuntime();
    const original = new Map([
      ['accessToken', 'current-access'],
      ['refreshToken', 'current-refresh'],
      ['idToken', jwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'account-1' } })],
      ['providerAccountId', 'account-1'],
    ]);
    const credentials = credentialStore(new Map(original));
    const staged = credentialStore();
    const context = {
      ...materializationContext(credentials.store),
      operation: { operationId: 'refresh-1', configurationRevision: 'configuration-1' },
      stagedCredentials: staged.store,
      services: { http: { async request() {
        return { status, finalUrl: 'https://auth.openai.com/oauth/token', headers: {}, body: new TextEncoder().encode('{}') };
      } } },
    } as Parameters<typeof runtime.refresh>[0];

    await expect(runtime.refresh(context)).resolves.toMatchObject({ status: outcome,
      diagnostic: { details: { providerHttpStatus: status,
        ...(status === 401 ? { credentialRefreshFailureKind: 'provider_401' } : {}),
      } },
    });
    expect(staged.values.size).toBe(0);
    expect(credentials.values).toEqual(original);
    await expect(runtime.status(context)).resolves.toMatchObject({ status: 'connected' });
  });

  it.each([
    ['invalid_grant', 'reconnectRequired', 'invalid_grant'],
    ['refresh_token_reused', 'reconnectRequired', 'invalid_grant'],
    ['refresh_token_expired', 'reconnectRequired', 'invalid_grant'],
    ['refresh_token_invalidated', 'reconnectRequired', 'invalid_grant'],
    ['invalid_client', 'outcomeUnknown', 'invalid_client'],
    ['unauthorized_client', 'outcomeUnknown', 'provider_401'],
    ['other_error', 'outcomeUnknown', 'provider_401'],
  ] as const)('only terminal refresh grants require reconnection: %s', async (code, outcome, category) => {
    const runtime = activateConnectedAccountRuntime();
    const credentials = credentialStore(new Map([['accessToken', 'synthetic-access'], ['refreshToken', 'synthetic-refresh']]));
    const result = await runtime.refresh({
      ...materializationContext(credentials.store),
      operation: { operationId: 'refresh-1', configurationRevision: 'configuration-1' },
      stagedCredentials: credentialStore().store,
      services: { http: { async request() {
        return { status: 401, finalUrl: 'https://auth.openai.com/oauth/token', headers: {},
          body: new TextEncoder().encode(JSON.stringify({ error: { code }, error_description: 'private-description',
            access_token: 'private-response-access', refresh_token: 'private-response-refresh' })) };
      } } },
    } as Parameters<typeof runtime.refresh>[0]);
    expect(result).toMatchObject({
      status: outcome, diagnostic: { details: { credentialRefreshFailureKind: category, providerHttpStatus: 401 } },
    });
    expect('diagnostic' in result ? result.diagnostic?.details : undefined).toEqual({
      credentialRefreshFailureKind: category, providerHttpStatus: 401,
      ...(code === 'other_error' ? {} : { providerErrorCode: code }),
    });
  });

  it.each(['access_token', 'id_token'])('accepts a freshly returned %s while retaining refresh and identity metadata', async (tokenField) => {
    const runtime = activateConnectedAccountRuntime();
    const oldIdToken = jwt({ email: 'old@example.test' });
    const freshToken = tokenField === 'id_token'
      ? jwt({ 'https://api.openai.com/profile': { email: 'refreshed@example.test' } })
      : 'fresh-access';
    const email = tokenField === 'id_token' ? 'refreshed@example.test' : 'old@example.test';
    const credentials = credentialStore(new Map([
      ['accessToken', 'old-access'], ['refreshToken', 'old-refresh'],
      ['idToken', oldIdToken], ['providerAccountId', 'account-1'],
    ]));
    const staged = credentialStore();
    await expect(runtime.refresh({
      ...materializationContext(credentials.store),
      operation: { operationId: 'refresh-1', configurationRevision: 'configuration-1' },
      stagedCredentials: staged.store,
      services: { http: { async request() {
        return { status: 200, finalUrl: 'https://auth.openai.com/oauth/token', headers: {}, body: new TextEncoder().encode(JSON.stringify({ [tokenField]: freshToken })) };
      } } },
    } as Parameters<typeof runtime.refresh>[0])).resolves.toMatchObject({
      status: 'connected', credentialKind: 'oauth', providerIdentity: { accountId: 'account-1', email }, displayName: email,
    });
    expect(staged.values.get('accessToken')).toBe(freshToken);
    expect(staged.values.get('refreshToken')).toBe('old-refresh');
    expect(staged.values.get('providerAccountId')).toBe('account-1');
    expect(staged.values.get('idToken')).toBe(tokenField === 'id_token' ? freshToken : oldIdToken);
  });

  it('registers exactly the authentication modes declared by the descriptor', () => {
    const descriptor = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors.find(
      ({ id }) => id === 'openai-codex',
    );
    expect(descriptor).toBeDefined();
    expect(descriptor?.authentication.modes).toEqual([
      expect.objectContaining({ id: 'oauth', outcomeReconciliation: 'none' }),
      expect.objectContaining({ id: 'device', outcomeReconciliation: 'none' }),
      expect.objectContaining({ id: 'native-import', kind: 'manual', outcomeReconciliation: 'none' }),
    ]);
    expect(Object.keys(activateConnectedAccountRuntime().authentication.modes).sort()).toEqual(
      descriptor?.authentication.modes.map(({ id }) => id).sort(),
    );
    expect(activateConnectedAccountRuntime().authentication.modes.oauth)
      .not.toHaveProperty('reconcile');
  });

  it('uses the canonical device-attempt lifecycle without polling inside begin', async () => {
    const runtime = activateConnectedAccountRuntime();
    const mode = runtime.authentication.modes.device;
    if (!mode || mode.kind !== 'oauthDeviceCode') {
      throw new Error('OpenAI Codex device mode is unavailable');
    }
    const attempted = credentialStore();
    const request = vi.fn(async (input: Readonly<{ url: string }>) => {
      if (input.url.endsWith('/api/accounts/deviceauth/usercode')) {
        return {
          status: 200,
          finalUrl: input.url,
          headers: {},
          body: new TextEncoder().encode(JSON.stringify({
            device_auth_id: 'device-auth-1',
            user_code: 'ABCD-EFGH',
            interval: '2',
            expires_in: 900,
          })),
        };
      }
      if (input.url.endsWith('/api/accounts/deviceauth/token')) {
        return {
          status: 403,
          finalUrl: input.url,
          headers: {},
          body: new Uint8Array(),
        };
      }
      throw new Error(`unexpected URL: ${input.url}`);
    });
    const context = {
      attempt: { kind: 'connect', attemptId: 'codex-device-attempt' },
      signal: new AbortController().signal,
      services: { http: { request } },
      attemptCredentials: attempted.store,
    } as Parameters<typeof mode.begin>[0];

    await expect(mode.begin(context)).resolves.toMatchObject({
      status: 'awaitingDeviceAuthorization',
      verificationUri: 'https://auth.openai.com/codex/device',
      userCode: 'ABCD-EFGH',
      pollIntervalMs: 2_000,
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(attempted.values.get('deviceAuthId')).toBe('device-auth-1');
    expect(attempted.values.get('deviceUserCode')).toBe('ABCD-EFGH');

    await expect(mode.poll(context)).resolves.toEqual({
      status: 'pending',
      retryAfterMs: 5_000,
    });
  });

  it('exchanges a PKCE authorization code, stages provider tokens, and exposes stable identity', async () => {
    const runtime = activateConnectedAccountRuntime();
    const mode = runtime.authentication.modes.oauth;
    if (!mode || mode.kind !== 'oauthAuthorizationCode') {
      throw new Error('OpenAI Codex OAuth mode is unavailable');
    }
    const attempted = credentialStore();
    const accountId = 'chatgpt-account-1';
    const idToken = jwt({
      name: 'Ada Example',
      email: 'ada@example.com',
      'https://api.openai.com/auth': { chatgpt_account_id: accountId },
    });
    const request = vi.fn(async () => ({
      status: 200,
      finalUrl: 'https://auth.openai.com/oauth/token',
      headers: {},
      body: new TextEncoder().encode(JSON.stringify({
        access_token: 'codex-access',
        refresh_token: 'codex-refresh',
        id_token: idToken,
        expires_in: 3600,
      })),
    }));
    const signal = new AbortController().signal;
    const context = {
      attempt: { kind: 'connect', attemptId: 'codex-attempt' },
      signal,
      services: { http: { request } },
      attemptCredentials: attempted.store,
    } as Parameters<typeof mode.complete>[1];

    const begun = await mode.begin({
      callbackUrl: 'http://127.0.0.1:1455/callback',
      state: 'state-1',
      pkce: { challenge: 'challenge-1', method: 'S256' },
    }, context);
    expect(begun).toMatchObject({ status: 'awaitingOAuthRedirect' });
    if (begun.status !== 'awaitingOAuthRedirect') {
      throw new Error('OpenAI Codex OAuth did not begin');
    }
    const authorizationUrl = new URL(begun.authorizationUrl);
    expect(authorizationUrl.origin).toBe('https://auth.openai.com');
    expect(authorizationUrl.searchParams.get('redirect_uri')).toBe(
      'http://127.0.0.1:1455/callback',
    );
    expect(authorizationUrl.searchParams.get('state')).toBe('state-1');
    expect(authorizationUrl.searchParams.get('code_challenge')).toBe('challenge-1');

    const completion = await mode.complete({
      code: 'authorization-code',
      callbackUrl: 'http://127.0.0.1:1455/callback',
      state: 'state-1',
      pkceVerifier: 'verifier-1',
    }, context);
    expect(completion).toMatchObject({
      status: 'connected',
      providerIdentity: { accountId, email: 'ada@example.com' },
      displayName: 'Ada Example',
      scopes: ['openid', 'profile', 'email', 'offline_access'],
    });
    expect(completion).not.toHaveProperty('accountId');
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://auth.openai.com/oauth/token',
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: expect.any(Uint8Array),
      redirect: 'error',
    }), { signal });
    expect(attempted.values.get('accessToken')).toBe('codex-access');
    expect(attempted.values.get('refreshToken')).toBe('codex-refresh');
    expect(attempted.values.get('idToken')).toBe(idToken);
    expect(attempted.values.get('providerAccountId')).toBe(accountId);
  });

  it('uses existing token identity on status and tolerates missing or invalid stored identity claims', async () => {
    const runtime = activateConnectedAccountRuntime();
    for (const [idToken, displayName] of [
      [jwt({ name: 'Ada Example', email: 'ada@example.com' }), 'Ada Example'],
      [jwt({ email: 'ada@example.com' }), 'ada@example.com'],
      [jwt({ 'https://api.openai.com/profile': { email: 'nested@example.com' } }), 'nested@example.com'],
      ['malformed-stored-token', 'ChatGPT'],
      ['', 'ChatGPT'],
    ]) {
      const credentials = credentialStore(new Map([
        ['accessToken', 'current-access'], ['idToken', idToken!], ['providerAccountId', 'provider-uuid'],
      ]));
      await expect(runtime.status(materializationContext(credentials.store))).resolves.toMatchObject({ status: 'connected', displayName });
    }
  });
  it('keeps available human identity when stored access material has expired', async () => {
    const runtime = activateConnectedAccountRuntime();
    const credentials = credentialStore(new Map([
      ['accessToken', 'stored-access'], ['expiresAtMs', '1'],
      ['idToken', jwt({ name: 'Ada Example', email: 'ada@example.com' })],
      ['providerAccountId', 'provider-account-42'],
    ]));
    await expect(runtime.status(materializationContext(credentials.store))).resolves.toMatchObject({ status: 'expired', displayName: 'Ada Example' });
  });

  it('materializes only the requested current Codex access token environment key', async () => {
    const runtime = activateConnectedAccountRuntime();
    const currentCredentials = credentialStore(new Map([
      ['accessToken', 'codex-access'],
      ['refreshToken', 'codex-refresh-must-not-disclose'],
      ['idToken', 'codex-id-must-not-disclose'],
      ['providerAccountId', 'chatgpt-account-must-not-disclose'],
      ['expiresAtMs', String(Date.now() + 60_000)],
    ]));

    await expect(runtime.materialize(
      { kind: 'environment', keys: ['OPENAI_CODEX_OAUTH_TOKEN', 'UNRELATED_KEY'] },
      materializationContext(currentCredentials.store),
    )).resolves.toEqual({
      kind: 'environment',
      env: { OPENAI_CODEX_OAUTH_TOKEN: 'codex-access' },
    });
    await expect(runtime.materialize(
      { kind: 'environment', keys: ['UNRELATED_KEY'] },
      materializationContext(currentCredentials.store),
    )).resolves.toEqual({ kind: 'environment', env: {} });

    const unavailableCredentials = credentialStore(new Map([
      ['refreshToken', 'codex-refresh-must-not-disclose'],
      ['idToken', 'codex-id-must-not-disclose'],
      ['providerAccountId', 'chatgpt-account-must-not-disclose'],
    ]));
    const expiredCredentials = credentialStore(new Map([
      ['accessToken', 'expired-codex-access-must-not-disclose'],
      ['refreshToken', 'codex-refresh-must-not-disclose'],
      ['idToken', 'codex-id-must-not-disclose'],
      ['providerAccountId', 'chatgpt-account-must-not-disclose'],
      ['expiresAtMs', '1'],
    ]));
    for (const credentials of [unavailableCredentials, expiredCredentials]) {
      await expect(runtime.materialize(
        { kind: 'environment', keys: ['OPENAI_CODEX_OAUTH_TOKEN'] },
        materializationContext(credentials.store),
      )).rejects.toThrow('OpenAI Codex connected-account credentials are unavailable');
    }
  });

  it('materializes the exact native Codex credential file and reports uncertain exchanges safely', async () => {
    const runtime = activateConnectedAccountRuntime();
    const mode = runtime.authentication.modes.oauth;
    if (!mode || mode.kind !== 'oauthAuthorizationCode') {
      throw new Error('OpenAI Codex OAuth mode is unavailable');
    }
    const values = new Map([
      ['accessToken', 'codex-access'],
      ['refreshToken', 'codex-refresh'],
      ['idToken', 'codex-id'],
      ['providerAccountId', 'chatgpt-account-1'],
      ['lastRefreshAtMs', '1700000000000'],
    ]);
    const credentials = credentialStore(values);
    const get = credentials.store.get;
    credentials.store.get = async (key) => {
      if (key === 'refreshToken') throw new Error('Native consumers must not read refresh authority');
      return get(key);
    };
    const materialized = await runtime.materialize(
      { kind: 'files', fileIds: ['auth.json'] },
      {
        account: {
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          accountId: 'chatgpt-account-1',
        },
        configuration: {
          target: {
            kind: 'account',
            account: {
              service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
              accountId: 'chatgpt-account-1',
            },
            modeId: 'oauth',
          },
          revision: 'configuration-1',
          values: {},
          async getSecret() { return null; },
        },
        signal: new AbortController().signal,
        services: {},
        credentials: credentials.store,
      } as Parameters<typeof runtime.materialize>[1],
    );
    expect(materialized).toMatchObject({
      kind: 'files',
      files: { 'auth.json': expect.any(Uint8Array) },
    });
    if (materialized.kind !== 'files') throw new Error('Codex file materialization was unavailable');
    expect(JSON.parse(new TextDecoder().decode(materialized.files['auth.json']))).toMatchObject({
      auth_mode: 'chatgptAuthTokens',
      access_token: 'codex-access',
      refresh_token: '',
      id_token: 'codex-id',
      account_id: 'chatgpt-account-1',
      tokens: {
        access_token: 'codex-access',
        refresh_token: '',
        id_token: 'codex-id',
        account_id: 'chatgpt-account-1',
      },
    });
    await expect(runtime.materialize(
      {
        kind: 'httpHeaders',
        origin: 'https://api.openai.com',
        headerNames: ['authorization', 'chatgpt-account-id'],
      },
      {
        account: {
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          accountId: 'chatgpt-account-1',
        },
        configuration: {
          target: {
            kind: 'account',
            account: {
              service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
              accountId: 'chatgpt-account-1',
            },
            modeId: 'oauth',
          },
          revision: 'configuration-1',
          values: {},
          async getSecret() { return null; },
        },
        signal: new AbortController().signal,
        services: {},
        credentials: credentials.store,
      } as Parameters<typeof runtime.materialize>[1],
    )).resolves.toEqual({
      kind: 'httpHeaders',
      headers: {
        Authorization: 'Bearer codex-access',
        'ChatGPT-Account-Id': 'chatgpt-account-1',
      },
    });
    await expect(runtime.materialize(
      {
        kind: 'httpHeaders',
        origin: 'https://chatgpt.com',
        headerNames: ['authorization', 'chatgpt-account-id'],
      },
      {
        account: {
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          accountId: 'chatgpt-account-1',
        },
        configuration: {
          target: {
            kind: 'account',
            account: {
              service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
              accountId: 'chatgpt-account-1',
            },
            modeId: 'oauth',
          },
          revision: 'configuration-1',
          values: {},
          async getSecret() { return null; },
        },
        signal: new AbortController().signal,
        services: {},
        credentials: credentials.store,
      } as Parameters<typeof runtime.materialize>[1],
    )).resolves.toEqual({
      kind: 'httpHeaders',
      headers: {
        Authorization: 'Bearer codex-access',
        'ChatGPT-Account-Id': 'chatgpt-account-1',
      },
    });
    await expect(runtime.materialize(
      {
        kind: 'httpHeaders',
        origin: 'https://api.openai.com.evil.test',
        headerNames: ['authorization'],
      },
      {
        account: {
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          accountId: 'chatgpt-account-1',
        },
        configuration: {
          target: {
            kind: 'account',
            account: {
              service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
              accountId: 'chatgpt-account-1',
            },
            modeId: 'oauth',
          },
          revision: 'configuration-1',
          values: {},
          async getSecret() { return null; },
        },
        signal: new AbortController().signal,
        services: {},
        credentials: credentials.store,
      } as Parameters<typeof runtime.materialize>[1],
    )).rejects.toThrow(/origin/u);
    await expect(runtime.materialize(
      {
        kind: 'httpHeaders',
        origin: 'https://chatgpt.com.evil.test',
        headerNames: ['authorization'],
      },
      {
        account: {
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          accountId: 'chatgpt-account-1',
        },
        configuration: {
          target: {
            kind: 'account',
            account: {
              service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
              accountId: 'chatgpt-account-1',
            },
            modeId: 'oauth',
          },
          revision: 'configuration-1',
          values: {},
          async getSecret() { return null; },
        },
        signal: new AbortController().signal,
        services: {},
        credentials: credentials.store,
      } as Parameters<typeof runtime.materialize>[1],
    )).rejects.toThrow(/origin/u);
    values.delete('providerAccountId');
    await expect(runtime.materialize(
      {
        kind: 'httpHeaders',
        origin: 'https://chatgpt.com',
        headerNames: ['authorization', 'chatgpt-account-id'],
      },
      {
        account: {
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          accountId: 'host-minted-account-id',
        },
        configuration: {
          target: {
            kind: 'account',
            account: {
              service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
              accountId: 'host-minted-account-id',
            },
            modeId: 'oauth',
          },
          revision: 'configuration-2',
          values: {},
          async getSecret() { return null; },
        },
        signal: new AbortController().signal,
        services: {},
        credentials: credentials.store,
      } as Parameters<typeof runtime.materialize>[1],
    )).resolves.toEqual({
      kind: 'httpHeaders',
      headers: {
        Authorization: 'Bearer codex-access',
      },
    });
    values.set('expiresAtMs', '1');
    await expect(runtime.materialize(
      {
        kind: 'httpHeaders',
        origin: 'https://api.openai.com',
        headerNames: ['authorization', 'chatgpt-account-id'],
      },
      {
        account: {
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          accountId: 'chatgpt-account-1',
        },
        configuration: {
          target: {
            kind: 'account',
            account: {
              service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
              accountId: 'chatgpt-account-1',
            },
            modeId: 'oauth',
          },
          revision: 'configuration-1',
          values: {},
          async getSecret() { return null; },
        },
        signal: new AbortController().signal,
        services: {},
        credentials: credentials.store,
      } as Parameters<typeof runtime.materialize>[1],
    )).rejects.toThrow(/unavailable/u);
    values.delete('expiresAtMs');

    await expect(mode.complete({
      code: 'authorization-code',
      callbackUrl: 'http://127.0.0.1:1455/callback',
      state: 'state-1',
      pkceVerifier: 'verifier-1',
    }, {
      attempt: { kind: 'connect', attemptId: 'uncertain-attempt' },
      signal: new AbortController().signal,
      services: {
        http: {
          async request() {
            throw new Error('connection reset after request');
          },
        },
      },
      attemptCredentials: credentialStore().store,
    } as Parameters<typeof mode.complete>[1])).resolves.toMatchObject({
      status: 'outcomeUnknown',
      diagnostic: { code: 'openai_codex_oauth_outcome_unknown' },
    });
  });

  it.each([200, 503])('loads quota and reports subscription status from the activated runtime (subscription HTTP %s)', async (subscriptionStatus) => {
    const runtime = activateConnectedAccountRuntime();
    const subscriptionEnd = '2027-01-08T15:00:00Z';
    const request = vi.fn(async ({ url }: Readonly<{ url: string }>) => new URL(url).pathname === '/backend-api/subscriptions' ? {
      status: subscriptionStatus,
      finalUrl: url,
      headers: {},
      body: new TextEncoder().encode(JSON.stringify({ active_until: subscriptionEnd, will_renew: false })),
    } : ({
      status: 200,
      finalUrl: 'https://chatgpt.com/backend-api/wham/usage',
      headers: {},
      body: new TextEncoder().encode(JSON.stringify({
        plan_type: 'pro',
        rate_limit: {
          primary_window: { used: 50, limit: 200, used_percent: 25, reset_at: 1_700_000_000, limit_window_seconds: 18_000 },
          secondary_window: { used_percent: 60, reset_at: 1_800_000_000 },
        },
        additional_rate_limits: {
          codex_spark: {
            limit_name: 'Spark', model_id: 'gpt-5.3-codex-spark',
            rate_limit: { primary_window: { used_percent: 81, limit_window_seconds: 18_000 } },
          },
        },
      })),
    }));
    const values = new Map([
      ['accessToken', 'codex-access'],
      ['providerAccountId', 'chatgpt-account-1'],
    ]);
    const signal = new AbortController().signal;

    await expect(runtime.quota?.({
      account: {
        service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
        accountId: 'chatgpt-account-1',
      },
      configuration: {
        target: {
          kind: 'account',
          account: {
            service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
            accountId: 'chatgpt-account-1',
          },
          modeId: 'oauth',
        },
        revision: 'configuration-1',
        values: {},
        async getSecret() { return null; },
      },
      signal,
      services: { http: { request } },
      credentials: credentialStore(values).store,
    } as Parameters<NonNullable<PluginConnectedAccountRuntime['quota']>>[0]))
      .resolves.toMatchObject({
        observedAtMs: expect.any(Number),
        planLabel: 'ChatGPT Pro (More)',
        subscription: subscriptionStatus === 200
          ? { status: 'subscribed', renewal: 'off', currentPeriodEndAtMs: Date.parse(subscriptionEnd), observedAtMs: expect.any(Number) }
          : { status: 'unavailable', renewal: 'unknown', lastRefreshError: { code: 'provider_backoff', status: subscriptionStatus } },
        limits: expect.arrayContaining([
          { id: 'session', used: 50, limit: 200, remaining: 150, utilizationPct: 25, remainingPct: 75, resetsAtMs: 1_700_000_000_000,
            label: '5-hour', windowDurationMs: 18_000_000, scope: 'session', limitScope: 'account', confidence: 'exact' },
          { id: 'weekly', used: 60, remaining: 40, resetsAtMs: 1_800_000_000_000 },
          { id: 'codex_spark:primary', providerLimitId: 'codex_spark', used: 81, remaining: 19,
            label: 'Spark · 5-hour', windowDurationMs: 18_000_000, modelId: 'gpt-5.3-codex-spark',
            scope: 'primary', limitScope: 'account', confidence: 'exact', status: 'ok', unit: 'unknown' },
        ].map((limit) => expect.objectContaining(limit))),
      });
    // The limit observation and subscription each have one provider read.
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledWith({
      url: 'https://chatgpt.com/backend-api/wham/usage',
      method: 'GET',
      headers: {
        Authorization: 'Bearer codex-access',
        'ChatGPT-Account-Id': 'chatgpt-account-1',
        Accept: 'application/json',
      },
      redirect: 'error',
    }, { signal });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://chatgpt.com/backend-api/subscriptions?account_id=chatgpt-account-1',
      method: 'GET',
      headers: expect.objectContaining({ Authorization: 'Bearer codex-access' }),
      redirect: 'error',
    }), { signal });

    const quotaAccess = PLUGIN_MANIFEST.hostAccess.required.find(
      ({ id }) => id === 'openai-codex-quota',
    );
    expect(quotaAccess).toMatchObject({
      capability: 'network',
      scope: {
        targets: expect.arrayContaining([
          { kind: 'fixedOrigin', origin: 'https://chatgpt.com' },
          { kind: 'connectedAccountOrigin', service: 'openai-codex' },
        ]),
        methods: ['GET', 'POST'],
      },
    });
  });

  it('reads recovery credits using exact-account credentials and maps unavailable statuses', async () => {
    const runtime = activateConnectedAccountRuntime();
    const request = vi.fn(async () => ({
      status: 200,
      finalUrl: 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits',
      headers: {},
      body: new TextEncoder().encode(JSON.stringify({
        available_count: 1,
        credits: [
          { id: 'credit-1', status: 'available', expires_at: 1_800_000_000 },
          { id: 'credit-2', status: 'redeemed' },
        ],
      })),
    }));
    const context = {
      ...materializationContext(credentialStore(new Map([
        ['accessToken', 'selected-token'], ['providerAccountId', 'selected-account'],
      ])).store),
      services: { http: { request } },
    } as Parameters<NonNullable<PluginConnectedAccountRuntime['recoveryCredits']>['read']>[0];
    expect(runtime.recoveryCredits).toBeDefined();
    await expect(runtime.recoveryCredits!.read(context)).resolves.toEqual({
      observedAtMs: expect.any(Number), availableCount: 1,
      credits: [
        { providerCreditId: 'credit-1', status: 'available', expiresAtMs: 1_800_000_000_000 },
        { providerCreditId: 'credit-2', status: 'unavailable' },
      ],
    });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: 'GET',
      url: 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits',
      headers: { Authorization: 'Bearer selected-token', 'ChatGPT-Account-Id': 'selected-account', Accept: 'application/json' },
    }), { signal: context.signal });
  });

  it.each([
    ['reset', 'consumed'], ['already_redeemed', 'already_consumed'],
    ['no_credit', 'not_available'], ['nothing_to_reset', 'nothing_to_reset'],
  ])('consumes recovery credits and maps %s without retrying the provider mutation', async (code, status) => {
    const runtime = activateConnectedAccountRuntime();
    const request = vi.fn(async ({ method, url }: Readonly<{ method?: string; url: string }>) => ({
      status: 200, finalUrl: url,
      headers: {}, body: new TextEncoder().encode(JSON.stringify(method === 'POST' ? { code }
        : { rate_limit: { secondary_window: { used_percent: 90 } } })),
    }));
    const context = {
      ...materializationContext(credentialStore(new Map([
        ['accessToken', 'selected-token'], ['providerAccountId', 'selected-account'],
      ])).store),
      services: { http: { request } },
    } as Parameters<NonNullable<PluginConnectedAccountRuntime['recoveryCredits']>['consume']>[1];
    expect(runtime.recoveryCredits).toBeDefined();
    await expect(runtime.recoveryCredits!.consume({ idempotencyKey: 'redeem-1', providerCreditId: 'credit-1' }, context))
      .resolves.toEqual({ status });
    const posts = request.mock.calls.filter(([{ method }]) => method === 'POST');
    expect(posts).toEqual([[{
      method: 'POST', url: 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume',
      headers: { Authorization: 'Bearer selected-token', 'ChatGPT-Account-Id': 'selected-account', Accept: 'application/json' },
      body: new TextEncoder().encode(JSON.stringify({ redeem_request_id: 'redeem-1', credit_id: 'credit-1' })),
      redirect: 'error',
    }, { signal: context.signal }]]);
  });

  it.each([
    { scenario: 'clear allowance', utilization: 24, emptyBalance: false, usageStatus: 200, outcome: 'nothing_to_reset', expectedPosts: [] },
    { scenario: 'exhausted paid balance only', utilization: 24, emptyBalance: true, usageStatus: 200, outcome: 'nothing_to_reset', expectedPosts: [] },
    { scenario: 'exhausted allowance with a different id', utilization: 100, emptyBalance: false, usageStatus: 200, outcome: 'consumed', expectedPosts: ['credit-2'] },
    { scenario: 'usage read failure', utilization: 100, emptyBalance: false, usageStatus: 503, outcome: 'read_failed', expectedPosts: [] },
  ])('checks fresh usage before an automatic second credit ($scenario)', async ({
    utilization, emptyBalance, usageStatus, outcome, expectedPosts,
  }) => {
    const runtime = activateConnectedAccountRuntime();
    const recoveryCredits = runtime.recoveryCredits!;
    const consumed: string[] = [];
    let usageReads = 0;
    const request = vi.fn(async ({ url, method, body }: Readonly<{
      url: string; method?: string; body?: Uint8Array;
    }>) => {
      const path = new URL(url).pathname;
      const response = (payload: unknown, status = 200) => ({
        status, finalUrl: url, headers: {},
        body: new TextEncoder().encode(JSON.stringify(payload)),
      });
      if (path === '/backend-api/wham/rate-limit-reset-credits' && method === 'GET') {
        return response({
          available_count: 1,
          credits: [
            { id: 'credit-1', status: 'redeemed' },
            { id: 'credit-2', status: 'available' },
          ],
        });
      }
      if (path === '/backend-api/wham/usage' && method === 'GET') {
        usageReads++;
        return response({
          rate_limit: { secondary_window: { used_percent: utilization, reset_at: Math.floor(Date.now() / 1_000) + 3_600 } },
          ...(emptyBalance ? { credits: { has_credits: true, unlimited: false, balance: '0' } } : {}),
        }, usageStatus);
      }
      if (path === '/backend-api/subscriptions' && method === 'GET') return response({});
      if (path === '/backend-api/wham/rate-limit-reset-credits/consume' && method === 'POST') {
        consumed.push(JSON.parse(new TextDecoder().decode(body)).credit_id);
        return response({ code: 'reset' });
      }
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    const context = {
      ...materializationContext(credentialStore(new Map([
        ['accessToken', 'selected-token'], ['providerAccountId', 'selected-account'],
      ])).store),
      services: { http: { request } },
    } as Parameters<typeof recoveryCredits.consume>[1];
    const inventory = await recoveryCredits.read(context);
    const next = inventory.credits.find(credit => credit.status === 'available');
    expect(next?.providerCreditId).toBe('credit-2');
    // The automatic coordinator supplies the old exhaustion signal, often a Session model ID.
    const attempt = recoveryCredits.consume({
      idempotencyKey: 'next-reset', providerCreditId: next?.providerCreditId,
      providerLimitIds: ['gpt-5.3-codex'],
    }, context);
    if (outcome === 'read_failed') {
      await expect(attempt).rejects.toMatchObject({
        status: 503, quotaFetchErrorCode: 'provider_backoff', recoveryCreditConsumeOutcomeUnknown: false,
      });
    } else {
      await expect(attempt).resolves.toEqual({ status: outcome });
    }
    expect(consumed).toEqual(expectedPosts);
    expect(usageReads).toBe(1);
  });

  it('spends one credit when the Session card and the account page use a reset for the same limit together', async () => {
    const { recoveryCredits } = activateConnectedAccountRuntime();
    const resetAt = Math.floor(Date.now() / 1_000) + 3_600;
    const usage = { rate_limit: { secondary_window: { used_percent: 100, reset_at: resetAt } } };
    const redeemed = new Set<string>();
    let available = 2;
    const request = vi.fn(async ({ url, body }: Readonly<{ url: string; body?: Uint8Array }>) => {
      const path = new URL(url).pathname;
      let payload: unknown;
      if (path === '/backend-api/wham/usage') payload = usage;
      else if (path === '/backend-api/wham/rate-limit-reset-credits') {
        payload = { available_count: available, credits: [{ id: 'credit-1', status: 'available' }, { id: 'credit-2', status: 'available' }] };
      } else if (path === '/backend-api/wham/rate-limit-reset-credits/consume') {
        // Upstream contract: the same redeem id never debits twice, whichever credit it names.
        const id = JSON.parse(new TextDecoder().decode(body)).redeem_request_id;
        payload = { code: redeemed.has(id) ? 'already_redeemed' : 'reset' };
        if (!redeemed.has(id)) available--;
        redeemed.add(id);
      } else throw new Error(`Unexpected fixture request: ${path}`);
      return { status: 200, finalUrl: url, headers: {}, body: new TextEncoder().encode(JSON.stringify(payload)) };
    });
    const services = { http: { request } };
    const account = {
      ...materializationContext(credentialStore(new Map([
        ['accessToken', 'connected-token'], ['providerAccountId', 'same-chatgpt-account'],
      ])).store),
      services,
    } as Parameters<NonNullable<PluginConnectedAccountRuntime['recoveryCredits']>['consume']>[1];
    const session = {
      signal: new AbortController().signal, services,
      session: { id: 'native-session', cwd: '/fixture', activity: 'active', connectedAccounts: [],
        nativeHome: { readFiles: async () => ({ 'auth.json': new TextEncoder().encode(JSON.stringify({
          auth_mode: 'chatgpt', tokens: { access_token: 'native-token', account_id: 'same-chatgpt-account' },
        })) }) },
      },
    } as unknown as AgentSessionControlContext;
    // Both read the exhausted limit before either debit settles.
    const card = createCodexUsageLimitRecoveryControl(async () => usage);
    await Promise.all([
      card.execute({ kind: 'consumeResetCredit', issueFingerprint: 'limit' }, session),
      recoveryCredits!.consume({ idempotencyKey: 'account-page', providerCreditId: 'credit-1' }, account),
      recoveryCredits!.consume({ idempotencyKey: 'automatic', providerCreditId: 'credit-2', providerLimitIds: [] }, account),
    ]);
    expect(available).toBe(1);
  });

  it.each([
    { stop: 'the separate limit of one feature', weekly: 40, separateEndsFirst: true, limits: ['codex_spark'], status: 'not_available' },
    { stop: 'the separate limit, with the weekly limit used up too', weekly: 100, separateEndsFirst: true, limits: ['codex_spark'], status: 'not_available' },
    { stop: 'the weekly limit, on another model', weekly: 100, separateEndsFirst: false, limits: ['codex', 'gpt-other'], status: 'consumed' },
    { stop: 'the weekly limit, on the model whose own limit ends later', weekly: 100, separateEndsFirst: false, limits: ['gpt-spark'], status: 'not_available' },
    { stop: 'the weekly limit, on the model that only the name of the later limit gives', weekly: 100, separateEndsFirst: false, limits: ['gpt-5.3-codex-spark'], named: 'GPT-5.3-Codex-Spark', status: 'not_available' },
    { stop: 'the weekly limit, on another model than the later limit is named after', weekly: 100, separateEndsFirst: false, limits: ['gpt-5.3-codex'], named: 'GPT-5.3-Codex-Spark', status: 'consumed' },
    { stop: 'a limit this reading does not list', weekly: 100, separateEndsFirst: false, limits: ['default'], status: 'consumed' },
    { stop: 'the weekly limit, on a model nobody knows', weekly: 100, separateEndsFirst: false, limits: ['codex'], status: 'consumed' },
    { stop: 'the weekly limit, on the model whose own limit ends sooner', weekly: 100, separateEndsFirst: true, limits: ['gpt-spark'], status: 'consumed' },
  ] as ReadonlyArray<{ stop: string; weekly: number; separateEndsFirst: boolean; limits: string[]; named?: string; status: string }>)(
    'answers $status to automatic recovery after a stop on $stop', async ({ weekly, separateEndsFirst, limits, named, status }) => {
    const { recoveryCredits } = activateConnectedAccountRuntime();
    const inHours = (hours: number) => Math.floor(Date.now() / 1_000) + hours * 3_600;
    const request = vi.fn(async ({ url }: Readonly<{ url: string; method?: string }>) => ({
      status: 200, finalUrl: url, headers: {},
      body: new TextEncoder().encode(JSON.stringify(url.endsWith('/consume') ? { code: 'reset' } : {
        rate_limit: { secondary_window: { used_percent: weekly, reset_at: inHours(48) } },
        additional_rate_limits: [{ metered_feature: 'codex_spark', ...(named ? { limit_name: named } : { limit_name: 'Spark', model_id: 'gpt-spark' }),
          rate_limit: { primary_window: { used_percent: 100, reset_at: inHours(separateEndsFirst ? 2 : 96) } } }],
      })),
    }));
    const context = {
      ...materializationContext(credentialStore(new Map([
        ['accessToken', 'selected-token'], ['providerAccountId', 'selected-account'],
      ])).store),
      services: { http: { request } },
    } as Parameters<NonNullable<PluginConnectedAccountRuntime['recoveryCredits']>['consume']>[1];
    await expect(recoveryCredits!.consume({ idempotencyKey: 'automatic', providerCreditId: 'credit-1', providerLimitIds: limits }, context))
      .resolves.toEqual({ status });
    expect(request.mock.calls.filter(([{ method }]) => method === 'POST')).toHaveLength(status === 'consumed' ? 1 : 0);
  });

  it('names a reset after the limits it clears, so the next stop on them is a new request', async () => {
    const { recoveryCredits } = activateConnectedAccountRuntime();
    const inHours = (hours: number) => Math.floor(Date.now() / 1_000) + hours * 3_600;
    const requestIdOf = async (weeklyEndsAt: number) => {
      const bodies: string[] = [];
      const request = async ({ url, body }: Readonly<{ url: string; body?: Uint8Array }>) => {
        if (url.endsWith('/consume')) bodies.push(JSON.parse(new TextDecoder().decode(body)).redeem_request_id);
        return { status: 200, finalUrl: url, headers: {}, body: new TextEncoder().encode(JSON.stringify(url.endsWith('/consume') ? { code: 'reset' } : {
          rate_limit: { secondary_window: { used_percent: 100, reset_at: weeklyEndsAt } },
          additional_rate_limits: [{ metered_feature: 'codex_spark', rate_limit: { primary_window: { used_percent: 100, reset_at: separateEndsAt } } }],
        })) };
      };
      await recoveryCredits!.consume({ idempotencyKey: 'a press', providerCreditId: 'credit-1' }, {
        ...materializationContext(credentialStore(new Map([['accessToken', 'selected-token'], ['providerAccountId', 'selected-account']])).store),
        services: { http: { request } },
      } as Parameters<NonNullable<PluginConnectedAccountRuntime['recoveryCredits']>['consume']>[1]);
      return bodies;
    };
    const separateEndsAt = inHours(96);
    expect(await requestIdOf(inHours(48))).not.toEqual(await requestIdOf(inHours(72)));
  });

  it.each([
    { requester: 'a person', providerLimitIds: undefined },
    { requester: 'automatic recovery', providerLimitIds: [] },
  ])('spends no credit for $requester when the exhausted limit names no reset time', async ({ providerLimitIds }) => {
    const { recoveryCredits } = activateConnectedAccountRuntime();
    const request = vi.fn(async ({ url }: Readonly<{ url: string; method?: string }>) => ({
      status: 200, finalUrl: url, headers: {},
      body: new TextEncoder().encode(JSON.stringify(url.endsWith('/consume') ? { code: 'reset' }
        : { rate_limit: { allowed: false, secondary_window: { used_percent: 100 } } })),
    }));
    const context = {
      ...materializationContext(credentialStore(new Map([
        ['accessToken', 'selected-token'], ['providerAccountId', 'selected-account'],
      ])).store),
      services: { http: { request } },
    } as Parameters<NonNullable<PluginConnectedAccountRuntime['recoveryCredits']>['consume']>[1];
    await expect(recoveryCredits!.consume({
      idempotencyKey: 'one-computer', providerCreditId: 'credit-1', ...(providerLimitIds ? { providerLimitIds } : {}),
    }, context)).rejects.toMatchObject({
      providerCode: 'codex_reset_credit_window_unavailable', recoveryCreditConsumeOutcomeUnknown: false,
    });
    expect(request.mock.calls.filter(([{ method }]) => method === 'POST')).toEqual([]);
  });

  it('uses the account ID learned during renewal for a sign-in without a stable account ID', async () => {
    const runtime = activateConnectedAccountRuntime();
    const mode = runtime.authentication.modes.oauth;
    if (!mode || mode.kind !== 'oauthAuthorizationCode') {
      throw new Error('OpenAI Codex OAuth mode is unavailable');
    }
    const attempted = credentialStore();
    const idToken = jwt({ sub: 'provider-user-without-account-id' });
    const connected = await mode.complete({
      code: 'authorization-code',
      callbackUrl: 'http://127.0.0.1:1455/callback',
      state: 'state-1',
      pkceVerifier: 'verifier-1',
    }, {
      attempt: { kind: 'connect', attemptId: 'host-identity-attempt' },
      signal: new AbortController().signal,
      services: {
        http: {
          async request() {
            return {
              status: 200,
              finalUrl: 'https://auth.openai.com/oauth/token',
              headers: {},
              body: new TextEncoder().encode(JSON.stringify({
                access_token: 'codex-access',
                refresh_token: 'codex-refresh',
                id_token: idToken,
              })),
            };
          },
        },
      },
      attemptCredentials: attempted.store,
    } as Parameters<typeof mode.complete>[1]);

    expect(connected).toEqual({
      status: 'connected',
      credentialKind: 'oauth',
      displayName: 'ChatGPT',
      scopes: ['openid', 'profile', 'email', 'offline_access'],
    });
    expect(attempted.values.get('providerAccountId')).toBe('');

    const { account: ref } = materializationContext(attempted.store);
    const authenticationModeId = 'oauth';
    const stored = ConnectedServiceCredentialRecordV1Schema.parse(projectQualifiedConnectedAccountCredentialPlaintextV1({
      ref, authenticationModeId, now: 1, payload: { v: 1, values: Object.fromEntries(attempted.values) },
    }));
    if (stored.kind !== 'oauth') throw new Error('Expected OAuth compatibility record');
    expect(stored.oauth.providerAccountId).toBeNull();

    // cli-v0.2.29 scheduled renewal learns the account ID and retains the stored raw bag.
    const renewedIdToken = jwt({ chatgpt_account_id: 'renewed-account' });
    const renewed = ConnectedServiceCredentialRecordV1Schema.parse({
      ...stored, updatedAt: 2,
      oauth: { ...stored.oauth, accessToken: 'renewed-access', refreshToken: 'renewed-refresh',
        idToken: renewedIdToken, providerAccountId: extractOpenAiAccountIdFromIdToken(renewedIdToken) },
    });
    const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({
      ref, authenticationModeId, plaintext: renewed,
    });
    const { store } = credentialStore(new Map(Object.entries(payload.values)));
    await expect(runtime.materialize({
      kind: 'httpHeaders', origin: 'https://codex-cloud-backend.chatgpt.com',
      headerNames: ['authorization', 'chatgpt-account-id'],
    }, materializationContext(store))).resolves.toMatchObject({
      kind: 'httpHeaders',
      headers: { Authorization: 'Bearer renewed-access', 'ChatGPT-Account-Id': 'renewed-account' },
    });
  });
});
